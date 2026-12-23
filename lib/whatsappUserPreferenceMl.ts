import fs from 'fs';
import path from 'path';
import { isLocalRedisConfigured, localRedisCommand } from '@/lib/localRedisTcp';

export interface UserWhatsappPreferenceProfile {
  userKey: string;
  excludedColumns: string[];
  includedColumns: string[];
  hideActualContainer: boolean;
  preferredFormat: '' | 'jpg' | 'pdf' | 'excel' | 'all';
  customInstructions: string[];
  updatedAt: string;
}

export interface PreferenceLearningResult {
  profile: UserWhatsappPreferenceProfile;
  learnedSomething: boolean;
  isEditPreviousListRequest: boolean;
  summaryChanges: string[];
}

const PREFS_FILE_PATH = path.join(process.cwd(), 'ml_customs', 'data', 'whatsapp_user_preferences.json');
const TYPO_ML_FILE_PATH = path.join(process.cwd(), 'ml_customs', 'data', 'whatsapp_typo_ml_map.json');
const REDIS_PREF_PREFIX = 'wa:user:prefs:v1:';
const REDIS_TYPO_ML_KEY = 'wa:ml:typos:v1';

const l1Prefs = new Map<string, UserWhatsappPreferenceProfile>();
let l1TypoMap: Record<string, { corrected: string; hits: number; updatedAt: string }> | null = null;

/**
 * Common English / Hindi / Hinglish / logistics vocabulary that MUST NEVER be
 * auto-learned or rewritten by the self-correction typo map (prevents corrupting
 * words like "not" -> "YOU"/"YES", "are" -> "NAME", "can" -> "CTNS", "hai" -> "HEAT").
 */
export const NON_TYPO_COMMON_WORDS = new Set<string>([
  'THE', 'AND', 'FOR', 'FROM', 'WITH', 'THIS', 'THAT', 'THESE', 'THOSE', 'THEN', 'THAN',
  'NOT', 'NO', 'YES', 'YOU', 'YOUR', 'YOURS', 'OUR', 'OURS', 'THEIR', 'THEY', 'THEM',
  'ARE', 'IS', 'WAS', 'WERE', 'BEEN', 'BEING', 'HAVE', 'HAS', 'HAD', 'CAN', 'COULD',
  'WILL', 'WOULD', 'SHALL', 'SHOULD', 'MAY', 'MIGHT', 'MUST', 'DO', 'DOES', 'DID', 'DONE',
  'MAKE', 'MADE', 'LINK', 'CAR', 'PLZ', 'PLS', 'PLEASE', 'SIR', 'BHAIYA', 'BHAI', 'MADAM',
  'MEI', 'MAIN', 'MERA', 'MERI', 'MERE', 'HUM', 'AAP', 'TUM', 'YEH', 'WOH', 'HAI', 'HAIN',
  'NAHI', 'NAH', 'NAHIN', 'HAN', 'HAAN', 'KYA', 'KYUN', 'KAB', 'KAHAN', 'KAISE', 'PAR',
  'LIST', 'SEND', 'SENT', 'SHARE', 'SHOW', 'GIVE', 'TELL', 'KNOW', 'CHECK', 'WAIT', 'STOP',
  'RULE', 'RULES', 'PROBLEM', 'PROBLEMS', 'CLIENT', 'CLINT', 'HUMAN', 'HUMANS', 'PERSON',
  'CHAT', 'CHEAT', 'TALK', 'TALKING', 'REPLY', 'REPLIED', 'MESSAGE', 'MSG', 'GROUP', 'GROUPS',
  'MIN', 'MINS', 'MINUTE', 'MINUTES', 'HOUR', 'HOURS', 'DAY', 'DAYS', 'TIME', 'ALL', 'FULL',
  'ONLY', 'BOTH', 'BETWEEN', 'AFTER', 'BEFORE', 'WHEN', 'WHAT', 'WHICH', 'WHO', 'HOW', 'WHY',
  'STATUS', 'ETA', 'PDF', 'JPG', 'PNG', 'EXCEL', 'XLSX', 'TRACK', 'TRK', 'NAME', 'HEAT',
  'RING', 'PCS', 'CTN', 'CTNS', 'CBM', 'KG', 'KGS', 'MARK', 'MARKA', 'CARGO', 'CONTAINER',
  'RECEIPT', 'SHIPMENT', 'LOADING', 'WAREHOUSE', 'DELIVERY', 'DELIVERED', 'TRANSIT',
  'FOLLOW', 'FOLLOWS', 'FOLLOWED', 'AGENT', 'MACHINE', 'WHATSAPP', 'DISTURB', 'DISTRIBUTE',
  'UNDERSTAND', 'UNDERSTANDS', 'SAFETY', 'REPORT', 'WRONG', 'GALAT', 'GOOD', 'BAD', 'OK', 'OKAY',
]);

export function sanitizeLearnedTypoMap(
  rawMap: Record<string, { corrected: string; hits?: number; updatedAt?: string } | string> | null | undefined,
): { cleaned: Record<string, { corrected: string; hits: number; updatedAt: string }>; removedKeys: string[] } {
  const cleaned: Record<string, { corrected: string; hits: number; updatedAt: string }> = {};
  const removedKeys: string[] = [];
  if (!rawMap || typeof rawMap !== 'object' || Array.isArray(rawMap)) {
    return { cleaned, removedKeys };
  }
  for (const [k, meta] of Object.entries(rawMap)) {
    const keyLow = String(k || '').trim().toLowerCase();
    const keyUp = keyLow.toUpperCase();
    const corrRaw = typeof meta === 'string' ? meta : meta?.corrected;
    const corrUp = String(corrRaw || '').trim().toUpperCase();
    if (
      !keyLow ||
      keyLow.length < 3 ||
      !corrUp ||
      NON_TYPO_COMMON_WORDS.has(keyUp) ||
      (keyUp.length <= 4 && !/\d/.test(keyUp) && !/^(?:USII|USS|USIS|USHI|MAKRA|MARAK|GROUO)$/i.test(keyUp))
    ) {
      if (keyLow) removedKeys.push(keyLow);
      continue;
    }
    cleaned[keyLow] = {
      corrected: String(corrRaw).trim(),
      hits: typeof meta === 'object' && meta ? Number(meta.hits || 1) : 1,
      updatedAt:
        typeof meta === 'object' && meta && meta.updatedAt ? String(meta.updatedAt) : new Date().toISOString(),
    };
  }
  return { cleaned, removedKeys };
}

export function isSafeTypoLearnPair(prevTokRaw: string, curTokRaw: string): boolean {
  const pt = String(prevTokRaw || '').trim().toUpperCase();
  const ct = String(curTokRaw || '').trim().toUpperCase();
  if (!pt || !ct || pt === ct || pt.length < 3 || ct.length < 3) return false;
  if (NON_TYPO_COMMON_WORDS.has(pt) || NON_TYPO_COMMON_WORDS.has(ct)) return false;
  if (/^(?:USII|USS|USIS|USHI)$/.test(pt) && ct === 'USSI') return true;
  const hasDigitsOrCode = /\d|-/.test(pt) || /\d|-/.test(ct);
  // Require either shipment/code structure (digits/hyphen) or >=5 char domain term (e.g., MAKRA -> MARKA)
  if (!hasDigitsOrCode && Math.max(pt.length, ct.length) < 5) return false;
  return true;
}

function levenshtein(a: string, b: string): number {
  if (a === b) return 0;
  if (!a.length) return b.length;
  if (!b.length) return a.length;
  const dp: number[] = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    let prev = dp[0];
    dp[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const tmp = dp[j];
      dp[j] = a[i - 1] === b[j - 1] ? prev : 1 + Math.min(prev, dp[j], dp[j - 1]);
      prev = tmp;
    }
  }
  return dp[b.length];
}

export async function loadLearnedTypoMap(): Promise<Record<string, { corrected: string; hits: number; updatedAt: string }>> {
  if (l1TypoMap) return l1TypoMap;
  if (isLocalRedisConfigured()) {
    try {
      const raw = await localRedisCommand(['GET', REDIS_TYPO_ML_KEY]);
      if (raw && typeof raw === 'string') {
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === 'object') {
          const { cleaned, removedKeys } = sanitizeLearnedTypoMap(parsed);
          l1TypoMap = cleaned;
          if (removedKeys.length > 0) {
            await localRedisCommand(['SET', REDIS_TYPO_ML_KEY, JSON.stringify(cleaned)]).catch(() => null);
          }
          return cleaned;
        }
      }
    } catch {
      // fall through
    }
  }
  try {
    if (fs.existsSync(TYPO_ML_FILE_PATH)) {
      const parsed = JSON.parse(fs.readFileSync(TYPO_ML_FILE_PATH, 'utf-8'));
      if (parsed && typeof parsed === 'object') {
        const { cleaned, removedKeys } = sanitizeLearnedTypoMap(parsed);
        l1TypoMap = cleaned;
        if (removedKeys.length > 0) {
          fs.writeFileSync(TYPO_ML_FILE_PATH, JSON.stringify(cleaned, null, 2), 'utf-8');
        }
        return cleaned;
      }
    }
  } catch {
    // non-fatal
  }
  l1TypoMap = {};
  return l1TypoMap;
}

/**
 * Normalizes common WhatsApp user typos (e.g. "USII 105", "U.S.S.I 380", "USS 380", "USSI 38O")
 * AND applies previously ML-learned user typo->correction pairs from Redis/disk!
 */
export async function applyLearnedWhatsappTypoCorrections(text: string): Promise<string> {
  let out = String(text || '');
  if (!out) return out;
  // Never rewrite explicit VIP rule/problem/command messages
  if (/^(?:instructions?|rules?|system\s*rules?|bot\s*rules?|update\s*rules?|problem|problems|give\s+list\s+of\s+rules?)\b/i.test(out.trim())) {
    return out;
  }
  // Built-in logistics container prefix typo normalization (USII/U.S.S.I/U.S.I/USS1/USS -> USSI, letter O in digits -> 0)
  out = out
    .replace(/\bU\.?\s*S\.?\s*S?\.?\s*[I1L]\s*[-_ ]?\s*(\d{2,5})\b/gi, 'USSI-$1')
    .replace(/\b(?:USII|USS|USIS|USHI)[-_ ]?(\d{2,5})\b/gi, 'USSI-$1')
    .replace(/\b(USS?I)[-_ ]?(\d{1,4})O(\d{0,3})\b/g, '$1-$20$3');

  const map = await loadLearnedTypoMap();
  const entries = Object.entries(map);
  if (entries.length > 0) {
    for (const [wrong, meta] of entries) {
      if (!wrong || !meta?.corrected || wrong.length < 3) continue;
      if (NON_TYPO_COMMON_WORDS.has(wrong.toUpperCase())) continue;
      const rx = new RegExp(`\\b${wrong.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'gi');
      if (rx.test(out)) {
        out = out.replace(rx, meta.corrected);
      }
    }
  }
  return out;
}

/**
 * Detects when a user self-corrects a typo from the immediately preceding message in recentCtx
 * (e.g., prev: "USII 105" or "MAKRA", current: "USSI 105" or "MARKA") and persists the correction
 * into the ML typo dictionary + Local VPS Redis so future queries succeed on the very first try!
 */
export async function learnTypoCorrectionFromSelfCorrection(params: {
  currentText: string;
  recentCtx: string;
  skipPersist?: boolean;
}): Promise<{ learnedPair?: [string, string] }> {
  const cur = String(params.currentText || '').trim();
  const ctx = String(params.recentCtx || '').trim();
  if (!cur || !ctx || cur.length > 80) return {};

  const ctxLines = ctx.split(/\r?\n/).map((l) => l.replace(/^(?:user|customer|client|you|bot)\s*:\s*/i, '').trim()).filter(Boolean);
  const prevLine = ctxLines[ctxLines.length - 1] || '';
  if (!prevLine || prevLine.length > 80) return {};

  const curTokens = cur.toUpperCase().match(/[A-Z0-9-]{3,16}/g) || [];
  const prevTokens = prevLine.toUpperCase().match(/[A-Z0-9-]{3,16}/g) || [];
  if (curTokens.length === 0 || prevTokens.length === 0) return {};

  for (const ct of curTokens) {
    if (NON_TYPO_COMMON_WORDS.has(ct)) continue;
    for (const pt of prevTokens) {
      if (pt === ct || pt.length < 3 || Math.abs(pt.length - ct.length) > 2) continue;
      if (!isSafeTypoLearnPair(pt, ct)) continue;
      const dist = levenshtein(pt, ct);
      if (dist >= 1 && dist <= 2 && Math.max(pt.length, ct.length) >= 3) {
        // Require numeric part match if both have digits (e.g. USII-105 -> USSI-105, NOT USSI-380 -> USSI-385!)
        const dPrev = pt.replace(/\D/g, '');
        const dCur = ct.replace(/\D/g, '');
        if ((dPrev || dCur) && dPrev !== dCur) continue;
        if (!params.skipPersist) {
          const map = await loadLearnedTypoMap();
          const key = pt.toLowerCase();
          map[key] = {
            corrected: ct,
            hits: (map[key]?.hits || 0) + 1,
            updatedAt: new Date().toISOString(),
          };
          l1TypoMap = map;
          try {
            fs.mkdirSync(path.dirname(TYPO_ML_FILE_PATH), { recursive: true });
            fs.writeFileSync(TYPO_ML_FILE_PATH, JSON.stringify(map, null, 2), 'utf-8');
          } catch {
            // non-fatal
          }
          if (isLocalRedisConfigured()) {
            await localRedisCommand(['SET', REDIS_TYPO_ML_KEY, JSON.stringify(map)]).catch(() => null);
          }
        }
        return { learnedPair: [pt, ct] };
      }
    }
  }
  return {};
}

function normalizeUserPrefKey(phoneOrChatKey: string): string {
  const digits = String(phoneOrChatKey || '').replace(/\D/g, '');
  if (digits.length >= 10) return digits.slice(-10);
  return String(phoneOrChatKey || 'default')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '_')
    .slice(0, 48) || 'default';
}

function emptyProfile(userKey: string): UserWhatsappPreferenceProfile {
  return {
    userKey,
    excludedColumns: [],
    includedColumns: [],
    hideActualContainer: false,
    preferredFormat: '',
    customInstructions: [],
    updatedAt: new Date().toISOString(),
  };
}

function loadAllPrefsFromDisk(): Record<string, UserWhatsappPreferenceProfile> {
  try {
    if (!fs.existsSync(PREFS_FILE_PATH)) return {};
    const raw = JSON.parse(fs.readFileSync(PREFS_FILE_PATH, 'utf-8'));
    if (raw && typeof raw === 'object' && !Array.isArray(raw)) return raw;
  } catch {
    // non-fatal
  }
  return {};
}

function saveAllPrefsToDisk(all: Record<string, UserWhatsappPreferenceProfile>): void {
  try {
    fs.mkdirSync(path.dirname(PREFS_FILE_PATH), { recursive: true });
    fs.writeFileSync(PREFS_FILE_PATH, JSON.stringify(all, null, 2), 'utf-8');
  } catch {
    // non-fatal
  }
}

export async function getUserWhatsappPreferences(phoneOrChatKey: string): Promise<UserWhatsappPreferenceProfile> {
  const key = normalizeUserPrefKey(phoneOrChatKey);
  const mem = l1Prefs.get(key);
  if (mem) return mem;

  if (isLocalRedisConfigured()) {
    try {
      const raw = await localRedisCommand(['GET', `${REDIS_PREF_PREFIX}${key}`]);
      if (raw && typeof raw === 'string') {
        const parsed = JSON.parse(raw) as UserWhatsappPreferenceProfile;
        if (parsed && parsed.userKey) {
          l1Prefs.set(key, parsed);
          return parsed;
        }
      }
    } catch {
      // fall through to disk
    }
  }

  const all = loadAllPrefsFromDisk();
  const diskProf = all[key] || emptyProfile(key);
  l1Prefs.set(key, diskProf);
  return diskProf;
}

export async function saveUserWhatsappPreferences(profile: UserWhatsappPreferenceProfile): Promise<void> {
  const key = normalizeUserPrefKey(profile.userKey);
  const clean: UserWhatsappPreferenceProfile = {
    ...profile,
    userKey: key,
    excludedColumns: Array.from(new Set(profile.excludedColumns || [])).slice(0, 20),
    includedColumns: Array.from(new Set(profile.includedColumns || [])).slice(0, 20),
    customInstructions: Array.from(new Set(profile.customInstructions || [])).slice(-15),
    updatedAt: new Date().toISOString(),
  };
  l1Prefs.set(key, clean);
  const all = loadAllPrefsFromDisk();
  all[key] = clean;
  saveAllPrefsToDisk(all);

  if (isLocalRedisConfigured()) {
    try {
      await localRedisCommand(['SET', `${REDIS_PREF_PREFIX}${key}`, JSON.stringify(clean)]);
    } catch {
      // non-fatal
    }
  }
}

interface ColumnAliasDef {
  canonical: string[];
  label: string;
  regex: RegExp;
  isActualContainer?: boolean;
}

const COLUMN_ALIASES: ColumnAliasDef[] = [
  {
    canonical: ['ISO', 'ContainerNumber', 'ActualContainer'],
    label: 'Actual Container / ISO Number',
    regex: /\b(actual\s*container(?:\s*no\.?|\s*number)?|iso(?:\s*code|\s*no\.?|\s*number)?|physical\s*container|container\s*serial)\b|एक्चुअल\s*कंटेनर(?:\s*नंबर)?|असली\s*कंटेनर/i,
    isActualContainer: true,
  },
  {
    canonical: ['Container'],
    label: 'Container Column',
    regex: /\b(container(?:\s*no\.?|\s*number|\s*column)?)\b|कंटेनर\s*(?:नंबर|कॉलम)/i,
  },
  {
    canonical: ['Rate', 'SalesRate', 'Cost'],
    label: 'Rate / Cost',
    regex: /\b(rates?|sales\s*rate|buying\s*rate|price|cost)\b|रेट|कीमत/i,
  },
  {
    canonical: ['SubMarka'],
    label: 'SubMarka',
    regex: /\b(sub[\s_-]*marka)\b|सब[\s-]*मार्का/i,
  },
  {
    canonical: ['Marka'],
    label: 'Marka',
    regex: /\b(main[\s_-]*marka|marka)\b|मार्का/i,
  },
  {
    canonical: ['Party'],
    label: 'Party',
    regex: /\b(party(?:\s*name)?)\b|पार्टी/i,
  },
  {
    canonical: ['Warehouse'],
    label: 'Warehouse',
    regex: /\b(warehouse|wh\s*column)\b|वेयरहाउस/i,
  },
  {
    canonical: ['Weight', 'WeightKG'],
    label: 'Weight (KG)',
    regex: /\b(weight|wt|kg)\b|वजन|वेट/i,
  },
  {
    canonical: ['CBM'],
    label: 'CBM',
    regex: /\b(cbm|volume)\b|सी\.?बी\.?एम/i,
  },
  {
    canonical: ['Date', 'ETA'],
    label: 'Date / ETA',
    regex: /\b(eta|dates?)\b|ईटीए|तारीख|डेट/i,
  },
  {
    canonical: ['Status'],
    label: 'Status',
    regex: /\b(status)\b|स्टेटस/i,
  },
  {
    canonical: ['Goods', 'Item'],
    label: 'Goods / Item',
    regex: /\b(item(?:\s*name)?|commodity|goods|product)\b|आइटम/i,
  },
  {
    canonical: ['Receipt'],
    label: 'Receipt',
    regex: /\b(receipt(?:\s*no\.?|\s*number)?)\b|रसीद/i,
  },
  {
    canonical: ['Carton', 'CTN', 'TotalCTN', 'RemainingCTN'],
    label: 'Carton / CTN',
    regex: /\b(ctn|cartons?|qty|quantity)\b|कार्टन/i,
  },
];

const REMOVE_ACTION_RX =
  /\b(remove|delete|hide|drop|exclude|omit|skip|without|hata\s*do|hatao|hata\s*de|hata\s*dena|nikal\s*do|nikalo|mat\s*dikha|mat\s*dikhao|mat\s*dikhana|mat\s*bhejo|mat\s*daalo|mat\s*rakho|nahi\s*chahiye|nhi\s*chahiye|band\s*karo)\b|हटा\s*(?:दो|दें|देना)|हटाओ|निकाल\s*दो|मत\s*(?:दिखाओ|दिखाना|भेजो|रखो|डालो)|नहीं\s*चाहिए/i;

const RESTORE_ACTION_RX =
  /\b(add\s+(?:the|back|this|column|columns)?|restore|show\s+(?:the|again)?|include(?:\s+again)?|wapas\s*(?:dikhao|daalo|add|rakho|le\s*aao)|phir\s*se\s*dikhao|unhide)\b|वापस\s*(?:दिखाओ|डालो|रखो|लाओ)|फिर\s*से\s*दिखाओ/i;

const RESET_PREFS_RX =
  /\b(reset\s*(?:all\s*)?(?:preferences?|format|settings?|rules?|columns?)|default\s*(?:format|settings?|columns?)\s*kar\s*do|purana\s*format\s*kar\s*do)\b|सेटिंग्स?\s*रीसेट|डिफ़ॉल्ट\s*कर\s*दो/i;

const PERSISTENT_INSTRUCTION_RX =
  /\b(hamesha|always|aage\s*se|next\s*time|from\s*now|yaad\s*rakh|remember|note\s*kar|mere\s*liye|mera\s*format|instruction|rule|sikho|seekh|follow\s*karna|aisa\s*hi\s*bhejna|isi\s*tarah|sirf\s+yehi|only\s+show)\b|हमेशा|आगे\s*से|याद\s*रख|मेरे\s*लिए|निर्देश|नियम|इसी\s*तरह|सिर्फ़/i;

/**
 * Learns persistent user-wise formatting, column exclusion/inclusion, preferred file format,
 * and natural instructions directly from live WhatsApp chat messages.
 */
export async function learnUserWhatsappPreferencesFromMessage(params: {
  phoneOrChatKey: string;
  rawText: string;
  skipPersist?: boolean;
}): Promise<PreferenceLearningResult> {
  const existing = await getUserWhatsappPreferences(params.phoneOrChatKey);
  const text = String(params.rawText || '').trim();
  if (!text) {
    return { profile: existing, learnedSomething: false, isEditPreviousListRequest: false, summaryChanges: [] };
  }

  const next: UserWhatsappPreferenceProfile = {
    ...existing,
    excludedColumns: [...existing.excludedColumns],
    includedColumns: [...existing.includedColumns],
    customInstructions: [...existing.customInstructions],
  };

  let learnedSomething = false;
  let isEditPreviousListRequest = false;
  const summaryChanges: string[] = [];

  // 1. Reset preferences
  if (RESET_PREFS_RX.test(text)) {
    const fresh = emptyProfile(existing.userKey);
    if (!params.skipPersist) await saveUserWhatsappPreferences(fresh);
    return {
      profile: fresh,
      learnedSomething: true,
      isEditPreviousListRequest: false,
      summaryChanges: ['All custom formatting preferences reset to default'],
    };
  }

  const isRemove = REMOVE_ACTION_RX.test(text);
  const isRestore = RESTORE_ACTION_RX.test(text);
  const isOnlyShow = /\b(only\s*show|sirf\s+.+\s+dikha|sirf\s+.+\s+bhej|sirf\s+.+\s+chahiye)\b|सिर्फ़\s+.+\s+(?:दिखा|भेज|चाहिए)/i.test(text);

  // 2. Column removal / hide (e.g., "actual container number is list se hata do", "rate aur status hata do")
  if (isRemove && !isRestore) {
    for (const col of COLUMN_ALIASES) {
      if (col.regex.test(text)) {
        // Avoid accidentally removing generic "Container" alias when user specifically said "actual container number"
        if (col.canonical[0] === 'Container' && /\b(actual|iso|physical|serial)\b|एक्चुअल|असली/i.test(text)) {
          continue;
        }
        for (const c of col.canonical) {
          if (!next.excludedColumns.includes(c)) next.excludedColumns.push(c);
          next.includedColumns = next.includedColumns.filter((x) => x !== c);
        }
        if (col.isActualContainer) {
          next.hideActualContainer = true;
        }
        learnedSomething = true;
        isEditPreviousListRequest = true;
        summaryChanges.push(`Hidden: ${col.label}`);
      }
    }
  }

  // 3. Column restore / show again
  if (isRestore) {
    for (const col of COLUMN_ALIASES) {
      if (col.regex.test(text)) {
        for (const c of col.canonical) {
          next.excludedColumns = next.excludedColumns.filter((x) => x !== c);
        }
        if (col.isActualContainer) {
          next.hideActualContainer = false;
        }
        learnedSomething = true;
        isEditPreviousListRequest = true;
        summaryChanges.push(`Restored: ${col.label}`);
      }
    }
  }

  // 4. "Sirf X, Y, Z dikhao" (explicit column whitelist)
  if (isOnlyShow && !isRemove) {
    const pickedCols: string[] = [];
    const pickedLabels: string[] = [];
    for (const col of COLUMN_ALIASES) {
      if (col.regex.test(text)) {
        pickedCols.push(...col.canonical);
        pickedLabels.push(col.label);
      }
    }
    if (pickedCols.length >= 2) {
      next.includedColumns = Array.from(new Set(pickedCols));
      next.excludedColumns = next.excludedColumns.filter((c) => !pickedCols.includes(c));
      learnedSomething = true;
      isEditPreviousListRequest = true;
      summaryChanges.push(`Only columns: ${pickedLabels.join(', ')}`);
    }
  }

  // 5. Preferred default export format ("hamesha JPG bhejna", "always send PDF", "sirf Excel mein bhejo")
  if (PERSISTENT_INSTRUCTION_RX.test(text)) {
    if (/\b(all\s*formats?|teeno|sab\s*format)\b|तीनों/i.test(text)) {
      next.preferredFormat = 'all';
      learnedSomething = true;
      summaryChanges.push('Default format: JPG + PDF + Excel');
    } else if (/\b(jpg|jpeg|image|photo)\b|जेपीजी/i.test(text) && !/\b(pdf|excel)\b/i.test(text)) {
      next.preferredFormat = 'jpg';
      learnedSomething = true;
      summaryChanges.push('Default format: JPG');
    } else if (/\b(pdf)\b|पीडीएफ/i.test(text) && !/\b(jpg|excel)\b/i.test(text)) {
      next.preferredFormat = 'pdf';
      learnedSomething = true;
      summaryChanges.push('Default format: PDF');
    } else if (/\b(excel|xlsx|xls)\b|एक्सेल/i.test(text) && !/\b(jpg|pdf)\b/i.test(text)) {
      next.preferredFormat = 'excel';
      learnedSomething = true;
      summaryChanges.push('Default format: Excel');
    }
  }

  // 6. Store general persistent user instruction so LLM remembers it across all future chats for this user
  const isNaturalPreferenceInstruction =
    text.length >= 10 &&
    text.length <= 320 &&
    (PERSISTENT_INSTRUCTION_RX.test(text) || isRemove || isRestore || isOnlyShow);
  if (isNaturalPreferenceInstruction) {
    const cleanRule = text.replace(/\s+/g, ' ').trim();
    if (!next.customInstructions.some((x) => x.toLowerCase() === cleanRule.toLowerCase())) {
      next.customInstructions.push(cleanRule);
      next.customInstructions = next.customInstructions.slice(-15);
      learnedSomething = true;
      if (summaryChanges.length === 0) {
        summaryChanges.push(`Saved preference: "${cleanRule.slice(0, 90)}"`);
      }
    }
  }

  if (learnedSomething && !params.skipPersist) {
    await saveUserWhatsappPreferences(next);
  }

  return {
    profile: next,
    learnedSomething,
    isEditPreviousListRequest,
    summaryChanges,
  };
}

export function didUserExplicitlyRequestActualContainer(query: string): boolean {
  const q = String(query || '').trim();
  if (!q) return false;
  if (REMOVE_ACTION_RX.test(q) && /\b(actual\s*container|iso|physical\s*container|serial)\b|एक्चुअल\s*कंटेनर/i.test(q)) {
    return false;
  }
  return /\b(actual\s*container(?:\s*no\.?|\s*number)?|iso(?:\s*code|\s*no\.?|\s*number)?|physical\s*container|container\s*serial|[A-Z]{4}[- ]?\d{7})\b|एक्चुअल\s*कंटेनर|असली\s*कंटेनर/i.test(
    q,
  );
}

/**
 * Exact container location / port / ICD / route is private & ON-DEMAND ONLY for VIP WhatsApp sharing.
 * Unless explicitly requested ("exactly kahan hai", "exact location", "port", "Khatuwas", etc.),
 * replies & exported files show ONLY safe forwarding status ("In Transit", "Delivered", "At Warehouse").
 */
export function didUserExplicitlyRequestExactLocation(query: string): boolean {
  const q = String(query || '').trim();
  if (!q) return false;
  if (
    REMOVE_ACTION_RX.test(q) &&
    /\b(location|port|icd|route|khatuwas|nhava|mundra|tkd|destination)\b|लोकेशन|पोर्ट|खाटूवास|रूट/i.test(q)
  ) {
    return false;
  }
  return /\b(exact(?:ly)?\s*(?:location|where|kahan|kaha)|current\s*location|live\s*location|actual\s*(?:location|port|destination|icd)|kahan\s*(?:par|pe|hai|pahuncha|pohcha|ruka)|where\s*(?:is|has)\s*(?:it|container|cargo|shipment)|kis\s*(?:port|icd|jagah|location)|port\s*(?:date|status|detail|name)|rail\s*out|icd|khatuwas|nhava\s*sheva|mundra|tkd|tughlakabad|dadri|pipavav|jnpt|garhi\s*harsaru|cmlp|route|vessel|shipping\s*line)\b|एक्ज़ैक्टली\s*(?:कहाँ|कहां)|असली\s*लोकेशन|कहाँ\s*(?:पर|पे)\s*है|कहां\s*(?:पर|पे)\s*है|खाटूवास|नहावा\s*शेवा|मुंद्रा|किस\s*पोर्ट|लोकेशन\s*(?:क्या|बता)/i.test(
    q,
  );
}

/**
 * Strips private port / ICD / current location / route details when exact location was NOT explicitly requested.
 */
export function stripPrivateLocationFromText(text: string, hideExactLocation: boolean): string {
  if (!hideExactLocation || !text) return text;
  return text
    .replace(/,?\s*(?:Loc|Location|CurrentLocation|Dest|Destination|PortDate|RailOut|PortOrICD|Route|Line|Vessel|From|To)\s*=\s*[^,\n|]+/gi, '')
    .replace(/\b(?:PortDate|RailOut)\s*[:=]\s*[^,\n|]+/gi, '')
    .replace(
      /\b(?:at\s+)?(?:Khatuwas(?:\s+ICD)?|Nhava\s*Sheva|JNPT|Mundra|Tughlakabad|TKD|Dadri|Pipavav|Garhi\s*Harsaru|CMLP|Patparganj|Kattupalli|Hazira)(?:\s+ICD|\s+Port)?\b/gi,
      'India Transit Hub',
    )
    .replace(/(?:खाटूवास|नहावा\s*शेवा|मुंद्रा|पिपावाव|तुगलकाबाद|दादरी)/g, 'भारत')
    .replace(/\s{2,}/g, ' ')
    .replace(/,\s*,/g, ',')
    .trim();
}

/**
 * Detects when a VIP user requests a customer-shareable / forward-safe reply or export
 * ("to share", "share karne ke liye", "client copy", "customer ko bhejna hai").
 * Strictly hides internal Cost, Rate, B/L, Actual ISO Container, Exact Port/Location, Route, and Party ledger fields.
 */
export function didUserRequestCustomerShareSafeMode(query: string): boolean {
  const q = String(query || '').trim();
  if (!q) return false;
  return /\b(to\s*share|share\s*kar(?:ne|na)|for\s*sharing|forward(?:able|ing)?|customer\s*(?:share|copy|ko\s*bhejn)|client\s*(?:share|copy)|public\s*copy|hide\s*(?:internal|private))\b|शेयर\s*करने|कस्टमर\s*को\s*(?:भेजना|शेयर)|फॉरवर्ड/i.test(
    q,
  );
}

/**
 * Applies a user's persistent column preferences directly to Excel / PDF / JPG rows
 * so hidden fields (and Actual Container / ISO + Exact Location / Port by default unless explicitly requested on-demand!)
 * are cleanly removed from exported files!
 */
export function applyUserPreferencesToReportRows(
  rows: Array<Record<string, any>>,
  prefs: UserWhatsappPreferenceProfile,
  opts?: { explicitActualContainer?: boolean; explicitExactLocation?: boolean; customerShareSafe?: boolean },
): Array<Record<string, any>> {
  if (!Array.isArray(rows) || rows.length === 0) return rows;
  const exSet = new Set((prefs.excludedColumns || []).map((c) => c.toLowerCase()));
  const allowActual = !opts?.customerShareSafe && Boolean(opts?.explicitActualContainer) && !prefs.hideActualContainer;
  if (!allowActual) {
    exSet.add('iso');
    exSet.add('containernumber');
    exSet.add('actualcontainer');
  }
  const allowLocation = !opts?.customerShareSafe && Boolean(opts?.explicitExactLocation);
  if (!allowLocation) {
    for (const locKey of [
      'location',
      'currentlocation',
      'portoricd',
      'portdate',
      'railout',
      'railoutdate',
      'route',
      'dest',
      'destination',
      'shippedto',
      'shippedfrom',
      'port',
      'icd',
      'line',
      'vessel',
    ]) {
      exSet.add(locKey);
    }
  }
  if (opts?.customerShareSafe) {
    for (const privKey of ['rate', 'salesrate', 'cost', 'totalcost', 'bl', 'blnumber', 'phone', 'party']) {
      exSet.add(privKey);
    }
  }
  const incSet = new Set((prefs.includedColumns || []).map((c) => c.toLowerCase()));

  if (exSet.size === 0 && incSet.size === 0) return rows;

  return rows.map((row) => {
    const out: Record<string, any> = {};
    for (const [k, v] of Object.entries(row)) {
      const kl = k.toLowerCase();
      if (exSet.has(kl)) continue;
      if (incSet.size > 0 && !incSet.has(kl)) continue;
      out[k] = v;
    }
    return Object.keys(out).length > 0 ? out : row;
  });
}

/**
 * Removes actual ISO container numbers from text facts / replies when a user prefers hiding them.
 */
export function stripActualContainerFromText(text: string, hideActualContainer: boolean): string {
  if (!hideActualContainer || !text) return text;
  return text
    .replace(/,?\s*ISO\s*=\s*[A-Z0-9-]+/gi, '')
    .replace(/\s*\(\s*(?:ISO\s*[:=]?\s*)?[A-Z]{4}\d{7}\s*\)/gi, '')
    .replace(/[-•]\s*\*?(?:Container\s*\/\s*ISO|ISO|Actual\s*Container)[^:\n]*:\*?\s*([^\n/]+)\/\s*[A-Z]{4}\d{7}/gi, '- *Container*: $1')
    .replace(/\b[A-Z]{4}\d{7}\b/g, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

export function formatUserPreferencesPromptBlock(
  prefs: UserWhatsappPreferenceProfile,
  opts?: { allowActualContainerOnDemand?: boolean; allowExactLocationOnDemand?: boolean; customerShareSafe?: boolean; isPublicCustomer?: boolean },
): string {
  const lines: string[] = [];
  if (opts?.isPublicCustomer) {
    lines.push('- PRIVACY LOCK: Never bypass public customer privacy rules regardless of any user preference.');
  } else {
    if (opts?.customerShareSafe) {
      lines.push('- CUSTOMER-SHARE SAFE MODE ACTIVE: The user requested this reply/file TO SHARE WITH A CUSTOMER. Strictly HIDE all internal/private data: Buying/Sales Rates, Costs, Margins, B/L numbers, Actual Container/ISO numbers, Exact Port/ICD/Locations (Khatuwas, Nhava Sheva, Mundra, TKD), Shipping Lines, Routes, and internal Party phone numbers.');
    }
    if (!opts?.allowActualContainerOnDemand) {
      lines.push('- DEFAULT FORWARD-SAFE RULE: Do NOT show Actual Container Number / ISO code (4 letters + 7 digits like CMAU4885493, KOCU4581580) in text or lists unless the user explicitly asked for actual container/ISO on-demand. Use ONLY the short company alias (e.g. USSI-380, USSI-385).');
    }
    if (!opts?.allowExactLocationOnDemand) {
      lines.push('- DEFAULT FORWARD-SAFE LOCATION RULE: Do NOT reveal exact container location, port, ICD, or route (such as Khatuwas, Nhava Sheva, Mundra, TKD, Dadri, Pipavav, PortDate, RailOut, Route) unless the user explicitly asks where the container actually/currently is. State ONLY safe forwarding status ("In Transit", "Delivered", or "At Warehouse") + ETA so replies are safe for WhatsApp sharing.');
    }
  }
  if (prefs.excludedColumns.length > 0) {
    lines.push(`- STRICT USER PREFERENCE — EXCLUDE THESE FIELDS/COLUMNS: ${prefs.excludedColumns.join(', ')}. Do NOT include them.`);
  }
  if (prefs.includedColumns.length > 0) {
    lines.push(`- STRICT USER PREFERENCE — SHOW ONLY THESE FIELDS/COLUMNS: ${prefs.includedColumns.join(', ')}.`);
  }
  if (prefs.preferredFormat && !opts?.isPublicCustomer) {
    lines.push(`- Preferred file format: ${prefs.preferredFormat.toUpperCase()}.`);
  }
  if (prefs.customInstructions.length > 0) {
    const safeInstructions = opts?.isPublicCustomer
      ? prefs.customInstructions.filter((x) => !/\b(iso|actual\s*container|b\/?l|rate|cost|khatuwas|port|other\s*party|admin|ledger)\b/i.test(x))
      : prefs.customInstructions;
    for (const ins of safeInstructions.slice(-8)) {
      lines.push(`- User instruction: ${ins}`);
    }
  }
  if (lines.length === 0) return '';
  return `\nUSER-SPECIFIC LEARNED PREFERENCES (MANDATORY FOR THIS USER):\n${lines.join('\n')}`;
}
