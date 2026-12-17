import { computeBlindIndex } from '@/lib/cryptoEngine';

export interface ReceiptUniqueInput {
  warehouse?: string | null;
  receipt?: string | null;
  date?: string | null;
  marks?: string | null;
  mainMarka?: string | null;
  subMarka?: string | null;
}

export interface NormalizedReceiptUniqueTuple {
  warehouseNorm: string;
  receiptNorm: string;
  dateNorm: string;
  marksNorm: string;
}

/**
 * Normalizes Warehouse Name + Receipt No. + Date + Marks so that
 * minor case/whitespace differences always resolve to the exact same unique receipt identity.
 */
export function normalizeReceiptUniqueTuple(input: ReceiptUniqueInput): NormalizedReceiptUniqueTuple {
  const warehouseRaw = String(input.warehouse || 'China Warehouse').trim().replace(/\s+/g, ' ');
  const receiptRaw = String(input.receipt || '').trim().replace(/\s+/g, '');
  const dateRaw = String(input.date || '').trim().slice(0, 10);

  // Resolve effective Marks from explicit `marks`, or `mainMarka` (+ optional `subMarka` if mainMarka empty)
  const rawMark =
    input.marks !== undefined && input.marks !== null && String(input.marks).trim() !== ''
      ? String(input.marks)
      : String(input.mainMarka || input.subMarka || '');
  const marksClean = rawMark.trim().replace(/\s+/g, ' ');

  return {
    warehouseNorm: warehouseRaw.toUpperCase(),
    receiptNorm: receiptRaw.toUpperCase(),
    dateNorm: dateRaw.toUpperCase(),
    marksNorm: marksClean.toUpperCase(),
  };
}

/**
 * Deterministic E2EE-safe Unique Key for a Receipt:
 *   Warehouse Name + Receipt No. + Date + Marks = ALWAYS UNIQUE
 *
 * Uses HMAC-SHA256 (`computeBlindIndex`) so sensitive Marks plaintext is never leaked in an index key,
 * while guaranteeing 100% deterministic uniqueness in MongoDB.
 */
export function computeReceiptUniqueKey(input: ReceiptUniqueInput): string {
  const { warehouseNorm, receiptNorm, dateNorm, marksNorm } = normalizeReceiptUniqueTuple(input);
  if (!receiptNorm) return '';
  const canonical = `WH:${warehouseNorm}|REC:${receiptNorm}|DT:${dateNorm}|MK:${marksNorm}`;
  const hash = computeBlindIndex(canonical);
  return `ruq_v1:${hash}`;
}

/**
 * Human-readable display label for the 4-part unique receipt identity (only used on decrypted data in memory/UI).
 */
export function formatReceiptUniqueLabel(input: ReceiptUniqueInput): string {
  const wh = String(input.warehouse || 'China Warehouse').trim() || 'China Warehouse';
  const rec = String(input.receipt || '').trim() || 'N/A';
  const dt = String(input.date || '').trim().slice(0, 10) || 'No-Date';
  const mk =
    (input.marks !== undefined && input.marks !== null && String(input.marks).trim() !== ''
      ? String(input.marks).trim()
      : String(input.mainMarka || input.subMarka || '').trim()) || 'NO-MARK';
  return `${wh} + #${rec} + ${dt} + ${mk}`;
}

/**
 * Normalizes a party/ledger Mobile No. into a canonical 10-digit (Indian) or international digits key
 * for primary party matching and same-mobile multi-ledger detection.
 */
export function normalizePartyMobile(rawMobile?: string | null): string {
  const digits = String(rawMobile || '').replace(/\D/g, '');
  if (!digits) return '';
  // Standardize 91XXXXXXXXXX (12 digits starting with 91) or 0XXXXXXXXXX (11 digits starting with 0) to 10 digits
  if (digits.length === 12 && digits.startsWith('91')) {
    return digits.slice(2);
  }
  if (digits.length === 11 && digits.startsWith('0')) {
    return digits.slice(1);
  }
  return digits;
}

/**
 * Validates that a primary Mobile No. has 10 to 15 digits.
 */
export function isValidPartyMobile(rawMobile?: string | null): boolean {
  const norm = normalizePartyMobile(rawMobile);
  return norm.length >= 10 && norm.length <= 15;
}

/**
 * Deterministic E2EE-safe Party Group Key derived from Primary Mobile No.
 * Any two ledgers sharing the same Mobile No. share the exact same `partyGroupKey`,
 * linking them to the same party automatically while keeping the phone number encrypted at rest.
 */
export function computePartyGroupKeyFromMobile(rawMobile?: string | null): string {
  const norm = normalizePartyMobile(rawMobile);
  if (!norm) return '';
  return `pty_mob_v1:${computeBlindIndex(norm)}`;
}
