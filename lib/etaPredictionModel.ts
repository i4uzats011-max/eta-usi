import { connectToDatabase } from '@/lib/mongodb';
import Container from '@/models/Container';
import Shipment from '@/models/Shipment';
import WarehouseReceipt from '@/models/WarehouseReceipt';
import EtaTrainingSnapshot, { INewsSnapshotItem } from '@/models/EtaTrainingSnapshot';
import { TradeNewsModel, fetchAndStoreTradeNews } from '@/lib/tradeNewsService';
import {
  addFilingBufferDays,
  calculateContainerEtaDates,
  calculateRailTransitInfo,
  computeMlPostRailOutBufferEta,
  detectActualRailOutDate,
  DRY_PORT_CLEARANCE_FORMULA_DAYS,
  isRailOutDestination,
  parseFlexibleDate,
  parseReceiptDate,
  reconstructActualVoyageMilestones,
  SEA_PORT_CLEARANCE_FORMULA_DAYS,
} from '@/lib/dateUtils';
import { computeContainerStatus } from '@/lib/containerStatus';
import { FIXED_HOLIDAYS_AND_FESTIVALS } from '@/lib/calendarData';
import {
  computeRecencyWeight,
  IContainerMlFeatures,
  ITrainedEnsembleModel,
  ITrainedGbdModel,
  predictEnsembleDays,
  predictGradientBoostedDays,
  trainEnsembleStageModel,
  trainGradientBoostedModel,
} from '@/lib/gradientBoostingEta';

export interface INewsFeatureContext {
  newsCount: number;
  hasCustomsNews: boolean;
  hasCongestionNews: boolean;
  hasRedSeaOrLineNews: boolean;
  hasWeatherOrRailNews: boolean;
  newsRiskScore: number; // 0 to 100
  newsDelayAdjustmentDays: number; // 0 to 4 days suggested risk buffer for ML baseline
  newsSnapshot: INewsSnapshotItem[];
}

export interface IStageStatsBucket {
  sumDays: number;
  count: number;
  avgDays: number;
  minDays: number;
  maxDays: number;
  maeDays: number;
  stdDays: number;
  dynamicBoundDays?: number;
}

export interface IHistoricalCarrierStats {
  byKey: Map<string, { sumDays: number; count: number; avgDays: number }>;
  stageByKey: Map<string, IStageStatsBucket>;
  globalAvgReceiptToLoadDays: number;
  globalAvgOceanDays: number;
  globalAvgPortToDryPortDays: number;
  globalAvgDryPortToDeliveryDays: number;
  globalAvgSeaClearanceBufferDays: number;
  globalAvgDryClearanceBufferDays: number;
  globalAvgReceiptToDeliveryDays: number;
  globalStageStats: {
    receiptToLoad: IStageStatsBucket;
    loadToPort: IStageStatsBucket;
    portToDryPort: IStageStatsBucket;
    dryPortToDelivery: IStageStatsBucket;
    receiptToDelivery: IStageStatsBucket;
  };
  globalDeliveredCount: number;
  recentLaneOceanMap?: Map<string, number>;
  itemByContainer?: Map<string, string>;
  containerMetricsMap?: Map<
    string,
    { entryCount: number; uniqueItemCount: number; totalWeightKg: number; totalVolumeCbm: number; itemSummary: string }
  >;
  driftMonitor?: {
    labeledCount: number;
    recent30dMaeDays: number | null;
    recent30dBiasDays: number | null;
    baselineMaeDays: number | null;
    driftDetected: boolean;
    driftReason: string;
  };
  telemetry?: {
    modelVersion: string;
    trainedAt: string;
    trainingDurationMs: number;
    cacheHit: boolean;
    retrainReason: string;
  };
  gradientModels?: {
    receiptToLoad: ITrainedGbdModel | null;
    loadToPort: ITrainedGbdModel | null;
    portToDryPort: ITrainedGbdModel | null;
    dryPortToDelivery: ITrainedGbdModel | null;
    seaClearanceBuffer: ITrainedGbdModel | null;
    dryClearanceBuffer: ITrainedGbdModel | null;
    residualError?: ITrainedGbdModel | null;
  };
  ensembleModels?: {
    receiptToLoad: ITrainedEnsembleModel | null;
    loadToPort: ITrainedEnsembleModel | null;
    portToRail?: ITrainedEnsembleModel | null;
    portToDryPort: ITrainedEnsembleModel | null;
    dryPortToDelivery: ITrainedEnsembleModel | null;
    seaClearanceBuffer: ITrainedEnsembleModel | null;
    dryClearanceBuffer: ITrainedEnsembleModel | null;
    remainingFromPort: ITrainedEnsembleModel | null;
  };
}

export interface IStageStepPrediction {
  step: number;
  key: string;
  fromLabel: string;
  toLabel: string;
  fromDate: string;
  toDate: string;
  expectedDays: number;
  errorMarginDays: number;
  historicalSampleCount: number;
  source: 'actual' | 'ml_learned' | 'distance_rule';
}

export interface IPairwiseTimestampMetric {
  fromKey: string;
  toKey: string;
  fromDate: string;
  toDate: string;
  days: number;
  learnedAvgDays: number | null;
  errorMarginDays: number | null;
  isErrorFlagged?: boolean;
  pairErrorReason?: string;
}

export interface IEtaModelPrediction {
  baseEta: string;
  myEta: string;
  mlEtaFromAnchor: string;
  myClearanceBufferDays: number;
  mlEstimatedBufferDays: number;
  mlPredictedPortDate: string;
  modelPredictedEta: string;
  internalEta?: string;
  customerStableEta?: string;
  mlCustomerBufferDays?: number;
  estimatedDestinationDate: string;
  predictedRailOutDate: string;
  predictedDeliveryDate: string;
  seaPortKey: string;
  dryPortKey: string;
  railDistanceKm: number;
  railTransitDays: number;
  clearanceDays: number;
  oceanTransitDaysUsed: number;
  step1ReceiptToLoadDays: number | null;
  step2LoadToPortDays: number;
  step3PortToRailDays: number;
  step4RailToDryPortDays: number;
  step5DryPortToEtaDays: number;
  step6EtaToDeliveryDays: number;
  overallReceiptToDeliveryDays: number | null;
  stageBreakdown: IStageStepPrediction[];
  historicalSampleCount: number;
  modelPredictedTotalDays: number | null;
  modelConfidence: number;
  newsRiskScore: number;
  modelMethod: string;
  transportMode: string;
  currentTransportMode: string;
  transportModeTransitions: string[];
  modelFactors: string[];
  mlErrorDetected: boolean;
  mlErrors: string[];
  mlRecommendedMethod: string;
  mlCorrectedPortDate: string;
  mlCorrectedDestDate: string;
  mlCorrectedEta: string;
  mlExtraBufferDays: number;
  mlBufferRangeMinDays?: number;
  mlBufferRangeMaxDays?: number;
  residualCorrectionAppliedDays?: number;
  pairwiseIntervals: IPairwiseTimestampMetric[];
}

export function createEmptyHistoricalStats(): IHistoricalCarrierStats {
  const emptyBucket = (avg: number): IStageStatsBucket => ({
    sumDays: 0,
    count: 0,
    avgDays: avg,
    minDays: avg,
    maxDays: avg,
    maeDays: 0,
    stdDays: 0,
  });
  return {
    byKey: new Map(),
    stageByKey: new Map(),
    globalAvgReceiptToLoadDays: 7,
    globalAvgOceanDays: 22,
    globalAvgPortToDryPortDays: 8,
    globalAvgDryPortToDeliveryDays: 7,
    globalAvgSeaClearanceBufferDays: 15,
    globalAvgDryClearanceBufferDays: 7,
    globalAvgReceiptToDeliveryDays: 44,
    globalStageStats: {
      receiptToLoad: emptyBucket(7),
      loadToPort: emptyBucket(22),
      portToDryPort: emptyBucket(8),
      dryPortToDelivery: emptyBucket(7),
      receiptToDelivery: emptyBucket(44),
    },
    globalDeliveredCount: 0,
  };
}

/**
 * Dynamically computes all pairwise combinations/permutations (nC2 ordered pairs)
 * across every available timestamp on a container (including any newly added remark milestones).
 */
export function computeDynamicTimestampPermutations(
  containerDoc: any,
  histStats: IHistoricalCarrierStats,
  earliestReceiptYmd?: string
): IPairwiseTimestampMetric[] {
  const milestones: Array<{ key: string; date: string }> = [];
  const pushMs = (key: string, raw?: string | Date | null) => {
    const ymd = toYmdFlexible(raw);
    if (ymd && ymd >= '2020-01-01') {
      milestones.push({ key, date: ymd });
    }
  };

  pushMs('warehouse_receipt', earliestReceiptYmd || containerDoc.earliestReceiptDate);
  pushMs('loading', containerDoc.loadingDate || containerDoc.startDate);
  pushMs('sea_port', containerDoc.portDate || containerDoc.rawEta);
  pushMs('rail_out', containerDoc.railOutDate);
  pushMs('dry_port', containerDoc.destinationDate);
  pushMs('boe_filed', containerDoc.boeDate);
  pushMs('duty_paid', containerDoc.dutyPaidDate);
  pushMs('customs_ooc', containerDoc.oocDate);
  pushMs('eta', containerDoc.eta);
  pushMs('delivery', containerDoc.deliveryDate || containerDoc.gateOutDate);

  // Dynamically append all unique dated remark milestones (supports any newly added timestamp)
  const remarks = Array.isArray(containerDoc.remarks) ? containerDoc.remarks : [];
  const seenRemarkDates = new Set<string>();
  remarks.forEach((r: any, idx: number) => {
    const rd = toYmdFlexible(r?.date);
    if (!rd || seenRemarkDates.has(rd)) return;
    seenRemarkDates.add(rd);
    const txt = String(r?.remarks || '').toUpperCase();
    if (
      txt.includes('[🤖 MULTI-SITE') ||
      txt.includes('[TRACKING AGENT AUTO-UPDATE]') ||
      txt.includes('[PREDICTED')
    ) {
      return;
    }
    const tag = txt.includes('INDIAN RAILWAY LDB TRACK')
      ? 'ldb_track'
      : txt.includes('RAILED OUT')
      ? 'rail_out'
      : txt.includes('DELIVER')
      ? 'remark_delivery'
      : `remark_${idx + 1}`;
    milestones.push({ key: `${tag}@${rd}`, date: rd });
  });

  const carrier = normalizeCarrierName(containerDoc.shippingLine);
  const legacyPairLookup: Record<string, IStageStatsBucket> = {
    'warehouse_receipt->loading': histStats.globalStageStats.receiptToLoad,
    'loading->sea_port': histStats.globalStageStats.loadToPort,
    'sea_port->dry_port': histStats.globalStageStats.portToDryPort,
    'dry_port->delivery': histStats.globalStageStats.dryPortToDelivery,
    'warehouse_receipt->delivery': histStats.globalStageStats.receiptToDelivery,
  };

  // Full directed permutation matrix: EVERY date point vs ALL other date points (A -> B and B -> A),
  // e.g. warehouse_receipt vs all dates, each date vs all dates, and all dates vs each date.
  const pairs: IPairwiseTimestampMetric[] = [];
  for (let i = 0; i < milestones.length; i++) {
    for (let j = 0; j < milestones.length; j++) {
      if (i === j) continue;
      const a = milestones[i];
      const b = milestones[j];
      if (a.key === b.key) continue;
      const days = diffDaysYmd(b.date, a.date);
      if (days === null || days < -180 || days > 180) continue;

      const baseA = a.key.split('@')[0];
      const baseB = b.key.split('@')[0];
      const bucket =
        histStats.stageByKey.get(`pair|${baseA}->${baseB}|${carrier}`) ||
        histStats.stageByKey.get(`pair|${baseA}->${baseB}`) ||
        legacyPairLookup[`${baseA}->${baseB}`];

      const learnedAvgDays = bucket && bucket.count > 0 ? bucket.avgDays : null;
      const errorMarginDays =
        learnedAvgDays !== null ? Math.round(Math.abs(days - learnedAvgDays) * 10) / 10 : null;
      const stdBound =
        bucket && bucket.count >= 3
          ? bucket.dynamicBoundDays ?? Math.max(4, Math.round(Math.max(bucket.stdDays * 2, bucket.maeDays * 2.5) * 10) / 10)
          : 10;
      const isCoreOrTrackedMilestone =
        (!a.key.includes('@') || /^(rail_out|ldb_track|remark_delivery)@/.test(a.key)) &&
        (!b.key.includes('@') || /^(rail_out|ldb_track|remark_delivery)@/.test(b.key)) &&
        baseA !== 'eta' &&
        baseB !== 'eta' &&
        baseA !== 'warehouse_receipt' &&
        baseB !== 'warehouse_receipt';
      const isForwardPair = i < j && isCoreOrTrackedMilestone;
      const isChronologicalViolation = isForwardPair && days < 0;
      const isStatOutlier = Boolean(
        isForwardPair &&
          learnedAvgDays !== null &&
          errorMarginDays !== null &&
          errorMarginDays > stdBound
      );
      const isErrorFlagged = Boolean(isChronologicalViolation || isStatOutlier);
      const pairErrorReason = isChronologicalViolation
        ? `${baseA}->${baseB} chronological error (${days}d: ${b.date} before ${a.date})`
        : isStatOutlier
        ? `${baseA}->${baseB} is ${days}d vs learned avg ${learnedAvgDays}d (±${errorMarginDays}d > ${stdBound}d bound)`
        : undefined;

      pairs.push({
        fromKey: a.key,
        toKey: b.key,
        fromDate: a.date,
        toDate: b.date,
        days,
        learnedAvgDays,
        errorMarginDays,
        ...(isErrorFlagged ? { isErrorFlagged, pairErrorReason } : {}),
      });
    }
  }
  return pairs.slice(0, 200);
}

function toYmdFlexible(val?: string | Date | null): string {
  if (!val) return '';
  if (val instanceof Date) {
    return isNaN(val.getTime()) ? '' : val.toISOString().slice(0, 10);
  }
  const s = String(val).trim();
  if (!s || /^(—|-|n\/a|pending|in transit)$/i.test(s)) return '';
  if (/^\d{4}-\d{2}-\d{2}/.test(s)) return s.slice(0, 10);
  const flex = parseFlexibleDate(s);
  if (flex?.iso) return flex.iso;
  const parsed = parseReceiptDate(s);
  if (parsed && !isNaN(parsed.getTime())) return parsed.toISOString().slice(0, 10);
  return '';
}

function getIstDateString(date = new Date()): string {
  const istMs = date.getTime() + 330 * 60 * 1000;
  return new Date(istMs).toISOString().slice(0, 10);
}

function normalizeCarrierName(rawLine?: string): string {
  const upper = String(rawLine || '').toUpperCase().trim();
  if (!upper || upper === '—' || upper === 'DEFAULT') return 'UNKNOWN';
  if (upper.includes('CMA')) return 'CMA CGM';
  if (upper.includes('MSC')) return 'MSC';
  if (upper.includes('MAERSK') || upper.includes('MSK')) return 'MAERSK';
  if (upper.includes('COSCO')) return 'COSCO';
  if (upper.includes('OOCL')) return 'OOCL';
  if (upper.includes('ONE')) return 'ONE';
  if (upper.includes('HAPAG')) return 'HAPAG-LLOYD';
  if (upper.includes('EVERGREEN')) return 'EVERGREEN';
  if (upper.includes('WAN HAI') || upper.includes('WHL')) return 'WAN HAI';
  if (upper.includes('YANG MING') || upper.includes('YML')) return 'YANG MING';
  return upper;
}

function normalizeOriginPort(rawOrigin?: string, fallbackWarehouse?: string): string {
  const upper = String(rawOrigin || fallbackWarehouse || '').toUpperCase().trim();
  if (!upper || upper === '—') return 'UNKNOWN';
  if (upper.includes('NINGBO') || upper.includes('CNNGB')) return 'NINGBO';
  if (upper.includes('YIWU') || upper.includes('YW')) return 'YIWU';
  if (upper.includes('SHENZHEN') || upper.includes('YANTIAN') || upper.includes('SHEKOU') || upper.includes('GUANGZHOU') || upper.includes('NANSHA')) return 'SOUTH_CHINA';
  if (upper.includes('SHANGHAI') || upper.includes('CNSHA')) return 'SHANGHAI';
  if (upper.includes('QINGDAO') || upper.includes('CNTAO')) return 'QINGDAO';
  if (upper.includes('XIAMEN')) return 'XIAMEN';
  if (upper.includes('VIETNAM') || upper.includes('HO CHI') || upper.includes('VUNG TAU')) return 'VIETNAM';
  return upper.split(',')[0].slice(0, 18) || 'UNKNOWN';
}

function normalizeVesselGroup(rawVessel?: string): string {
  const upper = String(rawVessel || '').toUpperCase().trim();
  if (!upper || upper === 'VESSEL' || upper === '—' || upper === 'N/A') return 'GENERIC_VESSEL';
  const tokens = upper.split(/\s+/).filter(Boolean);
  return tokens.slice(0, 2).join(' ') || 'GENERIC_VESSEL';
}

function classifyItemCategory(rawText?: string): { category: string; isHighRiskItem: boolean } {
  const upper = String(rawText || '').toUpperCase();
  if (!upper) return { category: 'GENERAL', isHighRiskItem: false };
  if (/ELECTRON|LED|BATTERY|CHARGER|PCB|MOTOR|SOLAR|CABLE|MOBILE|WATCH|SPEAKER|GADGET/.test(upper)) {
    return { category: 'ELECTRONICS_BIS', isHighRiskItem: true };
  }
  if (/TOY|DOLL|GAME|PLASTIC TOY|KIDS/.test(upper)) {
    return { category: 'TOYS_BIS', isHighRiskItem: true };
  }
  if (/SHOE|FOOTWEAR|SLIPPER|SANDAL|BOOT/.test(upper)) {
    return { category: 'FOOTWEAR_BIS', isHighRiskItem: true };
  }
  if (/COSMETIC|PERFUME|CREAM|LIPSTICK|SERUM|BEAUTY|CHEMICAL|LIQUID|INK|GLUE|POWDER/.test(upper)) {
    return { category: 'CHEM_COSMETIC', isHighRiskItem: true };
  }
  if (/STEEL|PIPE|VALVE|BEARING|MACHINE|TOOL|HARDWARE|AUTO|BIKE|CAR/.test(upper)) {
    return { category: 'HARDWARE_AUTO', isHighRiskItem: false };
  }
  if (/CLOTH|GARMENT|FABRIC|TEXTILE|BAG|LUGGAGE|SOCKS|CAP/.test(upper)) {
    return { category: 'TEXTILE_BAGS', isHighRiskItem: false };
  }
  return { category: 'GENERAL', isHighRiskItem: false };
}

function resolveCargoTypePriority(types: string[]): string {
  const joined = types.join(' ').toLowerCase();
  if (joined.includes('battery')) return 'battery';
  if (joined.includes('copy')) return 'copy';
  if (joined.includes('custom')) return 'custom';
  if (joined.includes('normal')) return 'normal';
  return 'normal';
}

function normalizePackagingProfile(packs: string[]): string {
  const clean = packs.map((p) => p.toUpperCase().trim()).filter(Boolean);
  if (clean.length === 0) return 'CARTON';
  const unique = Array.from(new Set(clean));
  if (unique.length > 2) return 'MIXED';
  const first = unique[0];
  if (first.includes('WOVEN') || first.includes('BAG')) return 'WOVEN_BAG';
  if (first.includes('PALLET')) return 'PALLET';
  if (first.includes('WOOD') || first.includes('CASE')) return 'WOODEN_CASE';
  if (first.includes('CARTON') || first.includes('BOX') || first.includes('CTN')) return 'CARTON';
  return first.slice(0, 14);
}

function getSeasonalWeatherRisk(month: number, isRail: boolean): { extraDays: number; label: string } {
  if (isRail && (month === 12 || month === 1)) {
    return { extraDays: 1, label: 'Winter North-India rail fog (+1d)' };
  }
  if (month >= 6 && month <= 9) {
    return { extraDays: 1, label: 'Monsoon sea/port swell (+1d)' };
  }
  if (month >= 8 && month <= 10) {
    return { extraDays: 1, label: 'South China Sea typhoon window (+1d)' };
  }
  return { extraDays: 0, label: '' };
}

const INDIA_HOLIDAY_MAP = new Map<string, string>(
  FIXED_HOLIDAYS_AND_FESTIVALS.map((h) => [h.date, h.title])
);

/**
 * Counts Indian public/customs holidays (from calendarData) and China port/factory holidays
 * (Golden Week Oct 1-7, Spring Festival Jan 20-Feb 12) impacting a transit/clearance window.
 */
function countLogisticsHolidayDays(startYmd: string, spanDays: number, includeChinaOrigin = false): {
  holidayDays: number;
  matchedHolidays: string[];
} {
  if (!startYmd || !/^\d{4}-\d{2}-\d{2}$/.test(startYmd) || spanDays <= 0) {
    return { holidayDays: 0, matchedHolidays: [] };
  }
  const matched: string[] = [];
  let count = 0;
  const maxSpan = Math.min(45, spanDays);
  for (let i = 0; i <= maxSpan; i++) {
    const ymd = addFilingBufferDays(startYmd, i);
    if (!ymd || ymd === 'N/A') continue;
    const title = INDIA_HOLIDAY_MAP.get(ymd);
    if (title) {
      count++;
      if (!matched.includes(title)) matched.push(title);
    }
    if (includeChinaOrigin) {
      const mmdd = ymd.slice(5, 10);
      if (mmdd >= '10-01' && mmdd <= '10-07') {
        count++;
        if (!matched.includes('China Golden Week')) matched.push('China Golden Week');
      } else if (mmdd >= '01-22' && mmdd <= '02-08') {
        count++;
        if (!matched.includes('Chinese New Year Window')) matched.push('Chinese New Year Window');
      }
    }
  }
  return { holidayDays: Math.min(4, count), matchedHolidays: matched.slice(0, 3) };
}

function skipHolidayOrSunday(ymd: string): string {
  if (!ymd || !/^\d{4}-\d{2}-\d{2}$/.test(ymd)) return ymd;
  let cur = ymd;
  for (let i = 0; i < 4; i++) {
    const dt = parseReceiptDate(cur);
    if (!dt || isNaN(dt.getTime())) break;
    const isSunday = dt.getUTCDay() === 0;
    const isIndiaHoliday = INDIA_HOLIDAY_MAP.has(cur);
    if (!isSunday && !isIndiaHoliday) break;
    cur = addFilingBufferDays(cur, 1);
  }
  return cur;
}

function computePairwiseDeviationScore(
  pairs: IPairwiseTimestampMetric[]
): number | null {
  const deviations = pairs
    .filter((p) => !p.fromKey.includes('@') && !p.toKey.includes('@') && p.errorMarginDays !== null)
    .map((p) => p.errorMarginDays as number);
  if (deviations.length === 0) return null;
  const meanDev = deviations.reduce((a, b) => a + b, 0) / deviations.length;
  return Math.round(meanDev * 10) / 10;
}

function diffDaysYmd(later?: string, earlier?: string): number | null {
  if (!later || !earlier) return null;
  const d1 = parseReceiptDate(later);
  const d2 = parseReceiptDate(earlier);
  if (!d1 || !d2 || isNaN(d1.getTime()) || isNaN(d2.getTime())) return null;
  return Math.round((d1.getTime() - d2.getTime()) / 86400000);
}

/**
 * Extracts structured numeric risk features from recent TradeNews articles.
 */
export async function buildNewsFeatureContext(daysLookback = 14): Promise<INewsFeatureContext> {
  const cutoff = new Date(Date.now() - daysLookback * 86400000);
  let articles: any[] = await TradeNewsModel.find({
    $or: [{ publishedAt: { $gte: cutoff } }, { createdAt: { $gte: cutoff } }],
  })
    .sort({ publishedAt: -1, createdAt: -1 })
    .limit(15)
    .lean();

  if (articles.length === 0) {
    // Fallback: get latest stored news or trigger one fresh fetch non-fatally
    articles = await TradeNewsModel.find({}).sort({ publishedAt: -1, createdAt: -1 }).limit(10).lean();
    if (articles.length === 0) {
      await fetchAndStoreTradeNews().catch(() => null);
      articles = await TradeNewsModel.find({}).sort({ publishedAt: -1, createdAt: -1 }).limit(10).lean();
    }
  }

  let hasCustomsNews = false;
  let hasCongestionNews = false;
  let hasRedSeaOrLineNews = false;
  let hasWeatherOrRailNews = false;

  const newsSnapshot: INewsSnapshotItem[] = [];
  for (const a of articles) {
    const text = `${a.title || ''} ${a.description || ''} ${a.category || ''}`.toLowerCase();
    if (/custom|icegate|tariff|rms|bis|duty|import/i.test(text)) hasCustomsNews = true;
    if (/congest|backlog|rollover|queue|delay|port|berth|colombo|singapore/i.test(text)) hasCongestionNews = true;
    if (/red sea|blank sailing|cape of good hope|maersk|msc|cosco|cma|carrier|freight/i.test(text)) hasRedSeaOrLineNews = true;
    if (/weather|monsoon|typhoon|rail|concor|rake|strike|disrupt/i.test(text)) hasWeatherOrRailNews = true;

    newsSnapshot.push({
      title: String(a.title || '').slice(0, 180),
      category: String(a.category || 'trade_policy'),
      source: String(a.source || 'Maritime News'),
      publishedAt: a.publishedAt || a.createdAt,
    });
  }

  let score = 0;
  if (articles.length > 0) score += Math.min(20, articles.length * 2);
  if (hasCustomsNews) score += 20;
  if (hasCongestionNews) score += 25;
  if (hasRedSeaOrLineNews) score += 20;
  if (hasWeatherOrRailNews) score += 15;
  const newsRiskScore = Math.min(100, score);

  // Conservative ML risk buffer: 0d normal, +1d moderate, +2d high, +3d severe
  const newsDelayAdjustmentDays =
    newsRiskScore >= 80 ? 3 : newsRiskScore >= 55 ? 2 : newsRiskScore >= 30 ? 1 : 0;

  return {
    newsCount: articles.length,
    hasCustomsNews,
    hasCongestionNews,
    hasRedSeaOrLineNews,
    hasWeatherOrRailNews,
    newsRiskScore,
    newsDelayAdjustmentDays,
    newsSnapshot: newsSnapshot.slice(0, 8),
  };
}

function summarizeValues(vals: number[], fallbackAvg: number): IStageStatsBucket {
  if (!vals || vals.length === 0) {
    return {
      sumDays: 0,
      count: 0,
      avgDays: fallbackAvg,
      minDays: fallbackAvg,
      maxDays: fallbackAvg,
      maeDays: 0,
      stdDays: 0,
    };
  }
  const count = vals.length;
  const sumDays = vals.reduce((a, b) => a + b, 0);
  const avgDays = Math.round((sumDays / count) * 10) / 10;
  const minDays = Math.min(...vals);
  const maxDays = Math.max(...vals);
  const maeDays = Math.round((vals.reduce((a, v) => a + Math.abs(v - avgDays), 0) / count) * 10) / 10;
  const variance = vals.reduce((a, v) => a + Math.pow(v - avgDays, 2), 0) / count;
  const stdDays = Math.round(Math.sqrt(variance) * 10) / 10;
  const dynamicBoundDays = Math.max(4, Math.round(Math.max(stdDays * 2, maeDays * 2.5) * 10) / 10);
  return { sumDays, count, avgDays, minDays, maxDays, maeDays, stdDays, dynamicBoundDays };
}

const FEATURE_CACHE_TTL_MS = 10 * 60 * 1000;
let cachedStatsEntry: { stats: IHistoricalCarrierStats; expiresAt: number; deliveredCount: number } | null = null;

/**
 * Learns historical baseline transit durations & error margins point-by-point with a 10-min TTL
 * feature-store cache and automated retraining trigger when drift or new deliveries are detected.
 */
export async function buildHistoricalCarrierStats(options?: {
  forceRetrain?: boolean;
}): Promise<IHistoricalCarrierStats> {
  const startMs = Date.now();
  let retrainReason = options?.forceRetrain ? 'manual_force_retrain' : 'cold_start';

  if (!options?.forceRetrain && cachedStatsEntry && Date.now() < cachedStatsEntry.expiresAt) {
    const currentDeliveredCount = await Container.countDocuments({
      isDelivered: true,
      loadingDate: { $exists: true, $ne: '' },
    }).catch(() => cachedStatsEntry!.deliveredCount);

    const driftTriggered = Boolean(cachedStatsEntry.stats.driftMonitor?.driftDetected);
    if (!driftTriggered && currentDeliveredCount === cachedStatsEntry.deliveredCount) {
      return {
        ...cachedStatsEntry.stats,
        telemetry: {
          ...(cachedStatsEntry.stats.telemetry || {
            modelVersion: 'v3-time-decay-ensemble',
            trainedAt: new Date().toISOString(),
            trainingDurationMs: 0,
            retrainReason: 'cache_hit',
          }),
          cacheHit: true,
          trainingDurationMs: Date.now() - startMs,
        },
      };
    }
    retrainReason = driftTriggered ? 'drift_detected_auto_retrain' : 'new_delivered_data_detected';
  }
  const [deliveredDocsRaw, activeConfirmedDocsRaw, shipmentDates, labeledSnapshots, whReceiptsRaw]: [any[], any[], any[], any[], any[]] = await Promise.all([
    Container.find({
      isDelivered: true,
      loadingDate: { $exists: true, $ne: '' },
    })
      .select('container isDelivered lastModifiedBy shippingLine warehouse shippedFrom shippedTo vesselName shipmentCount totalQuantity totalWeight totalVolume loadingDate startDate portDate rawEta railOutDate destinationDate boeDate dutyPaidDate oocDate gateOutDate eta deliveryDate remarks')
      .lean(),
    // Also train Ocean (load->port) & Ship-to-Rail (port->rail) learners on active in-transit containers with confirmed/arrived portDate!
    Container.find({
      isDelivered: { $ne: true },
      loadingDate: { $exists: true, $ne: '' },
      portDate: { $exists: true, $nin: ['', 'Pending', 'N/A', '—'] },
    })
      .select('container isDelivered lastModifiedBy shippingLine warehouse shippedFrom shippedTo vesselName shipmentCount totalQuantity totalWeight totalVolume loadingDate startDate portDate rawEta railOutDate destinationDate boeDate dutyPaidDate oocDate gateOutDate eta deliveryDate remarks')
      .lean(),
    Shipment.find({
      date: { $exists: true, $nin: ['', null, '—', 'N/A'] },
      container: { $exists: true, $nin: ['', null] },
    })
      .select('container receipt date loadingDate startDate deliveryDate isDelivered shippingLine warehouse commodity english chinese weight volume quantity type packaging isLabblerGoods goodsItems receiptId salesStatus')
      .lean(),
    EtaTrainingSnapshot.find({
      isDelivered: true,
      etaErrorDays: { $ne: null },
    })
      .sort({ snapshotDate: -1 })
      .limit(400)
      .select('shippingLine warehouse shippedFrom seaPortKey dryPortKey isRailOut railDistanceKm loadingMonth loadingDayOfWeek etaErrorDays snapshotDate')
      .lean(),
    WarehouseReceipt.find({
      $or: [{ loadedItems: { $exists: true, $ne: [] } }, { status: { $in: ['Partially Loaded', 'Fully Loaded', 'Delivered', 'Partially Delivered'] } }],
    })
      .select('receipt warehouse commodity english chinese packaging quantity weight volume items loadedItems isLabblerGoods salesStatus hasMismatch')
      .lean(),
  ]);

  const todayForFilter = getIstDateString();
  const activeOceanEligible = activeConfirmedDocsRaw.filter((doc) => {
    const pYmd = toYmdFlexible(doc.portDate || doc.rawEta);
    const modBy = String(doc.lastModifiedBy || '').toUpperCase();
    const modRole = String((doc as any).lastModifiedByRole || '').toUpperCase();
    const hasVerifiedRemark = Array.isArray((doc as any).remarks)
      ? (doc as any).remarks.some((r: any) => /\[Operator Verified Ground-Truth\]/i.test(String(r?.remarks || '')))
      : false;
    const isOperatorVerified =
      hasVerifiedRemark ||
      modRole.includes('VERIFIED') ||
      modBy.includes('EXCEL') ||
      modBy.includes('USER') ||
      modBy.includes('PORT SAVE') ||
      modBy.includes('CONFIRMED') ||
      modBy.includes('MANUAL') ||
      modBy.includes('ADMIN') ||
      modBy.includes('DEVELOPER') ||
      modBy.includes('OPERATIONS');
    return Boolean(pYmd && (pYmd <= todayForFilter || isOperatorVerified));
  });

  // Sort training containers chronologically so rolling lane congestion has zero future leakage
  const deliveredDocs = [...deliveredDocsRaw, ...activeOceanEligible].sort((a, b) => {
    const la = toYmdFlexible(a.loadingDate || a.startDate) || '2020-01-01';
    const lb = toYmdFlexible(b.loadingDate || b.startDate) || '2020-01-01';
    return la.localeCompare(lb);
  });

  // Earliest & per-shipment receipt dates + full warehouse/shipment cargo metrics mapped by container alias
  const earliestReceiptByContainer = new Map<string, string>();
  const itemTextByContainer = new Map<string, string[]>();
  const whReceiptByKey = new Map<string, any>();
  for (const wr of whReceiptsRaw) {
    const rKey = String(wr.receipt || '').trim().toUpperCase();
    if (rKey) whReceiptByKey.set(rKey, wr);
    const loadedArr = Array.isArray(wr.loadedItems) ? wr.loadedItems : [];
    for (const li of loadedArr) {
      const cName = String(li?.container || '').trim().toUpperCase();
      if (!cName) continue;
      if (li?.name) {
        const list = itemTextByContainer.get(cName) || [];
        if (list.length < 20) list.push(String(li.name));
        itemTextByContainer.set(cName, list);
      }
    }
  }

  const containerMetricsRaw = new Map<
    string,
    {
      entryCount: number;
      itemSet: Set<string>;
      totalWeightKg: number;
      totalVolumeCbm: number;
      types: string[];
      packs: string[];
      hasLabblerGoods: boolean;
    }
  >();
  const receiptToLoadAll: number[] = [];
  const receiptToDelAll: number[] = [];
  const stageRawMap = new Map<string, number[]>();

  const pushStageVal = (stageKey: string, val: number) => {
    const arr = stageRawMap.get(stageKey) || [];
    arr.push(val);
    stageRawMap.set(stageKey, arr);
  };

  for (const s of shipmentDates) {
    const cAlias = String(s.container || '').trim().toUpperCase();
    const wrMatch = s.receipt ? whReceiptByKey.get(String(s.receipt).trim().toUpperCase()) : null;
    const itemDesc = String(
      s.english || s.commodity || s.chinese || wrMatch?.english || wrMatch?.commodity || wrMatch?.chinese || ''
    ).trim();
    if (cAlias) {
      const m = containerMetricsRaw.get(cAlias) || {
        entryCount: 0,
        itemSet: new Set<string>(),
        totalWeightKg: 0,
        totalVolumeCbm: 0,
        types: [],
        packs: [],
        hasLabblerGoods: false,
      };
      m.entryCount += 1;
      if (s.type) m.types.push(String(s.type));
      if (s.packaging || wrMatch?.packaging) m.packs.push(String(s.packaging || wrMatch?.packaging));
      if (s.isLabblerGoods || wrMatch?.isLabblerGoods) m.hasLabblerGoods = true;
      if (itemDesc) {
        m.itemSet.add(itemDesc.toUpperCase().slice(0, 32));
        const list = itemTextByContainer.get(cAlias) || [];
        if (list.length < 20) list.push(itemDesc);
        itemTextByContainer.set(cAlias, list);
      }
      if (Array.isArray(s.goodsItems)) {
        for (const gi of s.goodsItems) {
          if (gi?.name) m.itemSet.add(String(gi.name).toUpperCase().slice(0, 32));
        }
      }
      if (Array.isArray(wrMatch?.items)) {
        for (const wi of wrMatch.items) {
          if (wi?.english || wi?.itemName) {
            m.itemSet.add(String(wi.english || wi.itemName).toUpperCase().slice(0, 32));
          }
        }
      }
      const wNum = parseFloat(String(s.weight || wrMatch?.weight || '').replace(/[^\d.]/g, ''));
      if (Number.isFinite(wNum) && wNum > 0) m.totalWeightKg += wNum;
      const vNum = parseFloat(String(s.volume || wrMatch?.volume || '').replace(/[^\d.]/g, ''));
      if (Number.isFinite(vNum) && vNum > 0) m.totalVolumeCbm += vNum;
      containerMetricsRaw.set(cAlias, m);
    }
    const recYmd = toYmdFlexible(s.date);
    if (!cAlias || !recYmd || recYmd < '2020-01-01') continue;

    const prevEarliest = earliestReceiptByContainer.get(cAlias);
    if (!prevEarliest || recYmd < prevEarliest) {
      earliestReceiptByContainer.set(cAlias, recYmd);
    }

    const loadYmd = toYmdFlexible(s.loadingDate || s.startDate);
    if (loadYmd) {
      const r2l = diffDaysYmd(loadYmd, recYmd);
      if (r2l !== null && r2l >= 0 && r2l <= 90) {
        receiptToLoadAll.push(r2l);
        const carrier = normalizeCarrierName(s.shippingLine);
        const wh = String(s.warehouse || 'UNKNOWN').toUpperCase().trim();
        pushStageVal(`r2l|${carrier}|${wh}`, r2l);
        pushStageVal(`r2l|${wh}`, r2l);
        pushStageVal(`r2l|${carrier}`, r2l);
      }
    }

    const delYmd = toYmdFlexible(s.deliveryDate);
    if (s.isDelivered && delYmd) {
      const r2d = diffDaysYmd(delYmd, recYmd);
      if (r2d !== null && r2d >= 10 && r2d <= 150) {
        receiptToDelAll.push(r2d);
        const carrier = normalizeCarrierName(s.shippingLine);
        const wh = String(s.warehouse || 'UNKNOWN').toUpperCase().trim();
        pushStageVal(`r2d|${carrier}|${wh}`, r2d);
        pushStageVal(`r2d|${wh}`, r2d);
        pushStageVal(`r2d|${carrier}`, r2d);
      }
    }
  }

  const byKey = new Map<string, { sumDays: number; count: number; avgDays: number }>();
  const loadToPortAll: number[] = [];
  const portToDryAll: number[] = [];
  const dryToDelAll: number[] = [];
  const seaClearanceBufferAll: number[] = [];
  const dryClearanceBufferAll: number[] = [];

  const todayIst = getIstDateString();
  const rollingLaneHistory = new Map<string, Array<{ loadYmd: string; days: number }>>();
  const recentLaneOceanMap = new Map<string, number>();

  const r2lRows: IContainerMlFeatures[] = [];
  const r2lTargets: number[] = [];
  const r2lWeights: number[] = [];
  const l2pRows: IContainerMlFeatures[] = [];
  const l2pTargets: number[] = [];
  const l2pWeights: number[] = [];
  const p2rRows: IContainerMlFeatures[] = [];
  const p2rTargets: number[] = [];
  const p2rWeights: number[] = [];
  const p2dRows: IContainerMlFeatures[] = [];
  const p2dTargets: number[] = [];
  const p2dWeights: number[] = [];
  const d2delRows: IContainerMlFeatures[] = [];
  const d2delTargets: number[] = [];
  const d2delWeights: number[] = [];
  const seaBufRows: IContainerMlFeatures[] = [];
  const seaBufTargets: number[] = [];
  const seaBufWeights: number[] = [];
  const dryBufRows: IContainerMlFeatures[] = [];
  const dryBufTargets: number[] = [];
  const dryBufWeights: number[] = [];
  const remPortRows: IContainerMlFeatures[] = [];
  const remPortTargets: number[] = [];
  const remPortWeights: number[] = [];

  for (const d of deliveredDocs) {
    const cAlias = String(d.container || '').trim().toUpperCase();
    const load = toYmdFlexible(d.loadingDate || d.startDate);
    const port = toYmdFlexible(d.portDate || d.rawEta);
    const railOutHist = toYmdFlexible(d.railOutDate) || detectActualRailOutDate(d.remarks, undefined, d.railOutDate) || '';
    const dest = toYmdFlexible(d.destinationDate);
    const boeDtHist = toYmdFlexible(d.boeDate);
    const dutyPaidDtHist = toYmdFlexible(d.dutyPaidDate);
    const oocDtHist = toYmdFlexible(d.oocDate);
    const etaYmd = toYmdFlexible(d.eta);
    const deliv = toYmdFlexible(d.deliveryDate || d.gateOutDate);

    const carrier = normalizeCarrierName(d.shippingLine);
    const wh = String(d.warehouse || 'UNKNOWN').toUpperCase().trim();
    const originPort = normalizeOriginPort(d.shippedFrom, d.warehouse);
    const vesselGroup = normalizeVesselGroup(d.vesselName);
    const isRail = isRailOutDestination(d.shippedTo, d.remarks);
    const railInfo = calculateRailTransitInfo(d.shippedTo, d.remarks);
    const { seaPort, dryPort } = railInfo;
    const earliestRec = earliestReceiptByContainer.get(cAlias);

    const loadDateObj = parseReceiptDate(load);
    const loadingMonth = loadDateObj && !isNaN(loadDateObj.getTime()) ? loadDateObj.getUTCMonth() + 1 : 6;
    const loadingDow = loadDateObj && !isNaN(loadDateObj.getTime()) ? loadDateObj.getUTCDay() : 3;
    const ageDays = load ? diffDaysYmd(todayIst, load) : null;
    const modByUpper = String(d.lastModifiedBy || '').toUpperCase();
    const modRoleUpper = String((d as any).lastModifiedByRole || '').toUpperCase();
    const hasUserAnchorLock = Boolean(
      (d as any).stageTrackingMeta?.userAnchorLocked ||
        modRoleUpper.includes('ANCHOR') ||
        modByUpper.includes('USER ANCHOR') ||
        (Array.isArray(d.remarks) &&
          d.remarks.some((r: any) => /\[User Anchor Priority\]/i.test(String(r?.remarks || ''))))
    );
    const hasVerifiedGroundTruthRemark = Array.isArray(d.remarks)
      ? d.remarks.some((r: any) => /\[Operator Verified Ground-Truth\]/i.test(String(r?.remarks || '')))
      : false;
    const isSupervisorConfirmed =
      hasUserAnchorLock ||
      hasVerifiedGroundTruthRemark ||
      modRoleUpper.includes('VERIFIED') ||
      modByUpper.includes('EXCEL') ||
      modByUpper.includes('USER') ||
      modByUpper.includes('PORT SAVE') ||
      modByUpper.includes('CONFIRMED') ||
      modByUpper.includes('MANUAL') ||
      modByUpper.includes('ADMIN');
    // User Anchor Priority carries top 4.5x ML sample weight so next-time predictions prioritize user-anchored ground truth!
    const anchorMultiplier = hasUserAnchorLock ? 4.5 : isSupervisorConfirmed ? 3.0 : 1.0;
    const recencyWeight = computeRecencyWeight(ageDays, 65) * anchorMultiplier;

    const cr2lVal = earliestRec && load ? diffDaysYmd(load, earliestRec) : null;
    const validR2L = cr2lVal !== null && cr2lVal >= 0 && cr2lVal <= 90 ? cr2lVal : null;
    const rawOceanDays = diffDaysYmd(port, load);
    const validOceanDays = rawOceanDays !== null && rawOceanDays >= 10 && rawOceanDays <= 55 ? rawOceanDays : null;

    // Extract rail_out remark offset if present
    const docRemarks = Array.isArray(d.remarks) ? d.remarks : [];
    let railOutRemarkYmd = '';
    const seenRemarkTags = new Set<string>();
    const remarkCorePoints: Array<{ key: string; date: string }> = [];
    for (const r of docRemarks) {
      const rd = toYmdFlexible(r?.date);
      if (!rd || rd < '2020-01-01') continue;
      const txt = String(r?.remarks || '').toUpperCase();
      const tag = txt.includes('LDB')
        ? 'ldb_track'
        : txt.includes('RAIL')
        ? 'rail_out'
        : txt.includes('DELIVER')
        ? 'remark_delivery'
        : '';
      if (tag === 'rail_out' && !railOutRemarkYmd) railOutRemarkYmd = rd;
      if (!tag || seenRemarkTags.has(tag)) continue;
      seenRemarkTags.add(tag);
      remarkCorePoints.push({ key: tag, date: rd });
    }
    const rawPortToRail = port && railOutRemarkYmd ? diffDaysYmd(railOutRemarkYmd, port) : null;
    const validPortToRail = rawPortToRail !== null && rawPortToRail >= 0 && rawPortToRail <= 15 ? rawPortToRail : null;

    // Leak-free 45-day rolling lane congestion feature from prior containers on same carrier|seaPort or seaPort
    const laneKeyCarrier = `${carrier}|${seaPort}`;
    const laneHist = rollingLaneHistory.get(laneKeyCarrier) || rollingLaneHistory.get(seaPort) || [];
    const recentLaneSamples = load
      ? laneHist.filter((h) => {
          const dDiff = diffDaysYmd(load, h.loadYmd);
          return dDiff !== null && dDiff >= 1 && dDiff <= 45;
        })
      : [];
    const rollingLaneOceanDays =
      recentLaneSamples.length > 0
        ? Math.round((recentLaneSamples.reduce((a, b) => a + b.days, 0) / recentLaneSamples.length) * 10) / 10
        : null;

    const itemSummaryText = (itemTextByContainer.get(cAlias) || []).join(' ');
    const { category: itemCategory } = classifyItemCategory(itemSummaryText);
    const cMetrics = containerMetricsRaw.get(cAlias);
    const cargoType = resolveCargoTypePriority(cMetrics?.types || []);
    const packagingProfile = normalizePackagingProfile(cMetrics?.packs || []);
    const hasLabblerGoods = cMetrics?.hasLabblerGoods ? 1 : 0;
    const entryCount = Math.max(Number(d.shipmentCount || 0) || 0, cMetrics?.entryCount || 0);
    const uniqueItemCount = Math.max(1, cMetrics?.itemSet.size || 0);
    const totalWeightKg =
      cMetrics && cMetrics.totalWeightKg > 0
        ? Math.round(cMetrics.totalWeightKg)
        : Math.round(parseFloat(String(d.totalWeight || '0').replace(/[^\d.]/g, '')) || 0);
    const totalVolumeCbm =
      cMetrics && cMetrics.totalVolumeCbm > 0
        ? Math.round(cMetrics.totalVolumeCbm * 100) / 100
        : Math.round((parseFloat(String(d.totalVolume || '0').replace(/[^\d.]/g, '')) || 0) * 100) / 100;
    const routeLane = `${originPort}->${seaPort}->${isRail ? dryPort : 'SEA_ROAD'}`;
    const { holidayDays: holidayRiskDays } = countLogisticsHolidayDays(
      dest || port || load,
      14,
      Boolean(load && !port)
    );

    const featRow: IContainerMlFeatures = {
      shippingLine: carrier,
      warehouse: wh,
      originPort,
      vesselGroup,
      seaPort,
      dryPort: isRail ? dryPort : 'SEA_PORT_FINAL',
      routeLane,
      itemCategory,
      cargoType,
      packagingProfile,
      isRail: isRail ? 1 : 0,
      hasLabblerGoods,
      railDistanceKm: isRail ? railInfo.distanceKm : 0,
      seaPortDistanceFromDelhiKm: railInfo.seaPortDistanceFromDelhiKm,
      dryPortDistanceFromDelhiKm: isRail ? railInfo.dryPortDistanceFromDelhiKm : 0,
      shipUnloadToRailDays: isRail ? railInfo.shipUnloadToRailDays : 0,
      expectedTrainTransitDays: isRail ? railInfo.railTransitDays : 0,
      loadingMonth,
      loadingDow,
      shipmentCount: entryCount,
      uniqueItemCount,
      totalQuantity: Number(d.totalQuantity || 0) || 0,
      totalWeightKg,
      totalVolumeCbm,
      holidayRiskDays,
      rollingLaneOceanDays,
      receiptToLoadDays: validR2L,
      loadToPortDays: validOceanDays,
      portToRailDays: validPortToRail,
      pairwiseDeviationScore: null,
    };

    if (isRail && validPortToRail !== null && validPortToRail >= 1 && validPortToRail <= 5) {
      const clampedP2R = Math.max(1, Math.min(3, validPortToRail));
      p2rRows.push(featRow);
      p2rTargets.push(clampedP2R);
      p2rWeights.push(recencyWeight);
      pushStageVal(`p2r|${seaPort}|${carrier}`, clampedP2R);
      pushStageVal(`p2r|${seaPort}`, clampedP2R);
    }

    if (validR2L !== null) {
      r2lRows.push(featRow);
      r2lTargets.push(validR2L);
      r2lWeights.push(recencyWeight);
    }

    const oceanDays = rawOceanDays;
    if (oceanDays !== null && oceanDays >= 10 && oceanDays <= 55) {
      loadToPortAll.push(oceanDays);
      l2pRows.push(featRow);
      l2pTargets.push(oceanDays);
      l2pWeights.push(recencyWeight);

      if (load) {
        for (const lk of [laneKeyCarrier, seaPort]) {
          const arr = rollingLaneHistory.get(lk) || [];
          arr.push({ loadYmd: load, days: oceanDays });
          rollingLaneHistory.set(lk, arr);
        }
      }

      const keys = [`${carrier}|${wh}|${seaPort}`, `${carrier}|${seaPort}`, `${carrier}`];
      for (const k of keys) {
        const cur = byKey.get(k) || { sumDays: 0, count: 0, avgDays: oceanDays };
        cur.sumDays += oceanDays;
        cur.count += 1;
        cur.avgDays = Math.round((cur.sumDays / cur.count) * 10) / 10;
        byKey.set(k, cur);
        pushStageVal(`l2p|${k}`, oceanDays);
      }
    }

    const p2dry = diffDaysYmd(dest, port);
    if (p2dry !== null && p2dry >= 0 && p2dry <= 45) {
      portToDryAll.push(p2dry);
      p2dRows.push(featRow);
      p2dTargets.push(p2dry);
      p2dWeights.push(recencyWeight);
      pushStageVal(`p2d|${seaPort}|${dryPort}`, p2dry);
      pushStageVal(`p2d|${seaPort}`, p2dry);
      pushStageVal(`p2d|${carrier}`, p2dry);
    }

    const anchorForDel = dest || port;
    const d2del = diffDaysYmd(deliv, anchorForDel);
    if (d2del !== null && d2del >= 0 && d2del <= 60) {
      dryToDelAll.push(d2del);
      d2delRows.push(featRow);
      d2delTargets.push(d2del);
      d2delWeights.push(recencyWeight);
      pushStageVal(`d2del|${dryPort}`, d2del);
      pushStageVal(`d2del|${carrier}|${seaPort}`, d2del);
      pushStageVal(`d2del|${carrier}`, d2del);
    }

    const portToDeliv = port && deliv ? diffDaysYmd(deliv, port) : null;
    if (portToDeliv !== null && portToDeliv >= 0 && portToDeliv <= 65) {
      remPortRows.push(featRow);
      remPortTargets.push(portToDeliv);
      remPortWeights.push(recencyWeight);
    }

    // Separate route clearance buffer learning: Sea Port final vs Dry Port final
    // Also learns from Supervisor / User Excel Verified ground-truth ETA (`etaYmd`) when container is not yet delivered!
    const effectiveSupervisedTargetEnd = deliv || (isSupervisorConfirmed && etaYmd ? etaYmd : '');
    if (!isRail && port && effectiveSupervisedTargetEnd) {
      const seaBuf = diffDaysYmd(effectiveSupervisedTargetEnd, port);
      if (seaBuf !== null && seaBuf >= 5 && seaBuf <= 45) {
        seaClearanceBufferAll.push(seaBuf);
        seaBufRows.push(featRow);
        seaBufTargets.push(seaBuf);
        seaBufWeights.push(recencyWeight);
        pushStageVal(`buf|sea_port_final|${carrier}`, seaBuf);
        pushStageVal(`buf|sea_port_final|${seaPort}`, seaBuf);
        pushStageVal(`buf|sea_port_final`, seaBuf);
        pushStageVal(`buf|item|${itemCategory}`, seaBuf);
      }
    } else if (isRail && (dest || port) && effectiveSupervisedTargetEnd) {
      const dryAnchor = dest || port;
      const dryBuf = diffDaysYmd(effectiveSupervisedTargetEnd, dryAnchor);
      if (dryBuf !== null && dryBuf >= 3 && dryBuf <= 45) {
        dryClearanceBufferAll.push(dryBuf);
        dryBufRows.push(featRow);
        dryBufTargets.push(dryBuf);
        dryBufWeights.push(recencyWeight);
        pushStageVal(`buf|dry_port_final|${dryPort}`, dryBuf);
        pushStageVal(`buf|dry_port_final|${carrier}`, dryBuf);
        pushStageVal(`buf|dry_port_final`, dryBuf);
        pushStageVal(`buf|item|${itemCategory}`, dryBuf);
      }
    }

    if (validR2L !== null) {
      pushStageVal(`cr2l|${carrier}|${wh}`, validR2L);
      pushStageVal(`cr2l|${wh}`, validR2L);
    }

    // Train ALL directed date permutations & combinations across every available milestone + remarks
    // (warehouse_receipt vs all dates, each date vs all dates, all dates vs each date)
    const corePoints: Array<{ key: string; date: string }> = [
      { key: 'warehouse_receipt', date: earliestRec || '' },
      { key: 'loading', date: load },
      { key: 'sea_port', date: port },
      { key: 'rail_out', date: railOutHist },
      { key: 'dry_port', date: dest },
      { key: 'boe_filed', date: boeDtHist },
      { key: 'duty_paid', date: dutyPaidDtHist },
      { key: 'customs_ooc', date: oocDtHist },
      { key: 'eta', date: etaYmd },
      { key: 'delivery', date: deliv },
      ...remarkCorePoints,
    ].filter((pt) => pt.date && pt.date >= '2020-01-01');

    for (let i = 0; i < corePoints.length; i++) {
      for (let j = 0; j < corePoints.length; j++) {
        if (i === j) continue;
        const a = corePoints[i];
        const b = corePoints[j];
        if (a.key === b.key) continue;
        const pairDays = diffDaysYmd(b.date, a.date);
        if (pairDays !== null && pairDays >= -180 && pairDays <= 180) {
          pushStageVal(`pair|${a.key}->${b.key}`, pairDays);
          pushStageVal(`pair|${a.key}->${b.key}|${carrier}`, pairDays);
        }
      }
    }
  }

  // Compute latest 45-day rolling lane averages for live inference
  for (const [lk, arr] of rollingLaneHistory.entries()) {
    const recent = arr.filter((h) => {
      const age = diffDaysYmd(todayIst, h.loadYmd);
      return age !== null && age >= 0 && age <= 45;
    });
    const pool = recent.length >= 2 ? recent : arr.slice(-6);
    if (pool.length > 0) {
      recentLaneOceanMap.set(
        lk,
        Math.round((pool.reduce((a, b) => a + b.days, 0) / pool.length) * 10) / 10
      );
    }
  }

  const stageByKey = new Map<string, IStageStatsBucket>();
  for (const [k, arr] of stageRawMap.entries()) {
    stageByKey.set(k, summarizeValues(arr, 0));
  }

  const r2lStats = summarizeValues(receiptToLoadAll, 7);
  const l2pStats = summarizeValues(loadToPortAll, 22);
  const p2dStats = summarizeValues(portToDryAll, 8);
  const d2delStats = summarizeValues(dryToDelAll, 7);
  const seaBufStats = summarizeValues(seaClearanceBufferAll, 15);
  const dryBufStats = summarizeValues(dryClearanceBufferAll, 7);
  const r2dStats = summarizeValues(receiptToDelAll, 44);

  // Closed-loop residual learning from delivered EtaTrainingSnapshots (etaErrorDays)
  const resErrRows: IContainerMlFeatures[] = [];
  const resErrTargets: number[] = [];
  const resErrWeights: number[] = [];
  for (const snap of labeledSnapshots) {
    const errVal = Number(snap.etaErrorDays);
    if (!Number.isFinite(errVal)) continue;
    const clampedErr = Math.max(-20, Math.min(20, errVal));
    const snapAge = snap.snapshotDate ? diffDaysYmd(todayIst, String(snap.snapshotDate).slice(0, 10)) : null;
    const snapOrigin = normalizeOriginPort(snap.shippedFrom, snap.warehouse);
    const snapSea = String(snap.seaPortKey || 'MUNDRA');
    const snapDry = snap.isRailOut ? String(snap.dryPortKey || 'DEFAULT_NCR') : 'SEA_PORT_FINAL';
    resErrRows.push({
      shippingLine: normalizeCarrierName(snap.shippingLine),
      warehouse: String(snap.warehouse || 'UNKNOWN').toUpperCase().trim(),
      originPort: snapOrigin,
      vesselGroup: 'GENERIC_VESSEL',
      seaPort: snapSea,
      dryPort: snapDry,
      routeLane: `${snapOrigin}->${snapSea}->${snap.isRailOut ? snapDry : 'SEA_ROAD'}`,
      itemCategory: 'GENERAL',
      cargoType: 'normal',
      packagingProfile: 'CARTON',
      isRail: snap.isRailOut ? 1 : 0,
      hasLabblerGoods: 0,
      railDistanceKm: Number(snap.railDistanceKm || 0),
      loadingMonth: Number(snap.loadingMonth || 6),
      loadingDow: Number(snap.loadingDayOfWeek ?? 3),
      shipmentCount: 0,
      uniqueItemCount: 1,
      totalQuantity: 0,
      totalWeightKg: 0,
      totalVolumeCbm: 0,
      holidayRiskDays: 0,
      rollingLaneOceanDays: null,
      receiptToLoadDays: null,
      loadToPortDays: null,
      portToRailDays: null,
      pairwiseDeviationScore: null,
    });
    resErrTargets.push(clampedErr);
    resErrWeights.push(computeRecencyWeight(snapAge, 45));
  }

  // Train Time-Decay Weighted Gradient Boosted & Multi-Model Ensembles
  // Note: Party receiptDate is intentionally excluded from Ocean & Clearance predictors per domain rule;
  // item type, cargo type (normal/copy/battery/custom), entries/items count, CBM, weight, origin->port->route drive predictions.
  const oceanFeatures: Array<keyof IContainerMlFeatures> = [
    'shippingLine', 'warehouse', 'originPort', 'vesselGroup', 'seaPort', 'dryPort', 'routeLane',
    'isRail', 'seaPortDistanceFromDelhiKm', 'dryPortDistanceFromDelhiKm',
    'loadingMonth', 'loadingDow', 'holidayRiskDays', 'rollingLaneOceanDays',
    'shipmentCount', 'uniqueItemCount', 'totalQuantity', 'totalWeightKg', 'totalVolumeCbm',
  ];
  const clearanceFeatures: Array<keyof IContainerMlFeatures> = [
    'shippingLine', 'originPort', 'seaPort', 'dryPort', 'routeLane', 'itemCategory', 'cargoType', 'packagingProfile',
    'isRail', 'hasLabblerGoods', 'railDistanceKm', 'seaPortDistanceFromDelhiKm', 'dryPortDistanceFromDelhiKm',
    'shipUnloadToRailDays', 'expectedTrainTransitDays', 'loadingMonth', 'loadingDow',
    'shipmentCount', 'uniqueItemCount', 'totalQuantity', 'totalWeightKg', 'totalVolumeCbm',
    'holidayRiskDays', 'loadToPortDays', 'portToRailDays',
  ];

  const gradientModels = {
    receiptToLoad: trainGradientBoostedModel('receiptToLoad', r2lRows, r2lTargets, {
      nEstimators: 45,
      learningRate: 0.07,
      maxDepth: 3,
      sampleWeights: r2lWeights,
      featureKeys: ['shippingLine', 'warehouse', 'originPort', 'seaPort', 'dryPort', 'isRail', 'loadingMonth', 'loadingDow', 'shipmentCount', 'totalQuantity'],
    }),
    loadToPort: trainGradientBoostedModel('loadToPort', l2pRows, l2pTargets, {
      nEstimators: 60,
      learningRate: 0.07,
      maxDepth: 3,
      sampleWeights: l2pWeights,
      featureKeys: oceanFeatures,
    }),
    portToDryPort: trainGradientBoostedModel('portToDryPort', p2dRows, p2dTargets, {
      nEstimators: 50,
      learningRate: 0.07,
      maxDepth: 3,
      sampleWeights: p2dWeights,
      featureKeys: clearanceFeatures,
    }),
    dryPortToDelivery: trainGradientBoostedModel('dryPortToDelivery', d2delRows, d2delTargets, {
      nEstimators: 60,
      learningRate: 0.07,
      maxDepth: 3,
      sampleWeights: d2delWeights,
      featureKeys: clearanceFeatures,
    }),
    seaClearanceBuffer: trainGradientBoostedModel('seaClearanceBuffer', seaBufRows, seaBufTargets, {
      nEstimators: 45,
      learningRate: 0.07,
      maxDepth: 3,
      sampleWeights: seaBufWeights,
      featureKeys: clearanceFeatures,
    }),
    dryClearanceBuffer: trainGradientBoostedModel('dryClearanceBuffer', dryBufRows, dryBufTargets, {
      nEstimators: 60,
      learningRate: 0.07,
      maxDepth: 3,
      sampleWeights: dryBufWeights,
      featureKeys: clearanceFeatures,
    }),
    residualError: trainGradientBoostedModel('residualError', resErrRows, resErrTargets, {
      nEstimators: 40,
      learningRate: 0.06,
      maxDepth: 2,
      sampleWeights: resErrWeights,
    }),
  };

  const ensembleModels = {
    receiptToLoad: trainEnsembleStageModel('receiptToLoad', r2lRows, r2lTargets, {
      nEstimators: 45,
      learningRate: 0.07,
      maxDepth: 3,
      sampleWeights: r2lWeights,
      featureKeys: ['shippingLine', 'warehouse', 'originPort', 'seaPort', 'dryPort', 'isRail', 'loadingMonth', 'loadingDow', 'shipmentCount', 'totalQuantity'],
    }),
    loadToPort: trainEnsembleStageModel('loadToPort', l2pRows, l2pTargets, {
      nEstimators: 55,
      learningRate: 0.07,
      maxDepth: 3,
      sampleWeights: l2pWeights,
      featureKeys: oceanFeatures,
    }),
    portToRail: trainEnsembleStageModel('portToRail', p2rRows, p2rTargets, {
      nEstimators: 35,
      learningRate: 0.07,
      maxDepth: 2,
      sampleWeights: p2rWeights,
      featureKeys: ['shippingLine', 'seaPort', 'dryPort', 'seaPortDistanceFromDelhiKm', 'loadingMonth', 'holidayRiskDays', 'shipmentCount'],
    }),
    portToDryPort: trainEnsembleStageModel('portToDryPort', p2dRows, p2dTargets, {
      nEstimators: 45,
      learningRate: 0.07,
      maxDepth: 3,
      sampleWeights: p2dWeights,
      featureKeys: clearanceFeatures,
    }),
    dryPortToDelivery: trainEnsembleStageModel('dryPortToDelivery', d2delRows, d2delTargets, {
      nEstimators: 55,
      learningRate: 0.07,
      maxDepth: 3,
      sampleWeights: d2delWeights,
      featureKeys: clearanceFeatures,
    }),
    seaClearanceBuffer: trainEnsembleStageModel('seaClearanceBuffer', seaBufRows, seaBufTargets, {
      nEstimators: 40,
      learningRate: 0.07,
      maxDepth: 3,
      sampleWeights: seaBufWeights,
      featureKeys: clearanceFeatures,
    }),
    dryClearanceBuffer: trainEnsembleStageModel('dryClearanceBuffer', dryBufRows, dryBufTargets, {
      nEstimators: 55,
      learningRate: 0.07,
      maxDepth: 3,
      sampleWeights: dryBufWeights,
      featureKeys: clearanceFeatures,
    }),
    remainingFromPort: trainEnsembleStageModel('remainingFromPort', remPortRows, remPortTargets, {
      nEstimators: 55,
      learningRate: 0.07,
      maxDepth: 3,
      sampleWeights: remPortWeights,
      featureKeys: clearanceFeatures,
    }),
  };

  const itemByContainer = new Map<string, string>();
  for (const [alias, list] of itemTextByContainer.entries()) {
    itemByContainer.set(alias, list.join(' '));
  }
  const containerMetricsMap = new Map<
    string,
    { entryCount: number; uniqueItemCount: number; totalWeightKg: number; totalVolumeCbm: number; itemSummary: string }
  >();
  for (const [alias, m] of containerMetricsRaw.entries()) {
    containerMetricsMap.set(alias, {
      entryCount: m.entryCount,
      uniqueItemCount: Math.max(1, m.itemSet.size),
      totalWeightKg: Math.round(m.totalWeightKg),
      totalVolumeCbm: Math.round(m.totalVolumeCbm * 100) / 100,
      itemSummary: (itemTextByContainer.get(alias) || []).join(' '),
    });
  }

  // Model Drift Monitor: compare recent 30d prediction errors against baseline
  const recentErrs: number[] = [];
  const allErrs: number[] = [];
  for (const snap of labeledSnapshots) {
    const errVal = Number(snap.etaErrorDays);
    if (!Number.isFinite(errVal)) continue;
    allErrs.push(errVal);
    const snapAge = snap.snapshotDate ? diffDaysYmd(todayIst, String(snap.snapshotDate).slice(0, 10)) : null;
    if (snapAge !== null && snapAge >= 0 && snapAge <= 30) {
      recentErrs.push(errVal);
    }
  }
  const recent30dMaeDays =
    recentErrs.length > 0
      ? Math.round((recentErrs.reduce((a, v) => a + Math.abs(v), 0) / recentErrs.length) * 100) / 100
      : null;
  const recent30dBiasDays =
    recentErrs.length > 0
      ? Math.round((recentErrs.reduce((a, v) => a + v, 0) / recentErrs.length) * 100) / 100
      : null;
  const baselineMaeDays =
    allErrs.length > 0
      ? Math.round((allErrs.reduce((a, v) => a + Math.abs(v), 0) / allErrs.length) * 100) / 100
      : null;
  const driftDetected = Boolean(
    recentErrs.length >= 5 &&
      ((recent30dBiasDays !== null && Math.abs(recent30dBiasDays) >= 3.0) ||
        (recent30dMaeDays !== null && baselineMaeDays !== null && recent30dMaeDays > baselineMaeDays + 2.5))
  );
  const driftMonitor = {
    labeledCount: allErrs.length,
    recent30dMaeDays,
    recent30dBiasDays,
    baselineMaeDays,
    driftDetected,
    driftReason: driftDetected
      ? `Model drift detected: 30d bias ${recent30dBiasDays}d / MAE ${recent30dMaeDays}d vs baseline ${baselineMaeDays}d`
      : allErrs.length > 0
      ? `Model healthy: 30d MAE ${recent30dMaeDays ?? baselineMaeDays}d (n=${allErrs.length})`
      : 'Awaiting delivered snapshot labels',
  };

  const resultStats: IHistoricalCarrierStats = {
    byKey,
    stageByKey,
    globalAvgReceiptToLoadDays: r2lStats.avgDays,
    globalAvgOceanDays: l2pStats.avgDays,
    globalAvgPortToDryPortDays: p2dStats.avgDays,
    globalAvgDryPortToDeliveryDays: d2delStats.avgDays,
    globalAvgSeaClearanceBufferDays: seaBufStats.avgDays,
    globalAvgDryClearanceBufferDays: dryBufStats.avgDays,
    globalAvgReceiptToDeliveryDays: r2dStats.avgDays,
    globalStageStats: {
      receiptToLoad: r2lStats,
      loadToPort: l2pStats,
      portToDryPort: p2dStats,
      dryPortToDelivery: d2delStats,
      receiptToDelivery: r2dStats,
    },
    globalDeliveredCount: deliveredDocs.length,
    recentLaneOceanMap,
    itemByContainer,
    containerMetricsMap,
    driftMonitor,
    telemetry: {
      modelVersion: 'v3-time-decay-ensemble',
      trainedAt: new Date().toISOString(),
      trainingDurationMs: Date.now() - startMs,
      cacheHit: false,
      retrainReason,
    },
    gradientModels,
    ensembleModels,
  };

  cachedStatsEntry = {
    stats: resultStats,
    expiresAt: Date.now() + FEATURE_CACHE_TTL_MS,
    deliveredCount: deliveredDocs.length,
  };

  return resultStats;
}

/**
 * Predictive ETA Model + Point-by-Point Stage Trainer & ML Error Auditor:
 * 1) Learns every stage duration from Receipt Date -> Loading -> Sea Port -> Rail-Out -> Dry Port -> Clearance ETA -> Delivery
 * 2) Applies Indian Railway distance speed rule (ceil(distanceKm / 250 km/day)) + 10d ICD / 15d SeaPort clearance
 * 3) Adjusts for live Trade News disruption risk
 * 4) Audits DB dates/routes for errors & returns recommended Agent method + corrected dates when ML finds any error
 */
export function predictProperEta(
  containerDoc: any,
  histStats: IHistoricalCarrierStats,
  newsCtx: INewsFeatureContext,
  options?: {
    earliestReceiptDate?: string;
    ldbStatusType?: 'RAIL_OUT' | 'SEA_PORT' | 'PENDING' | 'NOT_FOUND';
    ldbOrgName?: string;
    portalVerifiedPortDate?: boolean;
  }
): IEtaModelPrediction {
  const remarks = Array.isArray(containerDoc.remarks) ? containerDoc.remarks : [];
  const shippedTo = String(containerDoc.shippedTo || containerDoc.destination || '');
  const ldbData = options?.ldbStatusType ? { statusType: options.ldbStatusType, orgName: options.ldbOrgName } : undefined;
  const isRail = isRailOutDestination(shippedTo, remarks, ldbData);
  const railInfo = calculateRailTransitInfo(shippedTo, remarks, ldbData);
  const clearanceDays = isRail ? DRY_PORT_CLEARANCE_FORMULA_DAYS : SEA_PORT_CLEARANCE_FORMULA_DAYS;
  const railTransitDays = isRail ? railInfo.railTransitDays : 0;

  const carrier = normalizeCarrierName(containerDoc.shippingLine);
  const wh = String(containerDoc.warehouse || 'UNKNOWN').toUpperCase().trim();
  const specificStats =
    histStats.byKey.get(`${carrier}|${wh}|${railInfo.seaPort}`) ||
    histStats.byKey.get(`${carrier}|${railInfo.seaPort}`) ||
    histStats.byKey.get(carrier);

  const earliestReceiptYmd = toYmdFlexible(options?.earliestReceiptDate || containerDoc.earliestReceiptDate);
  const rawLoadDate = toYmdFlexible(containerDoc.loadingDate) || toYmdFlexible(containerDoc.startDate);
  const fallbackCreatedYmd = toYmdFlexible(containerDoc.allottedActualAt || containerDoc.createdAt);
  const loadDate = rawLoadDate || (fallbackCreatedYmd ? addFilingBufferDays(fallbackCreatedYmd, -2) : '');
  const rawDbPortDate =
    toYmdFlexible(containerDoc.portDate) || toYmdFlexible(containerDoc.rawEta);
  const rawStoredDestDate = toYmdFlexible(containerDoc.destinationDate);
  const todayForInit = getIstDateString();
  const isFuturePortalPort = Boolean(rawDbPortDate && rawDbPortDate > todayForInit && options?.portalVerifiedPortDate);
  const reconstructedMilestones = isFuturePortalPort
    ? {
        actualSeaPortDate: '',
        actualSeaPortTerminal: '',
        actualRailOutDate: '',
        actualRailOutLocation: '',
        actualDryPortDate: '',
        actualDryPortTerminal: '',
        hasOperatorVerifiedPortLock: true,
      }
    : reconstructActualVoyageMilestones({
        loadingDate: loadDate,
        shippedTo,
        remarks,
        ldbData: ldbData ? { found: ldbData.statusType === 'RAIL_OUT' || ldbData.statusType === 'SEA_PORT', ...ldbData } : undefined,
        existingPortDate: rawDbPortDate,
        existingRailOutDate: toYmdFlexible(containerDoc.railOutDate),
        existingDestDate: rawStoredDestDate,
      });
  const confirmedPortDate =
    reconstructedMilestones.actualSeaPortDate || rawDbPortDate;
  const storedDestDate =
    reconstructedMilestones.actualDryPortDate ||
    (rawStoredDestDate && (!confirmedPortDate || rawStoredDestDate >= confirmedPortDate) ? rawStoredDestDate : '');
  const storedEta = toYmdFlexible(containerDoc.eta);
  const deliveryYmd = toYmdFlexible(containerDoc.deliveryDate);

  const loadDateObj = parseReceiptDate(loadDate);
  const loadingMonth = loadDateObj && !isNaN(loadDateObj.getTime()) ? loadDateObj.getUTCMonth() + 1 : 6;
  const loadingDow = loadDateObj && !isNaN(loadDateObj.getTime()) ? loadDateObj.getUTCDay() : 3;
  const actualR2L = earliestReceiptYmd && loadDate ? diffDaysYmd(loadDate, earliestReceiptYmd) : null;
  const actualOceanRaw = loadDate && confirmedPortDate ? diffDaysYmd(confirmedPortDate, loadDate) : null;

  const pairwiseIntervals = computeDynamicTimestampPermutations(containerDoc, histStats, earliestReceiptYmd);
  const pairwiseDeviationScore = computePairwiseDeviationScore(pairwiseIntervals);

  const rawDetectedRailOut =
    reconstructedMilestones.actualRailOutDate ||
    detectActualRailOutDate(remarks, ldbData, containerDoc.railOutDate);
  const railOutRemarkYmd =
    rawDetectedRailOut && (!confirmedPortDate || rawDetectedRailOut >= confirmedPortDate)
      ? rawDetectedRailOut
      : '';
  const actualPortToRail = confirmedPortDate && railOutRemarkYmd ? diffDaysYmd(railOutRemarkYmd, confirmedPortDate) : null;
  const rollingLaneOceanDays =
    histStats.recentLaneOceanMap?.get(`${carrier}|${railInfo.seaPort}`) ??
    histStats.recentLaneOceanMap?.get(railInfo.seaPort) ??
    null;

  const cAliasPred = String(containerDoc.container || '').trim().toUpperCase();
  const cMetricsPred = histStats.containerMetricsMap?.get(cAliasPred);
  const itemTextForPred =
    String(containerDoc.commodity || containerDoc.english || '') ||
    cMetricsPred?.itemSummary ||
    histStats.itemByContainer?.get(cAliasPred) ||
    remarks.map((r: any) => String(r?.remarks || '')).join(' ');
  const { category: itemCategory, isHighRiskItem } = classifyItemCategory(itemTextForPred);
  const originPortPred = normalizeOriginPort(containerDoc.shippedFrom, containerDoc.warehouse);
  const routeLanePred = `${originPortPred}->${railInfo.seaPort}->${isRail ? railInfo.dryPort : 'SEA_ROAD'}`;
  const cargoTypePred = containerDoc.type ? resolveCargoTypePriority([String(containerDoc.type)]) : 'normal';
  const packagingPred = normalizePackagingProfile(
    containerDoc.packaging ? [String(containerDoc.packaging)] : []
  );
  const entryCountPred = Math.max(Number(containerDoc.shipmentCount || 0) || 0, cMetricsPred?.entryCount || 0);
  const uniqueItemCountPred = Math.max(1, cMetricsPred?.uniqueItemCount || 1);
  const totalWeightKgPred =
    cMetricsPred && cMetricsPred.totalWeightKg > 0
      ? cMetricsPred.totalWeightKg
      : Math.round(parseFloat(String(containerDoc.totalWeight || '0').replace(/[^\d.]/g, '')) || 0);
  const totalVolumeCbmPred =
    cMetricsPred && cMetricsPred.totalVolumeCbm > 0
      ? cMetricsPred.totalVolumeCbm
      : Math.round((parseFloat(String(containerDoc.totalVolume || '0').replace(/[^\d.]/g, '')) || 0) * 100) / 100;

  const currentMonthIst = Number(getIstDateString().slice(5, 7)) || loadingMonth;
  const seasonalWeather = getSeasonalWeatherRisk(currentMonthIst, isRail);
  const holidayAnchor = storedDestDate || confirmedPortDate || loadDate || getIstDateString();
  const { holidayDays: holidayRiskDays, matchedHolidays } = countLogisticsHolidayDays(
    holidayAnchor,
    clearanceDays,
    Boolean(loadDate && !confirmedPortDate)
  );

  const containerFeatureRow: IContainerMlFeatures = {
    shippingLine: carrier,
    warehouse: wh,
    originPort: originPortPred,
    vesselGroup: normalizeVesselGroup(containerDoc.vesselName),
    seaPort: railInfo.seaPort,
    dryPort: isRail ? railInfo.dryPort : 'SEA_PORT_FINAL',
    routeLane: routeLanePred,
    itemCategory,
    cargoType: cargoTypePred,
    packagingProfile: packagingPred,
    isRail: isRail ? 1 : 0,
    hasLabblerGoods: containerDoc.isLabblerGoods ? 1 : 0,
    railDistanceKm: isRail ? railInfo.distanceKm : 0,
    seaPortDistanceFromDelhiKm: railInfo.seaPortDistanceFromDelhiKm,
    dryPortDistanceFromDelhiKm: isRail ? railInfo.dryPortDistanceFromDelhiKm : 0,
    shipUnloadToRailDays: isRail ? railInfo.shipUnloadToRailDays : 0,
    expectedTrainTransitDays: isRail ? railInfo.railTransitDays : 0,
    loadingMonth,
    loadingDow,
    shipmentCount: entryCountPred,
    uniqueItemCount: uniqueItemCountPred,
    totalQuantity: Number(containerDoc.totalQuantity || 0) || 0,
    totalWeightKg: totalWeightKgPred,
    totalVolumeCbm: totalVolumeCbmPred,
    holidayRiskDays,
    rollingLaneOceanDays,
    receiptToLoadDays: actualR2L !== null && actualR2L >= 0 && actualR2L <= 90 ? actualR2L : null,
    loadToPortDays: actualOceanRaw !== null && actualOceanRaw >= 10 && actualOceanRaw <= 55 ? actualOceanRaw : null,
    portToRailDays: actualPortToRail !== null && actualPortToRail >= 0 && actualPortToRail <= 15 ? actualPortToRail : null,
    pairwiseDeviationScore,
  };

  const sampleCount = specificStats?.count || 0;
  const priorWeight = 3;
  const bayesianOceanDays =
    sampleCount > 0 && specificStats
      ? Math.round(
          ((specificStats.sumDays + priorWeight * histStats.globalAvgOceanDays) /
            (sampleCount + priorWeight)) *
            10
        ) / 10
      : histStats.globalAvgOceanDays;

  const gbModels = histStats.gradientModels;
  const ensModels = histStats.ensembleModels;
  const ensOceanPred = predictEnsembleDays(ensModels?.loadToPort, containerFeatureRow);
  const gbOceanPred = ensOceanPred?.predictedDays ?? predictGradientBoostedDays(gbModels?.loadToPort, containerFeatureRow);
  const oceanTransitDaysUsed =
    gbOceanPred !== null
      ? Math.round(
          Math.max(10, Math.min(55, gbOceanPred * 0.8 + bayesianOceanDays * 0.2)) * 10
        ) / 10
      : bayesianOceanDays;

  const r2lBucket =
    histStats.stageByKey.get(`r2l|${carrier}|${wh}`) ||
    histStats.stageByKey.get(`r2l|${wh}`) ||
    histStats.stageByKey.get(`r2l|${carrier}`) ||
    histStats.globalStageStats.receiptToLoad;
  const l2pBucket =
    histStats.stageByKey.get(`l2p|${carrier}|${wh}|${railInfo.seaPort}`) ||
    histStats.stageByKey.get(`l2p|${carrier}|${railInfo.seaPort}`) ||
    histStats.stageByKey.get(`l2p|${carrier}`) ||
    histStats.globalStageStats.loadToPort;
  const p2dBucket =
    histStats.stageByKey.get(`p2d|${railInfo.seaPort}|${railInfo.dryPort}`) ||
    histStats.stageByKey.get(`p2d|${railInfo.seaPort}`) ||
    histStats.globalStageStats.portToDryPort;
  const d2delBucket =
    histStats.stageByKey.get(`d2del|${railInfo.dryPort}`) ||
    histStats.stageByKey.get(`d2del|${carrier}|${railInfo.seaPort}`) ||
    histStats.globalStageStats.dryPortToDelivery;

  const modelFactors: string[] = [];
  if (ensOceanPred && ensModels?.loadToPort) {
    modelFactors.push(
      `Time-Decay Ensemble Ocean: ${ensOceanPred.predictedDays}d [P10–P90: ${ensOceanPred.p10Days}–${ensOceanPred.p90Days}d] (CV MAE ±${ensModels.loadToPort.ensembleCvMaeDays}d, n=${ensModels.loadToPort.sampleCount})`
    );
  } else if (gbOceanPred !== null && gbModels?.loadToPort) {
    const l2pMae = gbModels.loadToPort.cvMaeDays ?? gbModels.loadToPort.trainMaeDays;
    modelFactors.push(
      `Gradient Boosting (Huber GBDT) Ocean: ${gbOceanPred}d (CV/Train MAE ±${l2pMae}d, n=${gbModels.loadToPort.sampleCount})`
    );
  }
  if (rollingLaneOceanDays !== null) {
    modelFactors.push(`45d Rolling Lane Avg (${carrier}|${railInfo.seaPort}): ${rollingLaneOceanDays}d`);
  }
  const mlOceanDaysRounded = Math.round(oceanTransitDaysUsed + (newsCtx.newsDelayAdjustmentDays >= 2 ? 1 : 0));
  const mlPredictedPortDate = /^\d{4}-\d{2}-\d{2}$/.test(loadDate)
    ? addFilingBufferDays(loadDate, mlOceanDaysRounded)
    : confirmedPortDate || 'Pending';

  let estimatedPortDate = confirmedPortDate;
  if (!estimatedPortDate && /^\d{4}-\d{2}-\d{2}$/.test(loadDate)) {
    estimatedPortDate = mlPredictedPortDate;
    modelFactors.push(`ML Estimated Sea Port Date from Load (${loadDate}) + ${oceanTransitDaysUsed}d GBDT ocean`);
  } else if (estimatedPortDate) {
    modelFactors.push(`Carrier/DB Port Date ${estimatedPortDate} vs GBDT Port Est ${mlPredictedPortDate}`);
  }

  // Predict 1-3d Ship Unload -> Train Rake Load window via ML portToRail ensemble
  const ensPortToRail = isRail ? predictEnsembleDays(ensModels?.portToRail, containerFeatureRow) : null;
  const learnedShipUnloadToRailDays = isRail
    ? Math.max(
        1,
        Math.min(
          3,
          Math.round(
            ensPortToRail?.predictedDays ??
              histStats.stageByKey.get(`p2r|${railInfo.seaPort}|${carrier}`)?.avgDays ??
              railInfo.shipUnloadToRailDays
          )
        )
      )
    : 0;
  if (isRail) {
    modelFactors.push(
      `Port-to-Rail Ship Unload & Train Load: ${learnedShipUnloadToRailDays}d [1–3d] + Indian Freight Train ${railInfo.distanceKm}km @ ${railInfo.avgTrainSpeedKmh}km/h (${railTransitDays}d) | Delhi Dist: Sea=${railInfo.seaPortDistanceFromDelhiKm}km -> Dry=${railInfo.dryPortDistanceFromDelhiKm}km`
    );
  }

  let baseDestDate = 'Pending';
  let baseEta = 'Pending';
  if (estimatedPortDate) {
    const calc = calculateContainerEtaDates(
      estimatedPortDate,
      isRail,
      undefined,
      shippedTo,
      remarks,
      ldbData,
      undefined,
      learnedShipUnloadToRailDays
    );
    baseDestDate = calc.destinationDate;
    baseEta = calc.eta;
  }

  const todayStr = getIstDateString();
  const isAtOrNearPort = Boolean(confirmedPortDate && confirmedPortDate <= addFilingBufferDays(todayStr, 3));
  const baseNewsAdj = isAtOrNearPort
    ? (newsCtx.hasCustomsNews || newsCtx.hasCongestionNews || newsCtx.hasWeatherOrRailNews
        ? Math.min(2, newsCtx.newsDelayAdjustmentDays)
        : 0)
    : newsCtx.newsDelayAdjustmentDays;
  const effectiveNewsAdj = Math.min(3, baseNewsAdj + (newsCtx.hasWeatherOrRailNews ? 0 : seasonalWeather.extraDays));

  // Learned ML clearance/delivery buffer days after Sea Port (!isRail) or Dry Port (isRail):
  // Uses Gradient Boosting (Huber GBDT) blended with Bayesian carrier/port prior (15d Sea / 10d Dry) + news risk
  const seaBufBucket =
    histStats.stageByKey.get(`buf|sea_port_final|${carrier}`) ||
    histStats.stageByKey.get(`buf|sea_port_final`);
  const dryBufBucket =
    histStats.stageByKey.get(`buf|dry_port_final|${railInfo.dryPort}`) ||
    histStats.stageByKey.get(`buf|dry_port_final|${carrier}`) ||
    histStats.stageByKey.get(`buf|dry_port_final`);
  const rawRouteBucket = isRail ? dryBufBucket : seaBufBucket;
  const priorBufferDays = clearanceDays; // MY ETA buffer: 15d Sea Port final, 10d Dry Port final
  const bayesianBaseBuffer =
    rawRouteBucket && rawRouteBucket.count > 0
      ? (rawRouteBucket.sumDays + 3 * priorBufferDays) / (rawRouteBucket.count + 3)
      : isRail
      ? histStats.globalAvgDryClearanceBufferDays
      : histStats.globalAvgSeaClearanceBufferDays;

  const activeEnsBufModel = isRail ? ensModels?.dryClearanceBuffer : ensModels?.seaClearanceBuffer;
  const ensBufferPred = predictEnsembleDays(activeEnsBufModel, containerFeatureRow);
  const activeBufModel = isRail ? gbModels?.dryClearanceBuffer : gbModels?.seaClearanceBuffer;
  const gbBufferPred = ensBufferPred?.predictedDays ?? predictGradientBoostedDays(activeBufModel, containerFeatureRow);

  // Closed-loop residual bias correction from past delivered snapshot errors (etaErrorDays)
  const rawResPred = predictGradientBoostedDays(gbModels?.residualError, containerFeatureRow);
  const residualCorrectionAppliedDays =
    rawResPred !== null ? Math.max(-4, Math.min(4, Math.round(rawResPred * 0.72 * 10) / 10)) : 0;

  const mlLearnedBaseBuffer = Math.round(
    (gbBufferPred !== null ? gbBufferPred * 0.8 + bayesianBaseBuffer * 0.2 : bayesianBaseBuffer) +
      residualCorrectionAppliedDays
  );
  if (ensBufferPred && activeEnsBufModel) {
    modelFactors.push(
      `Time-Decay Ensemble Buffer (${isRail ? 'ICD' : 'Sea'}): ${ensBufferPred.predictedDays}d [P10–P90: ${ensBufferPred.p10Days}–${ensBufferPred.p90Days}d] (CV MAE ±${activeEnsBufModel.ensembleCvMaeDays}d)`
    );
  } else if (gbBufferPred !== null && activeBufModel) {
    const bufMae = activeBufModel.cvMaeDays ?? activeBufModel.trainMaeDays;
    modelFactors.push(
      `Gradient Boosting Buffer (${isRail ? 'ICD' : 'Sea'}): ${gbBufferPred}d (MAE ±${bufMae}d, n=${activeBufModel.sampleCount})`
    );
  }
  if (residualCorrectionAppliedDays !== 0) {
    modelFactors.push(
      `Closed-Loop Snapshot Residual Correction: ${residualCorrectionAppliedDays > 0 ? `+${residualCorrectionAppliedDays}` : residualCorrectionAppliedDays}d`
    );
  }
  const mlEstimatedBufferDays = Math.max(
    isRail ? 5 : 12,
    Math.min(isRail ? 9 : 25, mlLearnedBaseBuffer + effectiveNewsAdj)
  );
  const mlBufferRangeMinDays = ensBufferPred
    ? Math.max(isRail ? 5 : 10, Math.min(isRail ? 8 : 25, Math.round(ensBufferPred.p10Days + effectiveNewsAdj)))
    : Math.max(isRail ? 5 : 10, mlEstimatedBufferDays - (isRail ? 1 : 2));
  const mlBufferRangeMaxDays = ensBufferPred
    ? Math.max(isRail ? DRY_PORT_CLEARANCE_FORMULA_DAYS : SEA_PORT_CLEARANCE_FORMULA_DAYS, Math.min(isRail ? 10 : 30, Math.round(ensBufferPred.p90Days + effectiveNewsAdj)))
    : Math.min(isRail ? 9 : 28, Math.max(isRail ? DRY_PORT_CLEARANCE_FORMULA_DAYS : SEA_PORT_CLEARANCE_FORMULA_DAYS, mlEstimatedBufferDays + (isRail ? 1 : 3)));

  // Risk-Priced All-Events Customer Stability Buffer (Dry Port + 7d floor / Sea Port + 15d floor + ML risk/holiday calibration)
  const entryComplexityExtra = entryCountPred >= 12 || uniqueItemCountPred >= 6 ? 1 : 0;
  const cargoTypeExtra = cargoTypePred === 'battery' || cargoTypePred === 'copy' || isHighRiskItem ? 1 : 0;
  const quantileSpreadExtra = Math.max(0, Math.round((mlBufferRangeMaxDays - mlEstimatedBufferDays) * 0.5));
  const mlCustomerBufferDays = isRail
    ? Math.max(
        DRY_PORT_CLEARANCE_FORMULA_DAYS,
        Math.min(
          9,
          Math.max(DRY_PORT_CLEARANCE_FORMULA_DAYS, mlEstimatedBufferDays) +
            (entryComplexityExtra + cargoTypeExtra >= 2 || holidayRiskDays >= 2 ? 1 : 0)
        )
      )
    : Math.max(
        SEA_PORT_CLEARANCE_FORMULA_DAYS,
        Math.min(
          24,
          Math.max(SEA_PORT_CLEARANCE_FORMULA_DAYS, mlEstimatedBufferDays) +
            quantileSpreadExtra +
            (entryComplexityExtra || cargoTypeExtra || holidayRiskDays > 0 ? 1 : 0)
        )
      );

  // Explicit Internal Precision ML ETA (P50) vs Customer-Facing ML-Calibrated ETA (Sunday/Holiday + Cargo/Port risk safe)
  // IMPORTANT: For Rail -> Dry Port routes, clearance buffer anchors on Dry Port Arrival Date (NOT Sea Port Rail-Out Date)!
  const effectiveAnchorPort = estimatedPortDate || (mlPredictedPortDate !== 'Pending' ? mlPredictedPortDate : '');
  const anchorDryForFormula = storedDestDate || (baseDestDate !== 'Pending' ? baseDestDate : '');
  const postRailOutAnchor = isRail
    ? (anchorDryForFormula || (mlPredictedPortDate !== 'Pending' ? calculateContainerEtaDates(mlPredictedPortDate, isRail, undefined, shippedTo, remarks, ldbData, railOutRemarkYmd || undefined).destinationDate : ''))
    : '';
  const mlPostRailResult =
    isRail && postRailOutAnchor && postRailOutAnchor !== 'Pending'
      ? computeMlPostRailOutBufferEta({
          anchorDate: postRailOutAnchor,
          learnedBaseDays: Math.max(DRY_PORT_CLEARANCE_FORMULA_DAYS, mlEstimatedBufferDays),
          newsDelayDays: effectiveNewsAdj,
          entryCount: entryCountPred,
          uniqueItemCount: uniqueItemCountPred,
          isHighRiskCargo: isHighRiskItem || cargoTypePred === 'battery' || cargoTypePred === 'copy',
        })
      : null;
  if (mlPostRailResult) {
    modelFactors.push(
      `Post-Rail-Out 4–7d Holiday ML Buffer (anchor ${postRailOutAnchor}): +${mlPostRailResult.bufferDays}d (${mlPostRailResult.reason}) -> ${mlPostRailResult.eta}`
    );
  }
  const myEta = isRail
    ? (anchorDryForFormula
        ? addFilingBufferDays(anchorDryForFormula, DRY_PORT_CLEARANCE_FORMULA_DAYS)
        : baseEta)
    : (effectiveAnchorPort ? addFilingBufferDays(effectiveAnchorPort, SEA_PORT_CLEARANCE_FORMULA_DAYS) : baseEta);
  const mlEtaFromAnchor = isRail
    ? (anchorDryForFormula
        ? addFilingBufferDays(anchorDryForFormula, mlEstimatedBufferDays)
        : baseEta)
    : (effectiveAnchorPort ? addFilingBufferDays(effectiveAnchorPort, mlEstimatedBufferDays) : 'Pending');

  const mlPredDestFromOcean =
    mlPredictedPortDate && mlPredictedPortDate !== 'Pending'
      ? calculateContainerEtaDates(mlPredictedPortDate, isRail, undefined, shippedTo, remarks, ldbData, railOutRemarkYmd || undefined).destinationDate
      : baseDestDate;
  let modelPredictedEta =
    mlEtaFromAnchor !== 'Pending'
      ? mlEtaFromAnchor
      : mlPredictedPortDate && mlPredictedPortDate !== 'Pending'
      ? addFilingBufferDays(isRail ? mlPredDestFromOcean : mlPredictedPortDate, mlEstimatedBufferDays)
      : 'Pending';

  // Live 5-Stage Customs Clearance Timestamp Refinement (BOE Filed -> Duty Paid -> OOC Granted):
  // Once a container hits later customs clearance stages, tighten ML ETA using learned pairwise post-stage days!
  const liveBoeYmd = toYmdFlexible(containerDoc.boeDate);
  const liveDutyPaidYmd = toYmdFlexible(containerDoc.dutyPaidDate);
  const liveOocYmd = toYmdFlexible(containerDoc.oocDate);
  const validLiveOoc = liveOocYmd && liveOocYmd <= todayStr ? liveOocYmd : '';
  const validLiveDutyPaid = liveDutyPaidYmd && liveDutyPaidYmd <= todayStr ? liveDutyPaidYmd : '';
  const validLiveBoe = liveBoeYmd && liveBoeYmd <= todayStr ? liveBoeYmd : '';

  let stageRefinedCustomerEta = '';
  if (!deliveryYmd && validLiveOoc) {
    const oocBucket =
      histStats.stageByKey.get(`pair|customs_ooc->delivery|${carrier}`) ||
      histStats.stageByKey.get('pair|customs_ooc->delivery');
    const oocRemDays = Math.max(1, Math.min(3, Math.round(oocBucket?.avgDays ?? 1)));
    modelPredictedEta = skipHolidayOrSunday(addFilingBufferDays(validLiveOoc, oocRemDays));
    stageRefinedCustomerEta = skipHolidayOrSunday(addFilingBufferDays(validLiveOoc, Math.min(4, oocRemDays + 1)));
    modelFactors.push(`Stage 5 Customs OOC Timestamp (${validLiveOoc}): +${oocRemDays}d learned OOC->Delivery -> ${modelPredictedEta}`);
  } else if (!deliveryYmd && validLiveDutyPaid) {
    const dpBucket =
      histStats.stageByKey.get(`pair|duty_paid->delivery|${carrier}`) ||
      histStats.stageByKey.get('pair|duty_paid->delivery');
    const dpRemDays = Math.max(1, Math.min(5, Math.round(dpBucket?.avgDays ?? 2)));
    modelPredictedEta = skipHolidayOrSunday(addFilingBufferDays(validLiveDutyPaid, dpRemDays));
    stageRefinedCustomerEta = skipHolidayOrSunday(addFilingBufferDays(validLiveDutyPaid, Math.min(6, dpRemDays + 1)));
    modelFactors.push(`Stage 4 Duty Paid Timestamp (${validLiveDutyPaid}): +${dpRemDays}d learned DutyPaid->Delivery -> ${modelPredictedEta}`);
  } else if (!deliveryYmd && validLiveBoe) {
    const boeBucket =
      histStats.stageByKey.get(`pair|boe_filed->delivery|${carrier}`) ||
      histStats.stageByKey.get('pair|boe_filed->delivery');
    const boeRemDays = Math.max(2, Math.min(7, Math.round(boeBucket?.avgDays ?? 4)));
    const boeEtaCandidate = skipHolidayOrSunday(addFilingBufferDays(validLiveBoe, boeRemDays));
    if (modelPredictedEta === 'Pending' || boeEtaCandidate >= todayStr) {
      modelPredictedEta = boeEtaCandidate;
      stageRefinedCustomerEta = skipHolidayOrSunday(addFilingBufferDays(validLiveBoe, Math.min(7, boeRemDays + 1)));
      modelFactors.push(`Stage 3b BOE Filed Timestamp (${validLiveBoe}): +${boeRemDays}d learned BOE->Delivery -> ${modelPredictedEta}`);
    }
  }

  const internalEta = modelPredictedEta;
  const rawCustomerAnchor = isRail ? (anchorDryForFormula || mlPredDestFromOcean) : (effectiveAnchorPort || mlPredictedPortDate);
  const customerStableEta = stageRefinedCustomerEta
    ? stageRefinedCustomerEta
    : isRail && rawCustomerAnchor && rawCustomerAnchor !== 'Pending'
    ? skipHolidayOrSunday(
        addFilingBufferDays(
          rawCustomerAnchor,
          Math.max(DRY_PORT_CLEARANCE_FORMULA_DAYS, Math.min(9, mlCustomerBufferDays))
        )
      )
    : rawCustomerAnchor && rawCustomerAnchor !== 'Pending'
    ? skipHolidayOrSunday(addFilingBufferDays(rawCustomerAnchor, mlCustomerBufferDays))
    : modelPredictedEta;

  // Point-by-Point Next-Step Timestamps & Durations
  const step1ReceiptToLoadDays =
    earliestReceiptYmd && loadDate ? diffDaysYmd(loadDate, earliestReceiptYmd) : Math.round(r2lBucket.avgDays);
  const step2LoadToPortDays =
    loadDate && (confirmedPortDate || mlPredictedPortDate !== 'Pending')
      ? (diffDaysYmd(confirmedPortDate || mlPredictedPortDate, loadDate) ?? mlOceanDaysRounded)
      : mlOceanDaysRounded;
  const step3PortToRailDays = isRail ? learnedShipUnloadToRailDays : 0;
  const step4RailToDryPortDays = isRail ? railTransitDays : 0;
  const step5DryPortToEtaDays = clearanceDays;
  const step6EtaToDeliveryDays = Math.max(0, Math.round(d2delBucket.avgDays - clearanceDays));

  const effectivePortForSteps = confirmedPortDate || (mlPredictedPortDate !== 'Pending' ? mlPredictedPortDate : '');
  const predictedRailOutDate =
    isRail && effectivePortForSteps ? addFilingBufferDays(effectivePortForSteps, step3PortToRailDays) : '';
  const effectiveDestForSteps =
    storedDestDate ||
    (baseDestDate !== 'Pending' ? baseDestDate : '') ||
    (mlPredictedPortDate !== 'Pending'
      ? calculateContainerEtaDates(mlPredictedPortDate, isRail, undefined, shippedTo, remarks, ldbData).destinationDate
      : '');
  const effectiveEtaForSteps = storedEta || (modelPredictedEta !== 'Pending' ? modelPredictedEta : baseEta);
  const predictedDeliveryDate =
    deliveryYmd ||
    (effectiveEtaForSteps && effectiveEtaForSteps !== 'Pending'
      ? addFilingBufferDays(effectiveEtaForSteps, step6EtaToDeliveryDays)
      : '');

  const overallReceiptToDeliveryDays =
    earliestReceiptYmd && predictedDeliveryDate
      ? diffDaysYmd(predictedDeliveryDate, earliestReceiptYmd)
      : (step1ReceiptToLoadDays ?? 0) + step2LoadToPortDays + (isRail ? railTransitDays : 0) + clearanceDays + step6EtaToDeliveryDays;

  const stageBreakdown: IStageStepPrediction[] = [
    {
      step: 1,
      key: 'receipt_to_load',
      fromLabel: 'Warehouse Receipt',
      toLabel: 'Container Loading',
      fromDate: earliestReceiptYmd || '—',
      toDate: loadDate || 'Pending',
      expectedDays: step1ReceiptToLoadDays ?? Math.round(r2lBucket.avgDays),
      errorMarginDays: r2lBucket.maeDays,
      historicalSampleCount: r2lBucket.count,
      source: earliestReceiptYmd && loadDate ? 'actual' : 'ml_learned',
    },
    {
      step: 2,
      key: 'load_to_port',
      fromLabel: 'Loading Departure',
      toLabel: `Sea Port (${railInfo.seaPort})`,
      fromDate: loadDate || '—',
      toDate: confirmedPortDate || mlPredictedPortDate,
      expectedDays: step2LoadToPortDays,
      errorMarginDays: l2pBucket.maeDays,
      historicalSampleCount: l2pBucket.count,
      source: confirmedPortDate ? 'actual' : 'ml_learned',
    },
    ...(isRail
      ? [
          {
            step: 3,
            key: 'port_to_rail',
            fromLabel: `Sea Port (${railInfo.seaPort})`,
            toLabel: 'CONCOR Rail Rake Out',
            fromDate: effectivePortForSteps || 'Pending',
            toDate: predictedRailOutDate || 'Pending',
            expectedDays: step3PortToRailDays,
            errorMarginDays: p2dBucket.maeDays,
            historicalSampleCount: p2dBucket.count,
            source: 'distance_rule' as const,
          },
          {
            step: 4,
            key: 'rail_to_dry_port',
            fromLabel: 'Rail Transit',
            toLabel: `Dry Port (${railInfo.dryPort})`,
            fromDate: predictedRailOutDate || 'Pending',
            toDate: effectiveDestForSteps || 'Pending',
            expectedDays: step4RailToDryPortDays,
            errorMarginDays: p2dBucket.maeDays,
            historicalSampleCount: p2dBucket.count,
            source: storedDestDate && storedDestDate <= todayStr ? ('actual' as const) : ('distance_rule' as const),
          },
        ]
      : []),
    {
      step: isRail ? 5 : 3,
      key: 'port_to_clearance_eta',
      fromLabel: isRail ? `Dry Port (${railInfo.dryPort})` : `Sea Port (${railInfo.seaPort})`,
      toLabel: 'Clearance Ready ETA',
      fromDate: effectiveDestForSteps || effectivePortForSteps || 'Pending',
      toDate: effectiveEtaForSteps || 'Pending',
      expectedDays: step5DryPortToEtaDays,
      errorMarginDays: d2delBucket.maeDays,
      historicalSampleCount: d2delBucket.count,
      source: 'distance_rule',
    },
    {
      step: isRail ? 6 : 4,
      key: 'clearance_to_delivery',
      fromLabel: 'Clearance Ready ETA',
      toLabel: 'Final Delivery',
      fromDate: effectiveEtaForSteps || 'Pending',
      toDate: predictedDeliveryDate || 'Pending',
      expectedDays: step6EtaToDeliveryDays,
      errorMarginDays: d2delBucket.maeDays,
      historicalSampleCount: d2delBucket.count,
      source: deliveryYmd ? 'actual' : 'ml_learned',
    },
  ];

  // ── ML ERROR DETECTION & AGENT METHOD AUTO-CORRECTION ─────────────────────
  const mlErrors: string[] = [];
  let mlRecommendedMethod = 'STANDARD_RULE_MATCHED';
  let mlCorrectedPortDate = confirmedPortDate || (mlPredictedPortDate !== 'Pending' ? mlPredictedPortDate : '');
  let mlCorrectedDestDate = baseDestDate !== 'Pending' ? baseDestDate : '';
  let mlCorrectedEta = baseEta !== 'Pending' ? baseEta : '';

  const isDeliv = Boolean(containerDoc.isDelivered || deliveryYmd);

  // Error Check 1: Loading Date vs Port Date / Receipts sanity
  // IMPORTANT: Never overwrite a live portal-verified or LDB-confirmed Sea Port Date (`options?.portalVerifiedPortDate`) with historical +22d ML baseline!
  // Also allow fast 6–9d South-China / transshipment direct sailings (floor = 6d instead of 10d).
  const isPortalLockedPort = Boolean(options?.portalVerifiedPortDate);
  const actualOcean = loadDate && confirmedPortDate ? diffDaysYmd(confirmedPortDate, loadDate) : null;
  if (!isPortalLockedPort && actualOcean !== null && (actualOcean < 6 || actualOcean > 60)) {
    mlErrors.push(
      `Ocean transit anomaly (${actualOcean}d from load ${loadDate} to port ${confirmedPortDate}; expected 6-60d).`
    );
    if (mlPredictedPortDate && mlPredictedPortDate !== 'Pending') {
      mlCorrectedPortDate = mlPredictedPortDate;
      const rec = calculateContainerEtaDates(mlPredictedPortDate, isRail, undefined, shippedTo, remarks, ldbData);
      mlCorrectedDestDate = rec.destinationDate;
      mlCorrectedEta = effectiveNewsAdj > 0 ? addFilingBufferDays(rec.eta, effectiveNewsAdj) : rec.eta;
      mlRecommendedMethod = 'ML_HISTORICAL_OCEAN_BASELINE';
    }
  } else if (!confirmedPortDate && mlPredictedPortDate !== 'Pending') {
    mlErrors.push('Missing Sea Port Date in DB; ML inferred Sea Port Date from carrier/warehouse baseline.');
    mlCorrectedPortDate = mlPredictedPortDate;
    const rec = calculateContainerEtaDates(mlPredictedPortDate, isRail, undefined, shippedTo, remarks, ldbData);
    mlCorrectedDestDate = rec.destinationDate;
    mlCorrectedEta = effectiveNewsAdj > 0 ? addFilingBufferDays(rec.eta, effectiveNewsAdj) : rec.eta;
    mlRecommendedMethod = 'ML_HISTORICAL_OCEAN_BASELINE';
  }

  // Error Check 2: Delivery date before Port Date
  if (deliveryYmd && confirmedPortDate && deliveryYmd < confirmedPortDate) {
    mlErrors.push(`Delivery date (${deliveryYmd}) is earlier than Port Date (${confirmedPortDate}).`);
    if (mlRecommendedMethod === 'STANDARD_RULE_MATCHED') {
      mlRecommendedMethod = 'DELIVERY_PORT_SEQUENCE_AUDIT';
    }
  }

  // Note: Receipt date vs loading date is intentionally excluded from ETA error checks (irrelevant to ETA)

  // Error Check 4: Route Buffer Mismatch (DB ETA vs Route-Rule ETA)
  if (!isDeliv && mlCorrectedPortDate && mlCorrectedPortDate !== 'Pending') {
    const expectedFromPort = calculateContainerEtaDates(
      mlCorrectedPortDate,
      isRail,
      storedDestDate && storedDestDate <= todayStr ? storedDestDate : undefined,
      shippedTo,
      remarks,
      ldbData
    );
    if (storedEta && expectedFromPort.eta !== 'Pending') {
      const ruleDiff = diffDaysYmd(storedEta, expectedFromPort.eta);
      if (ruleDiff !== null && Math.abs(ruleDiff) >= 3) {
        mlErrors.push(
          `DB ETA (${storedEta}) deviates by ${ruleDiff > 0 ? `+${ruleDiff}` : ruleDiff}d from route formula (${expectedFromPort.eta}).`
        );
        if (mlRecommendedMethod === 'STANDARD_RULE_MATCHED') {
          mlRecommendedMethod = 'ROUTE_RULE_RECALIBRATION';
          mlCorrectedDestDate = expectedFromPort.destinationDate;
          mlCorrectedEta = expectedFromPort.eta;
        }
      }
    }
  }

  // Error Check 5: ML Proactive 2-Day-Prior & Clearance-Stall Buffer Extension
  // Starting 2 days before ETA (daysToEta <= 2) while not Delivered, ML calculates whether to extend +1d or +2d
  const clearanceAnchor = isRail
    ? (storedDestDate && storedDestDate <= todayStr ? storedDestDate : '')
    : (confirmedPortDate && confirmedPortDate <= todayStr ? confirmedPortDate : '');
  const remarksCombinedText = remarks.map((r: any) => String(r?.remarks || '')).join(' ');
  const hasClearanceHoldRemark = /HOLD|CUSTOM|RMS|EXAM|QUERY|DETENTION|BIS|INSPECT|STUCK/i.test(remarksCombinedText);
  const daysUntilStoredEta = storedEta ? diffDaysYmd(storedEta, todayStr) : null;

  const itemBufBucket = histStats.stageByKey.get(`buf|item|${itemCategory}`);
  const portRiskName = isRail ? railInfo.dryPort : railInfo.seaPort;
  const isPortSlow = Boolean(
    rawRouteBucket && rawRouteBucket.count >= 3 && rawRouteBucket.avgDays > clearanceDays
  );
  const isItemSlow = Boolean(
    isHighRiskItem || (itemBufBucket && itemBufBucket.count >= 3 && itemBufBucket.avgDays > clearanceDays)
  );
  if (isItemSlow) {
    modelFactors.push(`Item Delay Risk (${itemCategory}${itemBufBucket?.count ? `: avg ${itemBufBucket.avgDays}d` : ''})`);
  }
  if (isPortSlow && rawRouteBucket) {
    modelFactors.push(`Port Congestion Risk (${portRiskName}: avg ${rawRouteBucket.avgDays}d)`);
  }
  if (seasonalWeather.extraDays > 0) {
    modelFactors.push(`Seasonal Weather Alert: ${seasonalWeather.label}`);
  }
  if (holidayRiskDays > 0) {
    modelFactors.push(`Public/Customs Holiday Calendar (+${holidayRiskDays}d): ${matchedHolidays.join(', ')}`);
  }
  if (histStats.driftMonitor?.driftDetected) {
    modelFactors.push(histStats.driftMonitor.driftReason);
  }

  if (!isDeliv && storedEta && daysUntilStoredEta !== null && daysUntilStoredEta <= 2) {
    const daysInClearance = clearanceAnchor ? Math.max(0, diffDaysYmd(todayStr, clearanceAnchor) ?? 0) : 0;
    const mlSuggestsTwoDays = Boolean(
      hasClearanceHoldRemark ||
        isItemSlow ||
        isPortSlow ||
        holidayRiskDays > 0 ||
        newsCtx.hasCustomsNews ||
        newsCtx.hasWeatherOrRailNews ||
        newsCtx.newsRiskScore >= 40 ||
        residualCorrectionAppliedDays >= 1 ||
        (clearanceAnchor && mlBufferRangeMaxDays - daysInClearance >= 2) ||
        mlEstimatedBufferDays - daysInClearance >= 2
    );
    const mlAddDays = daysUntilStoredEta <= 0 ? 2 : (mlSuggestsTwoDays ? 2 : 1);
    const baseAnchorForExtend = storedEta >= todayStr ? storedEta : todayStr;
    const extendedEta =
      daysUntilStoredEta <= 0
        ? addFilingBufferDays(todayStr, 2)
        : skipHolidayOrSunday(addFilingBufferDays(baseAnchorForExtend, mlAddDays));
    const delayCauses = [
      isItemSlow ? `item:${itemCategory}` : '',
      isPortSlow ? `port:${portRiskName}` : '',
      holidayRiskDays > 0 ? `holidays:${holidayRiskDays}` : '',
      hasClearanceHoldRemark ? 'customs_hold' : '',
      seasonalWeather.extraDays > 0 || newsCtx.hasWeatherOrRailNews ? 'weather/rail' : '',
    ]
      .filter(Boolean)
      .join(', ');
    const causeTag = delayCauses ? ` [${delayCauses}]` : '';

    if (daysUntilStoredEta < 0) {
      mlErrors.push(
        `Clearance stall${causeTag} (DB ETA ${storedEta} passed, ${daysInClearance}d elapsed): ML extended +${mlAddDays}d to ${extendedEta}.`
      );
      mlRecommendedMethod = clearanceAnchor ? 'CLEARANCE_STALL_DRIFT_RECALIBRATION' : 'DRIFT_RECALIBRATION';
    } else {
      mlErrors.push(
        `ETA within ${daysUntilStoredEta}d (${storedEta}) & not delivered${causeTag}: ML proactively added +${mlAddDays}d buffer -> ${extendedEta}.`
      );
      mlRecommendedMethod = 'ML_PROACTIVE_2D_BUFFER_EXTENSION';
    }
    if (clearanceAnchor) {
      mlCorrectedDestDate = clearanceAnchor;
    } else if (daysUntilStoredEta < 0) {
      mlCorrectedDestDate = addFilingBufferDays(todayStr, isRail ? 2 : 0);
    }
    mlCorrectedEta = extendedEta;
  }

  // Error Check 6: LDB shows RAIL_OUT at inland ICD while DB destinationDate is still in future
  if (!isDeliv && options?.ldbStatusType === 'RAIL_OUT' && rawStoredDestDate && rawStoredDestDate > addFilingBufferDays(todayStr, 1)) {
    const anchoredIcdYmd = reconstructedMilestones.actualDryPortDate || todayStr;
    mlErrors.push(
      `LDB confirms container already at/railed to ${options.ldbOrgName || 'ICD'} (${anchoredIcdYmd}), while DB Dry Port date was future (${rawStoredDestDate}).`
    );
    if (mlRecommendedMethod === 'STANDARD_RULE_MATCHED') {
      mlRecommendedMethod = 'ANCHOR_ACTUAL_LDB_ICD';
      mlCorrectedDestDate = anchoredIcdYmd;
      mlCorrectedEta = skipHolidayOrSunday(addFilingBufferDays(anchoredIcdYmd, DRY_PORT_CLEARANCE_FORMULA_DAYS));
    }
  }

  if (isRail) {
    modelFactors.push(
      `Rail (${railInfo.seaPort} -> ${railInfo.dryPort}: ${railInfo.distanceKm} km @ 24.5 km/h avg = ${railTransitDays}d) + ${DRY_PORT_CLEARANCE_FORMULA_DAYS}d Dry Port clearance`
    );
  } else {
    modelFactors.push(`Sea Port Final (${railInfo.seaPort}) + ${SEA_PORT_CLEARANCE_FORMULA_DAYS}d clearance`);
  }
  modelFactors.push(
    `Point-by-Point Avg: Receipt->Load ${r2lBucket.avgDays}d (±${r2lBucket.maeDays}d) | Load->Port ${l2pBucket.avgDays}d (±${l2pBucket.maeDays}d) | Clearance->Deliv ${d2delBucket.avgDays}d (±${d2delBucket.maeDays}d)`
  );
  if (effectiveNewsAdj > 0) {
    modelFactors.push(`News Risk Score ${newsCtx.newsRiskScore}/100 (+${effectiveNewsAdj}d buffer)`);
  }
  if (mlErrors.length > 0) {
    modelFactors.push(`ML Audit Alert (${mlRecommendedMethod}): ${mlErrors[0]}`);
  }

  const totalDays = diffDaysYmd(modelPredictedEta, loadDate);
  let confidence = 0.65;
  if (confirmedPortDate) confidence += 0.15;
  if (sampleCount >= 3) confidence += 0.1;
  if (newsCtx.newsRiskScore >= 60) confidence -= 0.08;
  if (mlErrors.length > 0) confidence -= 0.06;
  confidence = Math.max(0.45, Math.min(0.95, Math.round(confidence * 100) / 100));

  const transportMode = isRail ? 'SEA_TO_RAIL_TO_ICD' : 'SEA_DIRECT_ROAD';
  const transportModeTransitions = isRail
    ? ['ORIGIN_WAREHOUSE_ROAD', 'OCEAN_VESSEL', 'SEA_PORT', 'RAIL_RAKE_CONCOR', 'DRY_PORT_ICD', 'LOCAL_ROAD_DELIVERY']
    : ['ORIGIN_WAREHOUSE_ROAD', 'OCEAN_VESSEL', 'SEA_PORT', 'LOCAL_ROAD_DELIVERY'];

  const destStr = String(containerDoc.destinationDate || '').slice(0, 10);
  let currentTransportMode = 'OCEAN_VESSEL';
  if (containerDoc.isDelivered) {
    currentTransportMode = 'DELIVERED';
  } else if (isRail && destStr && /^\d{4}-\d{2}-\d{2}$/.test(destStr) && destStr <= todayStr) {
    currentTransportMode = 'ICD_CUSTOMS';
  } else if (confirmedPortDate && confirmedPortDate <= todayStr) {
    currentTransportMode = isRail ? 'RAIL_RAKE' : 'LOCAL_ROAD';
  }

  const mlExtraBufferDays = effectiveNewsAdj;

  let pairwiseAnomalyCount = 0;
  for (const p of pairwiseIntervals) {
    if (p.isErrorFlagged && p.pairErrorReason) {
      pairwiseAnomalyCount++;
      if (!mlErrors.includes(p.pairErrorReason) && mlErrors.length < 6) {
        mlErrors.push(`Pairwise ML anomaly: ${p.pairErrorReason}`);
      }
    }
  }
  // Never let historical pairwise statistics overwrite a confirmed/portal-verified Sea Port or Dry Port anchor!
  if (pairwiseAnomalyCount > 0 && mlRecommendedMethod === 'STANDARD_RULE_MATCHED' && !confirmedPortDate && !isPortalLockedPort) {
    mlRecommendedMethod = 'GRADIENT_PAIRWISE_RECALIBRATION';
    if (modelPredictedEta && modelPredictedEta !== 'Pending') {
      mlCorrectedEta = modelPredictedEta;
    }
    if (mlPredDestFromOcean && mlPredDestFromOcean !== 'Pending') {
      mlCorrectedDestDate = mlPredDestFromOcean;
    }
  }

  return {
    baseEta,
    myEta: myEta || 'Pending',
    mlEtaFromAnchor: mlEtaFromAnchor || 'Pending',
    myClearanceBufferDays: clearanceDays,
    mlEstimatedBufferDays,
    mlPredictedPortDate,
    modelPredictedEta,
    internalEta,
    customerStableEta,
    mlCustomerBufferDays,
    estimatedDestinationDate: baseDestDate,
    predictedRailOutDate,
    predictedDeliveryDate,
    seaPortKey: railInfo.seaPort,
    dryPortKey: isRail ? railInfo.dryPort : 'SEA_PORT_FINAL',
    railDistanceKm: isRail ? railInfo.distanceKm : 0,
    railTransitDays,
    clearanceDays,
    oceanTransitDaysUsed,
    step1ReceiptToLoadDays,
    step2LoadToPortDays,
    step3PortToRailDays,
    step4RailToDryPortDays,
    step5DryPortToEtaDays,
    step6EtaToDeliveryDays,
    overallReceiptToDeliveryDays,
    stageBreakdown,
    historicalSampleCount: sampleCount,
    modelPredictedTotalDays: totalDays,
    modelConfidence: confidence,
    newsRiskScore: newsCtx.newsRiskScore,
    modelMethod: ensModels?.loadToPort
      ? 'Time-Decay Ensemble (Huber GBDT + Bagged Trees + Ridge) + Pairwise Audit + News/Weather Risk'
      : gbModels?.loadToPort
      ? 'Gradient Boosting (Huber GBDT) + Pairwise Timestamp Audit + Distance Rail + News Risk'
      : 'Point-by-Point Empirical Bayesian + Distance Rail + News Risk + Error Audit',
    transportMode,
    currentTransportMode,
    transportModeTransitions,
    modelFactors,
    mlErrorDetected: mlErrors.length > 0,
    mlErrors,
    mlRecommendedMethod,
    mlCorrectedPortDate,
    mlCorrectedDestDate,
    mlCorrectedEta,
    mlExtraBufferDays,
    mlBufferRangeMinDays,
    mlBufferRangeMaxDays,
    residualCorrectionAppliedDays,
    pairwiseIntervals,
  };
}

/**
 * Records/upserts daily point-by-point feature snapshots (Receipt Date, Loading Time, Port, Rail, Dry Port, ETA, Delivery, News, ML Error Audit)
 * for all active In-Transit containers, and backfills ground-truth labels & per-step errors on delivered ones.
 */
export async function recordDailyEtaTrainingSnapshots(options?: {
  snapshotDate?: string;
  recordedSource?: string;
}): Promise<{
  snapshotDate: string;
  activeTrackedCount: number;
  upsertedCount: number;
  labeledDeliveredCount: number;
  mlErrorCount: number;
  newsRiskScore: number;
  trainedStageMetrics: IHistoricalCarrierStats['globalStageStats'];
}> {
  await connectToDatabase();
  const snapshotDate = options?.snapshotDate || getIstDateString();
  const recordedSource = options?.recordedSource || 'auto_recorder';

  const [newsCtx, histStats, activeContainers, deliveredContainers, activeShipments] = await Promise.all([
    buildNewsFeatureContext(14),
    buildHistoricalCarrierStats({ forceRetrain: true }),
    Container.find({ isDelivered: { $ne: true } }).lean(),
    Container.find({ isDelivered: true, deliveryDate: { $exists: true, $ne: '' } })
      .select('container deliveryDate loadingDate startDate portDate rawEta destinationDate')
      .lean(),
    Shipment.find({ isDelivered: { $ne: true }, date: { $exists: true, $ne: '' } })
      .select('container date')
      .lean(),
  ]);

  const earliestReceiptMap = new Map<string, string>();
  for (const s of activeShipments as any[]) {
    const alias = String(s.container || '').trim().toUpperCase();
    const rec = toYmdFlexible(s.date);
    if (!alias || !rec || rec < '2020-01-01') continue;
    const prev = earliestReceiptMap.get(alias);
    if (!prev || rec < prev) earliestReceiptMap.set(alias, rec);
  }

  let upsertedCount = 0;
  let mlErrorCount = 0;
  for (const c of activeContainers as any[]) {
    const loadDateStr = toYmdFlexible(c.loadingDate || c.startDate);
    const loadDateObj = parseReceiptDate(loadDateStr);
    const loadingDayOfWeek = loadDateObj && !isNaN(loadDateObj.getTime()) ? loadDateObj.getUTCDay() : null;
    const loadingMonth = loadDateObj && !isNaN(loadDateObj.getTime()) ? loadDateObj.getUTCMonth() + 1 : null;
    const daysSinceLoading = loadDateStr ? diffDaysYmd(snapshotDate, loadDateStr) : null;
    const earliestReceiptDate = earliestReceiptMap.get(String(c.container || '').trim().toUpperCase()) || '';

    const remarks = Array.isArray(c.remarks) ? c.remarks : [];
    const prediction = predictProperEta(c, histStats, newsCtx, { earliestReceiptDate });
    if (prediction.mlErrorDetected) mlErrorCount++;

    const portRefYmd = toYmdFlexible(c.portDate || c.rawEta);
    const delivRefYmd = toYmdFlexible(c.deliveryDate);
    const remarkTimelineOffsets = remarks
      .map((r: any) => {
        const rDate = toYmdFlexible(r?.date);
        if (!rDate) return null;
        return {
          date: rDate,
          remark: String(r?.remarks || '').slice(0, 160),
          daysFromReceipt: earliestReceiptDate ? diffDaysYmd(rDate, earliestReceiptDate) : null,
          daysFromLoading: loadDateStr ? diffDaysYmd(rDate, loadDateStr) : null,
          daysFromPort: portRefYmd ? diffDaysYmd(rDate, portRefYmd) : null,
          daysToDelivery: delivRefYmd ? diffDaysYmd(delivRefYmd, rDate) : null,
        };
      })
      .filter(Boolean)
      .slice(-25);

    const computedStatusObj = computeContainerStatus({
      container: c.container,
      containerNumber: c.containerNumber,
      portDate: c.portDate,
      rawEta: c.rawEta,
      destinationDate: c.destinationDate,
      eta: c.eta,
      isDelivered: c.isDelivered,
      deliveryDate: c.deliveryDate,
      remarks,
      shippedTo: c.shippedTo,
    });
    const computedStatus = computedStatusObj.status;
    const isRail = isRailOutDestination(c.shippedTo, remarks);

    await EtaTrainingSnapshot.findOneAndUpdate(
      { container: c.container, snapshotDate },
      {
        $set: {
          snapshotDate,
          container: c.container,
          containerNumber: c.containerNumber || '',
          blNumber: c.blNumber || '',
          shippingLine: c.shippingLine || '',
          normalizedCarrier: normalizeCarrierName(c.shippingLine),
          warehouse: c.warehouse || '',
          shippedFrom: c.shippedFrom || '',
          shippedTo: c.shippedTo || '',
          destinationPort: prediction.seaPortKey,
          transportMode: prediction.transportMode,
          currentTransportMode: prediction.currentTransportMode,
          transportModeTransitions: prediction.transportModeTransitions,
          isRailOut: isRail,
          seaPortKey: prediction.seaPortKey,
          dryPortKey: prediction.dryPortKey,
          railDistanceKm: prediction.railDistanceKm,
          earliestReceiptDate,
          loadingDate: loadDateStr,
          loadingDayOfWeek,
          loadingMonth,
          daysSinceLoading,
          rawEta: c.rawEta || '',
          portDate: c.portDate || '',
          railOutDate: prediction.predictedRailOutDate || '',
          estimatedDestinationDate:
            c.destinationDate && c.destinationDate !== 'Pending' && c.destinationDate !== 'N/A'
              ? c.destinationDate
              : prediction.estimatedDestinationDate,
          predictedEta:
            c.eta && c.eta !== 'Pending' && c.eta !== 'N/A' ? c.eta : prediction.baseEta,
          previousEta: c.previousEta || '',
          railTransitDays: prediction.railTransitDays,
          clearanceDays: prediction.clearanceDays,
          step1ReceiptToLoadDays: prediction.step1ReceiptToLoadDays,
          step2LoadToPortDays: prediction.step2LoadToPortDays,
          step3PortToRailDays: prediction.step3PortToRailDays,
          step4RailToDryPortDays: prediction.step4RailToDryPortDays,
          step5DryPortToEtaDays: prediction.step5DryPortToEtaDays,
          step6EtaToDeliveryDays: prediction.step6EtaToDeliveryDays,
          predictedRailOutDate: prediction.predictedRailOutDate,
          predictedDeliveryDate: prediction.predictedDeliveryDate,
          oceanTransitDaysUsed: prediction.oceanTransitDaysUsed,
          historicalSampleCount: prediction.historicalSampleCount,
          modelPredictedEta: prediction.modelPredictedEta,
          modelPredictedTotalDays: prediction.modelPredictedTotalDays,
          modelConfidence: prediction.modelConfidence,
          modelFactors: prediction.modelFactors,
          mlErrorsDetected: prediction.mlErrorDetected,
          mlErrorReasons: prediction.mlErrors,
          mlRecommendedMethod: prediction.mlRecommendedMethod,
          etaMethodUsed: prediction.modelMethod,
          remarkTimelineOffsets,
          pairwiseMilestoneIntervals: prediction.pairwiseIntervals,
          newsCount: newsCtx.newsCount,
          hasCustomsNews: newsCtx.hasCustomsNews,
          hasCongestionNews: newsCtx.hasCongestionNews,
          hasRedSeaOrLineNews: newsCtx.hasRedSeaOrLineNews,
          hasWeatherOrRailNews: newsCtx.hasWeatherOrRailNews,
          newsRiskScore: newsCtx.newsRiskScore,
          newsSnapshot: newsCtx.newsSnapshot,
          containerStatus: computedStatus,
          isDelivered: Boolean(c.isDelivered),
          recordedSource,
        },
      },
      { upsert: true, new: true }
    );
    upsertedCount++;
  }

  // Backfill supervised ground-truth labels on past snapshots once containers become Delivered
  let labeledDeliveredCount = 0;
  for (const d of deliveredContainers as any[]) {
    const delDate = toYmdFlexible(d.deliveryDate);
    if (!delDate) continue;
    const openSnaps: any[] = await EtaTrainingSnapshot.find({
      container: d.container,
      isDelivered: false,
    }).lean();

    for (const s of openSnaps) {
      const loadDt = toYmdFlexible(s.loadingDate || d.loadingDate || d.startDate);
      const portDt = toYmdFlexible(d.portDate || d.rawEta || s.portDate || s.rawEta);
      const dryDt = toYmdFlexible(d.destinationDate || s.estimatedDestinationDate);
      const actualTotal = diffDaysYmd(delDate, loadDt);
      const actualPortToDry = diffDaysYmd(dryDt, portDt);
      const actualDryToDel = diffDaysYmd(delDate, dryDt || portDt);
      const etaErr = diffDaysYmd(delDate, s.modelPredictedEta !== 'Pending' ? s.modelPredictedEta : s.predictedEta);
      await EtaTrainingSnapshot.updateOne(
        { _id: s._id },
        {
          $set: {
            isDelivered: true,
            containerStatus: 'Delivered',
            actualDryPortDate: dryDt || '',
            actualDeliveryDate: delDate,
            actualTotalTransitDays: actualTotal,
            actualPortToDryPortDays: actualPortToDry,
            actualDryPortToDeliveryDays: actualDryToDel,
            etaErrorDays: etaErr,
          },
        }
      );
      labeledDeliveredCount++;
    }
  }

  return {
    snapshotDate,
    activeTrackedCount: activeContainers.length,
    upsertedCount,
    labeledDeliveredCount,
    mlErrorCount,
    newsRiskScore: newsCtx.newsRiskScore,
    trainedStageMetrics: histStats.globalStageStats,
  };
}

/**
 * Immediate Supervised Ground-Truth ML Learning Hook triggered whenever an Admin/Operator
 * updates Port Date, Loading Date, Dry Port Date, ETA, Port Name, or Shipping Line via Excel or Admin UI.
 * - Treats user-calculated dates as 3.0x-weighted ground-truth anchors
 * - Retrains Time-Decay Gradient Boosted & Multi-Model Ensemble stage predictors (Ocean, Port->Dry, Clearance Buffer)
 * - Records supervised ground-truth EtaTrainingSnapshots for every modified container
 */
export async function learnFromUserVerifiedContainerInputs(params: {
  updatedContainerAliases: string[];
  source?: string;
}): Promise<{
  retrained: boolean;
  containersLearned: number;
  snapshotsRecorded: number;
  avgLoadToPortDays: number;
  avgPortToDryDays: number;
  avgDryClearanceDays: number;
  oceanModelSamples: number;
  clearanceModelSamples: number;
}> {
  await connectToDatabase();
  const aliases = Array.from(
    new Set(
      (params.updatedContainerAliases || [])
        .map((a) => String(a || '').trim().toUpperCase())
        .filter(Boolean)
    )
  );
  const snapshotDate = getIstDateString();
  const recordedSource = params.source || 'user_verified_ground_truth_excel';

  // Force full ML retrain incorporating the newly saved user-verified ground-truth dates (3.0x weight)
  const [newsCtx, histStats] = await Promise.all([
    buildNewsFeatureContext(14),
    buildHistoricalCarrierStats({ forceRetrain: true }),
  ]);

  let snapshotsRecorded = 0;
  if (aliases.length > 0) {
    const allDocs = await Container.find({}).lean();
    const targetDocs = (allDocs as any[]).filter((d) =>
      aliases.includes(String(d.container || '').trim().toUpperCase())
    );

    for (const c of targetDocs) {
      const loadDateStr = toYmdFlexible(c.loadingDate || c.startDate);
      const loadDateObj = parseReceiptDate(loadDateStr);
      const loadingDayOfWeek = loadDateObj && !isNaN(loadDateObj.getTime()) ? loadDateObj.getUTCDay() : null;
      const loadingMonth = loadDateObj && !isNaN(loadDateObj.getTime()) ? loadDateObj.getUTCMonth() + 1 : null;
      const daysSinceLoading = loadDateStr ? diffDaysYmd(snapshotDate, loadDateStr) : null;
      const remarks = Array.isArray(c.remarks) ? c.remarks : [];
      const prediction = predictProperEta(c, histStats, newsCtx, { portalVerifiedPortDate: true });
      const isRail = isRailOutDestination(c.shippedTo, remarks);

      const portDt = toYmdFlexible(c.portDate || c.rawEta);
      const dryDt = toYmdFlexible(c.destinationDate) || prediction.estimatedDestinationDate;
      const etaDt = toYmdFlexible(c.eta) || prediction.baseEta;

      await EtaTrainingSnapshot.findOneAndUpdate(
        { container: c.container, snapshotDate },
        {
          $set: {
            snapshotDate,
            container: c.container,
            containerNumber: c.containerNumber || '',
            blNumber: c.blNumber || '',
            shippingLine: c.shippingLine || '',
            normalizedCarrier: normalizeCarrierName(c.shippingLine),
            warehouse: c.warehouse || '',
            shippedFrom: c.shippedFrom || '',
            shippedTo: c.shippedTo || '',
            destinationPort: prediction.seaPortKey,
            transportMode: prediction.transportMode,
            currentTransportMode: prediction.currentTransportMode,
            transportModeTransitions: prediction.transportModeTransitions,
            isRailOut: isRail,
            seaPortKey: prediction.seaPortKey,
            dryPortKey: prediction.dryPortKey,
            railDistanceKm: prediction.railDistanceKm,
            loadingDate: loadDateStr,
            loadingDayOfWeek,
            loadingMonth,
            daysSinceLoading,
            rawEta: portDt || '',
            portDate: portDt || '',
            railOutDate: toYmdFlexible(c.railOutDate) || prediction.predictedRailOutDate || '',
            estimatedDestinationDate: dryDt || '',
            predictedEta: etaDt || '',
            previousEta: c.previousEta || '',
            railTransitDays: prediction.railTransitDays,
            clearanceDays: prediction.clearanceDays,
            step1ReceiptToLoadDays: prediction.step1ReceiptToLoadDays,
            step2LoadToPortDays: prediction.step2LoadToPortDays,
            step3PortToRailDays: prediction.step3PortToRailDays,
            step4RailToDryPortDays: prediction.step4RailToDryPortDays,
            step5DryPortToEtaDays: prediction.step5DryPortToEtaDays,
            step6EtaToDeliveryDays: prediction.step6EtaToDeliveryDays,
            predictedRailOutDate: prediction.predictedRailOutDate,
            predictedDeliveryDate: etaDt || prediction.predictedDeliveryDate,
            oceanTransitDaysUsed:
              loadDateStr && portDt ? (diffDaysYmd(portDt, loadDateStr) ?? prediction.oceanTransitDaysUsed) : prediction.oceanTransitDaysUsed,
            historicalSampleCount: prediction.historicalSampleCount,
            modelPredictedEta: etaDt || prediction.modelPredictedEta,
            modelPredictedTotalDays:
              loadDateStr && etaDt ? diffDaysYmd(etaDt, loadDateStr) : prediction.modelPredictedTotalDays,
            modelConfidence: 0.96,
            modelFactors: [`User Verified Ground-Truth (${recordedSource})`, ...prediction.modelFactors.slice(0, 5)],
            mlErrorsDetected: false,
            mlErrorReasons: [],
            mlRecommendedMethod: 'USER_VERIFIED_GROUND_TRUTH',
            etaMethodUsed: 'User Verified Ground-Truth -> ML Supervised Retrain (3.0x Weight)',
            newsCount: newsCtx.newsCount,
            newsRiskScore: newsCtx.newsRiskScore,
            isDelivered: Boolean(c.isDelivered),
            recordedSource,
          },
        },
        { upsert: true, new: true }
      );
      snapshotsRecorded++;
    }
  }

  return {
    retrained: true,
    containersLearned: aliases.length,
    snapshotsRecorded,
    avgLoadToPortDays: histStats.globalStageStats.loadToPort.avgDays,
    avgPortToDryDays: histStats.globalStageStats.portToDryPort.avgDays,
    avgDryClearanceDays: histStats.globalStageStats.dryPortToDelivery.avgDays,
    oceanModelSamples: histStats.gradientModels?.loadToPort?.sampleCount || histStats.globalStageStats.loadToPort.count,
    clearanceModelSamples:
      histStats.gradientModels?.dryClearanceBuffer?.sampleCount || histStats.globalStageStats.dryPortToDelivery.count,
  };
}
