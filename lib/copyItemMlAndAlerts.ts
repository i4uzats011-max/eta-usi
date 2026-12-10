/**
 * Copy-Item ML Detector, Last-Priority Sensitive Cargo Classifier & Sales Head Alert Engine
 *
 * Implements:
 *  1. Hard-coded + ML Copy-Goods Probability Detector:
 *       - Hard signal: Marka containing `/CP`, `-CP`, ` CP`, `CP/` (or copy/replica keywords)
 *       - ML probability: Learned from live MongoDB WarehouseReceipt history (marka/party copy rates
 *         + high-copy commodity categories + Chinese/English cues) -> `copy_probability_pct (0..100)`
 *  2. Last-Priority Sensitive Goods List (always pushed LAST / Door Side in loading plans & kept minimum):
 *       - Cosmetic items, Copy items, PCB, Dash Cam, Android, BIS (hold back as much as possible),
 *         Hinges, Channel / Drawer Slides, Aluminium items, IP / WiFi / Security / Camera items
 *  3. Restricted Sales-Head Alert Items:
 *       - Copy Shoes (Alert to Sales Head)
 *       - Lighter Parts (Restricted — Alert to Sales Head, blocked unless approved)
 *       - Sex Toys (Restricted — Alert to Sales Head, blocked unless approved)
 *  4. Configurable Sales Head Alert Rules (`ITEM_CATEGORY` & `MARKA_RISK`) persisted in MongoDB.
 */

import WarehouseReceipt from '@/models/WarehouseReceipt';
import SalesHeadAlertRule, {
  ISalesHeadAlertRule,
  SalesHeadAlertSeverity,
} from '@/models/SalesHeadAlertRule';

export interface DefaultAlertRuleSeed {
  ruleKey: string;
  ruleType: 'ITEM_CATEGORY' | 'MARKA_RISK';
  name: string;
  keywords: string[];
  severity: SalesHeadAlertSeverity;
  blockAutoLoading: boolean;
  lastPriorityLoading: boolean;
  notes: string;
}

export const DEFAULT_SALES_HEAD_ALERT_RULES: DefaultAlertRuleSeed[] = [
  {
    ruleKey: 'default_lighter_parts',
    ruleType: 'ITEM_CATEGORY',
    name: 'Lighter Parts (Restricted)',
    keywords: ['lighter', 'lighter part', 'gas lighter', 'flint', 'igniter', 'piezo lighter', '打火机'],
    severity: 'RESTRICTED',
    blockAutoLoading: true,
    lastPriorityLoading: true,
    notes: 'Restricted cargo — auto-alert to Sales Head; blocked from auto-loading unless approved.',
  },
  {
    ruleKey: 'default_sex_toys',
    ruleType: 'ITEM_CATEGORY',
    name: 'Sex Toys / Adult Items (Restricted)',
    keywords: ['sex toy', 'sex toyes', 'adult toy', 'vibrator', 'dildo', 'erotic', 'adult massager', '情趣', '成人用品'],
    severity: 'RESTRICTED',
    blockAutoLoading: true,
    lastPriorityLoading: true,
    notes: 'Restricted cargo — auto-alert to Sales Head; blocked from auto-loading unless approved.',
  },
  {
    ruleKey: 'default_copy_shoes',
    ruleType: 'ITEM_CATEGORY',
    name: 'Copy Shoes (Sales Head Alert)',
    keywords: ['copy shoe', 'copy shoes', 'branded shoe', 'replica shoe', 'first copy shoe', 'sports shoe copy', 'sneaker copy', '仿鞋', '名牌鞋'],
    severity: 'HIGH_RISK',
    blockAutoLoading: false,
    lastPriorityLoading: true,
    notes: 'Copy footwear — instant alert to Sales Head; loaded strictly LAST (Door Side).',
  },
  {
    ruleKey: 'default_cp_marka_copy',
    ruleType: 'MARKA_RISK',
    name: 'Copy Marka (/CP)',
    keywords: ['/CP', '-CP', ' CP', 'CP/'],
    severity: 'HIGH_RISK',
    blockAutoLoading: false,
    lastPriorityLoading: true,
    notes: 'Any marka tagged with /CP indicates copy goods — alert Sales Head & place LAST.',
  },
  {
    ruleKey: 'default_cosmetic_items',
    ruleType: 'ITEM_CATEGORY',
    name: 'Cosmetic Items',
    keywords: ['cosmetic', 'cosmatic', 'makeup', 'skincare', 'lipstick', 'perfume', 'face cream', 'serum', 'mascara', 'nail polish', 'shampoo', 'lotion', 'beauty cream', '化妆品'],
    severity: 'HIGH_RISK',
    blockAutoLoading: false,
    lastPriorityLoading: true,
    notes: 'Last-priority sensitive cargo — place at Door Side.',
  },
  {
    ruleKey: 'default_copy_items',
    ruleType: 'ITEM_CATEGORY',
    name: 'Copy / Branded Replica Items',
    keywords: ['copy item', 'first copy', '1st copy', 'master copy', 'replica', 'brand copy', 'branded copy', 'aaa copy', 'duplicate brand', '高仿', '精仿', '复刻', '仿品'],
    severity: 'HIGH_RISK',
    blockAutoLoading: false,
    lastPriorityLoading: true,
    notes: 'Copy items — alert Sales Head & place LAST (Door Side).',
  },
  {
    ruleKey: 'default_pcb',
    ruleType: 'ITEM_CATEGORY',
    name: 'PCB / Circuit Boards',
    keywords: ['pcb', 'pcba', 'circuit board', 'motherboard', 'mainboard', 'control board', 'printed circuit', '线路板', '主板'],
    severity: 'HIGH_RISK',
    blockAutoLoading: false,
    lastPriorityLoading: true,
    notes: 'Last-priority electronics — place at Door Side.',
  },
  {
    ruleKey: 'default_dash_cam',
    ruleType: 'ITEM_CATEGORY',
    name: 'Dash Cam / Car DVR',
    keywords: ['dash cam', 'dashcam', 'dash camp', 'car dvr', 'car camera', 'driving recorder', '行车记录仪'],
    severity: 'HIGH_RISK',
    blockAutoLoading: false,
    lastPriorityLoading: true,
    notes: 'Last-priority camera electronics — place at Door Side.',
  },
  {
    ruleKey: 'default_android',
    ruleType: 'ITEM_CATEGORY',
    name: 'Android Devices / Players',
    keywords: ['android', 'anroid', 'android stereo', 'android player', 'android tv', 'car android', 'android box', 'android screen', '安卓'],
    severity: 'HIGH_RISK',
    blockAutoLoading: false,
    lastPriorityLoading: true,
    notes: 'Last-priority Android electronics — place at Door Side.',
  },
  {
    ruleKey: 'default_cameras',
    ruleType: 'ITEM_CATEGORY',
    name: 'IP / WiFi / Security / Camera Items',
    keywords: ['ip camera', 'ip carmra', 'wifi camera', 'wifi camra', 'security camera', 'scurity camran', 'cctv', 'camera', 'camra', 'spy camera', 'ptz camera', 'webcam', '摄像头', '监控'],
    severity: 'HIGH_RISK',
    blockAutoLoading: false,
    lastPriorityLoading: true,
    notes: 'Camera / CCTV / WiFi / IP camera items — alert Sales Head & place LAST.',
  },
  {
    ruleKey: 'default_hinges_channels',
    ruleType: 'ITEM_CATEGORY',
    name: 'Hinges & Channel / Drawer Slides',
    keywords: ['hinge', 'hinges', 'hydraulic hinge', 'drawer slide', 'drawer channel', 'telescopic channel', 'chanla', 'drwagsl', 'cabinet channel', 'ball bearing slide', '铰链', '滑轨', '导轨'],
    severity: 'HIGH_RISK',
    blockAutoLoading: false,
    lastPriorityLoading: true,
    notes: 'Hardware sensitive items (BIS/ADD watch) — place LAST.',
  },
  {
    ruleKey: 'default_aluminium',
    ruleType: 'ITEM_CATEGORY',
    name: 'Aluminium Items',
    keywords: ['aluminium', 'aluminum', 'alluminim', 'aluminim', 'alu profile', 'aluminum profile', 'aluminium extrusion', 'aluminium foil', 'aluminium sheet', '铝型材', '铝制品'],
    severity: 'HIGH_RISK',
    blockAutoLoading: false,
    lastPriorityLoading: true,
    notes: 'Aluminium items (ADD / duty sensitive) — place LAST.',
  },
];

export interface CopyMlPriors {
  trainedAt: number;
  totalReceiptsScanned: number;
  knownCpMarkaRates: Record<string, { cpCount: number; total: number; rate: number }>;
  knownCpPartyRates: Record<string, { cpCount: number; total: number; rate: number }>;
  totalConfirmedCpHistory: number;
}

export interface CopyMlEvaluation {
  copy_probability_pct: number; // 0 .. 100
  copy_verdict: 'CONFIRMED_COPY' | 'POSSIBLE_COPY' | 'CLEAN';
  has_cp_marka: boolean;
  copy_reasons: string[];
}

export interface SpecialGoodsClassification {
  is_last_priority: boolean;
  is_restricted_block: boolean;
  is_copy_shoes_alert: boolean;
  is_bis_back_priority: boolean;
  matched_groups: string[];
  copy_ml: CopyMlEvaluation;
  matched_rules: Array<{
    rule_id: string;
    rule_name: string;
    rule_type: 'ITEM_CATEGORY' | 'MARKA_RISK';
    severity: SalesHeadAlertSeverity;
    block_auto_loading: boolean;
    matched_keyword: string;
    similarity_pct: number;
  }>;
}

/**
 * Computes normalized Levenshtein + character-bigram similarity (0..100%)
 * so spelling variations, typos, and related item/marka names (>=80% similarity)
 * automatically trigger Sales Head alerts!
 */
function levenshteinDistance(a: string, b: string): number {
  const m = a.length;
  const n = b.length;
  if (m === 0) return n;
  if (n === 0) return m;
  let prev = new Array(n + 1);
  let curr = new Array(n + 1);
  for (let j = 0; j <= n; j++) prev[j] = j;
  for (let i = 1; i <= m; i++) {
    curr[0] = i;
    const ca = a.charCodeAt(i - 1);
    for (let j = 1; j <= n; j++) {
      const cost = ca === b.charCodeAt(j - 1) ? 0 : 1;
      curr[j] = Math.min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + cost);
    }
    [prev, curr] = [curr, prev];
  }
  return prev[n];
}

export function computeFuzzySimilarityPct(keyword: string, targetText: string): number {
  const kw = String(keyword || '').trim().toLowerCase();
  const txt = String(targetText || '').trim().toLowerCase();
  if (!kw || !txt) return 0;
  if (txt.includes(kw)) return 100;

  const kwTokens = kw.split(/[^a-z0-9\u4e00-\u9fff]+/).filter((t) => t.length >= 2);
  const txtTokens = txt.split(/[^a-z0-9\u4e00-\u9fff]+/).filter((t) => t.length >= 2);
  if (kwTokens.length === 0 || txtTokens.length === 0) return 0;

  // Token-wise best fuzzy match (handles multi-word phrases & typos like "ip carmra" vs "ip camera")
  let tokenSum = 0;
  for (const kt of kwTokens) {
    let best = 0;
    for (const tt of txtTokens) {
      if (tt === kt || (kt.length >= 4 && tt.includes(kt))) {
        best = 100;
        break;
      }
      if (Math.abs(tt.length - kt.length) > Math.max(2, Math.ceil(kt.length * 0.4))) continue;
      const dist = levenshteinDistance(kt, tt);
      const sim = Math.round((1 - dist / Math.max(kt.length, tt.length)) * 100);
      if (sim > best) best = sim;
    }
    tokenSum += best;
  }
  const avgTokenSim = Math.round(tokenSum / kwTokens.length);

  // Also check sliding window phrase similarity for joined typos (e.g. "dashcamp" vs "dash cam")
  const kwCompact = kw.replace(/[^a-z0-9]/g, '');
  let compactBest = 0;
  if (kwCompact.length >= 4) {
    for (const tt of txtTokens) {
      if (Math.abs(tt.length - kwCompact.length) <= 3) {
        const sim = Math.round((1 - levenshteinDistance(kwCompact, tt) / Math.max(kwCompact.length, tt.length)) * 100);
        if (sim > compactBest) compactBest = sim;
      }
    }
  }

  return Math.max(avgTokenSim, compactBest);
}

let cachedCopyPriors: CopyMlPriors | null = null;
const COPY_PRIORS_TTL_MS = 10 * 60 * 1000;

export function hasCpInMarka(markaText: string): boolean {
  const s = String(markaText || '').trim().toUpperCase();
  if (!s) return false;
  return (
    /\/CP(?:$|[^A-Z0-9])/.test(s) ||
    /(?:^|[\s\-_,(])CP(?:$|[\s/\-_,)])/.test(s) ||
    s.endsWith('/CP') ||
    s.endsWith('-CP') ||
    s === 'CP'
  );
}

/**
 * Ensures the default Sales Head Alert Rules exist in MongoDB (idempotent upsert by ruleKey).
 */
export async function ensureDefaultSalesHeadAlertRules(): Promise<ISalesHeadAlertRule[]> {
  const existingCount = await SalesHeadAlertRule.countDocuments().catch(() => 0);
  if (existingCount === 0) {
    await Promise.all(
      DEFAULT_SALES_HEAD_ALERT_RULES.map((seed) =>
        SalesHeadAlertRule.findOneAndUpdate(
          { ruleKey: seed.ruleKey },
          { $setOnInsert: { ...seed, active: true, createdBy: 'system_seed' } },
          { upsert: true }
        ).catch(() => null)
      )
    );
  }
  return (await SalesHeadAlertRule.find({}).sort({ severity: 1, createdAt: 1 }).lean()) as unknown as ISalesHeadAlertRule[];
}

/**
 * Learns historical Copy-Item ML priors directly from MongoDB WarehouseReceipt records:
 *   - Which Markas & Parties historically carry `/CP` or copy/replica goods
 *   - Empirical-Bayes smoothed probability per Marka & Party
 */
export async function learnCopyItemMlPriors(forceRefresh = false): Promise<CopyMlPriors> {
  if (!forceRefresh && cachedCopyPriors && Date.now() - cachedCopyPriors.trainedAt < COPY_PRIORS_TTL_MS) {
    return cachedCopyPriors;
  }

  const docs: any[] = await WarehouseReceipt.find({})
    .select('mainMarka subMarka party commodity english chinese remarks notes')
    .sort({ _id: -1 })
    .limit(4000)
    .allowDiskUse(true)
    .lean()
    .catch(() => []);

  const markaStats = new Map<string, { cp: number; total: number }>();
  const partyStats = new Map<string, { cp: number; total: number }>();
  let totalConfirmedCp = 0;

  const explicitCopyRe = /\b(copy|replica|1st\s*copy|first\s*copy|master\s*copy|aaa\s*copy|brand\s*copy|duplicate)\b|高仿|精仿|复刻|仿品|仿牌/i;

  for (const d of docs) {
    const rawMarka = `${d.mainMarka || ''} ${d.subMarka || ''}`.trim();
    const baseMarka = String(d.mainMarka || '')
      .trim()
      .toUpperCase()
      .replace(/\/CP\b/g, '')
      .replace(/-CP\b/g, '')
      .trim();
    const partyKey = String(d.party || '').trim().toUpperCase();
    const text = `${d.english || ''} ${d.commodity || ''} ${d.chinese || ''} ${d.remarks || ''} ${d.notes || ''}`;
    const isCp = hasCpInMarka(rawMarka) || explicitCopyRe.test(text);
    if (isCp) totalConfirmedCp++;

    if (baseMarka && baseMarka.length >= 2) {
      const cur = markaStats.get(baseMarka) || { cp: 0, total: 0 };
      cur.total++;
      if (isCp) cur.cp++;
      markaStats.set(baseMarka, cur);
    }
    if (partyKey && partyKey.length >= 2 && partyKey !== 'GENERAL PARTY') {
      const cur = partyStats.get(partyKey) || { cp: 0, total: 0 };
      cur.total++;
      if (isCp) cur.cp++;
      partyStats.set(partyKey, cur);
    }
  }

  const knownCpMarkaRates: CopyMlPriors['knownCpMarkaRates'] = {};
  for (const [k, v] of markaStats.entries()) {
    if (v.cp > 0) {
      // Empirical-Bayes smoothing with prior k=3
      knownCpMarkaRates[k] = {
        cpCount: v.cp,
        total: v.total,
        rate: Math.round(((v.cp + 0.5) / (v.total + 3)) * 1000) / 1000,
      };
    }
  }

  const knownCpPartyRates: CopyMlPriors['knownCpPartyRates'] = {};
  for (const [k, v] of partyStats.entries()) {
    if (v.cp > 0) {
      knownCpPartyRates[k] = {
        cpCount: v.cp,
        total: v.total,
        rate: Math.round(((v.cp + 0.5) / (v.total + 4)) * 1000) / 1000,
      };
    }
  }

  cachedCopyPriors = {
    trainedAt: Date.now(),
    totalReceiptsScanned: docs.length,
    knownCpMarkaRates,
    knownCpPartyRates,
    totalConfirmedCpHistory: totalConfirmedCp,
  };
  return cachedCopyPriors;
}

/**
 * Predicts Copy-Goods Probability (0–100%) using:
 *   1. Hard `/CP` Marka signal & explicit copy keywords
 *   2. Learned historical Marka & Party copy rates (ML Empirical-Bayes prior)
 *   3. High-copy commodity category + brand-cue features
 */
export function evaluateCopyItemMl(
  input: {
    mainMarka?: string;
    subMarka?: string;
    party?: string;
    commodity?: string;
    english?: string;
    chinese?: string;
    remarks?: string;
    notes?: string;
  },
  priors?: CopyMlPriors | null
): CopyMlEvaluation {
  const markaFull = `${input.mainMarka || ''} ${input.subMarka || ''}`.trim();
  const baseMarka = String(input.mainMarka || '')
    .trim()
    .toUpperCase()
    .replace(/\/CP\b/g, '')
    .replace(/-CP\b/g, '')
    .trim();
  const partyKey = String(input.party || '').trim().toUpperCase();
  const text = `${input.english || ''} ${input.commodity || ''} ${input.chinese || ''} ${input.remarks || ''} ${input.notes || ''}`.toLowerCase();

  const reasons: string[] = [];
  const cpMarka = hasCpInMarka(markaFull);
  let score = 0;

  if (cpMarka) {
    score = 98;
    reasons.push('Marka tagged with /CP (Confirmed Copy Goods)');
  }

  if (/\b(copy|replica|1st\s*copy|first\s*copy|master\s*copy|aaa\s*copy|brand\s*copy|duplicate)\b|高仿|精仿|复刻|仿品|仿牌/i.test(text)) {
    score = Math.max(score, 95);
    reasons.push('Explicit copy / replica keyword in item or remarks');
  }

  // Known luxury / sneaker / electronics brand names (high IP/copy customs risk)
  if (
    /\b(nike|adidas|jordan|puma|gucci|louis\s*vuitton|lv\b|chanel|prada|rolex|omega|cartier|dior|balenciaga|versace|hermes|ysl|ray\s*ban|oakley|airpod|iphone|samsung\s*logo|apple\s*logo|sony\s*logo|jbl|bose|crocs|birkenstock|zara|armani|burberry|coach|michael\s*kors)\b/i.test(
      text
    )
  ) {
    score = Math.max(score, 84);
    reasons.push('Branded / trademark name detected (high copy-goods likelihood)');
  }

  // ML historical Marka / Party prior (even when /CP is NOT written on this lot!)
  if (priors && baseMarka && priors.knownCpMarkaRates[baseMarka]) {
    const mStat = priors.knownCpMarkaRates[baseMarka];
    const boost = Math.round(Math.min(55, 22 + mStat.rate * 50));
    score = Math.max(score, Math.min(92, score + boost));
    reasons.push(`ML Marka history: ${baseMarka} had ${mStat.cpCount}/${mStat.total} past /CP copy lots`);
  } else if (priors && partyKey && priors.knownCpPartyRates[partyKey]) {
    const pStat = priors.knownCpPartyRates[partyKey];
    const boost = Math.round(Math.min(40, 15 + pStat.rate * 40));
    score = Math.max(score, Math.min(85, score + boost));
    reasons.push(`ML Party history: ${pStat.cpCount}/${pStat.total} past copy lots`);
  }

  // High-copy-risk commodity categories (shoes, handbags, watches, sunglasses, perfumes, cosmetics, earbuds, wallets)
  const highCopyCatHit =
    /\b(shoes?|sneakers?|footwear|handbag|ladies\s*bag|women'?s\s*bag|luxury\s*bag|watch|watches|sunglass|eyewear|perfume|fragrance|wallet|belt|earbuds?|airpods?|smart\s*watch|jersey|cap|hat)\b|鞋|名牌|手表|眼镜|香水|包包/i.test(
      text
    );
  if (highCopyCatHit) {
    if (score === 0) {
      score = 38;
      reasons.push('High-copy commodity category (footwear / bags / watches / eyewear / perfume)');
    } else if (score < 90) {
      score = Math.min(93, score + 14);
      reasons.push('Category amplifies copy probability');
    }
  }

  const finalPct = Math.max(0, Math.min(100, Math.round(score)));
  const verdict: CopyMlEvaluation['copy_verdict'] =
    finalPct >= 80 ? 'CONFIRMED_COPY' : finalPct >= 35 ? 'POSSIBLE_COPY' : 'CLEAN';

  return {
    copy_probability_pct: finalPct,
    copy_verdict: verdict,
    has_cp_marka: cpMarka,
    copy_reasons: reasons,
  };
}

/**
 * Classifies a receipt against:
 *   - All user-defined Last-Priority sensitive groups (Cosmetics, Copy, PCB, Dash Cam, Android,
 *     BIS, Hinges, Channel/Drawer Slides, Aluminium, IP/WiFi/Security/Camera items)
 *   - Restricted Sales Head block items (Lighter Parts, Sex Toys)
 *   - Copy Shoes Sales Head alert
 *   - Active dynamic `SalesHeadAlertRule` rules (both ITEM_CATEGORY and MARKA_RISK)
 */
export function classifySpecialLoadingGoods(
  input: {
    mainMarka?: string;
    subMarka?: string;
    party?: string;
    commodity?: string;
    english?: string;
    chinese?: string;
    remarks?: string;
    notes?: string;
    bisRequired?: boolean;
  },
  rules: ISalesHeadAlertRule[] = [],
  copyPriors?: CopyMlPriors | null
): SpecialGoodsClassification {
  const markaFull = `${input.mainMarka || ''} ${input.subMarka || ''}`.trim();
  const markaLower = markaFull.toLowerCase();
  const textLower = `${input.english || ''} ${input.commodity || ''} ${input.chinese || ''} ${input.remarks || ''} ${input.notes || ''}`.toLowerCase();

  const copyMl = evaluateCopyItemMl(input, copyPriors);
  const matchedGroups = new Set<string>();
  const matchedRules: SpecialGoodsClassification['matched_rules'] = [];

  let isRestrictedBlock = false;
  let isCopyShoesAlert = false;
  let isLastPriority = false;
  const isBisBack = Boolean(input.bisRequired) || /\bbis\b/i.test(textLower);

  // Hard-coded built-in category checks matching the user's exact list
  if (/\b(lighter|lighter\s*parts?|gas\s*lighter|flint|igniter)\b|打火机/i.test(textLower)) {
    matchedGroups.add('Lighter Parts (RESTRICTED)');
    isRestrictedBlock = true;
    isLastPriority = true;
  }
  if (/\b(sex\s*toys?|sex\s*toyes|adult\s*toys?|vibrator|dildo|erotic)\b|情趣|成人用品/i.test(textLower)) {
    matchedGroups.add('Sex Toys (RESTRICTED)');
    isRestrictedBlock = true;
    isLastPriority = true;
  }
  if (
    (/\b(shoe|shoes|sneaker|sneakers|footwear)\b|鞋/i.test(textLower) &&
      (copyMl.copy_verdict !== 'CLEAN' || /\b(copy|replica|brand)\b/i.test(textLower))) ||
    /\bcopy\s*shoes?\b/i.test(textLower)
  ) {
    matchedGroups.add('Copy Shoes (Sales Head Alert)');
    isCopyShoesAlert = true;
    isLastPriority = true;
  }
  if (copyMl.copy_verdict === 'CONFIRMED_COPY') {
    matchedGroups.add(copyMl.has_cp_marka ? 'Copy Item (/CP Marka)' : 'Copy Item');
    isLastPriority = true;
  }
  if (/\b(cosmetic|cosmatic|makeup|skincare|lipstick|perfume|serum|mascara|nail\s*polish|face\s*cream|shampoo|lotion)\b|化妆品/i.test(textLower)) {
    matchedGroups.add('Cosmetic Items');
    isLastPriority = true;
  }
  if (/\b(pcb|pcba|circuit\s*board|motherboard|mainboard|control\s*board)\b|线路板|主板/i.test(textLower)) {
    matchedGroups.add('PCB');
    isLastPriority = true;
  }
  if (/\b(dash\s*cam|dashcam|dash\s*camp|car\s*dvr|driving\s*recorder)\b|行车记录仪/i.test(textLower)) {
    matchedGroups.add('Dash Cam');
    isLastPriority = true;
  }
  if (/\b(android|anroid)\b|安卓/i.test(textLower)) {
    matchedGroups.add('Android');
    isLastPriority = true;
  }
  if (/\b(hinge|hinges)\b|铰链/i.test(textLower)) {
    matchedGroups.add('Hinges');
    isLastPriority = true;
  }
  if (/\b(drawer\s*slide|drawer\s*channel|telescopic\s*channel|chanla|drwagsl|ball\s*bearing\s*slide|cabinet\s*slide|chaining|chains?)\b|滑轨|导轨|链条/i.test(textLower)) {
    matchedGroups.add('Channel / Drawer Slides / Chaining');
    isLastPriority = true;
  }
  if (/\b(aluminium|aluminum|alluminim|aluminim)\b|铝型材|铝制品/i.test(textLower)) {
    matchedGroups.add('Aluminium Items');
    isLastPriority = true;
  }
  if (/\b(ip\s*camera|ip\s*carmra|wifi\s*camera|wifi\s*camra|security\s*camera|scurity\s*camran|cctv|spy\s*camera|ptz\s*camera|camera|camra)\b|摄像头|监控/i.test(textLower)) {
    matchedGroups.add('IP / WiFi / Security Camera');
    isLastPriority = true;
  }
  if (isBisBack) {
    matchedGroups.add('BIS (Hold Back)');
    isLastPriority = true;
  }

  // Evaluate dynamic Sales Head Alert Rules (both ITEM_CATEGORY and MARKA_RISK) with >=80% Fuzzy ML Similarity
  for (const rule of rules) {
    if (!rule || rule.active === false) continue;
    const kws = Array.isArray(rule.keywords) ? rule.keywords.filter(Boolean) : [];
    let hitKw = '';
    let bestSim = 0;
    if (rule.ruleType === 'MARKA_RISK') {
      for (const kw of kws) {
        const cleanKw = kw.trim();
        if (!cleanKw) continue;
        if (cleanKw.toUpperCase() === '/CP' || cleanKw.toUpperCase() === 'CP') {
          if (copyMl.has_cp_marka) {
            hitKw = cleanKw;
            bestSim = 100;
            break;
          }
        } else {
          const sim = computeFuzzySimilarityPct(cleanKw, markaLower);
          if (sim >= 80 && sim > bestSim) {
            hitKw = cleanKw;
            bestSim = sim;
          }
        }
      }
    } else {
      for (const kw of kws) {
        const cleanKw = kw.trim();
        if (!cleanKw) continue;
        const sim = computeFuzzySimilarityPct(cleanKw, textLower);
        if (sim >= 80 && sim > bestSim) {
          hitKw = cleanKw;
          bestSim = sim;
        }
      }
    }

    if (hitKw && bestSim >= 80) {
      matchedRules.push({
        rule_id: String((rule as any)._id || rule.ruleKey || rule.name),
        rule_name: rule.name,
        rule_type: rule.ruleType,
        severity: rule.severity,
        block_auto_loading: Boolean(rule.blockAutoLoading),
        matched_keyword: hitKw,
        similarity_pct: bestSim,
      });
      matchedGroups.add(bestSim < 100 ? `${rule.name} (${bestSim}% ML match)` : rule.name);
      if (rule.blockAutoLoading) isRestrictedBlock = true;
      if (rule.lastPriorityLoading !== false) isLastPriority = true;
    }
  }

  return {
    is_last_priority: isLastPriority,
    is_restricted_block: isRestrictedBlock,
    is_copy_shoes_alert: isCopyShoesAlert,
    is_bis_back_priority: isBisBack,
    matched_groups: Array.from(matchedGroups),
    copy_ml: copyMl,
    matched_rules: matchedRules,
  };
}
