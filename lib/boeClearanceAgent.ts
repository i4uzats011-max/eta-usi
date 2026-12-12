import { connectToDatabase } from '@/lib/mongodb';
import Container from '@/models/Container';
import { fetchLdbTracking } from '@/lib/containerTrackingAgent';
import { encodeSundayKiteContainer } from '@/lib/sundayKiteContainer';
import {
  computeMlPostRailOutBufferEta,
  detectActualRailOutDate,
  isRailOutDestination,
  parseReceiptDate,
} from '@/lib/dateUtils';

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
  portCode: string; // Indian Customs Port / ICD Code (INMUN1, INNSA1, INTKD6, INKTW6, etc.)
  railOutDate: string; // Stage 3: Live LDB Gatishakti CONCOR Rail-Out Date (Online ldb.co.in)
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
  const portDate =
    normalizeYmd(c.portDate || c.rawEta) ||
    normalizeYmd(jc?.raw_carrier_eta) ||
    '';
  const vesselName = String(c.vesselName || jc?.current_vessel_name || '').trim();
  const voyageNumber = String(c.voyageNumber || jc?.current_voyage_number || '').trim();
  const shippingLine = String(c.shippingLine || jc?.shipping_line_name || '').trim();
  const shippedFrom = String(c.shippedFrom || jc?.shipped_from || '').trim();
  const shippedTo = String(c.shippedTo || jc?.shipped_to || '').trim();
  const currentLocation = String(c.currentLocation || jc?.last_location || '').trim();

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
    if (/\[LDB\b|LDB\s+Railway|Gatishakti/i.test(rTxt)) {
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
  const railOutDate =
    (storedRailOut && storedRailOut <= todayIstYmd ? storedRailOut : '') ||
    detectActualRailOutDate(remarks, undefined, storedRailOut && storedRailOut <= todayIstYmd ? storedRailOut : '') ||
    '';

  const isRail = isRailOutDestination(shippedTo, remarks);
  const destinationDate = normalizeYmd(c.destinationDate);
  const postRailAnchor = railOutDate || destinationDate || portDate || '';
  const mlPostRail =
    isRail && postRailAnchor
      ? computeMlPostRailOutBufferEta({ anchorDate: postRailAnchor })
      : {
          bufferDays: isRail ? 5 : 0,
          eta: normalizeYmd(c.eta) || 'Pending',
          reason: isRail ? 'Awaiting online LDB Rail-Out date' : 'Direct Sea Port clearance',
        };

  const portCode =
    String(c.portCode || '').trim() ||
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
    railOutDate,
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
    boeSource: String(c.boeSource || (jc ? 'Live Carrier + LDB Online' : 'Online Tracker')).trim(),
    boeLastTrackedAt: c.boeLastTrackedAt ? new Date(c.boeLastTrackedAt).toISOString() : null,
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
    const clean = options.container.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    query.$or = [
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

    // 2. Live Free Indian Government LDB Gatishakti online check
    const isoNo = String(c.containerNumber || '').trim().toUpperCase();
    if (idx < limitLiveLdb && /^[A-Z]{4}\d{7}$/.test(isoNo) && !c.isDelivered) {
      const ldb = await fetchLdbTracking(isoNo);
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

    // 3. Recompute ML Post-Rail-Out 4..7d Holiday-Aware ETA whenever online railOutDate is confirmed
    const finalRailOut = updates.railOutDate ?? c.railOutDate;
    let etaChangeRemarkObj: { date: string; remarks: string; createdAt: Date; createdBy: string } | null = null;
    if (finalRailOut && finalRailOut <= todayIstYmd && !c.isDelivered && isRailOutDestination(c.shippedTo || '', remarks)) {
      const mlPost = computeMlPostRailOutBufferEta({ anchorDate: finalRailOut });
      if (mlPost.eta && mlPost.eta !== 'Pending' && c.eta !== mlPost.eta) {
        const prevEta = String(c.eta || 'Pending');
        updates.eta = mlPost.eta;
        updates.internalEta = mlPost.eta;
        updates.etaBufferDays = mlPost.bufferDays;
        etaChangeRemarkObj = {
          date: todayIstYmd,
          remarks: `[Tracking Agent Auto-Update] ETA: ${prevEta} ➔ ${mlPost.eta} | Reason: Rail-Out ${finalRailOut} + ${mlPost.bufferDays}d ML Post-Rail-Out buffer (${mlPost.reason})`,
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
