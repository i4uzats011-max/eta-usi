import zlib from 'zlib';
import axios from 'axios';
import * as XLSX from 'xlsx';
import { parse as parseCsv } from 'csv-parse/sync';
import {
  lookupCustomsRenameSuggestion,
  lookupPackingExpansionAndImage,
  resolveRowCostTag,
} from '@/lib/costTagLookup';
import { executeDualAiCompletion } from '@/lib/dualAiService';

export interface ParsedClearanceItem {
  sno: number;
  receipt: string;
  mark: string;
  originalDescription: string;
  description: string;
  chineseName?: string;
  material?: string;
  modelNo?: string;
  useFor?: string;
  cargoType?: string;
  magnetic?: string;
  bluetooth?: string;
  battery?: string;
  logo?: string;
  hsnCode: string;
  uqc: string;
  ctn: number;
  qtyPerCtn?: number;
  qty: number;
  netWtKg: number;
  grossWtKg: number;
  cbm: number;
  unitPriceUsd: number;
  bisRNumber: string;
  imageDataUrl?: string;
  suggestedCustomsName?: string;
  suggestedSplitParts?: string[];
  suggestedSubItems?: any[];
  sourceTag?: string;
}

/**
 * Pure-Node PKZIP Central Directory Extractor (`zlib.inflateRawSync`):
 * Reads `.xlsx` / `.xlsm` buffers in memory on Windows & Vercel Serverless with zero extra packages.
 */
function extractZipEntries(zipBuf: Buffer): Map<string, Buffer> {
  const entries = new Map<string, Buffer>();
  try {
    let eocdOff = -1;
    const minOff = Math.max(0, zipBuf.length - 65557);
    for (let i = zipBuf.length - 22; i >= minOff; i--) {
      if (zipBuf.readUInt32LE(i) === 0x06054b50) {
        eocdOff = i;
        break;
      }
    }
    if (eocdOff < 0) return entries;

    const cdSize = zipBuf.readUInt32LE(eocdOff + 12);
    const cdOffset = zipBuf.readUInt32LE(eocdOff + 16);
    const cdEnd = Math.min(zipBuf.length, cdOffset + cdSize);

    let ptr = cdOffset;
    while (ptr + 46 <= cdEnd) {
      if (zipBuf.readUInt32LE(ptr) !== 0x02014b50) break;
      const compMethod = zipBuf.readUInt16LE(ptr + 10);
      const compSize = zipBuf.readUInt32LE(ptr + 20);
      const nameLen = zipBuf.readUInt16LE(ptr + 28);
      const extraLen = zipBuf.readUInt16LE(ptr + 30);
      const commentLen = zipBuf.readUInt16LE(ptr + 32);
      const localHdrOff = zipBuf.readUInt32LE(ptr + 42);
      const name = zipBuf.slice(ptr + 46, ptr + 46 + nameLen).toString('utf8');
      ptr += 46 + nameLen + extraLen + commentLen;

      if (localHdrOff + 30 > zipBuf.length || zipBuf.readUInt32LE(localHdrOff) !== 0x04034b50) continue;
      const lNameLen = zipBuf.readUInt16LE(localHdrOff + 26);
      const lExtraLen = zipBuf.readUInt16LE(localHdrOff + 28);
      const dataStart = localHdrOff + 30 + lNameLen + lExtraLen;
      const dataEnd = Math.min(zipBuf.length, dataStart + compSize);
      const rawSlice = zipBuf.slice(dataStart, dataEnd);

      try {
        if (compMethod === 0) {
          entries.set(name, rawSlice);
        } else if (compMethod === 8) {
          entries.set(name, zlib.inflateRawSync(rawSlice));
        }
      } catch {
        // skip corrupted zip entry
      }
    }
  } catch {
    // non-fatal
  }
  return entries;
}

function toImageDataUrl(mediaName: string, buf: Buffer): string {
  const low = mediaName.toLowerCase();
  const mime = low.endsWith('.png') ? 'image/png' : low.endsWith('.webp') ? 'image/webp' : 'image/jpeg';
  return `data:${mime};base64,${buf.toString('base64')}`;
}

/**
 * Extracts BOTH WPS `=DISPIMG("ID_...")` cell images AND standard Excel floating drawings
 * (`xl/drawings/drawing*.xml` row anchors) directly from an uploaded `.xlsx` / `.xlsm` buffer.
 */
function extractEmbeddedExcelImages(zipEntries: Map<string, Buffer>) {
  const dispimgById: Record<string, string> = {};
  const rowImagesBySheetTarget: Record<string, Record<number, string>> = {};
  const fallbackPool: string[] = [];

  // 1. WPS cellimages.xml (DISPIMG("ID_..."))
  const ciXml = zipEntries.get('xl/cellimages.xml')?.toString('utf8');
  const ciRels = zipEntries.get('xl/_rels/cellimages.xml.rels')?.toString('utf8');
  if (ciXml && ciRels) {
    const ridToMedia: Record<string, string> = {};
    const relRe = /Id="([^"]+)"[^>]*Target="([^"]+)"/g;
    let rm: RegExpExecArray | null;
    while ((rm = relRe.exec(ciRels))) {
      const tgt = rm[2].replace(/^\/+/, '');
      ridToMedia[rm[1]] = tgt.startsWith('xl/') ? tgt : `xl/${tgt}`;
    }
    const blockRe = /<etc:cellImage>[\s\S]*?<\/etc:cellImage>/g;
    let bm: RegExpExecArray | null;
    while ((bm = blockRe.exec(ciXml))) {
      const blk = bm[0];
      const idM = blk.match(/name="(ID_[^"]+)"/);
      const embM = blk.match(/r:embed="([^"]+)"/);
      if (idM && embM && ridToMedia[embM[1]]) {
        const mBuf = zipEntries.get(ridToMedia[embM[1]]);
        if (mBuf && mBuf.length > 256) {
          const url = toImageDataUrl(ridToMedia[embM[1]], mBuf);
          dispimgById[idM[1]] = url;
          if (fallbackPool.length < 150) fallbackPool.push(url);
        }
      }
    }
  }

  // 2. Standard Excel floating drawings (xl/drawings/drawingN.xml + _rels)
  for (const [entryName, entryBuf] of zipEntries.entries()) {
    if (!/^xl\/drawings\/drawing\d+\.xml$/i.test(entryName)) continue;
    const base = entryName.split('/').pop()!;
    const relPath = `xl/drawings/_rels/${base}.rels`;
    const relXml = zipEntries.get(relPath)?.toString('utf8') || '';
    const ridToMedia: Record<string, string> = {};
    const relRe = /Id="([^"]+)"[^>]*Target="([^"]+)"/g;
    let rm: RegExpExecArray | null;
    while ((rm = relRe.exec(relXml))) {
      const tgt = rm[2].replace(/^\.\.\//, 'xl/').replace(/^\/+/, '');
      ridToMedia[rm[1]] = tgt.startsWith('xl/') ? tgt : `xl/${tgt}`;
    }

    const dXml = entryBuf.toString('utf8');
    const ancMap: Record<number, string> = {};
    const ancRe = /<xdr:(?:twoCellAnchor|oneCellAnchor)[\s\S]*?<\/xdr:(?:twoCellAnchor|oneCellAnchor)>/g;
    let am: RegExpExecArray | null;
    while ((am = ancRe.exec(dXml))) {
      const blk = am[0];
      const rowM = blk.match(/<xdr:from>[\s\S]*?<xdr:row>(\d+)<\/xdr:row>/);
      const embM = blk.match(/r:embed="([^"]+)"/);
      if (rowM && embM && ridToMedia[embM[1]]) {
        const mediaPath = ridToMedia[embM[1]];
        const mBuf = zipEntries.get(mediaPath);
        if (mBuf && mBuf.length > 256) {
          const url = toImageDataUrl(mediaPath, mBuf);
          const row1Based = parseInt(rowM[1], 10) + 1;
          if (!ancMap[row1Based]) ancMap[row1Based] = url;
          if (fallbackPool.length < 150) fallbackPool.push(url);
        }
      }
    }
    rowImagesBySheetTarget[entryName] = ancMap;
  }

  // Map sheet xml target -> drawing target via xl/worksheets/_rels/sheetN.xml.rels
  const sheetToRowImgs: Record<number, Record<number, string>> = {};
  for (const [entryName, relBuf] of zipEntries.entries()) {
    const sm = entryName.match(/^xl\/worksheets\/_rels\/sheet(\d+)\.xml\.rels$/i);
    if (!sm) continue;
    const sheetIdx = parseInt(sm[1], 10) - 1;
    const relXml = relBuf.toString('utf8');
    const drM = relXml.match(/Target="([^"]*drawings\/drawing\d+\.xml)"/i);
    if (drM) {
      const drNorm = drM[1].replace(/^\.\.\//, 'xl/').replace(/^\/+/, '');
      const fullDr = drNorm.startsWith('xl/') ? drNorm : `xl/${drNorm}`;
      if (rowImagesBySheetTarget[fullDr]) {
        sheetToRowImgs[sheetIdx] = rowImagesBySheetTarget[fullDr];
      }
    }
  }

  return { dispimgById, sheetToRowImgs, rowImagesBySheetTarget, fallbackPool };
}

function numVal(v: any, fallback = 0): number {
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  const s = String(v ?? '').replace(/,/g, '').trim();
  const m = s.match(/-?\d+(?:\.\d+)?/);
  return m ? parseFloat(m[0]) : fallback;
}

function normalizeTradeUnit(raw: any): string {
  const u = String(raw ?? '').replace(/\s+/g, ' ').trim().toUpperCase();
  if (!u || u.includes('UNIT') || u.includes('(PCS/') || u.includes('单位')) return 'PCS';
  if (/打|DOZ/.test(u)) return 'DOZ';
  if (/KG|公斤|千克|G\.W|WEIGHT/.test(u)) return 'KGS';
  // Standard Indian Customs UQC: PCS | KGS | DOZ (map Chinese 套/SET, 对/PAIR, 个/只/支/条 -> PCS unless DOZ/KGS)
  if (/套|SET|对|双|PAIR|个|只|支|条|根|把|片|张|PCS|PC|PIECE/.test(u)) return 'PCS';
  return u === 'KGS' || u === 'DOZ' ? u : 'PCS';
}

const HEADER_JUNK_SET = new Set([
  'DESCRIPTION', 'ENGLISH', 'CHINESE', 'MATERIAL', 'MODEL NO.', 'MODEL NO', 'MODEL',
  'USE FOR', 'MAGNETIC', 'BLUETOOTH', 'BATTERY', 'LOGO', 'MARK+CTN NO.', 'S,NO.',
  'S.NO.', 'S.NO', 'PICTURE', 'SUPPLIER', 'TEL.', 'S/O NUMBER', 'UNIT', 'UNIT (PCS/PAIR/SET)',
  'PRICE', 'AMOUNT', 'CTN', 'QTY/CTN', 'QTY', 'CBM/CTN', 'K.G/CTN', 'L', 'W', 'H', 'LHW',
  'TW', 'T.CBM', 'G.W', 'N.W', 'SHIPPING MARK', 'QUANTITY', 'CTNS', 'PCS/CTN',
  '品名描述', '序号', '总计', '合计', '小计',
]);

function isHeaderJunkVal(val: any): boolean {
  const u = String(val ?? '').replace(/\s+/g, ' ').trim().toUpperCase();
  return !u || HEADER_JUNK_SET.has(u) || u.startsWith('UNIT (PCS') || u.includes('CTN NO.');
}

function normalizeMarkaKey(val: any): string {
  return String(val ?? '')
    .replace(/\u3000/g, ' ')
    .replace(/[０-９]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0xfee0))
    .replace(/[\s_\-\/]+[\d]+\s*$/, '')
    .replace(/[\s_\-\/]+/g, ' ')
    .trim()
    .toUpperCase();
}

interface ParsedSheetExtraction {
  isMasterSheet: boolean;
  sheetName: string;
  markaKey: string;
  headerRowIdx: number;
  columnMap: Record<string, number>;
  masterRows: Array<{
    warehouse: string;
    receipt: string;
    mark: string;
    markaKey: string;
    commodity: string;
    english: string;
    material: string;
    cargoType: string;
    ctn: number;
    grossWtKg: number;
    cbm: number;
  }>;
  detailRows: Partial<ParsedClearanceItem>[];
}

type ClearanceColumnMapping = {
  headerRowIndex: number;
  columns: Record<string, number>;
  confidence: number;
};

interface ClearanceSheetDiagnostic {
  fileName: string;
  sheetName: string;
  status: 'master' | 'heuristic' | 'ai_mapped' | 'needs_review';
  itemCount: number;
  missingFields: string[];
  confidence?: number;
  warning?: string;
}

function parseRowsMatrixToRawItems(
  rows: any[][],
  sheetFormulaRowFn?: (r: number, c: number) => string,
  rowImgLookup?: Record<number, string>,
  dispimgById?: Record<string, string>,
  sourceLabel = 'excel',
  sheetName = '',
  inferredMapping?: ClearanceColumnMapping
): ParsedSheetExtraction {
  const emptyRes: ParsedSheetExtraction = {
    isMasterSheet: false,
    sheetName,
    markaKey: normalizeMarkaKey(sheetName),
    headerRowIdx: -1,
    columnMap: {},
    masterRows: [],
    detailRows: [],
  };
  if (!rows.length) return emptyRes;

  let hdrRowIdx = -1;
  let hdrEndRowIdx = -1;
  let isMaster = false;
  let perCtnWeightCol = -1;
  let perCtnCbmCol = -1;
  let priceColInRmb = false;
  const colMap: Record<string, number> = {};

  if (inferredMapping) {
    hdrRowIdx = inferredMapping.headerRowIndex;
    hdrEndRowIdx = inferredMapping.headerRowIndex;
    Object.assign(colMap, inferredMapping.columns);
  } else for (let r = 0; r < Math.min(24, rows.length); r++) {
    const cells = (rows[r] || []).map((v) => String(v ?? '').replace(/\s+/g, ' ').trim().toUpperCase());
    const joined = cells.join(' | ');

    const looksMaster =
      /(STOCKSTATUS|WAREHOUSE|入仓单|仓库)/.test(joined) &&
      /(RECEIPT|收货单|数量|COMMODITY|品名)/.test(joined) &&
      !/(QTY\/CTN|PCS\/CTN|装箱数|每箱数量)/.test(joined);

    if (looksMaster) {
      isMaster = true;
      hdrRowIdx = r;
      hdrEndRowIdx = r;
      for (let c = 0; c < cells.length; c++) {
        const hv = cells[c];
        if (!hv) continue;
        if (/^(WAREHOUSE|WAREHOUSE ENTRY|入仓单|仓库)$/.test(hv)) colMap.warehouse = colMap.warehouse ?? c;
        else if (/^(RECEIPT|收货单)$/.test(hv)) colMap.receipt = colMap.receipt ?? c;
        else if (/^(QUANTITY|数量|CTN|CTNS)$/.test(hv)) colMap.ctn = colMap.ctn ?? c;
        else if (/^(WEIGHT|重量|GROSS WEIGHT)$/.test(hv)) colMap.grossWtKg = colMap.grossWtKg ?? c;
        else if (/VOLUME|体积|CBM/.test(hv)) colMap.cbm = colMap.cbm ?? c;
        else if (/^(COMMODITY|品名)$/.test(hv)) colMap.chineseName = colMap.chineseName ?? c;
        else if (/^(PLATE|MATERIAL|车牌号)$/.test(hv)) colMap.material = colMap.material ?? c;
        else if (/^(MARK|唛头)$/.test(hv)) colMap.mark = colMap.mark ?? c;
        else if (/^(TYPE|类型)$/.test(hv)) colMap.cargoType = colMap.cargoType ?? c;
        else if (/^(出仓数量|ENGLISH|ITEM NAME)$/.test(hv)) colMap.english = colMap.english ?? c;
        else if (/^(PHONE)$/.test(hv)) colMap.phoneAlt = colMap.phoneAlt ?? c;
      }
      break;
    }

    const hasDesc =
      /(英文品名|DESCRIPTION|中文品名|品名|产品名称|产品型号|款号|ITEM|COMMODITY|GOODS|OE 型号)/.test(joined) ||
      (/\bMODEL\b/.test(joined) && /(QTY|CTN|CTNS|QUANTITY|PCS\/CTN)/.test(joined));
    const hasQty = /(CTN|CARTON|CBM|QTY|QUANTITY|件数|箱数|数量|发货数量|WEIGHT|KG|G\.W|WT\.|TW|BAG)/.test(joined);
    if (!hasDesc || !hasQty) continue;

    hdrRowIdx = r;
    const prevCells = r > 0 ? (rows[r - 1] || []).map((v) => String(v ?? '').replace(/\s+/g, ' ').trim().toUpperCase()) : [];
    const nextCells = r + 1 < rows.length ? (rows[r + 1] || []).map((v) => String(v ?? '').replace(/\s+/g, ' ').trim().toUpperCase()) : [];
    const nextJoined = nextCells.join(' | ');
    const hasNextSubHdr =
      /(DESCRIPTION|MODEL NO|QTY\/CTN|S,NO\.|UNIT|CTN|T\.CBM|K\.G\/CTN|PCS\/CTN|序号|品名|描述|数量|净重|毛重|体积)/.test(nextJoined) &&
      !/^\d+[\.\)]*$/.test(nextCells[0] || '');
    hdrEndRowIdx = hasNextSubHdr ? r + 1 : r;

    const colCount = Math.max(cells.length, prevCells.length, hasNextSubHdr ? nextCells.length : 0);
    for (let c = 0; c < colCount; c++) {
      const hv = [cells[c], hasNextSubHdr ? nextCells[c] : '', prevCells[c]].filter(Boolean).join(' ').trim();
      if (!hv) continue;
      if (/英文品名|DESCRIPTION|产品名称|品名规格|款号名称|GOODS/.test(hv)) {
        if (colMap.description === undefined) colMap.description = c;
        else if (/中文品名/.test(hv) && colMap.chineseName === undefined) colMap.chineseName = c;
      } else if (/中文品名|品名/.test(hv)) {
        if (colMap.description === undefined) colMap.description = c;
        else if (colMap.chineseName === undefined) colMap.chineseName = c;
      } else if (/入仓号|入仓单|RECEIPT|S\/O NUMBER/.test(hv)) {
        colMap.receipt = colMap.receipt ?? c;
      } else if (/MATERIAL|材料|材质|SPECIFICATION/.test(hv)) {
        colMap.material = colMap.material ?? c;
      } else if (/MODEL|产品型号|OE 型号|型号/.test(hv)) {
        colMap.modelNo = colMap.modelNo ?? c;
      } else if (/USE FOR|用途/.test(hv)) {
        colMap.useFor = colMap.useFor ?? c;
      } else if (/MAGNET|带磁/.test(hv)) {
        colMap.magnetic = colMap.magnetic ?? c;
      } else if (/BLUETOOTH|蓝牙/.test(hv)) {
        colMap.bluetooth = colMap.bluetooth ?? c;
      } else if (/BATTERY|带电/.test(hv)) {
        colMap.battery = colMap.battery ?? c;
      } else if (/LOGO|商标/.test(hv)) {
        colMap.logo = colMap.logo ?? c;
      } else if (/MARK|唛头|箱号/.test(hv) && !/箱数/.test(hv)) {
        colMap.mark = colMap.mark ?? c;
      } else if (/QTY\/CTN|装箱数|QTY\/BOX|PCS\/CTN|每箱数量/.test(hv) || (/每箱/.test(hv) && /数量|个/.test(hv))) {
        colMap.qtyPerCtn = colMap.qtyPerCtn ?? c;
      } else if (
        /(^CTN$|^CTNS$|^PKS$|PACKAGES?|CARTON|TOTAL CTN|TOTAL BOX|PACKING CTN|件数|箱数|总包装件数|^BAG$)/.test(hv) &&
        !/QTY\/CTN|PCS\/CTN|CBM\/CTN|K\.G\/CTN|KG\/CTN|CARTON\s*SIZE/.test(hv)
      ) {
        if (/TOTAL\s*CTN|TOTAL\s*BOX|总箱数|总包装件数/.test(hv)) {
          colMap.ctn = c;
        } else {
          colMap.ctn = colMap.ctn ?? c;
        }
      } else if (
        /总数量|总支数|发货数量|ORDER QTY|TOTAL QTY|TOTAL PCS|QUANTITY|^QTY[.\s]*(?:(?:\(|（)\s*(?:PCS|PC)\s*(?:\)|）))?|^PCS$/.test(hv)
      ) {
        if (colMap.qtyPerCtn !== c && colMap.ctn !== c) colMap.qty = colMap.qty ?? c;
      } else if (/UNIT|单位|UQC/.test(hv)) {
        colMap.uqc = colMap.uqc ?? c;
      } else if (/PRICE|单价|RATE/.test(hv)) {
        colMap.unitPriceUsd = colMap.unitPriceUsd ?? c;
        if (/单价|RMB|元/.test(hv) && !/USD|\$/.test(hv)) priceColInRmb = true;
      } else if (/AMOUNT|金额|LINE\s*TOTAL|^TOTAL$/.test(hv)) {
        colMap.amount = colMap.amount ?? c;
      } else if (/T\.CBM|总体积|TOTAL CBM/.test(hv)) {
        colMap.cbm = c;
      } else if (/CBM\/CTN|体积\/件/.test(hv)) {
        perCtnCbmCol = c;
        colMap.cbm = colMap.cbm ?? c;
      } else if (/CBM|体积|VOLUME|立方/.test(hv)) {
        colMap.cbm = colMap.cbm ?? c;
      } else if (/总净重|NET\s*WT|N\.?\s*W|净重/.test(hv)) {
        colMap.netWtKg = c;
      } else if (/总毛重|TOTAL GW|GROSS\s*WT|T\.GW|^TW$|^GW$|^G\.W$|毛重/.test(hv)) {
        colMap.grossWtKg = c;
      } else if (/每箱毛重|K\.G\/CTN|KG\/CTN|重量\/件/.test(hv)) {
        perCtnWeightCol = c;
        colMap.grossWtKg = colMap.grossWtKg ?? c;
      } else if (/K\.G|G\.W|KG|WEIGHT|重量|WT\.|毛重/.test(hv) && !/净重|N\.W|NET\s*WT/.test(hv)) {
        colMap.grossWtKg = colMap.grossWtKg ?? c;
      } else if (/HSN|HS CODE/.test(hv)) {
        colMap.hsnCode = colMap.hsnCode ?? c;
      } else if (/BIS/.test(hv)) {
        colMap.bisRNumber = colMap.bisRNumber ?? c;
      }
    }
    break;
  }

  if (hdrRowIdx < 0) return emptyRes;
  emptyRes.headerRowIdx = hdrRowIdx;
  emptyRes.columnMap = { ...colMap };

  if (isMaster) {
    emptyRes.isMasterSheet = true;
    for (let r = hdrEndRowIdx + 1; r < rows.length; r++) {
      const row = rows[r] || [];
      const rec = colMap.receipt !== undefined ? String(row[colMap.receipt] ?? '').trim() : '';
      const cmd = colMap.chineseName !== undefined ? String(row[colMap.chineseName] ?? '').trim() : '';
      const mark = colMap.mark !== undefined ? String(row[colMap.mark] ?? '').trim() : '';
      const ctn = numVal(colMap.ctn !== undefined ? row[colMap.ctn] : 0, 0);
      const gw = numVal(colMap.grossWtKg !== undefined ? row[colMap.grossWtKg] : 0, 0);
      const cbm = numVal(colMap.cbm !== undefined ? row[colMap.cbm] : 0, 0);
      if (!rec && !cmd && !mark) continue;
      if (/TOTAL|GRAND TOTAL|小计|合计|总计/i.test(cmd)) continue;

      let eng = colMap.english !== undefined ? String(row[colMap.english] ?? '').trim() : '';
      if (!eng && colMap.phoneAlt !== undefined) {
        const pv = String(row[colMap.phoneAlt] ?? '').trim();
        if (/[A-Za-z]{3,}/.test(pv)) eng = pv;
      }
      if (!eng) {
        for (let cc = 14; cc < Math.min(24, row.length); cc++) {
          const cv = String(row[cc] ?? '').trim();
          if (/[A-Za-z]{3,}/.test(cv) && !/^(normal|copy|battery|custom|HS\d+)$/i.test(cv)) {
            eng = cv;
            break;
          }
        }
      }
      if (!ctn && !gw && !cbm) continue;
      emptyRes.masterRows.push({
        warehouse: colMap.warehouse !== undefined ? String(row[colMap.warehouse] ?? '').trim().toUpperCase() : '',
        receipt: rec,
        mark,
        markaKey: normalizeMarkaKey(mark),
        commodity: cmd,
        english: eng || cmd,
        material: colMap.material !== undefined ? String(row[colMap.material] ?? '').trim() : '',
        cargoType: colMap.cargoType !== undefined ? String(row[colMap.cargoType] ?? 'normal').trim().toLowerCase() : 'normal',
        ctn: Math.max(0, Math.round(ctn)),
        grossWtKg: Math.round(gw * 100) / 100,
        cbm: Math.round(cbm * 1000) / 1000,
      });
    }
    return emptyRes;
  }

  let lastDescription = '';
  for (let r = hdrEndRowIdx + 1; r < rows.length; r++) {
    const row = rows[r] || [];
    if (row.some((cell) => /^(?:GRAND\s+)?TOTALS?|SUBTOTAL|合计|总计|小计$/i.test(String(cell ?? '').trim()))) {
      continue;
    }
    let desc = colMap.description !== undefined ? String(row[colMap.description] ?? '').trim() : '';
    let cn = colMap.chineseName !== undefined ? String(row[colMap.chineseName] ?? '').trim() : '';
    let mod = colMap.modelNo !== undefined ? String(row[colMap.modelNo] ?? '').trim() : '';
    if (isHeaderJunkVal(desc)) desc = '';
    if (isHeaderJunkVal(cn)) cn = '';
    if (isHeaderJunkVal(mod)) mod = '';
    if (!desc && mod) desc = mod;
    if (!desc && !cn && colMap.description === undefined) {
      for (let fb = 1; fb <= 5; fb++) {
        const s = String(row[fb] ?? '').trim();
        if (/[A-Za-z\u4e00-\u9fff]{2,}/.test(s) && !/DISPIMG/i.test(s) && !isHeaderJunkVal(s)) {
          desc = s;
          break;
        }
      }
    }
    if (!desc && !cn) desc = lastDescription;
    const rawDesc = desc || cn;
    if (!rawDesc || /TOTAL|GRAND TOTAL|小计|合计|总计/i.test(rawDesc) || /TOTAL/i.test(String(row[0] ?? ''))) continue;

    // Resolve embedded Excel image on this exact row (1-based r + 1)
    let rowImg = rowImgLookup?.[r + 1] || '';
    if (!rowImg && dispimgById && sheetFormulaRowFn) {
      for (let c = 0; c < Math.min(12, row.length + 2); c++) {
        const f = sheetFormulaRowFn(r, c);
        const dm = f.match(/ID_[A-Za-z0-9_]+/);
        if (dm && dispimgById[dm[0]]) {
          rowImg = dispimgById[dm[0]];
          break;
        }
      }
    }

    const ctn = Math.max(0, Math.round(numVal(colMap.ctn !== undefined ? row[colMap.ctn] : 0, 0)));
    let qtyPerCtn = numVal(colMap.qtyPerCtn !== undefined ? row[colMap.qtyPerCtn] : 0, 0);
    let qty = numVal(colMap.qty !== undefined ? row[colMap.qty] : 0, 0);
    if (qty <= 0) {
      qty = qtyPerCtn > 0 && ctn > 0 ? Math.round(qtyPerCtn * ctn) : ctn;
    }
    if (qtyPerCtn <= 0 && ctn > 0) {
      qtyPerCtn = Math.round((qty / ctn) * 10) / 10;
    }

    let gw = numVal(colMap.grossWtKg !== undefined ? row[colMap.grossWtKg] : 0, 0);
    if (perCtnWeightCol >= 0 && colMap.grossWtKg === perCtnWeightCol && ctn > 1 && gw > 0 && gw < 80) {
      gw = Math.round(gw * ctn * 100) / 100;
    }
    const nwExplicit = numVal(colMap.netWtKg !== undefined ? row[colMap.netWtKg] : 0, 0);
    const nw = nwExplicit > 0 ? Math.round(nwExplicit * 100) / 100 : 0;

    let cbm = numVal(colMap.cbm !== undefined ? row[colMap.cbm] : 0, 0);
    if (perCtnCbmCol >= 0 && colMap.cbm === perCtnCbmCol && ctn > 1 && cbm > 0 && cbm < 0.35) {
      cbm = Math.round(cbm * ctn * 1000) / 1000;
    }

    let unitPriceUsd = numVal(colMap.unitPriceUsd !== undefined ? row[colMap.unitPriceUsd] : 0, 0);
    if (unitPriceUsd <= 0 && colMap.amount !== undefined && qty > 0) {
      const amount = numVal(row[colMap.amount], 0);
      if (amount > 0) unitPriceUsd = Number((amount / qty).toFixed(4));
    }
    if (priceColInRmb && unitPriceUsd > 12) {
      // Supplier quoted Chinese domestic RMB price -> convert cleanly to Customs USD reference
      unitPriceUsd = Number((unitPriceUsd / 7.25).toFixed(2));
    }
    if (ctn <= 0 && qty <= 0 && gw <= 0 && cbm <= 0 && unitPriceUsd <= 0) continue;

    const mat = colMap.material !== undefined ? String(row[colMap.material] ?? '').trim() : '';
    const useFor = colMap.useFor !== undefined ? String(row[colMap.useFor] ?? '').trim() : '';

    emptyRes.detailRows.push({
      receipt: colMap.receipt !== undefined ? String(row[colMap.receipt] ?? '').trim() : '',
      mark: (colMap.mark !== undefined ? String(row[colMap.mark] ?? '').trim() : '') || emptyRes.markaKey,
      originalDescription: rawDesc,
      description: desc || cn,
      chineseName: cn,
      material: isHeaderJunkVal(mat) ? '' : mat,
      modelNo: mod,
      useFor: isHeaderJunkVal(useFor) ? '' : useFor,
      magnetic: colMap.magnetic !== undefined ? String(row[colMap.magnetic] ?? '').trim() : '',
      bluetooth: colMap.bluetooth !== undefined ? String(row[colMap.bluetooth] ?? '').trim() : '',
      battery: colMap.battery !== undefined ? String(row[colMap.battery] ?? '').trim() : '',
      logo: colMap.logo !== undefined ? String(row[colMap.logo] ?? '').trim() : '',
      hsnCode: colMap.hsnCode !== undefined ? String(row[colMap.hsnCode] ?? '').trim() : '',
      uqc: normalizeTradeUnit(colMap.uqc !== undefined ? row[colMap.uqc] : 'PCS'),
      ctn,
      qtyPerCtn,
      qty,
      netWtKg: nw,
      grossWtKg: Math.round(gw * 100) / 100,
      cbm: Math.round(cbm * 1000) / 1000,
      unitPriceUsd,
      bisRNumber: colMap.bisRNumber !== undefined ? String(row[colMap.bisRNumber] ?? '').trim() : '',
      imageDataUrl: rowImg,
      sourceTag: sourceLabel,
    });
    lastDescription = rawDesc;
  }
  return emptyRes;
}

const CORE_SHEET_FIELDS = ['description', 'ctn', 'qty', 'netWtKg', 'grossWtKg', 'cbm'];
const ALLOWED_SHEET_COLUMNS = [
  'description',
  'chineseName',
  'receipt',
  'mark',
  'material',
  'modelNo',
  'useFor',
  'qtyPerCtn',
  'ctn',
  'qty',
  'uqc',
  'netWtKg',
  'grossWtKg',
  'cbm',
  'unitPriceUsd',
  'amount',
  'hsnCode',
  'bisRNumber',
];

function missingCoreSheetFields(columnMap: Record<string, number>): string[] {
  return CORE_SHEET_FIELDS.filter((field) => columnMap[field] === undefined);
}

function needsAiSheetMapping(extraction: ParsedSheetExtraction): boolean {
  if (extraction.isMasterSheet) return false;
  const mappedCoreFields = CORE_SHEET_FIELDS.length - missingCoreSheetFields(extraction.columnMap).length;
  return extraction.detailRows.length === 0 || extraction.columnMap.description === undefined || mappedCoreFields < 3;
}

async function inferSheetColumnMappings(
  workbookName: string,
  sheets: Array<{ sheetName: string; rows: any[][] }>
): Promise<{ mappings: Map<string, ClearanceColumnMapping>; warning?: string }> {
  if (sheets.length === 0) return { mappings: new Map() };

  const sampledSheets = sheets.map(({ sheetName, rows }) => ({
    sheetName,
    rows: rows.slice(0, 20).map((row) =>
      (row || []).slice(0, 24).map((cell) => String(cell ?? '').replace(/\s+/g, ' ').trim().slice(0, 100))
    ),
  }));
  let responseText = '';
  try {
    const response = await executeDualAiCompletion({
      systemPrompt: [
        'You map supplier spreadsheet columns to a fixed packing-list schema.',
        'Return ONLY one JSON object: {"mappings":[{"sheetName":"exact sheet name","headerRowIndex":0,"columns":{"description":0,"ctn":1,"qty":2,"netWtKg":3,"grossWtKg":4,"cbm":5},"confidence":0.0}]}',
        'All row and column indexes are zero-based. Use null for fields that are not present.',
        'Inspect every supplied sheet independently; headers may be bilingual, abbreviated, split across adjacent rows, or placed below title rows.',
        'Only map columns whose header and example values support the meaning. Do not invent values, rows, or columns.',
        'Canonical columns: description, chineseName, receipt, mark, material, modelNo, useFor, qtyPerCtn, ctn (cartons), qty (total pieces/units), uqc, netWtKg, grossWtKg, cbm, unitPriceUsd, amount, hsnCode, bisRNumber.',
        'Do not map carton dimensions or CBM-per-carton to total cartons or total CBM unless the header explicitly says per carton.',
      ].join(' '),
      userPrompt: JSON.stringify({ workbookName, sheets: sampledSheets }),
      temperature: 0,
      maxTokens: 1800,
      actionContext: 'clearance_sheet_schema_mapping',
    });
    responseText = response.text;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.warn(`[Clearance sheet mapping] ${workbookName}: ${message}`);
    return { mappings: new Map(), warning: `AI header mapping failed: ${message}` };
  }

  const jsonMatch = responseText.match(/\{[\s\S]*\}/);
  if (!jsonMatch) {
    return { mappings: new Map(), warning: 'AI header mapping returned no JSON object.' };
  }

  let parsed: any;
  try {
    parsed = JSON.parse(jsonMatch[0]);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { mappings: new Map(), warning: `AI header mapping returned invalid JSON: ${message}` };
  }

  if (!Array.isArray(parsed?.mappings)) {
    return { mappings: new Map(), warning: 'AI header mapping response did not contain a mappings array.' };
  }

  const rowsBySheet = new Map(sheets.map((sheet) => [sheet.sheetName, sheet.rows]));
  const mappings = new Map<string, ClearanceColumnMapping>();
  for (const candidate of parsed.mappings) {
    const sheetName = String(candidate?.sheetName || '');
    const rows = rowsBySheet.get(sheetName);
    const headerRowIndex = Number(candidate?.headerRowIndex);
    const confidence = Number(candidate?.confidence);
    if (
      !rows ||
      !Number.isInteger(headerRowIndex) ||
      headerRowIndex < 0 ||
      headerRowIndex >= Math.min(rows.length, 24) ||
      !Number.isFinite(confidence) ||
      confidence < 0.55 ||
      !candidate?.columns ||
      typeof candidate.columns !== 'object'
    ) {
      continue;
    }

    const maxColumnCount = Math.max(0, ...rows.slice(0, 20).map((row) => row?.length || 0));
    const columns: Record<string, number> = {};
    for (const field of ALLOWED_SHEET_COLUMNS) {
      const index = candidate.columns[field];
      if (Number.isInteger(index) && index >= 0 && index < maxColumnCount) {
        columns[field] = index;
      }
    }
    const mappedCoreFields = CORE_SHEET_FIELDS.filter((field) => columns[field] !== undefined).length;
    if (columns.description === undefined || mappedCoreFields < 2) continue;

    mappings.set(sheetName, { headerRowIndex, columns, confidence });
  }

  return {
    mappings,
    warning: mappings.size > 0 ? undefined : 'AI could not confidently map a description and packing quantity column.',
  };
}

function extractionQualityScore(extraction: ParsedSheetExtraction): number {
  const mappedFields = CORE_SHEET_FIELDS.filter((field) => extraction.columnMap[field] !== undefined).length;
  const populatedRows = extraction.detailRows.filter(
    (item) => String(item.description || item.originalDescription || '').trim().length > 0
  ).length;
  return mappedFields * 10 + Math.min(populatedRows, 20) / 10;
}

/**
 * Lightweight pure-JS PDF text extractor + line/AI parser fallback for uploaded PDF PL/Invoices.
 */
function extractRoughTextFromPdfBuffer(pdfBuf: Buffer): string {
  const raw = pdfBuf.toString('latin1');
  const chunks: string[] = [];
  const streamRe = /stream[\r\n]+([\s\S]*?)endstream/g;
  let m: RegExpExecArray | null;
  while ((m = streamRe.exec(raw))) {
    const slice = Buffer.from(m[1], 'latin1');
    let decoded = m[1];
    try {
      decoded = zlib.inflateSync(slice).toString('utf8');
    } catch {
      try {
        decoded = zlib.inflateRawSync(slice).toString('utf8');
      } catch {
        // use plain text stream
      }
    }
    const litRe = /\(([^()]{2,200})\)\s*Tj|\[([^\]]+)\]\s*TJ/g;
    let lm: RegExpExecArray | null;
    while ((lm = litRe.exec(decoded))) {
      const txt = (lm[1] || lm[2] || '').replace(/[()\\]/g, ' ').replace(/\s+/g, ' ').trim();
      if (txt) chunks.push(txt);
    }
  }
  return chunks.join('\n').slice(0, 16000);
}

/**
 * Identifies an uploaded product image via Gemini Multimodal Vision when GEMINI_API_KEY is available.
 */
async function recognizeProductPhotoOnline(
  dataUrl: string,
  filename: string
): Promise<{ description?: string; material?: string; useFor?: string; hsnCode?: string } | null> {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  const match = dataUrl.match(/^data:(image\/[a-zA-Z0-9+.-]+);base64,(.+)$/);
  if (!apiKey || !match) return null;
  try {
    const resp = await axios.post(
      `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.0-flash:generateContent?key=${encodeURIComponent(apiKey)}`,
      {
        contents: [
          {
            parts: [
              {
                text: `Identify this imported China-to-India cargo product photo (filename: ${filename}) for Customs Packing List & Invoice. Respond ONLY with compact JSON: {"description":"ENGLISH CUSTOMS PRODUCT NAME","material":"PRIMARY MATERIAL","useFor":"COMMERCIAL USE","hsnCode":"8 DIGIT HSN GUESS"}.`,
              },
              { inlineData: { mimeType: match[1], data: match[2] } },
            ],
          },
        ],
        generationConfig: { temperature: 0.1, maxOutputTokens: 180 },
      },
      { timeout: 6500 }
    );
    const outTxt = resp.data?.candidates?.[0]?.content?.parts?.[0]?.text || '';
    const jsonM = outTxt.match(/\{[\s\S]*\}/);
    if (jsonM) return JSON.parse(jsonM[0]);
  } catch {
    // non-fatal fallback
  }
  return null;
}

export async function parseAndEnrichUnstructuredClearanceInputs(params: {
  files: Array<{ name: string; buffer: Buffer; mime: string }>;
  pastedText?: string;
  containerNo?: string;
}): Promise<{
  items: ParsedClearanceItem[];
  formatsDetected: string[];
  extractedExcelImagesCount: number;
  uploadedPhotosCount: number;
  aiTranslatedCount: number;
  sheetDiagnostics: ClearanceSheetDiagnostic[];
}> {
  const rawItems: Partial<ParsedClearanceItem>[] = [];
  const uploadedPhotos: Array<{ name: string; dataUrl: string }> = [];
  const sheetDiagnostics: ClearanceSheetDiagnostic[] = [];
  const formats = new Set<string>();
  let extractedExcelImagesCount = 0;

  for (const f of params.files) {
    const low = f.name.toLowerCase();
    if (/\.(xlsx|xlsm|xls|xlsb)$/i.test(low)) {
      formats.add(low.endsWith('.xlsm') ? 'XLSM' : low.endsWith('.xls') ? 'XLS' : 'XLSX');
      const zipEntries = /\.xls[xm]?$/i.test(low) ? extractZipEntries(f.buffer) : new Map<string, Buffer>();
      const imgData = zipEntries.size > 0 ? extractEmbeddedExcelImages(zipEntries) : null;
      if (imgData) {
        extractedExcelImagesCount += Object.keys(imgData.dispimgById).length + Object.values(imgData.sheetToRowImgs).reduce((s, m) => s + Object.keys(m).length, 0);
      }
      const wb = XLSX.read(f.buffer, { type: 'buffer', cellFormula: true });
      const wbMasters: ParsedSheetExtraction['masterRows'] = [];
      const wbExtractions: ParsedSheetExtraction[] = [];
      const workbookSheets: Array<{
        sheetName: string;
        rows: any[][];
        formulaFn: (r: number, c: number) => string;
        rowImgs?: Record<number, string>;
        extraction: ParsedSheetExtraction;
      }> = [];

      wb.SheetNames.forEach((sname, sIdx) => {
        const ws = wb.Sheets[sname];
        const matrix = XLSX.utils.sheet_to_json<any[]>(ws, { header: 1, defval: '' });
        const formulaFn = (r: number, c: number) => {
          const addr = XLSX.utils.encode_cell({ r, c });
          const cell = ws[addr];
          return cell?.f ? String(cell.f) : String(cell?.v || '');
        };
        const rowImgs =
          imgData?.sheetToRowImgs[sIdx] ||
          (Object.values(imgData?.rowImagesBySheetTarget || {})[sIdx] ?? undefined);
        const ext = parseRowsMatrixToRawItems(
          matrix,
          formulaFn,
          rowImgs,
          imgData?.dispimgById,
          `${f.name} :: ${sname}`,
          sname
        );
        workbookSheets.push({ sheetName: sname, rows: matrix, formulaFn, rowImgs, extraction: ext });
      });

      const sheetsNeedingAi = workbookSheets.filter((sheet) => needsAiSheetMapping(sheet.extraction));
      const aiMappingResult = await inferSheetColumnMappings(
        f.name,
        sheetsNeedingAi.map(({ sheetName, rows }) => ({ sheetName, rows }))
      );

      for (const sheet of workbookSheets) {
        let ext = sheet.extraction;
        let mappingSource: ClearanceSheetDiagnostic['status'] = ext.isMasterSheet ? 'master' : 'heuristic';
        let confidence: number | undefined;
        const mapping = aiMappingResult.mappings.get(sheet.sheetName);
        if (mapping) {
          const aiExtraction = parseRowsMatrixToRawItems(
            sheet.rows,
            sheet.formulaFn,
            sheet.rowImgs,
            imgData?.dispimgById,
            `${f.name} :: ${sheet.sheetName}`,
            sheet.sheetName,
            mapping
          );
          if (
            !aiExtraction.isMasterSheet &&
            aiExtraction.detailRows.length > 0 &&
            extractionQualityScore(aiExtraction) >= extractionQualityScore(ext)
          ) {
            ext = aiExtraction;
            mappingSource = 'ai_mapped';
            confidence = mapping.confidence;
          }
        }

        if (ext.isMasterSheet) {
          wbMasters.push(...ext.masterRows);
        } else {
          if (imgData && imgData.fallbackPool.length > 0) {
            ext.detailRows.forEach((it, idx) => {
              if (!it.imageDataUrl) {
                it.imageDataUrl = imgData.fallbackPool[idx % imgData.fallbackPool.length];
              }
            });
          }
          wbExtractions.push(ext);
        }

        const missingFields = missingCoreSheetFields(ext.columnMap);
        const warning = ext.detailRows.length === 0
          ? aiMappingResult.warning || 'No packing-list rows were recognized on this sheet.'
          : missingFields.length > 0
            ? `Source sheet does not expose recognized columns for: ${missingFields.join(', ')}.`
            : undefined;
        sheetDiagnostics.push({
          fileName: f.name,
          sheetName: sheet.sheetName,
          status: ext.isMasterSheet
            ? 'master'
            : ext.detailRows.length === 0
              ? 'needs_review'
              : mappingSource,
          itemCount: ext.detailRows.length || ext.masterRows.length,
          missingFields,
          confidence,
          warning,
        });
      }

      // Reconcile Master Summary Sheet <-> Marka-wise Detail Sheets
      const matchedMasterIdxs = new Set<number>();
      for (const ext of wbExtractions) {
        if (ext.detailRows.length === 0) continue;
        // Find matching Master Summary row by receipt or fuzzy Marka sheet name
        let mIdx = wbMasters.findIndex(
          (m) => m.receipt && ext.detailRows.some((d) => d.receipt && d.receipt === m.receipt)
        );
        if (mIdx < 0 && ext.markaKey) {
          mIdx = wbMasters.findIndex(
            (m) =>
              m.markaKey &&
              (m.markaKey === ext.markaKey ||
                m.markaKey.includes(ext.markaKey) ||
                ext.markaKey.includes(m.markaKey))
          );
        }
        const mRef = mIdx >= 0 ? wbMasters[mIdx] : null;
        if (mIdx >= 0) matchedMasterIdxs.add(mIdx);

        for (const d of ext.detailRows) {
          if (mRef) {
            d.receipt = d.receipt || mRef.receipt;
            d.mark = mRef.mark || d.mark;
            d.cargoType = d.cargoType || mRef.cargoType;
            d.material = d.material || mRef.material;
            const masterEngClean = mRef.english && /[A-Za-z]{3,}/.test(mRef.english) && !/[\u4e00-\u9fff]/.test(mRef.english) ? mRef.english : '';
            if (masterEngClean && (!d.description || (/[\u4e00-\u9fff]/.test(d.description) && !/[A-Za-z]{3,}/.test(d.description)))) {
              d.description = d.modelNo ? `${masterEngClean} (${d.modelNo})` : masterEngClean;
            } else if (masterEngClean && d.description && d.description.length < 10 && !d.description.toUpperCase().includes(masterEngClean.toUpperCase())) {
              d.description = `${masterEngClean} (${d.description})`;
            }
          }
          rawItems.push(d);
        }
      }

      // Preserve any Master Summary rows whose Marka detail sheet was missing/empty (zero cargo lost)
      wbMasters.forEach((m, idx) => {
        if (matchedMasterIdxs.has(idx)) return;
        rawItems.push({
          receipt: m.receipt,
          mark: m.mark,
          originalDescription: m.english || m.commodity || 'GENERAL MERCHANDISE',
          description: m.english || m.commodity || 'GENERAL MERCHANDISE',
          chineseName: m.commodity || '',
          material: m.material || '',
          cargoType: m.cargoType || 'normal',
          uqc: 'PCS',
          ctn: m.ctn,
          qtyPerCtn: 1,
          qty: m.ctn,
          grossWtKg: m.grossWtKg || m.ctn * 16,
          netWtKg: Math.round((m.grossWtKg || m.ctn * 16) * 0.91 * 100) / 100,
          cbm: m.cbm || Math.round(m.ctn * 0.08 * 1000) / 1000,
          unitPriceUsd: 0,
          sourceTag: `${f.name} :: MASTER_SUMMARY`,
        });
      });
    } else if (/\.csv$/i.test(low)) {
      formats.add('CSV');
      try {
        const matrix = parseCsv(f.buffer.toString('utf8'), { relax_column_count: true }) as any[][];
        const ext = parseRowsMatrixToRawItems(matrix, undefined, undefined, undefined, f.name, f.name);
        if (ext.isMasterSheet) {
          for (const m of ext.masterRows) {
            rawItems.push({
              receipt: m.receipt,
              mark: m.mark,
              originalDescription: m.english || m.commodity,
              description: m.english || m.commodity,
              chineseName: m.commodity,
              material: m.material,
              cargoType: m.cargoType,
              uqc: 'PCS',
              ctn: m.ctn,
              qtyPerCtn: 1,
              qty: m.ctn,
              grossWtKg: m.grossWtKg || m.ctn * 16,
              netWtKg: Math.round((m.grossWtKg || m.ctn * 16) * 0.91 * 100) / 100,
              cbm: m.cbm || Math.round(m.ctn * 0.08 * 1000) / 1000,
              unitPriceUsd: 0,
              sourceTag: f.name,
            });
          }
        } else {
          rawItems.push(...ext.detailRows);
        }
      } catch {
        // non-fatal
      }
    } else if (/\.pdf$/i.test(low)) {
      formats.add('PDF');
      const txt = extractRoughTextFromPdfBuffer(f.buffer);
      if (txt.trim()) {
        params.pastedText = `${params.pastedText || ''}\n${txt}`.trim();
      }
    } else if (/\.(png|jpe?g|webp)$/i.test(low)) {
      formats.add('IMAGE');
      uploadedPhotos.push({ name: f.name, dataUrl: toImageDataUrl(f.name, f.buffer) });
    } else if (/\.(txt|tsv|json)$/i.test(low)) {
      formats.add('TEXT/JSON');
      params.pastedText = `${params.pastedText || ''}\n${f.buffer.toString('utf8')}`.slice(0, 18000);
    }
  }

  // Parse pasted unstructured text or PDF text via AI structuring + regex line fallback
  const textInput = String(params.pastedText || '').trim();
  if (textInput) {
    formats.add('UNSTRUCTURED_TEXT');
    const aiRes = await executeDualAiCompletion({
      systemPrompt:
        'You extract messy China-to-India supplier Packing List / Invoice text into a JSON array of items for Customs Clearance. Respond ONLY with a valid JSON array. Keys per object: description (Clean Customs English), chineseName, mark, receipt, material, modelNo, useFor, ctn (number), qty (number), uqc ("PCS"|"KGS"|"DOZ"), grossWtKg (number), cbm (number), unitPriceUsd (number).',
      userPrompt: `Container: ${params.containerNo || 'N/A'}\nData:\n${textInput.slice(0, 12000)}`,
      temperature: 0.1,
      maxTokens: 1500,
      actionContext: 'clearance_unstructured_parse',
    }).catch(() => ({ text: '', provider: 'none' as const }));

    const arrMatch = aiRes.text?.match(/\[[\s\S]*\]/);
    if (arrMatch) {
      try {
        const parsedArr = JSON.parse(arrMatch[0]);
        if (Array.isArray(parsedArr)) {
          for (const obj of parsedArr) {
            const desc = String(obj.description || obj.chineseName || '').trim();
            if (!desc) continue;
            rawItems.push({
              receipt: String(obj.receipt || ''),
              mark: String(obj.mark || ''),
              originalDescription: String(obj.chineseName || obj.description || desc),
              description: desc,
              chineseName: String(obj.chineseName || ''),
              material: String(obj.material || ''),
              modelNo: String(obj.modelNo || ''),
              useFor: String(obj.useFor || ''),
              ctn: Math.max(0, numVal(obj.ctn, 0)),
              qty: Math.max(0, numVal(obj.qty, 0)),
              uqc: String(obj.uqc || 'PCS').toUpperCase(),
              grossWtKg: Math.max(0, numVal(obj.grossWtKg, 0)),
              netWtKg: Math.max(0, numVal(obj.netWtKg, 0)),
              cbm: Math.max(0, numVal(obj.cbm, 0)),
              unitPriceUsd: numVal(obj.unitPriceUsd, 0),
              sourceTag: 'AI_TEXT_PARSE',
            });
          }
        }
      } catch {
        // fallback below
      }
    }

    if (rawItems.length === 0) {
      for (const line of textInput.split(/\r?\n/)) {
        const clean = line.trim();
        if (clean.length < 3) continue;
        const m = clean.match(/^(\d+[.)]?\s+)?([^\d\n]{3,55})(.*)$/);
        if (m) {
          const nums = (m[3] || '').match(/\d+(?:\.\d+)?/g)?.map(Number) || [];
          rawItems.push({
            originalDescription: clean,
            description: m[2].trim(),
            ctn: nums[0] || 1,
            qty: nums[1] || nums[0] || 1,
            grossWtKg: nums[2] || (nums[0] || 1) * 16,
            cbm: nums[3] || (nums[0] || 1) * 0.08,
            unitPriceUsd: 0,
            sourceTag: 'RAW_TEXT_LINE',
          });
        }
      }
    }
  }

  // Standalone uploaded photos: match to items OR run online image recognition when standalone
  if (uploadedPhotos.length > 0 && rawItems.length === 0) {
    for (const ph of uploadedPhotos.slice(0, 12)) {
      const vis = await recognizeProductPhotoOnline(ph.dataUrl, ph.name);
      const fallbackNm = ph.name.replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' ').trim();
      rawItems.push({
        originalDescription: fallbackNm,
        description: vis?.description || fallbackNm || 'GENERAL MERCHANDISE',
        material: vis?.material || '',
        useFor: vis?.useFor || '',
        hsnCode: vis?.hsnCode || '',
        ctn: 1,
        qty: 1,
        grossWtKg: 16,
        cbm: 0.08,
        imageDataUrl: ph.dataUrl,
        sourceTag: vis ? 'ONLINE_VISION_AI' : 'PHOTO_UPLOAD',
      });
    }
  } else if (uploadedPhotos.length > 0) {
    rawItems.forEach((it, idx) => {
      if (!it.imageDataUrl) {
        const descU = String(it.description || '').toUpperCase();
        const nameHit = uploadedPhotos.find((p) => {
          const base = p.name.replace(/\.[^.]+$/, '').toUpperCase();
          return base.length >= 3 && (descU.includes(base) || base.includes(descU.slice(0, 6)));
        });
        it.imageDataUrl = (nameHit || uploadedPhotos[idx % uploadedPhotos.length]).dataUrl;
      }
    });
  }

  // Translate remaining Chinese descriptions online in one fast batch
  let aiTranslatedCount = 0;
  const cnIndices: number[] = [];
  rawItems.forEach((it, idx) => {
    const d = String(it.description || '');
    if (/[\u4e00-\u9fff]/.test(d) && !/[A-Za-z]{4,}/.test(d)) {
      cnIndices.push(idx);
    }
  });
  if (cnIndices.length > 0) {
    const slice = cnIndices.slice(0, 45);
    const promptLines = slice.map((i, k) => `${k + 1}. ${rawItems[i].description}`).join('\n');
    const trRes = await executeDualAiCompletion({
      systemPrompt:
        'Translate these Chinese product names into clean, simple, smooth India-Customs English descriptions (avoid risky keywords; keep descriptions clear & accurate). Return ONLY a JSON array of strings matching the exact count.',
      userPrompt: promptLines,
      temperature: 0.1,
      maxTokens: 900,
      actionContext: 'clearance_cn_translate',
    }).catch(() => ({ text: '', provider: 'none' as const }));
    const trMatch = trRes.text?.match(/\[[\s\S]*\]/);
    if (trMatch) {
      try {
        const arr = JSON.parse(trMatch[0]);
        if (Array.isArray(arr)) {
          slice.forEach((idx, k) => {
            if (arr[k] && typeof arr[k] === 'string') {
              rawItems[idx].chineseName = rawItems[idx].chineseName || rawItems[idx].description;
              rawItems[idx].description = String(arr[k]).trim();
              aiTranslatedCount++;
            }
          });
        }
      } catch {
        // non-fatal
      }
    }
  }

  // Enrich with ML Rules (clean junk header values & compute exact PCS/SET/USD rates) - ZERO BLOCKING
  const enriched: ParsedClearanceItem[] = rawItems.map((it, idx) => {
    const rawOrig = String(it.originalDescription || it.description || 'GENERAL MERCHANDISE').trim();
    const curDesc = String(it.description || rawOrig).trim();
    const mlSug = lookupCustomsRenameSuggestion(curDesc) || lookupCustomsRenameSuggestion(rawOrig);
    const expImg = lookupPackingExpansionAndImage(curDesc) || lookupPackingExpansionAndImage(rawOrig);
    const costTag = resolveRowCostTag({
      receipt: it.receipt,
      commodity: curDesc,
    });
    const cleanDesc = mlSug?.suggestedCustomsName && /[\u4e00-\u9fff]/.test(curDesc) ? mlSug.suggestedCustomsName : curDesc;
    const learnedPrice = Number(expImg.rule?.medianUnitPriceUsd || 0);
    const learnedQpc = Number(expImg.rule?.subItems?.[0]?.qtyPerCtn || 0);
    const ctnVal = Math.max(0, Number(it.ctn || 0));
    const qpcVal = Math.max(0, Number(it.qtyPerCtn || 0));
    const qtyVal = Math.max(
      0,
      Number(it.qty && it.qty > 0 ? it.qty : qpcVal > 0 && ctnVal > 0 ? ctnVal * qpcVal : 0)
    );
    const gwVal = Math.round(Number(it.grossWtKg || 0) * 100) / 100;

    const ruleMat = isHeaderJunkVal(expImg.rule?.typicalMaterial) ? '' : expImg.rule?.typicalMaterial || '';
    const ruleMod = isHeaderJunkVal(expImg.rule?.subItems?.[0]?.modelNo) ? '' : expImg.rule?.subItems?.[0]?.modelNo || '';
    const ruleUse = isHeaderJunkVal(expImg.rule?.typicalUseFor) ? '' : expImg.rule?.typicalUseFor || '';
    const ruleUnit = normalizeTradeUnit(it.uqc || mlSug?.uqc || expImg.rule?.commonUnit || 'PCS');
    const netWtVal = Math.round(Number(it.netWtKg || 0) * 100) / 100;
    const finalUnitPrice = Math.max(0, Number(it.unitPriceUsd || 0));

    return {
      sno: idx + 1,
      receipt: it.receipt || '',
      mark: it.mark || '',
      originalDescription: rawOrig,
      description: cleanDesc,
      chineseName: it.chineseName || (/[\u4e00-\u9fff]/.test(rawOrig) ? rawOrig : ''),
      material: it.material || ruleMat,
      modelNo: it.modelNo || ruleMod,
      useFor: it.useFor || ruleUse || 'General Commercial Use',
      cargoType: it.cargoType || 'normal',
      magnetic: it.magnetic || 'NO',
      bluetooth: it.bluetooth || 'NO',
      battery: it.battery || 'NO',
      logo: it.logo || 'NO BRAND',
      hsnCode: it.hsnCode || costTag.costTagDetails?.hsnCode || mlSug?.hsnCode || '',
      uqc: ruleUnit,
      ctn: ctnVal,
      qtyPerCtn: qpcVal,
      qty: qtyVal,
      netWtKg: netWtVal,
      grossWtKg: gwVal,
      cbm: Math.round(Number(it.cbm || 0) * 1000) / 1000,
      unitPriceUsd: finalUnitPrice,
      bisRNumber: it.bisRNumber || mlSug?.bisRNumber || '',
      imageDataUrl: it.imageDataUrl || expImg.imageDataUrl || '',
      suggestedCustomsName: mlSug?.suggestedCustomsName || '',
      suggestedSplitParts: mlSug?.splitParts || [],
      suggestedSubItems: (expImg.rule?.subItems || []).filter((s: any) => !isHeaderJunkVal(s?.englishName)),
      sourceTag: it.sourceTag || 'EXCEL',
    };
  });

  return {
    items: enriched,
    formatsDetected: Array.from(formats),
    extractedExcelImagesCount,
    uploadedPhotosCount: uploadedPhotos.length,
    aiTranslatedCount,
    sheetDiagnostics,
  };
}
