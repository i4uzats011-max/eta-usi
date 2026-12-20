import { NextRequest, NextResponse } from 'next/server';
import { getAuthenticatedUser, isAnyAuthenticated, isDeveloperAuthenticated } from '@/lib/auth';
import { connectToDatabase } from '@/lib/mongodb';
import ApiUsageLog from '@/models/ApiUsageLog';
import { getDetailedAiKeyPoolSnapshot } from '@/lib/aiGatewayBalancer';

export const dynamic = 'force-dynamic';
export const maxDuration = 30;

const AI_API_NAMES = new Set(['ollama_local', 'groq_ai', 'nvidia_nemotron', 'gemini_ai', 'claude_ai', 'xai_grok']);

function providerLabelFromApiName(apiName: string): { key: string; label: string; category: 'local' | 'external'; color: string } {
  switch (apiName) {
    case 'ollama_local':
      return { key: 'ollama', label: 'Local AI (Gemma 4 / Ollama)', category: 'local', color: '#10b981' };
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
      .limit(3500)
      .select('apiName model action status latencyMs metadata createdAt errorMessage')
      .lean()
      .catch(() => []) as Promise<any[]>,
    getDetailedAiKeyPoolSnapshot(),
  ]);

  let localCalls = 0;
  let externalCalls = 0;
  let totalSuccess = 0;
  let totalErrors = 0;

  const providerCounts = new Map<string, { key: string; label: string; category: 'local' | 'external'; color: string; calls: number; success: number; errors: number; latencySum: number }>();
  const pivotMap = new Map<
    string,
    {
      pivotKey: string;
      provider: string;
      providerLabel: string;
      category: 'local' | 'external';
      keySlot: string;
      model: string;
      totalCalls: number;
      successCalls: number;
      errorCalls: number;
      latencySum: number;
      actions: Record<string, number>;
      lastSeenAt: string;
    }
  >();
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

  for (const row of logs) {
    const apiName = String(row.apiName || '');
    const meta = providerLabelFromApiName(apiName);
    const isOk = row.status === 'success';
    const lat = Number(row.latencyMs || 0) || 0;
    const model = String(row.model || 'unknown').trim();
    const action = String(row.action || 'general').trim();
    const routeId = String(row.metadata?.routeId || '').trim();
    const slotMatch = routeId.match(/#(\d+)$/);
    const keySlot =
      meta.category === 'local'
        ? 'Local VPS'
        : slotMatch
        ? `${meta.key.toUpperCase()} Key #${slotMatch[1]}`
        : `${meta.key.toUpperCase()} Pool`;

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
      latencySum: 0,
    };
    pAgg.calls++;
    if (isOk) pAgg.success++;
    else pAgg.errors++;
    pAgg.latencySum += lat;
    providerCounts.set(meta.key, pAgg);

    const pk = `${meta.key}::${keySlot}::${model}`;
    const pv = pivotMap.get(pk) || {
      pivotKey: pk,
      provider: meta.key,
      providerLabel: meta.label,
      category: meta.category,
      keySlot,
      model,
      totalCalls: 0,
      successCalls: 0,
      errorCalls: 0,
      latencySum: 0,
      actions: {},
      lastSeenAt: '',
    };
    pv.totalCalls++;
    if (isOk) pv.successCalls++;
    else pv.errorCalls++;
    pv.latencySum += lat;
    pv.actions[action] = (pv.actions[action] || 0) + 1;
    const tsIso = row.createdAt ? new Date(row.createdAt).toISOString() : '';
    if (tsIso > pv.lastSeenAt) pv.lastSeenAt = tsIso;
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
      avgLatencyMs: p.calls > 0 ? Math.round(p.latencySum / p.calls) : 0,
    }));

  const pivotByProviderKey = Array.from(pivotMap.values())
    .sort((a, b) => b.totalCalls - a.totalCalls)
    .map((r) => ({
      pivotKey: r.pivotKey,
      provider: r.provider,
      providerLabel: r.providerLabel,
      category: r.category,
      keySlot: r.keySlot,
      model: r.model,
      totalCalls: r.totalCalls,
      successCalls: r.successCalls,
      errorCalls: r.errorCalls,
      successRatePct: pct(r.successCalls, r.totalCalls),
      sharePct: pct(r.totalCalls, totalCalls),
      avgLatencyMs: r.totalCalls > 0 ? Math.round(r.latencySum / r.totalCalls) : 0,
      topActions: Object.entries(r.actions)
        .sort((a, b) => b[1] - a[1])
        .slice(0, 3)
        .map(([k, v]) => `${k} (${v})`),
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
    },
    providerPie,
    pivotByProviderKey,
    pivotByAction,
    liveKeyPool,
  });
}
