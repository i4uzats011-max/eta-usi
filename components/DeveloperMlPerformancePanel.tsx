'use client';

import React, { useState, useEffect, useCallback, useMemo } from 'react';
import {
  Chart as ChartJS,
  CategoryScale,
  LinearScale,
  PointElement,
  LineElement,
  BarElement,
  Title,
  Tooltip,
  Legend,
  Filler,
} from 'chart.js';
import { Line, Bar } from 'react-chartjs-2';
import {
  Brain,
  Cpu,
  RefreshCw,
  Clock,
  Activity,
  Zap,
  ShieldCheck,
  AlertTriangle,
  Play,
  Database,
  TrendingUp,
  Layers,
  CheckCircle2,
} from 'lucide-react';

ChartJS.register(
  CategoryScale,
  LinearScale,
  PointElement,
  LineElement,
  BarElement,
  Title,
  Tooltip,
  Legend,
  Filler
);

interface ModelCardDef {
  id: string;
  name: string;
  subtitle: string;
  schedule: string;
  defaultIters?: number;
  isAgent?: boolean;
}

const ALL_MODELS_AND_AGENTS: ModelCardDef[] = [
  {
    id: 'exception_report_ml',
    name: 'Exception Report Self-Improving ML',
    subtitle: 'Detects missing WH units, density drift & customer over-claims (L2 + Early-Stop)',
    schedule: '12:00 AM – 08:00 AM IST + 100x Baseline',
    defaultIters: 100,
  },
  {
    id: 'china_sync_process_ml',
    name: 'China Fetch Process Verification ML',
    subtitle: 'Validates China warehouse API fetch integrity during 10 AM – 8 AM calls',
    schedule: '10x Baseline + 12:00 AM – 08:00 AM IST',
    defaultIters: 10,
  },
  {
    id: 'multi_site_eta_tracking_ml',
    name: 'Multi-Website ETA Tracking & Recovery ML',
    subtitle: 'Tracks across carrier websites + LDB, tags events & recovers tracking failures',
    schedule: '12:00 AM – 08:00 AM IST + Agent Real-Time Assist',
    defaultIters: 15,
  },
  {
    id: 'master_ml_hub',
    name: 'Master ML Meta-Orchestrator Hub',
    subtitle: 'Connects all ML models & shares cross-model risk/density vectors',
    schedule: '12:00 AM – 08:00 AM IST (4x/night)',
    defaultIters: 10,
  },
  {
    id: 'loading_plan_optimizer',
    name: 'Loading Plan Optimizer ML',
    subtitle: 'Container cargo allocation, drift detection & TensorFlow/Gradient weights',
    schedule: '12:00 AM – 08:00 AM IST',
  },
  {
    id: 'clearance_hs_tax_model',
    name: 'Customs Law, Invoicing, PL & Export Tax ML',
    subtitle: 'Predicts Risk %, BIS dates, HS tariff, Dual PL/CI & China export tax (150x)',
    schedule: '12:00 AM – 08:00 AM IST + 150x Tune',
    defaultIters: 150,
  },
  {
    id: 'ai_gateway_balancer_model',
    name: 'AI Failsafe Router & Quota Balancer ML',
    subtitle: 'Dynamic multi-AI provider routing & rate-limit prediction',
    schedule: '12:00 AM – 08:00 AM IST',
    defaultIters: 50,
  },
  {
    id: 'container_status_guard',
    name: 'Container Status & Future-ETA Guard ML',
    subtitle: 'Reconciles container milestones & guards against invalid transitions',
    schedule: '12:00 AM – 08:00 AM IST',
    defaultIters: 10,
  },
  {
    id: 'public_reply_verifier',
    name: 'Public Tracking Reply Accuracy ML',
    subtitle: 'Audits & self-repairs customer tracking replies from historical outcomes',
    schedule: '12:00 AM – 08:00 AM IST',
    defaultIters: 10,
  },
  {
    id: 'audit_log_learner',
    name: 'Audit Log & User Correction Learner ML',
    subtitle: 'Learns recurring data fixes from Edit Logs across containers & receipts',
    schedule: '12:00 AM – 08:00 AM IST',
    defaultIters: 5,
  },
  {
    id: 'sales_rate_cost_ml',
    name: 'Sales Rate vs As-On-Today Cost ML',
    subtitle: 'Classifies <₹1000=KG vs ≥₹1000=CBM & validates DB rates Green/Normal/Red vs Duty+CHA+Line+Risk',
    schedule: 'On DB Save + Nightly 12AM–8AM IST (50x)',
    defaultIters: 50,
  },
  {
    id: 'ml_access_control_firewall',
    name: 'ML Access Control & Anti-Leak Policy Firewall',
    subtitle: 'Self-updating RBAC ML policy: blocks calculation math, margin %, actual containers & rate history from Public; restricts history to Sales Head & Operations Head',
    schedule: 'Real-time Chatbot Guard + Nightly 50x Policy Tuning',
    defaultIters: 50,
  },
  {
    id: 'warehouse_entry_anomaly_ml',
    name: 'Wrong Warehouse Entry & Packing Anomaly ML',
    subtitle: 'Compares Item Name + Weight + CBM against finalized container plans & historical warehouse entries & flags >=4.5% mismatches',
    schedule: 'Real-time Warehouse/Sales Load + Nightly 50x Calibration',
    defaultIters: 50,
  },
  {
    id: 'whatsapp_vector_ml',
    name: 'Local WhatsApp Web QR Multimodal Vector ML',
    subtitle: 'Local-only WhatsApp Web bot (text + image Vision): replies only at >=0.72 confidence, stays silent when unsure & passively learns from human replies',
    schedule: 'Local 24x7 Daemon (Never Vercel) + Nightly 50x Vector Tune',
    defaultIters: 50,
  },
  {
    id: 'actual_cost_sheet_ml',
    name: 'Actual Container Cost Sheet ML Trainer',
    subtitle: 'Watches Excel Actual Cost Sheets named by Container No. (ML_COST_SHEETS_PATH) & trains landed Duty/CHA/Freight cost regression',
    schedule: '24x7 Folder Watcher + Nightly 50x Calibration',
    defaultIters: 50,
  },
  {
    id: 'billing_autofill_ml',
    name: 'Billing & E-Way Auto-Fill ML',
    subtitle: 'Predicts Taxable Value & auto-fills shipment/GST fields from Container No., Marka, Quantity, Vehicle Type & Item Type patterns',
    schedule: 'Live Auto-Fill + Nightly 50x Calibration',
    defaultIters: 50,
  },
  {
    id: 'eta_tracking_agent',
    name: 'ETA & Live Container Tracking Agent',
    subtitle: 'Permanent MongoDB snapshot + LDB Railway & Carrier ETA reconciliation',
    schedule: '12:00 AM – 08:00 AM IST (2x/night)',
    isAgent: true,
  },
  {
    id: 'china_warehouse_sync',
    name: 'China Warehouse Data-Fetch Agent',
    subtitle: 'Hourly China portal sync + ML process check (RS-21, AS-14, YW-55)',
    schedule: '10:00 AM – 08:00 AM IST (Hourly)',
    isAgent: true,
  },
];

export default function DeveloperMlPerformancePanel() {
  const [loading, setLoading] = useState(true);
  const [data, setData] = useState<any>(null);
  const [error, setError] = useState<string | null>(null);
  const [tuningTarget, setTuningTarget] = useState<string | null>(null);
  const [bannerMsg, setBannerMsg] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);
  const [autoBillPct, setAutoBillPct] = useState<number>(90);
  const [etaQueryPct, setEtaQueryPct] = useState<number>(70);
  const [generalInfoPct, setGeneralInfoPct] = useState<number>(80);

  const fetchMetrics = useCallback(async () => {
    try {
      const res = await fetch('/api/admin/ml-models', { cache: 'no-store' });
      const json = await res.json();
      if (!res.ok || !json.success) {
        throw new Error(json.error || 'Failed to fetch ML model telemetry');
      }
      setData(json);
      if (json.whatsappThresholds) {
        setAutoBillPct(Math.round(Number(json.whatsappThresholds.autoBillConfidence ?? 0.9) * 100));
        setEtaQueryPct(Math.round(Number(json.whatsappThresholds.etaQueryConfidence ?? 0.7) * 100));
        setGeneralInfoPct(Math.round(Number(json.whatsappThresholds.generalInfoConfidence ?? 0.8) * 100));
      }
      setError(null);
    } catch (err: any) {
      setError(err?.message || 'Error loading ML model performance');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchMetrics();
  }, [fetchMetrics]);

  const handleRetune = async (target: string, iterations?: number) => {
    setTuningTarget(target);
    setBannerMsg(null);
    try {
      const res = await fetch('/api/admin/ml-models', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ target, iterations }),
      });
      const json = await res.json();
      if (!res.ok || !json.success) {
        throw new Error(json.error || `Failed to re-tune ${target}`);
      }
      setBannerMsg({
        type: 'ok',
        text: `${json.message} (RAM: ${json.memoryMb} MB)`,
      });
      await fetchMetrics();
    } catch (err: any) {
      setBannerMsg({
        type: 'err',
        text: err?.message || `Re-tune failed for ${target}`,
      });
    } finally {
      setTuningTarget(null);
    }
  };

  const formatIst = (ts?: string | Date | null) => {
    if (!ts) return 'Not run yet';
    try {
      return new Date(ts).toLocaleString('en-IN', {
        timeZone: 'Asia/Kolkata',
        day: '2-digit',
        month: 'short',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
        hour12: true,
      });
    } catch {
      return String(ts);
    }
  };

  // Chart 1: Exception Report ML Learning Curve (up to 100 iterations)
  const excCurveData = useMemo(() => {
    const iters: any[] = data?.models?.exceptionReportMl?.iterationSummaries || [];
    return {
      labels: iters.map((i) => `#${i.iteration}`),
      datasets: [
        {
          label: 'Hierarchical Validation MAE % (Regularized)',
          data: iters.map((i) => i.hierarchicalValMaePct),
          borderColor: '#22d3ee',
          backgroundColor: 'rgba(34, 211, 238, 0.15)',
          fill: true,
          tension: 0.3,
          pointRadius: iters.length > 30 ? 0 : 3,
        },
        {
          label: 'Global Baseline MAE %',
          data: iters.map((i) => i.valMaePct),
          borderColor: '#f59e0b',
          borderDash: [5, 5],
          fill: false,
          tension: 0.25,
          pointRadius: 0,
        },
      ],
    };
  }, [data]);

  // Chart 2: Master ML Hub Meta-Fusion Train vs Validation MAE (Overfitting Guard)
  const hubCurveData = useMemo(() => {
    const logs: any[] = data?.models?.masterHub?.iterationLogs || [];
    return {
      labels: logs.map((l) => `Iter ${l.iteration}`),
      datasets: [
        {
          label: 'Train MAE %',
          data: logs.map((l) => l.trainMae),
          borderColor: '#a855f7',
          backgroundColor: 'rgba(168, 85, 247, 0.12)',
          tension: 0.3,
        },
        {
          label: 'Validation MAE %',
          data: logs.map((l) => l.valMae),
          borderColor: '#10b981',
          backgroundColor: 'rgba(16, 185, 129, 0.12)',
          tension: 0.3,
        },
      ],
    };
  }, [data]);

  // Chart 3: Resource Utilization & Execution Latency across recent ML & Agent runs
  const resourceBarData = useMemo(() => {
    const combined = [
      ...(data?.recentMlLogs || []).slice(0, 8),
      ...(data?.recentAgentLogs || []).slice(0, 6),
    ]
      .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime())
      .slice(0, 12)
      .reverse();

    return {
      labels: combined.map((l) => `${l.apiName?.replace(/_/g, ' ')}`),
      datasets: [
        {
          label: 'Duration (ms)',
          data: combined.map((l) => Number(l.latencyMs || 0)),
          backgroundColor: 'rgba(6, 182, 212, 0.75)',
          borderRadius: 6,
        },
        {
          label: 'Items Processed',
          data: combined.map((l) => Number(l.itemCount || 0)),
          backgroundColor: 'rgba(168, 85, 247, 0.65)',
          borderRadius: 6,
        },
      ],
    };
  }, [data]);

  const darkChartOptions: any = {
    responsive: true,
    maintainAspectRatio: false,
    plugins: {
      legend: { labels: { color: '#cbd5e1', font: { size: 11 } } },
    },
    scales: {
      x: { ticks: { color: '#94a3b8', font: { size: 10 } }, grid: { color: 'rgba(148,163,184,0.1)' } },
      y: { ticks: { color: '#94a3b8', font: { size: 10 } }, grid: { color: 'rgba(148,163,184,0.1)' } },
    },
  };

  if (loading) {
    return (
      <div className="p-12 text-center space-y-3">
        <RefreshCw className="w-8 h-8 animate-spin text-cyan-400 mx-auto" />
        <p className="text-xs font-mono text-slate-400">Loading ML Model Performance, Graphs & Agent Telemetry...</p>
      </div>
    );
  }

  if (error) {
    return (
      <div className="p-6 bg-red-950/40 border border-red-800 rounded-2xl text-red-200 text-xs space-y-2">
        <div className="font-bold text-red-400 flex items-center gap-2">
          <AlertTriangle className="w-4 h-4" />
          <span>{error}</span>
        </div>
        <button onClick={fetchMetrics} className="px-3 py-1 bg-red-800 rounded-lg font-bold text-white">
          Retry
        </button>
      </div>
    );
  }

  const exc = data?.models?.exceptionReportMl;
  const chinaMl = data?.models?.chinaSyncMl;
  const lp = data?.models?.loadingPlanOptimizer;
  const hub = data?.models?.masterHub;
  const agent = data?.models?.trackingAgent;
  const registeredMap = new Map<string, any>(
    ((hub?.registeredModels || []) as any[]).map((m) => [m.modelId, m])
  );

  return (
    <div className="space-y-6 pb-10">
      {/* Top Action & Schedule Banner */}
      <div className="p-4 bg-slate-900 border border-cyan-500/30 rounded-2xl flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <Brain className="w-5 h-5 text-cyan-400" />
            <h2 className="text-sm font-black text-white font-mono">
              ML MODELS &amp; AGENT PERFORMANCE HUB (DEVELOPER CONTROL)
            </h2>
            <span className="text-[10px] font-mono px-2 py-0.5 rounded-full bg-emerald-500/20 text-emerald-300 border border-emerald-500/30">
              IST NOW: {data?.istClock?.istHHMM}
            </span>
          </div>
          <div className="flex flex-wrap gap-3 text-[11px] text-slate-400 font-mono">
            <span>🌙 All ML + ETA Agent: <strong className="text-cyan-300">12:00 AM – 08:00 AM IST</strong></span>
            <span>🏭 China WH API: <strong className="text-amber-300">10:00 AM – 08:00 AM IST</strong></span>
            <span>⚡ Vercel BG CPU: <strong className="text-emerald-300">{data?.quota?.usage?.monthCpuPctUsed ?? 0}% / 40% cap</strong></span>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={Boolean(tuningTarget)}
            onClick={() => handleRetune('exception_report_ml', 100)}
            className="px-3 py-2 rounded-xl bg-cyan-600 hover:bg-cyan-500 disabled:opacity-50 text-white text-xs font-bold flex items-center gap-1.5 transition cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${tuningTarget === 'exception_report_ml' ? 'animate-spin' : ''}`} />
            <span>Re-Tune Exception ML (100x)</span>
          </button>

          <button
            type="button"
            disabled={Boolean(tuningTarget)}
            onClick={() => handleRetune('china_sync_process_ml', 10)}
            className="px-3 py-2 rounded-xl bg-amber-600 hover:bg-amber-500 disabled:opacity-50 text-white text-xs font-bold flex items-center gap-1.5 transition cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${tuningTarget === 'china_sync_process_ml' ? 'animate-spin' : ''}`} />
            <span>Tune China Fetch ML (10x)</span>
          </button>

          <button
            type="button"
            disabled={Boolean(tuningTarget)}
            onClick={() => handleRetune('ALL')}
            className="px-4 py-2 rounded-xl bg-gradient-to-r from-purple-600 to-indigo-600 hover:from-purple-500 hover:to-indigo-500 disabled:opacity-50 text-white text-xs font-black flex items-center gap-1.5 shadow-lg transition cursor-pointer"
            title="Unified Master Button: Simultaneously trains & syncs ETA Ensemble, Loading Plan Optimizer, Customs/Risk ML, Exception ML, China Fetch ML, Status Guard, Reply Verifier, Audit Learner, AI Gateway & Meta Hub"
          >
            <Zap className={`w-3.5 h-3.5 ${tuningTarget === 'ALL' ? 'animate-spin' : ''}`} />
            <span>{tuningTarget === 'ALL' ? 'Training & Tuning ALL Models...' : 'Train & Tune ALL Models Together'}</span>
          </button>
        </div>
      </div>

      {bannerMsg && (
        <div
          className={`p-3 rounded-xl border text-xs font-mono flex items-center gap-2 ${
            bannerMsg.type === 'ok'
              ? 'bg-emerald-950/60 border-emerald-700 text-emerald-300'
              : 'bg-rose-950/60 border-rose-700 text-rose-300'
          }`}
        >
          {bannerMsg.type === 'ok' ? <CheckCircle2 className="w-4 h-4 shrink-0" /> : <AlertTriangle className="w-4 h-4 shrink-0" />}
          <span>{bannerMsg.text}</span>
        </div>
      )}

      {/* IMPORTANT MESSAGE: Overfitting & Sufficient Learning Stop Alert */}
      {(() => {
        const localMeta = data?.envTelemetry?.latestLocalMetrics || {};
        const hsnGapPct = Number((Number(localMeta?.hsnOverfitGap ?? 0) * 100).toFixed(1));
        const excGapPct = Number(exc?.overfitGapPct ?? 0);
        const hubGapPct = Number(hub?.metaOverfitGapPct ?? 0);
        const isPaused = Boolean(data?.envTelemetry?.daemonStopRequested);
        const isOverfit = Boolean(data?.envTelemetry?.overfitAlertTriggered) || hsnGapPct >= 8 || excGapPct >= 5 || hubGapPct >= 5;
        return (
          <div
            className={`p-4 rounded-2xl border-2 space-y-2 ${
              isOverfit
                ? 'bg-rose-950/50 border-rose-500/70 text-rose-100'
                : 'bg-amber-950/35 border-amber-500/50 text-amber-100'
            }`}
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-xs sm:text-sm font-black tracking-wide">
                <AlertTriangle className={`w-4 h-4 shrink-0 ${isOverfit ? 'text-rose-400 animate-pulse' : 'text-amber-400'}`} />
                <span>
                  IMPORTANT MESSAGE — {isOverfit ? '🚨 OVERFITTING / LEARNING SUFFICIENT ALERT' : 'ML OVERFITTING & DAEMON GUARD'}
                </span>
              </div>
              <div className="flex items-center gap-2">
                <span className={`px-2 py-0.5 rounded-full text-[10px] font-mono font-bold ${isPaused ? 'bg-slate-800 text-slate-300 border border-slate-600' : 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/40'}`}>
                  {isPaused ? 'PAUSED BY DEVELOPER' : 'AUTO-WATCH ACTIVE'}
                </span>
                <button
                  type="button"
                  disabled={tuningTarget !== null}
                  onClick={async () => {
                    setTuningTarget('local_daemon_control');
                    try {
                      const res = await fetch('/api/admin/ml-models', {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({
                          target: 'local_daemon_control',
                          action: isPaused ? 'resume' : 'pause',
                        }),
                      });
                      const json = await res.json();
                      setBannerMsg({
                        type: res.ok ? 'ok' : 'err',
                        text: json?.result?.message || json?.error || 'Daemon state updated',
                      });
                      await fetchMetrics();
                    } finally {
                      setTuningTarget(null);
                    }
                  }}
                  className={`px-3 py-1.5 rounded-xl text-[11px] font-bold transition ${
                    isPaused
                      ? 'bg-emerald-600 hover:bg-emerald-500 text-white'
                      : 'bg-rose-600 hover:bg-rose-500 text-white'
                  }`}
                >
                  {isPaused ? '▶️ Resume ML Training' : '⏸️ Stop ML Training (Keep Host + WhatsApp Active)'}
                </button>
                <a
                  href="/customs-ml?tab=teach"
                  className="px-3 py-1.5 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-[11px] font-bold transition"
                >
                  📦 Upload Cost Sheet / PL / Chinese / ZIP Trainer →
                </a>
              </div>
            </div>
            <div className="text-xs leading-relaxed">
              {isOverfit ? (
                <span>
                  <strong className="text-rose-300">⚠️ MANUAL / AUTO-STOP ALERT: मॉडल पर्याप्त सीख चुका है (Overfitting Guard)।</strong>{' '}
                  Train vs CV gap ({Math.max(hsnGapPct, excGapPct, hubGapPct).toFixed(1)}%) — Central Monitor ऑटोमैटिक ओवरट्रेंड मॉडल्स को रोकता है और आप ऊपर के बटन से भी ट्रेनिंग बंद कर सकते हैं (लोकल होस्ट + WhatsApp + Billing पूरी तरह चालू रहेंगे)।
                </span>
              ) : (
                <span>
                  HSN Overfit Gap: <strong className="font-mono">{hsnGapPct}%</strong> · Hub Gap: <strong className="font-mono">{hubGapPct}%</strong> · Unstructured Docs Vectorized: <strong className="font-mono">{localMeta?.unstructuredDocs ?? 0}</strong> · Stopping training only pauses ML cycles; local hosting, WhatsApp replies &amp; Billing stay 100% live!
                </span>
              )}
            </div>

            {/* Central Monitor + WhatsApp Confidence Thresholds Control Strip */}
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-3 pt-2 border-t border-white/10">
              <div className="lg:col-span-5 bg-slate-950/80 border border-slate-800 rounded-xl p-2.5 text-[11px] space-y-1">
                <div className="font-bold text-cyan-300 flex items-center justify-between">
                  <span>🧠 Central Overfit Monitor</span>
                  <span className="font-mono text-[10px] text-slate-300">
                    Active: {data?.centralMonitor?.modelsActiveCount ?? 0} · Auto-Stopped: {data?.centralMonitor?.modelsStoppedCount ?? 0}
                  </span>
                </div>
                <div className="text-[10px] text-slate-400">
                  Models showing overfitting pause automatically so only models needing new data keep training.
                </div>
              </div>
              <div className="lg:col-span-7 bg-slate-950/80 border border-slate-800 rounded-xl p-2.5 flex flex-wrap items-center justify-between gap-2 text-[11px]">
                <div className="flex flex-wrap items-center gap-2">
                  <label className="flex items-center gap-1 text-emerald-300 font-bold">
                    <span>Auto-Bill ≥</span>
                    <input
                      type="number"
                      min={50}
                      max={99}
                      value={autoBillPct}
                      onChange={(e) => setAutoBillPct(Number(e.target.value) || 90)}
                      className="w-12 px-1.5 py-0.5 rounded bg-slate-900 border border-slate-700 text-white font-mono text-center"
                    />
                    <span>%</span>
                  </label>
                  <label className="flex items-center gap-1 text-cyan-300 font-bold">
                    <span>ETA Query ≥</span>
                    <input
                      type="number"
                      min={50}
                      max={99}
                      value={etaQueryPct}
                      onChange={(e) => setEtaQueryPct(Number(e.target.value) || 70)}
                      className="w-12 px-1.5 py-0.5 rounded bg-slate-900 border border-slate-700 text-white font-mono text-center"
                    />
                    <span>%</span>
                  </label>
                  <label className="flex items-center gap-1 text-amber-300 font-bold">
                    <span>Info ≥</span>
                    <input
                      type="number"
                      min={50}
                      max={99}
                      value={generalInfoPct}
                      onChange={(e) => setGeneralInfoPct(Number(e.target.value) || 80)}
                      className="w-12 px-1.5 py-0.5 rounded bg-slate-900 border border-slate-700 text-white font-mono text-center"
                    />
                    <span>%</span>
                  </label>
                </div>
                <button
                  type="button"
                  disabled={tuningTarget !== null}
                  onClick={async () => {
                    setTuningTarget('whatsapp_confidence_config');
                    try {
                      const res = await fetch('/api/admin/ml-models', {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({
                          target: 'whatsapp_confidence_config',
                          autoBillConfidence: autoBillPct / 100,
                          etaQueryConfidence: etaQueryPct / 100,
                          generalInfoConfidence: generalInfoPct / 100,
                          backgroundTrainOnLowConfidence: true,
                        }),
                      });
                      const json = await res.json();
                      setBannerMsg({ type: res.ok ? 'ok' : 'err', text: json?.result?.message || 'Thresholds saved' });
                      await fetchMetrics();
                    } finally {
                      setTuningTarget(null);
                    }
                  }}
                  className="px-2.5 py-1 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-[10px] font-black transition"
                >
                  Save Confidence Gates
                </button>
              </div>
            </div>
          </div>
        );
      })()}

      {/* Vercel Cloud vs Local 24x7 Machine Training Monitor */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
        <div className="p-4 rounded-2xl bg-slate-900 border border-indigo-500/30 space-y-1.5">
          <div className="flex items-center justify-between">
            <span className="text-xs font-black font-mono text-indigo-300">☁️ VERCEL CLOUD TRAINING (QUOTA SAFE)</span>
            <span className="px-2 py-0.5 rounded-full text-[10px] font-mono bg-emerald-500/20 text-emerald-300 border border-emerald-500/30">
              {data?.quota?.usage?.monthCpuPctUsed ?? 0}% / 40% Cap
            </span>
          </div>
          <div className="text-[11px] font-mono text-slate-300">
            Recent Cloud Cron Runs: <strong className="text-white">{data?.envTelemetry?.vercelRunsCount ?? 0}</strong> · Last Run: <strong className="text-cyan-300">{formatIst(data?.envTelemetry?.lastVercelRunAt)}</strong>
          </div>
          <div className="text-[10px] text-slate-400">
            24/7 loop strictly disabled on Vercel — runs once nightly only to protect serverless quota.
          </div>
        </div>

        <div className="p-4 rounded-2xl bg-slate-900 border border-emerald-500/40 space-y-1.5">
          <div className="flex items-center justify-between">
            <span className="text-xs font-black font-mono text-emerald-300">🖥️ LOCAL 24×7 ML TRAINING SERVER</span>
            <span className="px-2 py-0.5 rounded-full text-[10px] font-mono bg-emerald-500/20 text-emerald-300 border border-emerald-500/30">
              {(data?.envTelemetry?.local24x7RunsCount ?? 0) > 0 ? 'SYNCED TO MONGODB' : 'READY FOR DEPLOY'}
            </span>
          </div>
          <div className="text-[11px] font-mono text-slate-300">
            Logged Local Cycles: <strong className="text-white">{data?.envTelemetry?.local24x7RunsCount ?? 0}</strong> · Last Heartbeat: <strong className="text-emerald-300">{formatIst(data?.envTelemetry?.lastLocalRunAt)}</strong>
          </div>
          <div className="text-[10px] text-slate-400">
            Watches <span className="text-amber-300 font-mono">ML_OTHER_LEARNING_PATH</span>, <span className="text-amber-300 font-mono">ML_CHINA_DOCUMENTS_PATH</span> &amp; <span className="text-amber-300 font-mono">ML_PREDICTED_INVOICE_PATH</span> continuously.
            {data?.envTelemetry?.latestLocalMetrics?.hsnCvAcc ? (
              <span className="ml-1 text-emerald-300 font-mono font-bold">
                (HSN Acc: {(Number(data.envTelemetry.latestLocalMetrics.hsnCvAcc) * 100).toFixed(1)}%)
              </span>
            ) : null}
          </div>
        </div>
      </div>

      {/* Top KPI Summary Cards */}
      <div className="grid grid-cols-2 lg:grid-cols-5 gap-3">
        <div className="p-4 rounded-2xl bg-slate-900 border border-slate-800 space-y-1">
          <div className="text-[10px] font-mono uppercase text-slate-400">Exception ML Accuracy</div>
          <div className="text-2xl font-black text-cyan-400 font-mono">{exc?.modelFitAccuracyPct ?? 0}%</div>
          <div className="text-[11px] text-slate-400">
            {exc?.cumulativeIterations ?? 0} total iters • Overfit Gap: <strong className="text-emerald-400">{exc?.overfitGapPct ?? 0}%</strong>
          </div>
        </div>

        <div className="p-4 rounded-2xl bg-slate-900 border border-slate-800 space-y-1">
          <div className="text-[10px] font-mono uppercase text-slate-400">China Fetch Process ML</div>
          <div className="text-2xl font-black text-amber-400 font-mono">{chinaMl?.processCorrectnessPct ?? 0}%</div>
          <div className="text-[11px] text-slate-400">
            {chinaMl?.cumulativeIterations ?? 0} iters • Zero-Metric Alert: <strong>{chinaMl?.zeroMetricAnomalyRatePct ?? 0}%</strong>
          </div>
        </div>

        <div className="p-4 rounded-2xl bg-slate-900 border border-slate-800 space-y-1">
          <div className="text-[10px] font-mono uppercase text-slate-400">Master Hub Models</div>
          <div className="text-2xl font-black text-purple-400 font-mono">{hub?.registeredModels?.length ?? 0}</div>
          <div className="text-[11px] text-slate-400">
            Fused Error: <strong>{hub?.metaFusedValErrorPct ?? 0}%</strong> • Gain: <strong className="text-emerald-400">+{hub?.metaLearningCurveGainPct ?? 0}%</strong>
          </div>
        </div>

        <div className="p-4 rounded-2xl bg-slate-900 border border-slate-800 space-y-1">
          <div className="text-[10px] font-mono uppercase text-slate-400">Permanent Tracking Agent</div>
          <div className="text-2xl font-black text-emerald-400 font-mono">
            {agent?.successful ?? 0}/{agent?.totalTracked ?? 0}
          </div>
          <div className="text-[11px] text-slate-400">
            Last Run: {formatIst(agent?.runAt)} ({agent?.durationMs ?? 0}ms)
          </div>
        </div>

        <div className="p-4 rounded-2xl bg-slate-900 border border-slate-800 space-y-1">
          <div className="text-[10px] font-mono uppercase text-slate-400">Resources (Latest)</div>
          <div className="text-2xl font-black text-white font-mono">
            {exc?.lastMemoryMb || chinaMl?.lastMemoryMb || agent?.memoryMb || 0} MB
          </div>
          <div className="text-[11px] text-slate-400">
            BG Calls Month: <strong>{data?.quota?.usage?.monthCalls ?? 0}</strong> ({Math.round((data?.quota?.usage?.todayLatencyMs ?? 0) / 1000)}s today)
          </div>
        </div>
      </div>

      {/* Interactive Graphs Row */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
        <div className="p-4 rounded-2xl bg-slate-900 border border-slate-800 space-y-3">
          <div className="flex items-center justify-between">
            <h3 className="text-xs font-bold text-white flex items-center gap-1.5">
              <TrendingUp className="w-4 h-4 text-cyan-400" />
              <span>Exception ML Learning Curve ({exc?.iterationsCompleted || 0} Iters)</span>
            </h3>
            <span className="text-[10px] font-mono text-emerald-400">Overfit Gap: {exc?.overfitGapPct ?? 0}%</span>
          </div>
          <div className="h-56">
            <Line data={excCurveData} options={darkChartOptions} />
          </div>
        </div>

        <div className="p-4 rounded-2xl bg-slate-900 border border-slate-800 space-y-3">
          <div className="flex items-center justify-between">
            <h3 className="text-xs font-bold text-white flex items-center gap-1.5">
              <Layers className="w-4 h-4 text-purple-400" />
              <span>Master ML Hub Train vs Val (Anti-Overfit)</span>
            </h3>
            <span className="text-[10px] font-mono text-purple-300">Gap: {hub?.metaOverfitGapPct ?? 0}%</span>
          </div>
          <div className="h-56">
            <Line data={hubCurveData} options={darkChartOptions} />
          </div>
        </div>

        <div className="p-4 rounded-2xl bg-slate-900 border border-slate-800 space-y-3">
          <div className="flex items-center justify-between">
            <h3 className="text-xs font-bold text-white flex items-center gap-1.5">
              <Activity className="w-4 h-4 text-emerald-400" />
              <span>Execution Timing (ms) &amp; Items Processed</span>
            </h3>
            <span className="text-[10px] font-mono text-slate-400">Recent Runs</span>
          </div>
          <div className="h-56">
            <Bar data={resourceBarData} options={darkChartOptions} />
          </div>
        </div>
      </div>

      {/* Individual Model & Agent Controls (Manual Re-Tune Buttons + Resource Stats) */}
      <div className="bg-slate-900 border border-slate-800 rounded-2xl p-4 space-y-3">
        <div className="flex items-center justify-between">
          <h3 className="text-xs font-black uppercase tracking-wider text-slate-200 flex items-center gap-2">
            <Cpu className="w-4 h-4 text-cyan-400" />
            <span>All Connected ML Models &amp; Agents (Manual Re-Tune &amp; Status)</span>
          </h3>
          <button
            type="button"
            onClick={fetchMetrics}
            className="text-xs text-cyan-400 hover:text-cyan-300 font-mono flex items-center gap-1 cursor-pointer"
          >
            <RefreshCw className="w-3 h-3" />
            <span>Refresh</span>
          </button>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3">
          {ALL_MODELS_AND_AGENTS.map((m) => {
            const reg = registeredMap.get(m.id);
            let lastRan: any = reg?.lastSyncedAt;
            let extraLine = reg ? `Health: ${reg.healthScore}% • Weight: ${Math.round((reg.fusionWeight || 0) * 100)}%` : 'Connected to Hub';

            if (m.id === 'exception_report_ml' && exc) {
              lastRan = exc.trainedAt;
              extraLine = `Acc: ${exc.modelFitAccuracyPct}% • ${exc.lastRunDurationMs || 0}ms • ${exc.lastMemoryMb || 0}MB`;
            } else if (m.id === 'china_sync_process_ml' && chinaMl) {
              lastRan = chinaMl.trainedAt;
              extraLine = `Health: ${chinaMl.processCorrectnessPct}% • ${chinaMl.lastRunDurationMs || 0}ms • ${chinaMl.lastMemoryMb || 0}MB`;
            } else if (m.id === 'multi_site_eta_tracking_ml' && data?.models?.multiSiteEtaMl) {
              const ms = data.models.multiSiteEtaMl;
              lastRan = ms.trainedAt;
              extraLine = `Recovery: ${ms.recoverySuccessRatePct}% • Val MAE: ${ms.validationMaeDays}d • ${ms.lastRunDurationMs || 0}ms`;
            } else if (m.id === 'loading_plan_optimizer' && lp) {
              lastRan = lp.trainedAt || lp.updatedAt;
              extraLine = `Containers: ${lp.historicalContainersAnalyzed || 0} • Acc: ${Math.round((lp.metrics?.selectionAccuracy || 0) * 100)}%`;
            } else if (m.id === 'clearance_hs_tax_model' && lp?.featureWeights?.clearanceCvMetrics) {
              const cc = lp.featureWeights.clearanceCvMetrics;
              lastRan = cc.trainedAt || lp.updatedAt;
              extraLine = `${cc.iterationsCompleted || 0}x (${cc.cumulativeIterations || 0} total) • Val MAE: ${cc.avgValMaePct ?? 0}% • Gap: ${cc.overfitGapPct ?? 0}%`;
            } else if (m.id === 'master_ml_hub' && hub) {
              lastRan = hub.lastNightlySyncAt || hub.updatedAt;
              extraLine = `Models: ${hub.registeredModels?.length || 0} • Overfit Gap: ${hub.metaOverfitGapPct ?? 0}%`;
            } else if (m.id === 'eta_tracking_agent' && agent) {
              lastRan = agent.runAt;
              extraLine = `${agent.successful}/${agent.totalTracked} OK • ${agent.durationMs || 0}ms • ${agent.memoryMb || 0}MB`;
            }

            const isBusy = tuningTarget === m.id;
            const cState = data?.centralMonitor?.modelStates?.[m.id];

            return (
              <div
                key={m.id}
                className="p-3.5 rounded-xl bg-slate-950 border border-slate-800 hover:border-cyan-500/40 transition flex flex-col justify-between gap-3"
              >
                <div className="space-y-1">
                  <div className="flex items-start justify-between gap-2">
                    <span className="text-xs font-bold text-white">{m.name}</span>
                    <div className="flex flex-wrap items-center gap-1 shrink-0">
                      {cState && (
                        <span
                          className={`text-[9px] font-mono px-1.5 py-0.5 rounded border ${
                            cState.status === 'AUTO_STOPPED_OVERFIT'
                              ? 'bg-amber-950/70 text-amber-300 border-amber-700'
                              : cState.status === 'PAUSED_BY_DEV'
                              ? 'bg-rose-950/70 text-rose-300 border-rose-700'
                              : cState.status === 'NEEDS_TRAINING'
                              ? 'bg-sky-950/70 text-sky-300 border-sky-700'
                              : 'bg-emerald-950/70 text-emerald-300 border-emerald-700'
                          }`}
                          title={cState.reason}
                        >
                          {cState.status === 'AUTO_STOPPED_OVERFIT'
                            ? 'AUTO-STOPPED (OVERFIT)'
                            : cState.status === 'PAUSED_BY_DEV'
                            ? 'STOPPED BY DEV'
                            : cState.status}
                        </span>
                      )}
                      <span
                        className={`text-[10px] font-mono px-1.5 py-0.5 rounded border ${
                          m.isAgent
                            ? 'bg-orange-950/60 text-orange-300 border-orange-800/60'
                            : 'bg-cyan-950/60 text-cyan-300 border-cyan-800/60'
                        }`}
                      >
                        {m.isAgent ? 'AGENT' : 'ML MODEL'}
                      </span>
                    </div>
                  </div>
                  <p className="text-[11px] text-slate-400 leading-snug">{m.subtitle}</p>
                </div>

                <div className="space-y-1.5 text-[10px] font-mono text-slate-400 border-t border-slate-800/80 pt-2">
                  <div>🕒 Window: <span className="text-slate-200">{m.schedule}</span></div>
                  <div>📅 Last Ran: <span className="text-emerald-300">{formatIst(lastRan)}</span></div>
                  <div>📊 Metrics: <span className="text-cyan-300">{extraLine}</span></div>
                </div>

                <button
                  type="button"
                  disabled={Boolean(tuningTarget)}
                  onClick={() => handleRetune(m.id, m.defaultIters)}
                  className="w-full py-1.5 px-3 rounded-lg bg-slate-800 hover:bg-cyan-600 text-slate-200 hover:text-white text-xs font-bold flex items-center justify-center gap-1.5 transition disabled:opacity-50 cursor-pointer"
                >
                  {isBusy ? (
                    <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <Play className="w-3.5 h-3.5" />
                  )}
                  <span>
                    {isBusy
                      ? 'Running...'
                      : m.isAgent
                      ? 'Run Agent Now'
                      : m.defaultIters
                      ? `Re-Tune (${m.defaultIters}x)`
                      : 'Re-Tune Model'}
                  </span>
                </button>
                {m.id === 'whatsapp_vector_ml' && (
                  <a
                    href="/whatsapp"
                    className="w-full py-1.5 px-3 rounded-lg bg-emerald-600/20 hover:bg-emerald-600/35 border border-emerald-500/40 text-emerald-300 text-xs font-bold flex items-center justify-center gap-1.5 transition"
                  >
                    <span>Open Private WhatsApp QR &amp; ML Portal &rarr;</span>
                  </a>
                )}
              </div>
            );
          })}
        </div>
      </div>

      {/* Permanent Execution & Resource Trace Table (Kab chala + kitna resource utilize kiya) */}
      <div className="bg-slate-900 border border-slate-800 rounded-2xl overflow-hidden">
        <div className="p-4 border-b border-slate-800 flex items-center justify-between">
          <h3 className="text-xs font-black uppercase tracking-wider text-slate-200 flex items-center gap-2">
            <Clock className="w-4 h-4 text-emerald-400" />
            <span>Model &amp; Agent Execution Log (Kab Chala &amp; Resource Utilized)</span>
          </h3>
          <span className="text-[11px] font-mono text-slate-400">
            Last {(data?.recentEditTraces || []).length} permanent traces
          </span>
        </div>
        <div className="overflow-x-auto max-h-96">
          <table className="w-full text-left text-xs border-collapse">
            <thead className="bg-slate-950 text-slate-400 font-mono text-[10px] uppercase sticky top-0">
              <tr>
                <th className="py-2.5 px-3">Kab Chala (IST)</th>
                <th className="py-2.5 px-3">Model / Agent</th>
                <th className="py-2.5 px-3">Type</th>
                <th className="py-2.5 px-3">Duration</th>
                <th className="py-2.5 px-3">RAM Used</th>
                <th className="py-2.5 px-3">Details</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/70">
              {(data?.recentEditTraces || []).map((t: any) => (
                <tr key={t._id} className="hover:bg-slate-800/40">
                  <td className="py-2 px-3 font-mono text-[11px] text-emerald-300 whitespace-nowrap">
                    {formatIst(t.timestamp)}
                  </td>
                  <td className="py-2 px-3 font-bold text-white whitespace-nowrap">{t.username}</td>
                  <td className="py-2 px-3 font-mono text-[10px] text-cyan-300 whitespace-nowrap">{t.entityType}</td>
                  <td className="py-2 px-3 font-mono text-[11px] text-amber-300 whitespace-nowrap">
                    {t.details?.durationMs ? `${t.details.durationMs} ms` : '—'}
                  </td>
                  <td className="py-2 px-3 font-mono text-[11px] text-purple-300 whitespace-nowrap">
                    {t.details?.memoryMb ? `${t.details.memoryMb} MB` : '—'}
                  </td>
                  <td className="py-2 px-3 text-slate-300 text-[11px]">{t.description}</td>
                </tr>
              ))}
              {(data?.recentEditTraces || []).length === 0 && (
                <tr>
                  <td colSpan={6} className="py-8 text-center text-slate-500 text-xs font-mono">
                    No ML/Agent runs logged yet. Click any Re-Tune button above to generate baseline logs.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
