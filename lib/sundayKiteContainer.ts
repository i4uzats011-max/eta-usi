/**
 * SUNDAYKITE 6-Letter Salted External Container Numbering System
 *
 * Digit -> Letter Map (10 unique letters of "SUNDAYKITE"):
 *   1 -> S, 2 -> U, 3 -> N, 4 -> D, 5 -> A,
 *   6 -> Y, 7 -> K, 8 -> I, 9 -> T, 0 -> E
 *
 * Encoding (for Public / External Views, Public Links, Public Search, Public Chat):
 *   - Takes the numeric container number (e.g. USSI-301 -> "0301" -> "ENES")
 *   - Injects 2 deterministic-random "salty" characters from the 16 non-SUNDAYKITE letters
 *     (B, C, F, G, H, J, L, M, O, P, Q, R, V, W, X, Z) at 2 unpredictable positions
 *   - Produces a 6-character uppercase code (e.g. "BENVFS") so external users cannot predict
 *     container sequences or see internal USSI-301 / USSI-102 numbers.
 *
 * Decoding (Public Search / Public Chat):
 *   - Validates strictly 6 letters with exactly 4 SUNDAYKITE letters + 2 salt letters
 *   - Strips the 2 salt letters and decodes the 4 SUNDAYKITE letters back to the 4-digit
 *     container number (e.g. "0301" -> 301 -> matches USSI-301).
 *
 * Internal Users (Admin, Staff, Sales Head, Operations, etc.) continue using USSI-102 / USSI-301.
 */

import { SUNDAYKITE_MEANINGFUL_WORDS } from '@/lib/sundayKiteWords';

const DIGIT_TO_LETTER: Record<string, string> = {
  '1': 'S',
  '2': 'U',
  '3': 'N',
  '4': 'D',
  '5': 'A',
  '6': 'Y',
  '7': 'K',
  '8': 'I',
  '9': 'T',
  '0': 'E',
};

const LETTER_TO_DIGIT: Record<string, string> = {
  S: '1',
  U: '2',
  N: '3',
  D: '4',
  A: '5',
  Y: '6',
  K: '7',
  I: '8',
  T: '9',
  E: '0',
};

// 3 fixed salt letters strictly OUTSIDE {S, U, N, D, A, Y, K, I, T, E} — repeatedly ignored on decode!
// O, R, L (1 vowel + 2 common consonants) produce clean, pronounceable 6-letter codes for every 4-digit container (0001..2000)!
export const SUNDAYKITE_SALT_ALPHABET = 'ORL';
export const SUNDAYKITE_SALT_LETTERS = ['O', 'R', 'L'] as const;
const SALT_ALPHABET = SUNDAYKITE_SALT_ALPHABET;
// Accept both new 3-letter salt (O, R, L) and legacy 16-letter salt on decode so old shared links keep working
const LEGACY_SALT_SET = new Set('BCFGHJLMOPQRVWXZ'.split(''));
const SALT_SET = new Set(SALT_ALPHABET.split(''));

/**
 * Returns current Indian Financial Year label (April -> March resets container sequence 0001..2000).
 */
export function getSundayKiteFinancialYear(date = new Date()): string {
  const y = date.getFullYear();
  const m = date.getMonth(); // 0=Jan .. 3=Apr
  const startYear = m >= 3 ? y : y - 1;
  return `FY${String(startYear).slice(-2)}-${String(startYear + 1).slice(-2)}`;
}

/**
 * Splits a 6-letter SUNDAYKITE code into per-character metadata for Green (SUNDAYKITE) / Red (Salt) UI rendering.
 */
export function splitSundayKiteCode(code: string): Array<{ char: string; isSalt: boolean; digit?: string }> {
  const clean = String(code || '').trim().toUpperCase().replace(/\s+/g, '');
  return clean.split('').map((char) => {
    const digit = LETTER_TO_DIGIT[char];
    return {
      char,
      isSalt: digit === undefined,
      digit,
    };
  });
}

// Pure-JS deterministic FNV-1a + Murmur-mix hash (works identically on server & browser)
function deterministicHash(input: string): number {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  h ^= h >>> 16;
  h = Math.imul(h, 0x85ebca6b) >>> 0;
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2ae35) >>> 0;
  h ^= h >>> 16;
  return h >>> 0;
}

/**
 * Extracts the numeric portion of an internal container number (e.g. "USSI-301" -> "0301").
 */
export function extractContainerDigits4(internalContainerNo: string): string | null {
  const raw = String(internalContainerNo || '').trim();
  if (!raw) return null;
  // Find numeric group (e.g. 301 in "USSI-301", "USSI 102", "C-1042", "301")
  const match = raw.match(/(\d{1,4})(?!.*\d)/);
  if (!match) return null;
  const num = parseInt(match[1], 10);
  if (!Number.isFinite(num) || num < 0 || num > 9999) return null;
  return String(num).padStart(4, '0');
}

/**
 * Encodes an internal container number (e.g. "USSI-301") into its 6-letter salted SUNDAYKITE public code.
 * Deterministic for the same container number, yet non-sequential & unpredictable externally.
 */
export function encodeSundayKiteContainer(internalContainerNo: string): string {
  const raw = String(internalContainerNo || '').trim();
  if (!raw) return '';
  // If it's already a valid 6-letter SUNDAYKITE code, return it normalized
  if (decodeSundayKiteContainer(raw).valid) {
    return raw.toUpperCase();
  }
  const digits4 = extractContainerDigits4(raw);
  if (!digits4) return raw;
  const numVal = parseInt(digits4, 10);

  // 1. Real 6-letter (4+2) or 7-letter (4+3) English dictionary word for 0001..2000
  const dictWord = SUNDAYKITE_MEANINGFUL_WORDS[numVal];
  if (dictWord) {
    return dictWord;
  }

  // 2. Pronounceable 7-letter (4+3) fallback using vowel/consonant-balanced salt letters
  const core4 = digits4
    .split('')
    .map((d) => DIGIT_TO_LETTER[d] || 'E');

  const secret = process.env.SUNDAYKITE_SALT_SECRET || 'USI_SK_2026_V3';
  const h1 = deterministicHash(`${secret}:pos:${digits4}`);
  const h2 = deterministicHash(`${secret}:chr:${digits4}`);
  const SALT_CONS = 'RLMPBGCHVWF';
  const isVowel = (ch: string) => ch === 'A' || ch === 'E' || ch === 'I' || ch === 'O' || ch === 'U' || ch === 'Y';

  // Build 7-letter word (4 core + 3 salt): alternate consonant/vowel so it reads naturally
  const s1 = isVowel(core4[0]) ? SALT_CONS[h2 % SALT_CONS.length] : 'O';
  const s2 = isVowel(core4[1]) && isVowel(core4[2]) ? SALT_CONS[(h2 >>> 6) % SALT_CONS.length] : 'O';
  const s3 = isVowel(core4[3]) ? SALT_CONS[(h2 >>> 12) % SALT_CONS.length] : SALT_CONS[(h1 >>> 4) % SALT_CONS.length];

  // Place 3 salt letters cleanly around/between the 4 core letters preserving exact core order
  const pattern = h1 % 3;
  if (pattern === 0) return `${s1}${core4[0]}${core4[1]}${s2}${core4[2]}${core4[3]}${s3}`;
  if (pattern === 1) return `${core4[0]}${s1}${core4[1]}${s2}${core4[2]}${s3}${core4[3]}`;
  return `${s1}${core4[0]}${s2}${core4[1]}${core4[2]}${s3}${core4[3]}`;
}

/**
 * Decodes a salted SUNDAYKITE public container code (strictly 4 SUNDAYKITE digits + 2-3 O/R/L or legacy salt letters)
 * back to its exact 4-digit container number (0001..2000 per Financial Year).
 */
export function decodeSundayKiteContainer(publicCode: string): {
  valid: boolean;
  code?: string;
  digits4?: string;
  numberValue?: number;
  numberStr?: string;
  matchRegex?: RegExp;
} {
  const clean = String(publicCode || '').trim().toUpperCase().replace(/\s+/g, '');
  if (!/^[A-Z]{4,9}$/.test(clean)) {
    return { valid: false };
  }

  const coreDigits: string[] = [];
  let saltCount = 0;
  for (const ch of clean) {
    if (LETTER_TO_DIGIT[ch] !== undefined) {
      coreDigits.push(LETTER_TO_DIGIT[ch]);
    } else if (SALT_SET.has(ch) || LEGACY_SALT_SET.has(ch)) {
      saltCount++;
    } else {
      return { valid: false };
    }
  }

  if (coreDigits.length < 1 || coreDigits.length > 4 || saltCount < 1 || saltCount > 6) {
    return { valid: false };
  }

  const digits4 = coreDigits.join('').padStart(4, '0');
  const numberValue = parseInt(digits4, 10);
  const numberStr = String(numberValue);
  // Matches "USSI-301", "USSI 301", "USSI301", "0301", "301" (without matching 1301 or 3010)
  const matchRegex = new RegExp(`(?:^|[^0-9])0*${numberStr}(?:$|[^0-9])`, 'i');

  return {
    valid: true,
    code: clean,
    digits4,
    numberValue,
    numberStr,
    matchRegex,
  };
}

/**
 * Detects if a public/external user is trying to search by raw internal container number
 * (e.g., "USSI-301", "USSI 102", "USSI104", or short 2-4 digit container number like "301").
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
 * Masks any internal container number for public/external responses.
 * Preserves empty / "Pending" / "N/A" / "In Warehouse" / KS-29 Air loading plan codes (`25DEC26-01`, `DEC 26 01`).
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
  const digits4 = extractContainerDigits4(raw);
  if (!digits4) return raw;
  return encodeSundayKiteContainer(raw);
}
