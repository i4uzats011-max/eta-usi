/**
 * Date Utilities for Cargo Tracking
 * Parses receipt date (stored in `date` field in DB) in various formats (DD-MM-YY, DD/MM/YYYY, etc.)
 * Computes turnaround / days to deliver between Receipt Date and ETA.
 */

export function parseReceiptDate(dateStr?: string | number | null): Date | null {
  if (dateStr === null || dateStr === undefined) return null;
  const s = String(dateStr).trim();
  if (!s || s === "N/A") return null;

  // Format: Excel serial number (e.g. 45754)
  if (/^\d{5}$/.test(s) && Number(s) > 20000 && Number(s) < 80000) {
    const num = Number(s);
    const d = new Date((num - 25569) * 86400 * 1000);
    if (!isNaN(d.getTime())) return d;
  }

  // Format: (Ddd, )DD-MMM-YY or (Ddd, )DD-MMM-YYYY (e.g. Sat, 12-Sep-26 or 12-Sep-26)
  const dMmmYMatch = s.match(/^(?:[A-Za-z]{3},\s*)?(\d{1,2})[-/ ]([A-Za-z]{3})[-/ ](\d{2,4})$/);
  if (dMmmYMatch) {
    const day = parseInt(dMmmYMatch[1], 10);
    const mStr = dMmmYMatch[2].toLowerCase();
    const monthNames = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
    const month = monthNames.indexOf(mStr);
    if (month !== -1) {
      let year = parseInt(dMmmYMatch[3], 10);
      if (year < 100) year += 2000;
      const d = new Date(Date.UTC(year, month, day));
      if (!isNaN(d.getTime())) return d;
    }
  }

  // Format: (Ddd, )DD-MM-YY or DD-MM-YYYY or DD/MM/YY or DD/MM/YYYY (e.g. Sat, 12-09-26 or 12-09-26)
  const dmyMatch = s.match(/^(?:[A-Za-z]{3},\s*)?(\d{1,2})[-/.](\d{1,2})[-/.](\d{2,4})$/);
  if (dmyMatch) {
    const day = parseInt(dmyMatch[1], 10);
    const month = parseInt(dmyMatch[2], 10) - 1;
    let year = parseInt(dmyMatch[3], 10);
    if (year < 100) year += 2000;
    const d = new Date(Date.UTC(year, month, day));
    if (!isNaN(d.getTime())) return d;
  }

  // Format: YYYY-MM-DD
  const ymdMatch = s.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})/);
  if (ymdMatch) {
    const year = parseInt(ymdMatch[1], 10);
    const month = parseInt(ymdMatch[2], 10) - 1;
    const day = parseInt(ymdMatch[3], 10);
    const d = new Date(Date.UTC(year, month, day));
    if (!isNaN(d.getTime())) return d;
  }

  const parsed = new Date(s);
  return isNaN(parsed.getTime()) ? null : parsed;
}

export function calculateDaysToDeliver(
  dateStr?: string | null,
  etaStr?: string | null,
  uploadedAt?: string | Date | null
): number | null {
  const receiptDate = parseReceiptDate(dateStr) || (uploadedAt ? new Date(uploadedAt) : null);
  if (!receiptDate || !etaStr || etaStr === "N/A") return null;

  const etaDate = new Date(etaStr);
  if (isNaN(etaDate.getTime())) return null;

  return Math.ceil((etaDate.getTime() - receiptDate.getTime()) / (1000 * 60 * 60 * 24));
}

export function formatReceiptDate(dateStr?: string | null): string {
  const parsed = parseReceiptDate(dateStr);
  if (!parsed) return dateStr || "N/A";
  return parsed.toISOString().slice(0, 10);
}

/**
 * Global Date Formatter: Ddd, Dd-mm-yy (e.g. 'Wed, 09-09-26' / 'Sun, 30-08-26')
 * Parses any date format (ISO, DD-MM-YY, DD/MM/YYYY, Excel serials) and outputs
 * standardized 3-letter day abbreviation followed by DD-MM-YY.
 */
export function formatGlobalDate(dateInput?: string | number | Date | null): string {
  if (dateInput === null || dateInput === undefined) return '—';
  const strVal = String(dateInput).trim();
  if (!strVal || strVal === 'N/A' || strVal === 'Pending' || strVal === '—') {
    return strVal || '—';
  }

  // If already formatted like 'Sat, 12-09-26', return directly to avoid re-parsing overhead and edge cases
  if (/^[A-Za-z]{3},\s*\d{2}-\d{2}-\d{2}$/.test(strVal)) {
    return strVal;
  }

  let d: Date | null = null;
  if (dateInput instanceof Date) {
    d = isNaN(dateInput.getTime()) ? null : dateInput;
  } else {
    d = parseReceiptDate(dateInput);
  }

  if (!d) return strVal;

  const daysOfWeek = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const dayName = daysOfWeek[d.getUTCDay()];
  const dd = String(d.getUTCDate()).padStart(2, '0');
  const mm = String(d.getUTCMonth() + 1).padStart(2, '0');
  const yy = String(d.getUTCFullYear()).slice(-2);

  return `${dayName}, ${dd}-${mm}-${yy}`;
}

/**
 * Calculates elapsed days between two date strings (e.g. loading departure date to delivery date)
 */
export function calculateDaysBetween(
  startDateStr?: string | null,
  endDateStr?: string | null
): number | null {
  const start = parseReceiptDate(startDateStr);
  const end = parseReceiptDate(endDateStr);
  if (!start || !end) return null;

  return Math.ceil((end.getTime() - start.getTime()) / (1000 * 60 * 60 * 24));
}

export function isContainerLate(
  dateStr?: string | null,
  etaStr?: string | null,
  uploadedAt?: string | Date | null
): boolean {
  const receiptDate = parseReceiptDate(dateStr) || (uploadedAt ? new Date(uploadedAt) : null);
  if (!receiptDate) return false;

  // 1. If ETA is set, check if turnaround from receipt date to ETA exceeds 45 days
  if (etaStr && etaStr !== "N/A") {
    const etaDate = new Date(etaStr);
    if (!isNaN(etaDate.getTime())) {
      const turnaroundDays = Math.ceil((etaDate.getTime() - receiptDate.getTime()) / (1000 * 60 * 60 * 24));
      if (turnaroundDays > 45) return true;
    }
  }

  // 2. Elapsed days from receipt date to today exceeds 45 days
  const elapsedFromReceipt = Math.ceil((Date.now() - receiptDate.getTime()) / (1000 * 60 * 60 * 24));
  return elapsedFromReceipt > 45;
}

export function getDeliveryTurnaroundStatus(
  dateStr?: string | null,
  etaStr?: string | null,
  uploadedAt?: string | Date | null
): {
  days: number | null;
  isLate: boolean;
  daysOverLimit: number;
  label: string;
  badgeClass: string;
} {
  const receiptDate = parseReceiptDate(dateStr) || (uploadedAt ? new Date(uploadedAt) : null);
  if (!receiptDate) {
    return {
      days: null,
      isLate: false,
      daysOverLimit: 0,
      label: "No Receipt Date",
      badgeClass: "bg-gray-100 text-gray-600 border-gray-200",
    };
  }

  const elapsedFromReceipt = Math.ceil((Date.now() - receiptDate.getTime()) / (1000 * 60 * 60 * 24));

  if (etaStr && etaStr !== "N/A") {
    const etaDate = new Date(etaStr);
    if (!isNaN(etaDate.getTime())) {
      const etaDays = Math.ceil((etaDate.getTime() - receiptDate.getTime()) / (1000 * 60 * 60 * 24));
      const isLate = etaDays > 45 || elapsedFromReceipt > 45;
      const effectiveDays = Math.max(etaDays, elapsedFromReceipt);
      const daysOverLimit = effectiveDays > 45 ? effectiveDays - 45 : 0;
      return {
        days: etaDays,
        isLate,
        daysOverLimit,
        label: isLate ? `${etaDays}d (Late +${daysOverLimit}d)` : `${etaDays}d (On Time)`,
        badgeClass: isLate
          ? "bg-red-100 text-red-800 border-red-300 font-black"
          : "bg-emerald-50 text-emerald-800 border-emerald-200 font-bold",
      };
    }
  }

  const isLate = elapsedFromReceipt > 45;
  const daysOverLimit = isLate ? elapsedFromReceipt - 45 : 0;
  return {
    days: elapsedFromReceipt,
    isLate,
    daysOverLimit,
    label: isLate ? `${elapsedFromReceipt}d from Receipt (+${daysOverLimit}d)` : `${elapsedFromReceipt}d from Receipt (Pending ETA)`,
    badgeClass: isLate ? "bg-red-100 text-red-800 border-red-200 font-bold" : "bg-gray-100 text-gray-700 border-gray-200",
  };
}

/**
 * Calculates public estimated delivery date: ETA + days (default +7 days).
 * Used for public tracking where users can only see the date of delivery (ETA + 7 days by default, or admin altered).
 */
export function calculatePublicDeliveryDate(
  etaInput?: string | number | Date | null,
  daysToAdd: number = 7
): string {
  if (!etaInput) return 'Pending';
  const str = String(etaInput).trim();
  if (!str || str === 'N/A' || str === 'Pending' || str === '—') return 'Pending';

  const d = parseReceiptDate(str) || new Date(str);
  if (!d || isNaN(d.getTime())) return 'Pending';

  const deliveryDate = new Date(d.getTime());
  const offset = typeof daysToAdd === 'number' && !isNaN(daysToAdd) ? daysToAdd : 7;
  deliveryDate.setUTCDate(deliveryDate.getUTCDate() + offset);
  return formatGlobalDate(deliveryDate);
}

export interface FlexibleDateResult {
  iso: string;          // 'YYYY-MM-DD'
  display: string;      // 'Wed, 12-10-26'
  fullDisplay: string;  // 'Wednesday, 12-Oct-2026'
  dayName: string;      // 'Wednesday'
  date: Date;
  rawMatched: string;
}

const MONTH_MAP: Record<string, number> = {
  jan: 0, january: 0,
  feb: 1, february: 1,
  mar: 2, march: 2,
  apr: 3, april: 3,
  may: 4,
  jun: 5, june: 5,
  jul: 6, july: 6,
  aug: 7, august: 7,
  sep: 8, sept: 8, september: 8,
  oct: 9, october: 9,
  nov: 10, november: 10,
  dec: 11, december: 11,
};

const FULL_DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const SHORT_MONTH_NAMES = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/**
 * Universal Date Parser for Copy-Paste:
 * Accepts ANY format (emails, WhatsApp, carrier tracking snippets, raw dates).
 * Extracts, validates, and normalizes into YYYY-MM-DD + human readable formats.
 */
export function parseFlexibleDate(input?: string | number | null): FlexibleDateResult | null {
  if (input === null || input === undefined) return null;
  const rawStr = String(input).trim();
  if (!rawStr || rawStr === 'N/A' || rawStr === 'Pending' || rawStr === '—') return null;

  // 1. Excel Serial number
  if (/^\d{5}$/.test(rawStr) && Number(rawStr) > 20000 && Number(rawStr) < 80000) {
    const num = Number(rawStr);
    const d = new Date((num - 25569) * 86400 * 1000);
    if (!isNaN(d.getTime())) {
      return buildDateResult(d, rawStr);
    }
  }

  // Remove common prefix noise e.g. "ETA:", "Arrival:", "Date:", "Discharge:", "Estimated Arrival:"
  const cleaned = rawStr.replace(/^(?:(?:estimated\s+)?(?:eta|arrival|discharge|destination|departure|loading|date)\s*[:=\-]\s*)/i, '').trim();

  // 2. Pattern: YYYY-MM-DD or YYYY/MM/DD or YYYY.MM.DD (e.g. 2026-10-12, 2026/10/12, 2026.10.12)
  const ymd = cleaned.match(/\b(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})\b/);
  if (ymd) {
    const year = parseInt(ymd[1], 10);
    const month = parseInt(ymd[2], 10) - 1;
    const day = parseInt(ymd[3], 10);
    const d = new Date(Date.UTC(year, month, day));
    if (!isNaN(d.getTime()) && month >= 0 && month <= 11 && day >= 1 && day <= 31) {
      return buildDateResult(d, ymd[0]);
    }
  }

  // 3. Pattern: DD-MMM-YYYY or DD MMM YYYY or DD-MMM-YY (e.g. 12-Oct-2026, 12 Oct 2026, 12-Oct-26, 12th October 2026)
  const dMmmY = cleaned.match(/\b(\d{1,2})(?:st|nd|rd|th)?[-/\s,]+([A-Za-z]{3,9})[-/\s,]+(\d{2,4})\b/i);
  if (dMmmY) {
    const day = parseInt(dMmmY[1], 10);
    const mKey = dMmmY[2].toLowerCase();
    const month = MONTH_MAP[mKey] ?? MONTH_MAP[mKey.slice(0, 3)];
    if (month !== undefined) {
      let year = parseInt(dMmmY[3], 10);
      if (year < 100) year += 2000;
      const d = new Date(Date.UTC(year, month, day));
      if (!isNaN(d.getTime())) {
        return buildDateResult(d, dMmmY[0]);
      }
    }
  }

  // 4. Pattern: MMM DD, YYYY or Month DD, YYYY (e.g. Oct 12, 2026 or October 12, 2026)
  const mmmDY = cleaned.match(/\b([A-Za-z]{3,9})[-/\s,]+(\d{1,2})(?:st|nd|rd|th)?(?:[-/\s,]+(\d{2,4}))?\b/i);
  if (mmmDY) {
    const mKey = mmmDY[1].toLowerCase();
    const month = MONTH_MAP[mKey] ?? MONTH_MAP[mKey.slice(0, 3)];
    if (month !== undefined) {
      const day = parseInt(mmmDY[2], 10);
      let year = mmmDY[3] ? parseInt(mmmDY[3], 10) : new Date().getUTCFullYear();
      if (year < 100) year += 2000;
      const d = new Date(Date.UTC(year, month, day));
      if (!isNaN(d.getTime())) {
        return buildDateResult(d, mmmDY[0]);
      }
    }
  }

  // 5. Pattern: DD/MM/YYYY or DD-MM-YYYY or DD.MM.YYYY or DD/MM/YY (Standard Indian/UK logistics date)
  const dmy = cleaned.match(/\b(\d{1,2})[-/.](\d{1,2})[-/.](\d{2,4})\b/);
  if (dmy) {
    const part1 = parseInt(dmy[1], 10);
    const part2 = parseInt(dmy[2], 10);
    let year = parseInt(dmy[3], 10);
    if (year < 100) year += 2000;

    // Logic: In Indian/Chinese shipping logistics, DD-MM-YYYY is standard.
    // If part1 > 12, it must be day. If part2 > 12 and part1 <= 12, part2 is day (US format fallback).
    let day = part1;
    let month = part2 - 1;
    if (part1 <= 12 && part2 > 12) {
      day = part2;
      month = part1 - 1;
    }

    const d = new Date(Date.UTC(year, month, day));
    if (!isNaN(d.getTime()) && month >= 0 && month <= 11 && day >= 1 && day <= 31) {
      return buildDateResult(d, dmy[0]);
    }
  }

  // 6. Generic JS Date fallback
  const fallback = new Date(cleaned);
  if (!isNaN(fallback.getTime())) {
    return buildDateResult(fallback, cleaned);
  }

  return null;
}

function buildDateResult(d: Date, rawMatched: string): FlexibleDateResult {
  const yyyy = d.getUTCFullYear();
  const mm = String(d.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(d.getUTCDate()).padStart(2, '0');
  const iso = `${yyyy}-${mm}-${dd}`;
  const dayName = FULL_DAY_NAMES[d.getUTCDay()];
  const mmm = SHORT_MONTH_NAMES[d.getUTCMonth()];
  const yy = String(yyyy).slice(-2);

  return {
    iso,
    display: `${dayName.slice(0, 3)}, ${dd}-${mm}-${yy}`,
    fullDisplay: `${dayName}, ${dd}-${mmm}-${yyyy}`,
    dayName,
    date: d,
    rawMatched,
  };
}

export type EtaBucketType =
  | 'within-2-days'
  | '2-to-7-days'
  | '7-to-15-days'
  | 'more-than-15-days'
  | 'late'
  | 'delivered'
  | 'pending';

/**
 * Categorizes a container into ETA Buckets:
 * 1. Within 2 Days / Today: 0 to 2 days remaining (Urgent arrival)
 * 2. 2 to 7 Days: 2 to 7 days remaining (This week)
 * 3. 7 to 15 Days: 7 to 15 days remaining (Next week / Fortnight)
 * 4. More Than 15 Days: > 15 days remaining (In transit long haul)
 * 5. Late / Overdue: ETA passed (< 0 days) and not marked delivered
 */
export function getEtaBucket(daysRemaining: number | null | undefined, isDelivered?: boolean): EtaBucketType {
  if (isDelivered) return 'delivered';
  if (daysRemaining === null || daysRemaining === undefined) return 'pending';
  if (daysRemaining < 0) return 'late';
  if (daysRemaining <= 2) return 'within-2-days';
  if (daysRemaining <= 7) return '2-to-7-days';
  if (daysRemaining <= 15) return '7-to-15-days';
  return 'more-than-15-days';
}

/**
 * Adds clearance procedure buffer days to any base ETA date (e.g. +10, +12, +20 days).
 */
export function addFilingBufferDays(etaDateInput: string | Date, daysToAdd: number = 7): string {
  const dateMatch = String(etaDateInput).match(/\d{4}-\d{2}-\d{2}/);
  let baseDate: Date | null = null;

  if (dateMatch) {
    baseDate = new Date(dateMatch[0]);
  } else if (!isNaN(new Date(etaDateInput).getTime())) {
    baseDate = new Date(etaDateInput);
  }

  if (!baseDate || isNaN(baseDate.getTime())) {
    return 'N/A';
  }

  baseDate.setDate(baseDate.getDate() + daysToAdd);
  const yyyy = baseDate.getFullYear();
  const mm = String(baseDate.getMonth() + 1).padStart(2, '0');
  const dd = String(baseDate.getDate()).padStart(2, '0');

  return `${yyyy}-${mm}-${dd}`;
}

/**
 * Determines whether a container requires rail-out to an inland ICD / Dry Port,
 * or whether the Sea Port itself is the final destination.
 */
export function isRailOutDestination(destinationStr?: string, remarks?: any[], ldbData?: { orgName?: string; statusType?: string }): boolean {
  if (ldbData?.statusType === 'RAIL_OUT') return true;
  const destUpper = String(destinationStr || '').toUpperCase();
  const remarksText = Array.isArray(remarks) ? remarks.map((r: any) => (typeof r === 'string' ? r : r?.remarks || '')).join(' ').toUpperCase() : '';
  const ldbOrg = String(ldbData?.orgName || '').toUpperCase();
  const combined = `${destUpper} ${remarksText} ${ldbOrg}`;

  return /RAIL|CONCOR|ICD|DRY PORT|KATHUWAS|KHATUWAS|NEEMRANA|LONI|DADRI|TUGHLAKABAD|TKD|GARHI|HARSARU|ACTL|PALWAL|PATPARGANJ|PPG|SANAND|LUDHIANA|DHANDE/i.test(combined);
}

export const INDIA_FREIGHT_AVG_KM_PER_DAY = 250; // Indian Railways conventional freight average (~24 km/h running speed adjusted for port rake dwell/halts)

type SeaPortKey = 'MUNDRA' | 'PIPAVAV' | 'NHAVA_SHEVA' | 'HAZIRA' | 'KOLKATA' | 'CHENNAI' | 'VIZAG' | 'COCHIN';
type DryPortKey =
  | 'KATHUWAS'
  | 'TUGHLAKABAD'
  | 'DADRI'
  | 'LONI'
  | 'PATPARGANJ'
  | 'GARHI_HARSARU'
  | 'ACTL_FARIDABAD'
  | 'SANAND'
  | 'LUDHIANA'
  | 'KANPUR'
  | 'DEFAULT_NCR';

const RAIL_DISTANCE_KM: Record<SeaPortKey, Record<DryPortKey, number>> = {
  MUNDRA: {
    KATHUWAS: 1060,
    TUGHLAKABAD: 1055,
    DADRI: 1165,
    LONI: 1140,
    PATPARGANJ: 1105,
    GARHI_HARSARU: 1090,
    ACTL_FARIDABAD: 1075,
    SANAND: 340,
    LUDHIANA: 1280,
    KANPUR: 1380,
    DEFAULT_NCR: 1060,
  },
  PIPAVAV: {
    KATHUWAS: 1125,
    TUGHLAKABAD: 1218,
    DADRI: 1234,
    LONI: 1230,
    PATPARGANJ: 1225,
    GARHI_HARSARU: 1170,
    ACTL_FARIDABAD: 1210,
    SANAND: 295,
    LUDHIANA: 1360,
    KANPUR: 1410,
    DEFAULT_NCR: 1150,
  },
  NHAVA_SHEVA: {
    KATHUWAS: 1325,
    TUGHLAKABAD: 1460,
    DADRI: 1505,
    LONI: 1495,
    PATPARGANJ: 1475,
    GARHI_HARSARU: 1395,
    ACTL_FARIDABAD: 1445,
    SANAND: 545,
    LUDHIANA: 1690,
    KANPUR: 1390,
    DEFAULT_NCR: 1450,
  },
  HAZIRA: {
    KATHUWAS: 1060,
    TUGHLAKABAD: 1165,
    DADRI: 1210,
    LONI: 1200,
    PATPARGANJ: 1185,
    GARHI_HARSARU: 1120,
    ACTL_FARIDABAD: 1155,
    SANAND: 300,
    LUDHIANA: 1390,
    KANPUR: 1260,
    DEFAULT_NCR: 1150,
  },
  KOLKATA: {
    KATHUWAS: 1530,
    TUGHLAKABAD: 1450,
    DADRI: 1415,
    LONI: 1440,
    PATPARGANJ: 1435,
    GARHI_HARSARU: 1495,
    ACTL_FARIDABAD: 1460,
    SANAND: 1960,
    LUDHIANA: 1730,
    KANPUR: 1015,
    DEFAULT_NCR: 1415,
  },
  CHENNAI: {
    KATHUWAS: 2150,
    TUGHLAKABAD: 2180,
    DADRI: 2210,
    LONI: 2200,
    PATPARGANJ: 2190,
    GARHI_HARSARU: 2170,
    ACTL_FARIDABAD: 2165,
    SANAND: 1850,
    LUDHIANA: 2490,
    KANPUR: 1990,
    DEFAULT_NCR: 2180,
  },
  VIZAG: {
    KATHUWAS: 1830,
    TUGHLAKABAD: 1790,
    DADRI: 1810,
    LONI: 1805,
    PATPARGANJ: 1800,
    GARHI_HARSARU: 1825,
    ACTL_FARIDABAD: 1785,
    SANAND: 1570,
    LUDHIANA: 2110,
    KANPUR: 1540,
    DEFAULT_NCR: 1790,
  },
  COCHIN: {
    KATHUWAS: 2490,
    TUGHLAKABAD: 2560,
    DADRI: 2600,
    LONI: 2590,
    PATPARGANJ: 2575,
    GARHI_HARSARU: 2540,
    ACTL_FARIDABAD: 2545,
    SANAND: 1950,
    LUDHIANA: 2880,
    KANPUR: 2380,
    DEFAULT_NCR: 2560,
  },
};

function detectSeaPortKey(text: string): SeaPortKey | null {
  if (/\bMUNDRA\b|\bINMUN\b|\bACMTPL\b/i.test(text)) return 'MUNDRA';
  if (/\bPIPAVAV\b|\bINPAV\b/i.test(text)) return 'PIPAVAV';
  if (/NHAVA\s*SHEVA|\bJNPT\b|\bINNSA\b|\bNSFT\b|\bMUMBAI\b/i.test(text)) return 'NHAVA_SHEVA';
  if (/\bHAZIRA\b|\bINHZA\b/i.test(text)) return 'HAZIRA';
  if (/\bKOLKATA\b|\bHALDIA\b|\bINCCU\b|\bINHLD\b/i.test(text)) return 'KOLKATA';
  if (/\bCHENNAI\b|\bENNORE\b|\bKATTUPALLI\b|\bINMAA\b/i.test(text)) return 'CHENNAI';
  if (/\bVIZAG\b|\bVISAKHAPATNAM\b|\bINVTZ\b/i.test(text)) return 'VIZAG';
  if (/\bCOCHIN\b|\bKOCHI\b|\bVALLARPADAM\b|\bINCOK\b/i.test(text)) return 'COCHIN';
  return null;
}

function detectDryPortKey(text: string): DryPortKey | null {
  if (/KATHUWAS|KHATUWAS|NEEMRANA|\bCMLK\b/i.test(text)) return 'KATHUWAS';
  if (/TUGHLAKABAD|\bTKD\b/i.test(text)) return 'TUGHLAKABAD';
  if (/\bDADRI\b|\bDER\b/i.test(text)) return 'DADRI';
  if (/\bLONI\b|GHAZIABAD/i.test(text)) return 'LONI';
  if (/PATPARGANJ|\bPPG\b/i.test(text)) return 'PATPARGANJ';
  if (/GARHI|HARSARU|\bGHH\b/i.test(text)) return 'GARHI_HARSARU';
  if (/\bACTL\b|\bPALWAL\b|FARIDABAD|BALLABGARH|\bPWL\b/i.test(text)) return 'ACTL_FARIDABAD';
  if (/\bSANAND\b|AHMEDABAD|CHITROD|\bKHD\b/i.test(text)) return 'SANAND';
  if (/LUDHIANA|DHANDE|\bDDL\b|\bSNL\b/i.test(text)) return 'LUDHIANA';
  if (/\bKANPUR\b|\bJHI\b|\bCPC\b/i.test(text)) return 'KANPUR';
  return null;
}

/**
 * Estimates rail transit days from Sea Port to Dry Port / ICD using:
 *   railTransitDays = Math.ceil(railDistanceKm / INDIA_FREIGHT_AVG_KM_PER_DAY)
 * where INDIA_FREIGHT_AVG_KM_PER_DAY = 250 km/day (~24 km/h conventional freight avg adjusted for halts/rake handling).
 */
export function calculateRailTransitInfo(
  destinationStr?: string,
  remarks?: any[],
  ldbData?: { orgName?: string; statusType?: string }
): {
  seaPort: SeaPortKey;
  dryPort: DryPortKey;
  distanceKm: number;
  avgKmPerDay: number;
  railTransitDays: number;
} {
  const destPart = String(destinationStr || '').replace(/Gateway Sea Port \(Nhava Sheva \/ Mundra\)/gi, '');
  const remarksText = Array.isArray(remarks)
    ? remarks.map((r: any) => (typeof r === 'string' ? r : r?.remarks || '')).join(' ').replace(/Gateway Sea Port \(Nhava Sheva \/ Mundra\)/gi, '')
    : '';
  const ldbPart = String(ldbData?.orgName || '');

  // Prioritize explicit destinationStr first, then remarks, then live LDB location
  const seaPort =
    detectSeaPortKey(destPart) ||
    detectSeaPortKey(remarksText) ||
    detectSeaPortKey(ldbPart) ||
    'MUNDRA';

  const dryPort =
    detectDryPortKey(destPart) ||
    detectDryPortKey(ldbPart) ||
    detectDryPortKey(remarksText) ||
    'DEFAULT_NCR';
  const distanceKm = RAIL_DISTANCE_KM[seaPort][dryPort] || 1060;
  const railTransitDays = Math.max(1, Math.ceil(distanceKm / INDIA_FREIGHT_AVG_KM_PER_DAY));

  return {
    seaPort,
    dryPort,
    distanceKm,
    avgKmPerDay: INDIA_FREIGHT_AVG_KM_PER_DAY,
    railTransitDays,
  };
}

import { getEventsForDate } from '@/lib/calendarData';

/**
 * Detects an actual recorded Rail-Out date (YYYY-MM-DD) from explicit field, container remarks, or live LDB RAIL_OUT status.
 */
export function detectActualRailOutDate(
  remarks?: any[],
  ldbData?: { found?: boolean; statusType?: string; orgName?: string },
  explicitRailOutDate?: string
): string {
  const nowIst = new Date(Date.now() + 5.5 * 3600 * 1000);
  const todayIstYmd = nowIst.toISOString().slice(0, 10);

  const cleanExplicit =
    explicitRailOutDate &&
    explicitRailOutDate !== 'Pending' &&
    explicitRailOutDate !== 'N/A' &&
    explicitRailOutDate !== '—' &&
    /^\d{4}-\d{2}-\d{2}/.test(explicitRailOutDate.trim())
      ? explicitRailOutDate.trim().slice(0, 10)
      : '';
  if (cleanExplicit && cleanExplicit <= todayIstYmd) return cleanExplicit;

  if (Array.isArray(remarks) && remarks.length > 0) {
    const asc = [...remarks].sort((a: any, b: any) => String(a?.date || '').localeCompare(String(b?.date || '')));
    for (const r of asc) {
      const text = String(typeof r === 'string' ? r : r?.remarks || '').toUpperCase();
      const createdBy = String(typeof r === 'object' ? r?.createdBy || '' : '').toUpperCase();
      const rawDt = String(typeof r === 'object' ? r?.date || '' : '').trim();
      const dt = /^\d{4}-\d{2}-\d{2}/.test(rawDt) ? rawDt.slice(0, 10) : '';
      // Never treat future predicted timeline milestones (> todayIstYmd) as actual confirmed Rail-Out!
      if (!dt || dt > todayIstYmd) continue;
      if (createdBy.includes('PREDICTED')) continue;
      if (
        (text.includes('RAIL OUT') ||
          text.includes('RAILED OUT') ||
          text.includes('RAIL-OUT') ||
          text.includes('RAKE OUT') ||
          text.includes('CONCOR RAIL') ||
          text.includes('LOADED ON RAIL')) &&
        !text.includes('PENDING') &&
        !text.includes('AWAITING') &&
        !text.includes('EXPECTED') &&
        !text.includes('ESTIMATED') &&
        !text.includes('PREDICTED') &&
        !text.includes('WILL ')
      ) {
        return dt;
      }
    }
  }

  if (ldbData?.statusType === 'RAIL_OUT') {
    return todayIstYmd;
  }

  return '';
}

/**
 * ML Holiday-Aware Post-Rail-Out 4 to 7 Day Buffer Calculator:
 * Calculates the dynamic 4..7 day clearance & delivery buffer starting from the day AFTER Rail-Out
 * based on Indian Bank Holidays, Gazetted Festivals, 2nd/4th Saturdays, Sundays, and ML clearance complexity.
 */
export function computeMlPostRailOutBufferEta(params: {
  anchorDate: string;
  learnedBaseDays?: number;
  newsDelayDays?: number;
  entryCount?: number;
  uniqueItemCount?: number;
  isHighRiskCargo?: boolean;
}): {
  bufferDays: number;
  eta: string;
  holidayNames: string[];
  sundayCount: number;
  reason: string;
} {
  const anchor = String(params.anchorDate || '').trim().slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(anchor)) {
    return { bufferDays: 5, eta: 'Pending', holidayNames: [], sundayCount: 0, reason: 'Awaiting Rail-Out anchor date' };
  }

  const holidayNames: string[] = [];
  let bankOrFestivalCount = 0;
  let sundayCount = 0;

  // Scan the 7-day window starting from the day AFTER Rail-Out (day +1 to +7)
  for (let offset = 1; offset <= 7; offset++) {
    const dStr = addFilingBufferDays(anchor, offset);
    const dt = new Date(`${dStr}T00:00:00Z`);
    const isSun = !isNaN(dt.getTime()) && dt.getUTCDay() === 0;
    if (isSun && offset <= 6) {
      sundayCount += 1;
    }
    const evs = getEventsForDate(dStr).filter(
      (e) => e.category === 'BANK_HOLIDAY' || e.category === 'FESTIVAL'
    );
    if (evs.length > 0 && offset <= 6) {
      bankOrFestivalCount += 1;
      for (const ev of evs) {
        if (!holidayNames.includes(`${ev.title} (${dStr})`)) {
          holidayNames.push(`${ev.title} (${dStr})`);
        }
      }
    }
  }

  // Start from ML learned baseline (centered at 4.5d when clean, clamped into [4, 7])
  let rawDays =
    params.learnedBaseDays !== undefined && Number.isFinite(params.learnedBaseDays)
      ? Math.max(4, Math.min(6, Math.round(params.learnedBaseDays)))
      : 4;

  // Add holiday, weekend, and clearance friction adjustments
  if (bankOrFestivalCount >= 2) rawDays += 2;
  else if (bankOrFestivalCount === 1) rawDays += 1;

  if (sundayCount >= 1 && rawDays < 5) rawDays += 1;

  const complexityBump =
    (params.isHighRiskCargo ? 1 : 0) +
    ((params.entryCount || 0) >= 12 || (params.uniqueItemCount || 0) >= 6 ? 1 : 0) +
    ((params.newsDelayDays || 0) >= 1.5 ? 1 : 0);
  if (complexityBump >= 2) rawDays += 2;
  else if (complexityBump === 1) rawDays += 1;

  let bufferDays = Math.max(4, Math.min(7, rawDays));
  let eta = addFilingBufferDays(anchor, bufferDays);

  // If the resulting ETA lands directly on a Sunday or Bank/Festival Holiday, step forward within the 4..7 day cap
  while (bufferDays < 7) {
    const dt = new Date(`${eta}T00:00:00Z`);
    const isSun = !isNaN(dt.getTime()) && dt.getUTCDay() === 0;
    const isHol = getEventsForDate(eta).some(
      (e) => e.category === 'BANK_HOLIDAY' || e.category === 'FESTIVAL'
    );
    if (!isSun && !isHol) break;
    bufferDays += 1;
    eta = addFilingBufferDays(anchor, bufferDays);
  }

  const parts: string[] = [`Rail-Out + ${bufferDays}d ML buffer`];
  if (holidayNames.length > 0) parts.push(`Holidays: ${holidayNames.join(', ')}`);
  if (sundayCount > 0) parts.push(`${sundayCount} Sunday`);
  if (params.isHighRiskCargo) parts.push('customs exam buffer');

  return {
    bufferDays,
    eta,
    holidayNames,
    sundayCount,
    reason: parts.join(' | '),
  };
}

/**
 * Calculates Destination Arrival Date (reaching Dry Port / ICD) and Customer Delivery ETA
 * based on user logistics rules:
 * 1. Sea Port Final Destination (rail out NOT required) =>
 *    destinationDate = portDate, eta = portDate + 15 days.
 * 2. Rail Out -> Derail -> Dry Port / ICD Destination =>
 *    railTransitDays = ceil(distanceKm / 250 km/day) (Indian Railways freight average).
 *    When actual Rail-Out date is recorded, ML adds a dynamic 4 to 7 day holiday-aware buffer
 *    directly from the day AFTER Rail-Out (railOutDate + 4..7 days). Otherwise estimates Rail-Out
 *    from portDate + port-to-rail handling and adds the 4..7 day ML holiday-aware buffer.
 */
export function calculateContainerEtaDates(
  portDate: string,
  isRailOut: boolean,
  explicitDryPortDate?: string,
  destinationStr?: string,
  remarks?: any[],
  ldbData?: { orgName?: string; statusType?: string },
  explicitRailOutDate?: string
): {
  destinationDate: string;
  eta: string;
  railTransitDays: number;
  distanceKm: number;
  railOutDate?: string;
  postRailBufferDays?: number;
  postRailReason?: string;
} {
  const railInfo = calculateRailTransitInfo(destinationStr, remarks, ldbData);
  const actualRailOut = isRailOut ? detectActualRailOutDate(remarks, ldbData, explicitRailOutDate) : '';
  const cleanExplicitDry =
    explicitDryPortDate &&
    explicitDryPortDate !== 'Pending' &&
    explicitDryPortDate !== 'N/A' &&
    explicitDryPortDate !== '—'
      ? explicitDryPortDate.slice(0, 10)
      : '';

  if (!portDate || portDate === 'Pending' || portDate === 'N/A' || portDate === '—') {
    const anchor = actualRailOut || cleanExplicitDry;
    if (isRailOut && anchor) {
      const mlPostRail = computeMlPostRailOutBufferEta({ anchorDate: anchor });
      return {
        destinationDate: cleanExplicitDry || addFilingBufferDays(anchor, Math.max(1, Math.min(3, railInfo.railTransitDays - 1))),
        eta: mlPostRail.eta,
        railTransitDays: railInfo.railTransitDays,
        distanceKm: railInfo.distanceKm,
        railOutDate: actualRailOut || undefined,
        postRailBufferDays: mlPostRail.bufferDays,
        postRailReason: mlPostRail.reason,
      };
    }
    return { destinationDate: 'Pending', eta: 'Pending', railTransitDays: 0, distanceKm: 0 };
  }
  const cleanPort = portDate.slice(0, 10);
  if (isRailOut) {
    const portToRailDays = Math.min(3, Math.max(1, Math.round(railInfo.railTransitDays * 0.4)));
    const effectiveRailOut = actualRailOut || addFilingBufferDays(cleanPort, portToRailDays);
    const destDate = cleanExplicitDry || addFilingBufferDays(cleanPort, railInfo.railTransitDays);
    // Anchor 4..7 day ML holiday-aware buffer from the day AFTER Rail-Out (ensuring ETA is never before Dry Port arrival + 2d)
    const mlPostRail = computeMlPostRailOutBufferEta({ anchorDate: effectiveRailOut });
    const minFromDry = addFilingBufferDays(destDate, 4);
    const eta = actualRailOut ? mlPostRail.eta : (mlPostRail.eta >= minFromDry ? mlPostRail.eta : computeMlPostRailOutBufferEta({ anchorDate: destDate }).eta);
    return {
      destinationDate: destDate,
      eta,
      railTransitDays: railInfo.railTransitDays,
      distanceKm: railInfo.distanceKm,
      railOutDate: effectiveRailOut,
      postRailBufferDays: mlPostRail.bufferDays,
      postRailReason: mlPostRail.reason,
    };
  } else {
    const eta = addFilingBufferDays(cleanPort, 15);
    return { destinationDate: cleanPort, eta, railTransitDays: 0, distanceKm: 0 };
  }
}




