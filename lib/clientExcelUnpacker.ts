'use client';

import * as XLSX from 'xlsx';

export interface ClientParsedSheet {
  sheetName: string;
  rows: any[][];
  formulas: Record<string, string>; // key: "r:c" -> formula string (only SUM / DISPIMG formulas)
  rowImages: Record<number, string>; // 1-based row -> compressed JPEG dataUrl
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

      // Only decompress XML/rels and media files we actually need for images!
      const needed =
        /^xl\/(media\/|drawings\/|cellimages\.xml|_rels\/cellimages\.xml\.rels|worksheets\/_rels\/sheet\d+\.xml\.rels)/i.test(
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
 * Compresses any raw Excel PNG/JPEG buffer into a crisp 220x220 JPEG thumbnail (~6-10 KB!)
 * using HTML5 Canvas so 100+ product images fit cleanly in < 1 MB!
 */
async function compressImageBytesToThumb(mediaName: string, data: Uint8Array): Promise<string> {
  const low = mediaName.toLowerCase();
  const mime = low.endsWith('.png') ? 'image/png' : low.endsWith('.webp') ? 'image/webp' : 'image/jpeg';
  const blob = new Blob([new Uint8Array(data)], { type: mime });
  const objUrl = URL.createObjectURL(blob);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = reject;
      el.src = objUrl;
    });
    const maxDim = 220;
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
    return canvas.toDataURL('image/jpeg', 0.72);
  } catch {
    return '';
  } finally {
    URL.revokeObjectURL(objUrl);
  }
}

/**
 * Unpacks an `.xlsx` / `.xlsm` File completely inside the browser:
 * - Extracts sheet cell matrices + SUM/DISPIMG formulas
 * - Extracts & compresses all embedded Excel product images to ~8 KB JPEG thumbnails
 * Result is typically 0.2 MB – 1.5 MB even for 80 MB supplier Excel workbooks!
 */
export async function unpackExcelFileInBrowser(file: File): Promise<ClientParsedWorkbook> {
  const ab = await file.arrayBuffer();
  const decoder = new TextDecoder('utf-8');
  const zipEntries = /\.xls[xm]?$/i.test(file.name) ? await extractZipEntriesInBrowser(ab) : new Map<string, Uint8Array>();

  const dispimgById: Record<string, string> = {};
  const rowImagesBySheetTarget: Record<string, Record<number, string>> = {};
  const thumbCache = new Map<string, string>();
  let extractedImagesCount = 0;

  const getThumb = async (mediaPath: string): Promise<string> => {
    if (thumbCache.has(mediaPath)) return thumbCache.get(mediaPath)!;
    const raw = zipEntries.get(mediaPath);
    if (!raw || raw.length <= 256) {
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
    const ciRels = decoder.decode(ciRelsBuf);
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
    const relXml = relBuf ? decoder.decode(relBuf) : '';
    const ridToMedia: Record<string, string> = {};
    const relRe = /Id="([^"]+)"[^>]*Target="([^"]+)"/g;
    let rm: RegExpExecArray | null;
    while ((rm = relRe.exec(relXml))) {
      const tgt = rm[2].replace(/^\.\.\//, 'xl/').replace(/^\/+/, '');
      ridToMedia[rm[1]] = tgt.startsWith('xl/') ? tgt : `xl/${tgt}`;
    }

    const dXml = decoder.decode(entryBuf);
    const ancMap: Record<number, string> = {};
    const ancRe = /<xdr:(?:twoCellAnchor|oneCellAnchor)[\s\S]*?<\/xdr:(?:twoCellAnchor|oneCellAnchor)>/g;
    let am: RegExpExecArray | null;
    while ((am = ancRe.exec(dXml))) {
      const blk = am[0];
      const rowM = blk.match(/<xdr:from>[\s\S]*?<xdr:row>(\d+)<\/xdr:row>/);
      const embM = blk.match(/r:embed="([^"]+)"/);
      if (rowM && embM && ridToMedia[embM[1]]) {
        const row1Based = parseInt(rowM[1], 10) + 1;
        if (!ancMap[row1Based]) {
          const url = await getThumb(ridToMedia[embM[1]]);
          if (url) ancMap[row1Based] = url;
        }
      }
    }
    rowImagesBySheetTarget[entryName] = ancMap;
  }

  // Map sheet index -> drawing row images
  const sheetToRowImgs: Record<number, Record<number, string>> = {};
  for (const [entryName, relBuf] of zipEntries.entries()) {
    const sm = entryName.match(/^xl\/worksheets\/_rels\/sheet(\d+)\.xml\.rels$/i);
    if (!sm) continue;
    const sheetIdx = parseInt(sm[1], 10) - 1;
    const relXml = decoder.decode(relBuf);
    const drM = relXml.match(/Target="([^"]*drawings\/drawing\d+\.xml)"/i);
    if (drM) {
      const drNorm = drM[1].replace(/^\.\.\//, 'xl/').replace(/^\/+/, '');
      const fullDr = drNorm.startsWith('xl/') ? drNorm : `xl/${drNorm}`;
      if (rowImagesBySheetTarget[fullDr]) {
        sheetToRowImgs[sheetIdx] = rowImagesBySheetTarget[fullDr];
      }
    }
  }

  // 3. Parse cell matrices + relevant formulas (SUM / DISPIMG) with SheetJS
  const wb = XLSX.read(ab, { type: 'array', cellFormula: true });
  const sheets: ClientParsedSheet[] = wb.SheetNames.map((sheetName, sIdx) => {
    const ws = wb.Sheets[sheetName];
    const rows = XLSX.utils.sheet_to_json<any[]>(ws, { header: 1, defval: '' }).slice(0, 600);
    const formulas: Record<string, string> = {};
    const range = ws['!ref'] ? XLSX.utils.decode_range(ws['!ref']) : null;
    if (range) {
      const maxR = Math.min(range.e.r, 600);
      const maxC = Math.min(range.e.c, 26);
      for (let r = range.s.r; r <= maxR; r++) {
        for (let c = range.s.c; c <= maxC; c++) {
          const cell = ws[XLSX.utils.encode_cell({ r, c })];
          const fStr = cell?.f ? String(cell.f) : '';
          if (fStr && (/SUM\s*\(/i.test(fStr) || /DISPIMG|ID_[A-Za-z0-9_]+/i.test(fStr))) {
            formulas[`${r}:${c}`] = fStr;
          }
        }
      }
    }
    return {
      sheetName,
      rows,
      formulas,
      rowImages: sheetToRowImgs[sIdx] || {},
    };
  });

  return {
    fileName: file.name,
    sheets,
    dispimgById,
    extractedImagesCount,
  };
}
