'use client';

import React, { useCallback, useEffect, useState } from 'react';
import {
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Cpu,
  Database,
  Layers,
  PieChart,
  RefreshCw,
  ShieldCheck,
  XCircle,
  Zap,
} from 'lucide-react';

interface ProviderSlice {
  key: string;
  label: string;
  category: 'local' | 'external';
  color: string;
  calls: number;
  success: number;
  errors: number;
  rateLimitErrors?: number;
  timeoutOrNetworkErrors?: number;
  authOrOtherErrors?: number;
  sharePct: number;
  successRatePct: number;
  errorRatePct?: number;
  avgLatencyMs: number;
}

interface PivotActionBreakdown {
  action: string;
  total: number;
  success: number;
  errors: number;
  successPct: number;
  errorPct: number;
}

interface PivotSample {
  ts: string;
  action: string;
  status: string;
  latencyMs: number;
  errorMessage: string;
}

interface PivotRow {
  pivotKey: string;
  provider: string;
  providerLabel: string;
  category: 'local' | 'external';
  keySlot: string;
  maskedKey?: string;
  model: string;
  totalCalls: number;
  successCalls: number;
  errorCalls: number;
  successRatePct: number;
  errorRatePct?: number;
  sharePct: number;
  avgLatencyMs: number;
  errorBreakdown?: {
    rateLimit: number;
    timeoutOrNetwork: number;
    authOrOther: number;
  };
  actionBreakdown?: PivotActionBreakdown[];
  topActions: string[];
  recentSamples?: PivotSample[];
  lastSeenAt: string;
}

interface ActionPivotRow {
  action: string;
  totalCalls: number;
  localCalls: number;
  externalCalls: number;
  localPct: number;
  externalPct: number;
  successRatePct: number;
  errorRatePct?: number;
  avgLatencyMs: number;
  providers: Record<string, number>;
}

interface KeySlotRow {
  routeId: string;
  provider: string;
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
}

function SvgDonutChart({
  title,
  subtitle,
  slices,
  centerPrimary,
  centerSub,
  selectedKey,
  onSelectSlice,
}: {
  title: string;
  subtitle: string;
  slices: Array<{
    id?: string;
    label: string;
    value: number;
    pct: number;
    color: string;
    successPct?: number;
    errorPct?: number;
  }>;
  centerPrimary: string;
  centerSub: string;
  selectedKey?: string | null;
  onSelectSlice?: (id: string) => void;
}) {
  const radius = 64;
  const circumference = 2 * Math.PI * radius;
  const total = slices.reduce((s, x) => s + Math.max(0, x.value), 0);
  let cumulative = 0;

  return (
    <div className="rounded-2xl bg-slate-900 border border-slate-800 p-5 flex flex-col gap-4">
      <div>
        <h3 className="text-sm font-bold text-white flex items-center gap-2">
          <PieChart className="w-4 h-4 text-emerald-400" />
          {title}
        </h3>
        <p className="text-[11px] text-slate-400">{subtitle}</p>
      </div>

      <div className="flex flex-col sm:flex-row items-center gap-6">
        <div className="relative w-44 h-44 shrink-0">
          <svg viewBox="0 0 160 160" className="w-full h-full -rotate-90">
            <circle cx="80" cy="80" r={radius} fill="none" stroke="#1e293b" strokeWidth="22" />
            {total > 0 &&
              slices
                .filter((s) => s.value > 0)
                .map((s, idx) => {
                  const frac = s.value / total;
                  const dashLen = frac * circumference;
                  const dashOffset = -cumulative * circumference;
                  cumulative += frac;
                  return (
                    <circle
                      key={`${s.label}_${idx}`}
                      cx="80"
                      cy="80"
                      r={radius}
                      fill="none"
                      stroke={s.color}
                      strokeWidth="22"
                      strokeDasharray={`${dashLen} ${circumference - dashLen}`}
                      strokeDashoffset={dashOffset}
                      className={onSelectSlice && s.id ? 'cursor-pointer hover:opacity-80 transition' : ''}
                      onClick={() => onSelectSlice && s.id && onSelectSlice(s.id)}
                    />
                  );
                })}
          </svg>
          <div className="absolute inset-0 flex flex-col items-center justify-center text-center px-3 pointer-events-none">
            <div className="text-lg font-black text-white leading-tight">{centerPrimary}</div>
            <div className="text-[10px] text-slate-400">{centerSub}</div>
          </div>
        </div>

        <div className="flex-1 w-full space-y-2">
          {slices.length === 0 ? (
            <div className="text-xs text-slate-500">No AI calls recorded in this time window yet.</div>
          ) : (
            slices.map((s) => {
              const isSelected = Boolean(selectedKey && s.id && selectedKey === s.id);
              return (
                <button
                  key={s.label}
                  type="button"
                  onClick={() => onSelectSlice && s.id && onSelectSlice(s.id)}
                  className={`w-full text-left space-y-1 rounded-lg px-2 py-1 transition ${
                    onSelectSlice && s.id ? 'cursor-pointer hover:bg-slate-800/80' : 'cursor-default'
                  } ${isSelected ? 'bg-slate-800 ring-1 ring-emerald-500/60' : ''}`}
                >
                  <div className="flex items-center justify-between text-xs gap-2">
                    <span className="flex items-center gap-2 text-slate-200 font-semibold truncate">
                      <span className="w-2.5 h-2.5 rounded-full shrink-0" style={{ backgroundColor: s.color }} />
                      {s.label}
                    </span>
                    <span className="font-mono text-slate-300 shrink-0">
                      {s.value} ({s.pct}%)
                    </span>
                  </div>
                  <div className="h-1.5 w-full rounded-full bg-slate-800 overflow-hidden">
                    <div className="h-full rounded-full" style={{ width: `${Math.min(100, s.pct)}%`, backgroundColor: s.color }} />
                  </div>
                  {s.successPct !== undefined && s.value > 0 && (
                    <div className="flex items-center justify-between text-[10px] text-slate-400">
                      <span className="text-emerald-400">✓ Correct: {s.successPct}%</span>
                      <span className="text-rose-400">✗ Wrong/Err: {s.errorPct ?? Number((100 - s.successPct).toFixed(1))}%</span>
                    </div>
                  )}
                </button>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
}

export default function DeveloperAiUsagePivotPanel() {
  const [range, setRange] = useState<'24h' | '7d' | '30d' | 'all'>('7d');
  const [pivotView, setPivotView] = useState<'provider_key' | 'action' | 'live_keys'>('provider_key');
  const [selectedPivotKey, setSelectedPivotKey] = useState<string | null>(null);
  const [selectedProviderFilter, setSelectedProviderFilter] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [data, setData] = useState<any>(null);

  const loadData = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch(`/api/developer/ai-usage-pivot?range=${range}`, { cache: 'no-store' });
      if (!res.ok) return;
      const json = await res.json();
      if (json?.success) setData(json);
    } catch {
      // non-fatal
    } finally {
      setLoading(false);
    }
  }, [range]);

  useEffect(() => {
    loadData();
    const iv = setInterval(loadData, 15000);
    return () => clearInterval(iv);
  }, [loadData]);

  const summary = data?.summary || {
    totalCalls: 0,
    localCalls: 0,
    externalCalls: 0,
    localPct: 0,
    externalPct: 0,
    totalSuccess: 0,
    totalErrors: 0,
    overallSuccessPct: 0,
    overallErrorPct: 0,
  };
  const providerPie: ProviderSlice[] = Array.isArray(data?.providerPie) ? data.providerPie : [];
  const pivotByProviderKey: PivotRow[] = Array.isArray(data?.pivotByProviderKey) ? data.pivotByProviderKey : [];
  const pivotByAction: ActionPivotRow[] = Array.isArray(data?.pivotByAction) ? data.pivotByAction : [];
  const autonomousLoopStatus = data?.autonomousLoopStatus || null;
  const kvm4Policy = data?.kvm4ResourcePolicy || null;
  const pytorchStatus = data?.pytorchStatus || null;
  const reasoningAndDistillation = data?.reasoningAndDistillation || { recentTrails: [], distillation: null, rewards: null };
  const approvalProposals: Array<{
    id: string;
    createdAt: string;
    category: string;
    title: string;
    reason: string;
    proposedAction: string;
    status: 'PENDING' | 'APPROVED' | 'REJECTED';
  }> = Array.isArray(data?.approvalProposals) ? data.approvalProposals : [];

  const handleApprovalDecision = async (id: string, decision: 'APPROVED' | 'REJECTED') => {
    try {
      const res = await fetch('/api/developer/ai-usage-pivot', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id, decision }),
      });
      if (res.ok) loadData();
    } catch {
      // non-fatal
    }
  };
  const liveKeyPool = data?.liveKeyPool || {
    usageCeilingPct: 80,
    l1CacheHitCount: 0,
    redisCacheHitCount: 0,
    redisConnected: false,
    configuredKeyCounts: {},
    slots: [],
  };
  const liveSlots: KeySlotRow[] = Array.isArray(liveKeyPool.slots) ? liveKeyPool.slots : [];

  const visiblePivotRows = selectedProviderFilter
    ? pivotByProviderKey.filter((r) => r.provider === selectedProviderFilter)
    : pivotByProviderKey;

  const selectedProviderSlice = selectedProviderFilter
    ? providerPie.find((p) => p.key === selectedProviderFilter) || null
    : null;

  const localVsCloudSlices = [
    { label: 'Local AI (Gemma 4 / Llama 3.1 / Ollama)', value: summary.localCalls, pct: summary.localPct, color: '#10b981' },
    { label: 'External Cloud APIs (NVIDIA / Groq / Gemini / Claude)', value: summary.externalCalls, pct: summary.externalPct, color: '#3b82f6' },
  ];

  const providerSlices = providerPie.map((p) => ({
    id: p.key,
    label: p.label,
    value: p.calls,
    pct: p.sharePct,
    color: p.color,
    successPct: p.successRatePct,
    errorPct: p.errorRatePct ?? Number((100 - p.successRatePct).toFixed(1)),
  }));

  // Proactive Anomaly Alerts computed live from error rate, key cooldowns, and 80% cap usage
  const anomalyAlerts: Array<{ level: 'warn' | 'crit'; text: string }> = [];
  if (!liveKeyPool.ollamaAvailable) {
    anomalyAlerts.push({ level: 'crit', text: 'Local Ollama (Gemma 4 / Llama 3.1) is currently unreachable — check ollama service on VPS.' });
  }
  const cooledSlots = liveSlots.filter((s) => s.inCooldown && s.category === 'external');
  if (cooledSlots.length > 0) {
    anomalyAlerts.push({
      level: 'warn',
      text: `${cooledSlots.length} external API key slot(s) currently paused in circuit-breaker: ${cooledSlots.map((s) => `${s.keySlot} (${s.model})`).slice(0, 3).join(', ')}.`,
    });
  }
  const highUsageSlots = liveSlots.filter((s) => s.category === 'external' && s.rpdSafeCap > 0 && s.rpdUsed / s.rpdSafeCap >= 0.75);
  if (highUsageSlots.length > 0) {
    anomalyAlerts.push({
      level: 'warn',
      text: `Approaching 80% daily safe cap on: ${highUsageSlots.map((s) => `${s.keySlot} (${s.rpdUsed}/${s.rpdSafeCap})`).join(', ')} — spillover to local Gemma 4 is armed.`,
    });
  }
  if (summary.totalCalls >= 10 && summary.overallSuccessPct < 85) {
    anomalyAlerts.push({
      level: 'crit',
      text: `Elevated AI error rate detected (${(100 - summary.overallSuccessPct).toFixed(1)}% errors in ${range}) — click any provider/key row below to inspect its 100% accuracy breakdown.`,
    });
  }

  return (
    <div className="space-y-5">
      {/* Proactive Anomaly Alerts Banner */}
      {anomalyAlerts.length > 0 && (
        <div className="space-y-2">
          {anomalyAlerts.map((al, i) => (
            <div
              key={i}
              className={`px-4 py-2.5 rounded-xl border text-xs font-semibold flex items-center gap-2 ${
                al.level === 'crit'
                  ? 'bg-rose-950/70 border-rose-500/40 text-rose-200'
                  : 'bg-amber-950/70 border-amber-500/40 text-amber-200'
              }`}
            >
              <span>{al.level === 'crit' ? '🚨' : '⚠️'}</span>
              <span>{al.text}</span>
            </div>
          ))}
        </div>
      )}

      {/* Autonomous VPS Self-Improvement Status Pill */}
      {autonomousLoopStatus && (
        <div className="rounded-xl bg-emerald-950/40 border border-emerald-500/30 px-4 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs">
          <div className="flex items-center gap-2 text-emerald-200 font-semibold">
            <span className="w-2 h-2 rounded-full bg-emerald-400 animate-pulse" />
            <span>
              24/7 Autonomous VPS Mode Active (Nested Learning + Loop Transformation + Master Recursive Guard + 12AM Backup)
            </span>
          </div>
          <div className="text-[11px] text-emerald-300/80 font-mono">
            Last Recursive Cycle: {autonomousLoopStatus.completedAt ? new Date(autonomousLoopStatus.completedAt).toLocaleString() : 'Active'} · Depth: {autonomousLoopStatus.recursionDepth ?? 1} · Status: {autonomousLoopStatus.status || 'OK'}
            {autonomousLoopStatus.masterRecursive && (
              <>
                {' '}· Master Anti-Overfit: <strong className="text-white">{autonomousLoopStatus.masterRecursive.overfitRisk}</strong> ({autonomousLoopStatus.masterRecursive.moduleCount} ML modules)
              </>
            )}
          </div>
        </div>
      )}

      {/* KVM 4 Resource Manager + Distillation + Reward + Approval Queue Strip */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-3">
        {kvm4Policy && (
          <div className={`rounded-2xl bg-slate-900 border p-4 ${
            kvm4Policy.mode === 'GREEN' ? 'border-emerald-500/30' : kvm4Policy.mode === 'YELLOW' ? 'border-amber-500/40' : 'border-rose-500/50'
          }`}>
            <div className="flex items-center justify-between text-xs font-bold">
              <span className="text-slate-300">KVM 4 Autonomous Resource Manager</span>
              <span className={`px-2 py-0.5 rounded-full text-[10px] font-black ${
                kvm4Policy.mode === 'GREEN' ? 'bg-emerald-500/20 text-emerald-300' : kvm4Policy.mode === 'YELLOW' ? 'bg-amber-500/20 text-amber-300' : 'bg-rose-500/20 text-rose-300'
              }`}>
                {kvm4Policy.mode} · {kvm4Policy.maxInferenceScaleFactor}x Compute
              </span>
            </div>
            <div className="mt-2 grid grid-cols-2 gap-2 text-xs font-mono">
              <div className="rounded-lg bg-slate-950/70 px-2.5 py-1.5">
                <div className="text-[10px] text-slate-400">CPU ({kvm4Policy.cpuCores} vCPU)</div>
                <div className="text-sm font-black text-white">{kvm4Policy.cpuLoadPct}%</div>
              </div>
              <div className="rounded-lg bg-slate-950/70 px-2.5 py-1.5">
                <div className="text-[10px] text-slate-400">RAM ({kvm4Policy.usedRamGb}/{kvm4Policy.totalRamGb} GB)</div>
                <div className="text-sm font-black text-white">{kvm4Policy.ramUsedPct}%</div>
              </div>
            </div>
            <div className="text-[10px] text-slate-400 mt-2">{kvm4Policy.recommendation}</div>
          </div>
        )}

        <div className="rounded-2xl bg-slate-900 border border-cyan-500/30 p-4">
          <div className="text-xs font-bold text-cyan-300">Nightly Model Distillation &amp; Reward Score (12AM–7AM IST)</div>
          <div className="mt-2 grid grid-cols-2 gap-2 text-xs font-mono">
            <div className="rounded-lg bg-slate-950/70 px-2.5 py-1.5">
              <div className="text-[10px] text-slate-400">Distilled Student Pairs</div>
              <div className="text-sm font-black text-white">
                {reasoningAndDistillation?.distillation?.distilledRecordsCount ?? 0}
              </div>
            </div>
            <div className="rounded-lg bg-slate-950/70 px-2.5 py-1.5">
              <div className="text-[10px] text-slate-400">Golden Eval / Rewards</div>
              <div className="text-sm font-black text-emerald-300">
                {reasoningAndDistillation?.distillation?.goldenEvalAccuracyPct ?? 100}% · +{reasoningAndDistillation?.rewards?.positiveCount ?? 0}/-{reasoningAndDistillation?.rewards?.negativeCount ?? 0}
              </div>
            </div>
          </div>
          <div className="text-[10px] text-slate-400 mt-2">
            Teachers (Cloud/Human) → Local Students (Gemma 4 / Llama 3.1) · Auto-Rollback Protected
          </div>
        </div>

        <div className="rounded-2xl bg-slate-900 border border-purple-500/30 p-4">
          <div className="flex items-center justify-between text-xs font-bold text-purple-300">
            <span>Autonomous Architecture &amp; Resource Proposals</span>
            <span className="font-mono text-[10px] text-slate-400">
              {approvalProposals.filter((p) => p.status === 'PENDING').length} Pending
            </span>
          </div>
          <div className="mt-2 space-y-2 max-h-28 overflow-y-auto">
            {approvalProposals.length === 0 ? (
              <div className="text-[11px] text-slate-400">
                कोई पेंडिंग परमिशन रिक्वेस्ट नहीं — नए मॉडल/API/आर्किटेक्चर बदलाव से पहले सिस्टम यहाँ आपकी मंज़ूरी मांगेगा।
              </div>
            ) : (
              approvalProposals.slice(0, 4).map((p) => (
                <div key={p.id} className="rounded-lg bg-slate-950/80 border border-slate-800 p-2 space-y-1">
                  <div className="flex items-center justify-between gap-1 text-[11px] font-bold text-white">
                    <span className="truncate">{p.title}</span>
                    <span className={`px-1.5 py-0.5 rounded text-[9px] font-black shrink-0 ${
                      p.status === 'PENDING' ? 'bg-amber-500/20 text-amber-300' : p.status === 'APPROVED' ? 'bg-emerald-500/20 text-emerald-300' : 'bg-rose-500/20 text-rose-300'
                    }`}>{p.status}</span>
                  </div>
                  <div className="text-[10px] text-slate-400">{p.proposedAction}</div>
                  {p.status === 'PENDING' && (
                    <div className="flex items-center gap-2 pt-1">
                      <button
                        type="button"
                        onClick={() => handleApprovalDecision(p.id, 'APPROVED')}
                        className="px-2 py-0.5 rounded bg-emerald-600 hover:bg-emerald-500 text-white text-[10px] font-bold"
                      >
                        Approve
                      </button>
                      <button
                        type="button"
                        onClick={() => handleApprovalDecision(p.id, 'REJECTED')}
                        className="px-2 py-0.5 rounded bg-rose-700 hover:bg-rose-600 text-white text-[10px] font-bold"
                      >
                        Reject
                      </button>
                    </div>
                  )}
                </div>
              ))
            )}
          </div>
        </div>
      </div>

      {/* PyTorch + scikit-learn Nightly Execution History & Validation Accuracy Chart */}
      {pytorchStatus && (
        <div className="rounded-2xl bg-slate-900 border border-orange-500/30 p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <div className="text-xs font-black text-orange-300 flex items-center gap-2">
                <span>🔥 PyTorch {pytorchStatus.pytorchVersion} + scikit-learn Nightly Execution Graph (12AM–7AM IST)</span>
              </div>
              <div className="text-[11px] text-slate-400">
                Last Run: <strong className="text-white">{pytorchStatus.istLabel || new Date(pytorchStatus.completedAt).toLocaleString()}</strong> · Val Accuracy: <strong className="text-emerald-300">{pytorchStatus.valAccuracyPct}%</strong> · Epochs: {pytorchStatus.epochsRan} · Threads: {pytorchStatus.cpuThreadsUsed}/{pytorchStatus.cpuCoresDetected} vCPU · Checkpoint: <code className="text-cyan-300">{pytorchStatus.checkpointFile}</code>
              </div>
            </div>
            <span className={`px-2.5 py-0.5 rounded-full text-[10px] font-black ${
              pytorchStatus.rolledBack ? 'bg-amber-500/20 text-amber-300' : 'bg-emerald-500/20 text-emerald-300'
            }`}>
              {pytorchStatus.status} ({(pytorchStatus.history || []).length} runs logged)
            </span>
          </div>

          {Array.isArray(pytorchStatus.history) && pytorchStatus.history.length > 0 && (
            <div className="rounded-xl bg-slate-950/80 border border-slate-800 p-3">
              <div className="flex items-end gap-2 h-28 overflow-x-auto pb-1">
                {pytorchStatus.history.slice(-18).map((h: any, idx: number) => {
                  const pct = Math.max(8, Math.min(100, Number(h.valAccuracyPct || 0)));
                  return (
                    <div
                      key={`${h.ts}_${idx}`}
                      className="flex flex-col items-center justify-end min-w-[56px] h-full gap-1"
                      title={`${h.istLabel} | Val Acc: ${h.valAccuracyPct}% | Loss: ${h.finalTrainLoss} | Epochs: ${h.epochsRan} | ${h.cpuThreads}/${h.cpuCores} vCPU`}
                    >
                      <span className="text-[9px] font-mono text-emerald-300 font-bold">{h.valAccuracyPct}%</span>
                      <div className="w-7 rounded-t-md bg-slate-800 h-16 flex items-end overflow-hidden">
                        <div
                          className={`w-full rounded-t-md transition-all ${
                            h.status === 'AUTO_ROLLED_BACK' ? 'bg-amber-400' : 'bg-gradient-to-t from-orange-500 to-emerald-400'
                          }`}
                          style={{ height: `${pct}%` }}
                        />
                      </div>
                      <span className="text-[8px] font-mono text-slate-400 truncate max-w-[56px]">
                        {String(h.istLabel || '').replace(' IST', '')}
                      </span>
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </div>
      )}

      {/* Recent Auditable Reasoning Trails (Adaptive Computation + MoE Sparse Routing) */}
      {Array.isArray(reasoningAndDistillation?.recentTrails) && reasoningAndDistillation.recentTrails.length > 0 && (
        <div className="rounded-2xl bg-slate-900 border border-slate-800 p-4 space-y-2">
          <div className="text-xs font-black text-white">
            Recent AI Reasoning Trails (Adaptive Computation + MoE Top-K Routing + Verification Audit)
          </div>
          <div className="space-y-1.5 max-h-40 overflow-y-auto">
            {reasoningAndDistillation.recentTrails.slice(0, 6).map((tr: any) => (
              <div key={tr.trailId} className="rounded-lg bg-slate-950/70 border border-slate-800 px-3 py-2 text-[11px] flex flex-wrap items-center justify-between gap-2">
                <div className="min-w-0">
                  <span className="font-bold text-white">{tr.chatKey}</span>
                  <span className="text-slate-400"> · &ldquo;{tr.queryPreview}&rdquo;</span>
                </div>
                <div className="flex items-center gap-2 font-mono text-[10px] shrink-0">
                  <span className="px-1.5 py-0.5 rounded bg-cyan-500/15 text-cyan-300">
                    MoE: {tr.moeDecision?.primaryExpert}
                  </span>
                  <span className="px-1.5 py-0.5 rounded bg-purple-500/15 text-purple-300">
                    {tr.adaptivePlan?.inferenceTimeScaleFactor}x Compute
                  </span>
                  <span className="px-1.5 py-0.5 rounded bg-emerald-500/15 text-emerald-300">
                    {tr.outcome} ({Math.round((tr.finalConfidence || 0) * 100)}%)
                  </span>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Header & Range Selector */}
      <div className="rounded-2xl bg-slate-900 border border-slate-800 p-4 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-base font-black text-white flex items-center gap-2">
            <Cpu className="w-5 h-5 text-emerald-400" />
            AI Usage Analytics: Local (Gemma 4 / Llama 3.1) vs External APIs Pivot &amp; Click-to-Inspect Accuracy
          </h2>
          <p className="text-xs text-slate-400">
            किसी भी मॉडल, NVIDIA/Gemini/Groq Key या प्रतिशत पर क्लिक करें — उस मॉडल के 100% कॉल्स में से कितने % सही और कितने % गलत/एरर हुए तुरंत देखें
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {(['24h', '7d', '30d', 'all'] as const).map((r) => (
            <button
              key={r}
              type="button"
              onClick={() => setRange(r)}
              className={`px-3 py-1.5 rounded-xl text-xs font-bold transition ${
                range === r ? 'bg-emerald-600 text-white' : 'bg-slate-800 text-slate-300 hover:bg-slate-700'
              }`}
            >
              {r === '24h' ? '24 Hours' : r === '7d' ? '7 Days' : r === '30d' ? '30 Days' : 'All Time'}
            </button>
          ))}
          <button
            type="button"
            onClick={loadData}
            className="px-3 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-bold flex items-center gap-1.5"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            Refresh
          </button>
        </div>
      </div>

      {/* Top KPI Cards */}
      <div className="grid grid-cols-2 lg:grid-cols-5 gap-3">
        <div className="rounded-2xl bg-slate-900 border border-slate-800 p-4">
          <div className="text-[11px] text-slate-400 font-semibold">Total AI Calls</div>
          <div className="text-2xl font-black text-white mt-1">{summary.totalCalls}</div>
          <div className="text-[11px] mt-1 flex items-center gap-2">
            <span className="text-emerald-400">{summary.overallSuccessPct}% OK</span>
            <span className="text-rose-400">{summary.overallErrorPct ?? Number((100 - summary.overallSuccessPct).toFixed(1))}% Err</span>
          </div>
        </div>
        <div className="rounded-2xl bg-slate-900 border border-emerald-500/30 p-4">
          <div className="text-[11px] text-emerald-300 font-semibold">Local AI (Gemma 4 / Llama 3.1)</div>
          <div className="text-2xl font-black text-emerald-400 mt-1">{summary.localPct}%</div>
          <div className="text-[11px] text-slate-400 mt-1">{summary.localCalls} free unlimited calls</div>
        </div>
        <div className="rounded-2xl bg-slate-900 border border-blue-500/30 p-4">
          <div className="text-[11px] text-blue-300 font-semibold">External Cloud APIs</div>
          <div className="text-2xl font-black text-blue-400 mt-1">{summary.externalPct}%</div>
          <div className="text-[11px] text-slate-400 mt-1">{summary.externalCalls} calls across pool</div>
        </div>
        <div className="rounded-2xl bg-slate-900 border border-amber-500/30 p-4">
          <div className="text-[11px] text-amber-300 font-semibold flex items-center gap-1">
            <Zap className="w-3.5 h-3.5" />
            Redis + L1 FAQ Cache Hits
          </div>
          <div className="text-2xl font-black text-amber-300 mt-1">
            {(liveKeyPool.redisCacheHitCount || 0) + (liveKeyPool.l1CacheHitCount || 0)}
          </div>
          <div className="text-[11px] text-slate-400 mt-1">
            Redis: {liveKeyPool.redisConnected ? 'ON' : 'L1 Only'} · Saved Quota
          </div>
        </div>
        <div className="rounded-2xl bg-slate-900 border border-purple-500/30 p-4">
          <div className="text-[11px] text-purple-300 font-semibold flex items-center gap-1">
            <ShieldCheck className="w-3.5 h-3.5" />
            Active Key Pool ({liveKeyPool.usageCeilingPct}% Safe Cap)
          </div>
          <div className="text-sm font-black text-white mt-1.5 leading-snug">
            NV:{liveKeyPool.configuredKeyCounts?.nvidia || 0} · GEM:{liveKeyPool.configuredKeyCounts?.gemini || 0} · GROQ:
            {liveKeyPool.configuredKeyCounts?.groq || 0} · OLLAMA:{liveKeyPool.configuredKeyCounts?.ollama || 0}
          </div>
          <div className="text-[10px] text-slate-400 mt-1">
            Claude:{liveKeyPool.configuredKeyCounts?.claude || 0} · xAI:{liveKeyPool.configuredKeyCounts?.xai || 0}
          </div>
        </div>
      </div>

      {/* Dual Interactive Pie Charts */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <SvgDonutChart
          title="Local AI vs External Cloud APIs"
          subtitle="लोकल VPS (Gemma 4 / Llama 3.1) बनाम बाहरी APIs का प्रतिशत अनुपात"
          slices={localVsCloudSlices}
          centerPrimary={`${summary.localPct}%`}
          centerSub="Local Share"
        />
        <SvgDonutChart
          title="All Providers & Models Share (Click Any Slice to Drill Down)"
          subtitle="Gemma 4, Llama 3.1, NVIDIA, Gemini, Groq पर क्लिक करके उसका 100% सही बनाम गलत ब्रेकडाउन देखें"
          slices={providerSlices}
          centerPrimary={`${summary.totalCalls}`}
          centerSub="Total Calls"
          selectedKey={selectedProviderFilter}
          onSelectSlice={(key) => {
            setSelectedProviderFilter((prev) => (prev === key ? null : key));
            setPivotView('provider_key');
          }}
        />
      </div>

      {/* Selected Provider Slice 100% Correct vs Wrong Banner */}
      {selectedProviderSlice && (
        <div className="rounded-2xl bg-slate-900 border border-emerald-500/40 p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <div className="text-sm font-black text-white flex items-center gap-2">
                <span className="w-3 h-3 rounded-full" style={{ backgroundColor: selectedProviderSlice.color }} />
                {selectedProviderSlice.label} — Share: {selectedProviderSlice.sharePct}% ({selectedProviderSlice.calls} calls)
              </div>
              <div className="text-xs text-slate-400">
                Out of 100% of {selectedProviderSlice.label}&apos;s own responses ({selectedProviderSlice.calls} total calls):
              </div>
            </div>
            <button
              type="button"
              onClick={() => setSelectedProviderFilter(null)}
              className="px-3 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 text-xs font-bold"
            >
              Show All Models
            </button>
          </div>

          <div className="space-y-1.5">
            <div className="flex items-center justify-between text-xs font-bold">
              <span className="text-emerald-400 flex items-center gap-1">
                <CheckCircle2 className="w-3.5 h-3.5" />
                Correct / Successful: {selectedProviderSlice.successRatePct}% ({selectedProviderSlice.success} calls)
              </span>
              <span className="text-rose-400 flex items-center gap-1">
                <XCircle className="w-3.5 h-3.5" />
                Wrong / Error / Failed: {selectedProviderSlice.errorRatePct ?? Number((100 - selectedProviderSlice.successRatePct).toFixed(1))}% ({selectedProviderSlice.errors} calls)
              </span>
            </div>
            <div className="h-3 w-full rounded-full bg-rose-500/40 overflow-hidden flex">
              <div
                className="h-full bg-emerald-500 transition-all"
                style={{ width: `${Math.min(100, selectedProviderSlice.successRatePct)}%` }}
              />
            </div>
            <div className="flex flex-wrap gap-3 text-[11px] text-slate-300 pt-1">
              <span>Rate-Limit (429): <strong className="text-amber-300">{selectedProviderSlice.rateLimitErrors || 0}</strong></span>
              <span>Timeout / Network: <strong className="text-orange-300">{selectedProviderSlice.timeoutOrNetworkErrors || 0}</strong></span>
              <span>Auth / Wrong / Other: <strong className="text-rose-300">{selectedProviderSlice.authOrOtherErrors || 0}</strong></span>
              <span>Avg Latency: <strong className="text-cyan-300">{selectedProviderSlice.avgLatencyMs} ms</strong></span>
            </div>
          </div>
        </div>
      )}

      {/* Pivot Table Mode Switcher */}
      <div className="rounded-2xl bg-slate-900 border border-slate-800 overflow-hidden">
        <div className="px-4 py-3 bg-slate-950 border-b border-slate-800 flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => setPivotView('provider_key')}
              className={`px-3 py-1.5 rounded-xl text-xs font-bold flex items-center gap-1.5 ${
                pivotView === 'provider_key' ? 'bg-emerald-600 text-white' : 'bg-slate-800 text-slate-300 hover:bg-slate-700'
              }`}
            >
              <Layers className="w-3.5 h-3.5" />
              Provider × Key × Model Pivot ({visiblePivotRows.length})
            </button>
            <button
              type="button"
              onClick={() => setPivotView('live_keys')}
              className={`px-3 py-1.5 rounded-xl text-xs font-bold flex items-center gap-1.5 ${
                pivotView === 'live_keys' ? 'bg-blue-600 text-white' : 'bg-slate-800 text-slate-300 hover:bg-slate-700'
              }`}
            >
              <ShieldCheck className="w-3.5 h-3.5" />
              Live Configured Keys &amp; 80% Limit Headroom ({liveSlots.length})
            </button>
            <button
              type="button"
              onClick={() => setPivotView('action')}
              className={`px-3 py-1.5 rounded-xl text-xs font-bold flex items-center gap-1.5 ${
                pivotView === 'action' ? 'bg-purple-600 text-white' : 'bg-slate-800 text-slate-300 hover:bg-slate-700'
              }`}
            >
              <Database className="w-3.5 h-3.5" />
              Feature / Group Pivot ({pivotByAction.length})
            </button>
          </div>
          <span className="text-[11px] text-slate-400">
            Click any row or % Share badge to inspect 100% Correct vs Wrong breakdown
          </span>
        </div>

        {/* Pivot 1: Provider × Key × Model (Interactive Click Drill-Down!) */}
        {pivotView === 'provider_key' && (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-950/70 text-slate-400 uppercase text-[10px]">
                <tr>
                  <th className="px-4 py-2.5">Category</th>
                  <th className="px-4 py-2.5">Provider / API Key</th>
                  <th className="px-4 py-2.5">Model</th>
                  <th className="px-4 py-2.5 text-right">Calls</th>
                  <th className="px-4 py-2.5 text-right">% Share (Click)</th>
                  <th className="px-4 py-2.5 text-right">Correct %</th>
                  <th className="px-4 py-2.5 text-right">Wrong / Err %</th>
                  <th className="px-4 py-2.5 text-right">Avg Latency</th>
                  <th className="px-4 py-2.5">Top Features / Groups</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/80">
                {visiblePivotRows.length === 0 ? (
                  <tr>
                    <td colSpan={9} className="px-4 py-8 text-center text-slate-500">
                      इस समय अवधि में अभी कोई AI लॉग नहीं मिला।
                    </td>
                  </tr>
                ) : (
                  visiblePivotRows.map((r) => {
                    const isExpanded = selectedPivotKey === r.pivotKey;
                    const errPct = r.errorRatePct ?? (r.totalCalls > 0 ? Number((100 - r.successRatePct).toFixed(1)) : 0);
                    return (
                      <React.Fragment key={r.pivotKey}>
                        <tr
                          onClick={() => setSelectedPivotKey(isExpanded ? null : r.pivotKey)}
                          className={`cursor-pointer transition ${
                            isExpanded ? 'bg-slate-800/80' : 'hover:bg-slate-800/40'
                          }`}
                        >
                          <td className="px-4 py-2.5">
                            <div className="flex items-center gap-1.5">
                              {isExpanded ? (
                                <ChevronDown className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                              ) : (
                                <ChevronRight className="w-3.5 h-3.5 text-slate-500 shrink-0" />
                              )}
                              <span
                                className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${
                                  r.category === 'local'
                                    ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/30'
                                    : 'bg-blue-500/20 text-blue-300 border border-blue-500/30'
                                }`}
                              >
                                {r.category === 'local' ? 'LOCAL AI' : 'CLOUD API'}
                              </span>
                            </div>
                          </td>
                          <td className="px-4 py-2.5 font-semibold text-white">
                            <div>{r.providerLabel}</div>
                            <div className="text-[10px] text-slate-400 font-mono">
                              {r.keySlot}
                              {r.maskedKey ? ` (${r.maskedKey})` : ''}
                            </div>
                          </td>
                          <td className="px-4 py-2.5 font-mono text-cyan-300">{r.model}</td>
                          <td className="px-4 py-2.5 text-right font-bold text-white">{r.totalCalls}</td>
                          <td className="px-4 py-2.5 text-right">
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg bg-emerald-500/15 border border-emerald-500/30 font-mono font-bold text-emerald-300">
                              {r.sharePct}%
                            </span>
                          </td>
                          <td className="px-4 py-2.5 text-right font-mono font-bold text-emerald-400">
                            {r.totalCalls > 0 ? `${r.successRatePct}%` : '—'}
                          </td>
                          <td className="px-4 py-2.5 text-right font-mono font-bold text-rose-400">
                            {r.totalCalls > 0 ? `${errPct}% (${r.errorCalls})` : '0'}
                          </td>
                          <td className="px-4 py-2.5 text-right font-mono text-slate-300">{r.avgLatencyMs} ms</td>
                          <td className="px-4 py-2.5 text-[11px] text-slate-400">
                            {r.topActions.length > 0 ? r.topActions.join(', ') : 'Ready / Standby'}
                          </td>
                        </tr>

                        {/* Expanded 100% Accuracy Drill-Down Drawer */}
                        {isExpanded && (
                          <tr className="bg-slate-950/90">
                            <td colSpan={9} className="px-5 py-4">
                              <div className="rounded-xl border border-slate-700/80 bg-slate-900/90 p-4 space-y-4">
                                <div className="flex flex-wrap items-center justify-between gap-2">
                                  <div>
                                    <div className="text-xs font-black text-white">
                                      100% Response Accuracy Breakdown — {r.providerLabel} · {r.keySlot} · <span className="font-mono text-cyan-300">{r.model}</span>
                                    </div>
                                    <div className="text-[11px] text-slate-400">
                                      Overall Share: <strong className="text-emerald-300">{r.sharePct}%</strong> of all AI traffic ({r.totalCalls} calls) — नीचे इस मॉडल के खुद के 100% कॉल्स का सही बनाम गलत विभाजन है:
                                    </div>
                                  </div>
                                  {r.lastSeenAt && (
                                    <span className="text-[10px] font-mono text-slate-400">
                                      Last Call: {new Date(r.lastSeenAt).toLocaleString()}
                                    </span>
                                  )}
                                </div>

                                {r.totalCalls === 0 ? (
                                  <div className="text-xs text-slate-400 py-2">
                                    यह Key/Model कॉन्फ़िगर है और स्टैंडबाय पर तैयार है, लेकिन चुनी गई अवधि ({range}) में अभी 0 कॉल्स रिकॉर्ड हुए हैं।
                                  </div>
                                ) : (
                                  <>
                                    {/* 100% Visual Split Bar */}
                                    <div className="space-y-1.5">
                                      <div className="flex items-center justify-between text-xs font-bold">
                                        <span className="text-emerald-400">
                                          ✓ सही रिस्पॉन्स (Correct / OK): {r.successRatePct}% ({r.successCalls} / {r.totalCalls})
                                        </span>
                                        <span className="text-rose-400">
                                          ✗ गलत / फेल रिस्पॉन्स (Wrong / Error): {errPct}% ({r.errorCalls} / {r.totalCalls})
                                        </span>
                                      </div>
                                      <div className="h-3.5 w-full rounded-full bg-rose-500/40 overflow-hidden flex">
                                        <div
                                          className="h-full bg-emerald-500 transition-all"
                                          style={{ width: `${Math.min(100, r.successRatePct)}%` }}
                                        />
                                      </div>
                                      <div className="grid grid-cols-3 gap-2 pt-1 text-[11px]">
                                        <div className="rounded-lg bg-slate-950/80 border border-slate-800 px-3 py-2">
                                          <div className="text-slate-400">Rate-Limit (429 / Quota)</div>
                                          <div className="text-sm font-black text-amber-300 mt-0.5">
                                            {r.errorBreakdown?.rateLimit || 0} calls
                                          </div>
                                        </div>
                                        <div className="rounded-lg bg-slate-950/80 border border-slate-800 px-3 py-2">
                                          <div className="text-slate-400">Timeout / Network</div>
                                          <div className="text-sm font-black text-orange-300 mt-0.5">
                                            {r.errorBreakdown?.timeoutOrNetwork || 0} calls
                                          </div>
                                        </div>
                                        <div className="rounded-lg bg-slate-950/80 border border-slate-800 px-3 py-2">
                                          <div className="text-slate-400">Auth / Wrong / Other</div>
                                          <div className="text-sm font-black text-rose-300 mt-0.5">
                                            {r.errorBreakdown?.authOrOther || 0} calls
                                          </div>
                                        </div>
                                      </div>
                                    </div>

                                    {/* Per-Feature Accuracy Mini-Table + Recent Samples */}
                                    <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                                      <div className="rounded-lg bg-slate-950/70 border border-slate-800 p-3">
                                        <div className="text-[11px] font-bold text-slate-300 mb-2">
                                          Feature-wise Correct vs Wrong (%)
                                        </div>
                                        <div className="space-y-1.5">
                                          {(r.actionBreakdown || []).map((ab) => (
                                            <div key={ab.action} className="flex items-center justify-between text-[11px] gap-2">
                                              <span className="font-mono text-slate-200 truncate">{ab.action} ({ab.total})</span>
                                              <span className="font-mono shrink-0">
                                                <span className="text-emerald-400">{ab.successPct}% OK</span>
                                                {' · '}
                                                <span className="text-rose-400">{ab.errorPct}% Err</span>
                                              </span>
                                            </div>
                                          ))}
                                        </div>
                                      </div>

                                      <div className="rounded-lg bg-slate-950/70 border border-slate-800 p-3">
                                        <div className="text-[11px] font-bold text-slate-300 mb-2">
                                          Recent Calls Audit ({(r.recentSamples || []).length})
                                        </div>
                                        <div className="space-y-1.5 max-h-36 overflow-y-auto">
                                          {(r.recentSamples || []).map((sp, idx) => (
                                            <div key={idx} className="text-[10px] border-b border-slate-800/70 pb-1 last:border-0">
                                              <div className="flex items-center justify-between gap-2">
                                                <span className="font-mono text-slate-300">{sp.action}</span>
                                                <span className={sp.status === 'success' ? 'text-emerald-400 font-bold' : 'text-rose-400 font-bold'}>
                                                  {sp.status.toUpperCase()} · {sp.latencyMs}ms
                                                </span>
                                              </div>
                                              {sp.errorMessage && (
                                                <div className="text-rose-300/90 truncate">{sp.errorMessage}</div>
                                              )}
                                            </div>
                                          ))}
                                        </div>
                                      </div>
                                    </div>
                                  </>
                                )}
                              </div>
                            </td>
                          </tr>
                        )}
                      </React.Fragment>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        )}

        {/* Pivot 2: Live Configured Keys & 80% Cap Headroom */}
        {pivotView === 'live_keys' && (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-950/70 text-slate-400 uppercase text-[10px]">
                <tr>
                  <th className="px-4 py-2.5">Type</th>
                  <th className="px-4 py-2.5">Key Slot (Masked)</th>
                  <th className="px-4 py-2.5">Model</th>
                  <th className="px-4 py-2.5 text-right">RPM / 80% Cap</th>
                  <th className="px-4 py-2.5 text-right">24h Daily / 80% Cap</th>
                  <th className="px-4 py-2.5 text-right">Session OK / Err</th>
                  <th className="px-4 py-2.5 text-right">Latency EMA</th>
                  <th className="px-4 py-2.5">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/80">
                {liveSlots.map((s) => (
                  <tr key={s.routeId} className="hover:bg-slate-800/40">
                    <td className="px-4 py-2.5">
                      <span
                        className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${
                          s.category === 'local'
                            ? 'bg-emerald-500/20 text-emerald-300'
                            : 'bg-blue-500/20 text-blue-300'
                        }`}
                      >
                        {s.category === 'local' ? 'LOCAL' : 'CLOUD'}
                      </span>
                    </td>
                    <td className="px-4 py-2.5">
                      <div className="font-bold text-white">{s.keySlot}</div>
                      <div className="text-[10px] font-mono text-slate-400">{s.maskedKey}</div>
                    </td>
                    <td className="px-4 py-2.5 font-mono text-cyan-300">{s.model}</td>
                    <td className="px-4 py-2.5 text-right font-mono text-slate-200">
                      {s.rpmUsed} / {s.rpmSafeCap}
                    </td>
                    <td className="px-4 py-2.5 text-right font-mono text-slate-200">
                      {s.rpdUsed} / {s.rpdSafeCap}
                    </td>
                    <td className="px-4 py-2.5 text-right font-mono">
                      <span className="text-emerald-400">{s.successCount}</span> /{' '}
                      <span className="text-rose-400">{s.failCount}</span>
                    </td>
                    <td className="px-4 py-2.5 text-right font-mono text-slate-300">{s.latencyEmaMs} ms</td>
                    <td className="px-4 py-2.5">
                      {s.inCooldown ? (
                        <span className="px-2 py-0.5 rounded bg-amber-500/20 text-amber-300 text-[10px] font-bold">
                          Paused ({s.cooldownRemainingSec}s)
                        </span>
                      ) : (
                        <span className="px-2 py-0.5 rounded bg-emerald-500/20 text-emerald-300 text-[10px] font-bold">
                          Active &amp; Ready
                        </span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {/* Pivot 3: Feature / Action / Group Breakdown */}
        {pivotView === 'action' && (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-950/70 text-slate-400 uppercase text-[10px]">
                <tr>
                  <th className="px-4 py-2.5">Feature / Group Action</th>
                  <th className="px-4 py-2.5 text-right">Total Calls</th>
                  <th className="px-4 py-2.5 text-right">Local AI</th>
                  <th className="px-4 py-2.5 text-right">External API</th>
                  <th className="px-4 py-2.5 text-right">Correct %</th>
                  <th className="px-4 py-2.5 text-right">Avg Latency</th>
                  <th className="px-4 py-2.5">Provider Mix</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/80">
                {pivotByAction.map((a) => (
                  <tr key={a.action} className="hover:bg-slate-800/40">
                    <td className="px-4 py-2.5 font-mono font-semibold text-white">{a.action}</td>
                    <td className="px-4 py-2.5 text-right font-bold text-white">{a.totalCalls}</td>
                    <td className="px-4 py-2.5 text-right font-mono text-emerald-400">
                      {a.localCalls} ({a.localPct}%)
                    </td>
                    <td className="px-4 py-2.5 text-right font-mono text-blue-400">
                      {a.externalCalls} ({a.externalPct}%)
                    </td>
                    <td className="px-4 py-2.5 text-right font-mono text-slate-200">{a.successRatePct}%</td>
                    <td className="px-4 py-2.5 text-right font-mono text-slate-300">{a.avgLatencyMs} ms</td>
                    <td className="px-4 py-2.5 text-[11px] text-slate-400">
                      {Object.entries(a.providers)
                        .map(([k, v]) => `${k}:${v}`)
                        .join(' · ')}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
