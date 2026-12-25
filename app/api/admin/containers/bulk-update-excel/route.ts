import { NextRequest, NextResponse } from 'next/server';
import { connectToDatabase } from '@/lib/mongodb';
import Container from '@/models/Container';
import Shipment from '@/models/Shipment';
import { isAdminAuthenticated, isOperationsHeadAuthenticated, getAuthenticatedUser } from '@/lib/auth';
import {
  parseReceiptDate,
  formatGlobalDate,
  calculateDaysBetween,
  isRailOutDestination,
  calculateContainerEtaDates,
} from '@/lib/dateUtils';
import { invalidateContainerCache } from '@/lib/redis';
import { recordEditLog } from '@/lib/auditLog';
import { VERIFIED_PREFIX_MAP, detectCarrierWithGemini, ensureShippingLineExists } from '@/lib/carrierDetector';
import { getCarrierTrackingUrl } from '@/lib/trackingUrls';
import { learnFromUserVerifiedContainerInputs } from '@/lib/etaPredictionModel';
import { tuneMultiSiteEtaTrackingMlModel } from '@/lib/multiSiteEtaTrackingMl';
import ExcelJS from 'exceljs';
import * as XLSX from 'xlsx';
import { notifyWebPushOfContainerUpdate } from '@/lib/webPushNotifier';
import { notifySubscribersOfContainerUpdate } from '@/lib/telegramNotifier';
import { buildEtaAuditRemark, buildHumanEtaLockFields, buildStatusAuditRemark, hasActualEtaChange } from '@/lib/etaAuditAndLock';
import { computeContainerStatus } from '@/lib/containerStatus';

export const dynamic = 'force-dynamic';

export interface RowDateChange {
  container: string;
  containerNumber: string;
  blNumber?: string;
  shippingLine: string;
  portName: string;
  isActualChanged?: boolean;
  oldActualContainer?: string;
  newActualContainer?: string;
  isEtaChanged: boolean;
  oldEta: string;
  newEta: string;
  etaDaysShift: number | null;
  etaAutoCalculatedFromPort?: boolean;
  isPortDateChanged: boolean;
  oldPortDate: string;
  newPortDate: string;
  portDaysShift: number | null;
  isRailOutDateChanged?: boolean;
  oldRailOutDate?: string;
  newRailOutDate?: string;
  isDryPortDateChanged?: boolean;
  oldDryPortDate?: string;
  newDryPortDate?: string;
  isLoadingDateChanged?: boolean;
  oldLoadingDate?: string;
  newLoadingDate?: string;
  isPortNameChanged?: boolean;
  oldPortName?: string;
  newPortName?: string;
  isShippingLineChanged?: boolean;
  oldShippingLine?: string;
  newShippingLine?: string;
  isBlChanged?: boolean;
  oldBlNumber?: string;
  newBlNumber?: string;
  remarks: string;
}

function normalizeDate(val: any): string | null {
  if (val === null || val === undefined) return null;
  if (val instanceof Date) {
    return isNaN(val.getTime()) ? null : val.toISOString().slice(0, 10);
  }
  const s = String(val).trim();
  if (!s || s === 'N/A' || s === '-' || s === '—' || s.toLowerCase() === 'pending') {
    return null;
  }
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  const parsed = parseReceiptDate(s);
  if (!parsed || isNaN(parsed.getTime())) return null;
  return parsed.toISOString().slice(0, 10);
}

function cleanDisplayYmd(val: any): string {
  const n = normalizeDate(val);
  return n || '';
}

function isContainerDelivered(c: any): boolean {
  if (!c) return false;
  if (c.isDelivered === true) return true;
  if (
    c.deliveryDate &&
    typeof c.deliveryDate === 'string' &&
    c.deliveryDate.trim() &&
    c.deliveryDate !== '—' &&
    c.deliveryDate !== 'N/A' &&
    c.deliveryDate.toLowerCase() !== 'in transit'
  ) {
    return true;
  }
  if (c.status && typeof c.status === 'string' && c.status.toLowerCase().trim() === 'delivered') {
    return true;
  }
  return false;
}

/**
 * Resolves a human-friendly Container Shipping Line Name for tracking convenience
 * (e.g., resolves BIC 4-letter prefix when DB carrier is blank/default/lessor).
 */
function resolveReadableShippingLine(containerNumber?: string, dbShippingLine?: string): string {
  const rawCarrier = String(dbShippingLine || '').trim();
  const iso = String(containerNumber || '').trim().toUpperCase();
  const prefix = iso.slice(0, 4);
  const bicInfo = prefix.length === 4 ? VERIFIED_PREFIX_MAP[prefix] : undefined;

  if (rawCarrier && rawCarrier !== '—' && rawCarrier.toUpperCase() !== 'DEFAULT') {
    const upper = rawCarrier.toUpperCase();
    const isLessor = ['BEACON', 'FLORENS', 'SEACO', 'TRITON', 'TEXTAINER', 'TOUAX', 'CAI'].some((l) =>
      upper.includes(l)
    );
    if (isLessor && bicInfo?.name && !bicInfo.name.toUpperCase().includes(upper)) {
      return `${bicInfo.code} (${rawCarrier})`;
    }
    return rawCarrier;
  }
  if (iso.startsWith('SLPU')) return 'SEA LEAD';
  if (bicInfo?.code) return bicInfo.code;
  return 'MSC';
}

function extractLatestHumanOrTimelineRemark(remarks?: any[]): string {
  if (!Array.isArray(remarks) || remarks.length === 0) return '';
  for (let i = remarks.length - 1; i >= 0; i--) {
    const txt = String(remarks[i]?.remarks || '').trim();
    if (!txt) continue;
    if (/^\[(?:✅ 3 Websites|🤖 Multi-Site|Tracking Agent Auto-Update|Operator Verified Ground-Truth)/i.test(txt)) {
      continue;
    }
    return txt;
  }
  return String(remarks[remarks.length - 1]?.remarks || '').trim();
}

function generateDateChangeTxtReport(
  dateChanges: RowDateChange[],
  meta: {
    fileName: string;
    username: string;
    role: string;
    totalRows: number;
    totalUpdated: number;
    unchangedCount: number;
    mlTrainedCount: number;
    timestamp: Date;
  }
): string {
  const timeFormatted = meta.timestamp.toLocaleString('en-IN', {
    timeZone: 'Asia/Kolkata',
    dateStyle: 'medium',
    timeStyle: 'medium',
  });

  const divider = '='.repeat(82);
  const subDivider = '-'.repeat(82);

  let out = '';
  out += `${divider}\n`;
  out += `             CONTAINER PORT DATE & ETA EXCEL UPDATE + ML AUDIT REPORT\n`;
  out += `                         US INTERNATIONAL LOGISTICS\n`;
  out += `${divider}\n`;
  out += `Generated At        : ${timeFormatted} IST\n`;
  out += `Updated By          : ${meta.username} (${meta.role})\n`;
  out += `Uploaded File Name  : ${meta.fileName || 'Container_Bulk_Update.xlsx'}\n`;
  out += `Total Rows Checked  : ${meta.totalRows}\n`;
  out += `Unchanged Rows      : ${meta.unchangedCount} (Automatically skipped — matched pre-filled DB values)\n`;
  out += `Containers Updated  : ${meta.totalUpdated}\n`;
  out += `ML Ground-Truth Sync: ${meta.mlTrainedCount} container(s) learned by ETA ML Model (3.0x weight)\n`;
  out += `${divider}\n\n`;

  out += `DETAILED LIST OF MODIFIED CONTAINERS:\n`;
  out += `${subDivider}\n\n`;

  dateChanges.forEach((c, idx) => {
    out += `[${idx + 1}] INTERNAL CONTAINER : ${c.container}\n`;
    out += `    Actual Container No : ${c.containerNumber || 'Not Allotted'}\n`;
    out += `    Shipping Line Name  : ${c.shippingLine || 'MSC'}\n`;
    out += `    BL No               : ${c.blNumber || 'Not Set'}\n`;
    out += `    Port Name / Route   : ${c.portName || 'India Port'}\n`;

    if (c.isActualChanged) {
      out += `    * ACTUAL CONTAINER NO [UPDATED]: ${c.oldActualContainer || 'Blank'} -> ${c.newActualContainer}\n`;
    }
    if (c.isShippingLineChanged) {
      out += `    * SHIPPING LINE NAME  [UPDATED]: ${c.oldShippingLine || 'Blank'} -> ${c.newShippingLine}\n`;
    }
    if (c.isBlChanged) {
      out += `    * BILL OF LADING NO.  [UPDATED]: ${c.oldBlNumber || 'Blank'} -> ${c.newBlNumber}\n`;
    }
    if (c.isPortNameChanged) {
      out += `    * PORT NAME / ROUTE   [UPDATED]: ${c.oldPortName || 'Blank'} -> ${c.newPortName}\n`;
    }
    if (c.isLoadingDateChanged) {
      out += `    * LOADING DATE        [UPDATED]: ${c.oldLoadingDate || 'Not Set'} -> ${c.newLoadingDate} (${formatGlobalDate(c.newLoadingDate || '')})\n`;
    }
    if (c.isPortDateChanged) {
      const shiftStr =
        c.portDaysShift !== null
          ? c.portDaysShift > 0
            ? `+${c.portDaysShift}d Delayed`
            : c.portDaysShift < 0
            ? `${c.portDaysShift}d Earlier`
            : 'Same Day'
          : 'Initial Set';
      out += `    * PORT ARRIVAL DATE   [CHANGED]: ${c.oldPortDate || 'Not Set'} -> ${c.newPortDate} (${formatGlobalDate(c.newPortDate)}) [${shiftStr}]\n`;
    }
    if (c.isRailOutDateChanged) {
      out += `    * RAIL OUT DATE       [CHANGED]: ${c.oldRailOutDate || 'At Sea / Blank'} -> ${c.newRailOutDate || 'Cleared (At Sea)'}\n`;
    }
    if (c.isDryPortDateChanged) {
      out += `    * DRY PORT (ICD) DATE [CHANGED]: ${c.oldDryPortDate || 'Not Set'} -> ${c.newDryPortDate}\n`;
    }
    if (c.isEtaChanged) {
      const shiftStr =
        c.etaDaysShift !== null
          ? c.etaDaysShift > 0
            ? `+${c.etaDaysShift}d Extended`
            : c.etaDaysShift < 0
            ? `${c.etaDaysShift}d Advanced`
            : 'Same Day'
          : 'Initial Set';
      const autoTag = c.etaAutoCalculatedFromPort ? ' (Auto-recalculated from new Port Date)' : ' (User Edited)';
      out += `    * FINAL DELIVERY ETA  [CHANGED]: ${c.oldEta || 'Not Set'} -> ${c.newEta} (${formatGlobalDate(c.newEta)}) [${shiftStr}]${autoTag}\n`;
    }
    if (c.remarks) {
      out += `    * Remarks Added       : "${c.remarks}"\n`;
    }
    out += `\n${subDivider}\n\n`;
  });

  out += `${divider}\n`;
  out += `                         --- END OF AUDIT REPORT ---\n`;
  return out;
}

/**
 * GET: Download Pre-Filled Active Container Excel Sheet
 * ALL existing container details & dates are PRE-FILLED so the user can see every date,
 * track easily using the Container Shipping Line Name + Direct Tracking Link, edit any cell,
 * and re-upload directly without duplicate blank columns!
 */
export async function GET(req: NextRequest) {
  if (!isAdminAuthenticated(req) && !isOperationsHeadAuthenticated(req)) {
    return NextResponse.json({ error: 'Unauthorized: Admin authentication required' }, { status: 401 });
  }

  try {
    await connectToDatabase();
    const todayIst = new Date(Date.now() + 5.5 * 3600 * 1000).toISOString().slice(0, 10);

    // 1. Fetch saved containers (decrypted via mongooseEncryptPlugin on .lean())
    const storedContainers: any[] = await Container.find({})
      .select({
        container: 1,
        containerNumber: 1,
        blNumber: 1,
        shippingLine: 1,
        loadingDate: 1,
        startDate: 1,
        railOutDate: 1,
        destinationDate: 1,
        eta: 1,
        rawEta: 1,
        portDate: 1,
        shippedTo: 1,
        remarks: 1,
        isDelivered: 1,
        status: 1,
        deliveryDate: 1,
      })
      .sort({ container: 1 })
      .lean();

    const containerMap = new Map<string, any>();
    for (const c of storedContainers) {
      const key = String(c.container || '').toUpperCase().trim();
      if (key) containerMap.set(key, c);
    }

    // 2. Fetch distinct active Shipment containers via decrypted .lean() (safe with E2EE encrypted containerNumber)
    const shipmentContainers: any[] = await Shipment.find({
      container: { $exists: true, $nin: ['', '—', null] },
      isDelivered: { $ne: true },
    })
      .select('container containerNumber blNumber shippingLine loadingDate startDate destinationDate eta rawEta portDate shippedTo status')
      .lean();

    for (const s of shipmentContainers) {
      const key = String(s.container || '').toUpperCase().trim();
      if (!key) continue;
      if (!containerMap.has(key)) {
        containerMap.set(key, {
          container: s.container,
          containerNumber: s.containerNumber || '',
          blNumber: s.blNumber || '',
          shippingLine: s.shippingLine || '',
          loadingDate: s.loadingDate || s.startDate || '',
          startDate: s.startDate || s.loadingDate || '',
          railOutDate: '',
          destinationDate: s.destinationDate || '',
          eta: s.eta || '',
          rawEta: s.rawEta || s.portDate || '',
          portDate: s.portDate || s.rawEta || '',
          shippedTo: s.shippedTo || 'Mundra -> ICD Delhi NCR',
          remarks: [],
          status: s.status || 'In Transit',
        });
      } else {
        const existing = containerMap.get(key);
        if (!existing.containerNumber && s.containerNumber) existing.containerNumber = s.containerNumber;
        if (!existing.blNumber && s.blNumber) existing.blNumber = s.blNumber;
        if (!existing.shippingLine && s.shippingLine) existing.shippingLine = s.shippingLine;
        if (!existing.loadingDate && s.loadingDate) existing.loadingDate = s.loadingDate;
        if (!existing.portDate && s.portDate) existing.portDate = s.portDate;
        if (!existing.eta && s.eta) existing.eta = s.eta;
        if (!existing.shippedTo && s.shippedTo) existing.shippedTo = s.shippedTo;
      }
    }

    const undeliveredContainers = Array.from(containerMap.values()).filter((c) => !isContainerDelivered(c));

    // Group containers sharing the same B/L together, then sort numerically by Internal Container
    const blCountMap = new Map<string, number>();
    for (const c of undeliveredContainers) {
      const bl = String(c.blNumber || '').trim().toUpperCase();
      if (bl && bl !== 'N/A' && bl !== 'PENDING' && bl !== '-') {
        blCountMap.set(bl, (blCountMap.get(bl) || 0) + 1);
      }
    }

    undeliveredContainers.sort((a, b) => {
      const blA = String(a.blNumber || '').trim().toUpperCase();
      const blB = String(b.blNumber || '').trim().toUpperCase();
      const hasBlA = blA && blA !== 'N/A' && blA !== 'PENDING' && blA !== '-';
      const hasBlB = blB && blB !== 'N/A' && blB !== 'PENDING' && blB !== '-';

      if (hasBlA && hasBlB && blA !== blB) return blA.localeCompare(blB);
      if (hasBlA && !hasBlB) return -1;
      if (!hasBlA && hasBlB) return 1;
      return String(a.container || '').localeCompare(String(b.container || ''), undefined, { numeric: true });
    });

    const workbook = new ExcelJS.Workbook();
    workbook.creator = 'US International Logistics';
    workbook.created = new Date();

    const worksheet = workbook.addWorksheet('Container Updates', {
      views: [{ state: 'frozen', xSplit: 3, ySplit: 1 }],
    });

    // Redesigned Simple 6-Column Pre-Filled Format requested by User:
    // 1. Container No. (Internal Container Code, e.g. USSI-362)
    // 2. Actual Container No. (ISO Carrier Container No., e.g. SLPU5013309)
    // 3. Shipping Line Name (e.g. CMA CGM, COSCO, MSC)
    // 4. Port Name (e.g. Mundra -> ICD Kathuwas)
    // 5. Port Date (Pre-filled YYYY-MM-DD)
    // 6. ETA Date (Pre-filled YYYY-MM-DD)
    worksheet.columns = [
      { header: 'Container No.', key: 'internal', width: 20 },
      { header: 'Actual Container No.', key: 'actual', width: 24 },
      { header: 'Shipping Line Name', key: 'shippingLine', width: 26 },
      { header: 'Port Name', key: 'portName', width: 34 },
      { header: 'Port Date', key: 'portDate', width: 18 },
      { header: 'ETA Date', key: 'eta', width: 18 },
    ];

    const headerRow = worksheet.getRow(1);
    headerRow.height = 30;
    headerRow.eachCell((cell, colNumber) => {
      cell.font = { name: 'Calibri', size: 11, bold: true, color: { argb: 'FFFFFFFF' } };
      cell.alignment = { vertical: 'middle', horizontal: 'center', wrapText: true };
      cell.fill = {
        type: 'pattern',
        pattern: 'solid',
        fgColor: { argb: colNumber >= 4 ? 'FF047857' : colNumber === 3 ? 'FF1D4ED8' : 'FF1E3A8A' },
      };
      cell.border = {
        top: { style: 'thin', color: { argb: 'FFCBD5E1' } },
        left: { style: 'thin', color: { argb: 'FFCBD5E1' } },
        bottom: { style: 'medium', color: { argb: 'FF0F172A' } },
        right: { style: 'thin', color: { argb: 'FFCBD5E1' } },
      };
    });

    undeliveredContainers.forEach((c) => {
      const actualIso = String(c.containerNumber || '').trim().toUpperCase();
      const shippingLineName = resolveReadableShippingLine(actualIso, c.shippingLine);
      const portDate = cleanDisplayYmd(c.portDate || c.rawEta);
      const etaDate = cleanDisplayYmd(c.eta);
      const portName = String(c.shippedTo || 'Mundra Port').trim();

      const row = worksheet.addRow({
        internal: String(c.container || '').trim(),
        actual: actualIso,
        shippingLine: shippingLineName,
        portName,
        portDate,
        eta: etaDate,
      });

      row.height = 24;
      row.eachCell((cell, colNumber) => {
        cell.font =
          colNumber <= 3
            ? { name: 'Calibri', size: 10, bold: true, color: { argb: 'FF0F172A' } }
            : { name: 'Calibri', size: 10, color: { argb: 'FF0F172A' } };
        cell.alignment = {
          vertical: 'middle',
          horizontal: colNumber === 5 || colNumber === 6 ? 'center' : 'left',
        };

        if (colNumber === 5 || colNumber === 6) {
          cell.fill = {
            type: 'pattern',
            pattern: 'solid',
            fgColor: { argb: 'FFF0FDF4' },
          };
        } else if (colNumber === 3) {
          cell.fill = {
            type: 'pattern',
            pattern: 'solid',
            fgColor: { argb: 'FFEFF6FF' },
          };
        }

        cell.border = {
          top: { style: 'thin', color: { argb: 'FFE2E8F0' } },
          left: { style: 'thin', color: { argb: 'FFE2E8F0' } },
          bottom: { style: 'thin', color: { argb: 'FFE2E8F0' } },
          right: { style: 'thin', color: { argb: 'FFE2E8F0' } },
        };
      });
    });

    const buffer = await workbook.xlsx.writeBuffer();
    const dateStr = new Date().toISOString().slice(0, 10);
    const fileName = `Container_PortDate_ETA_Prefilled_${dateStr}.xlsx`;

    return new NextResponse(buffer, {
      status: 200,
      headers: {
        'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        'Content-Disposition': `attachment; filename="${fileName}"`,
        'Cache-Control': 'no-store',
      },
    });
  } catch (err: any) {
    console.error('Error generating pre-filled container Excel:', err);
    return NextResponse.json({ error: err?.message || 'Failed to generate Excel sheet' }, { status: 500 });
  }
}

/**
 * POST: Upload Edited Pre-Filled Excel File
 * - Automatically detects ONLY the dates/fields changed by the user vs DB (untouched pre-filled rows are skipped cleanly)
 * - Auto-calculates Dry Port Date & Final ETA when Port Date changes (if user didn't explicitly edit ETA),
 *   or saves the user's exact ETA when user edited ETA
 * - Locks user-verified dates as `[Operator Verified Ground-Truth]`
 * - Immediately retrains the Machine Learning ETA & Multi-Site Carrier-Lane models from the user's verified inputs!
 */
export async function POST(req: NextRequest) {
  if (!isAdminAuthenticated(req) && !isOperationsHeadAuthenticated(req)) {
    return NextResponse.json({ error: 'Unauthorized: Admin authentication required' }, { status: 401 });
  }

  try {
    const formData = await req.formData();
    const file = formData.get('file') as File | null;

    if (!file) {
      return NextResponse.json({ error: 'Please select an Excel file (.xlsx or .xls) to upload' }, { status: 400 });
    }

    const arrayBuffer = await file.arrayBuffer();
    const fileBuffer = Buffer.from(arrayBuffer);

    const workbook = XLSX.read(fileBuffer, { type: 'buffer', cellDates: true });
    if (!workbook.SheetNames || workbook.SheetNames.length === 0) {
      return NextResponse.json({ error: 'The uploaded Excel file does not contain any worksheets' }, { status: 400 });
    }

    const sheetName =
      workbook.SheetNames.find((s) => s.toLowerCase().includes('container')) || workbook.SheetNames[0];
    const worksheet = workbook.Sheets[sheetName];
    const rawRows: Record<string, any>[] = XLSX.utils.sheet_to_json(worksheet, { defval: '' });

    if (!rawRows || rawRows.length === 0) {
      return NextResponse.json({ error: 'No data rows found in the uploaded Excel worksheet' }, { status: 400 });
    }

    await connectToDatabase();

    const user = getAuthenticatedUser(req);
    const username = user?.username || 'admin';
    const userRole = user?.role || 'admin';
    const now = new Date();
    const nowIso = now.toISOString();
    const todayIst = new Date(Date.now() + 5.5 * 3600 * 1000).toISOString().slice(0, 10);

    // Preload decrypted containers into memory maps (solves AES-256-GCM encrypted containerNumber matching!)
    const allStoredContainers: any[] = await Container.find({}).lean();
    const byInternalMap = new Map<string, any>();
    const byActualMap = new Map<string, any>();
    const normalizeKey = (v?: string) => String(v || '').trim().toUpperCase().replace(/[-_\s]+/g, '');

    for (const c of allStoredContainers) {
      if (c.container) {
        byInternalMap.set(String(c.container).trim().toUpperCase(), c);
        byInternalMap.set(normalizeKey(c.container), c);
      }
      if (c.containerNumber) {
        byActualMap.set(String(c.containerNumber).trim().toUpperCase(), c);
        byActualMap.set(normalizeKey(c.containerNumber), c);
      }
    }

    const dateChanges: RowDateChange[] = [];
    const updatedContainersList: string[] = [];
    const mlLearnedContainerAliases: string[] = [];
    const warnings: string[] = [];
    let skippedCount = 0;
    let unchangedCount = 0;
    let totalUpdated = 0;

    const getRowVal = (row: Record<string, any>, candidates: string[]): any => {
      const rowKeys = Object.keys(row);
      for (const cand of candidates) {
        const cleanCand = cand.toLowerCase().trim().replace(/[^a-z0-9]/g, '');
        const foundKey = rowKeys.find(
          (k) => k.toLowerCase().trim().replace(/[^a-z0-9]/g, '') === cleanCand
        );
        if (foundKey && row[foundKey] !== undefined && row[foundKey] !== null) {
          const val = row[foundKey];
          if (typeof val === 'string') return val.trim();
          if (val instanceof Date || typeof val === 'number') return val;
        }
      }
      return '';
    };

    for (let i = 0; i < rawRows.length; i++) {
      const row = rawRows[i];
      const rowNum = i + 2;

      const internalContainerVal = String(
        getRowVal(row, [
          'internal container',
          'container no.',
          'container no',
          'containerno',
          'container number',
          'internal',
          'container alias',
          'alias',
        ]) || ''
      ).trim();

      const actualContainerVal = String(
        getRowVal(row, [
          'actual container no.',
          'actual container no',
          'actual containerno',
          'actual container',
          'carrier container',
          'actual',
        ]) || ''
      )
        .trim()
        .toUpperCase();

      // Fallback if user uploaded a sheet with a single "Container" column containing USSI-xxx or ISO
      const genericContainerCol =
        !internalContainerVal && !actualContainerVal
          ? String(getRowVal(row, ['container']) || '').trim()
          : '';
      const effectiveInputInternal =
        internalContainerVal ||
        (genericContainerCol && !/^[A-Z]{4}\d{7}$/i.test(genericContainerCol) ? genericContainerCol : '');
      const effectiveInputActual =
        actualContainerVal ||
        (genericContainerCol && /^[A-Z]{4}\d{7}$/i.test(genericContainerCol)
          ? genericContainerCol.toUpperCase()
          : '');

      if (!effectiveInputInternal && !effectiveInputActual) {
        skippedCount++;
        continue;
      }

      const shippingLineVal = String(
        getRowVal(row, [
          'container shipping line name',
          'shipping line company name',
          'shipping line name',
          'shipping line',
          'carrier',
          'company',
        ]) || ''
      ).trim();

      const blVal = String(
        getRowVal(row, ['bl no.', 'bl no', 'bl number', 'b/l no', 'b/l number', 'bl', 'bill of lading']) || ''
      )
        .trim()
        .toUpperCase();

      const portNameVal = String(
        getRowVal(row, ['port name', 'new port name', 'destination port', 'shipped to', 'port']) || ''
      ).trim();

      const loadingDateRaw = getRowVal(row, ['loading date', 'new loading date', 'load date', 'start date', 'atd']);
      const portDateRaw = getRowVal(row, [
        'port date',
        'new port date',
        'vessel eta',
        'raw eta',
        'carrier eta',
        'port arrival date',
      ]);
      const railOutDateRaw = getRowVal(row, ['rail out date', 'rail out', 'railout date']);
      const dryPortDateRaw = getRowVal(row, ['dry port date', 'dry port', 'icd date']);
      const etaDateRaw = getRowVal(row, [
        'eta',
        'eta date',
        'new eta date',
        'grace eta',
        'customer delivery eta',
        'final eta',
      ]);
      const remarksVal = String(
        getRowVal(row, ['remarks', 'new remarks', 'remark', 'notes', 'status remark']) || ''
      ).trim();

      const parsedLoadingDate = normalizeDate(loadingDateRaw);
      const parsedPortDate = normalizeDate(portDateRaw);
      const parsedRailOutDate = normalizeDate(railOutDateRaw);
      const parsedDryPortDate = normalizeDate(dryPortDateRaw);
      const parsedEta = normalizeDate(etaDateRaw);

      if (loadingDateRaw && !parsedLoadingDate && String(loadingDateRaw).trim() !== '—') {
        warnings.push(`Row ${rowNum} (${effectiveInputInternal || effectiveInputActual}): Invalid Loading Date "${loadingDateRaw}"`);
      }
      if (portDateRaw && !parsedPortDate && String(portDateRaw).trim() !== '—') {
        warnings.push(`Row ${rowNum} (${effectiveInputInternal || effectiveInputActual}): Invalid Port Date "${portDateRaw}"`);
      }
      if (etaDateRaw && !parsedEta && String(etaDateRaw).trim() !== '—') {
        warnings.push(`Row ${rowNum} (${effectiveInputInternal || effectiveInputActual}): Invalid ETA "${etaDateRaw}"`);
      }

      // Match existing container via decrypted in-memory maps
      let existingContainer: any =
        (effectiveInputInternal &&
          (byInternalMap.get(effectiveInputInternal.toUpperCase()) ||
            byInternalMap.get(normalizeKey(effectiveInputInternal)))) ||
        (effectiveInputActual &&
          (byActualMap.get(effectiveInputActual.toUpperCase()) ||
            byActualMap.get(normalizeKey(effectiveInputActual)))) ||
        null;

      if (existingContainer && isContainerDelivered(existingContainer)) {
        skippedCount++;
        continue;
      }

      const effectiveAlias = existingContainer?.container || effectiveInputInternal || effectiveInputActual;
      const oldActualNorm = String(existingContainer?.containerNumber || '').trim().toUpperCase();
      const oldBlNorm = String(existingContainer?.blNumber || '').trim().toUpperCase();
      const oldReadableCarrier = existingContainer
        ? resolveReadableShippingLine(oldActualNorm, existingContainer.shippingLine)
        : '';
      const oldRawCarrier = String(existingContainer?.shippingLine || '').trim();
      const oldPortName = String(existingContainer?.shippedTo || '').trim();
      const oldLoadingNorm = cleanDisplayYmd(existingContainer?.loadingDate || existingContainer?.startDate);
      const oldPortDateNorm = cleanDisplayYmd(existingContainer?.portDate || existingContainer?.rawEta);
      const rawOldRail = cleanDisplayYmd(existingContainer?.railOutDate);
      const oldRailOutNorm =
        rawOldRail && rawOldRail <= todayIst && (!oldPortDateNorm || (oldPortDateNorm <= todayIst && rawOldRail >= oldPortDateNorm))
          ? rawOldRail
          : '';
      const oldDryPortNorm = cleanDisplayYmd(existingContainer?.destinationDate);
      const oldEtaNorm = cleanDisplayYmd(existingContainer?.eta);
      const oldLatestRemark = extractLatestHumanOrTimelineRemark(existingContainer?.remarks);

      // Detect EXACT field changes vs what was pre-filled on download!
      const isActualChanged = Boolean(effectiveInputActual && effectiveInputActual !== oldActualNorm);
      const isBlChanged = Boolean(blVal && blVal !== oldBlNorm);
      const isShippingLineChanged = Boolean(
        shippingLineVal &&
          shippingLineVal.toUpperCase() !== oldReadableCarrier.toUpperCase() &&
          shippingLineVal.toUpperCase() !== oldRawCarrier.toUpperCase()
      );
      const isPortNameChanged = Boolean(
        portNameVal &&
          portNameVal.toLowerCase() !== oldPortName.toLowerCase() &&
          !(oldPortName === '' && portNameVal === 'Mundra -> ICD Delhi NCR')
      );
      const isLoadingDateChanged = Boolean(parsedLoadingDate && parsedLoadingDate !== oldLoadingNorm);
      const isPortDateChanged = Boolean(parsedPortDate && parsedPortDate !== oldPortDateNorm);

      // Rail-Out Date change detection (also supports clearing if user emptied cell or portDate moved into future)
      const userExplicitlyEditedRailOut = Boolean(
        (parsedRailOutDate && parsedRailOutDate !== oldRailOutNorm) ||
          (!parsedRailOutDate && String(railOutDateRaw || '').trim() === '' && oldRailOutNorm !== '' && isPortDateChanged)
      );
      const userExplicitlyEditedDryPort = Boolean(parsedDryPortDate && parsedDryPortDate !== oldDryPortNorm);
      const userExplicitlyEditedEta = Boolean(parsedEta && parsedEta !== oldEtaNorm);
      const isRemarkChanged = Boolean(remarksVal && remarksVal !== oldLatestRemark);

      const hasAnyDiffFromDb =
        !existingContainer ||
        isActualChanged ||
        isBlChanged ||
        isShippingLineChanged ||
        isPortNameChanged ||
        isLoadingDateChanged ||
        isPortDateChanged ||
        userExplicitlyEditedRailOut ||
        userExplicitlyEditedDryPort ||
        userExplicitlyEditedEta ||
        isRemarkChanged;

      // Untouched pre-filled row -> skip cleanly without writing fake changes!
      if (!hasAnyDiffFromDb) {
        unchangedCount++;
        continue;
      }

      const finalActualNo = effectiveInputActual || oldActualNorm;
      const finalPortName = portNameVal || oldPortName || 'Mundra -> ICD Delhi NCR';
      const finalLoadingDate = parsedLoadingDate || oldLoadingNorm;
      const finalPortDate = parsedPortDate || oldPortDateNorm;

      // Resolve valid Rail-Out Date (never allow stale Rail-Out earlier than Port Date or in the future)
      let finalRailOutDate = userExplicitlyEditedRailOut ? (parsedRailOutDate || '') : oldRailOutNorm;
      if (
        finalRailOutDate &&
        (finalRailOutDate > todayIst || (finalPortDate && (finalPortDate > todayIst || finalRailOutDate < finalPortDate)))
      ) {
        finalRailOutDate = '';
      }
      const isRailOutDateChanged = finalRailOutDate !== cleanDisplayYmd(existingContainer?.railOutDate);

      // Recalculate downstream Dry Port Date & Final ETA when Port Date / Port Name / Rail-Out changes
      // UNLESS the user explicitly edited Dry Port Date or Final ETA themselves!
      const isRailRoute = isRailOutDestination(finalPortName, existingContainer?.remarks);
      const formulaCalc = finalPortDate
        ? calculateContainerEtaDates(
            finalPortDate,
            isRailRoute,
            userExplicitlyEditedDryPort ? (parsedDryPortDate || undefined) : undefined,
            finalPortName,
            [],
            undefined,
            finalRailOutDate || undefined
          )
        : null;

      let finalDryPortDate = oldDryPortNorm;
      if (userExplicitlyEditedDryPort && parsedDryPortDate) {
        finalDryPortDate = parsedDryPortDate;
      } else if (
        (isPortDateChanged || isPortNameChanged || isRailOutDateChanged || !oldDryPortNorm) &&
        formulaCalc &&
        formulaCalc.destinationDate !== 'Pending'
      ) {
        finalDryPortDate = formulaCalc.destinationDate;
      }
      const isDryPortDateChanged = Boolean(finalDryPortDate && finalDryPortDate !== oldDryPortNorm);

      let finalEta = oldEtaNorm;
      let etaAutoCalculatedFromPort = false;
      if (userExplicitlyEditedEta && parsedEta) {
        finalEta = parsedEta;
      } else if (
        (isPortDateChanged || isPortNameChanged || isRailOutDateChanged || isDryPortDateChanged || !oldEtaNorm) &&
        formulaCalc &&
        formulaCalc.eta !== 'Pending'
      ) {
        // If user edited Dry Port Date directly on a rail route, anchor Dry Port + 7d
        finalEta =
          userExplicitlyEditedDryPort && isRailRoute && finalDryPortDate
            ? calculateContainerEtaDates(finalPortDate || finalDryPortDate, true, finalDryPortDate, finalPortName).eta
            : formulaCalc.eta;
        etaAutoCalculatedFromPort = finalEta !== oldEtaNorm;
      }

      const isEtaChanged = Boolean(finalEta && finalEta !== oldEtaNorm);
      const portDaysShift =
        isPortDateChanged && oldPortDateNorm && finalPortDate
          ? calculateDaysBetween(oldPortDateNorm, finalPortDate)
          : null;
      const etaDaysShift =
        isEtaChanged && oldEtaNorm && finalEta ? calculateDaysBetween(oldEtaNorm, finalEta) : null;

      // Resolve Shipping Line Name
      let resolvedShippingLine = isShippingLineChanged
        ? shippingLineVal
        : oldRawCarrier || resolveReadableShippingLine(finalActualNo, shippingLineVal);
      if (isActualChanged && !isShippingLineChanged && finalActualNo) {
        try {
          const detected = await detectCarrierWithGemini(finalActualNo, resolvedShippingLine, blVal || oldBlNorm);
          if (detected.canonicalCode) resolvedShippingLine = detected.canonicalCode;
          await ensureShippingLineExists(detected);
        } catch {}
      }

      const containerSetFields: Record<string, any> = {
        lastModifiedBy: `${username} (User Anchor Priority)`,
        lastModifiedByRole: 'user_anchor_verified',
        etaUpdatedAt: now,
      };

      if (userExplicitlyEditedEta || isEtaChanged || isPortDateChanged || userExplicitlyEditedDryPort) {
        Object.assign(
          containerSetFields,
          buildHumanEtaLockFields({
            username,
            role: user?.role || 'admin',
            source: 'Excel Bulk Update',
            now,
          })
        );
      }

      if (finalActualNo) containerSetFields.containerNumber = finalActualNo;
      if (blVal) containerSetFields.blNumber = blVal;
      if (resolvedShippingLine) containerSetFields.shippingLine = resolvedShippingLine;
      if (finalPortName) containerSetFields.shippedTo = finalPortName;
      if (finalLoadingDate) {
        containerSetFields.loadingDate = finalLoadingDate;
        containerSetFields.startDate = finalLoadingDate;
      }
      if (finalPortDate) {
        containerSetFields.portDate = finalPortDate;
        containerSetFields.rawEta = finalPortDate;
      }
      containerSetFields.railOutDate = finalRailOutDate;
      if (finalDryPortDate) {
        containerSetFields.destinationDate = finalDryPortDate;
      }
      if (finalEta) {
        containerSetFields.eta = finalEta;
        if (isEtaChanged && oldEtaNorm) {
          containerSetFields.previousEta = oldEtaNorm;
          containerSetFields.etaChangeMessage = etaAutoCalculatedFromPort
            ? `Port Date updated (${oldPortDateNorm || 'N/A'} -> ${finalPortDate}); ETA auto-recalculated to ${finalEta}`
            : `User Excel updated ETA from ${oldEtaNorm} to ${finalEta}`;
        }
      }

      const prevExcelStatus = existingContainer?.status || '';
      const computedExcelStatus = computeContainerStatus({
        container: effectiveAlias,
        containerNumber: finalActualNo || oldActualNorm,
        isDelivered: existingContainer?.isDelivered,
        deliveryDate: existingContainer?.deliveryDate,
        status: prevExcelStatus,
        destinationDate: finalDryPortDate || oldDryPortNorm,
        eta: finalEta || oldEtaNorm,
        rawEta: finalPortDate || oldPortDateNorm,
        portDate: finalPortDate || oldPortDateNorm,
        shippedTo: finalPortName || oldPortName,
        remarks: existingContainer?.remarks,
      }).status;
      containerSetFields.status = computedExcelStatus;

      // Stamp stageTrackingMeta source audit so Operations clickable stage modal shows User Verified Excel source & timestamps!
      const prevMeta = existingContainer?.stageTrackingMeta || {};
      const prevStages = prevMeta.stages || {};
      const buildStageStamp = (key: string, newYmd: string, oldYmd: string, label: string) => ({
        ...(prevStages[key] || {}),
        dateYmd: newYmd,
        isConfirmedActual: Boolean(newYmd && newYmd <= todayIst),
        primarySource: `User Verified Excel Ground-Truth (${username}) — ${resolvedShippingLine}`,
        calculationMethod: label,
        lastCheckedAt: nowIso,
        lastUpdatedAt: nowIso,
        lastChangedAt: newYmd !== oldYmd ? nowIso : prevStages[key]?.lastChangedAt || nowIso,
        previousDate: newYmd !== oldYmd ? oldYmd : prevStages[key]?.previousDate || '',
      });

      containerSetFields.stageTrackingMeta = {
        ...prevMeta,
        pipelineOrder: 'USER_ANCHOR_PRIORITY_GROUND_TRUTH_PLUS_ML_WEIGHT_RETRAIN',
        userAnchorLocked: true,
        userAnchorPortDate: finalPortDate || prevMeta.userAnchorPortDate || '',
        userAnchorEtaDate: finalEta || prevMeta.userAnchorEtaDate || '',
        userAnchorUpdatedAt: nowIso,
        userAnchorUpdatedBy: username,
        lastCheckedAt: nowIso,
        lastUpdatedAt: nowIso,
        stages: {
          ...prevStages,
          ...(finalLoadingDate
            ? { china: buildStageStamp('china', finalLoadingDate, oldLoadingNorm, `User verified Loading Date (${finalLoadingDate})`) }
            : {}),
          ...(finalPortDate
            ? { sea_port: buildStageStamp('sea_port', finalPortDate, oldPortDateNorm, `User verified Port Date at ${finalPortName} (${finalPortDate})`) }
            : {}),
          ...(finalRailOutDate
            ? { rail_out: buildStageStamp('rail_out', finalRailOutDate, oldRailOutNorm, `User verified Rail-Out Date (${finalRailOutDate})`) }
            : {}),
          ...(finalDryPortDate
            ? { dry_port: buildStageStamp('dry_port', finalDryPortDate, oldDryPortNorm, `Calculated/verified Dry Port Date (${finalDryPortDate})`) }
            : {}),
          ...(finalEta
            ? { cleared: buildStageStamp('cleared', finalEta, oldEtaNorm, etaAutoCalculatedFromPort ? `Auto-calculated from User Port Date (${finalEta})` : `User calculated Final ETA (${finalEta})`) }
            : {}),
        },
      };

      // Build clear human-readable Remark Statement whenever user changes any date via Excel upload:
      // - Port Date only changed -> "User changed Port Date from <old> to <new>; hence we recalculated ETA and now new ETA is <newEta>."
      // - Both Port Date & ETA provided/changed -> "User updated Old Port Date (<oldPort>) to New Port Date (<newPort>) and Old ETA (<oldEta>) to New ETA (<newEta>)."
      // - ETA Date only changed -> "User updated Old ETA (<oldEta>) to New ETA (<newEta>) (Port Date: <port>)."
      const fmtDate = (d?: string) => (d ? `${formatGlobalDate(d) || d} (${d})` : 'Not Set');
      const remarksToPush: any[] = [];
      let autoGeneratedDateRemarkText = '';

      if (isPortDateChanged || isEtaChanged || isLoadingDateChanged || isDryPortDateChanged || isRailOutDateChanged) {
        const statementParts: string[] = [];

        if (isPortDateChanged && userExplicitlyEditedEta) {
          statementParts.push(
            `User updated Port Date from ${fmtDate(oldPortDateNorm)} to ${fmtDate(finalPortDate)} and updated ETA from ${fmtDate(oldEtaNorm)} to ${fmtDate(finalEta)}.`
          );
        } else if (isPortDateChanged) {
          statementParts.push(
            `User changed Port Date from ${fmtDate(oldPortDateNorm)} to ${fmtDate(finalPortDate)}; hence we recalculated ETA and now new ETA is ${fmtDate(finalEta)}${
              isDryPortDateChanged && finalDryPortDate ? ` (Est. Dry Port: ${fmtDate(finalDryPortDate)})` : ''
            }.`
          );
        } else if (isEtaChanged) {
          statementParts.push(
            `User updated ETA from ${fmtDate(oldEtaNorm)} to ${fmtDate(finalEta)}${
              finalPortDate ? ` (Port Date: ${fmtDate(finalPortDate)})` : ''
            }.`
          );
        }

        if (isLoadingDateChanged) {
          statementParts.push(
            `User updated Loading Date from ${fmtDate(oldLoadingNorm)} to ${fmtDate(finalLoadingDate)}.`
          );
        }
        if (userExplicitlyEditedDryPort && isDryPortDateChanged) {
          statementParts.push(
            `User updated Dry Port Date from ${fmtDate(oldDryPortNorm)} to ${fmtDate(finalDryPortDate)}.`
          );
        }
        if (userExplicitlyEditedRailOut && isRailOutDateChanged) {
          statementParts.push(
            `User updated Rail Out Date from ${fmtDate(oldRailOutNorm)} to ${
              finalRailOutDate ? fmtDate(finalRailOutDate) : 'Cleared (At Sea)'
            }.`
          );
        }

        autoGeneratedDateRemarkText = statementParts.join(' ');
        if (autoGeneratedDateRemarkText) {
          remarksToPush.push({
            date: todayIst,
            remarks: autoGeneratedDateRemarkText,
            createdAt: now,
            createdBy: `${username} (Excel Upload)`,
          });
        }

        // Also append internal ground-truth anchor lock tag for Tracking Agent & ML 4.5x User Anchor weighting
        const summaryParts = [
          isLoadingDateChanged ? `Load: ${finalLoadingDate}` : '',
          isPortDateChanged ? `Port: ${finalPortDate}` : '',
          isDryPortDateChanged ? `Dry Port: ${finalDryPortDate}` : '',
          isEtaChanged ? `ETA: ${finalEta}` : '',
        ].filter(Boolean);
          remarksToPush.push({
            date: todayIst,
            remarks: `[Operator Verified Ground-Truth] [User Anchor Priority] Excel Update by ${username}: ${summaryParts.join(' | ')} (${resolvedShippingLine} • ${finalPortName})`,
            createdAt: now,
            createdBy: `${username} (User Anchor)`,
          });
      }
      if (finalEta && hasActualEtaChange(oldEtaNorm, finalEta)) {
        const auditRemark = buildEtaAuditRemark({
          prevEta: oldEtaNorm || 'Pending',
          newEta: finalEta,
          changedBy: username,
          changedByRole: user?.role || 'admin',
          through: 'Excel Bulk Update',
          at: now,
        });
        if (auditRemark) remarksToPush.push(auditRemark);
      }
      if (isRemarkChanged) {
        remarksToPush.push({
          date: todayIst,
          remarks: remarksVal,
          createdAt: now,
          createdBy: username,
        });
      }
      const excelStatusRemark = buildStatusAuditRemark({
        prevStatus: prevExcelStatus,
        newStatus: computedExcelStatus,
        changedBy: username,
        changedByRole: user?.role || 'admin',
        through: 'Excel Bulk Update',
        at: now,
      });
      if (excelStatusRemark) {
        remarksToPush.push(excelStatusRemark);
      }

      const updateOps: any = {
        $set: containerSetFields,
        $setOnInsert: {
          container: effectiveAlias,
          warehouse: 'China Warehouse',
          planStatus: 'Planning',
          isFinalized: Boolean(finalActualNo),
          allottedActualAt: finalActualNo ? now : null,
        },
      };
      if (remarksToPush.length > 0) {
        updateOps.$push = { remarks: { $each: remarksToPush } };
      }

      const savedContainer = await Container.findOneAndUpdate(
        { container: effectiveAlias },
        updateOps,
        { upsert: true, new: true }
      );

      // Synchronize sibling containers sharing the same B/L No. or Actual Container No. (via preloaded decrypted maps)
      const effectiveBL = blVal || savedContainer?.blNumber || oldBlNorm;
      const siblingIds: any[] = [];
      for (const cand of allStoredContainers) {
        if (String(cand.container || '').toUpperCase() === String(effectiveAlias).toUpperCase()) continue;
        if (isContainerDelivered(cand)) continue;
        const sameIso = finalActualNo && String(cand.containerNumber || '').toUpperCase() === finalActualNo;
        const sameBl = effectiveBL && String(cand.blNumber || '').toUpperCase() === effectiveBL;
        if (sameIso || sameBl) {
          siblingIds.push(cand._id);
          mlLearnedContainerAliases.push(String(cand.container));
        }
      }
      if (siblingIds.length > 0) {
        const sibSet = { ...containerSetFields };
        delete sibSet.container;
        await Container.updateMany(
          { _id: { $in: siblingIds } },
          remarksToPush.length > 0
            ? { $set: sibSet, $push: { remarks: { $each: remarksToPush } } }
            : { $set: sibSet }
        ).catch(() => {});
      }

      // Sync linked Shipments
      const shipmentSetFields: Record<string, any> = {
        shippingLine: resolvedShippingLine,
        shippedTo: finalPortName,
        status: computedExcelStatus,
        lastModifiedBy: `${username} (User Excel Verified)`,
      };
      if (finalActualNo) shipmentSetFields.containerNumber = finalActualNo;
      if (effectiveBL) shipmentSetFields.blNumber = effectiveBL;
      if (finalLoadingDate) {
        shipmentSetFields.loadingDate = finalLoadingDate;
        shipmentSetFields.startDate = finalLoadingDate;
      }
      if (finalPortDate) {
        shipmentSetFields.portDate = finalPortDate;
        shipmentSetFields.rawEta = finalPortDate;
      }
      if (finalDryPortDate) shipmentSetFields.destinationDate = finalDryPortDate;
      if (finalEta) {
        shipmentSetFields.eta = finalEta;
        shipmentSetFields.etaUpdatedAt = now;
        if (isEtaChanged && oldEtaNorm) shipmentSetFields.previousEta = oldEtaNorm;
        Object.assign(
          shipmentSetFields,
          buildHumanEtaLockFields({
            username,
            role: user?.role || 'admin',
            source: 'Excel Bulk Update',
            now,
          })
        );
      }

      const humanRemarksForShipment = remarksToPush.filter(
        (r) => !/^\[Operator Verified Ground-Truth\]/i.test(String(r?.remarks || ''))
      );
      await Shipment.updateMany(
        { container: new RegExp(`^${String(effectiveAlias).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i') },
        humanRemarksForShipment.length > 0
          ? { $set: shipmentSetFields, $push: { containerRemarks: { $each: humanRemarksForShipment } } }
          : { $set: shipmentSetFields }
      ).catch(() => {});

      await invalidateContainerCache(effectiveAlias).catch(() => {});
      if (finalActualNo) await invalidateContainerCache(finalActualNo).catch(() => {});
      if (effectiveBL) await invalidateContainerCache(effectiveBL).catch(() => {});

      totalUpdated++;
      updatedContainersList.push(effectiveAlias);
      if (isPortDateChanged || isEtaChanged || isLoadingDateChanged || isDryPortDateChanged || isShippingLineChanged) {
        mlLearnedContainerAliases.push(effectiveAlias);
      }

      dateChanges.push({
        container: effectiveAlias,
        containerNumber: finalActualNo,
        blNumber: effectiveBL,
        shippingLine: resolvedShippingLine,
        portName: finalPortName,
        isActualChanged,
        oldActualContainer: oldActualNorm,
        newActualContainer: finalActualNo,
        isEtaChanged,
        oldEta: oldEtaNorm,
        newEta: finalEta,
        etaDaysShift,
        etaAutoCalculatedFromPort,
        isPortDateChanged,
        oldPortDate: oldPortDateNorm,
        newPortDate: finalPortDate,
        portDaysShift,
        isRailOutDateChanged,
        oldRailOutDate: oldRailOutNorm,
        newRailOutDate: finalRailOutDate,
        isDryPortDateChanged,
        oldDryPortDate: oldDryPortNorm,
        newDryPortDate: finalDryPortDate,
        isLoadingDateChanged,
        oldLoadingDate: oldLoadingNorm,
        newLoadingDate: finalLoadingDate,
        isPortNameChanged,
        oldPortName,
        newPortName: finalPortName,
        isShippingLineChanged,
        oldShippingLine: oldRawCarrier,
        newShippingLine: resolvedShippingLine,
        isBlChanged,
        oldBlNumber: oldBlNorm,
        newBlNumber: effectiveBL,
        remarks: [autoGeneratedDateRemarkText, isRemarkChanged ? remarksVal : ''].filter(Boolean).join(' | '),
      });
    }

    // ── CONTINUOUS MACHINE LEARNING RETRAIN ON USER GROUND-TRUTH INPUTS ──
    let mlTraining: any = null;
    if (mlLearnedContainerAliases.length > 0) {
      const [etaModelLearn, multiSiteLearn] = await Promise.all([
        learnFromUserVerifiedContainerInputs({
          updatedContainerAliases: mlLearnedContainerAliases,
          source: `user_excel_upload_by_${username}`,
        }).catch((err) => {
          console.error('[BulkUpdateExcel] ETA ML retrain error:', err);
          return null;
        }),
        tuneMultiSiteEtaTrackingMlModel({
          iterations: 12,
          trainedSource: `user_excel_upload_by_${username}`,
        }).catch((err) => {
          console.error('[BulkUpdateExcel] Multi-site ML retrain error:', err);
          return null;
        }),
      ]);
      mlTraining = {
        retrained: Boolean(etaModelLearn?.retrained || multiSiteLearn),
        containersLearned: etaModelLearn?.containersLearned ?? mlLearnedContainerAliases.length,
        snapshotsRecorded: etaModelLearn?.snapshotsRecorded ?? 0,
        avgLoadToPortDays: etaModelLearn?.avgLoadToPortDays ?? null,
        avgPortToDryDays: etaModelLearn?.avgPortToDryDays ?? null,
        avgDryClearanceDays: etaModelLearn?.avgDryClearanceDays ?? null,
        oceanModelSamples: etaModelLearn?.oceanModelSamples ?? 0,
        clearanceModelSamples: etaModelLearn?.clearanceModelSamples ?? 0,
      };
    }

    const hasDateChanges = dateChanges.length > 0;
    const dateChangeReportText = generateDateChangeTxtReport(dateChanges, {
      fileName: file.name,
      username,
      role: userRole,
      totalRows: rawRows.length,
      totalUpdated,
      unchangedCount,
      mlTrainedCount: mlTraining?.containersLearned || 0,
      timestamp: now,
    });

    await recordEditLog(req, {
      action: 'UPDATE',
      entityType: 'ContainerBulkExcel',
      entityId: `Excel_${todayIst}`,
      description: `Pre-filled Excel update: ${totalUpdated} modified, ${unchangedCount} unchanged skipped, ML learned ${mlTraining?.containersLearned || 0} container(s).`,
      details: {
        fileName: file.name,
        totalRows: rawRows.length,
        totalUpdated,
        unchangedCount,
        mlTraining,
        dateChangesCount: dateChanges.length,
        dateChanges,
      },
    }).catch(() => {});

    for (const d of dateChanges) {
      if (d.isEtaChanged || d.isPortDateChanged) {
        notifyWebPushOfContainerUpdate({
          container: d.container,
          containerNumber: d.containerNumber,
          blNumber: d.blNumber,
          shippingLine: d.shippingLine,
          portName: d.portName,
          loadingDate: d.newLoadingDate,
          oldEta: d.oldEta,
          newEta: d.newEta,
          etaDaysShift: d.etaDaysShift,
          oldPortDate: d.oldPortDate,
          newPortDate: d.newPortDate,
          portDaysShift: d.portDaysShift,
          remarks: d.remarks,
        }).catch(() => {});

        notifySubscribersOfContainerUpdate({
          container: d.container,
          containerNumber: d.containerNumber,
          blNumber: d.blNumber,
          shippingLine: d.shippingLine,
          portName: d.portName,
          loadingDate: d.newLoadingDate,
          oldEta: d.oldEta,
          newEta: d.newEta,
          etaDaysShift: d.etaDaysShift,
          oldPortDate: d.oldPortDate,
          newPortDate: d.newPortDate,
          portDaysShift: d.portDaysShift,
          remarks: d.remarks,
        }).catch(() => {});
      }
    }

    return NextResponse.json({
      success: true,
      message:
        totalUpdated > 0
          ? `Updated ${totalUpdated} modified container(s) (${unchangedCount} unchanged pre-filled rows skipped)${
              mlTraining?.retrained ? ` & trained ML model on ${mlTraining.containersLearned} user-verified container(s)!` : '!'
            }`
          : `Checked ${rawRows.length} rows — all dates match current database (${unchangedCount} unchanged). Edit any date in Excel and re-upload to apply changes.`,
      totalRows: rawRows.length,
      totalUpdated,
      unchangedCount,
      skippedCount,
      hasDateChanges,
      dateChangesCount: dateChanges.length,
      dateChanges,
      mlTraining,
      dateChangeReportText,
      warnings,
      updatedContainers: updatedContainersList,
    });
  } catch (err: any) {
    console.error('Error during container bulk excel upload:', err);
    return NextResponse.json(
      { error: err?.message || 'Failed to process container bulk update Excel' },
      { status: 500 }
    );
  }
}
