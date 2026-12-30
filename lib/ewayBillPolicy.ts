/**
 * Official GST E-Way Bill statutory policy enforcement (human-only actions).
 * Verified against CGST Rule 138 (CBIC) & NIC/GSTN Jan 1, 2025 advisory:
 * - Rule 138(9): Cancellation is allowed ONLY within 24 hours of generation
 *   (and NOT if verified in transit under Rule 138B). Recipient may reject within 72h.
 * - Rule 138(10): Validity extension is allowed ONLY within 8 hours before
 *   or 8 hours after expiry.
 * - NIC Jan 1, 2025 advisory: Base document cannot be older than 180 days at
 *   generation; total extension is hard-capped at 360 days from original EWB generation.
 * - Validity distance rule: 1 day per 200 km (regular) or 20 km (ODC / ship).
 * - Deterministic timestamp checks (never ML guessing) run BEFORE every external API call.
 * - Non-human actors (agents, bots, crons, automation) are strictly rejected.
 */

export const EWAY_CANCEL_WINDOW_MS = 24 * 60 * 60 * 1000;
export const EWAY_RECIPIENT_REJECT_WINDOW_HOURS = 72;
export const EWAY_EXTEND_WINDOW_BEFORE_MS = 8 * 60 * 60 * 1000;
export const EWAY_EXTEND_WINDOW_AFTER_MS = 8 * 60 * 60 * 1000;
export const EWAY_GENERATION_MAX_DOC_AGE_DAYS = 180;
export const EWAY_EXTENSION_MAX_TOTAL_DAYS = 360;
export const EWAY_GENERATION_MAX_DOC_AGE_MS = EWAY_GENERATION_MAX_DOC_AGE_DAYS * 24 * 60 * 60 * 1000;
export const EWAY_EXTENSION_MAX_TOTAL_MS = EWAY_EXTENSION_MAX_TOTAL_DAYS * 24 * 60 * 60 * 1000;

export const OFFICIAL_EWAY_GST_POLICY_RULES = {
  sources: [
    'CGST Rules, 2017 — Rule 138(9), Rule 138(10), Rule 138(12), Rule 138B',
    'NIC / GSTN e-Way Bill Advisory (effective January 1, 2025) — ewaybillgst.gov.in',
  ],
  cancelWindowHours: 24,
  recipientRejectWindowHours: EWAY_RECIPIENT_REJECT_WINDOW_HOURS,
  blockCancelIfVerifiedInTransit: true,
  extendWindowBeforeExpiryHours: 8,
  extendWindowAfterExpiryHours: 8,
  maxBaseDocumentAgeDays: EWAY_GENERATION_MAX_DOC_AGE_DAYS,
  maxTotalExtensionDaysFromGeneration: EWAY_EXTENSION_MAX_TOTAL_DAYS,
  regularCargoKmPerDay: 200,
  odcOrMultimodalShipKmPerDay: 20,
  humanOnlyActions: ['cancel', 'extend_validity'] as const,
  enforcementMode: 'deterministic_pre_api_validation' as const,
};

export type EwayGeneratePolicyStatus =
  | 'ELIGIBLE'
  | 'MISSING_DOC_DATE'
  | 'DOC_OLDER_THAN_180_DAYS';

export interface EwayGeneratePolicyResult {
  allowed: boolean;
  status: EwayGeneratePolicyStatus;
  docDateAt: string | null;
  docAgeDays: number | null;
  maxAllowedAgeDays: number;
  reason: string;
}

export type EwayCancelPolicyStatus =
  | 'ELIGIBLE'
  | 'NOT_FOUND'
  | 'ALREADY_CANCELLED'
  | 'VERIFIED_IN_TRANSIT'
  | 'MISSING_TIMESTAMP'
  | 'EXPIRED_24H';

export type EwayExtendPolicyStatus =
  | 'ELIGIBLE'
  | 'NOT_FOUND'
  | 'ALREADY_CANCELLED'
  | 'MISSING_TIMESTAMP'
  | 'BEFORE_WINDOW'
  | 'AFTER_WINDOW'
  | 'EXCEEDED_360D_CAP';

export interface EwayCancelPolicyResult {
  allowed: boolean;
  status: EwayCancelPolicyStatus;
  generatedAt: string | null;
  deadlineAt: string | null;
  remainingMs: number | null;
  timestampSource: 'eWayBillDate' | 'createdAt' | null;
  reason: string;
}

export interface EwayExtendPolicyResult {
  allowed: boolean;
  status: EwayExtendPolicyStatus;
  validUptoAt: string | null;
  windowStartAt: string | null;
  windowEndAt: string | null;
  maxExtensionDateAt: string | null;
  remainingMs: number | null;
  reason: string;
}

function buildIstDate(
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
  second: number
): Date | null {
  if (month < 1 || month > 12 || day < 1 || day > 31 || hour < 0 || hour > 23 || minute < 0 || minute > 59 || second < 0 || second > 59) {
    return null;
  }
  // Guard against calendar rollover (e.g. 31/02/2026)
  const check = new Date(Date.UTC(year, month - 1, day, 0, 0, 0));
  if (check.getUTCFullYear() !== year || check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day) {
    return null;
  }
  // Convert IST wall-clock components to exact UTC instant (UTC = IST - 05:30)
  return new Date(Date.UTC(year, month - 1, day, hour - 5, minute - 30, second));
}

/**
 * Parses NIC/GST E-Way Bill timestamps accurately in IST (+05:30):
 * - Date objects
 * - ISO-8601 strings with explicit timezone (Z or +/-HH:MM)
 * - Naive YYYY-MM-DD HH:mm(:ss) strings (interpreted as IST)
 * - NIC DD/MM/YYYY hh:mm(:ss) AM/PM or 24-hour DD/MM/YYYY HH:mm(:ss)
 * - Date-only DD/MM/YYYY or YYYY-MM-DD (00:00:00 IST, or 23:59:59 IST if endOfDayIfDateOnly)
 */
export function parseEwayIstDateTime(
  raw: unknown,
  options: { endOfDayIfDateOnly?: boolean } = {}
): Date | null {
  if (raw === null || raw === undefined) return null;
  if (raw instanceof Date) {
    return isNaN(raw.getTime()) ? null : raw;
  }

  const s = String(raw).trim();
  if (!s || /^(—|-|n\/a|none|null|undefined|pending)$/i.test(s)) return null;

  // 1. ISO string with explicit timezone (Z or +05:30 / -08:00)
  if (/^\d{4}-\d{2}-\d{2}T.*(?:Z|[+-]\d{2}:?\d{2})$/i.test(s)) {
    const d = new Date(s);
    return isNaN(d.getTime()) ? null : d;
  }

  // 2. DD/MM/YYYY or DD-MM-YYYY with optional time & optional AM/PM
  const dmy = s.match(
    /^(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{4})(?:[,\sT]+(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(AM|PM)?)?$/i
  );
  if (dmy) {
    const day = parseInt(dmy[1], 10);
    const month = parseInt(dmy[2], 10);
    const year = parseInt(dmy[3], 10);
    const hasTime = dmy[4] !== undefined;
    let hour = hasTime ? parseInt(dmy[4], 10) : options.endOfDayIfDateOnly ? 23 : 0;
    const minute = hasTime ? parseInt(dmy[5], 10) : options.endOfDayIfDateOnly ? 59 : 0;
    const second = hasTime ? (dmy[6] ? parseInt(dmy[6], 10) : 0) : options.endOfDayIfDateOnly ? 59 : 0;
    const ampm = dmy[7]?.toUpperCase();
    if (ampm) {
      if (hour < 1 || hour > 12) return null;
      if (ampm === 'PM' && hour < 12) hour += 12;
      if (ampm === 'AM' && hour === 12) hour = 0;
    }
    return buildIstDate(year, month, day, hour, minute, second);
  }

  // 3. YYYY-MM-DD (or YYYY/MM/DD) with optional naive time (interpreted as IST)
  const ymd = s.match(
    /^(\d{4})[\/\-](\d{1,2})[\/\-](\d{1,2})(?:[,\sT]+(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(AM|PM)?)?$/i
  );
  if (ymd) {
    const year = parseInt(ymd[1], 10);
    const month = parseInt(ymd[2], 10);
    const day = parseInt(ymd[3], 10);
    const hasTime = ymd[4] !== undefined;
    let hour = hasTime ? parseInt(ymd[4], 10) : options.endOfDayIfDateOnly ? 23 : 0;
    const minute = hasTime ? parseInt(ymd[5], 10) : options.endOfDayIfDateOnly ? 59 : 0;
    const second = hasTime ? (ymd[6] ? parseInt(ymd[6], 10) : 0) : options.endOfDayIfDateOnly ? 59 : 0;
    const ampm = ymd[7]?.toUpperCase();
    if (ampm) {
      if (hour < 1 || hour > 12) return null;
      if (ampm === 'PM' && hour < 12) hour += 12;
      if (ampm === 'AM' && hour === 12) hour = 0;
    }
    return buildIstDate(year, month, day, hour, minute, second);
  }

  // 4. Fallback for RFC-2822 or full JS date strings
  const fallback = new Date(s);
  return isNaN(fallback.getTime()) ? null : fallback;
}

export function formatIstPolicyTime(date: Date): string {
  return (
    new Intl.DateTimeFormat('en-IN', {
      timeZone: 'Asia/Kolkata',
      day: '2-digit',
      month: 'short',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      hour12: true,
    }).format(date) + ' IST'
  );
}

/**
 * Ensures only an authenticated human operator (never an agent/bot/cron/automation)
 * can trigger E-Way Bill cancellation or validity extension.
 */
export function isHumanEwayOperator(authUser: { username?: string; role?: string } | null | undefined): boolean {
  if (!authUser) return false;
  const username = String(authUser.username || '').trim();
  const role = String(authUser.role || '').trim();
  if (!username) return false;
  if (/^(agent|bot|system|cron|automation|ai|worker|scheduler)$/i.test(role)) return false;
  if (/^(e-?way.*agent|auto.*agent|system|bot|cron)$/i.test(username)) return false;
  return true;
}

/**
 * Pre-validates E-Way Bill generation BEFORE calling the external NIC/GSTIN API.
 * Strictly enforces NIC Jan 1, 2025 advisory: base document (invoice/challan/credit note)
 * cannot be dated more than 180 days prior to the E-Way Bill generation date.
 */
export function evaluateEwayGeneratePolicy(
  docDateRaw: string | Date | null | undefined,
  now: Date = new Date()
): EwayGeneratePolicyResult {
  const docDateAt = parseEwayIstDateTime(docDateRaw, { endOfDayIfDateOnly: false });
  if (!docDateAt) {
    return {
      allowed: false,
      status: 'MISSING_DOC_DATE',
      docDateAt: null,
      docAgeDays: null,
      maxAllowedAgeDays: EWAY_GENERATION_MAX_DOC_AGE_DAYS,
      reason: 'Base document date (docDate) is missing or invalid. E-Way Bill generation blocked before calling the API (NIC 180-day document age rule).',
    };
  }

  // Compare whole IST calendar days so same-day generation is always safe
  const docAgeMs = now.getTime() - docDateAt.getTime();
  const docAgeDays = Math.floor(docAgeMs / (24 * 60 * 60 * 1000));

  if (docAgeDays > EWAY_GENERATION_MAX_DOC_AGE_DAYS) {
    return {
      allowed: false,
      status: 'DOC_OLDER_THAN_180_DAYS',
      docDateAt: docDateAt.toISOString(),
      docAgeDays,
      maxAllowedAgeDays: EWAY_GENERATION_MAX_DOC_AGE_DAYS,
      reason: `Under NIC/GSTN rules (effective Jan 1, 2025), an E-Way Bill cannot be generated for a document older than 180 days. Document date: ${formatIstPolicyTime(docDateAt)} (${docAgeDays} days old). Request blocked before calling the API.`,
    };
  }

  return {
    allowed: true,
    status: 'ELIGIBLE',
    docDateAt: docDateAt.toISOString(),
    docAgeDays: Math.max(0, docAgeDays),
    maxAllowedAgeDays: EWAY_GENERATION_MAX_DOC_AGE_DAYS,
    reason: `Document date is within the 180-day NIC generation limit (${Math.max(0, docAgeDays)} days old).`,
  };
}

/**
 * Pre-validates E-Way Bill cancellation BEFORE calling the external NIC/GSTIN API.
 * Strictly enforces GST Rule 138(9): cancellation is permitted only within 24 hours
 * of generation (tracked from stored eWayBillDate, or createdAt only when eWayBillDate is blank).
 */
export function evaluateEwayCancelPolicy(
  bill: {
    eWayBillNo?: string | null;
    eWayBillDate?: string | Date | null;
    eWayBillStatus?: string | null;
    isCancelled?: boolean | null;
    eWayBillVerifiedInTransit?: boolean | null;
    createdAt?: string | Date | null;
  } | null | undefined,
  now: Date = new Date()
): EwayCancelPolicyResult {
  if (!bill) {
    return {
      allowed: false,
      status: 'NOT_FOUND',
      generatedAt: null,
      deadlineAt: null,
      remainingMs: null,
      timestampSource: null,
      reason: 'E-Way Bill record not found in the system, so generation time cannot be verified before calling the cancellation API (GST Rule 138(9)).',
    };
  }

  if (String(bill.eWayBillStatus || '').toUpperCase() === 'CANCELLED' || bill.isCancelled === true) {
    return {
      allowed: false,
      status: 'ALREADY_CANCELLED',
      generatedAt: null,
      deadlineAt: null,
      remainingMs: 0,
      timestampSource: null,
      reason: 'This E-Way Bill is already marked as cancelled. Request blocked before calling the API.',
    };
  }

  if (bill.eWayBillVerifiedInTransit === true) {
    return {
      allowed: false,
      status: 'VERIFIED_IN_TRANSIT',
      generatedAt: null,
      deadlineAt: null,
      remainingMs: 0,
      timestampSource: null,
      reason: 'Under GST Rule 138(9), an E-Way Bill that has been verified in transit cannot be cancelled. Request blocked before calling the API.',
    };
  }

  const rawEwbDate = String(bill.eWayBillDate ?? '').trim();
  let generatedAt: Date | null = null;
  let timestampSource: 'eWayBillDate' | 'createdAt' | null = null;

  if (rawEwbDate) {
    generatedAt = parseEwayIstDateTime(bill.eWayBillDate, { endOfDayIfDateOnly: false });
    if (generatedAt) timestampSource = 'eWayBillDate';
  } else if (bill.createdAt) {
    generatedAt = parseEwayIstDateTime(bill.createdAt, { endOfDayIfDateOnly: false });
    if (generatedAt) timestampSource = 'createdAt';
  }

  if (!generatedAt || !timestampSource) {
    return {
      allowed: false,
      status: 'MISSING_TIMESTAMP',
      generatedAt: null,
      deadlineAt: null,
      remainingMs: null,
      timestampSource: null,
      reason: 'E-Way Bill generation timestamp is missing or invalid in the system. Cancellation request blocked before calling the API until generation time is verified.',
    };
  }

  const deadlineAt = new Date(generatedAt.getTime() + EWAY_CANCEL_WINDOW_MS);
  const remainingMs = deadlineAt.getTime() - now.getTime();

  if (remainingMs < 0) {
    return {
      allowed: false,
      status: 'EXPIRED_24H',
      generatedAt: generatedAt.toISOString(),
      deadlineAt: deadlineAt.toISOString(),
      remainingMs: 0,
      timestampSource,
      reason: `Under GST Rule 138(9), cancellation is only allowed within 24 hours of generation. Generated on ${formatIstPolicyTime(generatedAt)}; cancellation window closed on ${formatIstPolicyTime(deadlineAt)}. Request blocked before calling the API.`,
    };
  }

  return {
    allowed: true,
    status: 'ELIGIBLE',
    generatedAt: generatedAt.toISOString(),
    deadlineAt: deadlineAt.toISOString(),
    remainingMs,
    timestampSource,
    reason: `Eligible for manual cancellation until ${formatIstPolicyTime(deadlineAt)} (GST Rule 138(9), 24-hour window from ${formatIstPolicyTime(generatedAt)}).`,
  };
}

/**
 * Pre-validates E-Way Bill validity extension BEFORE calling the external NIC/GSTIN API.
 * Strictly enforces:
 * - GST Rule 138(10): extension allowed only from 8 hours before expiry until 8 hours after expiry.
 * - NIC Jan 1, 2025 advisory: total extension hard-capped at 360 days from original EWB generation.
 */
export function evaluateEwayExtendPolicy(
  bill: {
    eWayBillNo?: string | null;
    eWayBillDate?: string | Date | null;
    createdAt?: string | Date | null;
    eWayBillValidUpto?: string | Date | null;
    eWayBillStatus?: string | null;
    isCancelled?: boolean | null;
  } | null | undefined,
  now: Date = new Date()
): EwayExtendPolicyResult {
  if (!bill) {
    return {
      allowed: false,
      status: 'NOT_FOUND',
      validUptoAt: null,
      windowStartAt: null,
      windowEndAt: null,
      maxExtensionDateAt: null,
      remainingMs: null,
      reason: 'E-Way Bill record not found in the system, so validity expiry cannot be verified before calling the extension API (GST Rule 138(10)).',
    };
  }

  if (String(bill.eWayBillStatus || '').toUpperCase() === 'CANCELLED' || bill.isCancelled === true) {
    return {
      allowed: false,
      status: 'ALREADY_CANCELLED',
      validUptoAt: null,
      windowStartAt: null,
      windowEndAt: null,
      maxExtensionDateAt: null,
      remainingMs: 0,
      reason: 'Cannot extend validity of a cancelled E-Way Bill. Request blocked before calling the API.',
    };
  }

  const rawGen = String(bill.eWayBillDate ?? '').trim();
  const generatedAt = rawGen
    ? parseEwayIstDateTime(bill.eWayBillDate, { endOfDayIfDateOnly: false })
    : bill.createdAt
    ? parseEwayIstDateTime(bill.createdAt, { endOfDayIfDateOnly: false })
    : null;
  const maxExtensionDateAt = generatedAt
    ? new Date(generatedAt.getTime() + EWAY_EXTENSION_MAX_TOTAL_MS)
    : null;

  const validUptoAt = parseEwayIstDateTime(bill.eWayBillValidUpto, { endOfDayIfDateOnly: true });
  if (!validUptoAt) {
    return {
      allowed: false,
      status: 'MISSING_TIMESTAMP',
      validUptoAt: null,
      windowStartAt: null,
      windowEndAt: null,
      maxExtensionDateAt: maxExtensionDateAt ? maxExtensionDateAt.toISOString() : null,
      remainingMs: null,
      reason: 'E-Way Bill expiry timestamp (validUpto) is missing or invalid in the system. Extension request blocked before calling the API until validity time is verified.',
    };
  }

  const nowMs = now.getTime();
  if (maxExtensionDateAt && nowMs > maxExtensionDateAt.getTime()) {
    return {
      allowed: false,
      status: 'EXCEEDED_360D_CAP',
      validUptoAt: validUptoAt.toISOString(),
      windowStartAt: new Date(validUptoAt.getTime() - EWAY_EXTEND_WINDOW_BEFORE_MS).toISOString(),
      windowEndAt: new Date(validUptoAt.getTime() + EWAY_EXTEND_WINDOW_AFTER_MS).toISOString(),
      maxExtensionDateAt: maxExtensionDateAt.toISOString(),
      remainingMs: 0,
      reason: `Under NIC/GSTN rules (effective Jan 1, 2025), E-Way Bill validity cannot be extended beyond 360 days from original generation (${formatIstPolicyTime(maxExtensionDateAt)}). Request blocked before calling the API.`,
    };
  }

  const windowStartAt = new Date(validUptoAt.getTime() - EWAY_EXTEND_WINDOW_BEFORE_MS);
  const windowEndAt = new Date(validUptoAt.getTime() + EWAY_EXTEND_WINDOW_AFTER_MS);

  if (nowMs < windowStartAt.getTime()) {
    return {
      allowed: false,
      status: 'BEFORE_WINDOW',
      validUptoAt: validUptoAt.toISOString(),
      windowStartAt: windowStartAt.toISOString(),
      windowEndAt: windowEndAt.toISOString(),
      maxExtensionDateAt: maxExtensionDateAt ? maxExtensionDateAt.toISOString() : null,
      remainingMs: windowEndAt.getTime() - nowMs,
      reason: `Under GST Rule 138(10), validity extension is allowed only from 8 hours before expiry. Current expiry: ${formatIstPolicyTime(validUptoAt)}; extension window opens on ${formatIstPolicyTime(windowStartAt)}. Request blocked before calling the API.`,
    };
  }

  if (nowMs > windowEndAt.getTime()) {
    return {
      allowed: false,
      status: 'AFTER_WINDOW',
      validUptoAt: validUptoAt.toISOString(),
      windowStartAt: windowStartAt.toISOString(),
      windowEndAt: windowEndAt.toISOString(),
      maxExtensionDateAt: maxExtensionDateAt ? maxExtensionDateAt.toISOString() : null,
      remainingMs: 0,
      reason: `Under GST Rule 138(10), validity extension window closed 8 hours after expiry (${formatIstPolicyTime(windowEndAt)}). Request blocked before calling the API.`,
    };
  }

  return {
    allowed: true,
    status: 'ELIGIBLE',
    validUptoAt: validUptoAt.toISOString(),
    windowStartAt: windowStartAt.toISOString(),
    windowEndAt: windowEndAt.toISOString(),
    maxExtensionDateAt: maxExtensionDateAt ? maxExtensionDateAt.toISOString() : null,
    remainingMs: windowEndAt.getTime() - nowMs,
    reason: `Eligible for manual validity extension until ${formatIstPolicyTime(windowEndAt)} (GST Rule 138(10)${maxExtensionDateAt ? `; 360-day cap: ${formatIstPolicyTime(maxExtensionDateAt)}` : ''}).`,
  };
}
