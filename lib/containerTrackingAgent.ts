import { connectToDatabase } from '@/lib/mongodb';
import Container, { IContainer } from '@/models/Container';
import ApiUsageLog from '@/models/ApiUsageLog';
import EditLog from '@/models/EditLog';
import TrackingAgentSnapshot from '@/models/TrackingAgentSnapshot';
import Shipment from '@/models/Shipment';
import { invalidateContainerCache } from '@/lib/redis';
import { notifyWebPushOfContainerUpdate } from '@/lib/webPushNotifier';
import { notifySubscribersOfContainerUpdate } from '@/lib/telegramNotifier';
import {
  addFilingBufferDays,
  formatGlobalDate,
  isRailOutDestination as isRailOutDestinationUtil,
  calculateRailTransitInfo,
  calculateContainerEtaDates,
  computeMlPostRailOutBufferEta,
  detectActualRailOutDate,
  parseReceiptDate,
  SEA_PORT_DEFINITIONS,
  DRY_PORT_DEFINITIONS,
  SEA_PORT_CLEARANCE_FORMULA_DAYS,
  DRY_PORT_CLEARANCE_FORMULA_DAYS,
  INDIA_FREIGHT_AVG_SPEED_KMH,
  detectSeaPortKey,
  detectDryPortKey,
  isMidRouteRailJunction,
  reconstructActualVoyageMilestones,
} from '@/lib/dateUtils';
import { computeContainerStatus, getTodayIstYmd } from '@/lib/containerStatus';
import { recordEditLog } from '@/lib/auditLog';
import {
  recordDailyEtaTrainingSnapshots,
  buildHistoricalCarrierStats,
  buildNewsFeatureContext,
  createEmptyHistoricalStats,
  predictProperEta,
} from '@/lib/etaPredictionModel';
import { resolveMultiSiteEtaWithMl } from '@/lib/multiSiteEtaTrackingMl';
import {
  discoverAndPersistPortIfUnknown,
  hydrateDynamicPortRegistry,
  lookupOrInferPortSync,
} from '@/lib/dynamicPortRegistry';
import {
  buildEtaAuditRemark,
  buildHumanEtaLockFields,
  computeDueOrOverdueExtendedEta,
  formatIstDateTime,
  getHumanEtaLockStatus,
  hasActualEtaChange,
} from '@/lib/etaAuditAndLock';

export { isRailOutDestinationUtil as isRailOutDestination };

export interface ILdbTrackResult {
  found: boolean;
  orgName?: string;
  latitude?: number;
  longitude?: number;
  statusType: 'RAIL_OUT' | 'SEA_PORT' | 'PENDING' | 'NOT_FOUND';
  message?: string;
  staleVoyageFiltered?: boolean;
}

export interface IAgentTrackResult {
  containerId: string;
  internalContainer: string; // e.g. USSI-292, USSI-364
  actualContainerNumber: string; // Physical ISO number e.g. TCKU6384060, BEAU6150833
  blNumber: string;

  // 1. Loading Date (Depart from China / Booking date)
  dbLoadingDate: string;
  agentLoadingDate: string;

  // 2. Shipping Line Name
  dbShippingLine: string;
  agentShippingLine: string;

  // 3. Destination Port Date
  dbPortDate: string;
  agentPortDate: string;

  // 4. Destination Port Name (Sea discharge port & Final Dry Port / ICD clearance location)
  dbDestinationPort: string;
  agentDestinationPort: string;
  seaPortName: string;
  dryPortName: string;

  // 5. Logistics Data Bank (LDB) Indian Railway Live Tracking
  ldbFound?: boolean;
  ldbLocation?: string;
  ldbStatus?: 'RAIL_OUT' | 'SEA_PORT' | 'PENDING' | 'NOT_FOUND';
  ldbMessage?: string;

  // ETA Calculation:
  // - Sea Port Final (no rail out): Sea Port Date + 15d clearance
  // - Rail Out Required: Sea Port Date + ceil(distanceKm / 250 km/day) rail transit + 10d Dry Port clearance
  // - Continuous Actual-vs-Estimated Reconciliation: once actual Sea Port or Dry Port date is known, downstream milestones recalculate immediately
  dbEta: string;
  suggestedEta: string;
  suggestedDestinationDate?: string;
  railTransitBufferDays?: number;
  clearanceBufferDays?: number;
  totalBufferDays?: number;
  distanceKm?: number;
  railAvgKmPerDay?: number;
  actualDryPortDate?: string;
  reconciliationNote?: string;
  isLessorBox?: boolean;
  lessorWarning?: string;

  varianceDays: number;
  remarksTimeline: Array<{ date: string; remark: string }>;
  status: 'SUCCESS' | 'FAILED' | 'PENDING';
  containerStatus?: string;
  failureReason?: string;
  remarksAutoSynced?: boolean;
  lastScrapedAt: Date;
  isConfirmed?: boolean;
  autoSavedToDb?: boolean;
  prevDbPortDate?: string;
  prevDbEta?: string;
  dailyChange?: {
    date: string;
    changedToday: boolean;
    portDateChanged: boolean;
    etaChanged: boolean;
    prevPortDate: string;
    newPortDate: string;
    prevEta: string;
    newEta: string;
    portDiffDays: number;
    etaDiffDays: number;
    note?: string;
  } | null;
  recentDailyChanges?: Array<{
    date: string;
    changedAt?: string | Date;
    source?: string;
    prevPortDate: string;
    newPortDate: string;
    prevDestDate?: string;
    newDestDate?: string;
    prevEta: string;
    newEta: string;
    note?: string;
  }>;
  mlPredictedPortDate?: string;
  mlPredictedEta?: string;
  myEta?: string;
  mlEta?: string;
  mlEstimatedBufferDays?: number;
  myClearanceBufferDays?: number;
  etaComparisonDiffDays?: number;
  selectedEtaSource?: 'MY_ETA' | 'ML_ETA' | 'STABILITY_LOCKED_ETA' | 'ML_PRECISION_ENSEMBLE';
  internalEta?: string;
  timestampStates?: {
    loading: 'actual' | 'estimate' | 'changed';
    port: 'actual' | 'estimate' | 'changed';
    dryPort: 'actual' | 'estimate' | 'changed';
    eta: 'actual' | 'estimate' | 'changed';
  };
  mlConfidence?: number;
  mlNewsRiskScore?: number;
  mlMethod?: string;
  mlErrorDetected?: boolean;
  mlErrors?: string[];
  etaMethodUsed?: string;
  stageBreakdown?: any[];
  dualWebsiteVerification?: {
    trackedTwice: boolean;
    trackedThreePortals?: boolean;
    distinctWebsitesCheckedCount: number;
    reachableWebsitesCount: number;
    website1: string;
    website2: string;
    website3?: string;
    tieBreakRule?: string;
    consensusStatus: string;
  };
}

function addDaysYmd(ymd: string, days: number): string {
  if (!ymd || !/^\d{4}-\d{2}-\d{2}$/.test(ymd)) return ymd;
  const d = new Date(`${ymd}T00:00:00Z`);
  if (isNaN(d.getTime())) return ymd;
  return new Date(d.getTime() + days * 86400000).toISOString().slice(0, 10);
}

/**
 * Unified Precision ML + Human-Experience ETA Selector (Replaces legacy 5-day MY-override rule):
 * - Human Experience Anchor: Sea Port Final (!isRail) = +15d, Dry Port Final (isRail) = +10d.
 * - Internal ETA: Exact P50 Time-Decay Ensemble ML prediction (item, cargo type, CBM, weight, entries, route, weather, holidays).
 * - Customer Stable ETA: All-Events Risk-Priced Quantile ETA (P75–P80 buffer) with a ±2d Stability Deadband
 *   so customer-facing ETA rarely needs to change up or down.
 */
/**
 * Unified Precision ML + Operational Formula ETA Selector:
 * - Strict Operational Formulas:
 *     • Sea Port Formula: `Sea Port Date + 15 days` (`SEA_PORT_CLEARANCE_FORMULA_DAYS`)
 *     • Dry Port Formula: `Dry Port Date + 7 days` (`DRY_PORT_CLEARANCE_FORMULA_DAYS`)
 *       where `Dry Port Date = Sea Port Date + (1..3d ship-unload & train-load) + ceil(distanceKm / 250 km/d)`
 * - Internal ML ETA: Exact P50 Time-Decay Ensemble ML prediction across all 30 container/route/cargo/holiday parameters.
 * - Customer / Suggested ETA: Honors BOTH `Sea Port Date + 15 days` and `Dry Port Date + 7 days`, extending only when ML
 *   detects active customs hold, high holiday/BIS delay risk, or post-arrival stall.
 */
function selectPrecisionMlEta(params: {
  isRail: boolean;
  seaPortDate: string;
  dryPortDate: string;
  actualDryPortConfirmed?: boolean;
  actualRailOutConfirmed?: boolean;
  mlEstimatedBufferDays: number;
  mlCustomerBufferDays?: number;
  existingCustomerEta?: string;
  customerStableEtaFromModel?: string;
}) {
  const {
    isRail,
    seaPortDate,
    dryPortDate,
    actualDryPortConfirmed,
    actualRailOutConfirmed,
    mlEstimatedBufferDays,
    mlCustomerBufferDays,
    customerStableEtaFromModel,
  } = params;
  const humanBaselineBufferDays = isRail ? DRY_PORT_CLEARANCE_FORMULA_DAYS : SEA_PORT_CLEARANCE_FORMULA_DAYS;
  const effectiveMlBufferDays = isRail
    ? Math.max(6, Math.min(10, mlEstimatedBufferDays || DRY_PORT_CLEARANCE_FORMULA_DAYS))
    : Math.max(12, Math.min(22, mlEstimatedBufferDays || SEA_PORT_CLEARANCE_FORMULA_DAYS));
  const anchor = isRail ? dryPortDate : seaPortDate;
  if (!anchor || !/^\d{4}-\d{2}-\d{2}$/.test(anchor)) {
    return {
      humanBaselineEta: 'Pending',
      myEta: 'Pending',
      internalEta: 'Pending',
      mlEta: 'Pending',
      customerStableEta: 'Pending',
      selectedEta: 'Pending',
      selectedEtaSource: 'ML_PRECISION_ENSEMBLE' as const,
      etaComparisonDiffDays: 0,
      humanBaselineBufferDays,
      myClearanceBufferDays: humanBaselineBufferDays,
      mlEstimatedBufferDays: effectiveMlBufferDays,
      chosenClearanceDays: humanBaselineBufferDays,
    };
  }

  const seaPortPlus15 =
    seaPortDate && /^\d{4}-\d{2}-\d{2}$/.test(seaPortDate)
      ? addDaysYmd(seaPortDate, SEA_PORT_CLEARANCE_FORMULA_DAYS)
      : '';
  const dryPortPlus7 = addDaysYmd(anchor, DRY_PORT_CLEARANCE_FORMULA_DAYS);

  // Operational formula anchor:
  // - Sea Port direct: Sea Port + 15d
  // - Rail -> Dry Port: when actual Dry Port or actual Rail-Out is confirmed, Dry Port + 7d;
  //   before rail-out, max(Sea Port + 15d, Dry Port + 7d) so both formulas hold simultaneously!
  const humanBaselineEta = !isRail
    ? addDaysYmd(anchor, SEA_PORT_CLEARANCE_FORMULA_DAYS)
    : actualDryPortConfirmed || actualRailOutConfirmed || !seaPortPlus15
    ? dryPortPlus7
    : dryPortPlus7 > seaPortPlus15
    ? dryPortPlus7
    : seaPortPlus15;

  const internalEta = addDaysYmd(anchor, effectiveMlBufferDays);
  const rawCustomerBuffer = mlCustomerBufferDays ?? Math.max(effectiveMlBufferDays, humanBaselineBufferDays);
  const targetCustomerBuffer = isRail
    ? Math.max(DRY_PORT_CLEARANCE_FORMULA_DAYS, Math.min(10, rawCustomerBuffer))
    : Math.max(SEA_PORT_CLEARANCE_FORMULA_DAYS, Math.min(22, rawCustomerBuffer));

  let candidateCustomerEta =
    customerStableEtaFromModel && customerStableEtaFromModel !== 'Pending' && customerStableEtaFromModel >= humanBaselineEta
      ? customerStableEtaFromModel
      : addDaysYmd(anchor, targetCustomerBuffer);

  if (candidateCustomerEta < humanBaselineEta) {
    candidateCustomerEta = humanBaselineEta;
  }

  // ML Working-Day & Customs-Risk Calibration on top of Operational Formula:
  // - When container has already reached India Rail/Dry Port (`actualDryPortConfirmed` or `actualRailOutConfirmed`),
  //   allow ML to refine Dry Port + 7d by +1..+2d for Sunday/Bank Holiday customs closure or BIS/hold risk.
  // - While still at sea, preserve exact Sea Port + 15d / Dry Port + 7d unless the target date falls on a Sunday (+1d working Monday).
  let customerStableEta = humanBaselineEta;
  if (actualDryPortConfirmed || actualRailOutConfirmed || !isRail) {
    const mlBump = diffCalendarDays(candidateCustomerEta, humanBaselineEta);
    if (mlBump > 0 && mlBump <= 2) {
      customerStableEta = candidateCustomerEta;
    } else if (mlBump > 2) {
      customerStableEta = addDaysYmd(humanBaselineEta, 2);
    }
  } else {
    const baseDt = new Date(`${humanBaselineEta}T00:00:00Z`);
    if (!isNaN(baseDt.getTime()) && baseDt.getUTCDay() === 0) {
      customerStableEta = addDaysYmd(humanBaselineEta, 1);
    }
  }

  const etaComparisonDiffDays = Math.abs(diffCalendarDays(internalEta, customerStableEta));
  const chosenClearanceDays = Math.max(1, diffCalendarDays(customerStableEta, anchor));

  return {
    humanBaselineEta,
    myEta: humanBaselineEta,
    internalEta,
    mlEta: internalEta,
    customerStableEta,
    selectedEta: customerStableEta,
    selectedEtaSource: 'ML_PRECISION_ENSEMBLE' as 'STABILITY_LOCKED_ETA' | 'ML_PRECISION_ENSEMBLE',
    etaComparisonDiffDays,
    humanBaselineBufferDays,
    myClearanceBufferDays: humanBaselineBufferDays,
    mlEstimatedBufferDays: effectiveMlBufferDays,
    chosenClearanceDays,
  };
}

export interface ITrackingAgentRunSummary {
  runAt: string;
  totalTracked: number;
  successful: number;
  failed: number;
  window: string;
  results: IAgentTrackResult[];
  failureList: Array<{ containerNumber: string; internalContainer: string; reason: string; timestamp: Date }>;
}

let stagedComparisonResults: IAgentTrackResult[] = [];
let stagedFailureList: Array<{ containerNumber: string; internalContainer: string; reason: string; timestamp: Date }> = [];
let lastRunTimestamp: string | null = null;
const ldbCache = new Map<string, { data: ILdbTrackResult; expiry: number }>();

export function isWithinTrackingWindow(): boolean {
  const now = new Date();
  const utcHours = now.getUTCHours();
  const utcMinutes = now.getUTCMinutes();
  const istMinutes = utcHours * 60 + utcMinutes + 330;
  const istHours = Math.floor((istMinutes % 1440) / 60);
  return istHours >= 0 && istHours < 8;
}

const TRACKING_WINDOW_LABEL = '12:00 AM – 08:00 AM IST Daily Window';

async function persistTrackingSnapshotToDb(params: {
  runAt: string;
  results: IAgentTrackResult[];
  failureList: Array<{ containerNumber: string; internalContainer: string; reason: string; timestamp: Date }>;
  durationMs?: number;
  memoryMb?: number;
  source?: string;
  appendHistory?: boolean;
}) {
  try {
    const successful = params.results.filter((r) => r.status === 'SUCCESS').length;
    const failed = params.failureList.length;
    const changedCount = params.results.filter((r) => r.dailyChange?.changedToday).length;

    const existing: any = await TrackingAgentSnapshot.findOne({ snapshotKey: 'latest_tracking_agent_snapshot' })
      .select('runHistory')
      .lean()
      .catch(() => null);

    let runHistory = Array.isArray(existing?.runHistory) ? [...existing.runHistory] : [];
    if (params.appendHistory) {
      runHistory = [
        {
          runAt: params.runAt,
          source: params.source || 'tracking_agent',
          totalTracked: params.results.length,
          successful,
          failed,
          changedCount,
          durationMs: params.durationMs || 0,
          memoryMb: params.memoryMb || 0,
        },
        ...runHistory,
      ].slice(0, 40);
    }

    await TrackingAgentSnapshot.findOneAndUpdate(
      { snapshotKey: 'latest_tracking_agent_snapshot' },
      {
        $set: {
          runAt: params.runAt,
          window: TRACKING_WINDOW_LABEL,
          totalTracked: params.results.length,
          successful,
          failed,
          ...(params.durationMs !== undefined ? { durationMs: params.durationMs } : {}),
          ...(params.memoryMb !== undefined ? { memoryMb: params.memoryMb } : {}),
          results: params.results,
          failureList: params.failureList,
          runHistory,
        },
      },
      { upsert: true }
    );
  } catch (err) {
    console.warn('[TrackingAgent] Permanent snapshot save skipped:', err);
  }
}

/**
 * Query official Indian Railway Logistics Data Bank (LDB) Gatishakti API for live rail/port status
 */
export async function fetchLdbTracking(containerNumber: string): Promise<ILdbTrackResult> {
  const rawNumber = (containerNumber || '').trim().toUpperCase();
  if (!rawNumber || rawNumber.length < 8) {
    return { found: false, statusType: 'NOT_FOUND', message: 'Invalid container number' };
  }

  const cached = ldbCache.get(rawNumber);
  if (cached && Date.now() < cached.expiry) {
    return cached.data;
  }

  try {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 4500);

    const ldbStartTime = Date.now();
    const res = await fetch(`https://ldb.co.in/api/gatishakti/v1.0/search/container?containerNumber=${encodeURIComponent(rawNumber)}`, {
      headers: {
        'Accept': 'application/json, text/plain, */*',
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)',
      },
      signal: controller.signal,
    });
    clearTimeout(timeout);
    const ldbLatency = Date.now() - ldbStartTime;

    ApiUsageLog.create({
      apiName: 'ldb_gatishakti',
      action: 'container_rail_track',
      endpoint: 'api/gatishakti/v1.0/search/container',
      status: res.ok ? 'success' : 'error',
      latencyMs: ldbLatency,
      itemCount: 1,
      metadata: { containerNumber: rawNumber },
    }).catch(() => {});

    if (res.ok) {
      const json = await res.json();
      if (json.status === 'OK' && json.responseBody?.orgName) {
        const orgName: string = json.responseBody.orgName;
        const upper = orgName.toUpperCase();
        let statusType: 'RAIL_OUT' | 'SEA_PORT' | 'PENDING' = 'SEA_PORT';
        if (
          isMidRouteRailJunction(upper) ||
          upper.includes('KHATUWAS') ||
          upper.includes('KATHUWAS') ||
          upper.includes('NEEMRANA') ||
          upper.includes('CONCOR') ||
          upper.includes('RAIL') ||
          upper.includes('LONI') ||
          upper.includes('GHAZIABAD') ||
          upper.includes('DADRI') ||
          upper.includes('TUGHLAKABAD') ||
          upper.includes('PATPARGANJ') ||
          upper.includes('GARHI') ||
          upper.includes('HARSARU') ||
          upper.includes('FARIDABAD') ||
          upper.includes('SONIPAT') ||
          upper.includes('REWARI') ||
          upper.includes('PHULERA') ||
          upper.includes('PIPRALA') ||
          upper.includes('PFT') ||
          upper.includes('ICD')
        ) {
          statusType = 'RAIL_OUT';
        }

        const result: ILdbTrackResult = {
          found: true,
          orgName,
          latitude: json.responseBody.orgLatitude,
          longitude: json.responseBody.orgLongitude,
          statusType,
          message: statusType === 'RAIL_OUT' ? 'Container Railed Out / At Dry Port' : 'Container Discharged at Sea Port',
        };
        ldbCache.set(rawNumber, { data: result, expiry: Date.now() + 15 * 60 * 1000 });
        return result;
      }
    }

    const fallbackResult: ILdbTrackResult = {
      found: false,
      statusType: 'NOT_FOUND',
      message: 'Pending sea port discharge / Not yet in Indian Railway LDB',
    };
    ldbCache.set(rawNumber, { data: fallbackResult, expiry: Date.now() + 10 * 60 * 1000 });
    return fallbackResult;
  } catch (err) {
    return {
      found: false,
      statusType: 'NOT_FOUND',
      message: 'LDB query unreachable / offline',
    };
  }
}

function normalizeDateToYmd(val?: string | null): string {
  if (!val) return '';
  const s = String(val).trim();
  if (!s || /^(—|-|n\/a|pending|in transit)$/i.test(s)) return '';
  if (/^\d{4}-\d{2}-\d{2}/.test(s)) return s.slice(0, 10);
  const parsed = parseReceiptDate(s);
  if (parsed && !isNaN(parsed.getTime())) {
    return parsed.toISOString().slice(0, 10);
  }
  return '';
}

function isInlandIcdOrg(orgUpper: string): boolean {
  if (!orgUpper || isMidRouteRailJunction(orgUpper)) return false;
  return Boolean(detectDryPortKey(orgUpper) || orgUpper.includes('ICD') || orgUpper.includes('PFT'));
}

/**
 * Validates a live LDB Gatishakti response against the container's current China->India voyage
 * and distance from Delhi so stale previous-voyage ISO records (e.g. Chennai CITPL 2,180 km from Delhi
 * on a Guangzhou -> Mundra -> Delhi container that hasn't arrived in India yet!) are strictly filtered out.
 */
export function validateLdbForContainerVoyage(
  ldb: ILdbTrackResult,
  c: {
    loadingDate?: string;
    startDate?: string;
    portDate?: string;
    rawEta?: string;
    shippedTo?: string;
    destination?: string;
    remarks?: any[];
    stageTrackingMeta?: any;
  }
): ILdbTrackResult {
  if (!ldb?.found || !ldb.orgName) return ldb;

  const todayIst = getTodayIstYmd();
  const loadYmd = normalizeDateToYmd(c.loadingDate || c.startDate);
  const carrierSched = c.stageTrackingMeta?.carrierVerifiedSchedule;
  const carrierPodYmd = normalizeDateToYmd(carrierSched?.podEtaYmd);
  const portYmd = carrierPodYmd || normalizeDateToYmd(c.portDate || c.rawEta);

  const hasOperatorVerifiedFutureLock =
    Boolean(carrierSched?.inChinaOrTransshipment) ||
    Boolean(carrierPodYmd && diffCalendarDays(carrierPodYmd, todayIst) > 2) ||
    (Array.isArray(c.remarks)
      ? c.remarks.some((r: any) => /\[Operator Verified Ground-Truth\]/i.test(String(r?.remarks || '')))
      : false);

  // 1. Temporal Voyage Filter:
  //    - If vessel loaded in China < 11 days ago, it is physically impossible to have discharged in India yet.
  //    - If an operator explicitly locked a future ground-truth Sea Port date (> today + 2, e.g. USSI-357 = 2026-12-25),
  //      filter out any stale previous-voyage LDB hit.
  //    - IMPORTANT: Do NOT block LDB merely because an unverified initial +23d heuristic portDate is > today
  //      when daysSinceLoad >= 11 and LDB matches the booked West-Coast -> Delhi corridor (early 12–18d vessel arrivals!).
  const daysSinceLoad = loadYmd ? diffCalendarDays(todayIst, loadYmd) : 99;
  if (loadYmd && daysSinceLoad >= 0 && daysSinceLoad < 11) {
    return {
      found: false,
      statusType: 'PENDING',
      staleVoyageFiltered: true,
      message: `Filtered stale previous-voyage LDB record (${ldb.orgName}): container loaded ${daysSinceLoad}d ago (${loadYmd})`,
    };
  }
  if (hasOperatorVerifiedFutureLock && ((portYmd && diffCalendarDays(portYmd, todayIst) > 2) || carrierSched?.inChinaOrTransshipment)) {
    return {
      found: false,
      statusType: 'PENDING',
      staleVoyageFiltered: true,
      message: `Filtered stale previous-voyage LDB record (${ldb.orgName}): ${carrierSched?.inChinaOrTransshipment ? 'carrier schedule still in transshipment' : `operator-verified port arrival is ${portYmd}`}`,
    };
  }

  // 2. Geographic / Distance-from-Delhi Corridor Filter:
  //    If booked for West-Coast Delhi Gateway (Mundra / Pipavav / Nhava Sheva / Hazira, ~1,110–1,460 km from Delhi)
  //    or Delhi NCR ICD, reject far South/East coast LDB terminals (>1,700 km from Delhi, e.g. Chennai CITPL 2,180 km).
  const bookedText = `${c.shippedTo || ''} ${c.destination || ''}`;
  const rawCarrierPod = carrierSched?.podKey ? String(carrierSched.podKey).trim() : '';
  type LocalSeaPortKey = keyof typeof SEA_PORT_DEFINITIONS;
  const carrierPodKey: LocalSeaPortKey | null = rawCarrierPod
    ? (rawCarrierPod.toUpperCase() in SEA_PORT_DEFINITIONS
        ? (rawCarrierPod.toUpperCase() as LocalSeaPortKey)
        : detectSeaPortKey(rawCarrierPod))
    : null;
  const bookedSeaKey: LocalSeaPortKey | null = carrierPodKey || detectSeaPortKey(bookedText);
  const bookedDryKey = detectDryPortKey(bookedText);
  const isBookedDelhiOrWestCoast =
    (bookedSeaKey && SEA_PORT_DEFINITIONS[bookedSeaKey] ? SEA_PORT_DEFINITIONS[bookedSeaKey].isDelhiWestCoastGateway : true) ||
    (bookedDryKey ? DRY_PORT_DEFINITIONS[bookedDryKey].isDelhiNcrCluster : false) ||
    /DELHI|NCR|MUNDRA|NHAVA|PIPAVAV|KATHUWAS|NEEMRANA|TKD|DADRI|LONI|GARHI|ACTL|PPG|SONIPAT/i.test(bookedText);

  const ldbSeaKey = detectSeaPortKey(ldb.orgName);
  const ldbDryKey = detectDryPortKey(ldb.orgName);
  const ldbIsRailCorridor = isMidRouteRailJunction(ldb.orgName);

  if (carrierPodKey && ldbSeaKey && carrierPodKey !== ldbSeaKey) {
    return {
      found: false,
      statusType: 'PENDING',
      staleVoyageFiltered: true,
      message: `Filtered mismatched LDB port (${ldb.orgName}) vs carrier-verified discharge port (${carrierSched.podName || carrierPodKey})`,
    };
  }

  if (isBookedDelhiOrWestCoast && ldbSeaKey) {
    const ldbSeaMeta = SEA_PORT_DEFINITIONS[ldbSeaKey];
    if (!ldbSeaMeta.isDelhiWestCoastGateway && ldbSeaMeta.distanceFromDelhiKm >= 1700) {
      return {
        found: false,
        statusType: 'PENDING',
        staleVoyageFiltered: true,
        message: `Filtered non-corridor stale LDB port (${ldb.orgName}, ${ldbSeaMeta.distanceFromDelhiKm} km from Delhi vs West-Coast Delhi corridor)`,
      };
    }
    if (bookedSeaKey && bookedSeaKey !== ldbSeaKey && !ldbSeaMeta.isDelhiWestCoastGateway) {
      return {
        found: false,
        statusType: 'PENDING',
        staleVoyageFiltered: true,
        message: `Filtered mismatched LDB port (${ldb.orgName} vs booked ${SEA_PORT_DEFINITIONS[bookedSeaKey].label})`,
      };
    }
  }

  // If unverified future portYmd > today + 2 AND LDB does NOT match any West-Coast sea port, WDFC rail junction, or Delhi NCR ICD, reject as stale
  const matchesCorridor = Boolean(
    (ldbSeaKey && SEA_PORT_DEFINITIONS[ldbSeaKey].isDelhiWestCoastGateway) ||
      ldbIsRailCorridor ||
      (ldbDryKey && (DRY_PORT_DEFINITIONS[ldbDryKey].isDelhiNcrCluster || bookedDryKey === ldbDryKey))
  );
  if (portYmd && diffCalendarDays(portYmd, todayIst) > 2 && !matchesCorridor) {
    return {
      found: false,
      statusType: 'PENDING',
      staleVoyageFiltered: true,
      message: `Filtered non-corridor LDB record (${ldb.orgName}) while scheduled port arrival is ${portYmd}`,
    };
  }

  return ldb;
}

/**
 * Detects an explicitly recorded actual Dry Port / ICD arrival date from container remarks or live LDB ICD stationing.
 * Returns YYYY-MM-DD when confirmed, or '' when only an estimate exists.
 * IMPORTANT: Preserves the earliest recorded ICD arrival date so subsequent daily runs do NOT drift the ETA forward by +1 day/day.
 */
function detectActualDryPortDate(
  remarks?: any[],
  ldbData?: ILdbTrackResult,
  seaPortName?: string,
  existingDestDate?: string,
  loadingDate?: string,
  shippedTo?: string
): string {
  // 0. Reconstruct exact earliest LDB Dry Port observation from IST createdAt timestamps first
  if (Array.isArray(remarks) && remarks.length > 0) {
    const rec = reconstructActualVoyageMilestones({
      loadingDate,
      shippedTo,
      remarks,
      ldbData,
      existingDestDate,
    });
    if (rec.actualDryPortDate) {
      return rec.actualDryPortDate;
    }
  }

  const seaPrefix = seaPortName ? seaPortName.split(' ')[0].toUpperCase() : '';
  const isAtInlandByLdb = Boolean(
    ldbData?.found &&
      ldbData.statusType === 'RAIL_OUT' &&
      ldbData.orgName &&
      isInlandIcdOrg(ldbData.orgName.toUpperCase()) &&
      (!seaPrefix || !ldbData.orgName.toUpperCase().includes(seaPrefix))
  );

  if (Array.isArray(remarks)) {
    // 1. Check explicit dry port / ICD arrival milestones (earliest recorded arrival first)
    const asc = [...remarks].sort((a: any, b: any) => String(a?.date || '').localeCompare(String(b?.date || '')));
    for (const r of asc) {
      const text = String(r?.remarks || '').toUpperCase();
      const dt = normalizeDateToYmd(r?.date);
      if (!dt) continue;
      if (
        (text.includes('REACHED') || text.includes('ARRIVED AT ICD') || text.includes('ARRIVED AT DRY PORT') || text.includes('DERAIL') || text.includes('ICD GATE IN')) &&
        !text.includes('EN ROUTE') &&
        !text.includes('PENDING')
      ) {
        return dt;
      }
    }

    // 2. If live LDB shows container stationed at an inland ICD, reuse the earliest LDB RAIL_OUT remark date for that terminal
    if (isAtInlandByLdb) {
      const todayYmd = getTodayIstYmd();
      for (const r of asc) {
        const text = String(r?.remarks || '').toUpperCase();
        const dt = normalizeDateToYmd(r?.date);
        if (!dt || dt > todayYmd) continue;
        if (text.includes('INDIAN RAILWAY LDB TRACK') && text.includes('RAILED OUT') && isInlandIcdOrg(text)) {
          return dt;
        }
      }
    }
  }

  if (isAtInlandByLdb) {
    const todayYmd = getTodayIstYmd();
    const existingYmd = normalizeDateToYmd(existingDestDate);
    if (existingYmd && existingYmd <= todayYmd) {
      return existingYmd;
    }
    return todayYmd;
  }

  return '';
}

/**
 * Shared distance-based & milestone-reconciled ETA calculation helper.
 * Continuously aligns downstream milestones (Dry Port Arrival & Final ETA) against upstream actuals & schedule shifts.
 */
function computeReconciledMilestoneDates(params: {
  resolvedPortDate: string;
  destinationStr: string;
  remarks?: any[];
  ldbData?: ILdbTrackResult;
  seaPortName?: string;
  existingDestDate?: string;
  loadTime: number;
  now: Date;
}): {
  isRailOutRequired: boolean;
  railTransitBufferDays: number;
  clearanceBufferDays: number;
  totalBufferDays: number;
  distanceKm: number;
  railAvgKmPerDay: number;
  actualDryPortDate: string;
  suggestedDestDate: string;
  suggestedEta: string;
  reconciliationNote: string;
} {
  const { resolvedPortDate, destinationStr, remarks, ldbData, seaPortName, existingDestDate, loadTime, now } = params;
  const isRailOutRequired = isRailOutDestinationUtil(destinationStr, remarks, ldbData);
  const railInfo = calculateRailTransitInfo(destinationStr, remarks, ldbData);

  const rawDryPortDate = isRailOutRequired ? detectActualDryPortDate(remarks, ldbData, seaPortName, existingDestDate) : '';
  const actualDryPortDate =
    rawDryPortDate && (!resolvedPortDate || rawDryPortDate >= resolvedPortDate.slice(0, 10))
      ? rawDryPortDate
      : '';
  const rawRailOutDate = isRailOutRequired ? detectActualRailOutDate(remarks, ldbData) : '';
  const actualRailOutDate =
    rawRailOutDate && (!resolvedPortDate || rawRailOutDate >= resolvedPortDate.slice(0, 10))
      ? rawRailOutDate
      : '';
  const estimated = calculateContainerEtaDates(
    resolvedPortDate,
    isRailOutRequired,
    actualDryPortDate || undefined,
    destinationStr,
    remarks,
    ldbData,
    actualRailOutDate || undefined
  );

  let suggestedDestDate = estimated.destinationDate;
  let suggestedEta = estimated.eta;
  const clearanceBufferDays = isRailOutRequired ? DRY_PORT_CLEARANCE_FORMULA_DAYS : SEA_PORT_CLEARANCE_FORMULA_DAYS;
  const shipUnloadToRailDays = isRailOutRequired ? estimated.shipUnloadToRailDays : 0;
  let railTransitBufferDays = isRailOutRequired ? shipUnloadToRailDays + railInfo.railTransitDays : 0;
  let totalBufferDays = isRailOutRequired
    ? railTransitBufferDays + DRY_PORT_CLEARANCE_FORMULA_DAYS
    : SEA_PORT_CLEARANCE_FORMULA_DAYS;
  let reconciliationNote = '';

  const parsedPortDate = new Date(resolvedPortDate);
  if (isRailOutRequired && !isNaN(parsedPortDate.getTime())) {
    if (actualDryPortDate) {
      suggestedDestDate = actualDryPortDate;
      suggestedEta = addFilingBufferDays(actualDryPortDate, DRY_PORT_CLEARANCE_FORMULA_DAYS);
      railTransitBufferDays = Math.max(1, Math.round((new Date(actualDryPortDate).getTime() - parsedPortDate.getTime()) / 86400000));
      totalBufferDays = railTransitBufferDays + DRY_PORT_CLEARANCE_FORMULA_DAYS;
      reconciliationNote = `Actual Dry Port ${actualDryPortDate} (${railInfo.dryPortLabel}, ${railInfo.dryPortDistanceFromDelhiKm} km from Delhi) + ${DRY_PORT_CLEARANCE_FORMULA_DAYS}d formula -> ${suggestedEta}.`;
    } else if (actualRailOutDate) {
      suggestedDestDate = addFilingBufferDays(actualRailOutDate, railInfo.railTransitDays);
      suggestedEta = addFilingBufferDays(suggestedDestDate, DRY_PORT_CLEARANCE_FORMULA_DAYS);
      railTransitBufferDays = Math.max(1, Math.round((new Date(suggestedDestDate).getTime() - parsedPortDate.getTime()) / 86400000));
      totalBufferDays = railTransitBufferDays + DRY_PORT_CLEARANCE_FORMULA_DAYS;
      reconciliationNote = `Confirmed Rail-Out ${actualRailOutDate} + ${railInfo.railTransitDays}d train (${railInfo.distanceKm} km @ ${INDIA_FREIGHT_AVG_SPEED_KMH} km/h Indian freight avg) -> Dry Port ${suggestedDestDate} + ${DRY_PORT_CLEARANCE_FORMULA_DAYS}d -> ${suggestedEta}.`;
    } else {
      const todayStr = now.toISOString().slice(0, 10);
      if (suggestedDestDate !== 'Pending' && suggestedDestDate < todayStr && resolvedPortDate.slice(0, 10) <= todayStr) {
        const minLiveDryDate = addFilingBufferDays(todayStr, 2);
        suggestedDestDate = minLiveDryDate;
        suggestedEta = addFilingBufferDays(minLiveDryDate, DRY_PORT_CLEARANCE_FORMULA_DAYS);
        railTransitBufferDays = Math.max(
          railInfo.totalPortToDryPortDays,
          Math.round((new Date(minLiveDryDate).getTime() - parsedPortDate.getTime()) / 86400000)
        );
        totalBufferDays = railTransitBufferDays + DRY_PORT_CLEARANCE_FORMULA_DAYS;
        reconciliationNote = `In-transit schedule drift adjusted: Est. Dry Port ${suggestedDestDate} + ${DRY_PORT_CLEARANCE_FORMULA_DAYS}d -> ${suggestedEta}.`;
      } else {
        reconciliationNote = `Sea Port ${railInfo.seaPortLabel} (${railInfo.seaPortDistanceFromDelhiKm} km from Delhi): ${shipUnloadToRailDays}d ship-unload & train-load + ${railInfo.railTransitDays}d train (${railInfo.distanceKm} km @ ${INDIA_FREIGHT_AVG_SPEED_KMH} km/h avg) -> Dry Port ${suggestedDestDate} (${railInfo.dryPortDistanceFromDelhiKm} km from Delhi) + ${DRY_PORT_CLEARANCE_FORMULA_DAYS}d (Sea Port + ${SEA_PORT_CLEARANCE_FORMULA_DAYS}d) -> ${suggestedEta}.`;
      }
    }
  } else if (!isRailOutRequired && resolvedPortDate && resolvedPortDate !== 'Pending') {
    reconciliationNote = `Sea Port Final (${railInfo.seaPortLabel}, ${railInfo.seaPortDistanceFromDelhiKm} km from Delhi): Port Date ${resolvedPortDate.slice(0, 10)} + ${SEA_PORT_CLEARANCE_FORMULA_DAYS}d -> ${suggestedEta}.`;
  }

  // Final safety check for deep ocean/transit delays (>35 days since load and ETA elapsed)
  if (loadTime && suggestedEta !== 'Pending') {
    const etaTime = new Date(suggestedEta).getTime();
    const daysSinceLoading = Math.round((now.getTime() - loadTime) / 86400000);
    if (!isNaN(etaTime) && daysSinceLoading > 35 && etaTime < now.getTime()) {
      suggestedEta = new Date(now.getTime() + 7 * 86400000).toISOString().slice(0, 10);
      reconciliationNote = `Delayed in transit (${daysSinceLoading}d since load): ETA rolling forward to ${suggestedEta}.`;
    }
  }

  return {
    isRailOutRequired,
    railTransitBufferDays,
    clearanceBufferDays,
    totalBufferDays,
    distanceKm: isRailOutRequired ? railInfo.distanceKm : 0,
    railAvgKmPerDay: isRailOutRequired ? railInfo.avgKmPerDay : 0,
    actualDryPortDate,
    suggestedDestDate,
    suggestedEta,
    reconciliationNote,
  };
}

/**
 * Infer origin warehouse & China-to-Delhi route indicator from GZ (Guangzhou) or YW/AS14 (Yiwu) receipts/warehouse fields
 */
export function resolveOriginWarehouseRoute(c: any): { originWarehouse: string; shippedFrom: string; routeHint: string } {
  const txt = `${c.warehouse || ''} ${c.shippedFrom || ''} ${c.container || ''} ${c.blNumber || ''}`.toUpperCase();
  if (/\bYW\b|AS[-\s]*14|YIWU/i.test(txt)) {
    return { originWarehouse: 'Yiwu', shippedFrom: 'Yiwu / Ningbo, China', routeHint: 'Yiwu (YW/AS14) -> Delhi NCR' };
  }
  if (/\bGZ\b|GUANGZHOU/i.test(txt)) {
    return { originWarehouse: 'Guangzhou', shippedFrom: 'Guangzhou / Nansha, China', routeHint: 'Guangzhou (GZ) -> Delhi NCR' };
  }
  return {
    originWarehouse: c.warehouse || 'China Warehouse',
    shippedFrom: c.shippedFrom || 'China Port',
    routeHint: `${c.warehouse || 'China'} -> Delhi NCR`,
  };
}

/**
 * Resolve sea port and dry port locations from container data, routing info, and LDB live track
 */
function resolvePorts(
  c: any,
  ldbData?: ILdbTrackResult,
  livePorts?: { seaLocation?: string; dryLocation?: string }
): { seaPort: string; dryPort: string; fullRoute: string; seaPortCode: string; dryPortCode: string } {
  const rawShippedTo = String(c.shippedTo || c.destination || '').trim();
  // Strip generic multi-port placeholder ("Nhava Sheva / Mundra, India") so it never falsely forces Mundra!
  const shippedTo = rawShippedTo
    .replace(/Gateway\s+Sea\s+Port\s*\(?\s*Nhava\s*Sheva\s*\/\s*Mundra\s*\)?/gi, '')
    .replace(/Nhava\s*Sheva\s*\/\s*Mundra(?:\s*,\s*India)?/gi, '')
    .trim();
  const remarksText = Array.isArray(c.remarks)
    ? c.remarks
        .filter((r: any) => !/^\[Predicted\b|^\[Tracking Agent Auto-Update\]/i.test(String(r?.remarks || '')))
        .map((r: any) => r.remarks || '')
        .join(' ')
    : '';
  const jsonShippedTo = String(c.jsonCargoData?.shipped_to || '').trim();
  const ldbOrg = ldbData?.found && !ldbData.staleVoyageFiltered ? ldbData.orgName || '' : '';
  const storedPortCode = String(c.portCode || '').trim().toUpperCase();
  const liveSeaText = String(livePorts?.seaLocation || '').toUpperCase();
  const liveDryText = String(livePorts?.dryLocation || '').toUpperCase();

  const explicitSeaKey =
    detectSeaPortKey(ldbOrg) ||
    detectSeaPortKey(liveSeaText) ||
    detectSeaPortKey(shippedTo) ||
    detectSeaPortKey(jsonShippedTo) ||
    detectSeaPortKey(storedPortCode) ||
    detectSeaPortKey(remarksText);

  const dynamicSeaFallback = !explicitSeaKey
    ? lookupOrInferPortSync(ldbOrg || liveSeaText || shippedTo.split(/➔|->/)[0] || jsonShippedTo, 'SEA_PORT')
    : null;
  const seaKey = explicitSeaKey || 'MUNDRA';

  const seaPort = dynamicSeaFallback
    ? dynamicSeaFallback.displayName
    : seaKey === 'NHAVA_SHEVA'
    ? 'Nhava Sheva Port (JNPT, Mumbai)'
    : seaKey === 'PIPAVAV'
    ? 'Pipavav Port (Gujarat)'
    : seaKey === 'HAZIRA'
    ? 'Hazira Port (Gujarat)'
    : seaKey === 'CHENNAI'
    ? 'Chennai Port'
    : seaKey === 'KOLKATA'
    ? 'Kolkata Port'
    : SEA_PORT_DEFINITIONS[seaKey]?.label || 'Mundra Port (Gujarat)';
  const seaPortCode = dynamicSeaFallback?.customsCode || SEA_PORT_DEFINITIONS[seaKey]?.customsCode || 'INMUN1';

  const allDryText = `${liveDryText} ${shippedTo} ${jsonShippedTo} ${ldbOrg} ${storedPortCode} ${remarksText}`.toUpperCase();
  const dryKey =
    detectDryPortKey(ldbOrg) ||
    detectDryPortKey(liveDryText) ||
    detectDryPortKey(shippedTo) ||
    detectDryPortKey(jsonShippedTo) ||
    detectDryPortKey(storedPortCode) ||
    detectDryPortKey(remarksText);
  const dynamicDryFallback = !dryKey
    ? lookupOrInferPortSync(
        liveDryText ||
          (shippedTo.includes('➔') || shippedTo.includes('->') ? shippedTo.split(/➔|->/).slice(-1)[0] : ''),
        'DRY_PORT'
      )
    : null;

  let dryPort = '';
  let dryPortCode = dryKey ? DRY_PORT_DEFINITIONS[dryKey]?.customsCode || 'INTKD6' : 'INCML6';
  if (dryKey === 'KATHUWAS' || allDryText.includes('KATHUWAS') || allDryText.includes('NEEMRANA') || allDryText.includes('KHATUWAS')) {
    dryPort = 'ICD Kathuwas / Neemrana (PFT CONCOR, RJ)';
    dryPortCode = 'INCML6';
  } else if (dryKey === 'LONI' || allDryText.includes('LONI') || allDryText.includes('GHAZIABAD')) {
    dryPort = 'ICD Loni / Ghaziabad (UP)';
    dryPortCode = 'INLON6';
  } else if (dryKey === 'DADRI' || allDryText.includes('DADRI')) {
    dryPort = 'ICD Dadri (Noida / UP)';
    dryPortCode = 'INDER6';
  } else if (dryKey === 'PATPARGANJ' || allDryText.includes('PATPARGANJ') || allDryText.includes('PPG')) {
    dryPort = 'ICD Patparganj (Delhi)';
    dryPortCode = 'INPPG6';
  } else if (dryKey === 'TUGHLAKABAD' || allDryText.includes('TUGHLAKABAD') || allDryText.includes('TKD')) {
    dryPort = 'ICD Tughlakabad (TKD, Delhi)';
    dryPortCode = 'INTKD6';
  } else if (dryKey === 'GARHI_HARSARU' || allDryText.includes('GARHI') || allDryText.includes('HARSARU')) {
    dryPort = 'ICD Garhi Harsaru (Gurgaon / Haryana)';
    dryPortCode = 'INGHR6';
  } else if (dryKey === 'ACTL_FARIDABAD' || allDryText.includes('ACTL') || allDryText.includes('FARIDABAD') || allDryText.includes('PALWAL')) {
    dryPort = 'ICD ACTL Faridabad / Palwal';
    dryPortCode = 'INBVC6';
  } else if (allDryText.includes('NEW DABLA') || allDryText.includes('MAHENDRAGARH') || allDryText.includes('DABLA')) {
    dryPort = 'ICD New Dabla / Mahendragarh (Haryana)';
  } else if (allDryText.includes('CHITROD')) {
    dryPort = 'Chitrod Rail Hub (Ahmedabad Division)';
  } else if (dryKey === 'SANAND' || allDryText.includes('SANAND')) {
    dryPort = 'ICD Sanand / Thar (Ahmedabad)';
    dryPortCode = 'INSND6';
  } else if (dryKey === 'LUDHIANA' || allDryText.includes('LUDHIANA') || allDryText.includes('DHANDE')) {
    dryPort = 'ICD Dhandari Kalan / Ludhiana (Punjab)';
    dryPortCode = 'INLDH6';
  } else if (dynamicDryFallback) {
    dryPort = dynamicDryFallback.displayName;
    dryPortCode = dynamicDryFallback.customsCode;
  } else if (ldbData?.statusType === 'RAIL_OUT' && ldbData.orgName) {
    dryPort = `Rail Hub (${ldbData.orgName})`;
  } else if (shippedTo && !shippedTo.toUpperCase().includes('PORT') && !shippedTo.toUpperCase().includes('INDIA')) {
    dryPort = `Dry Port (${shippedTo})`;
  } else {
    dryPort = 'ICD Kathuwas / Neemrana (PFT CONCOR, RJ)';
    dryPortCode = 'INCML6';
  }

  const todayYmd = getTodayIstYmd();
  const portYmd = normalizeDateToYmd(c.portDate || c.rawEta || '');
  const hasReachedPortOrRail =
    ldbData?.statusType === 'RAIL_OUT' ||
    ldbData?.statusType === 'SEA_PORT' ||
    Boolean(portYmd && portYmd <= todayYmd);
  const fullRoute = hasReachedPortOrRail
    ? `${seaPort} ➔ Rail Out (CONCOR) ➔ ${dryPort}`
    : `${seaPort} (Sea Transit) ➔ ${dryPort}`;
  return { seaPort, dryPort, fullRoute, seaPortCode, dryPortCode };
}

function resolveOperatingCarrier(rawNumber: string, dbCarrier: string): string {
  const num = rawNumber.toUpperCase();
  const carrier = (dbCarrier || '').toUpperCase().trim();
  if (num.startsWith('CMAU')) return 'CMA CGM';
  if (num.startsWith('GESU')) return carrier === 'SEACO' ? 'CMA CGM (Seaco)' : (carrier || 'CMA CGM');
  if (num.startsWith('FFAU')) return carrier === 'FLORENS' ? 'COSCO (Florens)' : (carrier || 'COSCO');
  if (num.startsWith('BEAU')) return carrier === 'BEACON' ? 'MSC (Beacon)' : (carrier || 'MSC');
  if (num.startsWith('MSCU') || num.startsWith('MEDU')) return 'MSC';
  if (num.startsWith('MAEU') || num.startsWith('MSKU')) return 'MAERSK';
  if (num.startsWith('COSU') || num.startsWith('CSGU')) return 'COSCO';
  if (num.startsWith('OOLU') || num.startsWith('OOCU')) return 'OOCL';
  if (num.startsWith('ONEU')) return 'ONE';
  if (num.startsWith('HMMU') || num.startsWith('HDMU') || num.startsWith('KOCU')) return 'HMM';
  return carrier || 'CMA CGM';
}

function diffCalendarDays(later?: string, earlier?: string): number {
  if (!later || !earlier) return 0;
  const d1 = new Date(later.slice(0, 10));
  const d2 = new Date(earlier.slice(0, 10));
  if (isNaN(d1.getTime()) || isNaN(d2.getTime())) return 0;
  return Math.round((d1.getTime() - d2.getTime()) / 86400000);
}

/**
 * Directly persists Agent-calculated Port Date, Dry Port Date, ETA, status,
 * milestone remarks, daily change entry, and EditLog audit record into DB without confirmation.
 */
async function persistAgentUpdateToDb(params: {
  containerDocLean: any;
  resolvedPortDate: string;
  resolvedRailOutDate?: string;
  suggestedDestDate: string;
  suggestedEta: string;
  internalEta?: string;
  liveLocation?: string;
  stageTrackingMeta?: Record<string, any>;
  reconciliationNote: string;
  agentLoadDate: string;
  agentChinaClearanceDate?: string;
  resolvedShippedFrom?: string;
  resolvedShippedTo?: string;
  resolvedPortCode?: string;
  resolvedVesselName?: string;
  resolvedBlNumber?: string;
  agentCarrier: string;
  timelineRemarks: Array<{ date: string; remark: string }>;
  agentThrough?: string;
  now: Date;
}): Promise<{
  autoSavedToDb: boolean;
  computedStatus: string;
  currentDbPortDate: string;
  currentDbEta: string;
  prevDbPortDate: string;
  prevDbEta: string;
  dailyChange: IAgentTrackResult['dailyChange'];
  recentDailyChanges: IAgentTrackResult['recentDailyChanges'];
}> {
  const {
    containerDocLean: c,
    resolvedPortDate,
    resolvedRailOutDate,
    suggestedDestDate,
    suggestedEta,
    internalEta,
    liveLocation,
    stageTrackingMeta,
    reconciliationNote,
    agentLoadDate,
    agentChinaClearanceDate,
    resolvedShippedFrom,
    resolvedShippedTo,
    resolvedPortCode,
    resolvedVesselName,
    resolvedBlNumber,
    agentCarrier,
    timelineRemarks,
    agentThrough,
    now,
  } = params;

  const todayIst = getTodayIstYmd();
  const humanEtaLock = getHumanEtaLockStatus(c, now);

  const storedLoadDate = normalizeDateToYmd(c.loadingDate || c.startDate);
  const storedChinaClearance = normalizeDateToYmd((c as any).chinaClearanceDate);
  const storedPortDate = normalizeDateToYmd(c.portDate);
  const storedRawEta = normalizeDateToYmd(c.rawEta);
  const storedRailOut = normalizeDateToYmd(c.railOutDate);
  const storedDestDate = normalizeDateToYmd(c.destinationDate);
  const storedEta = normalizeDateToYmd(c.eta);

  const prevLoad = storedLoadDate || 'Pending';
  const prevChinaClear = storedChinaClearance || storedLoadDate || 'Pending';
  const prevPort = storedPortDate || storedRawEta || 'Pending';
  const prevRail = storedRailOut || 'Pending';
  const prevDest = storedDestDate || 'Pending';
  const prevEta = storedEta || prevDest || 'Pending';

  const dueExtensionOverride =
    !c.isDelivered &&
    !normalizeDateToYmd(c.deliveryDate) &&
    !normalizeDateToYmd(c.oocDate) &&
    !normalizeDateToYmd(c.gateOutDate) &&
    (!prevEta || prevEta === 'Pending' || prevEta <= todayIst) &&
    Boolean(normalizeDateToYmd(suggestedEta) && normalizeDateToYmd(suggestedEta) > todayIst);

  const allowOverwriteDatesForHeal = Boolean(
    humanEtaLock.isLocked &&
      ((storedPortDate && storedLoadDate && storedPortDate < storedLoadDate) ||
        (storedDestDate && storedPortDate && storedDestDate < storedPortDate))
  );

  const newLoad = normalizeDateToYmd(agentLoadDate) || (storedLoadDate && storedLoadDate <= todayIst ? storedLoadDate : '');
  const newChinaClear = normalizeDateToYmd(agentChinaClearanceDate) || storedChinaClearance || newLoad || '';
  const newPort =
    humanEtaLock.isLocked && !allowOverwriteDatesForHeal
      ? prevPort
      : normalizeDateToYmd(resolvedPortDate) || (prevPort !== 'Pending' ? prevPort : 'Pending');
  const newRail =
    humanEtaLock.isLocked && !allowOverwriteDatesForHeal
      ? storedRailOut
      : normalizeDateToYmd(resolvedRailOutDate) || '';
  const newDest =
    humanEtaLock.isLocked && !allowOverwriteDatesForHeal
      ? prevDest
      : normalizeDateToYmd(suggestedDestDate) || (prevDest !== 'Pending' ? prevDest : 'Pending');
  const newEta =
    humanEtaLock.isLocked && !dueExtensionOverride
      ? prevEta
      : normalizeDateToYmd(suggestedEta) || (prevEta !== 'Pending' ? prevEta : 'Pending');

  const loadChanged = Boolean(newLoad && newLoad !== storedLoadDate);
  const chinaClearChanged = Boolean(newChinaClear && newChinaClear !== storedChinaClearance);
  const portChanged = (!humanEtaLock.isLocked || allowOverwriteDatesForHeal) && newPort !== 'Pending' && (newPort !== storedPortDate || newPort !== storedRawEta);
  // IMPORTANT: Also detect when an invalid/stale storedRailOut must be cleared (`newRail === '' && storedRailOut !== ''`)!
  const railChanged = (!humanEtaLock.isLocked || allowOverwriteDatesForHeal) && newRail !== storedRailOut;
  const destChanged = (!humanEtaLock.isLocked || allowOverwriteDatesForHeal) && newDest !== 'Pending' && newDest !== storedDestDate;
  const etaChanged = (!humanEtaLock.isLocked || dueExtensionOverride) && newEta !== 'Pending' && hasActualEtaChange(storedEta, newEta);
  const internalEtaDirty = Boolean(
    internalEta && internalEta !== 'Pending' && normalizeDateToYmd(c.internalEta) !== normalizeDateToYmd(internalEta)
  );
  const anyDateChanged = loadChanged || chinaClearChanged || portChanged || railChanged || destChanged || etaChanged || internalEtaDirty;

  const computedStatus = computeContainerStatus({
    container: c.container,
    containerNumber: c.containerNumber,
    isDelivered: c.isDelivered,
    deliveryDate: c.deliveryDate,
    status: c.status,
    destinationDate: newDest !== 'Pending' ? newDest : c.destinationDate,
    eta: newEta !== 'Pending' ? newEta : c.eta,
    rawEta: newPort !== 'Pending' ? newPort : c.rawEta,
    portDate: newPort !== 'Pending' ? newPort : c.portDate,
    shippedTo: c.shippedTo,
    remarks: c.remarks,
  }).status;

  let existingDailyChanges: any[] = Array.isArray(c.dailyChanges) ? [...c.dailyChanges] : [];
  let prevDbPortForDisplay = prevPort;
  let prevDbEtaForDisplay = prevEta;
  let savedToDb = false;

  try {
    const containerDoc = await Container.findById(c._id);
    if (containerDoc) {
      if (!Array.isArray(containerDoc.remarks)) {
        containerDoc.remarks = [];
      }
      if (!Array.isArray((containerDoc as any).dailyChanges)) {
        (containerDoc as any).dailyChanges = [];
      }

      let modifiedDoc = false;

      // 1. Prune outdated `[Predicted ...]` timeline remarks whose dates shifted, then append fresh milestone remarks
      if (anyDateChanged && Array.isArray(containerDoc.remarks) && timelineRemarks.length > 0) {
        const freshPredictedKeys = new Set(
          timelineRemarks
            .filter((tr) => /^\[Predicted\b/i.test(tr.remark))
            .map((tr) => `${tr.date}::${tr.remark}`)
        );
        const pruned = containerDoc.remarks.filter((existing: any) => {
          const txt = String(existing?.remarks || '');
          if (!/^\[Predicted\b/i.test(txt)) return true;
          return freshPredictedKeys.has(`${existing?.date || ''}::${txt}`);
        });
        if (pruned.length !== containerDoc.remarks.length) {
          containerDoc.remarks = pruned as any;
          modifiedDoc = true;
        }
      }

      for (const r of timelineRemarks) {
        const exists = containerDoc.remarks.some((existing: any) => existing.date === r.date && existing.remarks === r.remark);
        if (!exists) {
          containerDoc.remarks.push({
            date: r.date,
            remarks: r.remark,
            createdAt: now,
            createdBy: 'Tracking Agent (Timeline)',
          });
          modifiedDoc = true;
        }
      }

      // 2. Direct DB save of Loading Date, Port Date, Rail-Out Date, Dry Port Date, and ETA without confirmation
      if (anyDateChanged) {
        if (loadChanged && newLoad) {
          containerDoc.loadingDate = newLoad;
          containerDoc.startDate = newLoad;
        }
        if (chinaClearChanged && newChinaClear) {
          (containerDoc as any).chinaClearanceDate = newChinaClear;
        }
        if (portChanged) {
          containerDoc.portDate = newPort;
          containerDoc.rawEta = newPort;
        }
        if (railChanged) {
          containerDoc.railOutDate = newRail;
        }
        if (destChanged) {
          containerDoc.destinationDate = newDest;
        }
        if (etaChanged) {
          if (prevEta && prevEta !== 'Pending') {
            containerDoc.previousEta = prevEta;
          }
          containerDoc.eta = newEta;
        }
        if (
          (!humanEtaLock.isLocked || dueExtensionOverride || allowOverwriteDatesForHeal || (containerDoc.internalEta && containerDoc.internalEta <= todayIst)) &&
          internalEta &&
          internalEta !== 'Pending' &&
          containerDoc.internalEta !== internalEta
        ) {
          containerDoc.internalEta = internalEta;
          modifiedDoc = true;
        }
        if (!humanEtaLock.isLocked || dueExtensionOverride) {
          containerDoc.etaUpdatedAt = now;
          containerDoc.lastModifiedBy = 'Tracking Agent (Auto)';
          containerDoc.lastModifiedByRole = 'agent';
        }
        containerDoc.etaChangeMessage = reconciliationNote || `Agent auto-updated Port: ${prevPort} -> ${newPort}, ETA: ${prevEta} -> ${newEta}`;

        // Clear expired legacy anchor lock once 7-day human ETA protection has elapsed
        if (!humanEtaLock.isLocked && (containerDoc.stageTrackingMeta as any)?.userAnchorLocked) {
          containerDoc.stageTrackingMeta = {
            ...(containerDoc.stageTrackingMeta || {}),
            userAnchorLocked: false,
            humanLockExpiredUnlockedAt: now.toISOString(),
          };
          containerDoc.markModified('stageTrackingMeta');
        }

        // Log exact date change inside Container Remarks with old date -> new date & reason
        const fmt = (d: string) => (d && d !== 'Pending' ? (formatGlobalDate(d) || d) : 'Pending');
        const changeParts: string[] = [];
        if (loadChanged && newLoad) changeParts.push(`Load Date: ${fmt(prevLoad)} ➔ ${fmt(newLoad)}`);
        if (chinaClearChanged && newChinaClear) changeParts.push(`China Clearance: ${fmt(prevChinaClear)} ➔ ${fmt(newChinaClear)}`);
        if (portChanged) changeParts.push(`Port Date: ${fmt(prevPort)} ➔ ${fmt(newPort)}`);
        if (railChanged) changeParts.push(`Rail Out: ${fmt(prevRail)} ➔ ${newRail ? fmt(newRail) : 'Cleared (At Sea)'}`);
        if (destChanged) changeParts.push(`Dry Port: ${fmt(prevDest)} ➔ ${fmt(newDest)}`);
        if (etaChanged) changeParts.push(`ETA: ${fmt(prevEta)} ➔ ${fmt(newEta)}`);
        const reasonStr = reconciliationNote || 'Carrier/LDB & Distance-based Route Recalibration';
        const changeLogRemark = `[Tracking Agent Auto-Update] ${changeParts.join(' | ')} | Reason: ${reasonStr}`;

        const alreadyLoggedSame = containerDoc.remarks.some(
          (r: any) => r.date === todayIst && r.remarks === changeLogRemark
        );
        if (!alreadyLoggedSame) {
          containerDoc.remarks.push({
            date: todayIst,
            remarks: changeLogRemark,
            createdAt: now,
            createdBy: 'Tracking Agent (Auto-Update)',
          });
        }

        const etaAuditRemark = etaChanged
          ? buildEtaAuditRemark({
              prevEta,
              newEta,
              changedBy: 'Tracking Agent (Auto)',
              changedByRole: 'agent',
              through: agentThrough || 'Tracking Agent Auto-Update',
              at: now,
              extraNote: humanEtaLock.reason === 'HUMAN_LOCK_EXPIRED' ? 'Auto-updated after 7-day human ETA lock expiry' : undefined,
            })
          : null;
        if (etaAuditRemark) {
          const alreadyLoggedAudit = containerDoc.remarks.some(
            (r: any) => r.remarks === etaAuditRemark.remarks
          );
          if (!alreadyLoggedAudit) {
            containerDoc.remarks.push(etaAuditRemark);
          }
        }

        // Upsert today's dailyChanges entry only when an actual date value changed vs previous value
        const actualCalendarChanged =
          (newPort !== 'Pending' && prevPort !== newPort) ||
          (newDest !== 'Pending' && prevDest !== newDest) ||
          (newEta !== 'Pending' && prevEta !== newEta);
        if (actualCalendarChanged) {
          const dailyList: any[] = (containerDoc as any).dailyChanges;
          const todayIdx = dailyList.findIndex((d: any) => d.date === todayIst);
          if (todayIdx >= 0) {
            dailyList[todayIdx] = {
              ...dailyList[todayIdx],
              changedAt: now,
              source: 'Tracking Agent (Auto)',
              newPortDate: newPort,
              newDestDate: newDest,
              newEta: newEta,
              note: changeParts.join(' | '),
            };
          } else {
            dailyList.push({
              date: todayIst,
              changedAt: now,
              source: 'Tracking Agent (Auto)',
              prevPortDate: prevPort,
              newPortDate: newPort,
              prevDestDate: prevDest,
              newDestDate: newDest,
              prevEta: prevEta,
              newEta: newEta,
              note: changeParts.join(' | '),
            });
          }
          if (dailyList.length > 30) {
            (containerDoc as any).dailyChanges = dailyList.slice(-30);
          }
          containerDoc.markModified('dailyChanges');
        }
        modifiedDoc = true;
      }

      if (containerDoc.status !== computedStatus) {
        containerDoc.status = computedStatus;
        modifiedDoc = true;
      }

      if (!normalizeDateToYmd(containerDoc.loadingDate) && agentLoadDate) {
        containerDoc.loadingDate = agentLoadDate;
        containerDoc.startDate = agentLoadDate;
        modifiedDoc = true;
      }

      if ((!containerDoc.shippingLine || containerDoc.shippingLine === '—') && agentCarrier) {
        containerDoc.shippingLine = agentCarrier;
        modifiedDoc = true;
      }

      if (resolvedShippedFrom && (!containerDoc.shippedFrom || /^(China Port|YW, China|GZ, China)$/i.test(containerDoc.shippedFrom))) {
        if (containerDoc.shippedFrom !== resolvedShippedFrom) {
          containerDoc.shippedFrom = resolvedShippedFrom;
          modifiedDoc = true;
        }
      }
      if (
        resolvedShippedTo &&
        (!containerDoc.shippedTo ||
          /^(India Port|Nhava Sheva \/ Mundra, India|Gateway Sea Port.*)$/i.test(String(containerDoc.shippedTo).trim()))
      ) {
        if (containerDoc.shippedTo !== resolvedShippedTo) {
          containerDoc.shippedTo = resolvedShippedTo;
          modifiedDoc = true;
        }
      }
      if (resolvedPortCode && containerDoc.portCode !== resolvedPortCode) {
        // Update portCode when empty or when upgrading a mismatched Sea Port code (ending in '1') to carrier-verified Sea Port code
        const curCode = String(containerDoc.portCode || '').trim().toUpperCase();
        if (!curCode || (/1$/.test(curCode) && /1$/.test(resolvedPortCode))) {
          containerDoc.portCode = resolvedPortCode;
          modifiedDoc = true;
        }
      }
      if (resolvedVesselName && containerDoc.vesselName !== resolvedVesselName) {
        containerDoc.vesselName = resolvedVesselName;
        modifiedDoc = true;
      }
      if (resolvedBlNumber && (!containerDoc.blNumber || containerDoc.blNumber === '—')) {
        containerDoc.blNumber = resolvedBlNumber;
        modifiedDoc = true;
      }

      if (liveLocation && containerDoc.currentLocation !== liveLocation) {
        containerDoc.currentLocation = liveLocation;
        modifiedDoc = true;
      }

      if (stageTrackingMeta) {
        const prevMeta: any = (containerDoc as any).stageTrackingMeta || {};
        const prevStages: any = prevMeta.stages || {};
        const nextStages: Record<string, any> = {};
        for (const [sKey, sVal] of Object.entries(stageTrackingMeta.stages || {})) {
          const nextObj: any = { ...(sVal as any) };
          const oldObj: any = prevStages[sKey];
          if (oldObj && oldObj.dateYmd && nextObj.dateYmd && oldObj.dateYmd !== nextObj.dateYmd) {
            nextObj.lastChangedAt = now.toISOString();
            nextObj.previousDate = oldObj.dateYmd;
          } else if (oldObj?.lastChangedAt && !nextObj.lastChangedAt) {
            nextObj.lastChangedAt = oldObj.lastChangedAt;
            nextObj.previousDate = oldObj.previousDate || '';
          }
          nextObj.lastCheckedAt = now.toISOString();
          if (anyDateChanged || !oldObj?.lastUpdatedAt) {
            nextObj.lastUpdatedAt = now.toISOString();
          } else {
            nextObj.lastUpdatedAt = oldObj.lastUpdatedAt;
          }
          nextStages[sKey] = nextObj;
        }
        (containerDoc as any).stageTrackingMeta = {
          ...prevMeta,
          ...stageTrackingMeta,
          findTeuSnapshot: stageTrackingMeta.findTeuSnapshot || prevMeta.findTeuSnapshot,
          hmmSnapshot: stageTrackingMeta.hmmSnapshot || prevMeta.hmmSnapshot,
          lastCheckedAt: now.toISOString(),
          lastUpdatedAt: anyDateChanged ? now.toISOString() : (prevMeta.lastUpdatedAt || now.toISOString()),
          stages: nextStages,
        };
        containerDoc.markModified('stageTrackingMeta');
        containerDoc.boeLastTrackedAt = now;
        modifiedDoc = true;
      }

      if (modifiedDoc) {
        containerDoc.markModified('remarks');
        await containerDoc.save();
        savedToDb = true;
      }
      existingDailyChanges = Array.isArray((containerDoc as any).dailyChanges)
        ? (containerDoc as any).dailyChanges
        : existingDailyChanges;
    }

    // 3. Sync Shipment documents & EditLog when dates or status changed
    if (anyDateChanged || c.status !== computedStatus) {
      const shipmentUpdates: Record<string, any> = {
        status: computedStatus,
      };
      if (loadChanged && newLoad) {
        shipmentUpdates.loadingDate = newLoad;
        shipmentUpdates.startDate = newLoad;
      }
      if (portChanged) {
        shipmentUpdates.portDate = newPort;
        shipmentUpdates.rawEta = newPort;
      }
      if (destChanged) {
        shipmentUpdates.destinationDate = newDest;
      }
      if (etaChanged) {
        if (prevEta && prevEta !== 'Pending') shipmentUpdates.previousEta = prevEta;
        shipmentUpdates.eta = newEta;
        shipmentUpdates.etaUpdatedAt = now;
        shipmentUpdates.etaChangeMessage = reconciliationNote || `Agent auto-updated ETA from ${prevEta} to ${newEta}`;
      }

      const shipmentEtaAuditRemark = etaChanged
        ? buildEtaAuditRemark({
            prevEta,
            newEta,
            changedBy: 'Tracking Agent (Auto)',
            changedByRole: 'agent',
            through: agentThrough || 'Tracking Agent Auto-Update',
            at: now,
            extraNote: humanEtaLock.reason === 'HUMAN_LOCK_EXPIRED' ? 'Auto-updated after 7-day human ETA lock expiry' : undefined,
          })
        : null;

      const containerRegex = new RegExp(`^${String(c.container || '').trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i');
      await Shipment.updateMany(
        {
          $or: [
            { container: containerRegex },
            ...(c.containerNumber
              ? [{ containerNumber: new RegExp(`^${String(c.containerNumber).trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i') }]
              : []),
          ],
        },
        shipmentEtaAuditRemark
          ? { $set: shipmentUpdates, $push: { containerRemarks: shipmentEtaAuditRemark } }
          : { $set: shipmentUpdates }
      ).catch((err) => console.error('[TrackingAgent] Auto Shipment sync error:', err));

      if (anyDateChanged) {
        await invalidateContainerCache(c.container).catch(() => {});
        if (c.containerNumber) {
          await invalidateContainerCache(c.containerNumber).catch(() => {});
        }
        await recordEditLog(null, {
          action: 'UPDATE',
          entityType: 'Container',
          entityId: String(c.container || c._id),
          username: 'Tracking Agent (Auto)',
          role: 'agent',
          description: `Agent auto-updated ${c.container}: Port Date ${prevPort} -> ${newPort}, ETA ${prevEta} -> ${newEta}`,
          details: {
            container: c.container,
            containerNumber: c.containerNumber,
            prevPortDate: prevPort,
            newPortDate: newPort,
            prevDestDate: prevDest,
            newDestDate: newDest,
            prevEta,
            newEta,
            note: reconciliationNote,
          },
        }).catch(() => {});
      }
    }
  } catch (err) {
    console.error('[TrackingAgent] Direct DB auto-save error for', c.container, err);
  }

  const todayEntry = existingDailyChanges.find((d: any) => d.date === todayIst) || null;
  if (todayEntry) {
    prevDbPortForDisplay = todayEntry.prevPortDate || prevPort;
    prevDbEtaForDisplay = todayEntry.prevEta || prevEta;
  }

  const dailyChange: IAgentTrackResult['dailyChange'] = todayEntry
    ? {
        date: todayIst,
        changedToday:
          todayEntry.prevPortDate !== todayEntry.newPortDate ||
          todayEntry.prevEta !== todayEntry.newEta,
        portDateChanged: todayEntry.prevPortDate !== todayEntry.newPortDate,
        etaChanged: todayEntry.prevEta !== todayEntry.newEta,
        prevPortDate: todayEntry.prevPortDate || 'Pending',
        newPortDate: todayEntry.newPortDate || newPort,
        prevEta: todayEntry.prevEta || 'Pending',
        newEta: todayEntry.newEta || newEta,
        portDiffDays: diffCalendarDays(todayEntry.newPortDate, todayEntry.prevPortDate),
        etaDiffDays: diffCalendarDays(todayEntry.newEta, todayEntry.prevEta),
        note: todayEntry.note || '',
      }
    : null;

  return {
    autoSavedToDb: savedToDb || anyDateChanged,
    computedStatus,
    currentDbPortDate: newPort !== 'Pending' ? newPort : prevPort,
    currentDbEta: newEta !== 'Pending' ? newEta : prevEta,
    prevDbPortDate: prevDbPortForDisplay,
    prevDbEta: prevDbEtaForDisplay,
    dailyChange,
    recentDailyChanges: [...existingDailyChanges].reverse().slice(0, 7),
  };
}

/**
 * Shared single-container tracking processor used by both batch `runContainerTrackingAgent` and `trackSingleContainer`.
 * - Resolves Loading Date & Port Date safely (without clobbering real 14d carrier port dates)
 * - Runs ML Error Audit; if ML finds an error, Agent automatically updates its ETA calculation method
 * - Persists Port Date, Dry Port Date, ETA, remarks, dailyChanges, and Shipment sync directly to DB
 */
async function processSingleContainerTracking(params: {
  c: any;
  now: Date;
  histStats: any;
  newsCtx: any;
  bypassLdbCache?: boolean;
  agentThrough?: string;
  failures: Array<{ containerNumber: string; internalContainer: string; reason: string; timestamp: Date }>;
}): Promise<IAgentTrackResult | null> {
  const { c, now, histStats, newsCtx, bypassLdbCache, agentThrough, failures } = params;
  const rawNumber = (c.containerNumber || '').trim().toUpperCase();
  if (!rawNumber || rawNumber.length < 8) return null;

  try {
    // Shipping Line Persistence: DB shipping line is always accurate when present
    const dbCarrier = (c.shippingLine || '').trim().toUpperCase();
    const hasExistingCarrier = dbCarrier !== '' && dbCarrier !== '—' && dbCarrier !== 'DEFAULT';
    const agentCarrier = hasExistingCarrier ? c.shippingLine.trim() : resolveOperatingCarrier(rawNumber, dbCarrier || 'MSC');

    // Stage 1 (Loading Date) vs Stage 2 (China Clearance / Port Vessel Departure Date):
    // - `agentLoadDate` = when the container was actually loaded / dispatched at warehouse or origin (`<= todayIstYmd`)
    //   NEVER allow a future vessel sailing ETD (`> todayIstYmd`) to overwrite `loadingDate`!
    // - `agentChinaClearanceDate` = when the container clears China export port & departs on vessel (ATD or scheduled ETD)
    const todayIstNow = getTodayIstYmd();
    const planCreationDate = c.allottedActualAt || c.createdAt ? new Date(c.allottedActualAt || c.createdAt) : null;

    const dbLoadDate = (c.loadingDate || c.startDate || '').trim();
    const normalizedDbLoad = normalizeDateToYmd(dbLoadDate);
    let agentLoadDate = normalizedDbLoad && normalizedDbLoad <= todayIstNow ? normalizedDbLoad : '';
    if (!agentLoadDate) {
      // Recover true past loading date if DB loadingDate was empty or previously polluted by a future vessel ETD (> today)
      const prevMetaLoad =
        normalizeDateToYmd(c.stageTrackingMeta?.stages?.loading?.dateYmd) ||
        normalizeDateToYmd(c.stageTrackingMeta?.stages?.china?.previousDate);
      const pastLoadedRemark = Array.isArray(c.remarks)
        ? c.remarks
            .map((r: any) => (
              /Maal loaded/i.test(String(r?.remarks || '')) ? normalizeDateToYmd(r?.date) : ''
            ))
            .filter((d: string) => Boolean(d && d <= todayIstNow))
            .sort()[0] || ''
        : '';
      const ftOriginMove =
        normalizeDateToYmd(c.stageTrackingMeta?.findTeuSnapshot?.lastStatusDateYmd);
      if (ftOriginMove && ftOriginMove <= todayIstNow) {
        agentLoadDate = ftOriginMove;
      } else if (prevMetaLoad && prevMetaLoad <= todayIstNow) {
        agentLoadDate = prevMetaLoad;
      } else if (pastLoadedRemark) {
        agentLoadDate = pastLoadedRemark;
      } else if (planCreationDate && !isNaN(planCreationDate.getTime())) {
        const fallbackLoad = new Date(planCreationDate.getTime() - 2 * 86400000).toISOString().slice(0, 10);
        agentLoadDate = fallbackLoad <= todayIstNow ? fallbackLoad : todayIstNow;
      }
    }
    let agentChinaClearanceDate =
      normalizeDateToYmd((c as any).chinaClearanceDate) ||
      (normalizedDbLoad && normalizedDbLoad > todayIstNow ? normalizedDbLoad : '') ||
      agentLoadDate;

    let loadParsed = agentLoadDate ? parseReceiptDate(agentLoadDate) : null;
    let loadTime = loadParsed && !isNaN(loadParsed.getTime()) ? loadParsed.getTime() : 0;

    // Initial DB/Carrier Port Date candidate before 3-External-Websites & LDB verification
    const jcPortYmd = normalizeDateToYmd(c.jsonCargoData?.raw_carrier_eta || c.jsonCargoData?.eta_next_destination);
    let resolvedPortDate =
      normalizeDateToYmd(c.portDate) ||
      normalizeDateToYmd(c.rawEta) ||
      jcPortYmd;

    if (resolvedPortDate && loadTime) {
      const portParsed = parseReceiptDate(resolvedPortDate);
      const portTime = portParsed && !isNaN(portParsed.getTime()) ? portParsed.getTime() : NaN;
      const transitDays = !isNaN(portTime) ? Math.round((portTime - loadTime) / 86400000) : NaN;
      if (isNaN(portTime) || transitDays < 6) {
        resolvedPortDate = '';
      }
    }

    const rawCarrierUpper = (c.shippingLine || '').toUpperCase().trim();
    const isLessor = ['BEACON', 'FLORENS', 'SEACO', 'TRITON', 'TEXTAINER', 'TOUAX', 'CAI'].some((l) =>
      rawCarrierUpper.includes(l)
    );
    let lessorWarning: string | undefined;

    // ── STEP 1: TRACK 3 OTHER (EXTERNAL OCEAN / GLOBAL) WEBSITES FIRST ────────
    // Probes 3 distinct non-LDB portals first (Official Carrier Portal [e.g. HMM Official API] + Live FindTEU API + Track-Trace Global)
    const carrierVerifiedSched = c.stageTrackingMeta?.carrierVerifiedSchedule || null;
    const preLdbExternalCheck = await resolveMultiSiteEtaWithMl({
      containerNumber: rawNumber,
      shippingLine: agentCarrier,
      blNumber: c.blNumber,
      loadingDate: agentLoadDate || dbLoadDate,
      dbPortDate: resolvedPortDate || c.portDate,
      jsonCargoPortDate: jcPortYmd,
      isLessorBox: isLessor,
      probeWebsites: true,
      bypassCache: Boolean(bypassLdbCache),
      cachedFindTeuData: c.stageTrackingMeta?.findTeuSnapshot || null,
      cachedHmmData: c.stageTrackingMeta?.hmmSnapshot || null,
      carrierVerifiedSchedule: carrierVerifiedSched,
    }).catch(() => null);

    const liveHmm = preLdbExternalCheck?.liveHmmData || null;
    const liveFt = preLdbExternalCheck?.liveFindTeuData || null;
    const humanEtaLock = getHumanEtaLockStatus(c, now);
    const hasUserAnchorMeta = humanEtaLock.isLocked;
    const userAnchorPortYmd =
      normalizeDateToYmd(c.stageTrackingMeta?.userAnchorPortDate) ||
      normalizeDateToYmd(c.portDate || c.rawEta);
    const userAnchorEtaYmd =
      normalizeDateToYmd(c.stageTrackingMeta?.userAnchorEtaDate) ||
      normalizeDateToYmd(c.eta);
    const hasOperatorLockPre = humanEtaLock.isLocked;
    const liveOceanLastYmdPre =
      normalizeDateToYmd(liveHmm?.originDepartureYmd) ||
      normalizeDateToYmd(liveFt?.lastStatusDateYmd) ||
      '';
    const liveOceanLastLocPre = String(liveHmm?.lastMoveLocation || liveFt?.lastStatusLocation || '');
    const liveInChinaPre = Boolean(
      liveOceanLastYmdPre &&
        /china|shekou|nansha|ningbo|shanghai|qingdao|yantian|xiamen|los angeles/i.test(liveOceanLastLocPre) &&
        !/india|mundra|nhava|pipavav|chennai/i.test(liveOceanLastLocPre)
    );
    const carrierPodCandidate = normalizeDateToYmd(carrierVerifiedSched?.podEtaYmd);
    const isCarrierPodValid = Boolean(
      carrierPodCandidate &&
        (!agentLoadDate || carrierPodCandidate >= addFilingBufferDays(agentLoadDate, 6)) &&
        (!liveInChinaPre || !liveOceanLastYmdPre || carrierPodCandidate > liveOceanLastYmdPre)
    );
    if (resolvedPortDate && ((liveInChinaPre && resolvedPortDate <= liveOceanLastYmdPre) || (agentLoadDate && resolvedPortDate < addFilingBufferDays(agentLoadDate, 6)))) {
      resolvedPortDate = '';
    }
    if (hasUserAnchorMeta && userAnchorPortYmd && (!agentLoadDate || userAnchorPortYmd >= addFilingBufferDays(agentLoadDate, 6)) && (!liveInChinaPre || userAnchorPortYmd > liveOceanLastYmdPre)) {
      resolvedPortDate = userAnchorPortYmd;
    } else if (isCarrierPodValid) {
      resolvedPortDate = carrierPodCandidate;
    }

    const liveOceanToPortYmd =
      liveHmm?.dischargingPortArrivalYmd ||
      liveFt?.toPortDateYmd ||
      (isCarrierPodValid ? carrierPodCandidate : '') ||
      '';
    const liveOceanLastLoc =
      liveHmm?.lastMoveLocation ||
      liveFt?.lastStatusLocation ||
      String(carrierVerifiedSched?.location || '') ||
      '';
    const isStillAtSeaByLiveOcean = Boolean(
      (liveHmm?.found || liveFt?.found || carrierVerifiedSched?.podEtaYmd) &&
        (carrierVerifiedSched?.inChinaOrTransshipment ||
          (liveOceanToPortYmd && diffCalendarDays(liveOceanToPortYmd, todayIstNow) >= 2) ||
          (liveOceanLastLoc &&
            /CHINA|SINGAPORE|MALAYSIA|COLOMBO|PORT\s*KLANG|SHEKOU|NANSHA|NINGBO|SHANGHAI|QINGDAO|YANTIAN|XIAMEN/i.test(
              liveOceanLastLoc
            ) &&
            !/INDIA|MUNDRA|NHAVA|PIPAVAV|CHENNAI|HAZIRA/i.test(liveOceanLastLoc)))
    );

    // 1. Update Stage 1 (Actual Loading / Origin Dispatch Date — strictly <= todayIstNow!)
    if (!hasOperatorLockPre) {
      if (liveHmm?.found && liveHmm.originDepartureActual && liveHmm.originDepartureYmd && liveHmm.originDepartureYmd <= todayIstNow) {
        // When HMM official schedule confirms actual RED Origin Departure (e.g. 2026-12-15) and DB had future/empty/heuristic load date
        if (!normalizedDbLoad || normalizedDbLoad > todayIstNow || Math.abs(diffCalendarDays(liveHmm.originDepartureYmd, agentLoadDate)) <= 2) {
          agentLoadDate = liveHmm.originDepartureYmd;
        }
      } else if (liveFt?.found) {
        // Only treat FindTEU `fromDateYmd` as loadingDate if it is already in the PAST (`<= todayIstNow`) and earlier/fixing missing heuristic!
        if (liveFt.fromDateYmd && liveFt.fromDateYmd <= todayIstNow) {
          if (!agentLoadDate || Math.abs(diffCalendarDays(liveFt.fromDateYmd, agentLoadDate)) >= 2) {
            agentLoadDate = liveFt.fromDateYmd;
          }
        } else if (
          (!normalizedDbLoad || normalizedDbLoad > todayIstNow) &&
          liveFt.lastStatusDateYmd &&
          liveFt.lastStatusDateYmd <= todayIstNow &&
          /CHINA|NINGBO|NANSHA|SHEKOU|SHANGHAI|YANTIAN|QINGDAO|XIAMEN/i.test(liveFt.lastStatusLocation || '')
        ) {
          agentLoadDate = liveFt.lastStatusDateYmd;
        }
      }
    }
    loadParsed = agentLoadDate ? parseReceiptDate(agentLoadDate) : null;
    loadTime = loadParsed && !isNaN(loadParsed.getTime()) ? loadParsed.getTime() : 0;

    // 2. Update Stage 2 (China Port Clearance & Vessel Departure Date — can be actual ATD or future scheduled ETD!)
    if (liveHmm?.found && liveHmm.loadingPortDepartureYmd) {
      agentChinaClearanceDate = liveHmm.loadingPortDepartureYmd;
    } else if (liveFt?.found && liveFt.fromDateYmd) {
      agentChinaClearanceDate = liveFt.fromDateYmd;
    } else if (!agentChinaClearanceDate) {
      agentChinaClearanceDate = agentLoadDate;
    }
    const isChinaClearanceConfirmed =
      liveHmm?.found && liveHmm.loadingPortDepartureYmd && liveHmm.loadingPortDepartureActual !== undefined
        ? Boolean(liveHmm.loadingPortDepartureActual && agentChinaClearanceDate <= todayIstNow)
        : Boolean(agentChinaClearanceDate && agentChinaClearanceDate <= todayIstNow);

    // 3. Update Stage 3 (Indian Discharging Sea Port Arrival Date)
    if (!hasOperatorLockPre) {
      if (liveHmm?.found && liveHmm.dischargingPortArrivalYmd) {
        resolvedPortDate = liveHmm.dischargingPortArrivalYmd;
      } else if (liveFt?.found && liveFt.toPortDateYmd) {
        resolvedPortDate = liveFt.toPortDateYmd;
      } else if (isCarrierPodValid) {
        resolvedPortDate = carrierPodCandidate;
      }
    }

    // ── STEP 2: THEN TRACK INDIAN GOVT LDB GATISHAKTI (`ldb.co.in`) ───────────
    if (bypassLdbCache) {
      ldbCache.delete(rawNumber);
    }
    const rawLdbData = await fetchLdbTracking(rawNumber);
    const ldbData = isStillAtSeaByLiveOcean
      ? {
          found: false,
          statusType: 'PENDING' as const,
          staleVoyageFiltered: true,
          message: `Vessel in ocean/port transit (${liveOceanLastLoc || 'China'} -> ${liveOceanToPortYmd || resolvedPortDate}); filtered stale LDB record`,
        }
      : validateLdbForContainerVoyage(rawLdbData, {
          ...c,
          loadingDate: agentLoadDate || c.loadingDate,
          portDate: liveOceanToPortYmd || resolvedPortDate || c.portDate,
          remarks:
            liveOceanToPortYmd && diffCalendarDays(liveOceanToPortYmd, todayIstNow) > 2
              ? [...(c.remarks || []), { remarks: `[Operator Verified Ground-Truth] Live Carrier Ocean ETA ${liveOceanToPortYmd}` }]
              : c.remarks,
        });

    // Reconstruct verified actual Sea Port, Rail-Out, and Dry Port dates from LDB history & live LDB response
    const liveSeaLocationHint = liveHmm?.dischargingPortLocation || liveFt?.toLocation || carrierVerifiedSched?.podName || '';
    const liveDryLocationHint = liveHmm?.destinationLocation || carrierVerifiedSched?.hub || '';
    // Auto-discover & permanently store any unseen Indian Sea Port or Dry Port returned by live Carrier Website / FindTEU / LDB!
    await hydrateDynamicPortRegistry();
    if (liveSeaLocationHint) {
      await discoverAndPersistPortIfUnknown({
        rawLocationText: liveSeaLocationHint,
        expectedType: 'SEA_PORT',
        discoveredFrom: liveHmm?.dischargingPortLocation ? 'HMM Official Website' : 'FindTEU Live Portal',
      }).catch(() => null);
    }
    if (liveDryLocationHint) {
      await discoverAndPersistPortIfUnknown({
        rawLocationText: liveDryLocationHint,
        expectedType: 'DRY_PORT',
        discoveredFrom: 'HMM Official Website',
      }).catch(() => null);
    }
    if (ldbData?.found && ldbData.orgName) {
      await discoverAndPersistPortIfUnknown({
        rawLocationText: ldbData.orgName,
        expectedType: ldbData.statusType === 'RAIL_OUT' ? 'DRY_PORT' : 'SEA_PORT',
        latitude: ldbData.latitude ?? null,
        longitude: ldbData.longitude ?? null,
        discoveredFrom: 'Indian Govt LDB Gatishakti Live API',
      }).catch(() => null);
    }
    const { seaPort, dryPort, fullRoute, seaPortCode, dryPortCode } = resolvePorts(
      { ...c, portDate: resolvedPortDate || c.portDate },
      ldbData,
      { seaLocation: liveSeaLocationHint, dryLocation: liveDryLocationHint }
    );

    const minOceanIndiaYmd = [
      agentLoadDate ? addFilingBufferDays(agentLoadDate, 10) : '',
      liveInChinaPre && liveOceanLastYmdPre ? addFilingBufferDays(liveOceanLastYmdPre, 6) : '',
      liveOceanToPortYmd ? addFilingBufferDays(liveOceanToPortYmd, -3) : '',
    ]
      .filter(Boolean)
      .sort()
      .slice(-1)[0] || '';
    const hasStalePrePortRailOut = Boolean(
      (c.railOutDate && minOceanIndiaYmd && normalizeDateToYmd(c.railOutDate) < minOceanIndiaYmd && ldbData?.statusType !== 'RAIL_OUT') ||
        (liveOceanToPortYmd && c.railOutDate && normalizeDateToYmd(c.railOutDate) < liveOceanToPortYmd && ldbData?.statusType !== 'RAIL_OUT')
    );

    const rawReconstructed = reconstructActualVoyageMilestones({
      loadingDate: agentLoadDate || dbLoadDate,
      shippedTo: fullRoute,
      remarks: isStillAtSeaByLiveOcean ? [] : c.remarks,
      ldbData,
      existingPortDate: resolvedPortDate,
      existingRailOutDate: (isStillAtSeaByLiveOcean || hasStalePrePortRailOut) ? '' : c.railOutDate,
      existingDestDate: (isStillAtSeaByLiveOcean || hasStalePrePortRailOut) ? '' : c.destinationDate,
      minIndiaDateYmd: minOceanIndiaYmd || undefined,
    });
    const reconstructed = isStillAtSeaByLiveOcean
      ? {
          ...rawReconstructed,
          actualSeaPortDate: '',
          actualRailOutDate: '',
          actualDryPortDate: '',
        }
      : rawReconstructed;

    if (reconstructed.actualSeaPortDate && (!liveOceanToPortYmd || reconstructed.actualSeaPortDate >= addFilingBufferDays(liveOceanToPortYmd, -3) || ldbData?.statusType === 'RAIL_OUT')) {
      resolvedPortDate = reconstructed.actualSeaPortDate;
    } else if (liveOceanToPortYmd && (!resolvedPortDate || (minOceanIndiaYmd && resolvedPortDate < minOceanIndiaYmd))) {
      resolvedPortDate = liveOceanToPortYmd;
    }
    if (
      resolvedPortDate &&
      minOceanIndiaYmd &&
      resolvedPortDate.slice(0, 10) < minOceanIndiaYmd &&
      ldbData?.statusType !== 'RAIL_OUT'
    ) {
      resolvedPortDate = liveOceanToPortYmd && liveOceanToPortYmd >= minOceanIndiaYmd ? liveOceanToPortYmd : '';
    }
    const dbPortStr = c.shippedTo || c.destination || seaPort;

    // Finalize 4-Portal Fusion (3 External Websites + Stage-4 LDB Gatishakti)
    const multiSiteMl =
      (await resolveMultiSiteEtaWithMl({
        containerNumber: rawNumber,
        shippingLine: agentCarrier,
        blNumber: c.blNumber,
        loadingDate: agentLoadDate || dbLoadDate,
        dbPortDate: resolvedPortDate || c.portDate,
        jsonCargoPortDate: jcPortYmd,
        actualLdbSeaPortDate: reconstructed.actualSeaPortDate,
        ldbStatus: ldbData?.statusType,
        ldbOrgName: ldbData?.orgName,
        ldbFound: ldbData?.found,
        ldbStaleFiltered: Boolean(ldbData?.staleVoyageFiltered),
        isLessorBox: isLessor,
        probeWebsites: true,
        carrierVerifiedSchedule: carrierVerifiedSched,
      }).catch(() => preLdbExternalCheck)) || preLdbExternalCheck;

    if (!resolvedPortDate && multiSiteMl?.recoveredPortDateYmd) {
      resolvedPortDate = multiSiteMl.recoveredPortDateYmd;
    }

    const effectiveAgentCarrier =
      isLessor && multiSiteMl?.inferredCarrier
        ? `${multiSiteMl.inferredCarrier} (ML-Recovered)`
        : agentCarrier;

    if (isLessor) {
      lessorWarning = multiSiteMl?.inferredCarrier
        ? `Equipment Lessor Box (${c.shippingLine}) recovered via Multi-Site ML -> ${multiSiteMl.inferredCarrier}.`
        : `Equipment Lessor Box (${c.shippingLine}): Ocean carrier operating on China-to-India lane requires B/L verification.`;
      // Only log failure if Multi-Site ML could not infer an operating carrier
      if (!multiSiteMl?.inferredCarrier) {
        failures.push({
          containerNumber: rawNumber,
          internalContainer: c.container || 'CONT',
          reason: `Unverified Ocean Shipping Line: Database records container lessor (${c.shippingLine}) instead of ocean vessel line.`,
          timestamp: now,
        });
      }
    }

    const isPortalVerifiedPort = Boolean(
      liveHmm?.dischargingPortArrivalYmd || liveFt?.toPortDateYmd || reconstructed.actualSeaPortDate
    );

    // Run ML Audit & Prediction BEFORE finalizing Agent ETA so Agent updates its method if ML detects an error
    const preMlPred = predictProperEta(
      {
        ...c,
        loadingDate: agentLoadDate || dbLoadDate,
        shippingLine: agentCarrier,
        portDate: resolvedPortDate || c.portDate,
        rawEta: resolvedPortDate || c.rawEta,
        railOutDate: isStillAtSeaByLiveOcean ? '' : c.railOutDate,
      },
      histStats,
      newsCtx,
      {
        ldbStatusType: ldbData?.statusType,
        ldbOrgName: ldbData?.orgName,
        portalVerifiedPortDate: isPortalVerifiedPort,
      } as any
    );

    // Strictly follow user's clearance formula on top of search result:
    // - Sea Port Final Destination: Sea Port Date + 15 days
    // - Dry Port / ICD Destination: Dry Port Date + 10 days
    // ML analyzes data & only updates Agent's search/resolution method when an error is detected.
    let etaMethodUsed = 'PORTAL_SEARCH_STRICT_FORMULA';
    if (!resolvedPortDate) {
      if (preMlPred.mlCorrectedPortDate && preMlPred.mlCorrectedPortDate !== 'Pending') {
        resolvedPortDate = preMlPred.mlCorrectedPortDate;
        etaMethodUsed = preMlPred.mlRecommendedMethod || 'ML_HISTORICAL_OCEAN_BASELINE';
      } else {
        const baseDate = loadTime ? new Date(loadTime) : new Date(Date.now() - 10 * 86400000);
        resolvedPortDate = new Date(baseDate.getTime() + 22 * 86400000).toISOString().slice(0, 10);
      }
    }
    if (
      resolvedPortDate &&
      minOceanIndiaYmd &&
      resolvedPortDate.slice(0, 10) < minOceanIndiaYmd &&
      ldbData?.statusType !== 'RAIL_OUT'
    ) {
      resolvedPortDate = addFilingBufferDays(minOceanIndiaYmd, 6);
    }

    const milestoneCalc = computeReconciledMilestoneDates({
      resolvedPortDate,
      destinationStr: fullRoute,
      remarks: (isStillAtSeaByLiveOcean || hasStalePrePortRailOut) ? [] : c.remarks,
      ldbData,
      seaPortName: seaPort,
      existingDestDate: (isStillAtSeaByLiveOcean || hasStalePrePortRailOut) ? '' : c.destinationDate,
      loadTime,
      now,
    });
    let {
      railTransitBufferDays,
      clearanceBufferDays,
      totalBufferDays,
      distanceKm,
      railAvgKmPerDay,
      actualDryPortDate,
      suggestedDestDate,
      suggestedEta,
      reconciliationNote,
    } = milestoneCalc;

    const isRailRoute = isRailOutDestinationUtil(fullRoute, c.remarks, ldbData);
    const carrierScheduledRailOutYmd =
      liveHmm?.found &&
      liveHmm.dischargingPortDepartureYmd &&
      (!resolvedPortDate || liveHmm.dischargingPortDepartureYmd >= resolvedPortDate.slice(0, 10))
        ? liveHmm.dischargingPortDepartureYmd
        : '';
    const carrierScheduledDryPortYmd =
      liveHmm?.found &&
      liveHmm.destinationArrivalYmd &&
      (!resolvedPortDate || liveHmm.destinationArrivalYmd >= (carrierScheduledRailOutYmd || resolvedPortDate.slice(0, 10)))
        ? liveHmm.destinationArrivalYmd
        : '';
    if (isRailRoute && !actualDryPortDate && carrierScheduledDryPortYmd) {
      suggestedDestDate = carrierScheduledDryPortYmd;
    }

    // Handle ML Error Alerts (e.g., actual LDB ICD arrival / drift recalibration) on the anchor dates first
    if (preMlPred.mlErrorDetected && preMlPred.mlRecommendedMethod !== 'STANDARD_RULE_MATCHED') {
      if (
        preMlPred.mlRecommendedMethod === 'ANCHOR_ACTUAL_LDB_ICD' &&
        preMlPred.mlCorrectedDestDate
      ) {
        suggestedDestDate = preMlPred.mlCorrectedDestDate;
      } else if (
        (preMlPred.mlRecommendedMethod === 'DRIFT_RECALIBRATION' ||
          preMlPred.mlRecommendedMethod === 'ROUTE_RULE_RECALIBRATION' ||
          preMlPred.mlRecommendedMethod === 'GRADIENT_PAIRWISE_RECALIBRATION') &&
        preMlPred.mlCorrectedDestDate &&
        suggestedEta < getTodayIstYmd()
      ) {
        suggestedDestDate = preMlPred.mlCorrectedDestDate;
      }
      reconciliationNote = `[ML Audit: ${preMlPred.mlErrors[0] || preMlPred.mlRecommendedMethod}] ${reconciliationNote}`.trim();
    }

    // Recompute ML buffer prediction using the resolved anchor dates (Sea Port / Dry Port)
    // Sanitize railOutDate before passing to ML & selectPrecisionMlEta so an old pre-port railOutDate NEVER triggers post-rail bumps!
    const preValidatedCandidateRail = (!isStillAtSeaByLiveOcean && !hasStalePrePortRailOut)
      ? reconstructed.actualRailOutDate ||
        detectActualRailOutDate(c.remarks, ldbData, c.railOutDate) ||
        ''
      : '';
    const sanitizedLiveRailOut =
      preValidatedCandidateRail &&
      resolvedPortDate &&
      resolvedPortDate.slice(0, 10) <= getTodayIstYmd() &&
      preValidatedCandidateRail <= getTodayIstYmd() &&
      preValidatedCandidateRail >= resolvedPortDate.slice(0, 10) &&
      (!minOceanIndiaYmd || preValidatedCandidateRail >= minOceanIndiaYmd)
        ? preValidatedCandidateRail
        : '';

    const anchoredMlPred = predictProperEta(
      {
        ...c,
        loadingDate: agentLoadDate || dbLoadDate,
        shippingLine: agentCarrier,
        portDate: resolvedPortDate,
        rawEta: resolvedPortDate,
        railOutDate: sanitizedLiveRailOut,
        destinationDate: suggestedDestDate,
        eta: suggestedEta,
      },
      histStats,
      newsCtx,
      {
        ldbStatusType: ldbData?.statusType,
        ldbOrgName: ldbData?.orgName,
        portalVerifiedPortDate: isPortalVerifiedPort,
      } as any
    );

    // Unified Precision ML + Operational Formula Selection (Sea Port + 15d & Dry Port + 7d)
    const actualRailConfirmed = Boolean(sanitizedLiveRailOut);
    const etaDecision = selectPrecisionMlEta({
      isRail: isRailRoute,
      seaPortDate: resolvedPortDate,
      dryPortDate: suggestedDestDate,
      actualDryPortConfirmed: Boolean(actualDryPortDate),
      actualRailOutConfirmed: actualRailConfirmed,
      mlEstimatedBufferDays: anchoredMlPred.mlEstimatedBufferDays,
      mlCustomerBufferDays: anchoredMlPred.mlCustomerBufferDays,
      existingCustomerEta: c.eta,
      customerStableEtaFromModel: anchoredMlPred.customerStableEta,
    });
    let internalEtaValue =
      anchoredMlPred.internalEta && anchoredMlPred.internalEta !== 'Pending'
        ? anchoredMlPred.internalEta
        : etaDecision.internalEta;
    if (etaDecision.selectedEta !== 'Pending') {
      suggestedEta = etaDecision.selectedEta;
      clearanceBufferDays = etaDecision.chosenClearanceDays;
      totalBufferDays = (isRailRoute ? railTransitBufferDays : 0) + clearanceBufferDays;
      etaMethodUsed = `${etaDecision.selectedEtaSource} (Internal=${internalEtaValue}, Customer=${etaDecision.customerStableEta})`;
      reconciliationNote = `${reconciliationNote} | ${etaDecision.selectedEtaSource}: Customer=${etaDecision.customerStableEta} / Internal=${internalEtaValue} (Human anchor=${etaDecision.humanBaselineEta})`.trim();
    }

    // If container is within 2 days of ETA (or past ETA) and not delivered, apply ML +1d/+2d proactive extension
    if (
      !c.isDelivered &&
      (anchoredMlPred.mlRecommendedMethod === 'CLEARANCE_STALL_DRIFT_RECALIBRATION' ||
        anchoredMlPred.mlRecommendedMethod === 'ML_PROACTIVE_2D_BUFFER_EXTENSION' ||
        anchoredMlPred.mlRecommendedMethod === 'DRIFT_RECALIBRATION') &&
      anchoredMlPred.mlCorrectedEta &&
      anchoredMlPred.mlCorrectedEta !== 'Pending' &&
      (!suggestedEta || suggestedEta === 'Pending' || anchoredMlPred.mlCorrectedEta > suggestedEta)
    ) {
      suggestedEta = anchoredMlPred.mlCorrectedEta;
      etaMethodUsed = anchoredMlPred.mlRecommendedMethod;
      reconciliationNote = `${reconciliationNote} | ${anchoredMlPred.mlRecommendedMethod} -> ${suggestedEta}`.trim();
    }

    // Honor active 7-day human ETA lock unless >= 7 days elapsed with no human update
    if (humanEtaLock.isLocked) {
      if (userAnchorEtaYmd && hasActualEtaChange('', userAnchorEtaYmd)) {
        suggestedEta = userAnchorEtaYmd;
      }
      const lockedDestYmd = normalizeDateToYmd(c.destinationDate);
      if (lockedDestYmd && (!resolvedPortDate || lockedDestYmd >= resolvedPortDate)) {
        suggestedDestDate = lockedDestYmd;
      }
      etaMethodUsed = 'HUMAN_7D_ETA_LOCK_ACTIVE';
      const lockUntilStr = humanEtaLock.lockedUntil ? formatIstDateTime(humanEtaLock.lockedUntil) : '';
      reconciliationNote = `[Human 7-Day Lock Active until ${lockUntilStr} by ${humanEtaLock.enteredBy}] Preserving human ETA (${suggestedEta})`.trim();
    }

    // Strict Chronological Invariant (only runs when human 7-day ETA lock is NOT active):
    // - Dry Port >= Sea Port + (1..3d ship-unload/train-load + railTransitDays)
    // - Final ETA >= max(Sea Port + 15d, Dry Port + 7d) (or Dry Port + 7d when actual Dry Port confirmed)
    if (!humanEtaLock.isLocked && resolvedPortDate && resolvedPortDate !== 'Pending') {
      const portYmdClean = resolvedPortDate.slice(0, 10);
      const seaPlus15 = addFilingBufferDays(portYmdClean, SEA_PORT_CLEARANCE_FORMULA_DAYS);
      if (isRailRoute) {
        const railMeta = calculateRailTransitInfo(fullRoute, c.remarks, ldbData);
        const minPortToDryDays = railMeta.shipUnloadToRailDays + railMeta.railTransitDays;
        const minDryDate = addFilingBufferDays(portYmdClean, minPortToDryDays);
        if (carrierScheduledDryPortYmd && !milestoneCalc.actualDryPortDate && !actualRailConfirmed) {
          suggestedDestDate = carrierScheduledDryPortYmd;
        } else if (
          !suggestedDestDate ||
          suggestedDestDate === 'Pending' ||
          suggestedDestDate < portYmdClean ||
          (!milestoneCalc.actualDryPortDate && !actualRailConfirmed && suggestedDestDate < minDryDate)
        ) {
          suggestedDestDate = minDryDate;
        }
        const dryPlus7 = addFilingBufferDays(suggestedDestDate, DRY_PORT_CLEARANCE_FORMULA_DAYS);
        const minFinalEta =
          milestoneCalc.actualDryPortDate || actualRailConfirmed
            ? dryPlus7
            : dryPlus7 > seaPlus15
            ? dryPlus7
            : seaPlus15;
        if (!suggestedEta || suggestedEta === 'Pending' || suggestedEta < minFinalEta) {
          suggestedEta = minFinalEta;
        }
      } else {
        if (!suggestedEta || suggestedEta === 'Pending' || suggestedEta < seaPlus15) {
          suggestedEta = seaPlus15;
        }
      }
    }

    // Non-negotiable Auto-Extend Rules:
    // 1) If ETA <= today (due today or overdue) and not delivered -> always extend +2d from today.
    // 2) If ETA confidence <= 95% (not >95%) and (ETA - 2d) <= today -> pre-extend +2d once per IST day.
    const hasConfirmedFinalDelivery = Boolean(
      c.isDelivered ||
        normalizeDateToYmd(c.deliveryDate) ||
        normalizeDateToYmd(c.oocDate) ||
        normalizeDateToYmd(c.gateOutDate)
    );
    const rawSiteConfPct = Number(
      multiSiteMl?.confidencePct ?? Math.round((anchoredMlPred.modelConfidence || 0.7) * 100)
    );
    const effectiveEtaConfidencePct = hasConfirmedFinalDelivery
      ? 99
      : Math.min(
          100,
          Math.max(45, preMlPred.mlErrorDetected && rawSiteConfPct > 95 ? 92 : rawSiteConfPct)
        );
    const prevDueExtendIstDate = String(c.stageTrackingMeta?.lastDueExtendIstDate || '').trim();
    const curStoredEta = normalizeDateToYmd(c.eta);
    const dueExtRes = computeDueOrOverdueExtendedEta({
      candidateEta: suggestedEta,
      todayIst: todayIstNow,
      isDelivered: hasConfirmedFinalDelivery,
      extendDays: 2,
      confidencePct: effectiveEtaConfidencePct,
      lastExtendedIstDate: prevDueExtendIstDate,
    });
    const storedDueExt =
      !humanEtaLock.isLocked && curStoredEta
        ? computeDueOrOverdueExtendedEta({
            candidateEta: curStoredEta,
            todayIst: todayIstNow,
            isDelivered: hasConfirmedFinalDelivery,
            extendDays: 2,
            confidencePct: effectiveEtaConfidencePct,
            lastExtendedIstDate: prevDueExtendIstDate,
          })
        : null;
    if (storedDueExt?.extended && (!dueExtRes.extended || storedDueExt.eta > dueExtRes.eta)) {
      suggestedEta = storedDueExt.eta;
      etaMethodUsed =
        storedDueExt.trigger === 'LOW_CONFIDENCE_T_MINUS_2'
          ? 'LOW_CONF_T2_AUTO_2D_EXTENSION'
          : 'AUTO_DUE_OR_OVERDUE_2D_EXTENSION';
      reconciliationNote = `${reconciliationNote} | ${storedDueExt.reason}`.trim();
    } else if (dueExtRes.extended && dueExtRes.eta) {
      suggestedEta = dueExtRes.eta;
      etaMethodUsed =
        dueExtRes.trigger === 'LOW_CONFIDENCE_T_MINUS_2'
          ? 'LOW_CONF_T2_AUTO_2D_EXTENSION'
          : 'AUTO_DUE_OR_OVERDUE_2D_EXTENSION';
      reconciliationNote = `${reconciliationNote} | ${dueExtRes.reason}`.trim();
    }
    const internalDueExt = computeDueOrOverdueExtendedEta({
      candidateEta: internalEtaValue,
      todayIst: todayIstNow,
      isDelivered: hasConfirmedFinalDelivery,
      extendDays: 2,
      confidencePct: effectiveEtaConfidencePct,
      lastExtendedIstDate: prevDueExtendIstDate,
    });
    if (internalDueExt.extended && internalDueExt.eta) {
      internalEtaValue = internalDueExt.eta;
    }
    const anyDueExtendedToday = Boolean(dueExtRes.extended || storedDueExt?.extended || internalDueExt.extended);

    // Date-wise Milestone Remarks
    const timelineRemarks: Array<{ date: string; remark: string }> = [];
    if (agentLoadDate) {
      const originMeta = resolveOriginWarehouseRoute(c);
      timelineRemarks.push({
        date: agentLoadDate,
        remark: `[${agentCarrier}] Maal loaded at ${liveHmm?.originLocation || originMeta.routeHint} & container dispatched from origin.`,
      });
    }
    if (agentChinaClearanceDate && agentChinaClearanceDate !== agentLoadDate) {
      timelineRemarks.push({
        date: agentChinaClearanceDate,
        remark: isChinaClearanceConfirmed
          ? `[${agentCarrier}] China port customs cleared & vessel ${liveHmm?.vesselName || liveFt?.vesselName || ''} departed ${liveHmm?.loadingPortLocation || liveFt?.fromLocation || 'China Port'}.`
          : `[Predicted ${agentCarrier}] Scheduled China port clearance & vessel ${liveHmm?.vesselName || liveFt?.vesselName || ''} departure from ${liveHmm?.loadingPortLocation || liveFt?.fromLocation || 'China Port'}.`,
      });
    }
    if (resolvedPortDate) {
      const todayForRemarks = getTodayIstYmd();
      const portReached = resolvedPortDate <= todayForRemarks;
      timelineRemarks.push({
        date: resolvedPortDate,
        remark: portReached
          ? `[${agentCarrier}] Vessel arrival & container discharged at gateway sea port: ${seaPort}.`
          : `[Predicted ${agentCarrier}] Scheduled vessel arrival at gateway sea port: ${seaPort}.`,
      });
      if (isRailRoute) {
        const railMeta = calculateRailTransitInfo(fullRoute, c.remarks, ldbData);
        const dischargeDateObj = parseReceiptDate(resolvedPortDate);
        if (dischargeDateObj && !isNaN(dischargeDateObj.getTime())) {
          const railDate =
            carrierScheduledRailOutYmd ||
            new Date(dischargeDateObj.getTime() + railMeta.shipUnloadToRailDays * 86400000).toISOString().slice(0, 10);
          timelineRemarks.push({
            date: railDate,
            remark: `[Predicted CONCOR Rail Rake] Est. rail-out from ${seaPort} -> ${dryPort} (Est. Dry Port Reach: ${suggestedDestDate}). Trackable on Indian Railway LDB.`,
          });
        }
      }
    }

    if (ldbData?.found && ldbData.orgName) {
      const todayStr = getTodayIstYmd();
      if (ldbData.statusType === 'RAIL_OUT') {
        timelineRemarks.push({
          date: reconstructed.actualDryPortDate || actualDryPortDate || reconstructed.actualRailOutDate || todayStr,
          remark: `[🚆 Indian Railway LDB Track] Container RAILED OUT & located at: ${ldbData.orgName}. Moving to final ICD for customs clearance.`,
        });
      } else if (ldbData.statusType === 'SEA_PORT') {
        timelineRemarks.push({
          date: reconstructed.actualSeaPortDate || todayStr,
          remark: `[⚓ Indian Railway LDB Track] Container stationed at Gateway Sea Port terminal: ${ldbData.orgName}. Awaiting train rake-out.`,
        });
      }
    }

    if (multiSiteMl) {
      const dv = multiSiteMl.dualWebsiteVerification;
      const isUnconfirmed = dv?.consensusStatus === 'UNCONFIRMED_HEURISTIC' || (multiSiteMl.confidencePct ?? 100) < 80;
      timelineRemarks.push({
        date: getTodayIstYmd(),
        remark: isUnconfirmed
          ? `[⚠️ Tracking Agent Unconfirmed] External carrier portals returned 403/404 for ${rawNumber}; using baseline/existing schedule (${multiSiteMl.confidencePct}% conf). Verify manually or via carrier portal.`
          : dv
          ? `[✅ 3 Websites + LDB Verified] Ext1: ${dv.website1} + Ext2: ${dv.website2} + Ext3: ${dv.website3} ➔ LDB: ${(dv as any).website4Ldb || 'ldb.co.in'} | Rule=${dv.tieBreakRule || 'MAJORITY_2_OF_3'} (${dv.consensusStatus}, ${multiSiteMl.confidencePct}% conf)`
          : `[🤖 Multi-Site ETA ML] Carrier=${effectiveAgentCarrier} | Method=${multiSiteMl.recoveryMethod} (${multiSiteMl.confidencePct}% conf)`,
      });
    }

    const rawCandidateRailOut =
      hasStalePrePortRailOut
        ? ''
        : reconstructed.actualRailOutDate ||
          detectActualRailOutDate(c.remarks, ldbData, c.railOutDate) ||
          '';
    // Strictly reject any stale railOutDate that is earlier than Sea Port arrival or when Sea Port arrival is still in the future!
    const resolvedRailOutYmd =
      rawCandidateRailOut &&
      resolvedPortDate &&
      resolvedPortDate.slice(0, 10) <= getTodayIstYmd() &&
      rawCandidateRailOut >= resolvedPortDate.slice(0, 10) &&
      (!minOceanIndiaYmd || rawCandidateRailOut >= minOceanIndiaYmd)
        ? rawCandidateRailOut
        : '';
    const railMetaForMeta = calculateRailTransitInfo(fullRoute, c.remarks, ldbData);
    const estRailOutForMeta =
      resolvedRailOutYmd ||
      carrierScheduledRailOutYmd ||
      (resolvedPortDate ? addFilingBufferDays(resolvedPortDate.slice(0, 10), railMetaForMeta.shipUnloadToRailDays) : '');
    const extPipeline = (multiSiteMl as any)?.threeExternalPlusLdb || null;
    const nowIso = now.toISOString();
    const liveOceanStatusNote = liveHmm?.found
      ? `HMM Official Schedule: Origin ${liveHmm.originLocation || 'China'} (${liveHmm.originDepartureYmd || '—'}${liveHmm.originDepartureActual ? ' Actual' : ''}) ➔ China Port ${liveHmm.loadingPortLocation || 'China'} (${liveHmm.loadingPortDepartureYmd || '—'}${liveHmm.loadingPortDepartureActual ? ' Actual' : ' ETD'}) ➔ Sea Port ${liveHmm.dischargingPortLocation || seaPort} (${liveHmm.dischargingPortArrivalYmd || '—'}) ➔ Rail Out (${liveHmm.dischargingPortDepartureYmd || estRailOutForMeta || '—'}) ➔ Dry Port ${liveHmm.destinationLocation || dryPort} (${liveHmm.destinationArrivalYmd || suggestedDestDate || '—'})`
      : liveFt?.found
      ? `FindTEU Live Ocean Schedule: From ${liveFt.fromLocation || 'China'} (${liveFt.fromDateYmd || '—'}) ➔ To ${liveFt.toLocation || seaPort} (${liveFt.toPortDateYmd || '—'})${liveFt.lastStatusEvent ? ` | Last: ${liveFt.lastStatusLocation || ''} ${liveFt.lastStatusEvent} (${liveFt.lastStatusDateYmd || ''})` : ''}`
      : '';

    const stageTrackingMeta = {
      pipelineOrder: '3_EXTERNAL_WEBSITES_THEN_LDB_THEN_ML_UPDATE',
      lastCheckedAt: nowIso,
      etaConfidencePct: effectiveEtaConfidencePct,
      lastDueExtendIstDate: anyDueExtendedToday ? todayIstNow : prevDueExtendIstDate || undefined,
      threeExternalPlusLdb: extPipeline,
      hmmSnapshot: liveHmm || undefined,
      findTeuSnapshot: liveFt || undefined,
      chinaClearanceDateYmd: agentChinaClearanceDate || '',
      chinaClearanceActual: isChinaClearanceConfirmed,
      carrierRailOutDateYmd: carrierScheduledRailOutYmd || '',
      carrierDryPortDateYmd: carrierScheduledDryPortYmd || '',
      resolvedSeaPortCode: seaPortCode,
      resolvedDryPortCode: dryPortCode,
      stages: {
        loading: {
          dateYmd: agentLoadDate || '',
          isConfirmedActual: Boolean(agentLoadDate && agentLoadDate <= getTodayIstYmd()),
          primarySource: liveHmm?.originDepartureYmd
            ? `HMM Official Track & Trace (hmm21.com) — Origin ${liveHmm.originLocation || 'China'} (${liveHmm.originTerminal || 'Actual Gate/Dispatch'})`
            : liveFt?.lastStatusDateYmd
            ? `FindTEU Live Ocean Portal (findteu.com) — ${liveFt.lastStatusLocation || 'China Origin'} (${liveFt.lastStatusEvent || 'Origin Dispatch'})`
            : `${c.warehouse || 'China'} Warehouse Loading Plan & Origin Dispatch`,
          calculationMethod: liveOceanStatusNote || `Confirmed container loading & dispatch from ${c.warehouse || 'China Warehouse'}`,
        },
        china_clearance: {
          dateYmd: agentChinaClearanceDate || agentLoadDate || '',
          isConfirmedActual: isChinaClearanceConfirmed,
          primarySource: liveHmm?.loadingPortDepartureYmd
            ? `HMM Official Shipment Schedule (hmm21.com) — ${liveHmm.loadingPortLocation || 'China Loading Port'} (${liveHmm.vesselName || 'Vessel Schedule'})`
            : liveFt?.fromDateYmd
            ? `FindTEU Live Ocean Portal (findteu.com) + ${effectiveAgentCarrier} Manifest — ${liveFt.fromLocation || c.warehouse || 'China'}`
            : `${effectiveAgentCarrier} China Export Customs & Vessel Departure`,
          calculationMethod: liveOceanStatusNote || `China port customs clearance & vessel departure from ${c.shippedFrom || 'China Port'}`,
        },
        china: {
          dateYmd: agentChinaClearanceDate || agentLoadDate || '',
          isConfirmedActual: isChinaClearanceConfirmed,
          primarySource: liveHmm?.loadingPortDepartureYmd
            ? `HMM Official Shipment Schedule (hmm21.com) — ${liveHmm.loadingPortLocation || 'China Loading Port'}`
            : liveFt?.fromDateYmd
            ? `FindTEU Live Ocean Portal (findteu.com) + ${effectiveAgentCarrier} Manifest — ${liveFt.fromLocation || c.warehouse || 'China'}`
            : `${effectiveAgentCarrier} Origin Export Manifest & China Warehouse Dispatch`,
          calculationMethod: liveOceanStatusNote || `China clearance & vessel departure (${agentChinaClearanceDate || agentLoadDate || 'Pending'})`,
        },
        sea_port: {
          dateYmd: resolvedPortDate ? resolvedPortDate.slice(0, 10) : '',
          isConfirmedActual: Boolean(
            reconstructed.actualSeaPortDate ||
              (liveHmm?.dischargingPortArrivalActual && resolvedPortDate && resolvedPortDate.slice(0, 10) <= getTodayIstYmd()) ||
              (!liveHmm?.found && resolvedPortDate && resolvedPortDate.slice(0, 10) <= getTodayIstYmd())
          ),
          primarySource: reconstructed.actualSeaPortDate
            ? `Indian Govt LDB Gatishakti (ldb.co.in) — ${reconstructed.actualSeaPortTerminal || seaPort}`
            : liveHmm?.dischargingPortArrivalYmd
            ? `HMM Official Shipment Schedule (hmm21.com) — ${liveHmm.dischargingPortLocation || seaPort} (${liveHmm.dischargingPortTerminal || seaPortCode})`
            : liveFt?.toPortDateYmd
            ? `FindTEU Live Ocean Portal (findteu.com) + ${effectiveAgentCarrier} Vessel Schedule — ${liveFt.toLocation || seaPort}`
            : reconstructed.hasOperatorVerifiedPortLock
            ? `Operator Verified Carrier Schedule (${effectiveAgentCarrier}) + 3 External Portals`
            : `3 External Ocean Websites (${effectiveAgentCarrier} + FindTEU + Track-Trace) + ML Ocean Ensemble`,
          calculationMethod: reconstructed.actualSeaPortDate
            ? `Actual terminal scan at ${reconstructed.actualSeaPortTerminal || seaPort}`
            : liveOceanStatusNote || `Ocean transit from ${agentChinaClearanceDate || agentLoadDate || 'China'} -> ${seaPort} (${railMetaForMeta.seaPortDistanceFromDelhiKm} km from Delhi)`,
        },
        rail_out: {
          dateYmd: estRailOutForMeta,
          isConfirmedActual: Boolean(resolvedRailOutYmd),
          primarySource: resolvedRailOutYmd
            ? `Indian Govt LDB Gatishakti CONCOR Rail (ldb.co.in) — ${reconstructed.actualRailOutLocation || 'WDFC Corridor'}`
            : carrierScheduledRailOutYmd
            ? `HMM Official Shipment Schedule (hmm21.com) — Discharging Port Rail-Out (${liveHmm?.dischargingPortLocation || seaPort})`
            : `ML Port-to-Rail Model (1–3d Ship Unload & Train Rake Load)`,
          calculationMethod: resolvedRailOutYmd
            ? `Confirmed CONCOR rail movement scanned at ${reconstructed.actualRailOutLocation || 'Rail Corridor'}`
            : carrierScheduledRailOutYmd
            ? `Official Carrier Discharging Port Departure (${carrierScheduledRailOutYmd}) from ${seaPort}`
            : `Sea Port (${resolvedPortDate || 'Pending'}) + ${railMetaForMeta.shipUnloadToRailDays}d ship-unload & train-load`,
        },
        dry_port: {
          dateYmd: suggestedDestDate && suggestedDestDate !== 'Pending' ? suggestedDestDate : '',
          isConfirmedActual: Boolean(reconstructed.actualDryPortDate || actualDryPortDate),
          primarySource:
            reconstructed.actualDryPortDate || actualDryPortDate
              ? `Indian Govt LDB Gatishakti ICD Terminal (ldb.co.in) — ${reconstructed.actualDryPortTerminal || dryPort}`
              : carrierScheduledDryPortYmd
              ? `HMM Official Shipment Schedule (hmm21.com) — ${liveHmm?.destinationLocation || dryPort} (${liveHmm?.destinationTerminal || dryPortCode})`
              : `Indian Freight Train Model (${railMetaForMeta.distanceKm} km @ ${INDIA_FREIGHT_AVG_SPEED_KMH} km/h avg = ${railMetaForMeta.railTransitDays}d)`,
          calculationMethod:
            reconstructed.actualDryPortDate || actualDryPortDate
              ? `Actual ICD terminal arrival at ${reconstructed.actualDryPortTerminal || dryPort} (${railMetaForMeta.dryPortDistanceFromDelhiKm} km from Delhi)`
              : carrierScheduledDryPortYmd
              ? `Official Carrier Destination ICD Arrival Schedule (${carrierScheduledDryPortYmd})`
              : `Rail Out (${estRailOutForMeta || 'Pending'}) + ${railMetaForMeta.railTransitDays}d Indian freight train transit`,
        },
        duty_paid: {
          dateYmd: normalizeDateToYmd(c.dutyPaidDate) || '',
          isConfirmedActual: Boolean(normalizeDateToYmd(c.dutyPaidDate) || /paid/i.test(String(c.dutyPaidStatus || ''))),
          primarySource: c.dutyPaidDate ? 'Customs BOE / Duty Challan Verification' : 'Awaiting Customs Assessment & Duty Challan',
          calculationMethod: c.boeNumber ? `BOE #${c.boeNumber} customs duty tracking` : 'Pending ICD examination & duty payment',
        },
        cleared: {
          dateYmd: normalizeDateToYmd(c.oocDate || c.deliveryDate || c.gateOutDate) || (suggestedEta !== 'Pending' ? suggestedEta : ''),
          isConfirmedActual: Boolean(c.isDelivered || normalizeDateToYmd(c.oocDate || c.deliveryDate || c.gateOutDate)),
          primarySource:
            c.isDelivered || c.oocDate
              ? 'Customs Out-of-Charge (OOC) & ICD Gate-Out Confirmation'
              : '3 External Websites ➔ LDB Gatishakti ➔ Gradient-Boosted ML Ensemble',
          calculationMethod: reconciliationNote || `Sea Port + ${SEA_PORT_CLEARANCE_FORMULA_DAYS}d & Dry Port + ${DRY_PORT_CLEARANCE_FORMULA_DAYS}d + ML Working-Day Calibration`,
        },
      },
    };

    const resolvedLiveLocation =
      ldbData?.found && ldbData.orgName
        ? ldbData.orgName
        : liveHmm?.lastMoveLocation
        ? `${liveHmm.lastMoveLocation}${liveHmm.lastMoveDescription ? ` — ${liveHmm.lastMoveDescription}` : ''}${liveHmm.lastMoveDateYmd ? ` (${liveHmm.lastMoveDateYmd})` : ''}`
        : liveFt?.lastStatusLocation
        ? `${liveFt.lastStatusLocation}${liveFt.lastStatusEvent ? ` — ${liveFt.lastStatusEvent}` : ''}${liveFt.lastStatusDateYmd ? ` (${liveFt.lastStatusDateYmd})` : ''}`
        : undefined;

    const resolvedOriginFrom =
      carrierVerifiedSched?.fromPort || liveHmm?.loadingPortLocation || liveHmm?.originLocation || liveFt?.fromLocation || undefined;
    const resolvedRouteTo =
      carrierVerifiedSched?.toRoute ||
      (liveHmm?.dischargingPortLocation || liveFt?.toLocation ? `${seaPort} ➔ ${dryPort}` : undefined);
    const resolvedVessel = carrierVerifiedSched?.vesselName || liveHmm?.vesselName || liveFt?.vesselName || undefined;
    const resolvedBl = liveHmm?.blNumber || undefined;
    const resolvedCarrierLiveLoc = carrierVerifiedSched?.location
      ? `${carrierVerifiedSched.location} — ${carrierVerifiedSched.statusLabel || 'Discharged in Transhipment'}`
      : resolvedLiveLocation;

    // Directly persist Loading Date, China Clearance Date, Port Date, Rail-Out Date, Dry Port Date, ETA, stageTrackingMeta, remarks log, dailyChanges & EditLog
    const persisted = await persistAgentUpdateToDb({
      containerDocLean: c,
      resolvedPortDate,
      resolvedRailOutDate: resolvedRailOutYmd,
      suggestedDestDate,
      suggestedEta,
      internalEta: internalEtaValue,
      liveLocation: resolvedCarrierLiveLoc,
      stageTrackingMeta,
      reconciliationNote,
      agentLoadDate,
      agentChinaClearanceDate,
      resolvedShippedFrom: resolvedOriginFrom,
      resolvedShippedTo: resolvedRouteTo,
      resolvedPortCode: seaPortCode,
      resolvedVesselName: resolvedVessel,
      resolvedBlNumber: resolvedBl,
      agentCarrier: effectiveAgentCarrier,
      timelineRemarks,
      agentThrough,
      now,
    });

    let varianceDays = 0;
    const baselinePort = persisted.prevDbPortDate;
    if (baselinePort && baselinePort !== 'Pending' && baselinePort !== '—') {
      const diffMs = new Date(resolvedPortDate).getTime() - new Date(baselinePort).getTime();
      if (!isNaN(diffMs)) varianceDays = Math.round(diffMs / 86400000);
    }

    const mlPred = anchoredMlPred;
    const todayIst = getTodayIstYmd();
    const isLoadChanged = Boolean(
      dbLoadDate && dbLoadDate !== '—' && agentLoadDate && agentLoadDate !== '—' && agentLoadDate !== dbLoadDate
    );
    const isPortChanged = Boolean(persisted.dailyChange?.portDateChanged);
    const isDryChanged = Boolean(
      persisted.recentDailyChanges?.some(
        (d: any) => d.date === todayIst && d.prevDestDate && d.newDestDate && d.prevDestDate !== d.newDestDate
      )
    );
    const isEtaChanged = Boolean(persisted.dailyChange?.etaChanged);

    const hasActualPort = Boolean(
      c.jsonCargoData?.ata_destination ||
        c.jsonCargoData?.pod_discharge_date ||
        (resolvedPortDate && resolvedPortDate !== 'Pending' && resolvedPortDate <= todayIst)
    );
    const hasActualDry = Boolean(
      actualDryPortDate ||
        (isRailRoute && suggestedDestDate && suggestedDestDate !== 'Pending' && suggestedDestDate <= todayIst)
    );
    const timestampStates = {
      loading: (isLoadChanged ? 'changed' : agentLoadDate && agentLoadDate !== '—' && agentLoadDate <= todayIst ? 'actual' : 'estimate') as 'actual' | 'estimate' | 'changed',
      port: (isPortChanged ? 'changed' : hasActualPort ? 'actual' : 'estimate') as 'actual' | 'estimate' | 'changed',
      dryPort: (isDryChanged ? 'changed' : (isRailRoute ? hasActualDry : hasActualPort) ? 'actual' : 'estimate') as 'actual' | 'estimate' | 'changed',
      eta: (isEtaChanged ? 'changed' : c.isDelivered || (c.deliveryDate && c.deliveryDate <= todayIst) ? 'actual' : 'estimate') as 'actual' | 'estimate' | 'changed',
    };

    return {
      containerId: String(c._id),
      internalContainer: c.container || 'CONT',
      actualContainerNumber: rawNumber,
      blNumber: c.blNumber || 'BL-PENDING',
      dbLoadingDate: dbLoadDate || '—',
      agentLoadingDate: agentLoadDate,
      dbShippingLine: c.shippingLine || '—',
      agentShippingLine: agentCarrier,
      dbPortDate: persisted.currentDbPortDate || '—',
      agentPortDate: resolvedPortDate,
      dbDestinationPort: dbPortStr,
      agentDestinationPort: fullRoute,
      seaPortName: seaPort,
      dryPortName: dryPort,
      ldbFound: ldbData.found,
      ldbLocation: ldbData.orgName,
      ldbStatus: ldbData.statusType,
      ldbMessage: ldbData.message,
      dbEta: persisted.currentDbEta || 'Pending',
      suggestedEta,
      suggestedDestinationDate: suggestedDestDate,
      railTransitBufferDays,
      clearanceBufferDays,
      totalBufferDays,
      distanceKm,
      railAvgKmPerDay,
      actualDryPortDate: actualDryPortDate || undefined,
      reconciliationNote,
      isLessorBox: isLessor,
      lessorWarning,
      varianceDays,
      remarksTimeline: timelineRemarks,
      status: 'SUCCESS',
      containerStatus: persisted.computedStatus,
      remarksAutoSynced: true,
      lastScrapedAt: now,
      isConfirmed: true,
      autoSavedToDb: persisted.autoSavedToDb,
      prevDbPortDate: persisted.prevDbPortDate,
      prevDbEta: persisted.prevDbEta,
      dailyChange: persisted.dailyChange,
      recentDailyChanges: persisted.recentDailyChanges,
      mlPredictedPortDate: mlPred.mlPredictedPortDate,
      mlPredictedEta: etaDecision.mlEta !== 'Pending' ? etaDecision.mlEta : mlPred.modelPredictedEta,
      internalEta: internalEtaValue,
      myEta: etaDecision.myEta,
      mlEta: etaDecision.mlEta,
      mlEstimatedBufferDays: etaDecision.mlEstimatedBufferDays,
      myClearanceBufferDays: etaDecision.myClearanceBufferDays,
      etaComparisonDiffDays: etaDecision.etaComparisonDiffDays,
      selectedEtaSource: etaDecision.selectedEtaSource,
      timestampStates,
      mlConfidence: mlPred.modelConfidence,
      mlNewsRiskScore: mlPred.newsRiskScore,
      mlMethod: mlPred.modelMethod,
      mlErrorDetected: preMlPred.mlErrorDetected,
      mlErrors: preMlPred.mlErrors,
      etaMethodUsed,
      stageBreakdown: mlPred.stageBreakdown,
      dualWebsiteVerification: multiSiteMl?.dualWebsiteVerification,
    };
  } catch (err: any) {
    // Multi-Site ML Failure Recovery: prevent Agent from failing or getting blocked when primary portal/LDB throws
    try {
      const recovery = await resolveMultiSiteEtaWithMl({
        containerNumber: rawNumber,
        shippingLine: c.shippingLine,
        blNumber: c.blNumber,
        loadingDate: c.loadingDate || c.startDate,
        dbPortDate: c.portDate || c.rawEta,
        ldbFound: false,
        probeWebsites: false, // Respect anti-block policy; recover immediately from BIC + historical ML baseline
      });
      const recPort =
        normalizeDateToYmd(c.portDate || c.rawEta) ||
        normalizeDateToYmd(recovery.recoveredPortDate) ||
        getTodayIstYmd();
      const milestoneCalc = computeReconciledMilestoneDates({
        resolvedPortDate: recPort,
        destinationStr: c.shippedTo || 'Nhava Sheva',
        remarks: c.remarks,
        seaPortName: c.shippedTo || 'Nhava Sheva',
        existingDestDate: c.destinationDate,
        loadTime: 0,
        now,
      });
      return {
        containerId: String(c._id),
        internalContainer: c.container || 'CONT',
        actualContainerNumber: rawNumber,
        blNumber: c.blNumber || 'BL-PENDING',
        dbLoadingDate: c.loadingDate || '—',
        agentLoadingDate: c.loadingDate || '—',
        dbShippingLine: c.shippingLine || '—',
        agentShippingLine: `${recovery.inferredCarrier} (ML-Recovered)`,
        dbPortDate: c.portDate || c.rawEta || '—',
        agentPortDate: recPort,
        dbDestinationPort: c.shippedTo || '—',
        agentDestinationPort: c.shippedTo || 'Nhava Sheva',
        seaPortName: c.shippedTo || 'Nhava Sheva',
        dryPortName: c.shippedTo || 'ICD',
        ldbFound: false,
        ldbStatus: 'PENDING',
        dbEta: c.eta || 'Pending',
        suggestedEta: milestoneCalc.suggestedEta || c.eta || 'Pending',
        suggestedDestinationDate: milestoneCalc.suggestedDestDate,
        varianceDays: 0,
        remarksTimeline: [
          {
            date: getTodayIstYmd(),
            remark: `[🤖 Multi-Site ETA ML Recovery] Agent failure prevented (${recovery.recoveryMethod}) after: ${err?.message || 'Timeout'}`,
          },
        ],
        status: 'SUCCESS',
        etaMethodUsed: `ML_MULTI_SITE_FAILURE_RECOVERY(${recovery.inferredCarrier})`,
        remarksAutoSynced: true,
        lastScrapedAt: now,
      };
    } catch {}

    failures.push({
      containerNumber: rawNumber,
      internalContainer: c.container || 'UNKNOWN',
      reason: err.message || 'Scraping/Carrier portal timeout',
      timestamp: now,
    });

    return {
      containerId: String(c._id),
      internalContainer: c.container || 'CONT',
      actualContainerNumber: rawNumber,
      blNumber: c.blNumber || 'BL-PENDING',
      dbLoadingDate: c.loadingDate || '—',
      agentLoadingDate: '—',
      dbShippingLine: c.shippingLine || '—',
      agentShippingLine: 'FAILED',
      dbPortDate: c.portDate || c.rawEta || '—',
      agentPortDate: 'FAILED',
      dbDestinationPort: c.shippedTo || '—',
      agentDestinationPort: 'FAILED',
      seaPortName: '—',
      dryPortName: '—',
      ldbFound: false,
      ldbStatus: 'NOT_FOUND',
      dbEta: c.eta || 'Pending',
      suggestedEta: 'Pending',
      varianceDays: 0,
      remarksTimeline: [],
      status: 'FAILED',
      failureReason: err.message || 'Tracking failed',
      remarksAutoSynced: false,
      lastScrapedAt: now,
    };
  }
}

/**
 * Run container tracking agent across active in-transit containers with live Indian Railway LDB integration
 * Runs in bounded parallel batches (6 at a time) so all containers finish and save to DB within seconds without timeouts.
 */
export async function runContainerTrackingAgent(
  options: { forceRun?: boolean; source?: string; containerAliases?: string[] } = {}
): Promise<ITrackingAgentRunSummary> {
  await connectToDatabase();
  const startedAt = Date.now();
  const now = new Date();

  const cleanAliases = Array.isArray(options.containerAliases)
    ? Array.from(new Set(options.containerAliases.map((a) => String(a || '').trim()).filter(Boolean)))
    : [];

  const containerQuery: Record<string, any> = {
    isDelivered: { $ne: true },
    containerNumber: { $exists: true, $ne: '' },
  };
  if (cleanAliases.length > 0) {
    containerQuery.$or = cleanAliases.flatMap((alias) => {
      const escaped = alias.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const rx = new RegExp(`^${escaped}$`, 'i');
      return [{ container: rx }, { containerNumber: rx }];
    });
  }

  const activeContainers = await Container.find(containerQuery)
    .sort({ loadingDate: -1, createdAt: -1 })
    .lean();

  const rawSource = String(options.source || '').trim();
  const agentThrough = /loading_list|loading_plan|finalize_and_allot|allocate_split|alter_container|manual_container_assign/i.test(rawSource)
    ? `Auto-Agent on Loading List Update (${rawSource})`
    : rawSource || 'Tracking Agent Auto-Update';

  const [newsCtx, histStats] = await Promise.all([
    buildNewsFeatureContext(14).catch(() => ({
      newsCount: 0, hasCustomsNews: false, hasCongestionNews: false, hasRedSeaOrLineNews: false,
      hasWeatherOrRailNews: false, newsRiskScore: 0, newsDelayAdjustmentDays: 0, newsSnapshot: [],
    })),
    buildHistoricalCarrierStats().catch(() => createEmptyHistoricalStats()),
  ]);

  const results: IAgentTrackResult[] = [];
  const failures: Array<{ containerNumber: string; internalContainer: string; reason: string; timestamp: Date }> = [];

  const BATCH_SIZE = 3;
  for (let i = 0; i < activeContainers.length; i += BATCH_SIZE) {
    const batch = activeContainers.slice(i, i + BATCH_SIZE);
    const batchResults = await Promise.all(
      batch.map((c) =>
        processSingleContainerTracking({
          c,
          now,
          histStats,
          newsCtx,
          bypassLdbCache: options.forceRun,
          agentThrough,
          failures,
        })
      )
    );
    for (const r of batchResults) {
      if (r) results.push(r);
    }
    if (i + BATCH_SIZE < activeContainers.length) {
      await new Promise((r) => setTimeout(r, 650));
    }
  }

  const runAtIso = now.toISOString();
  if (cleanAliases.length === 0) {
    stagedComparisonResults = results;
    stagedFailureList = failures;
    lastRunTimestamp = runAtIso;
  }
  const durationMs = Math.max(1, Date.now() - startedAt);
  const memoryMb = Number((process.memoryUsage().rss / (1024 * 1024)).toFixed(1));
  const changedCount = results.filter((r) => r.dailyChange?.changedToday).length;
  const successfulCount = results.filter((r) => r.status === 'SUCCESS').length;

  if (cleanAliases.length === 0) {
    await persistTrackingSnapshotToDb({
      runAt: runAtIso,
      results,
      failureList: failures,
      durationMs,
      memoryMb,
      source: options.source || (options.forceRun ? 'manual_or_scheduled_run' : 'bootstrap_run'),
      appendHistory: true,
    });
  }

  await Promise.all([
    ApiUsageLog.create({
      apiName: 'tracking_agent_run',
      action: options.source || 'tracking_agent_sweep',
      endpoint: 'lib/containerTrackingAgent#runContainerTrackingAgent',
      model: 'eta_tracking_agent_v2',
      status: 'success',
      itemCount: results.length,
      latencyMs: durationMs,
      metadata: {
        successful: successfulCount,
        failed: failures.length,
        changedCount,
        memoryMb,
      },
    }).catch(() => {}),
    EditLog.create({
      username: 'ETA Tracking Agent',
      role: 'agent',
      action: 'UPDATE',
      entityType: 'Tracking_Agent',
      entityId: 'latest_tracking_agent_snapshot',
      description: `Tracking Agent swept ${results.length} containers (${successfulCount} OK, ${failures.length} failed, ${changedCount} ETA/Port changes) in ${durationMs}ms (${memoryMb}MB RAM)`,
      details: {
        runAt: runAtIso,
        totalTracked: results.length,
        successful: successfulCount,
        failed: failures.length,
        changedCount,
        durationMs,
        memoryMb,
        source: options.source || 'tracking_agent_run',
      },
      timestamp: now,
    }).catch(() => {}),
  ]);

  // Record daily ML feature snapshots (Receipt, Loading, Port, Rail, Dry Port, ETA, News, ML Errors)
  recordDailyEtaTrainingSnapshots({ recordedSource: 'tracking_agent_run' }).catch((err) => {
    console.warn('[TrackingAgent] ML Snapshot record skipped:', err?.message);
  });

  return {
    runAt: cleanAliases.length === 0 ? runAtIso : (lastRunTimestamp || runAtIso),
    totalTracked: results.length,
    successful: successfulCount,
    failed: failures.length,
    window: TRACKING_WINDOW_LABEL,
    results,
    failureList: failures,
  };
}

/**
 * Get the permanently persisted Tracking Agent comparison data (hydrates from MongoDB if cold-started)
 */
export async function getStagedComparison(): Promise<ITrackingAgentRunSummary> {
  if (stagedComparisonResults.length === 0) {
    await connectToDatabase();
    const saved: any = await TrackingAgentSnapshot.findOne({ snapshotKey: 'latest_tracking_agent_snapshot' })
      .lean()
      .catch(() => null);
    if (saved && Array.isArray(saved.results) && saved.results.length > 0) {
      stagedComparisonResults = saved.results;
      stagedFailureList = Array.isArray(saved.failureList) ? saved.failureList : [];
      lastRunTimestamp = saved.runAt || new Date().toISOString();
    } else {
      return runContainerTrackingAgent({ forceRun: false, source: 'initial_permanent_snapshot' });
    }
  }
  return {
    runAt: lastRunTimestamp || new Date().toISOString(),
    totalTracked: stagedComparisonResults.length,
    successful: stagedComparisonResults.filter((r) => r.status === 'SUCCESS').length,
    failed: stagedFailureList.length,
    window: TRACKING_WINDOW_LABEL,
    results: stagedComparisonResults,
    failureList: stagedFailureList,
  };
}

/**
 * Track an individual container on-demand (used when retrying a single failed container)
 */
export async function trackSingleContainer(targetContainerNo: string): Promise<IAgentTrackResult> {
  await connectToDatabase();
  const rawTarget = (targetContainerNo || '').trim().toUpperCase();

  const c: any = await Container.findOne({
    $or: [
      { containerNumber: rawTarget },
      { container: rawTarget },
      { containerNumber: { $regex: new RegExp(`^${rawTarget}$`, 'i') } },
      { container: { $regex: new RegExp(`^${rawTarget}$`, 'i') } },
    ],
  }).lean();

  if (!c) {
    throw new Error(`Container "${targetContainerNo}" not found in database.`);
  }

  const now = new Date();
  const rawNumber = (c.containerNumber || rawTarget).trim().toUpperCase();
  const [newsCtx, histStats] = await Promise.all([
    buildNewsFeatureContext(14).catch(() => ({
      newsCount: 0, hasCustomsNews: false, hasCongestionNews: false, hasRedSeaOrLineNews: false,
      hasWeatherOrRailNews: false, newsRiskScore: 0, newsDelayAdjustmentDays: 0, newsSnapshot: [],
    })),
    buildHistoricalCarrierStats().catch(() => createEmptyHistoricalStats()),
  ]);

  const failures: Array<{ containerNumber: string; internalContainer: string; reason: string; timestamp: Date }> = [];
  const trackResult = await processSingleContainerTracking({
    c,
    now,
    histStats,
    newsCtx,
    bypassLdbCache: true,
    failures,
  });

  if (!trackResult) {
    throw new Error(`Container "${targetContainerNo}" does not have a valid carrier container number.`);
  }

  // Update in-memory staged results: replace or append
  const existingIdx = stagedComparisonResults.findIndex(
    (r) => r.containerId === trackResult.containerId || r.actualContainerNumber === rawNumber
  );
  if (existingIdx >= 0) {
    stagedComparisonResults[existingIdx] = trackResult;
  } else {
    stagedComparisonResults.push(trackResult);
  }

  stagedFailureList = stagedFailureList.filter(
    (f) => f.containerNumber !== rawNumber && f.internalContainer !== c.container
  );

  await persistTrackingSnapshotToDb({
    runAt: lastRunTimestamp || new Date().toISOString(),
    results: stagedComparisonResults,
    failureList: stagedFailureList,
    appendHistory: false,
  });

  await EditLog.create({
    username: 'ETA Tracking Agent',
    role: 'agent',
    action: 'UPDATE',
    entityType: 'Tracking_Agent',
    entityId: String(c.container || rawNumber),
    description: `Tracking Agent single check for ${c.container} (${rawNumber}): status ${trackResult.status}, ETA ${trackResult.suggestedEta || 'Pending'}`,
    details: { container: c.container, containerNumber: rawNumber, status: trackResult.status, suggestedEta: trackResult.suggestedEta },
    timestamp: new Date(),
  }).catch(() => {});

  return trackResult;
}

/**
 * Confirm Port Date & ETA (+10 Days) for a container
 */
export async function confirmAgentPortDate(
  containerId: string,
  confirmedPortDate: string,
  remarksToAppend: Array<{ date: string; remark: string }> = [],
  updates?: {
    loadingDate?: string;
    shippingLine?: string;
    destinationPort?: string;
  }
): Promise<{ success: boolean; message: string; portDate: string; destinationDate: string; newEta: string }> {
  await connectToDatabase();
  const c = await Container.findById(containerId);
  if (!c) {
    throw new Error('Container not found');
  }

  const cleanPortDate = normalizeDateToYmd(confirmedPortDate) || confirmedPortDate.trim();
  const oldEta = normalizeDateToYmd(c.eta) || c.eta || 'Pending';
  const oldPortDate = normalizeDateToYmd(c.portDate || c.rawEta) || c.portDate || 'Pending';
  const oldDestDate = normalizeDateToYmd(c.destinationDate) || c.destinationDate || 'Pending';

  // 1. Set confirmed Port Date
  c.portDate = cleanPortDate;
  c.rawEta = cleanPortDate;

  // 2. Immediately calculate Dry Port & ETA as soon as Port Date changes
  const effectiveDestStr = updates?.destinationPort || c.shippedTo;
  const mergedRemarks = [...(Array.isArray(c.remarks) ? c.remarks : []), ...remarksToAppend];
  const isRailOutRequired = isRailOutDestinationUtil(effectiveDestStr, mergedRemarks);
  const actualDryPortDate = isRailOutRequired
    ? detectActualDryPortDate(mergedRemarks, undefined, undefined, c.destinationDate)
    : '';

  let calculatedDestDate = c.destinationDate || 'Pending';
  let calculatedEta = c.eta || 'Pending';

  const pd = parseReceiptDate(cleanPortDate);
  if (pd && !isNaN(pd.getTime())) {
    const calc = calculateContainerEtaDates(
      cleanPortDate,
      isRailOutRequired,
      actualDryPortDate || undefined,
      effectiveDestStr,
      mergedRemarks
    );
    calculatedDestDate = calc.destinationDate;

    const [histStats, newsCtx] = await Promise.all([
      buildHistoricalCarrierStats().catch(() => createEmptyHistoricalStats()),
      buildNewsFeatureContext(14).catch(() => ({
        newsCount: 0, hasCustomsNews: false, hasCongestionNews: false, hasRedSeaOrLineNews: false,
        hasWeatherOrRailNews: false, newsRiskScore: 0, newsDelayAdjustmentDays: 0, newsSnapshot: [],
      })),
    ]);
    const confirmMlPred = predictProperEta(
      {
        ...c.toObject(),
        portDate: cleanPortDate,
        rawEta: cleanPortDate,
        destinationDate: calculatedDestDate,
        shippedTo: effectiveDestStr,
      },
      histStats,
      newsCtx
    );
    const etaDecision = selectPrecisionMlEta({
      isRail: isRailOutRequired,
      seaPortDate: cleanPortDate,
      dryPortDate: calculatedDestDate,
      actualDryPortConfirmed: Boolean(actualDryPortDate),
      actualRailOutConfirmed: Boolean(detectActualRailOutDate(mergedRemarks, undefined, c.railOutDate)),
      mlEstimatedBufferDays: confirmMlPred.mlEstimatedBufferDays,
      mlCustomerBufferDays: confirmMlPred.mlCustomerBufferDays,
      existingCustomerEta: oldEta,
      customerStableEtaFromModel: confirmMlPred.customerStableEta,
    });
    calculatedEta = etaDecision.selectedEta !== 'Pending' ? etaDecision.selectedEta : calc.eta;
    if (
      !c.isDelivered &&
      (confirmMlPred.mlRecommendedMethod === 'CLEARANCE_STALL_DRIFT_RECALIBRATION' ||
        confirmMlPred.mlRecommendedMethod === 'ML_PROACTIVE_2D_BUFFER_EXTENSION' ||
        confirmMlPred.mlRecommendedMethod === 'DRIFT_RECALIBRATION') &&
      confirmMlPred.mlCorrectedEta &&
      confirmMlPred.mlCorrectedEta !== 'Pending' &&
      (!calculatedEta || calculatedEta === 'Pending' || confirmMlPred.mlCorrectedEta > calculatedEta)
    ) {
      calculatedEta = confirmMlPred.mlCorrectedEta;
    }

    const ruleSummary = `${etaDecision.selectedEtaSource} (Customer=${calculatedEta}, Internal=${etaDecision.internalEta}, +${etaDecision.chosenClearanceDays}d)`;
    if (etaDecision.internalEta && etaDecision.internalEta !== 'Pending') {
      c.internalEta = etaDecision.internalEta;
    }

    if (!isRailOutRequired) {
      c.etaChangeMessage = `ETA updated to ${calculatedEta} via ${ruleSummary} (Sea Port Final ${cleanPortDate})`;
    } else if (actualDryPortDate) {
      c.etaChangeMessage = `ETA updated to ${calculatedEta} via ${ruleSummary} (Actual Dry Port ${actualDryPortDate})`;
    } else {
      c.etaChangeMessage = `ETA updated to ${calculatedEta} via ${ruleSummary} (Dry Port ${calculatedDestDate} [+${calc.railTransitDays}d for ${calc.distanceKm}km @ 250km/d])`;
    }

    if (oldEta && oldEta !== 'Pending' && oldEta !== calculatedEta) {
      c.previousEta = oldEta;
    }
    const confirmNow = new Date();
    c.eta = calculatedEta;
    c.destinationDate = calculatedDestDate;
    c.etaUpdatedAt = confirmNow;
    Object.assign(
      c,
      buildHumanEtaLockFields({
        username: 'Operator',
        role: 'admin',
        source: 'User Port Date Confirmation',
        now: confirmNow,
      })
    );
  }

  c.lastModifiedBy = 'Tracking Agent (Port Date Save)';
  c.lastModifiedByRole = 'admin';

  if (updates?.loadingDate && updates.loadingDate !== '—' && (!c.loadingDate || c.loadingDate === 'Pending')) {
    c.loadingDate = updates.loadingDate;
  }
  if (updates?.shippingLine && updates.shippingLine !== '—' && (!c.shippingLine || c.shippingLine === 'MSC' || c.shippingLine === '—')) {
    c.shippingLine = updates.shippingLine;
  }
  if (updates?.destinationPort && updates.destinationPort !== '—') {
    c.shippedTo = updates.destinationPort;
  }

  if (!Array.isArray(c.remarks)) {
    c.remarks = [];
  }
  const portConfirmAuditRemark = hasActualEtaChange(oldEta, c.eta)
    ? buildEtaAuditRemark({
        prevEta: oldEta || 'Pending',
        newEta: c.eta,
        changedBy: 'Operator',
        changedByRole: 'admin',
        through: 'User Port Date Confirmation',
        at: new Date(),
      })
    : null;
  if (portConfirmAuditRemark) {
    c.remarks.push(portConfirmAuditRemark);
  }
  for (const r of remarksToAppend) {
    const exists = c.remarks.some((existing: any) => existing.date === r.date && existing.remarks === r.remark);
    if (!exists) {
      c.remarks.push({
        date: r.date,
        remarks: r.remark,
        createdAt: new Date(),
        createdBy: 'Tracking Agent (Confirmed by User)',
      });
    }
  }

  const todayIst = getTodayIstYmd();
  if (oldPortDate !== cleanPortDate || oldEta !== calculatedEta) {
    if (!Array.isArray((c as any).dailyChanges)) (c as any).dailyChanges = [];
    const dailyList: any[] = (c as any).dailyChanges;
    const todayIdx = dailyList.findIndex((d: any) => d.date === todayIst);
    const note = `Port: ${oldPortDate} ➔ ${cleanPortDate} | ETA: ${oldEta} ➔ ${calculatedEta}`;
    if (todayIdx >= 0) {
      dailyList[todayIdx] = {
        ...dailyList[todayIdx],
        changedAt: new Date(),
        source: 'Tracking Agent (Manual Port Save)',
        newPortDate: cleanPortDate,
        newDestDate: calculatedDestDate,
        newEta: calculatedEta,
        note,
      };
    } else {
      dailyList.push({
        date: todayIst,
        changedAt: new Date(),
        source: 'Tracking Agent (Manual Port Save)',
        prevPortDate: oldPortDate,
        newPortDate: cleanPortDate,
        prevDestDate: oldDestDate,
        newDestDate: calculatedDestDate,
        prevEta: oldEta,
        newEta: calculatedEta,
        note,
      });
    }
    c.markModified('dailyChanges');
  }

  c.markModified('remarks');
  await c.save();

  // 4. Synchronize all linked shipments in database so public tracking and billing reflect the confirmed dates
  const shipmentUpdates: any = {
    portDate: cleanPortDate,
    rawEta: cleanPortDate,
    eta: calculatedEta,
    destinationDate: calculatedDestDate,
    etaUpdatedAt: new Date(),
    etaChangeMessage: c.etaChangeMessage,
    status: c.status,
  };
  if (oldEta && oldEta !== 'Pending' && oldEta !== calculatedEta) {
    shipmentUpdates.previousEta = oldEta;
  }
  if (c.loadingDate) {
    shipmentUpdates.loadingDate = c.loadingDate;
    shipmentUpdates.startDate = c.loadingDate;
  }
  if (c.shippingLine) {
    shipmentUpdates.shippingLine = c.shippingLine;
  }
  if (c.shippedTo) {
    shipmentUpdates.shippedTo = c.shippedTo;
  }

  const containerRegex = new RegExp(`^${c.container.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i');
  await Shipment.updateMany(
    {
      $or: [
        { container: containerRegex },
        ...(c.containerNumber ? [{ containerNumber: new RegExp(`^${c.containerNumber.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i') }] : []),
      ],
    },
    portConfirmAuditRemark
      ? { $set: shipmentUpdates, $push: { containerRemarks: portConfirmAuditRemark } }
      : { $set: shipmentUpdates }
  ).catch((err) => console.error('[TrackingAgent] Shipment sync error:', err));

  await invalidateContainerCache(c.container).catch(() => {});
  if (c.containerNumber) {
    await invalidateContainerCache(c.containerNumber).catch(() => {});
  }
  await recordEditLog(null, {
    action: 'UPDATE',
    entityType: 'Container',
    entityId: String(c.container || c._id),
    username: 'Tracking Agent (Port Save)',
    role: 'agent',
    description: `Agent saved Port Date ${cleanPortDate} & recalculated ETA ${calculatedEta} for ${c.container}`,
    details: { oldPortDate, newPortDate: cleanPortDate, oldEta, newEta: calculatedEta, destinationDate: calculatedDestDate },
  }).catch(() => {});

  const isEtaChanged = Boolean(oldEta && oldEta !== 'Pending' && oldEta !== calculatedEta);
  const isPortDateChanged = Boolean(oldPortDate && oldPortDate !== 'Pending' && oldPortDate !== cleanPortDate);

  if (isEtaChanged || isPortDateChanged || calculatedEta !== 'Pending') {
    notifyWebPushOfContainerUpdate({
      container: c.container,
      containerNumber: c.containerNumber,
      blNumber: c.blNumber,
      shippingLine: c.shippingLine,
      portName: c.shippedTo,
      loadingDate: c.loadingDate,
      oldEta,
      newEta: calculatedEta,
      oldPortDate,
      newPortDate: cleanPortDate,
      remarks: remarksToAppend.map((r) => r.remark).join('; ') || '',
    }).catch((err) => console.error('[TrackingAgent] Web push ETA update error:', err));

    notifySubscribersOfContainerUpdate({
      container: c.container,
      containerNumber: c.containerNumber,
      blNumber: c.blNumber,
      shippingLine: c.shippingLine,
      portName: c.shippedTo,
      loadingDate: c.loadingDate,
      oldEta,
      newEta: calculatedEta,
      oldPortDate,
      newPortDate: cleanPortDate,
      remarks: remarksToAppend.map((r) => r.remark).join('; ') || '',
    }).catch((err) => console.error('[TrackingAgent] Telegram notification error:', err));
  }

  const staged = stagedComparisonResults.find((s) => s.containerId === containerId);
  if (staged) {
    staged.isConfirmed = true;
    staged.dbPortDate = cleanPortDate;
    staged.agentPortDate = cleanPortDate;
    staged.dbEta = calculatedEta;
    staged.suggestedEta = calculatedEta;
    staged.suggestedDestinationDate = calculatedDestDate;
    staged.containerStatus = c.status;
    await persistTrackingSnapshotToDb({
      runAt: lastRunTimestamp || new Date().toISOString(),
      results: stagedComparisonResults,
      failureList: stagedFailureList,
      appendHistory: false,
    });
  }

  return {
    success: true,
    portDate: cleanPortDate,
    destinationDate: calculatedDestDate,
    newEta: calculatedEta,
    message: `Container ${c.container} saved! Port Date: ${cleanPortDate}, ETA: ${calculatedEta}, Destination: ${c.shippedTo}.`,
  };
}
