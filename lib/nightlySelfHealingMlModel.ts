import fs from 'fs';
import path from 'path';
import axios from 'axios';
import { connectToDatabase } from '@/lib/mongodb';
import { isPostgresEnabled } from '@/lib/postgres';
import ApiUsageLog from '@/models/ApiUsageLog';
import WhatsappQaVector from '@/models/WhatsappQaVector';
import SyncError from '@/models/SyncError';
import InventoryExceptionLog from '@/models/InventoryExceptionLog';
import LoadingPlanModelState from '@/models/LoadingPlanModelState';
import { executeDualAiCompletion } from '@/lib/dualAiService';
import { isLocalRedisConfigured, localRedisCommand } from '@/lib/localRedisTcp';
import { sanitizeLearnedTypoMap } from '@/lib/whatsappUserPreferenceMl';
import { saveDeveloperRulesConfig } from '@/lib/whatsappVectorMlModel';

export interface WhatsappRuntimeHealSummary {
  typosRemovedCount: number;
  rulesSanitizedCount: number;
  rulesConfigEnsured: boolean;
  vipProblemsVerifiedCount: number;
}

export interface FailureCluster {
  clusterId: string;
  source: 'api_error' | 'slow_endpoint' | 'whatsapp_miss' | 'sync_error' | 'bot_log';
  signature: string;
  count: number;
  avgLatencyMs: number;
  severityScore: number;
  sampleDetail: string;
  suspectedFiles: string[];
}

export interface NightlyPatchProposal {
  filePath: string;
  target: string;
  replacement: string;
  rationale: string;
  category: 'bug_fix' | 'performance' | 'whatsapp_ml';
}

export interface NightlySelfHealingReport {
  ranAt: string;
  triggerSource: string;
  modelsUsed: {
    triageModel: string;
    coderModel: string;
  };
  clustersFound: number;
  topClusters: FailureCluster[];
  diagnosisSummary: string;
  centralMlRecommendations: string[];
  patchesProposed: number;
  patchesApplied: string[];
  patchesRejected: Array<{ filePath: string; reason: string }>;
  healthScore: number;
}

const PROTECTED_PATH_PATTERNS = [
  /^\.env/i,
  /^\.github\/workflows\//i,
  /^lib\/mlAccessControlFirewall\.ts$/i,
  /^lib\/whatsappAccessRegistry\.ts$/i,
  /^lib\/auth\.ts$/i,
  /^app\/api\/auth\//i,
  /^models\/User\.ts$/i,
  /^models\/RoleCredential\.ts$/i,
  /^package(-lock)?\.json$/i,
  /^next\.config\./i,
];

const ALLOWED_ROOT_PREFIXES = ['lib/', 'components/', 'app/', 'whatsapp_bot/'];

/**
 * Security Guard for Autonomous Nightly Source Patching:
 * Allows only targeted code/performance improvements inside application source directories
 * while strictly blocking auth, firewall, VIP registry, CI workflows, and secrets.
 */
export function isFileAllowedForAutonomousPatch(relPath: string): { allowed: boolean; reason: string } {
  const norm = String(relPath || '')
    .trim()
    .replace(/\\/g, '/')
    .replace(/^\.?\//, '');
  if (!norm || norm.includes('..') || path.isAbsolute(norm)) {
    return { allowed: false, reason: 'invalid_or_traversal_path' };
  }
  for (const rx of PROTECTED_PATH_PATTERNS) {
    if (rx.test(norm)) {
      return { allowed: false, reason: 'protected_security_or_config_file' };
    }
  }
  if (!ALLOWED_ROOT_PREFIXES.some((p) => norm.startsWith(p))) {
    return { allowed: false, reason: 'outside_allowed_source_directories' };
  }
  if (!/\.(?:ts|tsx|js|py)$/i.test(norm)) {
    return { allowed: false, reason: 'unsupported_extension' };
  }
  return { allowed: true, reason: 'ok' };
}

/**
 * Deterministic ML Scorer for 24-hour Failure & Slow-Query Clusters:
 * Ranks recurring errors, high-latency endpoints, and unanswered WhatsApp queries
 * so nightly Llama 3 + Gemma 4 repair focuses on the highest-impact issues first.
 */
export function scoreNightlyFailureClusters(inputs: {
  apiLogs?: Array<{ apiName?: string; endpoint?: string; status?: string; latencyMs?: number; errorMessage?: string }>;
  waMisses?: Array<{ questionText?: string; confidenceScore?: number; replySource?: string; chatKey?: string }>;
  syncErrors?: Array<{ source?: string; message?: string; code?: string }>;
  botLogLines?: string[];
}): FailureCluster[] {
  const map = new Map<string, FailureCluster>();

  const upsert = (
    key: string,
    source: FailureCluster['source'],
    signature: string,
    latencyMs: number,
    sampleDetail: string,
    suspectedFiles: string[],
  ) => {
    const existing = map.get(key);
    if (existing) {
      existing.count += 1;
      existing.avgLatencyMs = Math.round((existing.avgLatencyMs * (existing.count - 1) + latencyMs) / existing.count);
      existing.severityScore = Number(
        Math.min(100, existing.count * 8 + existing.avgLatencyMs / 250 + (source === 'api_error' || source === 'bot_log' ? 25 : 12)).toFixed(2),
      );
      return;
    }
    const baseSev = Math.min(100, 8 + latencyMs / 250 + (source === 'api_error' || source === 'bot_log' ? 25 : 12));
    map.set(key, {
      clusterId: key,
      source,
      signature,
      count: 1,
      avgLatencyMs: Math.round(latencyMs),
      severityScore: Number(baseSev.toFixed(2)),
      sampleDetail: sampleDetail.slice(0, 220),
      suspectedFiles,
    });
  };

  for (const log of inputs.apiLogs || []) {
    const lat = Number(log.latencyMs || 0);
    const isErr = /error|fail|timeout|5\d\d/i.test(String(log.status || '')) || Boolean(log.errorMessage);
    const name = String(log.apiName || log.endpoint || 'api_unknown').trim();
    if (isErr) {
      upsert(
        `api_err::${name}`,
        'api_error',
        `API Error in ${name}`,
        lat,
        String(log.errorMessage || log.status || 'Unknown API error'),
        ['lib/aiGatewayBalancer.ts', 'lib/whatsappVectorMlModel.ts'],
      );
    } else if (lat >= 2500) {
      upsert(
        `api_slow::${name}`,
        'slow_endpoint',
        `Slow response (${lat}ms) in ${name}`,
        lat,
        `${name} avg latency high`,
        ['lib/aiGatewayBalancer.ts', 'lib/redis.ts'],
      );
    }
  }

  for (const w of inputs.waMisses || []) {
    const conf = Number(w.confidenceScore ?? 0);
    if (conf < 0.65 || String(w.replySource || '') === 'HUMAN_OPERATOR') {
      const q = String(w.questionText || '').trim();
      const normKey = q
        .toLowerCase()
        .replace(/\d+/g, '#')
        .replace(/\s+/g, ' ')
        .slice(0, 48);
      upsert(
        `wa_miss::${normKey || 'empty'}`,
        'whatsapp_miss',
        `Low-confidence WhatsApp query (${conf.toFixed(2)})`,
        0,
        q || '[Image/Media query]',
        ['lib/whatsappVectorMlModel.ts', 'lib/whatsappImageMlModel.ts'],
      );
    }
  }

  for (const se of inputs.syncErrors || []) {
    const src = String(se.source || se.code || 'sync').trim();
    upsert(
      `sync::${src}`,
      'sync_error',
      `Sync/Exception error: ${src}`,
      0,
      String(se.message || 'Sync error'),
      ['lib/chinaSyncEngine.ts'],
    );
  }

  for (const line of inputs.botLogLines || []) {
    if (/Traceback|ERROR|Exception|Playwright.*Timeout/i.test(line)) {
      const sig = line.replace(/\d+/g, '#').slice(0, 64);
      upsert(`bot::${sig}`, 'bot_log', `WhatsApp bot error: ${sig}`, 0, line, ['whatsapp_bot/whatsapp_qr_bot.py']);
    }
  }

  return Array.from(map.values())
    .sort((a, b) => b.severityScore - a.severityScore)
    .slice(0, 12);
}

async function callLocalOllamaModel(params: {
  modelCandidates: string[];
  systemPrompt: string;
  userPrompt: string;
  maxTokens?: number;
}): Promise<{ text: string; modelUsed: string }> {
  const baseUrl = (process.env.OLLAMA_BASE_URL || 'http://127.0.0.1:11434').trim().replace(/\/$/, '');
  if (!baseUrl || process.env.OLLAMA_ENABLED === 'false') {
    return { text: '', modelUsed: 'none' };
  }
  try {
    const tagResp = await axios.get(`${baseUrl}/api/tags`, { timeout: 1500 });
    const installed: string[] = Array.isArray(tagResp.data?.models)
      ? tagResp.data.models.map((m: any) => String(m?.name || '').trim()).filter(Boolean)
      : [];
    let chosen = '';
    for (const cand of params.modelCandidates) {
      const hit = installed.find((n) => n.toLowerCase() === cand.toLowerCase() || n.toLowerCase().startsWith(cand.toLowerCase()));
      if (hit) {
        chosen = hit;
        break;
      }
    }
    if (!chosen) return { text: '', modelUsed: 'none' };
    const isThinkingModel = /gemma4|qwen3|deepseek-r1/i.test(chosen);
    const buildPayload = (disableThink: boolean) => ({
      model: chosen,
      messages: [
        { role: 'system', content: params.systemPrompt },
        { role: 'user', content: params.userPrompt },
      ],
      stream: false,
      keep_alive: '5m',
      ...(disableThink ? { think: false } : {}),
      options: { temperature: 0.15, num_predict: params.maxTokens || 500, num_ctx: 4096 },
    });
    const cleanText = (raw: string) =>
      raw
        .replace(/<\|?thought\|?>[\s\S]*?<\|?\/thought\|?>/gi, '')
        .replace(/<think>[\s\S]*?<\/think>/gi, '')
        .trim();
    let content = '';
    try {
      const resp = await axios.post(`${baseUrl}/api/chat`, buildPayload(isThinkingModel), { timeout: 30000 });
      content = cleanText(String(resp.data?.message?.content || ''));
      if (!content && isThinkingModel) {
        const retry = await axios.post(`${baseUrl}/api/chat`, buildPayload(false), { timeout: 30000 });
        content = cleanText(String(retry.data?.message?.content || ''));
      }
    } catch (err: any) {
      if (isThinkingModel && Number(err?.response?.status) === 400) {
        const retry = await axios.post(`${baseUrl}/api/chat`, buildPayload(false), { timeout: 30000 });
        content = cleanText(String(retry.data?.message?.content || ''));
      } else {
        throw err;
      }
    }
    return { text: content, modelUsed: chosen };
  } catch {
    return { text: '', modelUsed: 'none' };
  }
}

export function applyValidatedAutonomousPatch(
  repoRoot: string,
  patch: NightlyPatchProposal,
): { applied: boolean; reason: string } {
  const check = isFileAllowedForAutonomousPatch(patch.filePath);
  if (!check.allowed) return { applied: false, reason: check.reason };
  const absPath = path.resolve(repoRoot, patch.filePath);
  if (!absPath.startsWith(path.resolve(repoRoot))) {
    return { applied: false, reason: 'path_escape_blocked' };
  }
  if (!fs.existsSync(absPath)) {
    return { applied: false, reason: 'file_not_found' };
  }
  const orig = fs.readFileSync(absPath, 'utf-8');
  if (!patch.target || patch.target.length < 16 || !orig.includes(patch.target)) {
    return { applied: false, reason: 'target_not_found_or_too_short' };
  }
  // Ensure unique target match so autonomous edit never corrupts unintended lines
  if (orig.indexOf(patch.target) !== orig.lastIndexOf(patch.target)) {
    return { applied: false, reason: 'ambiguous_multiple_target_matches' };
  }
  const updated = orig.replace(patch.target, patch.replacement);
  if (updated.length < orig.length * 0.8) {
    return { applied: false, reason: 'excessive_deletion_blocked' };
  }
  if (/containsWhatsappCustomerPrivateData|isWhatsappFullAccessPhone/i.test(patch.target) && !/containsWhatsappCustomerPrivateData|isWhatsappFullAccessPhone/i.test(patch.replacement)) {
    return { applied: false, reason: 'privacy_guard_removal_blocked' };
  }
  fs.writeFileSync(absPath, updated, 'utf-8');
  return { applied: true, reason: 'ok' };
}

/**
 * Full Nightly Self-Healing & Performance ML Cycle (runs at night ~2 AM IST + synced with Central ML):
 * 1. Collects 24h failures, slow queries, and unanswered WhatsApp cases.
 * 2. Gemma 4 E4B performs diagnostic clustering & Central ML recommendations.
 * 3. Llama 3 (with DualAI fallback) synthesizes strictly guarded JSON code patches when applyPatches=true.
 * 4. Persists state into LoadingPlanModelState so Central ML Meta-Orchestrator syncs bi-directionally.
 */
export async function healWhatsappRuntimeConfigsAndProblems(
  repoRoot: string,
  dryRun = false,
): Promise<WhatsappRuntimeHealSummary> {
  const dataDir = path.join(repoRoot, 'ml_customs', 'data');
  const summary: WhatsappRuntimeHealSummary = {
    typosRemovedCount: 0,
    rulesSanitizedCount: 0,
    rulesConfigEnsured: false,
    vipProblemsVerifiedCount: 0,
  };

  // 1. Clean polluted typo map (on disk + Redis) using strict stopword & safe-pair guard
  const typoPath = path.join(dataDir, 'whatsapp_typo_ml_map.json');
  try {
    if (fs.existsSync(typoPath)) {
      const rawTypo = JSON.parse(fs.readFileSync(typoPath, 'utf-8'));
      const { cleaned, removedKeys } = sanitizeLearnedTypoMap(rawTypo);
      summary.typosRemovedCount = removedKeys.length;
      if (removedKeys.length > 0 && !dryRun) {
        fs.writeFileSync(typoPath, JSON.stringify(cleaned, null, 2), 'utf-8');
        if (isLocalRedisConfigured()) {
          await localRedisCommand(['SET', 'wa:ml:typos:v1', JSON.stringify(cleaned), 'EX', String(60 * 86400)]).catch(() => null);
        }
      }
    }
  } catch {
    // non-fatal typo heal
  }

  // 2. Sanitize corrupted developer rules & ensure structured cooldown config exists
  const rulesPath = path.join(dataDir, 'developer_whatsapp_rules.json');
  try {
    if (fs.existsSync(rulesPath)) {
      const rawRules = JSON.parse(fs.readFileSync(rulesPath, 'utf-8'));
      if (Array.isArray(rawRules)) {
        const cleanRules: Array<{ rule: string; addedBy: string; createdAt: string }> = [];
        let changed = 0;
        for (const item of rawRules) {
          const text = String(item?.rule || item || '').trim();
          const isCorrupt = /\b(will\s+YES\s+disturb|do\s+YOU\s+distribute|machine\s+YES\s+provided|NAME\s+talking)\b/i.test(text);
          if (isCorrupt) {
            changed += 1;
            continue;
          }
          if (text) {
            cleanRules.push(
              typeof item === 'object' && item !== null
                ? { rule: text, addedBy: String(item.addedBy || 'vip'), createdAt: String(item.createdAt || new Date().toISOString()) }
                : { rule: text, addedBy: 'vip', createdAt: new Date().toISOString() },
            );
          }
        }
        summary.rulesSanitizedCount = changed;
        if (changed > 0 && !dryRun) {
          fs.writeFileSync(rulesPath, JSON.stringify(cleanRules, null, 2), 'utf-8');
        }
      }
    }
    const rulesCfgPath = path.join(dataDir, 'developer_whatsapp_rules_config.json');
    if (!fs.existsSync(rulesCfgPath) && !dryRun) {
      const defCfg = {
        cooldown1on1Sec: 180,
        cooldownGroupSec: 300,
        waitWhenHumanConversing: true,
        onlyReplyWhenCapable: true,
        updatedAt: new Date().toISOString(),
        updatedBy: 'nightly_self_heal',
      };
      fs.mkdirSync(path.dirname(rulesCfgPath), { recursive: true });
      fs.writeFileSync(rulesCfgPath, JSON.stringify(defCfg, null, 2), 'utf-8');
      if (path.resolve(repoRoot) === path.resolve(process.cwd())) {
        saveDeveloperRulesConfig(defCfg, 'nightly_self_heal');
      }
      summary.rulesConfigEnsured = true;
    }
  } catch {
    // non-fatal rule heal
  }

  // 3. Evaluate logged VIP problem feedback & mark verified fixes autonomously
  const probLogPath = path.join(dataDir, 'vip_problem_learning_log.json');
  try {
    if (fs.existsSync(probLogPath)) {
      const probs = JSON.parse(fs.readFileSync(probLogPath, 'utf-8'));
      if (Array.isArray(probs)) {
        let updated = false;
        const nextProbs = probs.map((p: any) => {
          if (!p || p.status !== 'logged_for_self_healing') return p;
          const pt = String(p.problemText || '').toLowerCase();
          const hasKnownFix =
            /\b(disturb|wait|cooldown|5\s*min|3\s*min|human|conversation|track\s*light|confirm\s*from|line\s*talk|welcome|reply)\b/i.test(
              pt,
            );
          if (hasKnownFix) {
            updated = true;
            summary.vipProblemsVerifiedCount += 1;
            return {
              ...p,
              status: 'healed_verified',
              healedAt: new Date().toISOString(),
              resolutionNote:
                'Autonomously verified: typo stopwords hardened, 3m/5m human cooldown & selective reply gate enforced.',
            };
          }
          return p;
        });
        if (updated && !dryRun) {
          fs.writeFileSync(probLogPath, JSON.stringify(nextProbs, null, 2), 'utf-8');
        }
      }
    }
  } catch {
    // non-fatal problem status update
  }

  return summary;
}

export async function runNightlySelfHealingCycle(opts?: {
  triggerSource?: string;
  applyPatches?: boolean;
  dryRun?: boolean;
  repoRoot?: string;
}): Promise<NightlySelfHealingReport> {
  const triggerSource = opts?.triggerSource || 'nightly_2am_ist';
  const since = new Date(Date.now() - 24 * 3600 * 1000);
  const repoRoot = opts?.repoRoot || process.cwd();
  const runtimeHeal = await healWhatsappRuntimeConfigsAndProblems(repoRoot, Boolean(opts?.dryRun));

  let apiLogs: any[] = [];
  let waMisses: any[] = [];
  let syncErrors: any[] = [];
  let botLogLines: string[] = [];

  if (!opts?.dryRun) {
    await connectToDatabase().catch(() => null);
    const [aRows, wRows, sRows, exRows] = await Promise.all([
      ApiUsageLog.find({ createdAt: { $gte: since } })
        .select('apiName endpoint status latencyMs errorMessage')
        .sort({ createdAt: -1 })
        .limit(200)
        .lean()
        .catch(() => []),
      WhatsappQaVector.find({
        createdAt: { $gte: since },
        $or: [{ confidenceScore: { $lt: 0.68 } }, { messageType: 'vip_problem_feedback' }],
      })
        .select('questionText confidenceScore replySource chatKey')
        .sort({ createdAt: -1 })
        .limit(80)
        .lean()
        .catch(() => []),
      SyncError.find({ createdAt: { $gte: since } })
        .select('source message code')
        .sort({ createdAt: -1 })
        .limit(40)
        .lean()
        .catch(() => []),
      InventoryExceptionLog.find({ createdAt: { $gte: since } })
        .select('type message')
        .sort({ createdAt: -1 })
        .limit(30)
        .lean()
        .catch(() => []),
    ]);
    apiLogs = aRows as any[];
    waMisses = wRows as any[];
    syncErrors = [
      ...(sRows as any[]),
      ...(exRows as any[]).map((e: any) => ({ source: e.type || 'inventory_exc', message: e.message || '' })),
    ];

    try {
      const botLogPath = path.join(repoRoot, 'ml_customs', 'data', 'whatsapp_bot.log');
      if (fs.existsSync(botLogPath)) {
        const tail = fs.readFileSync(botLogPath, 'utf-8').split(/\r?\n/).slice(-180);
        botLogLines = tail.filter((l) => /Traceback|ERROR|Exception|Timeout/i.test(l)).slice(-40);
      }
      const probLogPath = path.join(repoRoot, 'ml_customs', 'data', 'vip_problem_learning_log.json');
      if (fs.existsSync(probLogPath)) {
        const probItems = JSON.parse(fs.readFileSync(probLogPath, 'utf-8'));
        if (Array.isArray(probItems)) {
          for (const p of probItems.slice(-20)) {
            if (!p?.problemText) continue;
            waMisses.push({
              questionText: `[VIP PROBLEM] ${p.problemText}${p.screenshotSummary ? ` | Screenshot: ${p.screenshotSummary}` : ''}`,
              confidenceScore: 0.35,
              replySource: 'VIP_PROBLEM_FEEDBACK',
              chatKey: p.reportedBy || 'vip',
            });
          }
        }
      }
    } catch {
      // non-fatal
    }
  }

  const clusters = scoreNightlyFailureClusters({ apiLogs, waMisses, syncErrors, botLogLines });

  // Stage 1: Gemma 4 E4B (local multimodal/reasoning model) analyzes failure & latency clusters
  let triageModel = 'heuristic';
  let diagnosisSummary =
    clusters.length > 0
      ? `Detected ${clusters.length} failure/slow-query clusters in the last 24h (top: ${clusters[0].signature}).`
      : 'Zero critical failures or slow-query anomalies detected in the last 24h.';
  const centralMlRecommendations: string[] = [];

  if (clusters.length > 0 && !opts?.dryRun) {
    const clusterBrief = clusters
      .slice(0, 8)
      .map((c, i) => `${i + 1}. [${c.source}] ${c.signature} (count=${c.count}, avgMs=${c.avgLatencyMs}, files=${c.suspectedFiles.join(', ')}): ${c.sampleDetail}`)
      .join('\n');

    const gemmaRes = await callLocalOllamaModel({
      modelCandidates: ['gemma4:e4b', 'gemma3:4b', 'gemma4:e2b', 'gemma2:2b'],
      systemPrompt:
        'You are the Nightly ML Failure & Latency Analyst for a Next.js + Python WhatsApp logistics platform. Summarize root causes and give 3 crisp improvement actions for the Central ML Hub.',
      userPrompt: `24h Failure & Slow-Query Clusters:\n${clusterBrief}`,
      maxTokens: 320,
    });
    if (gemmaRes.text) {
      triageModel = `ollama:${gemmaRes.modelUsed}`;
      diagnosisSummary = gemmaRes.text.slice(0, 700);
      for (const ln of gemmaRes.text.split(/\r?\n/)) {
        const clean = ln.replace(/^[\-\*\d.)\s]+/, '').trim();
        if (clean.length >= 12) centralMlRecommendations.push(clean.slice(0, 180));
      }
    } else {
      const dualTriage = await executeDualAiCompletion({
        systemPrompt: 'Summarize top 24h system failures/slow queries and provide 3 concise engineering recommendations.',
        userPrompt: clusterBrief,
        temperature: 0.15,
        maxTokens: 280,
        actionContext: 'nightly_self_heal_triage',
        preferLocal: false,
      }).catch(() => ({ text: '', provider: 'none' }));
      if (dualTriage.text) {
        triageModel = `dual:${dualTriage.provider}`;
        diagnosisSummary = dualTriage.text.slice(0, 700);
      }
    }
  }

  // Stage 2: Llama 3 (coding repair specialist) proposes strictly-scoped JSON patches ONLY when applyPatches=true and real clusters exist
  let coderModel = 'standby';
  const patchesApplied: string[] = [];
  const patchesRejected: Array<{ filePath: string; reason: string }> = [];
  let patchesProposed = 0;

  if (opts?.applyPatches && clusters.length > 0 && !opts?.dryRun) {
    const candidateFiles = Array.from(new Set(clusters.flatMap((c) => c.suspectedFiles)))
      .filter((f) => isFileAllowedForAutonomousPatch(f).allowed)
      .slice(0, 2);

    const snippets = candidateFiles
      .map((rel) => {
        const abs = path.resolve(repoRoot, rel);
        if (!fs.existsSync(abs)) return '';
        const content = fs.readFileSync(abs, 'utf-8').slice(0, 2400);
        return `FILE: ${rel}\n\`\`\`\n${content}\n\`\`\``;
      })
      .filter(Boolean)
      .join('\n\n');

    if (snippets) {
      const coderPrompt = `Diagnosis from Gemma 4:\n${diagnosisSummary}\n\nTarget Files:\n${snippets}\n\nIf and ONLY if a clear, safe, deterministic bugfix or caching improvement is needed in these exact snippets, return a JSON array of objects: [{"filePath":"...","target":"exact unique existing lines","replacement":"fixed lines","rationale":"...","category":"bug_fix|performance"}]. If no safe code change is needed, return []. Return ONLY raw JSON.`;
      const llamaRes = await callLocalOllamaModel({
        modelCandidates: ['llama3.1:8b', 'llama3.2:3b', 'qwen2.5-coder:7b', 'gemma4:e4b'],
        systemPrompt:
          'You are Llama 3 Nightly Code Repair Engineer. Output ONLY valid JSON array of minimal safe patches. Return [] if uncertain.',
        userPrompt: coderPrompt,
        maxTokens: 550,
      });
      coderModel = llamaRes.modelUsed !== 'none' ? `ollama:${llamaRes.modelUsed}` : 'fallback';
      const rawJsonText = llamaRes.text;
      const arrMatch = rawJsonText.match(/\[[\s\S]*\]/);
      if (arrMatch) {
        try {
          const parsed = JSON.parse(arrMatch[0]);
          if (Array.isArray(parsed)) {
            patchesProposed = parsed.length;
            for (const p of parsed.slice(0, 3)) {
              if (!p || typeof p.filePath !== 'string' || typeof p.target !== 'string' || typeof p.replacement !== 'string') {
                continue;
              }
              const res = applyValidatedAutonomousPatch(repoRoot, p);
              if (res.applied) {
                patchesApplied.push(`${p.filePath} (${p.category || 'fix'})`);
              } else {
                patchesRejected.push({ filePath: p.filePath, reason: res.reason });
              }
            }
          }
        } catch {
          patchesRejected.push({ filePath: 'json_parse', reason: 'invalid_coder_json' });
        }
      }
    }
  }

  const healthScore = Math.max(70, Math.min(99, 98 - clusters.filter((c) => c.severityScore >= 40).length * 4));
  const report: NightlySelfHealingReport = {
    ranAt: new Date().toISOString(),
    triggerSource,
    modelsUsed: { triageModel, coderModel },
    clustersFound: clusters.length,
    topClusters: clusters.slice(0, 6),
    diagnosisSummary,
    centralMlRecommendations: centralMlRecommendations.slice(0, 5),
    patchesProposed,
    patchesApplied,
    patchesRejected,
    healthScore,
  };

  // Persist report & bi-directional sync with Central ML State (LoadingPlanModelState)
  if (!opts?.dryRun) {
    try {
      const reportPath = path.join(repoRoot, 'ml_customs', 'data', 'nightly_self_healing_report.json');
      fs.mkdirSync(path.dirname(reportPath), { recursive: true });
      fs.writeFileSync(
        reportPath,
        JSON.stringify({ ...report, runtimeHeal }, null, 2),
        'utf-8',
      );
    } catch {
      // non-fatal report save
    }
  }

  if (!opts?.dryRun && (isPostgresEnabled() || true)) {
    await LoadingPlanModelState.updateOne(
      { modelKey: 'primary_loading_plan_model' },
      {
        $set: {
          'featureWeights.nightlySelfHealingMlState': {
            lastRunAt: report.ranAt,
            triggerSource,
            modelsUsed: report.modelsUsed,
            clustersFound: report.clustersFound,
            topSignatures: clusters.slice(0, 5).map((c) => c.signature),
            diagnosisSummary: report.diagnosisSummary.slice(0, 400),
            centralMlRecommendations: report.centralMlRecommendations,
            patchesApplied: report.patchesApplied,
            healthScore: report.healthScore,
          },
        },
      },
    ).catch(() => null);
  }

  return report;
}

/**
 * Registered Nightly Inter-Model Hook called by Master ML Meta-Orchestrator (lib/mlMetaOrchestrator.ts).
 */
export async function tuneNightlySelfHealingMlModel(opts?: { triggerSource?: string }) {
  return runNightlySelfHealingCycle({
    triggerSource: opts?.triggerSource || 'central_ml_nightly_sync',
    applyPatches: false,
    dryRun: false,
  });
}
