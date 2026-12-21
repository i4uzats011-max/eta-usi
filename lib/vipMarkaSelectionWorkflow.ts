import fs from 'fs';
import path from 'path';
import Shipment from '@/models/Shipment';
import WarehouseReceipt from '@/models/WarehouseReceipt';
import MarkaAddress from '@/models/MarkaAddress';
import Container from '@/models/Container';
import { isLocalRedisConfigured, localRedisCommand } from '@/lib/localRedisTcp';
import {
  applyUserPreferencesToReportRows,
  type UserWhatsappPreferenceProfile,
} from '@/lib/whatsappUserPreferenceMl';
import {
  generateVipExcelReport,
  generateVipJpgReportSpec,
  generateVipPdfReport,
  generateVipPngReportSpec,
  type VipWhatsappAttachment,
} from '@/lib/vipWhatsappReportExporter';

export interface VipMarkaOption {
  index: number;
  marka: string;
  transitCount: number;
  deliveredCount: number;
  warehouseCount: number;
  totalCtn: number;
  totalCbm: number;
  sampleParty?: string;
}

export type VipMarkaWorkflowMode = 'eta' | 'loading_list' | 'warehouse';

export interface VipMarkaSessionState {
  sessionKey: string;
  searchTerm: string;
  mode: VipMarkaWorkflowMode;
  options: VipMarkaOption[];
  selectedIndices: number[];
  transitOnly: boolean;
  awaitingSelection: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface VipMarkaSearchIntent {
  isMarkaIntent: boolean;
  searchTerms: string[];
  mode: VipMarkaWorkflowMode;
  transitOnly: boolean;
  wantsJpg: boolean;
  wantsPng: boolean;
  wantsExcel: boolean;
  wantsPdf: boolean;
  wantsAllFormats: boolean;
  isCustomOperationQuery: boolean;
}

export interface VipMarkaSelectionParseResult {
  matchedSession: boolean;
  selectedIndices: number[];
  selectAll: boolean;
  transitOnly: boolean;
  mode: VipMarkaWorkflowMode;
  wantsJpg: boolean;
  wantsPng: boolean;
  wantsExcel: boolean;
  wantsPdf: boolean;
  wantsAllFormats: boolean;
  customerShareSafe: boolean;
  hasCustomFollowUp: boolean;
  needsValidNumberPrompt?: boolean;
}

const SESSION_FILE_PATH = path.join(process.cwd(), 'ml_customs', 'data', 'vip_marka_sessions.json');
const REDIS_SESSION_PREFIX = 'wa:vip:marka:session:v1:';
const SESSION_TTL_MS = 2 * 60 * 60 * 1000;

const l1Sessions = new Map<string, VipMarkaSessionState>();

const MARKA_SEARCH_STOPWORDS = new Set([
  'MARKA', 'MARK', 'MAKRA', 'MARAK', 'MRKA', 'MARKAA', 'MARKE', 'MRK', 'MAKA',
  'SEARCH', 'FIND', 'SHOW', 'GET', 'GIVE', 'LIST', 'OPTION', 'OPTIONS',
  'ETA', 'STATUS', 'UPDATE', 'TRACK', 'TRACKING', 'DELIVERY', 'DATE', 'LOADING', 'SHEET',
  'PLAN', 'MANIFEST', 'PACKING', 'TRANSIT', 'IN', 'DELIVERED', 'PENDING', 'RUNNING',
  'WAREHOUSE', 'GODOWN', 'STOCK', 'INVENTORY', 'AVAILABLE', 'REMAINING',
  'GOODS', 'MAAL', 'CARGO', 'ITEMS', 'ITEM', 'ALL', 'SAB', 'ONLY', 'WALE', 'WAALE', 'VALE', 'WALI', 'VALA', 'HI', 'SIR',
  'JI', 'BHAI', 'BHAIYA', 'CHECK', 'DEKHO', 'DEKHNA', 'BATANA', 'KARO', 'KRO', 'OK', 'OKAY', 'YES', 'FINAL', 'CONFIRM', 'SUBMIT', 'DONE', 'PLEASE', 'PLZ', 'PLS', 'KA', 'KI',
  'KE', 'KO', 'SE', 'MEIN', 'ME', 'PAR', 'PE', 'AUR', 'AND', 'OR', 'FOR', 'OF', 'THE', 'TO',
  'CHAHIYE', 'BATAO', 'BATAIYE', 'DIKHAO', 'DE', 'DO', 'DENGE', 'DENA', 'DIJIYE', 'BHEJO',
  'SEND', 'JPG', 'JPEG', 'PNG', 'PDF', 'EXCEL', 'XLSX', 'XLS', 'CSV', 'FORMAT', 'FORMATS',
  'PHOTO', 'IMAGE', 'PIC', 'WITH', 'WITHOUT', 'ACTUAL', 'CONTAINER', 'NUMBER', 'RATE',
  'COST', 'BL', 'PORT', 'DETAILS', 'DETAIL', 'INFO', 'REPORT', 'HI', 'HELLO', 'HEY',
  'KYA', 'KAHAN', 'WHERE', 'EXACTLY', 'KAB', 'AAYEGA', 'HOGA', 'HAI', 'HAIN', 'MUJHE', 'MERA', 'MERI', 'MERE', 'HUMKO',
]);

function normalizeSessionKey(rawKey: string): string {
  const digits = String(rawKey || '').replace(/\D/g, '');
  if (digits.length >= 10) return digits.slice(-10);
  return (
    String(rawKey || 'vip_default')
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9_-]+/g, '_')
      .slice(0, 64) || 'vip_default'
  );
}

function escapeRegex(s: string): string {
  return String(s || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

const DEVANAGARI_CONSONANTS: Record<string, string> = {
  क: 'k', ख: 'kh', ग: 'g', घ: 'gh', ङ: 'n',
  च: 'ch', छ: 'chh', ज: 'j', झ: 'jh', ञ: 'n',
  ट: 't', ठ: 'th', ड: 'd', ढ: 'dh', ण: 'n',
  त: 't', थ: 'th', द: 'd', ध: 'dh', न: 'n',
  प: 'p', फ: 'ph', ब: 'b', भ: 'bh', म: 'm',
  य: 'y', र: 'r', ल: 'l', व: 'v', श: 'sh', ष: 'sh', स: 's', ह: 'h',
  ड़: 'r', ढ़: 'rh', ज़: 'z', फ़: 'f', क़: 'q', ख़: 'kh', ग़: 'g',
};
const DEVANAGARI_MATRAS: Record<string, string> = {
  'ा': 'a', 'ि': 'i', 'ी': 'i', 'ु': 'u', 'ू': 'u',
  'े': 'e', 'ै': 'ai', 'ो': 'o', 'ौ': 'au', 'ृ': 'ri',
  'ं': 'n', 'ँ': 'n', 'ः': 'h', '्': '',
};
const DEVANAGARI_VOWELS: Record<string, string> = {
  अ: 'a', आ: 'a', इ: 'i', ई: 'i', उ: 'u', ऊ: 'u', ए: 'e', ऐ: 'ai', ओ: 'o', औ: 'au', ऋ: 'ri',
};

/**
 * Transliterates Hindi Devanagari Marka words (e.g. "सिराज" -> "SIRAJ") into uppercase ASCII tokens.
 */
export function transliterateDevanagariMarka(word: string): string {
  const s = String(word || '').trim();
  if (!/[\u0900-\u097F]/.test(s)) return s.toUpperCase();
  let out = '';
  const chars = Array.from(s);
  for (let i = 0; i < chars.length; i++) {
    const ch = chars[i];
    if (/[A-Za-z0-9/_-]/.test(ch)) {
      out += ch.toUpperCase();
      continue;
    }
    if (DEVANAGARI_VOWELS[ch] !== undefined) {
      out += DEVANAGARI_VOWELS[ch].toUpperCase();
      continue;
    }
    if (DEVANAGARI_CONSONANTS[ch] !== undefined) {
      out += DEVANAGARI_CONSONANTS[ch].toUpperCase();
      const next = chars[i + 1];
      if (next && DEVANAGARI_MATRAS[next] !== undefined) {
        out += DEVANAGARI_MATRAS[next].toUpperCase();
        i++;
      } else if (next && DEVANAGARI_CONSONANTS[next] !== undefined) {
        // Inherent schwa 'A' before another consonant unless at end of word
        out += 'A';
      }
      continue;
    }
    if (DEVANAGARI_MATRAS[ch] !== undefined) {
      out += DEVANAGARI_MATRAS[ch].toUpperCase();
    }
  }
  return out.replace(/[^A-Z0-9/_-]/g, '');
}

function levenshteinDist(a: string, b: string): number {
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

function isOrderedSubsequence(needle: string, haystack: string): boolean {
  let ni = 0;
  for (let hi = 0; hi < haystack.length && ni < needle.length; hi++) {
    if (haystack[hi] === needle[ni]) ni++;
  }
  return ni === needle.length;
}

function phoneticNormalizeMarka(s: string): string {
  return String(s || '')
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '')
    .replace(/PH/g, 'F')
    .replace(/SH/g, 'S')
    .replace(/[ZJ]/g, 'J')
    .replace(/[VW]/g, 'V')
    .replace(/EE/g, 'I')
    .replace(/OO/g, 'U')
    .replace(/AA/g, 'A')
    .replace(/(.)\1+/g, '$1');
}

function loadDiskSessions(): Record<string, VipMarkaSessionState> {
  try {
    if (!fs.existsSync(SESSION_FILE_PATH)) return {};
    const parsed = JSON.parse(fs.readFileSync(SESSION_FILE_PATH, 'utf-8'));
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed;
  } catch {
    // ignore malformed mirror
  }
  return {};
}

function saveDiskSessions(mapObj: Record<string, VipMarkaSessionState>): void {
  try {
    fs.mkdirSync(path.dirname(SESSION_FILE_PATH), { recursive: true });
    const now = Date.now();
    const pruned: Record<string, VipMarkaSessionState> = {};
    for (const [k, v] of Object.entries(mapObj)) {
      if (v && now - new Date(v.updatedAt || 0).getTime() <= SESSION_TTL_MS) {
        pruned[k] = v;
      }
    }
    const tmp = `${SESSION_FILE_PATH}.tmp.${process.pid}`;
    fs.writeFileSync(tmp, JSON.stringify(pruned, null, 2), 'utf-8');
    fs.renameSync(tmp, SESSION_FILE_PATH);
  } catch {
    // non-fatal disk write
  }
}

export function clearVipMarkaSessionMemory(): void {
  l1Sessions.clear();
}

export async function getVipMarkaSession(rawKey: string): Promise<VipMarkaSessionState | null> {
  const key = normalizeSessionKey(rawKey);
  const now = Date.now();
  const mem = l1Sessions.get(key);
  if (mem) {
    if (now - new Date(mem.updatedAt || 0).getTime() <= SESSION_TTL_MS) return mem;
    l1Sessions.delete(key);
  }

  if (isLocalRedisConfigured()) {
    try {
      const raw = await localRedisCommand(['GET', `${REDIS_SESSION_PREFIX}${key}`]);
      if (raw && typeof raw === 'string') {
        const parsed = JSON.parse(raw) as VipMarkaSessionState;
        if (parsed && Array.isArray(parsed.options) && now - new Date(parsed.updatedAt || 0).getTime() <= SESSION_TTL_MS) {
          l1Sessions.set(key, parsed);
          return parsed;
        }
      }
    } catch {
      // fall through
    }
  }

  const disk = loadDiskSessions()[key];
  if (disk && Array.isArray(disk.options) && now - new Date(disk.updatedAt || 0).getTime() <= SESSION_TTL_MS) {
    l1Sessions.set(key, disk);
    return disk;
  }
  return null;
}

export async function saveVipMarkaSession(
  rawKey: string,
  session: VipMarkaSessionState,
  opts?: { skipPersist?: boolean },
): Promise<void> {
  const key = normalizeSessionKey(rawKey);
  const clean: VipMarkaSessionState = {
    ...session,
    sessionKey: key,
    updatedAt: new Date().toISOString(),
  };
  l1Sessions.set(key, clean);

  if (opts?.skipPersist) return;

  const all = loadDiskSessions();
  all[key] = clean;
  saveDiskSessions(all);

  if (isLocalRedisConfigured()) {
    try {
      await localRedisCommand(['SETEX', `${REDIS_SESSION_PREFIX}${key}`, '7200', JSON.stringify(clean)]);
    } catch {
      // non-fatal
    }
  }
}

export function extractVipMarkaSearchIntent(
  rawText: string,
  entities: { receipts: string[]; containers: string[]; markas: string[]; vehicles: string[] },
): VipMarkaSearchIntent {
  const s = String(rawText || '').trim();
  const wantsLoadingList =
    /\b(loading\s*(?:sheet|list|plan)|manifest|packing\s*list)\b|लोडिंग\s*(?:शीट|लिस्ट|प्लान)/i.test(s);
  const wantsWarehouse =
    !wantsLoadingList &&
    /\b(warehouse(?:\s*details?)?|godown|stock|inventory|available|remaining|in\s*stock)\b|वेयरहाउस|गोदाम|स्टॉक/i.test(s);
  const transitOnly =
    /\b(in\s*transit|transit(?:\s*(?:only|wale|goods|maal|list))?|pending|running|on\s*the\s*way)\b|ट्रांजिट/i.test(s) &&
    !/\b(all\s*status|with\s*delivered|transit\s*and\s*delivered)\b/i.test(s);
  const wantsJpg = /\b(jpg|jpeg|image|photo|pic|screenshot)\b|जेपीजी|जेपीईजी|फोटो|इमेज/i.test(s);
  const wantsPng = /\b(png)\b|पीएनजी/i.test(s);
  const wantsExcel = /\b(excel|xlsx|xls|csv|spreadsheet)\b|एक्सेल/i.test(s);
  const wantsPdf = /\b(pdf)\b|पीडीएफ/i.test(s);
  const wantsAllFormats =
    /\b(all\s*formats?|teeno|tino|sab\s*format|pdf.*excel.*jpg|jpg.*pdf.*excel)\b|तीनों\s*फॉर्मेट|सभी\s*फॉर्मेट/i.test(s);
  const isCustomOperationQuery =
    /\b(b\/l|bl\s*number|bill\s*of\s*lading|khatuwas|nhava\s*sheva|mundra|tkd|icd|port|buying|sales?\s*rate|rate|cost|margin|ledger|khata|bill\s*no|invoice)\b|बिल|रेट|कॉस्ट|पोर्ट/i.test(
      s,
    );

  const terms = new Set<string>();
  const hindiStopwords = new Set(['डिटेल्स', 'डिटेल', 'लिस्ट', 'स्टेटस', 'ईटीए', 'ट्रांजिट', 'डिलीवर्ड', 'लोडिंग', 'मार्का', 'मार्क', 'के', 'का', 'की', 'को', 'से', 'में', 'पर', 'और', 'बताओ', 'दिखाओ', 'चाहिए', 'भेजो', 'दो', 'दे', 'देना', 'है', 'हैं', 'क्या', 'होगा', 'कहाँ', 'कहां', 'वाला', 'वाले', 'वाली', 'सारे', 'सभी', 'सिर्फ']);
  const normalizeCapturedMarka = (rawTok: string): string => {
    const t = String(rawTok || '').trim();
    if (!t || hindiStopwords.has(t)) return '';
    const asc = /[\u0900-\u097F]/.test(t) ? transliterateDevanagariMarka(t) : t.toUpperCase();
    return asc.length >= 2 && !MARKA_SEARCH_STOPWORDS.has(asc) && !/^\d+$/.test(asc) ? asc : '';
  };

  for (const m of s.matchAll(/(?:\b(?:marka?|makra|marak|mrka|markaa|marke|mrk|maka)\b|मार्का|मार्क)\s*[:=\-#]?\s*([A-Za-z0-9\u0900-\u097F][A-Za-z0-9\u0900-\u097F/_-]{1,22})/gi)) {
    const tok = normalizeCapturedMarka(m[1]);
    if (tok) terms.add(tok);
  }
  for (const m of s.matchAll(/(?:^|[\s,;.।!?])([A-Za-z0-9\u0900-\u097F][A-Za-z0-9\u0900-\u097F/_-]{1,22})\s+(?:marka?\b|makra\b|marak\b|mrka\b|markaa\b|marke\b|mrk\b|maka\b|मार्का|मार्क)/gi)) {
    const tok = normalizeCapturedMarka(m[1]);
    if (tok) terms.add(tok);
  }

  for (const m of s.matchAll(/\b([A-Za-z]{1,4}\d{1,3}[A-Za-z]{1,4}|[A-Za-z]{2,4}\d{1,3})\b/g)) {
    const tok = String(m[1] || '').trim().toUpperCase();
    if (
      tok.length >= 2 &&
      !MARKA_SEARCH_STOPWORDS.has(tok) &&
      !entities.receipts.includes(tok) &&
      !entities.containers.includes(tok) &&
      !entities.vehicles.includes(tok)
    ) {
      terms.add(tok);
    }
  }

  for (const mk of entities.markas || []) {
    const tok = String(mk || '').trim().toUpperCase();
    if (
      tok.length >= 2 &&
      !MARKA_SEARCH_STOPWORDS.has(tok) &&
      !entities.receipts.includes(tok) &&
      !entities.containers.includes(tok) &&
      !entities.vehicles.includes(tok) &&
      !/^\d+$/.test(tok)
    ) {
      terms.add(tok);
    }
  }

  // Fallback for bare short words like "ECG" / "KKS" / "H2A" / "सिराज" when typed standalone or with status/format words
  if (terms.size === 0) {
    const rawWords = s
      .replace(/[^\p{L}\p{M}\p{N}/_-]+/gu, ' ')
      .split(/\s+/)
      .map((w) => normalizeCapturedMarka(w))
      .filter(
        (w) =>
          w.length >= 2 &&
          w.length <= 18 &&
          !MARKA_SEARCH_STOPWORDS.has(w) &&
          !/^\d+$/.test(w) &&
          !entities.receipts.includes(w) &&
          !entities.containers.includes(w) &&
          !entities.vehicles.includes(w),
      );
    for (const w of rawWords.slice(0, 2)) {
      terms.add(w);
    }
  }

  const hasExplicitMarkaWord = /\b(?:marka?|makra|marak|mrka|markaa|marke|mrk|maka)\b|मार्का|मार्क/i.test(s);
  const searchTerms = Array.from(terms).slice(0, 4);
  return {
    isMarkaIntent: searchTerms.length > 0 && (hasExplicitMarkaWord || searchTerms.length === 1),
    searchTerms,
    mode: wantsLoadingList ? 'loading_list' : wantsWarehouse ? 'warehouse' : 'eta',
    transitOnly,
    wantsJpg,
    wantsPng,
    wantsExcel,
    wantsPdf,
    wantsAllFormats,
    isCustomOperationQuery,
  };
}

export async function discoverMatchingVipMarkas(params: {
  searchTerm: string;
  transitOnly?: boolean;
}): Promise<VipMarkaOption[]> {
  const cleanTerm = String(params.searchTerm || '').trim().toUpperCase();
  if (!cleanTerm || cleanTerm.length < 2) return [];
  const subRx = new RegExp(escapeRegex(cleanTerm), 'i');

  const [shDocs, whDocs, addrDocs] = await Promise.all([
    Shipment.find({ $or: [{ mainMarka: subRx }, { subMarka: subRx }] })
      .sort({ createdAt: -1 })
      .select('mainMarka subMarka party quantity cbm volume isDelivered status')
      .limit(400)
      .lean()
      .catch(() => []),
    WarehouseReceipt.find({ $or: [{ mainMarka: subRx }, { subMarka: subRx }] })
      .sort({ createdAt: -1 })
      .select('mainMarka subMarka party quantity remainingQuantity loadedQuantity volume status stockstatus')
      .limit(250)
      .lean()
      .catch(() => []),
    MarkaAddress.find({ marka: subRx })
      .select('marka purchaserName buyerName')
      .limit(40)
      .lean()
      .catch(() => []),
  ]);

  const bucketMap = new Map<
    string,
    {
      transitCount: number;
      deliveredCount: number;
      warehouseCount: number;
      totalCtn: number;
      totalCbm: number;
      sampleParty: string;
    }
  >();

  const ensureBucket = (markaName: string, party?: string) => {
    const k = markaName.trim().toUpperCase();
    let b = bucketMap.get(k);
    if (!b) {
      b = { transitCount: 0, deliveredCount: 0, warehouseCount: 0, totalCtn: 0, totalCbm: 0, sampleParty: '' };
      bucketMap.set(k, b);
    }
    if (!b.sampleParty && party && String(party).trim() !== '-') {
      b.sampleParty = String(party).trim();
    }
    return b;
  };

  for (const s of shDocs as any[]) {
    const main = String(s.mainMarka || '').trim().toUpperCase();
    const sub = String(s.subMarka || '').trim().toUpperCase();
    const matchedKey = main && subRx.test(main) ? main : sub && subRx.test(sub) ? sub : '';
    if (!matchedKey) continue;
    const b = ensureBucket(matchedKey, s.party);
    const delivered = Boolean(s.isDelivered || /deliver/i.test(String(s.status || '')));
    if (delivered) b.deliveredCount += 1;
    else b.transitCount += 1;
    b.totalCtn += Number(s.quantity || 0) || 0;
    b.totalCbm += Number(s.cbm || s.volume || 0) || 0;
  }

  for (const w of whDocs as any[]) {
    const main = String(w.mainMarka || '').trim().toUpperCase();
    const sub = String(w.subMarka || '').trim().toUpperCase();
    const matchedKey = main && subRx.test(main) ? main : sub && subRx.test(sub) ? sub : '';
    if (!matchedKey) continue;
    const b = ensureBucket(matchedKey, w.party);
    b.warehouseCount += 1;
    const qty = Number(w.quantity || 0) || 0;
    const rem =
      w.remainingQuantity !== undefined && w.remainingQuantity !== null
        ? Math.max(0, Number(w.remainingQuantity) || 0)
        : Math.max(0, qty - (Number(w.loadedQuantity || 0) || 0));
    b.totalCtn += rem || qty;
    b.totalCbm += Number(w.volume || 0) || 0;
  }

  for (const a of addrDocs as any[]) {
    const mk = String(a.marka || '').trim().toUpperCase();
    if (!mk || !subRx.test(mk)) continue;
    ensureBucket(mk, a.purchaserName || a.buyerName);
  }

  let list = Array.from(bucketMap.entries()).map(([marka, b]) => ({
    index: 0,
    marka,
    transitCount: b.transitCount,
    deliveredCount: b.deliveredCount,
    warehouseCount: b.warehouseCount,
    totalCtn: Math.round(b.totalCtn),
    totalCbm: Number(b.totalCbm.toFixed(2)),
    sampleParty: b.sampleParty,
  }));

  if (list.length === 0 && cleanTerm.length >= 3) {
    // Incomplete / fuzzy Marka fallback (e.g. "SRJ" / "SIRAZ" / "EGC" -> matches "SIRAJ", "SIRAJ-01", "ECG")
    const [allSh, allWh, allAddr] = await Promise.all([
      Shipment.find({}).sort({ createdAt: -1 }).select('mainMarka subMarka party quantity cbm volume isDelivered status').limit(400).lean().catch(() => []),
      WarehouseReceipt.find({}).sort({ createdAt: -1 }).select('mainMarka subMarka party quantity remainingQuantity loadedQuantity volume status stockstatus').limit(250).lean().catch(() => []),
      MarkaAddress.find({}).select('marka purchaserName buyerName').limit(150).lean().catch(() => []),
    ]);
    const termNorm = cleanTerm.replace(/[^A-Z0-9]/g, '');
    const termPhon = phoneticNormalizeMarka(cleanTerm);
    const matchesFuzzy = (candidate: string): boolean => {
      const c = candidate.trim().toUpperCase();
      if (!c) return false;
      const cNorm = c.replace(/[^A-Z0-9]/g, '');
      const cPhon = phoneticNormalizeMarka(c);
      if (cNorm.includes(termNorm) || cPhon.includes(termPhon)) return true;
      if (termNorm.length >= 3 && isOrderedSubsequence(termNorm, cNorm) && cNorm.length <= termNorm.length + 5) return true;
      const maxEd = termNorm.length >= 4 ? 2 : 1;
      const basePart = cNorm.slice(0, Math.max(termNorm.length, Math.min(cNorm.length, termNorm.length + 2)));
      return levenshteinDist(termNorm, basePart) <= maxEd || levenshteinDist(termPhon, cPhon.slice(0, termPhon.length + 2)) <= 1;
    };

    for (const s of allSh as any[]) {
      const main = String(s.mainMarka || '').trim().toUpperCase();
      const sub = String(s.subMarka || '').trim().toUpperCase();
      const matchedKey = main && matchesFuzzy(main) ? main : sub && matchesFuzzy(sub) ? sub : '';
      if (!matchedKey) continue;
      const b = ensureBucket(matchedKey, s.party);
      const delivered = Boolean(s.isDelivered || /deliver/i.test(String(s.status || '')));
      if (delivered) b.deliveredCount += 1;
      else b.transitCount += 1;
      b.totalCtn += Number(s.quantity || 0) || 0;
      b.totalCbm += Number(s.cbm || s.volume || 0) || 0;
    }
    for (const w of allWh as any[]) {
      const main = String(w.mainMarka || '').trim().toUpperCase();
      const sub = String(w.subMarka || '').trim().toUpperCase();
      const matchedKey = main && matchesFuzzy(main) ? main : sub && matchesFuzzy(sub) ? sub : '';
      if (!matchedKey) continue;
      const b = ensureBucket(matchedKey, w.party);
      b.warehouseCount += 1;
      const qty = Number(w.quantity || 0) || 0;
      const rem =
        w.remainingQuantity !== undefined && w.remainingQuantity !== null
          ? Math.max(0, Number(w.remainingQuantity) || 0)
          : Math.max(0, qty - (Number(w.loadedQuantity || 0) || 0));
      b.totalCtn += rem || qty;
      b.totalCbm += Number(w.volume || 0) || 0;
    }
    for (const a of allAddr as any[]) {
      const mk = String(a.marka || '').trim().toUpperCase();
      if (mk && matchesFuzzy(mk)) ensureBucket(mk, a.purchaserName || a.buyerName);
    }

    list = Array.from(bucketMap.entries()).map(([marka, b]) => ({
      index: 0,
      marka,
      transitCount: b.transitCount,
      deliveredCount: b.deliveredCount,
      warehouseCount: b.warehouseCount,
      totalCtn: Math.round(b.totalCtn),
      totalCbm: Number(b.totalCbm.toFixed(2)),
      sampleParty: b.sampleParty,
    }));
  }

  if (params.transitOnly) {
    const transitOnlyList = list.filter((item) => item.transitCount > 0);
    if (transitOnlyList.length > 0) list = transitOnlyList;
  }

  list.sort((a, b) => {
    const aExact = a.marka === cleanTerm ? 0 : 1;
    const bExact = b.marka === cleanTerm ? 0 : 1;
    if (aExact !== bExact) return aExact - bExact;
    const aPref = a.marka.startsWith(cleanTerm) ? 0 : 1;
    const bPref = b.marka.startsWith(cleanTerm) ? 0 : 1;
    if (aPref !== bPref) return aPref - bPref;
    if ((b.transitCount > 0) !== (a.transitCount > 0)) return b.transitCount > 0 ? 1 : -1;
    return a.marka.localeCompare(b.marka);
  });

  return list.slice(0, 30).map((item, idx) => ({ ...item, index: idx + 1 }));
}

export function formatVipMarkaHierarchyReply(session: VipMarkaSessionState): string {
  const modeLabel =
    session.mode === 'loading_list'
      ? 'Loading List'
      : session.mode === 'warehouse'
      ? 'Warehouse Details'
      : 'ETA / Status';
  const lines = session.options.map((opt) => {
    const tags: string[] = [];
    if (opt.transitCount > 0) tags.push(`${opt.transitCount} In Transit`);
    if (opt.deliveredCount > 0) tags.push(`${opt.deliveredCount} Delivered`);
    if (opt.warehouseCount > 0) tags.push(`${opt.warehouseCount} Warehouse`);
    if (opt.totalCtn > 0) tags.push(`${opt.totalCtn} CTN`);
    const meta = tags.length > 0 ? ` (${tags.join(' | ')})` : '';
    return `${opt.index}. *${opt.marka}*${meta}`;
  });

  return (
    `Found *${session.options.length}* Markas matching *${session.searchTerm}*${session.transitOnly ? ' (In Transit)' : ''}:\n\n` +
    `${lines.join('\n')}\n\n` +
    `*Reply to select (${modeLabel}):*\n` +
    `• Type numbers: e.g. *1 2 4* or *1, 3, 6* (or *1 2 4 transit* for In Transit only)\n` +
    `• *0* = All Markas (All Status) | *0T* = All In Transit\n` +
    `• Optional: add *loading list*, *warehouse*, or format (*jpg*, *png*, *excel*, *pdf*)`
  );
}

export function parseVipMarkaSelectionInput(
  rawText: string,
  session: VipMarkaSessionState,
  entities: { receipts: string[]; containers: string[]; markas: string[]; vehicles: string[] },
): VipMarkaSelectionParseResult {
  const s = String(rawText || '').trim();
  const baseFail: VipMarkaSelectionParseResult = {
    matchedSession: false,
    selectedIndices: [],
    selectAll: false,
    transitOnly: session.transitOnly,
    mode: session.mode,
    wantsJpg: false,
    wantsPng: false,
    wantsExcel: false,
    wantsPdf: false,
    wantsAllFormats: false,
    customerShareSafe: false,
    hasCustomFollowUp: false,
  };
  if (!s || !session.options.length) return baseFail;
  if (entities.receipts.length > 0 || entities.containers.length > 0 || entities.vehicles.length > 0) {
    return baseFail;
  }

  const wantsJpg = /\b(jpg|jpeg|image|photo|pic|screenshot)\b|जेपीजी|जेपीईजी|फोटो|इमेज/i.test(s);
  const wantsPng = /\b(png)\b|पीएनजी/i.test(s);
  const wantsExcel = /\b(excel|xlsx|xls|csv|spreadsheet)\b|एक्सेल/i.test(s);
  const wantsPdf = /\b(pdf)\b|पीडीएफ/i.test(s);
  const wantsAllFormats = /\b(all\s*formats?|teeno|tino|sab\s*format)\b|तीनों\s*फॉर्मेट|सभी\s*फॉर्मेट/i.test(s);
  const customerShareSafe = /\b(to\s*share|share\s*kar(?:ne|na)|for\s*sharing|forward(?:able|ing)?|customer\s*(?:share|copy)|client\s*(?:share|copy)|public\s*copy)\b|शेयर\s*करने|कस्टमर\s*को\s*(?:भेजना|शेयर)|फॉरवर्ड/i.test(s);
  const hasLoadingList = /\b(loading\s*(?:sheet|list|plan)|manifest|packing\s*list)\b|लोडिंग\s*(?:शीट|लिस्ट|प्लान)/i.test(s);
  const hasWarehouseWord = /\b(warehouse(?:\s*details?)?|godown|stock|inventory|in\s*stock)\b|वेयरहाउस|गोदाम|स्टॉक/i.test(s);
  const hasEtaWord = /\b(eta|status|delivery|delivered)\b|ईटीए/i.test(s);
  const mode: VipMarkaWorkflowMode = hasLoadingList ? 'loading_list' : hasWarehouseWord ? 'warehouse' : hasEtaWord ? 'eta' : session.mode;

  const hasZeroT = /(?:^|[\s,;])0\s*t(?:$|[\s,;.]|ransit)/i.test(s) || /\ball\s*transit(?:\s*goods|\s*maal)?\b/i.test(s);
  const hasTransitWord =
    hasZeroT ||
    /\b(in\s*transit|transit(?:\s*(?:only|wale|goods|maal|hi))?|t)\b|ट्रांजिट/i.test(s) ||
    /(?:^|[\s,;])\d{1,2}t(?:$|[\s,;.])/i.test(s);
  const hasExplicitAllStatuses = /\b(all\s*status|delivered\s*and\s*transit|both\s*status)\b/i.test(s);
  const hasStandaloneZero = /(?:^|[\s,;])0(?:$|[\s,;.])/i.test(s);
  const hasAllKeyword = /\b(all|sab|sabhi|saare|sare)\b|सभी|सारे/i.test(s);

  const maxIdx = session.options.length;
  const pickedIndices = new Set<number>();

  // Parse explicit ranges like "1-4" first
  for (const rm of s.matchAll(/(?:^|[\s,;])(\d{1,2})\s*[-–]\s*(\d{1,2})(?:$|[\s,;.])/g)) {
    const start = Number(rm[1]);
    const end = Number(rm[2]);
    if (start >= 1 && end >= start && end <= maxIdx) {
      for (let i = start; i <= end; i++) pickedIndices.add(i);
    }
  }

  // Parse individual indices (e.g. "1 2 3 4 6", "1, 2, 4", "1T 2T") while ignoring unit quantities like "10 ctn" / "5 kg"
  const scrubbedForNums = s
    .replace(/\b\d+\s*(?:ctn|cartons?|kg|kgs|cbm|pcs|pieces?|days?|din)\b/gi, ' ')
    .replace(/\b20\d{2}\b/g, ' ');
  for (const nm of scrubbedForNums.matchAll(/(?:^|[\s,;])(\d{1,2})t?(?=$|[\s,;.])/gi)) {
    const n = Number(nm[1]);
    if (n >= 1 && n <= maxIdx) pickedIndices.add(n);
  }

  // Fresh prompt like "H2A मार्का। डिटेल्स" / "makra ecg" / re-typing bare search term after selection starts a fresh hierarchy search
  const hasExplicitNumericIndices = pickedIndices.size > 0;
  const hasFreshMarkaKeyword = /\b(?:marka?|makra|marak|mrka|markaa|marke|mrk|maka|details?|detail)\b|मार्का|मार्क|डिटेल्स|डिटेल/i.test(s);
  const reTypedSameSearchTerm =
    !session.awaitingSelection && s.trim().toUpperCase() === session.searchTerm.trim().toUpperCase();
  if (
    (hasFreshMarkaKeyword || reTypedSameSearchTerm) &&
    !hasExplicitNumericIndices &&
    !hasStandaloneZero &&
    !hasZeroT &&
    !hasAllKeyword &&
    !hasLoadingList &&
    !hasWarehouseWord &&
    !hasEtaWord &&
    !hasTransitWord &&
    !wantsJpg &&
    !wantsPng &&
    !wantsExcel &&
    !wantsPdf &&
    !wantsAllFormats &&
    !customerShareSafe
  ) {
    return baseFail;
  }

  // Parse Marka names typed directly from the active list (e.g. "H2A-01, ABC-H2A")
  const upperS = s.toUpperCase();
  for (const opt of session.options) {
    const esc = escapeRegex(opt.marka);
    if (new RegExp(`(?:^|[\\s,;])${esc}(?=$|[\\s,;.])`, 'i').test(upperS)) {
      pickedIndices.add(opt.index);
    }
  }

  const hasCustomFollowUp =
    /\b(b\/l|bl\s*number|bill\s*of\s*lading|khatuwas|nhava\s*sheva|mundra|tkd|port|rate|cost|margin|actual\s*container|iso)\b|रेट|कॉस्ट|पोर्ट/i.test(
      s,
    );

  // If a user introduces an unknown word/token that is NOT a known command/marka/selection word -> treat as a fresh query!
  const remainingWords = s
    .replace(/(?:^|[\s,;])\d{1,2}\s*[-–]\s*\d{1,2}(?:$|[\s,;.])/g, ' ')
    .replace(/(?:^|[\s,;])\d{1,2}t?(?=$|[\s,;.])/gi, ' ')
    .replace(/[^\p{L}\p{N}/_-]+/gu, ' ')
    .split(/\s+/)
    .map((w) => w.trim().toUpperCase())
    .filter(Boolean);
  const optionMarkaSet = new Set(session.options.map((o) => o.marka.toUpperCase()));
  const unknownNewTokens = remainingWords.filter(
    (w) =>
      w.length >= 2 &&
      !MARKA_SEARCH_STOPWORDS.has(w) &&
      !optionMarkaSet.has(w) &&
      w !== 'T' &&
      w !== 'ETA' &&
      !/^(?:ACTUAL|CONTAINER|ISO|NUMBER|BILL|RATE|COST|BL|PORT|KHATUWAS|MUNDRA|TKD|GOODS|MAAL|WALE|WALEY|HI|SIR|CONFIRM|FINAL|SUBMIT|DONE|LIST|ONLY|DENE|DO|DE|DIJIYE|DEJIYE|CHAHIYE|BHEJO|SEND|GIVE|SHOW|BATAIYE|BATAO|KRO|KARO|KAR|IN|TO|SHARE|FOR|SHARING|COPY|CLIENT|CUSTOMER|WITH|ALL|STATUS|STATUSES|DELIVERED|PENDING|WAREHOUSE|LOADING|JPG|JPEG|PNG|EXCEL|XLSX|PDF)$/.test(
        w,
      ),
  );
  if (unknownNewTokens.length > 0 && pickedIndices.size === 0 && !hasStandaloneZero && !hasZeroT) {
    return baseFail;
  }

  const hasFormatOrModeFollowUp = wantsJpg || wantsPng || wantsExcel || wantsPdf || wantsAllFormats || hasLoadingList || hasWarehouseWord || hasEtaWord || hasCustomFollowUp;
  const hasConfirmOnly = /^(?:ok|okay|yes|haan|final|confirm|final\s*confirm|submit|done)$/i.test(s);

  // Case 1: Explicit 0 or 0T or "all" without specific 1..N indices -> ALL options
  if ((hasZeroT || hasStandaloneZero || (hasAllKeyword && pickedIndices.size === 0)) && pickedIndices.size === 0) {
    const allIndices = session.options.map((o) => o.index);
    return {
      matchedSession: true,
      selectedIndices: allIndices,
      selectAll: true,
      transitOnly: hasExplicitAllStatuses ? false : hasTransitWord,
      mode,
      wantsJpg,
      wantsPng,
      wantsExcel,
      wantsPdf,
      wantsAllFormats,
      customerShareSafe,
      hasCustomFollowUp,
    };
  }

  // Case 2: Explicit 1..N indices (with optional "all transit goods", "transit", "ok final confirm", format)
  if (pickedIndices.size > 0) {
    const sorted = Array.from(pickedIndices).sort((a, b) => a - b);
    return {
      matchedSession: true,
      selectedIndices: sorted,
      selectAll: sorted.length === session.options.length,
      transitOnly: hasExplicitAllStatuses ? false : hasTransitWord,
      mode,
      wantsJpg,
      wantsPng,
      wantsExcel,
      wantsPdf,
      wantsAllFormats,
      customerShareSafe,
      hasCustomFollowUp,
    };
  }

  // Case 3: Follow-up on previously selected options (e.g. "transit wale hi goods dene do", "loading list", "in png", "excel")
  if (hasTransitWord || hasFormatOrModeFollowUp || customerShareSafe) {
    const activeIndices =
      session.selectedIndices.length > 0 ? session.selectedIndices : session.options.map((o) => o.index);
    return {
      matchedSession: true,
      selectedIndices: activeIndices,
      selectAll: activeIndices.length === session.options.length,
      transitOnly: hasTransitWord ? true : hasExplicitAllStatuses ? false : session.transitOnly,
      mode,
      wantsJpg,
      wantsPng,
      wantsExcel,
      wantsPdf,
      wantsAllFormats,
      customerShareSafe,
      hasCustomFollowUp,
    };
  }

  // Case 4: Bare "ok" / "final confirm" before any numbers were selected
  if (hasConfirmOnly) {
    if (session.selectedIndices.length > 0) {
      return {
        matchedSession: true,
        selectedIndices: session.selectedIndices,
        selectAll: session.selectedIndices.length === session.options.length,
        transitOnly: session.transitOnly,
        mode,
        wantsJpg,
        wantsPng,
        wantsExcel,
        wantsPdf,
        wantsAllFormats,
        customerShareSafe,
        hasCustomFollowUp,
      };
    }
    return {
      ...baseFail,
      matchedSession: true,
      needsValidNumberPrompt: true,
    };
  }

  return baseFail;
}

export async function executeVipMarkaSelectionReport(params: {
  selectedMarkas: string[];
  transitOnly: boolean;
  mode: VipMarkaWorkflowMode;
  wantsJpg: boolean;
  wantsPng: boolean;
  wantsExcel: boolean;
  wantsPdf: boolean;
  wantsAllFormats: boolean;
  userPrefs: UserWhatsappPreferenceProfile;
  allowActualContainerOnDemand: boolean;
  allowExactLocationOnDemand?: boolean;
  customerShareSafe?: boolean;
  includeRateAndBl?: boolean;
  dryRun?: boolean;
}): Promise<{
  replyText: string;
  matchedReceipts: string[];
  reportRows: Array<Record<string, any>>;
  attachmentsToSend: VipWhatsappAttachment[];
  dbFacts: string[];
}> {
  const cleanMarkas = Array.from(new Set(params.selectedMarkas.map((m) => String(m || '').trim().toUpperCase()).filter(Boolean)));
  const mkRegexes = cleanMarkas.map((m) => new RegExp(`^\\s*${escapeRegex(m)}\\s*$`, 'i'));

  const [shDocsRaw, whDocsRaw] = await Promise.all([
    Shipment.find({ $or: [{ mainMarka: { $in: mkRegexes } }, { subMarka: { $in: mkRegexes } }] })
      .sort({ createdAt: -1 })
      .select(
        'receipt warehouse party mainMarka subMarka english commodity quantity weight volume cbm container containerNumber blNumber shippingLine shippedFrom shippedTo eta deliveryDate isDelivered status rate salesRate totalCost',
      )
      .limit(220)
      .lean()
      .catch(() => []),
    WarehouseReceipt.find({ $or: [{ mainMarka: { $in: mkRegexes } }, { subMarka: { $in: mkRegexes } }] })
      .sort({ createdAt: -1 })
      .select(
        'receipt warehouse date party mainMarka subMarka english commodity quantity loadedQuantity remainingQuantity volume weight status stockstatus rate salesRate',
      )
      .limit(180)
      .lean()
      .catch(() => []),
  ]);

  // Enrich missing container ETA/status cleanly
  const containerCache = new Map<string, any>();
  const contCodes = Array.from(
    new Set((shDocsRaw as any[]).map((s) => String(s.container || '').trim()).filter(Boolean)),
  ).slice(0, 30);
  if (contCodes.length > 0) {
    const contDocs: any[] = await Container.find({
      container: { $in: contCodes.map((c) => new RegExp(`^${escapeRegex(c)}$`, 'i')) },
    })
      .select('container containerNumber eta destinationDate deliveryDate status isDelivered shippingLine currentLocation')
      .lean()
      .catch(() => []);
    for (const c of contDocs) {
      if (c?.container) containerCache.set(String(c.container).trim().toUpperCase(), c);
    }
  }

  const enrichedShipments = (shDocsRaw as any[]).map((s) => {
    const cKey = String(s.container || '').trim().toUpperCase();
    const cDoc = cKey ? containerCache.get(cKey) : null;
    const isDeliv = Boolean(
      s.isDelivered ||
        /deliver/i.test(String(s.status || '')) ||
        cDoc?.isDelivered ||
        /deliver/i.test(String(cDoc?.status || '')),
    );
    const etaStr = String(s.eta || cDoc?.eta || cDoc?.destinationDate || '').trim() || '-';
    const delDateStr = String(s.deliveryDate || cDoc?.deliveryDate || '').trim();
    const statusStr = isDeliv ? `Delivered${delDateStr ? ` (${delDateStr})` : ''}` : 'In Transit';
    return {
      ...s,
      _isDelivered: isDeliv,
      _effectiveEta: etaStr,
      _effectiveDelDate: delDateStr,
      _effectiveStatus: statusStr,
      _effectiveIso: String(s.containerNumber || cDoc?.containerNumber || '-'),
      _effectiveLocation: String(cDoc?.currentLocation || s.shippedTo || s.currentLocation || '-'),
      _effectiveRoute: `${s.shippedFrom || cDoc?.shippedFrom || '-'} -> ${s.shippedTo || cDoc?.shippedTo || '-'}`,
    };
  });

  const filteredShipments =
    params.mode === 'warehouse'
      ? []
      : params.transitOnly
      ? enrichedShipments.filter((s) => !s._isDelivered)
      : enrichedShipments;

  const filteredWarehouse =
    params.mode === 'warehouse'
      ? (whDocsRaw as any[])
      : params.transitOnly
      ? []
      : (whDocsRaw as any[]).filter((w) => {
          const qty = Number(w.quantity || 0) || 0;
          const rem =
            w.remainingQuantity !== undefined && w.remainingQuantity !== null
              ? Math.max(0, Number(w.remainingQuantity) || 0)
              : Math.max(0, qty - (Number(w.loadedQuantity || 0) || 0));
          const st = String(w.status || w.stockstatus || '').toLowerCase();
          return rem > 0 || !/loaded|shipped|delivered|closed/i.test(st);
        });

  const matchedReceipts: string[] = [];
  const rawRows: Array<Record<string, any>> = [];
  const dbFacts: string[] = [];
  const linesByMarka = new Map<string, string[]>();

  const pushMarkaLine = (mk: string, line: string) => {
    const arr = linesByMarka.get(mk) || [];
    arr.push(line);
    linesByMarka.set(mk, arr);
  };

  for (const s of filteredShipments) {
    const rec = String(s.receipt || '-').trim();
    if (rec && rec !== '-' && !matchedReceipts.includes(rec)) matchedReceipts.push(rec);
    const mk = String(s.mainMarka || s.subMarka || '-').trim().toUpperCase();
    const item = String(s.english || s.commodity || '-').trim();
    const qty = Number(s.quantity || 0) || 0;
    const wt = Number(s.weight || 0) || 0;
    const cbm = Number(s.cbm || s.volume || 0) || 0;
    const contDisplay = s.container || '-';
    const isoPart = params.allowActualContainerOnDemand && s._effectiveIso !== '-' ? ` (${s._effectiveIso})` : '';
    const locPart = params.allowExactLocationOnDemand && s._effectiveLocation !== '-' ? ` | Loc: *${s._effectiveLocation}*` : '';
    const extraOpsPart = params.includeRateAndBl
      ? `${s.blNumber ? ` | B/L: ${s.blNumber}` : ''}${s.salesRate || s.rate ? ` | Rate: ${s.salesRate || s.rate}` : ''}`
      : '';

    if (params.mode === 'loading_list') {
      pushMarkaLine(
        mk,
        `• #${rec} | ${contDisplay}${isoPart} | WH: ${s.warehouse || '-'} | ${item} | ${qty} CTN | ${wt} KG | ${cbm} CBM | ${s._effectiveStatus}${locPart}${extraOpsPart}`,
      );
    } else {
      pushMarkaLine(
        mk,
        `• #${rec} | ${item} (${qty} CTN${cbm ? `, ${cbm} CBM` : ''}) | ${contDisplay}${isoPart} | ETA: *${s._effectiveEta}* | ${s._effectiveStatus}${locPart}${extraOpsPart}`,
      );
    }

    dbFacts.push(
      `[MARKA ${mk} | #${rec}] Party=${s.party || '-'}, WH=${s.warehouse || '-'}, Container=${contDisplay}${params.allowActualContainerOnDemand && s._effectiveIso !== '-' ? `(${s._effectiveIso})` : ''}, B/L=${s.blNumber || '-'}${params.allowExactLocationOnDemand ? `, Line=${s.shippingLine || '-'}, Dest=${s.shippedTo || '-'}, Loc=${s._effectiveLocation}` : ''}, Item=${item}, ${qty}CTN, ${wt}KG, ${cbm}CBM, ETA=${s._effectiveEta}, Status=${s._effectiveStatus}, Rate=${s.salesRate || s.rate || '-'}`,
    );

    // Exact ETA column order: Receipt | Warehouse | Container | Goods | CBM | Weight | Carton | Date
    rawRows.push(
      params.mode === 'eta'
        ? {
            Receipt: rec,
            Warehouse: s.warehouse || '-',
            Container: contDisplay,
            Goods: item,
            CBM: cbm,
            Weight: wt,
            Carton: qty,
            Date: s._effectiveEta,
            Marka: mk,
            ISO: s._effectiveIso,
            Party: s.party || '-',
            Status: s._effectiveStatus,
            ...(params.allowExactLocationOnDemand ? { Location: s._effectiveLocation, Route: s._effectiveRoute } : {}),
          }
        : {
            Marka: mk,
            SubMarka: s.subMarka || '-',
            Receipt: rec,
            Warehouse: s.warehouse || '-',
            Container: contDisplay,
            ISO: s._effectiveIso,
            Party: s.party || '-',
            Item: item,
            CTN: qty,
            WeightKG: wt,
            CBM: cbm,
            ETA: s._effectiveEta,
            Status: s._effectiveStatus,
            ...(params.allowExactLocationOnDemand ? { Location: s._effectiveLocation, Route: s._effectiveRoute } : {}),
          },
    );
  }

  for (const w of filteredWarehouse) {
    const rec = String(w.receipt || '-').trim();
    if (rec && rec !== '-' && !matchedReceipts.includes(rec)) matchedReceipts.push(rec);
    const mk = String(w.mainMarka || w.subMarka || '-').trim().toUpperCase();
    const qty = Number(w.quantity || 0) || 0;
    const rem =
      w.remainingQuantity !== undefined && w.remainingQuantity !== null
        ? Math.max(0, Number(w.remainingQuantity) || 0)
        : Math.max(0, qty - (Number(w.loadedQuantity || 0) || 0));
    const wt = Number(w.weight || 0) || 0;
    const cbm = Number(w.volume || 0) || 0;
    const item = String(w.english || w.commodity || '-').trim();
    const whStatus = `At Warehouse (${w.warehouse || 'China'}${w.date ? `, ${w.date}` : ''})`;

    pushMarkaLine(
      mk,
      `• #${rec} | WH: ${w.warehouse || '-'} | ${item} | Rem ${rem}/${qty} CTN | ${cbm} CBM | ${whStatus}`,
    );
    dbFacts.push(
      `[WAREHOUSE ${mk} | #${rec}] WH=${w.warehouse || '-'}, Date=${w.date || '-'}, Party=${w.party || '-'}, Item=${item}, Qty=${qty}CTN (Rem=${rem}), ${wt}KG, ${cbm}CBM, Status=${w.status || w.stockstatus || 'In Stock'}`,
    );

    rawRows.push(
      params.mode === 'eta'
        ? {
            Receipt: rec,
            Warehouse: w.warehouse || '-',
            Container: '-',
            Goods: item,
            CBM: cbm,
            Weight: wt,
            Carton: rem || qty,
            Date: w.date || '-',
            Marka: mk,
            ISO: '-',
            Party: w.party || '-',
            Status: whStatus,
          }
        : {
            Marka: mk,
            SubMarka: w.subMarka || '-',
            Receipt: rec,
            Warehouse: w.warehouse || '-',
            Container: '-',
            ISO: '-',
            Party: w.party || '-',
            Item: item,
            CTN: rem || qty,
            WeightKG: wt,
            CBM: cbm,
            ETA: '-',
            Status: whStatus,
          },
    );
  }

  const reportRows = applyUserPreferencesToReportRows(rawRows, params.userPrefs, {
    explicitActualContainer: params.allowActualContainerOnDemand && !params.customerShareSafe,
    explicitExactLocation: params.allowExactLocationOnDemand && !params.customerShareSafe,
    customerShareSafe: Boolean(params.customerShareSafe),
  });

  const modeTitle =
    params.mode === 'loading_list'
      ? 'Loading List'
      : params.mode === 'warehouse'
      ? 'Warehouse Details'
      : 'ETA Report';
  const scopeLabel =
    params.mode === 'warehouse' ? 'Warehouse Stock' : params.transitOnly ? 'In Transit Only' : 'All Statuses';
  const title = `Marka ${modeTitle} (${cleanMarkas.slice(0, 4).join(', ')}${cleanMarkas.length > 4 ? ` +${cleanMarkas.length - 4}` : ''}) - ${scopeLabel}`;
  const prefix = `marka_${params.mode}_${cleanMarkas.slice(0, 2).join('_')}`;

  const attachmentsToSend: VipWhatsappAttachment[] = [];
  if (!params.dryRun && reportRows.length > 0) {
    const explicitFmt =
      params.wantsAllFormats || params.wantsJpg || params.wantsPng || params.wantsExcel || params.wantsPdf;
    const prefFmt = !explicitFmt && params.mode === 'loading_list' ? params.userPrefs.preferredFormat : '';
    const sendJpg = params.wantsAllFormats || params.wantsJpg || prefFmt === 'all' || prefFmt === 'jpg';
    const sendPng = params.wantsPng;
    const sendPdf =
      params.wantsAllFormats ||
      params.wantsPdf ||
      prefFmt === 'all' ||
      prefFmt === 'pdf' ||
      (!explicitFmt && !prefFmt && params.mode === 'loading_list' && reportRows.length >= 2);
    const sendExcel =
      params.wantsAllFormats ||
      params.wantsExcel ||
      prefFmt === 'all' ||
      prefFmt === 'excel' ||
      (!explicitFmt && !prefFmt && params.mode === 'loading_list' && reportRows.length >= 2);

    const summaryLines = [`Markas: ${cleanMarkas.join(', ')} | Scope: ${scopeLabel} | Total Rows: ${reportRows.length}`];
    if (sendJpg) {
      const jpg = generateVipJpgReportSpec({ title, filePrefix: prefix, rows: reportRows, summaryLines });
      if (jpg) attachmentsToSend.push(jpg);
    }
    if (sendPng) {
      const png = generateVipPngReportSpec({ title, filePrefix: prefix, rows: reportRows, summaryLines });
      if (png) attachmentsToSend.push(png);
    }
    if (sendPdf) {
      const pdf = generateVipPdfReport({ title, filePrefix: prefix, rows: reportRows, summaryLines });
      if (pdf) attachmentsToSend.push(pdf);
    }
    if (sendExcel) {
      const xl = generateVipExcelReport({ title, filePrefix: prefix, rows: reportRows });
      if (xl) attachmentsToSend.push(xl);
    }
  }

  if (reportRows.length === 0) {
    const emptyMsg = params.transitOnly
      ? `No *In-Transit* goods found for selected Marka(s): *${cleanMarkas.join(', ')}*.\nReply *0* (or *all status*) to view Delivered / Warehouse records as well.`
      : `No shipment or warehouse records found for selected Marka(s): *${cleanMarkas.join(', ')}*.`;
    return { replyText: emptyMsg, matchedReceipts, reportRows, attachmentsToSend: [], dbFacts };
  }

  const totalCtn = rawRows.reduce((acc, r) => acc + (Number(r.CTN ?? r.Carton) || 0), 0);
  const totalCbm = rawRows.reduce((acc, r) => acc + (Number(r.CBM) || 0), 0);
  const header =
    `*${modeTitle} (${scopeLabel})* — ${cleanMarkas.join(', ')}\n` +
    `Total: ${rawRows.length} entries | ${totalCtn} CTN | ${totalCbm.toFixed(2)} CBM`;

  const sectionBlocks: string[] = [];
  let shownLines = 0;
  for (const mk of cleanMarkas) {
    const mkLines = linesByMarka.get(mk) || [];
    if (!mkLines.length) continue;
    const cap = attachmentsToSend.length > 0 ? 4 : 10;
    const slice = mkLines.slice(0, cap);
    shownLines += slice.length;
    const extraNote = mkLines.length > cap ? `\n  _...and ${mkLines.length - cap} more (request Excel/PDF/JPG/PNG for full sheet)_` : '';
    sectionBlocks.push(`*Marka: ${mk}* (${mkLines.length})\n${slice.join('\n')}${extraNote}`);
    if (shownLines >= 24) break;
  }

  const footerTips =
    attachmentsToSend.length > 0
      ? `\n\n📎 Attached: ${attachmentsToSend.map((a) => a.originalName).join(', ')}`
      : `\n\n_Tip: Reply *transit* for In-Transit only, *0* / *0T* for All, *loading list*, *warehouse*, or *jpg* / *png* / *excel* / *pdf*._`;

  return {
    replyText: `${header}\n\n${sectionBlocks.join('\n\n')}${footerTips}`,
    matchedReceipts,
    reportRows,
    attachmentsToSend,
    dbFacts,
  };
}
