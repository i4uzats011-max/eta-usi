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
 * Strips generic placeholder text carefully while recognizing real Delhi/NCR & ICD corridors.
 */
export function isRailOutDestination(
  destinationStr?: string,
  remarks?: any[],
  ldbData?: { orgName?: string; statusType?: string }
): boolean {
  if (ldbData?.statusType === 'RAIL_OUT') return true;
  const destUpper = String(destinationStr || '').toUpperCase();
  // Explicit sea-port-only override keywords
  if (/SEA\s*PORT\s*ONLY|DIRECT\s*SEA\s*PORT|LOCAL\s*MUMBAI|LOCAL\s*MUNDRA|PORT\s*CLEARANCE\s*ONLY/.test(destUpper)) {
    return false;
  }
  const remarksText = Array.isArray(remarks)
    ? remarks.map((r: any) => (typeof r === 'string' ? r : r?.remarks || '')).join(' ').toUpperCase()
    : '';
  const ldbOrg = String(ldbData?.orgName || '').toUpperCase();
  const combined = `${destUpper} ${remarksText} ${ldbOrg}`;

  return /RAIL|CONCOR|ICD|DRY PORT|DELHI|NCR|KATHUWAS|KHATUWAS|NEEMRANA|LONI|DADRI|TUGHLAKABAD|TKD|GARHI|HARSARU|ACTL|PALWAL|FARIDABAD|PATPARGANJ|PPG|SONIPAT|REWARI|BAWAL|PANIPAT|SANAND|LUDHIANA|DHANDE|KANPUR/i.test(
    combined
  );
}

/**
 * Official Indian Railways Freight Train Speed & Buffer Constants:
 * - Running speed on Indian Railways / CONCOR freight corridors: ~24.5 km/h
 * - Effective terminal-to-terminal daily distance (accounting for yard marshalling, crossing halts & crew change): 250 km/day
 * - Sea Port ship discharge -> CONCOR train rake loading window: 1 to 3 days
 * - Core ETA Formulas:
 *     1) Sea Port ETA Formula = Sea Port Date + 15 days
 *     2) Dry Port ETA Formula = Dry Port Date + 7 days
 */
export const INDIA_FREIGHT_AVG_SPEED_KMH = 24.5;
export const INDIA_FREIGHT_AVG_KM_PER_DAY = 250;
export const SEA_PORT_CLEARANCE_FORMULA_DAYS = 15;
export const DRY_PORT_CLEARANCE_FORMULA_DAYS = 7;

export type SeaPortKey =
  | 'MUNDRA'
  | 'PIPAVAV'
  | 'NHAVA_SHEVA'
  | 'HAZIRA'
  | 'KOLKATA'
  | 'CHENNAI'
  | 'VIZAG'
  | 'COCHIN';

export type DryPortKey =
  | 'KATHUWAS'
  | 'TUGHLAKABAD'
  | 'DADRI'
  | 'LONI'
  | 'PATPARGANJ'
  | 'GARHI_HARSARU'
  | 'ACTL_FARIDABAD'
  | 'SONIPAT'
  | 'REWARI_BAWAL'
  | 'PANIPAT'
  | 'SANAND'
  | 'LUDHIANA'
  | 'KANPUR'
  | 'DEFAULT_NCR';

export interface ISeaPortDefinition {
  key: SeaPortKey;
  label: string;
  customsCode: string;
  distanceFromDelhiKm: number;
  isDelhiWestCoastGateway: boolean;
  defaultShipUnloadToRailDays: number; // 1 to 3 days (ship unload + CONCOR rake loading)
}

export interface IDryPortDefinition {
  key: DryPortKey;
  label: string;
  customsCode: string;
  distanceFromDelhiKm: number;
  isDelhiNcrCluster: boolean;
}

/**
 * Authoritative Sea Port Definitions (Coastal Ocean Vessel Discharge Gateways) & Distance from Delhi (km)
 */
export const SEA_PORT_DEFINITIONS: Record<SeaPortKey, ISeaPortDefinition> = {
  MUNDRA: {
    key: 'MUNDRA',
    label: 'Mundra Port (Gujarat)',
    customsCode: 'INMUN1',
    distanceFromDelhiKm: 1110,
    isDelhiWestCoastGateway: true,
    defaultShipUnloadToRailDays: 3,
  },
  PIPAVAV: {
    key: 'PIPAVAV',
    label: 'Pipavav Port (Gujarat)',
    customsCode: 'INPAV1',
    distanceFromDelhiKm: 1218,
    isDelhiWestCoastGateway: true,
    defaultShipUnloadToRailDays: 2,
  },
  NHAVA_SHEVA: {
    key: 'NHAVA_SHEVA',
    label: 'Nhava Sheva Port (JNPT, Mumbai)',
    customsCode: 'INNSA1',
    distanceFromDelhiKm: 1460,
    isDelhiWestCoastGateway: true,
    defaultShipUnloadToRailDays: 3,
  },
  HAZIRA: {
    key: 'HAZIRA',
    label: 'Hazira Port (Surat, Gujarat)',
    customsCode: 'INHZA1',
    distanceFromDelhiKm: 1165,
    isDelhiWestCoastGateway: true,
    defaultShipUnloadToRailDays: 2,
  },
  KOLKATA: {
    key: 'KOLKATA',
    label: 'Kolkata / Haldia Sea Port (WB)',
    customsCode: 'INCCU1',
    distanceFromDelhiKm: 1450,
    isDelhiWestCoastGateway: false,
    defaultShipUnloadToRailDays: 3,
  },
  VIZAG: {
    key: 'VIZAG',
    label: 'Visakhapatnam Sea Port (AP)',
    customsCode: 'INVTZ1',
    distanceFromDelhiKm: 1790,
    isDelhiWestCoastGateway: false,
    defaultShipUnloadToRailDays: 3,
  },
  CHENNAI: {
    key: 'CHENNAI',
    label: 'Chennai Sea Port / CITPL (TN)',
    customsCode: 'INMAA1',
    distanceFromDelhiKm: 2180,
    isDelhiWestCoastGateway: false,
    defaultShipUnloadToRailDays: 3,
  },
  COCHIN: {
    key: 'COCHIN',
    label: 'Cochin / Vallarpadam Sea Port (Kerala)',
    customsCode: 'INCOK1',
    distanceFromDelhiKm: 2560,
    isDelhiWestCoastGateway: false,
    defaultShipUnloadToRailDays: 3,
  },
};

/**
 * Authoritative Dry Port Definitions (Inland Container Depots / ICDs — Rail-linked, No Ocean Vessels) & Distance from Delhi (km)
 */
export const DRY_PORT_DEFINITIONS: Record<DryPortKey, IDryPortDefinition> = {
  PATPARGANJ: {
    key: 'PATPARGANJ',
    label: 'ICD Patparganj (PPG, East Delhi)',
    customsCode: 'INPPG6',
    distanceFromDelhiKm: 12,
    isDelhiNcrCluster: true,
  },
  TUGHLAKABAD: {
    key: 'TUGHLAKABAD',
    label: 'ICD Tughlakabad (TKD, New Delhi)',
    customsCode: 'INTKD6',
    distanceFromDelhiKm: 15,
    isDelhiNcrCluster: true,
  },
  LONI: {
    key: 'LONI',
    label: 'ICD Loni / Ghaziabad (Delhi NCR)',
    customsCode: 'INLON6',
    distanceFromDelhiKm: 25,
    isDelhiNcrCluster: true,
  },
  ACTL_FARIDABAD: {
    key: 'ACTL_FARIDABAD',
    label: 'ICD ACTL Faridabad / Palwal (Delhi NCR)',
    customsCode: 'INBVC6',
    distanceFromDelhiKm: 38,
    isDelhiNcrCluster: true,
  },
  GARHI_HARSARU: {
    key: 'GARHI_HARSARU',
    label: 'ICD Garhi Harsaru (Gurugram, Delhi NCR)',
    customsCode: 'INGHR6',
    distanceFromDelhiKm: 45,
    isDelhiNcrCluster: true,
  },
  DADRI: {
    key: 'DADRI',
    label: 'ICD Dadri (Greater Noida, Delhi NCR)',
    customsCode: 'INDER6',
    distanceFromDelhiKm: 50,
    isDelhiNcrCluster: true,
  },
  SONIPAT: {
    key: 'SONIPAT',
    label: 'ICD Sonipat / Barhi (Delhi NCR)',
    customsCode: 'INSON6',
    distanceFromDelhiKm: 52,
    isDelhiNcrCluster: true,
  },
  REWARI_BAWAL: {
    key: 'REWARI_BAWAL',
    label: 'ICD Rewari / Bawal (Haryana)',
    customsCode: 'INREW6',
    distanceFromDelhiKm: 90,
    isDelhiNcrCluster: true,
  },
  PANIPAT: {
    key: 'PANIPAT',
    label: 'ICD Panipat / Jattipur (Haryana)',
    customsCode: 'INPNP6',
    distanceFromDelhiKm: 92,
    isDelhiNcrCluster: true,
  },
  KATHUWAS: {
    key: 'KATHUWAS',
    label: 'ICD Kathuwas / Neemrana (CMLK CONCOR, RJ)',
    customsCode: 'INCML6',
    distanceFromDelhiKm: 135,
    isDelhiNcrCluster: true,
  },
  LUDHIANA: {
    key: 'LUDHIANA',
    label: 'ICD Dhandari Kalan / Ludhiana (Punjab)',
    customsCode: 'INLDH6',
    distanceFromDelhiKm: 310,
    isDelhiNcrCluster: false,
  },
  KANPUR: {
    key: 'KANPUR',
    label: 'ICD Kanpur (UP)',
    customsCode: 'INKNU6',
    distanceFromDelhiKm: 495,
    isDelhiNcrCluster: false,
  },
  SANAND: {
    key: 'SANAND',
    label: 'ICD Sanand / Thar (Ahmedabad, Gujarat)',
    customsCode: 'INSND6',
    distanceFromDelhiKm: 930,
    isDelhiNcrCluster: false,
  },
  DEFAULT_NCR: {
    key: 'DEFAULT_NCR',
    label: 'ICD Delhi / NCR (Dry Port)',
    customsCode: 'INTKD6',
    distanceFromDelhiKm: 45,
    isDelhiNcrCluster: true,
  },
};

const RAIL_DISTANCE_KM: Record<SeaPortKey, Record<DryPortKey, number>> = {
  MUNDRA: {
    KATHUWAS: 1060,
    TUGHLAKABAD: 1055,
    DADRI: 1165,
    LONI: 1140,
    PATPARGANJ: 1105,
    GARHI_HARSARU: 1090,
    ACTL_FARIDABAD: 1075,
    SONIPAT: 1110,
    REWARI_BAWAL: 1025,
    PANIPAT: 1145,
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
    SONIPAT: 1245,
    REWARI_BAWAL: 1140,
    PANIPAT: 1280,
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
    SONIPAT: 1500,
    REWARI_BAWAL: 1360,
    PANIPAT: 1535,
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
    SONIPAT: 1210,
    REWARI_BAWAL: 1090,
    PANIPAT: 1245,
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
    SONIPAT: 1490,
    REWARI_BAWAL: 1525,
    PANIPAT: 1530,
    SANAND: 1960,
    LUDHIANA: 1730,
    KANPUR: 1015,
    DEFAULT_NCR: 1450,
  },
  CHENNAI: {
    KATHUWAS: 2150,
    TUGHLAKABAD: 2180,
    DADRI: 2210,
    LONI: 2200,
    PATPARGANJ: 2190,
    GARHI_HARSARU: 2170,
    ACTL_FARIDABAD: 2165,
    SONIPAT: 2225,
    REWARI_BAWAL: 2155,
    PANIPAT: 2265,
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
    SONIPAT: 1835,
    REWARI_BAWAL: 1820,
    PANIPAT: 1875,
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
    SONIPAT: 2605,
    REWARI_BAWAL: 2515,
    PANIPAT: 2645,
    SANAND: 1950,
    LUDHIANA: 2880,
    KANPUR: 2380,
    DEFAULT_NCR: 2560,
  },
};

export function isMidRouteRailJunction(text?: string): boolean {
  if (!text) return false;
  return /\b(CHITROD|PALANPUR|VIRAMGAM|PHULERA|PIPRALA|MARWAR|AJMER|MAHESANA|REENGUS|RINGAS|ATELI|DISA|BHILDI|SAMAKHIALI|RADHANPUR|KISHANGARH|MANDHOPUR|MADHOPUR|SIROHI|FALNA|BEAWAR|BANDIKUI|NARNAUL|NIM\s*KA\s*THANA)\b/i.test(
    text
  );
}

export function detectSeaPortKey(text: string): SeaPortKey | null {
  if (!text || isMidRouteRailJunction(text)) return null;
  // Strip generic multi-port placeholder strings ("Nhava Sheva / Mundra, India") so they never falsely force MUNDRA
  const cleaned = String(text)
    .replace(/Gateway\s+Sea\s+Port\s*\(?\s*Nhava\s*Sheva\s*\/\s*Mundra\s*\)?/gi, '')
    .replace(/Nhava\s*Sheva\s*\/\s*Mundra(?:\s*,\s*India)?/gi, '')
    .trim();
  if (!cleaned) return null;
  if (/\bMUNDRA\b|\bINMUN1?\b|\bACMTPL\b|\bCT2\b|\bAMCT\b/i.test(cleaned)) return 'MUNDRA';
  if (/\bPIPAVAV\b|\bINPAV1?\b|\bAPMT\s*PIPAVAV\b|\bGUJARAT\s*PIPAVAV\b/i.test(cleaned)) return 'PIPAVAV';
  if (/NHAVA\s*SHEVA|\bJNPT\b|\bINNSA1?\b|\bNSFT\b|\bNSICT\b|\bNSIGT\b|\bBMCT\b|\bBHARAT\s*MUMBAI\b|\bGTI\b|\bMUMBAI\b/i.test(cleaned)) return 'NHAVA_SHEVA';
  if (/\bHAZIRA\b|\bINHZA1?\b/i.test(cleaned)) return 'HAZIRA';
  if (/\bKOLKATA\b|\bHALDIA\b|\bINCCU1?\b|\bINHLD1?\b/i.test(cleaned)) return 'KOLKATA';
  if (/\bCHENNAI\b|\bCITPL\b|\bENNORE\b|\bKATTUPALLI\b|\bINMAA1?\b|\bINKAT1?\b|\bINENR1?\b/i.test(cleaned)) return 'CHENNAI';
  if (/\bVIZAG\b|\bVISAKHAPATNAM\b|\bINVTZ1?\b/i.test(cleaned)) return 'VIZAG';
  if (/\bCOCHIN\b|\bKOCHI\b|\bVALLARPADAM\b|\bINCOK1?\b|\bIGTPL\b/i.test(cleaned)) return 'COCHIN';
  return null;
}

export function detectDryPortKey(text: string): DryPortKey | null {
  if (!text || isMidRouteRailJunction(text)) return null;
  if (/KATHUWAS|KHATUWAS|NEEMRANA|\bCMLK\b|\bINCML6?\b/i.test(text)) return 'KATHUWAS';
  if (/TUGHLAKABAD|\bTKD\b|\bINTKD6?\b/i.test(text)) return 'TUGHLAKABAD';
  if (/\bDADRI\b|\bDER\b|\bINDER6?\b|\bSTAR\s*TRACK\b|\bALBATROSS\b/i.test(text)) return 'DADRI';
  if (/\bLONI\b|GHAZIABAD|\bINLON6?\b/i.test(text)) return 'LONI';
  if (/PATPARGANJ|\bPPG\b|\bINPPG6?\b/i.test(text)) return 'PATPARGANJ';
  if (/GARHI|HARSARU|\bGHH\b|\bINGHR6?\b/i.test(text)) return 'GARHI_HARSARU';
  if (/\bACTL\b|\bPALWAL\b|FARIDABAD|BALLABGARH|\bPWL\b|\bINBVC6?\b/i.test(text)) return 'ACTL_FARIDABAD';
  if (/\bSONIPAT\b|\bBARHI\b|\bINSON6?\b/i.test(text)) return 'SONIPAT';
  if (/\bREWARI\b|\bBAWAL\b|\bPALI\b|\bINREW6?\b/i.test(text)) return 'REWARI_BAWAL';
  if (/\bPANIPAT\b|\bJATTIPUR\b|\bINPNP6?\b/i.test(text)) return 'PANIPAT';
  // Require ICD Sanand / Thar / INSND6 (do not match bare "Ahmedabad Division" railway division string!)
  if ((/\bSANAND\b|ICD\s*AHMEDABAD|\bTHAR\s*DRY|\bINSND6?\b/i.test(text)) && !isMidRouteRailJunction(text)) return 'SANAND';
  if (/LUDHIANA|DHANDE|\bDDL\b|\bSNL\b|\bINLDH6?\b/i.test(text)) return 'LUDHIANA';
  if (/\bKANPUR\b|\bJHI\b|\bCPC\b|\bINKNU6?\b/i.test(text)) return 'KANPUR';
  return null;
}

/**
 * Estimates Sea Port -> Dry Port transit breakdown using:
 *   1. shipUnloadToRailDays (1 to 3 days: vessel discharge from ship + yard handling + CONCOR rake loading)
 *   2. pureRunningHours = railDistanceKm / INDIA_FREIGHT_AVG_SPEED_KMH (~24.5 km/h Indian freight running speed)
 *   3. railTransitDays = Math.ceil(railDistanceKm / INDIA_FREIGHT_AVG_KM_PER_DAY) (250 km/day effective door-to-door freight train progress)
 *   4. seaPortDistanceFromDelhiKm & dryPortDistanceFromDelhiKm for ML & route corridor validation.
 */
export function calculateRailTransitInfo(
  destinationStr?: string,
  remarks?: any[],
  ldbData?: { orgName?: string; statusType?: string },
  overrideUnloadToRailDays?: number
): {
  seaPort: SeaPortKey;
  dryPort: DryPortKey;
  seaPortLabel: string;
  dryPortLabel: string;
  seaPortDistanceFromDelhiKm: number;
  dryPortDistanceFromDelhiKm: number;
  distanceKm: number;
  avgTrainSpeedKmh: number;
  pureTrainRunningHours: number;
  avgKmPerDay: number;
  shipUnloadToRailDays: number;
  railTransitDays: number;
  totalPortToDryPortDays: number;
} {
  const destPart = String(destinationStr || '')
    .replace(/Gateway\s+Sea\s+Port\s*\(?\s*Nhava\s*Sheva\s*\/\s*Mundra\s*\)?/gi, '')
    .replace(/Nhava\s*Sheva\s*\/\s*Mundra(?:\s*,\s*India)?/gi, '');
  const remarksText = Array.isArray(remarks)
    ? remarks
        .map((r: any) => (typeof r === 'string' ? r : r?.remarks || ''))
        .join(' ')
        .replace(/Gateway\s+Sea\s+Port\s*\(?\s*Nhava\s*Sheva\s*\/\s*Mundra\s*\)?/gi, '')
        .replace(/Nhava\s*Sheva\s*\/\s*Mundra(?:\s*,\s*India)?/gi, '')
    : '';
  const ldbPart = String(ldbData?.orgName || '');

  // Prioritize explicit destinationStr first; never let a stale far-south LDB terminal override an explicit West-Coast destination!
  const explicitSea = detectSeaPortKey(destPart);
  const remarkSea = detectSeaPortKey(remarksText);
  const ldbSea = detectSeaPortKey(ldbPart);
  const seaPort: SeaPortKey =
    explicitSea ||
    (remarkSea && SEA_PORT_DEFINITIONS[remarkSea].isDelhiWestCoastGateway ? remarkSea : null) ||
    (ldbSea && SEA_PORT_DEFINITIONS[ldbSea].isDelhiWestCoastGateway ? ldbSea : null) ||
    remarkSea ||
    ldbSea ||
    'MUNDRA';

  const dryPort: DryPortKey =
    detectDryPortKey(destPart) ||
    detectDryPortKey(ldbPart) ||
    detectDryPortKey(remarksText) ||
    'DEFAULT_NCR';

  const seaMeta = SEA_PORT_DEFINITIONS[seaPort];
  const dryMeta = DRY_PORT_DEFINITIONS[dryPort];
  const distanceKm = RAIL_DISTANCE_KM[seaPort][dryPort] || 1060;
  const pureTrainRunningHours = Math.round((distanceKm / INDIA_FREIGHT_AVG_SPEED_KMH) * 10) / 10;
  const railTransitDays = Math.max(1, Math.ceil(distanceKm / INDIA_FREIGHT_AVG_KM_PER_DAY));
  const shipUnloadToRailDays =
    overrideUnloadToRailDays !== undefined && Number.isFinite(overrideUnloadToRailDays)
      ? Math.max(1, Math.min(3, Math.round(overrideUnloadToRailDays)))
      : seaMeta.defaultShipUnloadToRailDays;

  return {
    seaPort,
    dryPort,
    seaPortLabel: seaMeta.label,
    dryPortLabel: dryMeta.label,
    seaPortDistanceFromDelhiKm: seaMeta.distanceFromDelhiKm,
    dryPortDistanceFromDelhiKm: dryMeta.distanceFromDelhiKm,
    distanceKm,
    avgTrainSpeedKmh: INDIA_FREIGHT_AVG_SPEED_KMH,
    pureTrainRunningHours,
    avgKmPerDay: INDIA_FREIGHT_AVG_KM_PER_DAY,
    shipUnloadToRailDays,
    railTransitDays,
    totalPortToDryPortDays: shipUnloadToRailDays + railTransitDays,
  };
}

import { getEventsForDate } from '@/lib/calendarData';

function toIstYmdFromTimestamp(rawTs?: string | Date | null): string {
  if (!rawTs) return '';
  const dt = rawTs instanceof Date ? rawTs : new Date(rawTs);
  if (isNaN(dt.getTime())) return '';
  return new Date(dt.getTime() + 5.5 * 3600 * 1000).toISOString().slice(0, 10);
}

/**
 * Reconstructs verified actual Indian voyage milestone dates (`actualSeaPortDate`, `actualRailOutDate`, `actualDryPortDate`)
 * from timestamped LDB Gatishakti remark observations (`createdAt` in IST) + live LDB status so early vessel arrivals
 * (e.g. CMAU7817342 arriving at Adani CMA Mundra Terminal in 12d on 09 Dec, railing out via Disa on 11 Dec, and reaching
 * CONCOR Neemrana / Kathuwas on 13 Dec) are never clobbered by stale initial +23d heuristic portDate guesses!
 */
export function reconstructActualVoyageMilestones(params: {
  loadingDate?: string;
  shippedTo?: string;
  remarks?: any[];
  ldbData?: { found?: boolean; statusType?: string; orgName?: string; staleVoyageFiltered?: boolean };
  existingPortDate?: string;
  existingRailOutDate?: string;
  existingDestDate?: string;
  minIndiaDateYmd?: string;
}): {
  hasOperatorVerifiedPortLock: boolean;
  operatorVerifiedPortDate: string;
  actualSeaPortDate: string;
  actualSeaPortTerminal: string;
  actualSeaPortObservedAt: string;
  actualRailOutDate: string;
  actualRailOutLocation: string;
  actualRailOutObservedAt: string;
  actualDryPortDate: string;
  actualDryPortTerminal: string;
  actualDryPortObservedAt: string;
} {
  const todayIstYmd = new Date(Date.now() + 5.5 * 3600 * 1000).toISOString().slice(0, 10);
  const loadDt = params.loadingDate ? parseReceiptDate(params.loadingDate) : null;
  const loadYmd = loadDt && !isNaN(loadDt.getTime()) ? loadDt.toISOString().slice(0, 10) : '';
  const baseMinIndiaYmd = loadYmd ? addFilingBufferDays(loadYmd, 10) : '2020-01-01';
  const paramMinIndia = params.minIndiaDateYmd && /^\d{4}-\d{2}-\d{2}$/.test(params.minIndiaDateYmd) ? params.minIndiaDateYmd : '';
  const minValidIndiaYmd = paramMinIndia && paramMinIndia > baseMinIndiaYmd ? paramMinIndia : baseMinIndiaYmd;

  const bookedText = String(params.shippedTo || '');
  const bookedSea = detectSeaPortKey(bookedText);
  const bookedDry = detectDryPortKey(bookedText);
  const isWestCoastDelhiCorridor =
    (bookedSea ? SEA_PORT_DEFINITIONS[bookedSea].isDelhiWestCoastGateway : true) ||
    (bookedDry ? DRY_PORT_DEFINITIONS[bookedDry].isDelhiNcrCluster : false) ||
    /MUNDRA|PIPAVAV|NHAVA|DELHI|KATHUWAS|NEEMRANA|TKD|DADRI|LONI|GARHI|ACTL|PPG|SONIPAT/i.test(bookedText);

  let hasOperatorVerifiedPortLock = false;
  let operatorVerifiedPortDate = '';
  let actualSeaPortDate = '';
  let actualSeaPortTerminal = '';
  let actualSeaPortObservedAt = '';
  let actualRailOutDate = '';
  let actualRailOutLocation = '';
  let actualRailOutObservedAt = '';
  let actualDryPortDate = '';
  let actualDryPortTerminal = '';
  let actualDryPortObservedAt = '';

  const remarks = Array.isArray(params.remarks) ? params.remarks : [];
  // Sort chronologically by actual observation timestamp (`createdAt`) first, falling back to `date`
  const sortedByObserved = [...remarks].sort((a: any, b: any) => {
    const ta = a?.createdAt ? new Date(a.createdAt).getTime() : 0;
    const tb = b?.createdAt ? new Date(b.createdAt).getTime() : 0;
    if (ta && tb && ta !== tb) return ta - tb;
    return String(a?.date || '').localeCompare(String(b?.date || ''));
  });

  for (const r of sortedByObserved) {
    const txt = String(typeof r === 'string' ? r : r?.remarks || '').trim();
    if (!txt) continue;

    // Detect explicit operator ground-truth port date lock (e.g. USSI-357 = 2026-12-25)
    if (/\[Operator Verified Ground-Truth\]/i.test(txt)) {
      const mIso = txt.match(/\b(202\d-\d{2}-\d{2})\b/);
      if (mIso) {
        hasOperatorVerifiedPortLock = true;
        operatorVerifiedPortDate = mIso[1];
      }
      continue;
    }

    if (!/Indian Railway LDB Track|LDB Gatishakti/i.test(txt)) continue;

    const observedIstYmd =
      toIstYmdFromTimestamp(r?.createdAt) ||
      (/^\d{4}-\d{2}-\d{2}/.test(String(r?.date || '')) ? String(r.date).slice(0, 10) : '');
    if (!observedIstYmd || observedIstYmd < minValidIndiaYmd || observedIstYmd > todayIstYmd) continue;

    // Extract terminal / station name after colon
    const locMatch = txt.match(/(?:terminal|located at)\s*:\s*([^.]+(?:\.[A-Z]+)?)/i);
    const locStr = (locMatch ? locMatch[1] : txt).trim();

    // Reject far-south non-corridor stale LDB hits (e.g. Chennai CITPL on a West-Coast -> Delhi container)
    const seaKey = detectSeaPortKey(locStr);
    if (isWestCoastDelhiCorridor && seaKey && !SEA_PORT_DEFINITIONS[seaKey].isDelhiWestCoastGateway && SEA_PORT_DEFINITIONS[seaKey].distanceFromDelhiKm >= 1700) {
      continue;
    }

    const isJunction = isMidRouteRailJunction(locStr);
    const dryKey = !isJunction ? detectDryPortKey(locStr) : null;

    if (seaKey && !isJunction && !dryKey) {
      if (!actualSeaPortDate || observedIstYmd < actualSeaPortDate) {
        actualSeaPortDate = observedIstYmd;
        actualSeaPortTerminal = locStr;
        actualSeaPortObservedAt = r?.createdAt ? new Date(r.createdAt).toISOString() : `${observedIstYmd}T00:00:00.000Z`;
      }
    } else if (isJunction) {
      if (!actualRailOutDate || observedIstYmd < actualRailOutDate) {
        actualRailOutDate = observedIstYmd;
        actualRailOutLocation = locStr;
        actualRailOutObservedAt = r?.createdAt ? new Date(r.createdAt).toISOString() : `${observedIstYmd}T00:00:00.000Z`;
      }
    } else if (dryKey || /\bICD\b|\bPFT\b|CONCOR/i.test(locStr)) {
      if (!actualDryPortDate || observedIstYmd < actualDryPortDate) {
        actualDryPortDate = observedIstYmd;
        actualDryPortTerminal = locStr;
        actualDryPortObservedAt = r?.createdAt ? new Date(r.createdAt).toISOString() : `${observedIstYmd}T00:00:00.000Z`;
      }
    }
  }

  // If operator explicitly locked a future Sea Port date (> today + 1), ignore any historical stale LDB traces
  if (hasOperatorVerifiedPortLock && operatorVerifiedPortDate > addFilingBufferDays(todayIstYmd, 1)) {
    return {
      hasOperatorVerifiedPortLock,
      operatorVerifiedPortDate,
      actualSeaPortDate: '',
      actualSeaPortTerminal: '',
      actualSeaPortObservedAt: '',
      actualRailOutDate: '',
      actualRailOutLocation: '',
      actualRailOutObservedAt: '',
      actualDryPortDate: '',
      actualDryPortTerminal: '',
      actualDryPortObservedAt: '',
    };
  }

  // Supplement from live LDB response if no historical remark existed yet
  if (params.ldbData?.found && !params.ldbData.staleVoyageFiltered && params.ldbData.orgName) {
    const liveLoc = params.ldbData.orgName;
    const liveSea = detectSeaPortKey(liveLoc);
    const liveJunc = isMidRouteRailJunction(liveLoc);
    const liveDry = !liveJunc ? detectDryPortKey(liveLoc) : null;

    if (liveSea && !liveJunc && !liveDry && !actualSeaPortDate) {
      const exPort = String(params.existingPortDate || '').slice(0, 10);
      actualSeaPortDate = exPort && exPort >= minValidIndiaYmd && exPort <= todayIstYmd ? exPort : todayIstYmd;
      actualSeaPortTerminal = liveLoc;
      actualSeaPortObservedAt = new Date().toISOString();
    } else if (liveJunc && !actualRailOutDate) {
      actualRailOutDate = todayIstYmd;
      actualRailOutLocation = liveLoc;
      actualRailOutObservedAt = new Date().toISOString();
    } else if ((liveDry || /\bICD\b|\bPFT\b/i.test(liveLoc)) && !actualDryPortDate) {
      const exDest = String(params.existingDestDate || '').slice(0, 10);
      actualDryPortDate = exDest && exDest >= minValidIndiaYmd && exDest <= todayIstYmd ? exDest : todayIstYmd;
      actualDryPortTerminal = liveLoc;
      actualDryPortObservedAt = new Date().toISOString();
    }
  }

  // Ensure monotonic chronological chain: Sea Port <= Rail Out <= Dry Port
  if (actualDryPortDate && !actualRailOutDate) {
    const exRail = String(params.existingRailOutDate || '').slice(0, 10);
    if (
      /^\d{4}-\d{2}-\d{2}$/.test(exRail) &&
      exRail >= (actualSeaPortDate || minValidIndiaYmd) &&
      exRail <= actualDryPortDate
    ) {
      actualRailOutDate = exRail;
      actualRailOutLocation = 'CONCOR Rail Out';
    } else if (actualSeaPortDate && actualSeaPortDate < actualDryPortDate) {
      const candidateRail = addFilingBufferDays(actualSeaPortDate, 2);
      actualRailOutDate = candidateRail <= actualDryPortDate ? candidateRail : actualSeaPortDate;
      actualRailOutLocation = 'CONCOR Rail Out (Reconciled)';
    }
  }

  if ((actualRailOutDate || actualDryPortDate) && !actualSeaPortDate) {
    const anchorInland = actualRailOutDate || actualDryPortDate;
    const exPort = String(params.existingPortDate || '').slice(0, 10);
    if (/^\d{4}-\d{2}-\d{2}$/.test(exPort) && exPort >= minValidIndiaYmd && exPort <= anchorInland) {
      actualSeaPortDate = exPort;
    } else {
      const backDays = actualRailOutDate ? -2 : -6;
      const backPort = addFilingBufferDays(anchorInland, backDays);
      actualSeaPortDate = backPort >= minValidIndiaYmd ? backPort : minValidIndiaYmd;
    }
  }

  return {
    hasOperatorVerifiedPortLock,
    operatorVerifiedPortDate,
    actualSeaPortDate,
    actualSeaPortTerminal,
    actualSeaPortObservedAt,
    actualRailOutDate,
    actualRailOutLocation,
    actualRailOutObservedAt,
    actualDryPortDate,
    actualDryPortTerminal,
    actualDryPortObservedAt,
  };
}

/**
 * Detects an actual recorded Rail-Out date (YYYY-MM-DD) from explicit field, container remarks (including IST createdAt LDB junction scans), or live LDB RAIL_OUT status.
 */
export function detectActualRailOutDate(
  remarks?: any[],
  ldbData?: { found?: boolean; statusType?: string; orgName?: string },
  explicitRailOutDate?: string
): string {
  const nowIst = new Date(Date.now() + 5.5 * 3600 * 1000);
  const todayIstYmd = nowIst.toISOString().slice(0, 10);

  // 1. Prioritize LDB timestamped mid-route rail junction scan (`Disa`, `Marwar`, `Kishangarh`, `Chitrod`, `Palanpur`, etc.) if present in remarks
  if (Array.isArray(remarks) && remarks.length > 0) {
    const reconstructed = reconstructActualVoyageMilestones({
      remarks,
      ldbData,
      existingRailOutDate: explicitRailOutDate,
    });
    if (reconstructed.actualRailOutDate && reconstructed.actualRailOutDate <= todayIstYmd) {
      return reconstructed.actualRailOutDate;
    }
  }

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
      // Never treat future predicted timeline milestones (> todayIstYmd) or synthetic Tracking Agent timeline remarks as actual confirmed Rail-Out!
      if (!dt || dt > todayIstYmd) continue;
      if (
        createdBy.includes('PREDICTED') ||
        createdBy.includes('TIMELINE') ||
        text.includes('TRACKABLE ON INDIAN RAILWAY LDB') ||
        text.includes('[PREDICTED')
      ) {
        continue;
      }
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
 * Calculates Destination Arrival Date (Dry Port / ICD Arrival) and Customer Delivery ETA
 * strictly following operational Indian Sea-to-Rail-to-Dry-Port rules:
 *
 * 1. Sea Port Final Destination (rail out NOT required) =>
 *    destinationDate = portDate
 *    ETA = Sea Port Date + 15 days (`SEA_PORT_CLEARANCE_FORMULA_DAYS`)
 *
 * 2. Sea Port -> Ship Unload & CONCOR Train Load (1–3 days) -> Indian Railway Freight Transit -> Dry Port / ICD =>
 *    - Stage A (Ship unload + Train rake load at Sea Port): `shipUnloadToRailDays` = 1 to 3 days (default 2–3d, or actual Rail-Out date when confirmed)
 *    - Stage B (Indian Freight Train Transit): `railTransitDays = ceil(distanceKm / 250 km/day)` (~24.5 km/h Indian freight running speed + yard halts)
 *    - Dry Port Date (`destinationDate`) = `explicitDryPortDate` (when confirmed at ICD) OR `(Rail-Out Date + railTransitDays)`
 *    - Core ETA Formulas:
 *        • From Sea Port: `Sea Port Date + 15 days`
 *        • From Dry Port: `Dry Port Date + 7 days` (`DRY_PORT_CLEARANCE_FORMULA_DAYS`)
 *      When actual Dry Port (or actual Rail-Out) is confirmed, `ETA = Dry Port Date + 7 days`.
 *      While still on ocean / prior to rail-out, `ETA = max(Sea Port Date + 15 days, Dry Port Date + 7 days)`.
 */
export function calculateContainerEtaDates(
  portDate: string,
  isRailOut: boolean,
  explicitDryPortDate?: string,
  destinationStr?: string,
  remarks?: any[],
  ldbData?: { orgName?: string; statusType?: string },
  explicitRailOutDate?: string,
  overrideUnloadToRailDays?: number
): {
  destinationDate: string;
  eta: string;
  seaPortEtaFormula: string;
  dryPortEtaFormula: string;
  shipUnloadToRailDays: number;
  railTransitDays: number;
  distanceKm: number;
  avgTrainSpeedKmh: number;
  pureTrainRunningHours: number;
  seaPortDistanceFromDelhiKm: number;
  dryPortDistanceFromDelhiKm: number;
  railOutDate?: string;
  postRailBufferDays?: number;
  postRailReason?: string;
} {
  const portDateInput =
    typeof portDate === 'string'
      ? portDate
      : portDate && typeof portDate === 'object'
      ? String((portDate as any).portDate || (portDate as any).rawEta || '')
      : '';

  const railInfo = calculateRailTransitInfo(destinationStr, remarks, ldbData, overrideUnloadToRailDays);
  const actualRailOut = isRailOut ? detectActualRailOutDate(remarks, ldbData, explicitRailOutDate) : '';
  const cleanExplicitDry =
    explicitDryPortDate &&
    explicitDryPortDate !== 'Pending' &&
    explicitDryPortDate !== 'N/A' &&
    explicitDryPortDate !== '—'
      ? explicitDryPortDate.slice(0, 10)
      : '';

  if (!portDateInput || portDateInput === 'Pending' || portDateInput === 'N/A' || portDateInput === '—') {
    if (isRailOut && (cleanExplicitDry || actualRailOut)) {
      const destDate =
        cleanExplicitDry || addFilingBufferDays(actualRailOut, railInfo.railTransitDays);
      const dryPortEta = addFilingBufferDays(destDate, DRY_PORT_CLEARANCE_FORMULA_DAYS);
      return {
        destinationDate: destDate,
        eta: dryPortEta,
        seaPortEtaFormula: 'Pending',
        dryPortEtaFormula: dryPortEta,
        shipUnloadToRailDays: railInfo.shipUnloadToRailDays,
        railTransitDays: railInfo.railTransitDays,
        distanceKm: railInfo.distanceKm,
        avgTrainSpeedKmh: railInfo.avgTrainSpeedKmh,
        pureTrainRunningHours: railInfo.pureTrainRunningHours,
        seaPortDistanceFromDelhiKm: railInfo.seaPortDistanceFromDelhiKm,
        dryPortDistanceFromDelhiKm: railInfo.dryPortDistanceFromDelhiKm,
        railOutDate: actualRailOut || undefined,
        postRailBufferDays: DRY_PORT_CLEARANCE_FORMULA_DAYS,
        postRailReason: `Dry Port (${destDate}) + ${DRY_PORT_CLEARANCE_FORMULA_DAYS}d clearance`,
      };
    }
    return {
      destinationDate: 'Pending',
      eta: 'Pending',
      seaPortEtaFormula: 'Pending',
      dryPortEtaFormula: 'Pending',
      shipUnloadToRailDays: 0,
      railTransitDays: 0,
      distanceKm: 0,
      avgTrainSpeedKmh: INDIA_FREIGHT_AVG_SPEED_KMH,
      pureTrainRunningHours: 0,
      seaPortDistanceFromDelhiKm: railInfo.seaPortDistanceFromDelhiKm,
      dryPortDistanceFromDelhiKm: railInfo.dryPortDistanceFromDelhiKm,
    };
  }

  const cleanPort = portDateInput.slice(0, 10);
  const seaPortEtaFormula = addFilingBufferDays(cleanPort, SEA_PORT_CLEARANCE_FORMULA_DAYS);

  if (isRailOut) {
    // 1 to 3 days at Sea Port for vessel container discharge + CONCOR train rake loading
    const shipUnloadToRailDays = railInfo.shipUnloadToRailDays;
    const validActualRailOut = actualRailOut && actualRailOut >= cleanPort ? actualRailOut : '';
    const effectiveRailOut = validActualRailOut || addFilingBufferDays(cleanPort, shipUnloadToRailDays);

    // Dry Port Arrival = Confirmed Actual Dry Port Date OR (Rail-Out Date + Indian Rail Transit Days)
    const destDate =
      cleanExplicitDry && cleanExplicitDry >= cleanPort
        ? cleanExplicitDry
        : addFilingBufferDays(effectiveRailOut, railInfo.railTransitDays);

    // Dry Port Formula: Dry Port Date + 7 days
    const dryPortEtaFormula = addFilingBufferDays(destDate, DRY_PORT_CLEARANCE_FORMULA_DAYS);

    // If actual Dry Port or actual Rail-Out is confirmed, anchor directly to Dry Port + 7 days;
    // otherwise satisfy BOTH Sea Port + 15 days and Dry Port + 7 days!
    const eta =
      cleanExplicitDry || validActualRailOut
        ? dryPortEtaFormula
        : dryPortEtaFormula > seaPortEtaFormula
        ? dryPortEtaFormula
        : seaPortEtaFormula;

    return {
      destinationDate: destDate,
      eta,
      seaPortEtaFormula,
      dryPortEtaFormula,
      shipUnloadToRailDays,
      railTransitDays: railInfo.railTransitDays,
      distanceKm: railInfo.distanceKm,
      avgTrainSpeedKmh: railInfo.avgTrainSpeedKmh,
      pureTrainRunningHours: railInfo.pureTrainRunningHours,
      seaPortDistanceFromDelhiKm: railInfo.seaPortDistanceFromDelhiKm,
      dryPortDistanceFromDelhiKm: railInfo.dryPortDistanceFromDelhiKm,
      railOutDate: effectiveRailOut,
      postRailBufferDays: DRY_PORT_CLEARANCE_FORMULA_DAYS,
      postRailReason: `Ship Unload & Train Load ${shipUnloadToRailDays}d -> Rail ${railInfo.distanceKm}km @ ${railInfo.avgTrainSpeedKmh}km/h (${railInfo.railTransitDays}d) -> Dry Port (${destDate}) + ${DRY_PORT_CLEARANCE_FORMULA_DAYS}d`,
    };
  } else {
    return {
      destinationDate: cleanPort,
      eta: seaPortEtaFormula,
      seaPortEtaFormula,
      dryPortEtaFormula: seaPortEtaFormula,
      shipUnloadToRailDays: 0,
      railTransitDays: 0,
      distanceKm: 0,
      avgTrainSpeedKmh: INDIA_FREIGHT_AVG_SPEED_KMH,
      pureTrainRunningHours: 0,
      seaPortDistanceFromDelhiKm: railInfo.seaPortDistanceFromDelhiKm,
      dryPortDistanceFromDelhiKm: 0,
    };
  }
}




