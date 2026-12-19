import fs from 'fs';
import os from 'os';
import path from 'path';
import zlib from 'zlib';
import crypto from 'crypto';
import { execFile } from 'child_process';
import { promisify } from 'util';

const execFileAsync = promisify(execFile);

export interface PdfExtractResult {
  text: string;
  method: 'pdftotext' | 'tesseract_ocr' | 'js_fallback';
  pageImagesOcred?: number;
}

/**
 * Pure-JS fallback PDF text extractor used when `poppler-utils` (`pdftotext`) is unavailable
 * (e.g., Windows dev workstation). Supports uncompressed and FlateDecode text streams.
 */
export function extractRoughTextFromPdfBuffer(pdfBuf: Buffer, maxChars = 24000): string {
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
        // plain text stream fallback
      }
    }
    const litRe = /\(([^()]{2,240})\)\s*Tj|\[([^\]]+)\]\s*TJ/g;
    let lm: RegExpExecArray | null;
    while ((lm = litRe.exec(decoded))) {
      const txt = (lm[1] || lm[2] || '').replace(/[()\\]/g, ' ').replace(/\s+/g, ' ').trim();
      if (txt) chunks.push(txt);
    }
  }
  return chunks.join('\n').slice(0, maxChars);
}

/**
 * Extracts text from a digital or scanned PDF buffer safely using:
 * 1) `pdftotext -layout` (`poppler-utils`) for selectable-text PDFs & tables,
 * 2) `pdftoppm` + `tesseract` OCR (up to first `maxOcrPages` pages) for scanned image PDFs,
 * 3) pure-JS zlib/stream extractor when OS PDF binaries are unavailable.
 */
export async function extractPdfTextWithFallback(
  pdfBuf: Buffer,
  options?: { maxChars?: number; runOcrIfEmpty?: boolean; maxOcrPages?: number },
): Promise<PdfExtractResult> {
  const maxChars = options?.maxChars ?? 24000;
  const runOcrIfEmpty = options?.runOcrIfEmpty !== false;
  const maxOcrPages = Math.max(1, Math.min(12, options?.maxOcrPages ?? 6));

  if (!Buffer.isBuffer(pdfBuf) || pdfBuf.length === 0) {
    return { text: '', method: 'js_fallback' };
  }

  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'eta-pdf-'));
  const pdfPath = path.join(workDir, `doc_${crypto.randomBytes(6).toString('hex')}.pdf`);

  try {
    fs.writeFileSync(pdfPath, pdfBuf);

    let extracted = '';
    let popplerWorked = false;
    try {
      const { stdout } = await execFileAsync(
        'pdftotext',
        ['-layout', '-nopgbrk', pdfPath, '-'],
        { timeout: 12000, maxBuffer: 8 * 1024 * 1024 },
      );
      popplerWorked = true;
      extracted = String(stdout || '').trim();
    } catch {
      // pdftotext binary unavailable or unsupported PDF
    }

    if (extracted.replace(/\s+/g, '').length >= 30) {
      return { text: extracted.slice(0, maxChars), method: 'pdftotext' };
    }

    // Scanned PDF fallback: render PNG pages and run local CPU Tesseract OCR
    if (runOcrIfEmpty && popplerWorked) {
      try {
        const imgPrefix = path.join(workDir, 'page');
        await execFileAsync(
          'pdftoppm',
          ['-png', '-r', '180', '-f', '1', '-l', String(maxOcrPages), pdfPath, imgPrefix],
          { timeout: 20000 },
        );
        const pageFiles = fs
          .readdirSync(workDir)
          .filter((f) => f.startsWith('page') && f.endsWith('.png'))
          .sort();

        if (pageFiles.length > 0) {
          const ocrParts: string[] = [];
          for (const pf of pageFiles) {
            const { stdout: ocrText } = await execFileAsync(
              'tesseract',
              [path.join(workDir, pf), 'stdout', '-l', 'eng', '--psm', '6'],
              { timeout: 15000, maxBuffer: 4 * 1024 * 1024 },
            ).catch(() => ({ stdout: '' }));
            if (ocrText?.trim()) {
              ocrParts.push(ocrText.trim());
            }
          }
          const combined = ocrParts.join('\n\n').trim();
          if (combined.length > extracted.length) {
            return {
              text: combined.slice(0, maxChars),
              method: 'tesseract_ocr',
              pageImagesOcred: pageFiles.length,
            };
          }
        }
      } catch {
        // tesseract / pdftoppm unavailable
      }
    }

    if (extracted) {
      return { text: extracted.slice(0, maxChars), method: 'pdftotext' };
    }
    return { text: extractRoughTextFromPdfBuffer(pdfBuf, maxChars), method: 'js_fallback' };
  } finally {
    try {
      fs.rmSync(workDir, { recursive: true, force: true });
    } catch {
      // ignore temp cleanup failure
    }
  }
}

/**
 * Extracts text from an image buffer (PNG/JPEG/WEBP) locally on CPU via Tesseract OCR.
 * Works completely offline on Linux VPS with zero external API dependencies.
 */
export async function extractTextFromImageBuffer(
  imgBuf: Buffer,
  options?: { maxChars?: number; lang?: string },
): Promise<string> {
  if (!Buffer.isBuffer(imgBuf) || imgBuf.length === 0) return '';
  const maxChars = options?.maxChars ?? 6000;
  const lang = options?.lang || 'eng';
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'eta-ocr-'));
  const imgPath = path.join(workDir, `img_${crypto.randomBytes(6).toString('hex')}.png`);
  try {
    fs.writeFileSync(imgPath, imgBuf);
    const { stdout } = await execFileAsync(
      'tesseract',
      [imgPath, 'stdout', '-l', lang, '--psm', '6'],
      { timeout: 12000, maxBuffer: 4 * 1024 * 1024 },
    );
    return String(stdout || '').replace(/\s+/g, ' ').trim().slice(0, maxChars);
  } catch {
    return '';
  } finally {
    try {
      fs.rmSync(workDir, { recursive: true, force: true });
    } catch {
      // ignore cleanup error
    }
  }
}
