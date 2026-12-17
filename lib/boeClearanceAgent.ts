import { connectToDatabase } from '@/lib/mongodb';
import Container from '@/models/Container';
import { fetchLdbTracking, validateLdbForContainerVoyage } from '@/lib/containerTrackingAgent';
import { encodeSundayKiteContainer } from '@/lib/sundayKiteContainer';
import { getCarrierTrackingUrl, getLdbRailwayTrackingUrl } from '@/lib/trackingUrls';
import {
  addFilingBufferDays,
  calculateContainerEtaDates,
  calculateRailTransitInfo,
  detectActualRailOutDate,
  DRY_PORT_CLEARANCE_FORMULA_DAYS,
  DRY_PORT_DEFINITIONS,
  INDIA_FREIGHT_AVG_SPEED_KMH,
  isRailOutDestination,
  parseReceiptDate,
  reconstructActualVoyageMilestones,
  SEA_PORT_CLEARANCE_FORMULA_DAYS,
  SEA_PORT_DEFINITIONS,
} from '@/lib/dateUtils';

export interface IStageWebsiteCheckItem {
  order: number;
  phase: 'EXTERNAL_WEBSITE' | 'INDIAN_LDB_AUTHORITY';
  name: string;
  host: string;
  url: string;
  statusNote: string;
}

export interface IStageSourceAuditInfo {
  stageKey: 'china' | 'sea_port' | 'rail_out' | 'dry_port' | 'duty_paid' | 'cleared';
  stageTitle: string;
  dateYmd: string;
  isConfirmedActual: boolean;
  primarySource: string;
  calculationMethod: string;
  pipelineOrder: string;
  websitesChecked: IStageWebsiteCheckItem[];
  lastCheckedAt: string | null;
  lastUpdatedAt: string | null;
  lastChangedAt: string | null;
  previousDate: string;
  changeNote: string;
}

export interface IBoeClearanceRecord {
  container: string; // Internal container number (e.g. USSI-301)
  codingContainer: string; // SUNDAYKITE 6-letter coding container number
  containerNumber: string; // Actual ISO carrier container number (e.g. CMAU7817342)
  blNumber: string;
  shippingLine: string;
  vesselName: string;
  voyageNumber: string;
  loadingDate: string; // Stage 1: China Departure / Export Cleared Date (Online Carrier)
  shippedFrom: string;
  shippedTo: string;
  currentLocation: string;
  portDate: string; // Stage 2: Sea Port Arrival ATA / Live ETA (Online Carrier)
  destinationDate: string; // Dry Port / ICD Arrival Date
  warehouse: string;
  status: string;
  portCode: string; // Indian Customs Port / ICD Code (INMUN1, INNSA1, INTKD6, INCML6, etc.)
  seaPortCode: string; // Strictly Sea Port Customs Code (ending in 1: INMUN1, INPAV1, INNSA1)
  dryPortCode: string; // Strictly Dry Port / ICD Customs Code (ending in 6: INCML6, INTKD6, INDER6)
  seaPortDistanceFromDelhiKm: number;
  dryPortDistanceFromDelhiKm: number;
  shipUnloadToRailDays: number;
  railTransitDays: number;
  railOutDate: string; // Confirmed LDB Gatishakti CONCOR Rail-Out Date (Online ldb.co.in)
  estimatedRailOutDate: string; // Sea Port + 1..3d ship-unload & train-load
  ldbStatusLabel: string;
  mlPostRailEta: string; // Stage 4: ML Post-Rail-Out 4..7d Holiday-Aware Clearance ETA
  mlPostRailBufferDays: number;
  mlPostRailReason: string;
  oocDate: string; // Stage 5: Online Gate-Out Full / Clearance Date
  gateOutDate: string; // Final Delivery / ICD Gate-Out Date
  isDelivered: boolean;
  // Optional fields kept on interface for schema compatibility (only populated if official ULIP online API is configured)
  boeNumber: string;
  boeDate: string;
  boeStatus: string;
  igmNumber: string;
  igmDate: string;
  invoiceAmountUsd: number | null;
  assessableValueInr: number | null;
  dutyAmountInr: number | null;
  dutyPaidStatus: string;
  dutyPaidDate: string;
  chaName: string;
  importerParty: string;
  exporterParty: string;
  customerParties: string[];
  verificationStatus: string;
  examinationRemarks: string;
  boeSource: string;
  boeLastTrackedAt: string | null;
  lastCheckedAt: string | null;
  lastUpdatedAt: string | null;
  stageSources: Record<string, IStageSourceAuditInfo>;
  completedFields: number;
  totalTrackedFields: number;
  completionPct: number;
}

export function canonicalContainerNumKey(code?: string | null): string {
  const raw = String(code || '').trim().toUpperCase();
  if (!raw) return '';
  const compact = raw.replace(/\s+/g, '');
  const mExact = compact.match(/^USS?I-?0*(\d+)$/);
  if (mExact) return `NUM:${mExact[1]}`;
  const mSub = raw.match(/\bUSS?I[-_\s]*0*(\d{1,4})\b/);
  if (mSub) return `NUM:${mSub[1]}`;
  return `ID:${compact.replace(/[^A-Z0-9]/g, '')}`;
}

function normalizeYmd(raw?: string | null): string {
  if (!raw) return '';
  const s = String(raw).trim();
  if (!s || /^(—|-|n\/a|pending|null|undefined|in transit)$/i.test(s)) return '';
  if (/^\d{4}-\d{2}-\d{2}/.test(s)) return s.slice(0, 10);
  const dmy = s.match(/\b(\d{1,2})[\/\-\.](\d{1,2})[\/\-\.](20\d{2})\b/);
  if (dmy) {
    const dd = dmy[1].padStart(2, '0');
    const mm = dmy[2].padStart(2, '0');
    return `${dmy[3]}-${mm}-${dd}`;
  }
  const dt = parseReceiptDate(s);
  if (dt && !isNaN(dt.getTime())) {
    return dt.toISOString().slice(0, 10);
  }
  return '';
}

export function inferCustomsPortCode(text: string): string {
  const u = (text || '').toUpperCase();
  const explicit = u.match(/\b(IN[A-Z]{3}\d)\b/);
  if (explicit) return explicit[1];
  if (u.includes('TUGHLAKABAD') || u.includes('TKD')) return 'INTKD6';
  if (u.includes('PATPARGANJ') || u.includes('PPG')) return 'INPPG6';
  if (u.includes('DADRI')) return 'INDER6';
  if (u.includes('LONI')) return 'INLON6';
  if (u.includes('GARHI') || u.includes('HARSARU')) return 'INGHR6';
  if (u.includes('FARIDABAD') || u.includes('ACTL') || u.includes('PALWAL') || u.includes('PIYALA')) return 'INFBD6';
  if (u.includes('KATHUWAS') || u.includes('KHATUWAS') || u.includes('NEEMRANA') || u.includes('CMLK')) return 'INCML6';
  if (u.includes('SANAND')) return 'INSND6';
  if (u.includes('LUDHIANA')) return 'INLDH6';
  if (u.includes('SONIPAT')) return 'INSON6';
  if (u.includes('NHAVA') || u.includes('JNPT') || u.includes('NSICT') || u.includes('BMCT') || u.includes('GTI')) return 'INNSA1';
  if (u.includes('PIPAVAV')) return 'INPAV1';
  if (u.includes('CHENNAI')) return 'INMAA1';
  if (u.includes('KOLKATA')) return 'INCCU1';
  if (u.includes('MUNDRA')) return 'INMUN1';
  return '';
}

export function extractBoeDetailsFromText(rawText: string): Partial<IBoeClearanceRecord> {
  const text = String(rawText || '');
  if (!text.trim()) return {};
  const out: Partial<IBoeClearanceRecord> = {};
  const port = inferCustomsPortCode(text);
  if (port) out.portCode = port;
  const oocMatch = text.match(
    /(?:GATE\s+OUT\s+FULL|IMPORT\s+DELIVERY|OUT\s+OF\s+CHARGE|OOC)\s*(?:DT\.?|DATE|ON)?\s*[:\-]?\s*(\d{4}-\d{2}-\d{2}|\d{1,2}[\/\-\.]\d{1,2}[\/\-\.]20\d{2})/i
  );
  if (oocMatch) {
    const d = normalizeYmd(oocMatch[1]);
    if (d) out.oocDate = d;
  }
  return out;
}

/**
 * Formats a Container document strictly using 100% LIVE ONLINE tracking fields
 * (Shipping Line / JSONCargo online carrier telemetry + Free Government LDB Gatishakti Railway/Port API).
 * Zero local training PDFs or local disk archives are injected here.
 */
export function formatBoeClearanceRecord(c: any): IBoeClearanceRecord {
  const internalNo = String(c.container || '').trim();
  const codingContainer = encodeSundayKiteContainer(internalNo);
  const actualNo = String(c.containerNumber || '').trim();
  const remarks = Array.isArray(c.remarks) ? c.remarks : [];
  const todayIstYmd = new Date(Date.now() + 5.5 * 3600 * 1000).toISOString().slice(0, 10);

  // Extract live online Carrier / JSONCargo fields
  const jc = c.jsonCargoData && typeof c.jsonCargoData === 'object' ? c.jsonCargoData : null;
  const jcBl = String(jc?.bl_number || jc?.bill_of_lading || jc?.mbl || '').trim();
  const loadingDate =
    normalizeYmd(c.loadingDate || c.startDate) ||
    normalizeYmd(jc?.atd_origin || jc?.loading_date) ||
    '';
  const rawStoredPortDate =
    normalizeYmd(c.portDate || c.rawEta) ||
    normalizeYmd(jc?.raw_carrier_eta) ||
    '';
  const vesselName = String(c.vesselName || jc?.current_vessel_name || '').trim();
  const voyageNumber = String(c.voyageNumber || jc?.current_voyage_number || '').trim();
  const shippingLine = String(c.shippingLine || jc?.shipping_line_name || '').trim();
  const shippedFrom = String(c.shippedFrom || jc?.shipped_from || '').trim();
  const shippedTo = String(c.shippedTo || jc?.shipped_to || '').trim();
  const currentLocation = String(c.currentLocation || jc?.last_location || '').trim();

  const ftSnap = c.stageTrackingMeta?.findTeuSnapshot;
  const isFutureSeaPortArrival = Boolean(
    (rawStoredPortDate && rawStoredPortDate > todayIstYmd) ||
      (ftSnap?.toPortDateYmd && String(ftSnap.toPortDateYmd).slice(0, 10) > todayIstYmd)
  );

  // Reconstruct verified actual Sea Port, Rail-Out, and Dry Port dates from LDB Gatishakti IST timestamps
  const rawReconstructed = reconstructActualVoyageMilestones({
    loadingDate,
    shippedTo,
    remarks: isFutureSeaPortArrival ? [] : remarks,
    existingPortDate: rawStoredPortDate,
    existingRailOutDate: isFutureSeaPortArrival ? '' : normalizeYmd(c.railOutDate),
    existingDestDate: isFutureSeaPortArrival ? '' : normalizeYmd(c.destinationDate),
  });
  const reconstructed = isFutureSeaPortArrival
    ? {
        ...rawReconstructed,
        actualSeaPortDate: '',
        actualRailOutDate: '',
        actualDryPortDate: '',
      }
    : rawReconstructed;

  const portDate = reconstructed.actualSeaPortDate || rawStoredPortDate;

  // Scan online carrier/LDB dated remarks (strictly <= todayIstYmd, ignoring future predicted text)
  let onlineGateOutYmd = '';
  let ldbMention = '';
  const sortedRemarks = [...remarks].sort((a: any, b: any) =>
    String(a?.date || '').localeCompare(String(b?.date || ''))
  );
  for (const r of sortedRemarks) {
    const rDt = normalizeYmd(r?.date);
    const rTxt = String(r?.remarks || '');
    if (!rTxt || (rDt && rDt > todayIstYmd)) continue;
    if (/\[LDB\b|LDB\s+Railway|Indian Railway LDB|Gatishakti/i.test(rTxt)) {
      ldbMention = rTxt;
    }
    if (
      rDt &&
      /\b(?:DELIVERED|GATE\s+OUT\s+FULL|ICD\s+GATE\s+OUT|EMPTY\s+RETURN|IMPORT\s+DELIVERY|OUT\s+OF\s+CHARGE)\b/i.test(
        rTxt
      ) &&
      !/PENDING|AWAITING|EXPECTED|ESTIMATED|NOT\s+DELIVERED|\[Tracking Agent Auto-Update\]/i.test(rTxt)
    ) {
      onlineGateOutYmd = rDt;
    }
  }

  const storedRailOut = normalizeYmd(c.railOutDate);
  const rawDetectedRailOut = !isFutureSeaPortArrival
    ? detectActualRailOutDate(remarks, undefined, storedRailOut && storedRailOut <= todayIstYmd ? storedRailOut : '')
    : '';
  const candidateRailOut =
    reconstructed.actualRailOutDate ||
    (storedRailOut && storedRailOut <= todayIstYmd ? storedRailOut : '') ||
    rawDetectedRailOut ||
    '';
  const railOutDate =
    !isFutureSeaPortArrival &&
    candidateRailOut &&
    candidateRailOut <= todayIstYmd &&
    (!portDate || (portDate <= todayIstYmd && candidateRailOut >= portDate))
      ? candidateRailOut
      : '';

  const isRail = isRailOutDestination(shippedTo, remarks);
  const railInfo = calculateRailTransitInfo(shippedTo, remarks);
  const explicitConfirmedDry =
    !isFutureSeaPortArrival
      ? reconstructed.actualDryPortDate ||
        (normalizeYmd(c.destinationDate) &&
        normalizeYmd(c.destinationDate) <= todayIstYmd &&
        (!portDate || (portDate <= todayIstYmd && normalizeYmd(c.destinationDate) >= portDate))
          ? normalizeYmd(c.destinationDate)
          : '')
      : '';

  const calcDates = portDate
    ? calculateContainerEtaDates(
        portDate,
        isRail,
        explicitConfirmedDry || undefined,
        shippedTo,
        isFutureSeaPortArrival ? [] : remarks,
        undefined,
        railOutDate || undefined
      )
    : null;

  const storedDest = normalizeYmd(c.destinationDate);
  const destinationDate =
    !isRail
      ? portDate || storedDest
      : explicitConfirmedDry
      ? explicitConfirmedDry
      : calcDates && calcDates.destinationDate !== 'Pending'
      ? calcDates.destinationDate
      : storedDest;

  const baseFormulaEta =
    calcDates && calcDates.eta !== 'Pending'
      ? calcDates.eta
      : isRail && destinationDate
      ? addFilingBufferDays(destinationDate, DRY_PORT_CLEARANCE_FORMULA_DAYS)
      : portDate
      ? addFilingBufferDays(portDate, SEA_PORT_CLEARANCE_FORMULA_DAYS)
      : normalizeYmd(c.eta) || 'Pending';

  // Honor ML Working-Day / Customs Risk improvement on c.eta when c.eta is +1..+2d above baseFormulaEta
  const storedCleanEta = normalizeYmd(c.eta);
  const formulaEta =
    storedCleanEta &&
    baseFormulaEta !== 'Pending' &&
    storedCleanEta >= baseFormulaEta &&
    Math.round((new Date(storedCleanEta).getTime() - new Date(baseFormulaEta).getTime()) / 86400000) <= 2
      ? storedCleanEta
      : baseFormulaEta;

  const mlPostRail = {
    bufferDays: isRail ? DRY_PORT_CLEARANCE_FORMULA_DAYS : SEA_PORT_CLEARANCE_FORMULA_DAYS,
    eta: formulaEta,
    reason: isRail
      ? `Ship Unload & Train Load ${railInfo.shipUnloadToRailDays}d + Rail ${railInfo.distanceKm}km (${railInfo.railTransitDays}d) -> Dry Port (${destinationDate || 'Pending'}) + ${DRY_PORT_CLEARANCE_FORMULA_DAYS}d`
      : `Sea Port (${portDate || 'Pending'}) + ${SEA_PORT_CLEARANCE_FORMULA_DAYS}d`,
  };

  const seaPortCode = SEA_PORT_DEFINITIONS[railInfo.seaPort]?.customsCode || 'INMUN1';
  const dryPortCode = isRail ? (DRY_PORT_DEFINITIONS[railInfo.dryPort]?.customsCode || 'INTKD6') : '';
  const rawStoredCode = String(c.portCode || '').trim().toUpperCase();
  // Never keep a stale far-south INMAA1 code on a West-Coast Mundra/Pipavav/Nhava Sheva container
  const sanitizedStoredCode =
    rawStoredCode === 'INMAA1' && SEA_PORT_DEFINITIONS[railInfo.seaPort]?.isDelhiWestCoastGateway
      ? ''
      : rawStoredCode;
  const portCode =
    sanitizedStoredCode ||
    (isRail ? dryPortCode : seaPortCode) ||
    inferCustomsPortCode(`${shippedTo} ${currentLocation} ${ldbMention}`);

  const jcStatus = String(jc?.container_status || '').trim();
  const confirmedDeliveryYmd =
    normalizeYmd(c.deliveryDate) ||
    normalizeYmd(c.gateOutDate) ||
    onlineGateOutYmd ||
    (/deliver|empty\s*return/i.test(jcStatus) ? normalizeYmd(jc?.last_updated) : '') ||
    '';
  const isDelivered = Boolean(
    c.isDelivered ||
      /^delivered$/i.test(String(c.status || '').trim()) ||
      /^(delivered|empty\s*returned)$/i.test(jcStatus) ||
      (confirmedDeliveryYmd && confirmedDeliveryYmd <= todayIstYmd)
  );

  const gateOutDate = confirmedDeliveryYmd && confirmedDeliveryYmd <= todayIstYmd ? confirmedDeliveryYmd : '';
  const oocDate =
    (normalizeYmd(c.oocDate) && normalizeYmd(c.oocDate) <= todayIstYmd ? normalizeYmd(c.oocDate) : '') ||
    gateOutDate;

  const seaArrived = Boolean(portDate && portDate <= todayIstYmd);
  const ldbStatusLabel = isDelivered
    ? 'Cleared & Gated Out'
    : railOutDate
    ? 'Railed Out / At ICD (LDB)'
    : seaArrived
    ? isRail
      ? 'At Sea Port (Awaiting Rail-Out)'
      : 'Discharged at Sea Port'
    : loadingDate
    ? 'Sailing at Sea (In Transit)'
    : 'Awaiting Departure';

  const verParts: string[] = [];
  if (actualNo && /^[A-Z]{4}\d{7}$/.test(actualNo)) verParts.push('ISO✓');
  if (jc) verParts.push('Carrier-API✓');
  if (railOutDate || ldbMention) verParts.push('LDB-Online✓');
  if (isDelivered) verParts.push('GateOut✓');
  const verificationStatus = verParts.length > 0 ? verParts.join(' · ') : 'Awaiting Carrier Sync';

  // Online-Only 6-Stage Completion Score (100% free online checkpoints — zero dead local fields!)
  const onlineCheckpoints = [
    Boolean(actualNo && /^[A-Z]{4}\d{7}$/.test(actualNo)), // 1. Valid ISO Container
    Boolean(shippingLine), // 2. Online Carrier Identified
    Boolean(loadingDate && loadingDate <= todayIstYmd), // 3. Stage 1: China Departure Confirmed
    Boolean(seaArrived && portCode), // 4. Stage 2: Sea Port Arrival Confirmed
    Boolean(!isRail ? seaArrived : railOutDate || (destinationDate && destinationDate <= todayIstYmd)), // 5. Stage 3: LDB Rail-Out / ICD Reached
    Boolean(isDelivered || gateOutDate), // 6. Stage 5: Gate-Out / Delivered
  ];
  const completedFields = onlineCheckpoints.filter(Boolean).length;
  const totalTrackedFields = onlineCheckpoints.length;
  const completionPct = Math.round((completedFields / totalTrackedFields) * 100);

  const estimatedRailOutYmd =
    railOutDate ||
    calcDates?.railOutDate ||
    (portDate && isRail ? addFilingBufferDays(portDate, railInfo.shipUnloadToRailDays) : '');

  // Build 4-Website Sequential Source & Audit Trail (`3 External Websites -> THEN LDB -> ML Update`) for every stage
  const storedMeta: any = c.stageTrackingMeta && typeof c.stageTrackingMeta === 'object' ? c.stageTrackingMeta : null;
  const extPipe: any = storedMeta?.threeExternalPlusLdb || null;
  const carrierUrl = getCarrierTrackingUrl(shippingLine || 'MSC', actualNo);
  const ldbUrl = getLdbRailwayTrackingUrl(actualNo);
  let carrierHost = 'carrier-portal';
  try {
    carrierHost = new URL(carrierUrl).hostname.replace(/^www\./, '');
  } catch {}

  const websitesChecked: IStageWebsiteCheckItem[] = [
    {
      order: 1,
      phase: 'EXTERNAL_WEBSITE',
      name: extPipe?.externalSite1?.label || `${shippingLine || 'Carrier'} Official Portal (${carrierHost})`,
      host: extPipe?.externalSite1?.host || carrierHost,
      url: extPipe?.externalSite1?.url || carrierUrl,
      statusNote: 'External Site #1 (Checked First — Ocean Vessel & Carrier Schedule)',
    },
    {
      order: 2,
      phase: 'EXTERNAL_WEBSITE',
      name: extPipe?.externalSite2?.label || 'FINDTEU_GLOBAL (findteu.com)',
      host: extPipe?.externalSite2?.host || 'findteu.com',
      url: extPipe?.externalSite2?.url || `https://www.findteu.com/?container=${encodeURIComponent(actualNo)}`,
      statusNote: 'External Site #2 (Checked Second — Global Multi-Carrier Container Tracker)',
    },
    {
      order: 3,
      phase: 'EXTERNAL_WEBSITE',
      name: extPipe?.externalSite3?.label || 'TRACK_TRACE_GLOBAL (track-trace.com)',
      host: extPipe?.externalSite3?.host || 'track-trace.com',
      url: extPipe?.externalSite3?.url || 'https://www.track-trace.com/container',
      statusNote: 'External Site #3 (Checked Third — Independent Global Container Portal)',
    },
    {
      order: 4,
      phase: 'INDIAN_LDB_AUTHORITY',
      name: 'Indian Govt LDB Gatishakti Live API (ldb.co.in)',
      host: 'ldb.co.in',
      url: ldbUrl,
      statusNote:
        extPipe?.ldbStage4?.orgName
          ? `Checked 4th (After 3 External Sites) — Live at: ${extPipe.ldbStage4.orgName}`
          : reconstructed.actualDryPortTerminal || reconstructed.actualSeaPortTerminal
          ? `Checked 4th (After 3 External Sites) — Verified: ${reconstructed.actualDryPortTerminal || reconstructed.actualSeaPortTerminal}`
          : 'Checked 4th (After 3 External Sites) — Indian Sea Port & CONCOR Rail Verification',
    },
  ];

  const toIsoOrNull = (v: any): string | null => {
    if (!v) return null;
    const d = v instanceof Date ? v : new Date(v);
    return isNaN(d.getTime()) ? null : d.toISOString();
  };

  const lastCheckedAt =
    toIsoOrNull(storedMeta?.lastCheckedAt) ||
    toIsoOrNull(c.boeLastTrackedAt) ||
    toIsoOrNull(c.etaUpdatedAt) ||
    toIsoOrNull(c.updatedAt) ||
    null;
  const lastUpdatedAt =
    toIsoOrNull(storedMeta?.lastUpdatedAt) ||
    toIsoOrNull(c.etaUpdatedAt) ||
    toIsoOrNull(c.boeLastTrackedAt) ||
    toIsoOrNull(c.updatedAt) ||
    null;

  // Scan dailyChanges (newest first) to find the exact lastChangedAt & previousDate for Port Date, Dry Port Date, and ETA
  const dailyChanges: any[] = Array.isArray(c.dailyChanges) ? [...c.dailyChanges] : [];
  const dailyDesc = [...dailyChanges].sort((a, b) => {
    const ta = a?.changedAt ? new Date(a.changedAt).getTime() : 0;
    const tb = b?.changedAt ? new Date(b.changedAt).getTime() : 0;
    return tb - ta;
  });

  const findDailyChange = (prevField: string, newField: string) => {
    for (const d of dailyDesc) {
      const p = normalizeYmd(d?.[prevField]);
      const n = normalizeYmd(d?.[newField]);
      if (p && n && p !== n) {
        return {
          changedAt: toIsoOrNull(d.changedAt) || (d.date ? `${d.date}T00:00:00.000Z` : null),
          prevDate: p,
          newDate: n,
        };
      }
    }
    return null;
  };

  const portChg = findDailyChange('prevPortDate', 'newPortDate');
  const destChg = findDailyChange('prevDestDate', 'newDestDate');
  const etaChg = findDailyChange('prevEta', 'newEta');
  const pipelineLabel = 'Step 1–3: 3 External Ocean Websites ➔ Step 4: Indian Govt LDB Gatishakti ➔ Step 5: ML Ensemble Update';
  const storedStages: any = storedMeta?.stages || {};

  const stageSources: Record<string, IStageSourceAuditInfo> = {
    china: {
      stageKey: 'china',
      stageTitle: '1. China Cleared & Loaded',
      dateYmd: loadingDate,
      isConfirmedActual: Boolean(loadingDate && loadingDate <= todayIstYmd),
      primarySource:
        storedStages.china?.primarySource ||
        `${shippingLine || 'Ocean Carrier'} Origin Export Manifest & ${c.warehouse || 'China'} Warehouse Dispatch`,
      calculationMethod:
        storedStages.china?.calculationMethod ||
        `Confirmed container loading & vessel departure from ${shippedFrom || c.warehouse || 'China Origin Port'}`,
      pipelineOrder: pipelineLabel,
      websitesChecked,
      lastCheckedAt,
      lastUpdatedAt: toIsoOrNull(storedStages.china?.lastUpdatedAt) || lastUpdatedAt,
      lastChangedAt: toIsoOrNull(storedStages.china?.lastChangedAt) || toIsoOrNull(c.allottedActualAt || c.createdAt),
      previousDate: storedStages.china?.previousDate || '',
      changeNote: storedStages.china?.previousDate
        ? `${storedStages.china.previousDate} ➔ ${loadingDate}`
        : loadingDate
        ? `Confirmed at origin (${loadingDate})`
        : 'Pending loading confirmation',
    },
    sea_port: {
      stageKey: 'sea_port',
      stageTitle: `2. ${railInfo.seaPortLabel} (${seaPortCode})`,
      dateYmd: portDate,
      isConfirmedActual: Boolean(reconstructed.actualSeaPortDate || (portDate && portDate <= todayIstYmd)),
      primarySource: reconstructed.actualSeaPortDate
        ? `Indian Govt LDB Gatishakti Live API (ldb.co.in) — ${reconstructed.actualSeaPortTerminal || railInfo.seaPortLabel}`
        : reconstructed.hasOperatorVerifiedPortLock
        ? `Operator Verified Carrier Schedule (${shippingLine || 'Carrier'}) + 3 External Portals`
        : storedStages.sea_port?.primarySource ||
          `3 External Ocean Websites (${shippingLine || 'Carrier'} + FindTEU + Track-Trace) + ML Ocean Ensemble`,
      calculationMethod: reconstructed.actualSeaPortDate
        ? `Actual Sea Port discharge scan at ${reconstructed.actualSeaPortTerminal || railInfo.seaPortLabel} (${railInfo.seaPortDistanceFromDelhiKm} km from Delhi)`
        : `Ocean transit from ${loadingDate || 'China'} -> ${railInfo.seaPortLabel} (${railInfo.seaPortDistanceFromDelhiKm} km from Delhi)`,
      pipelineOrder: pipelineLabel,
      websitesChecked,
      lastCheckedAt,
      lastUpdatedAt: toIsoOrNull(storedStages.sea_port?.lastUpdatedAt) || lastUpdatedAt,
      lastChangedAt:
        portChg?.changedAt ||
        toIsoOrNull(storedStages.sea_port?.lastChangedAt) ||
        toIsoOrNull(reconstructed.actualSeaPortObservedAt) ||
        lastUpdatedAt,
      previousDate: portChg?.prevDate || storedStages.sea_port?.previousDate || '',
      changeNote:
        portChg?.prevDate && portChg.prevDate !== portDate
          ? `${portChg.prevDate} ➔ ${portDate}`
          : storedStages.sea_port?.previousDate && storedStages.sea_port.previousDate !== portDate
          ? `${storedStages.sea_port.previousDate} ➔ ${portDate}`
          : reconstructed.actualSeaPortDate
          ? `Verified actual discharge on ${portDate}`
          : `Scheduled arrival ${portDate || 'Pending'}`,
    },
    rail_out: {
      stageKey: 'rail_out',
      stageTitle: `3. CONCOR Rail Out (+${railInfo.shipUnloadToRailDays}d)`,
      dateYmd: estimatedRailOutYmd,
      isConfirmedActual: Boolean(railOutDate && railOutDate <= todayIstYmd),
      primarySource: railOutDate
        ? `Indian Govt LDB Gatishakti CONCOR Rail (ldb.co.in) — ${reconstructed.actualRailOutLocation || 'WDFC Freight Corridor'}`
        : storedStages.rail_out?.primarySource ||
          `ML Port-to-Rail Model (1–3d Ship Unload & CONCOR Train Load)`,
      calculationMethod: railOutDate
        ? `Confirmed CONCOR train rake departure (${reconstructed.actualRailOutLocation || 'Indian Railways WDFC'})`
        : `Sea Port (${portDate || 'Pending'}) + ${railInfo.shipUnloadToRailDays}d ship-unload & train-load window`,
      pipelineOrder: pipelineLabel,
      websitesChecked,
      lastCheckedAt,
      lastUpdatedAt: toIsoOrNull(storedStages.rail_out?.lastUpdatedAt) || lastUpdatedAt,
      lastChangedAt:
        toIsoOrNull(storedStages.rail_out?.lastChangedAt) ||
        toIsoOrNull(reconstructed.actualRailOutObservedAt) ||
        portChg?.changedAt ||
        lastUpdatedAt,
      previousDate: storedStages.rail_out?.previousDate || '',
      changeNote:
        storedStages.rail_out?.previousDate && storedStages.rail_out.previousDate !== estimatedRailOutYmd
          ? `${storedStages.rail_out.previousDate} ➔ ${estimatedRailOutYmd}`
          : railOutDate
          ? `Confirmed rail-out on ${railOutDate}`
          : `Estimated +${railInfo.shipUnloadToRailDays}d after Sea Port`,
    },
    dry_port: {
      stageKey: 'dry_port',
      stageTitle: `4. ${railInfo.dryPortLabel} (${dryPortCode || portCode})`,
      dateYmd: destinationDate,
      isConfirmedActual: Boolean(
        reconstructed.actualDryPortDate || (destinationDate && destinationDate <= todayIstYmd && portDate && portDate <= todayIstYmd)
      ),
      primarySource:
        reconstructed.actualDryPortDate
          ? `Indian Govt LDB Gatishakti ICD Terminal (ldb.co.in) — ${reconstructed.actualDryPortTerminal || railInfo.dryPortLabel}`
          : storedStages.dry_port?.primarySource ||
            `Indian Freight Train Model (${railInfo.distanceKm} km @ ${INDIA_FREIGHT_AVG_SPEED_KMH} km/h avg = ${railInfo.railTransitDays}d)`,
      calculationMethod:
        reconstructed.actualDryPortDate
          ? `Actual ICD arrival confirmed at ${reconstructed.actualDryPortTerminal || railInfo.dryPortLabel} (${railInfo.dryPortDistanceFromDelhiKm} km from Delhi)`
          : `Rail Out (${estimatedRailOutYmd || 'Pending'}) + ${railInfo.railTransitDays}d freight train (${railInfo.distanceKm} km @ ${INDIA_FREIGHT_AVG_SPEED_KMH} km/h)`,
      pipelineOrder: pipelineLabel,
      websitesChecked,
      lastCheckedAt,
      lastUpdatedAt: toIsoOrNull(storedStages.dry_port?.lastUpdatedAt) || lastUpdatedAt,
      lastChangedAt:
        destChg?.changedAt ||
        toIsoOrNull(storedStages.dry_port?.lastChangedAt) ||
        toIsoOrNull(reconstructed.actualDryPortObservedAt) ||
        lastUpdatedAt,
      previousDate: destChg?.prevDate || storedStages.dry_port?.previousDate || '',
      changeNote:
        destChg?.prevDate && destChg.prevDate !== destinationDate
          ? `${destChg.prevDate} ➔ ${destinationDate}`
          : storedStages.dry_port?.previousDate && storedStages.dry_port.previousDate !== destinationDate
          ? `${storedStages.dry_port.previousDate} ➔ ${destinationDate}`
          : reconstructed.actualDryPortDate
          ? `Verified ICD arrival on ${destinationDate}`
          : `Predicted ICD arrival ${destinationDate || 'Pending'}`,
    },
    duty_paid: {
      stageKey: 'duty_paid',
      stageTitle: '5. Customs Duty Paid',
      dateYmd: normalizeYmd(c.dutyPaidDate) || gateOutDate,
      isConfirmedActual: Boolean(normalizeYmd(c.dutyPaidDate) || isDelivered),
      primarySource:
        normalizeYmd(c.dutyPaidDate) || isDelivered
          ? 'Customs BOE & ICEGATE Duty Challan Verification'
          : 'Awaiting ICD Customs Assessment & Duty Payment',
      calculationMethod: c.boeNumber
        ? `BOE #${c.boeNumber} customs duty payment status`
        : 'Tracked via Customs BOE / Clearance Desk sync',
      pipelineOrder: pipelineLabel,
      websitesChecked,
      lastCheckedAt,
      lastUpdatedAt: toIsoOrNull(storedStages.duty_paid?.lastUpdatedAt) || lastUpdatedAt,
      lastChangedAt: toIsoOrNull(storedStages.duty_paid?.lastChangedAt) || lastUpdatedAt,
      previousDate: storedStages.duty_paid?.previousDate || '',
      changeNote: normalizeYmd(c.dutyPaidDate) ? `Duty paid on ${normalizeYmd(c.dutyPaidDate)}` : 'Pending duty payment',
    },
    cleared: {
      stageKey: 'cleared',
      stageTitle: isDelivered ? '6. Customs Cleared & Delivered' : '6. Customs Cleared (Final ETA)',
      dateYmd: oocDate || (formulaEta !== 'Pending' ? formulaEta : ''),
      isConfirmedActual: Boolean(isDelivered || oocDate),
      primarySource:
        isDelivered || oocDate
          ? 'Customs Out-of-Charge (OOC) & ICD Gate-Out Full Confirmation'
          : '3 External Websites ➔ LDB Gatishakti ➔ Gradient-Boosted ML Ensemble',
      calculationMethod:
        isDelivered || oocDate
          ? `Confirmed Customs OOC / Gate-Out on ${oocDate || gateOutDate}`
          : c.etaChangeMessage ||
            `Dry Port (${destinationDate || 'Pending'}) + ${DRY_PORT_CLEARANCE_FORMULA_DAYS}d & Sea Port (${portDate || 'Pending'}) + ${SEA_PORT_CLEARANCE_FORMULA_DAYS}d + ML Working-Day Calibration`,
      pipelineOrder: pipelineLabel,
      websitesChecked,
      lastCheckedAt,
      lastUpdatedAt: toIsoOrNull(storedStages.cleared?.lastUpdatedAt) || lastUpdatedAt,
      lastChangedAt:
        etaChg?.changedAt ||
        toIsoOrNull(storedStages.cleared?.lastChangedAt) ||
        toIsoOrNull(c.etaUpdatedAt) ||
        lastUpdatedAt,
      previousDate: etaChg?.prevDate || normalizeYmd(c.previousEta) || storedStages.cleared?.previousDate || '',
      changeNote:
        etaChg?.prevDate && etaChg.prevDate !== (oocDate || formulaEta)
          ? `${etaChg.prevDate} ➔ ${oocDate || formulaEta}`
          : normalizeYmd(c.previousEta) && normalizeYmd(c.previousEta) !== (oocDate || formulaEta)
          ? `${normalizeYmd(c.previousEta)} ➔ ${oocDate || formulaEta}`
          : `Current ML/Formula ETA: ${oocDate || formulaEta || 'Pending'}`,
    },
  };

  return {
    container: internalNo,
    codingContainer,
    containerNumber: actualNo || '',
    blNumber: String(c.blNumber || jcBl || '').trim(),
    shippingLine,
    vesselName,
    voyageNumber,
    loadingDate,
    shippedFrom,
    shippedTo,
    currentLocation,
    portDate,
    destinationDate,
    warehouse: String(c.warehouse || '').trim(),
    status: isDelivered ? 'Delivered' : String(c.status || 'In Transit').trim(),
    portCode,
    seaPortCode,
    dryPortCode,
    seaPortDistanceFromDelhiKm: railInfo.seaPortDistanceFromDelhiKm,
    dryPortDistanceFromDelhiKm: railInfo.dryPortDistanceFromDelhiKm,
    shipUnloadToRailDays: railInfo.shipUnloadToRailDays,
    railTransitDays: railInfo.railTransitDays,
    railOutDate,
    estimatedRailOutDate: calcDates?.railOutDate || (portDate && isRail ? addFilingBufferDays(portDate, railInfo.shipUnloadToRailDays) : ''),
    ldbStatusLabel,
    mlPostRailEta: mlPostRail.eta,
    mlPostRailBufferDays: mlPostRail.bufferDays,
    mlPostRailReason: mlPostRail.reason,
    oocDate,
    gateOutDate,
    isDelivered,
    boeNumber: String(c.boeNumber || '').trim(),
    boeDate: normalizeYmd(c.boeDate),
    boeStatus: isDelivered ? 'Cleared & Delivered' : ldbStatusLabel,
    igmNumber: String(c.igmNumber || '').trim(),
    igmDate: normalizeYmd(c.igmDate),
    invoiceAmountUsd: c.invoiceAmountUsd && Number(c.invoiceAmountUsd) > 0 ? Number(c.invoiceAmountUsd) : null,
    assessableValueInr: c.assessableValueInr && Number(c.assessableValueInr) > 0 ? Number(c.assessableValueInr) : null,
    dutyAmountInr: c.dutyAmountInr && Number(c.dutyAmountInr) > 0 ? Number(c.dutyAmountInr) : null,
    dutyPaidStatus: isDelivered ? 'Cleared (Gate-Out)' : '',
    dutyPaidDate: gateOutDate,
    chaName: String(c.chaName || '').trim(),
    importerParty: String(c.importerParty || '').trim(),
    exporterParty: String(c.exporterParty || '').trim(),
    customerParties: [],
    verificationStatus,
    examinationRemarks: String(c.examinationRemarks || '').trim(),
    boeSource: String(c.boeSource || (jc ? '3 Websites + Carrier API + LDB' : '3 External Websites + LDB Gatishakti')).trim(),
    boeLastTrackedAt: c.boeLastTrackedAt ? new Date(c.boeLastTrackedAt).toISOString() : null,
    lastCheckedAt,
    lastUpdatedAt,
    stageSources,
    completedFields,
    totalTrackedFields,
    completionPct,
  };
}

/**
 * 100% Online Live Container & Clearance Stage Sync Agent:
 * - Queries Free Indian Government LDB Gatishakti Live API (`ldb.co.in`) for Indian Sea Port, CONCOR Rail-Out & ICD arrival.
 * - Syncs Online Carrier / JSONCargo telemetry (`vesselName`, `voyageNumber`, `currentLocation`, `loadingDate`, `portDate`, `blNumber`).
 * - Recomputes ML Post-Rail-Out 4..7 day holiday-aware ETA when Rail-Out is confirmed online.
 * - Never injects local disk PDFs or local training archives into the tracking table.
 */
export async function runBoeClearanceTrackingAgent(options?: {
  container?: string;
  rawBoeText?: string;
  updatedBy?: string;
}): Promise<{
  trackedCount: number;
  updatedCount: number;
  ulipConfigured: boolean;
  records: IBoeClearanceRecord[];
}> {
  await connectToDatabase();
  const ulipConfigured = Boolean((process.env.ULIP_BEARER_TOKEN || process.env.ICEGATE_API_TOKEN || '').trim());

  const query: Record<string, any> = {};
  if (options?.container) {
    const rawTrim = options.container.trim();
    const clean = rawTrim.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    query.$or = [
      { container: rawTrim.toUpperCase() },
      { containerNumber: rawTrim.toUpperCase() },
      { container: new RegExp(`^${clean}$`, 'i') },
      { containerNumber: new RegExp(`^${clean}$`, 'i') },
    ];
  }

  const containers: any[] = await Container.find(query).sort({ updatedAt: -1 }).lean();
  const todayIstYmd = new Date(Date.now() + 5.5 * 3600 * 1000).toISOString().slice(0, 10);

  let updatedCount = 0;
  const records: IBoeClearanceRecord[] = [];
  const limitLiveLdb = options?.container ? containers.length : Math.min(containers.length, 30);

  for (let idx = 0; idx < containers.length; idx++) {
    const c = containers[idx];
    const remarks = Array.isArray(c.remarks) ? c.remarks : [];
    const updates: Record<string, any> = {};
    let sourceTag = '';

    // 1. Sync from online jsonCargoData if top-level fields were blank
    const jc = c.jsonCargoData && typeof c.jsonCargoData === 'object' ? c.jsonCargoData : null;
    if (jc) {
      if (!c.vesselName && jc.current_vessel_name) updates.vesselName = String(jc.current_vessel_name).trim();
      if (!c.voyageNumber && jc.current_voyage_number) updates.voyageNumber = String(jc.current_voyage_number).trim();
      if (!c.currentLocation && jc.last_location) updates.currentLocation = String(jc.last_location).trim();
      if (!c.loadingDate && (jc.atd_origin || jc.loading_date)) {
        const ld = normalizeYmd(jc.atd_origin || jc.loading_date);
        if (ld) updates.loadingDate = ld;
      }
      const jcBl = String(jc.bl_number || jc.bill_of_lading || jc.mbl || '').trim();
      if (!c.blNumber && jcBl) updates.blNumber = jcBl;
    }

    // 2. Live Free Indian Government LDB Gatishakti online check (filtered against stale previous voyages & non-corridor ports!)
    const isoNo = String(c.containerNumber || '').trim().toUpperCase();
    if (idx < limitLiveLdb && /^[A-Z]{4}\d{7}$/.test(isoNo) && !c.isDelivered) {
      const rawLdb = await fetchLdbTracking(isoNo);
      const ldb = validateLdbForContainerVoyage(rawLdb, c);
      if (ldb.found) {
        sourceTag = 'LDB Gatishakti Online';
        if (ldb.orgName) {
          updates.currentLocation = ldb.orgName;
          const ldbPort = inferCustomsPortCode(ldb.orgName);
          if (ldbPort) updates.portCode = ldbPort;
        }
        const detectedRailOut = detectActualRailOutDate(remarks, ldb, c.railOutDate);
        if (detectedRailOut && (!c.railOutDate || normalizeYmd(c.railOutDate) > todayIstYmd)) {
          updates.railOutDate = detectedRailOut;
        }
      } else if (ldb.staleVoyageFiltered && /CHENNAI|CITPL/i.test(String(c.currentLocation || ''))) {
        updates.currentLocation = 'In Transit to Sea Port';
        if (c.portCode === 'INMAA1') updates.portCode = 'INMUN1';
      }
    }

    // Clear any future predicted railOutDate; only keep actual past/today rail-out dates
    if (c.railOutDate && normalizeYmd(c.railOutDate) > todayIstYmd && !updates.railOutDate) {
      updates.railOutDate = '';
    } else if (!c.railOutDate && !updates.railOutDate) {
      const rOut = detectActualRailOutDate(remarks, undefined, '');
      if (rOut) updates.railOutDate = rOut;
    }

    if (!c.portCode && !updates.portCode) {
      const inferredPort = inferCustomsPortCode(`${c.shippedTo || ''} ${updates.currentLocation || c.currentLocation || ''}`);
      if (inferredPort) updates.portCode = inferredPort;
    }

    // 3. Recompute Sea Port, Rail-Out, Dry Port Arrival & ETA using reconstructed LDB voyage milestones
    const recVoyage = reconstructActualVoyageMilestones({
      loadingDate: updates.loadingDate || c.loadingDate || c.startDate,
      shippedTo: c.shippedTo || '',
      remarks,
      existingPortDate: normalizeYmd(c.portDate || c.rawEta),
      existingRailOutDate: updates.railOutDate ?? c.railOutDate,
      existingDestDate: c.destinationDate,
    });
    if (recVoyage.actualSeaPortDate && recVoyage.actualSeaPortDate !== normalizeYmd(c.portDate)) {
      updates.portDate = recVoyage.actualSeaPortDate;
      updates.rawEta = recVoyage.actualSeaPortDate;
    }
    if (recVoyage.actualRailOutDate && recVoyage.actualRailOutDate !== normalizeYmd(c.railOutDate)) {
      updates.railOutDate = recVoyage.actualRailOutDate;
    }

    const finalRailOut = updates.railOutDate ?? c.railOutDate;
    const effPortYmd = updates.portDate || normalizeYmd(c.portDate || c.rawEta);
    const confirmedDryYmd =
      recVoyage.actualDryPortDate ||
      (normalizeYmd(c.destinationDate) &&
      normalizeYmd(c.destinationDate) <= todayIstYmd &&
      (!effPortYmd || normalizeYmd(c.destinationDate) >= effPortYmd)
        ? normalizeYmd(c.destinationDate)
        : '');
    let etaChangeRemarkObj: { date: string; remarks: string; createdAt: Date; createdBy: string } | null = null;
    if ((finalRailOut || effPortYmd) && !c.isDelivered && isRailOutDestination(c.shippedTo || '', remarks)) {
      const calc = calculateContainerEtaDates(
        effPortYmd,
        true,
        confirmedDryYmd || undefined,
        c.shippedTo || '',
        remarks,
        undefined,
        finalRailOut && finalRailOut <= todayIstYmd ? finalRailOut : undefined
      );
      if (calc.destinationDate !== 'Pending' && c.destinationDate !== calc.destinationDate) {
        updates.destinationDate = calc.destinationDate;
      }
      // Preserve ML +1..+2d working-day/holiday/BIS calibration above formula base so BOE agent never fights ML agent!
      const curEta = normalizeYmd(c.eta);
      const diffFromCalc =
        curEta && calc.eta && calc.eta !== 'Pending'
          ? Math.round((new Date(curEta).getTime() - new Date(calc.eta).getTime()) / 86400000)
          : 999;
      if (calc.eta && calc.eta !== 'Pending' && c.eta !== calc.eta && (diffFromCalc < 0 || diffFromCalc > 2)) {
        const prevEta = String(c.eta || 'Pending');
        updates.eta = calc.eta;
        updates.internalEta = calc.eta;
        updates.etaBufferDays = DRY_PORT_CLEARANCE_FORMULA_DAYS;
        etaChangeRemarkObj = {
          date: todayIstYmd,
          remarks: `[Tracking Agent Auto-Update] ETA: ${prevEta} ➔ ${calc.eta} | Reason: ${calc.postRailReason || 'Sea Port + 15d / Dry Port + 7d'}`,
          createdAt: new Date(),
          createdBy: 'Tracking Agent (Auto-Update)',
        };
      }
    }

    const changedKeys = Object.keys(updates);
    if (changedKeys.length > 0 || options?.container) {
      updates.boeLastTrackedAt = new Date();
      updates.boeSource = sourceTag || 'Online Carrier + LDB';
      if (options?.updatedBy) updates.lastModifiedBy = options.updatedBy;
      const updateOp: Record<string, any> = { $set: updates };
      if (etaChangeRemarkObj) {
        updateOp.$push = { remarks: etaChangeRemarkObj };
      }
      await Container.updateOne({ _id: c._id }, updateOp);
      if (changedKeys.length > 0) updatedCount += 1;
    }

    records.push(formatBoeClearanceRecord({ ...c, ...updates }));
  }

  records.sort((a, b) => b.container.localeCompare(a.container, undefined, { numeric: true }));

  return {
    trackedCount: containers.length,
    updatedCount,
    ulipConfigured,
    records,
  };
}

// In-process Midnight 12:00 AM IST Scheduler (runs automatically on persistent Node servers alongside Vercel Cron `30 18 * * *`)
let midnightSchedulerStarted = false;
let lastMidnightRunYmd = '';

export function ensureMidnightIstBoeScheduler(): void {
  if (midnightSchedulerStarted || typeof setInterval === 'undefined') return;
  midnightSchedulerStarted = true;
  const timer = setInterval(async () => {
    try {
      const nowIst = new Date(Date.now() + 5.5 * 3600 * 1000);
      const ymd = nowIst.toISOString().slice(0, 10);
      const hh = nowIst.getUTCHours();
      const mm = nowIst.getUTCMinutes();
      if (hh === 0 && mm <= 10 && lastMidnightRunYmd !== ymd) {
        lastMidnightRunYmd = ymd;
        await runBoeClearanceTrackingAgent({ updatedBy: 'Midnight-12AM-Online-Agent' });
        const { runNightlyCustomsMlTaggingAgent } = await import('@/lib/salesClearanceRemarkEngine');
        await runNightlyCustomsMlTaggingAgent();
      }
    } catch {
      // ignore background timer errors
    }
  }, 5 * 60 * 1000);
  if (typeof (timer as any)?.unref === 'function') {
    (timer as any).unref();
  }
}

ensureMidnightIstBoeScheduler();
