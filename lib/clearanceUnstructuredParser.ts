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

function parseRowsMatrixToRawItems(
  rows: any[][],
  sheetFormulaRowFn?: (r: number, c: number) => string,
  rowImgLookup?: Record<number, string>,
  dispimgById?: Record<string, string>,
  sourceLabel = 'excel'
): Partial<ParsedClearanceItem>[] {
  if (!rows.length) return [];
  let hdrRowIdx = -1;
  const colMap: Record<string, number> = {};

  for (let r = 0; r < Math.min(25, rows.length); r++) {
    const cells = (rows[r] || []).map((v) => String(v ?? '').replace(/\s+/g, ' ').trim().toUpperCase());
    const joined = cells.join(' | ');
    const hasDesc =
      /(ENGLISH|DESCRIPTION|英文品名|中文品名|品名|产品名称|款号|ITEM|COMMODITY|GOODS)/.test(joined) ||
      (/\bMODEL\b/.test(joined) && /(QTY|CTN|QUANTITY)/.test(joined));
    const hasQty = /(CTN|CARTON|CBM|QTY|QUANTITY|件数|数量|WEIGHT|KG|G\.W|WT\.)/.test(joined);
    if (!hasDesc || !hasQty) continue;

    hdrRowIdx = r;
    const prevCells = r > 0 ? (rows[r - 1] || []).map((v) => String(v ?? '').trim().toUpperCase()) : [];
    const colCount = Math.max(cells.length, prevCells.length);
    for (let c = 0; c < colCount; c++) {
      const hv = `${cells[c] || ''} ${prevCells[c] || ''}`.trim();
      if (!hv) continue;
      if (/英文品名|DESCRIPTION|产品名称|品名规格|款号名称|COMMODITY|GOODS/.test(hv) && colMap.description === undefined) {
        colMap.description = c;
      } else if (/中文品名|品名/.test(hv)) {
        if (colMap.description === undefined) colMap.description = c;
        else if (colMap.chineseName === undefined) colMap.chineseName = c;
      } else if (/入仓号|入仓单|RECEIPT|S\/O/.test(hv)) {
        colMap.receipt = colMap.receipt ?? c;
      } else if (/MATERIAL|材料|材质|SPECIFICATION/.test(hv)) {
        colMap.material = colMap.material ?? c;
      } else if (/MODEL|产品型号/.test(hv)) {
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
      } else if (/MARK|唛头|箱号/.test(hv)) {
        colMap.mark = colMap.mark ?? c;
      } else if (/(^CTN$|^CTNS$|CARTON|TOTAL CTN|PACKING CTN|件数|总包装件数)/.test(hv)) {
        colMap.ctn = colMap.ctn ?? c;
      } else if (/QTY\/CTN|装箱数|PCS\/CTN|每箱/.test(hv)) {
        colMap.qtyPerCtn = colMap.qtyPerCtn ?? c;
      } else if (/^QTY|ORDER QTY|QUANTITY|总数量|TOTAL QTY|数量/.test(hv)) {
        if (colMap.qtyPerCtn !== c) colMap.qty = colMap.qty ?? c;
      } else if (/UNIT|单位|UQC/.test(hv)) {
        colMap.uqc = colMap.uqc ?? c;
      } else if (/PRICE|单价|RATE/.test(hv)) {
        colMap.unitPriceUsd = colMap.unitPriceUsd ?? c;
      } else if (/CBM|体积|VOLUME|立方/.test(hv)) {
        colMap.cbm = colMap.cbm ?? c;
      } else if (/G\.W|KG|WEIGHT|重量|WT\.|毛重/.test(hv)) {
        colMap.grossWtKg = colMap.grossWtKg ?? c;
      } else if (/HSN|HS CODE/.test(hv)) {
        colMap.hsnCode = colMap.hsnCode ?? c;
      } else if (/BIS/.test(hv)) {
        colMap.bisRNumber = colMap.bisRNumber ?? c;
      }
    }
    break;
  }

  if (hdrRowIdx < 0) return [];
  const parsed: Partial<ParsedClearanceItem>[] = [];

  for (let r = hdrRowIdx + 1; r < rows.length; r++) {
    const row = rows[r] || [];
    let desc = colMap.description !== undefined ? String(row[colMap.description] ?? '').trim() : '';
    const cn = colMap.chineseName !== undefined ? String(row[colMap.chineseName] ?? '').trim() : '';
    if (!desc && colMap.modelNo !== undefined) desc = String(row[colMap.modelNo] ?? '').trim();
    if (!desc && !cn) {
      for (let fb = 1; fb <= 4; fb++) {
        const s = String(row[fb] ?? '').trim();
        if (/[A-Za-z\u4e00-\u9fff]{2,}/.test(s) && !/DISPIMG/i.test(s)) {
          desc = s;
          break;
        }
      }
    }
    const rawDesc = desc || cn;
    if (!rawDesc || /TOTAL|GRAND TOTAL|小计|合计/i.test(rawDesc)) continue;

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

    const ctn = Math.max(1, Math.round(numVal(colMap.ctn !== undefined ? row[colMap.ctn] : 1, 1)));
    const gw = numVal(colMap.grossWtKg !== undefined ? row[colMap.grossWtKg] : 0, Math.round(ctn * 16));
    const cbm = numVal(colMap.cbm !== undefined ? row[colMap.cbm] : 0, Math.round(ctn * 0.08 * 1000) / 1000);
    const qtyPerCtn = numVal(colMap.qtyPerCtn !== undefined ? row[colMap.qtyPerCtn] : 0, 0);
    const qty = numVal(colMap.qty !== undefined ? row[colMap.qty] : 0, qtyPerCtn > 0 ? qtyPerCtn * ctn : ctn);
    const unitPriceUsd = numVal(colMap.unitPriceUsd !== undefined ? row[colMap.unitPriceUsd] : 0, 0);

    parsed.push({
      receipt: colMap.receipt !== undefined ? String(row[colMap.receipt] ?? '').trim() : '',
      mark: colMap.mark !== undefined ? String(row[colMap.mark] ?? '').trim() : '',
      originalDescription: rawDesc,
      description: desc || cn,
      chineseName: cn,
      material: colMap.material !== undefined ? String(row[colMap.material] ?? '').trim() : '',
      modelNo: colMap.modelNo !== undefined ? String(row[colMap.modelNo] ?? '').trim() : '',
      useFor: colMap.useFor !== undefined ? String(row[colMap.useFor] ?? '').trim() : '',
      magnetic: colMap.magnetic !== undefined ? String(row[colMap.magnetic] ?? '').trim() : '',
      bluetooth: colMap.bluetooth !== undefined ? String(row[colMap.bluetooth] ?? '').trim() : '',
      battery: colMap.battery !== undefined ? String(row[colMap.battery] ?? '').trim() : '',
      logo: colMap.logo !== undefined ? String(row[colMap.logo] ?? '').trim() : '',
      hsnCode: colMap.hsnCode !== undefined ? String(row[colMap.hsnCode] ?? '').trim() : '',
      uqc: colMap.uqc !== undefined ? String(row[colMap.uqc] ?? 'PCS').trim().toUpperCase() || 'PCS' : 'PCS',
      ctn,
      qtyPerCtn: qtyPerCtn || (ctn > 0 ? Math.round((qty / ctn) * 10) / 10 : qty),
      qty,
      netWtKg: Math.round(gw * 0.91 * 100) / 100,
      grossWtKg: Math.round(gw * 100) / 100,
      cbm: Math.round(cbm * 1000) / 1000,
      unitPriceUsd,
      bisRNumber: colMap.bisRNumber !== undefined ? String(row[colMap.bisRNumber] ?? '').trim() : '',
      imageDataUrl: rowImg,
      sourceTag: sourceLabel,
    });
  }
  return parsed;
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
}> {
  const rawItems: Partial<ParsedClearanceItem>[] = [];
  const uploadedPhotos: Array<{ name: string; dataUrl: string }> = [];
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
        const sheetItems = parseRowsMatrixToRawItems(
          matrix,
          formulaFn,
          rowImgs,
          imgData?.dispimgById,
          `${f.name} :: ${sname}`
        );
        // Attach fallback pool image when an IMAGE-* book only indexed by row text
        if (imgData && imgData.fallbackPool.length > 0) {
          sheetItems.forEach((it, idx) => {
            if (!it.imageDataUrl) {
              it.imageDataUrl = imgData.fallbackPool[idx % imgData.fallbackPool.length];
            }
          });
        }
        rawItems.push(...sheetItems);
      });
    } else if (/\.csv$/i.test(low)) {
      formats.add('CSV');
      try {
        const matrix = parseCsv(f.buffer.toString('utf8'), { relax_column_count: true }) as any[][];
        rawItems.push(...parseRowsMatrixToRawItems(matrix, undefined, undefined, undefined, f.name));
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
              ctn: Math.max(1, numVal(obj.ctn, 1)),
              qty: Math.max(1, numVal(obj.qty, 1)),
              uqc: String(obj.uqc || 'PCS').toUpperCase(),
              grossWtKg: Math.max(1, numVal(obj.grossWtKg, 16)),
              netWtKg: Math.max(1, numVal(obj.grossWtKg, 16) * 0.91),
              cbm: Math.max(0.01, numVal(obj.cbm, 0.08)),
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

  // Enrich with ML Rules (`1,525` renames, `2,030` expansion rules, `2,357` product images) - ZERO BLOCKING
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
    const safeMinPrice = it.unitPriceUsd && it.unitPriceUsd > 0 ? it.unitPriceUsd : learnedPrice > 0 ? Math.max(0.35, Number((learnedPrice * 0.92).toFixed(2))) : 1.15;

    return {
      sno: idx + 1,
      receipt: it.receipt || '',
      mark: it.mark || '',
      originalDescription: rawOrig,
      description: cleanDesc,
      chineseName: it.chineseName || (/[\u4e00-\u9fff]/.test(rawOrig) ? rawOrig : ''),
      material: it.material || expImg.rule?.typicalMaterial || '',
      modelNo: it.modelNo || expImg.rule?.subItems?.[0]?.modelNo || '',
      useFor: it.useFor || expImg.rule?.typicalUseFor || 'General Commercial Use',
      cargoType: it.cargoType || 'normal',
      magnetic: it.magnetic || 'NO',
      bluetooth: it.bluetooth || 'NO',
      battery: it.battery || 'NO',
      logo: it.logo || 'NO BRAND',
      hsnCode: it.hsnCode || costTag.costTagDetails?.hsnCode || mlSug?.hsnCode || '',
      uqc: it.uqc || mlSug?.uqc || expImg.rule?.commonUnit || 'PCS',
      ctn: Math.max(1, Number(it.ctn || 1)),
      qtyPerCtn: Number(it.qtyPerCtn || expImg.rule?.subItems?.[0]?.qtyPerCtn || 1),
      qty: Math.max(1, Number(it.qty || it.ctn || 1)),
      netWtKg: Math.round(Number(it.netWtKg || Number(it.grossWtKg || 16) * 0.91) * 100) / 100,
      grossWtKg: Math.round(Number(it.grossWtKg || 16) * 100) / 100,
      cbm: Math.round(Number(it.cbm || 0.08) * 1000) / 1000,
      unitPriceUsd: safeMinPrice,
      bisRNumber: it.bisRNumber || mlSug?.bisRNumber || '',
      imageDataUrl: it.imageDataUrl || expImg.imageDataUrl || '',
      suggestedCustomsName: mlSug?.suggestedCustomsName || '',
      suggestedSplitParts: mlSug?.splitParts || [],
      suggestedSubItems: expImg.rule?.subItems || [],
      sourceTag: it.sourceTag || 'EXCEL',
    };
  });

  return {
    items: enriched,
    formatsDetected: Array.from(formats),
    extractedExcelImagesCount,
    uploadedPhotosCount: uploadedPhotos.length,
    aiTranslatedCount,
  };
}
