/**
 * Event-Driven Warehouse Update Listener / Hook (Replaces Manual Sheet Freezing).
 *
 * Whenever Chinese warehouse inventory changes (China portal sync, Excel upload,
 * receipt CBM/weight edit, warehouse transfer, or container dispatch), this hook
 * triggers a non-blocking background recalculation of `draft_loading_plan` so the
 * dashboard always opens with a fresh, optimal 68 CBM / 28 Ton loading plan.
 */
import DraftLoadingPlan from '@/models/DraftLoadingPlan';
import { generateLiveContainerLoadingPlan } from '@/lib/loadingOptimizer';

let inflightRecalc: Promise<void> | null = null;
let lastTriggeredAt = 0;
const DEBOUNCE_WINDOW_MS = 4000;

export function triggerLiveLoadingPlanRecalculation(
  triggerSource: string,
  options?: { immediate?: boolean }
): void {
  const now = Date.now();
  if (!options?.immediate && inflightRecalc) return;
  if (!options?.immediate && now - lastTriggeredAt < DEBOUNCE_WINDOW_MS) return;
  lastTriggeredAt = now;

  // Preserve the user's last active include/exclude/warehouse filters when auto-recalculating in background
  const run = async () => {
    try {
      const existing: any = await DraftLoadingPlan.findOne({ plan_key: 'draft_loading_plan' })
        .select(
          'include_receipts exclude_receipts warehouse_filter mix_warehouses split_mode target_cbm max_weight_kg strict_target_cbm goods_order_mode recent_days_only china_synced_only include_rnf_receipts'
        )
        .lean()
        .catch(() => null);

      await generateLiveContainerLoadingPlan({
        include_receipts: Array.isArray(existing?.include_receipts) ? existing.include_receipts : [],
        exclude_receipts: Array.isArray(existing?.exclude_receipts) ? existing.exclude_receipts : [],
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
    } catch (err: any) {
      console.warn(`[WarehouseLoadingHook] Background recalculation failed (${triggerSource}):`, err?.message || err);
    } finally {
      inflightRecalc = null;
    }
  };

  inflightRecalc = run();
}
