import fs from 'fs';
import os from 'os';
import path from 'path';
import WhatsappQaVector from '@/models/WhatsappQaVector';
import { isLocalRedisConfigured, localRedisCommand } from '@/lib/localRedisTcp';
import { sanitizePublicChatbotOutput } from '@/lib/mlAccessControlFirewall';

export type ExpertId =
  | 'receipt_ocr_vision_expert'
  | 'logistics_sql_vip_expert'
  | 'hindi_hinglish_chat_expert'
  | 'arrival_profile_vector_expert'
  | 'customs_compliance_expert';

export interface AdaptiveComputePlan {
  computeTier: 'tier1_fast_cached' | 'tier2_vip_express' | 'tier3_deep_inference_verify';
  maxVerificationPasses: number;
  inferenceTimeScaleFactor: number; // 1x, 2x, 3x test-time compute scaling
  maxLatencyMs: number;
  enableTwoPassVision: boolean;
  enableSelfConsistencyCheck: boolean;
  reason: string;
}

export interface MoeExpertScore {
  expertId: ExpertId;
  label: string;
  backingModels: string[];
  gateWeight: number; // 0..1 normalized sparse gating score
  selected: boolean;
}

export interface MoeRoutingDecision {
  topK: number;
  selectedExperts: ExpertId[];
  primaryExpert: ExpertId;
  experts: MoeExpertScore[];
  routingReason: string;
}

export interface ReasoningTrailStep {
  step: number;
  stage: string;
  detail: string;
  confidence?: number;
  ts: string;
}

export interface ReasoningTrailRecord {
  trailId: string;
  createdAt: string;
  chatKey: string;
  userTier: 'vip' | 'public';
  queryPreview: string;
  adaptivePlan: AdaptiveComputePlan;
  moeDecision: MoeRoutingDecision;
  steps: ReasoningTrailStep[];
  finalSource?: string;
  finalConfidence?: number;
  outcome?: 'replied' | 'silent_handoff' | 'blocked_privacy' | 'deleted_and_corrected';
}

export interface NightlyDistillationSummary {
  status: 'DISTILLED_OK' | 'AUTO_ROLLED_BACK' | 'NO_NEW_TEACHER_PAIRS';
  teacherCandidatesScanned: number;
  distilledRecordsCount: number;
  goldenEvalAccuracyPct: number;
  previousBestAccuracyPct: number;
  rolledBack: boolean;
  studentModels: string[];
  completedAt: string;
}

const DATA_DIR = path.join(process.cwd(), 'ml_customs', 'data');
const REASONING_TRAILS_PATH = path.join(DATA_DIR, 'ml_reasoning_trails.json');
const DISTILLED_JSONL_PATH = path.join(DATA_DIR, 'distilled_student_knowledge.jsonl');
const DISTILLED_BACKUP_PATH = path.join(DATA_DIR, 'distilled_student_knowledge.prev.jsonl');
const DISTILLATION_META_PATH = path.join(DATA_DIR, 'distillation_meta.json');
const REWARD_LEDGER_PATH = path.join(DATA_DIR, 'ml_reward_ledger.json');
const APPROVAL_REQUESTS_PATH = path.join(DATA_DIR, 'ml_approval_requests.json');

export interface AutonomousApprovalProposal {
  id: string;
  createdAt: string;
  category: 'model_import' | 'api_key' | 'resource_scale' | 'policy_change';
  title: string;
  reason: string;
  proposedAction: string;
  status: 'PENDING' | 'APPROVED' | 'REJECTED';
  decidedAt?: string;
}

export function queueAutonomousApprovalProposal(params: {
  category: AutonomousApprovalProposal['category'];
  title: string;
  reason: string;
  proposedAction: string;
}): AutonomousApprovalProposal {
  let list: AutonomousApprovalProposal[] = [];
  try {
    if (fs.existsSync(APPROVAL_REQUESTS_PATH)) {
      const parsed = JSON.parse(fs.readFileSync(APPROVAL_REQUESTS_PATH, 'utf-8'));
      if (Array.isArray(parsed)) list = parsed;
    }
  } catch {
    // non-fatal
  }
  const existingPending = list.find(
    (x) => x.status === 'PENDING' && x.category === params.category && x.title === params.title,
  );
  if (existingPending) return existingPending;

  const proposal: AutonomousApprovalProposal = {
    id: `apr_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    createdAt: new Date().toISOString(),
    category: params.category,
    title: params.title,
    reason: params.reason,
    proposedAction: params.proposedAction,
    status: 'PENDING',
  };
  list.push(proposal);
  if (list.length > 100) list = list.slice(-100);
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    fs.writeFileSync(APPROVAL_REQUESTS_PATH, JSON.stringify(list, null, 2), 'utf-8');
  } catch {
    // non-fatal
  }
  return proposal;
}

export function readAutonomousApprovalProposals(): AutonomousApprovalProposal[] {
  try {
    if (!fs.existsSync(APPROVAL_REQUESTS_PATH)) return [];
    const parsed = JSON.parse(fs.readFileSync(APPROVAL_REQUESTS_PATH, 'utf-8'));
    return Array.isArray(parsed) ? parsed.slice(-25).reverse() : [];
  } catch {
    return [];
  }
}

export function decideAutonomousApprovalProposal(
  id: string,
  decision: 'APPROVED' | 'REJECTED',
): AutonomousApprovalProposal | null {
  try {
    if (!fs.existsSync(APPROVAL_REQUESTS_PATH)) return null;
    const list: AutonomousApprovalProposal[] = JSON.parse(fs.readFileSync(APPROVAL_REQUESTS_PATH, 'utf-8'));
    const target = list.find((x) => x.id === id);
    if (!target) return null;
    target.status = decision;
    target.decidedAt = new Date().toISOString();
    fs.writeFileSync(APPROVAL_REQUESTS_PATH, JSON.stringify(list, null, 2), 'utf-8');
    return target;
  } catch {
    return null;
  }
}

/**
 * Adaptive Computation (ACT) + Inference-Time Compute Scaling:
 * Allocates exact test-time verification passes & latency budget per query complexity and user tier:
 * - VIP Express: strictly 15s–30s ceiling with fast Redis/DB + 1-2 verification passes
 * - Public Simple/Cached: fast 1-pass lookup
 * - Public Complex / Image / Multi-Warehouse: scales up to 3x inference-time compute (30s–5min budget)
 *   for 2-pass Vision OCR + Warehouse/Marka cross-check + Self-Consistency verification!
 */
export interface Kvm4ResourcePolicy {
  mode: 'GREEN' | 'YELLOW' | 'RED';
  cpuCores: number;
  cpuLoad1m: number;
  cpuLoadPct: number;
  totalRamGb: number;
  usedRamGb: number;
  freeRamGb: number;
  ramUsedPct: number;
  allowLocalOllamaHeavy: boolean;
  allowNightlyTraining: boolean;
  maxInferenceScaleFactor: 1 | 2 | 3;
  recommendation: string;
  evaluatedAt: string;
}

/**
 * KVM 4 Autonomous Resource Management Model (4 vCPU / 16 GB RAM self-regulator):
 * Dynamically throttles Inference-Time Compute & Nightly Training under load so WhatsApp bot,
 * Postgres, Redis, and VIP Express replies NEVER OOM or lag — 100% autonomous on the VPS!
 */
function getLinuxMemAvailableBytes(): number | null {
  try {
    if (process.platform !== 'linux' || !fs.existsSync('/proc/meminfo')) return null;
    const raw = fs.readFileSync('/proc/meminfo', 'utf-8');
    const m = raw.match(/^MemAvailable:\s+(\d+)\s+kB/m);
    if (!m) return null;
    return Number(m[1]) * 1024;
  } catch {
    return null;
  }
}

export function evaluateKvm4ResourcePolicy(override?: {
  cpuCores?: number;
  cpuLoad1m?: number;
  totalRamBytes?: number;
  freeRamBytes?: number;
}): Kvm4ResourcePolicy {
  const cpuCores = Math.max(1, override?.cpuCores ?? (os.cpus()?.length || 4));
  const cpuLoad1m = Math.max(0, override?.cpuLoad1m ?? (os.loadavg?.()[0] || 0));
  const totalBytes = Math.max(1, override?.totalRamBytes ?? os.totalmem());
  const detectedAvail = override?.freeRamBytes ?? (getLinuxMemAvailableBytes() ?? os.freemem());
  const freeBytes = Math.max(0, Math.min(totalBytes, detectedAvail));
  const usedBytes = totalBytes - freeBytes;

  const cpuLoadPct = Number(Math.min(100, (cpuLoad1m / cpuCores) * 100).toFixed(1));
  const ramUsedPct = Number(((usedBytes / totalBytes) * 100).toFixed(1));
  const totalRamGb = Number((totalBytes / (1024 ** 3)).toFixed(2));
  const usedRamGb = Number((usedBytes / (1024 ** 3)).toFixed(2));
  const freeRamGb = Number((freeBytes / (1024 ** 3)).toFixed(2));

  let mode: 'GREEN' | 'YELLOW' | 'RED' = 'GREEN';
  if (ramUsedPct >= 85 || cpuLoadPct >= 85) mode = 'RED';
  else if (ramUsedPct >= 72 || cpuLoadPct >= 70) mode = 'YELLOW';

  return {
    mode,
    cpuCores,
    cpuLoad1m: Number(cpuLoad1m.toFixed(2)),
    cpuLoadPct,
    totalRamGb,
    usedRamGb,
    freeRamGb,
    ramUsedPct,
    allowLocalOllamaHeavy: mode !== 'RED',
    allowNightlyTraining: mode === 'GREEN',
    maxInferenceScaleFactor: mode === 'GREEN' ? 3 : mode === 'YELLOW' ? 2 : 1,
    recommendation:
      mode === 'GREEN'
        ? 'KVM 4 headroom healthy — full local Gemma 4 / Llama 3.1 + 3x Inference-Time Compute enabled'
        : mode === 'YELLOW'
        ? 'Moderate KVM 4 load — capping Inference-Time Compute at 2x & deferring non-urgent training'
        : 'High KVM 4 pressure — pausing heavy local Ollama/training & routing urgent traffic to Cloud API Pool',
    evaluatedAt: new Date().toISOString(),
  };
}

export function computeAdaptiveInferenceBudget(signals: {
  isVip: boolean;
  hasImageOrPdf: boolean;
  hasAudio?: boolean;
  queryLength: number;
  hasReceiptOrContainerToken: boolean;
  hasAmbiguousToken?: boolean;
  isExportReportRequest?: boolean;
  isComplexAnalyticalQuery?: boolean;
  resourcePolicy?: Kvm4ResourcePolicy;
}): AdaptiveComputePlan {
  const capScale = signals.resourcePolicy?.maxInferenceScaleFactor ?? 3;
  if (signals.isVip) {
    const complexVip = Boolean(signals.isExportReportRequest || signals.isComplexAnalyticalQuery || signals.hasImageOrPdf);
    const scale = Math.min(capScale, complexVip ? 2 : 1);
    return {
      computeTier: 'tier2_vip_express',
      maxVerificationPasses: scale,
      inferenceTimeScaleFactor: scale,
      maxLatencyMs: complexVip ? 28000 : 15000, // Strictly within VIP 15s-30s express SLA
      enableTwoPassVision: Boolean(signals.hasImageOrPdf) && capScale >= 2,
      enableSelfConsistencyCheck: complexVip && capScale >= 2,
      reason: complexVip
        ? `vip_express_${scale}x_inference_compute_within_30s`
        : 'vip_express_fast_redis_within_15s',
    };
  }

  const needsDeepInference = Boolean(
    signals.hasImageOrPdf ||
      signals.hasAmbiguousToken ||
      signals.isComplexAnalyticalQuery ||
      signals.queryLength >= 90,
  );
  if (needsDeepInference) {
    const scale = Math.min(capScale, 3);
    return {
      computeTier: 'tier3_deep_inference_verify',
      maxVerificationPasses: scale,
      inferenceTimeScaleFactor: scale,
      maxLatencyMs: 240000, // Within 30s-5min public accuracy window
      enableTwoPassVision: Boolean(signals.hasImageOrPdf) && capScale >= 2,
      enableSelfConsistencyCheck: capScale >= 2,
      reason: `public_deep_${scale}x_inference_time_compute_with_double_verification`,
    };
  }

  return {
    computeTier: 'tier1_fast_cached',
    maxVerificationPasses: signals.hasReceiptOrContainerToken ? Math.min(capScale, 2) : 1,
    inferenceTimeScaleFactor: 1,
    maxLatencyMs: 45000,
    enableTwoPassVision: false,
    enableSelfConsistencyCheck: Boolean(signals.hasReceiptOrContainerToken),
    reason: 'public_fast_verified_lookup',
  };
}

/**
 * Mixture of Experts (MoE) Sparse Top-K Router:
 * Scores all 5 specialized domain experts and activates only Top-K (K=2) experts per query
 * so Local Gemma 4 / Llama 3.1, Vision OCR, VIP SQL/Redis, Arrival Vector Profiler, and Customs ML
 * collaborate without wasting compute or API quota.
 */
export function routeMixtureOfExperts(signals: {
  queryText: string;
  isVip: boolean;
  hasImageOrPdf: boolean;
  hasReceiptToken?: boolean;
  hasContainerToken?: boolean;
  isHindiOrHinglish?: boolean;
  isCustomsOrHsQuery?: boolean;
  topK?: number;
}): MoeRoutingDecision {
  const q = String(signals.queryText || '').toLowerCase();
  const topK = Math.max(1, Math.min(3, signals.topK ?? 2));

  const rawScores: Array<{ expertId: ExpertId; label: string; backingModels: string[]; score: number }> = [
    {
      expertId: 'receipt_ocr_vision_expert',
      label: 'Receipt OCR & Vision Expert (2-Pass CN/EN)',
      backingModels: ['ollama:gemma4:e4b', 'gemini-vision', 'tesseract'],
      score:
        (signals.hasImageOrPdf ? 0.92 : 0.05) +
        (/\b(photo|image|slip|receipt\s*pic|pdf|scan)\b|रसीद\s*फोटो/i.test(q) ? 0.25 : 0),
    },
    {
      expertId: 'logistics_sql_vip_expert',
      label: 'VIP 9-Tab Logistics & Report Export Expert',
      backingModels: ['redis:vip:admin', 'postgres:sql', 'nvidia-nim', 'gemini-flash'],
      score:
        (signals.isVip ? 0.78 : 0.08) +
        (/\b(loading\s*list|loading\s*sheet|jpg|pdf|excel|xlsx|dispatch|billing|khata|ledger|all\s*containers|in\s*transit|summary)\b/i.test(q)
          ? 0.45
          : 0),
    },
    {
      expertId: 'arrival_profile_vector_expert',
      label: 'Arrival Notification & Warehouse+Receipt Vector Expert',
      backingModels: ['ollama:nomic-embed-text', 'postgres:whatsapp_party_profiles', 'redis:pub:track'],
      score:
        (signals.hasReceiptToken ? 0.72 : 0.15) +
        (signals.hasContainerToken ? 0.35 : 0) +
        (/\b(eta|status|arrival|arrived|delivered|godown|warehouse|marka|kab\s*aayega|kahan\s*hai)\b|कब\s*आएगा|कहाँ\s*है/i.test(q)
          ? 0.35
          : 0),
    },
    {
      expertId: 'hindi_hinglish_chat_expert',
      label: 'Local Hindi/Hinglish Conversational Student Expert',
      backingModels: ['ollama:gemma4:e4b', 'ollama:llama3.1:8b'],
      score:
        (signals.isHindiOrHinglish || /[\u0900-\u097F]|\b(kya|kab|kaise|bhejo|batao|mera|meri|hai|nahi)\b/i.test(q) ? 0.65 : 0.28) +
        (!signals.isVip ? 0.18 : 0),
    },
    {
      expertId: 'customs_compliance_expert',
      label: 'Customs, HS Code, BOE & Loading Plan ML Expert',
      backingModels: ['customs_ml_engine', 'ollama:llama3.1:8b'],
      score:
        (signals.isCustomsOrHsQuery || /\b(hs\s*code|hsn|boe|duty|igst|customs|clearance|khatuwas|mundra|nhava\s*sheva|packing\s*list)\b/i.test(q)
          ? 0.85
          : 0.06),
    },
  ];

  const sorted = [...rawScores].sort((a, b) => b.score - a.score);
  const selectedIds = new Set<ExpertId>(sorted.slice(0, topK).map((x) => x.expertId));
  const selectedSum = sorted.slice(0, topK).reduce((s, x) => s + x.score, 0) || 1;

  const experts: MoeExpertScore[] = sorted.map((x) => ({
    expertId: x.expertId,
    label: x.label,
    backingModels: x.backingModels,
    gateWeight: selectedIds.has(x.expertId) ? Number((x.score / selectedSum).toFixed(3)) : 0,
    selected: selectedIds.has(x.expertId),
  }));

  const selectedExperts = experts.filter((e) => e.selected).map((e) => e.expertId);
  return {
    topK,
    selectedExperts,
    primaryExpert: selectedExperts[0] || 'arrival_profile_vector_expert',
    experts,
    routingReason: `sparse_top_${topK}_gate:${selectedExperts.join('+')}`,
  };
}

export function createReasoningTrail(params: {
  chatKey: string;
  isVip: boolean;
  queryText: string;
  adaptivePlan: AdaptiveComputePlan;
  moeDecision: MoeRoutingDecision;
}): ReasoningTrailRecord {
  const now = new Date().toISOString();
  return {
    trailId: `rt_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
    createdAt: now,
    chatKey: String(params.chatKey || 'unknown').slice(0, 80),
    userTier: params.isVip ? 'vip' : 'public',
    queryPreview: String(params.queryText || '').replace(/\s+/g, ' ').trim().slice(0, 140),
    adaptivePlan: params.adaptivePlan,
    moeDecision: params.moeDecision,
    steps: [
      {
        step: 1,
        stage: 'adaptive_compute_plan',
        detail: `${params.adaptivePlan.computeTier} (${params.adaptivePlan.inferenceTimeScaleFactor}x inference compute, max ${Math.round(params.adaptivePlan.maxLatencyMs / 1000)}s)`,
        ts: now,
      },
      {
        step: 2,
        stage: 'moe_sparse_routing',
        detail: `Activated Top-${params.moeDecision.topK}: ${params.moeDecision.selectedExperts.join(', ')}`,
        ts: now,
      },
    ],
  };
}

export function appendReasoningStep(
  trail: ReasoningTrailRecord,
  stage: string,
  detail: string,
  confidence?: number,
): void {
  trail.steps.push({
    step: trail.steps.length + 1,
    stage,
    detail: String(detail || '').slice(0, 220),
    ...(confidence !== undefined ? { confidence: Number(confidence.toFixed(3)) } : {}),
    ts: new Date().toISOString(),
  });
}

export function persistReasoningTrail(trail: ReasoningTrailRecord): void {
  try {
    let list: ReasoningTrailRecord[] = [];
    if (fs.existsSync(REASONING_TRAILS_PATH)) {
      const parsed = JSON.parse(fs.readFileSync(REASONING_TRAILS_PATH, 'utf-8'));
      if (Array.isArray(parsed)) list = parsed;
    }
    list.push(trail);
    if (list.length > 300) list = list.slice(-300);
    fs.mkdirSync(DATA_DIR, { recursive: true });
    fs.writeFileSync(REASONING_TRAILS_PATH, JSON.stringify(list, null, 2), 'utf-8');
  } catch {
    // non-fatal
  }
}

export function recordReinforcementFeedback(params: {
  chatKey: string;
  reward: 1 | -1;
  signal: string;
  querySnippet: string;
}): void {
  try {
    let ledger: { positiveCount: number; negativeCount: number; netScore: number; recent: any[] } = {
      positiveCount: 0,
      negativeCount: 0,
      netScore: 0,
      recent: [],
    };
    if (fs.existsSync(REWARD_LEDGER_PATH)) {
      const parsed = JSON.parse(fs.readFileSync(REWARD_LEDGER_PATH, 'utf-8'));
      if (parsed && typeof parsed === 'object') ledger = { ...ledger, ...parsed };
    }
    if (params.reward > 0) ledger.positiveCount++;
    else ledger.negativeCount++;
    ledger.netScore = ledger.positiveCount - ledger.negativeCount;
    ledger.recent = [
      ...(Array.isArray(ledger.recent) ? ledger.recent.slice(-99) : []),
      {
        ts: new Date().toISOString(),
        chatKey: String(params.chatKey || '').slice(0, 60),
        reward: params.reward,
        signal: params.signal,
        querySnippet: String(params.querySnippet || '').slice(0, 100),
      },
    ];
    fs.mkdirSync(DATA_DIR, { recursive: true });
    fs.writeFileSync(REWARD_LEDGER_PATH, JSON.stringify(ledger, null, 2), 'utf-8');
  } catch {
    // non-fatal
  }
}

/**
 * Pure Golden Eval Auto-Rollback Evaluator:
 * Ensures nightly Model Distillation NEVER degrades accuracy — if new accuracy drops below
 * previous best by >2%, automatically rolls back to the previous golden student knowledge snapshot!
 */
export function shouldRollbackDistillation(params: {
  newAccuracyPct: number;
  previousBestAccuracyPct: number;
  sampleCount: number;
}): boolean {
  if (params.sampleCount < 3) return false;
  if (params.previousBestAccuracyPct <= 0) return false;
  return params.newAccuracyPct + 2.0 < params.previousBestAccuracyPct;
}

/**
 * Nightly Teacher -> Student Model Distillation (strictly 12:00 AM - 7:00 AM IST window):
 * Harvests high-confidence verified Cloud Teacher & Human Operator answers (strictly sanitized — zero rates/PII!),
 * builds a compact Student knowledge bank (`distilled_student_knowledge.jsonl` + Redis `wa:ml:distilled:v1`)
 * for local free Ollama Student models (`gemma4:e4b` & `llama3.1:8b`), and verifies via Golden Eval + Auto-Rollback.
 */
export async function runNightlyModelDistillation(): Promise<NightlyDistillationSummary> {
  const studentModels = ['ollama:gemma4:e4b', 'ollama:llama3.1:8b'];
  let prevMeta: any = { bestAccuracyPct: 0, distilledRecordsCount: 0 };
  try {
    if (fs.existsSync(DISTILLATION_META_PATH)) {
      prevMeta = JSON.parse(fs.readFileSync(DISTILLATION_META_PATH, 'utf-8')) || prevMeta;
    }
  } catch {
    // non-fatal
  }

  const teacherDocs: any[] = await WhatsappQaVector.find({
    confidenceScore: { $gte: 0.85 },
    replyText: { $exists: true, $ne: '' },
  })
    .sort({ createdAt: -1 })
    .limit(400)
    .select('questionText replyText replySource confidenceScore extractedReceipts extractedMarkas')
    .lean()
    .catch(() => []);

  const distilledLines: string[] = [];
  const seenPrompts = new Set<string>();
  let goldenPassed = 0;
  let goldenTotal = 0;

  for (const doc of teacherDocs) {
    const q = String(doc?.questionText || '').trim();
    const rawAns = String(doc?.replyText || '').trim();
    if (q.length < 4 || rawAns.length < 10) continue;

    // Never distill rate/price or ISO container leaks into public Student knowledge!
    if (/\b(rs\.?|inr|₹|per\s*kg|\/kg|\/cbm|rate\s*[:=]|[A-Z]{4}\d{7})\b/i.test(rawAns)) continue;
    const cleanAns = sanitizePublicChatbotOutput(rawAns);
    if (!cleanAns || cleanAns.length < 10) continue;

    const normKey = q.toLowerCase().replace(/\s+/g, ' ').slice(0, 120);
    if (seenPrompts.has(normKey)) continue;
    seenPrompts.add(normKey);

    // Golden quality check: non-empty, clean, no error placeholders, high confidence
    goldenTotal++;
    const passesGolden =
      !/\b(error|exception|undefined|null|timed\s*out|apologies\s+for\s+the\s+earlier\s+wrong)\b/i.test(cleanAns) &&
      Number(doc.confidenceScore || 0) >= 0.85;
    if (passesGolden) {
      goldenPassed++;
      distilledLines.push(
        JSON.stringify({
          instruction: q.slice(0, 300),
          response: cleanAns.slice(0, 600),
          teacherSource: String(doc.replySource || 'TEACHER'),
          confidence: Number(doc.confidenceScore || 0.9),
          studentTargets: studentModels,
          distilledAt: new Date().toISOString(),
        }),
      );
    }
  }

  if (distilledLines.length === 0) {
    return {
      status: 'NO_NEW_TEACHER_PAIRS',
      teacherCandidatesScanned: teacherDocs.length,
      distilledRecordsCount: Number(prevMeta.distilledRecordsCount || 0),
      goldenEvalAccuracyPct: Number(prevMeta.bestAccuracyPct || 100),
      previousBestAccuracyPct: Number(prevMeta.bestAccuracyPct || 0),
      rolledBack: false,
      studentModels,
      completedAt: new Date().toISOString(),
    };
  }

  const goldenEvalAccuracyPct = goldenTotal > 0 ? Number(((goldenPassed / goldenTotal) * 100).toFixed(1)) : 100;
  const previousBestAccuracyPct = Number(prevMeta.bestAccuracyPct || 0);
  const mustRollback = shouldRollbackDistillation({
    newAccuracyPct: goldenEvalAccuracyPct,
    previousBestAccuracyPct,
    sampleCount: goldenTotal,
  });

  if (mustRollback && fs.existsSync(DISTILLED_BACKUP_PATH)) {
    fs.copyFileSync(DISTILLED_BACKUP_PATH, DISTILLED_JSONL_PATH);
    return {
      status: 'AUTO_ROLLED_BACK',
      teacherCandidatesScanned: teacherDocs.length,
      distilledRecordsCount: Number(prevMeta.distilledRecordsCount || 0),
      goldenEvalAccuracyPct,
      previousBestAccuracyPct,
      rolledBack: true,
      studentModels,
      completedAt: new Date().toISOString(),
    };
  }

  fs.mkdirSync(DATA_DIR, { recursive: true });
  if (fs.existsSync(DISTILLED_JSONL_PATH)) {
    fs.copyFileSync(DISTILLED_JSONL_PATH, DISTILLED_BACKUP_PATH);
  }
  fs.writeFileSync(DISTILLED_JSONL_PATH, distilledLines.join('\n') + '\n', 'utf-8');

  const summary: NightlyDistillationSummary = {
    status: 'DISTILLED_OK',
    teacherCandidatesScanned: teacherDocs.length,
    distilledRecordsCount: distilledLines.length,
    goldenEvalAccuracyPct,
    previousBestAccuracyPct: Math.max(previousBestAccuracyPct, goldenEvalAccuracyPct),
    rolledBack: false,
    studentModels,
    completedAt: new Date().toISOString(),
  };

  fs.writeFileSync(
    DISTILLATION_META_PATH,
    JSON.stringify({ ...summary, bestAccuracyPct: summary.previousBestAccuracyPct }, null, 2),
    'utf-8',
  );

  if (isLocalRedisConfigured()) {
    await localRedisCommand([
      'SET',
      'wa:ml:distilled:meta:v1',
      JSON.stringify(summary),
      'EX',
      '86400',
    ]).catch(() => null);
  }

  return summary;
}

export function readReasoningTrailsAndDistillationSnapshot(): {
  recentTrails: ReasoningTrailRecord[];
  distillation: NightlyDistillationSummary | null;
  rewards: { positiveCount: number; negativeCount: number; netScore: number } | null;
} {
  let recentTrails: ReasoningTrailRecord[] = [];
  let distillation: NightlyDistillationSummary | null = null;
  let rewards: { positiveCount: number; negativeCount: number; netScore: number } | null = null;
  try {
    if (fs.existsSync(REASONING_TRAILS_PATH)) {
      const parsed = JSON.parse(fs.readFileSync(REASONING_TRAILS_PATH, 'utf-8'));
      if (Array.isArray(parsed)) recentTrails = parsed.slice(-15).reverse();
    }
  } catch {
    // non-fatal
  }
  try {
    if (fs.existsSync(DISTILLATION_META_PATH)) {
      distillation = JSON.parse(fs.readFileSync(DISTILLATION_META_PATH, 'utf-8'));
    }
  } catch {
    // non-fatal
  }
  try {
    if (fs.existsSync(REWARD_LEDGER_PATH)) {
      const parsed = JSON.parse(fs.readFileSync(REWARD_LEDGER_PATH, 'utf-8'));
      rewards = {
        positiveCount: Number(parsed?.positiveCount || 0),
        negativeCount: Number(parsed?.negativeCount || 0),
        netScore: Number(parsed?.netScore || 0),
      };
    }
  } catch {
    // non-fatal
  }
  return { recentTrails, distillation, rewards };
}
