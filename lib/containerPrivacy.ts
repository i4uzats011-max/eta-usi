/**
 * Public container privacy helpers (zero SUNDAYKITE encoding).
 * - Internal container aliases (e.g. USSI-301, USSI-102) and carrier ISO serials
 *   are hidden on all public endpoints and public views.
 * - KS-29 Air batch codes (e.g. 25DEC26-01, DEC 26 01, ...-AIR) and status
 *   placeholders (Pending, N/A, In Warehouse, etc.) are preserved.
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
 * Hides internal container numbers on public/external responses.
 * Preserves empty / "Pending" / "N/A" / "In Warehouse" placeholders and KS-29 Air batch codes.
 * Returns "" for any internal container alias (e.g. USSI-301) or carrier ISO number.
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
  return '';
}
