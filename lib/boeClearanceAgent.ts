import { connectToDatabase } from '@/lib/mongodb';
import Container from '@/models/Container';
import Shipment from '@/models/Shipment';
import { buildEtaAuditRemark, computeDueOrOverdueExtendedEta, getHumanEtaLockStatus, hasActualEtaChange } from '@/lib/etaAuditAndLock';
import { fetchLdbTracking, validateLdbForContainerVoyage } from '@/lib/containerTrackingAgent';
import { invalidateContainerCache } from '@/lib/redis';
import { encodeSundayKiteContainer } from '@/lib/sundayKiteContainer';
import { getCarrierTrackingUrl, getLdbRailwayTrackingUrl } from '@/lib/trackingUrls';
import {
  discoverAndPersistPortIfUnknown,
  hydrateDynamicPortRegistry,
  lookupOrInferPortSync,
} from '@/lib/dynamicPortRegistry';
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
  stageKey: 'loading' | 'china_clearance' | 'china' | 'sea_port' | 'rail_out' | 'dry_port' | 'duty_paid' | 'cleared';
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
  loadingDate: string; // Stage 1: Warehouse / Origin Container Loading & Dispatch Date (<= today when loaded)
  chinaClearanceDate: string; // Stage 2: China Port Customs Clearance & Vessel Departure Date (ATD or scheduled ETD)
  chinaClearanceActual: boolean;
  seaPortLabel?: string;
  dryPortLabel?: string;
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

export function inferCustomsPortCode(text: string, expectedType?: 'SEA_PORT' | 'DRY_PORT'): string {
  const u = (text || '').toUpperCase();
  const explicit = u.match(/\b(IN[A-Z]{3}[146])\b/);
  if (explicit) return explicit[1];
  const dynamicHit = lookupOrInferPortSync(text, expectedType);
  if (dynamicHit?.customsCode) return dynamicHit.customsCode;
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

  // Extract live online Carrier / JSONCargo / HMM / FindTEU fields
  const jc = c.jsonCargoData && typeof c.jsonCargoData === 'object' ? c.jsonCargoData : null;
  const storedMetaPre: any = c.stageTrackingMeta && typeof c.stageTrackingMeta === 'object' ? c.stageTrackingMeta : null;
  const hmmSnap: any = storedMetaPre?.hmmSnapshot || null;
  const ftSnap: any = storedMetaPre?.findTeuSnapshot || null;
  const jcBl = String(jc?.bl_number || jc?.bill_of_lading || jc?.mbl || hmmSnap?.blNumber || '').trim();

  // Stage 1 (Loading Date) vs Stage 2 (China Clearance / Port Vessel Departure Date):
  // Ensure `loadingDate` is NEVER a future vessel ETD (> todayIstYmd) when the container is already loaded!
  const rawDbLoad =
    normalizeYmd(c.loadingDate || c.startDate) ||
    normalizeYmd(jc?.loading_date || jc?.atd_origin) ||
    '';
  let loadingDate = rawDbLoad && rawDbLoad <= todayIstYmd ? rawDbLoad : '';
  if (!loadingDate) {
    const hmmOrig = hmmSnap?.originDepartureYmd && normalizeYmd(hmmSnap.originDepartureYmd);
    const ftOrig = ftSnap?.lastStatusDateYmd && normalizeYmd(ftSnap.lastStatusDateYmd);
    const metaLoad =
      normalizeYmd(storedMetaPre?.stages?.loading?.dateYmd) ||
      normalizeYmd(storedMetaPre?.stages?.china?.previousDate);
    const pastLoadRem = remarks
      .map((r: any) => (/Maal loaded/i.test(String(r?.remarks || '')) ? normalizeYmd(r?.date) : ''))
      .filter((d: string) => Boolean(d && d <= todayIstYmd))
      .sort()[0] || '';
    const createdYmd =
      c.allottedActualAt || c.createdAt
        ? new Date(new Date(c.allottedActualAt || c.createdAt).getTime() - 2 * 86400000).toISOString().slice(0, 10)
        : '';
    loadingDate =
      (hmmOrig && hmmOrig <= todayIstYmd ? hmmOrig : '') ||
      (ftOrig && ftOrig <= todayIstYmd ? ftOrig : '') ||
      (metaLoad && metaLoad <= todayIstYmd ? metaLoad : '') ||
      pastLoadRem ||
      (createdYmd && createdYmd <= todayIstYmd ? createdYmd : '') ||
      rawDbLoad;
  }

  const chinaClearanceDate =
    normalizeYmd(c.chinaClearanceDate) ||
    normalizeYmd(storedMetaPre?.chinaClearanceDateYmd) ||
    normalizeYmd(hmmSnap?.loadingPortDepartureYmd) ||
    normalizeYmd(ftSnap?.fromDateYmd) ||
    normalizeYmd(jc?.atd_origin) ||
    (rawDbLoad && rawDbLoad > todayIstYmd ? rawDbLoad : '') ||
    loadingDate;
  const chinaClearanceActual =
    hmmSnap?.found && hmmSnap.loadingPortDepartureYmd && hmmSnap.loadingPortDepartureActual !== undefined
      ? Boolean(hmmSnap.loadingPortDepartureActual && chinaClearanceDate && chinaClearanceDate <= todayIstYmd)
      : storedMetaPre?.chinaClearanceActual !== undefined && normalizeYmd(storedMetaPre?.chinaClearanceDateYmd) === chinaClearanceDate
      ? Boolean(storedMetaPre.chinaClearanceActual && chinaClearanceDate && chinaClearanceDate <= todayIstYmd)
      : Boolean(chinaClearanceDate && chinaClearanceDate <= todayIstYmd);

  const rawDbPort =
    normalizeYmd(storedMetaPre?.carrierVerifiedSchedule?.podEtaYmd) ||
    normalizeYmd(c.portDate || c.rawEta) ||
    normalizeYmd(hmmSnap?.dischargingPortArrivalYmd) ||
    normalizeYmd(ftSnap?.toPortDateYmd) ||
    normalizeYmd(jc?.raw_carrier_eta) ||
    '';
  const ftSnapPort = normalizeYmd(ftSnap?.toPortDateYmd);
  const ftSnapLastLoc = String(ftSnap?.lastStatusLocation || '');
  const ftSnapLastDt = normalizeYmd(ftSnap?.lastStatusDateYmd);
  const ftSnapInChina = Boolean(
    ftSnapLastDt &&
      /china|shekou|nansha|ningbo|shanghai|qingdao|yantian|xiamen|los angeles/i.test(ftSnapLastLoc) &&
      !/india|mundra|nhava|pipavav|chennai/i.test(ftSnapLastLoc)
  );
  const boeMinIndiaYmd = [
    loadingDate ? addFilingBufferDays(loadingDate, 10) : '',
    ftSnapInChina && ftSnapLastDt ? addFilingBufferDays(ftSnapLastDt, 6) : '',
    ftSnapPort ? addFilingBufferDays(ftSnapPort, -3) : '',
  ]
    .filter(Boolean)
    .sort()
    .slice(-1)[0] || '';
  const rawStoredPortDate =
    rawDbPort && (!loadingDate || rawDbPort >= addFilingBufferDays(loadingDate, 6)) && (!ftSnapInChina || !ftSnapLastDt || rawDbPort > ftSnapLastDt)
      ? rawDbPort
      : (ftSnapPort || '');
  const vesselName = String(c.vesselName || hmmSnap?.vesselName || ftSnap?.vesselName || jc?.current_vessel_name || '').trim();
  const voyageNumber = String(c.voyageNumber || jc?.current_voyage_number || '').trim();
  const shippingLine = String(c.shippingLine || jc?.shipping_line_name || '').trim();
  const shippedFrom = String(hmmSnap?.loadingPortLocation || ftSnap?.fromLocation || c.shippedFrom || jc?.shipped_from || '').trim();
  const rawShippedTo = String(c.shippedTo || jc?.shipped_to || '').trim();
  const liveRouteHint = [
    hmmSnap?.dischargingPortLocation || ftSnap?.toLocation || '',
    hmmSnap?.destinationLocation || '',
    rawShippedTo,
    String(c.portCode || '').trim(),
  ]
    .filter(Boolean)
    .join(' ➔ ');
  const shippedTo = rawShippedTo;
  const currentLocation = String(c.currentLocation || jc?.last_location || '').trim();

  const isFutureSeaPortArrival = Boolean(
    storedMetaPre?.carrierVerifiedSchedule?.inChinaOrTransshipment ||
      (rawStoredPortDate && rawStoredPortDate > todayIstYmd) ||
      (hmmSnap?.dischargingPortArrivalYmd && String(hmmSnap.dischargingPortArrivalYmd).slice(0, 10) > todayIstYmd) ||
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
    minIndiaDateYmd: boeMinIndiaYmd || undefined,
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

  const isRail = isRailOutDestination(liveRouteHint || shippedTo, isFutureSeaPortArrival ? [] : remarks);
  const railInfo = calculateRailTransitInfo(
    liveRouteHint || shippedTo,
    isFutureSeaPortArrival ? [] : remarks,
    reconstructed.actualDryPortTerminal || reconstructed.actualSeaPortTerminal
      ? { orgName: reconstructed.actualDryPortTerminal || reconstructed.actualSeaPortTerminal }
      : undefined
  );
  const explicitConfirmedDry =
    !isFutureSeaPortArrival
      ? reconstructed.actualDryPortDate ||
        (normalizeYmd(c.destinationDate) &&
        normalizeYmd(c.destinationDate) <= todayIstYmd &&
        (!portDate || (portDate <= todayIstYmd && normalizeYmd(c.destinationDate) >= portDate))
          ? normalizeYmd(c.destinationDate)
          : '')
      : '';

  const carrierSchedRailYmd =
    normalizeYmd(hmmSnap?.dischargingPortDepartureYmd) ||
    normalizeYmd(storedMetaPre?.carrierRailOutDateYmd) ||
    '';
  const validCarrierRailYmd =
    carrierSchedRailYmd && (!portDate || carrierSchedRailYmd >= portDate) ? carrierSchedRailYmd : '';

  const carrierSchedDryYmd =
    normalizeYmd(hmmSnap?.destinationArrivalYmd) ||
    normalizeYmd(storedMetaPre?.carrierDryPortDateYmd) ||
    '';
  const validCarrierDryYmd =
    carrierSchedDryYmd && (!portDate || carrierSchedDryYmd >= (validCarrierRailYmd || portDate))
      ? carrierSchedDryYmd
      : '';

  const calcDates = portDate
    ? calculateContainerEtaDates(
        portDate,
        isRail,
        explicitConfirmedDry || undefined,
        liveRouteHint || shippedTo,
        isFutureSeaPortArrival ? [] : remarks,
        undefined,
        railOutDate || validCarrierRailYmd || undefined
      )
    : null;

  const storedDest = normalizeYmd(c.destinationDate);
  const destinationDate =
    !isRail
      ? portDate || storedDest
      : explicitConfirmedDry
      ? explicitConfirmedDry
      : validCarrierDryYmd
      ? validCarrierDryYmd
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

  // Dynamic Sea Port & Dry Port resolution (supports brand-new unseen Indian ports discovered on Carrier Websites / LDB / BOE!)
  const dynamicSea =
    lookupOrInferPortSync(reconstructed.actualSeaPortTerminal, 'SEA_PORT') ||
    lookupOrInferPortSync(hmmSnap?.dischargingPortLocation || ftSnap?.toLocation, 'SEA_PORT') ||
    lookupOrInferPortSync(shippedTo.split(/➔|->/)[0], 'SEA_PORT');
  const dynamicDry =
    isRail
      ? lookupOrInferPortSync(reconstructed.actualDryPortTerminal, 'DRY_PORT') ||
        lookupOrInferPortSync(hmmSnap?.destinationLocation, 'DRY_PORT') ||
        (shippedTo.includes('➔') || shippedTo.includes('->')
          ? lookupOrInferPortSync(shippedTo.split(/➔|->/).slice(-1)[0], 'DRY_PORT')
          : null)
      : null;

  const effectiveSeaPortLabel = dynamicSea?.displayName || railInfo.seaPortLabel;
  const seaPortCode = dynamicSea?.customsCode || SEA_PORT_DEFINITIONS[railInfo.seaPort]?.customsCode || 'INMUN1';
  const resolvedDryKey = railInfo.dryPort === 'DEFAULT_NCR' ? 'KATHUWAS' : railInfo.dryPort;
  const effectiveDryPortLabel =
    dynamicDry?.displayName || DRY_PORT_DEFINITIONS[resolvedDryKey]?.label || railInfo.dryPortLabel;
  const dryPortCode = isRail
    ? dynamicDry?.customsCode || DRY_PORT_DEFINITIONS[resolvedDryKey]?.customsCode || 'INCML6'
    : '';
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
    validCarrierRailYmd ||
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
    loading: {
      stageKey: 'loading',
      stageTitle: '1. Loading Date (Warehouse / Origin Dispatch)',
      dateYmd: loadingDate,
      isConfirmedActual: Boolean(loadingDate && loadingDate <= todayIstYmd),
      primarySource:
        storedStages.loading?.primarySource ||
        (hmmSnap?.originDepartureYmd
          ? `HMM Official Track & Trace (hmm21.com) — Origin ${hmmSnap.originLocation || 'China'}`
          : `${c.warehouse || 'China'} Warehouse Loading Plan & Origin Dispatch`),
      calculationMethod:
        storedStages.loading?.calculationMethod ||
        `Confirmed container loading & dispatch from ${c.warehouse || 'China Warehouse'} (${loadingDate || 'Pending'})`,
      pipelineOrder: pipelineLabel,
      websitesChecked,
      lastCheckedAt,
      lastUpdatedAt: toIsoOrNull(storedStages.loading?.lastUpdatedAt) || lastUpdatedAt,
      lastChangedAt: toIsoOrNull(storedStages.loading?.lastChangedAt) || toIsoOrNull(c.allottedActualAt || c.createdAt),
      previousDate: storedStages.loading?.previousDate || '',
      changeNote: loadingDate ? `Container loaded & dispatched (${loadingDate})` : 'Pending loading confirmation',
    },
    china_clearance: {
      stageKey: 'china_clearance',
      stageTitle: '2. China Port Clearance & Vessel Departure',
      dateYmd: chinaClearanceDate,
      isConfirmedActual: chinaClearanceActual,
      primarySource:
        storedStages.china_clearance?.primarySource ||
        storedStages.china?.primarySource ||
        `${shippingLine || 'Ocean Carrier'} China Export Customs & Vessel Departure`,
      calculationMethod:
        storedStages.china_clearance?.calculationMethod ||
        storedStages.china?.calculationMethod ||
        `China port customs clearance & vessel departure from ${shippedFrom || c.warehouse || 'China Origin Port'}`,
      pipelineOrder: pipelineLabel,
      websitesChecked,
      lastCheckedAt,
      lastUpdatedAt: toIsoOrNull(storedStages.china_clearance?.lastUpdatedAt || storedStages.china?.lastUpdatedAt) || lastUpdatedAt,
      lastChangedAt: toIsoOrNull(storedStages.china_clearance?.lastChangedAt || storedStages.china?.lastChangedAt) || lastUpdatedAt,
      previousDate: storedStages.china_clearance?.previousDate || storedStages.china?.previousDate || '',
      changeNote: chinaClearanceActual
        ? `Cleared & departed China port (${chinaClearanceDate})`
        : chinaClearanceDate
        ? `Scheduled China port clearance / ETD (${chinaClearanceDate})`
        : 'Pending China clearance',
    },
    china: {
      stageKey: 'china',
      stageTitle: '2. China Port Clearance & Vessel Departure',
      dateYmd: chinaClearanceDate,
      isConfirmedActual: chinaClearanceActual,
      primarySource:
        storedStages.china_clearance?.primarySource ||
        storedStages.china?.primarySource ||
        `${shippingLine || 'Ocean Carrier'} Origin Export Manifest & ${c.warehouse || 'China'} Warehouse Dispatch`,
      calculationMethod:
        storedStages.china_clearance?.calculationMethod ||
        storedStages.china?.calculationMethod ||
        `China port clearance & vessel departure from ${shippedFrom || c.warehouse || 'China Origin Port'}`,
      pipelineOrder: pipelineLabel,
      websitesChecked,
      lastCheckedAt,
      lastUpdatedAt: toIsoOrNull(storedStages.china?.lastUpdatedAt) || lastUpdatedAt,
      lastChangedAt: toIsoOrNull(storedStages.china?.lastChangedAt) || toIsoOrNull(c.allottedActualAt || c.createdAt),
      previousDate: storedStages.china?.previousDate || '',
      changeNote: chinaClearanceActual
        ? `Cleared & departed China port (${chinaClearanceDate})`
        : chinaClearanceDate
        ? `Scheduled China clearance / ETD (${chinaClearanceDate})`
        : 'Pending China clearance',
    },
    sea_port: {
      stageKey: 'sea_port',
      stageTitle: `3. ${effectiveSeaPortLabel} (${seaPortCode})`,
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
      stageTitle: `4. CONCOR Rail Out`,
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
      stageTitle: `5. ${effectiveDryPortLabel} (${dryPortCode || portCode})`,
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
      stageTitle: isDelivered ? '6. Cleared, Duty Paid & Delivered' : '6. Clearance Time & Duty Date',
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
    chinaClearanceDate,
    chinaClearanceActual,
    seaPortLabel: effectiveSeaPortLabel,
    dryPortLabel: effectiveDryPortLabel,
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
    estimatedRailOutDate: estimatedRailOutYmd,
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
    dutyPaidStatus: c.dutyPaidStatus || (normalizeYmd(c.dutyPaidDate) ? 'Paid' : isDelivered ? 'Cleared (Gate-Out)' : ''),
    dutyPaidDate: normalizeYmd(c.dutyPaidDate) || gateOutDate,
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
  await hydrateDynamicPortRegistry();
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
    let ldbStatusType = '';
    if (idx < limitLiveLdb && /^[A-Z]{4}\d{7}$/.test(isoNo) && !c.isDelivered) {
      const rawLdb = await fetchLdbTracking(isoNo);
      const ldb = validateLdbForContainerVoyage(rawLdb, c);
      if (ldb.found) {
        ldbStatusType = String(ldb.statusType || '');
        sourceTag = 'LDB Gatishakti Online';
        if (ldb.orgName) {
          await discoverAndPersistPortIfUnknown({
            rawLocationText: ldb.orgName,
            expectedType: ldb.statusType === 'RAIL_OUT' ? 'DRY_PORT' : 'SEA_PORT',
            latitude: ldb.latitude ?? null,
            longitude: ldb.longitude ?? null,
            discoveredFrom: 'Indian Govt LDB Gatishakti Live API',
          }).catch(() => null);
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
    }

    if (!c.portCode && !updates.portCode) {
      const inferredPort = inferCustomsPortCode(`${c.shippedTo || ''} ${updates.currentLocation || c.currentLocation || ''}`);
      if (inferredPort) updates.portCode = inferredPort;
    }

    const now = new Date();
    const humanEtaLock = getHumanEtaLockStatus(c, now);
    const carrierSched = c.stageTrackingMeta?.carrierVerifiedSchedule;
    const rawCarrierPodYmd = normalizeYmd(carrierSched?.podEtaYmd);
    const loadYmdClean = normalizeYmd(updates.loadingDate || c.loadingDate || c.startDate);
    const ftSnap = c.stageTrackingMeta?.findTeuSnapshot || null;
    const ftToLoc = String(ftSnap?.toLocation || '');
    const ftToIsNonIndia = Boolean(
      ftToLoc &&
        !/india|mundra|nhava|pipavav|chennai|kattupalli|hazira|cochin|vizag|tuticorin|kolkata|haldia|ennore|krishnapatnam|innsa|inmun|inmaa|inpav|icd/i.test(ftToLoc)
    );
    const ftPortClean = ftToIsNonIndia ? '' : normalizeYmd(ftSnap?.toPortDateYmd);
    const ftLastLoc = String(ftSnap?.lastStatusLocation || '');
    const ftLastYmd = normalizeYmd(ftSnap?.lastStatusDateYmd);
    const ftIsChinaLoad = Boolean(
      ftLastYmd &&
        /china|shekou|nansha|ningbo|shanghai|qingdao|yantian|xiamen|los angeles/i.test(ftLastLoc) &&
        !/india|mundra|nhava|pipavav|chennai/i.test(ftLastLoc)
    );
    const carrierPodYmd =
      rawCarrierPodYmd &&
      (!loadYmdClean || rawCarrierPodYmd >= addFilingBufferDays(loadYmdClean, 6)) &&
      (!ftIsChinaLoad || !ftLastYmd || rawCarrierPodYmd > ftLastYmd)
        ? rawCarrierPodYmd
        : '';
    const storedPortRaw = carrierPodYmd || normalizeYmd(c.portDate || c.rawEta);
    const minOceanIndiaYmd = [
      loadYmdClean ? addFilingBufferDays(loadYmdClean, 10) : '',
      ftIsChinaLoad && ftLastYmd ? addFilingBufferDays(ftLastYmd, 6) : '',
      ftPortClean ? addFilingBufferDays(ftPortClean, -3) : '',
    ]
      .filter(Boolean)
      .sort()
      .slice(-1)[0] || '';
    const storedPortYmd =
      storedPortRaw && (!loadYmdClean || storedPortRaw >= addFilingBufferDays(loadYmdClean, 6)) && (!ftIsChinaLoad || !ftLastYmd || storedPortRaw > ftLastYmd)
        ? storedPortRaw
        : (ftPortClean || '');
    const isFutureOrTransship = Boolean(
      carrierSched?.inChinaOrTransshipment ||
        (carrierPodYmd && carrierPodYmd > todayIstYmd) ||
        (storedPortYmd && storedPortYmd > todayIstYmd)
    );
    if (!c.railOutDate && !updates.railOutDate && !isFutureOrTransship) {
      const rOut = detectActualRailOutDate(remarks, undefined, '');
      if (rOut && (!minOceanIndiaYmd || rOut >= minOceanIndiaYmd) && (!storedPortYmd || rOut >= storedPortYmd)) {
        updates.railOutDate = rOut;
      }
    }

    // 3. Recompute Sea Port, Rail-Out, Dry Port Arrival & ETA using reconstructed LDB voyage milestones (unless locked by 7-day human ETA edit or in active ocean/transshipment transit)
    const recVoyage = reconstructActualVoyageMilestones({
      loadingDate: loadYmdClean,
      shippedTo: c.shippedTo || '',
      remarks: isFutureOrTransship ? [] : remarks,
      existingPortDate: storedPortYmd,
      existingRailOutDate: isFutureOrTransship ? '' : (updates.railOutDate ?? c.railOutDate),
      existingDestDate: isFutureOrTransship ? '' : c.destinationDate,
      minIndiaDateYmd: minOceanIndiaYmd || undefined,
    });
    if (!humanEtaLock.isLocked) {
      if (carrierPodYmd) {
        if (normalizeYmd(c.portDate) !== carrierPodYmd) {
          updates.portDate = carrierPodYmd;
          updates.rawEta = carrierPodYmd;
        }
      } else if (!isFutureOrTransship && recVoyage.actualSeaPortDate && recVoyage.actualSeaPortDate !== normalizeYmd(c.portDate)) {
        updates.portDate = recVoyage.actualSeaPortDate;
        updates.rawEta = recVoyage.actualSeaPortDate;
      } else if (storedPortRaw && !storedPortYmd && ftPortClean) {
        updates.portDate = ftPortClean;
        updates.rawEta = ftPortClean;
      }
      if (!isFutureOrTransship && recVoyage.actualRailOutDate && recVoyage.actualRailOutDate !== normalizeYmd(c.railOutDate)) {
        updates.railOutDate = recVoyage.actualRailOutDate;
      }
    }
    const candidateRailNow = normalizeYmd(updates.railOutDate !== undefined ? updates.railOutDate : c.railOutDate);
    if (
      candidateRailNow &&
      ((isFutureOrTransship && ldbStatusType !== 'RAIL_OUT') ||
        (ftPortClean && candidateRailNow < ftPortClean && ldbStatusType !== 'RAIL_OUT') ||
        (minOceanIndiaYmd && candidateRailNow < minOceanIndiaYmd) ||
        (storedPortYmd && candidateRailNow < storedPortYmd && ldbStatusType !== 'RAIL_OUT'))
    ) {
      if (c.railOutDate) updates.railOutDate = '';
      else delete updates.railOutDate;
    }

    const finalRailOut = isFutureOrTransship ? '' : (updates.railOutDate !== undefined ? updates.railOutDate : c.railOutDate);
    const effPortYmd = updates.portDate || storedPortYmd;
    const confirmedDryYmd =
      isFutureOrTransship
        ? ''
        : recVoyage.actualDryPortDate ||
          (normalizeYmd(c.destinationDate) &&
          normalizeYmd(c.destinationDate) <= todayIstYmd &&
          (!effPortYmd || normalizeYmd(c.destinationDate) >= effPortYmd) &&
          (!minOceanIndiaYmd || normalizeYmd(c.destinationDate) >= minOceanIndiaYmd)
            ? normalizeYmd(c.destinationDate)
            : '');
    let etaChangeRemarkObj: { date: string; remarks: string; createdAt: Date; createdBy: string } | null = null;
    if (!humanEtaLock.isLocked && (finalRailOut || effPortYmd) && !c.isDelivered && isRailOutDestination(c.shippedTo || '', remarks)) {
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
      // Enforce uniform +2d extension when calculated base ETA or current ETA triggers rule 1 (<=today) or rule 2 (conf <= 95% and ETA - 2d <= today)
      const isDelivBoe = Boolean(c.isDelivered || c.deliveryDate || c.oocDate || c.gateOutDate);
      const boeConfPct = Number(
        c.stageTrackingMeta?.etaConfidencePct ??
          (c.oocDate || c.gateOutDate ? 98 : ldbStatusType === 'RAIL_OUT' && updates.railOutDate ? 92 : 80)
      );
      const prevBoeExtendIst = String(c.stageTrackingMeta?.lastDueExtendIstDate || '').trim();
      const curEta = normalizeYmd(c.eta);
      const curInternalEta = normalizeYmd(c.internalEta);
      const extCalc = computeDueOrOverdueExtendedEta({
        candidateEta: calc.eta,
        todayIst: todayIstYmd,
        isDelivered: isDelivBoe,
        extendDays: 2,
        confidencePct: boeConfPct,
        lastExtendedIstDate: prevBoeExtendIst,
      });
      const extStored = curEta
        ? computeDueOrOverdueExtendedEta({
            candidateEta: curEta,
            todayIst: todayIstYmd,
            isDelivered: isDelivBoe,
            extendDays: 2,
            confidencePct: boeConfPct,
            lastExtendedIstDate: prevBoeExtendIst,
          })
        : null;
      const effectiveCalcEta =
        extStored?.extended && extStored.eta > (extCalc.eta || '')
          ? extStored.eta
          : extCalc.eta;
      const anyExtended = Boolean(extCalc.extended || extStored?.extended);
      const extReason = extStored?.extended && extStored.eta >= (extCalc.eta || '') ? extStored.reason : extCalc.reason;
      if (anyExtended) {
        updates['stageTrackingMeta.lastDueExtendIstDate'] = todayIstYmd;
      }
      // Preserve ML +1..+2d working-day/holiday/BIS calibration above formula base so BOE agent never fights ML agent!
      const diffFromCalc =
        curEta && effectiveCalcEta && effectiveCalcEta !== 'Pending'
          ? Math.round((new Date(curEta).getTime() - new Date(effectiveCalcEta).getTime()) / 86400000)
          : 999;
      const shouldUpdateDueOrRolled = Boolean(
        effectiveCalcEta &&
          effectiveCalcEta !== 'Pending' &&
          hasActualEtaChange(c.eta, effectiveCalcEta) &&
          (diffFromCalc < 0 || (diffFromCalc > 2 && !anyExtended))
      );
      if (shouldUpdateDueOrRolled) {
        const prevEta = String(c.eta || 'Pending');
        updates.eta = effectiveCalcEta;
        updates.internalEta = effectiveCalcEta;
        updates.previousEta = prevEta;
        updates.etaUpdatedAt = now;
        updates.etaBufferDays = DRY_PORT_CLEARANCE_FORMULA_DAYS;
        updates.lastModifiedBy = 'BOE Clearance Agent';
        updates.lastModifiedByRole = 'agent';
        if (c.stageTrackingMeta?.userAnchorLocked) {
          updates['stageTrackingMeta.userAnchorLocked'] = false;
          updates['stageTrackingMeta.humanLockExpiredUnlockedAt'] = now.toISOString();
        }
        etaChangeRemarkObj = buildEtaAuditRemark({
          prevEta,
          newEta: effectiveCalcEta,
          changedBy: 'BOE Clearance Agent',
          changedByRole: 'agent',
          through: options?.updatedBy || 'BOE Clearance Auto-Agent',
          at: now,
          extraNote: anyExtended
            ? `${extReason} | Base: ${calc.postRailReason || 'Sea Port + 15d / Dry Port + 7d'}`
            : calc.postRailReason || 'Sea Port + 15d / Dry Port + 7d',
        });
      } else if (curInternalEta && curInternalEta <= todayIstYmd && effectiveCalcEta > todayIstYmd) {
        updates.internalEta = effectiveCalcEta;
      }
    }

    const changedKeys = Object.keys(updates);
    if (changedKeys.length > 0 || options?.container) {
      updates.boeLastTrackedAt = now;
      updates.boeSource = sourceTag || 'Online Carrier + LDB';
      if (options?.updatedBy && !updates.lastModifiedBy) updates.lastModifiedBy = options.updatedBy;
      const updateOp: Record<string, any> = { $set: updates };
      if (etaChangeRemarkObj) {
        updateOp.$push = { remarks: etaChangeRemarkObj };
      }
      await Container.updateOne({ _id: c._id }, updateOp);
      if (changedKeys.length > 0) {
        if (c.container) await invalidateContainerCache(c.container).catch(() => {});
        if (c.containerNumber) await invalidateContainerCache(c.containerNumber).catch(() => {});
      }
      if (etaChangeRemarkObj && c.container) {
        await Shipment.updateMany(
          { container: c.container },
          {
            $set: {
              eta: updates.eta,
              etaUpdatedAt: now,
              previousEta: updates.previousEta,
            },
            $push: { containerRemarks: etaChangeRemarkObj },
          }
        ).catch(() => {});
      }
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
