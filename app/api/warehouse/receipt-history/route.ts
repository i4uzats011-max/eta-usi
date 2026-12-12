import { NextRequest, NextResponse } from 'next/server';
import { connectToDatabase } from '@/lib/mongodb';
import {
  isClearanceUserAuthenticated,
  isSalesPersonOrHeadAuthenticated,
  isStaffOrAdminAuthenticated,
} from '@/lib/auth';
import WarehouseReceipt from '@/models/WarehouseReceipt';
import Shipment from '@/models/Shipment';
import Container from '@/models/Container';
import FrozenLoadingPlan from '@/models/FrozenLoadingPlan';
import ChinaSyncMismatch from '@/models/ChinaSyncMismatch';
import InventoryExceptionLog from '@/models/InventoryExceptionLog';
import EditLog from '@/models/EditLog';
import { calculateReceiptBalance, parseMetricNumber } from '@/lib/metricUtils';
import { toCanonicalWarehouse } from '@/lib/chinaWarehouseClient';
import { runSingleReceiptStockAudit } from '@/lib/stockBalanceMlEngine';

export const dynamic = 'force-dynamic';

function r2(n: number) {
  return Math.round((Number(n) || 0) * 100) / 100;
}

function r3(n: number) {
  return Math.round((Number(n) || 0) * 1000) / 1000;
}

function chinaTotalsSafe(
  recv: { ctn: number; cbm: number; kg: number } | null,
  deliv: { ctn: number; cbm: number; kg: number } | null,
  bal: { ctn: number; cbm: number; kg: number } | null
) {
  const parts: string[] = [];
  if (recv) parts.push(`Total ${recv.ctn} ctn / ${recv.cbm.toFixed(2)} m³ / ${Math.round(recv.kg)} kg`);
  if (deliv) parts.push(`Delivered ${deliv.ctn} ctn / ${deliv.cbm.toFixed(2)} m³ / ${Math.round(deliv.kg)} kg`);
  if (bal) parts.push(`Balance ${bal.ctn} ctn / ${bal.cbm.toFixed(2)} m³ / ${Math.round(bal.kg)} kg`);
  return parts.join(' • ');
}

export async function GET(req: NextRequest) {
  if (
    !isStaffOrAdminAuthenticated(req) &&
    !isSalesPersonOrHeadAuthenticated(req) &&
    !isClearanceUserAuthenticated(req)
  ) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const url = new URL(req.url);
  const receipt = url.searchParams.get('receipt')?.trim();
  const warehouseParam = url.searchParams.get('warehouse')?.trim() || '';
  const receiptIdParam = url.searchParams.get('receiptId')?.trim() || '';
  if (!receipt) {
    return NextResponse.json({ error: 'Receipt number is required.' }, { status: 400 });
  }

  try {
    await connectToDatabase();
    const rx = new RegExp(`^${receipt.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i');
    const whCanon = warehouseParam ? toCanonicalWarehouse(warehouseParam) : '';
    const whFilter = whCanon
      ? { warehouse: new RegExp(`^${whCanon.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i') }
      : {};

    const whDoc: any = receiptIdParam && /^[0-9a-fA-F]{24}$/.test(receiptIdParam)
      ? await WarehouseReceipt.findById(receiptIdParam).lean()
      : await WarehouseReceipt.findOne({ receipt: rx, ...whFilter }).lean();

    const resolvedWh = whDoc?.warehouse ? toCanonicalWarehouse(whDoc.warehouse) : whCanon;
    const resolvedWhFilter = resolvedWh
      ? { warehouse: new RegExp(`^${resolvedWh.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i') }
      : {};

    const shipmentQuery = whDoc?._id
      ? {
          $or: [
            { receiptId: whDoc._id },
            { receipt: rx, receiptId: { $exists: false } },
            { receipt: rx, receiptId: null },
          ],
        }
      : { receipt: rx };

    const [shipments, frozenPlans, mismatches, exceptionLogs, editLogs, mlAudit] = await Promise.all([
      Shipment.find(shipmentQuery)
        .select('receipt receiptId container containerNumber loadingDate date eta destinationDate deliveryDate isDelivered status quantity weight volume commodity english createdAt')
        .sort({ _id: -1 })
        .allowDiskUse(true)
        .lean() as Promise<any[]>,
      FrozenLoadingPlan.find({
        status: 'IN_PROCESS_CHINA',
        'items.receipt': rx,
      })
        .select('freeze_id plan_name warehouse status frozen_at items')
        .lean()
        .catch(() => []) as Promise<any[]>,
      ChinaSyncMismatch.find({ receipt: rx, ...(resolvedWh ? resolvedWhFilter : {}) })
        .select('mismatchType status warehouse diffSummary portalData dbData detectedAt resolvedAt resolvedBy')
        .sort({ detectedAt: -1 })
        .limit(20)
        .lean()
        .catch(() => []) as Promise<any[]>,
      InventoryExceptionLog.find({ receipt: rx, ...(resolvedWh ? resolvedWhFilter : {}) })
        .select('exceptionType status warehouse received loaded availableToLoad variance firstDetectedAt lastDetectedAt resolvedAt resolvedBy resolutionMethod resolutionNotes')
        .sort({ lastDetectedAt: -1 })
        .limit(20)
        .lean()
        .catch(() => []) as Promise<any[]>,
      EditLog.find({ entityId: rx })
        .select('action entityType username role description details timestamp')
        .sort({ timestamp: -1 })
        .limit(30)
        .lean()
        .catch(() => []) as Promise<any[]>,
      runSingleReceiptStockAudit(receipt, resolvedWh || undefined).catch(() => null),
    ]);

    if (!whDoc && shipments.length === 0) {
      return NextResponse.json({ error: `Receipt #${receipt} not found.` }, { status: 404 });
    }

    const containerNames = Array.from(new Set(shipments.map((s) => String(s.container || '').trim()).filter(Boolean)));
    const containerDocs: any[] =
      containerNames.length > 0
        ? await Container.find({ container: { $in: containerNames } })
            .select('container containerNumber loadingDate eta destinationDate deliveryDate isDelivered status')
            .lean()
        : [];
    const cMap = new Map<string, any>();
    containerDocs.forEach((c) => {
      if (c.container) cMap.set(String(c.container).toLowerCase(), c);
    });

    const bal = whDoc
      ? calculateReceiptBalance(whDoc, shipments)
      : {
          loadedQty: shipments.reduce((s, x) => s + parseMetricNumber(x.quantity), 0),
          loadedCbm: shipments.reduce((s, x) => s + parseMetricNumber(x.volume), 0),
          loadedWeight: shipments.reduce((s, x) => s + parseMetricNumber(x.weight), 0),
          balanceQty: 0,
          balanceCbm: 0,
          balanceWeight: 0,
        };

    const dbReceived = {
      ctn: Math.max(0, Math.round(Number(whDoc?.quantity || 0))),
      cbm: r3(Math.max(0, parseMetricNumber(whDoc?.volume))),
      kg: r2(Math.max(0, parseMetricNumber(whDoc?.weight))),
    };
    const dbLoaded = {
      ctn: Math.max(0, Math.round(bal.loadedQty)),
      cbm: r3(Math.max(0, bal.loadedCbm)),
      kg: r2(Math.max(0, bal.loadedWeight)),
    };
    const dbBalance = {
      ctn: Math.max(0, Math.round(bal.balanceQty)),
      cbm: r3(Math.max(0, bal.balanceCbm)),
      kg: r2(Math.max(0, bal.balanceWeight)),
    };

    const pData = mismatches[0]?.portalData;
    const hasExplicitChinaFields =
      whDoc?.chinaBalanceQty !== undefined &&
      whDoc?.chinaBalanceQty !== null &&
      whDoc?.chinaDeliveredQty !== undefined &&
      whDoc?.chinaDeliveredQty !== null;
    const hasChinaSync = Boolean(whDoc?.lastChinaSyncAt) || Boolean(pData) || hasExplicitChinaFields || whDoc?.chinaStockState === 1;

    const chinaBalance = mlAudit?.china_balance
      ? mlAudit.china_balance
      : hasChinaSync
      ? whDoc?.chinaStockState === 1
        ? { ctn: 0, cbm: 0, kg: 0 }
        : pData
        ? {
            ctn: Math.max(0, Math.round(Number(pData.actualQuantity ?? 0))),
            cbm: r3(Math.max(0, parseMetricNumber(pData.volume))),
            kg: r2(Math.max(0, parseMetricNumber(pData.weight))),
          }
        : {
            ctn: Math.max(0, Math.round(Number(whDoc?.chinaBalanceQty ?? whDoc?.remainingQuantity ?? 0))),
            cbm: r3(Math.max(0, parseMetricNumber(whDoc?.chinaBalanceVolume ?? whDoc?.remainingVolume ?? 0))),
            kg: r2(Math.max(0, parseMetricNumber(whDoc?.chinaBalanceWeight ?? whDoc?.remainingWeight ?? 0))),
          }
      : null;

    const chinaDelivered = mlAudit?.china_delivered
      ? mlAudit.china_delivered
      : hasChinaSync
      ? whDoc?.chinaStockState === 1
        ? { ...dbReceived }
        : {
            ctn: Math.max(0, Math.round(Number(whDoc?.chinaDeliveredQty ?? whDoc?.loadedQuantity ?? 0))),
            cbm: r3(Math.max(0, parseMetricNumber(whDoc?.chinaDeliveredVolume ?? whDoc?.loadedVolume ?? 0))),
            kg: r2(Math.max(0, parseMetricNumber(whDoc?.chinaDeliveredWeight ?? whDoc?.loadedWeight ?? 0))),
          }
      : null;

    const chinaReceived = mlAudit?.china_received
      ? mlAudit.china_received
      : chinaBalance && chinaDelivered
      ? {
          ctn: Math.max(chinaBalance.ctn + chinaDelivered.ctn, Math.round(Number(whDoc?.chinaReceivedQty ?? 0))),
          cbm: r3(Math.max(chinaBalance.cbm + chinaDelivered.cbm, parseMetricNumber(whDoc?.chinaReceivedVolume ?? 0))),
          kg: r2(Math.max(chinaBalance.kg + chinaDelivered.kg, parseMetricNumber(whDoc?.chinaReceivedWeight ?? 0))),
        }
      : null;

    const containerHistory = shipments.map((s) => {
      const cd = s.container ? cMap.get(String(s.container).toLowerCase()) : null;
      return {
        container: String(s.container || 'Unassigned'),
        container_number: String(s.containerNumber || cd?.containerNumber || ''),
        loading_date: String(s.loadingDate || cd?.loadingDate || s.date || ''),
        eta: String(cd?.eta || s.eta || cd?.destinationDate || s.destinationDate || ''),
        delivery_date: String(s.deliveryDate || cd?.deliveryDate || ''),
        is_delivered: Boolean(s.isDelivered || cd?.isDelivered || /deliver/i.test(String(cd?.status || s.status || ''))),
        status: String(cd?.status || s.status || 'Loaded'),
        cartons: Math.round(parseMetricNumber(s.quantity)),
        cbm: r3(parseMetricNumber(s.volume)),
        weight_kg: r2(parseMetricNumber(s.weight)),
      };
    });

    const frozenLocks = frozenPlans.map((fp) => {
      const matched = (fp.items || []).filter((it: any) => rx.test(String(it.receipt || '')));
      return {
        freeze_id: fp.freeze_id,
        plan_name: fp.plan_name,
        warehouse: fp.warehouse,
        frozen_at: fp.frozen_at,
        cartons: matched.reduce((s: number, it: any) => s + Number(it.loaded_cartons || 0), 0),
        cbm: r3(matched.reduce((s: number, it: any) => s + Number(it.loaded_cbm || 0), 0)),
        weight_kg: r2(matched.reduce((s: number, it: any) => s + Number(it.loaded_weight_kg || 0), 0)),
      };
    });

    return NextResponse.json({
      success: true,
      receipt_summary: {
        receipt: String(whDoc?.receipt || shipments[0]?.receipt || receipt),
        warehouse: toCanonicalWarehouse(whDoc?.warehouse || 'RS-21'),
        date: String(whDoc?.date || ''),
        party: String(whDoc?.party || ''),
        main_marka: String(whDoc?.mainMarka || ''),
        sub_marka: String(whDoc?.subMarka || ''),
        commodity: String(whDoc?.english || whDoc?.commodity || shipments[0]?.english || shipments[0]?.commodity || ''),
        status: String(whDoc?.status || ''),
        stockstatus: String(whDoc?.stockstatus || ''),
        china_synced: hasChinaSync,
        china_status: !hasChinaSync
          ? 'Not Synced'
          : whDoc.chinaStockState === 1
            ? 'China Dispatched'
            : 'China In-Stock',
        last_china_sync_at: whDoc?.lastChinaSyncAt ? new Date(whDoc.lastChinaSyncAt).toISOString() : null,
      },
      db_totals: {
        received: dbReceived,
        loaded_in_containers: dbLoaded,
        balance_in_db: dbBalance,
      },
      china_totals: hasChinaSync
        ? {
            received: chinaReceived,
            delivered: chinaDelivered,
            balance: chinaBalance,
          }
        : null,
      comparison: chinaReceived && chinaDelivered && chinaBalance
        ? {
            diff_received: {
              ctn: chinaReceived.ctn - dbReceived.ctn,
              cbm: r3(chinaReceived.cbm - dbReceived.cbm),
              kg: r2(chinaReceived.kg - dbReceived.kg),
            },
            diff_delivered_vs_loaded: {
              ctn: chinaDelivered.ctn - dbLoaded.ctn,
              cbm: r3(chinaDelivered.cbm - dbLoaded.cbm),
              kg: r2(chinaDelivered.kg - dbLoaded.kg),
            },
            diff_balance: {
              ctn: chinaBalance.ctn - dbBalance.ctn,
              cbm: r3(chinaBalance.cbm - dbBalance.cbm),
              kg: r2(chinaBalance.kg - dbBalance.kg),
            },
          }
        : null,
      ml_audit: mlAudit
        ? {
            is_verified_for_loading: mlAudit.is_verified_for_loading,
            exception_category: mlAudit.exception_category,
            severity: mlAudit.severity,
            ml_anomaly_score: mlAudit.ml_anomaly_score,
            ml_confidence_pct: mlAudit.ml_confidence_pct,
            ml_diagnosis: mlAudit.ml_diagnosis,
            recommended_action: mlAudit.recommended_action,
            hard_rule_violations: mlAudit.hard_rule_violations,
          }
        : null,
      container_history: containerHistory,
      frozen_locks: frozenLocks,
      mismatches: mismatches.map((m) => ({
        type: m.mismatchType,
        status: m.status,
        summary: m.diffSummary,
        detected_at: m.detectedAt,
        resolved_at: m.resolvedAt || null,
        resolved_by: m.resolvedBy || '',
      })),
      db_history: [
        ...(whDoc
          ? [
              {
                event: 'Receipt Received in DB Warehouse',
                date: whDoc.date || (whDoc.uploadedAt ? new Date(whDoc.uploadedAt).toISOString().slice(0, 10) : ''),
                timestamp: whDoc.uploadedAt || whDoc.createdAt || null,
                details: `${dbReceived.ctn} ctn · ${dbReceived.cbm.toFixed(2)} m³ · ${Math.round(dbReceived.kg)} kg (${toCanonicalWarehouse(whDoc.warehouse || '') || whDoc.warehouse || 'WH'}${whDoc.uploadBatchId ? ` • Batch ${whDoc.uploadBatchId}` : ''})`,
                actor: whDoc.lastModifiedBy || 'System Upload',
                type: 'RECEIVED',
              },
            ]
          : []),
        ...containerHistory.map((c) => ({
          event: c.is_delivered ? `Delivered via ${c.container}` : `Loaded in Container ${c.container}`,
          date: c.delivery_date || c.loading_date || '',
          timestamp: null,
          details: `${c.cartons} ctn · ${c.cbm.toFixed(2)} m³ · ${Math.round(c.weight_kg)} kg (${c.status}${c.eta ? ` • ETA ${c.eta}` : ''})`,
          actor: 'Loading / Shipment',
          type: c.is_delivered ? 'DELIVERED' : 'LOADED',
        })),
        ...(whDoc?.unloadedAt
          ? [
              {
                event: 'Unloaded / Adjusted in DB',
                date: new Date(whDoc.unloadedAt).toISOString().slice(0, 10),
                timestamp: whDoc.unloadedAt,
                details: whDoc.unloadRemarks || 'Container unload recorded',
                actor: whDoc.unloadedBy || 'Staff',
                type: 'UNLOAD',
              },
            ]
          : []),
        ...editLogs.map((e: any) => ({
          event: `${e.action} ${e.entityType}`,
          date: e.timestamp ? new Date(e.timestamp).toISOString().slice(0, 10) : '',
          timestamp: e.timestamp || null,
          details: e.description || '',
          actor: e.username ? `${e.username} (${e.role || 'staff'})` : 'Staff',
          type: 'EDIT_LOG',
        })),
      ],
      china_history: [
        ...(hasChinaSync
          ? [
              {
                event: whDoc?.chinaStockState === 1 ? 'China Warehouse: Dispatched' : 'China Warehouse: In-Stock Sync',
                date: whDoc?.lastChinaSyncAt ? new Date(whDoc.lastChinaSyncAt).toISOString().slice(0, 10) : '',
                timestamp: whDoc?.lastChinaSyncAt || null,
                details: chinaTotalsSafe(chinaReceived, chinaDelivered, chinaBalance),
                status: whDoc?.chinaStockState === 1 ? 'DISPATCHED' : 'IN_STOCK',
              },
            ]
          : []),
        ...mismatches.map((m: any) => ({
          event: `China Sync ${m.mismatchType || 'Mismatch'}`,
          date: m.detectedAt ? new Date(m.detectedAt).toISOString().slice(0, 10) : '',
          timestamp: m.detectedAt || null,
          details: m.diffSummary || '',
          status: m.status || 'PENDING',
          resolved_at: m.resolvedAt || null,
          resolved_by: m.resolvedBy || '',
        })),
        ...exceptionLogs.map((ex: any) => ({
          event: `Exception: ${ex.exceptionType || 'AUDIT'}`,
          date: ex.lastDetectedAt ? new Date(ex.lastDetectedAt).toISOString().slice(0, 10) : '',
          timestamp: ex.lastDetectedAt || ex.firstDetectedAt || null,
          details: `Recv ${ex.received?.ctn ?? 0} ctn, Load ${ex.loaded?.ctn ?? 0} ctn, Avail ${ex.availableToLoad?.ctn ?? 0} ctn${ex.resolutionNotes ? ` • ${ex.resolutionNotes}` : ''}`,
          status: ex.status || 'UNRESOLVED',
          resolved_at: ex.resolvedAt || null,
          resolved_by: ex.resolvedBy || '',
        })),
      ],
    });
  } catch (error: any) {
    console.error('[GET /api/warehouse/receipt-history] Error:', error);
    return NextResponse.json(
      { error: error?.message || 'Failed to load receipt history' },
      { status: 500 }
    );
  }
}
