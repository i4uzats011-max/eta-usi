import { NextRequest, NextResponse } from 'next/server';
import { connectToDatabase } from '@/lib/mongodb';
import { isClearanceUserAuthenticated, isStaffOrAdminAuthenticated } from '@/lib/auth';
import DraftLoadingPlan, { GoodsOrderMode, IOptimizedContainerManifest } from '@/models/DraftLoadingPlan';
import { ensureBackgroundChinaSyncAndAudit } from '@/lib/warehouseLoadingHook';
import { learnFromFrozenOrCustomPlan } from '@/lib/loadingPlanMlEngine';
import { bumpAppCacheVersion, cachedAppFetch } from '@/lib/redis';
import {
  buildChinaVsDbExceptions,
  fetchTrueAvailableWarehouseInventory,
  freezeContainerManifest,
  generateLiveContainerLoadingPlan,
  listFrozenPlans,
  markFrozenPlanLoaded,
  MAX_WEIGHT_KG,
  TARGET_CBM,
  unfreezePlan,
} from '@/lib/loadingOptimizer';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

function parseCommonParams(body: any) {
  const include_receipts: string[] = Array.isArray(body?.include_receipts)
    ? body.include_receipts.map((x: any) => String(x || '').trim()).filter(Boolean)
    : [];
  const exclude_receipts: string[] = Array.isArray(body?.exclude_receipts)
    ? body.exclude_receipts.map((x: any) => String(x || '').trim()).filter(Boolean)
    : [];
  const include_markas: string[] = Array.isArray(body?.include_markas)
    ? body.include_markas.map((x: any) => String(x || '').trim()).filter(Boolean)
    : [];
  const exclude_markas: string[] = Array.isArray(body?.exclude_markas)
    ? body.exclude_markas.map((x: any) => String(x || '').trim()).filter(Boolean)
    : [];
  const warehouse_filter: string[] = Array.isArray(body?.warehouse_filter)
    ? body.warehouse_filter.map((x: any) => String(x || '').trim()).filter(Boolean)
    : [];
  const mix_warehouses = Boolean(body?.mix_warehouses);
  const split_mode =
    body?.split_mode === 'NO_SPLIT' || body?.split_mode === 'ALLOW_SPLIT'
      ? body.split_mode
      : 'EXCEPTION_ONLY';
  const target_cbm =
    Number.isFinite(Number(body?.target_cbm)) && Number(body.target_cbm) >= 20 && Number(body.target_cbm) <= 78
      ? Number(body.target_cbm)
      : TARGET_CBM;
  const max_weight_kg =
    Number.isFinite(Number(body?.max_weight_kg)) && Number(body.max_weight_kg) >= 5000 && Number(body.max_weight_kg) <= 32000
      ? Number(body.max_weight_kg)
      : MAX_WEIGHT_KG;
  const strict_target_cbm = body?.strict_target_cbm !== false;
  const only_safe_containers = Boolean(body?.only_safe_containers);
  const safe_containers_count =
    Number.isFinite(Number(body?.safe_containers_count)) && Number(body.safe_containers_count) >= 0
      ? Math.min(10, Math.floor(Number(body.safe_containers_count)))
      : 0;
  const goods_order_mode: GoodsOrderMode =
    body?.goods_order_mode === 'LIFO_RECENT' || body?.goods_order_mode === 'FIFO_OLDEST'
      ? body.goods_order_mode
      : body?.goods_order_mode === 'BALANCED'
        ? 'BALANCED'
        : 'LIFO_RECENT';
  const recent_days_only =
    Number.isFinite(Number(body?.recent_days_only)) && Number(body.recent_days_only) > 0
      ? Math.floor(Number(body.recent_days_only))
      : 0;
  const china_synced_only = body?.china_synced_only !== false;
  const include_rnf_receipts = Boolean(body?.include_rnf_receipts);
  const max_containers =
    Number.isFinite(Number(body?.max_containers)) && Number(body.max_containers) >= 0
      ? Math.floor(Number(body.max_containers))
      : 0;

  const pinned_assignments = Array.isArray(body?.pinned_assignments)
    ? body.pinned_assignments
        .filter((p: any) => p && String(p.receipt || '').trim() && Number(p.container_slot) >= 1)
        .map((p: any) => ({
          receipt: String(p.receipt).trim(),
          warehouse: p.warehouse ? String(p.warehouse).trim() : undefined,
          container_slot: Math.max(1, Math.floor(Number(p.container_slot))),
          loaded_cartons: Number(p.loaded_cartons) > 0 ? Math.round(Number(p.loaded_cartons)) : undefined,
        }))
    : undefined;

  const container_overrides = Array.isArray(body?.container_overrides)
    ? body.container_overrides
        .filter((o: any) => o && Number(o.container_slot) >= 1)
        .map((o: any) => ({
          container_no: o.container_no ? String(o.container_no).trim() : undefined,
          warehouse: o.warehouse ? String(o.warehouse).trim() : undefined,
          container_slot: Math.max(1, Math.floor(Number(o.container_slot))),
          target_cbm:
            Number.isFinite(Number(o.target_cbm)) && Number(o.target_cbm) >= 20 && Number(o.target_cbm) <= 78
              ? Number(o.target_cbm)
              : undefined,
          max_weight_kg:
            Number.isFinite(Number(o.max_weight_kg)) && Number(o.max_weight_kg) >= 5000 && Number(o.max_weight_kg) <= 32000
              ? Math.round(Number(o.max_weight_kg))
              : undefined,
          min_safe_pct:
            Number.isFinite(Number(o.min_safe_pct)) && Number(o.min_safe_pct) >= 0 && Number(o.min_safe_pct) <= 100
              ? Number(o.min_safe_pct)
              : undefined,
          human_suggestion: o.human_suggestion ? String(o.human_suggestion).trim().slice(0, 200) : undefined,
        }))
    : undefined;

  return {
    include_receipts,
    exclude_receipts,
    include_markas,
    exclude_markas,
    pinned_assignments,
    container_overrides,
    warehouse_filter,
    mix_warehouses,
    split_mode: split_mode as 'EXCEPTION_ONLY' | 'NO_SPLIT' | 'ALLOW_SPLIT',
    target_cbm,
    max_weight_kg,
    strict_target_cbm,
    only_safe_containers,
    safe_containers_count,
    goods_order_mode,
    recent_days_only,
    china_synced_only,
    include_rnf_receipts,
    max_containers,
    risk_cap_pct: Number.isFinite(Number(body?.risk_cap_pct)) ? Number(body.risk_cap_pct) : undefined,
    fifo_priority_pct: Number.isFinite(Number(body?.fifo_priority_pct)) ? Number(body.fifo_priority_pct) : undefined,
    fast_customer_pct: Number.isFinite(Number(body?.fast_customer_pct)) ? Number(body.fast_customer_pct) : undefined,
    space_weight_ratio_pct: Number.isFinite(Number(body?.space_weight_ratio_pct))
      ? Number(body.space_weight_ratio_pct)
      : undefined,
    target_density_kg_per_cbm: Number.isFinite(Number(body?.target_density_kg_per_cbm))
      ? Number(body.target_density_kg_per_cbm)
      : undefined,
  };
}

/**
 * GET /api/loading-plan/generate
 * Returns the live pre-computed `draft_loading_plan`, true verified warehouse balance stock,
 * and active Stage-2 `frozen_plans` (In-Process / Sent to China).
 */
export async function GET(req: NextRequest) {
  if (!isStaffOrAdminAuthenticated(req) && !isClearanceUserAuthenticated(req)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  try {
    await connectToDatabase();
    const { searchParams } = new URL(req.url);
    const forceRefresh = searchParams.get('refresh') === '1';

    let plan: any = !forceRefresh
      ? await DraftLoadingPlan.findOne({ plan_key: 'draft_loading_plan' }).lean()
      : null;

    // Fetch live verified stock + active Frozen Loading Plans + exceptions via Redis-shared helper
    const [stock, frozenPlans, chinaAudit] = await cachedAppFetch(
      'loading_plan',
      `gen_ctx:${forceRefresh ? 'r' : 'c'}`,
      30,
      async () =>
        await Promise.all([
          fetchTrueAvailableWarehouseInventory({
            include_receipts: Array.isArray(plan?.include_receipts) ? plan.include_receipts : [],
            china_synced_only: plan?.china_synced_only !== false,
            include_rnf_receipts: Boolean(plan?.include_rnf_receipts),
            recent_days_only: Number(plan?.recent_days_only || 0),
          }),
          listFrozenPlans(),
          buildChinaVsDbExceptions(),
        ]),
      { bypassCache: forceRefresh }
    );

    // Detect if new stock arrived, receipts changed, or frozen plans changed since `plan` was computed.
    // Whenever stock changes, ALL unfrozen loading plans + Balance / Incomplete Plan auto-update,
    // while Stage-2 Frozen Loading Plans (IN_PROCESS_CHINA) remain completely locked/untouched!
    const planAgeMs = plan?.computed_at ? Date.now() - new Date(plan.computed_at).getTime() : Infinity;
    const prevDiag = plan?.stock_diagnostics;
    const stockChanged =
      !prevDiag ||
      (stock.diagnostics.available_receipts || 0) !== (prevDiag.available_receipts || 0) ||
      Math.abs((stock.diagnostics.available_cbm || 0) - (prevDiag.available_cbm || 0)) > 0.05 ||
      (stock.diagnostics.frozen_plans_active || 0) !== (prevDiag.frozen_plans_active || 0) ||
      Math.abs((stock.diagnostics.frozen_cbm_locked || 0) - (prevDiag.frozen_cbm_locked || 0)) > 0.05;
    const isManualArrangement = plan?.trigger_source === 'manual_shift_swap_reorder';
    const shouldRecompute =
      forceRefresh ||
      !plan ||
      stockChanged ||
      (!isManualArrangement && planAgeMs > 10 * 60_000);

    if (shouldRecompute) {
      plan = await generateLiveContainerLoadingPlan({
        china_synced_only: plan?.china_synced_only !== false,
        include_rnf_receipts: Boolean(plan?.include_rnf_receipts),
        goods_order_mode: plan?.goods_order_mode || 'LIFO_RECENT',
        strict_target_cbm: plan?.strict_target_cbm !== false,
        mix_warehouses: Boolean(plan?.mix_warehouses),
        split_mode: plan?.split_mode || 'EXCEPTION_ONLY',
        only_safe_containers: Boolean(plan?.only_safe_containers),
        safe_containers_count: Number(plan?.safe_containers_count || 0),
        recent_days_only: Number(plan?.recent_days_only || 0),
        target_cbm: Number(plan?.target_cbm) > 0 ? Number(plan.target_cbm) : undefined,
        max_weight_kg: Number(plan?.max_weight_kg) > 0 ? Number(plan.max_weight_kg) : undefined,
        include_receipts: Array.isArray(plan?.include_receipts) ? plan.include_receipts : [],
        exclude_receipts: Array.isArray(plan?.exclude_receipts) ? plan.exclude_receipts : [],
        include_markas: Array.isArray(plan?.include_markas) ? plan.include_markas : [],
        exclude_markas: Array.isArray(plan?.exclude_markas) ? plan.exclude_markas : [],
        warehouse_filter: Array.isArray(plan?.warehouse_filter) ? plan.warehouse_filter : [],
        container_overrides: Array.isArray(plan?.container_overrides) ? plan.container_overrides : [],
        trigger_source: forceRefresh
          ? 'manual_refresh'
          : stockChanged
            ? 'auto_stock_arrival_update_except_frozen'
            : 'auto_verified_balance_and_risk_audit',
        persist_draft: true,
      });
    }

    // Zero-click background maintenance: if China WH sync is stale, silently trigger full background sync + audit + plan refresh!
    if (chinaAudit?.is_stale) {
      ensureBackgroundChinaSyncAndAudit('auto_background_tab_open');
    }

    return NextResponse.json({
      success: true,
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
    console.error('[GET /api/loading-plan/generate] Error:', error);
    return NextResponse.json(
      { error: error?.message || 'Failed to load live container loading plan' },
      { status: 500 }
    );
  }
}

/**
 * POST /api/loading-plan/generate
 * Supports:
 *   - Default (no action or action='generate'): Runs optimizer with adjustable CBM, Weight, Recency, Order Mode, Include/Exclude.
 *   - action='freeze_plan': Freezes a generated container manifest into Stage-2 `IN_PROCESS_CHINA` & re-optimizes remaining stock.
 *   - action='unfreeze_plan': Releases a frozen plan back to warehouse stock & re-optimizes.
 *   - action='mark_loaded': Marks a frozen plan as `ACTUAL_LOADED` (once China actual loading sheet is uploaded) & re-optimizes.
 */
export async function POST(req: NextRequest) {
  if (!isStaffOrAdminAuthenticated(req) && !isClearanceUserAuthenticated(req)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  try {
    await connectToDatabase();
    const body = await req.json().catch(() => ({}));
    const action = String(body?.action || 'generate').trim().toLowerCase();
    const params = parseCommonParams(body);

    let frozenRecord: any = null;

    if (action === 'save_manual_arrangement') {
      const containers: IOptimizedContainerManifest[] = Array.isArray(body?.containers) ? body.containers : [];
      const unassigned = Array.isArray(body?.unassigned_warehouse_goods) ? body.unassigned_warehouse_goods : [];
      const totalAssignedCbm = Math.round(containers.reduce((s, c) => s + Number(c.total_cbm || 0), 0) * 1000) / 1000;
      const totalAssignedWt = Math.round(containers.reduce((s, c) => s + Number(c.total_weight_kg || 0), 0) * 100) / 100;
      const totalAssignedCtn = containers.reduce((s, c) => s + Number(c.total_cartons || 0), 0);
      const totalUnassignedCbm = Math.round(unassigned.reduce((s: number, u: any) => s + Number(u.remaining_cbm || 0), 0) * 1000) / 1000;
      const avgUtil =
        containers.length > 0
          ? Math.round((containers.reduce((s, c) => s + Number(c.cbm_utilization_pct || 0), 0) / containers.length) * 100) / 100
          : 0;

      const updated = await DraftLoadingPlan.findOneAndUpdate(
        { plan_key: 'draft_loading_plan' },
        {
          $set: {
            containers,
            unassigned_warehouse_goods: unassigned,
            trigger_source: 'manual_shift_swap_reorder',
            computed_at: new Date(),
            summary: {
              total_containers: containers.length,
              total_assigned_cbm: totalAssignedCbm,
              total_assigned_weight_kg: totalAssignedWt,
              total_assigned_cartons: totalAssignedCtn,
              total_unassigned_receipts: unassigned.length,
              total_unassigned_cbm: totalUnassignedCbm,
              avg_cbm_utilization_pct: avgUtil,
            },
          },
        },
        { new: true }
      ).lean();

      return NextResponse.json({
        success: true,
        action,
        plan: updated,
      });
    }

    if (action === 'freeze_plan') {
      const container: IOptimizedContainerManifest | undefined = body?.container;
      if (!container || !Array.isArray(container.loading_sequence) || container.loading_sequence.length === 0) {
        return NextResponse.json({ error: 'Container manifest with items is required to freeze.' }, { status: 400 });
      }
      frozenRecord = await freezeContainerManifest({
        container,
        plan_name: String(body?.plan_name || container.container_no || '').trim(),
        notes: String(body?.notes || '').trim(),
      });
      // Release this finalized container's draft override once frozen out of available stock
      if (Array.isArray(params.container_overrides)) {
        params.container_overrides = params.container_overrides.filter(
          (o) => o.container_no !== container.container_no
        );
      }
      await learnFromFrozenOrCustomPlan({
        containerPlans: [
          {
            planName: container.container_no,
            warehouse: container.warehouse,
            items: container.loading_sequence,
          },
        ],
        sourceAction: 'freeze_plan',
      }).catch(() => null);
    } else if (action === 'freeze_all_plans') {
      const containers: IOptimizedContainerManifest[] = Array.isArray(body?.containers) ? body.containers : [];
      if (containers.length === 0) {
        return NextResponse.json({ error: 'At least one container is required to freeze all.' }, { status: 400 });
      }
      const created = [];
      for (const c of containers) {
        if (!c || !Array.isArray(c.loading_sequence) || c.loading_sequence.length === 0) continue;
        const rec = await freezeContainerManifest({
          container: c,
          plan_name: c.container_no,
          notes: String(body?.notes || '').trim(),
        });
        created.push(rec);
      }
      frozenRecord = created;
      await learnFromFrozenOrCustomPlan({
        containerPlans: containers
          .filter((c) => c && Array.isArray(c.loading_sequence) && c.loading_sequence.length > 0)
          .map((c) => ({
            planName: c.container_no,
            warehouse: c.warehouse,
            items: c.loading_sequence,
          })),
        sourceAction: 'freeze_all_plans',
      }).catch(() => null);
    } else if (action === 'unfreeze_plan') {
      const freezeId = String(body?.freeze_id || '').trim();
      if (!freezeId) {
        return NextResponse.json({ error: 'freeze_id is required to unfreeze.' }, { status: 400 });
      }
      frozenRecord = await unfreezePlan(freezeId);
    } else if (action === 'mark_loaded') {
      const freezeId = String(body?.freeze_id || '').trim();
      if (!freezeId) {
        return NextResponse.json({ error: 'freeze_id is required to mark loaded.' }, { status: 400 });
      }
      frozenRecord = await markFrozenPlanLoaded(freezeId);
      if (frozenRecord && Array.isArray((frozenRecord as any).items)) {
        await learnFromFrozenOrCustomPlan({
          containerPlans: [
            {
              planName: (frozenRecord as any).plan_name,
              warehouse: (frozenRecord as any).warehouse,
              items: (frozenRecord as any).items,
            },
          ],
          sourceAction: 'mark_frozen_plan_loaded',
        }).catch(() => null);
      }
    }

    const plan = await generateLiveContainerLoadingPlan({
      ...params,
      trigger_source:
        action === 'generate' ? 'make_loading_plan_user_action' : `freeze_lifecycle_${action}`,
      persist_draft: body?.persist_draft !== false,
    });

    const [stock, frozenPlans, chinaAudit] = await Promise.all([
      fetchTrueAvailableWarehouseInventory({
        include_receipts: params.include_receipts,
        china_synced_only: params.china_synced_only,
        include_rnf_receipts: params.include_rnf_receipts,
        recent_days_only: params.recent_days_only,
      }),
      listFrozenPlans(),
      buildChinaVsDbExceptions(),
    ]);

    await bumpAppCacheVersion('loading_plan', 'warehouse', 'containers', 'graphql');

    return NextResponse.json({
      success: true,
      action,
      frozen_record: frozenRecord,
      plan,
      containers: plan.containers,
      unassigned_warehouse_goods: plan.unassigned_warehouse_goods,
      available_receipts: stock.available_receipts,
      unverified_receipts: stock.unverified_receipts,
      available_warehouses: stock.available_warehouses,
      warehouse_totals: stock.warehouse_totals,
      stock_diagnostics: stock.diagnostics,
      frozen_plans: frozenPlans,
      china_sync_audit: chinaAudit,
    });
  } catch (error: any) {
    console.error('[POST /api/loading-plan/generate] Error:', error);
    return NextResponse.json(
      { error: error?.message || 'Failed to process loading plan request' },
      { status: 500 }
    );
  }
}
