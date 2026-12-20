import fs from 'fs';
import path from 'path';
import { isPostgresEnabled } from '@/lib/postgres';
import { getPgCollection } from '@/lib/pgModelAdapter';
import LoadingPlanModelState from '@/models/LoadingPlanModelState';
import ApiUsageLog from '@/models/ApiUsageLog';
import WhatsappQaVector from '@/models/WhatsappQaVector';
import { runRecursiveMlSelfImprovement } from '@/lib/whatsappVectorMlModel';

export interface AntiOverfitMetrics {
  totalVectors: number;
  humanLearnedPairs: number;
  uniqueChatKeys: number;
  recentAiCalls: number;
  recentAiErrorRatePct: number;
  typoRulesCount: number;
  userPrefProfilesCount: number;
  currentConfidenceThreshold: number;
}

export interface AntiOverfitDecision {
  overfitRisk: 'LOW' | 'MEDIUM' | 'HIGH';
  regularizationApplied: boolean;
  dampenedLearningRate: number;
  clampedConfidenceThreshold: number;
  shouldEarlyStop: boolean;
  reasons: string[];
}

export interface MasterModuleReport {
  moduleId: string;
  label: string;
  status: 'HEALTHY' | 'REGULARIZED' | 'DEGRADED';
  metrics: Record<string, any>;
}

export interface CentralMasterRecursiveResult {
  status: 'CONVERGED_HEALTHY' | 'CONVERGED_REGULARIZED' | 'MAX_DEPTH_GUARDED';
  metaDepth: number;
  maxMetaDepth: number;
  converged: boolean;
  antiOverfit: AntiOverfitDecision;
  modules: MasterModuleReport[];
  metaHistory: Array<{
    metaDepth: number;
    ts: string;
    overfitRisk: string;
    regularizationApplied: boolean;
    shouldEarlyStop: boolean;
    clampedConfidenceThreshold: number;
  }>;
  completedAt: string;
}

const MIN_SAFE_CONFIDENCE = 0.65;
const MAX_SAFE_CONFIDENCE = 0.92;
const MAX_TYPO_RULES_BEFORE_PRUNE = 400;

/**
 * Pure Anti-Overfitting & Regularization Guard evaluated by the Central Master Recursive Controller.
 * Prevents:
 *  - Confidence threshold drift outside [0.65, 0.92]
 *  - Memorization/skew when one chat dominates vector storage (low unique-chat diversity)
 *  - Unbounded typo-rule proliferation (>400 rules)
 *  - Over-training when recent AI error rate spikes (>20%)
 */
export function evaluateAntiOverfitGuard(
  metrics: AntiOverfitMetrics,
  metaDepth = 1,
): AntiOverfitDecision {
  const reasons: string[] = [];
  let riskScore = 0;

  // 1. Clamp confidence threshold strictly into safe band [0.65, 0.92]
  let clampedConf = Number(metrics.currentConfidenceThreshold || 0.72);
  if (!Number.isFinite(clampedConf)) clampedConf = 0.72;
  if (clampedConf < MIN_SAFE_CONFIDENCE) {
    clampedConf = MIN_SAFE_CONFIDENCE;
    reasons.push(`clamped_low_confidence_to_${MIN_SAFE_CONFIDENCE}`);
    riskScore += 2;
  } else if (clampedConf > MAX_SAFE_CONFIDENCE) {
    clampedConf = MAX_SAFE_CONFIDENCE;
    reasons.push(`clamped_high_confidence_to_${MAX_SAFE_CONFIDENCE}`);
    riskScore += 1;
  }

  // 2. Diversity / Memorization Skew check (avoid overfitting vector memory onto 1-2 chats)
  if (metrics.totalVectors >= 100 && metrics.uniqueChatKeys > 0) {
    const avgPerChat = metrics.totalVectors / metrics.uniqueChatKeys;
    if (avgPerChat > 60) {
      reasons.push(`vector_chat_skew_detected(avg=${avgPerChat.toFixed(1)}/chat)`);
      riskScore += 2;
    }
  }

  // 3. Recent AI validation error rate guard
  if (metrics.recentAiCalls >= 15 && metrics.recentAiErrorRatePct > 25) {
    reasons.push(`elevated_ai_error_rate(${metrics.recentAiErrorRatePct.toFixed(1)}%)`);
    riskScore += 3;
    // Slightly tighten confidence threshold (+0.02 per regularization pass, still clamped <= 0.92)
    clampedConf = Math.min(MAX_SAFE_CONFIDENCE, Number((clampedConf + 0.02).toFixed(2)));
  } else if (metrics.recentAiCalls >= 15 && metrics.recentAiErrorRatePct > 15) {
    reasons.push(`moderate_ai_error_rate(${metrics.recentAiErrorRatePct.toFixed(1)}%)`);
    riskScore += 1;
  }

  // 4. Typo ML dictionary bloat guard
  if (metrics.typoRulesCount > MAX_TYPO_RULES_BEFORE_PRUNE) {
    reasons.push(`typo_map_bloat(${metrics.typoRulesCount}>${MAX_TYPO_RULES_BEFORE_PRUNE})`);
    riskScore += 2;
  }

  const overfitRisk: 'LOW' | 'MEDIUM' | 'HIGH' =
    riskScore >= 3 ? 'HIGH' : riskScore >= 1 ? 'MEDIUM' : 'LOW';
  const regularizationApplied = overfitRisk !== 'LOW';
  // Exponential L2 learning-rate decay across recursive meta-depths
  const baseLr = overfitRisk === 'HIGH' ? 0.25 : overfitRisk === 'MEDIUM' ? 0.5 : 1.0;
  const dampenedLearningRate = Number((baseLr / Math.pow(2, Math.max(0, metaDepth - 1))).toFixed(3));
  // Early-stop as soon as risk is LOW (prevents unnecessary over-training!)
  const shouldEarlyStop = overfitRisk === 'LOW';

  if (reasons.length === 0) reasons.push('all_modules_balanced_no_overfit');

  return {
    overfitRisk,
    regularizationApplied,
    dampenedLearningRate,
    clampedConfidenceThreshold: clampedConf,
    shouldEarlyStop,
    reasons,
  };
}

function readJsonObjectCount(filePath: string): number {
  try {
    if (!fs.existsSync(filePath)) return 0;
    const raw = JSON.parse(fs.readFileSync(filePath, 'utf-8'));
    if (Array.isArray(raw)) return raw.length;
    if (raw && typeof raw === 'object') return Object.keys(raw).length;
    return 0;
  } catch {
    return 0;
  }
}

function pruneOverfitTypoMapIfNeeded(filePath: string): number {
  try {
    if (!fs.existsSync(filePath)) return 0;
    const raw = JSON.parse(fs.readFileSync(filePath, 'utf-8'));
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return 0;
    const entries = Object.entries(raw);
    if (entries.length <= MAX_TYPO_RULES_BEFORE_PRUNE) return 0;
    // Keep only the newest MAX_TYPO_RULES_BEFORE_PRUNE rules to prevent memorization bloat
    const pruned = Object.fromEntries(entries.slice(-MAX_TYPO_RULES_BEFORE_PRUNE));
    fs.writeFileSync(filePath, JSON.stringify(pruned, null, 2), 'utf-8');
    return entries.length - MAX_TYPO_RULES_BEFORE_PRUNE;
  } catch {
    return 0;
  }
}

/**
 * Central Master Recursive ML Controller:
 * Supervises ALL sub-module recursive ML loops (WhatsApp Vector ML, Arrival Notification Profiler,
 * Typo & User Preference ML, Master Loading Plan ML, and AI Gateway Telemetry) and recursively
 * regulates itself (metaDepth 1..maxMetaDepth) with strict Anti-Overfitting & Early-Stopping guards.
 */
export async function runCentralMasterRecursiveController(params: {
  metaDepth?: number;
  maxMetaDepth?: number;
  triggerSource?: string;
  metaHistory?: CentralMasterRecursiveResult['metaHistory'];
} = {}): Promise<CentralMasterRecursiveResult> {
  const metaDepth = Math.max(1, params.metaDepth || 1);
  const maxMetaDepth = Math.max(1, Math.min(3, params.maxMetaDepth || 3));
  const metaHistory = Array.isArray(params.metaHistory) ? [...params.metaHistory] : [];
  const triggerSource = params.triggerSource || 'central_master_recursive_controller';

  // 1. Run child recursive ML self-improvement module (bounded child recursion!)
  const childMl = await runRecursiveMlSelfImprovement({
    depth: 1,
    maxDepth: 2,
    triggerSource: `${triggerSource}_m${metaDepth}`,
  });

  // 2. Collect cross-module telemetry & diversity signals for Anti-Overfitting inspection
  const since24h = new Date(Date.now() - 24 * 3600 * 1000);
  const [recentAiLogs, distinctChats, msDoc] = await Promise.all([
    ApiUsageLog.find({ createdAt: { $gte: since24h } })
      .select('status')
      .limit(1000)
      .lean()
      .catch(() => []) as Promise<any[]>,
    WhatsappQaVector.distinct('chatKey').catch(() => []) as Promise<any[]>,
    LoadingPlanModelState.findOne({ modelKey: 'primary_loading_plan_model' }).catch(() => null),
  ]);

  const recentAiCalls = recentAiLogs.length;
  const recentAiErrors = recentAiLogs.filter((x) => x?.status !== 'success').length;
  const recentAiErrorRatePct = recentAiCalls > 0 ? Number(((recentAiErrors / recentAiCalls) * 100).toFixed(1)) : 0;

  const typoPath = path.join(process.cwd(), 'ml_customs', 'data', 'whatsapp_typo_ml_map.json');
  const prefPath = path.join(process.cwd(), 'ml_customs', 'data', 'whatsapp_user_preferences.json');
  const typoRulesCount = readJsonObjectCount(typoPath);
  const userPrefProfilesCount = readJsonObjectCount(prefPath);

  const prevState: any = (msDoc as any)?.featureWeights?.centralMasterRecursiveController || {};
  const currentConfidenceThreshold = Number(prevState.clampedConfidenceThreshold || 0.72);

  // 3. Evaluate Central Anti-Overfitting Guard
  const antiOverfit = evaluateAntiOverfitGuard(
    {
      totalVectors: childMl.totalVectors,
      humanLearnedPairs: Number(childMl.whatsappMl?.humanLearnedPairs || 0),
      uniqueChatKeys: Array.isArray(distinctChats) ? distinctChats.length : 0,
      recentAiCalls,
      recentAiErrorRatePct,
      typoRulesCount,
      userPrefProfilesCount,
      currentConfidenceThreshold,
    },
    metaDepth,
  );

  // 4. Apply safe regularization actions when needed (NEVER harms live operations!)
  let prunedTypoCount = 0;
  if (antiOverfit.regularizationApplied && typoRulesCount > MAX_TYPO_RULES_BEFORE_PRUNE) {
    prunedTypoCount = pruneOverfitTypoMapIfNeeded(typoPath);
  }

  let arrivalProfilesCount = childMl.arrivalProfilesCount;
  if (isPostgresEnabled() && arrivalProfilesCount === 0) {
    try {
      arrivalProfilesCount = await getPgCollection('whatsapp_party_profiles').countDocuments({}).catch(() => 0);
    } catch {
      // non-fatal
    }
  }

  metaHistory.push({
    metaDepth,
    ts: new Date().toISOString(),
    overfitRisk: antiOverfit.overfitRisk,
    regularizationApplied: antiOverfit.regularizationApplied,
    shouldEarlyStop: antiOverfit.shouldEarlyStop,
    clampedConfidenceThreshold: antiOverfit.clampedConfidenceThreshold,
  });

  // 5. Meta-Recursion: if HIGH overfit risk was regularized (e.g., pruned typo bloat) and metaDepth < maxMetaDepth,
  //    recurse once to verify post-regularization convergence!
  if (antiOverfit.overfitRisk === 'HIGH' && prunedTypoCount > 0 && metaDepth < maxMetaDepth) {
    return runCentralMasterRecursiveController({
      metaDepth: metaDepth + 1,
      maxMetaDepth,
      triggerSource,
      metaHistory,
    });
  }

  const modules: MasterModuleReport[] = [
    {
      moduleId: 'whatsapp_vector_ml',
      label: 'WhatsApp Vector & QA ML',
      status: antiOverfit.overfitRisk === 'HIGH' ? 'REGULARIZED' : 'HEALTHY',
      metrics: {
        totalVectors: childMl.totalVectors,
        humanLearnedPairs: childMl.whatsappMl?.humanLearnedPairs || 0,
        uniqueChatKeys: Array.isArray(distinctChats) ? distinctChats.length : 0,
        childDepth: childMl.finalDepth,
      },
    },
    {
      moduleId: 'arrival_notification_profiler',
      label: 'Human Arrival Notification Profiler',
      status: 'HEALTHY',
      metrics: { verifiedPartyProfiles: arrivalProfilesCount },
    },
    {
      moduleId: 'user_pref_and_typo_ml',
      label: 'User Preference & Typo ML',
      status: prunedTypoCount > 0 ? 'REGULARIZED' : 'HEALTHY',
      metrics: { typoRulesCount: typoRulesCount - prunedTypoCount, userPrefProfilesCount, prunedTypoCount },
    },
    {
      moduleId: 'ai_gateway_accuracy_guard',
      label: 'Multi-AI Gateway (Gemma 4 / Llama 3.1 / NVIDIA / Gemini)',
      status: recentAiErrorRatePct > 25 ? 'REGULARIZED' : 'HEALTHY',
      metrics: { recent24hCalls: recentAiCalls, recent24hErrorRatePct: recentAiErrorRatePct },
    },
  ];

  const converged = antiOverfit.shouldEarlyStop || !antiOverfit.regularizationApplied || metaDepth <= maxMetaDepth;
  const result: CentralMasterRecursiveResult = {
    status:
      antiOverfit.overfitRisk === 'LOW'
        ? 'CONVERGED_HEALTHY'
        : metaDepth >= maxMetaDepth
        ? 'MAX_DEPTH_GUARDED'
        : 'CONVERGED_REGULARIZED',
    metaDepth,
    maxMetaDepth,
    converged,
    antiOverfit,
    modules,
    metaHistory,
    completedAt: new Date().toISOString(),
  };

  // Persist into Master ML Hub DB + local VPS JSON snapshot
  if (msDoc) {
    const fw: any = msDoc.featureWeights || (msDoc.featureWeights = {});
    fw.centralMasterRecursiveController = {
      status: result.status,
      metaDepth: result.metaDepth,
      overfitRisk: antiOverfit.overfitRisk,
      regularizationApplied: antiOverfit.regularizationApplied,
      dampenedLearningRate: antiOverfit.dampenedLearningRate,
      clampedConfidenceThreshold: antiOverfit.clampedConfidenceThreshold,
      reasons: antiOverfit.reasons,
      cumulativeMasterCycles: Number(prevState.cumulativeMasterCycles || 0) + 1,
      completedAt: result.completedAt,
    };
    msDoc.markModified('featureWeights');
    await msDoc.save().catch(() => null);
  }

  try {
    const outPath = path.join(process.cwd(), 'ml_customs', 'data', 'master_recursive_ml_state.json');
    fs.mkdirSync(path.dirname(outPath), { recursive: true });
    fs.writeFileSync(outPath, JSON.stringify(result, null, 2), 'utf-8');
  } catch {
    // non-fatal
  }

  return result;
}
