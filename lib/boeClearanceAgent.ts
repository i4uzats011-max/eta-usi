import { connectToDatabase } from '@/lib/mongodb';
import Container from '@/models/Container';
import Shipment from '@/models/Shipment';
import ClearanceVectorDoc from '@/models/ClearanceVectorDoc';
import { fetchLdbTracking } from '@/lib/containerTrackingAgent';
import { encodeSundayKiteContainer } from '@/lib/sundayKiteContainer';
import {
  computeMlPostRailOutBufferEta,
  detectActualRailOutDate,
  isRailOutDestination,
  parseReceiptDate,
} from '@/lib/dateUtils';

export interface IBoeClearanceRecord {
  container: string; // Internal container alias (e.g. USSI-301)
  codingContainer: string; // SUNDAYKITE coding container number
  containerNumber: string; // Actual ISO carrier container number (e.g. CMAU7817342)
  blNumber: string;
  shippingLine: string;
  vesselName: string;
  voyageNumber: string;
  shippedFrom: string;
  shippedTo: string;
  currentLocation: string;
  portDate: string;
  destinationDate: string;
  warehouse: string;
  status: string;
  portCode: string;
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
  railOutDate: string;
  mlPostRailEta: string;
  mlPostRailBufferDays: number;
  mlPostRailReason: string;
  oocDate: string;
  gateOutDate: string;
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

function normalizeYmd(raw?: string | null): string {
  if (!raw) return '';
  const s = String(raw).trim();
  if (!s || /^(—|-|n\/a|pending|null|undefined)$/i.test(s)) return '';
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
  if (u.includes('FARIDABAD') || u.includes('ACTL') || u.includes('PALWAL')) return 'INFBD6';
  if (u.includes('KATHUWAS') || u.includes('KHATUWAS') || u.includes('NEEMRANA')) return 'INKTW6';
  if (u.includes('SANAND')) return 'INSND6';
  if (u.includes('LUDHIANA')) return 'INLDH6';
  if (u.includes('NHAVA') || u.includes('JNPT') || u.includes('NSICT')) return 'INNSA1';
  if (u.includes('PIPAVAV')) return 'INPAV1';
  if (u.includes('CHENNAI')) return 'INMAA1';
  if (u.includes('KOLKATA')) return 'INCCU1';
  if (u.includes('MUNDRA')) return 'INMUN1';
  return '';
}

/**
 * Parses BOE Number, BOE Date, Port Code, IGM, Duty, Assessable Value, OOC Date, and CHA
 * from raw BOE PDF text, ICEGATE copy-paste text, container remarks, or supplemental clearance notes.
 */
export function extractBoeDetailsFromText(rawText: string): Partial<{
  boeNumber: string;
  boeDate: string;
  boeStatus: string;
  portCode: string;
  igmNumber: string;
  igmDate: string;
  invoiceAmountUsd: number;
  assessableValueInr: number;
  dutyAmountInr: number;
  dutyPaidStatus: string;
  dutyPaidDate: string;
  oocDate: string;
  railOutDate: string;
  gateOutDate: string;
  chaName: string;
  importerParty: string;
  exporterParty: string;
  customerParties: string[];
  verificationStatus: string;
  examinationRemarks: string;
}> {
  const text = String(rawText || '');
  if (!text.trim()) return {};
  const out: Record<string, any> = {};

  // 1. BOE Number (typically 7 digits on Indian Customs ICEGATE Bill of Entry, or 6-8 digits after BOE / B/E / BE No)
  const boeMatch =
    text.match(/(?:B\.?\s*O\.?\s*E\.?|B\/E|BILL\s+OF\s+ENTRY|BE)\s*(?:NO\.?|NUMBER|#|:|-)?\s*[:\-#]?\s*(\d{6,8})\b/i) ||
    text.match(/\bBE\s*#?\s*(\d{7})\b/i);
  if (boeMatch) {
    out.boeNumber = boeMatch[1];
  }

  // 2. BOE Date
  const boeDateMatch = text.match(
    /(?:B\.?\s*O\.?\s*E\.?|B\/E|BILL\s+OF\s+ENTRY|BE)\s*(?:NO\.?\s*\d{6,8}\s*)?(?:DT\.?|DATE|DATED)?\s*[:\-]?\s*(\d{4}-\d{2}-\d{2}|\d{1,2}[\/\-\.]\d{1,2}[\/\-\.]20\d{2})/i
  );
  if (boeDateMatch) {
    const parsed = normalizeYmd(boeDateMatch[1]);
    if (parsed) out.boeDate = parsed;
  }

  // 3. Port Code
  const port = inferCustomsPortCode(text);
  if (port) out.portCode = port;

  // 4. IGM Number & Date
  const igmMatch = text.match(/\bIGM\s*(?:NO\.?|NUMBER|#|:)?\s*[:\-]?\s*(\d{5,8})\b/i);
  if (igmMatch) out.igmNumber = igmMatch[1];
  const igmDtMatch = text.match(/\bIGM\s*(?:NO\.?\s*\d+\s*)?(?:DT\.?|DATE)\s*[:\-]?\s*(\d{4}-\d{2}-\d{2}|\d{1,2}[\/\-\.]\d{1,2}[\/\-\.]20\d{2})/i);
  if (igmDtMatch) {
    const d = normalizeYmd(igmDtMatch[1]);
    if (d) out.igmDate = d;
  }

  // 5. Total Duty / Assessable Value / Invoice USD
  const dutyMatch = text.match(/(?:TOTAL\s+DUTY|CUSTOMS\s+DUTY|DUTY\s+AMOUNT|DUTY\s+PAYABLE|DUTY\s+PAID)\s*(?:INR|RS\.?|₹)?\s*[:\-]?\s*([\d,]+(?:\.\d{1,2})?)/i);
  if (dutyMatch) {
    const val = parseFloat(dutyMatch[1].replace(/,/g, ''));
    if (Number.isFinite(val) && val > 0) out.dutyAmountInr = Math.round(val * 100) / 100;
  }
  const assMatch = text.match(/(?:ASSESSABLE\s+VALUE|TOTAL\s+ASS\.?\s*VAL(?:UE)?)\s*(?:INR|RS\.?|₹)?\s*[:\-]?\s*([\d,]+(?:\.\d{1,2})?)/i);
  if (assMatch) {
    const val = parseFloat(assMatch[1].replace(/,/g, ''));
    if (Number.isFinite(val) && val > 0) out.assessableValueInr = Math.round(val * 100) / 100;
  }
  const usdMatch = text.match(/(?:INVOICE\s+VALUE|INVOICE\s+AMOUNT|TOTAL\s+USD|CIF\s+USD|FOB\s+USD)\s*(?:USD|\$)?\s*[:\-]?\s*([\d,]+(?:\.\d{1,2})?)/i);
  if (usdMatch) {
    const val = parseFloat(usdMatch[1].replace(/,/g, ''));
    if (Number.isFinite(val) && val > 0) out.invoiceAmountUsd = Math.round(val * 100) / 100;
  }

  // 6. OOC Date / Duty Paid / Status
  const oocMatch = text.match(/(?:OOC|OUT\s+OF\s+CHARGE)\s*(?:DT\.?|DATE|ON)?\s*[:\-]?\s*(\d{4}-\d{2}-\d{2}|\d{1,2}[\/\-\.]\d{1,2}[\/\-\.]20\d{2})/i);
  if (oocMatch) {
    const d = normalizeYmd(oocMatch[1]);
    if (d) out.oocDate = d;
  }
  if (/\bOUT\s+OF\s+CHARGE\b|\bOOC\s+GRANTED\b|\bOOC\s+DONE\b/i.test(text)) {
    out.boeStatus = 'Out of Charge (OOC)';
    out.dutyPaidStatus = 'Paid';
  } else if (/\bDUTY\s+PAID\b|\bCHALLAN\s+PAID\b/i.test(text)) {
    out.dutyPaidStatus = 'Paid';
    out.boeStatus = out.boeStatus || 'Duty Paid';
  } else if (/\bFIRST\s+CHECK\b|\bSECOND\s+CHECK\b|\bEXAMINATION\b|\bOPEN\s+EXAM/i.test(text)) {
    out.boeStatus = 'Examination';
  } else if (/\bUNDER\s+ASSESSMENT\b|\bQUERY\s+RAISED\b/i.test(text)) {
    out.boeStatus = 'Under Assessment';
  } else if (out.boeNumber) {
    out.boeStatus = 'Filed';
  }

  // 7. CHA Name
  const chaMatch = text.match(/\b(?:CHA|CUSTOMS\s+BROKER|CB\s+NAME)\s*[:\-]\s*([A-Za-z0-9\s.&()\-]{3,48})/i);
  if (chaMatch) {
    out.chaName = chaMatch[1].trim().replace(/\s{2,}/g, ' ');
  }

  // 8. Importer / Consignee Name
  const impMatch = text.match(/\b(?:IMPORTER|CONSIGNEE|IEC\s+HOLDER)\s*[:\-]\s*([A-Za-z0-9\s.&(),\-]{3,64})/i);
  if (impMatch) {
    out.importerParty = impMatch[1].trim().replace(/\s{2,}/g, ' ');
  }

  return out;
}

/**
 * Optional official ULIP (Unified Logistics Interface Platform) / ICEGATE API query.
 * NOTE: Never scrapes or bypasses CAPTCHA on enquiry.icegate.gov.in. Uses ONLY sanctioned ULIP API
 * when ULIP_BEARER_TOKEN (and optional ULIP_ICEGATE_URL) is configured in environment variables.
 */
async function queryOfficialUlipIcegateApi(params: {
  containerNumber?: string;
  boeNumber?: string;
  boeDate?: string;
  portCode?: string;
  blNumber?: string;
}): Promise<Partial<IBoeClearanceRecord> | null> {
  const token = (process.env.ULIP_BEARER_TOKEN || process.env.ICEGATE_API_TOKEN || '').trim();
  if (!token) return null;

  const endpoint =
    (process.env.ULIP_ICEGATE_URL || '').trim() ||
    'https://www.ulip.dpiit.gov.in/ulip/v1.0.0/ICEGATE/01';

  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5000);
    const bodyPayload: Record<string, string> = {};
    if (params.boeNumber) bodyPayload.beNo = params.boeNumber;
    if (params.boeDate) bodyPayload.beDate = params.boeDate.replace(/-/g, '');
    if (params.portCode) bodyPayload.portCode = params.portCode;
    if (params.containerNumber) bodyPayload.containerNumber = params.containerNumber;
    if (params.blNumber) bodyPayload.blNo = params.blNumber;

    const res = await fetch(endpoint, {
      method: 'POST',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify(bodyPayload),
      signal: controller.signal,
    });
    clearTimeout(timer);
    if (!res.ok) return null;

    const data: any = await res.json();
    const root = data?.response?.[0]?.response || data?.responseBody || data?.data || data;
    if (!root || typeof root !== 'object') return null;

    return {
      boeNumber: String(root.beNo || root.boeNumber || params.boeNumber || '').trim(),
      boeDate: normalizeYmd(root.beDate || root.boeDate || params.boeDate || ''),
      boeStatus: String(root.beStatus || root.status || '').trim(),
      portCode: String(root.portCode || root.locationCode || params.portCode || '').trim(),
      igmNumber: String(root.igmNo || root.igmNumber || '').trim(),
      igmDate: normalizeYmd(root.igmDate || ''),
      assessableValueInr: root.assessableValue ? Number(root.assessableValue) : null,
      dutyAmountInr: root.totalDuty || root.dutyAmount ? Number(root.totalDuty || root.dutyAmount) : null,
      dutyPaidStatus: root.dutyPaid || root.paymentStatus ? String(root.dutyPaid || root.paymentStatus) : '',
      oocDate: normalizeYmd(root.oocDate || ''),
      chaName: String(root.chaName || '').trim(),
      boeSource: 'ULIP-ICEGATE API',
    };
  } catch {
    return null;
  }
}

export function formatBoeClearanceRecord(
  c: any,
  docMeta?: { totalUsd?: number | null; importerParty?: string; exporterParty?: string; customerParties?: string[] } | null
): IBoeClearanceRecord {
  const docUsd = docMeta?.totalUsd ?? null;
  const internalNo = String(c.container || '').trim();
  const codingContainer = encodeSundayKiteContainer(internalNo);
  const actualNo = String(c.containerNumber || '').trim();
  const remarks = Array.isArray(c.remarks) ? c.remarks : [];
  const remarksBlob = remarks.map((r: any) => `${r?.date || ''} ${r?.remarks || ''}`).join('\n');
  const parsedFromRemarks = extractBoeDetailsFromText(remarksBlob);

  const railOutDate =
    normalizeYmd(c.railOutDate) ||
    detectActualRailOutDate(remarks, undefined, c.railOutDate) ||
    '';
  const isRail = isRailOutDestination(c.shippedTo || '', remarks);
  const postRailAnchor =
    railOutDate ||
    normalizeYmd(c.destinationDate) ||
    normalizeYmd(c.portDate || c.rawEta) ||
    '';
  const mlPostRail =
    isRail && postRailAnchor
      ? computeMlPostRailOutBufferEta({ anchorDate: postRailAnchor })
      : { bufferDays: 5, eta: normalizeYmd(c.eta) || 'Pending', reason: isRail ? 'Awaiting Rail-Out date' : 'Sea Port direct clearance' };

  const boeNumber = String(c.boeNumber || parsedFromRemarks.boeNumber || '').trim();
  const boeDate = normalizeYmd(c.boeDate) || parsedFromRemarks.boeDate || '';
  const portCode =
    String(c.portCode || parsedFromRemarks.portCode || '').trim() ||
    inferCustomsPortCode(`${c.shippedTo || ''} ${c.currentLocation || ''} ${remarksBlob}`);
  const igmNumber = String(c.igmNumber || parsedFromRemarks.igmNumber || '').trim();
  const igmDate = normalizeYmd(c.igmDate) || parsedFromRemarks.igmDate || '';
  const invoiceAmountUsd =
    c.invoiceAmountUsd !== null && c.invoiceAmountUsd !== undefined && Number(c.invoiceAmountUsd) > 0
      ? Number(c.invoiceAmountUsd)
      : docUsd && docUsd > 0
      ? Math.round(docUsd * 100) / 100
      : parsedFromRemarks.invoiceAmountUsd ?? null;
  const assessableValueInr =
    c.assessableValueInr !== null && c.assessableValueInr !== undefined && Number(c.assessableValueInr) > 0
      ? Number(c.assessableValueInr)
      : parsedFromRemarks.assessableValueInr ?? null;
  const dutyAmountInr =
    c.dutyAmountInr !== null && c.dutyAmountInr !== undefined && Number(c.dutyAmountInr) > 0
      ? Number(c.dutyAmountInr)
      : parsedFromRemarks.dutyAmountInr ?? null;
  const oocDate = normalizeYmd(c.oocDate) || parsedFromRemarks.oocDate || (c.isDelivered ? normalizeYmd(c.deliveryDate) : '');
  const gateOutDate = normalizeYmd(c.gateOutDate) || (c.isDelivered ? normalizeYmd(c.deliveryDate) : '');
  const dutyPaidStatus =
    String(c.dutyPaidStatus || parsedFromRemarks.dutyPaidStatus || '').trim() ||
    (oocDate || c.isDelivered ? 'Paid' : dutyAmountInr ? 'Pending' : '');
  const dutyPaidDate = normalizeYmd(c.dutyPaidDate) || '';
  const boeStatus =
    String(c.boeStatus || parsedFromRemarks.boeStatus || '').trim() ||
    (c.isDelivered
      ? 'Cleared & Delivered'
      : oocDate
      ? 'Out of Charge (OOC)'
      : dutyPaidStatus === 'Paid'
      ? 'Duty Paid'
      : boeNumber
      ? 'Filed'
      : 'Pending Filing');
  const chaName = String(c.chaName || parsedFromRemarks.chaName || '').trim();
  const importerParty =
    String(c.importerParty || docMeta?.importerParty || (parsedFromRemarks as any).importerParty || '').trim();
  const exporterParty = String(c.exporterParty || docMeta?.exporterParty || '').trim();
  const customerParties = Array.isArray(docMeta?.customerParties) ? docMeta!.customerParties! : [];
  const examinationRemarks = String(c.examinationRemarks || '').trim();

  // Cross-verification indicator: checks LDB Rail/ISO + Invoice USD vs Assessable Value INR + BOE No
  const verParts: string[] = [];
  if (actualNo && /^[A-Z]{4}\d{7}$/.test(actualNo)) verParts.push('ISO✓');
  if (railOutDate) verParts.push('LDB-Rail✓');
  if (boeNumber && boeDate) verParts.push('BOE✓');
  if (invoiceAmountUsd && assessableValueInr) {
    const impliedFx = assessableValueInr / Math.max(1, invoiceAmountUsd);
    verParts.push(impliedFx >= 75 && impliedFx <= 105 ? `USD↔INR(@₹${impliedFx.toFixed(1)})✓` : `FX-Check(@₹${impliedFx.toFixed(1)})⚠`);
  } else if (invoiceAmountUsd) {
    verParts.push('USD-CI✓');
  }
  const verificationStatus = verParts.length > 0 ? verParts.join(' · ') : 'Awaiting Docs/LDB';

  // Green vs Red field completion scoring across the 10 key clearance checkpoints
  const checkpoints = [
    Boolean(actualNo && actualNo !== '—' && actualNo.length >= 8),
    Boolean(c.blNumber && c.blNumber !== '—'),
    Boolean(portCode),
    Boolean(railOutDate),
    Boolean(boeNumber),
    Boolean(boeDate),
    Boolean(invoiceAmountUsd && invoiceAmountUsd > 0),
    Boolean(dutyAmountInr && dutyAmountInr > 0),
    Boolean(dutyPaidStatus && /paid/i.test(dutyPaidStatus)),
    Boolean(oocDate || c.isDelivered),
  ];
  const completedFields = checkpoints.filter(Boolean).length;
  const totalTrackedFields = checkpoints.length;
  const completionPct = Math.round((completedFields / totalTrackedFields) * 100);

  return {
    container: internalNo,
    codingContainer,
    containerNumber: actualNo || '',
    blNumber: String(c.blNumber || '').trim(),
    shippingLine: String(c.shippingLine || '').trim(),
    vesselName: String(c.vesselName || '').trim(),
    voyageNumber: String(c.voyageNumber || '').trim(),
    shippedFrom: String(c.shippedFrom || '').trim(),
    shippedTo: String(c.shippedTo || '').trim(),
    currentLocation: String(c.currentLocation || '').trim(),
    portDate: normalizeYmd(c.portDate || c.rawEta),
    destinationDate: normalizeYmd(c.destinationDate),
    warehouse: String(c.warehouse || '').trim(),
    status: String(c.status || 'Pending').trim(),
    portCode,
    boeNumber,
    boeDate,
    boeStatus,
    igmNumber,
    igmDate,
    invoiceAmountUsd,
    assessableValueInr,
    dutyAmountInr,
    dutyPaidStatus,
    dutyPaidDate,
    railOutDate,
    mlPostRailEta: mlPostRail.eta,
    mlPostRailBufferDays: mlPostRail.bufferDays,
    mlPostRailReason: mlPostRail.reason,
    oocDate,
    gateOutDate,
    chaName,
    importerParty,
    exporterParty,
    customerParties,
    verificationStatus,
    examinationRemarks,
    boeSource: String(c.boeSource || (boeNumber ? 'Auto-Extracted' : '')).trim(),
    boeLastTrackedAt: c.boeLastTrackedAt ? new Date(c.boeLastTrackedAt).toISOString() : null,
    completedFields,
    totalTrackedFields,
    completionPct,
  };
}

/**
 * Autonomous BOE & Clearance Tracking Agent:
 * 1. Syncs live Rail-Out & ICD arrival via Indian Railway LDB Gatishakti API (zero CAPTCHA).
 * 2. Syncs Invoice USD, BL No, Port Code, and any BOE/CHA details from ClearanceVectorDoc & remarks.
 * 3. Queries official ULIP ICEGATE API when ULIP_BEARER_TOKEN is configured (never attempts CAPTCHA bypass).
 * 4. Recomputes ML Post-Rail-Out 4..7 day holiday-aware ETA when Rail-Out is newly confirmed and persists all updates to MongoDB.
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

  const [containers, vectorDocs, shipmentPartiesAgg]: [any[], any[], any[]] = await Promise.all([
    Container.find(query).sort({ updatedAt: -1 }).lean(),
    ClearanceVectorDoc.find({}).select('containerNo header supplementalNotes aiSummary vectorData sourceDocuments').lean(),
    Shipment.aggregate([
      { $match: { container: { $exists: true, $nin: ['', null] } } },
      {
        $group: {
          _id: { $toUpper: '$container' },
          parties: { $addToSet: '$party' },
          markas: { $addToSet: '$mainMarka' },
        },
      },
    ]),
  ]);

  const docByContainer = new Map<string, any>();
  for (const d of vectorDocs) {
    if (d.containerNo) docByContainer.set(String(d.containerNo).trim().toUpperCase(), d);
  }
  const partiesByContainer = new Map<string, string[]>();
  for (const sp of shipmentPartiesAgg) {
    const list = [...(sp.parties || []), ...(sp.markas || [])]
      .map((x: any) => String(x || '').trim())
      .filter(Boolean);
    partiesByContainer.set(String(sp._id || '').trim().toUpperCase(), Array.from(new Set(list)).slice(0, 6));
  }

  let updatedCount = 0;
  const records: IBoeClearanceRecord[] = [];
  const limitLiveLdb = options?.container ? containers.length : Math.min(containers.length, 25);

  for (let idx = 0; idx < containers.length; idx++) {
    const c = containers[idx];
    const key = String(c.container || '').trim().toUpperCase();
    const vDoc = docByContainer.get(key);
    const docUsd = Number(vDoc?.vectorData?.totalUsd || 0) || null;

    // Combine remarks + ClearanceVectorDoc notes + optional pasted BOE snippet
    const remarks = Array.isArray(c.remarks) ? c.remarks : [];
    const combinedText = [
      options?.container && options?.rawBoeText ? options.rawBoeText : '',
      vDoc?.supplementalNotes || '',
      vDoc?.aiSummary || '',
      ...(Array.isArray(vDoc?.sourceDocuments) ? vDoc.sourceDocuments.map((s: any) => `${s?.fileName || ''} ${s?.summary || ''}`) : []),
      ...remarks.map((r: any) => `${r?.date || ''} ${r?.remarks || ''}`),
    ]
      .filter(Boolean)
      .join('\n');

    const extracted = extractBoeDetailsFromText(combinedText);
    const updates: Record<string, any> = {};
    let sourceTag = c.boeSource || '';

    // 1. Live LDB Gatishakti check for active containers with ISO carrier number
    const isoNo = String(c.containerNumber || '').trim().toUpperCase();
    if (idx < limitLiveLdb && /^[A-Z]{4}\d{7}$/.test(isoNo) && !c.isDelivered) {
      const ldb = await fetchLdbTracking(isoNo);
      if (ldb.found) {
        const detectedRailOut = detectActualRailOutDate(remarks, ldb, c.railOutDate);
        if (detectedRailOut && !c.railOutDate) {
          updates.railOutDate = detectedRailOut;
          sourceTag = sourceTag || 'LDB Gatishakti Agent';
        }
        if (ldb.orgName && !c.portCode) {
          const ldbPort = inferCustomsPortCode(ldb.orgName);
          if (ldbPort) updates.portCode = ldbPort;
        }
      }
    }

    // 2. Sync fields from ClearanceVectorDoc & text extraction without overwriting manual entries
    if (!c.blNumber && vDoc?.header?.blNo) updates.blNumber = String(vDoc.header.blNo).trim();
    if ((!c.invoiceAmountUsd || c.invoiceAmountUsd <= 0) && (extracted.invoiceAmountUsd || docUsd)) {
      updates.invoiceAmountUsd = extracted.invoiceAmountUsd || docUsd;
    }
    if (!c.portCode) {
      const inferredPort =
        extracted.portCode ||
        inferCustomsPortCode(`${vDoc?.header?.portOfDischarge || ''} ${vDoc?.header?.finalDestination || ''} ${c.shippedTo || ''}`);
      if (inferredPort) updates.portCode = inferredPort;
    }
    if (!c.boeNumber && extracted.boeNumber) {
      updates.boeNumber = extracted.boeNumber;
      sourceTag = 'Auto-Agent (Docs/Remarks)';
    }
    if (!c.boeDate && extracted.boeDate) updates.boeDate = extracted.boeDate;
    if (!c.boeStatus && extracted.boeStatus) updates.boeStatus = extracted.boeStatus;
    if (!c.igmNumber && extracted.igmNumber) updates.igmNumber = extracted.igmNumber;
    if (!c.igmDate && extracted.igmDate) updates.igmDate = extracted.igmDate;
    if ((!c.assessableValueInr || c.assessableValueInr <= 0) && extracted.assessableValueInr) {
      updates.assessableValueInr = extracted.assessableValueInr;
    }
    if ((!c.dutyAmountInr || c.dutyAmountInr <= 0) && extracted.dutyAmountInr) {
      updates.dutyAmountInr = extracted.dutyAmountInr;
    }
    if (!c.dutyPaidStatus && extracted.dutyPaidStatus) updates.dutyPaidStatus = extracted.dutyPaidStatus;
    if (!c.oocDate && extracted.oocDate) updates.oocDate = extracted.oocDate;
    if (!c.chaName && extracted.chaName) updates.chaName = extracted.chaName;
    if (!c.railOutDate) {
      const rOut = detectActualRailOutDate(remarks, undefined, c.railOutDate);
      if (rOut) updates.railOutDate = rOut;
    }

    // 3. Official ULIP ICEGATE API lookup when configured
    if (ulipConfigured && (isoNo || updates.boeNumber || c.boeNumber)) {
      const ulipData = await queryOfficialUlipIcegateApi({
        containerNumber: isoNo,
        boeNumber: updates.boeNumber || c.boeNumber,
        boeDate: updates.boeDate || c.boeDate,
        portCode: updates.portCode || c.portCode,
        blNumber: updates.blNumber || c.blNumber,
      });
      if (ulipData) {
        if (ulipData.boeNumber) updates.boeNumber = ulipData.boeNumber;
        if (ulipData.boeDate) updates.boeDate = ulipData.boeDate;
        if (ulipData.boeStatus) updates.boeStatus = ulipData.boeStatus;
        if (ulipData.portCode) updates.portCode = ulipData.portCode;
        if (ulipData.igmNumber) updates.igmNumber = ulipData.igmNumber;
        if (ulipData.igmDate) updates.igmDate = ulipData.igmDate;
        if (ulipData.assessableValueInr) updates.assessableValueInr = ulipData.assessableValueInr;
        if (ulipData.dutyAmountInr) updates.dutyAmountInr = ulipData.dutyAmountInr;
        if (ulipData.dutyPaidStatus) updates.dutyPaidStatus = ulipData.dutyPaidStatus;
        if (ulipData.oocDate) updates.oocDate = ulipData.oocDate;
        if (ulipData.chaName) updates.chaName = ulipData.chaName;
        sourceTag = 'ULIP-ICEGATE API';
      }
    }

    // 4. Recompute ML Post-Rail-Out 4..7d Holiday-Aware ETA whenever railOutDate is present on an active rail container
    const finalRailOut = updates.railOutDate || c.railOutDate;
    if (finalRailOut && !c.isDelivered && isRailOutDestination(c.shippedTo || '', remarks)) {
      const mlPost = computeMlPostRailOutBufferEta({ anchorDate: finalRailOut });
      if (mlPost.eta && mlPost.eta !== 'Pending' && c.eta !== mlPost.eta) {
        updates.eta = mlPost.eta;
        updates.internalEta = mlPost.eta;
        updates.etaBufferDays = mlPost.bufferDays;
      }
    }

    const firstLine = (s?: string) => String(s || '').split(/\r?\n/)[0].trim();
    const impLine = firstLine(vDoc?.header?.consigneeText);
    const expLine = firstLine(vDoc?.header?.exporterText);
    if (!c.importerParty && (impLine || (extracted as any).importerParty)) {
      updates.importerParty = impLine || (extracted as any).importerParty;
    }
    if (!c.exporterParty && expLine) {
      updates.exporterParty = expLine;
    }

    const changedKeys = Object.keys(updates);
    updates.boeLastTrackedAt = new Date();
    if (sourceTag) updates.boeSource = sourceTag;
    if (options?.updatedBy) updates.lastModifiedBy = options.updatedBy;

    if (changedKeys.length > 0 || options?.container) {
      await Container.updateOne({ _id: c._id }, { $set: updates });
      if (changedKeys.length > 0) updatedCount += 1;
    }

    records.push(
      formatBoeClearanceRecord(
        { ...c, ...updates },
        {
          totalUsd: docUsd,
          importerParty: impLine,
          exporterParty: expLine,
          customerParties: partiesByContainer.get(key) || [],
        }
      )
    );
  }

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
      // Trigger once daily in the 12:00 AM - 12:10 AM IST window
      if (hh === 0 && mm <= 10 && lastMidnightRunYmd !== ymd) {
        lastMidnightRunYmd = ymd;
        await runBoeClearanceTrackingAgent({ updatedBy: 'Midnight-12AM-Agent' });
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
