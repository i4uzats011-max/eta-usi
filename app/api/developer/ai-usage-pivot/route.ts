import fs from 'fs';
import path from 'path';
import { NextRequest, NextResponse } from 'next/server';
import { getAuthenticatedUser, isAnyAuthenticated, isDeveloperAuthenticated } from '@/lib/auth';
import { connectToDatabase } from '@/lib/mongodb';
import ApiUsageLog from '@/models/ApiUsageLog';
import { getDetailedAiKeyPoolSnapshot } from '@/lib/aiGatewayBalancer';
import {
  decideAutonomousApprovalProposal,
  evaluateKvm4ResourcePolicy,
  readAutonomousApprovalProposals,
  readReasoningTrailsAndDistillationSnapshot,
} from '@/lib/adaptiveMoeDistillationEngine';

export const dynamic = 'force-dynamic';
export const maxDuration = 30;

const AI_API_NAMES = new Set(['ollama_local', 'groq_ai', 'nvidia_nemotron', 'gemini_ai', 'claude_ai', 'xai_grok']);

function providerLabelFromApiName(
  apiName: string,
  model = '',
): { key: string; label: string; category: 'local' | 'external'; color: string } {
  const mLow = String(model || '').toLowerCase();
  if (apiName === 'ollama_local') {
    if (mLow.includes('llama')) {
      return { key: 'ollama_llama3', label: 'Local Llama 3.1 (Ollama)', category: 'local', color: '#14b8a6' };
    }
    if (mLow.includes('gemma')) {
      return { key: 'ollama_gemma4', label: 'Local Gemma 4 (Ollama)', category: 'local', color: '#10b981' };
    }
    return { key: 'ollama_other', label: 'Local Ollama (Other)', category: 'local', color: '#059669' };
  }
  switch (apiName) {
    case 'nvidia_nemotron':
      return { key: 'nvidia', label: 'NVIDIA NIM API', category: 'external', color: '#84cc16' };
    case 'groq_ai':
      return { key: 'groq', label: 'Groq Cloud API', category: 'external', color: '#f97316' };
    case 'gemini_ai':
      return { key: 'gemini', label: 'Google Gemini API', category: 'external', color: '#3b82f6' };
    case 'claude_ai':
      return { key: 'claude', label: 'Anthropic Claude API', category: 'external', color: '#a855f7' };
    case 'xai_grok':
      return { key: 'xai', label: 'xAI Grok API', category: 'external', color: '#ec4899' };
    default:
      return { key: apiName || 'other', label: apiName || 'Other AI', category: 'external', color: '#64748b' };
  }
}

function classifyErrorBucket(errMsg: string): 'rateLimit' | 'timeoutOrNetwork' | 'authOrOther' {
  const s = String(errMsg || '').toLowerCase();
  if (/429|rate\s*limit|quota|too\s*many|exhausted|cooldown/i.test(s)) return 'rateLimit';
  if (/timeout|timed\s*out|econn|enotfound|fetch\s*failed|502|503|504|network/i.test(s)) return 'timeoutOrNetwork';
  return 'authOrOther';
}

function readAutonomousLoopStatus(): Record<string, any> | null {
  try {
    const p = path.join(process.cwd(), 'ml_customs', 'data', 'vps_autonomous_loop_status.json');
    const mp = path.join(process.cwd(), 'ml_customs', 'data', 'master_recursive_ml_state.json');
    const loopObj = fs.existsSync(p) ? JSON.parse(fs.readFileSync(p, 'utf-8')) : null;
    const masterObj = fs.existsSync(mp) ? JSON.parse(fs.readFileSync(mp, 'utf-8')) : null;
    if (!loopObj && !masterObj) return null;
    return {
      ...(loopObj || {}),
      masterRecursive: masterObj
        ? {
            status: masterObj.status,
            metaDepth: masterObj.metaDepth,
            overfitRisk: masterObj.antiOverfit?.overfitRisk || 'LOW',
            regularizationApplied: Boolean(masterObj.antiOverfit?.regularizationApplied),
            clampedConfidenceThreshold: masterObj.antiOverfit?.clampedConfidenceThreshold,
            moduleCount: Array.isArray(masterObj.modules) ? masterObj.modules.length : 0,
            completedAt: masterObj.completedAt,
          }
        : null,
    };
  } catch {
    return null;
  }
}

function readPytorchTrainingStatus(): Record<string, any> | null {
  try {
    const p = path.join(process.cwd(), 'ml_customs', 'data', 'pytorch_training_status.json');
    if (!fs.existsSync(p)) return null;
    return JSON.parse(fs.readFileSync(p, 'utf-8'));
  } catch {
    return null;
  }
}

export async function GET(request: NextRequest) {
  const user = await getAuthenticatedUser(request);
  if (!user || !isAnyAuthenticated(request) || !isDeveloperAuthenticated(request)) {
    return NextResponse.json({ error: 'Developer authentication required' }, { status: 401 });
  }

  const { searchParams } = new URL(request.url);
  const range = (searchParams.get('range') || '7d').trim().toLowerCase();
  const now = Date.now();
  let since: Date | null = null;
  if (range === '24h') since = new Date(now - 24 * 3600 * 1000);
  else if (range === '7d') since = new Date(now - 7 * 24 * 3600 * 1000);
  else if (range === '30d') since = new Date(now - 30 * 24 * 3600 * 1000);

  await connectToDatabase().catch(() => null);

  const query: Record<string, any> = {
    apiName: { $in: Array.from(AI_API_NAMES) },
  };
  if (since) {
    query.createdAt = { $gte: since };
  }

  const [logs, liveKeyPool] = await Promise.all([
    ApiUsageLog.find(query)
      .sort({ createdAt: -1 })
      .limit(4000)
      .select('apiName model action status latencyMs metadata createdAt errorMessage')
      .lean()
      .catch(() => []) as Promise<any[]>,
    getDetailedAiKeyPoolSnapshot(),
  ]);

  let localCalls = 0;
  let externalCalls = 0;
  let totalSuccess = 0;
  let totalErrors = 0;

  const providerCounts = new Map<
    string,
    {
      key: string;
      label: string;
      category: 'local' | 'external';
      color: string;
      calls: number;
      success: number;
      errors: number;
      rateLimitErrors: number;
      timeoutOrNetworkErrors: number;
      authOrOtherErrors: number;
      latencySum: number;
    }
  >();

  interface PivotAgg {
    pivotKey: string;
    provider: string;
    providerLabel: string;
    category: 'local' | 'external';
    keySlot: string;
    maskedKey: string;
    model: string;
    totalCalls: number;
    successCalls: number;
    errorCalls: number;
    rateLimitErrors: number;
    timeoutOrNetworkErrors: number;
    authOrOtherErrors: number;
    latencySum: number;
    actions: Record<string, { total: number; success: number; errors: number }>;
    recentSamples: Array<{ ts: string; action: string; status: string; latencyMs: number; errorMessage: string }>;
    lastSeenAt: string;
  }

  const pivotMap = new Map<string, PivotAgg>();
  const actionMap = new Map<
    string,
    {
      action: string;
      totalCalls: number;
      localCalls: number;
      externalCalls: number;
      successCalls: number;
      errorCalls: number;
      latencySum: number;
      providers: Record<string, number>;
    }
  >();

  // Seed all configured live key slots + local Gemma 4 / Llama 3.1 so every key/model is visible & clickable even at 0 calls
  const slotMaskedByKey = new Map<string, string>();
  for (const slot of Array.isArray(liveKeyPool?.slots) ? liveKeyPool.slots : []) {
    const apiNameGuess =
      slot.provider === 'ollama'
        ? 'ollama_local'
        : slot.provider === 'nvidia'
        ? 'nvidia_nemotron'
        : slot.provider === 'gemini'
        ? 'gemini_ai'
        : slot.provider === 'groq'
        ? 'groq_ai'
        : slot.provider === 'claude'
        ? 'claude_ai'
        : slot.provider === 'xai'
        ? 'xai_grok'
        : slot.provider;
    const meta = providerLabelFromApiName(apiNameGuess, slot.model);
    const keySlot = meta.category === 'local' ? 'Local VPS' : slot.keySlot || `${meta.key.toUpperCase()} Pool`;
    const pk = `${meta.key}::${keySlot}::${slot.model}`;
    slotMaskedByKey.set(`${meta.key}::${keySlot}`, slot.maskedKey || '');
    if (!pivotMap.has(pk)) {
      pivotMap.set(pk, {
        pivotKey: pk,
        provider: meta.key,
        providerLabel: meta.label,
        category: meta.category,
        keySlot,
        maskedKey: slot.maskedKey || '',
        model: slot.model,
        totalCalls: 0,
        successCalls: 0,
        errorCalls: 0,
        rateLimitErrors: 0,
        timeoutOrNetworkErrors: 0,
        authOrOtherErrors: 0,
        latencySum: 0,
        actions: {},
        recentSamples: [],
        lastSeenAt: '',
      });
    }
  }

  for (const row of logs) {
    const apiName = String(row.apiName || '');
    const model = String(row.model || 'unknown').trim();
    const meta = providerLabelFromApiName(apiName, model);
    const isOk = row.status === 'success';
    const lat = Number(row.latencyMs || 0) || 0;
    const action = String(row.action || 'general').trim();
    const errMsg = String(row.errorMessage || row.metadata?.error || '').trim();
    const routeId = String(row.metadata?.routeId || '').trim();
    const slotMatch = routeId.match(/#(\d+)$/);
    const keySlot =
      meta.category === 'local'
        ? 'Local VPS'
        : slotMatch
        ? `${meta.key.toUpperCase()} Key #${slotMatch[1]}`
        : `${meta.key.toUpperCase()} Pool`;

    const errBucket = isOk ? null : classifyErrorBucket(errMsg);

    if (meta.category === 'local') localCalls++;
    else externalCalls++;
    if (isOk) totalSuccess++;
    else totalErrors++;

    const pAgg = providerCounts.get(meta.key) || {
      key: meta.key,
      label: meta.label,
      category: meta.category,
      color: meta.color,
      calls: 0,
      success: 0,
      errors: 0,
      rateLimitErrors: 0,
      timeoutOrNetworkErrors: 0,
      authOrOtherErrors: 0,
      latencySum: 0,
    };
    pAgg.calls++;
    if (isOk) pAgg.success++;
    else {
      pAgg.errors++;
      if (errBucket === 'rateLimit') pAgg.rateLimitErrors++;
      else if (errBucket === 'timeoutOrNetwork') pAgg.timeoutOrNetworkErrors++;
      else pAgg.authOrOtherErrors++;
    }
    pAgg.latencySum += lat;
    providerCounts.set(meta.key, pAgg);

    const pk = `${meta.key}::${keySlot}::${model}`;
    const pv = pivotMap.get(pk) || {
      pivotKey: pk,
      provider: meta.key,
      providerLabel: meta.label,
      category: meta.category,
      keySlot,
      maskedKey: slotMaskedByKey.get(`${meta.key}::${keySlot}`) || '',
      model,
      totalCalls: 0,
      successCalls: 0,
      errorCalls: 0,
      rateLimitErrors: 0,
      timeoutOrNetworkErrors: 0,
      authOrOtherErrors: 0,
      latencySum: 0,
      actions: {},
      recentSamples: [],
      lastSeenAt: '',
    };
    pv.totalCalls++;
    if (isOk) pv.successCalls++;
    else {
      pv.errorCalls++;
      if (errBucket === 'rateLimit') pv.rateLimitErrors++;
      else if (errBucket === 'timeoutOrNetwork') pv.timeoutOrNetworkErrors++;
      else pv.authOrOtherErrors++;
    }
    pv.latencySum += lat;
    const actAgg = pv.actions[action] || { total: 0, success: 0, errors: 0 };
    actAgg.total++;
    if (isOk) actAgg.success++;
    else actAgg.errors++;
    pv.actions[action] = actAgg;

    const tsIso = row.createdAt ? new Date(row.createdAt).toISOString() : '';
    if (tsIso > pv.lastSeenAt) pv.lastSeenAt = tsIso;
    if (pv.recentSamples.length < 8) {
      pv.recentSamples.push({
        ts: tsIso,
        action,
        status: isOk ? 'success' : 'error',
        latencyMs: Math.round(lat),
        errorMessage: isOk ? '' : errMsg.slice(0, 160),
      });
    }
    pivotMap.set(pk, pv);

    const act = actionMap.get(action) || {
      action,
      totalCalls: 0,
      localCalls: 0,
      externalCalls: 0,
      successCalls: 0,
      errorCalls: 0,
      latencySum: 0,
      providers: {},
    };
    act.totalCalls++;
    if (meta.category === 'local') act.localCalls++;
    else act.externalCalls++;
    if (isOk) act.successCalls++;
    else act.errorCalls++;
    act.latencySum += lat;
    act.providers[meta.key] = (act.providers[meta.key] || 0) + 1;
    actionMap.set(action, act);
  }

  const totalCalls = localCalls + externalCalls;
  const pct = (n: number, d: number) => (d > 0 ? Number(((n / d) * 100).toFixed(1)) : 0);

  const providerPie = Array.from(providerCounts.values())
    .sort((a, b) => b.calls - a.calls)
    .map((p) => ({
      ...p,
      sharePct: pct(p.calls, totalCalls),
      successRatePct: pct(p.success, p.calls),
      errorRatePct: pct(p.errors, p.calls),
      avgLatencyMs: p.calls > 0 ? Math.round(p.latencySum / p.calls) : 0,
    }));

  const pivotByProviderKey = Array.from(pivotMap.values())
    .sort((a, b) => b.totalCalls - a.totalCalls || a.providerLabel.localeCompare(b.providerLabel))
    .map((r) => ({
      pivotKey: r.pivotKey,
      provider: r.provider,
      providerLabel: r.providerLabel,
      category: r.category,
      keySlot: r.keySlot,
      maskedKey: r.maskedKey,
      model: r.model,
      totalCalls: r.totalCalls,
      successCalls: r.successCalls,
      errorCalls: r.errorCalls,
      successRatePct: pct(r.successCalls, r.totalCalls),
      errorRatePct: pct(r.errorCalls, r.totalCalls),
      sharePct: pct(r.totalCalls, totalCalls),
      avgLatencyMs: r.totalCalls > 0 ? Math.round(r.latencySum / r.totalCalls) : 0,
      errorBreakdown: {
        rateLimit: r.rateLimitErrors,
        timeoutOrNetwork: r.timeoutOrNetworkErrors,
        authOrOther: r.authOrOtherErrors,
      },
      actionBreakdown: Object.entries(r.actions)
        .sort((a, b) => b[1].total - a[1].total)
        .slice(0, 8)
        .map(([actionName, st]) => ({
          action: actionName,
          total: st.total,
          success: st.success,
          errors: st.errors,
          successPct: pct(st.success, st.total),
          errorPct: pct(st.errors, st.total),
        })),
      topActions: Object.entries(r.actions)
        .sort((a, b) => b[1].total - a[1].total)
        .slice(0, 3)
        .map(([k, v]) => `${k} (${v.total})`),
      recentSamples: r.recentSamples,
      lastSeenAt: r.lastSeenAt,
    }));

  const pivotByAction = Array.from(actionMap.values())
    .sort((a, b) => b.totalCalls - a.totalCalls)
    .map((a) => ({
      action: a.action,
      totalCalls: a.totalCalls,
      localCalls: a.localCalls,
      externalCalls: a.externalCalls,
      localPct: pct(a.localCalls, a.totalCalls),
      externalPct: pct(a.externalCalls, a.totalCalls),
      successRatePct: pct(a.successCalls, a.totalCalls),
      errorRatePct: pct(a.errorCalls, a.totalCalls),
      avgLatencyMs: a.totalCalls > 0 ? Math.round(a.latencySum / a.totalCalls) : 0,
      providers: a.providers,
    }));

  return NextResponse.json({
    success: true,
    range,
    summary: {
      totalCalls,
      localCalls,
      externalCalls,
      localPct: pct(localCalls, totalCalls),
      externalPct: pct(externalCalls, totalCalls),
      totalSuccess,
      totalErrors,
      overallSuccessPct: pct(totalSuccess, totalCalls),
      overallErrorPct: pct(totalErrors, totalCalls),
    },
    providerPie,
    pivotByProviderKey,
    pivotByAction,
    liveKeyPool,
    autonomousLoopStatus: readAutonomousLoopStatus(),
    kvm4ResourcePolicy: evaluateKvm4ResourcePolicy(),
    reasoningAndDistillation: readReasoningTrailsAndDistillationSnapshot(),
    approvalProposals: readAutonomousApprovalProposals(),
    pytorchStatus: readPytorchTrainingStatus(),
  });
}

export async function POST(request: NextRequest) {
  const user = await getAuthenticatedUser(request);
  if (!user || !isAnyAuthenticated(request) || !isDeveloperAuthenticated(request)) {
    return NextResponse.json({ error: 'Developer authentication required' }, { status: 401 });
  }
  try {
    const body = await request.json();
    const id = String(body?.id || '').trim();
    const decision = String(body?.decision || '').toUpperCase();
    if (!id || (decision !== 'APPROVED' && decision !== 'REJECTED')) {
      return NextResponse.json({ error: 'Invalid proposal id or decision' }, { status: 400 });
    }
    const updated = decideAutonomousApprovalProposal(id, decision);
    if (!updated) {
      return NextResponse.json({ error: 'Proposal not found' }, { status: 404 });
    }
    return NextResponse.json({ success: true, proposal: updated });
  } catch (err: any) {
    return NextResponse.json({ error: err?.message || 'Approval update failed' }, { status: 500 });
  }
}
