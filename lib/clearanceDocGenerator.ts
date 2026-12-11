import ExcelJS from 'exceljs';
import zlib from 'zlib';
import { ClearanceTemplateFormatId, IClearancePartyPreset } from '@/models/ClearanceTemplate';

export interface ICustomSpreadsheetColumn {
  key: string;
  label: string;
}

export interface ICellStyleSpec {
  bg?: string;
  color?: string;
  bold?: boolean;
}

export interface IClearanceLineItem {
  sno?: number;
  receipt?: string;
  mark: string;
  originalDescription?: string;
  description: string;
  chineseName?: string;
  material?: string;
  modelNo?: string;
  useFor?: string;
  magnetic?: string;
  bluetooth?: string;
  battery?: string;
  logo?: string;
  cargoType?: string;
  splitLabel?: string;
  hsnCode?: string;
  uqc: string; // PCS | SET | PAIR | KGS | DOZ
  ctn: number;
  qtyPerCtn?: number;
  qty: number;
  netWtKg: number;
  grossWtKg: number;
  cbm: number;
  lCm?: number;
  wCm?: number;
  hCm?: number;
  unitCbm?: number;
  cbmCalcFormula?: string;
  sourceSheetName?: string;
  plGroupKey?: string;
  packageType?: string;
  sharedPackageGroup?: string;
  partyPlCtn?: number;
  partyPlCbm?: number;
  partyPlWtKg?: number;
  partyPlQty?: number;
  loadingListCtn?: number;
  loadingListCbm?: number;
  loadingListWtKg?: number;
  plVsLoadingCtnDiff?: number;
  plVsLoadingCbmDiff?: number;
  plVsLoadingWtDiff?: number;
  hasPlVsLoadingMismatch?: boolean;
  unitPriceUsd: number;
  bisRNumber?: string;
  imageDataUrl?: string;
  imageDataUrls?: string[];
  mergedFrom?: Array<{
    receipt?: string;
    mark?: string;
    description: string;
    modelNo?: string;
    ctn: number;
    qty: number;
    netWtKg: number;
    grossWtKg: number;
    cbm: number;
  }>;
  systemRemarks?: string;
  humanRemarks?: string;
  changeImpactReason?: string;
  customCols?: Record<string, string | number>;
  cellStyles?: Record<string, ICellStyleSpec>;
}

export interface IClearanceDocInput {
  formatId: ClearanceTemplateFormatId;
  invoiceNo: string;
  invoiceDate: string;
  containerNo: string;
  blNo: string;
  vessel: string;
  exporterText: string;
  consigneeText: string;
  portOfDischarge: string;
  finalDestination: string;
  paymentTerms: string;
  preCarriageBy: string;
  currencyLabel: string;
  exchangeRate: number;
  autoStamp: boolean;
  withImages?: boolean;
  includeReceiptMappingSheet?: boolean;
  stampTitle: string;
  stampSubtitle: string;
  stampColorHex?: string;
  customColumns?: ICustomSpreadsheetColumn[];
  items: IClearanceLineItem[];
}

export const BUILTIN_CLEARANCE_PRESETS: Array<{ templateKey: string; label: string; formatId: ClearanceTemplateFormatId } & IClearancePartyPreset> = [
  {
    templateKey: 'PRECISE_INFINITY_3SHEET',
    label: 'Precise Solutions (HK) -> Infinity Lines (Standard 3-Sheet PL & CI)',
    formatId: 'STANDARD_3SHEET_PL_CI',
    name: 'PRECISE SOLUTIONS (HK) LIMITED',
    exporterText:
      'EXPORTER: 精密解决方案（香港）有限公司\nPRECISE SOLUTIONS (HK) LIMITED\nUNIT 1603, 16/F THE L PLAZA 367-375 QUEEN ROAD CENTRAL, HONG KONG',
    consigneeText:
      'CONSIGNEE: INFINITY LINES OVERSEAS\nSHOP NO 31 FIRST FLOOR PLOT NO 7/8 MUNDRA, KUTCH, GUJARAT, INDIA',
    portOfDischarge: 'MUNDRA, INDIA',
    finalDestination: 'KATHUWAS, RJ (CIF)',
    paymentTerms: 'AT SIGHT',
    preCarriageBy: 'BY SEA',
    currencyLabel: 'IN $ (USD)',
    stampTitle: 'PRECISE SOLUTIONS (HK) LIMITED',
    stampSubtitle: 'AUTHORIZED CHOP & SIGNATURE',
    stampColorHex: '#C81E1E',
  },
  {
    templateKey: 'EAST_WEST_COMPACT',
    label: 'East West Trading Co. -> Compact Single-Sheet Customs',
    formatId: 'COMPACT_SINGLE_SHEET',
    name: 'EAST WEST TRADING COMPANY',
    exporterText:
      'EXPORTER: EAST WEST TRADING COMPANY\nRM 1204, YIWU INTERNATIONAL TRADE MART, ZHEJIANG, CHINA',
    consigneeText:
      'CONSIGNEE: STARLINE IMPEX PVT LTD\nNEW DELHI / ICD TUGHLAKABAD, INDIA',
    portOfDischarge: 'NHAVA SHEVA, INDIA',
    finalDestination: 'ICD TKD / NEW DELHI (CIF)',
    paymentTerms: 'T/T AT SIGHT',
    preCarriageBy: 'BY SEA',
    currencyLabel: 'IN $ (USD)',
    stampTitle: 'EAST WEST TRADING CO.',
    stampSubtitle: 'FOR & ON BEHALF OF SELLER',
    stampColorHex: '#1E3A8A',
  },
  {
    templateKey: 'MULTI_MARKA_SPLIT',
    label: 'Multi-Marka Consolidated Party Split (PL + CI + ML Summary)',
    formatId: 'MULTI_MARKA_CUSTOMS_SPLIT',
    name: 'YIWU / GUANGZHOU CONSOLIDATED EXPORT',
    exporterText:
      'EXPORTER: YIWU YOUWANG INTERNATIONAL TRADE CO., LTD\nYIWU, ZHEJIANG PROVINCE, P.R. CHINA',
    consigneeText:
      'CONSIGNEE: TO ORDER / INDIA IMPORTS\nICD GARHI HARSARU / KATHUWAS, INDIA',
    portOfDischarge: 'MUNDRA / NHAVA SHEVA, INDIA',
    finalDestination: 'ICD KATHUWAS / GARHI, INDIA',
    paymentTerms: 'AT SIGHT',
    preCarriageBy: 'BY SEA',
    currencyLabel: 'IN $ (USD)',
    stampTitle: 'AUTHORIZED EXPORT SEAL',
    stampSubtitle: 'VERIFIED PACKING & INVOICE',
    stampColorHex: '#0F766E',
  },
];

// Minimal 5x7 bitmap glyphs for crisp dependency-free PNG Stamp rendering (Node + Vercel safe)
const FONT_5X7: Record<string, string[]> = {
  A: ['01110', '10001', '10001', '11111', '10001', '10001', '10001'],
  B: ['11110', '10001', '10001', '11110', '10001', '10001', '11110'],
  C: ['01111', '10000', '10000', '10000', '10000', '10000', '01111'],
  D: ['11110', '10001', '10001', '10001', '10001', '10001', '11110'],
  E: ['11111', '10000', '10000', '11110', '10000', '10000', '11111'],
  F: ['11111', '10000', '10000', '11110', '10000', '10000', '10000'],
  G: ['01111', '10000', '10000', '10111', '10001', '10001', '01111'],
  H: ['10001', '10001', '10001', '11111', '10001', '10001', '10001'],
  I: ['11111', '00100', '00100', '00100', '00100', '00100', '11111'],
  J: ['00111', '00010', '00010', '00010', '10010', '10010', '01100'],
  K: ['10001', '10010', '10100', '11000', '10100', '10010', '10001'],
  L: ['10000', '10000', '10000', '10000', '10000', '10000', '11111'],
  M: ['10001', '11011', '10101', '10101', '10001', '10001', '10001'],
  N: ['10001', '11001', '10101', '10011', '10001', '10001', '10001'],
  O: ['01110', '10001', '10001', '10001', '10001', '10001', '01110'],
  P: ['11110', '10001', '10001', '11110', '10000', '10000', '10000'],
  Q: ['01110', '10001', '10001', '10001', '10101', '10010', '01101'],
  R: ['11110', '10001', '10001', '11110', '10100', '10010', '10001'],
  S: ['01111', '10000', '10000', '01110', '00001', '00001', '11110'],
  T: ['11111', '00100', '00100', '00100', '00100', '00100', '00100'],
  U: ['10001', '10001', '10001', '10001', '10001', '10001', '01110'],
  V: ['10001', '10001', '10001', '10001', '10001', '01010', '00100'],
  W: ['10001', '10001', '10001', '10101', '10101', '11011', '10001'],
  X: ['10001', '10001', '01010', '00100', '01010', '10001', '10001'],
  Y: ['10001', '10001', '01010', '00100', '00100', '00100', '00100'],
  Z: ['11111', '00001', '00010', '00100', '01000', '10000', '11111'],
  '0': ['01110', '10011', '10101', '10101', '11001', '10001', '01110'],
  '1': ['00100', '01100', '00100', '00100', '00100', '00100', '01110'],
  '2': ['01110', '10001', '00001', '00110', '01000', '10000', '11111'],
  '3': ['11110', '00001', '00001', '01110', '00001', '00001', '11110'],
  '4': ['10010', '10010', '10010', '11111', '00010', '00010', '00010'],
  '5': ['11111', '10000', '10000', '11110', '00001', '00001', '11110'],
  '6': ['01110', '10000', '10000', '11110', '10001', '10001', '01110'],
  '7': ['11111', '00001', '00010', '00100', '01000', '01000', '01000'],
  '8': ['01110', '10001', '10001', '01110', '10001', '10001', '01110'],
  '9': ['01110', '10001', '10001', '01111', '00001', '00001', '01110'],
  '-': ['00000', '00000', '00000', '11111', '00000', '00000', '00000'],
  '.': ['00000', '00000', '00000', '00000', '00000', '00100', '00100'],
  '(': ['00010', '00100', '01000', '01000', '01000', '00100', '00010'],
  ')': ['01000', '00100', '00010', '00010', '00010', '00100', '01000'],
  '&': ['01100', '10010', '10100', '01000', '10101', '10010', '01101'],
  '/': ['00001', '00010', '00010', '00100', '01000', '01000', '10000'],
  ':': ['00000', '00100', '00100', '00000', '00100', '00100', '00000'],
  ' ': ['00000', '00000', '00000', '00000', '00000', '00000', '00000'],
};

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (c & 1 ? 0xedb88320 : 0);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function makePngChunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const tb = Buffer.from(type, 'ascii');
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([tb, data])), 0);
  return Buffer.concat([len, tb, data, crc]);
}

function hexToRgb(hex: string): [number, number, number] {
  const h = hex.replace('#', '');
  if (h.length !== 6) return [200, 30, 30];
  return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)];
}

export function generateCompanyStampPng(lines: string[], colorHex = '#C81E1E'): Buffer {
  const width = 360;
  const height = 115;
  const rgba = Buffer.alloc(width * height * 4, 0);
  const [R, G, B] = hexToRgb(colorHex);

  const setPx = (x: number, y: number, alpha = 220) => {
    if (x < 0 || x >= width || y < 0 || y >= height) return;
    const off = (y * width + x) * 4;
    rgba[off] = R;
    rgba[off + 1] = G;
    rgba[off + 2] = B;
    rgba[off + 3] = alpha;
  };

  // Double rectangular stamp border
  for (let x = 4; x < width - 4; x++) {
    for (let t = 0; t < 3; t++) {
      setPx(x, 4 + t);
      setPx(x, height - 5 - t);
    }
    setPx(x, 10);
    setPx(x, height - 11);
  }
  for (let y = 4; y < height - 4; y++) {
    for (let t = 0; t < 3; t++) {
      setPx(4 + t, y);
      setPx(width - 5 - t, y);
    }
    setPx(10, y);
    setPx(width - 11, y);
  }

  // Render up to 3 lines of bitmap text centered inside stamp
  const drawLine = (txt: string, centerY: number, scale: number) => {
    const clean = txt.toUpperCase().replace(/[^A-Z0-9 .()/&:-]/g, ' ').slice(0, 36);
    const charW = 6 * scale;
    const totalW = clean.length * charW;
    let startX = Math.max(16, Math.floor((width - totalW) / 2));
    for (const ch of clean) {
      const glyph = FONT_5X7[ch] || FONT_5X7[' '];
      for (let gy = 0; gy < 7; gy++) {
        for (let gx = 0; gx < 5; gx++) {
          if (glyph[gy][gx] === '1') {
            for (let sy = 0; sy < scale; sy++) {
              for (let sx = 0; sx < scale; sx++) {
                setPx(startX + gx * scale + sx, centerY + gy * scale + sy, 235);
              }
            }
          }
        }
      }
      startX += charW;
    }
  };

  const l0 = (lines[0] || 'AUTHORIZED STAMP').slice(0, 28);
  const l1 = (lines[1] || 'PACKING LIST & INVOICE').slice(0, 34);
  const l2 = (lines[2] || '').slice(0, 34);
  drawLine(l0, 22, 2);
  drawLine(l1, 52, 2);
  if (l2) drawLine(l2, 82, 1);

  // Encode raw RGBA to PNG scanlines
  const stride = width * 4 + 1;
  const raw = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y++) {
    raw[y * stride] = 0;
    rgba.copy(raw, y * stride + 1, y * width * 4, (y + 1) * width * 4);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  const compressed = zlib.deflateSync(raw);

  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    makePngChunk('IHDR', ihdr),
    makePngChunk('IDAT', compressed),
    makePngChunk('IEND', Buffer.alloc(0)),
  ]);
}

function buildDefaultCustomsRemark(it: IClearanceLineItem): string {
  const parts: string[] = [];
  const orig = String(it.originalDescription || '').trim();
  const desc = String(it.description || '').trim();
  const hsn = String(it.hsnCode || '').trim();
  const ch2 = hsn.slice(0, 2);
  const bcd = ch2 === '94' ? 20 : ch2 === '87' || ch2 === '85' ? 15 : ch2 === '73' || ch2 === '84' ? 10 : 15;
  const igst = 18;

  if (it.systemRemarks && it.systemRemarks.trim()) {
    parts.push(it.systemRemarks.trim().startsWith('[SYSTEM]') ? it.systemRemarks.trim() : `[SYSTEM] ${it.systemRemarks.trim()}`);
  } else if (orig && desc && orig.toUpperCase() !== desc.toUpperCase()) {
    parts.push(`[SYSTEM] Discrepancy vs Orig Doc: "${orig}" -> Changed to "${desc}" | Reason: Clearance specificity / anti-generic hold | Impact: HSN ${hsn || 'Pending'}, Est. Duty BCD ${bcd}% + SWS 10% + IGST ${igst}%`);
  } else {
    parts.push(`[SYSTEM] Matched Orig Doc | HSN: ${hsn || 'Pending'} | Est. Duty: BCD ${bcd}% + SWS 10% + IGST ${igst}%`);
  }

  if (it.humanRemarks && it.humanRemarks.trim()) {
    parts.push(it.humanRemarks.trim().startsWith('[HUMAN]') ? it.humanRemarks.trim() : `[HUMAN] ${it.humanRemarks.trim()}`);
  }
  if (it.changeImpactReason && it.changeImpactReason.trim()) {
    parts.push(`[REASON/IMPACT] ${it.changeImpactReason.trim()}`);
  }
  return parts.join(' || ');
}

function applyHeaderBlock(ws: ExcelJS.Worksheet, title: string, input: IClearanceDocInput, totCtns: number, totGw: number) {
  ws.mergeCells('A2:I2');
  const titleCell = ws.getCell('A2');
  titleCell.value = title;
  titleCell.font = { bold: true, size: 15, color: { argb: 'FF1E293B' } };
  titleCell.alignment = { horizontal: 'center', vertical: 'middle' };
  titleCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFE2E8F0' } };

  ws.mergeCells('A3:E6');
  const expCell = ws.getCell('A3');
  expCell.value = input.exporterText;
  expCell.alignment = { wrapText: true, vertical: 'top' };
  expCell.font = { size: 10, bold: true };

  const metaRows: Array<[string, string, string]> = [
    ['F3', 'Invoice No', input.invoiceNo],
    ['F4', 'Date', input.invoiceDate],
    ['F5', 'Container No.', input.containerNo],
    ['F6', 'BL No.', input.blNo],
  ];
  for (const [cellRef, lbl, val] of metaRows) {
    const colNum = cellRef.charCodeAt(0) - 64;
    const rowNum = Number(cellRef.slice(1));
    ws.getCell(rowNum, colNum).value = lbl;
    ws.getCell(rowNum, colNum).font = { bold: true, size: 10 };
    ws.mergeCells(rowNum, colNum + 1, rowNum, colNum + 3);
    ws.getCell(rowNum, colNum + 1).value = val;
  }

  ws.mergeCells('A7:E10');
  const conCell = ws.getCell('A7');
  conCell.value = input.consigneeText;
  conCell.alignment = { wrapText: true, vertical: 'top' };
  conCell.font = { size: 10, bold: true };

  ws.getCell('F7').value = 'VESSEL';
  ws.getCell('G7').value = input.vessel;
  ws.getCell('F8').value = 'Port of Discharged';
  ws.getCell('G8').value = input.portOfDischarge;
  ws.getCell('F9').value = 'Payment Terms';
  ws.getCell('G9').value = input.paymentTerms;
  ws.getCell('H9').value = 'Number of Cartons:';
  ws.getCell('I9').value = totCtns;
  ws.getCell('A11').value = 'Country of Origion';
  ws.getCell('B11').value = 'CHINA';
  ws.getCell('F10').value = 'Pre Carriage By:';
  ws.getCell('G10').value = input.preCarriageBy;
  ws.getCell('A12').value = 'Country of Final Destination';
  ws.getCell('B12').value = 'INDIA';
  ws.getCell('F11').value = 'Price';
  ws.getCell('G11').value = input.currencyLabel;
  ws.getCell('A13').value = 'Final Destination';
  ws.getCell('B13').value = input.finalDestination;
  ws.getCell('F12').value = 'GROSS WEIGHT (KG)';
  ws.getCell('G12').value = Number(totGw.toFixed(2));
}

function attachStampToSheet(wb: ExcelJS.Workbook, ws: ExcelJS.Worksheet, input: IClearanceDocInput, startRow: number) {
  if (!input.autoStamp) return;
  const pngBuf = generateCompanyStampPng(
    [input.stampTitle || 'AUTHORIZED STAMP', `${input.stampSubtitle || 'SIGNED & SEALED'}`, `INV ${input.invoiceNo} | ${input.invoiceDate}`],
    input.stampColorHex || '#C81E1E'
  );
  const imgId = wb.addImage({
    buffer: pngBuf as any,
    extension: 'png',
  });
  ws.addImage(imgId, {
    tl: { col: 5.2, row: startRow },
    ext: { width: 250, height: 80 },
  });
  ws.getCell(startRow + 5, 6).value = 'Authorized Signatory & Company Seal';
  ws.getCell(startRow + 5, 6).font = { bold: true, italic: true, size: 9, color: { argb: 'FF475569' } };
}

function toExcelArgb(hex?: string): string | undefined {
  if (!hex || typeof hex !== 'string') return undefined;
  const clean = hex.trim().replace('#', '').toUpperCase();
  if (/^[0-9A-F]{6}$/.test(clean)) return `FF${clean}`;
  if (/^[0-9A-F]{8}$/.test(clean)) return clean;
  return undefined;
}

function applyRowCellStyles(
  row: ExcelJS.Row,
  colKeys: string[],
  styles?: Record<string, ICellStyleSpec>
) {
  if (!styles) return;
  colKeys.forEach((key, idx) => {
    const st = styles[key];
    if (!st) return;
    const cell = row.getCell(idx + 1);
    const bgArgb = toExcelArgb(st.bg);
    const fgArgb = toExcelArgb(st.color);
    if (bgArgb) {
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: bgArgb } };
    }
    if (fgArgb || st.bold) {
      cell.font = {
        ...(cell.font || {}),
        ...(fgArgb ? { color: { argb: fgArgb } } : {}),
        ...(st.bold ? { bold: true } : {}),
      };
    }
  });
}

export function clubPackingListItems(items: IClearanceLineItem[], preserveExplicitSplits = false): IClearanceLineItem[] {
  const grouped = new Map<string, IClearanceLineItem & { _mergedCount: number; _receipts: string[] }>();
  const order: string[] = [];

  for (let i = 0; i < items.length; i++) {
    const it = items[i];
    const markKey = String(it.mark || '').trim().replace(/\s+/g, ' ').toUpperCase();
    const prodDisplay =
      it.bisRNumber && !String(it.description || '').includes(it.bisRNumber)
        ? `${it.description} ${it.bisRNumber}`.trim()
        : String(it.description || 'GENERAL MERCHANDISE').trim();
    const descKey = prodDisplay.replace(/\s+/g, ' ').toUpperCase();
    const hsnKey = String(it.hsnCode || '').trim().toUpperCase();
    const uqcNorm = String(it.uqc || 'PCS').trim().toUpperCase();
    const uqcKey =
      uqcNorm === 'KGS'
        ? 'KGS'
        : uqcNorm === 'DOZ'
          ? 'DOZ'
          : uqcNorm === 'SET'
            ? 'SET'
            : uqcNorm === 'PAIR' || uqcNorm === 'PRS'
              ? 'PAIR'
              : 'PCS';
    const isManualSplit = preserveExplicitSplits && Boolean(String(it.splitLabel || '').trim());
    // Scope clubbing within the same Receipt/Sheet group when distinct receipts exist so per-receipt stock audit stays 100% accurate
    const recScope = String(it.receipt || it.plGroupKey || '').trim().toUpperCase();
    const grpKey = isManualSplit
      ? `SPLIT_${i}_${markKey}||${descKey}`
      : `${recScope}||${markKey}||${descKey}||${hsnKey}||${uqcKey}`;

    const receiptStr = String(it.receipt || '').trim();
    const prev = grouped.get(grpKey);
    if (prev) {
      prev.ctn = Number((Number(prev.ctn || 0) + Number(it.ctn || 0)).toFixed(2));
      prev.qty = Number((Number(prev.qty || 0) + Number(it.qty || 0)).toFixed(2));
      if (prev.ctn > 0 && prev.qty > 0) {
        prev.qtyPerCtn = Number((prev.qty / prev.ctn).toFixed(1));
      }
      prev.netWtKg = Number((Number(prev.netWtKg || 0) + Number(it.netWtKg || 0)).toFixed(2));
      prev.grossWtKg = Number((Number(prev.grossWtKg || 0) + Number(it.grossWtKg || 0)).toFixed(2));
      prev.cbm = Number((Number(prev.cbm || 0) + Number(it.cbm || 0)).toFixed(3));
      prev._mergedCount += 1;
      if (receiptStr && !prev._receipts.includes(receiptStr)) {
        prev._receipts.push(receiptStr);
      }
      if (!prev.imageDataUrl && it.imageDataUrl) {
        prev.imageDataUrl = it.imageDataUrl;
      }
      // Collect ALL distinct images across merged rows (multi-image support!)
      const prevImgs = Array.isArray(prev.imageDataUrls)
        ? [...prev.imageDataUrls]
        : prev.imageDataUrl
          ? [prev.imageDataUrl]
          : [];
      const addImgs = Array.isArray(it.imageDataUrls)
        ? it.imageDataUrls
        : it.imageDataUrl
          ? [it.imageDataUrl]
          : [];
      for (const im of addImgs) {
        if (im && !prevImgs.includes(im) && prevImgs.length < 12) prevImgs.push(im);
      }
      if (prevImgs.length > 0) {
        prev.imageDataUrls = prevImgs;
        prev.imageDataUrl = prevImgs[0];
      }
      // Track merged source branches (audit trail of what was merged together!)
      const prevBranches = Array.isArray(prev.mergedFrom)
        ? [...prev.mergedFrom]
        : [
            {
              receipt: prev.receipt,
              mark: prev.mark,
              description: prev.description,
              modelNo: prev.modelNo,
              ctn: Number(prev.ctn || 0),
              qty: Number(prev.qty || 0),
              netWtKg: Number(prev.netWtKg || 0),
              grossWtKg: Number(prev.grossWtKg || 0),
              cbm: Number(prev.cbm || 0),
            },
          ];
      prevBranches.push({
        receipt: it.receipt,
        mark: it.mark,
        description: it.description,
        modelNo: it.modelNo,
        ctn: Number(it.ctn || 0),
        qty: Number(it.qty || 0),
        netWtKg: Number(it.netWtKg || 0),
        grossWtKg: Number(it.grossWtKg || 0),
        cbm: Number(it.cbm || 0),
      });
      prev.mergedFrom = prevBranches;
      if (!prev.chineseName && it.chineseName) {
        prev.chineseName = it.chineseName;
      }
      if (!prev.material && it.material) {
        prev.material = it.material;
      }
      if (!prev.modelNo && it.modelNo) {
        prev.modelNo = it.modelNo;
      }
      if (!prev.useFor && it.useFor) {
        prev.useFor = it.useFor;
      }
      if (it.cbmCalcFormula && String(it.cbmCalcFormula).trim()) {
        const curF = String(prev.cbmCalcFormula || '').trim();
        const addF = String(it.cbmCalcFormula).trim();
        if (!curF) prev.cbmCalcFormula = addF;
        else if (!curF.includes(addF) && curF.length < 180) prev.cbmCalcFormula = `${curF}; ${addF}`;
      }
      if (it.humanRemarks && String(it.humanRemarks).trim()) {
        const curH = String(prev.humanRemarks || '').trim();
        const addH = String(it.humanRemarks).trim();
        if (!curH.includes(addH)) {
          prev.humanRemarks = curH ? `${curH}; ${addH}` : addH;
        }
      }
    } else {
      grouped.set(grpKey, {
        ...it,
        uqc: uqcKey,
        _mergedCount: 1,
        _receipts: receiptStr ? [receiptStr] : [],
      });
      order.push(grpKey);
    }
  }

  return order.map((k, idx) => {
    const g = grouped.get(k)!;
    const { _mergedCount, _receipts, ...rest } = g;
    const mergedRemark =
      _mergedCount > 1
        ? `[SYSTEM] Clubbed ${_mergedCount} repeating rows (${rest.mark || '-'} | ${rest.description}) -> ${rest.ctn} CTN, ${rest.qty} ${rest.uqc}`
        : '';
    const existingSys = String(rest.systemRemarks || '').trim();
      return {
        ...rest,
        sno: idx + 1,
        receipt: _receipts.join(', '),
        systemRemarks:
          mergedRemark && !existingSys.includes('Clubbed')
            ? existingSys
              ? `${existingSys} | ${mergedRemark}`
              : mergedRemark
            : existingSys,
      };
    });
}

function collectUniqueItemImages(items: IClearanceLineItem[]): string[] {
  const out: string[] = [];
  for (const it of items) {
    const imgs = Array.isArray(it.imageDataUrls) && it.imageDataUrls.length > 0
      ? it.imageDataUrls
      : it.imageDataUrl
        ? [it.imageDataUrl]
        : [];
    for (const im of imgs) {
      if (im && !out.includes(im) && out.length < 12) out.push(im);
    }
  }
  return out;
}

function buildMergedItemFromGroup(group: IClearanceLineItem[], overrideDescription?: string): IClearanceLineItem {
  const first = group[0];
  const allImgs = collectUniqueItemImages(group);
  const receipts = Array.from(
    new Set(
      group
        .flatMap((g) => String(g.receipt || '').split(','))
        .map((r) => r.trim())
        .filter(Boolean)
    )
  );
  const marks = Array.from(new Set(group.map((g) => String(g.mark || '').trim()).filter(Boolean)));
  const totalCtn = Number(group.reduce((s, g) => s + Number(g.ctn || 0), 0).toFixed(2));
  const totalQty = Number(group.reduce((s, g) => s + Number(g.qty || 0), 0).toFixed(2));
  const totalNet = Number(group.reduce((s, g) => s + Number(g.netWtKg || 0), 0).toFixed(2));
  const totalGross = Number(group.reduce((s, g) => s + Number(g.grossWtKg || 0), 0).toFixed(2));
  const totalCbm = Number(group.reduce((s, g) => s + Number(g.cbm || 0), 0).toFixed(3));
  const totalVal = group.reduce((s, g) => s + Number(g.qty || 0) * Number(g.unitPriceUsd || 0), 0);
  const weightedRate = totalQty > 0 && totalVal > 0 ? Number((totalVal / totalQty).toFixed(4)) : Number(first.unitPriceUsd || 0);

  // Full merge lineage — remembers every branch merged into this row!
  const branches = group.flatMap((g) =>
    Array.isArray(g.mergedFrom) && g.mergedFrom.length > 0
      ? g.mergedFrom
      : [
          {
            receipt: g.receipt,
            mark: g.mark,
            description: g.description,
            modelNo: g.modelNo,
            ctn: Number(g.ctn || 0),
            qty: Number(g.qty || 0),
            netWtKg: Number(g.netWtKg || 0),
            grossWtKg: Number(g.grossWtKg || 0),
            cbm: Number(g.cbm || 0),
          },
        ]
  );

  const branchSummary = branches
    .slice(0, 6)
    .map((b) => `${b.description}${b.ctn ? ` (${b.ctn} CTN)` : ''}`)
    .join(' + ');
  const desc = overrideDescription || first.description;

  return {
    ...first,
    mark: marks.join(' / ') || first.mark,
    receipt: receipts.join(', '),
    description: desc,
    ctn: totalCtn,
    qty: totalQty,
    qtyPerCtn: totalCtn > 0 ? Number((totalQty / totalCtn).toFixed(1)) : first.qtyPerCtn,
    netWtKg: totalNet,
    grossWtKg: totalGross,
    cbm: totalCbm,
    unitPriceUsd: weightedRate,
    imageDataUrl: allImgs[0] || first.imageDataUrl || '',
    imageDataUrls: allImgs,
    mergedFrom: branches,
    systemRemarks: `[MERGED ${branches.length} items]: ${branchSummary}${branches.length > 6 ? ` + ${branches.length - 6} more` : ''}`,
  };
}

/**
 * Smartly merges SIMILAR items (same Mark + Base Product Name, ignoring parenthesized model/variant suffixes
 * like "(L+R+Screw)", "(Middle+Screw)", "(6306 ZZ)", "(PVR70AL)") while preserving ALL images & full merge lineage!
 */
export function mergeSimilarPackingListItems(items: IClearanceLineItem[]): IClearanceLineItem[] {
  const baseProductName = (desc: string) =>
    String(desc || 'GENERAL MERCHANDISE')
      .replace(/\([^)]*\)/g, ' ')
      .replace(/\b(?:LEFT|RIGHT|MIDDLE|FRONT|REAR|L\+R|SET|PCS|SCREW)\b/gi, (m) => m)
      .replace(/\s+/g, ' ')
      .trim()
      .toUpperCase();

  const buckets = new Map<string, { displayName: string; rows: IClearanceLineItem[] }>();
  const order: string[] = [];

  for (const it of items) {
    const markKey = String(it.mark || '').trim().toUpperCase();
    const baseName = baseProductName(it.description || '');
    const key = `${markKey}||${baseName}`;
    const existing = buckets.get(key);
    if (existing) {
      existing.rows.push(it);
    } else {
      buckets.set(key, { displayName: baseName || it.description, rows: [it] });
      order.push(key);
    }
  }

  return order.map((k, idx) => {
    const b = buckets.get(k)!;
    if (b.rows.length === 1) return { ...b.rows[0], sno: idx + 1 };
    return { ...buildMergedItemFromGroup(b.rows, b.displayName), sno: idx + 1 };
  });
}

/**
 * Merges ANY 2+ user-selected rows into a single concise row at the first selected row's position,
 * preserving ALL images (`imageDataUrls[]`) and full merge branch lineage (`mergedFrom[]`)!
 */
export function mergeSelectedPackingListRows(
  items: IClearanceLineItem[],
  selectedIndices: number[]
): IClearanceLineItem[] {
  const uniqueSorted = Array.from(new Set(selectedIndices.filter((i) => i >= 0 && i < items.length))).sort((a, b) => a - b);
  if (uniqueSorted.length < 2) return items;

  const selSet = new Set(uniqueSorted);
  const firstIdx = uniqueSorted[0];
  const group = uniqueSorted.map((i) => items[i]);
  const merged = buildMergedItemFromGroup(group);

  const out: IClearanceLineItem[] = [];
  for (let i = 0; i < items.length; i++) {
    if (i === firstIdx) {
      out.push(merged);
    } else if (!selSet.has(i)) {
      out.push(items[i]);
    }
  }
  return out.map((it, idx) => ({ ...it, sno: idx + 1 }));
}

export function adjustItemsToTargetUsd(
  items: IClearanceLineItem[],
  targetTotalUsd: number
): IClearanceLineItem[] {
  if (!Array.isArray(items) || items.length === 0 || !Number.isFinite(targetTotalUsd) || targetTotalUsd <= 0) {
    return items;
  }

  const getBillQty = (it: IClearanceLineItem) => {
    const uqc = String(it.uqc || 'PCS').toUpperCase();
    if (uqc === 'KGS') return Math.max(0.01, Number(it.netWtKg || 0));
    if (uqc === 'DOZ') return Math.max(0.01, Number(it.qty || 0) / 12);
    return Math.max(1, Number(it.qty || it.ctn || 1));
  };

  const billQtys = items.map(getBillQty);
  const currentTotal = items.reduce(
    (sum, it, idx) => sum + billQtys[idx] * Math.max(0.01, Number(it.unitPriceUsd || 0)),
    0
  );
  if (currentTotal <= 0) return items;

  const scale = targetTotalUsd / currentTotal;
  const adjusted = items.map((it, idx) => {
    const oldRate = Number(it.unitPriceUsd || 0);
    const baseRate = oldRate > 0 ? oldRate : 1.0;
    const scaledRate = Math.max(0.01, Number((baseRate * scale).toFixed(3)));
    const prevSys = String(it.systemRemarks || '').replace(/\s*\|\s*\[SYSTEM\] Target USD Adjust:[^|]*/g, '').trim();
    const adjRemark = `[SYSTEM] Target USD Adjust: $${oldRate.toFixed(3)} -> $${scaledRate.toFixed(3)} (Target $${targetTotalUsd.toFixed(2)})`;
    return {
      ...it,
      unitPriceUsd: scaledRate,
      systemRemarks: prevSys ? `${prevSys} | ${adjRemark}` : adjRemark,
    };
  });

  // Residual cent balancing on largest billing-qty row so grand total matches targetTotalUsd accurately
  let maxIdx = 0;
  let maxQty = -1;
  billQtys.forEach((bq, idx) => {
    if (bq > maxQty) {
      maxQty = bq;
      maxIdx = idx;
    }
  });
  const runningTotal = adjusted.reduce((sum, it, idx) => sum + billQtys[idx] * Number(it.unitPriceUsd || 0), 0);
  const residual = targetTotalUsd - runningTotal;
  if (maxQty > 0 && Math.abs(residual) >= 0.01) {
    const balancedRate = Math.max(0.01, Number((Number(adjusted[maxIdx].unitPriceUsd || 0) + residual / maxQty).toFixed(4)));
    adjusted[maxIdx] = {
      ...adjusted[maxIdx],
      unitPriceUsd: balancedRate,
    };
  }

  return adjusted;
}

export function getClearanceBillingMetrics(it: IClearanceLineItem) {
  const unitNorm = String(it.uqc || 'PCS').trim().toUpperCase();
  const uqc =
    unitNorm === 'KGS'
      ? 'KGS'
      : unitNorm === 'DOZ'
        ? 'DOZ'
        : unitNorm === 'SET'
          ? 'SET'
          : unitNorm === 'PAIR' || unitNorm === 'PRS'
            ? 'PAIR'
            : 'PCS';
  const rawQty = Number(it.qty || 0);
  const totalPcs =
    uqc === 'DOZ' && Number(it.qtyPerCtn || 0) === 12 && rawQty < 12 * Number(it.ctn || 1)
      ? Math.round(rawQty * 12)
      : Math.max(1, Math.round(rawQty || Math.max(1, Number(it.ctn || 1)) * Math.max(1, Number(it.qtyPerCtn || 1))));
  const netWt = Number(it.netWtKg || 0);
  const billQty =
    uqc === 'KGS'
      ? Number(netWt.toFixed(2))
      : uqc === 'DOZ'
        ? Number((totalPcs / 12).toFixed(2))
        : totalPcs;
  const rate = Number(it.unitPriceUsd || 0);
  const amt = Number((billQty * rate).toFixed(3));
  return { uqc, totalPcs, billQty, rate, amt };
}

export async function generateClearanceWorkbookBuffer(input: IClearanceDocInput): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  wb.creator = 'CargoLogisticsPro Clearance Automation';
  wb.created = new Date();

  const customCols = Array.isArray(input.customColumns) ? input.customColumns.filter((c) => c?.key && c?.label) : [];
  const rawItems = input.items.map((it, i) => ({ ...it, sno: it.sno || i + 1 }));
  // Club repeating items (same Mark + Customs Description + HSN + Unit) for clean Packing List
  const items = clubPackingListItems(rawItems);

  const totCtns = items.reduce((s, x) => s + Number(x.ctn || 0), 0);
  const totNet = items.reduce((s, x) => s + Number(x.netWtKg || 0), 0);
  const totGw = items.reduce((s, x) => s + Number(x.grossWtKg || 0), 0);
  const totCbm = items.reduce((s, x) => s + Number(x.cbm || 0), 0);
  const totUsd = items.reduce((s, x) => s + getClearanceBillingMetrics(x).amt, 0);

  if (input.formatId === 'COMPACT_SINGLE_SHEET') {
    const ws = wb.addWorksheet('Invoice_PL_Compact');
    ws.columns = [
      { header: 'Date', width: 13 },
      { header: 'Invoice No.', width: 16 },
      { header: 'Party Name', width: 28 },
      { header: 'Sr.No.', width: 8 },
      { header: 'Item Name', width: 34 },
      { header: 'HSN Code', width: 12 },
      { header: 'UOM', width: 8 },
      { header: 'Qty & Net Wt', width: 22 },
      { header: 'Rate ($ / INR)', width: 22 },
      { header: 'Total USD', width: 14 },
    ];
    ws.getRow(1).font = { bold: true };
    const sellerShort = input.exporterText.split('\n')[1] || input.exporterText.split('\n')[0] || 'EXPORTER';
    items.forEach((it) => {
      const billQty = it.uqc === 'KGS' ? it.netWtKg : it.qty;
      const amtUsd = Number((billQty * it.unitPriceUsd).toFixed(2));
      const inrRate = Number((it.unitPriceUsd * (input.exchangeRate || 95.9)).toFixed(2));
      ws.addRow([
        input.invoiceDate,
        input.invoiceNo,
        sellerShort,
        it.sno,
        it.description,
        it.hsnCode || '',
        it.uqc,
        `${it.qty} ${it.uqc} = ${it.netWtKg} kgs`,
        `${it.unitPriceUsd.toFixed(2)}$ = ₹${inrRate}/${it.uqc}`,
        amtUsd,
      ]);
    });
    const totRow = ws.addRow(['TOTAL', '', '', '', `${items.length} Items`, '', '', `${totCtns} CTN / ${totNet.toFixed(1)} kg`, '', Number(totUsd.toFixed(2))]);
    totRow.font = { bold: true };
    attachStampToSheet(wb, ws, input, items.length + 4);
  } else {
    // 1. DETAILED PACKING LIST (With-Image expanded format OR Exact 8-column Customs format)
    const isImgMode = Boolean(input.withImages);
    const wsPl = wb.addWorksheet(isImgMode ? 'PL_WITH_IMAGE' : 'DETAILED PACKING LIST');
    applyHeaderBlock(wsPl, isImgMode ? 'PACKING LIST (WITH PRODUCT IMAGES)' : 'DETAILED PACKING LIST', input, totCtns, totGw);
    const customLabels = customCols.map((c) => c.label.toUpperCase());
    const customKeys = customCols.map((c) => c.key);
    const plHeaderRow = wsPl.getRow(14);
    plHeaderRow.values = isImgMode
      ? ['SR.NO', 'MARK', 'PRODUCT IMAGE', 'DESCRIPTION (CUSTOMS)', 'CHINESE NAME', 'MATERIAL', 'MODEL NO', 'USE FOR', 'MAG/BT/BATT/LOGO', 'HSN CODE', 'UNIT', 'NET WT (KG)', 'TOTAL CTN', 'BILLING QTY', 'TOTAL QTY IN PCS', 'GROSS WT (KG)', 'CBM', ...customLabels, 'REMARKS (SYSTEM + HUMAN / IMPACT)']
      : ['SR.NO', 'MARK', 'DISCRIPTION', 'UNIT', 'NET', 'TOTAL CTN', 'BILLING QTY', 'TOTAL QTY IN PCS', ...customLabels, 'REMARKS (SYSTEM + HUMAN / IMPACT)'];
    plHeaderRow.font = { bold: true, color: { argb: 'FFFFFFFF' } };
    plHeaderRow.eachCell((cell) => {
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF0F172A' } };
    });

    const plColKeys = isImgMode
      ? ['sno', 'mark', 'imageDataUrl', 'description', 'chineseName', 'material', 'modelNo', 'useFor', 'flags', 'hsnCode', 'uqc', 'netWtKg', 'ctn', 'billQty', 'qty', 'grossWtKg', 'cbm', ...customKeys, 'systemRemarks']
      : ['sno', 'mark', 'description', 'uqc', 'netWtKg', 'ctn', 'billQty', 'qty', ...customKeys, 'systemRemarks'];

    let plTotBillQty = 0;
    let plTotPcs = 0;
    const wbImageIdCache = new Map<string, number>();

    // Pre-resolve any remote HTTPS (Cloudinary) product image URLs to data URLs so ExcelJS can embed them!
    const resolvedRemoteImgCache = new Map<string, string>();
    if (isImgMode) {
      const remoteUrls = new Set<string>();
      for (const it of items) {
        const imgs = Array.isArray(it.imageDataUrls) && it.imageDataUrls.length > 0
          ? it.imageDataUrls
          : it.imageDataUrl
            ? [it.imageDataUrl]
            : [];
        for (const u of imgs.slice(0, 3)) {
          if (/^https?:\/\//i.test(String(u || ''))) remoteUrls.add(String(u));
        }
      }
      await Promise.all(
        Array.from(remoteUrls).map(async (remoteUrl) => {
          try {
            const resp = await fetch(remoteUrl);
            if (!resp.ok) return;
            const ct = (resp.headers.get('content-type') || 'image/jpeg').toLowerCase();
            const ext = ct.includes('png') ? 'png' : 'jpeg';
            const buf = Buffer.from(await resp.arrayBuffer());
            resolvedRemoteImgCache.set(remoteUrl, `data:image/${ext};base64,${buf.toString('base64')}`);
          } catch {
            // ignore unreachable remote image
          }
        }),
      );
    }

    items.forEach((it, idx) => {
      const r = wsPl.getRow(15 + idx);
      const { uqc, totalPcs, billQty } = getClearanceBillingMetrics(it);
      plTotBillQty += billQty;
      plTotPcs += totalPcs;
      const prodDisplay = it.bisRNumber && !String(it.description || '').includes(it.bisRNumber)
        ? `${it.description} ${it.bisRNumber}`.trim()
        : it.description;
      const remarkText = buildDefaultCustomsRemark(it);
      const customVals = customCols.map((c) => it.customCols?.[c.key] ?? '');
      const rowImgs =
        Array.isArray(it.imageDataUrls) && it.imageDataUrls.length > 0
          ? it.imageDataUrls.filter(Boolean)
          : it.imageDataUrl
            ? [it.imageDataUrl]
            : [];
      const ctnDisplay =
        it.packageType === 'PLT' && Number(it.ctn || 0) > 0 ? `${it.ctn} PLT` : it.ctn;
      if (isImgMode) {
        const flags = `Mag:${it.magnetic || 'NO'} | BT:${it.bluetooth || 'NO'} | Batt:${it.battery || 'NO'} | Logo:${it.logo || 'NO BRAND'}`;
        r.values = [
          idx + 1,
          it.mark,
          rowImgs.length > 0 ? '' : '[No Image]',
          prodDisplay,
          it.chineseName || '',
          it.material || '',
          it.modelNo || '',
          it.useFor || '',
          flags,
          it.hsnCode || '',
          uqc,
          it.netWtKg,
          ctnDisplay,
          billQty,
          totalPcs,
          it.grossWtKg,
          it.cbm,
          remarkText,
          ...customVals,
        ];
        r.height = 54;
        // Embed up to 3 item-wise product thumbnails side-by-side in the PRODUCT IMAGE cell!
        rowImgs.slice(0, 3).forEach((rawImgUrl, subIdx) => {
          const imgUrl = resolvedRemoteImgCache.get(String(rawImgUrl)) || String(rawImgUrl);
          const m = imgUrl.match(/^data:image\/(png|jpeg|jpg);base64,(.+)$/i);
          if (!m) return;
          try {
            let imgId = wbImageIdCache.get(imgUrl);
            if (imgId === undefined) {
              const imgBuf = Buffer.from(m[2], 'base64');
              imgId = wb.addImage({
                buffer: imgBuf as any,
                extension: m[1].toLowerCase() === 'png' ? 'png' : 'jpeg',
              });
              wbImageIdCache.set(imgUrl, imgId);
            }
            const thumbW = rowImgs.length > 1 ? 42 : 64;
            wsPl.addImage(imgId, {
              tl: { col: 2.05 + subIdx * 0.31, row: 14 + idx + 0.08 },
              ext: { width: thumbW, height: 46 },
            });
          } catch {
            // ignore corrupt image payload
          }
        });
      } else {
        r.values = [
          idx + 1,
          it.mark,
          prodDisplay,
          uqc,
          Number(Number(it.netWtKg || 0).toFixed(2)),
          ctnDisplay,
          billQty,
          totalPcs,
          remarkText,
          ...customVals,
        ];
      }
      applyRowCellStyles(r, plColKeys, it.cellStyles);
    });

    // Merge TOTAL CTN / 1 PLT cells vertically across consecutive items sharing the same outer package (e.g. HAR-PRAN AK 1 PLT, GM 1 PLT, DIP007 1 CTN)
    const ctnColIdx = isImgMode ? 13 : 6;
    let mergeStart = -1;
    let mergeGroup = '';
    for (let i = 0; i <= items.length; i++) {
      const grp = i < items.length ? String(items[i].sharedPackageGroup || '').trim() : '';
      if (grp && grp === mergeGroup) {
        continue;
      }
      if (mergeGroup && mergeStart >= 0 && i - 1 > mergeStart) {
        try {
          const topRow = 15 + mergeStart;
          const botRow = 15 + i - 1;
          const topVal = wsPl.getCell(topRow, ctnColIdx).value;
          wsPl.mergeCells(topRow, ctnColIdx, botRow, ctnColIdx);
          wsPl.getCell(topRow, ctnColIdx).value = topVal;
          wsPl.getCell(topRow, ctnColIdx).alignment = { horizontal: 'center', vertical: 'middle' };
        } catch {
          // non-fatal merge
        }
      }
      mergeStart = grp ? i : -1;
      mergeGroup = grp;
    }
    const plTot = wsPl.getRow(15 + items.length);
    plTot.values = isImgMode
      ? ['', '', '', 'TOTAL', '', '', '', '', '', '', '', Number(totNet.toFixed(2)), totCtns, Number(plTotBillQty.toFixed(2)), plTotPcs, Number(totGw.toFixed(2)), Number(totCbm.toFixed(3)), '', ...customCols.map(() => '')]
      : ['', '', 'TOTAL', '', Number(totNet.toFixed(2)), totCtns, Number(plTotBillQty.toFixed(2)), plTotPcs, '', ...customCols.map(() => '')];
    plTot.font = { bold: true };
    attachStampToSheet(wb, wsPl, input, 17 + items.length);
    wsPl.columns.forEach((c) => { c.width = 15; });
    wsPl.getColumn(1).width = 8;
    wsPl.getColumn(isImgMode ? 4 : 3).width = 38;
    wsPl.getColumn(isImgMode ? 18 : 9).width = 48;

    // 2. COMMERCIAL INVOICE (Aligned to Exact Customs Template + Grouped Summary)
    const wsCi = wb.addWorksheet('COMMERCIAL INVOICE');
    applyHeaderBlock(wsCi, 'COMMERCIAL INVOICE', input, totCtns, totGw);
    const ciHeaderRow = wsCi.getRow(14);
    ciHeaderRow.values = ['S.NO.', 'PRODUCT NAME', 'NET WT', 'UNIT', 'QUANTITY', 'PER UNIT', 'AMOUNT', 'REMARKS (SYSTEM + HUMAN / IMPACT)', ...customLabels];
    ciHeaderRow.font = { bold: true, color: { argb: 'FFFFFFFF' } };
    ciHeaderRow.eachCell((cell) => {
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1E3A8A' } };
    });

    const ciColKeys = ['sno', 'description', 'netWtKg', 'uqc', 'billQty', 'unitPriceUsd', 'totalUsd', 'systemRemarks', ...customKeys];

    // Group Commercial Invoice lines cleanly by Product Name + Unit + Rate + BIS
    const ciGroupedMap = new Map<string, {
      sno: number;
      description: string;
      netWtKg: number;
      uqc: string;
      billQty: number;
      unitPriceUsd: number;
      totalUsd: number;
      remarks: string;
      customCols?: Record<string, string | number>;
      cellStyles?: Record<string, ICellStyleSpec>;
    }>();
    items.forEach((it) => {
      const { uqc, billQty, rate } = getClearanceBillingMetrics(it);
      const prodDisplay = it.bisRNumber && !String(it.description || '').includes(it.bisRNumber)
        ? `${it.description} ${it.bisRNumber}`.trim()
        : String(it.description || 'GENERAL MERCHANDISE').trim();
      const rowRemark = buildDefaultCustomsRemark(it);
      const grpKey = `${prodDisplay.toUpperCase()}||${uqc}||${rate.toFixed(3)}`;
      const prev = ciGroupedMap.get(grpKey);
      if (prev) {
        prev.netWtKg = Number((prev.netWtKg + Number(it.netWtKg || 0)).toFixed(3));
        prev.billQty = Number((prev.billQty + billQty).toFixed(3));
        prev.totalUsd = Number((prev.billQty * prev.unitPriceUsd).toFixed(3));
        if (rowRemark && !prev.remarks.includes(rowRemark)) {
          prev.remarks = `${prev.remarks} | ${rowRemark}`.slice(0, 400);
        }
      } else {
        ciGroupedMap.set(grpKey, {
          sno: ciGroupedMap.size + 1,
          description: prodDisplay,
          netWtKg: Number(Number(it.netWtKg || 0).toFixed(3)),
          uqc,
          billQty: Number(billQty.toFixed(3)),
          unitPriceUsd: rate,
          totalUsd: Number((billQty * rate).toFixed(3)),
          remarks: rowRemark,
          customCols: it.customCols,
          cellStyles: it.cellStyles,
        });
      }
    });

    const ciRows = Array.from(ciGroupedMap.values());
    const ciGrandUsd = ciRows.reduce((s, r) => s + r.totalUsd, 0);
    ciRows.forEach((rowObj, idx) => {
      const r = wsCi.getRow(15 + idx);
      r.values = [
        rowObj.sno,
        rowObj.description,
        rowObj.netWtKg,
        rowObj.uqc,
        rowObj.billQty,
        rowObj.unitPriceUsd,
        rowObj.totalUsd,
        rowObj.remarks,
        ...customCols.map((c) => rowObj.customCols?.[c.key] ?? ''),
      ];
      applyRowCellStyles(r, ciColKeys, rowObj.cellStyles);
    });

    const ciTotRowIdx = 15 + ciRows.length;
    const ciTot = wsCi.getRow(ciTotRowIdx);
    ciTot.values = ['', `${totCtns} CTNS AS PER PACKING LIST`, Number(totNet.toFixed(2)), '', '', '', Number(ciGrandUsd.toFixed(2)), '', ...customCols.map(() => '')];
    ciTot.font = { bold: true };
    const declRow = wsCi.getRow(ciTotRowIdx + 1);
    declRow.values = ['Declaration:', 'We declare that this invoice shows actual price of the goods described and that all particulars are true'];
    declRow.font = { italic: true, size: 9 };
    const exporterNameLine = (input.exporterText || '').split('\n').find((l) => /LIMITED|CO\.|COMPANY|TRADING/i.test(l)) || 'EXPORTER';
    wsCi.getCell(ciTotRowIdx + 2, 4).value = `for and on behalf of ${exporterNameLine.replace(/^EXPORTER\s*:?\s*/i, '').trim()}`;
    wsCi.getCell(ciTotRowIdx + 2, 4).font = { bold: true, size: 9 };
    attachStampToSheet(wb, wsCi, input, ciTotRowIdx + 3);
    wsCi.columns.forEach((c) => { c.width = 16; });
    wsCi.getColumn(1).width = 8;
    wsCi.getColumn(2).width = 40;

    // 3. NAME-WISE, TYPE-WISE & MARKA CBM SUMMARY SHEET
    const wsGrp = wb.addWorksheet(input.formatId === 'MULTI_MARKA_CUSTOMS_SPLIT' ? 'MARKA_TYPE_CBM_SPLIT' : 'NAME_TYPE_CBM_SUMMARY');
    wsGrp.getRow(1).values = ['GROUPING BASIS', 'NAME / TYPE / MARKA', 'LINE ITEMS', 'TOTAL CTN', 'TOTAL CBM', 'GROSS WT (KG)', 'NET WT (KG)', 'INVOICE USD'];
    wsGrp.getRow(1).font = { bold: true, color: { argb: 'FFFFFFFF' } };
    wsGrp.getRow(1).eachCell((cell) => {
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF312E81' } };
    });
    const addSummaryGroup = (basisLabel: string, keyFn: (it: IClearanceLineItem) => string) => {
      const bucket = new Map<string, IClearanceLineItem[]>();
      for (const it of items) {
        const k = keyFn(it);
        if (!bucket.has(k)) bucket.set(k, []);
        bucket.get(k)!.push(it);
      }
      return { basisLabel, bucket };
    };
    const groups = [
      addSummaryGroup('CARGO TYPE', (it) => String(it.cargoType || 'NORMAL').toUpperCase()),
      addSummaryGroup('ITEM NAME', (it) => String(it.description || 'GENERAL MERCHANDISE').toUpperCase()),
      addSummaryGroup('MARKA / PARTY', (it) => String(it.mark || 'UNMARKED').toUpperCase()),
    ];
    let gr = 2;
    for (const grp of groups) {
      for (const [k, list] of grp.bucket.entries()) {
        const mCtn = list.reduce((s, x) => s + Number(x.ctn || 0), 0);
        const mCbm = list.reduce((s, x) => s + Number(x.cbm || 0), 0);
        const mGw = list.reduce((s, x) => s + Number(x.grossWtKg || 0), 0);
        const mNw = list.reduce((s, x) => s + Number(x.netWtKg || 0), 0);
        const mUsd = list.reduce((s, x) => s + (x.uqc === 'KGS' ? Number(x.netWtKg || 0) : Number(x.qty || 0)) * Number(x.unitPriceUsd || 0), 0);
        wsGrp.getRow(gr++).values = [grp.basisLabel, k, list.length, mCtn, Number(mCbm.toFixed(3)), Number(mGw.toFixed(2)), Number(mNw.toFixed(2)), Number(mUsd.toFixed(2))];
      }
    }
    wsGrp.columns.forEach((c) => { c.width = 18; });
    wsGrp.getColumn(2).width = 34;
  }

  if (input.includeReceiptMappingSheet !== false) {
    const wsAudit = wb.addWorksheet('RECEIPT_MARKA_STOCK_AUDIT');
    wsAudit.getRow(1).values = [
      'RECEIPT NO',
      'MARKA',
      'SOURCE PL SHEET',
      'LINKED ITEMS',
      'WH / LOADED CTN',
      'PARTY PL CTN',
      'DIFF CTN',
      'WH / LOADED WT (KG)',
      'PARTY PL WT (KG)',
      'DIFF WT (KG)',
      'WH / LOADED CBM',
      'PARTY PL CBM',
      'DIFF CBM',
      'AUDIT STATUS',
      'LINKED ITEMS & CBM CALCULATION BREAKDOWN',
    ];
    wsAudit.getRow(1).font = { bold: true, color: { argb: 'FFFFFFFF' } };
    wsAudit.getRow(1).eachCell((cell) => {
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1E293B' } };
    });

    const auditGroups = new Map<string, IClearanceLineItem[]>();
    for (const it of items) {
      const gKey =
        it.plGroupKey ||
        `${String(it.receipt || '').split(',')[0].trim()}::${String(it.mark || '').trim()}::${String(it.sourceSheetName || '')}`;
      if (!auditGroups.has(gKey)) auditGroups.set(gKey, []);
      auditGroups.get(gKey)!.push(it);
    }

    let ar = 2;
    for (const grpItems of auditGroups.values()) {
      const f = grpItems[0];
      const loadedCtn = f.loadingListCtn ?? grpItems.reduce((s, x) => s + Number(x.ctn || 0), 0);
      const loadedWt = f.loadingListWtKg ?? grpItems.reduce((s, x) => s + Number(x.grossWtKg || 0), 0);
      const loadedCbm = f.loadingListCbm ?? grpItems.reduce((s, x) => s + Number(x.cbm || 0), 0);
      const plCtn = f.partyPlCtn ?? (f.loadingListCtn !== undefined ? loadedCtn + Number(f.plVsLoadingCtnDiff || 0) : loadedCtn);
      const plWt = f.partyPlWtKg ?? (f.loadingListWtKg !== undefined ? loadedWt + Number(f.plVsLoadingWtDiff || 0) : loadedWt);
      const plCbm = f.partyPlCbm ?? (f.loadingListCbm !== undefined ? loadedCbm + Number(f.plVsLoadingCbmDiff || 0) : loadedCbm);
      const diffCtn = Math.round(plCtn - loadedCtn);
      const diffWt = Number((plWt - loadedWt).toFixed(2));
      const diffCbm = Number((plCbm - loadedCbm).toFixed(3));
      const isMismatch = Boolean(f.hasPlVsLoadingMismatch || Math.abs(diffCtn) > 0 || Math.abs(diffCbm) > 0.12 || Math.abs(diffWt) > 6);
      const breakdown = grpItems
        .map(
          (x, i) =>
            `${i + 1}) ${x.description}: ${x.ctn} ${x.packageType || 'CTN'}, ${x.qty} ${x.uqc}, ${Number(x.grossWtKg || 0).toFixed(1)}kg, ${Number(x.cbm || 0).toFixed(3)}m³${x.cbmCalcFormula ? ` [${x.cbmCalcFormula}]` : ''}`
        )
        .join(' | ');
      const row = wsAudit.getRow(ar++);
      row.values = [
        f.receipt || '-',
        f.mark || '-',
        f.sourceSheetName || '-',
        grpItems.length,
        loadedCtn,
        plCtn,
        diffCtn,
        Number(loadedWt.toFixed(2)),
        Number(plWt.toFixed(2)),
        diffWt,
        Number(loadedCbm.toFixed(3)),
        Number(plCbm.toFixed(3)),
        diffCbm,
        isMismatch ? 'MISMATCH ⚠' : 'MATCH ✓',
        breakdown,
      ];
      row.eachCell((cell) => {
        cell.fill = {
          type: 'pattern',
          pattern: 'solid',
          fgColor: { argb: isMismatch ? 'FFFEE2E2' : 'FFDCFCE7' },
        };
      });
    }
    wsAudit.columns.forEach((c) => {
      c.width = 16;
    });
    wsAudit.getColumn(3).width = 22;
    wsAudit.getColumn(15).width = 68;

    const wsMap = wb.addWorksheet('RECEIPT_ORIGINAL_MAPPING');
    wsMap.getRow(1).values = [
      'S.NO',
      'RECEIPT NO',
      'MARKA',
      'SOURCE SHEET',
      'ORIGINAL RECEIPT NAME (LOCKED)',
      'CUSTOMS DECLARED NAME (PL / CI)',
      'HSN CODE',
      'UQC',
      'CTN',
      'QTY (TOTAL PCS)',
      'NET WT (KG)',
      'GROSS WT (KG)',
      'CBM',
      'CBM CALCULATION (L×W×H)',
      'RATE ($ USD)',
    ];
    wsMap.getRow(1).font = { bold: true, color: { argb: 'FFFFFFFF' } };
    wsMap.getRow(1).eachCell((cell) => {
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF0F766E' } };
    });
    rawItems.forEach((it, idx) => {
      wsMap.getRow(2 + idx).values = [
        idx + 1,
        it.receipt || '',
        it.mark,
        it.sourceSheetName || '',
        it.originalDescription || it.description,
        it.description,
        it.hsnCode || '',
        it.uqc,
        it.ctn,
        it.qty,
        it.netWtKg,
        it.grossWtKg,
        it.cbm,
        it.cbmCalcFormula || '',
        it.unitPriceUsd,
      ];
    });
    wsMap.columns.forEach((c) => {
      c.width = 16;
    });
    wsMap.getColumn(5).width = 32;
    wsMap.getColumn(6).width = 34;
    wsMap.getColumn(14).width = 36;
  }

  const arr = await wb.xlsx.writeBuffer();
  return Buffer.from(arr);
}
