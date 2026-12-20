/**
 * Automated 40ft Container Loading Plan & Risk-Distribution Engine
 *
 * Core Rules:
 * - Target Volume: 68.0 CBM per 40ft container (+/- 0.5 CBM tolerance only when remaining stock is exhausted)
 * - Max Payload Weight: 28,000 kg (28 MT) per container
 * - Primary Objective: Hit 68.0 CBM symmetry without dead space
 * - Secondary Objective: Pair heavy vs. light cargo (Multi-Dimensional Knapsack / density balancing)
 *   so weight never exceeds 28,000 kg before reaching 68.0 CBM
 * - Historical Risk Learning: Learns historical safe-to-risk co-loading ratios + item risk from past containers
 * - Systematic Risk Distribution: Spreads high-risk CBM proportionally across containers
 * - Internal Loading Sequence: Strictly Safe -> Risky:
 *     Zone 1 (FRONT_SAFE)   -> Nose / Deepest (Loaded First)
 *     Zone 2 (MID_MODERATE) -> Middle
 *     Zone 3 (DOOR_RISKY)   -> Rear / Door Side (Loaded Last for quick inspection access)
 * - Event-Driven Live Draft (`draft_loading_plan`) with hard `include_receipts` & `exclude_receipts` overrides.
 */
import WarehouseReceipt from '@/models/WarehouseReceipt';
import Container from '@/models/Container';
import Shipment from '@/models/Shipment';
import InventoryExceptionLog from '@/models/InventoryExceptionLog';
import ChinaSyncMismatch from '@/models/ChinaSyncMismatch';
import FrozenLoadingPlan, { IFrozenLoadingPlan, IFrozenPlanItem } from '@/models/FrozenLoadingPlan';
import DraftLoadingPlan, {
  GoodsOrderMode,
  ILoadingSequenceItem,
  IOptimizedContainerManifest,
  IUnassignedWarehouseItem,
  LoadingRiskTier,
  LoadingZone,
  SplitPreferenceMode,
} from '@/models/DraftLoadingPlan';
import { calculateReceiptBalance, parseMetricNumber } from '@/lib/metricUtils';
import {
  classifySpecialLoadingGoods,
  ensureDefaultSalesHeadAlertRules,
  learnCopyItemMlPriors,
} from '@/lib/copyItemMlAndAlerts';
import { canonicalizeMlWarehouseName, evaluateItemCustomsRisk } from '@/lib/customsRulesEngine';

export const TARGET_CBM = 68.0;
export const CBM_TOLERANCE = 0.5;
export const MAX_WEIGHT_KG = 28000;
const IDEAL_DENSITY_KG_PER_CBM = MAX_WEIGHT_KG / TARGET_CBM; // ~411.76 kg/CBM

export interface OptimizerReceiptInput {
  receipt_id: string;
  receipt: string;
  warehouse: string;
  warehouse_entry?: string;
  party: string;
  phone?: string;
  main_marka: string;
  sub_marka?: string;
  packaging?: string;
  commodity: string;
  english: string;
  chinese: string;
  item_category?: string;
  item_use?: string;
  cargo_type?: string;
  hsn_code: string;
  gst_rate?: number;
  rate?: string;
  date: string;
  china_raw_date?: string;
  updated_at_ms?: number;
  effective_date_ms?: number;
  warehouse_notes?: string;
  warehouse_remarks?: string;
  sales_remarks?: string;
  is_labbler_goods?: boolean;
  warehouse_status?: string;
  stock_status?: string;
  china_customs_remarks?: string;
  india_customs_remarks?: string;
  china_verified?: boolean;
  last_china_sync_at?: string;
  china_export_tax_flag?: boolean;
  china_export_tax_reason?: string;
  ai_clearance_summary?: string;
  received_cartons?: number;
  received_cbm?: number;
  received_weight_kg?: number;
  cartons: number;
  cbm: number;
  weight_kg: number;
  risk_score: number; // 0.0 .. 1.0
  risk_tier: LoadingRiskTier;
  risk_reasons: string[];
  bis_required: boolean;
  mandatory?: boolean;
}

export interface HistoricalRiskProfile {
  containers_analyzed: number;
  learned_safe_cbm_pct: number;
  learned_risky_cbm_pct: number;
  learned_safe_to_risk_ratio: number;
  risk_cap_per_container_cbm: number;
  learned_avg_cbm: number;
  learned_avg_weight_kg: number;
  learned_split_rate_pct: number;
  learned_top_markas: string[];
  item_risk_priors: Record<string, number>;
  party_priority_priors: Record<string, number>;
}

export interface PinnedContainerAssignment {
  receipt: string;
  warehouse?: string;
  container_slot: number; // 1-based slot inside its warehouse (or global if mix_warehouses=true)
  loaded_cartons?: number;
}

export interface ContainerPlanOverride {
  container_no?: string;
  warehouse?: string;
  container_slot: number; // 1-based slot inside its warehouse (e.g. 1 for C1, 2 for C2)
  target_cbm?: number;
  max_weight_kg?: number;
  min_safe_pct?: number; // 50..100 (100 = 100% safe, 80 = max 20% risky CBM)
  human_suggestion?: string;
}

export interface LoadingOptimizerOptions {
  include_receipts?: string[];
  exclude_receipts?: string[];
  include_markas?: string[];
  exclude_markas?: string[];
  pinned_assignments?: PinnedContainerAssignment[];
  container_overrides?: ContainerPlanOverride[];
  warehouse_filter?: string[];
  mix_warehouses?: boolean; // Default false: strictly warehouse-wise containers
  split_mode?: SplitPreferenceMode; // Default 'EXCEPTION_ONLY': keep goods whole, split ONLY as exception
  max_containers?: number; // 0 or omitted = ML auto-estimate optimal number of 68 CBM containers
  target_cbm?: number;
  max_weight_kg?: number;
  strict_target_cbm?: boolean;         // Default true: strictly enforce target_cbm (+/- 0.5)
  only_safe_containers?: boolean;      // Default false: when true, build ONLY 100% SAFE containers (0% High-Risk / 0% BIS)
  safe_containers_count?: number;      // Default 0: guarantee first N containers per warehouse are 100% SAFE (0% High-Risk / 0% BIS)
  goods_order_mode?: GoodsOrderMode;   // 'LIFO_RECENT' | 'BALANCED' | 'FIFO_OLDEST'
  recent_days_only?: number;           // 0 = all; >0 = only goods received/updated within last N days
  china_synced_only?: boolean;         // Default true: live China-synced stock (chinaStockState===0)
  include_rnf_receipts?: boolean;      // Default false: exclude RNF placeholder receipts
  risk_cap_pct?: number;               // Optional user ruler override (8..50%)
  fifo_priority_pct?: number;          // Optional user ruler override (20..100%)
  fast_customer_pct?: number;          // Optional user ruler override (5..85%)
  space_weight_ratio_pct?: number;     // Optional user ruler override (20..80% weight share)
  target_density_kg_per_cbm?: number;  // Optional user ruler override (80..480 kg/m³)
  trigger_source?: string;
  persist_draft?: boolean;
}

export interface StockDiagnostics {
  raw_matched_docs: number;
  available_receipts: number;
  available_cbm: number;
  excluded_shipped_or_zero: number;
  excluded_frozen_in_process: number;
  excluded_unsynced_legacy: number;
  excluded_rnf_placeholders: number;
  excluded_outside_recent_days: number;
  frozen_plans_active: number;
  frozen_cbm_locked: number;
}

export interface WarehouseStockSummary {
  warehouse: string;
  receipts: number;
  cartons: number;
  cbm: number;
  weight_kg: number;
}

export interface LoadingPlanResult {
  plan_key: string;
  trigger_source: string;
  computed_at: string;
  target_cbm: number;
  max_weight_kg: number;
  strict_target_cbm: boolean;
  only_safe_containers: boolean;
  safe_containers_count: number;
  goods_order_mode: GoodsOrderMode;
  recent_days_only: number;
  china_synced_only: boolean;
  include_rnf_receipts: boolean;
  include_receipts: string[];
  exclude_receipts: string[];
  include_markas: string[];
  exclude_markas: string[];
  container_overrides?: ContainerPlanOverride[];
  warehouse_filter: string[];
  mix_warehouses: boolean;
  split_mode: SplitPreferenceMode;
  stock_diagnostics: StockDiagnostics;
  historical_profile: Omit<HistoricalRiskProfile, 'item_risk_priors' | 'party_priority_priors'>;
  summary: {
    total_containers: number;
    total_assigned_cbm: number;
    total_assigned_weight_kg: number;
    total_assigned_cartons: number;
    total_unassigned_receipts: number;
    total_unassigned_cbm: number;
    avg_cbm_utilization_pct: number;
  };
  containers: IOptimizedContainerManifest[];
  unassigned_warehouse_goods: IUnassignedWarehouseItem[];
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function round3(n: number): number {
  return Math.round(n * 1000) / 1000;
}

function normalizeReceiptKey(r: string): string {
  return String(r || '').trim().toUpperCase();
}

export function classifyRiskTier(score: number): LoadingRiskTier {
  if (score >= 0.62) return 'HIGH_RISK';
  if (score >= 0.30) return 'MODERATE';
  return 'SAFE';
}

export function zoneForRiskTier(tier: LoadingRiskTier): { zone: LoadingZone; label: string } {
  if (tier === 'SAFE') return { zone: 'FRONT_SAFE', label: 'Zone 1 — Front / Nose (Loaded First)' };
  if (tier === 'MODERATE') return { zone: 'MID_MODERATE', label: 'Zone 2 — Middle' };
  return { zone: 'DOOR_RISKY', label: 'Zone 3 — Rear / Door Side (Loaded Last)' };
}

/**
 * Learn historical co-loading safe-to-risk ratios and item-level risk priors from finalized containers.
 */
export async function learnHistoricalRiskProfile(targetCbm = TARGET_CBM): Promise<HistoricalRiskProfile> {
  const pastContainers: any[] = await Container.find({
    $or: [{ isFinalized: true }, { isDelivered: true }, { containerNumber: { $ne: '' } }],
  })
    .select('container containerNumber')
    .sort({ _id: -1 })
    .limit(120)
    .allowDiskUse(true)
    .lean();

  const containerNames = pastContainers
    .map((c) => String(c.container || '').trim())
    .filter(Boolean);

  const pastShipments: any[] =
    containerNames.length > 0
      ? await Shipment.find({ container: { $in: containerNames } })
          .select('container commodity english chinese volume weight clearanceRiskPct bisRequired remarks isSplit mainMarka party')
          .sort({ _id: -1 })
          .limit(3000)
          .allowDiskUse(true)
          .lean()
      : await Shipment.find({})
          .select('container commodity english chinese volume weight clearanceRiskPct bisRequired remarks isSplit mainMarka party')
          .sort({ _id: -1 })
          .limit(2000)
          .allowDiskUse(true)
          .lean();

  const validContainers = new Set(
    (pastContainers as any[]).map((c) => normalizeReceiptKey(c.container)).filter(Boolean)
  );

  const byContainer = new Map<string, { safeCbm: number; riskyCbm: number; totalCbm: number; totalWt: number; splitCount: number; itemCount: number }>();
  const itemRiskAccum = new Map<string, { sum: number; count: number }>();
  const markaCounts = new Map<string, number>();

  for (const s of pastShipments as any[]) {
    const cKey = normalizeReceiptKey(s.container);
    if (!cKey || (validContainers.size > 0 && !validContainers.has(cKey))) continue;
    const cbm = Math.max(0.05, parseMetricNumber(s.volume));
    const wt = Math.max(0, parseMetricNumber(s.weight));
    const evalRes = evaluateItemCustomsRisk({
      commodity: s.commodity,
      english: s.english,
      chinese: s.chinese,
      remarks: s.remarks,
    });
    const dbRiskPct = Number(s.clearanceRiskPct || 0);
    const combinedScore = Math.min(
      1,
      Math.max(
        (evalRes.riskScore || 15) / 100,
        dbRiskPct > 0 ? dbRiskPct / 100 : 0,
        s.bisRequired ? 0.72 : 0
      )
    );
    const isRisky = combinedScore >= 0.55;
    const bucket = byContainer.get(cKey) || { safeCbm: 0, riskyCbm: 0, totalCbm: 0, totalWt: 0, splitCount: 0, itemCount: 0 };
    bucket.totalCbm += cbm;
    bucket.totalWt += wt;
    bucket.itemCount += 1;
    if (s.isSplit) bucket.splitCount += 1;
    if (isRisky) bucket.riskyCbm += cbm;
    else bucket.safeCbm += cbm;
    byContainer.set(cKey, bucket);

    const itemKey = String(s.english || s.commodity || '').trim().toUpperCase().slice(0, 48);
    if (itemKey.length >= 3) {
      const prev = itemRiskAccum.get(itemKey) || { sum: 0, count: 0 };
      prev.sum += combinedScore;
      prev.count += 1;
      itemRiskAccum.set(itemKey, prev);
    }

    const markaKey = String(s.mainMarka || s.party || '').trim().toUpperCase();
    if (markaKey.length >= 2) {
      markaCounts.set(markaKey, (markaCounts.get(markaKey) || 0) + 1);
    }
  }

  const analyzed = Array.from(byContainer.values()).filter((b) => b.totalCbm >= 15);
  let learnedRiskyPct = 24.0;
  let learnedAvgCbm = targetCbm;
  let learnedAvgWt = 19500;
  let learnedSplitRatePct = 6.0;
  if (analyzed.length > 0) {
    const ratios = analyzed.map((b) => (b.riskyCbm / b.totalCbm) * 100).sort((a, b) => a - b);
    const p65 = ratios[Math.min(ratios.length - 1, Math.floor(ratios.length * 0.65))];
    learnedRiskyPct = Math.max(12, Math.min(38, round2(p65)));
    learnedAvgCbm = round2(analyzed.reduce((s, b) => s + b.totalCbm, 0) / analyzed.length);
    learnedAvgWt = round2(analyzed.reduce((s, b) => s + b.totalWt, 0) / analyzed.length);
    const totItems = analyzed.reduce((s, b) => s + b.itemCount, 0);
    const totSplits = analyzed.reduce((s, b) => s + b.splitCount, 0);
    learnedSplitRatePct = totItems > 0 ? round2((totSplits / totItems) * 100) : 6.0;
  }
  const learnedSafePct = round2(100 - learnedRiskyPct);
  const ratio = round2(learnedSafePct / Math.max(1, learnedRiskyPct));

  const item_risk_priors: Record<string, number> = {};
  itemRiskAccum.forEach((v, k) => {
    if (v.count >= 2) item_risk_priors[k] = round3(v.sum / v.count);
  });

  const sortedMarkas = Array.from(markaCounts.entries()).sort((a, b) => b[1] - a[1]);
  const maxMarkaCount = Math.max(1, sortedMarkas[0]?.[1] || 1);
  const party_priority_priors: Record<string, number> = {};
  for (const [m, cnt] of sortedMarkas.slice(0, 120)) {
    party_priority_priors[m] = round3(cnt / maxMarkaCount);
  }

  return {
    containers_analyzed: analyzed.length,
    learned_safe_cbm_pct: learnedSafePct,
    learned_risky_cbm_pct: learnedRiskyPct,
    learned_safe_to_risk_ratio: ratio,
    risk_cap_per_container_cbm: round2((targetCbm * learnedRiskyPct) / 100),
    learned_avg_cbm: learnedAvgCbm,
    learned_avg_weight_kg: learnedAvgWt,
    learned_split_rate_pct: learnedSplitRatePct,
    learned_top_markas: sortedMarkas.slice(0, 8).map(([m]) => m),
    item_risk_priors,
    party_priority_priors,
  };
}

/**
 * Score & classify an active warehouse receipt into `risk_score` (0.0..1.0) and `risk_tier`.
 */
export function scoreWarehouseReceipt(
  doc: any,
  priors: Record<string, number>
): {
  risk_score: number;
  risk_tier: LoadingRiskTier;
  risk_reasons: string[];
  bis_required: boolean;
  hsn_code: string;
  gst_rate: number;
  cargo_type: string;
  item_category: string;
  item_use: string;
  china_customs_remarks: string;
  india_customs_remarks: string;
  china_export_tax_flag: boolean;
  china_export_tax_reason: string;
} {
  const evalRes = evaluateItemCustomsRisk({
    commodity: doc.commodity,
    english: doc.english,
    chinese: doc.chinese,
    notes: doc.notes,
    remarks: doc.remarks || doc.notes,
    salesRemarks: doc.salesRemarks,
    party: doc.party,
    type: doc.type,
    isLabblerGoods: doc.isLabblerGoods,
    mainMarka: doc.mainMarka,
    subMarka: doc.subMarka,
    warehouse: doc.warehouse,
    remainingQuantity: doc.remainingQuantity,
    quantity: doc.quantity,
  });

  const reasons: string[] = [...(Array.isArray(evalRes.riskReasons) ? evalRes.riskReasons : [])];
  let score = Math.min(1, Math.max(0.05, Number(evalRes.riskScore || 15) / 100));

  const desc = `${doc.english || ''} ${doc.commodity || ''} ${doc.chinese || ''} ${doc.remarks || ''}`.trim();
  const itemKey = String(doc.english || doc.commodity || '').trim().toUpperCase().slice(0, 48);

  if (priors[itemKey] !== undefined) {
    score = score * 0.65 + priors[itemKey] * 0.35;
    reasons.push(`Historical item prior ${(priors[itemKey] * 100).toFixed(0)}%`);
  }

  const dbRiskPct = Number(doc.clearanceRiskPct || 0);
  if (dbRiskPct > 0) {
    score = Math.max(score, Math.min(1, dbRiskPct / 100));
    reasons.push(`Clearance ML risk ${dbRiskPct}%`);
  }

  const bisRequired = Boolean(doc.bisRequired || /BIS|LED|TOY|BATTERY|LITHIUM|POWER\s*BANK|HELMET|FOOTWEAR|CABLE/i.test(desc));
  if (bisRequired) {
    score = Math.max(score, 0.72);
    if (!reasons.some((r) => /BIS/i.test(r))) reasons.push('BIS / Restricted QCO category');
  }

  const specialGoods = classifySpecialLoadingGoods({
    mainMarka: doc.mainMarka,
    subMarka: doc.subMarka,
    party: doc.party,
    commodity: doc.commodity,
    english: doc.english,
    chinese: doc.chinese,
    remarks: doc.remarks || doc.notes,
    notes: doc.notes,
    bisRequired,
  });

  let inferredCargoType = String(evalRes.cargoType || 'normal');
  if (specialGoods.is_restricted_block) {
    score = Math.max(score, 0.94);
    inferredCargoType = 'restricted';
    reasons.unshift(`[RESTRICTED CARGO] ${specialGoods.matched_groups.join(', ')}`);
  } else if (specialGoods.copy_ml.copy_verdict === 'CONFIRMED_COPY' || /COPY|BRAND|REPLICA|LOGO|NIKE|ADIDAS|APPLE|GUCCI/i.test(desc)) {
    score = Math.max(score, 0.88);
    inferredCargoType = 'copy';
    reasons.unshift(
      `[COPY GOODS ${specialGoods.copy_ml.copy_probability_pct}% ML] ${specialGoods.copy_ml.has_cp_marka ? '/CP Marka' : 'IPR / Branded Copy Check'}`
    );
  } else if (specialGoods.copy_ml.copy_verdict === 'POSSIBLE_COPY') {
    score = Math.max(score, 0.62);
    if (inferredCargoType === 'normal') inferredCargoType = 'copy';
    reasons.push(`[POSSIBLE COPY ${specialGoods.copy_ml.copy_probability_pct}% ML] Verify brand/logo before full load`);
  } else if (specialGoods.is_last_priority) {
    score = Math.max(score, 0.58);
    reasons.push(`Sensitive Door-Side Cargo (${specialGoods.matched_groups.join(', ')})`);
  }

  if (/FRAGILE|GLASS|CERAMIC|LIQUID|COSMETIC|CHEMICAL|POWDER|MAGNET/i.test(desc)) {
    score = Math.max(score, 0.55);
    reasons.push('Fragile / special handling');
  }

  if (!doc.english && !doc.commodity) {
    score = Math.max(score, 0.64);
    reasons.push('Unverified item description');
  }

  if (reasons.length === 0) {
    reasons.push(score < 0.3 ? 'Standard general cargo (Safe)' : 'Mixed general cargo');
  }

  const clamped = round3(Math.min(1.0, Math.max(0.02, score)));
  const hsnCode = String(doc.costTagDetails?.hsnCode || evalRes.hsnCode || '').trim();
  const chinaRemarks = String(doc.aiClearanceDetails?.chinaRule || evalRes.chinaCustomsRule || '').trim();
  const indiaRemarks = String(doc.aiClearanceDetails?.indiaRule || evalRes.indiaCustomsRule || '').trim();

  return {
    risk_score: clamped,
    risk_tier: classifyRiskTier(clamped),
    risk_reasons: Array.from(new Set(reasons)),
    bis_required: bisRequired,
    hsn_code: hsnCode,
    gst_rate: Number(evalRes.gstRate || 18),
    cargo_type: inferredCargoType,
    item_category: String(evalRes.itemCategory || 'General Cargo'),
    item_use: String(evalRes.itemUse || 'Commercial Use'),
    china_customs_remarks: chinaRemarks || 'China GACC Standard Export Declaration',
    india_customs_remarks: indiaRemarks || 'India CBIC Standard Green-Channel Assessment',
    china_export_tax_flag: Boolean(evalRes.chinaExportTaxFlag),
    china_export_tax_reason: String(evalRes.chinaExportTaxReason || ''),
  };
}

interface WorkingBin {
  index: number;
  items: Array<
    OptimizerReceiptInput & {
      loaded_cartons: number;
      loaded_cbm: number;
      loaded_weight_kg: number;
      is_partial_split: boolean;
      split_reason: string;
      mandatory_included: boolean;
    }
  >;
  cbm: number;
  weight_kg: number;
  risky_cbm: number;
  exception_splits: number;
}

/**
 * Pure deterministic 68 CBM / 28,000 kg Multi-Dimensional Knapsack + Risk-Distribution + Safe->Risky Solver.
 * Exported directly so unit tests & both TypeScript/API callers can invoke it deterministically.
 */
export function solveContainerLoadingPlan(params: {
  inventory: OptimizerReceiptInput[];
  include_receipts?: string[];
  exclude_receipts?: string[];
  include_markas?: string[];
  exclude_markas?: string[];
  pinned_assignments?: PinnedContainerAssignment[];
  container_overrides?: ContainerPlanOverride[];
  mix_warehouses?: boolean;
  split_mode?: SplitPreferenceMode;
  container_prefix?: string;
  target_cbm?: number;
  max_weight_kg?: number;
  strict_target_cbm?: boolean;
  only_safe_containers?: boolean;
  safe_containers_count?: number;
  goods_order_mode?: GoodsOrderMode;
  risk_cap_pct?: number;
  fifo_priority_pct?: number;
  fast_customer_pct?: number;
  space_weight_ratio_pct?: number;
  target_density_kg_per_cbm?: number;
  historical_profile?: Omit<HistoricalRiskProfile, 'item_risk_priors' | 'party_priority_priors'>;
  party_priority_priors?: Record<string, number>;
}): {
  containers: IOptimizedContainerManifest[];
  unassigned_warehouse_goods: IUnassignedWarehouseItem[];
} {
  // Default (mix_warehouses = false): strictly solve EACH warehouse independently so distant warehouses are NEVER mixed!
  if (!params.mix_warehouses) {
    const byWh = new Map<string, OptimizerReceiptInput[]>();
    for (const item of params.inventory) {
      const whKey = String(item.warehouse || 'CHINA').trim().toUpperCase();
      const arr = byWh.get(whKey) || [];
      arr.push(item);
      byWh.set(whKey, arr);
    }
    if (byWh.size > 1) {
      const allContainers: IOptimizedContainerManifest[] = [];
      const allUnassigned: IUnassignedWarehouseItem[] = [];
      const sortedWhs = Array.from(byWh.keys()).sort();
      for (const whKey of sortedWhs) {
        const whPins = (params.pinned_assignments || []).filter(
          (p) => !p.warehouse || String(p.warehouse).trim().toUpperCase() === whKey
        );
        const whOverrides = (params.container_overrides || []).filter(
          (o) => !o.warehouse || String(o.warehouse).trim().toUpperCase() === whKey
        );
        const sub = solveContainerLoadingPlan({
          ...params,
          inventory: byWh.get(whKey) || [],
          pinned_assignments: whPins,
          container_overrides: whOverrides,
          mix_warehouses: true, // single warehouse slice
          container_prefix: whKey,
        });
        for (const c of sub.containers) {
          allContainers.push({
            ...c,
            container_index: allContainers.length + 1,
            warehouse: whKey,
            warehouses_included: [whKey],
            is_mixed_warehouse: false,
          });
        }
        allUnassigned.push(...sub.unassigned_warehouse_goods);
      }
      return { containers: allContainers, unassigned_warehouse_goods: allUnassigned };
    }
  }

  const targetCbm = params.target_cbm ?? TARGET_CBM;
  const maxWeightKg = params.max_weight_kg ?? MAX_WEIGHT_KG;
  const strictTargetCbm = params.strict_target_cbm !== false;
  const onlySafeContainers = Boolean(params.only_safe_containers);
  const safeContainersCount = Math.max(0, Math.floor(Number(params.safe_containers_count || 0)));
  const goodsOrderMode: GoodsOrderMode = params.goods_order_mode || 'BALANCED';
  const splitMode: SplitPreferenceMode = params.split_mode ?? 'EXCEPTION_ONLY';
  const partyPriors = params.party_priority_priors || {};
  const includeSet = new Set((params.include_receipts || []).map(normalizeReceiptKey).filter(Boolean));
  const excludeSet = new Set((params.exclude_receipts || []).map(normalizeReceiptKey).filter(Boolean));
  const includeMarkaSet = new Set((params.include_markas || []).map(normalizeReceiptKey).filter(Boolean));
  const excludeMarkaSet = new Set((params.exclude_markas || []).map(normalizeReceiptKey).filter(Boolean));
  // Explicit exclude always wins over include
  excludeSet.forEach((ex) => includeSet.delete(ex));
  excludeMarkaSet.forEach((ex) => includeMarkaSet.delete(ex));

  const unassigned: IUnassignedWarehouseItem[] = [];
  const activePool: OptimizerReceiptInput[] = [];

  for (const raw of params.inventory) {
    const rKey = normalizeReceiptKey(raw.receipt);
    const mKey = normalizeReceiptKey(raw.main_marka);
    const pKey = normalizeReceiptKey(raw.party);
    const isExcludedByReceipt = excludeSet.has(rKey);
    const isExcludedByMarka = (mKey && excludeMarkaSet.has(mKey)) || (pKey && excludeMarkaSet.has(pKey));
    if (isExcludedByReceipt || isExcludedByMarka) {
      unassigned.push({
        receipt_id: raw.receipt_id,
        receipt: raw.receipt,
        warehouse: raw.warehouse,
        warehouse_entry: raw.warehouse_entry || '',
        party: raw.party,
        phone: raw.phone || '',
        main_marka: raw.main_marka,
        sub_marka: raw.sub_marka || '',
        packaging: raw.packaging || 'Carton',
        commodity: raw.commodity,
        chinese: raw.chinese || '',
        english: raw.english,
        hsn_code: raw.hsn_code || '',
        date: raw.date,
        warehouse_remarks: raw.warehouse_remarks || raw.warehouse_notes || '',
        china_customs_remarks: raw.china_customs_remarks || 'China GACC Standard Export Declaration',
        india_customs_remarks: raw.india_customs_remarks || 'India CBIC Standard Assessment',
        remaining_cartons: raw.cartons,
        remaining_cbm: round3(raw.cbm),
        remaining_weight_kg: round2(raw.weight_kg),
        risk_score: raw.risk_score,
        risk_tier: raw.risk_tier,
        excluded_by_user: true,
        reason: isExcludedByReceipt
          ? 'Compulsory Excluded by Receipt'
          : `Compulsory Excluded by Marka/Party (${raw.main_marka || raw.party})`,
      });
      continue;
    }
    if (raw.cartons <= 0 || (raw.cbm <= 0 && raw.weight_kg <= 0)) continue;
    const isMandatory =
      includeSet.has(rKey) ||
      Boolean(mKey && includeMarkaSet.has(mKey)) ||
      Boolean(pKey && includeMarkaSet.has(pKey)) ||
      Boolean(raw.mandatory);

    // Hold RESTRICTED cargo (e.g. Lighter Parts, Sex Toys, Sales-Head Restricted items) in Unassigned Stock unless user explicitly force-included it
    if (!isMandatory && raw.cargo_type === 'restricted') {
      unassigned.push({
        receipt_id: raw.receipt_id,
        receipt: raw.receipt,
        warehouse: raw.warehouse,
        warehouse_entry: raw.warehouse_entry || '',
        party: raw.party,
        phone: raw.phone || '',
        main_marka: raw.main_marka,
        sub_marka: raw.sub_marka || '',
        packaging: raw.packaging || 'Carton',
        commodity: raw.commodity,
        chinese: raw.chinese || '',
        english: raw.english,
        hsn_code: raw.hsn_code || '',
        date: raw.date,
        warehouse_remarks: raw.warehouse_remarks || raw.warehouse_notes || '',
        china_customs_remarks: raw.china_customs_remarks || 'China GACC Restricted Check',
        india_customs_remarks: raw.india_customs_remarks || 'India Customs Restricted / Prohibited Check',
        remaining_cartons: raw.cartons,
        remaining_cbm: round3(raw.cbm),
        remaining_weight_kg: round2(raw.weight_kg),
        risk_score: raw.risk_score,
        risk_tier: raw.risk_tier,
        excluded_by_user: false,
        reason: `RESTRICTED CARGO (${raw.risk_reasons?.[0] || 'Requires explicit approval'}) — held out unless force-loaded`,
      });
      continue;
    }

    // If user selected "Only Safe Containers (0% Risk)", hold all HIGH_RISK & BIS lots cleanly in Unassigned Stock (unless explicitly force-included by user)
    if (onlySafeContainers && !isMandatory && (raw.risk_tier === 'HIGH_RISK' || raw.bis_required)) {
      unassigned.push({
        receipt_id: raw.receipt_id,
        receipt: raw.receipt,
        warehouse: raw.warehouse,
        warehouse_entry: raw.warehouse_entry || '',
        party: raw.party,
        phone: raw.phone || '',
        main_marka: raw.main_marka,
        sub_marka: raw.sub_marka || '',
        packaging: raw.packaging || 'Carton',
        commodity: raw.commodity,
        chinese: raw.chinese || '',
        english: raw.english,
        hsn_code: raw.hsn_code || '',
        date: raw.date,
        warehouse_remarks: raw.warehouse_remarks || raw.warehouse_notes || '',
        china_customs_remarks: raw.china_customs_remarks || 'China GACC Standard Export Declaration',
        india_customs_remarks: raw.india_customs_remarks || 'India CBIC Standard Assessment',
        remaining_cartons: raw.cartons,
        remaining_cbm: round3(raw.cbm),
        remaining_weight_kg: round2(raw.weight_kg),
        risk_score: raw.risk_score,
        risk_tier: raw.risk_tier,
        excluded_by_user: false,
        reason: 'Held out — Only Safe Container Mode (0% High-Risk / 0% BIS)',
      });
      continue;
    }

    activePool.push({ ...raw, mandatory: isMandatory });
  }

  if (activePool.length === 0) {
    return { containers: [], unassigned_warehouse_goods: unassigned };
  }

  const totalPoolCbm = activePool.reduce((s, x) => s + x.cbm, 0);
  const totalPoolWeightKg = activePool.reduce((s, x) => s + x.weight_kg, 0);
  const totalRiskyPoolCbm = activePool.filter((x) => x.risk_tier === 'HIGH_RISK').reduce((s, x) => s + x.cbm, 0);
  const estimatedContainers = Math.max(1, Math.ceil(totalPoolCbm / targetCbm));

  // Mode-Aware 68 CBM = 28,000 kg Weight Scaling:
  // - ALLOW_SPLIT ("Normal / Optimize"): aggressively targets full 28,000 kg / 68.0 CBM (~411.76 kg/m³)
  // - EXCEPTION_ONLY ("Exceptionally Split"): moderate density target (keeps lots whole, splits max 1-2 only if needed)
  // - NO_SPLIT ("No Split"): 0 splits, packs whole lots tightly to ~68 CBM and upgrades weight via whole-lot swaps
  const poolAvgDensity = totalPoolCbm > 0 ? totalPoolWeightKg / totalPoolCbm : IDEAL_DENSITY_KG_PER_CBM;
  const modeDensityTarget =
    splitMode === 'ALLOW_SPLIT'
      ? IDEAL_DENSITY_KG_PER_CBM
      : splitMode === 'EXCEPTION_ONLY'
      ? Math.min(IDEAL_DENSITY_KG_PER_CBM, Math.max(poolAvgDensity * 1.22, 365))
      : Math.min(IDEAL_DENSITY_KG_PER_CBM, Math.max(poolAvgDensity * 1.30, 390));
  const effectiveTargetDensity =
    params.target_density_kg_per_cbm && params.target_density_kg_per_cbm >= 80 && params.target_density_kg_per_cbm <= 480
      ? splitMode === 'ALLOW_SPLIT'
        ? Math.max(params.target_density_kg_per_cbm, IDEAL_DENSITY_KG_PER_CBM * 0.96)
        : params.target_density_kg_per_cbm * 0.55 + modeDensityTarget * 0.45
      : modeDensityTarget;
  const targetWeightPerContainerKg = Math.min(maxWeightKg * 0.99, round2(effectiveTargetDensity * targetCbm));

  // Systematic Risk Distribution Cap (honors user Risk Cap ruler when provided):
  const learnedCap =
    params.risk_cap_pct !== undefined && params.risk_cap_pct >= 5 && params.risk_cap_pct <= 80
      ? round2((targetCbm * params.risk_cap_pct) / 100)
      : params.historical_profile?.risk_cap_per_container_cbm ?? round2(targetCbm * 0.25);
  const weightScaleFactor = ((params.space_weight_ratio_pct ?? 40) / 40);
  const cbmScaleFactor = ((100 - (params.space_weight_ratio_pct ?? 40)) / 60);
  const customerWeightScale = ((params.fast_customer_pct ?? 35) / 35);
  const fifoWeightScale = ((params.fifo_priority_pct ?? 70) / 70);
  const proportionalRiskShare = totalRiskyPoolCbm / estimatedContainers;
  const perContainerRiskCapCbm =
    estimatedContainers > 1
      ? Math.max(proportionalRiskShare * 1.15, Math.min(learnedCap, proportionalRiskShare + 2.5))
      : Math.max(learnedCap, targetCbm * 0.45);

  const bins: WorkingBin[] = [];
  const createBin = (): WorkingBin => {
    const bin: WorkingBin = { index: bins.length + 1, items: [], cbm: 0, weight_kg: 0, risky_cbm: 0, exception_splits: 0 };
    bins.push(bin);
    return bin;
  };

  // Remaining mutable stock map
  const remaining = new Map<string, { item: OptimizerReceiptInput; cartons: number; cbm: number; weight_kg: number }>();
  for (const it of activePool) {
    remaining.set(it.receipt_id, { item: it, cartons: it.cartons, cbm: it.cbm, weight_kg: it.weight_kg });
  }

  const assignToBin = (
    bin: WorkingBin,
    entry: { item: OptimizerReceiptInput; cartons: number; cbm: number; weight_kg: number },
    loadCtn: number,
    loadCbm: number,
    loadWt: number,
    isSplit: boolean,
    splitReason = ''
  ) => {
    const cleanCbm = round3(Math.min(loadCbm, entry.cbm));
    const cleanWt = round2(Math.min(loadWt, entry.weight_kg));
    const cleanCtn = Math.max(1, Math.min(entry.cartons, Math.round(loadCtn)));

    bin.items.push({
      ...entry.item,
      loaded_cartons: cleanCtn,
      loaded_cbm: cleanCbm,
      loaded_weight_kg: cleanWt,
      is_partial_split: isSplit,
      split_reason: isSplit ? splitReason || 'Exception Split: Closed 68 CBM gap' : '',
      mandatory_included: Boolean(entry.item.mandatory),
    });
    if (isSplit) bin.exception_splits += 1;
    bin.cbm = round3(bin.cbm + cleanCbm);
    bin.weight_kg = round2(bin.weight_kg + cleanWt);
    if (entry.item.risk_tier === 'HIGH_RISK') {
      bin.risky_cbm = round3(bin.risky_cbm + cleanCbm);
    }

    entry.cartons = Math.max(0, entry.cartons - cleanCtn);
    entry.cbm = round3(Math.max(0, entry.cbm - cleanCbm));
    entry.weight_kg = round2(Math.max(0, entry.weight_kg - cleanWt));
    if (entry.cbm <= 0.01 || entry.cartons <= 0) {
      remaining.delete(entry.item.receipt_id);
    }
  };

  // Step 2B: Lock User's Manually Pinned / Shifted / Swapped Assignments into their EXACT target containers
  // so ML re-optimizes (+/-) all remaining unpinned items around the user's changes to hit target CBM & weight balance!
  const pinnedList = (params.pinned_assignments || []).filter((p) => p && p.receipt && p.container_slot >= 1);
  if (pinnedList.length > 0) {
    const maxSlot = Math.min(25, Math.max(...pinnedList.map((p) => Math.floor(p.container_slot))));
    while (bins.length < maxSlot) createBin();
    for (const pin of pinnedList) {
      const targetKey = normalizeReceiptKey(pin.receipt);
      const entry = Array.from(remaining.values()).find((e) => normalizeReceiptKey(e.item.receipt) === targetKey);
      if (!entry) continue;
      const binIdx = Math.max(0, Math.min(bins.length - 1, Math.floor(pin.container_slot) - 1));
      const targetBin = bins[binIdx];
      const reqCtn =
        pin.loaded_cartons && pin.loaded_cartons > 0
          ? Math.min(entry.cartons, Math.round(pin.loaded_cartons))
          : entry.cartons;
      const ratio = entry.cartons > 0 ? Math.min(1, reqCtn / entry.cartons) : 1;
      const loadCbm = round3(entry.cbm * ratio);
      const loadWt = round2(entry.weight_kg * ratio);
      const isPartial = reqCtn < entry.cartons;
      entry.item.mandatory = true;
      assignToBin(
        targetBin,
        entry,
        reqCtn,
        loadCbm,
        loadWt,
        isPartial,
        isPartial ? `User manual qty (${reqCtn}/${entry.item.cartons} ctn)` : ''
      );
    }
  }

  // Step 3: Lock Mandatory Receipts (`include_receipts`) into Container 1 (spilling to Container 2+ if > 68 CBM / 28T)
  const mandatoryEntries = Array.from(remaining.values())
    .filter((e) => e.item.mandatory)
    .sort((a, b) => a.item.risk_score - b.item.risk_score || b.cbm - a.cbm);

  if (mandatoryEntries.length > 0) {
    createBin();
    for (const entry of mandatoryEntries) {
      while (remaining.has(entry.item.receipt_id)) {
        let placed = false;
        for (const bin of bins) {
          const cbmLeft = targetCbm + CBM_TOLERANCE - bin.cbm;
          const wtLeft = maxWeightKg - bin.weight_kg;
          if (entry.cbm <= cbmLeft + 1e-6 && entry.weight_kg <= wtLeft + 1e-6) {
            assignToBin(bin, entry, entry.cartons, entry.cbm, entry.weight_kg, false);
            placed = true;
            break;
          }
          // Partial split mandatory oversized receipt cleanly if container still has meaningful space
          if (cbmLeft >= 1.0 && wtLeft >= 200 && entry.cartons > 1) {
            const cbmPerCtn = entry.cbm / entry.cartons;
            const wtPerCtn = entry.weight_kg / entry.cartons;
            const maxCtnByCbm = cbmPerCtn > 0 ? Math.floor((targetCbm - bin.cbm) / cbmPerCtn) : entry.cartons;
            const maxCtnByWt = wtPerCtn > 0 ? Math.floor(wtLeft / wtPerCtn) : entry.cartons;
            const fitCtn = Math.min(entry.cartons, maxCtnByCbm, maxCtnByWt);
            if (fitCtn >= 1) {
              assignToBin(bin, entry, fitCtn, fitCtn * cbmPerCtn, fitCtn * wtPerCtn, fitCtn < entry.cartons);
              placed = true;
              break;
            }
          }
        }
        if (!placed) {
          createBin();
          // Guard against a single indivisible 1-carton item exceeding 68 CBM or 28T
          const fresh = bins[bins.length - 1];
          if (entry.cartons <= 1 && (entry.cbm > targetCbm + CBM_TOLERANCE || entry.weight_kg > maxWeightKg)) {
            assignToBin(fresh, entry, entry.cartons, entry.cbm, entry.weight_kg, false);
            break;
          }
        }
      }
    }
  }

  // Step 4: Fill Containers via CBM-First -> Weight-Balanced Knapsack with Systematic Risk Cap
  // Supports dedicated Fully Safe Containers AND per-container PRIMARY overrides (target_cbm, max_weight_kg, min_safe_pct, human_suggestion)
  const isSafeOnlyBin = (bin: WorkingBin) => onlySafeContainers || (safeContainersCount > 0 && bin.index <= safeContainersCount);
  const overridesBySlot = new Map<number, ContainerPlanOverride>();
  for (const ov of params.container_overrides || []) {
    if (ov && Number(ov.container_slot) >= 1) {
      overridesBySlot.set(Math.floor(Number(ov.container_slot)), ov);
    }
  }
  const getBinParams = (bin: WorkingBin) => {
    const ov = overridesBySlot.get(bin.index);
    const binTargetCbm =
      ov?.target_cbm !== undefined && Number.isFinite(ov.target_cbm) && ov.target_cbm >= 20 && ov.target_cbm <= 78
        ? round2(ov.target_cbm)
        : targetCbm;
    const binMaxWeightKg =
      ov?.max_weight_kg !== undefined && Number.isFinite(ov.max_weight_kg) && ov.max_weight_kg >= 5000 && ov.max_weight_kg <= 32000
        ? Math.round(ov.max_weight_kg)
        : maxWeightKg;
    const hasCustomSafe = ov?.min_safe_pct !== undefined && Number.isFinite(ov.min_safe_pct);
    const minSafePct = hasCustomSafe ? Math.max(0, Math.min(100, Number(ov!.min_safe_pct))) : undefined;
    const binStrictSafe = isSafeOnlyBin(bin) || (minSafePct !== undefined && minSafePct >= 99);
    const binRiskCapCbm =
      minSafePct !== undefined
        ? round3((binTargetCbm * Math.max(0, 100 - minSafePct)) / 100)
        : perContainerRiskCapCbm;
    const binTargetWtKg = Math.min(binMaxWeightKg * 0.96, round2(effectiveTargetDensity * binTargetCbm));
    const humanSuggestion = String(ov?.human_suggestion || '').trim();
    return { binTargetCbm, binMaxWeightKg, binStrictSafe, binRiskCapCbm, binTargetWtKg, humanSuggestion, hasOverride: Boolean(ov) };
  };

  const scoreHumanSuggestion = (item: OptimizerReceiptInput, suggestion: string): number => {
    if (!suggestion) return 0;
    const s = suggestion.toUpperCase();
    const itemBlob = `${item.receipt} ${item.main_marka} ${item.party} ${item.english} ${item.commodity} ${item.cargo_type || ''}`.toUpperCase();
    let bonus = 0;
    // Handle explicit "AVOID X" / "NO X" negative hints
    const avoidMatches = Array.from(s.matchAll(/(?:AVOID|NO|SKIP|EXCLUDE)\s+([A-Z0-9\-]{2,20})/g)).map((m) => m[1]);
    for (const tok of avoidMatches) {
      if (tok === 'HEAVY' && item.cbm > 0 && item.weight_kg / item.cbm > 350) bonus -= 3.5;
      else if (tok === 'RISK' || tok === 'RISKY' || tok === 'COPY') {
        if (item.risk_tier === 'HIGH_RISK') bonus -= 5.0;
      } else if (itemBlob.includes(tok)) {
        bonus -= 5.5;
      }
    }
    // Handle positive preference keywords & Marka/Receipt/Item tokens
    if (/\bLIGHT\b|\bVOLUM/.test(s) && item.cbm > 0 && item.weight_kg / item.cbm < 240) bonus += 2.2;
    if (/\bHEAVY\b/.test(s) && !/AVOID\s+HEAVY|NO\s+HEAVY/.test(s) && item.cbm > 0 && item.weight_kg / item.cbm > 320) bonus += 2.2;
    if (/\bSAFE\b/.test(s) && item.risk_tier === 'SAFE') bonus += 2.0;
    const STOP = new Set(['PREFER', 'PRIORITY', 'PRIORITIZE', 'LOAD', 'KEEP', 'USE', 'ONLY', 'MORE', 'LESS', 'MARKA', 'RECEIPT', 'CARGO', 'GOODS', 'ITEM', 'ITEMS', 'AVOID', 'SKIP', 'EXCLUDE', 'HEAVY', 'LIGHT', 'SAFE', 'RISK', 'RISKY', 'WITH', 'AND', 'THE', 'FOR']);
    const posTokens = s
      .replace(/(?:AVOID|NO|SKIP|EXCLUDE)\s+[A-Z0-9\-]{2,20}/g, ' ')
      .split(/[^A-Z0-9\-]+/)
      .filter((t) => t.length >= 2 && !STOP.has(t));
    for (const tok of posTokens) {
      if (itemBlob.includes(tok)) bonus += 4.0;
    }
    return bonus;
  };

  const fillSingleBin = (bin: WorkingBin, enforceRiskCap: boolean) => {
    let guard = 0;
    const stopGap = strictTargetCbm ? 0.02 : 0.15;
    const upperTol = strictTargetCbm && enforceRiskCap ? 0.15 : CBM_TOLERANCE;
    const { binTargetCbm, binMaxWeightKg, binStrictSafe, binRiskCapCbm, binTargetWtKg, humanSuggestion } = getBinParams(bin);
    while (remaining.size > 0 && bin.cbm < binTargetCbm - stopGap && guard < 400) {
      guard++;
      const cbmLeft = binTargetCbm - bin.cbm;
      const cbmHardCap = binTargetCbm + upperTol - bin.cbm;
      const wtLeft = binMaxWeightKg - bin.weight_kg;
      if (cbmLeft <= stopGap || wtLeft <= 20) break;

      const desiredDensity =
        cbmLeft > 0
          ? Math.max(
              50,
              Math.min(
                wtLeft / cbmLeft,
                Math.max(100, (binTargetWtKg - bin.weight_kg) / cbmLeft)
              )
            )
          : poolAvgDensity;
      const pool = Array.from(remaining.values());

      // Pass 1: Whole-receipt best-fit Multi-Dimensional Knapsack scoring (binTargetCbm mandatory + systematic weight balance)
      let bestWhole: { entry: typeof pool[0]; score: number } | null = null;
      for (const entry of pool) {
        if (entry.cbm > cbmHardCap || entry.weight_kg > wtLeft) continue;
        const isHighRisk = entry.item.risk_tier === 'HIGH_RISK';
        if (binStrictSafe && (isHighRisk || entry.item.bis_required)) {
          continue;
        }
        if (enforceRiskCap && isHighRisk && bin.risky_cbm + entry.cbm > binRiskCapCbm + 0.25) {
          continue;
        }
        const density = entry.cbm > 0 ? entry.weight_kg / entry.cbm : 0;
        // Primary (MANDATORY): CBM fit toward binTargetCbm
        const cbmUtilizationGain = entry.cbm / Math.max(1, cbmLeft);
        const gapBonus = Math.abs(cbmLeft - entry.cbm) <= CBM_TOLERANCE ? 2.2 : 0;
        // Secondary (SYSTEMATIC WEIGHT): pull running container density directly toward effectiveTargetDensity (binTargetWtKg / binTargetCbm)
        const projectedCbm = bin.cbm + entry.cbm;
        const projectedWt = bin.weight_kg + entry.weight_kg;
        const projectedDensity = projectedCbm > 0 ? projectedWt / projectedCbm : effectiveTargetDensity;
        const projectedDensityErr = Math.abs(projectedDensity - effectiveTargetDensity);
        const stepDensityErr = Math.abs(density - desiredDensity);
        const weightBalanceScore =
          Math.max(0, 1.0 - projectedDensityErr / 320) * 2.6 +
          Math.max(0, 1.0 - stepDensityErr / 420) * 1.4;
        // Guard against packing too heavy too early (leave weight headroom so container always reaches full 68.0 CBM within 28T limit)
        const remainingWtAfter = binMaxWeightKg - projectedWt;
        const remainingCbmAfter = Math.max(0, binTargetCbm - projectedCbm);
        const minSafeHeadroomDensity = Math.min(200, Math.max(130, effectiveTargetDensity * 0.72));
        const weightHeadroomPenalty =
          remainingCbmAfter > 1.0 && remainingWtAfter / remainingCbmAfter < minSafeHeadroomDensity ? -3.6 : 0;
        // Systematic risk distribution: pull high-risk items proportionally into EVERY container (respecting binRiskCapCbm)
        const targetRiskForBin = Math.min(binRiskCapCbm, Math.max(0, proportionalRiskShare));
        const riskBonus = isHighRisk
          ? bin.risky_cbm < targetRiskForBin * 0.9
            ? 2.2
            : bin.risky_cbm < binRiskCapCbm * 0.9
              ? 0.4
              : -1.5
          : entry.item.risk_tier === 'SAFE'
            ? 0.35
            : 0.25;

        // Learned historical party/marka preference bonus + Recency / FIFO priority mode + Human Suggestion
        const markaPriorKey = String(entry.item.main_marka || entry.item.party || '').trim().toUpperCase();
        const learnedPartyBonus = (partyPriors[markaPriorKey] || 0) * 0.45 * customerWeightScale;
        const parsedMs =
          entry.item.effective_date_ms && Number.isFinite(entry.item.effective_date_ms)
            ? entry.item.effective_date_ms
            : entry.item.date
              ? Date.parse(entry.item.date)
              : NaN;
        const ageDays = Number.isFinite(parsedMs) ? Math.max(0, Math.min(180, (Date.now() - parsedMs) / 86_400_000)) : 30;
        let agePriorityBonus = 0;
        if (goodsOrderMode === 'LIFO_RECENT') {
          // Strongly prioritize newest / most recently updated goods first
          const freshness = Math.max(0, 1 - Math.min(60, ageDays) / 60);
          agePriorityBonus = freshness * 3.4;
        } else if (goodsOrderMode === 'FIFO_OLDEST') {
          agePriorityBonus = (Math.min(90, ageDays) / 90) * 1.4 * fifoWeightScale;
        } else {
          agePriorityBonus = (Math.min(90, ageDays) / 90) * 0.65 * fifoWeightScale;
        }

        const chinaVerifiedBonus = entry.item.china_verified ? 0.65 : -0.35;
        const humanBonus = scoreHumanSuggestion(entry.item, humanSuggestion);

        const score =
          cbmUtilizationGain * 3.2 * cbmScaleFactor +
          gapBonus +
          weightBalanceScore * weightScaleFactor +
          weightHeadroomPenalty +
          riskBonus +
          learnedPartyBonus +
          agePriorityBonus +
          chinaVerifiedBonus +
          humanBonus;
        if (!bestWhole || score > bestWhole.score) {
          bestWhole = { entry, score };
        }
      }

      if (bestWhole) {
        const e = bestWhole.entry;
        assignToBin(bin, e, e.cartons, e.cbm, e.weight_kg, false);
        continue;
      }

      // Pass 1B: Exact binTargetCbm 1-for-1 Whole-Lot Swap Closer (no split needed if swapping 1 item hits exact target!)
      if (strictTargetCbm && cbmLeft > 0.03 && cbmLeft <= 12.0 && bin.items.length > 0) {
        let bestSwap: { binIdx: number; entry: typeof pool[0]; newErr: number } | null = null;
        const curErr = Math.abs(binTargetCbm - bin.cbm);
        for (let bi = 0; bi < bin.items.length; bi++) {
          const curItem = bin.items[bi];
          if (curItem.mandatory_included || curItem.is_partial_split) continue;
          for (const cand of pool) {
            if (binStrictSafe && (cand.item.risk_tier === 'HIGH_RISK' || cand.item.bis_required)) continue;
            const newCbm = bin.cbm - curItem.loaded_cbm + cand.cbm;
            const newWt = bin.weight_kg - curItem.loaded_weight_kg + cand.weight_kg;
            if (newCbm > binTargetCbm + upperTol || newWt > binMaxWeightKg) continue;
            const newRisky =
              bin.risky_cbm -
              (curItem.risk_tier === 'HIGH_RISK' ? curItem.loaded_cbm : 0) +
              (cand.item.risk_tier === 'HIGH_RISK' ? cand.cbm : 0);
            if (enforceRiskCap && newRisky > binRiskCapCbm + 0.25) continue;
            const newErr = Math.abs(binTargetCbm - newCbm);
            if (newErr < curErr - 0.03 && (!bestSwap || newErr < bestSwap.newErr)) {
              bestSwap = { binIdx: bi, entry: cand, newErr };
            }
          }
        }
        if (bestSwap) {
          const removed = bin.items.splice(bestSwap.binIdx, 1)[0];
          bin.cbm = round3(bin.cbm - removed.loaded_cbm);
          bin.weight_kg = round2(bin.weight_kg - removed.loaded_weight_kg);
          if (removed.risk_tier === 'HIGH_RISK') {
            bin.risky_cbm = round3(Math.max(0, bin.risky_cbm - removed.loaded_cbm));
          }
          // Return removed whole item cleanly back to remaining pool
          const existingRem = remaining.get(removed.receipt_id);
          if (existingRem) {
            existingRem.cartons += removed.loaded_cartons;
            existingRem.cbm = round3(existingRem.cbm + removed.loaded_cbm);
            existingRem.weight_kg = round2(existingRem.weight_kg + removed.loaded_weight_kg);
          } else {
            remaining.set(removed.receipt_id, {
              item: removed,
              cartons: removed.loaded_cartons,
              cbm: removed.loaded_cbm,
              weight_kg: removed.loaded_weight_kg,
            });
          }
          assignToBin(bin, bestSwap.entry, bestSwap.entry.cartons, bestSwap.entry.cbm, bestSwap.entry.weight_kg, false);
          continue;
        }
      }

      // Pass 1B-2: In NO_SPLIT mode, also try 1-for-2 Whole-Lot Swap Closer so containers hit ~68.0 CBM without ANY split!
      if (splitMode === 'NO_SPLIT' && strictTargetCbm && cbmLeft > 0.35 && bin.items.length > 0 && pool.length >= 2) {
        const curErr = Math.abs(binTargetCbm - bin.cbm);
        let bestPairSwap: { binIdx: number; e1: typeof pool[0]; e2: typeof pool[0]; newErr: number } | null = null;
        const smallPool = pool.filter((p) => p.cbm <= 18).slice(0, 28);
        for (let bi = 0; bi < bin.items.length; bi++) {
          const curItem = bin.items[bi];
          if (curItem.mandatory_included || curItem.is_partial_split) continue;
          for (let i = 0; i < smallPool.length; i++) {
            const p1 = smallPool[i];
            if (binStrictSafe && (p1.item.risk_tier === 'HIGH_RISK' || p1.item.bis_required)) continue;
            for (let j = i + 1; j < smallPool.length; j++) {
              const p2 = smallPool[j];
              if (binStrictSafe && (p2.item.risk_tier === 'HIGH_RISK' || p2.item.bis_required)) continue;
              const newCbm = bin.cbm - curItem.loaded_cbm + p1.cbm + p2.cbm;
              const newWt = bin.weight_kg - curItem.loaded_weight_kg + p1.weight_kg + p2.weight_kg;
              if (newCbm > binTargetCbm + upperTol || newWt > binMaxWeightKg) continue;
              const newRisky =
                bin.risky_cbm -
                (curItem.risk_tier === 'HIGH_RISK' ? curItem.loaded_cbm : 0) +
                (p1.item.risk_tier === 'HIGH_RISK' ? p1.cbm : 0) +
                (p2.item.risk_tier === 'HIGH_RISK' ? p2.cbm : 0);
              if (enforceRiskCap && newRisky > binRiskCapCbm + 0.25) continue;
              const newErr = Math.abs(binTargetCbm - newCbm);
              if (newErr < curErr - 0.08 && (!bestPairSwap || newErr < bestPairSwap.newErr)) {
                bestPairSwap = { binIdx: bi, e1: p1, e2: p2, newErr };
              }
            }
          }
        }
        if (bestPairSwap) {
          const removed = bin.items.splice(bestPairSwap.binIdx, 1)[0];
          bin.cbm = round3(bin.cbm - removed.loaded_cbm);
          bin.weight_kg = round2(bin.weight_kg - removed.loaded_weight_kg);
          if (removed.risk_tier === 'HIGH_RISK') {
            bin.risky_cbm = round3(Math.max(0, bin.risky_cbm - removed.loaded_cbm));
          }
          remaining.set(removed.receipt_id, {
            item: removed,
            cartons: removed.loaded_cartons,
            cbm: removed.loaded_cbm,
            weight_kg: removed.loaded_weight_kg,
          });
          assignToBin(bin, bestPairSwap.e1, bestPairSwap.e1.cartons, bestPairSwap.e1.cbm, bestPairSwap.e1.weight_kg, false);
          assignToBin(bin, bestPairSwap.e2, bestPairSwap.e2.cartons, bestPairSwap.e2.cbm, bestPairSwap.e2.weight_kg, false);
          continue;
        }
      }

      // Pass 2: Split Policy:
      // - NO_SPLIT: 0 splits allowed
      // - EXCEPTION_ONLY: Moderate — split ONLY if needed (max 2 splits when container still below 67.6 CBM)
      // - ALLOW_SPLIT ("Normal / Optimize"): Aggressive — unlimited splits to hit exact 68.00 CBM & 28.00 Tons
      if (splitMode === 'NO_SPLIT') {
        break;
      }
      const minGapForExceptionSplit = splitMode === 'ALLOW_SPLIT' ? 0.02 : (strictTargetCbm ? 0.35 : 1.5);
      const maxExceptionSplits = splitMode === 'EXCEPTION_ONLY' ? (strictTargetCbm ? 2 : 1) : 999;
      if (splitMode === 'EXCEPTION_ONLY' && (bin.exception_splits >= maxExceptionSplits || cbmLeft < minGapForExceptionSplit)) {
        break;
      }

      let bestSplit: { entry: typeof pool[0]; fitCtn: number; fitCbm: number; fitWt: number; score: number; reason: string; isPartial: boolean } | null = null;
      for (const entry of pool) {
        if (entry.cartons <= 0 || entry.cbm <= 0) continue;
        if (entry.cartons <= 1 && enforceRiskCap) continue;
        if (binStrictSafe && (entry.item.risk_tier === 'HIGH_RISK' || entry.item.bis_required)) continue;
        const cbmPerCtn = entry.cbm / entry.cartons;
        const wtPerCtn = entry.weight_kg / entry.cartons;
        const isHighRisk = entry.item.risk_tier === 'HIGH_RISK';
        let maxCbmAllowed = cbmLeft;
        let reason = `Exception Split: Exact ${binTargetCbm.toFixed(1)} CBM match`;
        if (enforceRiskCap && isHighRisk) {
          const riskRoom = binRiskCapCbm - bin.risky_cbm;
          if (riskRoom < cbmPerCtn) continue;
          if (riskRoom < maxCbmAllowed) {
            maxCbmAllowed = riskRoom;
            reason = 'Exception Split: High-risk lot capped proportionally across containers';
          }
        }
        const byWt = wtPerCtn > 0 ? Math.floor(wtLeft / wtPerCtn) : entry.cartons;
        const maxAllowedCtns = enforceRiskCap ? Math.min(entry.cartons - 1, byWt) : Math.min(entry.cartons, byWt);
        // Try floor, round, and ceil carton counts within upperTol so containers cleanly reach 67.6–68.2 CBM
        const ctnCandidates = Array.from(
          new Set([
            Math.floor(maxCbmAllowed / cbmPerCtn),
            Math.round(maxCbmAllowed / cbmPerCtn),
            Math.ceil(maxCbmAllowed / cbmPerCtn),
          ])
        ).filter((n) => n >= 1 && n <= maxAllowedCtns);

        for (const fitCtn of ctnCandidates) {
          const fitCbm = round3(fitCtn * cbmPerCtn);
          const fitWt = round2(fitCtn * wtPerCtn);
          if (bin.cbm + fitCbm > binTargetCbm + upperTol || bin.weight_kg + fitWt > binMaxWeightKg) continue;

          const residualGap = Math.abs(binTargetCbm - (bin.cbm + fitCbm));
          const projectedCbm = bin.cbm + fitCbm;
          const projectedWt = bin.weight_kg + fitWt;
          const projectedDensity = projectedCbm > 0 ? projectedWt / projectedCbm : effectiveTargetDensity;
          const densityScore = Math.max(0, 1 - Math.abs(projectedDensity - effectiveTargetDensity) / 320) * 2.2;
          // Strongly prioritize smallest residualGap to hit EXACT 68.00 CBM while balancing container weight!
          const score = (20 - residualGap * 12) * 3.0 + densityScore + (isHighRisk ? -0.3 : 0.3);
          if (!bestSplit || score > bestSplit.score) {
            bestSplit = { entry, fitCtn, fitCbm, fitWt, score, reason, isPartial: fitCtn < entry.cartons };
          }
        }
      }

      if (bestSplit) {
        assignToBin(bin, bestSplit.entry, bestSplit.fitCtn, bestSplit.fitCbm, bestSplit.fitWt, bestSplit.isPartial, bestSplit.isPartial ? bestSplit.reason : '');
        continue;
      }

      break;
    }

    // Pass 1C: Weight-Maximizing 28-Ton Upgrade Swap Pass (keeps exact ~68.0 CBM while packing maximum weight up to 28,000 kg!)
    const minWtGainThreshold = splitMode === 'EXCEPTION_ONLY' ? 350 : 120;
    let wtSwapGuard = 0;
    while (bin.cbm >= binTargetCbm - CBM_TOLERANCE && bin.weight_kg < binMaxWeightKg - 250 && remaining.size > 0 && wtSwapGuard < 25) {
      wtSwapGuard++;
      const pool = Array.from(remaining.values());
      let bestWtUpgrade: { binIdx: number; entry: typeof pool[0]; wtGain: number } | null = null;
      for (let bi = 0; bi < bin.items.length; bi++) {
        const cur = bin.items[bi];
        if (cur.mandatory_included || cur.is_partial_split) continue;
        for (const cand of pool) {
          if (cand.item.cargo_type === 'restricted') continue;
          if (binStrictSafe && (cand.item.risk_tier === 'HIGH_RISK' || cand.item.bis_required)) continue;
          const wtGain = cand.weight_kg - cur.loaded_weight_kg;
          if (wtGain < minWtGainThreshold) continue;
          const newWt = bin.weight_kg + wtGain;
          const newCbm = bin.cbm - cur.loaded_cbm + cand.cbm;
          if (newWt > binMaxWeightKg || newCbm < binTargetCbm - CBM_TOLERANCE || newCbm > binTargetCbm + upperTol) continue;
          const newRisky =
            bin.risky_cbm -
            (cur.risk_tier === 'HIGH_RISK' ? cur.loaded_cbm : 0) +
            (cand.item.risk_tier === 'HIGH_RISK' ? cand.cbm : 0);
          if (enforceRiskCap && newRisky > binRiskCapCbm + 0.25) continue;
          if (!bestWtUpgrade || wtGain > bestWtUpgrade.wtGain) {
            bestWtUpgrade = { binIdx: bi, entry: cand, wtGain };
          }
        }
      }
      if (!bestWtUpgrade) break;
      const removed = bin.items.splice(bestWtUpgrade.binIdx, 1)[0];
      bin.cbm = round3(bin.cbm - removed.loaded_cbm);
      bin.weight_kg = round2(bin.weight_kg - removed.loaded_weight_kg);
      if (removed.risk_tier === 'HIGH_RISK') {
        bin.risky_cbm = round3(Math.max(0, bin.risky_cbm - removed.loaded_cbm));
      }
      const existingRem = remaining.get(removed.receipt_id);
      if (existingRem) {
        existingRem.cartons += removed.loaded_cartons;
        existingRem.cbm = round3(existingRem.cbm + removed.loaded_cbm);
        existingRem.weight_kg = round2(existingRem.weight_kg + removed.loaded_weight_kg);
      } else {
        remaining.set(removed.receipt_id, {
          item: removed,
          cartons: removed.loaded_cartons,
          cbm: removed.loaded_cbm,
          weight_kg: removed.loaded_weight_kg,
        });
      }
      assignToBin(bin, bestWtUpgrade.entry, bestWtUpgrade.entry.cartons, bestWtUpgrade.entry.cbm, bestWtUpgrade.entry.weight_kg, false);
    }

    // Pass 2B: Aggressive Carton-Cut 68 CBM = 28T Weight Maximizer (ONLY in ALLOW_SPLIT "Normal / Optimize" mode!)
    // Slices light cartons out of the container and replaces that exact CBM with dense heavy cartons from warehouse stock
    // to aggressively achieve BOTH 68.00 CBM AND up to 28,000 kg (28 Tons)!
    if (splitMode === 'ALLOW_SPLIT') {
      let cutGuard = 0;
      while (bin.cbm >= binTargetCbm - CBM_TOLERANCE && bin.weight_kg < binMaxWeightKg - 150 && remaining.size > 0 && cutGuard < 20) {
        cutGuard++;
        // Find lightest-density non-mandatory item inside the bin with >= 2 cartons
        let lightIdx = -1;
        let lightDensity = Infinity;
        for (let bi = 0; bi < bin.items.length; bi++) {
          const it = bin.items[bi];
          if (it.mandatory_included || it.loaded_cartons < 2 || it.loaded_cbm <= 0.2) continue;
          const d = it.loaded_weight_kg / it.loaded_cbm;
          if (d < lightDensity) {
            lightDensity = d;
            lightIdx = bi;
          }
        }
        if (lightIdx < 0) break;
        const lightItem = bin.items[lightIdx];
        const lightCbmPerCtn = lightItem.loaded_cbm / lightItem.loaded_cartons;
        const lightWtPerCtn = lightItem.loaded_weight_kg / lightItem.loaded_cartons;

        // Find heaviest-density eligible item in remaining stock
        let heavyEntry: { item: OptimizerReceiptInput; cartons: number; cbm: number; weight_kg: number } | null = null;
        let heavyDensity = lightDensity + 45;
        for (const cand of Array.from(remaining.values())) {
          if (cand.cartons < 1 || cand.cbm <= 0 || cand.item.cargo_type === 'restricted') continue;
          if (cand.item.receipt_id === lightItem.receipt_id) continue;
          if (binStrictSafe && (cand.item.risk_tier === 'HIGH_RISK' || cand.item.bis_required)) continue;
          if (enforceRiskCap && cand.item.risk_tier === 'HIGH_RISK' && bin.risky_cbm >= binRiskCapCbm - 0.15) continue;
          const d = cand.weight_kg / cand.cbm;
          if (d > heavyDensity) {
            heavyDensity = d;
            heavyEntry = cand;
          }
        }
        if (!heavyEntry) break;

        const heavyCbmPerCtn = heavyEntry.cbm / heavyEntry.cartons;
        const heavyWtPerCtn = heavyEntry.weight_kg / heavyEntry.cartons;
        const netWtGainPerCbm = heavyDensity - lightDensity;
        if (netWtGainPerCbm <= 30 || heavyCbmPerCtn <= 0 || lightCbmPerCtn <= 0) break;

        const wtHeadroom = binMaxWeightKg - bin.weight_kg;
        let maxSwapCbm = Math.min(
          lightItem.loaded_cbm - lightCbmPerCtn,
          heavyEntry.cbm,
          wtHeadroom / netWtGainPerCbm
        );
        if (enforceRiskCap && heavyEntry.item.risk_tier === 'HIGH_RISK' && lightItem.risk_tier !== 'HIGH_RISK') {
          maxSwapCbm = Math.min(maxSwapCbm, Math.max(0, binRiskCapCbm - bin.risky_cbm));
        }
        const addHeavyCtns = Math.min(heavyEntry.cartons, Math.max(1, Math.floor(maxSwapCbm / heavyCbmPerCtn)));
        const addHeavyCbm = addHeavyCtns * heavyCbmPerCtn;
        const trimLightCtns = Math.min(
          lightItem.loaded_cartons - 1,
          Math.max(1, Math.round((bin.cbm + addHeavyCbm - binTargetCbm) / lightCbmPerCtn))
        );
        if (addHeavyCtns < 1 || trimLightCtns < 1) break;

        const trimLightCbm = round3(trimLightCtns * lightCbmPerCtn);
        const trimLightWt = round2(trimLightCtns * lightWtPerCtn);
        const finalHeavyCbm = round3(addHeavyCtns * heavyCbmPerCtn);
        const finalHeavyWt = round2(addHeavyCtns * heavyWtPerCtn);
        const nextBinCbm = round3(bin.cbm - trimLightCbm + finalHeavyCbm);
        const nextBinWt = round2(bin.weight_kg - trimLightWt + finalHeavyWt);

        if (
          nextBinWt <= bin.weight_kg + 50 ||
          nextBinWt > binMaxWeightKg ||
          nextBinCbm < binTargetCbm - CBM_TOLERANCE ||
          nextBinCbm > binTargetCbm + upperTol
        ) {
          break;
        }

        // Trim cartons from lightItem and return them cleanly to remaining warehouse stock
        lightItem.loaded_cartons -= trimLightCtns;
        lightItem.loaded_cbm = round3(Math.max(0.01, lightItem.loaded_cbm - trimLightCbm));
        lightItem.loaded_weight_kg = round2(Math.max(0.1, lightItem.loaded_weight_kg - trimLightWt));
        lightItem.is_partial_split = true;
        lightItem.split_reason = 'Optimize Split: Trimmed light cartons to maximize 68 CBM = 28T payload';
        bin.cbm = round3(bin.cbm - trimLightCbm);
        bin.weight_kg = round2(bin.weight_kg - trimLightWt);
        if (lightItem.risk_tier === 'HIGH_RISK') {
          bin.risky_cbm = round3(Math.max(0, bin.risky_cbm - trimLightCbm));
        }

        const existingLightRem = remaining.get(lightItem.receipt_id);
        if (existingLightRem) {
          existingLightRem.cartons += trimLightCtns;
          existingLightRem.cbm = round3(existingLightRem.cbm + trimLightCbm);
          existingLightRem.weight_kg = round2(existingLightRem.weight_kg + trimLightWt);
        } else {
          remaining.set(lightItem.receipt_id, {
            item: lightItem,
            cartons: trimLightCtns,
            cbm: trimLightCbm,
            weight_kg: trimLightWt,
          });
        }

        assignToBin(
          bin,
          heavyEntry,
          addHeavyCtns,
          finalHeavyCbm,
          finalHeavyWt,
          addHeavyCtns < heavyEntry.cartons,
          'Optimize Split: Dense cargo sliced in for 68 CBM = 28T target'
        );
      }
    }
  };

  // Ensure at least 1 bin exists
  if (bins.length === 0) createBin();

  // Fill existing bins (from mandatory items) + open additional containers until inventory is packed
  let containerGuard = 0;
  while (remaining.size > 0 && containerGuard < 40) {
    containerGuard++;
    // Fill any under-utilized existing bin first
    let progressed = false;
    for (const bin of bins) {
      const bp = getBinParams(bin);
      if (bin.cbm < bp.binTargetCbm - 0.03 && bin.weight_kg < bp.binMaxWeightKg - 50) {
        const beforeCbm = bin.cbm;
        fillSingleBin(bin, true);
        if (bin.cbm < bp.binTargetCbm - 0.05 && !bp.hasOverride) {
          fillSingleBin(bin, false);
        }
        if (bin.cbm > beforeCbm + 0.001) progressed = true;
      }
    }
    if (remaining.size === 0) break;

    // Check if remaining items can still fill a new container or are only high-risk remainders
    const remCbm = Array.from(remaining.values()).reduce((s, e) => s + e.cbm, 0);
    if (!progressed) {
      // If an existing bin still has room and only risk cap blocked filling it, relax cap slightly ONLY if no safe goods remain
      // AND never violate an explicit per-container Safe Level user override!
      const anySafeLeft = Array.from(remaining.values()).some((e) => e.item.risk_tier !== 'HIGH_RISK');
      if (!anySafeLeft) {
        for (const bin of bins) {
          const bp = getBinParams(bin);
          if (!bp.hasOverride && bin.cbm < bp.binTargetCbm - 0.5) {
            const before = bin.cbm;
            fillSingleBin(bin, false);
            if (bin.cbm > before + 0.001) progressed = true;
          }
        }
      }
    }
    if (remaining.size === 0) break;

    // Strict Mandatory 68 CBM Rule: NEVER open a half-empty container when strictTargetCbm is ON!
    // Leftover cargo < (targetCbm - 0.5) stays cleanly in warehouse balance waiting for next arrival.
    const remWt = Array.from(remaining.values()).reduce((s, e) => s + e.weight_kg, 0);
    const minCbmToOpenNext = strictTargetCbm ? targetCbm - CBM_TOLERANCE : 25.0;
    const canFillNextByCbmOrWt = remCbm >= minCbmToOpenNext || remWt >= maxWeightKg * 0.94;
    if (canFillNextByCbmOrWt) {
      const nextBin = createBin();
      const nextBp = getBinParams(nextBin);
      const before = nextBin.cbm;
      fillSingleBin(nextBin, true);
      if (nextBin.cbm < nextBp.binTargetCbm - CBM_TOLERANCE && !nextBp.hasOverride) {
        fillSingleBin(nextBin, false);
      }
      // If the risk-cap-first pass greedily locked a heavy low-CBM lot and failed to reach 68 CBM
      // even though remaining stock >= 68 CBM (e.g., 74 CBM balance), rollback and pack cleanly from scratch
      // without risk-cap distortion so we never dump a 68+ CBM pool into Balance!
      const minKeepCbm = strictTargetCbm ? targetCbm - CBM_TOLERANCE : 20.0;
      const initialHitWt = nextBin.weight_kg >= maxWeightKg * 0.94;
      const initialHasMandatory = nextBin.items.some((it) => it.mandatory_included);
      if (
        nextBin.cbm < minKeepCbm &&
        !initialHitWt &&
        !initialHasMandatory &&
        !nextBp.hasOverride &&
        !nextBp.binStrictSafe &&
        (remCbm >= minKeepCbm || remWt >= maxWeightKg * 0.94)
      ) {
        for (const it of nextBin.items) {
          const existingRem = remaining.get(it.receipt_id);
          if (existingRem) {
            existingRem.cartons += it.loaded_cartons;
            existingRem.cbm = round3(existingRem.cbm + it.loaded_cbm);
            existingRem.weight_kg = round2(existingRem.weight_kg + it.loaded_weight_kg);
          } else {
            remaining.set(it.receipt_id, {
              item: it,
              cartons: it.loaded_cartons,
              cbm: it.loaded_cbm,
              weight_kg: it.loaded_weight_kg,
            });
          }
        }
        nextBin.items = [];
        nextBin.cbm = 0;
        nextBin.weight_kg = 0;
        nextBin.risky_cbm = 0;
        nextBin.exception_splits = 0;
        fillSingleBin(nextBin, false);
      }
      if (nextBin.items.length === 0 || nextBin.cbm <= before + 0.001) {
        bins.pop();
        break;
      }
      const hasMandatory = nextBin.items.some((it) => it.mandatory_included);
      const hitWeightLimit = nextBin.weight_kg >= maxWeightKg * 0.94;
      if (nextBin.cbm < minKeepCbm && !hitWeightLimit && !hasMandatory) {
        bins.pop();
        for (const it of nextBin.items) {
          unassigned.push({
            receipt_id: it.receipt_id,
            receipt: it.receipt,
            warehouse: it.warehouse,
            warehouse_entry: it.warehouse_entry || '',
            party: it.party,
            phone: it.phone || '',
            main_marka: it.main_marka,
            sub_marka: it.sub_marka || '',
            packaging: it.packaging || 'Carton',
            commodity: it.commodity,
            chinese: it.chinese || '',
            english: it.english,
            hsn_code: it.hsn_code || '',
            date: it.date,
            warehouse_remarks: it.warehouse_remarks || it.warehouse_notes || '',
            china_customs_remarks: it.china_customs_remarks || 'China GACC Standard Export Declaration',
            india_customs_remarks: it.india_customs_remarks || 'India CBIC Standard Assessment',
            remaining_cartons: it.loaded_cartons,
            remaining_cbm: it.loaded_cbm,
            remaining_weight_kg: it.loaded_weight_kg,
            risk_score: it.risk_score,
            risk_tier: it.risk_tier,
            excluded_by_user: false,
            reason: `Held in warehouse — ${round2(nextBin.cbm)} m³ is below compulsory ${targetCbm} m³ full container fill (no half-empty containers)`,
          });
        }
        break;
      }
    } else {
      break;
    }
  }

  // Final Strict 68 CBM Transport Safety Gate:
  // Drop any non-mandatory container that failed to reach compulsory targetCbm - 0.5 (unless payload weight >= 94% of maxWeightKg)
  // so NO half-empty container is ever planned for ocean/road transport!
  if (strictTargetCbm) {
    for (let bi = bins.length - 1; bi >= 0; bi--) {
      const b = bins[bi];
      const bp = getBinParams(b);
      const hasMandatory = b.items.some((it) => it.mandatory_included) || bp.hasOverride;
      const hitWeightLimit = b.weight_kg >= bp.binMaxWeightKg * 0.94;
      if (b.items.length === 0 || (b.cbm < bp.binTargetCbm - CBM_TOLERANCE && !hitWeightLimit && !hasMandatory)) {
        bins.splice(bi, 1);
        for (const it of b.items) {
          unassigned.push({
            receipt_id: it.receipt_id,
            receipt: it.receipt,
            warehouse: it.warehouse,
            warehouse_entry: it.warehouse_entry || '',
            party: it.party,
            phone: it.phone || '',
            main_marka: it.main_marka,
            sub_marka: it.sub_marka || '',
            packaging: it.packaging || 'Carton',
            commodity: it.commodity,
            chinese: it.chinese || '',
            english: it.english,
            hsn_code: it.hsn_code || '',
            date: it.date,
            warehouse_remarks: it.warehouse_remarks || it.warehouse_notes || '',
            china_customs_remarks: it.china_customs_remarks || 'China GACC Standard Export Declaration',
            india_customs_remarks: it.india_customs_remarks || 'India CBIC Standard Assessment',
            remaining_cartons: it.loaded_cartons,
            remaining_cbm: it.loaded_cbm,
            remaining_weight_kg: it.loaded_weight_kg,
            risk_score: it.risk_score,
            risk_tier: it.risk_tier,
            excluded_by_user: false,
            reason: `Held in warehouse — ${round2(b.cbm)} m³ available is less than compulsory ${targetCbm} m³ full container`,
          });
        }
      }
    }
  }

  // Any leftover remaining items go to unassigned_warehouse_goods[]
  for (const entry of remaining.values()) {
    unassigned.push({
      receipt_id: entry.item.receipt_id,
      receipt: entry.item.receipt,
      warehouse: entry.item.warehouse,
      warehouse_entry: entry.item.warehouse_entry || '',
      party: entry.item.party,
      phone: entry.item.phone || '',
      main_marka: entry.item.main_marka,
      sub_marka: entry.item.sub_marka || '',
      packaging: entry.item.packaging || 'Carton',
      commodity: entry.item.commodity,
      chinese: entry.item.chinese || '',
      english: entry.item.english,
      hsn_code: entry.item.hsn_code || '',
      date: entry.item.date,
      warehouse_remarks: entry.item.warehouse_remarks || entry.item.warehouse_notes || '',
      china_customs_remarks: entry.item.china_customs_remarks || 'China GACC Standard Export Declaration',
      india_customs_remarks: entry.item.india_customs_remarks || 'India CBIC Standard Assessment',
      remaining_cartons: entry.cartons,
      remaining_cbm: round3(entry.cbm),
      remaining_weight_kg: round2(entry.weight_kg),
      risk_score: entry.item.risk_score,
      risk_tier: entry.item.risk_tier,
      excluded_by_user: false,
      reason: 'Remaining warehouse stock queued for subsequent 40ft container',
    });
  }

  // Step 4B: Systematic Cross-Container Weight Equalization Pass
  // Swap compatible same-risk-tier receipts between heavier & lighter containers while keeping
  // mandatory 68.0 CBM (+/- 0.5 CBM), <= 28,000 kg weight cap, and mandatory locks intact.
  if (bins.length >= 2) {
    for (let pass = 0; pass < 16; pass++) {
      let improved = false;
      for (let i = 0; i < bins.length; i++) {
        for (let j = i + 1; j < bins.length; j++) {
          if (overridesBySlot.has(bins[i].index) || overridesBySlot.has(bins[j].index)) continue;
          const heavyBin = bins[i].weight_kg >= bins[j].weight_kg ? bins[i] : bins[j];
          const lightBin = heavyBin === bins[i] ? bins[j] : bins[i];
          const curDiff = heavyBin.weight_kg - lightBin.weight_kg;
          if (curDiff < 800) continue;

          let bestSwap: { hi: number; li: number; newDiff: number } | null = null;
          for (let hi = 0; hi < heavyBin.items.length; hi++) {
            const a = heavyBin.items[hi];
            if (a.mandatory_included) continue;
            for (let li = 0; li < lightBin.items.length; li++) {
              const b = lightBin.items[li];
              if (b.mandatory_included || a.risk_tier !== b.risk_tier) continue;
              if (a.loaded_weight_kg <= b.loaded_weight_kg + 100) continue;

              const newHeavyCbm = heavyBin.cbm - a.loaded_cbm + b.loaded_cbm;
              const newLightCbm = lightBin.cbm - b.loaded_cbm + a.loaded_cbm;
              const newHeavyWt = heavyBin.weight_kg - a.loaded_weight_kg + b.loaded_weight_kg;
              const newLightWt = lightBin.weight_kg - b.loaded_weight_kg + a.loaded_weight_kg;

              // Strictly preserve mandatory 68 CBM symmetry (+/- 0.5) & <= 28,000 kg cap
              if (
                Math.abs(newHeavyCbm - targetCbm) > CBM_TOLERANCE ||
                Math.abs(newLightCbm - targetCbm) > CBM_TOLERANCE ||
                newHeavyWt > maxWeightKg ||
                newLightWt > maxWeightKg
              ) {
                continue;
              }
              const newDiff = Math.abs(newHeavyWt - newLightWt);
              if (newDiff < curDiff - 100 && (!bestSwap || newDiff < bestSwap.newDiff)) {
                bestSwap = { hi, li, newDiff };
              }
            }
          }

          if (bestSwap) {
            const a = heavyBin.items[bestSwap.hi];
            const b = lightBin.items[bestSwap.li];
            heavyBin.items[bestSwap.hi] = b;
            lightBin.items[bestSwap.li] = a;
            heavyBin.cbm = round3(heavyBin.cbm - a.loaded_cbm + b.loaded_cbm);
            lightBin.cbm = round3(lightBin.cbm - b.loaded_cbm + a.loaded_cbm);
            heavyBin.weight_kg = round2(heavyBin.weight_kg - a.loaded_weight_kg + b.loaded_weight_kg);
            lightBin.weight_kg = round2(lightBin.weight_kg - b.loaded_weight_kg + a.loaded_weight_kg);
            improved = true;
          }
        }
      }
      if (!improved) break;
    }
  }

  // Step 5: Sort Internal Loading Sequence STRICTLY Safe -> Risky (Zone 1 FRONT_SAFE -> Zone 2 MID_MODERATE -> Zone 3 DOOR_RISKY)
  const containers: IOptimizedContainerManifest[] = bins.map((bin, idx) => {
    const tierRank: Record<LoadingRiskTier, number> = { SAFE: 0, MODERATE: 1, HIGH_RISK: 2 };
    const sorted = [...bin.items].sort((a, b) => {
      if (tierRank[a.risk_tier] !== tierRank[b.risk_tier]) {
        return tierRank[a.risk_tier] - tierRank[b.risk_tier];
      }
      if (Math.abs(a.risk_score - b.risk_score) > 1e-6) {
        return a.risk_score - b.risk_score;
      }
      // Within same risk level, load heavier cargo deeper for axle balance
      return b.loaded_weight_kg - a.loaded_weight_kg;
    });

    const sequence: ILoadingSequenceItem[] = sorted.map((it, sIdx) => {
      const z = zoneForRiskTier(it.risk_tier);
      const cnRemark = it.china_customs_remarks || 'China GACC Standard Export Declaration';
      const inRemark = it.india_customs_remarks || 'India CBIC Standard Green-Channel Assessment';
      const docRemarksParts = [
        it.bis_required ? 'BIS Mandatory (QCO / R-Number Required)' : 'No BIS Required',
        it.hsn_code ? `HSN ${it.hsn_code}` : '',
        `CN: ${cnRemark}`,
        `IN: ${inRemark}`,
      ].filter(Boolean);
      const whyRiskyText =
        it.risk_tier === 'SAFE'
          ? 'Safe — Standard General Cargo'
          : (it.risk_reasons && it.risk_reasons.length > 0 ? it.risk_reasons.join(' • ') : `${it.risk_tier} (${Math.round(it.risk_score * 100)}%)`);
      const whyLoadingParts = [
        z.zone === 'FRONT_SAFE' ? 'Zone 1 Front (Safe)' : z.zone === 'MID_MODERATE' ? 'Zone 2 Middle' : 'Zone 3 Door (Risky)',
        it.mandatory_included ? 'Included by User' : 'Balance WH Stock — 68 CBM & Weight Balanced',
        it.is_partial_split ? (it.split_reason || 'Exception Split') : 'Whole Balance Lot',
      ];
      const otherRemarksParts = [
        it.warehouse_remarks,
        it.warehouse_notes,
        it.sales_remarks,
        it.is_labbler_goods ? 'Labbler Goods' : '',
        whyRiskyText,
      ].filter(Boolean);
      const copyReasonTag = (it.risk_reasons || []).find((r) => /^Copy ML /i.test(r));
      const lastPriorityTag = (it.risk_reasons || []).find((r) => /^LAST PRIORITY/i.test(r));
      const copyStatusTag = copyReasonTag
        ? copyReasonTag.includes('CONFIRMED COPY')
          ? `[COPY — ${copyReasonTag.replace(/^Copy ML\s*/i, '').replace(/\s*\(CONFIRMED COPY\)/i, '')}]`
          : `[POSSIBLE COPY — ${copyReasonTag.replace(/^Copy ML\s*/i, '').replace(/\s*\(POSSIBLE COPY\)/i, '')}]`
        : '[NON-COPY]';
      const customerDesc = [
        copyStatusTag,
        it.english || it.commodity,
        it.packaging && it.packaging !== 'Carton' ? `(${it.packaging})` : '',
        it.chinese && it.chinese !== it.english ? `[${it.chinese}]` : '',
        lastPriorityTag ? `• ${lastPriorityTag}` : '',
      ]
        .filter(Boolean)
        .join(' ')
        .trim();

      return {
        sequence_no: sIdx + 1,
        zone: z.zone,
        zone_label: z.label,
        receipt_id: it.receipt_id,
        receipt: it.receipt,
        warehouse: it.warehouse,
        warehouse_entry: it.warehouse_entry || '',
        date: it.date,
        china_raw_date: it.china_raw_date || '',
        party: it.party,
        phone: it.phone || '',
        main_marka: it.main_marka,
        sub_marka: it.sub_marka || '',
        packaging: it.packaging || 'Carton',
        commodity: it.commodity,
        chinese: it.chinese || '',
        english: it.english,
        item_category: it.item_category || 'General Cargo',
        item_use: it.item_use || 'Commercial Use',
        cargo_type: it.cargo_type || 'normal',
        hsn_code: it.hsn_code,
        gst_rate: Number(it.gst_rate ?? 18),
        rate: it.rate || '',
        warehouse_notes: it.warehouse_notes || '',
        warehouse_remarks: it.warehouse_remarks || '',
        sales_remarks: it.sales_remarks || '',
        is_labbler_goods: Boolean(it.is_labbler_goods),
        warehouse_status: it.warehouse_status || 'IN_WAREHOUSE',
        stock_status: it.stock_status || 'In Stock',
        china_customs_remarks: cnRemark,
        india_customs_remarks: inRemark,
        customer_description: customerDesc,
        why_loading: whyLoadingParts.join(' • '),
        document_remarks: docRemarksParts.join(' | '),
        other_remarks: otherRemarksParts.join(' • '),
        why_risky: whyRiskyText,
        china_export_tax_flag: Boolean(it.china_export_tax_flag),
        china_export_tax_reason: it.china_export_tax_reason || '',
        ai_clearance_summary: it.ai_clearance_summary || '',
        risk_score: it.risk_score,
        risk_tier: it.risk_tier,
        risk_reasons: it.risk_reasons,
        bis_required: it.bis_required,
        received_cartons: it.received_cartons ?? it.cartons,
        received_cbm: round3(it.received_cbm ?? it.cbm),
        received_weight_kg: round2(it.received_weight_kg ?? it.weight_kg),
        loaded_cartons: it.loaded_cartons,
        available_cartons: it.cartons,
        available_cbm: round3(it.cbm),
        loaded_cbm: it.loaded_cbm,
        available_weight_kg: round2(it.weight_kg),
        loaded_weight_kg: it.loaded_weight_kg,
        density_kg_per_cbm: it.loaded_cbm > 0 ? round2(it.loaded_weight_kg / it.loaded_cbm) : 0,
        is_partial_split: it.is_partial_split,
        split_reason: it.split_reason || '',
        mandatory_included: it.mandatory_included,
      };
    });

    const warehousesIncluded = Array.from(new Set(sequence.map((x) => x.warehouse).filter(Boolean)));
    const primaryWh = params.container_prefix || (warehousesIncluded.length === 1 ? warehousesIncluded[0] : 'MIXED');
    const isMixed = warehousesIncluded.length > 1;

    const totalCbm = round3(sequence.reduce((s, x) => s + x.loaded_cbm, 0));
    const totalWt = round2(sequence.reduce((s, x) => s + x.loaded_weight_kg, 0));
    const totalCtn = sequence.reduce((s, x) => s + x.loaded_cartons, 0);
    const safeCbm = round3(sequence.filter((x) => x.risk_tier === 'SAFE').reduce((s, x) => s + x.loaded_cbm, 0));
    const modCbm = round3(sequence.filter((x) => x.risk_tier === 'MODERATE').reduce((s, x) => s + x.loaded_cbm, 0));
    const highCbm = round3(sequence.filter((x) => x.risk_tier === 'HIGH_RISK').reduce((s, x) => s + x.loaded_cbm, 0));
    const bp = getBinParams(bin);
    const denom = Math.max(0.001, totalCbm);
    const symmetryStatus =
      Math.abs(totalCbm - bp.binTargetCbm) <= CBM_TOLERANCE
        ? 'OPTIMAL_68_CBM'
        : totalWt >= bp.binMaxWeightKg * 0.96
          ? 'WEIGHT_BALANCED'
          : 'PARTIAL_REMAINDER';

    return {
      container_index: idx + 1,
      container_no: `${primaryWh}-40FT-C${idx + 1}`,
      warehouse: primaryWh,
      warehouses_included: warehousesIncluded,
      is_mixed_warehouse: isMixed,
      target_cbm: bp.binTargetCbm,
      max_weight_kg: bp.binMaxWeightKg,
      total_cbm: totalCbm,
      cbm_utilization_pct: round2((totalCbm / bp.binTargetCbm) * 100),
      total_weight_kg: totalWt,
      weight_utilization_pct: round2((totalWt / bp.binMaxWeightKg) * 100),
      total_cartons: totalCtn,
      item_count: sequence.length,
      risk_ratio_pct: round2((highCbm / denom) * 100),
      safe_cbm: safeCbm,
      safe_cbm_pct: round2((safeCbm / denom) * 100),
      moderate_cbm: modCbm,
      moderate_cbm_pct: round2((modCbm / denom) * 100),
      high_risk_cbm: highCbm,
      high_risk_cbm_pct: round2((highCbm / denom) * 100),
      symmetry_status: symmetryStatus,
      loading_sequence: sequence,
    };
  });

  return { containers, unassigned_warehouse_goods: unassigned };
}

function parseSafeReceiptTimestampMs(doc: any): { receiptDateMs: number; updatedAtMs: number; effectiveMs: number } {
  const tryParse = (val: any): number => {
    if (!val) return NaN;
    if (val instanceof Date) return val.getTime();
    const s = String(val).trim();
    if (!s) return NaN;
    const ms = Date.parse(s);
    if (!Number.isFinite(ms)) return NaN;
    const yr = new Date(ms).getUTCFullYear();
    // Reject sentinel placeholder dates like 1999-12-31
    if (yr < 2020 || yr > 2035) return NaN;
    return ms;
  };

  const rMs = tryParse(doc.date) || tryParse(doc.chinaRawDate);
  const uMs = tryParse(doc.updatedAt) || tryParse(doc.uploadedAt) || tryParse(doc.createdAt);
  const fallback = Date.now() - 30 * 86_400_000;
  const receiptDateMs = Number.isFinite(rMs) ? rMs : Number.isFinite(uMs) ? uMs : fallback;
  const updatedAtMs = Number.isFinite(uMs) ? uMs : receiptDateMs;
  return {
    receiptDateMs,
    updatedAtMs,
    effectiveMs: Math.max(receiptDateMs, updatedAtMs),
  };
}

export interface AvailableReceiptOption {
  receipt_id: string;
  receipt: string;
  warehouse: string;
  party: string;
  main_marka: string;
  sub_marka: string;
  commodity: string;
  date: string;
  updated_at: string;
  cartons: number;
  cbm: number;
  weight_kg: number;
  received_cartons: number;
  received_cbm: number;
  received_weight_kg: number;
  is_china_synced: boolean;
  frozen_locked_cartons: number;
}

/**
 * SINGLE SOURCE OF TRUTH for truly available balance goods in China warehouses.
 * Applies:
 *   1. Strict status / stockstatus / isDelivered / chinaStockState != 1 filters
 *   2. Active Shipment subtraction via calculateReceiptBalance()
 *   3. Unresolved InventoryExceptionLog & unapproved mismatch exclusion
 *   4. Optional Live China-Synced filter (chinaStockState === 0) & RNF placeholder exclusion
 *   5. Optional recent_days_only filter (goods received or updated within last N days)
 *   6. Active Stage-2 FrozenLoadingPlan (IN_PROCESS_CHINA) subtraction so frozen plans are NEVER double-booked!
 */
export interface UnverifiedStockOption {
  receipt_id: string;
  receipt: string;
  warehouse: string;
  party: string;
  main_marka: string;
  commodity: string;
  date: string;
  cartons: number;
  cbm: number;
  weight_kg: number;
  china_cartons: number | null;
  china_cbm: number | null;
  china_weight_kg: number | null;
  china_status: string;
  db_cartons: number;
  db_cbm: number;
  db_weight_kg: number;
  diff_cartons: number | null;
  diff_cbm: number | null;
  diff_weight_kg: number | null;
  reason: string;
  mismatch_id?: string;
}

export async function fetchTrueAvailableWarehouseInventory(params?: {
  warehouse_filter?: string[];
  include_receipts?: string[];
  china_synced_only?: boolean;
  include_rnf_receipts?: boolean;
  recent_days_only?: number;
  item_risk_priors?: Record<string, number>;
}): Promise<{
  inventory: OptimizerReceiptInput[];
  available_receipts: AvailableReceiptOption[];
  unverified_receipts: UnverifiedStockOption[];
  available_warehouses: string[];
  warehouse_totals: WarehouseStockSummary[];
  diagnostics: StockDiagnostics;
}> {
  const warehouseFilter = Array.from(
    new Set((params?.warehouse_filter || []).map((w) => canonicalizeMlWarehouseName(w)).filter(Boolean))
  );
  const explicitUserIncludes = new Set(
    (params?.include_receipts || []).map((x) => normalizeReceiptKey(x)).filter(Boolean)
  );
  const chinaSyncedOnly = true; // Strictly exclude all unverified stock from loading plans
  const includeRnf = Boolean(params?.include_rnf_receipts);
  const recentDaysOnly =
    Number.isFinite(Number(params?.recent_days_only)) && Number(params?.recent_days_only) > 0
      ? Math.floor(Number(params?.recent_days_only))
      : 0;
  const itemRiskPriors = params?.item_risk_priors || {};

  const [rawReceipts, unresolvedLogs, activeFrozenPlans, pendingChinaMismatches, salesAlertRules, copyMlPriors] = await Promise.all([
    WarehouseReceipt.find({
      quantity: { $gt: 0 },
      isDelivered: { $ne: true },
      status: { $nin: ['Delivered', 'Fully Loaded'] },
      stockstatus: { $nin: ['Delivered', 'Dispatched', 'Out of Stock'] },
      $or: [
        { remainingQuantity: { $gt: 0 } },
        { remainingQuantity: { $exists: false } },
        { status: { $in: ['Received in Warehouse', 'Received', 'Partially Loaded', 'Partially Delivered', 'IN_WAREHOUSE'] } },
      ],
    })
      .select(
        'receipt warehouse warehouseEntry date chinaRawDate uploadedAt createdAt updatedAt lastChinaSyncAt party phone partyPhone mainMarka subMarka packaging commodity english chinese quantity loadedQuantity remainingQuantity weight loadedWeight remainingWeight volume loadedVolume remainingVolume chinaReceivedQty chinaReceivedVolume chinaReceivedWeight chinaDeliveredQty chinaDeliveredVolume chinaDeliveredWeight chinaBalanceQty chinaBalanceVolume chinaBalanceWeight remarks notes salesRemarks rate isLabblerGoods clearanceRiskPct bisRequired aiClearanceSummary aiClearanceDetails costTagDetails status stockstatus isDelivered chinaStockState hasMismatch salesDiscrepancy salesStatus holdReason holdUpdatedBy loadingHold loadingHoldReason loadingHoldBy loadingHoldByRole restrictedApprovedBySalesHead'
      )
      .sort({ _id: 1 })
      .allowDiskUse(true)
      .lean(),
    InventoryExceptionLog.find({ status: 'UNRESOLVED' }).select('receipt').lean().catch(() => []),
    FrozenLoadingPlan.find({ status: 'IN_PROCESS_CHINA' }).sort({ frozen_at: -1 }).lean().catch(() => []),
    ChinaSyncMismatch.find({
      status: 'PENDING',
      mismatchType: {
        $in: [
          'STOCK_STATE_MISMATCH',
          'QUANTITY_MISMATCH',
          'VOLUME_MISMATCH',
          'WEIGHT_MISMATCH',
          'RECEIVING_MISMATCH',
          'MISSING_IN_PORTAL',
        ],
      },
    })
      .select('receipt mismatchType portalData dbData diffSummary')
      .lean()
      .catch(() => []),
    ensureDefaultSalesHeadAlertRules().catch(() => []),
    learnCopyItemMlPriors().catch(() => null),
  ]);

  const unresolvedSet = new Set<string>();
  for (const x of unresolvedLogs as any[]) {
    const rk = normalizeReceiptKey(x.receipt);
    if (!rk) continue;
    const xWh = x.warehouse ? canonicalizeMlWarehouseName(x.warehouse) : '';
    unresolvedSet.add(xWh ? `${xWh}___${rk}` : rk);
  }
  const criticalChinaMismatchSet = new Set<string>();
  for (const x of pendingChinaMismatches as any[]) {
    const rk = normalizeReceiptKey(x.receipt);
    if (!rk) continue;
    const xWh = x.warehouse ? canonicalizeMlWarehouseName(x.warehouse) : '';
    criticalChinaMismatchSet.add(xWh ? `${xWh}___${rk}` : rk);
  }

  // Build active Stage-2 frozen lock ledger per receipt_id & receipt_no
  const frozenById = new Map<string, { cartons: number; cbm: number; weight_kg: number }>();
  const frozenByNo = new Map<string, { cartons: number; cbm: number; weight_kg: number }>();
  let totalFrozenCbmLocked = 0;

  for (const fp of activeFrozenPlans as any[]) {
    const items: IFrozenPlanItem[] = Array.isArray(fp.items) ? fp.items : [];
    for (const it of items) {
      const ctn = Math.max(0, Number(it.loaded_cartons || 0));
      const cbm = Math.max(0, Number(it.loaded_cbm || 0));
      const wt = Math.max(0, Number(it.loaded_weight_kg || 0));
      totalFrozenCbmLocked += cbm;
      if (it.receipt_id) {
        const k = String(it.receipt_id);
        const cur = frozenById.get(k) || { cartons: 0, cbm: 0, weight_kg: 0 };
        cur.cartons += ctn;
        cur.cbm += cbm;
        cur.weight_kg += wt;
        frozenById.set(k, cur);
      }
      const rKey = normalizeReceiptKey(it.receipt);
      if (rKey) {
        const cur = frozenByNo.get(rKey) || { cartons: 0, cbm: 0, weight_kg: 0 };
        cur.cartons += ctn;
        cur.cbm += cbm;
        cur.weight_kg += wt;
        frozenByNo.set(rKey, cur);
      }
    }
  }

  // Query matching Shipments for exact balance calculation (avoiding stale remainingQuantity)
  const receiptIds = (rawReceipts as any[]).map((r) => r._id);
  const receiptNos = Array.from(new Set((rawReceipts as any[]).map((r) => String(r.receipt || '').trim()).filter(Boolean)));
  const activeShipments =
    receiptIds.length > 0 || receiptNos.length > 0
      ? await Shipment.find({
          $or: [
            ...(receiptIds.length > 0 ? [{ receiptId: { $in: receiptIds } }] : []),
            ...(receiptNos.length > 0 ? [{ receipt: { $in: receiptNos } }] : []),
          ],
        })
          .select('receipt receiptId warehouse container quantity weight volume commodity english goodsItems')
          .allowDiskUse(true)
          .lean()
      : [];

  const shipsById = new Map<string, any[]>();
  const shipsByNo = new Map<string, any[]>();
  for (const s of activeShipments as any[]) {
    if (s.receiptId) {
      const idStr = String(s.receiptId);
      const arr = shipsById.get(idStr) || [];
      arr.push(s);
      shipsById.set(idStr, arr);
    } else {
      const rKey = normalizeReceiptKey(s.receipt);
      if (rKey) {
        const arr = shipsByNo.get(rKey) || [];
        arr.push(s);
        shipsByNo.set(rKey, arr);
      }
    }
  }

  const nowMs = Date.now();
  const recentCutoffMs = recentDaysOnly > 0 ? nowMs - recentDaysOnly * 86_400_000 : 0;

  let excludedShippedOrZero = 0;
  let excludedFrozenInProcess = 0;
  let excludedUnsyncedLegacy = 0;
  let excludedRnfPlaceholders = 0;
  let excludedOutsideRecentDays = 0;

  const inventory: OptimizerReceiptInput[] = [];
  const availableReceipts: AvailableReceiptOption[] = [];
  const unverifiedReceipts: UnverifiedStockOption[] = [];
  const whTotalsMap = new Map<string, WarehouseStockSummary>();

  const mismatchByReceipt = new Map<string, any>();
  for (const m of pendingChinaMismatches as any[]) {
    const rk = normalizeReceiptKey(m.receipt);
    if (!rk) continue;
    const mWh = m.warehouse ? canonicalizeMlWarehouseName(m.warehouse) : '';
    const wk = mWh ? `${mWh}___${rk}` : rk;
    if (!mismatchByReceipt.has(wk)) mismatchByReceipt.set(wk, m);
  }

  for (const doc of rawReceipts as any[]) {
    const rNo = String(doc.receipt || '').trim();
    const rKey = normalizeReceiptKey(rNo);
    const idStr = String(doc._id || rNo);
    const isExplicitUserInclude = explicitUserIncludes.has(rKey);
    const wh = canonicalizeMlWarehouseName(doc.warehouse || '') || String(doc.warehouse || 'CHINA').trim().toUpperCase();

    const origQty = Math.max(0, Number(doc.quantity || 0));
    const origCbm = Math.max(0, parseMetricNumber(doc.volume));
    const origWt = Math.max(0, parseMetricNumber(doc.weight));
    if (origQty <= 0 && origCbm <= 0 && origWt <= 0) {
      excludedShippedOrZero++;
      continue;
    }

    const rawStatus = String(doc.status || '').trim();
    const rawStockStatus = String(doc.stockstatus || '').trim();
    if (
      doc.isDelivered === true ||
      /^(delivered|fully loaded)$/i.test(rawStatus) ||
      /^(delivered|dispatched|out of stock)$/i.test(rawStockStatus)
    ) {
      excludedShippedOrZero++;
      continue;
    }

    // Check Shipment-subtracted balance early so we know real cartons/cbm/weight for both verified & unverified buckets
    const matchedShips = (shipsById.get(idStr) || []).length > 0 ? shipsById.get(idStr)! : shipsByNo.get(rKey) || [];
    const bal = calculateReceiptBalance(doc, matchedShips);
    const hasDbRemField = doc.remainingQuantity !== undefined && doc.remainingQuantity !== null;
    const dbRemQtyNum = hasDbRemField ? Math.max(0, Math.round(Number(doc.remainingQuantity))) : Math.round(bal.balanceQty);
    const baseAvailQty = hasDbRemField ? Math.min(bal.balanceQty, dbRemQtyNum) : bal.balanceQty;
    if (baseAvailQty <= 0) {
      excludedShippedOrZero++;
      continue;
    }

    const baseRatio = origQty > 0 ? Math.min(1, baseAvailQty / origQty) : 1;
    const baseAvailCbm =
      bal.balanceCbm > 0
        ? doc.remainingVolume !== undefined && parseMetricNumber(doc.remainingVolume) > 0
          ? Math.min(bal.balanceCbm, parseMetricNumber(doc.remainingVolume))
          : bal.balanceCbm
        : origCbm * baseRatio;
    const baseAvailWt =
      bal.balanceWeight > 0
        ? doc.remainingWeight !== undefined && parseMetricNumber(doc.remainingWeight) > 0
          ? Math.min(bal.balanceWeight, parseMetricNumber(doc.remainingWeight))
          : bal.balanceWeight
        : origWt * baseRatio;

    // STRICT HARD BLOCK 1: Holding List for Loading (Sales Head or Clearance User Hold)
    // Nobody can load a held receipt — not even manual include_receipts — until its owner releases it!
    const isHeldForLoading = Boolean(doc.loadingHold) || doc.salesStatus === 'Hold';
    const specialCls = classifySpecialLoadingGoods(doc, salesAlertRules as any[], copyMlPriors);
    const isRestrictedBlocked = specialCls.is_restricted_block && !doc.restrictedApprovedBySalesHead;

    if (isHeldForLoading || isRestrictedBlocked) {
      excludedShippedOrZero++;
      const holdOwner = String(doc.loadingHoldBy || doc.holdUpdatedBy || 'Sales Head');
      const holdRole = String(doc.loadingHoldByRole || (doc.salesStatus === 'Hold' ? 'sales_head' : 'sales_head'));
      const holdWhy = isHeldForLoading
        ? `HOLD FOR LOADING (${holdOwner} · ${holdRole}): ${doc.loadingHoldReason || doc.holdReason || 'Blocked until released with permission'}`
        : `RESTRICTED (${specialCls.matched_groups.join(', ')}) — Sales Head Approval Required`;
      const dbHoldCtn = Math.round(bal.balanceQty);
      const dbHoldCbm = round2(Math.max(0, bal.balanceCbm > 0 ? bal.balanceCbm : origCbm));
      const dbHoldWt = round2(Math.max(0, bal.balanceWeight > 0 ? bal.balanceWeight : origWt));
      unverifiedReceipts.push({
        receipt_id: idStr,
        receipt: rNo,
        warehouse: wh,
        party: String(doc.party || doc.mainMarka || 'General Party'),
        main_marka: String(doc.mainMarka || ''),
        commodity: String(doc.english || doc.commodity || 'GENERAL GOODS'),
        date: String(doc.date || ''),
        cartons: dbHoldCtn,
        cbm: dbHoldCbm,
        weight_kg: dbHoldWt,
        china_cartons: doc.chinaStockState === 0 ? dbRemQtyNum : doc.chinaStockState === 1 ? 0 : null,
        china_cbm: doc.chinaStockState === 0 ? round2(Math.max(0, parseMetricNumber(doc.remainingVolume || doc.volume))) : doc.chinaStockState === 1 ? 0 : null,
        china_weight_kg: doc.chinaStockState === 0 ? round2(Math.max(0, parseMetricNumber(doc.remainingWeight || doc.weight))) : doc.chinaStockState === 1 ? 0 : null,
        china_status: isHeldForLoading ? 'HELD FOR LOADING' : 'RESTRICTED BLOCK',
        db_cartons: dbHoldCtn,
        db_cbm: dbHoldCbm,
        db_weight_kg: dbHoldWt,
        diff_cartons: null,
        diff_cbm: null,
        diff_weight_kg: null,
        reason: holdWhy,
      });
      continue;
    }

    // Detect any reason why this receipt is UNVERIFIED (system ALWAYS excludes it unless user explicitly includes it!)
    const disc = doc.salesDiscrepancy || {};
    const isChinaSynced = doc.chinaStockState === 0 && Boolean(doc.lastChinaSyncAt);
    const dbBalCtn = Math.round(bal.balanceQty);
    const dbBalRatioCheck = origQty > 0 ? Math.min(1, bal.balanceQty / origQty) : 1;
    const dbBalCbmCheck = round2(Math.max(0, bal.balanceCbm > 0 ? bal.balanceCbm : origCbm * dbBalRatioCheck));
    const dbBalWtCheck = round2(Math.max(0, bal.balanceWeight > 0 ? bal.balanceWeight : origWt * dbBalRatioCheck));
    const chinaBalCtnExplicit =
      doc.chinaBalanceQty !== undefined && doc.chinaBalanceQty !== null
        ? Math.max(0, Math.round(Number(doc.chinaBalanceQty)))
        : null;
    const chinaRemCbmNum =
      doc.chinaBalanceVolume !== undefined && doc.chinaBalanceVolume !== null
        ? round2(Math.max(0, parseMetricNumber(doc.chinaBalanceVolume)))
        : doc.remainingVolume !== undefined && doc.remainingVolume !== null
        ? round2(Math.max(0, parseMetricNumber(doc.remainingVolume)))
        : null;
    const chinaRemWtNum =
      doc.chinaBalanceWeight !== undefined && doc.chinaBalanceWeight !== null
        ? round2(Math.max(0, parseMetricNumber(doc.chinaBalanceWeight)))
        : doc.remainingWeight !== undefined && doc.remainingWeight !== null
        ? round2(Math.max(0, parseMetricNumber(doc.remainingWeight)))
        : null;
    const chinaDelivCtnExplicit =
      doc.chinaDeliveredQty !== undefined && doc.chinaDeliveredQty !== null
        ? Math.max(0, Math.round(Number(doc.chinaDeliveredQty)))
        : null;

    const whKey = `${wh}___${rKey}`;
    let unverifiedReason = '';
    if (doc.chinaStockState === 1) {
      unverifiedReason = 'China WH Dispatched / DB Still Open';
    } else if (unresolvedSet.has(whKey) || unresolvedSet.has(rKey)) {
      unverifiedReason = 'Unresolved Inventory Balance Exception';
    } else if (criticalChinaMismatchSet.has(whKey) || criticalChinaMismatchSet.has(rKey)) {
      unverifiedReason = 'China WH vs DB Qty/CBM/Status Mismatch';
    } else if (disc.status !== 'Approved' && (doc.hasMismatch || disc.hasDiscrepancy)) {
      unverifiedReason = 'Unapproved Discrepancy Flagged';
    } else if (!includeRnf && /^RNF/i.test(rNo)) {
      unverifiedReason = 'RNF Placeholder Receipt';
    } else if (chinaSyncedOnly && !isChinaSynced) {
      unverifiedReason = 'Not Verified in Live China WH Sync';
    } else if (chinaSyncedOnly && chinaBalCtnExplicit !== null && chinaBalCtnExplicit !== dbBalCtn) {
      unverifiedReason = `China WH Balance (${chinaBalCtnExplicit} ctn) ≠ DB Balance (${dbBalCtn} ctn)`;
    } else if (chinaSyncedOnly && chinaDelivCtnExplicit !== null && chinaDelivCtnExplicit !== Math.round(bal.loadedQty)) {
      unverifiedReason = `China Delivered (${chinaDelivCtnExplicit} ctn) ≠ DB Loaded (${Math.round(bal.loadedQty)} ctn)`;
    } else if (chinaSyncedOnly && hasDbRemField && dbRemQtyNum !== dbBalCtn) {
      unverifiedReason = `China WH Balance (${dbRemQtyNum} ctn) ≠ DB Balance (${dbBalCtn} ctn)`;
    } else if (
      chinaSyncedOnly &&
      chinaRemCbmNum !== null &&
      Math.abs(chinaRemCbmNum - dbBalCbmCheck) > 0.05
    ) {
      unverifiedReason = `China WH CBM (${chinaRemCbmNum.toFixed(2)} m³) ≠ DB Balance CBM (${dbBalCbmCheck.toFixed(2)} m³)`;
    } else if (
      chinaSyncedOnly &&
      chinaRemWtNum !== null &&
      Math.abs(chinaRemWtNum - dbBalWtCheck) > 1.0
    ) {
      unverifiedReason = `China WH Weight (${Math.round(chinaRemWtNum)} kg) ≠ DB Balance Weight (${Math.round(dbBalWtCheck)} kg)`;
    } else if (chinaSyncedOnly && (origCbm <= 0.001 || origWt <= 0.1)) {
      unverifiedReason = 'Missing CBM or Weight Metric';
    }

    if (unverifiedReason && !isExplicitUserInclude) {
      if (unverifiedReason === 'RNF Placeholder Receipt') excludedRnfPlaceholders++;
      else if (unverifiedReason === 'Not Verified in Live China WH Sync') excludedUnsyncedLegacy++;
      else excludedShippedOrZero++;

      const mDoc = mismatchByReceipt.get(whKey) || mismatchByReceipt.get(rKey);
      const pData = mDoc?.portalData;
      // ALWAYS show TRUE DB Shipment-ledger balance (Received − Loaded in Container) on Our DB side,
      // NOT Math.min(db, china), so mismatches like 261201004 (DB 202 vs China 62 => -140 diff) show accurately!
      const dbCtn = Math.round(bal.balanceQty);
      const dbBalRatio = origQty > 0 ? Math.min(1, bal.balanceQty / origQty) : 1;
      const dbCbm = round2(Math.max(0, bal.balanceCbm > 0 ? bal.balanceCbm : origCbm * dbBalRatio));
      const dbWt = round2(Math.max(0, bal.balanceWeight > 0 ? bal.balanceWeight : origWt * dbBalRatio));

      let chinaCtn: number | null = null;
      let chinaCbm: number | null = null;
      let chinaWt: number | null = null;
      let chinaStatus = 'Not Synced';

      if (pData) {
        const isDisp = pData.stockState === 1 || Number(pData.actualQuantity ?? -1) === 0;
        chinaCtn = Math.max(0, Math.round(Number(pData.actualQuantity ?? 0)));
        chinaCbm = round2(Math.max(0, parseMetricNumber(pData.volume)));
        chinaWt = round2(Math.max(0, parseMetricNumber(pData.weight)));
        chinaStatus = isDisp ? 'China Dispatched' : 'China In-Stock';
      } else if (doc.chinaStockState === 1) {
        chinaCtn = 0;
        chinaCbm = 0;
        chinaWt = 0;
        chinaStatus = 'China Dispatched';
      } else if (isChinaSynced && hasDbRemField) {
        chinaCtn = dbRemQtyNum;
        chinaCbm = round2(Math.max(0, parseMetricNumber(doc.remainingVolume || doc.volume)));
        chinaWt = round2(Math.max(0, parseMetricNumber(doc.remainingWeight || doc.weight)));
        chinaStatus = 'China Synced';
      }

      unverifiedReceipts.push({
        receipt_id: idStr,
        receipt: rNo,
        warehouse: wh,
        party: String(doc.party || doc.mainMarka || 'General Party'),
        main_marka: String(doc.mainMarka || ''),
        commodity: String(doc.english || doc.commodity || 'GENERAL GOODS'),
        date: String(doc.date || ''),
        cartons: dbCtn,
        cbm: dbCbm,
        weight_kg: dbWt,
        china_cartons: chinaCtn,
        china_cbm: chinaCbm,
        china_weight_kg: chinaWt,
        china_status: chinaStatus,
        db_cartons: dbCtn,
        db_cbm: dbCbm,
        db_weight_kg: dbWt,
        diff_cartons: chinaCtn !== null ? chinaCtn - dbCtn : null,
        diff_cbm: chinaCbm !== null ? round2(chinaCbm - dbCbm) : null,
        diff_weight_kg: chinaWt !== null ? round2(chinaWt - dbWt) : null,
        reason: unverifiedReason,
        mismatch_id: mDoc?._id ? String(mDoc._id) : undefined,
      });
      continue;
    }

    // 4. Recent-days filter (checks receipt date — honor "only recently updated goods")
    const ts = parseSafeReceiptTimestampMs(doc);
    if (recentDaysOnly > 0 && !isExplicitUserInclude) {
      const checkMs = ts.receiptDateMs;
      if (checkMs < recentCutoffMs) {
        excludedOutsideRecentDays++;
        continue;
      }
    }

    if (baseAvailCbm <= 0.001 && baseAvailWt <= 0.1) {
      excludedShippedOrZero++;
      continue;
    }

    // 6. Subtract active Stage-2 Frozen / In-Process Plans sent to China!
    const frozenLock = frozenById.get(idStr) || frozenByNo.get(rKey);
    const lockedCtn = frozenLock ? Math.max(0, Math.round(frozenLock.cartons)) : 0;
    const lockedCbm = frozenLock ? Math.max(0, frozenLock.cbm) : 0;
    const lockedWt = frozenLock ? Math.max(0, frozenLock.weight_kg) : 0;

    const freeQty = Math.max(0, Math.round(baseAvailQty - lockedCtn));
    let freeCbm = Math.max(0, round3(baseAvailCbm - lockedCbm));
    let freeWt = Math.max(0, round2(baseAvailWt - lockedWt));

    if (freeQty <= 0 || (lockedCbm > 0 && freeCbm <= 0.01)) {
      excludedFrozenInProcess++;
      continue;
    }
    if (lockedCtn > 0 && freeCbm <= 0.01 && baseAvailQty > 0) {
      const fRatio = freeQty / baseAvailQty;
      freeCbm = round3(baseAvailCbm * fRatio);
      freeWt = round2(baseAvailWt * fRatio);
    }

    // Always aggregate warehouse pill totals across ALL warehouses matching the active stock freshness filters
    const whSum = whTotalsMap.get(wh) || { warehouse: wh, receipts: 0, cartons: 0, cbm: 0, weight_kg: 0 };
    whSum.receipts += 1;
    whSum.cartons += freeQty;
    whSum.cbm = round3(whSum.cbm + freeCbm);
    whSum.weight_kg = round2(whSum.weight_kg + freeWt);
    whTotalsMap.set(wh, whSum);

    availableReceipts.push({
      receipt_id: idStr,
      receipt: rNo,
      warehouse: wh,
      party: String(doc.party || ''),
      main_marka: String(doc.mainMarka || ''),
      sub_marka: String(doc.subMarka || ''),
      commodity: String(doc.english || doc.commodity || 'GENERAL GOODS'),
      date: String(doc.date || ''),
      updated_at: doc.updatedAt ? new Date(doc.updatedAt).toISOString() : '',
      cartons: freeQty,
      cbm: round3(freeCbm),
      weight_kg: round2(freeWt),
      received_cartons: Math.max(1, Math.round(origQty)),
      received_cbm: round3(Math.max(freeCbm, origCbm)),
      received_weight_kg: round2(Math.max(freeWt, origWt)),
      is_china_synced: isChinaSynced,
      frozen_locked_cartons: lockedCtn,
    });

    // Apply warehouse_filter ONLY to the solver inventory pool (so pills still show every warehouse's true balance)
    if (warehouseFilter.length > 0 && !warehouseFilter.includes(wh)) {
      continue;
    }

    const scored = scoreWarehouseReceipt(doc, itemRiskPriors);
    // Apply Last-Priority Sensitive Goods + Copy ML boost so Cosmetics, Copy (/CP), PCB, Dash Cam,
    // Android, BIS (hold back as much as possible), Hinges, Drawer Slides/Channels, Aluminium,
    // IP/WiFi/Security Cameras, and Copy Shoes are ALWAYS placed LAST (Door Side) in containers!
    let finalRiskScore = scored.risk_score;
    const finalRiskReasons = [...scored.risk_reasons];
    if (specialCls.is_last_priority) {
      const floorScore = specialCls.copy_ml.copy_verdict === 'CONFIRMED_COPY'
        ? 0.96
        : specialCls.is_copy_shoes_alert
          ? 0.95
          : specialCls.is_bis_back_priority
            ? 0.92
            : 0.90;
      finalRiskScore = Math.max(finalRiskScore, floorScore);
      if (specialCls.matched_groups.length > 0) {
        finalRiskReasons.unshift(`LAST PRIORITY (Door Side): ${specialCls.matched_groups.join(', ')}`);
      }
    }
    if (specialCls.copy_ml.copy_probability_pct >= 35) {
      finalRiskReasons.push(
        `Copy ML ${specialCls.copy_ml.copy_probability_pct}% (${specialCls.copy_ml.copy_verdict.replace(/_/g, ' ')})`
      );
    }
    const finalRiskTier = classifyRiskTier(finalRiskScore);

    inventory.push({
      receipt_id: idStr,
      receipt: rNo,
      warehouse: wh,
      warehouse_entry: String(doc.warehouseEntry || ''),
      party: String(doc.party || ''),
      phone: String(doc.partyPhone || doc.phone || ''),
      main_marka: String(doc.mainMarka || ''),
      sub_marka: String(doc.subMarka || ''),
      packaging: String(doc.packaging || 'Carton'),
      commodity: String(doc.commodity || doc.english || 'GENERAL GOODS'),
      english: String(doc.english || doc.commodity || 'GENERAL GOODS'),
      chinese: String(doc.chinese || ''),
      item_category: scored.item_category,
      item_use: scored.item_use,
      cargo_type: scored.cargo_type,
      hsn_code: scored.hsn_code,
      gst_rate: scored.gst_rate,
      rate: String(doc.rate || ''),
      date: String(doc.date || ''),
      china_raw_date: String(doc.chinaRawDate || ''),
      updated_at_ms: ts.updatedAtMs,
      effective_date_ms: ts.receiptDateMs,
      warehouse_notes: String(doc.notes || ''),
      warehouse_remarks: String(doc.remarks || ''),
      sales_remarks: String(doc.salesRemarks || ''),
      is_labbler_goods: Boolean(doc.isLabblerGoods),
      warehouse_status: String(doc.status || 'Received in Warehouse'),
      stock_status: String(doc.stockstatus || 'In Stock'),
      china_customs_remarks: scored.china_customs_remarks,
      india_customs_remarks: scored.india_customs_remarks,
      china_verified: isChinaSynced && !doc.hasMismatch && !criticalChinaMismatchSet.has(rKey),
      last_china_sync_at: doc.lastChinaSyncAt ? new Date(doc.lastChinaSyncAt).toISOString() : '',
      china_export_tax_flag: scored.china_export_tax_flag,
      china_export_tax_reason: scored.china_export_tax_reason,
      ai_clearance_summary: String(doc.aiClearanceSummary || ''),
      received_cartons: Math.max(1, Math.round(origQty)),
      received_cbm: round3(Math.max(freeCbm, origCbm)),
      received_weight_kg: round2(Math.max(freeWt, origWt)),
      cartons: Math.max(1, freeQty),
      cbm: round3(Math.max(0.01, freeCbm)),
      weight_kg: round2(Math.max(1, freeWt)),
      risk_score: round3(Math.min(1.0, finalRiskScore)),
      risk_tier: finalRiskTier,
      risk_reasons: Array.from(new Set(finalRiskReasons)),
      bis_required: scored.bis_required || specialCls.is_bis_back_priority,
    });
  }

  // Sort unverified stock: China WH vs DB metric mismatches FIRST so user immediately sees CTN/CBM/KG diffs!
  unverifiedReceipts.sort((a, b) => {
    const aHasDiff = a.diff_cartons !== null && (a.diff_cartons !== 0 || Math.abs(a.diff_cbm || 0) > 0.05 || Math.abs(a.diff_weight_kg || 0) > 1) ? 0 : 1;
    const bHasDiff = b.diff_cartons !== null && (b.diff_cartons !== 0 || Math.abs(b.diff_cbm || 0) > 0.05 || Math.abs(b.diff_weight_kg || 0) > 1) ? 0 : 1;
    if (aHasDiff !== bHasDiff) return aHasDiff - bHasDiff;
    return b.db_cbm - a.db_cbm;
  });

  const warehouseTotals = Array.from(whTotalsMap.values()).sort((a, b) => a.warehouse.localeCompare(b.warehouse));
  const totalAvailCbm = round3(availableReceipts.reduce((s, r) => s + r.cbm, 0));

  return {
    inventory,
    available_receipts: availableReceipts,
    unverified_receipts: unverifiedReceipts,
    available_warehouses: warehouseTotals.map((w) => w.warehouse),
    warehouse_totals: warehouseTotals,
    diagnostics: {
      raw_matched_docs: rawReceipts.length,
      available_receipts: availableReceipts.length,
      available_cbm: totalAvailCbm,
      excluded_shipped_or_zero: excludedShippedOrZero,
      excluded_frozen_in_process: excludedFrozenInProcess,
      excluded_unsynced_legacy: excludedUnsyncedLegacy,
      excluded_rnf_placeholders: excludedRnfPlaceholders,
      excluded_outside_recent_days: excludedOutsideRecentDays,
      frozen_plans_active: activeFrozenPlans.length,
      frozen_cbm_locked: round3(totalFrozenCbmLocked),
    },
  };
}

/**
 * Fetch active `IN_WAREHOUSE` Chinese warehouse receipts from MongoDB (minus Shipments & Frozen In-Process Plans),
 * score risk via historical patterns, run the CBM/Weight/Recency solver with user overrides, and persist `draft_loading_plan`.
 */
export async function generateLiveContainerLoadingPlan(
  options: LoadingOptimizerOptions = {}
): Promise<LoadingPlanResult> {
  const targetCbm = options.target_cbm ?? TARGET_CBM;
  const maxWeightKg = options.max_weight_kg ?? MAX_WEIGHT_KG;
  const strictTargetCbm = options.strict_target_cbm !== false;
  const onlySafeContainers = Boolean(options.only_safe_containers);
  const safeContainersCount = Math.max(0, Math.floor(Number(options.safe_containers_count || 0)));
  const goodsOrderMode: GoodsOrderMode =
    options.goods_order_mode === 'LIFO_RECENT' || options.goods_order_mode === 'FIFO_OLDEST'
      ? options.goods_order_mode
      : 'BALANCED';
  const recentDaysOnly =
    Number.isFinite(Number(options.recent_days_only)) && Number(options.recent_days_only) > 0
      ? Math.floor(Number(options.recent_days_only))
      : 0;
  const chinaSyncedOnly = options.china_synced_only !== false;
  const includeRnfReceipts = Boolean(options.include_rnf_receipts);
  const includeReceipts = Array.from(new Set((options.include_receipts || []).map(normalizeReceiptKey).filter(Boolean)));
  const excludeReceipts = Array.from(new Set((options.exclude_receipts || []).map(normalizeReceiptKey).filter(Boolean)));
  const includeMarkas = Array.from(new Set((options.include_markas || []).map(normalizeReceiptKey).filter(Boolean)));
  const excludeMarkas = Array.from(new Set((options.exclude_markas || []).map(normalizeReceiptKey).filter(Boolean)));
  const warehouseFilter = Array.from(
    new Set((options.warehouse_filter || []).map((w) => canonicalizeMlWarehouseName(w)).filter(Boolean))
  );
  const mixWarehouses = Boolean(options.mix_warehouses);
  const splitMode: SplitPreferenceMode =
    options.split_mode === 'NO_SPLIT' || options.split_mode === 'ALLOW_SPLIT'
      ? options.split_mode
      : 'EXCEPTION_ONLY';

  // Step 1: Learn historical risk distribution & item priors
  const histProfile = await learnHistoricalRiskProfile(targetCbm);

  // Step 2: Fetch TRUE available balance stock (system ALWAYS excludes unverified stock unless explicitly included by user!)
  const stockResult = await fetchTrueAvailableWarehouseInventory({
    warehouse_filter: warehouseFilter,
    include_receipts: includeReceipts,
    china_synced_only: chinaSyncedOnly,
    include_rnf_receipts: includeRnfReceipts,
    recent_days_only: recentDaysOnly,
    item_risk_priors: histProfile.item_risk_priors,
  });

  const { item_risk_priors: _omit, party_priority_priors: partyPriors, ...publicProfile } = histProfile;
  const solved = solveContainerLoadingPlan({
    inventory: stockResult.inventory,
    include_receipts: includeReceipts,
    exclude_receipts: excludeReceipts,
    include_markas: includeMarkas,
    exclude_markas: excludeMarkas,
    pinned_assignments: options.pinned_assignments,
    container_overrides: options.container_overrides,
    mix_warehouses: mixWarehouses,
    split_mode: splitMode,
    target_cbm: targetCbm,
    max_weight_kg: maxWeightKg,
    strict_target_cbm: strictTargetCbm,
    only_safe_containers: onlySafeContainers,
    safe_containers_count: safeContainersCount,
    goods_order_mode: goodsOrderMode,
    risk_cap_pct: options.risk_cap_pct,
    fifo_priority_pct: options.fifo_priority_pct,
    fast_customer_pct: options.fast_customer_pct,
    space_weight_ratio_pct: options.space_weight_ratio_pct,
    target_density_kg_per_cbm: options.target_density_kg_per_cbm,
    historical_profile: publicProfile,
    party_priority_priors: partyPriors,
  });

  // If user requested an exact container count (> 0), keep the top N containers and move the rest to unassigned_warehouse_goods;
  // if max_containers === 0 (or omitted), return the full ML Auto-Estimated optimal loading plan.
  const maxContainers =
    options.max_containers && Number.isInteger(options.max_containers) && options.max_containers > 0
      ? options.max_containers
      : 0;
  if (maxContainers > 0 && solved.containers.length > maxContainers) {
    const kept = solved.containers.slice(0, maxContainers);
    const overflow = solved.containers.slice(maxContainers);
    for (const c of overflow) {
      for (const row of c.loading_sequence) {
        solved.unassigned_warehouse_goods.push({
          receipt_id: row.receipt_id,
          receipt: row.receipt,
          warehouse: row.warehouse,
          warehouse_entry: row.warehouse_entry,
          party: row.party,
          phone: row.phone,
          main_marka: row.main_marka,
          sub_marka: row.sub_marka,
          packaging: row.packaging,
          commodity: row.commodity,
          chinese: row.chinese,
          english: row.english,
          hsn_code: row.hsn_code,
          date: row.date,
          warehouse_remarks: row.warehouse_remarks,
          china_customs_remarks: row.china_customs_remarks,
          india_customs_remarks: row.india_customs_remarks,
          remaining_cartons: row.loaded_cartons,
          remaining_cbm: row.loaded_cbm,
          remaining_weight_kg: row.loaded_weight_kg,
          risk_score: row.risk_score,
          risk_tier: row.risk_tier,
          excluded_by_user: false,
          reason: `Deferred beyond requested ${maxContainers} container(s) — ready for next shipment`,
        });
      }
    }
    solved.containers = kept;
  }

  const totalAssignedCbm = round3(solved.containers.reduce((s, c) => s + c.total_cbm, 0));
  const totalAssignedWt = round2(solved.containers.reduce((s, c) => s + c.total_weight_kg, 0));
  const totalAssignedCtn = solved.containers.reduce((s, c) => s + c.total_cartons, 0);
  const totalUnassignedCbm = round3(solved.unassigned_warehouse_goods.reduce((s, u) => s + u.remaining_cbm, 0));
  const avgUtil =
    solved.containers.length > 0
      ? round2(solved.containers.reduce((s, c) => s + c.cbm_utilization_pct, 0) / solved.containers.length)
      : 0;

  const computedAt = new Date();
  const payload: LoadingPlanResult = {
    plan_key: 'draft_loading_plan',
    trigger_source: options.trigger_source || 'manual_generate',
    computed_at: computedAt.toISOString(),
    target_cbm: targetCbm,
    max_weight_kg: maxWeightKg,
    strict_target_cbm: strictTargetCbm,
    only_safe_containers: onlySafeContainers,
    safe_containers_count: safeContainersCount,
    goods_order_mode: goodsOrderMode,
    recent_days_only: recentDaysOnly,
    china_synced_only: chinaSyncedOnly,
    include_rnf_receipts: includeRnfReceipts,
    include_receipts: includeReceipts,
    exclude_receipts: excludeReceipts,
    include_markas: includeMarkas,
    exclude_markas: excludeMarkas,
    container_overrides: options.container_overrides || [],
    warehouse_filter: warehouseFilter,
    mix_warehouses: mixWarehouses,
    split_mode: splitMode,
    stock_diagnostics: stockResult.diagnostics,
    historical_profile: publicProfile,
    summary: {
      total_containers: solved.containers.length,
      total_assigned_cbm: totalAssignedCbm,
      total_assigned_weight_kg: totalAssignedWt,
      total_assigned_cartons: totalAssignedCtn,
      total_unassigned_receipts: solved.unassigned_warehouse_goods.length,
      total_unassigned_cbm: totalUnassignedCbm,
      avg_cbm_utilization_pct: avgUtil,
    },
    containers: solved.containers,
    unassigned_warehouse_goods: solved.unassigned_warehouse_goods,
  };

  if (options.persist_draft !== false) {
    await DraftLoadingPlan.findOneAndUpdate(
      { plan_key: 'draft_loading_plan' },
      {
        $set: {
          ...payload,
          computed_at: computedAt,
        },
      },
      { upsert: true, new: true }
    ).catch((err) => console.warn('[LoadingOptimizer] Draft persist warning:', err?.message || err));
  }

  return payload;
}

// ---------------------------------------------------------------------------
// Stage 2: In-Process Frozen Plan Lifecycle (Sent to China -> Actual Loaded)
// ---------------------------------------------------------------------------

export async function listFrozenPlans(): Promise<any[]> {
  return FrozenLoadingPlan.find({ status: { $in: ['IN_PROCESS_CHINA', 'ACTUAL_LOADED'] } })
    .sort({ status: 1, frozen_at: -1 })
    .limit(40)
    .lean();
}

export async function freezeContainerManifest(params: {
  container: IOptimizedContainerManifest;
  plan_name?: string;
  notes?: string;
}): Promise<IFrozenLoadingPlan> {
  const c = params.container;
  const items: IFrozenPlanItem[] = (c.loading_sequence || []).map((row) => ({
    receipt_id: row.receipt_id,
    receipt: row.receipt,
    warehouse: row.warehouse || c.warehouse || 'CHINA',
    main_marka: row.main_marka || '',
    sub_marka: row.sub_marka || '',
    party: row.party || '',
    commodity: row.english || row.commodity || 'GENERAL GOODS',
    english: row.english || row.commodity || '',
    date: row.date || '',
    loaded_cartons: Math.max(1, Math.round(Number(row.loaded_cartons || 0))),
    loaded_cbm: round3(Math.max(0, Number(row.loaded_cbm || 0))),
    loaded_weight_kg: round2(Math.max(0, Number(row.loaded_weight_kg || 0))),
    zone: row.zone,
    risk_tier: row.risk_tier,
  }));

  const wh = c.warehouse || items[0]?.warehouse || 'CHINA';
  const ts = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 12);
  const rand = Math.random().toString(36).slice(2, 6).toUpperCase();
  const freezeId = `FRZ-${wh.replace(/[^A-Z0-9]/gi, '')}-${ts}-${rand}`;

  const doc = await FrozenLoadingPlan.create({
    freeze_id: freezeId,
    plan_name: (params.plan_name || c.container_no || freezeId).trim(),
    warehouse: wh,
    source: 'DIRECT_FREEZE',
    source_filename: '',
    status: 'IN_PROCESS_CHINA',
    notes: String(params.notes || '').trim(),
    total_cartons: items.reduce((s, x) => s + x.loaded_cartons, 0),
    total_cbm: round3(items.reduce((s, x) => s + x.loaded_cbm, 0)),
    total_weight_kg: round2(items.reduce((s, x) => s + x.loaded_weight_kg, 0)),
    item_count: items.length,
    items,
    frozen_at: new Date(),
  });

  return doc;
}

export async function freezeUploadedPlanItems(params: {
  plan_name: string;
  warehouse?: string;
  source_filename: string;
  notes?: string;
  items: IFrozenPlanItem[];
}): Promise<IFrozenLoadingPlan> {
  const cleanItems = params.items.filter((x) => String(x.receipt || '').trim().length > 0);
  const warehouses = Array.from(new Set(cleanItems.map((x) => canonicalizeMlWarehouseName(x.warehouse || '')).filter(Boolean)));
  const wh = params.warehouse
    ? canonicalizeMlWarehouseName(params.warehouse) || params.warehouse
    : warehouses.length === 1
      ? warehouses[0]
      : warehouses.length > 1
        ? 'MIXED'
        : 'CHINA';
  const ts = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 12);
  const rand = Math.random().toString(36).slice(2, 6).toUpperCase();
  const freezeId = `FRZ-UP-${wh.replace(/[^A-Z0-9]/gi, '')}-${ts}-${rand}`;

  const doc = await FrozenLoadingPlan.create({
    freeze_id: freezeId,
    plan_name: params.plan_name.trim() || freezeId,
    warehouse: wh,
    source: 'UPLOADED_EXCEL',
    source_filename: params.source_filename || '',
    status: 'IN_PROCESS_CHINA',
    notes: String(params.notes || '').trim(),
    total_cartons: cleanItems.reduce((s, x) => s + Math.max(0, Math.round(x.loaded_cartons || 0)), 0),
    total_cbm: round3(cleanItems.reduce((s, x) => s + Math.max(0, Number(x.loaded_cbm || 0)), 0)),
    total_weight_kg: round2(cleanItems.reduce((s, x) => s + Math.max(0, Number(x.loaded_weight_kg || 0)), 0)),
    item_count: cleanItems.length,
    items: cleanItems,
    frozen_at: new Date(),
  });

  return doc;
}

export async function unfreezePlan(freezeId: string): Promise<any> {
  return FrozenLoadingPlan.findOneAndUpdate(
    { freeze_id: freezeId },
    { $set: { status: 'RELEASED', released_at: new Date() } },
    { new: true }
  ).lean();
}

export async function markFrozenPlanLoaded(freezeId: string): Promise<any> {
  return FrozenLoadingPlan.findOneAndUpdate(
    { freeze_id: freezeId },
    { $set: { status: 'ACTUAL_LOADED', loaded_at: new Date() } },
    { new: true }
  ).lean();
}

// ---------------------------------------------------------------------------
// Live China Warehouse vs DB Warehouse Reconciliation & Exception Highlighter
// ---------------------------------------------------------------------------

export interface ChinaVsDbExceptionItem {
  id: string;
  source: 'CHINA_PORTAL_MISMATCH' | 'CHINA_DISPATCHED_DB_OPEN' | 'DB_LOADED_CHINA_OPEN' | 'INVENTORY_BALANCE_VARIANCE';
  severity: 'CRITICAL' | 'WARNING';
  receipt: string;
  warehouse: string;
  main_marka: string;
  commodity: string;
  exception_type: string;
  china_status: string;
  china_balance: string;
  db_status: string;
  db_balance: string;
  diff_summary: string;
  blocked_from_loading: boolean;
  mismatch_id?: string;
  detected_at: string;
}

export interface ChinaSyncAuditReport {
  last_sync_at: string | null;
  minutes_since_sync: number | null;
  is_stale: boolean;
  total_exceptions: number;
  critical_count: number;
  warning_count: number;
  exceptions: ChinaVsDbExceptionItem[];
}

/**
 * Audits ALL differences between the Live China Warehouse Portal state (`ChinaSyncMismatch`,
 * `chinaStockState = 0/1`, `lastChinaSyncAt`) and our DB Warehouse (`WarehouseReceipt`, `Shipment`,
 * `InventoryExceptionLog`) so loading plans NEVER double-load goods already dispatched by China.
 */
function safeToIsoString(val: unknown): string {
  if (val instanceof Date) return Number.isFinite(val.getTime()) ? val.toISOString() : new Date().toISOString();
  if (typeof val === 'string' || typeof val === 'number') {
    const parsed = new Date(val);
    if (Number.isFinite(parsed.getTime())) return parsed.toISOString();
  }
  return new Date().toISOString();
}

export async function buildChinaVsDbExceptions(): Promise<ChinaSyncAuditReport> {
  const [latestSyncedDoc, pendingMismatches, unresolvedInvLogs, chinaDispatchedButDbOpen, dbLoadedButChinaOpen] =
    await Promise.all([
      WarehouseReceipt.findOne({ lastChinaSyncAt: { $ne: null } })
        .sort({ lastChinaSyncAt: -1 })
        .select('lastChinaSyncAt')
        .lean()
        .catch(() => null),
      ChinaSyncMismatch.find({ status: 'PENDING' })
        .sort({ detectedAt: -1 })
        .limit(100)
        .lean()
        .catch(() => []),
      InventoryExceptionLog.find({ status: 'UNRESOLVED' })
        .sort({ lastDetectedAt: -1 })
        .limit(80)
        .lean()
        .catch(() => []),
      // CRITICAL: China Portal already marked Out-of-Stock / Dispatched (chinaStockState=1),
      // yet DB still shows remainingQuantity > 0 and open status!
      WarehouseReceipt.find({
        chinaStockState: 1,
        isDelivered: { $ne: true },
        status: { $nin: ['Delivered', 'Fully Loaded'] },
        stockstatus: { $nin: ['Delivered', 'Dispatched', 'Out of Stock'] },
        remainingQuantity: { $gt: 0 },
      })
        .select('receipt warehouse mainMarka commodity english quantity remainingQuantity volume remainingVolume weight remainingWeight status stockstatus chinaStockState lastChinaSyncAt updatedAt')
        .limit(80)
        .lean()
        .catch(() => []),
      // WARNING: DB shows Fully Loaded / Dispatched / 0 remaining, yet China Portal still shows In-Stock (chinaStockState=0)!
      WarehouseReceipt.find({
        chinaStockState: 0,
        $or: [
          { remainingQuantity: { $lte: 0 } },
          { status: { $in: ['Fully Loaded', 'Delivered'] } },
          { stockstatus: { $in: ['Dispatched', 'Delivered', 'Out of Stock'] } },
        ],
      })
        .select('receipt warehouse mainMarka commodity english quantity loadedQuantity remainingQuantity volume remainingVolume weight remainingWeight status stockstatus chinaStockState lastChinaSyncAt updatedAt')
        .sort({ updatedAt: -1 })
        .limit(80)
        .lean()
        .catch(() => []),
    ]);

  const lastSyncDate = (latestSyncedDoc as any)?.lastChinaSyncAt ? new Date((latestSyncedDoc as any).lastChinaSyncAt) : null;
  const minutesSinceSync = lastSyncDate ? Math.max(0, Math.round((Date.now() - lastSyncDate.getTime()) / 60000)) : null;

  const exceptions: ChinaVsDbExceptionItem[] = [];
  const seenKeys = new Set<string>();

  // 1. Pending China Portal Mismatches (direct diff from China Warehouse sync)
  for (const m of pendingMismatches as any[]) {
    const wh = canonicalizeMlWarehouseName(m.warehouse || '') || String(m.warehouse || 'CHINA');
    const rNo = String(m.receipt || '').trim();
    const key = `PM|${rNo.toUpperCase()}|${m.mismatchType}`;
    if (seenKeys.has(key)) continue;
    seenKeys.add(key);

    const p = m.portalData || {};
    const d = m.dbData || {};
    const isCritical =
      m.mismatchType === 'STOCK_STATE_MISMATCH' ||
      m.mismatchType === 'QUANTITY_MISMATCH' ||
      m.mismatchType === 'VOLUME_MISMATCH' ||
      m.mismatchType === 'WEIGHT_MISMATCH';

    exceptions.push({
      id: String(m._id || key),
      source: 'CHINA_PORTAL_MISMATCH',
      severity: isCritical ? 'CRITICAL' : 'WARNING',
      receipt: rNo,
      warehouse: wh,
      main_marka: String(d.mainMarka || p.mark || ''),
      commodity: String(d.english || d.commodity || p.commodity || 'General Goods'),
      exception_type: String(m.mismatchType || 'MISMATCH').replace(/_/g, ' '),
      china_status: p.stockState === 1 ? 'Dispatched / Loaded in China' : p.stockState === 0 ? 'In Stock (China)' : 'Portal Record',
      china_balance: `${p.actualQuantity ?? '-'} ctn · ${p.volume !== undefined ? round2(parseMetricNumber(p.volume)) : '-'} m³ · ${p.weight !== undefined ? round2(parseMetricNumber(p.weight)) : '-'} kg`,
      db_status: String(d.status || d.stockstatus || 'In DB'),
      db_balance: `${d.remainingQuantity ?? d.quantity ?? '-'} ctn · ${d.volume !== undefined ? round2(parseMetricNumber(d.volume)) : '-'} m³ · ${d.weight !== undefined ? round2(parseMetricNumber(d.weight)) : '-'} kg`,
      diff_summary: String(m.diffSummary || 'Difference detected between China Warehouse Portal and DB'),
      blocked_from_loading: isCritical,
      mismatch_id: String(m._id || ''),
      detected_at: safeToIsoString(m.detectedAt),
    });
  }

  // 2. China Dispatched (chinaStockState=1) while DB still shows Open Balance (CRITICAL!)
  for (const doc of chinaDispatchedButDbOpen as any[]) {
    const wh = canonicalizeMlWarehouseName(doc.warehouse || '') || String(doc.warehouse || 'CHINA');
    const rNo = String(doc.receipt || '').trim();
    const key = `CD|${rNo.toUpperCase()}`;
    if (seenKeys.has(key)) continue;
    seenKeys.add(key);

    exceptions.push({
      id: `china-disp-${doc._id}`,
      source: 'CHINA_DISPATCHED_DB_OPEN',
      severity: 'CRITICAL',
      receipt: rNo,
      warehouse: wh,
      main_marka: String(doc.mainMarka || ''),
      commodity: String(doc.english || doc.commodity || 'General Goods'),
      exception_type: 'CHINA LOADED / DB STILL OPEN',
      china_status: 'Dispatched / Delivered (China State = 1)',
      china_balance: '0 ctn (Loaded in China)',
      db_status: `${doc.status || 'Open'} / ${doc.stockstatus || 'In Stock'}`,
      db_balance: `${doc.remainingQuantity ?? doc.quantity} ctn · ${parseMetricNumber(doc.remainingVolume || doc.volume).toFixed(2)} m³`,
      diff_summary: `China warehouse already marked this receipt loaded/dispatched, while DB still shows ${doc.remainingQuantity} CTN open. Auto-blocked from loading plan!`,
      blocked_from_loading: true,
      detected_at: safeToIsoString(doc.lastChinaSyncAt || doc.updatedAt),
    });
  }

  // 3. Unresolved Inventory Exception Logs (Received vs Loaded vs Available variance)
  for (const log of unresolvedInvLogs as any[]) {
    const wh = canonicalizeMlWarehouseName(log.warehouse || '') || String(log.warehouse || 'CHINA');
    const rNo = String(log.receipt || '').trim();
    const key = `INV|${rNo.toUpperCase()}`;
    if (seenKeys.has(key)) continue;
    seenKeys.add(key);

    const rec = log.received || {};
    const ld = log.loaded || {};
    const av = log.availableToLoad || {};
    exceptions.push({
      id: `inv-exc-${log._id}`,
      source: 'INVENTORY_BALANCE_VARIANCE',
      severity: 'CRITICAL',
      receipt: rNo,
      warehouse: wh,
      main_marka: String(log.party || ''),
      commodity: String(log.itemName || 'General Goods'),
      exception_type: String(log.exceptionType || 'BALANCE VARIANCE').replace(/_/g, ' '),
      china_status: `Received: ${rec.ctn ?? 0} ctn · ${Number(rec.cbm || 0).toFixed(2)} m³`,
      china_balance: `Avail: ${av.ctn ?? 0} ctn · ${Number(av.cbm || 0).toFixed(2)} m³`,
      db_status: `Loaded: ${ld.ctn ?? 0} ctn · ${Number(ld.cbm || 0).toFixed(2)} m³`,
      db_balance: `Variance: ${log.variance?.ctn ?? 0} ctn`,
      diff_summary: 'Unresolved inventory balance mismatch between received warehouse stock and container shipments. Auto-blocked from loading plan!',
      blocked_from_loading: true,
      detected_at: safeToIsoString(log.lastDetectedAt),
    });
  }

  // 4. DB Loaded/Dispatched while China Portal still shows In-Stock (chinaStockState=0)
  for (const doc of dbLoadedButChinaOpen as any[]) {
    const wh = canonicalizeMlWarehouseName(doc.warehouse || '') || String(doc.warehouse || 'CHINA');
    const rNo = String(doc.receipt || '').trim();
    const key = `DO|${rNo.toUpperCase()}`;
    if (seenKeys.has(key)) continue;
    seenKeys.add(key);

    exceptions.push({
      id: `db-loaded-${doc._id}`,
      source: 'DB_LOADED_CHINA_OPEN',
      severity: 'WARNING',
      receipt: rNo,
      warehouse: wh,
      main_marka: String(doc.mainMarka || ''),
      commodity: String(doc.english || doc.commodity || 'General Goods'),
      exception_type: 'DB LOADED / CHINA STILL IN-STOCK',
      china_status: 'In Stock in China (State = 0)',
      china_balance: `${doc.quantity || 0} ctn in China Portal`,
      db_status: `${doc.status || 'Fully Loaded'} / ${doc.stockstatus || 'Dispatched'}`,
      db_balance: `${doc.remainingQuantity ?? 0} ctn remaining (${doc.loadedQuantity || 0} loaded)`,
      diff_summary: 'DB marks this receipt loaded/dispatched, but China Warehouse portal still lists it In-Stock. Verify China delivery update!',
      blocked_from_loading: false,
      detected_at: safeToIsoString(doc.lastChinaSyncAt || doc.updatedAt),
    });
  }

  // Sort CRITICAL first, then newest
  exceptions.sort((a, b) => {
    if (a.severity !== b.severity) return a.severity === 'CRITICAL' ? -1 : 1;
    return Date.parse(b.detected_at) - Date.parse(a.detected_at);
  });

  const criticalCount = exceptions.filter((e) => e.severity === 'CRITICAL').length;
  const warningCount = exceptions.filter((e) => e.severity === 'WARNING').length;

  return {
    last_sync_at: lastSyncDate ? lastSyncDate.toISOString() : null,
    minutes_since_sync: minutesSinceSync,
    is_stale: minutesSinceSync === null || minutesSinceSync >= 10,
    total_exceptions: exceptions.length,
    critical_count: criticalCount,
    warning_count: warningCount,
    exceptions: exceptions.slice(0, 60),
  };
}

/**
 * 1-click Reconciliation: Accept China Warehouse live status/balance for a receipt
 * so our DB warehouse matches China Warehouse exactly (resolves pending mismatch & clears block).
 */
export async function acceptChinaStatusForReceipt(params: {
  receipt: string;
  mismatch_id?: string;
}): Promise<{ updated: boolean; message: string }> {
  const rNo = String(params.receipt || '').trim();
  if (!rNo) return { updated: false, message: 'Receipt number is required' };

  const mismatch: any = params.mismatch_id
    ? await ChinaSyncMismatch.findById(params.mismatch_id).lean().catch(() => null)
    : await ChinaSyncMismatch.findOne({ receipt: rNo, status: 'PENDING' }).sort({ detectedAt: -1 }).lean().catch(() => null);

  if (mismatch && mismatch.portalData) {
    const p = mismatch.portalData;
    const isChinaDispatched = p.stockState === 1 || Number(p.actualQuantity ?? -1) === 0;
    const nextRemQty = isChinaDispatched ? 0 : Math.max(0, Number(p.actualQuantity ?? 0));
    const nextRemCbm = isChinaDispatched ? 0 : parseMetricNumber(p.volume);
    const nextRemWt = isChinaDispatched ? 0 : parseMetricNumber(p.weight);

    await WarehouseReceipt.updateOne(
      { receipt: rNo },
      {
        $set: {
          remainingQuantity: nextRemQty,
          remainingVolume: nextRemCbm,
          remainingWeight: nextRemWt,
          status: isChinaDispatched ? 'Fully Loaded' : 'Received in Warehouse',
          stockstatus: isChinaDispatched ? 'Dispatched' : 'In Stock',
          chinaStockState: isChinaDispatched ? 1 : 0,
          hasMismatch: false,
          lastChinaSyncAt: new Date(),
        },
      }
    );

    await ChinaSyncMismatch.updateMany(
      { receipt: rNo, status: 'PENDING' },
      {
        $set: {
          status: 'RESOLVED',
          resolutionAction: 'ACCEPT_CHINA',
          resolvedAt: new Date(),
          resolutionNotes: 'Accepted China Warehouse balance from Loading Plan audit panel',
        },
      }
    );

    return {
      updated: true,
      message: `Synced ${rNo} to China Warehouse (${isChinaDispatched ? 'Dispatched / 0 bal' : `${nextRemQty} CTN in stock`}).`,
    };
  }

  // Fallback for CHINA_DISPATCHED_DB_OPEN (where chinaStockState === 1 directly on WarehouseReceipt)
  const doc: any = await WarehouseReceipt.findOne({ receipt: rNo }).lean();
  if (!doc) return { updated: false, message: `Receipt ${rNo} not found in DB.` };

  if (doc.chinaStockState === 1) {
    await WarehouseReceipt.updateOne(
      { _id: doc._id },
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
    return { updated: true, message: `Marked ${rNo} Dispatched / 0 balance to match China Warehouse.` };
  }

  return { updated: false, message: `No pending China mismatch found for ${rNo}.` };
}
