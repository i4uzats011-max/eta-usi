export const HUMAN_ETA_LOCK_DAYS = 7;
export const HUMAN_ETA_LOCK_MS = HUMAN_ETA_LOCK_DAYS * 24 * 60 * 60 * 1000;

export interface HumanEtaLockStatus {
  isLocked: boolean;
  reason: 'HUMAN_LOCK_ACTIVE' | 'HUMAN_LOCK_EXPIRED' | 'NO_HUMAN_LOCK';
  enteredBy: string;
  source: string;
  enteredAt: Date | null;
  enteredAtIso: string;
  lockedUntil: Date | null;
  lockedUntilIso: string;
  remainingMs: number;
  remainingDays: number;
  remainingHours: number;
}

export interface EtaAuditRemarkItem {
  date: string;
  remarks: string;
  createdAt: Date;
  createdBy: string;
}

const NON_HUMAN_ROLE_REGEX = /^(agent|bot|system|cron)$/i;
const NON_HUMAN_NAME_REGEX = /(tracking agent|auto-update|boe clearance agent|midnight|cron|ml engine|\(auto\))/i;

/**
 * Format a Date as YYYY-MM-DD in India Standard Time (Asia/Kolkata).
 */
export function getIstYmdFromDate(at: Date = new Date()): string {
  const ist = new Date(at.getTime() + 5.5 * 3600 * 1000);
  return ist.toISOString().slice(0, 10);
}

/**
 * Format a Date in concise, unambiguous India Standard Time (e.g. "23 Dec 2026, 02:45:10 PM IST").
 */
export function formatIstDateTime(at: Date = new Date()): string {
  try {
    const formatted = new Intl.DateTimeFormat('en-IN', {
      timeZone: 'Asia/Kolkata',
      day: '2-digit',
      month: 'short',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: true,
    }).format(at);
    return `${formatted} IST`;
  } catch {
    const ist = new Date(at.getTime() + 5.5 * 3600 * 1000);
    return `${ist.toISOString().replace('T', ' ').slice(0, 19)} IST`;
  }
}

/**
 * Normalize an ETA string for change detection, treating empty placeholders uniformly as ''.
 */
export function normalizeEtaCompareValue(val?: any): string {
  const raw = String(val ?? '').trim();
  if (!raw || /^(pending|n\/a|na|null|undefined|-|—)$/i.test(raw)) {
    return '';
  }
  if (/^\d{4}-\d{2}-\d{2}/.test(raw)) {
    return raw.slice(0, 10);
  }
  return raw;
}

/**
 * Parse a loose timestamp/ISO string into a valid Date or null.
 */
function toValidDate(val: any): Date | null {
  if (!val) return null;
  const d = val instanceof Date ? val : new Date(val);
  return Number.isFinite(d.getTime()) ? d : null;
}

/**
 * Check whether an actor name + role represents a human operator rather than an automated agent/cron.
 */
export function isHumanModifier(username?: string, role?: string): boolean {
  const cleanRole = String(role || '').trim();
  const cleanUser = String(username || '').trim();
  if (cleanRole && NON_HUMAN_ROLE_REGEX.test(cleanRole)) {
    return false;
  }
  if (cleanUser && NON_HUMAN_NAME_REGEX.test(cleanUser)) {
    return false;
  }
  return Boolean(cleanRole || cleanUser);
}

/**
 * Determine whether a container/shipment currently has an active 7-day human ETA lock.
 * If a human entered or updated the ETA within the last 7 days, machine/agent auto-updates
 * MUST NOT overwrite the ETA. Once 7 days pass with no human update, the lock expires
 * and automated agents are allowed to update ETA again.
 */
export function getHumanEtaLockStatus(doc: any, now: Date = new Date()): HumanEtaLockStatus {
  if (!doc || typeof doc !== 'object') {
    return {
      isLocked: false,
      reason: 'NO_HUMAN_LOCK',
      enteredBy: '',
      source: '',
      enteredAt: null,
      enteredAtIso: '',
      lockedUntil: null,
      lockedUntilIso: '',
      remainingMs: 0,
      remainingDays: 0,
      remainingHours: 0,
    };
  }

  let enteredAt: Date | null = toValidDate(doc.humanEtaUpdatedAt);
  let lockedUntil: Date | null = toValidDate(doc.humanEtaLockedUntil);
  let enteredBy = String(doc.humanEtaEnteredBy || '').trim();
  let source = String(doc.humanEtaSource || '').trim();

  // Compatibility bridge for existing User Anchor Excel edits before humanEtaUpdatedAt column existed
  if (!enteredAt && doc.stageTrackingMeta?.userAnchorLocked) {
    const anchorAt = toValidDate(doc.stageTrackingMeta?.userAnchorUpdatedAt);
    if (anchorAt) {
      enteredAt = anchorAt;
      enteredBy = enteredBy || String(doc.stageTrackingMeta?.userAnchorUpdatedBy || doc.lastModifiedBy || 'Operator').trim();
      source = source || 'User Anchor Excel';
    }
  }

  // Fallback compatibility if a human role touched etaUpdatedAt without humanEtaUpdatedAt
  if (!enteredAt && doc.etaUpdatedAt && isHumanModifier(doc.lastModifiedBy, doc.lastModifiedByRole)) {
    const etaModAt = toValidDate(doc.etaUpdatedAt);
    if (etaModAt) {
      enteredAt = etaModAt;
      enteredBy = enteredBy || String(doc.lastModifiedBy || 'Admin').trim();
      source = source || String(doc.lastModifiedByRole || 'Human Update').trim();
    }
  }

  if (!enteredAt) {
    return {
      isLocked: false,
      reason: 'NO_HUMAN_LOCK',
      enteredBy: '',
      source: '',
      enteredAt: null,
      enteredAtIso: '',
      lockedUntil: null,
      lockedUntilIso: '',
      remainingMs: 0,
      remainingDays: 0,
      remainingHours: 0,
    };
  }

  if (!lockedUntil || lockedUntil.getTime() < enteredAt.getTime()) {
    lockedUntil = new Date(enteredAt.getTime() + HUMAN_ETA_LOCK_MS);
  }

  const remainingMs = lockedUntil.getTime() - now.getTime();
  const isLocked = remainingMs > 0;

  return {
    isLocked,
    reason: isLocked ? 'HUMAN_LOCK_ACTIVE' : 'HUMAN_LOCK_EXPIRED',
    enteredBy: enteredBy || 'Human User',
    source: source || 'Manual Entry',
    enteredAt,
    enteredAtIso: enteredAt.toISOString(),
    lockedUntil,
    lockedUntilIso: lockedUntil.toISOString(),
    remainingMs: Math.max(0, remainingMs),
    remainingDays: isLocked ? Math.floor(remainingMs / (24 * 60 * 60 * 1000)) : 0,
    remainingHours: isLocked ? Math.max(1, Math.ceil(remainingMs / (60 * 60 * 1000))) : 0,
  };
}

export function computeDueOrOverdueExtendedEta(params: {
  candidateEta?: any;
  todayIst?: string;
  isDelivered?: boolean;
  extendDays?: number;
  confidencePct?: number;
  lastExtendedIstDate?: string;
}): {
  eta: string;
  extended: boolean;
  reason: string;
  trigger?: 'DUE_OR_OVERDUE' | 'LOW_CONFIDENCE_T_MINUS_2';
} {
  const cleanEta = normalizeEtaCompareValue(params.candidateEta);
  if (params.isDelivered || !cleanEta || !/^\d{4}-\d{2}-\d{2}$/.test(cleanEta)) {
    return {
      eta: cleanEta || String(params.candidateEta || '').trim(),
      extended: false,
      reason: '',
    };
  }
  const today = (params.todayIst && /^\d{4}-\d{2}-\d{2}$/.test(params.todayIst))
    ? params.todayIst
    : getIstYmdFromDate();
  const extendDays = Math.max(1, Math.round(params.extendDays ?? 2));
  const [cy, cm, cd] = cleanEta.split('-').map(Number);
  const [ty, tm, td] = today.split('-').map(Number);
  const daysUntilEta = Math.round(
    (Date.UTC(cy, cm - 1, cd) - Date.UTC(ty, tm - 1, td)) / 86400000
  );

  // Rule 1: If ETA <= today (due today or overdue) and not delivered, always extend +2d from today.
  if (daysUntilEta <= 0) {
    const nextYmd = new Date(Date.UTC(ty, tm - 1, td + extendDays)).toISOString().slice(0, 10);
    return {
      eta: nextYmd,
      extended: true,
      trigger: 'DUE_OR_OVERDUE',
      reason:
        cleanEta === today
          ? `Container ETA due today (${cleanEta}) and not delivered -> extended +${extendDays}d to ${nextYmd}`
          : `Container ETA overdue (${cleanEta} < ${today}) and not delivered -> extended +${extendDays}d from today to ${nextYmd}`,
    };
  }

  // Rule 2: If system ETA confidence is <= 95% (not >95%) and (ETA - 2d) <= today, pre-extend ETA by +2d once per IST day.
  const hasConf = typeof params.confidencePct === 'number' && !isNaN(params.confidencePct);
  if (
    hasConf &&
    (params.confidencePct as number) <= 95 &&
    daysUntilEta <= extendDays &&
    params.lastExtendedIstDate !== today
  ) {
    const nextYmd = new Date(Date.UTC(cy, cm - 1, cd + extendDays)).toISOString().slice(0, 10);
    return {
      eta: nextYmd,
      extended: true,
      trigger: 'LOW_CONFIDENCE_T_MINUS_2',
      reason: `System ETA confidence ${Math.round(params.confidencePct as number)}% <= 95% and ETA - ${extendDays}d <= today (${cleanEta} -> ${today}) -> pre-extended +${extendDays}d to ${nextYmd}`,
    };
  }

  return { eta: cleanEta, extended: false, reason: '' };
}

/**
 * Convenience boolean wrapper around getHumanEtaLockStatus.
 */
export function isHumanEtaLocked(doc: any, now: Date = new Date()): boolean {
  return getHumanEtaLockStatus(doc, now).isLocked;
}

/**
 * Build DB $set fields that stamp a fresh 7-day human ETA protection window.
 */
export function buildHumanEtaLockFields(params: {
  username: string;
  role?: string;
  source: string;
  now?: Date;
}): {
  humanEtaUpdatedAt: Date;
  humanEtaLockedUntil: Date;
  humanEtaEnteredBy: string;
  humanEtaSource: string;
} {
  const now = params.now || new Date();
  const lockedUntil = new Date(now.getTime() + HUMAN_ETA_LOCK_MS);
  const cleanUser = String(params.username || 'admin').trim() || 'admin';
  const cleanRole = String(params.role || '').trim();
  const enteredBy = cleanRole && !cleanUser.toLowerCase().includes(cleanRole.toLowerCase())
    ? `${cleanUser} (${cleanRole})`
    : cleanUser;

  return {
    humanEtaUpdatedAt: now,
    humanEtaLockedUntil: lockedUntil,
    humanEtaEnteredBy: enteredBy,
    humanEtaSource: String(params.source || 'Manual ETA Entry').trim(),
  };
}

/**
 * Check whether two ETA values differ meaningfully (ignoring Pending/N/A equivalence).
 */
export function hasActualEtaChange(prevEta?: any, newEta?: any): boolean {
  const cleanNew = normalizeEtaCompareValue(newEta);
  if (!cleanNew) return false;
  const cleanOld = normalizeEtaCompareValue(prevEta);
  return cleanOld.toLowerCase() !== cleanNew.toLowerCase();
}

/**
 * Build a uniform auto-generated audit remark recording:
 * - What ETA was (Was)
 * - What ETA changed to (New)
 * - Which user/agent made the change (User)
 * - Through what path/tool/workflow (Through)
 * - Exact IST timestamp (Time)
 */
export function buildEtaAuditRemark(params: {
  prevEta?: any;
  newEta?: any;
  changedBy: string;
  changedByRole?: string;
  through: string;
  at?: Date;
  extraNote?: string;
}): EtaAuditRemarkItem | null {
  const cleanNew = normalizeEtaCompareValue(params.newEta);
  if (!cleanNew) return null;

  const cleanOld = normalizeEtaCompareValue(params.prevEta);
  if (cleanOld.toLowerCase() === cleanNew.toLowerCase()) {
    return null;
  }

  const at = params.at || new Date();
  const prevDisplay = cleanOld || 'Pending';
  const newDisplay = cleanNew;
  const actorName = String(params.changedBy || 'System').trim() || 'System';
  const roleLabel = String(params.changedByRole || '').trim();
  const actorDisplay =
    roleLabel && !actorName.toLowerCase().includes(roleLabel.toLowerCase())
      ? `${actorName} (${roleLabel})`
      : actorName;
  const throughDisplay = String(params.through || 'Manual Entry').trim() || 'Manual Entry';
  const istTime = formatIstDateTime(at);
  const notePart = String(params.extraNote || '').trim();

  const remarkLine =
    `[ETA Altered] Was: ${prevDisplay} ➔ New: ${newDisplay} | User: ${actorDisplay} | Through: ${throughDisplay} | Time: ${istTime}` +
    (notePart ? ` | Note: ${notePart}` : '');

  return {
    date: getIstYmdFromDate(at),
    remarks: remarkLine,
    createdAt: at,
    createdBy: `${actorName} via ${throughDisplay}`,
  };
}

/**
 * Normalize a delivery date string (YYYY-MM-DD or DD-MM-YYYY or DD/MM/YY) into YYYY-MM-DD for equality checks.
 */
export function normalizeDeliveryDateCompareValue(val?: any): string {
  const s = String(val ?? '').trim();
  if (!s || /^(—|-|n\/a|pending|in transit|null|undefined)$/i.test(s)) return '';
  const iso = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (iso) return `${iso[1]}-${iso[2]}-${iso[3]}`;
  const dmy = s.match(/^(\d{1,2})[-\/](\d{1,2})[-\/](\d{2,4})$/);
  if (dmy) {
    const day = dmy[1].padStart(2, '0');
    const month = dmy[2].padStart(2, '0');
    const yr = dmy[3].length === 2 ? `20${dmy[3]}` : dmy[3];
    return `${yr}-${month}-${day}`;
  }
  return s.toLowerCase();
}

/**
 * Guard: once a container is Delivered and already has a deliveryDate set,
 * that delivery date cannot be changed unless the user explicitly confirms twice
 * (confirmStep1 === true AND confirmStep2Date matching the new deliveryDate).
 */
export function checkDeliveredDateChangeLock(params: {
  isAlreadyDelivered: boolean;
  existingDeliveryDate?: any;
  requestedDeliveryDate?: any;
  confirmStep1?: boolean;
  confirmStep2Date?: any;
}): {
  allowed: boolean;
  existingDate: string;
  requestedDate: string;
  reason?: string;
} {
  const existingDate = normalizeDeliveryDateCompareValue(params.existingDeliveryDate);
  const requestedDate = normalizeDeliveryDateCompareValue(params.requestedDeliveryDate);

  if (!params.isAlreadyDelivered || !existingDate || !requestedDate || existingDate === requestedDate) {
    return { allowed: true, existingDate, requestedDate };
  }

  const step1Ok = params.confirmStep1 === true;
  const step2Norm = normalizeDeliveryDateCompareValue(params.confirmStep2Date);
  const step2Ok = Boolean(step2Norm && step2Norm === requestedDate);

  if (step1Ok && step2Ok) {
    return { allowed: true, existingDate, requestedDate };
  }

  return {
    allowed: false,
    existingDate,
    requestedDate,
    reason: `Delivery date is locked (${existingDate}) because container is already Delivered. Changing it to ${requestedDate} requires 2-step user confirmation.`,
  };
}

/**
 * Normalize status labels for reliable change detection.
 */
export function normalizeStatusCompareValue(val?: any): string {
  const s = String(val ?? '').trim();
  if (!s || /^(—|-|n\/a|null|undefined)$/i.test(s)) return '';
  return s.replace(/\s+/g, ' ');
}

/**
 * Returns true when newStatus represents a meaningful status transition from prevStatus.
 */
export function hasActualStatusChange(prevStatus?: any, newStatus?: any): boolean {
  const cleanNew = normalizeStatusCompareValue(newStatus);
  if (!cleanNew) return false;
  const cleanOld = normalizeStatusCompareValue(prevStatus);
  return cleanOld.toLowerCase() !== cleanNew.toLowerCase();
}

/**
 * Build a uniform auto-generated audit remark whenever container/shipment status changes.
 */
export function buildStatusAuditRemark(params: {
  prevStatus?: any;
  newStatus?: any;
  changedBy: string;
  changedByRole?: string;
  through: string;
  at?: Date;
  extraNote?: string;
}): EtaAuditRemarkItem | null {
  const cleanNew = normalizeStatusCompareValue(params.newStatus);
  if (!cleanNew) return null;

  const cleanOld = normalizeStatusCompareValue(params.prevStatus);
  if (cleanOld.toLowerCase() === cleanNew.toLowerCase()) {
    return null;
  }

  const at = params.at || new Date();
  const prevDisplay = cleanOld || 'Pending';
  const actorName = String(params.changedBy || 'System').trim() || 'System';
  const roleLabel = String(params.changedByRole || '').trim();
  const actorDisplay =
    roleLabel && !actorName.toLowerCase().includes(roleLabel.toLowerCase())
      ? `${actorName} (${roleLabel})`
      : actorName;
  const throughDisplay = String(params.through || 'System').trim() || 'System';
  const istTime = formatIstDateTime(at);
  const notePart = String(params.extraNote || '').trim();

  const remarkLine =
    `[Status Changed] Was: ${prevDisplay} ➔ New: ${cleanNew} | User: ${actorDisplay} | Through: ${throughDisplay} | Time: ${istTime}` +
    (notePart ? ` | Note: ${notePart}` : '');

  return {
    date: getIstYmdFromDate(at),
    remarks: remarkLine,
    createdAt: at,
    createdBy: `${actorName} via ${throughDisplay}`,
  };
}
