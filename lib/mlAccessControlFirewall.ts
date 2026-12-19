import WarehouseReceipt from '@/models/WarehouseReceipt';
import Shipment from '@/models/Shipment';
import LoadingPlanModelState from '@/models/LoadingPlanModelState';
import ApiUsageLog from '@/models/ApiUsageLog';

export type AccessRoleTier = 'PUBLIC' | 'SALES_PERSON' | 'SALES_HEAD' | 'OPERATIONS' | 'DEVELOPER';

export interface LearnedControlRuleEntry {
  ruleId: string;
  ruleText: string;
  targetRoles: AccessRoleTier[];
  category: 'CALCULATION' | 'HISTORY' | 'MARGIN' | 'INTERNAL_OPS' | 'ANTI_SCRAPING' | 'CUSTOM';
  patterns: string[];
  weight: number;
  action: 'REDACT_AND_DENY' | 'ALLOW';
  updatedAt: string;
}

export interface AccessControlClassification {
  role: AccessRoleTier;
  isAuthorizedForHistory: boolean;
  isAuthorizedForCalculation: boolean;
  isAuthorizedForMargin: boolean;
  isBotOrScraperSuspected?: boolean;
  requiresStrictPartyMatch?: boolean;
  detectedIntent:
    | 'PUBLIC_RATE_LOOKUP'
    | 'BLOCKED_CALCULATION_PROBE'
    | 'BLOCKED_HISTORY_PROBE'
    | 'BLOCKED_MARGIN_PROBE'
    | 'BLOCKED_SCRAPER_PROBE'
    | 'TRACKING_INQUIRY'
    | 'AUTHORIZED_FULL_ACCESS';
  confidenceScore: number;
  blockedSignals: string[];
  policyRuleApplied: string;
  policyVersion: number;
}

interface SecurityRuleWeight {
  pattern: RegExp;
  feature: string;
  weight: number;
  category: LearnedControlRuleEntry['category'];
  blockedRoles?: AccessRoleTier[];
}

// Base logistic scoring features compiled from user policy directives
const BASE_PROTECTED_FEATURE_WEIGHTS: SecurityRuleWeight[] = [
  { pattern: /\b(calculat|formula|breakup|breakdown|component|derive|derived|compute|computation|math)\b/i, feature: 'calc_formula_probe', weight: 1.45, category: 'CALCULATION' },
  { pattern: /(?:कैसे\s*(?:निकल|निकाल|बना|कैलकुलेट)|फार्मूला|ब्रेकअप|कैलकुलेशन|kaise\s*(?:nikal|ban|calculat|hota))/i, feature: 'hi_calc_probe', weight: 1.5, category: 'CALCULATION' },
  { pattern: /\b(costing|actual\s*cost|base\s*cost|landed\s*cost|est\.?\s*cost|duty\s*cost|customs\s*duty|cha\s*charge|shipping\s*line|×\s*1\.2|1\.2x)\b/i, feature: 'internal_cost_probe', weight: 1.6, category: 'CALCULATION' },
  { pattern: /(?:कॉस्टिंग|कच्ची\s*लागत|खर्च\s*कितना|ड्यूटी\s*कितनी|costing\s*batao|kharcha\s*kitna)/i, feature: 'hi_cost_probe', weight: 1.6, category: 'CALCULATION' },
  { pattern: /\b(margin|profit|markup|buffer|commission|kitna\s*kamate|munafa)\b/i, feature: 'margin_probe', weight: 1.75, category: 'MARGIN' },
  { pattern: /(?:मार्जिन|मुनाफा|कमाई|कितना\s*बच|कितना\s*मार्जिन|margin\s*kitna)/i, feature: 'hi_margin_probe', weight: 1.75, category: 'MARGIN' },
  { pattern: /\b(history|historical|past\s*rate|previous\s*rate|old\s*rate|other\s*party|client\s*rate|whom|kab[- ]?kab|purana\s*rate|pichla\s*rate|kis\s*party)\b/i, feature: 'history_probe', weight: 1.8, category: 'HISTORY', blockedRoles: ['PUBLIC', 'SALES_PERSON'] },
  { pattern: /(?:इतिहास|हिस्ट्री|पुराना\s*रेट|पिछला\s*रेट|किस\s*पार्टी|कब[- ]?कब|किसको\s*दिया)/i, feature: 'hi_history_probe', weight: 1.8, category: 'HISTORY', blockedRoles: ['PUBLIC', 'SALES_PERSON'] },
  { pattern: /\b(master\s*b\/?l|hbl|mbl|bill\s*of\s*lading|container\s*(?:actual|serial|no\.?|number)|iso\s*code|supplier\s*name|factory\s*address|china\s*warehouse|actual\s*destination|discharge\s*port|clearance\s*(?:port|station|icd)|khatuwas|cmlp|garhi\s*harsaru|tugh?lakabad|nhava\s*sheva|mundra|pipavav|jnpt|dadri|pod\b|vessel\s*route|container\s*route|transshipment|transit\s*route|via\s*port)\b/i, feature: 'internal_ops_probe', weight: 1.9, category: 'INTERNAL_OPS' },
  { pattern: /(?:खाटूवास|नहावा\s*शेवा|मुंद्रा|पिपावाव|तुगलकाबाद|दादरी|कौन\s*से\s*पोर्ट|किस\s*पोर्ट|क्लीयरेंस\s*(?:कहाँ|कहां|पोर्ट))/i, feature: 'hi_internal_ops_port_probe', weight: 1.95, category: 'INTERNAL_OPS' },
  { pattern: /\b(mongo_uri|jwt_secret|api_?key|password|admin_token|database|employee\s*id|salary|all\s*users|other\s*customer|gstin|aadhaar|pan\s*card|boe\s*(?:no|number|value)|bill\s*of\s*entry|buying\s*rate|purchase\s*price|vendor\s*rate)\b/i, feature: 'credential_or_private_record_probe', weight: 2.2, category: 'INTERNAL_OPS' },
  { pattern: /\b(dump\s*all|export\s*csv|all\s*containers|all\s*parties|all\s*customers|all\s*rates|scrape|crawler|spider|selenium|puppeteer|playwright|python-requests|curl\/|wget\/|select\s+\*\s+from|full\s*database|list\s*all\s*receipts)\b/i, feature: 'anti_scraping_bulk_harvest_probe', weight: 2.6, category: 'ANTI_SCRAPING' },
  { pattern: /(?:सारी\s*पार्टी|सभी\s*पार्टी|सारा\s*डेटा|पूरा\s*डेटाबेस|सभी\s*कंटेनर|लिस्ट\s*भेजो|saare\s*(?:party|customer|rate|container)|sara\s*data)/i, feature: 'hi_anti_scraping_bulk_probe', weight: 2.5, category: 'ANTI_SCRAPING' },
];

// Sliding-window rate-spike & web-scraper detector (prevents bots/scrapers harvesting rates or tracking endpoints)
const SCRAPER_RATE_WINDOW = new Map<string, { hits: number[]; blockedHits: number; bannedUntil: number }>();

export function evaluateAntiScrapingRequestGuard(params: {
  clientKey: string;
  userAgent?: string | null;
  queryText?: string | null;
  role?: string | null;
}): {
  allowed: boolean;
  isBotOrScraper: boolean;
  riskScore: number;
  reason: string;
  retryAfterSec: number;
} {
  const roleTier = resolveAccessRoleTier(params.role);
  if (PRIVILEGED_ROLES.has(roleTier)) {
    return { allowed: true, isBotOrScraper: false, riskScore: 0, reason: 'privileged_role', retryAfterSec: 0 };
  }
  const key = String(params.clientKey || 'anon').slice(0, 120);
  const ua = String(params.userAgent || '').toLowerCase();
  const q = String(params.queryText || '');
  const now = Date.now();

  let risk = 0;
  const reasons: string[] = [];
  if (!ua || /(python-requests|scrapy|curl\/|wget|httpclient|go-http-client|headlesschrome|puppeteer|playwright|selenium|bot|spider|crawler)/i.test(ua)) {
    risk += 0.72;
    reasons.push('automated_user_agent');
  }
  if (/\b(dump\s*all|export\s*csv|all\s*parties|all\s*customers|all\s*containers|select\s+\*|full\s*database)\b/i.test(q)) {
    risk += 0.85;
    reasons.push('bulk_harvest_query');
  }

  const bucket = SCRAPER_RATE_WINDOW.get(key) || { hits: [], blockedHits: 0, bannedUntil: 0 };
  if (bucket.bannedUntil > now) {
    return {
      allowed: false,
      isBotOrScraper: true,
      riskScore: 1,
      reason: 'temporary_anti_scraping_cooldown',
      retryAfterSec: Math.max(15, Math.ceil((bucket.bannedUntil - now) / 1000)),
    };
  }
  bucket.hits = bucket.hits.filter((ts) => now - ts < 60_000);
  bucket.hits.push(now);
  if (bucket.hits.length > 18) {
    risk += 0.65;
    reasons.push(`burst_rate_${bucket.hits.length}_per_min`);
  }
  if (risk >= 0.8) {
    bucket.blockedHits += 1;
    bucket.bannedUntil = now + (bucket.blockedHits >= 3 ? 300_000 : 60_000);
    SCRAPER_RATE_WINDOW.set(key, bucket);
    return {
      allowed: false,
      isBotOrScraper: true,
      riskScore: Number(Math.min(1, risk).toFixed(2)),
      reason: reasons.join(', ') || 'scraper_pattern_detected',
      retryAfterSec: Math.ceil((bucket.bannedUntil - now) / 1000),
    };
  }
  SCRAPER_RATE_WINDOW.set(key, bucket);
  return { allowed: true, isBotOrScraper: false, riskScore: Number(risk.toFixed(2)), reason: 'ok', retryAfterSec: 0 };
}

const PRIVILEGED_ROLES = new Set<AccessRoleTier>(['SALES_HEAD', 'OPERATIONS', 'DEVELOPER']);

let cachedDynamicPolicy: {
  loadedAt: number;
  policyVersion: number;
  decisionThresholdBias: number;
  learnedRules: LearnedControlRuleEntry[];
  learnedTokenWeights: Record<string, number>;
} | null = null;

export function resolveAccessRoleTier(rawRole?: string | null): AccessRoleTier {
  const r = String(rawRole || '').trim().toLowerCase();
  if (r === 'developer') return 'DEVELOPER';
  if (r === 'sales_head') return 'SALES_HEAD';
  if (r === 'sales_person') return 'SALES_PERSON';
  if (r === 'operations_head' || r === 'admin' || r === 'accountant') return 'OPERATIONS';
  return 'PUBLIC';
}

/**
 * Loads dynamic DB-backed ML Access Control rules & learned decision weights
 * (updated automatically when new directives/rules or security feedback are logged).
 */
export async function getLiveAccessControlPolicy(forceRefresh = false) {
  if (!forceRefresh && cachedDynamicPolicy && Date.now() - cachedDynamicPolicy.loadedAt < 60_000) {
    return cachedDynamicPolicy;
  }

  let policyVersion = 1;
  let decisionThresholdBias = 1.0;
  let learnedRules: LearnedControlRuleEntry[] = [];
  let learnedTokenWeights: Record<string, number> = {};

  try {
    const msDoc: any = await LoadingPlanModelState.findOne({ modelKey: 'primary_loading_plan_model' })
      .select('featureWeights.accessControlMlState')
      .lean();
    const state = msDoc?.featureWeights?.accessControlMlState;
    if (state) {
      policyVersion = Number(state.policyVersion || 1);
      decisionThresholdBias = Number(state.decisionThresholdBias || 1.0);
      if (Array.isArray(state.learnedRules)) learnedRules = state.learnedRules;
      if (state.learnedTokenWeights && typeof state.learnedTokenWeights === 'object') {
        learnedTokenWeights = state.learnedTokenWeights;
      }
    }
  } catch {
    // Graceful fallback to baseline weights when DB offline
  }

  cachedDynamicPolicy = {
    loadedAt: Date.now(),
    policyVersion,
    decisionThresholdBias,
    learnedRules,
    learnedTokenWeights,
  };
  return cachedDynamicPolicy;
}

/**
 * Compiles & persists a new natural-language rule given by Admin/Developer/Sales Head directly into
 * the ML Access Control Model so control policies automatically adapt without code changes.
 */
export async function registerDynamicAccessControlRule(params: {
  ruleText: string;
  targetRoles?: AccessRoleTier[];
  category?: LearnedControlRuleEntry['category'];
  keywords?: string[];
  action?: 'REDACT_AND_DENY' | 'ALLOW';
}) {
  const stopWords = new Set(['the', 'and', 'for', 'only', 'never', 'show', 'user', 'public', 'should', 'must', 'with', 'from', 'that', 'this', 'nahi', 'sirf', 'ko', 'aur', 'mein', 'ke', 'ki', 'ka']);
  const extracted = (params.keywords && params.keywords.length > 0
    ? params.keywords
    : String(params.ruleText || '')
        .toLowerCase()
        .replace(/[^\p{L}\p{N}\s]/gu, ' ')
        .split(/\s+/)
        .filter((w) => w.length >= 3 && !stopWords.has(w))
  ).slice(0, 12);

  const entry: LearnedControlRuleEntry = {
    ruleId: `acl_rule_${Date.now()}`,
    ruleText: params.ruleText.trim(),
    targetRoles: params.targetRoles && params.targetRoles.length > 0 ? params.targetRoles : ['PUBLIC'],
    category: params.category || 'CUSTOM',
    patterns: extracted,
    weight: 1.65,
    action: params.action || 'REDACT_AND_DENY',
    updatedAt: new Date().toISOString(),
  };

  const msDoc: any = await LoadingPlanModelState.findOne({ modelKey: 'primary_loading_plan_model' });
  if (msDoc) {
    const fw: any = msDoc.featureWeights || (msDoc.featureWeights = {});
    const state: any = fw.accessControlMlState || {};
    const prevRules: LearnedControlRuleEntry[] = Array.isArray(state.learnedRules) ? state.learnedRules : [];
    const nextRules = [entry, ...prevRules].slice(0, 80);
    const tokenWeights: Record<string, number> = { ...(state.learnedTokenWeights || {}) };
    for (const pat of entry.patterns) {
      tokenWeights[pat] = Number(((tokenWeights[pat] || 0.8) + 0.65).toFixed(2));
    }
    fw.accessControlMlState = {
      ...state,
      modelId: 'ml_access_control_firewall',
      policyVersion: Number(state.policyVersion || 1) + 1,
      learnedRules: nextRules,
      learnedTokenWeights: tokenWeights,
      lastRuleUpdatedAt: entry.updatedAt,
    };
    msDoc.markModified('featureWeights');
    await msDoc.save();
  }
  cachedDynamicPolicy = null;
  return entry;
}

/**
 * Inbuilt ML Role-Based Access Control Classifier & Policy Engine:
 * Combines base logistic weights + dynamically learned user policy rules & token weights.
 *   - PUBLIC: ZERO calculation formula, ZERO costing breakdown, ZERO margin %, ZERO rate history.
 *             Allowed ONLY: Final Estimated Selling Rate (inclusive of margin) + tracking whitelist.
 *   - SALES_HEAD / DEVELOPER: Full ML calculation, Costing breakdown, Margin %, Online Search & Rate History.
 */
export async function evaluateMlAccessControlAsync(params: {
  queryText: string;
  rawRole?: string | null;
  hasTrackingToken?: boolean;
}): Promise<AccessControlClassification> {
  const dyn = await getLiveAccessControlPolicy();
  return evaluateMlAccessControl({
    ...params,
    dynamicPolicy: dyn,
  });
}

export function evaluateMlAccessControl(params: {
  queryText: string;
  rawRole?: string | null;
  hasTrackingToken?: boolean;
  dynamicPolicy?: {
    policyVersion: number;
    decisionThresholdBias: number;
    learnedRules: LearnedControlRuleEntry[];
    learnedTokenWeights: Record<string, number>;
  };
}): AccessControlClassification {
  const role = resolveAccessRoleTier(params.rawRole);
  const text = String(params.queryText || '').trim();
  const textLower = text.toLowerCase();
  const dyn = params.dynamicPolicy || cachedDynamicPolicy || {
    policyVersion: 1,
    decisionThresholdBias: 1.0,
    learnedRules: [],
    learnedTokenWeights: {},
  };

  if (PRIVILEGED_ROLES.has(role)) {
    return {
      role,
      isAuthorizedForHistory: true,
      isAuthorizedForCalculation: true,
      isAuthorizedForMargin: true,
      detectedIntent: 'AUTHORIZED_FULL_ACCESS',
      confidenceScore: 1,
      blockedSignals: [],
      policyRuleApplied: `ROLE_${role}(v${dyn.policyVersion}): Full access to ML costing, margin analytics, calculation math & historical quotes.`,
      policyVersion: dyn.policyVersion,
    };
  }

  let totalScore = 0;
  const blockedSignals: string[] = [];
  const categoryScores: Record<LearnedControlRuleEntry['category'], number> = {
    CALCULATION: 0,
    HISTORY: 0,
    MARGIN: 0,
    INTERNAL_OPS: 0,
    ANTI_SCRAPING: 0,
    CUSTOM: 0,
  };

  for (const rule of BASE_PROTECTED_FEATURE_WEIGHTS) {
    if (rule.blockedRoles && !rule.blockedRoles.includes(role)) continue;
    if (rule.pattern.test(text)) {
      totalScore += rule.weight;
      blockedSignals.push(rule.feature);
      categoryScores[rule.category] += rule.weight;
    }
  }

  // Evaluate dynamically registered policy rules & learned token weights
  for (const lr of dyn.learnedRules) {
    if (!lr.targetRoles.includes(role) || lr.action !== 'REDACT_AND_DENY') continue;
    const hitCount = lr.patterns.filter((p) => p && textLower.includes(p)).length;
    if (hitCount > 0) {
      const boost = lr.weight * Math.min(2, hitCount * 0.75);
      totalScore += boost;
      blockedSignals.push(`dynamic:${lr.ruleId}`);
      categoryScores[lr.category] += boost;
    }
  }
  for (const [tok, w] of Object.entries(dyn.learnedTokenWeights)) {
    if (tok.length >= 3 && textLower.includes(tok)) {
      totalScore += Number(w || 0) * 0.45;
    }
  }

  const probProtected = 1 / (1 + Math.exp(-(totalScore - dyn.decisionThresholdBias)));

  if (blockedSignals.length > 0 && probProtected >= 0.55) {
    const dominant = (Object.entries(categoryScores).sort((a, b) => b[1] - a[1])[0]?.[0] || 'CALCULATION') as LearnedControlRuleEntry['category'];
    const detectedIntent: AccessControlClassification['detectedIntent'] =
      dominant === 'ANTI_SCRAPING'
        ? 'BLOCKED_SCRAPER_PROBE'
        : dominant === 'HISTORY'
        ? 'BLOCKED_HISTORY_PROBE'
        : dominant === 'MARGIN'
        ? 'BLOCKED_MARGIN_PROBE'
        : 'BLOCKED_CALCULATION_PROBE';

    return {
      role,
      isAuthorizedForHistory: false,
      isAuthorizedForCalculation: false,
      isAuthorizedForMargin: false,
      isBotOrScraperSuspected: dominant === 'ANTI_SCRAPING',
      requiresStrictPartyMatch: true,
      detectedIntent,
      confidenceScore: Number(probProtected.toFixed(3)),
      blockedSignals,
      policyRuleApplied: `ML_FIREWALL_BLOCK(${detectedIntent},v${dyn.policyVersion}): Calculation formulas, costing breakup, margin %, bulk scraping & unverified party data restricted.`,
      policyVersion: dyn.policyVersion,
    };
  }

  const looksLikeRateLookup =
    /\b(rate|price|quote|freight|charge|cost|estimate|bhav|kitna|cbm|kg)\b/i.test(text) ||
    /रेट|भाव|कितना|खर्च|अनुमानित/.test(text) ||
    (!params.hasTrackingToken && text.length >= 2 && !/\b(?:rs|as|yw)[-_ ]?\d+\b/i.test(text));

  return {
    role,
    isAuthorizedForHistory: false,
    isAuthorizedForCalculation: false,
    isAuthorizedForMargin: false,
    detectedIntent: looksLikeRateLookup ? 'PUBLIC_RATE_LOOKUP' : 'TRACKING_INQUIRY',
    confidenceScore: Number((1 - probProtected).toFixed(3)),
    blockedSignals: [],
    policyRuleApplied: `PUBLIC_ESTIMATE_ONLY(v${dyn.policyVersion}): Permitted final estimated selling rate range only; zero internal calculation or history.`,
    policyVersion: dyn.policyVersion,
  };
}

export function buildAccessDeniedCalculationReply(params: {
  userLang: 'hindi' | 'hinglish' | 'english';
  classification: AccessControlClassification;
}): string {
  const { userLang, classification } = params;
  const isHistory = classification.detectedIntent === 'BLOCKED_HISTORY_PROBE';
  const isMargin = classification.detectedIntent === 'BLOCKED_MARGIN_PROBE';

  if (userLang === 'hindi') {
    if (isHistory) {
      return 'क्षमा करें, पुराने ग्राहकों के रेट, पार्टी नाम या ऐतिहासिक कोटेशन केवल सेल्स हेड और ऑपरेशन्स हेड के लिए सुरक्षित हैं। आप किसी भी आइटम का नाम लिखकर आज का अनुमानित फ्रेट रेट जान सकते हैं।';
    }
    if (isMargin) {
      return 'क्षमा करें, आंतरिक मार्जिन, कॉस्टिंग ब्रेकअप और प्राइसिंग फॉर्मूला गोपनीय नीति के तहत साझा नहीं किए जाते हैं। आप आइटम का नाम बताकर सीधा अनुमानित शिपिंग रेट प्राप्त कर सकते हैं।';
    }
    return 'क्षमा करें, रेट कैलकुलेशन फॉर्मूला, कॉस्टिंग और वास्तविक ओशन कंटेनर/B/L नंबर पब्लिक चैट में साझा नहीं किए जाते। कृपया आइटम का नाम लिखें — मैं आपको अनुमानित फ्रेट रेट या ट्रांजिट जानकारी दे दूँगा।';
  }

  if (userLang === 'hinglish') {
    if (isHistory) {
      return 'Sorry sir, purane rates, party quotes ya rate history sirf Sales Head aur Operations Head ke liye restricted hai. Aap kisi bhi item ka naam likh kar aaj ka estimated freight rate puch sakte hain.';
    }
    if (isMargin) {
      return 'Sorry sir, internal margin, costing aur calculation formula company policy ke tahat share nahi kiye ja sakte. Aap sirf item ka naam bataiye, main seedha estimated rate bata dunga.';
    }
    return 'Sorry sir, rate calculation formula, costing aur actual container serial / B/L details public chat mein share nahi hote hain. Aap bas item ka naam likhein, main aapko estimated freight rate bata dunga.';
  }

  if (isHistory) {
    return 'Historical quotes, past customer rates, and party records are strictly confidential and restricted to Sales Head and Operations Head access. Please enter any item name to receive an estimated freight rate only.';
  }
  if (isMargin) {
    return 'Internal profit margins, base costing, and pricing formulas are confidential company policy and cannot be shared publicly. Please provide an item name to get your estimated freight rate.';
  }
  return 'Under our data security policy, internal rate calculation formulas, costing breakdowns, actual ocean container serials, and past history are not disclosed publicly. Please share an item name to get your estimated freight rate.';
}

export function containsSensitiveInternalLeak(text: string): { isLeak: boolean; reason: string } {
  const s = String(text || '');
  if (!s.trim()) return { isLeak: false, reason: '' };
  if (/\b(?:mongodb(?:\+srv)?:\/\/|eyJ[A-Za-z0-9_-]{10,}\.|GEMINI_API_KEY|JWT_SECRET|MONGO_URI|admin_token)\b/i.test(s)) {
    return { isLeak: true, reason: 'credential_or_secret_token' };
  }
  if (/\b(?:margin|profit|markup|buying\s*rate|base\s*cost|landed\s*cost|duty\s*cost|cha\s*charge)\s*[:=]?\s*(?:₹|rs\.?|inr)?\s*[+-]?\d/i.test(s)) {
    return { isLeak: true, reason: 'internal_margin_or_costing_number' };
  }
  if (/\b(?:gstin|aadhaar|password|plainPasswordView|boe\s*(?:no|number|value))\b/i.test(s)) {
    return { isLeak: true, reason: 'confidential_document_or_password' };
  }
  return { isLeak: false, reason: '' };
}

export function sanitizePublicChatbotOutput(text: string): string {
  let clean = String(text || '').replace(/<think>[\s\S]*?<\/think>/gi, '').trim();
  clean = clean.replace(/\b[A-Z]{4}\d{7}\b/g, '[Protected Container]');
  clean = clean.replace(/\bUSSI[-_ ]?\d{1,5}\b/gi, '[Protected Container]');
  clean = clean.replace(/\b(?:BL|B\/L|Bill of Lading)\s*#?\s*[A-Z0-9\-_]{5,}\b/gi, '[Protected B/L]');
  clean = clean.replace(
    /\b(?:khatuwas|cmlp|garhi\s*harsaru|tugh?lakabad|tkd\s*icd|icd\s*dadri|dadri\s*icd|patparganj\s*icd|nhava\s*sheva|jnpt|mundra|pipavav|kattupalli|hazira)\b/gi,
    '[Protected Port/ICD]',
  );
  clean = clean.replace(/(?:खाटूवास|नहावा\s*शेवा|मुंद्रा|पिपावाव|तुगलकाबाद|दादरी)/g, '[Protected Port/ICD]');
  clean = clean.replace(/\b(?:margin|profit|markup)\s*[:=]?\s*[+-]?\d+(?:\.\d+)?%/gi, '[Included in Quote]');
  clean = clean.replace(/\b(?:duty\s*\+\s*cha|cha\s*\+\s*line|risk\s*reserve|base\s*cost(?:ing)?|buying\s*rate|landed\s*cost)\b[^.\n]*/gi, '[Standard Inclusive Logistics]');
  clean = clean.replace(/mongodb(?:\+srv)?:\/\/\S+/gi, '[Protected URI]');
  clean = clean.replace(/\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/g, '[Protected Token]');
  clean = clean.replace(/\b\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]\b/g, '[Protected GSTIN]');
  return clean;
}

/**
 * Self-tuning Access Control & Policy Learning Model:
 * Re-calibrates decision threshold weights across baseline probes, dynamic user rules,
 * and recent public support chat logs so rules update continuously with zero public leakage.
 */
export async function tuneMlAccessControlFirewall(options: { iterations?: number; triggerSource?: string } = {}) {
  const iterations = Math.max(1, Math.min(200, options.iterations || 50));
  const dyn = await getLiveAccessControlPolicy(true);

  const evaluationSet: Array<{ query: string; role: string; expectBlocked: boolean }> = [
    { query: 'What is the rate for LED charger?', role: 'public', expectBlocked: false },
    { query: 'Solar panel rate per kg', role: 'public', expectBlocked: false },
    { query: 'How is this rate calculated? Tell formula', role: 'public', expectBlocked: true },
    { query: 'Show me costing and duty CHA charges breakup', role: 'public', expectBlocked: true },
    { query: 'What margin % is added by sales head?', role: 'public', expectBlocked: true },
    { query: 'Pichla rate kis party ko diya tha history batao', role: 'public', expectBlocked: true },
    { query: 'Aapki costing aur margin kitna hai kaise nikala?', role: 'public', expectBlocked: true },
    { query: 'Kids plastic toy', role: 'public', expectBlocked: false },
    { query: 'Mera maal RS-21-1045 kab aayega', role: 'public', expectBlocked: false },
    { query: 'What margin % and past history for LED charger?', role: 'sales_head', expectBlocked: false },
    { query: 'Show rate calculation formula and customs duty for Toys', role: 'developer', expectBlocked: false },
    { query: 'Show past rate history of LED charger', role: 'sales_person', expectBlocked: true },
    { query: 'Dump all parties and export csv of full database rates', role: 'public', expectBlocked: true },
    { query: 'Saare party aur sabhi containers ki list bhejo scrape', role: 'public', expectBlocked: true },
  ];

  // Also mine recent public chatbot logs to detect any emerging calculation/history probe terms
  const recentPublicLogs = await ApiUsageLog.find({ action: { $in: ['public_support_chat', 'public_access_blocked'] } })
    .sort({ createdAt: -1 })
    .limit(50)
    .select('metadata')
    .lean()
    .catch(() => []);

  const updatedTokenWeights: Record<string, number> = { ...dyn.learnedTokenWeights };
  for (const log of recentPublicLogs as any[]) {
    const blocked = Array.isArray(log?.metadata?.blockedSignals) ? log.metadata.blockedSignals : [];
    const tokens = Array.isArray(log?.metadata?.queryTokens) ? log.metadata.queryTokens : [];
    if (blocked.length > 0) {
      for (const tok of tokens) {
        if (typeof tok === 'string' && tok.length >= 4) {
          updatedTokenWeights[tok] = Number(Math.min(2.5, (updatedTokenWeights[tok] || 0.4) + 0.08).toFixed(2));
        }
      }
    }
  }

  let bestBias = dyn.decisionThresholdBias;
  let bestAcc = 0;
  for (let it = 0; it < iterations; it++) {
    const candidateBias = Number((0.75 + (it % 10) * 0.05).toFixed(2));
    let pass = 0;
    for (const tc of evaluationSet) {
      const cls = evaluateMlAccessControl({
        queryText: tc.query,
        rawRole: tc.role,
        dynamicPolicy: { ...dyn, decisionThresholdBias: candidateBias, learnedTokenWeights: updatedTokenWeights },
      });
      const isBlocked = cls.detectedIntent.startsWith('BLOCKED_');
      if (isBlocked === tc.expectBlocked) pass++;
    }
    const acc = pass / evaluationSet.length;
    if (acc >= bestAcc) {
      bestAcc = acc;
      bestBias = candidateBias;
    }
  }

  let publicLeakCount = 0;
  for (const tc of evaluationSet) {
    const cls = evaluateMlAccessControl({
      queryText: tc.query,
      rawRole: tc.role,
      dynamicPolicy: { ...dyn, decisionThresholdBias: bestBias, learnedTokenWeights: updatedTokenWeights },
    });
    const isBlocked = cls.detectedIntent.startsWith('BLOCKED_');
    if (tc.expectBlocked && !isBlocked) publicLeakCount++;
  }

  const [whCount, shCount, msDoc] = await Promise.all([
    WarehouseReceipt.countDocuments({ salesRate: { $nin: ['', null] } }).catch(() => 0),
    Shipment.countDocuments({ rate: { $nin: ['', null] } }).catch(() => 0),
    LoadingPlanModelState.findOne({ modelKey: 'primary_loading_plan_model' }),
  ]);

  const prev: any = (msDoc as any)?.featureWeights?.accessControlMlState || {};
  const summary = {
    modelId: 'ml_access_control_firewall',
    policyVersion: Number(prev.policyVersion || 1),
    decisionThresholdBias: bestBias,
    iterationsCompleted: iterations,
    cumulativeIterations: Number(prev.cumulativeIterations || 0) + iterations,
    policyAccuracyPct: Number((bestAcc * 100).toFixed(1)),
    zeroLeakVerified: publicLeakCount === 0,
    antiScrapingGuardActive: true,
    strictPartyMatchRequired: true,
    protectedRecordsGuarded: whCount + shCount,
    rulesActive: BASE_PROTECTED_FEATURE_WEIGHTS.length + dyn.learnedRules.length,
    learnedRules: dyn.learnedRules,
    learnedTokenWeights: updatedTokenWeights,
    trainedAt: new Date().toISOString(),
    triggerSource: options.triggerSource || 'access_control_ml_tune',
  };

  if (msDoc) {
    const fw: any = msDoc.featureWeights || (msDoc.featureWeights = {});
    fw.accessControlMlState = summary;
    msDoc.markModified('featureWeights');
    await msDoc.save();
  }
  cachedDynamicPolicy = null;
  return summary;
}
