import { NextRequest, NextResponse } from 'next/server';
import { connectToDatabase } from '@/lib/mongodb';
import Container from '@/models/Container';
import Shipment from '@/models/Shipment';
import ClearanceVectorDoc from '@/models/ClearanceVectorDoc';
import { buildEtaAuditRemark, buildHumanEtaLockFields, buildStatusAuditRemark, getHumanEtaLockStatus, hasActualEtaChange } from '@/lib/etaAuditAndLock';
import {
  getAdminTokenFromRequest,
  isOperationsHeadAuthenticated,
  isStaffOrAdminAuthenticated,
  verifyAdminToken,
} from '@/lib/auth';
import {
  extractBoeDetailsFromText,
  formatBoeClearanceRecord,
  IBoeClearanceRecord,
  runBoeClearanceTrackingAgent,
} from '@/lib/boeClearanceAgent';
import { runNightlyCustomsMlTaggingAgent } from '@/lib/salesClearanceRemarkEngine';
import { computeMlPostRailOutBufferEta, isRailOutDestination } from '@/lib/dateUtils';

export const dynamic = 'force-dynamic';

function isClearanceOrOpsAuthorized(req: NextRequest): { ok: boolean; username: string; role: string } {
  const token = getAdminTokenFromRequest(req);
  const payload = token ? verifyAdminToken(token) : null;
  if (
    payload &&
    ['developer', 'admin', 'clearance_user', 'operations_head', 'sales_head', 'staff'].includes(payload.role)
  ) {
    return {
      ok: true,
      username: payload.username || payload.name || payload.role,
      role: payload.role,
    };
  }
  if (isOperationsHeadAuthenticated(req) || isStaffOrAdminAuthenticated(req)) {
    return { ok: true, username: 'Staff', role: 'staff' };
  }
  return { ok: false, username: '', role: '' };
}

export async function GET(req: NextRequest) {
  const auth = isClearanceOrOpsAuthorized(req);
  if (!auth.ok) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  try {
    await connectToDatabase();
    const { searchParams } = new URL(req.url);
    const singleContainer = (searchParams.get('container') || '').trim();

    const query: Record<string, any> = {};
    if (singleContainer) {
      const escaped = singleContainer.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      query.$or = [
        { container: new RegExp(`^${escaped}$`, 'i') },
        { containerNumber: new RegExp(`^${escaped}$`, 'i') },
      ];
    }

    const containers: any[] = await Container.find(query)
      .select('-apiCallHistory')
      .sort({ container: 1 })
      .lean();

    const records: IBoeClearanceRecord[] = containers.map((c) => formatBoeClearanceRecord(c));
    records.sort((a, b) => b.container.localeCompare(a.container, undefined, { numeric: true }));

    const ulipConfigured = Boolean((process.env.ULIP_BEARER_TOKEN || process.env.ICEGATE_API_TOKEN || '').trim());

    return NextResponse.json({
      success: true,
      ulipConfigured,
      count: records.length,
      records,
      record: singleContainer ? records[0] || null : undefined,
    });
  } catch (err: any) {
    console.error('BOE Tracker GET error:', err);
    return NextResponse.json({ error: err?.message || 'Failed to load BOE records' }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  const auth = isClearanceOrOpsAuthorized(req);
  if (!auth.ok) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  try {
    await connectToDatabase();
    const body = await req.json();
    const action = String(body.action || 'save').trim();

    // 1. Run Autonomous BOE & Clearance Tracking Agent (+ optional Full Customs ML Inventory Re-Tagging)
    if (action === 'run_agent' || action === 'run_full_midnight_agent') {
      const [res, mlTagSummary] = await Promise.all([
        runBoeClearanceTrackingAgent({
          container: body.container ? String(body.container).trim() : undefined,
          rawBoeText: body.rawBoeText ? String(body.rawBoeText) : undefined,
          updatedBy: auth.username,
        }),
        !body.container ? runNightlyCustomsMlTaggingAgent() : Promise.resolve(null),
      ]);
      return NextResponse.json({
        success: true,
        ...res,
        customsMlTagging: mlTagSummary,
      });
    }

    // 2. Parse pasted BOE / ICEGATE text snippet without saving yet (or save directly if container given)
    if (action === 'parse_text') {
      const parsed = extractBoeDetailsFromText(String(body.rawBoeText || ''));
      return NextResponse.json({ success: true, parsed });
    }

    // 3. Save / Update BOE & Clearance Details for a Container
    const targetContainer = String(body.container || '').trim();
    if (!targetContainer) {
      return NextResponse.json({ error: 'Container identifier is required' }, { status: 400 });
    }

    const escaped = targetContainer.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const doc: any = await Container.findOne({
      $or: [
        { container: new RegExp(`^${escaped}$`, 'i') },
        { containerNumber: new RegExp(`^${escaped}$`, 'i') },
      ],
    });
    if (!doc) {
      return NextResponse.json({ error: `Container ${targetContainer} not found` }, { status: 404 });
    }

    // Merge optional pasted BOE text + explicit form fields
    const textParsed = body.rawBoeText ? extractBoeDetailsFromText(String(body.rawBoeText)) : {};
    const stringFields = [
      'boeNumber',
      'boeDate',
      'boeStatus',
      'portCode',
      'igmNumber',
      'igmDate',
      'dutyPaidStatus',
      'dutyPaidDate',
      'oocDate',
      'railOutDate',
      'gateOutDate',
      'chaName',
      'importerParty',
      'exporterParty',
      'examinationRemarks',
      'blNumber',
      'containerNumber',
    ] as const;

    const setUpdates: Record<string, any> = {};
    for (const field of stringFields) {
      if (body[field] !== undefined) {
        setUpdates[field] = String(body[field] ?? '').trim();
      } else if ((textParsed as any)[field]) {
        setUpdates[field] = String((textParsed as any)[field]).trim();
      }
    }

    const numFields = ['invoiceAmountUsd', 'assessableValueInr', 'dutyAmountInr'] as const;
    for (const nf of numFields) {
      if (body[nf] !== undefined) {
        const rawVal = body[nf];
        if (rawVal === '' || rawVal === null) {
          setUpdates[nf] = null;
        } else {
          const num = Number(String(rawVal).replace(/,/g, ''));
          setUpdates[nf] = Number.isFinite(num) ? Math.round(num * 100) / 100 : null;
        }
      } else if ((textParsed as any)[nf] !== undefined) {
        setUpdates[nf] = (textParsed as any)[nf];
      }
    }

    // Auto-derive BOE status when BOE No / Duty / OOC is entered
    const nextOoc = setUpdates.oocDate ?? doc.oocDate;
    const nextDutyStatus = setUpdates.dutyPaidStatus ?? doc.dutyPaidStatus;
    const nextBoeNo = setUpdates.boeNumber ?? doc.boeNumber;
    if (!body.boeStatus) {
      if (nextOoc) setUpdates.boeStatus = 'Out of Charge (OOC)';
      else if (nextDutyStatus && /paid/i.test(nextDutyStatus)) setUpdates.boeStatus = 'Duty Paid';
      else if (nextBoeNo && (!doc.boeStatus || doc.boeStatus === 'Pending Filing')) setUpdates.boeStatus = 'Filed';
    }

    // Recompute ML Post-Rail-Out 4..7d Holiday-Aware ETA if railOutDate is updated (unless locked by 7-day human ETA edit)
    const now = new Date();
    const humanEtaLock = getHumanEtaLockStatus(doc, now);
    const explicitHumanEta = typeof body.eta === 'string' ? body.eta.trim() : '';
    const nextRailOut = setUpdates.railOutDate ?? doc.railOutDate;

    if (explicitHumanEta) {
      setUpdates.eta = explicitHumanEta;
      setUpdates.internalEta = explicitHumanEta;
      setUpdates.etaUpdatedAt = now;
      Object.assign(
        setUpdates,
        buildHumanEtaLockFields({
          username: auth.username,
          role: auth.role,
          source: 'Clearance Portal (BOE Tracker)',
          now,
        })
      );
    } else if (
      nextRailOut &&
      !doc.isDelivered &&
      !humanEtaLock.isLocked &&
      isRailOutDestination(doc.shippedTo || '', doc.remarks || [])
    ) {
      const mlPost = computeMlPostRailOutBufferEta({ anchorDate: nextRailOut });
      if (mlPost.eta && mlPost.eta !== 'Pending') {
        setUpdates.eta = mlPost.eta;
        setUpdates.internalEta = mlPost.eta;
        setUpdates.etaBufferDays = mlPost.bufferDays;
      }
    }

    setUpdates.boeSource = body.boeSource || 'Clearance Portal';
    setUpdates.boeLastTrackedAt = now;
    setUpdates.lastModifiedBy = auth.username;
    setUpdates.lastModifiedByRole = auth.role;

    const etaAuditRemark =
      setUpdates.eta && hasActualEtaChange(doc.eta, setUpdates.eta)
        ? buildEtaAuditRemark({
            prevEta: doc.eta || 'Pending',
            newEta: setUpdates.eta,
            changedBy: auth.username,
            changedByRole: auth.role,
            through: explicitHumanEta ? 'Clearance Portal (Manual ETA)' : 'Clearance Portal (BOE Tracker)',
            at: now,
          })
        : null;

    if (etaAuditRemark) {
      setUpdates.previousEta = doc.eta || 'Pending';
      setUpdates.etaUpdatedAt = now;
    }

    const boeStatusAuditRemark = buildStatusAuditRemark({
      prevStatus: doc.boeStatus || 'Pending Filing',
      newStatus: setUpdates.boeStatus,
      changedBy: auth.username,
      changedByRole: auth.role,
      through: 'Clearance Portal (BOE Tracker)',
      at: now,
      extraNote: setUpdates.boeNumber || doc.boeNumber ? `BOE #${setUpdates.boeNumber || doc.boeNumber}` : undefined,
    });

    const clearanceRemarksToPush: any[] = [];
    if (etaAuditRemark) clearanceRemarksToPush.push(etaAuditRemark);
    if (boeStatusAuditRemark) clearanceRemarksToPush.push(boeStatusAuditRemark);

    const containerOp: Record<string, any> = { $set: setUpdates };
    if (clearanceRemarksToPush.length > 0) {
      containerOp.$push = { remarks: { $each: clearanceRemarksToPush } };
    }

    await Container.updateOne({ _id: doc._id }, containerOp);

    if (clearanceRemarksToPush.length > 0 && doc.container) {
      const shipmentSet: Record<string, any> = {};
      if (etaAuditRemark) {
        shipmentSet.eta = setUpdates.eta;
        shipmentSet.etaUpdatedAt = now;
        shipmentSet.previousEta = doc.eta || 'Pending';
        if (explicitHumanEta) {
          Object.assign(
            shipmentSet,
            buildHumanEtaLockFields({
              username: auth.username,
              role: auth.role,
              source: 'Clearance Portal (BOE Tracker)',
              now,
            })
          );
        }
      }
      const shipOp: Record<string, any> = {
        $push: { containerRemarks: { $each: clearanceRemarksToPush } },
      };
      if (Object.keys(shipmentSet).length > 0) shipOp.$set = shipmentSet;
      await Shipment.updateMany({ container: doc.container }, shipOp).catch(() => {});
    }
    const updatedDoc = await Container.findById(doc._id).lean();
    const record = formatBoeClearanceRecord(updatedDoc);

    return NextResponse.json({
      success: true,
      record,
    });
  } catch (err: any) {
    console.error('BOE Tracker POST error:', err);
    return NextResponse.json({ error: err?.message || 'Failed to save BOE details' }, { status: 500 });
  }
}
