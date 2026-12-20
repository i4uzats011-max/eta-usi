'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { Cpu, Database, Layers, PieChart, RefreshCw, ShieldCheck, Zap } from 'lucide-react';

interface ProviderSlice {
  key: string;
  label: string;
  category: 'local' | 'external';
  color: string;
  calls: number;
  success: number;
  errors: number;
  sharePct: number;
  successRatePct: number;
  avgLatencyMs: number;
}

interface PivotRow {
  pivotKey: string;
  provider: string;
  providerLabel: string;
  category: 'local' | 'external';
  keySlot: string;
  model: string;
  totalCalls: number;
  successCalls: number;
  errorCalls: number;
  successRatePct: number;
  sharePct: number;
  avgLatencyMs: number;
  topActions: string[];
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
}: {
  title: string;
  subtitle: string;
  slices: Array<{ label: string; value: number; pct: number; color: string }>;
  centerPrimary: string;
  centerSub: string;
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
                    />
                  );
                })}
          </svg>
          <div className="absolute inset-0 flex flex-col items-center justify-center text-center px-3">
            <div className="text-lg font-black text-white leading-tight">{centerPrimary}</div>
            <div className="text-[10px] text-slate-400">{centerSub}</div>
          </div>
        </div>

        <div className="flex-1 w-full space-y-2">
          {slices.length === 0 ? (
            <div className="text-xs text-slate-500">No AI calls recorded in this time window yet.</div>
          ) : (
            slices.map((s) => (
              <div key={s.label} className="space-y-1">
                <div className="flex items-center justify-between text-xs">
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
              </div>
            ))
          )}
        </div>
      </div>
    </div>
  );
}

export default function DeveloperAiUsagePivotPanel() {
  const [range, setRange] = useState<'24h' | '7d' | '30d' | 'all'>('7d');
  const [pivotView, setPivotView] = useState<'provider_key' | 'action' | 'live_keys'>('provider_key');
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
  };
  const providerPie: ProviderSlice[] = Array.isArray(data?.providerPie) ? data.providerPie : [];
  const pivotByProviderKey: PivotRow[] = Array.isArray(data?.pivotByProviderKey) ? data.pivotByProviderKey : [];
  const pivotByAction: ActionPivotRow[] = Array.isArray(data?.pivotByAction) ? data.pivotByAction : [];
  const liveKeyPool = data?.liveKeyPool || {
    usageCeilingPct: 80,
    l1CacheHitCount: 0,
    redisCacheHitCount: 0,
    redisConnected: false,
    configuredKeyCounts: {},
    slots: [],
  };
  const liveSlots: KeySlotRow[] = Array.isArray(liveKeyPool.slots) ? liveKeyPool.slots : [];

  const localVsCloudSlices = [
    { label: 'Local AI (Gemma 4 / Llama 3 / Ollama)', value: summary.localCalls, pct: summary.localPct, color: '#10b981' },
    { label: 'External Cloud APIs (NVIDIA / Groq / Gemini / Claude)', value: summary.externalCalls, pct: summary.externalPct, color: '#3b82f6' },
  ];

  const providerSlices = providerPie.map((p) => ({
    label: p.label,
    value: p.calls,
    pct: p.sharePct,
    color: p.color,
  }));

  // Proactive Anomaly Alerts computed live from error rate, key cooldowns, and 80% cap usage
  const anomalyAlerts: Array<{ level: 'warn' | 'crit'; text: string }> = [];
  if (!liveKeyPool.ollamaAvailable) {
    anomalyAlerts.push({ level: 'crit', text: 'Local Ollama (Gemma 4 / Llama 3) is currently unreachable — check ollama service on VPS.' });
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
      text: `Elevated AI error rate detected (${(100 - summary.overallSuccessPct).toFixed(1)}% errors in ${range}) — review Provider × Key Pivot below.`,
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
      {/* Header & Range Selector */}
      <div className="rounded-2xl bg-slate-900 border border-slate-800 p-4 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-base font-black text-white flex items-center gap-2">
            <Cpu className="w-5 h-5 text-emerald-400" />
            AI Usage Analytics: Local (Gemma 4 / Llama 3) vs External APIs Pivot & Pie Charts
          </h2>
          <p className="text-xs text-slate-400">
            सभी AI मॉडल्स, NVIDIA/Gemini/Groq कीज़, लोकल Ollama और Redis कैशिंग का लाइव प्रतिशत व पिवट टेबल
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
          <div className="text-[11px] text-emerald-400 mt-1">{summary.overallSuccessPct}% Success</div>
        </div>
        <div className="rounded-2xl bg-slate-900 border border-emerald-500/30 p-4">
          <div className="text-[11px] text-emerald-300 font-semibold">Local AI (Gemma 4 / Ollama)</div>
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

      {/* Dual Pie Charts */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <SvgDonutChart
          title="Local AI vs External Cloud APIs"
          subtitle="लोकल VPS (Gemma 4 / Llama 3) बनाम बाहरी APIs का प्रतिशत अनुपात"
          slices={localVsCloudSlices}
          centerPrimary={`${summary.localPct}%`}
          centerSub="Local Share"
        />
        <SvgDonutChart
          title="All Providers Share Breakdown"
          subtitle="NVIDIA, Groq, Gemini, Claude, xAI और Ollama का अलग-अलग प्रतिशत"
          slices={providerSlices}
          centerPrimary={`${summary.totalCalls}`}
          centerSub="Total Calls"
        />
      </div>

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
              Provider × Key × Model Pivot ({pivotByProviderKey.length})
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
            Local Ollama Models Installed: Gemma 4 (e4b), Llama 3.1 (8b), Nomic Embed
          </span>
        </div>

        {/* Pivot 1: Provider × Key × Model */}
        {pivotView === 'provider_key' && (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-950/70 text-slate-400 uppercase text-[10px]">
                <tr>
                  <th className="px-4 py-2.5">Category</th>
                  <th className="px-4 py-2.5">Provider / Key Slot</th>
                  <th className="px-4 py-2.5">Model</th>
                  <th className="px-4 py-2.5 text-right">Calls</th>
                  <th className="px-4 py-2.5 text-right">% Share</th>
                  <th className="px-4 py-2.5 text-right">Success %</th>
                  <th className="px-4 py-2.5 text-right">Errors</th>
                  <th className="px-4 py-2.5 text-right">Avg Latency</th>
                  <th className="px-4 py-2.5">Top Features / Groups</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/80">
                {pivotByProviderKey.length === 0 ? (
                  <tr>
                    <td colSpan={9} className="px-4 py-8 text-center text-slate-500">
                      इस समय अवधि में अभी कोई AI लॉग नहीं मिला।
                    </td>
                  </tr>
                ) : (
                  pivotByProviderKey.map((r) => (
                    <tr key={r.pivotKey} className="hover:bg-slate-800/40">
                      <td className="px-4 py-2.5">
                        <span
                          className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${
                            r.category === 'local'
                              ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/30'
                              : 'bg-blue-500/20 text-blue-300 border border-blue-500/30'
                          }`}
                        >
                          {r.category === 'local' ? 'LOCAL AI' : 'CLOUD API'}
                        </span>
                      </td>
                      <td className="px-4 py-2.5 font-semibold text-white">
                        <div>{r.providerLabel}</div>
                        <div className="text-[10px] text-slate-400">{r.keySlot}</div>
                      </td>
                      <td className="px-4 py-2.5 font-mono text-cyan-300">{r.model}</td>
                      <td className="px-4 py-2.5 text-right font-bold text-white">{r.totalCalls}</td>
                      <td className="px-4 py-2.5 text-right font-mono text-emerald-300">{r.sharePct}%</td>
                      <td className="px-4 py-2.5 text-right font-mono text-slate-200">{r.successRatePct}%</td>
                      <td className="px-4 py-2.5 text-right font-mono text-rose-400">{r.errorCalls}</td>
                      <td className="px-4 py-2.5 text-right font-mono text-slate-300">{r.avgLatencyMs} ms</td>
                      <td className="px-4 py-2.5 text-[11px] text-slate-400">{r.topActions.join(', ')}</td>
                    </tr>
                  ))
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
                  <th className="px-4 py-2.5 text-right">Success %</th>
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
