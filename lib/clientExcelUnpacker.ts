'use client';

import * as XLSX from 'xlsx';

export interface ClientParsedSheet {
  sheetName: string;
  rows: any[][];
  formulas: Record<string, string>; // key: "r:c" -> formula/cached string (SUM / DISPIMG / ID_)
  rowImages: Record<number, string>; // 1-based row -> primary compressed JPEG dataUrl
  rowImagesList?: Record<number, string[]>; // 1-based row -> all compressed JPEG dataUrls on that row
}

export interface ClientParsedWorkbook {
  fileName: string;
  sheets: ClientParsedSheet[];
  dispimgById: Record<string, string>; // ID_... -> compressed JPEG dataUrl
  extractedImagesCount: number;
}

/**
 * Pure-Browser PKZIP Central Directory extractor using native `DecompressionStream('deflate-raw')`.
 * Unpacks 60MB–100MB `.xlsx` / `.xlsm` files directly in the user's browser with ZERO server upload limit!
 */
async function extractZipEntriesInBrowser(ab: ArrayBuffer): Promise<Map<string, Uint8Array>> {
  const entries = new Map<string, Uint8Array>();
  try {
    const bytes = new Uint8Array(ab);
    const view = new DataView(ab);
    let eocdOff = -1;
    const minOff = Math.max(0, bytes.length - 65557);
    for (let i = bytes.length - 22; i >= minOff; i--) {
      if (view.getUint32(i, true) === 0x06054b50) {
        eocdOff = i;
        break;
      }
    }
    if (eocdOff < 0) return entries;

    const cdSize = view.getUint32(eocdOff + 12, true);
    const cdOffset = view.getUint32(eocdOff + 16, true);
    const cdEnd = Math.min(bytes.length, cdOffset + cdSize);
    const decoder = new TextDecoder('utf-8');

    let ptr = cdOffset;
    while (ptr + 46 <= cdEnd) {
      if (view.getUint32(ptr, true) !== 0x02014b50) break;
      const compMethod = view.getUint16(ptr + 10, true);
      const compSize = view.getUint32(ptr + 20, true);
      const nameLen = view.getUint16(ptr + 28, true);
      const extraLen = view.getUint16(ptr + 30, true);
      const commentLen = view.getUint16(ptr + 32, true);
      const localHdrOff = view.getUint32(ptr + 42, true);
      const name = decoder.decode(bytes.subarray(ptr + 46, ptr + 46 + nameLen));
      ptr += 46 + nameLen + extraLen + commentLen;

      // Include workbook.xml + workbook.xml.rels so sheetName -> exact sheetK.xml -> drawingM.xml mapping NEVER shifts!
      const needed =
        /^xl\/(workbook\.xml|_rels\/workbook\.xml\.rels|media\/|drawings\/|cellimages\.xml|_rels\/cellimages\.xml\.rels|worksheets\/_rels\/sheet\d+\.xml\.rels)/i.test(
          name
        );
      if (!needed) continue;

      if (localHdrOff + 30 > bytes.length || view.getUint32(localHdrOff, true) !== 0x04034b50) continue;
      const lNameLen = view.getUint16(localHdrOff + 26, true);
      const lExtraLen = view.getUint16(localHdrOff + 28, true);
      const dataStart = localHdrOff + 30 + lNameLen + lExtraLen;
      const dataEnd = Math.min(bytes.length, dataStart + compSize);
      const rawSlice = bytes.subarray(dataStart, dataEnd);

      try {
        if (compMethod === 0) {
          entries.set(name, rawSlice);
        } else if (compMethod === 8 && typeof DecompressionStream !== 'undefined') {
          const ds = new DecompressionStream('deflate-raw');
          const writer = ds.writable.getWriter();
          writer.write(new Uint8Array(rawSlice));
          writer.close();
          const resp = new Response(ds.readable);
          const outBuf = new Uint8Array(await resp.arrayBuffer());
          entries.set(name, outBuf);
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

/**
 * Compresses any raw Excel PNG/JPEG/WEBP/GIF/BMP buffer into a crisp JPEG thumbnail (~8-16 KB!)
 * using HTML5 Canvas so 100+ item-wise product images fit cleanly in MongoDB & API payloads!
 */
export async function compressImageBytesToThumb(
  mediaName: string,
  data: Uint8Array,
  maxDim = 260,
  quality = 0.76
): Promise<string> {
  const low = mediaName.toLowerCase();
  if (low.endsWith('.emf') || low.endsWith('.wmf')) return '';
  const mime = low.endsWith('.png')
    ? 'image/png'
    : low.endsWith('.webp')
      ? 'image/webp'
      : low.endsWith('.gif')
        ? 'image/gif'
        : low.endsWith('.bmp')
          ? 'image/bmp'
          : 'image/jpeg';
  const blob = new Blob([new Uint8Array(data)], { type: mime });
  const objUrl = URL.createObjectURL(blob);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = reject;
      el.src = objUrl;
    });
    let w = img.naturalWidth || img.width || maxDim;
    let h = img.naturalHeight || img.height || maxDim;
    if (w > maxDim || h > maxDim) {
      const scale = Math.min(maxDim / w, maxDim / h);
      w = Math.max(1, Math.round(w * scale));
      h = Math.max(1, Math.round(h * scale));
    }
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    if (!ctx) return '';
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, w, h);
    ctx.drawImage(img, 0, 0, w, h);
    return canvas.toDataURL('image/jpeg', quality);
  } catch {
    return '';
  } finally {
    URL.revokeObjectURL(objUrl);
  }
}

/**
 * Compresses a user-selected File (`+ Photo` upload in spreadsheet or image modal) into a save-safe
 * ~15–25 KB JPEG thumbnail AND persists it via `/api/clearance/upload-image` (Cloudinary when configured
 * with an unmasked secret, or local disk + dataUrl fallback) so item images ALWAYS save reliably.
 */
export async function compressUploadedImageFile(
  file: File,
  maxDim = 340,
  quality = 0.78,
  meta?: { containerNo?: string; marka?: string; itemName?: string; rowIdx?: number },
): Promise<string> {
  const ab = await file.arrayBuffer();
  let dataUrl = await compressImageBytesToThumb(file.name || 'photo.jpg', new Uint8Array(ab), maxDim, quality);
  if (!dataUrl) {
    dataUrl = await new Promise<string>((resolve) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result || ''));
      reader.onerror = () => resolve('');
      reader.readAsDataURL(file);
    });
  }
  if (!dataUrl) return '';

  try {
    const resp = await fetch('/api/clearance/upload-image', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ dataUrl, ...meta }),
    });
    if (resp.ok) {
      const json = await resp.json();
      if (json?.ok && Array.isArray(json.urls) && json.urls[0]) {
        return String(json.urls[0]);
      }
    }
  } catch {
    // Offline or local-only fallback: compressed dataUrl still saves directly into MongoDB draft
  }
  return dataUrl;
}

function normalizeZipTargetPath(target: string, baseDir = 'xl'): string {
  const clean = String(target || '').trim().replace(/\\/g, '/');
  if (!clean) return '';
  if (clean.startsWith('/')) return clean.replace(/^\/+/, '');
  if (clean.startsWith('../')) return `xl/${clean.replace(/^(?:\.\.\/)+/, '')}`;
  if (clean.startsWith('xl/')) return clean;
  return `${baseDir}/${clean.replace(/^\.\//, '')}`;
}

function parseXmlRelationships(relXml: string, baseDir = 'xl'): Record<string, string> {
  const map: Record<string, string> = {};
  const tagRe = /<Relationship\b[^>]*>/gi;
  let m: RegExpExecArray | null;
  while ((m = tagRe.exec(relXml))) {
    const tag = m[0];
    const idM = tag.match(/\bId="([^"]+)"/i);
    const tgtM = tag.match(/\bTarget="([^"]+)"/i);
    if (idM && tgtM && tgtM[1] !== 'NULL') {
      map[idM[1]] = normalizeZipTargetPath(tgtM[1], baseDir);
    }
  }
  return map;
}

/**
 * Unpacks an `.xlsx` / `.xlsm` File completely inside the browser:
 * - Extracts sheet cell matrices + SUM/DISPIMG formulas & cached values
 * - Maps exact `sheetName` -> `xl/worksheets/sheetK.xml` -> `drawingM.xml` so reordered tabs keep exact item-wise images
 * - Extracts & compresses all embedded Excel product images to ~10 KB JPEG thumbnails
 */
export async function unpackExcelFileInBrowser(file: File): Promise<ClientParsedWorkbook> {
  const ab = await file.arrayBuffer();
  const decoder = new TextDecoder('utf-8');
  const zipEntries = /\.xls[xm]?$/i.test(file.name) ? await extractZipEntriesInBrowser(ab) : new Map<string, Uint8Array>();

  const dispimgById: Record<string, string> = {};
  const rowImagesByDrawingPath: Record<string, Record<number, string[]>> = {};
  const thumbCache = new Map<string, string>();
  let extractedImagesCount = 0;

  const getThumb = async (mediaPath: string): Promise<string> => {
    if (thumbCache.has(mediaPath)) return thumbCache.get(mediaPath)!;
    const raw = zipEntries.get(mediaPath);
    if (!raw || raw.length <= 180) {
      thumbCache.set(mediaPath, '');
      return '';
    }
    const url = await compressImageBytesToThumb(mediaPath, raw);
    thumbCache.set(mediaPath, url);
    if (url) extractedImagesCount++;
    return url;
  };

  // 1. WPS cellimages.xml (DISPIMG("ID_..."))
  const ciBuf = zipEntries.get('xl/cellimages.xml');
  const ciRelsBuf = zipEntries.get('xl/_rels/cellimages.xml.rels');
  if (ciBuf && ciRelsBuf) {
    const ciXml = decoder.decode(ciBuf);
    const ridToMedia = parseXmlRelationships(decoder.decode(ciRelsBuf), 'xl');
    const blockRe = /<(?:\w+:)?cellImage\b[\s\S]*?<\/(?:\w+:)?cellImage>/g;
    let bm: RegExpExecArray | null;
    while ((bm = blockRe.exec(ciXml))) {
      const blk = bm[0];
      const idM = blk.match(/\bname="(ID_[^"]+)"/i) || blk.match(/(ID_[A-Za-z0-9_]+)/);
      const embM = blk.match(/(?:\w+:)?embed="([^"]+)"/i);
      if (idM && embM && ridToMedia[embM[1]]) {
        const url = await getThumb(ridToMedia[embM[1]]);
        if (url) dispimgById[idM[1]] = url;
      }
    }
  }

  // 2. Standard Excel floating drawings (xl/drawings/drawingN.xml + _rels)
  for (const [entryName, entryBuf] of zipEntries.entries()) {
    if (!/^xl\/drawings\/drawing\d+\.xml$/i.test(entryName)) continue;
    const base = entryName.split('/').pop()!;
    const relPath = `xl/drawings/_rels/${base}.rels`;
    const relBuf = zipEntries.get(relPath);
    const ridToMedia = relBuf ? parseXmlRelationships(decoder.decode(relBuf), 'xl/drawings') : {};

    const dXml = decoder.decode(entryBuf);
    const ancMap: Record<number, string[]> = {};
    const ancRe = /<(?:\w+:)?(?:twoCellAnchor|oneCellAnchor)\b[\s\S]*?<\/(?:\w+:)?(?:twoCellAnchor|oneCellAnchor)>/g;
    let am: RegExpExecArray | null;
    while ((am = ancRe.exec(dXml))) {
      const blk = am[0];
      const rowM = blk.match(/<(?:\w+:)?from>[\s\S]*?<(?:\w+:)?row>(\d+)<\/(?:\w+:)?row>/);
      const embM = blk.match(/(?:\w+:)?embed="([^"]+)"/i);
      if (rowM && embM && ridToMedia[embM[1]]) {
        const row1Based = parseInt(rowM[1], 10) + 1;
        const url = await getThumb(ridToMedia[embM[1]]);
        if (url) {
          if (!ancMap[row1Based]) ancMap[row1Based] = [];
          if (!ancMap[row1Based].includes(url)) ancMap[row1Based].push(url);
        }
      }
    }
    rowImagesByDrawingPath[entryName] = ancMap;
  }

  // 2b. Map exact sheetName -> xl/worksheets/sheetK.xml -> drawingM.xml via workbook.xml + workbook.xml.rels
  const sheetXmlToDrawing: Record<string, string> = {};
  for (const [entryName, relBuf] of zipEntries.entries()) {
    const sm = entryName.match(/^xl\/worksheets\/_rels\/(sheet\d+\.xml)\.rels$/i);
    if (!sm) continue;
    const sheetXmlPath = `xl/worksheets/${sm[1]}`;
    const relMap = parseXmlRelationships(decoder.decode(relBuf), 'xl/worksheets');
    const drTarget = Object.values(relMap).find((t) => /^xl\/drawings\/drawing\d+\.xml$/i.test(t));
    if (drTarget) {
      sheetXmlToDrawing[sheetXmlPath] = drTarget;
    }
  }

  const sheetNameToRowImgsList: Record<string, Record<number, string[]>> = {};
  const wbXmlBuf = zipEntries.get('xl/workbook.xml');
  const wbRelsBuf = zipEntries.get('xl/_rels/workbook.xml.rels');
  if (wbXmlBuf && wbRelsBuf) {
    const wbXml = decoder.decode(wbXmlBuf);
    const wbRels = parseXmlRelationships(decoder.decode(wbRelsBuf), 'xl');
    const sheetTagRe = /<(?:\w+:)?sheet\b[^>]*>/gi;
    let stm: RegExpExecArray | null;
    while ((stm = sheetTagRe.exec(wbXml))) {
      const tag = stm[0];
      const nmM = tag.match(/\bname="([^"]+)"/i);
      const ridM = tag.match(/\br:id="([^"]+)"/i) || tag.match(/\bid="([^"]+)"/i);
      if (nmM && ridM && wbRels[ridM[1]]) {
        const decodedName = nmM[1]
          .replace(/&amp;/g, '&')
          .replace(/&lt;/g, '<')
          .replace(/&gt;/g, '>')
          .replace(/&quot;/g, '"')
          .replace(/&apos;/g, "'");
        const drPath = sheetXmlToDrawing[wbRels[ridM[1]]];
        if (drPath && rowImagesByDrawingPath[drPath]) {
          sheetNameToRowImgsList[decodedName] = rowImagesByDrawingPath[drPath];
        }
      }
    }
  }

  // 3. Parse cell matrices + relevant formulas (SUM / DISPIMG / cached ID_...) with SheetJS
  const wb = XLSX.read(ab, { type: 'array', cellFormula: true });
  const sheets: ClientParsedSheet[] = wb.SheetNames.map((sheetName, sIdx) => {
    const ws = wb.Sheets[sheetName];
    const rows = XLSX.utils.sheet_to_json<any[]>(ws, { header: 1, defval: '' }).slice(0, 600);
    const formulas: Record<string, string> = {};
    const range = ws['!ref'] ? XLSX.utils.decode_range(ws['!ref']) : null;
    if (range) {
      const maxR = Math.min(range.e.r, 600);
      const maxC = Math.min(range.e.c, 34);
      for (let r = range.s.r; r <= maxR; r++) {
        for (let c = range.s.c; c <= maxC; c++) {
          const cell = ws[XLSX.utils.encode_cell({ r, c })];
          if (!cell) continue;
          const fStr = cell.f ? String(cell.f) : '';
          const vStr = cell.v !== undefined && cell.v !== null ? String(cell.v) : '';
          const combined = fStr && vStr && fStr !== vStr ? `${fStr} ${vStr}` : fStr || vStr;
          if (combined && (/SUM\s*\(/i.test(fStr) || /DISPIMG|ID_[A-Za-z0-9_]{6,}/i.test(combined))) {
            formulas[`${r}:${c}`] = combined;
          }
        }
      }
    }
    const fallbackSheetXml = `xl/worksheets/sheet${sIdx + 1}.xml`;
    const fallbackDr = sheetXmlToDrawing[fallbackSheetXml];
    const rowImgsList =
      sheetNameToRowImgsList[sheetName] ||
      ( !wbXmlBuf && fallbackDr ? rowImagesByDrawingPath[fallbackDr] : undefined ) ||
      {};
    const rowImages: Record<number, string> = {};
    for (const [rk, arr] of Object.entries(rowImgsList)) {
      if (Array.isArray(arr) && arr[0]) rowImages[Number(rk)] = arr[0];
    }
    return {
      sheetName,
      rows,
      formulas,
      rowImages,
      rowImagesList: rowImgsList,
    };
  });

  return {
    fileName: file.name,
    sheets,
    dispimgById,
    extractedImagesCount,
  };
}
