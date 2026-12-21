import fs from 'fs';
import path from 'path';
import * as XLSX from 'xlsx';

export interface VipWhatsappAttachment {
  fileName: string;
  filePath: string;
  originalName: string;
  mimeType: string;
  caption: string;
  renderJpgHtml?: string;
  renderPngHtml?: string;
  renderPdfHtml?: string;
}

const DATA_DIR = path.join(process.cwd(), 'ml_customs', 'data');
const MEDIA_DIR = path.join(DATA_DIR, 'whatsapp_media');
const MEDIA_INDEX_PATH = path.join(DATA_DIR, 'whatsapp_media_index.json');

function safeSlug(raw: string): string {
  return (
    String(raw || 'report')
      .replace(/[^a-zA-Z0-9_-]+/g, '_')
      .replace(/^_+|_+$/g, '')
      .slice(0, 36) || 'report'
  );
}

function pdfAsciiEscape(text: string): string {
  // Standard PDF Type1 Helvetica supports printable ASCII cleanly; transliterate common punctuation/symbols safely
  const ascii = String(text || '')
    .replace(/[₹]/g, 'INR ')
    .replace(/[•·]/g, '-')
    .replace(/[→]/g, '->')
    .replace(/[“”]/g, '"')
    .replace(/[‘’]/g, "'")
    .replace(/[^\x20-\x7E]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return ascii.replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)');
}

function wrapLine(text: string, maxChars: number): string[] {
  const clean = String(text || '').replace(/\s+/g, ' ').trim();
  if (!clean) return [];
  if (clean.length <= maxChars) return [clean];
  const out: string[] = [];
  let rem = clean;
  while (rem.length > maxChars) {
    let splitAt = rem.lastIndexOf(' ', maxChars);
    if (splitAt < Math.floor(maxChars * 0.45)) splitAt = maxChars;
    out.push(rem.slice(0, splitAt).trim());
    rem = rem.slice(splitAt).trim();
  }
  if (rem) out.push(rem);
  return out;
}

/**
 * Pure zero-dependency PDF 1.4 multi-page report builder (Helvetica, A4 portrait).
 * Guaranteed valid across WhatsApp mobile, Chrome, Adobe Reader, and iOS Preview.
 */
export function buildValidPdfBuffer(title: string, subtitle: string, lines: string[]): Buffer {
  const wrapped: string[] = [];
  for (const rawLine of lines) {
    for (const part of wrapLine(rawLine, 92)) {
      wrapped.push(part);
    }
  }
  if (wrapped.length === 0) wrapped.push('No records found.');

  const linesPerPage = 48;
  const pageChunks: string[][] = [];
  for (let i = 0; i < wrapped.length; i += linesPerPage) {
    pageChunks.push(wrapped.slice(i, i + linesPerPage));
  }

  // PDF Object numbering:
  // 1 = Catalog, 2 = Pages, 3 = Font Helvetica, 4 = Font Helvetica-Bold
  // For each page k (0..N-1): pageObj = 5 + k*2, contentObj = 6 + k*2
  const objects: string[] = [];
  const pageIds: number[] = [];
  for (let k = 0; k < pageChunks.length; k++) {
    pageIds.push(5 + k * 2);
  }

  objects[1] = '<< /Type /Catalog /Pages 2 0 R >>';
  objects[2] = `<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(' ')}] /Count ${pageIds.length} >>`;
  objects[3] = '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>';
  objects[4] = '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold >>';

  for (let k = 0; k < pageChunks.length; k++) {
    const pageObjId = 5 + k * 2;
    const contentObjId = 6 + k * 2;
    const ops: string[] = [];
    ops.push('BT');
    ops.push('/F2 13 Tf');
    ops.push('40 806 Td');
    ops.push(`(${pdfAsciiEscape(title)}) Tj`);
    ops.push('/F1 9 Tf');
    ops.push('0 -16 Td');
    ops.push(`(${pdfAsciiEscape(`${subtitle}  |  Page ${k + 1} of ${pageChunks.length}`)}) Tj`);
    ops.push('0 -12 Td');
    ops.push(`(${pdfAsciiEscape('-'.repeat(94))}) Tj`);
    ops.push('/F1 8.5 Tf');
    for (const ln of pageChunks[k]) {
      ops.push('0 -14 Td');
      ops.push(`(${pdfAsciiEscape(ln)}) Tj`);
    }
    ops.push('ET');
    const streamStr = ops.join('\n');
    const streamLen = Buffer.byteLength(streamStr, 'utf-8');
    objects[pageObjId] =
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> /Contents ${contentObjId} 0 R >>`;
    objects[contentObjId] = `<< /Length ${streamLen} >>\nstream\n${streamStr}\nendstream`;
  }

  const parts: string[] = ['%PDF-1.4\n'];
  const offsets: number[] = [0];
  let bytePos = Buffer.byteLength(parts[0], 'utf-8');

  for (let id = 1; id < objects.length; id++) {
    offsets[id] = bytePos;
    const chunk = `${id} 0 obj\n${objects[id]}\nendobj\n`;
    parts.push(chunk);
    bytePos += Buffer.byteLength(chunk, 'utf-8');
  }

  const xrefPos = bytePos;
  const xrefLines = [`xref\n0 ${objects.length}\n`, '0000000000 65535 f \n'];
  for (let id = 1; id < objects.length; id++) {
    xrefLines.push(`${String(offsets[id]).padStart(10, '0')} 00000 n \n`);
  }
  const trailer = `trailer\n<< /Size ${objects.length} /Root 1 0 R >>\nstartxref\n${xrefPos}\n%%EOF\n`;
  parts.push(xrefLines.join(''), trailer);
  return Buffer.from(parts.join(''), 'utf-8');
}

export function generateVipExcelReport(params: {
  title: string;
  filePrefix: string;
  rows: Array<Record<string, any>>;
  caption?: string;
}): VipWhatsappAttachment | null {
  try {
    if (!Array.isArray(params.rows) || params.rows.length === 0) return null;
    fs.mkdirSync(MEDIA_DIR, { recursive: true });
    const ts = Date.now();
    const slug = safeSlug(params.filePrefix || params.title);
    const fileName = `vip_${slug}_${ts}.xlsx`;
    const filePath = path.join(MEDIA_DIR, fileName);

    const wb = XLSX.utils.book_new();
    const ws = XLSX.utils.json_to_sheet(params.rows);
    const colKeys = Object.keys(params.rows[0] || {});
    ws['!cols'] = colKeys.map((k) => {
      const maxValLen = params.rows.slice(0, 60).reduce((mx, r) => Math.max(mx, String(r?.[k] ?? '').length), k.length);
      return { wch: Math.max(10, Math.min(36, maxValLen + 4)) };
    });
    XLSX.utils.book_append_sheet(wb, ws, safeSlug(params.title).slice(0, 28) || 'Report');
    // Use XLSX.write buffer + fs.writeFileSync so Next.js standalone/webpack bundles always write cleanly
    const xlsxBuf = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }) as Buffer;
    fs.writeFileSync(filePath, xlsxBuf);

    return {
      fileName,
      filePath,
      originalName: `${slug}.xlsx`,
      mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      caption: params.caption || `${params.title} (${params.rows.length} rows) - Excel`,
    };
  } catch {
    return null;
  }
}

export function generateVipPdfReport(params: {
  title: string;
  subtitle?: string;
  filePrefix: string;
  rows: Array<Record<string, any>>;
  summaryLines?: string[];
  caption?: string;
}): VipWhatsappAttachment | null {
  try {
    const hasRows = Array.isArray(params.rows) && params.rows.length > 0;
    const hasSummary = Array.isArray(params.summaryLines) && params.summaryLines.length > 0;
    if (!hasRows && !hasSummary) return null;
    fs.mkdirSync(MEDIA_DIR, { recursive: true });
    const ts = Date.now();
    const slug = safeSlug(params.filePrefix || params.title);
    const fileName = `vip_${slug}_${ts}.pdf`;
    const filePath = path.join(MEDIA_DIR, fileName);

    const lines: string[] = [];
    if (hasSummary) {
      for (const s of params.summaryLines!) lines.push(s);
      lines.push('');
    }
    if (hasRows) {
      params.rows.slice(0, 180).forEach((r, idx) => {
        const parts = Object.entries(r)
          .filter(([, v]) => v !== undefined && v !== null && String(v).trim() !== '' && String(v).trim() !== '-')
          .map(([k, v]) => `${k}: ${String(v).trim()}`);
        lines.push(`${idx + 1}. ${parts.join(' | ')}`);
      });
    }

    const istStamp = new Date(Date.now() + 5.5 * 3600 * 1000).toISOString().replace('T', ' ').slice(0, 16) + ' IST';
    const buf = buildValidPdfBuffer(
      params.title,
      params.subtitle || `US International Logistics | Generated ${istStamp}`,
      lines,
    );
    fs.writeFileSync(filePath, buf);

    const renderPdfHtml = buildCleanSpreadsheetReportHtml({
      title: params.title,
      subtitle: params.subtitle || `US International Logistics | Generated ${istStamp}`,
      rows: params.rows || [],
      summaryLines: params.summaryLines || [],
      maxRows: 180,
      forPdf: true,
    });

    return {
      fileName,
      filePath,
      originalName: `${slug}.pdf`,
      mimeType: 'application/pdf',
      caption: params.caption || `${params.title} - PDF`,
      renderPdfHtml,
    };
  } catch {
    return null;
  }
}

function escapeHtml(s: string): string {
  return String(s || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function buildCleanSpreadsheetReportHtml(params: {
  title: string;
  subtitle: string;
  rows: Array<Record<string, any>>;
  summaryLines?: string[];
  maxRows?: number;
  forPdf?: boolean;
}): string {
  const hasRows = Array.isArray(params.rows) && params.rows.length > 0;
  const hasSummary = Array.isArray(params.summaryLines) && params.summaryLines.length > 0;
  const allHeaders = hasRows ? Object.keys(params.rows[0]) : [];
  // Drop completely empty or redundant columns to keep mobile JPG / landscape PDF crisp and wide
  const isEtaTableLayout = allHeaders.includes('Receipt') && allHeaders.includes('Goods') && (allHeaders.includes('Date') || allHeaders.includes('Carton'));
  const headers = allHeaders
    .filter((h) => isEtaTableLayout || h !== 'Container' || new Set(params.rows.map((r) => String(r[h] ?? ''))).size > 1)
    .filter((h) => h !== 'SubMarka' || params.rows.some((r) => String(r[h] ?? '').trim() && String(r[h]).trim() !== '-'))
    .slice(0, 10);

  const numericCols = new Set(['CTN', 'Carton', 'TotalCTN', 'RemainingCTN', 'WeightKG', 'Weight', 'CBM']);
  const totals: Record<string, number> = {};
  if (hasRows) {
    for (const h of headers) {
      if (numericCols.has(h)) {
        totals[h] = params.rows.reduce((sum, r) => sum + (Number(r[h]) || 0), 0);
      }
    }
  }

  const displayRows = hasRows ? params.rows.slice(0, params.maxRows || 90) : [];
  // Build clean human-readable KPI pills at the top (NEVER dump raw internal key=value or duplicate item lines!)
  const kpiPills: Array<{ label: string; value: string }> = [];
  if (hasRows) {
    kpiPills.push({ label: 'Total Rows', value: String(params.rows.length) });
    const ctnSum = totals['CTN'] ?? totals['Carton'] ?? totals['TotalCTN'];
    if (ctnSum !== undefined && ctnSum > 0) kpiPills.push({ label: 'Total CTN', value: String(Math.round(ctnSum)) });
    if (totals['RemainingCTN'] !== undefined && totals['RemainingCTN'] > 0) {
      kpiPills.push({ label: 'Available CTN', value: String(Math.round(totals['RemainingCTN'])) });
    }
    const wtSum = totals['WeightKG'] ?? totals['Weight'];
    if (wtSum !== undefined && wtSum > 0) {
      kpiPills.push({ label: 'Total Weight', value: `${wtSum.toFixed(1)} KG` });
    }
    if (totals['CBM'] !== undefined && totals['CBM'] > 0) {
      kpiPills.push({ label: 'Total CBM', value: `${totals['CBM'].toFixed(2)} CBM` });
    }
  }
  const cleanSummaryNotes = (params.summaryLines || [])
    .map((l) => String(l || '').trim())
    .filter((l) => l && !l.includes('\n') && !/^\s*\[|ISO=|TotalReceipts=|MatchedReceipts=/i.test(l) && l.length <= 160)
    .slice(0, 2);

  const summaryHtml =
    kpiPills.length > 0 || cleanSummaryNotes.length > 0
      ? `<div class="kpi-bar">${kpiPills
          .map((p) => `<div class="kpi"><span class="kpi-l">${escapeHtml(p.label)}</span><span class="kpi-v">${escapeHtml(p.value)}</span></div>`)
          .join('')}${cleanSummaryNotes
          .map((n) => `<div class="kpi note"><span class="kpi-v">${escapeHtml(n)}</span></div>`)
          .join('')}</div>`
      : '';

  const totalCells = headers
    .map((h, i) => {
      if (i === 0) return `<td class="tot-lbl">TOTAL (${params.rows.length})</td>`;
      if (h in totals) {
        const val =
          h === 'CBM'
            ? totals[h].toFixed(2)
            : h === 'WeightKG' || h === 'Weight'
            ? totals[h].toFixed(1)
            : String(Math.round(totals[h]));
        return `<td class="num tot-val">${escapeHtml(val)}</td>`;
      }
      return `<td></td>`;
    })
    .join('');

  const tableHtml = hasRows
    ? `<table><thead><tr><th class="num">#</th>${headers
        .map((h) => `<th class="${numericCols.has(h) ? 'num' : ''}">${escapeHtml(h)}</th>`)
        .join('')}</tr></thead><tbody>${displayRows
        .map(
          (r, idx) =>
            `<tr><td class="num idx">${idx + 1}</td>${headers
              .map((h) => {
                const raw = r[h];
                const txt =
                  raw === undefined || raw === null || String(raw).trim() === ''
                    ? '-'
                    : h === 'CBM' && !isNaN(Number(raw))
                    ? Number(raw).toFixed(2)
                    : (h === 'WeightKG' || h === 'Weight') && !isNaN(Number(raw))
                    ? Number(raw).toFixed(1)
                    : String(raw);
                return `<td class="${numericCols.has(h) ? 'num' : ''}">${escapeHtml(txt)}</td>`;
              })
              .join('')}</tr>`,
        )
        .join('')}</tbody><tfoot><tr><td class="num tot-lbl">-</td>${totalCells}</tr></tfoot></table>`
    : '';

  const pageCss = params.forPdf
    ? '@page{size:A4 landscape;margin:8mm;} body{width:auto;padding:8px;}'
    : 'body{width:1240px;padding:20px;}';

  return `<!doctype html><html><head><meta charset="utf-8"><style>
    * { box-sizing: border-box; }
    ${pageCss}
    body { margin:0; font-family: "Segoe UI", Arial, Helvetica, sans-serif; background:#f1f5f9; color:#0f172a; }
    .card { background:#ffffff; border:1px solid #cbd5e1; border-radius:10px; overflow:hidden; box-shadow:0 2px 8px rgba(15,23,42,0.06); }
    .hdr { background:#065f46; color:#ffffff; padding:14px 18px; display:flex; justify-content:space-between; align-items:center; }
    .hdr h1 { margin:0; font-size:20px; font-weight:700; letter-spacing:0.2px; }
    .hdr .sub { font-size:12px; color:#d1fae5; margin-top:3px; }
    .hdr .badge { background:#047857; border:1px solid #34d399; padding:5px 10px; border-radius:6px; font-size:12px; font-weight:700; white-space:nowrap; }
    .body { padding:14px 16px 18px; }
    .kpi-bar { display:flex; flex-wrap:wrap; gap:8px; margin-bottom:12px; }
    .kpi { background:#ecfdf5; border:1px solid #a7f3d0; border-radius:8px; padding:6px 12px; display:flex; align-items:baseline; gap:6px; }
    .kpi.note { background:#f8fafc; border-color:#cbd5e1; }
    .kpi-l { font-size:11px; color:#047857; font-weight:600; text-transform:uppercase; letter-spacing:0.3px; }
    .kpi-v { font-size:13px; color:#064e3b; font-weight:700; }
    table { width:100%; border-collapse:collapse; font-size:12px; background:#ffffff; }
    thead { display: table-header-group; }
    tr { page-break-inside: avoid; }
    th { background:#0f172a; color:#f8fafc; text-align:left; padding:8px 8px; border:1px solid #334155; font-weight:700; font-size:11.5px; white-space:nowrap; }
    td { padding:6.5px 8px; border:1px solid #cbd5e1; color:#0f172a; vertical-align:top; word-break:break-word; }
    tbody tr:nth-child(even) td { background:#f8fafc; }
    td.idx { color:#475569; font-weight:600; width:30px; }
    th.num, td.num { text-align:right; white-space:nowrap; font-variant-numeric:tabular-nums; }
    tfoot td { background:#ecfdf5 !important; border-top:2px solid #065f46; font-weight:700; color:#064e3b; padding:8px; }
    .tot-lbl { text-align:left !important; }
    .foot { margin-top:8px; font-size:10.5px; color:#64748b; text-align:right; }
  </style></head><body><div class="card"><div class="hdr"><div><h1>${escapeHtml(
    params.title,
  )}</h1><div class="sub">${escapeHtml(params.subtitle)}</div></div><div class="badge">US INTERNATIONAL LOGISTICS</div></div><div class="body">${summaryHtml}${tableHtml}<div class="foot">Showing ${displayRows.length} of ${params.rows.length} rows | VIP Official Report</div></div></div></body></html>`;
}

export function generateVipJpgReportSpec(params: {
  title: string;
  subtitle?: string;
  filePrefix: string;
  rows: Array<Record<string, any>>;
  summaryLines?: string[];
  caption?: string;
}): VipWhatsappAttachment | null {
  try {
    const hasRows = Array.isArray(params.rows) && params.rows.length > 0;
    const hasSummary = Array.isArray(params.summaryLines) && params.summaryLines.length > 0;
    if (!hasRows && !hasSummary) return null;
    fs.mkdirSync(MEDIA_DIR, { recursive: true });
    const ts = Date.now();
    const slug = safeSlug(params.filePrefix || params.title);
    const fileName = `vip_${slug}_${ts}.jpg`;
    const filePath = path.join(MEDIA_DIR, fileName);

    const istStamp = new Date(Date.now() + 5.5 * 3600 * 1000).toISOString().replace('T', ' ').slice(0, 16) + ' IST';
    const html = buildCleanSpreadsheetReportHtml({
      title: params.title,
      subtitle: params.subtitle || `US International Logistics | Generated ${istStamp}`,
      rows: params.rows || [],
      summaryLines: params.summaryLines || [],
      maxRows: 90,
      forPdf: false,
    });

    return {
      fileName,
      filePath,
      originalName: `${slug}.jpg`,
      mimeType: 'image/jpeg',
      caption: params.caption || `${params.title} - JPG`,
      renderJpgHtml: html,
    };
  } catch {
    return null;
  }
}

export function generateVipPngReportSpec(params: {
  title: string;
  subtitle?: string;
  filePrefix: string;
  rows: Array<Record<string, any>>;
  summaryLines?: string[];
  caption?: string;
}): VipWhatsappAttachment | null {
  try {
    const hasRows = Array.isArray(params.rows) && params.rows.length > 0;
    const hasSummary = Array.isArray(params.summaryLines) && params.summaryLines.length > 0;
    if (!hasRows && !hasSummary) return null;
    fs.mkdirSync(MEDIA_DIR, { recursive: true });
    const ts = Date.now();
    const slug = safeSlug(params.filePrefix || params.title);
    const fileName = `vip_${slug}_${ts}.png`;
    const filePath = path.join(MEDIA_DIR, fileName);

    const istStamp = new Date(Date.now() + 5.5 * 3600 * 1000).toISOString().replace('T', ' ').slice(0, 16) + ' IST';
    const html = buildCleanSpreadsheetReportHtml({
      title: params.title,
      subtitle: params.subtitle || `US International Logistics | Generated ${istStamp}`,
      rows: params.rows || [],
      summaryLines: params.summaryLines || [],
      maxRows: 90,
      forPdf: false,
    });

    return {
      fileName,
      filePath,
      originalName: `${slug}.png`,
      mimeType: 'image/png',
      caption: params.caption || `${params.title} - PNG`,
      renderPngHtml: html,
    };
  } catch {
    return null;
  }
}

export function findDownloadedWhatsappMediaForVip(params: {
  tokens: string[];
  rawQuery?: string;
  maxFiles?: number;
}): VipWhatsappAttachment[] {
  const out: VipWhatsappAttachment[] = [];
  const cleanTokens = Array.from(
    new Set(
      (params.tokens || [])
        .map((t) => String(t || '').trim().toLowerCase())
        .filter((t) => t.length >= 3),
    ),
  );
  if (cleanTokens.length === 0) return out;

  try {
    if (!fs.existsSync(MEDIA_INDEX_PATH)) return out;
    const raw = JSON.parse(fs.readFileSync(MEDIA_INDEX_PATH, 'utf-8'));
    if (!Array.isArray(raw)) return out;
    const maxFiles = Math.max(1, Math.min(4, params.maxFiles || 3));
    const seen = new Set<string>();

    for (let i = raw.length - 1; i >= 0 && out.length < maxFiles; i--) {
      const m = raw[i];
      if (!m || !m.fileName) continue;
      const safe = path.basename(String(m.fileName));
      if (seen.has(safe)) continue;
      const fullPath = path.join(MEDIA_DIR, safe);
      if (!fs.existsSync(fullPath)) continue;

      const haystack = `${m.chatKey || ''} ${m.senderPhone || ''} ${m.originalName || ''} ${m.fileName || ''} ${m.caption || ''} ${m.extractedSummary || ''}`.toLowerCase();
      const hayNorm = haystack.replace(/[-_ ]+/g, '');
      const matched = cleanTokens.some((tok) => {
        const tokNorm = tok.replace(/[-_ ]+/g, '');
        return haystack.includes(tok) || (tokNorm.length >= 4 && hayNorm.includes(tokNorm));
      });
      if (matched) {
        seen.add(safe);
        out.push({
          fileName: safe,
          filePath: fullPath,
          originalName: String(m.originalName || safe),
          mimeType: String(m.mimeType || 'application/octet-stream'),
          caption: `Chat: ${m.chatKey || 'WhatsApp'} | ${m.originalName || safe}`,
        });
      }
    }
  } catch {
    // non-fatal media lookup
  }
  return out;
}
