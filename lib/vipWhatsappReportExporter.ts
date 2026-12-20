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
    ws['!cols'] = colKeys.map((k) => ({ wch: Math.max(12, Math.min(34, k.length + 8)) }));
    XLSX.utils.book_append_sheet(wb, ws, safeSlug(params.title).slice(0, 28) || 'Report');
    XLSX.writeFile(wb, filePath);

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

    return {
      fileName,
      filePath,
      originalName: `${slug}.pdf`,
      mimeType: 'application/pdf',
      caption: params.caption || `${params.title} - PDF`,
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

    const headers = hasRows ? Object.keys(params.rows[0]).slice(0, 10) : [];
    const istStamp = new Date(Date.now() + 5.5 * 3600 * 1000).toISOString().replace('T', ' ').slice(0, 16) + ' IST';
    const summaryHtml = hasSummary
      ? `<div class="summary">${params.summaryLines!.map((l) => `<div>${escapeHtml(l)}</div>`).join('')}</div>`
      : '';
    const tableHtml = hasRows
      ? `<table><thead><tr><th>#</th>${headers.map((h) => `<th>${escapeHtml(h)}</th>`).join('')}</tr></thead><tbody>${params.rows
          .slice(0, 75)
          .map(
            (r, idx) =>
              `<tr><td>${idx + 1}</td>${headers.map((h) => `<td>${escapeHtml(String(r[h] ?? '-'))}</td>`).join('')}</tr>`,
          )
          .join('')}</tbody></table>`
      : '';
    const html = `<!doctype html><html><head><meta charset="utf-8"><style>
      body{margin:0;padding:24px;font-family:Arial,sans-serif;background:#0f172a;color:#f8fafc;width:1120px;}
      .card{background:#1e293b;border:1px solid #334155;border-radius:14px;padding:20px;}
      h1{margin:0 0 4px;font-size:20px;color:#34d399;}
      .sub{font-size:12px;color:#94a3b8;margin-bottom:14px;}
      .summary{background:#0f172a;border:1px solid #334155;border-radius:10px;padding:10px 12px;margin-bottom:14px;font-size:12px;line-height:1.5;color:#e2e8f0;}
      table{width:100%;border-collapse:collapse;font-size:11px;background:#0f172a;}
      th{background:#065f46;color:#ecfdf5;text-align:left;padding:7px 8px;border:1px solid #1e293b;}
      td{padding:6px 8px;border:1px solid #1e293b;color:#e2e8f0;word-break:break-word;}
      tr:nth-child(even) td{background:#111c2e;}
    </style></head><body><div class="card"><h1>${escapeHtml(params.title)}</h1><div class="sub">${escapeHtml(
      params.subtitle || `US International Logistics | ${istStamp}`,
    )}</div>${summaryHtml}${tableHtml}</div></body></html>`;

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
