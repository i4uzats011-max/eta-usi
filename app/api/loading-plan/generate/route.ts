import { NextRequest, NextResponse } from 'next/server';
import { connectToDatabase } from '@/lib/mongodb';
import { isClearanceUserAuthenticated, isStaffOrAdminAuthenticated } from '@/lib/auth';
import DraftLoadingPlan from '@/models/DraftLoadingPlan';
import WarehouseReceipt from '@/models/WarehouseReceipt';
import { parseMetricNumber } from '@/lib/metricUtils';
import { canonicalizeMlWarehouseName } from '@/lib/customsRulesEngine';
import {
  generateLiveContainerLoadingPlan,
  MAX_WEIGHT_KG,
  TARGET_CBM,
} from '@/lib/loadingOptimizer';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

async function fetchActiveWarehouseOptions() {
  const docs = await WarehouseReceipt.find({
    status: { $in: ['Received in Warehouse', 'Received', 'Partially Loaded', 'IN_WAREHOUSE'] },
    isDelivered: { $ne: true },
    $or: [{ remainingQuantity: { $gt: 0 } }, { remainingQuantity: { $exists: false } }],
  })
    .select('receipt warehouse party mainMarka commodity english date quantity remainingQuantity weight remainingWeight volume remainingVolume chinaStockState')
    .sort({ _id: 1 })
    .limit(500)
    .allowDiskUse(true)
    .lean();

  const receipts = [];
  const whSet = new Set<string>();
  for (const d of docs as any[]) {
    if (d.chinaStockState === 1) continue;
    const totalQ = Math.max(1, Number(d.quantity || 1));
    const remQ = d.remainingQuantity !== undefined && d.remainingQuantity !== null ? Number(d.remainingQuantity) : totalQ;
    if (remQ <= 0) continue;
    const ratio = Math.min(1, remQ / totalQ);
    const cbm =
      d.remainingVolume !== undefined && parseMetricNumber(d.remainingVolume) > 0
        ? parseMetricNumber(d.remainingVolume)
        : parseMetricNumber(d.volume) * ratio;
    const wt =
      d.remainingWeight !== undefined && parseMetricNumber(d.remainingWeight) > 0
        ? parseMetricNumber(d.remainingWeight)
        : parseMetricNumber(d.weight) * ratio;
    const wh = canonicalizeMlWarehouseName(d.warehouse || '');
    if (wh) whSet.add(wh);
    receipts.push({
      receipt: String(d.receipt || '').trim(),
      warehouse: wh || String(d.warehouse || ''),
      party: String(d.party || ''),
      main_marka: String(d.mainMarka || ''),
      commodity: String(d.english || d.commodity || 'GENERAL GOODS'),
      date: String(d.date || ''),
      cartons: Math.round(remQ),
      cbm: Math.round(cbm * 1000) / 1000,
      weight_kg: Math.round(wt * 100) / 100,
    });
  }
  return { receipts, warehouses: Array.from(whSet).sort() };
}

/**
 * GET /api/loading-plan/generate
 * Returns the live pre-computed `draft_loading_plan` (auto-computing if not yet generated)
 * alongside active IN_WAREHOUSE receipts for Include/Exclude multi-select dropdowns.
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

    if (!plan) {
      plan = await generateLiveContainerLoadingPlan({
        trigger_source: forceRefresh ? 'manual_refresh' : 'initial_live_bootstrap',
        persist_draft: true,
      });
    }

    const { receipts, warehouses } = await fetchActiveWarehouseOptions();

    return NextResponse.json({
      success: true,
      plan,
      available_receipts: receipts,
      available_warehouses: warehouses,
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
 * Accepts:
 *   {
 *     include_receipts?: string[],
 *     exclude_receipts?: string[],
 *     warehouse_filter?: string[],
 *     target_cbm?: number,          // defaults to 68.0
 *     max_weight_kg?: number,       // defaults to 28000
 *     persist_draft?: boolean       // defaults to true (updates live draft_loading_plan)
 *   }
 * Runs the 68 CBM / 28T Risk-Distributed Safe->Risky solver and returns structured containers[] + unassigned_warehouse_goods[].
 */
export async function POST(req: NextRequest) {
  if (!isStaffOrAdminAuthenticated(req) && !isClearanceUserAuthenticated(req)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  try {
    await connectToDatabase();
    const body = await req.json().catch(() => ({}));

    const include_receipts: string[] = Array.isArray(body?.include_receipts)
      ? body.include_receipts.map((x: any) => String(x || '').trim()).filter(Boolean)
      : [];
    const exclude_receipts: string[] = Array.isArray(body?.exclude_receipts)
      ? body.exclude_receipts.map((x: any) => String(x || '').trim()).filter(Boolean)
      : [];
    const warehouse_filter: string[] = Array.isArray(body?.warehouse_filter)
      ? body.warehouse_filter.map((x: any) => String(x || '').trim()).filter(Boolean)
      : [];
    // Default false: ML always builds warehouse-wise plans unless user explicitly enables mix_warehouses
    const mix_warehouses = Boolean(body?.mix_warehouses);
    const split_mode =
      body?.split_mode === 'NO_SPLIT' || body?.split_mode === 'ALLOW_SPLIT'
        ? body.split_mode
        : 'EXCEPTION_ONLY';

    const target_cbm =
      Number.isFinite(Number(body?.target_cbm)) && Number(body.target_cbm) >= 20 && Number(body.target_cbm) <= 76
        ? Number(body.target_cbm)
        : TARGET_CBM;
    const max_weight_kg =
      Number.isFinite(Number(body?.max_weight_kg)) && Number(body.max_weight_kg) >= 5000 && Number(body.max_weight_kg) <= 30000
        ? Number(body.max_weight_kg)
        : MAX_WEIGHT_KG;

    const risk_cap_pct =
      Number.isFinite(Number(body?.risk_cap_pct)) ? Number(body.risk_cap_pct) : undefined;
    const fifo_priority_pct =
      Number.isFinite(Number(body?.fifo_priority_pct)) ? Number(body.fifo_priority_pct) : undefined;
    const fast_customer_pct =
      Number.isFinite(Number(body?.fast_customer_pct)) ? Number(body.fast_customer_pct) : undefined;
    const space_weight_ratio_pct =
      Number.isFinite(Number(body?.space_weight_ratio_pct)) ? Number(body.space_weight_ratio_pct) : undefined;
    const target_density_kg_per_cbm =
      Number.isFinite(Number(body?.target_density_kg_per_cbm)) ? Number(body.target_density_kg_per_cbm) : undefined;
    const max_containers =
      Number.isFinite(Number(body?.max_containers)) && Number(body.max_containers) >= 0
        ? Math.floor(Number(body.max_containers))
        : 0;

    const plan = await generateLiveContainerLoadingPlan({
      include_receipts,
      exclude_receipts,
      warehouse_filter,
      mix_warehouses,
      split_mode,
      max_containers,
      target_cbm,
      max_weight_kg,
      risk_cap_pct,
      fifo_priority_pct,
      fast_customer_pct,
      space_weight_ratio_pct,
      target_density_kg_per_cbm,
      trigger_source: 'make_loading_plan_user_action',
      persist_draft: body?.persist_draft !== false,
    });

    const { receipts, warehouses } = await fetchActiveWarehouseOptions();

    return NextResponse.json({
      success: true,
      plan,
      containers: plan.containers,
      unassigned_warehouse_goods: plan.unassigned_warehouse_goods,
      available_receipts: receipts,
      available_warehouses: warehouses,
    });
  } catch (error: any) {
    console.error('[POST /api/loading-plan/generate] Error:', error);
    return NextResponse.json(
      { error: error?.message || 'Failed to generate automated loading plan' },
      { status: 500 }
    );
  }
}
