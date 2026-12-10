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
import DraftLoadingPlan, {
  ILoadingSequenceItem,
  IOptimizedContainerManifest,
  IUnassignedWarehouseItem,
  LoadingRiskTier,
  LoadingZone,
  SplitPreferenceMode,
} from '@/models/DraftLoadingPlan';
import { parseMetricNumber } from '@/lib/metricUtils';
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
  warehouse_notes?: string;
  warehouse_remarks?: string;
  sales_remarks?: string;
  is_labbler_goods?: boolean;
  warehouse_status?: string;
  stock_status?: string;
  china_customs_remarks?: string;
  india_customs_remarks?: string;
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

export interface LoadingOptimizerOptions {
  include_receipts?: string[];
  exclude_receipts?: string[];
  warehouse_filter?: string[];
  mix_warehouses?: boolean; // Default false: strictly warehouse-wise containers
  split_mode?: SplitPreferenceMode; // Default 'EXCEPTION_ONLY': keep goods whole, split ONLY as exception
  max_containers?: number; // 0 or omitted = ML auto-estimate optimal number of 68 CBM containers
  target_cbm?: number;
  max_weight_kg?: number;
  risk_cap_pct?: number;               // Optional user ruler override (8..50%)
  fifo_priority_pct?: number;          // Optional user ruler override (20..100%)
  fast_customer_pct?: number;          // Optional user ruler override (5..85%)
  space_weight_ratio_pct?: number;     // Optional user ruler override (20..80% weight share)
  target_density_kg_per_cbm?: number;  // Optional user ruler override (80..480 kg/m³)
  trigger_source?: string;
  persist_draft?: boolean;
}

export interface LoadingPlanResult {
  plan_key: string;
  trigger_source: string;
  computed_at: string;
  target_cbm: number;
  max_weight_kg: number;
  include_receipts: string[];
  exclude_receipts: string[];
  warehouse_filter: string[];
  mix_warehouses: boolean;
  split_mode: SplitPreferenceMode;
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

  if (/COPY|BRAND|REPLICA|LOGO|NIKE|ADIDAS|APPLE|GUCCI/i.test(desc)) {
    score = Math.max(score, 0.88);
    if (!reasons.some((r) => /IPR|Brand/i.test(r))) reasons.push('IPR / Branded cargo check');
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
    cargo_type: String(evalRes.cargoType || 'normal'),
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
  mix_warehouses?: boolean;
  split_mode?: SplitPreferenceMode;
  container_prefix?: string;
  target_cbm?: number;
  max_weight_kg?: number;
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
        const sub = solveContainerLoadingPlan({
          ...params,
          inventory: byWh.get(whKey) || [],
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
  const splitMode: SplitPreferenceMode = params.split_mode ?? 'EXCEPTION_ONLY';
  const partyPriors = params.party_priority_priors || {};
  const includeSet = new Set((params.include_receipts || []).map(normalizeReceiptKey).filter(Boolean));
  const excludeSet = new Set((params.exclude_receipts || []).map(normalizeReceiptKey).filter(Boolean));
  // Explicit include wins only if not excluded; spec says strictly exclude any receipt in exclude_receipts
  excludeSet.forEach((ex) => includeSet.delete(ex));

  const unassigned: IUnassignedWarehouseItem[] = [];
  const activePool: OptimizerReceiptInput[] = [];

  for (const raw of params.inventory) {
    const rKey = normalizeReceiptKey(raw.receipt);
    if (excludeSet.has(rKey)) {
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
        reason: 'Excluded by user override (exclude_receipts)',
      });
      continue;
    }
    if (raw.cbm <= 0 && raw.weight_kg <= 0) continue;
    activePool.push({ ...raw, mandatory: includeSet.has(rKey) || Boolean(raw.mandatory) });
  }

  if (activePool.length === 0) {
    return { containers: [], unassigned_warehouse_goods: unassigned };
  }

  const totalPoolCbm = activePool.reduce((s, x) => s + x.cbm, 0);
  const totalPoolWeightKg = activePool.reduce((s, x) => s + x.weight_kg, 0);
  const totalRiskyPoolCbm = activePool.filter((x) => x.risk_tier === 'HIGH_RISK').reduce((s, x) => s + x.cbm, 0);
  const estimatedContainers = Math.max(1, Math.ceil(totalPoolCbm / targetCbm));

  // Systematic Weight Target: steer EVERY 68 CBM container toward the pool's average density
  // so heavy & light cargo are paired systematically across containers (no 18T vs 26T imbalance,
  // and no container ever hits 28,000 kg before reaching mandatory 68.0 CBM).
  const poolAvgDensity = totalPoolCbm > 0 ? totalPoolWeightKg / totalPoolCbm : IDEAL_DENSITY_KG_PER_CBM;
  const effectiveTargetDensity =
    params.target_density_kg_per_cbm && params.target_density_kg_per_cbm >= 80 && params.target_density_kg_per_cbm <= 480
      ? params.target_density_kg_per_cbm * 0.55 + poolAvgDensity * 0.45
      : poolAvgDensity;
  const targetWeightPerContainerKg = Math.min(maxWeightKg * 0.96, round2(effectiveTargetDensity * targetCbm));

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
  const fillSingleBin = (bin: WorkingBin, enforceRiskCap: boolean) => {
    let guard = 0;
    while (remaining.size > 0 && bin.cbm < targetCbm - 0.15 && guard < 400) {
      guard++;
      const cbmLeft = targetCbm - bin.cbm;
      const cbmHardCap = targetCbm + CBM_TOLERANCE - bin.cbm;
      const wtLeft = maxWeightKg - bin.weight_kg;
      if (cbmLeft <= 0.15 || wtLeft <= 20) break;

      const desiredDensity =
        cbmLeft > 0
          ? Math.max(
              50,
              Math.min(
                wtLeft / cbmLeft,
                Math.max(100, (targetWeightPerContainerKg - bin.weight_kg) / cbmLeft)
              )
            )
          : poolAvgDensity;
      const pool = Array.from(remaining.values());

      // Pass 1: Whole-receipt best-fit Multi-Dimensional Knapsack scoring (68 CBM mandatory + systematic weight balance)
      let bestWhole: { entry: typeof pool[0]; score: number } | null = null;
      for (const entry of pool) {
        if (entry.cbm > cbmHardCap || entry.weight_kg > wtLeft) continue;
        const isHighRisk = entry.item.risk_tier === 'HIGH_RISK';
        if (enforceRiskCap && isHighRisk && bin.risky_cbm + entry.cbm > perContainerRiskCapCbm + 0.25) {
          continue;
        }
        const density = entry.cbm > 0 ? entry.weight_kg / entry.cbm : 0;
        // Primary (MANDATORY): CBM fit toward 68.0 CBM
        const cbmUtilizationGain = entry.cbm / Math.max(1, cbmLeft);
        const gapBonus = Math.abs(cbmLeft - entry.cbm) <= CBM_TOLERANCE ? 2.2 : 0;
        // Secondary (SYSTEMATIC WEIGHT): pull running container density directly toward targetWeightPerContainerKg / 68 CBM
        const projectedCbm = bin.cbm + entry.cbm;
        const projectedWt = bin.weight_kg + entry.weight_kg;
        const projectedDensity = projectedCbm > 0 ? projectedWt / projectedCbm : poolAvgDensity;
        const projectedDensityErr = Math.abs(projectedDensity - poolAvgDensity);
        const stepDensityErr = Math.abs(density - desiredDensity);
        const weightBalanceScore =
          Math.max(0, 1.0 - projectedDensityErr / 350) * 2.2 +
          Math.max(0, 1.0 - stepDensityErr / 450) * 1.2;
        // Guard against packing too heavy too early (leave weight headroom so container still hits 68 CBM)
        const remainingWtAfter = maxWeightKg - projectedWt;
        const remainingCbmAfter = Math.max(0, targetCbm - projectedCbm);
        const weightHeadroomPenalty =
          remainingCbmAfter > 1.0 && remainingWtAfter / remainingCbmAfter < 180 ? -3.0 : 0;
        // Systematic risk distribution: pull high-risk items proportionally into EVERY container
        const targetRiskForBin = Math.min(perContainerRiskCapCbm, Math.max(0, proportionalRiskShare));
        const riskBonus = isHighRisk
          ? bin.risky_cbm < targetRiskForBin * 0.9
            ? 2.2
            : bin.risky_cbm < perContainerRiskCapCbm * 0.9
              ? 0.4
              : -1.5
          : entry.item.risk_tier === 'SAFE'
            ? 0.35
            : 0.25;

        // Learned historical party/marka preference bonus + FIFO age preference from rulers
        const markaPriorKey = String(entry.item.main_marka || entry.item.party || '').trim().toUpperCase();
        const learnedPartyBonus = (partyPriors[markaPriorKey] || 0) * 0.45 * customerWeightScale;
        const parsedMs = entry.item.date ? Date.parse(entry.item.date) : NaN;
        const ageDays = Number.isFinite(parsedMs) ? Math.max(0, Math.min(90, (Date.now() - parsedMs) / 86_400_000)) : 10;
        const fifoBonus = (ageDays / 90) * 0.65 * fifoWeightScale;

        const score =
          cbmUtilizationGain * 3.2 * cbmScaleFactor +
          gapBonus +
          weightBalanceScore * weightScaleFactor +
          weightHeadroomPenalty +
          riskBonus +
          learnedPartyBonus +
          fifoBonus;
        if (!bestWhole || score > bestWhole.score) {
          bestWhole = { entry, score };
        }
      }

      if (bestWhole) {
        const e = bestWhole.entry;
        assignToBin(bin, e, e.cartons, e.cbm, e.weight_kg, false);
        continue;
      }

      // Pass 2: Exception-Only Split Policy (Respects User Loading Plan Preference!)
      // - NO_SPLIT: never split normal lots (keep 100% whole lots).
      // - EXCEPTION_ONLY (default): split at most 1 receipt per container ONLY as an exception when
      //   no whole lot fits and a gap >= 1.5 CBM prevents hitting mandatory 68.0 CBM (or a high-risk lot must be capped).
      // - ALLOW_SPLIT: allow smart partial carton splits whenever needed.
      if (splitMode === 'NO_SPLIT') {
        break;
      }
      if (splitMode === 'EXCEPTION_ONLY' && (bin.exception_splits >= 1 || cbmLeft < 1.5)) {
        break;
      }

      let bestSplit: { entry: typeof pool[0]; fitCtn: number; fitCbm: number; fitWt: number; score: number; reason: string } | null = null;
      for (const entry of pool) {
        if (entry.cartons <= 1 || entry.cbm <= 0) continue;
        const cbmPerCtn = entry.cbm / entry.cartons;
        const wtPerCtn = entry.weight_kg / entry.cartons;
        const isHighRisk = entry.item.risk_tier === 'HIGH_RISK';
        let maxCbmAllowed = cbmLeft;
        let reason = 'Exception Split: Closed 68.0 CBM symmetry gap';
        if (enforceRiskCap && isHighRisk) {
          const riskRoom = perContainerRiskCapCbm - bin.risky_cbm;
          if (riskRoom < cbmPerCtn) continue;
          if (riskRoom < maxCbmAllowed) {
            maxCbmAllowed = riskRoom;
            reason = 'Exception Split: High-risk lot capped proportionally across containers';
          }
        }
        const byCbm = Math.floor((maxCbmAllowed + 0.05) / cbmPerCtn);
        const byWt = wtPerCtn > 0 ? Math.floor(wtLeft / wtPerCtn) : entry.cartons;
        const fitCtn = Math.min(entry.cartons - 1, byCbm, byWt);
        if (fitCtn < 1) continue;
        const fitCbm = round3(fitCtn * cbmPerCtn);
        const fitWt = round2(fitCtn * wtPerCtn);
        if (bin.cbm + fitCbm > targetCbm + CBM_TOLERANCE || bin.weight_kg + fitWt > maxWeightKg) continue;

        const residualGap = Math.abs(targetCbm - (bin.cbm + fitCbm));
        const projectedCbm = bin.cbm + fitCbm;
        const projectedWt = bin.weight_kg + fitWt;
        const projectedDensity = projectedCbm > 0 ? projectedWt / projectedCbm : poolAvgDensity;
        const densityScore = Math.max(0, 1 - Math.abs(projectedDensity - poolAvgDensity) / 350) * 2.5;
        const score = (10 - residualGap) * 2.5 + densityScore + (isHighRisk ? -0.3 : 0.3);
        if (!bestSplit || score > bestSplit.score) {
          bestSplit = { entry, fitCtn, fitCbm, fitWt, score, reason };
        }
      }

      if (bestSplit) {
        assignToBin(bin, bestSplit.entry, bestSplit.fitCtn, bestSplit.fitCbm, bestSplit.fitWt, true, bestSplit.reason);
        continue;
      }

      break;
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
      if (bin.cbm < targetCbm - 0.5 && bin.weight_kg < maxWeightKg - 50) {
        const beforeCbm = bin.cbm;
        fillSingleBin(bin, true);
        if (bin.cbm > beforeCbm + 0.001) progressed = true;
      }
    }
    if (remaining.size === 0) break;

    // Check if remaining items can still fill a new container or are only high-risk remainders
    const remCbm = Array.from(remaining.values()).reduce((s, e) => s + e.cbm, 0);
    if (!progressed) {
      // If an existing bin still has room and only risk cap blocked filling it, relax cap slightly ONLY if no safe goods remain
      const anySafeLeft = Array.from(remaining.values()).some((e) => e.item.risk_tier !== 'HIGH_RISK');
      if (!anySafeLeft) {
        for (const bin of bins) {
          if (bin.cbm < targetCbm - 0.5) {
            const before = bin.cbm;
            fillSingleBin(bin, false);
            if (bin.cbm > before + 0.001) progressed = true;
          }
        }
      }
    }
    if (remaining.size === 0) break;

    // Open next 40ft container if enough cargo remains (>= 25 CBM) OR if we haven't packed mandatory items yet
    if (remCbm >= 25.0 || !progressed) {
      const nextBin = createBin();
      const before = nextBin.cbm;
      fillSingleBin(nextBin, true);
      if (nextBin.cbm <= before + 0.001) {
        fillSingleBin(nextBin, false);
      }
      if (nextBin.items.length === 0) {
        bins.pop();
        break;
      }
      // If the newly opened trailing container has < 20 CBM and wasn't forced by mandatory items, keep those goods as unassigned warehouse stock for the next shipment!
      const hasMandatory = nextBin.items.some((it) => it.mandatory_included);
      if (bins.length > 1 && nextBin.cbm < 20.0 && !hasMandatory) {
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
            reason: `Held in warehouse for next 40ft container (remainder ${round2(nextBin.cbm)} CBM < 20 CBM minimum fill)`,
          });
        }
        break;
      }
    } else {
      break;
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
      const customerDesc = [it.english || it.commodity, it.item_use && it.item_use !== 'Commercial Use' ? `(${it.item_use})` : '']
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
    const denom = Math.max(0.001, totalCbm);
    const symmetryStatus =
      Math.abs(totalCbm - targetCbm) <= CBM_TOLERANCE
        ? 'OPTIMAL_68_CBM'
        : totalWt >= maxWeightKg * 0.96
          ? 'WEIGHT_BALANCED'
          : 'PARTIAL_REMAINDER';

    return {
      container_index: idx + 1,
      container_no: `${primaryWh}-40FT-C${idx + 1}`,
      warehouse: primaryWh,
      warehouses_included: warehousesIncluded,
      is_mixed_warehouse: isMixed,
      target_cbm: targetCbm,
      max_weight_kg: maxWeightKg,
      total_cbm: totalCbm,
      cbm_utilization_pct: round2((totalCbm / targetCbm) * 100),
      total_weight_kg: totalWt,
      weight_utilization_pct: round2((totalWt / maxWeightKg) * 100),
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

/**
 * Fetch active `IN_WAREHOUSE` Chinese warehouse receipts from MongoDB, score risk via historical patterns,
 * run the 68 CBM / 28T solver with user overrides, and persist the live `draft_loading_plan`.
 */
export async function generateLiveContainerLoadingPlan(
  options: LoadingOptimizerOptions = {}
): Promise<LoadingPlanResult> {
  const targetCbm = options.target_cbm ?? TARGET_CBM;
  const maxWeightKg = options.max_weight_kg ?? MAX_WEIGHT_KG;
  const includeReceipts = Array.from(new Set((options.include_receipts || []).map(normalizeReceiptKey).filter(Boolean)));
  const excludeReceipts = Array.from(new Set((options.exclude_receipts || []).map(normalizeReceiptKey).filter(Boolean)));
  const warehouseFilter = Array.from(
    new Set((options.warehouse_filter || []).map((w) => canonicalizeMlWarehouseName(w)).filter(Boolean))
  );
  const mixWarehouses = Boolean(options.mix_warehouses);
  const splitMode: SplitPreferenceMode =
    options.split_mode === 'NO_SPLIT' || options.split_mode === 'ALLOW_SPLIT'
      ? options.split_mode
      : 'EXCEPTION_ONLY';

  // Step 1: Fetch all active receipts currently in Chinese warehouses (IN_WAREHOUSE / Received / Partially Loaded)
  const rawReceipts = await WarehouseReceipt.find({
    status: { $in: ['Received in Warehouse', 'Received', 'Partially Loaded', 'IN_WAREHOUSE'] },
    isDelivered: { $ne: true },
    $or: [{ remainingQuantity: { $gt: 0 } }, { remainingQuantity: { $exists: false } }],
  })
    .select(
      'receipt warehouse warehouseEntry date chinaRawDate party phone partyPhone mainMarka subMarka packaging commodity english chinese quantity loadedQuantity remainingQuantity weight remainingWeight volume remainingVolume remarks notes salesRemarks rate isLabblerGoods clearanceRiskPct bisRequired aiClearanceSummary aiClearanceDetails costTagDetails status stockstatus chinaStockState'
    )
    .sort({ _id: 1 })
    .allowDiskUse(true)
    .lean();

  // Step 2: Learn historical risk distribution & item priors
  const histProfile = await learnHistoricalRiskProfile(targetCbm);

  const inventory: OptimizerReceiptInput[] = [];
  for (const doc of rawReceipts as any[]) {
    if (doc.chinaStockState === 1) continue; // Dispatched out of China warehouse
    const wh = canonicalizeMlWarehouseName(doc.warehouse || '');
    if (warehouseFilter.length > 0 && !warehouseFilter.includes(wh)) continue;

    const totalQty = Math.max(1, Number(doc.quantity || 1));
    const loadedQty = Math.max(0, Number(doc.loadedQuantity || 0));
    const remQty =
      doc.remainingQuantity !== undefined && doc.remainingQuantity !== null
        ? Number(doc.remainingQuantity)
        : Math.max(0, totalQty - loadedQty);
    if (remQty <= 0) continue; // Only balance goods available to load!

    const totCbmReceived = Math.max(0, parseMetricNumber(doc.volume));
    const totWtReceived = Math.max(0, parseMetricNumber(doc.weight));
    const ratio = Math.min(1, remQty / totalQty);
    const remCbm =
      doc.remainingVolume !== undefined && parseMetricNumber(doc.remainingVolume) > 0
        ? parseMetricNumber(doc.remainingVolume)
        : totCbmReceived * ratio;
    const remWt =
      doc.remainingWeight !== undefined && parseMetricNumber(doc.remainingWeight) > 0
        ? parseMetricNumber(doc.remainingWeight)
        : totWtReceived * ratio;

    if (remCbm <= 0.001 && remWt <= 0.1) continue;

    const scored = scoreWarehouseReceipt(doc, histProfile.item_risk_priors);
    inventory.push({
      receipt_id: String(doc._id || doc.receipt),
      receipt: String(doc.receipt || '').trim(),
      warehouse: wh || String(doc.warehouse || 'CHINA'),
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
      warehouse_notes: String(doc.notes || ''),
      warehouse_remarks: String(doc.remarks || ''),
      sales_remarks: String(doc.salesRemarks || ''),
      is_labbler_goods: Boolean(doc.isLabblerGoods),
      warehouse_status: String(doc.status || 'Received in Warehouse'),
      stock_status: String(doc.stockstatus || 'In Stock'),
      china_customs_remarks: scored.china_customs_remarks,
      india_customs_remarks: scored.india_customs_remarks,
      china_export_tax_flag: scored.china_export_tax_flag,
      china_export_tax_reason: scored.china_export_tax_reason,
      ai_clearance_summary: String(doc.aiClearanceSummary || ''),
      received_cartons: Math.max(1, Math.round(totalQty)),
      received_cbm: round3(Math.max(remCbm, totCbmReceived)),
      received_weight_kg: round2(Math.max(remWt, totWtReceived)),
      cartons: Math.max(1, Math.round(remQty)),
      cbm: round3(Math.max(0.01, remCbm)),
      weight_kg: round2(Math.max(1, remWt)),
      risk_score: scored.risk_score,
      risk_tier: scored.risk_tier,
      risk_reasons: scored.risk_reasons,
      bis_required: scored.bis_required,
    });
  }

  const { item_risk_priors: _omit, party_priority_priors: partyPriors, ...publicProfile } = histProfile;
  const solved = solveContainerLoadingPlan({
    inventory,
    include_receipts: includeReceipts,
    exclude_receipts: excludeReceipts,
    mix_warehouses: mixWarehouses,
    split_mode: splitMode,
    target_cbm: targetCbm,
    max_weight_kg: maxWeightKg,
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
    include_receipts: includeReceipts,
    exclude_receipts: excludeReceipts,
    warehouse_filter: warehouseFilter,
    mix_warehouses: mixWarehouses,
    split_mode: splitMode,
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
