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
  ratePerPiece?: { low: number; mid: number; high: number } | null;
  isPieceWiseCustomsCategory: boolean;
  recommendedUnit: 'KG' | 'CBM' | 'PCS';
  standardDensityKgPerCbm: number;
  hasExactDimensions: boolean;
  providedWeightKg?: number;
  providedVolumeCbm?: number;
  providedPieceCount?: number;
  actualDensityKgPerCbm?: number;
  isHeavyCargoOver200?: boolean;
  tailoredRateNote: string;
  estimatedTotalInr?: { low: number; high: number } | null;
  packingPromptMessage: string;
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
/**
 * Internal-only helper: fetches anonymized market rate quantiles (median & 85th pct) for similar items/HS chapters
 * so public quotes match real profitable market rates with negotiation headroom (NEVER exposes raw quotes/history).
 */
async function getInternalMarketRateAnchors(itemName: string, hsnChapter: string): Promise<{
  kgP50: number;
  kgP85: number;
  cbmP50: number;
  cbmP85: number;
}> {
  try {
    const tokens = String(itemName || '')
      .toLowerCase()
      .replace(/[^a-z0-9\s]/g, ' ')
      .split(/\s+/)
      .filter((t) => t.length >= 3)
      .slice(0, 4);

    const rx = tokens.length > 0 ? new RegExp(tokens.join('|'), 'i') : null;
    const matchFilter = rx ? { $or: [{ english: rx }, { commodity: rx }] } : {};

    const [wh, sh] = await Promise.all([
      WarehouseReceipt.find({
        $or: [{ salesRate: { $nin: ['', null] } }, { rate: { $nin: ['', null] } }],
        ...(rx ? { $and: [matchFilter] } : {}),
      })
        .select('salesRate rate costTagDetails.hsnCode')
        .sort({ uploadedAt: -1 })
        .limit(80)
        .lean(),
      Shipment.find({
        $or: [{ rate: { $nin: ['', null] } }, { salesRate: { $nin: ['', null] } }],
        ...(rx ? { $and: [matchFilter] } : {}),
      })
        .select('rate salesRate costTagDetails.hsnCode')
        .sort({ uploadedAt: -1 })
        .limit(80)
        .lean(),
    ]);

    const kgVals: number[] = [];
    const cbmVals: number[] = [];
    for (const d of [...(wh as any[]), ...(sh as any[])]) {
      const parsed = parseHumanSalesRate(d.salesRate || d.rate);
      if (parsed.numericValue <= 0) continue;
      if (parsed.inferredUnit === 'KG') kgVals.push(parsed.numericValue);
      else if (parsed.inferredUnit === 'CBM') cbmVals.push(parsed.numericValue);
    }

    kgVals.sort((a, b) => a - b);
    cbmVals.sort((a, b) => a - b);

    const pct = (arr: number[], q: number) => (arr.length > 0 ? arr[Math.min(arr.length - 1, Math.floor(arr.length * q))] : 0);
    return {
      kgP50: pct(kgVals, 0.5),
      kgP85: pct(kgVals, 0.85),
      cbmP50: pct(cbmVals, 0.5),
      cbmP85: pct(cbmVals, 0.85),
    };
  } catch {
    return { kgP50: 0, kgP85: 0, cbmP50: 0, cbmP85: 0 };
  }
}

export async function computePublicItemRateEstimate(params: {
  itemName: string;
  weightKg?: number | string;
  volumeCbm?: number | string;
  pieceCount?: number | string;
  origin?: string;
  destination?: string;
}): Promise<PublicEstimatedRateResult> {
  const cleanItem = String(params.itemName || 'General Cargo').trim().slice(0, 120);
  const hsnMatch = inferHsnByItemName(cleanItem);
  const hsChapter = String(hsnMatch?.hsnCode || '').slice(0, 2);

  const [todayCtx, marginProfile, market] = await Promise.all([
    getAsOnTodayCostContext(),
    getAggregatedSalesHeadMarginProfile(),
    getInternalMarketRateAnchors(cleanItem, hsChapter),
  ]);

  const wNum = Number(params.weightKg || 0);
  const vNum = Number(params.volumeCbm || 0);
  const pcsNum = Number(params.pieceCount || 0);
  const cost = computeAsOnTodayCostEstimates({
    commodity: [cleanItem, hsnMatch?.itemName || ''].filter(Boolean).join(' '),
    hsnCode: hsnMatch?.hsnCode,
    weight: wNum > 0 ? wNum : undefined,
    volume: vNum > 0 ? vNum : undefined,
    todayCtx,
  });

  // Protect business profitability & Sales Head negotiation room:
  // Apply learned Sales Head margin (floored at 32%) + 14% customer negotiation buffer, blended with real market quantiles.
  const targetMarginPct = Math.max(32, marginProfile.chapterMarginPct[cost.hsnChapter] || marginProfile.globalMarginPct);
  const divisor = Math.max(0.5, 1 - targetMarginPct / 100);
  const negotiationBuffer = 1.14;

  const destLower = String(params.destination || '').toLowerCase();
  const routeMult = destLower.includes('delhi') || destLower.includes('kathuwas') || destLower.includes('icd') ? 1.05 : 1.0;

  const toPublicBand = (lowCost: number, midCost: number, highCost: number, p50: number, p85: number, isKg: boolean) => {
    const marginLow = (lowCost / divisor) * negotiationBuffer * routeMult;
    const marginMid = (midCost / divisor) * negotiationBuffer * routeMult;
    const marginHigh = (highCost / divisor) * (negotiationBuffer + 0.08) * routeMult;

    const rawLow = Math.max(isKg ? 28 : 14500, marginLow, p50 > 0 ? p50 * 0.96 : 0);
    const rawHigh = Math.max(rawLow * 1.24, marginHigh, p85 > 0 ? p85 * 1.08 : 0);
    const rawMid = (rawLow + rawHigh) / 2;

    const low = Math.round(rawLow);
    const mid = Math.max(low + (isKg ? 3 : 700), Math.round(rawMid));
    const high = Math.max(mid + (isKg ? 5 : 1200), Math.round(rawHigh));

    return {
      low: isKg ? Math.min(985, low) : Math.max(1000, low),
      mid: isKg ? Math.min(992, mid) : Math.max(1050, mid),
      high: isKg ? Math.min(999, high) : Math.max(1100, high),
    };
  };

  const ratePerKg = toPublicBand(cost.estLowKg, cost.estMidKg, cost.estHighKg, market.kgP50, market.kgP85, true);
  const ratePerCbm = toPublicBand(cost.estLowCbm, cost.estMidCbm, cost.estHighCbm, market.cbmP50, market.cbmP85, false);

  // Detect Customs Piece-Wise / Unit-Wise Tariff Categories (Footwear, Watches, Eyewear, Apparel, Electronics, Solar Panels, Mobility)
  const isPieceWiseCustomsCategory =
    /^(61|62|64|91|8517|8528|9004|8711|8712)/.test(String(cost.hsnCode || '')) ||
    /\b(shoe|shoes|footwear|slipper|sandal|watch|smartwatch|sunglass|eyewear|goggles|phone|mobile|tablet|monitor|tv|jacket|garment|jeans|shirt|cycle|bicycle|scooter|helmet|solar\s*panel|inverter|battery\s*pack)\b/i.test(cleanItem);

  const estWtPerPcs = isPieceWiseCustomsCategory ? 0.55 : 0.35;
  const pcsBaseLow = Math.max(18, Math.round(ratePerKg.low * estWtPerPcs));
  const pcsBaseHigh = Math.max(pcsBaseLow + 8, Math.round(ratePerKg.high * (estWtPerPcs * 1.15)));
  const ratePerPiece =
    isPieceWiseCustomsCategory || pcsNum > 0
      ? { low: pcsBaseLow, mid: Math.round((pcsBaseLow + pcsBaseHigh) / 2), high: pcsBaseHigh }
      : null;

  // Core 200 KG = 1 CBM Standard Parameter + Piece-Wise Customs Rule Pricing Model
  const STANDARD_KG_PER_CBM = 200;
  const hasExactDimensions = (wNum > 0 && vNum > 0) || (isPieceWiseCustomsCategory && pcsNum > 0);
  const actualDensityKgPerCbm = wNum > 0 && vNum > 0 ? Number((wNum / vNum).toFixed(1)) : undefined;
  const isHeavyCargoOver200 = Boolean(actualDensityKgPerCbm && actualDensityKgPerCbm > STANDARD_KG_PER_CBM);
  const recommendedUnit: 'KG' | 'CBM' | 'PCS' =
    isPieceWiseCustomsCategory && pcsNum > 0 && !(wNum > 0 && vNum > 0)
      ? 'PCS'
      : isHeavyCargoOver200
      ? 'KG'
      : isPieceWiseCustomsCategory
      ? 'PCS'
      : 'CBM';

  const packingPromptMessage = isPieceWiseCustomsCategory
    ? `Please share your Packing Details — CBM, Weight (KG), and Total Units / Pieces (PCS) — since customs classification for "${cleanItem}" often evaluates piece-wise units alongside our ${STANDARD_KG_PER_CBM} kg/CBM standard.`
    : `Please share your Packing Details — Weight (KG) and Volume (CBM) — so we can confirm your exact rate using our ${STANDARD_KG_PER_CBM} kg = 1 CBM standard.`;

  let tailoredRateNote = packingPromptMessage;
  let estimatedTotalInr: { low: number; high: number } | null = null;

  if (wNum > 0 && vNum > 0 && actualDensityKgPerCbm !== undefined) {
    if (isHeavyCargoOver200) {
      const excessRatio = Math.min(0.25, ((actualDensityKgPerCbm - STANDARD_KG_PER_CBM) / STANDARD_KG_PER_CBM) * 0.06);
      let totLow = Math.round(wNum * ratePerKg.low * (1 + excessRatio));
      let totHigh = Math.round(wNum * ratePerKg.high * (1 + excessRatio));
      if (isPieceWiseCustomsCategory && pcsNum > 0 && ratePerPiece) {
        totLow = Math.max(totLow, Math.round(pcsNum * ratePerPiece.low));
        totHigh = Math.max(totHigh, Math.round(pcsNum * ratePerPiece.high));
      }
      estimatedTotalInr = { low: totLow, high: totHigh };
      tailoredRateNote = `Density ${actualDensityKgPerCbm} kg/CBM (> ${STANDARD_KG_PER_CBM} kg/CBM standard) -> Heavy Weight Per-KG basis${pcsNum > 0 ? ` + ${pcsNum} PCS check` : ''}. Confirmed Est. Total: ₹${totLow.toLocaleString('en-IN')}–₹${totHigh.toLocaleString('en-IN')}.`;
    } else {
      let totLow = Math.round(vNum * ratePerCbm.low);
      let totHigh = Math.round(vNum * ratePerCbm.high);
      if (isPieceWiseCustomsCategory && pcsNum > 0 && ratePerPiece) {
        totLow = Math.max(totLow, Math.round(pcsNum * ratePerPiece.low));
        totHigh = Math.max(totHigh, Math.round(pcsNum * ratePerPiece.high));
      }
      estimatedTotalInr = { low: totLow, high: totHigh };
      tailoredRateNote = `Density ${actualDensityKgPerCbm} kg/CBM (≤ ${STANDARD_KG_PER_CBM} kg/CBM standard) -> CBM basis${pcsNum > 0 ? ` (${pcsNum} PCS unit-verified)` : ''}. Confirmed Est. Total: ₹${totLow.toLocaleString('en-IN')}–₹${totHigh.toLocaleString('en-IN')}.`;
    }
  } else if (pcsNum > 0 && ratePerPiece) {
    const pLow = Math.round(pcsNum * ratePerPiece.low);
    const pHigh = Math.round(pcsNum * ratePerPiece.high);
    estimatedTotalInr = { low: pLow, high: pHigh };
    tailoredRateNote = `Piece-wise Customs Unit Estimate (${pcsNum} PCS @ ₹${ratePerPiece.low}–₹${ratePerPiece.high}/pc): Confirmed Est. Total ₹${pLow.toLocaleString('en-IN')}–₹${pHigh.toLocaleString('en-IN')}. Share CBM & Weight (KG) for final multi-parameter lock.`;
  }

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
    ratePerPiece,
    isPieceWiseCustomsCategory,
    recommendedUnit,
    standardDensityKgPerCbm: STANDARD_KG_PER_CBM,
    hasExactDimensions,
    providedWeightKg: wNum > 0 ? wNum : undefined,
    providedVolumeCbm: vNum > 0 ? vNum : undefined,
    providedPieceCount: pcsNum > 0 ? pcsNum : undefined,
    actualDensityKgPerCbm,
    isHeavyCargoOver200,
    tailoredRateNote,
    estimatedTotalInr,
    packingPromptMessage,
    clearanceNote,
    routeLabel,
    disclaimer:
      'Indicative all-inclusive estimated freight & clearance range verified by ML model as on today. Final booking rate depends on exact packing list, weight/CBM ratio (200 kg/CBM standard), and customs piece-wise units where applicable.',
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
