import { parseReceiptDate, parseFlexibleDate, isRailOutDestination, addFilingBufferDays, calculateRailTransitInfo } from './dateUtils';

export type ContainerStatusLabel =
  | 'Pending'
  | 'Loaded in Container'
  | 'In Transit'
  | 'Arrived'
  | 'Processing for Clearance'
  | 'Delivered';

export interface ContainerStatusInput {
  container?: string | null;
  containerNumber?: string | null;
  warehouse?: string | null;
  shippingLine?: string | null;
  isDelivered?: boolean | null;
  deliveryDate?: string | null;
  status?: string | null;
  destinationDate?: string | null;
  eta?: string | null;
  rawEta?: string | null;
  portDate?: string | null;
  shippedTo?: string | null;
  remarks?: any[];
}

export interface ContainerStatusResult {
  status: ContainerStatusLabel;
  hasActualContainerNumber: boolean;
  finalDestinationDate: string | null; // YYYY-MM-DD
  daysFromArrival: number | null; // 0 = arrived today, >= 1 = arrived 1+ days ago, < 0 = in transit
}

/**
 * Checks whether an actual carrier container number has been entered.
 */
export function hasActualContainerNumber(
  containerNumber?: string | null,
  containerAlias?: string | null
): boolean {
  const actual = String(containerNumber || '').trim();
  if (!actual || /^(—|-|n\/a|pending|unassigned|none)$/i.test(actual)) {
    return false;
  }
  const alias = String(containerAlias || '').trim();
  if (alias && actual.toLowerCase() === alias.toLowerCase()) {
    return false;
  }
  return true;
}

/**
 * Normalizes any date string into YYYY-MM-DD (UTC calendar date) or null.
 */
function toYmd(dateStr?: string | null): string | null {
  if (!dateStr) return null;
  const s = String(dateStr).trim();
  if (!s || /^(—|-|n\/a|pending|in transit)$/i.test(s)) return null;

  const isoMatch = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (isoMatch) return `${isoMatch[1]}-${isoMatch[2]}-${isoMatch[3]}`;

  const flex = parseFlexibleDate(s);
  if (flex?.iso) return flex.iso;

  const parsed = parseReceiptDate(s);
  if (parsed && !isNaN(parsed.getTime())) {
    return parsed.toISOString().slice(0, 10);
  }
  return null;
}

/**
 * Returns today's calendar date in IST (Asia/Kolkata, UTC+05:30) as YYYY-MM-DD.
 */
export function getTodayIstYmd(): string {
  const nowIst = new Date(Date.now() + 5.5 * 60 * 60 * 1000);
  return nowIst.toISOString().slice(0, 10);
}

/**
 * Resolves the final destination arrival date (YYYY-MM-DD):
 * 1. Explicit `destinationDate` if valid
 * 2. Derived from `rawEta` / `portDate` (+10d if rail-out to dry port, else portDate)
 * 3. Fallback to `eta` if valid
 */
export function resolveFinalDestinationDate(c: ContainerStatusInput): string | null {
  const explicitDest = toYmd(c.destinationDate);
  const etaYmd = toYmd(c.eta);
  // If live carrier ETA is later than stale destinationDate (e.g. shipping line pushed ETA out), honor live ETA
  if (explicitDest && etaYmd && etaYmd > explicitDest) return etaYmd;
  if (explicitDest) return explicitDest;

  const portYmd = toYmd(c.rawEta) || toYmd(c.portDate);
  if (portYmd) {
    const isRailOut = isRailOutDestination(c.shippedTo || '', c.remarks);
    if (!isRailOut) return etaYmd && etaYmd > portYmd ? etaYmd : portYmd;
    const { railTransitDays } = calculateRailTransitInfo(c.shippedTo || '', c.remarks);
    const derivedRail = addFilingBufferDays(portYmd, railTransitDays);
    return etaYmd && etaYmd > derivedRail ? etaYmd : derivedRail;
  }

  return etaYmd;
}

/**
 * Computes Container Status based on system rules:
 * 1. Delivered: Marked delivered or has deliveryDate -> 'Delivered'
 * 2. Pending: Container loaded, but actual container number NOT entered -> 'Pending'
 * 3. In Transit: Actual container number entered, not yet at final destination -> 'In Transit'
 * 4. Arrived: Reached final destination today (day 0) -> 'Arrived'
 * 5. Processing for Clearance: Arrived at final destination after day one (>= 1 day past arrival) -> 'Processing for Clearance'
 */
export function computeContainerStatus(
  c: ContainerStatusInput,
  todayYmd: string = getTodayIstYmd()
): ContainerStatusResult {
  const hasActual = hasActualContainerNumber(c.containerNumber, c.container);
  const finalDestinationDate = resolveFinalDestinationDate(c);

  const deliveryStr = String(c.deliveryDate || '').trim();
  const hasDeliveryDate = Boolean(deliveryStr && !/^(—|-|n\/a|pending|in transit)$/i.test(deliveryStr));
  const isDelivered = Boolean(
    c.isDelivered ||
      hasDeliveryDate ||
      (c.status && String(c.status).toLowerCase().trim() === 'delivered')
  );

  if (isDelivered) {
    return {
      status: 'Delivered',
      hasActualContainerNumber: hasActual,
      finalDestinationDate,
      daysFromArrival: null,
    };
  }

  const rawStatusLower = String(c.status || '').trim().toLowerCase();
  const contStr = String(c.container || '').trim();
  const isKs29Wh = /^KS-?29$/i.test(String(c.warehouse || '').trim()) || String(c.shippingLine || '').trim().toUpperCase() === 'AIR';
  const isMonthlyKs29 =
    /^\d{2}(?:JAN|FEB|MAR|APR|MAY|JUN|JUL|AUG|SEP|OCT|NOV|DEC)\d{2}-\d{2,}$/i.test(contStr) ||
    /^(?:JAN|FEB|MAR|APR|MAY|JUN|JUL|AUG|SEP|OCT|NOV|DEC)[\s\-_]*\d{2}[\s\-_]*\d{2,}$/i.test(contStr);
  const isAirLoaded = Boolean(
    rawStatusLower === 'loaded in container' ||
    /-air$/i.test(contStr) ||
    isMonthlyKs29 ||
    isKs29Wh
  );
  if (isAirLoaded) {
    return {
      status: 'Loaded in Container',
      hasActualContainerNumber: hasActual,
      finalDestinationDate,
      daysFromArrival: null,
    };
  }

  if (!hasActual) {
    return {
      status: 'Pending',
      hasActualContainerNumber: false,
      finalDestinationDate,
      daysFromArrival: null,
    };
  }

  if (!finalDestinationDate) {
    return {
      status: 'In Transit',
      hasActualContainerNumber: true,
      finalDestinationDate: null,
      daysFromArrival: null,
    };
  }

  const todayMs = Date.parse(`${todayYmd}T00:00:00Z`);
  const destMs = Date.parse(`${finalDestinationDate}T00:00:00Z`);
  if (isNaN(todayMs) || isNaN(destMs)) {
    return {
      status: 'In Transit',
      hasActualContainerNumber: true,
      finalDestinationDate,
      daysFromArrival: null,
    };
  }

  const daysFromArrival = Math.round((todayMs - destMs) / 86400000);

  if (daysFromArrival === 0) {
    return {
      status: 'Arrived',
      hasActualContainerNumber: true,
      finalDestinationDate,
      daysFromArrival,
    };
  }

  if (daysFromArrival >= 1) {
    return {
      status: 'Processing for Clearance',
      hasActualContainerNumber: true,
      finalDestinationDate,
      daysFromArrival,
    };
  }

  return {
    status: 'In Transit',
    hasActualContainerNumber: true,
    finalDestinationDate,
    daysFromArrival,
  };
}
