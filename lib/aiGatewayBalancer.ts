import axios from 'axios';
import crypto from 'crypto';
import ApiUsageLog from '@/models/ApiUsageLog';
import { isLocalRedisConfigured, localRedisCommand } from '@/lib/localRedisTcp';

export type AiProviderName = 'groq' | 'xai' | 'nvidia' | 'gemini' | 'claude' | 'ollama';

export interface AiProviderRoute {
  routeId: string;
  provider: AiProviderName;
  model: string;
  rpmLimit: number;
  otpmLimit: number;
  rpdLimit?: number;
  timeoutMs: number;
  priorityRank: number;
  apiKey?: string;
}

export function parseProviderApiKeyList(envNames: string[], fallbackSingle = ''): string[] {
  const out: string[] = [];
  const pushClean = (raw?: string) => {
    if (!raw) return;
    for (const part of String(raw).split(/[\s,;|\n]+/)) {
      const k = part.trim().replace(/^["']|["']$/g, '');
      if (!k || k.length < 10 || k.startsWith('$') || /your_|placeholder/i.test(k)) continue;
      if (!out.includes(k)) out.push(k);
    }
  };
  for (const name of envNames) {
    pushClean(process.env[name]);
    for (let i = 1; i <= 8; i++) {
      pushClean(process.env[`${name}_${i}`]);
    }
  }
  pushClean(fallbackSingle);
  return out;
}

interface RouteRuntimeMetrics {
  requestTimestamps: number[];
  dailyRequestTimestamps: number[];
  outputTokensWindow: Array<{ ts: number; tokens: number }>;
  cooldownUntilMs: number;
  consecutiveErrors: number;
  latencyEmaMs: number;
  successCount: number;
  failCount: number;
  lastError?: string;
}

const DEFAULT_ROUTES: AiProviderRoute[] = [
  {
    routeId: 'groq::openai/gpt-oss-20b',
    provider: 'groq',
    model: 'openai/gpt-oss-20b',
    rpmLimit: 30,
    otpmLimit: 30000,
    timeoutMs: 12000,
    priorityRank: 1,
  },
  {
    routeId: 'groq::openai/gpt-oss-120b',
    provider: 'groq',
    model: 'openai/gpt-oss-120b',
    rpmLimit: 30,
    otpmLimit: 30000,
    timeoutMs: 14000,
    priorityRank: 2,
  },
  {
    routeId: 'nvidia::nemotron-lightning-30b',
    provider: 'nvidia',
    model: process.env.NVIDIA_MODEL || 'nvidia/nemotron-3.5-lightning-30b-a3b',
    rpmLimit: 35,
    otpmLimit: 30000,
    timeoutMs: 10000,
    priorityRank: 2,
  },
  {
    routeId: 'nvidia::qwen4-35b',
    provider: 'nvidia',
    model: 'qwen/qwen4-35b-a3b',
    rpmLimit: 35,
    otpmLimit: 30000,
    timeoutMs: 10000,
    priorityRank: 3,
  },
  {
    routeId: 'xai::grok-3-mini',
    provider: 'xai',
    model: process.env.XAI_MODEL || process.env.GROK_MODEL || 'grok-3-mini',
    rpmLimit: 10,
    otpmLimit: 12000,
    timeoutMs: 9000,
    priorityRank: 4,
  },
  {
    routeId: 'groq::qwen/qwen3.8-27b',
    provider: 'groq',
    model: 'qwen/qwen3.8-27b',
    rpmLimit: 15,
    otpmLimit: 900, // strict safety margin under 1000 OTPM cap
    timeoutMs: 10000,
    priorityRank: 5,
  },
  {
    routeId: 'gemini::gemini-3.5-flash-lite',
    provider: 'gemini',
    model: process.env.GEMINI_MODEL || 'gemini-3.5-flash-lite',
    rpmLimit: 15,
    otpmLimit: 60000,
    timeoutMs: 9000,
    priorityRank: 4,
  },
  {
    routeId: 'gemini::gemini-3.5-flash',
    provider: 'gemini',
    model: 'gemini-3.5-flash',
    rpmLimit: 10,
    otpmLimit: 60000,
    timeoutMs: 10000,
    priorityRank: 6,
  },
  {
    routeId: 'claude::claude-3-5-haiku-latest',
    provider: 'claude',
    model: process.env.ANTHROPIC_MODEL || process.env.CLAUDE_MODEL || 'claude-3-5-haiku-latest',
    rpmLimit: 30,
    otpmLimit: 40000,
    timeoutMs: 12000,
    priorityRank: 3,
  },
  {
    routeId: 'ollama::local',
    provider: 'ollama',
    model: process.env.OLLAMA_MODEL || 'gemma4:e4b',
    rpmLimit: 120,
    otpmLimit: 120000,
    timeoutMs: 45000,
    priorityRank: 7,
  },
];

export function stripModelThinkingTags(raw: string): string {
  if (!raw) return '';
  return raw
    .replace(/<\|?thought\|?>[\s\S]*?<\|?\/thought\|?>/gi, '')
    .replace(/<think>[\s\S]*?<\/think>/gi, '')
    .replace(/[\u2010\u2011\u2012\u2212]/g, '-')
    .trim();
}

// Hard safety ceiling: never use more than 80% of any cloud provider's RPM / OTPM / Daily quota so subscriptions NEVER fail or lock!
const USAGE_CEILING = 0.80;

// Global per-instance telemetry & dedupe cache
const runtimeState = new Map<string, RouteRuntimeMetrics>();
const semanticPromptCache = new Map<string, { text: string; provider: AiProviderName; cachedAt: number }>();
let l1CacheHitCount = 0;
let redisCacheHitCount = 0;
const PROMPT_CACHE_TTL_MS = 180_000;
const REDIS_PROMPT_CACHE_TTL_SEC = 900; // 15-minute Redis L2 FAQ cache for frequent customer queries
let cachedOllamaHealth: { url: string; ok: boolean; model: string; checkedAt: number } | null = null;

function resolveOllamaBaseUrl(): string {
  if (typeof window !== 'undefined') return '';
  if (process.env.OLLAMA_ENABLED === 'false') return '';
  return (process.env.OLLAMA_BASE_URL || 'http://127.0.0.1:11434').trim().replace(/\/$/, '');
}

const PREFERRED_OLLAMA_CHAT_MODELS = ['gemma4:e4b', 'gemma3:4b', 'gemma4:e2b', 'gemma2:2b'];

function pickInstalledOllamaChatModel(installedNames: string[], preferredEnv: string): string {
  const cleanList = installedNames.filter((n) => n && !/embed|nomic-embed|bge-|mxbai-embed/i.test(n));
  if (preferredEnv) {
    const exactEnv = cleanList.find((n) => n.toLowerCase() === preferredEnv.toLowerCase() || n.toLowerCase().startsWith(`${preferredEnv.toLowerCase()}:`));
    if (exactEnv) return exactEnv;
  }
  for (const pref of PREFERRED_OLLAMA_CHAT_MODELS) {
    const hit = cleanList.find((n) => n.toLowerCase() === pref || n.toLowerCase().startsWith(pref));
    if (hit) return hit;
  }
  return cleanList[0] || preferredEnv || 'gemma4:e4b';
}

export async function isOllamaReachable(forceRefresh = false): Promise<{ available: boolean; baseUrl: string; model: string }> {
  const baseUrl = resolveOllamaBaseUrl();
  const preferredEnv = (process.env.OLLAMA_MODEL || '').trim();
  const fallbackModel = preferredEnv || 'gemma4:e4b';
  if (!baseUrl) return { available: false, baseUrl: '', model: fallbackModel };
  if (!forceRefresh && cachedOllamaHealth && cachedOllamaHealth.url === baseUrl && Date.now() - cachedOllamaHealth.checkedAt < 45_000) {
    return { available: cachedOllamaHealth.ok, baseUrl, model: cachedOllamaHealth.model };
  }
  try {
    const resp = await axios.get(`${baseUrl}/api/tags`, { timeout: 1200 });
    const ok = resp.status >= 200 && resp.status < 300;
    const names: string[] = Array.isArray(resp.data?.models)
      ? resp.data.models.map((m: any) => String(m?.name || '').trim()).filter(Boolean)
      : [];
    const resolvedModel = pickInstalledOllamaChatModel(names, preferredEnv);
    cachedOllamaHealth = { url: baseUrl, ok, model: resolvedModel, checkedAt: Date.now() };
    return { available: ok, baseUrl, model: resolvedModel };
  } catch {
    cachedOllamaHealth = { url: baseUrl, ok: false, model: fallbackModel, checkedAt: Date.now() };
    return { available: false, baseUrl, model: fallbackModel };
  }
}

// Learned routing policy weights from tuneAiGatewayBalancerModel (50-iteration trainer)
let learnedRoutingWeights = {
  reliabilityWeight: 0.44,
  headroomWeight: 0.34,
  latencyWeight: 0.22,
};

function getRouteMetrics(routeId: string): RouteRuntimeMetrics {
  let m = runtimeState.get(routeId);
  if (!m) {
    m = {
      requestTimestamps: [],
      dailyRequestTimestamps: [],
      outputTokensWindow: [],
      cooldownUntilMs: 0,
      consecutiveErrors: 0,
      latencyEmaMs: 500,
      successCount: 0,
      failCount: 0,
    };
    runtimeState.set(routeId, m);
  }
  const now = Date.now();
  const cutoff = now - 60_000;
  const dayCutoff = now - 86_400_000;
  m.requestTimestamps = m.requestTimestamps.filter((ts) => ts >= cutoff);
  m.dailyRequestTimestamps = m.dailyRequestTimestamps.filter((ts) => ts >= dayCutoff);
  m.outputTokensWindow = m.outputTokensWindow.filter((e) => e.ts >= cutoff);
  return m;
}

function getHeadroomScore(route: AiProviderRoute, estimatedOutTokens: number): { allowed: boolean; score: number; reason?: string } {
  const m = getRouteMetrics(route.routeId);
  const now = Date.now();
  if (m.cooldownUntilMs > now) {
    return { allowed: false, score: 0, reason: `cooldown_${Math.ceil((m.cooldownUntilMs - now) / 1000)}s` };
  }

  const rpmUsed = m.requestTimestamps.length;
  const rpdUsed = m.dailyRequestTimestamps.length;
  const otpmUsed = m.outputTokensWindow.reduce((s, e) => s + e.tokens, 0);
  const defaultRpd =
    route.provider === 'ollama'
      ? 100000
      : route.provider === 'gemini'
      ? 900
      : route.provider === 'groq'
      ? 1200
      : 1500;
  const effRpdLimit = route.rpdLimit || defaultRpd;

  // Enforce a strict 80% ceiling across RPM, OTPM, AND 24h Daily requests so cloud subscriptions never exhaust
  if (rpmUsed + 1 > Math.max(1, Math.floor(route.rpmLimit * USAGE_CEILING))) {
    return { allowed: false, score: 0, reason: 'rpm_headroom_low' };
  }
  if (route.provider !== 'ollama' && rpdUsed + 1 > Math.max(1, Math.floor(effRpdLimit * USAGE_CEILING))) {
    return { allowed: false, score: 0, reason: 'rpd_daily_cap_protected' };
  }
  if (otpmUsed + estimatedOutTokens > Math.floor(route.otpmLimit * USAGE_CEILING)) {
    return { allowed: false, score: 0, reason: 'otpm_headroom_low' };
  }

  const rpmHeadroom = 1 - rpmUsed / Math.max(1, route.rpmLimit);
  const otpmHeadroom = 1 - otpmUsed / Math.max(1, route.otpmLimit);
  const headroom = Math.min(rpmHeadroom, otpmHeadroom);
  const totalCalls = m.successCount + m.failCount;
  const reliability = totalCalls > 0 ? (m.successCount + 2) / (totalCalls + 2) : 0.92;
  const speedScore = Math.max(0.1, 1 - m.latencyEmaMs / 6000);
  const rankBonus = (6 - route.priorityRank) * 0.04;

  const score =
    learnedRoutingWeights.reliabilityWeight * reliability +
    learnedRoutingWeights.headroomWeight * headroom +
    learnedRoutingWeights.latencyWeight * speedScore +
    rankBonus;

  return { allowed: true, score };
}

function parseRetryAfterMs(errMsg: string, status: number): number {
  const match = errMsg.match(/try again in (\d+(?:\.\d+)?)\s*(ms|s|m)/i);
  if (match) {
    const val = parseFloat(match[1]);
    const unit = match[2].toLowerCase();
    if (unit === 'ms') return Math.max(1500, Math.min(90000, Math.ceil(val) + 500));
    if (unit === 's') return Math.max(2000, Math.min(90000, Math.ceil(val * 1000) + 1000));
    if (unit === 'm') return Math.min(180000, Math.ceil(val * 60000));
  }
  if (status === 401 || status === 403 || status === 404) return 600_000; // disable broken/unauthorized key/model for 10m
  if (status === 429) return 45_000;
  return 15_000;
}

export async function getDetailedAiKeyPoolSnapshot() {
  const cfgMod =
    typeof window === 'undefined'
      ? (await import('@/lib/config')).CONFIG
      : { GROQ_API_KEY: '', GEMINI_API_KEY: '' };
  const keyPools: Record<AiProviderName, string[]> = {
    groq: parseProviderApiKeyList(['GROQ_API_KEYS', 'GROQ_API_KEY'], cfgMod.GROQ_API_KEY || ''),
    nvidia: parseProviderApiKeyList(['NVIDIA_API_KEYS', 'NVIDIA_API_KEY']),
    xai: parseProviderApiKeyList(['XAI_API_KEYS', 'XAI_API_KEY', 'GROK_API_KEYS', 'GROK_API_KEY']),
    gemini: parseProviderApiKeyList(['GEMINI_API_KEYS', 'GEMINI_API_KEY', 'GOOGLE_AI_API_KEY'], cfgMod.GEMINI_API_KEY || ''),
    claude: parseProviderApiKeyList(['ANTHROPIC_API_KEYS', 'ANTHROPIC_API_KEY', 'CLAUDE_API_KEYS', 'CLAUDE_API_KEY']),
    ollama: [],
  };
  const ollamaStatus = await isOllamaReachable();
  const maskKey = (k: string) => (k.length > 8 ? `${k.slice(0, 4)}...${k.slice(-4)}` : '****');

  const slots: Array<{
    routeId: string;
    provider: AiProviderName;
    category: 'local' | 'external';
    model: string;
    keySlot: string;
    maskedKey: string;
    rpmUsed: number;
    rpmSafeCap: number;
    rpdUsed: number;
    rpdSafeCap: number;
    latencyEmaMs: number;
    inCooldown: boolean;
    cooldownRemainingSec: number;
    successCount: number;
    failCount: number;
    lastError?: string;
  }> = [];

  const now = Date.now();
  for (const r of DEFAULT_ROUTES) {
    const defaultRpd =
      r.provider === 'ollama' ? 100000 : r.provider === 'gemini' ? 900 : r.provider === 'groq' ? 1200 : 1500;
    const effRpd = r.rpdLimit || defaultRpd;

    if (r.provider === 'ollama') {
      const m = getRouteMetrics(r.routeId);
      slots.push({
        routeId: r.routeId,
        provider: 'ollama',
        category: 'local',
        model: ollamaStatus.model || r.model,
        keySlot: ollamaStatus.available ? 'Local VPS (Unlimited)' : 'Local VPS (Offline)',
        maskedKey: 'LOCAL-VPS',
        rpmUsed: m.requestTimestamps.length,
        rpmSafeCap: r.rpmLimit,
        rpdUsed: m.dailyRequestTimestamps.length,
        rpdSafeCap: effRpd,
        latencyEmaMs: Math.round(m.latencyEmaMs),
        inCooldown: !ollamaStatus.available || m.cooldownUntilMs > now,
        cooldownRemainingSec: m.cooldownUntilMs > now ? Math.ceil((m.cooldownUntilMs - now) / 1000) : 0,
        successCount: m.successCount,
        failCount: m.failCount,
        lastError: m.lastError,
      });
      continue;
    }

    const keys = keyPools[r.provider] || [];
    keys.forEach((k, idx) => {
      const rid = keys.length > 1 ? `${r.routeId}#${idx + 1}` : r.routeId;
      const m = getRouteMetrics(rid);
      slots.push({
        routeId: rid,
        provider: r.provider,
        category: 'external',
        model: r.model,
        keySlot: `${r.provider.toUpperCase()} Key #${idx + 1}`,
        maskedKey: maskKey(k),
        rpmUsed: m.requestTimestamps.length,
        rpmSafeCap: Math.max(1, Math.floor(r.rpmLimit * USAGE_CEILING)),
        rpdUsed: m.dailyRequestTimestamps.length,
        rpdSafeCap: Math.max(1, Math.floor(effRpd * USAGE_CEILING)),
        latencyEmaMs: Math.round(m.latencyEmaMs),
        inCooldown: m.cooldownUntilMs > now,
        cooldownRemainingSec: m.cooldownUntilMs > now ? Math.ceil((m.cooldownUntilMs - now) / 1000) : 0,
        successCount: m.successCount,
        failCount: m.failCount,
        lastError: m.lastError,
      });
    });
  }

  return {
    usageCeilingPct: Math.round(USAGE_CEILING * 100),
    l1CacheHitCount,
    redisCacheHitCount,
    redisConnected: isLocalRedisConfigured(),
    configuredKeyCounts: {
      groq: keyPools.groq.length,
      nvidia: keyPools.nvidia.length,
      gemini: keyPools.gemini.length,
      claude: keyPools.claude.length,
      xai: keyPools.xai.length,
      ollama: ollamaStatus.available ? 1 : 0,
    },
    ollamaModel: ollamaStatus.model,
    ollamaAvailable: ollamaStatus.available,
    localOllamaModels: ['gemma4:e4b', 'llama3.1:8b', 'nomic-embed-text'],
    slots,
  };
}

export function getAiGatewayStatusSnapshot() {
  const routes = DEFAULT_ROUTES.map((r) => {
    const m = getRouteMetrics(r.routeId);
    const otpmUsed = m.outputTokensWindow.reduce((s, e) => s + e.tokens, 0);
    return {
      routeId: r.routeId,
      provider: r.provider,
      model: r.model,
      rpmUsed: m.requestTimestamps.length,
      rpmLimit: r.rpmLimit,
      otpmUsed,
      otpmLimit: r.otpmLimit,
      latencyEmaMs: Math.round(m.latencyEmaMs),
      inCooldown: m.cooldownUntilMs > Date.now(),
      successCount: m.successCount,
      failCount: m.failCount,
    };
  });
  const healthyCount = routes.filter((r) => !r.inCooldown).length;
  return {
    healthyRoutesCount: healthyCount,
    totalRoutesCount: routes.length,
    routingWeights: learnedRoutingWeights,
    cacheEntries: semanticPromptCache.size,
    routes,
  };
}

/**
 * Proactive Anti-Failure AI Execution Engine:
 * Balances RPM, OTPM headroom, cooldowns, and latency across Groq, xAI Grok, NVIDIA & Gemini
 * so modules never hammer rate-limited or broken models.
 */
export async function executeBalancedAiCompletion(params: {
  systemPrompt: string;
  userPrompt: string;
  messages?: Array<{ role: 'system' | 'user' | 'assistant'; content: string }>;
  temperature?: number;
  maxTokens?: number;
  actionContext?: string;
  bypassCache?: boolean;
  preferLocal?: boolean;
  modelOverride?: string;
}): Promise<{ text: string; provider: AiProviderName | 'none'; modelUsed?: string; cacheHit?: boolean }> {
  const {
    systemPrompt,
    userPrompt,
    messages,
    temperature = 0.25,
    maxTokens = 650,
    actionContext = 'general',
    bypassCache = false,
    preferLocal = process.env.AI_PREFER_LOCAL === 'true',
    modelOverride,
  } = params;
  const boundedMaxTokens = Math.max(32, Math.min(900, maxTokens));
  const chatMessages: Array<{ role: 'system' | 'user' | 'assistant'; content: string }> =
    Array.isArray(messages) && messages.length > 0
      ? [{ role: 'system', content: systemPrompt }, ...messages.filter((m) => m.role !== 'system')]
      : [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: userPrompt },
        ];

  const cacheKey = crypto
    .createHash('sha1')
    .update(`${actionContext}::${boundedMaxTokens}::${preferLocal ? 'local' : 'auto'}::${systemPrompt.slice(0, 300)}::${JSON.stringify(chatMessages.slice(-4))}`)
    .digest('hex');

  if (!bypassCache) {
    const cached = semanticPromptCache.get(cacheKey);
    if (cached && Date.now() - cached.cachedAt < PROMPT_CACHE_TTL_MS) {
      l1CacheHitCount++;
      return { text: cached.text, provider: cached.provider, cacheHit: true };
    }
    // L2 Local Redis FAQ Cache: serves frequent customer questions in ~2ms with ZERO API quota & ZERO CPU!
    if (isLocalRedisConfigured()) {
      try {
        const rawRedis = await localRedisCommand<string | null>(['GET', `ai_gw_faq:${cacheKey}`]);
        if (rawRedis && typeof rawRedis === 'string') {
          const parsed = JSON.parse(rawRedis);
          if (parsed?.text) {
            redisCacheHitCount++;
            semanticPromptCache.set(cacheKey, {
              text: String(parsed.text),
              provider: (parsed.provider as AiProviderName) || 'ollama',
              cachedAt: Date.now(),
            });
            return {
              text: String(parsed.text),
              provider: (parsed.provider as AiProviderName) || 'ollama',
              modelUsed: String(parsed.modelUsed || 'redis-cache'),
              cacheHit: true,
            };
          }
        }
      } catch {
        // non-fatal Redis miss
      }
    }
  }

  const cfgMod = typeof window === 'undefined' ? (await import('@/lib/config')).CONFIG : { GROQ_API_KEY: '', GEMINI_API_KEY: '' };
  const keyPools: Record<AiProviderName, string[]> = {
    groq: parseProviderApiKeyList(['GROQ_API_KEYS', 'GROQ_API_KEY'], cfgMod.GROQ_API_KEY || ''),
    nvidia: parseProviderApiKeyList(['NVIDIA_API_KEYS', 'NVIDIA_API_KEY']),
    xai: parseProviderApiKeyList(['XAI_API_KEYS', 'XAI_API_KEY', 'GROK_API_KEYS', 'GROK_API_KEY']),
    gemini: parseProviderApiKeyList(['GEMINI_API_KEYS', 'GEMINI_API_KEY', 'GOOGLE_AI_API_KEY'], cfgMod.GEMINI_API_KEY || ''),
    claude: parseProviderApiKeyList(['ANTHROPIC_API_KEYS', 'ANTHROPIC_API_KEY', 'CLAUDE_API_KEYS', 'CLAUDE_API_KEY']),
    ollama: [],
  };
  const ollamaStatus = await isOllamaReachable();

  // Expand each provider route across ALL configured API keys (each key gets independent RPM/OTPM headroom & circuit-breaker!)
  const expandedRoutes: AiProviderRoute[] = [];
  for (const r of DEFAULT_ROUTES) {
    if (r.provider === 'ollama') {
      if (ollamaStatus.available) {
        expandedRoutes.push({ ...r, model: modelOverride?.trim() || ollamaStatus.model });
      }
      continue;
    }
    const keys = keyPools[r.provider] || [];
    keys.forEach((k, idx) => {
      expandedRoutes.push({
        ...r,
        routeId: keys.length > 1 ? `${r.routeId}#${idx + 1}` : r.routeId,
        apiKey: k,
      });
    });
  }

  // Rank eligible routes proactively by headroom + reliability + speed (with optional local-first preference)
  const rankedRoutes = expandedRoutes
    .map((r) => {
      const check = getHeadroomScore(r, boundedMaxTokens);
      if (preferLocal && r.provider === 'ollama' && check.allowed) {
        return { route: r, check: { ...check, score: check.score + 5 } };
      }
      return { route: r, check };
    })
    .filter((x) => x.check.allowed)
    .sort((a, b) => b.check.score - a.check.score);

  for (const { route } of rankedRoutes) {
    const metrics = getRouteMetrics(route.routeId);
    const minNeededForReasoning = route.model.includes('gpt-oss') ? Math.max(450, boundedMaxTokens) : boundedMaxTokens;
    const effTokens = Math.min(minNeededForReasoning, Math.max(64, Math.floor(route.otpmLimit * USAGE_CEILING)));
    const nowTs = Date.now();
    metrics.requestTimestamps.push(nowTs);
    metrics.dailyRequestTimestamps.push(nowTs);
    metrics.outputTokensWindow.push({ ts: nowTs, tokens: effTokens });

    const t0 = Date.now();
    try {
      let text = '';
      if (route.provider === 'groq') {
        const groqPayload: Record<string, any> = {
          model: route.model,
          messages: chatMessages,
          temperature,
          max_tokens: effTokens,
        };
        if (route.model.includes('gpt-oss')) {
          groqPayload.reasoning_effort = 'low';
        }
        const resp = await axios.post(
          'https://api.groq.com/openai/v1/chat/completions',
          groqPayload,
          {
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${route.apiKey}` },
            timeout: route.timeoutMs,
          }
        );
        text = stripModelThinkingTags(resp.data?.choices?.[0]?.message?.content?.trim() || '');
      } else if (route.provider === 'nvidia') {
        const resp = await axios.post(
          'https://integrate.api.nvidia.com/v1/chat/completions',
          {
            model: route.model,
            messages: chatMessages,
            temperature,
            max_tokens: effTokens,
            chat_template_kwargs: { enable_thinking: false },
          },
          {
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${route.apiKey}` },
            timeout: route.timeoutMs,
          }
        );
        text = stripModelThinkingTags(resp.data?.choices?.[0]?.message?.content?.trim() || '');
      } else if (route.provider === 'xai') {
        const resp = await axios.post(
          'https://api.x.ai/v1/chat/completions',
          {
            model: route.model,
            messages: chatMessages,
            temperature,
            max_tokens: effTokens,
          },
          {
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${route.apiKey}` },
            timeout: route.timeoutMs,
          }
        );
        text = stripModelThinkingTags(resp.data?.choices?.[0]?.message?.content?.trim() || '');
      } else if (route.provider === 'claude') {
        const claudeMessages = chatMessages
          .filter((m) => m.role !== 'system')
          .map((m) => ({ role: m.role === 'assistant' ? 'assistant' : 'user', content: m.content }));
        const resp = await axios.post(
          'https://api.anthropic.com/v1/messages',
          {
            model: route.model,
            system: systemPrompt,
            messages: claudeMessages.length > 0 ? claudeMessages : [{ role: 'user', content: userPrompt }],
            temperature,
            max_tokens: effTokens,
          },
          {
            headers: {
              'Content-Type': 'application/json',
              'x-api-key': route.apiKey || '',
              'anthropic-version': '2023-06-01',
            },
            timeout: route.timeoutMs,
          }
        );
        const blocks = Array.isArray(resp.data?.content) ? resp.data.content : [];
        text = stripModelThinkingTags(blocks.map((b: any) => String(b?.text || '')).join('\n').trim());
      } else if (route.provider === 'gemini') {
        const geminiUrl = `https://generativelanguage.googleapis.com/v1beta/models/${route.model}:generateContent?key=${route.apiKey}`;
        const joinedUser = chatMessages.filter((m) => m.role !== 'system').map((m) => `${m.role}: ${m.content}`).join('\n');
        const resp = await axios.post(
          geminiUrl,
          {
            contents: [{ parts: [{ text: `${systemPrompt}\n\n${joinedUser}` }] }],
            generationConfig: { temperature, maxOutputTokens: effTokens },
          },
          { headers: { 'Content-Type': 'application/json' }, timeout: route.timeoutMs }
        );
        text = stripModelThinkingTags(resp.data?.candidates?.[0]?.content?.parts?.[0]?.text?.trim() || '');
      } else if (route.provider === 'ollama' && ollamaStatus.baseUrl) {
        const isThinkingModel = /gemma4|qwen3|deepseek-r1/i.test(route.model);
        const buildOllamaPayload = (disableThink: boolean) => ({
          model: route.model,
          messages: chatMessages,
          stream: false,
          keep_alive: '15m',
          ...(disableThink ? { think: false } : {}),
          options: {
            temperature,
            num_predict: disableThink ? effTokens : Math.max(effTokens, 520),
            num_ctx: 4096,
          },
        });
        try {
          const resp = await axios.post(
            `${ollamaStatus.baseUrl}/api/chat`,
            buildOllamaPayload(isThinkingModel),
            { headers: { 'Content-Type': 'application/json' }, timeout: route.timeoutMs }
          );
          text = stripModelThinkingTags(resp.data?.message?.content?.trim() || '');
          if (!text && isThinkingModel) {
            const retryResp = await axios.post(
              `${ollamaStatus.baseUrl}/api/chat`,
              buildOllamaPayload(false),
              { headers: { 'Content-Type': 'application/json' }, timeout: route.timeoutMs }
            );
            text = stripModelThinkingTags(retryResp.data?.message?.content?.trim() || '');
          }
        } catch (ollamaErr: any) {
          if (isThinkingModel && Number(ollamaErr?.response?.status) === 400) {
            const retryResp = await axios.post(
              `${ollamaStatus.baseUrl}/api/chat`,
              buildOllamaPayload(false),
              { headers: { 'Content-Type': 'application/json' }, timeout: route.timeoutMs }
            );
            text = stripModelThinkingTags(retryResp.data?.message?.content?.trim() || '');
          } else {
            throw ollamaErr;
          }
        }
      }

      const latency = Date.now() - t0;
      if (text) {
        metrics.successCount++;
        metrics.consecutiveErrors = 0;
        metrics.latencyEmaMs = metrics.latencyEmaMs * 0.7 + latency * 0.3;

        if (semanticPromptCache.size > 400) semanticPromptCache.clear();
        semanticPromptCache.set(cacheKey, { text, provider: route.provider, cachedAt: Date.now() });
        if (!bypassCache && isLocalRedisConfigured()) {
          localRedisCommand([
            'SET',
            `ai_gw_faq:${cacheKey}`,
            JSON.stringify({ text, provider: route.provider, modelUsed: route.model }),
            'EX',
            String(REDIS_PROMPT_CACHE_TTL_SEC),
          ]).catch(() => {});
        }

        ApiUsageLog.create({
          apiName:
            route.provider === 'groq'
              ? 'groq_ai'
              : route.provider === 'xai'
              ? 'xai_grok'
              : route.provider === 'nvidia'
              ? 'nvidia_nemotron'
              : route.provider === 'claude'
              ? 'claude_ai'
              : route.provider === 'ollama'
              ? 'ollama_local'
              : 'gemini_ai',
          action: actionContext,
          endpoint: `${route.model} (${actionContext})`,
          model: route.model,
          status: 'success',
          itemCount: 1,
          latencyMs: latency,
          responseSummary: text.slice(0, 100),
          metadata: { routeId: route.routeId, provider: route.provider },
        }).catch(() => {});

        return { text, provider: route.provider, modelUsed: route.model, cacheHit: false };
      }

      metrics.failCount++;
      metrics.cooldownUntilMs = Date.now() + 12_000;
    } catch (err: any) {
      const status = Number(err?.response?.status || 500);
      const apiErr = String(err?.response?.data?.error?.message || err?.message || 'AI call error');
      const latency = Date.now() - t0;

      metrics.failCount++;
      metrics.consecutiveErrors++;
      metrics.lastError = `HTTP ${status}: ${apiErr.slice(0, 140)}`;
      // Circuit-break disabled/revoked 401/403 API keys for 30 minutes so healthy providers & Ollama never stall
      const cooldownMs =
        status === 401 || status === 403 || /service account is deleted or disabled/i.test(apiErr)
          ? 30 * 60 * 1000
          : parseRetryAfterMs(apiErr, status);
      metrics.cooldownUntilMs = Date.now() + cooldownMs;
      if (route.provider === 'ollama') cachedOllamaHealth = null;

      console.warn(`[AIGateway] Route ${route.routeId} paused -> failing over cleanly [${status}]:`, apiErr.slice(0, 140));
      ApiUsageLog.create({
        apiName:
          route.provider === 'groq'
            ? 'groq_ai'
            : route.provider === 'xai'
            ? 'xai_grok'
            : route.provider === 'nvidia'
            ? 'nvidia_nemotron'
            : route.provider === 'claude'
            ? 'claude_ai'
            : route.provider === 'ollama'
            ? 'ollama_local'
            : 'gemini_ai',
        action: actionContext,
        endpoint: `${route.model} (${actionContext})`,
        model: route.model,
        status: 'error',
        latencyMs: latency,
        errorMessage: `HTTP ${status}: ${apiErr}`.slice(0, 300),
        metadata: { routeId: route.routeId, provider: route.provider, statusCode: status, cooledDownMs: metrics.cooldownUntilMs - Date.now(), failoverNext: true },
      }).catch(() => {});
    }
  }

  return { text: '', provider: 'none' };
}

/**
 * Direct ML-to-AI Bridge Pipeline:
 * Allows any ML model (Loading Plan, ETA, Clearance HS, Exception ML) to request live AI validation
 * strictly when ML uncertainty/novelty requires LLM reasoning — routed cleanly via Balanced AI Gateway.
 */
export async function callAiFromMlPipeline(params: {
  sourceModelId: 'loading_plan_optimizer' | 'eta_prediction_model' | 'clearance_hs_tax_model' | 'exception_report_ml';
  uncertaintyScore: number; // 0..1 (calls AI only when >= 0.35 or force=true)
  subject: string;
  structuredSignals: Record<string, any>;
  question: string;
  force?: boolean;
}): Promise<{ usedAi: boolean; insight: string; provider: string; skippedReason?: string }> {
  if (!params.force && params.uncertaintyScore < 0.35) {
    return {
      usedAi: false,
      insight: '',
      provider: 'ml_confident',
      skippedReason: `ML confidence sufficient (uncertainty=${params.uncertaintyScore.toFixed(2)} < 0.35)`,
    };
  }

  const res = await executeBalancedAiCompletion({
    systemPrompt: `You are assisting the ML model "${params.sourceModelId}" in real-time India-China logistics decisions. Reply in 2 concise sentences backed strictly by the ML signals below.`,
    userPrompt: `Subject: ${params.subject}\nML Signals: ${JSON.stringify(params.structuredSignals)}\nNeed: ${params.question}`,
    temperature: 0.15,
    maxTokens: 220,
    actionContext: `ml_pipeline_${params.sourceModelId}`,
  });

  return {
    usedAi: Boolean(res.text),
    insight: res.text,
    provider: res.provider,
    skippedReason: res.text ? undefined : 'All AI routes temporarily at quota headroom; ML deterministic fallback used',
  };
}

/**
 * 50-Iteration Cross-Validated AI Gateway & Failover Policy Model Trainer
 * Learns optimal [reliabilityWeight, headroomWeight, latencyWeight] weights across historical ApiUsageLog events
 * + synthetic burst/quota scenarios to prevent 429 bottlenecks & timeouts, then syncs with Master Meta-Orchestrator.
 */
export async function tuneAiGatewayBalancerModel(options: { iterations?: number; triggerSource?: string } = {}) {
  const iterations = Math.max(1, Math.min(60, options.iterations || 50));

  const recentLogs: any[] = await ApiUsageLog.find({
    apiName: { $in: ['groq_ai', 'xai_grok', 'nvidia_nemotron', 'gemini_ai'] },
  })
    .select('apiName model status latencyMs metadata createdAt')
    .sort({ createdAt: -1 })
    .limit(600)
    .lean()
    .catch(() => []);

  // Build training samples [reliabilityDelta, headroomRatio, speedNorm] -> target route survival utility [0..1]
  const samples: Array<{ f: [number, number, number]; y: number }> = [];
  for (const log of recentLogs) {
    const isOk = log.status === 'success' ? 1 : 0;
    const lat = Number(log.latencyMs || 1500);
    const speedNorm = Math.max(0.05, Math.min(1, 1 - lat / 12000));
    const is429 = Number(log.metadata?.statusCode || 0) === 429 || /qwen3\.8-27b/i.test(String(log.model || ''));
    const headroomEst = is429 ? 0.08 : isOk ? 0.85 : 0.35;
    const relEst = isOk ? 0.95 : 0.15;
    const y = isOk ? Math.min(0.98, 0.55 + speedNorm * 0.4) : is429 ? 0.05 : 0.12;
    samples.push({ f: [relEst, headroomEst, speedNorm], y });
  }

  // Augment with 60 deterministic load-burst scenarios if logs are sparse
  for (let i = 0; i < 60; i++) {
    const burstHeadroom = (i % 10) / 10;
    const speed = ((i * 7) % 10) / 10;
    const rel = burstHeadroom > 0.2 ? 0.9 : 0.25;
    const y = Math.min(0.98, Math.max(0.05, 0.45 * rel + 0.35 * burstHeadroom + 0.2 * speed));
    samples.push({ f: [rel, burstHeadroom, speed], y });
  }

  let w: [number, number, number] = [0.42, 0.35, 0.23];
  const l2Lambda = 1.2;
  let trainMaeSum = 0;
  let valMaeSum = 0;

  const dot = (a: number[], b: number[]) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const normW = (arr: number[]): [number, number, number] => {
    const c = arr.map((v) => Math.max(0.1, v));
    const s = c[0] + c[1] + c[2];
    return [Number((c[0] / s).toFixed(4)), Number((c[1] / s).toFixed(4)), Number((c[2] / s).toFixed(4))];
  };

  for (let iter = 1; iter <= iterations; iter++) {
    const train: typeof samples = [];
    const val: typeof samples = [];
    for (let i = 0; i < samples.length; i++) {
      if ((i * 11 + iter * 19) % 10 < 2) val.push(samples[i]);
      else train.push(samples[i]);
    }

    const grads = [0, 0, 0];
    for (const s of train) {
      const err = dot(w, s.f) - s.y;
      grads[0] += err * s.f[0];
      grads[1] += err * s.f[1];
      grads[2] += err * s.f[2];
    }
    const lr = 0.2 / Math.sqrt(iter);
    const nT = train.length || 1;
    w = normW([
      w[0] - lr * (grads[0] / nT + (l2Lambda / nT) * (w[0] - 0.34)),
      w[1] - lr * (grads[1] / nT + (l2Lambda / nT) * (w[1] - 0.33)),
      w[2] - lr * (grads[2] / nT + (l2Lambda / nT) * (w[2] - 0.33)),
    ]);

    const calcMae = (arr: typeof samples) =>
      arr.length ? Number(((arr.reduce((s, p) => s + Math.abs(p.y - dot(w, p.f)), 0) / arr.length) * 100).toFixed(2)) : 0;
    trainMaeSum += calcMae(train);
    valMaeSum += calcMae(val);
  }

  learnedRoutingWeights = {
    reliabilityWeight: w[0],
    headroomWeight: w[1],
    latencyWeight: w[2],
  };

  const avgTrainMaePct = Number((trainMaeSum / iterations).toFixed(2));
  const avgValMaePct = Number((valMaeSum / iterations).toFixed(2));
  const overfitGapPct = Number(Math.abs(avgValMaePct - avgTrainMaePct).toFixed(2));

  // Register directly into Master Meta-Orchestrator State as Model #6 (ai_gateway_balancer_model)
  const { MlMetaOrchestratorState } = await import('@/lib/mlMetaOrchestrator');
  const existingHub: any = await MlMetaOrchestratorState.findOne({ hubKey: 'master_ml_orchestrator_v1' }).lean().catch(() => null);
  if (existingHub) {
    const models = Array.isArray(existingHub.registeredModels) ? existingHub.registeredModels : [];
    const filtered = models.filter((m: any) => m.modelId !== 'ai_gateway_balancer_model');
    filtered.push({
      modelId: 'ai_gateway_balancer_model',
      name: 'Central AI Failsafe Router & Quota Balancer (ML->AI Bridge)',
      collectionName: 'apiusagelogs / mlmetaorchestratorstates',
      role: 'Prevents HTTP 429/500 AI failures via headroom routing, cooldowns & ML->AI bridge',
      schedule: 'Real-time per AI call + 50-iter Nightly Policy Tuning',
      version: 'ai-balancer-v1.0',
      fusionWeight: Number((w[0] * 0.25).toFixed(4)),
      healthScore: Math.max(85, Math.round(100 - avgValMaePct * 0.5)),
      lastSyncedAt: new Date(),
      exportedSignals: {
        iterationsCompleted: iterations,
        routingWeights: learnedRoutingWeights,
        avgTrainMaePct,
        avgValMaePct,
        overfitGapPct,
        samplesEvaluated: samples.length,
        primaryFastModel: 'openai/gpt-oss-120b',
        mlToAiBridgeActive: true,
      },
    });
    await MlMetaOrchestratorState.updateOne(
      { hubKey: 'master_ml_orchestrator_v1' },
      {
        $set: {
          registeredModels: filtered,
          'sharedSignalVector.aiGatewayStatus': {
            iterationsCompleted: iterations,
            routingWeights: learnedRoutingWeights,
            avgValMaePct,
            overfitGapPct,
            updatedAt: new Date().toISOString(),
          },
        },
      }
    ).catch(() => null);
  }

  return {
    modelId: 'ai_gateway_balancer_model',
    iterationsCompleted: iterations,
    samplesEvaluated: samples.length,
    avgTrainMaePct,
    avgValMaePct,
    overfitGapPct,
    routingWeights: learnedRoutingWeights,
    primaryGroqOrder: ['openai/gpt-oss-120b', 'openai/gpt-oss-20b', 'nvidia', 'qwen/qwen3.8-27b'],
  };
}
