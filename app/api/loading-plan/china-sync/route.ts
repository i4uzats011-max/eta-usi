import { NextRequest, NextResponse } from 'next/server';
import { connectToDatabase } from '@/lib/mongodb';
import { isClearanceUserAuthenticated, isSalesHeadAuthenticated, isStaffOrAdminAuthenticated } from '@/lib/auth';
import { runChinaWarehouseSync } from '@/lib/chinaSyncEngine';
import { tuneChinaSyncProcessMlModel } from '@/lib/chinaSyncMlModel';
import { trainStockBalanceMlModel } from '@/lib/stockBalanceMlEngine';
import DraftLoadingPlan from '@/models/DraftLoadingPlan';
import WarehouseReceipt from '@/models/WarehouseReceipt';
import ChinaSyncMismatch from '@/models/ChinaSyncMismatch';
import InventoryExceptionLog from '@/models/InventoryExceptionLog';
import {
  acceptChinaStatusForReceipt,
  buildChinaVsDbExceptions,
  fetchTrueAvailableWarehouseInventory,
  generateLiveContainerLoadingPlan,
  listFrozenPlans,
} from '@/lib/loadingOptimizer';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

async function recomputeWithExistingPrefs(triggerSource: string) {
  const existing: any = await DraftLoadingPlan.findOne({ plan_key: 'draft_loading_plan' }).lean().catch(() => null);
  const plan = await generateLiveContainerLoadingPlan({
    include_receipts: Array.isArray(existing?.include_receipts) ? existing.include_receipts : [],
    exclude_receipts: Array.isArray(existing?.exclude_receipts) ? existing.exclude_receipts : [],
    include_markas: Array.isArray(existing?.include_markas) ? existing.include_markas : [],
    exclude_markas: Array.isArray(existing?.exclude_markas) ? existing.exclude_markas : [],
    warehouse_filter: Array.isArray(existing?.warehouse_filter) ? existing.warehouse_filter : [],
    mix_warehouses: Boolean(existing?.mix_warehouses),
    split_mode: existing?.split_mode || 'EXCEPTION_ONLY',
    target_cbm: Number(existing?.target_cbm) > 0 ? Number(existing.target_cbm) : undefined,
    max_weight_kg: Number(existing?.max_weight_kg) > 0 ? Number(existing.max_weight_kg) : undefined,
    strict_target_cbm: existing?.strict_target_cbm !== false,
    goods_order_mode: existing?.goods_order_mode || 'LIFO_RECENT',
    recent_days_only: Number(existing?.recent_days_only || 0),
    china_synced_only: existing?.china_synced_only !== false,
    include_rnf_receipts: Boolean(existing?.include_rnf_receipts),
    trigger_source: triggerSource,
    persist_draft: true,
  });

  const [stock, frozenPlans, chinaAudit] = await Promise.all([
    fetchTrueAvailableWarehouseInventory({
      china_synced_only: plan.china_synced_only,
      include_rnf_receipts: plan.include_rnf_receipts,
      recent_days_only: plan.recent_days_only,
    }),
    listFrozenPlans(),
    buildChinaVsDbExceptions(),
  ]);

  return { plan, stock, frozenPlans, chinaAudit };
}

/**
 * POST /api/loading-plan/china-sync
 * Actions:
 *   - 'sync_all' (default): Fetches live status from China Warehouse APIs (RS-21, AS-14, YW-55),
 *     updates all DB receipts with China's latest In-Stock / Delivered state, highlights every
 *     China WH vs DB Warehouse difference as an exception, and recalculates the Loading Plan!
 *   - 'accept_china': Resolves a specific receipt exception by syncing DB to match China Warehouse.
 *   - 'accept_all_china_dispatched': Batch-marks all CHINA_DISPATCHED_DB_OPEN receipts as Dispatched / 0 balance.
 */
export async function POST(req: NextRequest) {
  if (!isStaffOrAdminAuthenticated(req) && !isClearanceUserAuthenticated(req) && !isSalesHeadAuthenticated(req)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  try {
    await connectToDatabase();
    const body = await req.json().catch(() => ({}));
    const action = String(body?.action || 'sync_all').trim().toLowerCase();

    let syncResult: any = null;
    let actionMessage = '';

    if (action === 'update_and_verify_receipt') {
      const receipt = String(body?.receipt || '').trim();
      if (!receipt) {
        return NextResponse.json({ error: 'Receipt number is required.' }, { status: 400 });
      }
      const remCtn = Math.max(0, Math.round(Number(body?.cartons ?? 0)));
      const remCbm = Math.max(0, Math.round(Number(body?.cbm ?? 0) * 1000) / 1000);
      const remWt = Math.max(0, Math.round(Number(body?.weight_kg ?? 0) * 100) / 100);
      const isDispatched = remCtn <= 0;

      const doc: any = await WarehouseReceipt.findOne({ receipt }).lean();
      if (!doc) {
        return NextResponse.json({ error: `Receipt ${receipt} not found.` }, { status: 404 });
      }
      const nextOrigQty = Math.max(remCtn, Number(doc.quantity || 0));
      const nextLoadedQty = Math.max(0, nextOrigQty - remCtn);

      await WarehouseReceipt.updateOne(
        { _id: doc._id },
        {
          $set: {
            quantity: nextOrigQty,
            loadedQuantity: nextLoadedQty,
            remainingQuantity: remCtn,
            remainingVolume: remCbm,
            remainingWeight: remWt,
            ...(Number(doc.volume || 0) <= 0 && remCbm > 0 ? { volume: String(remCbm) } : {}),
            ...(Number(doc.weight || 0) <= 0 && remWt > 0 ? { weight: String(remWt) } : {}),
            status: isDispatched ? 'Fully Loaded' : nextLoadedQty > 0 ? 'Partially Loaded' : 'Received in Warehouse',
            stockstatus: isDispatched ? 'Dispatched' : nextLoadedQty > 0 ? 'Partially Dispatched' : 'In Stock',
            chinaStockState: isDispatched ? 1 : 0,
            hasMismatch: false,
            lastChinaSyncAt: new Date(),
            isVerified: true,
            verifiedAt: new Date(),
          },
        }
      );

      await Promise.all([
        ChinaSyncMismatch.updateMany(
          { receipt, status: 'PENDING' },
          {
            $set: {
              status: 'RESOLVED',
              resolutionAction: 'MANUAL',
              resolvedAt: new Date(),
              resolutionNotes: `Updated & verified from Loading Plan (${remCtn} CTN, ${remCbm} m³, ${remWt} kg)`,
            },
          }
        ).catch(() => null),
        InventoryExceptionLog.updateMany(
          { receipt, status: 'UNRESOLVED' },
          {
            $set: {
              status: 'RESOLVED',
              resolvedAt: new Date(),
              resolutionMethod: 'LOADING_PLAN_MANUAL_VERIFY',
              resolutionNotes: `Verified balance: ${remCtn} CTN, ${remCbm} m³, ${remWt} kg`,
            },
          }
        ).catch(() => null),
      ]);

      actionMessage = `Updated & verified #${receipt} (${remCtn} CTN · ${remCbm.toFixed(2)} m³ · ${remWt} kg).`;
    } else if (action === 'accept_china') {
      const receipt = String(body?.receipt || '').trim();
      const mismatchId = String(body?.mismatch_id || '').trim() || undefined;
      const res = await acceptChinaStatusForReceipt({ receipt, mismatch_id: mismatchId });
      actionMessage = res.message;
    } else if (action === 'accept_all_china_dispatched') {
      const updateRes = await WarehouseReceipt.updateMany(
        {
          chinaStockState: 1,
          isDelivered: { $ne: true },
          status: { $nin: ['Delivered', 'Fully Loaded'] },
          remainingQuantity: { $gt: 0 },
        },
        {
          $set: {
            remainingQuantity: 0,
            remainingVolume: 0,
            remainingWeight: 0,
            status: 'Fully Loaded',
            stockstatus: 'Dispatched',
            hasMismatch: false,
            lastChinaSyncAt: new Date(),
          },
        }
      );
      actionMessage = `Synced ${updateRes.modifiedCount || 0} China-delivered receipt(s) to Dispatched / 0 balance in DB.`;
    } else {
      const daysBack = Number.isFinite(Number(body?.days_back)) ? Math.max(3, Math.min(45, Number(body.days_back))) : 21;
      syncResult = await Promise.race([
        runChinaWarehouseSync({ mode: 'sync', warehouse: 'ALL', daysBack }),
        new Promise<any>((resolve) =>
          setTimeout(
            () =>
              resolve({
                success: false,
                timedOut: true,
                details: ['China portal sync exceeded 35s timeout; returning latest verified DB snapshot.'],
              }),
            35000
          )
        ),
      ]);
      actionMessage = syncResult?.timedOut
        ? 'China portal sync timed out — using latest synced DB snapshot.'
        : `Checked ${syncResult?.totalChecked || 0} China WH records (${syncResult?.insertedCount || 0} new, ${syncResult?.matchedCount || 0} updated, ${syncResult?.mismatchCount || 0} mismatches).`;

      // Retrain China Sync ML & 6-Pillar Stock Balance ML models on updated portal & mismatch state (non-blocking)
      tuneChinaSyncProcessMlModel({ iterations: 5, trainedSource: 'loading_plan_china_sync' }).catch(() => null);
      trainStockBalanceMlModel({ iterations: 12, trainedSource: 'loading_plan_china_sync' }).catch(() => null);
    }

    const { plan, stock, frozenPlans, chinaAudit } = await recomputeWithExistingPrefs(`china_sync_${action}`);

    return NextResponse.json({
      success: true,
      action,
      message: actionMessage,
      sync_result: syncResult,
      plan,
      available_receipts: stock.available_receipts,
      unverified_receipts: stock.unverified_receipts,
      available_warehouses: stock.available_warehouses,
      warehouse_totals: stock.warehouse_totals,
      stock_diagnostics: stock.diagnostics,
      frozen_plans: frozenPlans,
      china_sync_audit: chinaAudit,
    });
  } catch (error: any) {
    console.error('[POST /api/loading-plan/china-sync] Error:', error);
    return NextResponse.json(
      { error: error?.message || 'China warehouse sync failed' },
      { status: 500 }
    );
  }
}
