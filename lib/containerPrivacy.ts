/**
 * Public container privacy helpers (zero SUNDAYKITE encoding).
 * - Plain container numbers/aliases (e.g. USSI-371, USSI-333) and KS-29 Air batch
 *   codes (e.g. 25DEC26-01, DEC 26 01, ...-AIR) are preserved on public tracking links
 *   and responses, along with status placeholders (Pending, N/A, In Warehouse, etc.).
 * - Actual 11-character carrier ISO serials (e.g. CMAU9267456) and shipping line names
 *   stay hidden from public output.
 */

export function isKs29PublicAirBatchCode(code?: string | null): boolean {
  const s = String(code || '').trim();
  if (!s) return false;
  return (
    /^\d{2}(?:JAN|FEB|MAR|APR|MAY|JUN|JUL|AUG|SEP|OCT|NOV|DEC)\d{2}-\d{1,}$/i.test(s) ||
    /^(?:JAN|FEB|MAR|APR|MAY|JUN|JUL|AUG|SEP|OCT|NOV|DEC)[\s\-_]*\d{2}[\s\-_]*\d{2,}$/i.test(s) ||
    /-AIR$/i.test(s)
  );
}

/**
 * Detects if a public/external user is trying to search by raw internal container number
 * (e.g., "USSI-301", "USSI 102", "USSI104", or short 2-4 digit container number like "301").
 */
export function isRawInternalContainerQuery(query: string): boolean {
  const q = String(query || '').trim().toUpperCase();
  if (!q) return false;
  if (isKs29PublicAirBatchCode(q)) return false;
  if (/^USSI[\s\-_]?\d{1,5}$/i.test(q)) return true;
  if (/^[A-Z]{2,5}[\s\-_]?\d{2,4}$/.test(q) && !/^RNF/i.test(q)) return true;
  if (/^\d{2,4}$/.test(q)) return true;
  return false;
}

/**
 * Sanitizes a container number for public display (zero SUNDAYKITE encoding).
 * - Preserves empty / "Pending" / "N/A" / "In Warehouse" placeholders.
 * - Preserves and normalizes KS-29 Air batch codes (e.g. 25DEC26-01).
 * - Hides 11-character carrier ISO serials (e.g. CMAU9267456) -> returns "".
 * - Strips shipping line names and returns plain container aliases (e.g. USSI-371).
 */
export function maskContainerForPublic(internalContainerNo: string | null | undefined): string {
  const raw = String(internalContainerNo || '').trim();
  if (!raw) return '';
  if (/^(pending|n\/a|none|unassigned|in\s*warehouse|tbd|-|—)$/i.test(raw)) return raw;
  const ks29DailyMatch = raw.match(/^(\d{2})(JAN|FEB|MAR|APR|MAY|JUN|JUL|AUG|SEP|OCT|NOV|DEC)(\d{2})-(\d{1,})$/i);
  if (ks29DailyMatch) {
    return `${ks29DailyMatch[1]}${ks29DailyMatch[2].toUpperCase()}${ks29DailyMatch[3]}-${ks29DailyMatch[4].padStart(2, '0')}`;
  }
  const ks29Match = raw.match(/^(JAN|FEB|MAR|APR|MAY|JUN|JUL|AUG|SEP|OCT|NOV|DEC)[\s\-_]*(\d{2})[\s\-_]*(\d{2,})$/i);
  if (ks29Match) {
    return `${ks29Match[1].toUpperCase()} ${ks29Match[2]} ${ks29Match[3].padStart(2, '0')}`;
  }
  if (/-AIR$/i.test(raw)) return raw.toUpperCase();
  if (/^[A-Z]{4}\d{7}$/i.test(raw.replace(/[\s\-_]+/g, ''))) return '';
  const cleaned = raw
    .replace(/\s*\(\s*(?:COSCO|MSC|MAERSK|CMA\s*CGM|EVERGREEN|ONE|HAPAG(?:-LLOYD)?|ZIM|HMM|YANG\s*MING|WAN\s*HAI|PIL|K\s*LINE|APL|OOCL|HYUNDAI|SEALAND)[^)]*\)/gi, '')
    .replace(/\s*\(\s*(?:shipping\s*line|line|carrier)[^)]*\)/gi, '')
    .replace(/\b(?:COSCO|MSC|MAERSK|CMA\s*CGM|EVERGREEN|ONE|HAPAG(?:-LLOYD)?|ZIM|HMM|YANG\s*MING|WAN\s*HAI|PIL|K\s*LINE|APL|OOCL|HYUNDAI|SEALAND)\b/gi, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned) return '';
  if (/^[A-Z]{4}\d{7}$/i.test(cleaned.replace(/[\s\-_]+/g, ''))) return '';
  return cleaned;
}
