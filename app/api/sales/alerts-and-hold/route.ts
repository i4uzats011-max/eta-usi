import { NextRequest, NextResponse } from 'next/server';
import { connectToDatabase } from '@/lib/mongodb';
import { getAdminTokenFromRequest, verifyAdminToken, AdminPayload } from '@/lib/auth';
import WarehouseReceipt from '@/models/WarehouseReceipt';
import SalesHeadAlertRule from '@/models/SalesHeadAlertRule';
import {
  classifySpecialLoadingGoods,
  ensureDefaultSalesHeadAlertRules,
  learnCopyItemMlPriors,
} from '@/lib/copyItemMlAndAlerts';
import { triggerLiveLoadingPlanRecalculation } from '@/lib/warehouseLoadingHook';
import { toCanonicalWarehouse } from '@/lib/chinaWarehouseClient';
import { parseMetricNumber } from '@/lib/metricUtils';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

function getSessionUser(req: NextRequest): AdminPayload | null {
  const token = getAdminTokenFromRequest(req);
  if (!token) return null;
  return verifyAdminToken(token);
}

function canViewAlertsAndHold(user: AdminPayload | null): boolean {
  if (!user) return false;
  return ['sales_head', 'sales_person', 'clearance_user', 'operations_head', 'admin', 'developer', 'staff'].includes(
    user.role
  );
}

function canManageAlertRules(user: AdminPayload | null): boolean {
  if (!user) return false;
  return ['sales_head', 'admin', 'developer'].includes(user.role);
}

function canPlaceLoadingHold(user: AdminPayload | null): boolean {
  if (!user) return false;
  // Employee view ('staff') and 'sales_person' CANNOT place loading holds
  return ['sales_head', 'clearance_user', 'operations_head', 'admin', 'developer'].includes(user.role);
}

/**
 * STRICT Release / Unhold Ownership Check:
 *   - Held by Sales Head (or salesStatus === 'Hold') => ONLY Sales Head (or developer) can release!
 *   - Held by Clearance User / Loader => ONLY that EXACT same username (or developer) can release!
 *   - Staff (Employee View) can NEVER hold or release.
 */
function canReleaseLoadingHold(
  user: AdminPayload | null,
  doc: {
    loadingHold?: boolean;
    loadingHoldBy?: string;
    loadingHoldByRole?: string;
    salesStatus?: string;
    holdUpdatedBy?: string;
  }
): { allowed: boolean; reason?: string } {
  if (!user) return { allowed: false, reason: 'Authentication required.' };
  if (user.role === 'staff' || user.role === 'sales_person') {
    return { allowed: false, reason: 'View-only login cannot release loading holds.' };
  }
  if (user.role === 'developer') return { allowed: true };

  const actorUsername = String(user.username || user.name || '').trim().toLowerCase();
  const holdRole = String(doc.loadingHoldByRole || (doc.salesStatus === 'Hold' ? 'sales_head' : '')).trim().toLowerCase();
  const holdBy = String(doc.loadingHoldBy || doc.holdUpdatedBy || '').trim().toLowerCase();

  if (holdRole === 'sales_head' || doc.salesStatus === 'Hold') {
    if (user.role === 'sales_head') return { allowed: true };
    return {
      allowed: false,
      reason: `Held by Sales Head (${doc.loadingHoldBy || doc.holdUpdatedBy || 'Sales Head'}). ONLY Sales Head can release this hold.`,
    };
  }

  if (holdRole === 'clearance_user' || holdRole === 'operations_head') {
    if (user.role === holdRole && holdBy && actorUsername === holdBy) {
      return { allowed: true };
    }
    return {
      allowed: false,
      reason: `Held by ${doc.loadingHoldBy || 'Clearance User'}. ONLY the same user (${doc.loadingHoldBy || 'owner'}) can release this hold.`,
    };
  }

  if (holdRole === 'admin') {
    if (user.role === 'admin' || user.role === 'sales_head') return { allowed: true };
    return { allowed: false, reason: 'Held by Admin. Only Admin or Sales Head can release this hold.' };
  }

  // Fallback: exact owner or sales_head
  if ((holdBy && actorUsername === holdBy) || user.role === 'sales_head') {
    return { allowed: true };
  }
  return { allowed: false, reason: 'You do not have permission to release this loading hold.' };
}

/**
 * GET /api/sales/alerts-and-hold
 * Returns:
 *   - rules: Active & inactive SalesHeadAlertRule entries (ITEM_CATEGORY & MARKA_RISK)
 *   - alerts: Live open warehouse receipts triggering any alert rule OR Copy-Item ML (>=35%)
 *   - holding_list: All receipts currently on Hold for Loading (with owner role, username, and can_release flag for current user)
 *   - copy_ml_summary: Trained Copy-Item ML stats (scanned receipts, confirmed /CP markas, confirmed & possible copy counts)
 *   - open_receipts: Compact list of open receipts so Sales Head / Clearance User can place a hold in 1 click
 */
export async function GET(req: NextRequest) {
  const user = getSessionUser(req);
  if (!canViewAlertsAndHold(user)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  try {
    await connectToDatabase();
    const [rules, copyPriors, openDocs] = await Promise.all([
      ensureDefaultSalesHeadAlertRules(),
      learnCopyItemMlPriors(),
      WarehouseReceipt.find({
        $or: [
          { loadingHold: true },
          { salesStatus: 'Hold' },
          {
            quantity: { $gt: 0 },
            isDelivered: { $ne: true },
            status: { $nin: ['Delivered', 'Fully Loaded'] },
            stockstatus: { $nin: ['Delivered', 'Dispatched', 'Out of Stock'] },
            remainingQuantity: { $gt: 0 },
          },
        ],
      })
        .select(
          'receipt warehouse date party mainMarka subMarka commodity english chinese quantity remainingQuantity volume remainingVolume weight remainingWeight remarks notes bisRequired salesStatus holdReason holdUpdatedBy holdUpdatedAt loadingHold loadingHoldReason loadingHoldBy loadingHoldByRole loadingHoldAt restrictedApprovedBySalesHead restrictedApprovedBy salesAlertAcknowledged salesAlertAcknowledgedBy salesAlertAcknowledgedAt'
        )
        .sort({ _id: -1 })
        .limit(1200)
        .allowDiskUse(true)
        .lean(),
    ]);

    const alerts: any[] = [];
    const holdingList: any[] = [];
    const openReceipts: any[] = [];
    let confirmedCopyCount = 0;
    let possibleCopyCount = 0;
    let restrictedCount = 0;

    for (const doc of openDocs as any[]) {
      const rNo = String(doc.receipt || '').trim();
      if (!rNo) continue;
      const wh = toCanonicalWarehouse(doc.warehouse || 'RS-21');
      const remCtn = Math.max(0, Math.round(Number(doc.remainingQuantity ?? doc.quantity ?? 0)));
      const remCbm = Math.round(parseMetricNumber(doc.remainingVolume || doc.volume) * 100) / 100;
      const remWt = Math.round(parseMetricNumber(doc.remainingWeight || doc.weight));

      const cls = classifySpecialLoadingGoods(doc, rules, copyPriors);
      if (cls.copy_ml.copy_verdict === 'CONFIRMED_COPY') confirmedCopyCount++;
      else if (cls.copy_ml.copy_verdict === 'POSSIBLE_COPY') possibleCopyCount++;
      if (cls.is_restricted_block && !doc.restrictedApprovedBySalesHead) restrictedCount++;

      const isHeld = Boolean(doc.loadingHold) || doc.salesStatus === 'Hold';
      const releaseCheck = canReleaseLoadingHold(user, doc);

      if (isHeld) {
        holdingList.push({
          receipt_id: String(doc._id),
          receipt: rNo,
          warehouse: wh,
          date: String(doc.date || ''),
          party: String(doc.party || doc.mainMarka || ''),
          main_marka: String(doc.mainMarka || ''),
          commodity: String(doc.english || doc.commodity || ''),
          cartons: remCtn,
          cbm: remCbm,
          weight_kg: remWt,
          hold_reason: String(doc.loadingHoldReason || doc.holdReason || 'Held for loading'),
          held_by: String(doc.loadingHoldBy || doc.holdUpdatedBy || 'Sales Head'),
          held_by_role: String(doc.loadingHoldByRole || (doc.salesStatus === 'Hold' ? 'sales_head' : 'sales_head')),
          held_at: doc.loadingHoldAt || doc.holdUpdatedAt || null,
          can_release: releaseCheck.allowed,
          release_blocked_reason: releaseCheck.reason || '',
          copy_probability_pct: cls.copy_ml.copy_probability_pct,
          matched_groups: cls.matched_groups,
        });
      }

      const showAcknowledged = new URL(req.url).searchParams.get('showAcknowledged') === 'true';
      if (
        (!doc.salesAlertAcknowledged || showAcknowledged) &&
        (cls.matched_rules.length > 0 ||
          cls.is_restricted_block ||
          cls.is_copy_shoes_alert ||
          cls.copy_ml.copy_probability_pct >= 35)
      ) {
        alerts.push({
          receipt_id: String(doc._id),
          receipt: rNo,
          warehouse: wh,
          date: String(doc.date || ''),
          party: String(doc.party || doc.mainMarka || ''),
          main_marka: String(doc.mainMarka || ''),
          sub_marka: String(doc.subMarka || ''),
          commodity: String(doc.english || doc.commodity || ''),
          cartons: remCtn,
          cbm: remCbm,
          weight_kg: remWt,
          is_held: isHeld,
          is_acknowledged: Boolean(doc.salesAlertAcknowledged),
          acknowledged_by: String(doc.salesAlertAcknowledgedBy || ''),
          held_by: isHeld ? String(doc.loadingHoldBy || doc.holdUpdatedBy || 'Sales Head') : '',
          held_by_role: isHeld ? String(doc.loadingHoldByRole || 'sales_head') : '',
          can_release: isHeld ? releaseCheck.allowed : false,
          is_restricted_block: cls.is_restricted_block,
          restricted_approved: Boolean(doc.restrictedApprovedBySalesHead),
          is_copy_shoes_alert: cls.is_copy_shoes_alert,
          is_last_priority: cls.is_last_priority,
          matched_groups: cls.matched_groups,
          matched_rules: cls.matched_rules,
          copy_probability_pct: cls.copy_ml.copy_probability_pct,
          copy_verdict: cls.copy_ml.copy_verdict,
          has_cp_marka: cls.copy_ml.has_cp_marka,
          copy_reasons: cls.copy_ml.copy_reasons,
          severity: cls.is_restricted_block
            ? 'RESTRICTED'
            : cls.is_copy_shoes_alert || cls.copy_ml.copy_verdict === 'CONFIRMED_COPY'
              ? 'HIGH_RISK'
              : cls.matched_rules.some((r) => r.severity === 'RESTRICTED')
                ? 'RESTRICTED'
                : cls.matched_rules.some((r) => r.severity === 'HIGH_RISK')
                  ? 'HIGH_RISK'
                  : 'WATCH',
        });
      }

      if (!isHeld && remCtn > 0) {
        openReceipts.push({
          receipt_id: String(doc._id),
          receipt: rNo,
          warehouse: wh,
          main_marka: String(doc.mainMarka || ''),
          party: String(doc.party || ''),
          commodity: String(doc.english || doc.commodity || ''),
          cartons: remCtn,
          cbm: remCbm,
          copy_probability_pct: cls.copy_ml.copy_probability_pct,
        });
      }
    }

    const sevRank: Record<string, number> = { RESTRICTED: 0, HIGH_RISK: 1, WATCH: 2 };
    alerts.sort((a, b) => {
      const sr = (sevRank[a.severity] ?? 9) - (sevRank[b.severity] ?? 9);
      if (sr !== 0) return sr;
      return b.copy_probability_pct - a.copy_probability_pct;
    });

    return NextResponse.json({
      success: true,
      current_user: {
        username: user?.username || user?.name || user?.role || '',
        role: user?.role || '',
        can_manage_rules: canManageAlertRules(user),
        can_place_hold: canPlaceLoadingHold(user),
      },
      rules,
      alerts,
      holding_list: holdingList,
      open_receipts: openReceipts.slice(0, 300),
      copy_ml_summary: {
        total_scanned: copyPriors.totalReceiptsScanned,
        historical_cp_count: copyPriors.totalConfirmedCpHistory,
        known_cp_markas: Object.keys(copyPriors.knownCpMarkaRates).length,
        active_confirmed_copy: confirmedCopyCount,
        active_possible_copy: possibleCopyCount,
        active_restricted: restrictedCount,
      },
    });
  } catch (error: any) {
    console.error('[GET /api/sales/alerts-and-hold] Error:', error);
    return NextResponse.json(
      { error: error?.message || 'Failed to load Sales Head alerts & holding list' },
      { status: 500 }
    );
  }
}

/**
 * POST /api/sales/alerts-and-hold
 * Actions:
 *   - 'add_rule' / 'toggle_rule' / 'delete_rule' (Sales Head / Admin / Developer ONLY)
 *   - 'hold_receipt' (Sales Head / Clearance User / Operations Head / Admin / Developer — NEVER Staff)
 *   - 'release_receipt' (STRICT OWNER CHECK: Sales Head holds -> Sales Head only; Clearance User holds -> same user only!)
 *   - 'approve_restricted' (Sales Head / Admin / Developer ONLY)
 */
export async function POST(req: NextRequest) {
  const user = getSessionUser(req);
  if (!user) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  try {
    await connectToDatabase();
    const body = await req.json().catch(() => ({}));
    const action = String(body?.action || '').trim().toLowerCase();
    const actorName = String(user.username || user.name || user.role || 'user').trim();

    if (action === 'add_rule') {
      if (!canManageAlertRules(user)) {
        return NextResponse.json({ error: 'Only Sales Head or Admin can add alert rules.' }, { status: 403 });
      }
      const ruleType = body?.ruleType === 'MARKA_RISK' ? 'MARKA_RISK' : 'ITEM_CATEGORY';
      const name = String(body?.name || '').trim();
      const rawKws = Array.isArray(body?.keywords)
        ? body.keywords
        : String(body?.keywords || '')
            .split(/[,;\n]+/)
            .map((s) => s.trim())
            .filter(Boolean);
      if (!name || rawKws.length === 0) {
        return NextResponse.json({ error: 'Rule name and at least one keyword/marka are required.' }, { status: 400 });
      }
      const severity = ['RESTRICTED', 'HIGH_RISK', 'WATCH'].includes(String(body?.severity || '').toUpperCase())
        ? String(body.severity).toUpperCase()
        : 'HIGH_RISK';

      const created = await SalesHeadAlertRule.create({
        ruleType,
        name,
        keywords: rawKws,
        severity,
        blockAutoLoading: Boolean(body?.blockAutoLoading) || severity === 'RESTRICTED',
        lastPriorityLoading: body?.lastPriorityLoading !== false,
        active: true,
        notes: String(body?.notes || '').trim(),
        createdBy: actorName,
      });

      triggerLiveLoadingPlanRecalculation('sales_head_alert_rule_added');
      return NextResponse.json({ success: true, message: `Added ${ruleType === 'MARKA_RISK' ? 'Marka' : 'Item'} Alert rule "${name}".`, rule: created });
    }

    if (action === 'toggle_rule') {
      if (!canManageAlertRules(user)) {
        return NextResponse.json({ error: 'Only Sales Head or Admin can update alert rules.' }, { status: 403 });
      }
      const ruleId = String(body?.ruleId || '').trim();
      if (!ruleId) return NextResponse.json({ error: 'ruleId is required.' }, { status: 400 });
      const rule: any = await SalesHeadAlertRule.findById(ruleId);
      if (!rule) return NextResponse.json({ error: 'Alert rule not found.' }, { status: 404 });
      rule.active = !rule.active;
      await rule.save();
      triggerLiveLoadingPlanRecalculation('sales_head_alert_rule_toggled');
      return NextResponse.json({ success: true, message: `${rule.active ? 'Enabled' : 'Disabled'} rule "${rule.name}".` });
    }

    if (action === 'update_rule') {
      if (!canManageAlertRules(user)) {
        return NextResponse.json({ error: 'Only Sales Head or Admin can edit alert rules.' }, { status: 403 });
      }
      const ruleId = String(body?.ruleId || '').trim();
      const name = String(body?.name || '').trim();
      const rawKws = Array.isArray(body?.keywords)
        ? body.keywords
        : String(body?.keywords || '')
            .split(/[,;\n]+/)
            .map((s) => s.trim())
            .filter(Boolean);
      if (!ruleId || !name || rawKws.length === 0) {
        return NextResponse.json({ error: 'ruleId, name, and keywords are required.' }, { status: 400 });
      }
      const severity = ['RESTRICTED', 'HIGH_RISK', 'WATCH'].includes(String(body?.severity || '').toUpperCase())
        ? String(body.severity).toUpperCase()
        : 'HIGH_RISK';
      await SalesHeadAlertRule.updateOne(
        { _id: ruleId },
        {
          $set: {
            name,
            keywords: rawKws,
            severity,
            blockAutoLoading: severity === 'RESTRICTED' || Boolean(body?.blockAutoLoading),
          },
        }
      );
      triggerLiveLoadingPlanRecalculation('sales_head_alert_rule_updated');
      return NextResponse.json({ success: true, message: `Updated alert rule "${name}".` });
    }

    if (action === 'delete_rule') {
      if (!canManageAlertRules(user)) {
        return NextResponse.json({ error: 'Only Sales Head or Admin can delete alert rules.' }, { status: 403 });
      }
      const ruleId = String(body?.ruleId || '').trim();
      if (!ruleId) return NextResponse.json({ error: 'ruleId is required.' }, { status: 400 });
      await SalesHeadAlertRule.deleteOne({ _id: ruleId });
      triggerLiveLoadingPlanRecalculation('sales_head_alert_rule_deleted');
      return NextResponse.json({ success: true, message: 'Alert rule removed.' });
    }

    if (action === 'hold_receipt') {
      if (!canPlaceLoadingHold(user)) {
        return NextResponse.json(
          { error: 'Only Sales Head or Clearance User (Loader) can put goods on Hold for Loading.' },
          { status: 403 }
        );
      }
      const receipt = String(body?.receipt || '').trim();
      const reason = String(body?.reason || '').trim() || `Held for loading by ${actorName}`;
      if (!receipt) return NextResponse.json({ error: 'Receipt number is required.' }, { status: 400 });

      const doc: any = await WarehouseReceipt.findOne({ receipt }).lean();
      if (!doc) return NextResponse.json({ error: `Receipt ${receipt} not found.` }, { status: 404 });

      // Do not overwrite an existing Sales Head hold by another role
      if ((doc.loadingHold || doc.salesStatus === 'Hold') && doc.loadingHoldByRole === 'sales_head' && user.role !== 'sales_head' && user.role !== 'developer') {
        return NextResponse.json(
          { error: `Receipt #${receipt} is already held by Sales Head (${doc.loadingHoldBy || 'Sales Head'}).` },
          { status: 409 }
        );
      }

      const roleTag = user.role === 'sales_head' ? 'sales_head' : user.role;
      await WarehouseReceipt.updateOne(
        { _id: doc._id },
        {
          $set: {
            loadingHold: true,
            loadingHoldReason: reason,
            loadingHoldBy: actorName,
            loadingHoldByRole: roleTag,
            loadingHoldAt: new Date(),
            loadingHoldPermissionReleased: false,
            ...(user.role === 'sales_head'
              ? { salesStatus: 'Hold', holdReason: reason, holdUpdatedBy: actorName, holdUpdatedAt: new Date() }
              : {}),
          },
        }
      );

      triggerLiveLoadingPlanRecalculation(`loading_hold_${roleTag}`);
      return NextResponse.json({
        success: true,
        message: `Receipt #${receipt} put on HOLD for Loading by ${actorName} (${roleTag}). It is now blocked from all loading plans until released by you.`,
      });
    }

    if (action === 'release_receipt') {
      const receipt = String(body?.receipt || '').trim();
      const releaseNote = String(body?.note || '').trim() || `Released with permission by ${actorName}`;
      if (!receipt) return NextResponse.json({ error: 'Receipt number is required.' }, { status: 400 });

      const doc: any = await WarehouseReceipt.findOne({ receipt }).lean();
      if (!doc) return NextResponse.json({ error: `Receipt ${receipt} not found.` }, { status: 404 });

      const check = canReleaseLoadingHold(user, doc);
      if (!check.allowed) {
        return NextResponse.json({ error: check.reason || 'Permission denied.' }, { status: 403 });
      }

      await WarehouseReceipt.updateOne(
        { _id: doc._id },
        {
          $set: {
            loadingHold: false,
            loadingHoldPermissionReleased: true,
            loadingHoldReleasedBy: actorName,
            loadingHoldReleasedAt: new Date(),
            loadingHoldReleaseNote: releaseNote,
            ...(doc.salesStatus === 'Hold' ? { salesStatus: 'Normal' } : {}),
          },
        }
      );

      triggerLiveLoadingPlanRecalculation('loading_hold_released');
      return NextResponse.json({
        success: true,
        message: `Released Loading Hold on #${receipt} with permission (${actorName}). Now eligible for Loading Plan.`,
      });
    }

    if (action === 'acknowledge_alert') {
      if (!canManageAlertRules(user)) {
        return NextResponse.json({ error: 'Only Sales Head or Admin can dismiss alerts.' }, { status: 403 });
      }
      const receipt = String(body?.receipt || '').trim();
      if (!receipt) return NextResponse.json({ error: 'Receipt number is required.' }, { status: 400 });
      const ack = body?.acknowledged !== false;
      await WarehouseReceipt.updateOne(
        { receipt },
        {
          $set: {
            salesAlertAcknowledged: ack,
            salesAlertAcknowledgedBy: actorName,
            salesAlertAcknowledgedAt: ack ? new Date() : null,
          },
        }
      );
      return NextResponse.json({
        success: true,
        message: ack
          ? `Alert for #${receipt} marked OK & removed from active alerts.`
          : `Alert for #${receipt} restored to active alerts.`,
      });
    }

    if (action === 'approve_restricted') {
      if (!canManageAlertRules(user)) {
        return NextResponse.json(
          { error: 'Only Sales Head or Admin can approve restricted goods (Lighter Parts / Sex Toys) for loading.' },
          { status: 403 }
        );
      }
      const receipt = String(body?.receipt || '').trim();
      if (!receipt) return NextResponse.json({ error: 'Receipt number is required.' }, { status: 400 });
      const approve = body?.approve !== false;

      await WarehouseReceipt.updateOne(
        { receipt },
        {
          $set: {
            restrictedApprovedBySalesHead: approve,
            restrictedApprovedBy: actorName,
            restrictedApprovedAt: new Date(),
          },
        }
      );
      triggerLiveLoadingPlanRecalculation('restricted_approval_updated');
      return NextResponse.json({
        success: true,
        message: approve
          ? `Approved restricted receipt #${receipt} for loading (Sales Head permission granted).`
          : `Revoked restricted approval on #${receipt} — blocked from loading.`,
      });
    }

    return NextResponse.json({ error: `Unknown action: ${action}` }, { status: 400 });
  } catch (error: any) {
    console.error('[POST /api/sales/alerts-and-hold] Error:', error);
    return NextResponse.json(
      { error: error?.message || 'Action failed' },
      { status: 500 }
    );
  }
}
