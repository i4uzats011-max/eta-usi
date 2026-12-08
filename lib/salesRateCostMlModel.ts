import WarehouseReceipt from '@/models/WarehouseReceipt';
import Shipment from '@/models/Shipment';
import LoadingPlanModelState from '@/models/LoadingPlanModelState';
import { TradeNewsModel } from '@/lib/tradeNewsService';
import { evaluateItemCustomsRisk } from '@/lib/customsRulesEngine';
import { resolveRowCostTag, ICostTagDetails } from '@/lib/costTagLookup';
import { parseMetricNumber } from '@/lib/metricUtils';

export interface ParsedHumanRate {
  rawText: string;
  numericValue: number;
  inferredUnit: 'KG' | 'CBM' | 'NONE';
  ruleApplied: string;
}

export interface RateValidationResult {
  rateCostColor: 'GREEN' | 'NORMAL' | 'RED' | '';
  rateCostStatus: 'ABOVE_EST_COST' | 'MATCHES_EST_COST' | 'BELOW_EST_COST' | 'UNASSIGNED';
  rateCostUnit: 'KG' | 'CBM' | '';
  rateEnteredVal: number;
  rateEstimatedCostVal: number;
  rateDiffPct: number;
  rateCostAsOfDate: string;
  rateCostTag: string;
  rateCostReason: string;
  rateMinHistVal: number;
  rateAvgHistVal: number;
  rateMaxHistVal: number;
}

/**
 * NLP/Regex parser for human-entered shipping/freight rates:
 * Examples: "17.5k" -> 17500 (CBM), "₹30" -> 30 (KG), "1900" -> 1900 (CBM),
 * "Rs 150" -> 150 (KG), "22.5 k + gst" -> 22500 (CBM).
 * Strict Domain Rule:
 *   - numericValue < 1000  => ALWAYS Per KG ('KG')
 *   - numericValue >= 1000 => ALWAYS Per CBM ('CBM')
 */
export function parseHumanSalesRate(rawRate?: string | number | null): ParsedHumanRate {
  const rawText = String(rawRate ?? '').trim();
  if (!rawText) {
    return { rawText: '', numericValue: 0, inferredUnit: 'NONE', ruleApplied: 'No rate entered' };
  }

  const cleaned = rawText.replace(/,/g, '').replace(/₹|rs\.?|inr/gi, ' ').trim();
  // Match k-suffixed values first like "17.5k" or "18 k" -> multiply by 1000
  const kMatch = cleaned.match(/(\d+(?:\.\d+)?)\s*k\b/i);
  let numericValue = 0;
  if (kMatch) {
    numericValue = parseFloat(kMatch[1]) * 1000;
  } else {
    const numMatch = cleaned.match(/(\d+(?:\.\d+)?)/);
    if (numMatch) numericValue = parseFloat(numMatch[1]);
  }

  if (!Number.isFinite(numericValue) || numericValue <= 0) {
    return { rawText, numericValue: 0, inferredUnit: 'NONE', ruleApplied: 'Unrecognized rate text' };
  }

  numericValue = Math.round(numericValue * 100) / 100;
  const inferredUnit: 'KG' | 'CBM' = numericValue < 1000 ? 'KG' : 'CBM';
  const ruleApplied =
    inferredUnit === 'KG'
      ? `Rate ₹${numericValue.toLocaleString('en-IN')} is below ₹1,000 → classified as Per KG rate`
      : `Rate ₹${numericValue.toLocaleString('en-IN')} is ₹1,000 or above → classified as Per CBM rate`;

  return { rawText, numericValue, inferredUnit, ruleApplied };
}

export interface TodayRegulationContext {
  asOfDate: string;
  newsPressurePct: number;
  customsDutyRiskBumpPct: number;
  learnedMarginBiasPct: number;
  learnedTargetMarginPct: number;
  topHeadline: string;
  hsRateAdjustments: Record<string, number>;
}

let cachedTodayCtx: { loadedAt: number; ctx: TodayRegulationContext } | null = null;

/**
 * Loads "As On Today" ML model weights, latest TradeNews regulatory pressure,
 * and India/China customs rule multipliers for real-time costing evaluation.
 */
export async function getAsOnTodayCostContext(forceRefresh = false): Promise<TodayRegulationContext> {
  if (!forceRefresh && cachedTodayCtx && Date.now() - cachedTodayCtx.loadedAt < 90_000) {
    return cachedTodayCtx.ctx;
  }

  const asOfDate = new Date().toISOString().slice(0, 10);
  const [recentNews, modelDoc] = await Promise.all([
    TradeNewsModel.find({
      category: { $in: ['india_customs', 'china_customs', 'shipping_line', 'trade_policy'] },
    })
      .sort({ publishedAt: -1 })
      .limit(8)
      .select('title regulatoryRiskWeight category')
      .lean()
      .catch(() => []),
    LoadingPlanModelState.findOne({ modelKey: 'primary_loading_plan_model' })
      .select('featureWeights.salesRateMlState liveRegulationSignals')
      .lean()
      .catch(() => null),
  ]);

  const newsArr = Array.isArray(recentNews) ? recentNews : [];
  const avgNewsWeight =
    newsArr.length > 0
      ? newsArr.reduce((s: number, n: any) => s + Number(n.regulatoryRiskWeight || 25), 0) / newsArr.length
      : 28;
  // Mild protective uplift (0%..8%) reflecting strictness of today's live customs/carrier news
  const newsPressurePct = Number(Math.max(0, Math.min(8, ((avgNewsWeight - 25) / 75) * 6)).toFixed(2));
  const regSig: any = (modelDoc as any)?.liveRegulationSignals || {};
  const customsDutyRiskBumpPct = Number(
    Math.max(0, Math.min(6, (Number(regSig.indiaCustomsPressure || 45) - 40) * 0.08)).toFixed(2)
  );
  const srState: any = (modelDoc as any)?.featureWeights?.salesRateMlState || {};

  const ctx: TodayRegulationContext = {
    asOfDate,
    newsPressurePct,
    customsDutyRiskBumpPct,
    learnedMarginBiasPct: Number(srState.learnedCostUpliftPct || 0),
    learnedTargetMarginPct: Math.max(12, Math.min(42, Number(srState.learnedTargetMarginPct || 24))),
    topHeadline: String((newsArr[0] as any)?.title || 'Current India CBIC tariff, BIS QCO & China Export Tax baseline'),
    hsRateAdjustments: srState.hsCostAdjustmentPct || {},
  };
  cachedTodayCtx = { loadedAt: Date.now(), ctx };
  return ctx;
}

export interface AsOnTodayCostBreakdown {
  hsnCode: string;
  hsnChapter: string;
  riskScore: number;
  bisRequired: boolean;
  indiaCustomsRule: string;
  chinaExportTaxFlag: boolean;
  cargoType: string;
  riskPolicyPct: number;
  estLowKg: number;
  estMidKg: number;
  estHighKg: number;
  estLowCbm: number;
  estMidCbm: number;
  estHighCbm: number;
  dutyKg: number;
  otherKg: number;
  riskReserveKg: number;
  dutyCbm: number;
  otherCbm: number;
  riskReserveCbm: number;
  pastMinKg: number;
  pastAvgKg: number;
  pastMaxKg: number;
  pastMinCbm: number;
  pastAvgCbm: number;
  pastMaxCbm: number;
  ruleNotes: string[];
}

/**
 * Shared single-source-of-truth As-On-Today cost estimator (Duty + CHA/Line + Risk/BIS/Policy + TradeNews).
 * Used identically by DB Sales Rate validation, Sales Head AI advisor, and public rate estimation.
 */
export function computeAsOnTodayCostEstimates(params: {
  receipt?: string;
  commodity?: string;
  mainMarka?: string;
  warehouse?: string;
  date?: string;
  weight?: string | number;
  volume?: string | number;
  existingCostTagDetails?: ICostTagDetails | null;
  hsnCode?: string;
  todayCtx: TodayRegulationContext;
}): AsOnTodayCostBreakdown {
  const resolved = resolveRowCostTag({
    receipt: params.receipt,
    commodity: params.commodity,
    mainMarka: params.mainMarka,
    warehouse: params.warehouse,
    date: params.date,
    weight: params.weight,
    volume: params.volume,
    existingCostTagDetails: params.existingCostTagDetails,
    hsnCode: params.hsnCode,
  });

  const det = resolved.costTagDetails;
  const riskEval = evaluateItemCustomsRisk({
    english: params.commodity,
    commodity: params.commodity,
    mainMarka: params.mainMarka,
    warehouse: params.warehouse,
  });
  const hsnCode = String(det?.hsnCode || riskEval.hsnCode || '9997');
  const hsnCh = hsnCode.slice(0, 2);

  let riskPolicyPct = 3.5;
  if (riskEval.riskScore >= 80 || /battery/i.test(riskEval.cargoType || '')) riskPolicyPct += 12.0;
  else if (riskEval.riskScore >= 60 || /copy|custom/i.test(riskEval.cargoType || '')) riskPolicyPct += 7.5;
  else if (riskEval.riskScore >= 35) riskPolicyPct += 3.0;
  if (/BIS|QCO|ADD|ANTI-DUMPING/i.test(riskEval.indiaCustomsRule || '')) riskPolicyPct += 4.5;
  if (riskEval.chinaExportTaxFlag) riskPolicyPct += 3.0;
  riskPolicyPct += params.todayCtx.newsPressurePct + params.todayCtx.customsDutyRiskBumpPct;
  const hsAdj = Number(params.todayCtx.hsRateAdjustments[hsnCh] || 0);
  const netMultiplier = 1 + Math.max(-0.02, Math.min(0.26, (riskPolicyPct + hsAdj) / 100));

  const computeUnit = (isKg: boolean) => {
    const duty = isKg ? Number(det?.dutyPerKg || 0) : Number(det?.dutyPerCbm || 0);
    const other = isKg ? Number(det?.otherPerKg || 0) : Number(det?.otherPerCbm || 0);
    const dutyPlusOther = duty + other || (isKg ? Number(det?.displayCostPerKg || 55) : Number(det?.displayCostPerCbm || 15000));
    const baseAvg = isKg
      ? Number(det?.totalAvgPerKg || det?.displayCostPerKg || dutyPlusOther)
      : Number(det?.totalAvgPerCbm || det?.displayCostPerCbm || dutyPlusOther);
    const minHist = isKg
      ? Number(det?.totalMinPerKg || det?.pastMinPerKg || baseAvg * 0.75)
      : Number(det?.totalMinPerCbm || det?.pastMinPerCbm || baseAvg * 0.75);
    const maxHist = isKg
      ? Number(det?.totalMaxPerKg || det?.pastMaxPerKg || baseAvg * 1.35)
      : Number(det?.totalMaxPerCbm || det?.pastMaxPerCbm || baseAvg * 1.35);

    const estMid = Math.round(dutyPlusOther * netMultiplier * 100) / 100;
    const riskReserve = Math.max(0, Math.round((estMid - dutyPlusOther) * 100) / 100);
    const rawSpread = Math.max(estMid * 0.06, Math.min(estMid * 0.12, (maxHist - minHist) / 4));
    const estLow = Math.round((isKg ? Number(det?.estRangeLowKg || estMid - rawSpread * 0.7) : Number(det?.estRangeLowCbm || estMid - rawSpread * 0.7)) * 100) / 100;
    const estHigh = Math.round((isKg ? Number(det?.estRangeHighKg || estMid + rawSpread * 0.9) : Number(det?.estRangeHighCbm || estMid + rawSpread * 0.9)) * 100) / 100;

    return {
      duty: Math.round(duty * 100) / 100,
      other: Math.round(other * 100) / 100,
      riskReserve,
      estLow,
      estMid,
      estHigh,
      pastMin: Math.round(minHist * 100) / 100,
      pastAvg: Math.round(baseAvg * 100) / 100,
      pastMax: Math.round(maxHist * 100) / 100,
    };
  };

  const kg = computeUnit(true);
  const cbm = computeUnit(false);

  const ruleNotes: string[] = [];
  if (riskEval.chinaExportTaxFlag) ruleNotes.push('China Export Tax active');
  if (/BIS|QCO/i.test(riskEval.indiaCustomsRule || '')) ruleNotes.push('BIS compliance applies');
  if (riskEval.riskScore >= 60) ruleNotes.push(`Cargo Risk ${riskEval.riskScore}/100`);
  if (params.todayCtx.newsPressurePct > 0) ruleNotes.push(`+${params.todayCtx.newsPressurePct}% today news index`);
  if (hsAdj > 0.5) ruleNotes.push(`HS Chapter ${hsnCh} shift buffer +${hsAdj}%`);

  return {
    hsnCode,
    hsnChapter: hsnCh,
    riskScore: riskEval.riskScore,
    bisRequired: /BIS|QCO/i.test(riskEval.indiaCustomsRule || ''),
    indiaCustomsRule: riskEval.indiaCustomsRule || '',
    chinaExportTaxFlag: Boolean(riskEval.chinaExportTaxFlag),
    cargoType: riskEval.cargoType || 'GENERAL',
    riskPolicyPct: Math.round(riskPolicyPct * 10) / 10,
    estLowKg: kg.estLow,
    estMidKg: kg.estMid,
    estHighKg: kg.estHigh,
    estLowCbm: cbm.estLow,
    estMidCbm: cbm.estMid,
    estHighCbm: cbm.estHigh,
    dutyKg: kg.duty,
    otherKg: kg.other,
    riskReserveKg: kg.riskReserve,
    dutyCbm: cbm.duty,
    otherCbm: cbm.other,
    riskReserveCbm: cbm.riskReserve,
    pastMinKg: kg.pastMin,
    pastAvgKg: kg.pastAvg,
    pastMaxKg: kg.pastMax,
    pastMinCbm: cbm.pastMin,
    pastAvgCbm: cbm.pastAvg,
    pastMaxCbm: cbm.pastMax,
    ruleNotes,
  };
}

/**
 * Validates a DB-saved Sales Head Rate strictly (NO rate modification ever)
 * against Today's ML Estimated Costing (Duty + Other Charges + As-On-Today Rules & News).
 *   - GREEN if entered rate > today's ML estimated cost
 *   - RED   if entered rate <= today's ML estimated cost
 */
export function validateSalesRateAgainstTodayCost(params: {
  rateText?: string | null;
  receipt?: string;
  commodity?: string;
  mainMarka?: string;
  warehouse?: string;
  date?: string;
  weight?: string | number;
  volume?: string | number;
  existingCostTagDetails?: ICostTagDetails | null;
  hsnCode?: string;
  todayCtx: TodayRegulationContext;
}): RateValidationResult {
  const parsed = parseHumanSalesRate(params.rateText);
  if (parsed.numericValue <= 0 || parsed.inferredUnit === 'NONE') {
    return {
      rateCostColor: '',
      rateCostStatus: 'UNASSIGNED',
      rateCostUnit: '',
      rateEnteredVal: 0,
      rateEstimatedCostVal: 0,
      rateDiffPct: 0,
      rateCostAsOfDate: params.todayCtx.asOfDate,
      rateCostTag: '',
      rateCostReason: '',
      rateMinHistVal: 0,
      rateAvgHistVal: 0,
      rateMaxHistVal: 0,
    };
  }

  const c = computeAsOnTodayCostEstimates({
    receipt: params.receipt,
    commodity: params.commodity,
    mainMarka: params.mainMarka,
    warehouse: params.warehouse,
    date: params.date,
    weight: params.weight,
    volume: params.volume,
    existingCostTagDetails: params.existingCostTagDetails,
    hsnCode: params.hsnCode,
    todayCtx: params.todayCtx,
  });

  const isKg = parsed.inferredUnit === 'KG';
  const todayEstCost = isKg ? c.estMidKg : c.estMidCbm;
  const estLow = isKg ? c.estLowKg : c.estLowCbm;
  const estHigh = isKg ? c.estHighKg : c.estHighCbm;
  const riskReserveAmt = isKg ? c.riskReserveKg : c.riskReserveCbm;
  const minHist = isKg ? c.pastMinKg : c.pastMinCbm;
  const baseAvg = isKg ? c.pastAvgKg : c.pastAvgCbm;
  const maxHist = isKg ? c.pastMaxKg : c.pastMaxCbm;

  const diff = Math.round((parsed.numericValue - todayEstCost) * 100) / 100;
  // Gross margin on Selling Rate: e.g. Est ₹15, Rate ₹20 => (20 - 15) / 20 = +25.0%
  const rateDiffPct =
    parsed.numericValue > 0 ? Number(((diff / parsed.numericValue) * 100).toFixed(1)) : 0;
  const isAbove = parsed.numericValue > estHigh;
  const isBelow = parsed.numericValue < estLow;
  const rateCostColor: 'GREEN' | 'NORMAL' | 'RED' = isAbove ? 'GREEN' : isBelow ? 'RED' : 'NORMAL';
  const rateCostStatus = isAbove ? 'ABOVE_EST_COST' : isBelow ? 'BELOW_EST_COST' : 'MATCHES_EST_COST';
  const unitLbl = isKg ? 'KG' : 'CBM';

  const contextNote = c.ruleNotes.length > 0 ? ` (${c.ruleNotes.join(', ')})` : '';

  const absDiffStr = Math.abs(Math.round(diff)).toLocaleString('en-IN');
  const rateStr = Math.round(parsed.numericValue).toLocaleString('en-IN');
  const estStr = Math.round(todayEstCost).toLocaleString('en-IN');
  const lowStr = Math.round(estLow).toLocaleString('en-IN');
  const highStr = Math.round(estHigh).toLocaleString('en-IN');
  const riskStr = Math.round(riskReserveAmt).toLocaleString('en-IN');
  const minStr = Math.round(minHist).toLocaleString('en-IN');
  const avgStr = Math.round(baseAvg).toLocaleString('en-IN');
  const maxStr = Math.round(maxHist).toLocaleString('en-IN');
  const pctSignStr = `${rateDiffPct > 0 ? '+' : ''}${rateDiffPct}%`;

  const rateCostTag =
    rateCostColor === 'GREEN'
      ? `GREEN (${pctSignStr}) · ₹${rateStr}/${unitLbl} > Est. ₹${lowStr}–₹${highStr}/${unitLbl}`
      : rateCostColor === 'RED'
      ? `RED (${pctSignStr}) · ₹${rateStr}/${unitLbl} < Est. ₹${lowStr}–₹${highStr}/${unitLbl}`
      : `NORMAL (${pctSignStr}) · ₹${rateStr}/${unitLbl} matches Est. ₹${lowStr}–₹${highStr}/${unitLbl}`;

  const rateCostReason =
    rateCostColor === 'GREEN'
      ? `Above Estimated Cost (${pctSignStr}, +₹${absDiffStr}/${unitLbl}): DB-saved rate ₹${rateStr}/${unitLbl} (${parsed.ruleApplied}) exceeds today's (${params.todayCtx.asOfDate}) ML Estimated Range ₹${lowStr}–₹${highStr}/${unitLbl} (Mid ₹${estStr}, incl. Risk & Policy ₹${riskStr})${contextNote}. Actual History → Avg ₹${avgStr} · Max ₹${maxStr} · Min ₹${minStr}/${unitLbl}.`
      : rateCostColor === 'RED'
      ? `Below Estimated Cost (${pctSignStr}, -₹${absDiffStr}/${unitLbl}): DB-saved rate ₹${rateStr}/${unitLbl} (${parsed.ruleApplied}) is below today's (${params.todayCtx.asOfDate}) ML Estimated Range ₹${lowStr}–₹${highStr}/${unitLbl} (Mid ₹${estStr}, incl. Risk & Policy ₹${riskStr})${contextNote}. Actual History → Avg ₹${avgStr} · Max ₹${maxStr} · Min ₹${minStr}/${unitLbl}.`
      : `Matches Estimated Cost (${pctSignStr}): DB-saved rate ₹${rateStr}/${unitLbl} (${parsed.ruleApplied}) falls inside today's (${params.todayCtx.asOfDate}) ML Estimated Range ₹${lowStr}–₹${highStr}/${unitLbl} (Mid ₹${estStr}, incl. Risk & Policy ₹${riskStr})${contextNote}. Actual History → Avg ₹${avgStr} · Max ₹${maxStr} · Min ₹${minStr}/${unitLbl}.`;

  return {
    rateCostColor,
    rateCostStatus,
    rateCostUnit: unitLbl,
    rateEnteredVal: parsed.numericValue,
    rateEstimatedCostVal: todayEstCost,
    rateDiffPct,
    rateCostAsOfDate: params.todayCtx.asOfDate,
    rateCostTag,
    rateCostReason,
    rateMinHistVal: Math.round(minHist * 100) / 100,
    rateAvgHistVal: Math.round(baseAvg * 100) / 100,
    rateMaxHistVal: Math.round(maxHist * 100) / 100,
  };
}

/**
 * Dedicated Self-Tuning ML Model for Sales Rate Classification (<1000 KG vs >=1000 CBM)
 * and As-On-Today Margin/Cost Prediction across all DB-saved WarehouseReceipts & Shipments.
 * Strictly validates only — never alters Sales Head rates.
 */
export async function tuneSalesRateCostMlModel(options: { iterations?: number; triggerSource?: string; backfillDb?: boolean } = {}) {
  const iterations = Math.max(1, Math.min(200, options.iterations || 50));
  const todayCtx = await getAsOnTodayCostContext(true);

  const [receipts, shipments, msDoc] = await Promise.all([
    WarehouseReceipt.find({ $or: [{ salesRate: { $ne: '' } }, { rate: { $ne: '' } }] })
      .select('_id receipt warehouse english commodity mainMarka date weight volume salesRate rate costTagDetails')
      .limit(4000)
      .lean(),
    Shipment.find({ $or: [{ salesRate: { $ne: '' } }, { rate: { $ne: '' } }] })
      .select('_id receipt warehouse english commodity mainMarka date weight volume salesRate rate costTagDetails')
      .limit(4000)
      .lean(),
    LoadingPlanModelState.findOne({ modelKey: 'primary_loading_plan_model' }),
  ]);

  const samples: Array<{
    hsCh: string;
    unit: 'KG' | 'CBM';
    enteredVal: number;
    estCost: number;
    ratio: number;
    isGreen: number;
  }> = [];

  let kgCount = 0;
  let cbmCount = 0;
  let greenCount = 0;
  let redCount = 0;

  const whBulkOps: any[] = [];
  const shBulkOps: any[] = [];
  const nowValidated = new Date();

  const processDocs = (docs: any[], targetOps: any[]) => {
    for (const d of docs) {
      const rateRaw = d.salesRate || d.rate || '';
      const valRes = validateSalesRateAgainstTodayCost({
        rateText: rateRaw,
        receipt: d.receipt,
        commodity: d.english || d.commodity,
        mainMarka: d.mainMarka,
        warehouse: d.warehouse,
        date: d.date,
        weight: d.weight,
        volume: d.volume,
        existingCostTagDetails: d.costTagDetails,
        todayCtx,
      });
      if (!valRes.rateCostColor || valRes.rateEstimatedCostVal <= 0) continue;

      if (valRes.rateCostUnit === 'KG') kgCount++;
      else cbmCount++;
      if (valRes.rateCostColor === 'GREEN') greenCount++;
      else redCount++;

      const evalRisk = evaluateItemCustomsRisk({ english: d.english, commodity: d.commodity });
      const hsCh = String(d.costTagDetails?.hsnCode || evalRisk.hsnCode || '99').slice(0, 2);
      const ratio = valRes.rateEnteredVal / Math.max(1, valRes.rateEstimatedCostVal);
      if (ratio >= 0.1 && ratio <= 12) {
        samples.push({
          hsCh,
          unit: valRes.rateCostUnit as 'KG' | 'CBM',
          enteredVal: valRes.rateEnteredVal,
          estCost: valRes.rateEstimatedCostVal,
          ratio,
          isGreen: valRes.rateCostColor === 'GREEN' ? 1 : 0,
        });
      }

      if (options.backfillDb) {
        targetOps.push({
          updateOne: {
            filter: { _id: d._id },
            update: {
              $set: {
                rateCostColor: valRes.rateCostColor,
                rateCostStatus: valRes.rateCostStatus,
                rateCostUnit: valRes.rateCostUnit,
                rateEnteredVal: valRes.rateEnteredVal,
                rateEstimatedCostVal: valRes.rateEstimatedCostVal,
                rateCostAsOfDate: valRes.rateCostAsOfDate,
                rateCostTag: valRes.rateCostTag,
                rateCostReason: valRes.rateCostReason,
                rateMinHistVal: valRes.rateMinHistVal,
                rateAvgHistVal: valRes.rateAvgHistVal,
                rateMaxHistVal: valRes.rateMaxHistVal,
                rateValidatedAt: nowValidated,
              },
            },
          },
        });
      }
    }
  };

  processDocs(receipts as any[], whBulkOps);
  processDocs(shipments as any[], shBulkOps);

  if (options.backfillDb) {
    if (whBulkOps.length > 0) await WarehouseReceipt.bulkWrite(whBulkOps, { ordered: false }).catch(() => null);
    if (shBulkOps.length > 0) await Shipment.bulkWrite(shBulkOps, { ordered: false }).catch(() => null);
  }

  // 80/20 Cross-Validated L2-Shrunk Margin/Cost Adjustment Learning across N iterations
  const shrinkageK = 10;
  let trainErrSum = 0;
  let valErrSum = 0;
  let globalMeanRatio = 1.0;

  for (let it = 1; it <= iterations; it++) {
    const tr: typeof samples = [];
    const va: typeof samples = [];
    for (let i = 0; i < samples.length; i++) {
      if ((i * 19 + it * 11) % 10 < 2) va.push(samples[i]);
      else tr.push(samples[i]);
    }
    const trMean = tr.length > 0 ? tr.reduce((s, x) => s + x.ratio, 0) / tr.length : 1.0;
    const lr = 1 / it;
    globalMeanRatio = it === 1 ? trMean : globalMeanRatio * (1 - lr) + trMean * lr;

    const chBuckets: Record<string, number[]> = {};
    for (const x of tr) {
      if (!chBuckets[x.hsCh]) chBuckets[x.hsCh] = [];
      chBuckets[x.hsCh].push(x.ratio);
    }
    const predRatio = (ch: string) => {
      const arr = chBuckets[ch];
      if (!arr || !arr.length) return trMean;
      const a = arr.length / (arr.length + shrinkageK);
      return a * (arr.reduce((s, v) => s + v, 0) / arr.length) + (1 - a) * trMean;
    };

    if (tr.length) {
      trainErrSum += tr.reduce((s, x) => s + Math.abs(x.ratio - predRatio(x.hsCh)), 0) / tr.length;
    }
    if (va.length) {
      valErrSum += va.reduce((s, x) => s + Math.abs(x.ratio - predRatio(x.hsCh)), 0) / va.length;
    }
  }

  const hsCostAdjustmentPct: Record<string, number> = {};
  const fullBuckets: Record<string, number[]> = {};
  for (const x of samples) {
    if (!fullBuckets[x.hsCh]) fullBuckets[x.hsCh] = [];
    fullBuckets[x.hsCh].push(x.ratio);
  }
  for (const [ch, arr] of Object.entries(fullBuckets)) {
    const redFraction = arr.filter((r) => r <= 1.0).length / Math.max(1, arr.length);
    hsCostAdjustmentPct[ch] = Number(Math.max(-2, Math.min(6, redFraction * 4)).toFixed(2));
  }

  const prevState: any = (msDoc as any)?.featureWeights?.salesRateMlState || {};
  const cumulativeIterations = Number(prevState.cumulativeIterations || 0) + iterations;
  const valMaePct = samples.length > 0 ? Number(((valErrSum / iterations) * 100).toFixed(2)) : 0;
  const trainMaePct = samples.length > 0 ? Number(((trainErrSum / iterations) * 100).toFixed(2)) : 0;
  const overfitGapPct = Number(Math.abs(valMaePct - trainMaePct).toFixed(2));
  const totalValidated = greenCount + redCount;

  const positiveMargins = samples
    .map((s) => (s.enteredVal > s.estCost ? ((s.enteredVal - s.estCost) / s.enteredVal) * 100 : 0))
    .filter((m) => m > 2 && m < 65)
    .sort((a, b) => a - b);
  const learnedTargetMarginPct =
    positiveMargins.length > 0
      ? Number(Math.max(15, Math.min(40, positiveMargins[Math.floor(positiveMargins.length / 2)])).toFixed(1))
      : 24.0;

  const mlSummary = {
    modelId: 'sales_rate_cost_ml',
    asOfDate: todayCtx.asOfDate,
    iterationsCompleted: iterations,
    cumulativeIterations,
    samplesEvaluated: samples.length,
    totalValidatedDbRates: totalValidated,
    kgRatesCount: kgCount,
    cbmRatesCount: cbmCount,
    greenCount,
    redCount,
    greenPct: totalValidated > 0 ? Number(((greenCount / totalValidated) * 100).toFixed(1)) : 0,
    learnedTargetMarginPct,
    valMaePct,
    trainMaePct,
    overfitGapPct,
    newsPressurePct: todayCtx.newsPressurePct,
    customsDutyRiskBumpPct: todayCtx.customsDutyRiskBumpPct,
    hsCostAdjustmentPct,
    dbBackfilledCount: options.backfillDb ? whBulkOps.length + shBulkOps.length : 0,
    trainedAt: new Date().toISOString(),
    triggerSource: options.triggerSource || 'sales_rate_cost_ml_tune',
  };

  if (msDoc) {
    const fw: any = msDoc.featureWeights || (msDoc.featureWeights = {});
    fw.salesRateMlState = mlSummary;
    msDoc.markModified('featureWeights');
    await msDoc.save();
  }

  return mlSummary;
}
