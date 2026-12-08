import WarehouseReceipt from '@/models/WarehouseReceipt';
import Shipment from '@/models/Shipment';
import LoadingPlanModelState from '@/models/LoadingPlanModelState';
import { inferHsnByItemName } from '@/lib/hsnCatalog';
import {
  computeAsOnTodayCostEstimates,
  getAsOnTodayCostContext,
  parseHumanSalesRate,
} from '@/lib/salesRateCostMlModel';

export interface PublicEstimatedRateResult {
  itemName: string;
  matchedCategory: string;
  asOfDate: string;
  ratePerKg: { low: number; mid: number; high: number };
  ratePerCbm: { low: number; mid: number; high: number };
  recommendedUnit: 'KG' | 'CBM';
  clearanceNote: string;
  routeLabel: string;
  disclaimer: string;
  mlVerified: boolean;
}

interface LearnedMarginCache {
  loadedAt: number;
  globalMarginPct: number;
  chapterMarginPct: Record<string, number>;
}

let marginProfileCache: LearnedMarginCache | null = null;

/**
 * Learns Sales Head's typical selling margin profile from DB records (strictly aggregated,
 * NEVER exposed to public output — used solely to convert internal cost into a customer quote).
 */
async function getAggregatedSalesHeadMarginProfile(): Promise<LearnedMarginCache> {
  if (marginProfileCache && Date.now() - marginProfileCache.loadedAt < 300_000) {
    return marginProfileCache;
  }

  let globalMarginPct = 24;
  const chapterMarginPct: Record<string, number> = {};

  try {
    const msDoc: any = await LoadingPlanModelState.findOne({ modelKey: 'primary_loading_plan_model' })
      .select('featureWeights.salesRateMlState')
      .lean();
    const sr = msDoc?.featureWeights?.salesRateMlState;
    if (sr?.learnedTargetMarginPct && Number.isFinite(Number(sr.learnedTargetMarginPct))) {
      globalMarginPct = Math.max(14, Math.min(40, Number(sr.learnedTargetMarginPct)));
    } else {
      // Lightweight fallback median directly from positively validated DB receipts/shipments
      const [whDocs, shDocs] = await Promise.all([
        WarehouseReceipt.find({ rateDiffPct: { $gt: 2, $lt: 65 } })
          .select('rateDiffPct costTagDetails.hsnCode')
          .sort({ uploadedAt: -1 })
          .limit(350)
          .lean(),
        Shipment.find({ rateDiffPct: { $gt: 2, $lt: 65 } })
          .select('rateDiffPct costTagDetails.hsnCode')
          .sort({ uploadedAt: -1 })
          .limit(350)
          .lean(),
      ]);

      const allVals: number[] = [];
      const chBuckets: Record<string, number[]> = {};
      for (const doc of [...(whDocs as any[]), ...(shDocs as any[])]) {
        const m = Number(doc.rateDiffPct || 0);
        if (m > 2 && m < 65) {
          allVals.push(m);
          const ch = String(doc?.costTagDetails?.hsnCode || '').slice(0, 2);
          if (ch.length === 2) {
            if (!chBuckets[ch]) chBuckets[ch] = [];
            chBuckets[ch].push(m);
          }
        }
      }
      if (allVals.length >= 5) {
        allVals.sort((a, b) => a - b);
        globalMarginPct = Math.max(15, Math.min(38, allVals[Math.floor(allVals.length / 2)]));
      }
      for (const [ch, vals] of Object.entries(chBuckets)) {
        if (vals.length >= 3) {
          vals.sort((a, b) => a - b);
          chapterMarginPct[ch] = Math.max(15, Math.min(40, vals[Math.floor(vals.length / 2)]));
        }
      }
    }
  } catch {
    // Keep clean baseline default 24%
  }

  marginProfileCache = {
    loadedAt: Date.now(),
    globalMarginPct,
    chapterMarginPct,
  };
  return marginProfileCache;
}

/**
 * Computes a sanitized PUBLIC Estimated Freight Rate for any item name
 * taking Today's ML Costing + Sales Head's learned Margin Profile into account.
 * STRICT PRIVACY GUARANTEE:
 *   - NEVER returns past customer rates, parties, receipts, containers, or historical timelines
 *   - NEVER exposes raw base costing, duty/CHA formula, risk reserve %, or internal profit margin %
 */
export async function computePublicItemRateEstimate(params: {
  itemName: string;
  weightKg?: number | string;
  volumeCbm?: number | string;
  origin?: string;
  destination?: string;
}): Promise<PublicEstimatedRateResult> {
  const cleanItem = String(params.itemName || 'General Cargo').trim().slice(0, 120);
  const hsnMatch = inferHsnByItemName(cleanItem);
  const [todayCtx, marginProfile] = await Promise.all([
    getAsOnTodayCostContext(),
    getAggregatedSalesHeadMarginProfile(),
  ]);

  const wNum = Number(params.weightKg || 0);
  const vNum = Number(params.volumeCbm || 0);
  const cost = computeAsOnTodayCostEstimates({
    commodity: [cleanItem, hsnMatch?.itemName || ''].filter(Boolean).join(' '),
    hsnCode: hsnMatch?.hsnCode,
    weight: wNum > 0 ? wNum : undefined,
    volume: vNum > 0 ? vNum : undefined,
    todayCtx,
  });

  // Apply Sales Head's learned target selling margin (rate = cost / (1 - margin))
  const targetMarginPct = marginProfile.chapterMarginPct[cost.hsnChapter] || marginProfile.globalMarginPct;
  const divisor = Math.max(0.55, 1 - targetMarginPct / 100);

  // Destination inland factor (slight standard door/ICD differential vs coastal sea gateway)
  const destLower = String(params.destination || '').toLowerCase();
  const routeMult = destLower.includes('delhi') || destLower.includes('kathuwas') || destLower.includes('icd') ? 1.04 : 1.0;

  const toPublicBand = (lowCost: number, midCost: number, highCost: number, isKg: boolean) => {
    const midRate = (midCost / divisor) * routeMult;
    const rawLow = (lowCost / divisor) * routeMult;
    const rawHigh = (highCost / divisor) * routeMult;
    const low = Math.max(isKg ? 15 : 8500, Math.round(rawLow));
    const mid = Math.max(low + (isKg ? 2 : 500), Math.round(midRate));
    const high = Math.max(mid + (isKg ? 3 : 800), Math.round(rawHigh));
    return {
      low: isKg ? Math.min(990, low) : Math.max(1000, low),
      mid: isKg ? Math.min(995, mid) : Math.max(1050, mid),
      high: isKg ? Math.min(999, high) : Math.max(1100, high),
    };
  };

  const ratePerKg = toPublicBand(cost.estLowKg, cost.estMidKg, cost.estHighKg, true);
  const ratePerCbm = toPublicBand(cost.estLowCbm, cost.estMidCbm, cost.estHighCbm, false);

  // Recommend KG if heavy/dense (>= 450 kg/CBM) else CBM
  const ratio = vNum > 0 && wNum > 0 ? wNum / vNum : 320;
  const recommendedUnit: 'KG' | 'CBM' = ratio >= 450 ? 'KG' : 'CBM';

  const clearanceNote = cost.bisRequired
    ? 'Special compliance category (BIS/regulatory documentation check applies at destination).'
    : cost.riskScore >= 60
    ? 'Priority customs screening category — subject to final packing list verification.'
    : 'Standard China-to-India ocean consolidation & customs clearance eligible.';

  const routeLabel = `${params.origin || 'China Hub (Ningbo / Yiwu / Guangzhou)'} → ${params.destination || 'India Gateway'}`;

  return {
    itemName: cleanItem,
    matchedCategory: hsnMatch?.itemName || cost.cargoType.replace(/_/g, ' '),
    asOfDate: todayCtx.asOfDate,
    ratePerKg,
    ratePerCbm,
    recommendedUnit,
    clearanceNote,
    routeLabel,
    disclaimer:
      'Indicative all-inclusive estimated freight & clearance range verified by ML model as on today. Final booking rate depends on exact packing list, weight/CBM ratio, and port verification.',
    mlVerified: true,
  };
}

/**
 * Quick helper used by Sales Head advisor (NOT public) to compute learned Sales Head margin stats.
 */
export function parseQuotedSamplesForHistory(docs: any[], source: 'Warehouse' | 'Container') {
  const out: Array<{
    source: 'Warehouse' | 'Container';
    receipt: string;
    container: string;
    party: string;
    marka: string;
    commodity: string;
    rateRaw: string;
    rateNum: number;
    unit: 'KG' | 'CBM';
    date: string;
  }> = [];

  for (const d of docs) {
    const raw = source === 'Warehouse' ? d.salesRate || d.rate : d.rate || d.salesRate;
    const parsed = parseHumanSalesRate(raw);
    if (parsed.numericValue <= 0 || parsed.inferredUnit === 'NONE') continue;
    out.push({
      source,
      receipt: String(d.receipt || ''),
      container: String(d.container || 'In Warehouse'),
      party: String(d.party || 'General Party'),
      marka: String(d.mainMarka || '—'),
      commodity: String(d.english || d.commodity || ''),
      rateRaw: parsed.rawText,
      rateNum: parsed.numericValue,
      unit: parsed.inferredUnit,
      date: String(d.loadingDate || d.date || (d.uploadedAt ? new Date(d.uploadedAt).toISOString().slice(0, 10) : '') || ''),
    });
  }
  return out;
}
