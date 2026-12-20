/**
 * Event-Driven Warehouse Update Listener / Hook (Replaces Manual Sheet Freezing).
 *
 * Whenever Chinese warehouse inventory changes (China portal sync, Excel upload,
 * receipt CBM/weight edit, warehouse transfer, or container dispatch), this hook
 * triggers a non-blocking background recalculation of `draft_loading_plan` so the
 * dashboard always opens with a fresh, optimal 68 CBM / 28 Ton loading plan.
 */
import DraftLoadingPlan from '@/models/DraftLoadingPlan';
import { buildChinaVsDbExceptions, generateLiveContainerLoadingPlan } from '@/lib/loadingOptimizer';
import { bumpAppCacheVersion } from '@/lib/redis';

let inflightRecalc: Promise<void> | null = null;
let inflightChinaBgSync: Promise<void> | null = null;
let lastTriggeredAt = 0;
let lastChinaBgSyncAt = 0;
const DEBOUNCE_WINDOW_MS = 4000;
const CHINA_BG_SYNC_COOLDOWN_MS = 10 * 60 * 1000; // 10 minutes

/**
 * Fully autonomous background China WH sync + stock audit + exception report + draft loading plan builder.
 * Zero user clicks needed: runs silently in the background so whenever the user opens the Loading Plan tab,
 * both the Loading Plan and the China-vs-DB Exception Report are already fresh and ready!
 */
export function ensureBackgroundChinaSyncAndAudit(triggerSource = 'auto_background_china_audit'): void {
  const now = Date.now();
  if (inflightChinaBgSync) return;
  if (now - lastChinaBgSyncAt < CHINA_BG_SYNC_COOLDOWN_MS) return;
  lastChinaBgSyncAt = now;

  const run = async () => {
    try {
      const [{ runChinaWarehouseSync }, { tuneChinaSyncProcessMlModel }, { trainStockBalanceMlModel }] = await Promise.all([
        import('@/lib/chinaSyncEngine'),
        import('@/lib/chinaSyncMlModel'),
        import('@/lib/stockBalanceMlEngine'),
      ]);

      // 1. Sync last 21 days from all 3 China Warehouses (RS-21, AS-14, YW-55) with 30s safety guard
      await Promise.race([
        runChinaWarehouseSync({ mode: 'sync', warehouse: 'ALL', daysBack: 21 }).catch(() => null),
        new Promise((resolve) => setTimeout(resolve, 30000)),
      ]);

      // 2. Retrain China Sync ML & 6-Pillar Stock Balance ML models silently
      tuneChinaSyncProcessMlModel({ iterations: 5, trainedSource: triggerSource }).catch(() => null);
      trainStockBalanceMlModel({ iterations: 12, trainedSource: triggerSource }).catch(() => null);

      // 3. Recompute live optimal Loading Plan & China-vs-DB Exception Audit and store both ready in DraftLoadingPlan
      const existing: any = await DraftLoadingPlan.findOne({ plan_key: 'draft_loading_plan' })
        .select(
          'include_receipts exclude_receipts include_markas exclude_markas container_overrides warehouse_filter mix_warehouses split_mode target_cbm max_weight_kg strict_target_cbm only_safe_containers safe_containers_count goods_order_mode recent_days_only china_synced_only include_rnf_receipts'
        )
        .lean()
        .catch(() => null);

      await generateLiveContainerLoadingPlan({
        include_receipts: Array.isArray(existing?.include_receipts) ? existing.include_receipts : [],
        exclude_receipts: Array.isArray(existing?.exclude_receipts) ? existing.exclude_receipts : [],
        include_markas: Array.isArray(existing?.include_markas) ? existing.include_markas : [],
        exclude_markas: Array.isArray(existing?.exclude_markas) ? existing.exclude_markas : [],
        container_overrides: Array.isArray(existing?.container_overrides) ? existing.container_overrides : [],
        warehouse_filter: Array.isArray(existing?.warehouse_filter) ? existing.warehouse_filter : [],
        mix_warehouses: Boolean(existing?.mix_warehouses),
        split_mode: existing?.split_mode || 'EXCEPTION_ONLY',
        target_cbm: Number(existing?.target_cbm) > 0 ? Number(existing.target_cbm) : undefined,
        max_weight_kg: Number(existing?.max_weight_kg) > 0 ? Number(existing.max_weight_kg) : undefined,
        strict_target_cbm: existing?.strict_target_cbm !== false,
        only_safe_containers: Boolean(existing?.only_safe_containers),
        safe_containers_count: Number(existing?.safe_containers_count || 0),
        goods_order_mode: existing?.goods_order_mode || 'LIFO_RECENT',
        recent_days_only: Number(existing?.recent_days_only || 0),
        china_synced_only: existing?.china_synced_only !== false,
        include_rnf_receipts: Boolean(existing?.include_rnf_receipts),
        trigger_source: triggerSource,
        persist_draft: true,
      });

      const audit = await buildChinaVsDbExceptions().catch(() => null);
      if (audit) {
        await DraftLoadingPlan.updateOne(
          { plan_key: 'draft_loading_plan' },
          { $set: { china_sync_audit: audit, last_background_audit_at: new Date() } }
        ).catch(() => null);
      }
    } catch (err: any) {
      console.warn(`[WarehouseLoadingHook] Background China sync/audit warning (${triggerSource}):`, err?.message || err);
    } finally {
      inflightChinaBgSync = null;
    }
  };

  inflightChinaBgSync = run();
}

export function triggerLiveLoadingPlanRecalculation(
  triggerSource: string,
  options?: { immediate?: boolean }
): void {
  bumpAppCacheVersion('warehouse', 'sales', 'containers', 'loading_plan', 'graphql').catch(() => {});
  const now = Date.now();
  if (!options?.immediate && inflightRecalc) return;
  if (!options?.immediate && now - lastTriggeredAt < DEBOUNCE_WINDOW_MS) return;
  lastTriggeredAt = now;

  // Preserve the user's last active include/exclude/warehouse filters when auto-recalculating in background
  const run = async () => {
    try {
      const existing: any = await DraftLoadingPlan.findOne({ plan_key: 'draft_loading_plan' })
        .select(
          'include_receipts exclude_receipts include_markas exclude_markas container_overrides warehouse_filter mix_warehouses split_mode target_cbm max_weight_kg strict_target_cbm only_safe_containers safe_containers_count goods_order_mode recent_days_only china_synced_only include_rnf_receipts'
        )
        .lean()
        .catch(() => null);

      await generateLiveContainerLoadingPlan({
        include_receipts: Array.isArray(existing?.include_receipts) ? existing.include_receipts : [],
        exclude_receipts: Array.isArray(existing?.exclude_receipts) ? existing.exclude_receipts : [],
        include_markas: Array.isArray(existing?.include_markas) ? existing.include_markas : [],
        exclude_markas: Array.isArray(existing?.exclude_markas) ? existing.exclude_markas : [],
        container_overrides: Array.isArray(existing?.container_overrides) ? existing.container_overrides : [],
        warehouse_filter: Array.isArray(existing?.warehouse_filter) ? existing.warehouse_filter : [],
        mix_warehouses: Boolean(existing?.mix_warehouses),
        split_mode: existing?.split_mode || 'EXCEPTION_ONLY',
        target_cbm: Number(existing?.target_cbm) > 0 ? Number(existing.target_cbm) : undefined,
        max_weight_kg: Number(existing?.max_weight_kg) > 0 ? Number(existing.max_weight_kg) : undefined,
        strict_target_cbm: existing?.strict_target_cbm !== false,
        only_safe_containers: Boolean(existing?.only_safe_containers),
        safe_containers_count: Number(existing?.safe_containers_count || 0),
        goods_order_mode: existing?.goods_order_mode || 'LIFO_RECENT',
        recent_days_only: Number(existing?.recent_days_only || 0),
        china_synced_only: existing?.china_synced_only !== false,
        include_rnf_receipts: Boolean(existing?.include_rnf_receipts),
        trigger_source: triggerSource,
        persist_draft: true,
      });
    } catch (err: any) {
      console.warn(`[WarehouseLoadingHook] Background recalculation failed (${triggerSource}):`, err?.message || err);
    } finally {
      inflightRecalc = null;
    }
  };

  inflightRecalc = run();
}
