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
  party: string;
  main_marka: string;
  commodity: string;
  english: string;
  chinese: string;
  hsn_code: string;
  date: string;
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
  item_risk_priors: Record<string, number>;
}

export interface LoadingOptimizerOptions {
  include_receipts?: string[];
  exclude_receipts?: string[];
  warehouse_filter?: string[];
  target_cbm?: number;
  max_weight_kg?: number;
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
  historical_profile: Omit<HistoricalRiskProfile, 'item_risk_priors'>;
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
  const [pastContainers, pastShipments] = await Promise.all([
    Container.find({ $or: [{ isFinalized: true }, { isDelivered: true }, { containerNumber: { $ne: '' } }] })
      .select('container containerNumber')
      .sort({ updatedAt: -1 })
      .limit(120)
      .lean(),
    Shipment.find({})
      .select('container commodity english chinese volume weight clearanceRiskPct bisRequired remarks')
      .sort({ createdAt: -1 })
      .limit(3000)
      .lean(),
  ]);

  const validContainers = new Set(
    (pastContainers as any[]).map((c) => normalizeReceiptKey(c.container)).filter(Boolean)
  );

  const byContainer = new Map<string, { safeCbm: number; riskyCbm: number; totalCbm: number }>();
  const itemRiskAccum = new Map<string, { sum: number; count: number }>();

  for (const s of pastShipments as any[]) {
    const cKey = normalizeReceiptKey(s.container);
    if (!cKey || (validContainers.size > 0 && !validContainers.has(cKey))) continue;
    const cbm = Math.max(0.05, parseMetricNumber(s.volume));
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
    const bucket = byContainer.get(cKey) || { safeCbm: 0, riskyCbm: 0, totalCbm: 0 };
    bucket.totalCbm += cbm;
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
  }

  const analyzed = Array.from(byContainer.values()).filter((b) => b.totalCbm >= 15);
  let learnedRiskyPct = 24.0; // safe domain prior when history is sparse
  if (analyzed.length > 0) {
    const ratios = analyzed.map((b) => (b.riskyCbm / b.totalCbm) * 100).sort((a, b) => a - b);
    // Use 65th percentile (clamped 12%..38%) so we match proven cleared containers without over-concentrating risk
    const p65 = ratios[Math.min(ratios.length - 1, Math.floor(ratios.length * 0.65))];
    learnedRiskyPct = Math.max(12, Math.min(38, round2(p65)));
  }
  const learnedSafePct = round2(100 - learnedRiskyPct);
  const ratio = round2(learnedSafePct / Math.max(1, learnedRiskyPct));

  const item_risk_priors: Record<string, number> = {};
  itemRiskAccum.forEach((v, k) => {
    if (v.count >= 2) item_risk_priors[k] = round3(v.sum / v.count);
  });

  return {
    containers_analyzed: analyzed.length,
    learned_safe_cbm_pct: learnedSafePct,
    learned_risky_cbm_pct: learnedRiskyPct,
    learned_safe_to_risk_ratio: ratio,
    risk_cap_per_container_cbm: round2((targetCbm * learnedRiskyPct) / 100),
    item_risk_priors,
  };
}

/**
 * Score & classify an active warehouse receipt into `risk_score` (0.0..1.0) and `risk_tier`.
 */
export function scoreWarehouseReceipt(
  doc: any,
  priors: Record<string, number>
): { risk_score: number; risk_tier: LoadingRiskTier; risk_reasons: string[]; bis_required: boolean; hsn_code: string } {
  const evalRes = evaluateItemCustomsRisk({
    commodity: doc.commodity,
    english: doc.english,
    chinese: doc.chinese,
    remarks: doc.remarks || doc.notes,
    type: doc.type,
    mainMarka: doc.mainMarka,
    warehouse: doc.warehouse,
    remainingQuantity: doc.remainingQuantity,
    quantity: doc.quantity,
  });

  const reasons: string[] = [];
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
    reasons.push('BIS / Restricted QCO category');
  }

  if (/COPY|BRAND|REPLICA|LOGO|NIKE|ADIDAS|APPLE|GUCCI/i.test(desc)) {
    score = Math.max(score, 0.88);
    reasons.push('IPR / Branded cargo check');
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
  return {
    risk_score: clamped,
    risk_tier: classifyRiskTier(clamped),
    risk_reasons: reasons,
    bis_required: bisRequired,
    hsn_code: hsnCode,
  };
}

interface WorkingBin {
  index: number;
  items: Array<OptimizerReceiptInput & { loaded_cartons: number; loaded_cbm: number; loaded_weight_kg: number; is_partial_split: boolean; mandatory_included: boolean }>;
  cbm: number;
  weight_kg: number;
  risky_cbm: number;
}

/**
 * Pure deterministic 68 CBM / 28,000 kg Multi-Dimensional Knapsack + Risk-Distribution + Safe->Risky Solver.
 * Exported directly so unit tests & both TypeScript/API callers can invoke it deterministically.
 */
export function solveContainerLoadingPlan(params: {
  inventory: OptimizerReceiptInput[];
  include_receipts?: string[];
  exclude_receipts?: string[];
  target_cbm?: number;
  max_weight_kg?: number;
  historical_profile?: Omit<HistoricalRiskProfile, 'item_risk_priors'>;
}): {
  containers: IOptimizedContainerManifest[];
  unassigned_warehouse_goods: IUnassignedWarehouseItem[];
} {
  const targetCbm = params.target_cbm ?? TARGET_CBM;
  const maxWeightKg = params.max_weight_kg ?? MAX_WEIGHT_KG;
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
        party: raw.party,
        main_marka: raw.main_marka,
        commodity: raw.commodity,
        english: raw.english,
        date: raw.date,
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
  const totalRiskyPoolCbm = activePool.filter((x) => x.risk_tier === 'HIGH_RISK').reduce((s, x) => s + x.cbm, 0);
  const estimatedContainers = Math.max(1, Math.ceil(totalPoolCbm / targetCbm));

  // Systematic Risk Distribution Cap:
  // Never dump all high-risk cargo in one container. Cap per container = max(proportional share, learned historical cap)
  // while respecting historical cap whenever there are multiple containers.
  const learnedCap = params.historical_profile?.risk_cap_per_container_cbm ?? round2(targetCbm * 0.25);
  const proportionalRiskShare = totalRiskyPoolCbm / estimatedContainers;
  const perContainerRiskCapCbm =
    estimatedContainers > 1
      ? Math.max(proportionalRiskShare * 1.15, Math.min(learnedCap, proportionalRiskShare + 2.5))
      : Math.max(learnedCap, targetCbm * 0.45);

  const bins: WorkingBin[] = [];
  const createBin = (): WorkingBin => {
    const bin: WorkingBin = { index: bins.length + 1, items: [], cbm: 0, weight_kg: 0, risky_cbm: 0 };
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
    isSplit: boolean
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
      mandatory_included: Boolean(entry.item.mandatory),
    });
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

      const desiredDensity = cbmLeft > 0 ? wtLeft / cbmLeft : IDEAL_DENSITY_KG_PER_CBM;
      const pool = Array.from(remaining.values());

      // Pass 1: Whole-receipt best-fit Multi-Dimensional Knapsack scoring
      let bestWhole: { entry: typeof pool[0]; score: number } | null = null;
      for (const entry of pool) {
        if (entry.cbm > cbmHardCap || entry.weight_kg > wtLeft) continue;
        const isHighRisk = entry.item.risk_tier === 'HIGH_RISK';
        if (enforceRiskCap && isHighRisk && bin.risky_cbm + entry.cbm > perContainerRiskCapCbm + 0.25) {
          continue;
        }
        const density = entry.cbm > 0 ? entry.weight_kg / entry.cbm : 0;
        // Primary: CBM fit toward 68.0 CBM (larger snug fits first, exact gap closers rewarded)
        const cbmUtilizationGain = entry.cbm / Math.max(1, cbmLeft);
        const gapPenalty = Math.abs(cbmLeft - entry.cbm) < 0.8 ? 1.4 : 0;
        // Secondary: Density complementarity (pair heavy items with light items to avoid weight-out before 68 CBM)
        const densityDelta = Math.abs(density - Math.min(desiredDensity, IDEAL_DENSITY_KG_PER_CBM));
        const densityBalanceScore = Math.max(0, 1.0 - densityDelta / 600);
        // Systematic risk distribution: pull high-risk items proportionally into EVERY container
        // up to proportionalRiskShare (capped at perContainerRiskCapCbm) so no container gets 0% while another gets overloaded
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

        const score = cbmUtilizationGain * 3.0 + gapPenalty + densityBalanceScore * 1.4 + riskBonus;
        if (!bestWhole || score > bestWhole.score) {
          bestWhole = { entry, score };
        }
      }

      if (bestWhole) {
        const e = bestWhole.entry;
        assignToBin(bin, e, e.cartons, e.cbm, e.weight_kg, false);
        continue;
      }

      // Pass 2: Smart partial carton split to hit the 68.0 CBM symmetry rule cleanly (avoid dead space)
      let bestSplit: { entry: typeof pool[0]; fitCtn: number; fitCbm: number; fitWt: number; score: number } | null = null;
      for (const entry of pool) {
        if (entry.cartons <= 1 || entry.cbm <= 0) continue;
        const cbmPerCtn = entry.cbm / entry.cartons;
        const wtPerCtn = entry.weight_kg / entry.cartons;
        const isHighRisk = entry.item.risk_tier === 'HIGH_RISK';
        let maxCbmAllowed = cbmLeft;
        if (enforceRiskCap && isHighRisk) {
          const riskRoom = perContainerRiskCapCbm - bin.risky_cbm;
          if (riskRoom < cbmPerCtn) continue;
          maxCbmAllowed = Math.min(maxCbmAllowed, riskRoom);
        }
        const byCbm = Math.floor((maxCbmAllowed + 0.05) / cbmPerCtn);
        const byWt = wtPerCtn > 0 ? Math.floor(wtLeft / wtPerCtn) : entry.cartons;
        const fitCtn = Math.min(entry.cartons - 1, byCbm, byWt);
        if (fitCtn < 1) continue;
        const fitCbm = round3(fitCtn * cbmPerCtn);
        const fitWt = round2(fitCtn * wtPerCtn);
        if (bin.cbm + fitCbm > targetCbm + CBM_TOLERANCE || bin.weight_kg + fitWt > maxWeightKg) continue;

        const residualGap = Math.abs(targetCbm - (bin.cbm + fitCbm));
        const density = fitCbm > 0 ? fitWt / fitCbm : 0;
        const densityScore = Math.max(0, 1 - Math.abs(density - desiredDensity) / 600);
        const score = (10 - residualGap) * 2.0 + densityScore + (isHighRisk ? -0.3 : 0.3);
        if (!bestSplit || score > bestSplit.score) {
          bestSplit = { entry, fitCtn, fitCbm, fitWt, score };
        }
      }

      if (bestSplit) {
        assignToBin(bin, bestSplit.entry, bestSplit.fitCtn, bestSplit.fitCbm, bestSplit.fitWt, true);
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
            party: it.party,
            main_marka: it.main_marka,
            commodity: it.commodity,
            english: it.english,
            date: it.date,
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
      party: entry.item.party,
      main_marka: entry.item.main_marka,
      commodity: entry.item.commodity,
      english: entry.item.english,
      date: entry.item.date,
      remaining_cartons: entry.cartons,
      remaining_cbm: round3(entry.cbm),
      remaining_weight_kg: round2(entry.weight_kg),
      risk_score: entry.item.risk_score,
      risk_tier: entry.item.risk_tier,
      excluded_by_user: false,
      reason: 'Remaining warehouse stock queued for subsequent 40ft container',
    });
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
      return {
        sequence_no: sIdx + 1,
        zone: z.zone,
        zone_label: z.label,
        receipt_id: it.receipt_id,
        receipt: it.receipt,
        warehouse: it.warehouse,
        party: it.party,
        main_marka: it.main_marka,
        commodity: it.commodity,
        english: it.english,
        hsn_code: it.hsn_code,
        date: it.date,
        risk_score: it.risk_score,
        risk_tier: it.risk_tier,
        risk_reasons: it.risk_reasons,
        bis_required: it.bis_required,
        loaded_cartons: it.loaded_cartons,
        available_cartons: it.cartons,
        loaded_cbm: it.loaded_cbm,
        loaded_weight_kg: it.loaded_weight_kg,
        density_kg_per_cbm: it.loaded_cbm > 0 ? round2(it.loaded_weight_kg / it.loaded_cbm) : 0,
        is_partial_split: it.is_partial_split,
        mandatory_included: it.mandatory_included,
      };
    });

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
      container_no: `AUTO-40FT-C${idx + 1}`,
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

  // Step 1: Fetch all active receipts currently in Chinese warehouses (IN_WAREHOUSE / Received / Partially Loaded)
  const rawReceipts = await WarehouseReceipt.find({
    status: { $in: ['Received in Warehouse', 'Received', 'Partially Loaded', 'IN_WAREHOUSE'] },
    isDelivered: { $ne: true },
    $or: [{ remainingQuantity: { $gt: 0 } }, { remainingQuantity: { $exists: false } }],
  })
    .select(
      'receipt warehouse date party mainMarka subMarka commodity english chinese quantity remainingQuantity weight remainingWeight volume remainingVolume remarks notes clearanceRiskPct bisRequired costTagDetails status chinaStockState'
    )
    .sort({ date: 1, createdAt: 1 })
    .lean();

  // Step 2: Learn historical risk distribution & item priors
  const histProfile = await learnHistoricalRiskProfile(targetCbm);

  const inventory: OptimizerReceiptInput[] = [];
  for (const doc of rawReceipts as any[]) {
    if (doc.chinaStockState === 1) continue; // Dispatched out of China warehouse
    const wh = canonicalizeMlWarehouseName(doc.warehouse || '');
    if (warehouseFilter.length > 0 && !warehouseFilter.includes(wh)) continue;

    const totalQty = Math.max(1, Number(doc.quantity || 1));
    const remQty =
      doc.remainingQuantity !== undefined && doc.remainingQuantity !== null
        ? Number(doc.remainingQuantity)
        : totalQty;
    if (remQty <= 0) continue;

    const ratio = Math.min(1, remQty / totalQty);
    const remCbm =
      doc.remainingVolume !== undefined && parseMetricNumber(doc.remainingVolume) > 0
        ? parseMetricNumber(doc.remainingVolume)
        : parseMetricNumber(doc.volume) * ratio;
    const remWt =
      doc.remainingWeight !== undefined && parseMetricNumber(doc.remainingWeight) > 0
        ? parseMetricNumber(doc.remainingWeight)
        : parseMetricNumber(doc.weight) * ratio;

    if (remCbm <= 0.001 && remWt <= 0.1) continue;

    const scored = scoreWarehouseReceipt(doc, histProfile.item_risk_priors);
    inventory.push({
      receipt_id: String(doc._id || doc.receipt),
      receipt: String(doc.receipt || '').trim(),
      warehouse: wh || String(doc.warehouse || 'CHINA'),
      party: String(doc.party || ''),
      main_marka: String(doc.mainMarka || ''),
      commodity: String(doc.commodity || doc.english || 'GENERAL GOODS'),
      english: String(doc.english || doc.commodity || 'GENERAL GOODS'),
      chinese: String(doc.chinese || ''),
      hsn_code: scored.hsn_code,
      date: String(doc.date || ''),
      cartons: Math.max(1, Math.round(remQty)),
      cbm: round3(Math.max(0.01, remCbm)),
      weight_kg: round2(Math.max(1, remWt)),
      risk_score: scored.risk_score,
      risk_tier: scored.risk_tier,
      risk_reasons: scored.risk_reasons,
      bis_required: scored.bis_required,
    });
  }

  const { item_risk_priors: _omit, ...publicProfile } = histProfile;
  const solved = solveContainerLoadingPlan({
    inventory,
    include_receipts: includeReceipts,
    exclude_receipts: excludeReceipts,
    target_cbm: targetCbm,
    max_weight_kg: maxWeightKg,
    historical_profile: publicProfile,
  });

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
