'use client';

import React, { useCallback, useEffect, useState } from 'react';
import {
  Activity,
  Bot,
  CheckCircle2,
  Clock,
  Code2,
  Cpu,
  GitCommit,
  Play,
  RefreshCw,
  ShieldCheck,
  Sparkles,
} from 'lucide-react';

interface CommitRow {
  hash: string;
  date: string;
  author: string;
  summary: string;
  stats: string;
  category: string;
}

export default function DeveloperSelfHealingPanel() {
  const [data, setData] = useState<any>(null);
  const [loading, setLoading] = useState(true);
  const [runningAudit, setRunningAudit] = useState(false);
  const [notice, setNotice] = useState('');

  const loadData = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch('/api/developer/self-healing-logs', { cache: 'no-store' });
      if (!res.ok) return;
      const json = await res.json();
      if (json?.success) setData(json);
    } catch {
      // ignore transient error
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadData();
  }, [loadData]);

  const handleRunManualAudit = async () => {
    setRunningAudit(true);
    setNotice('');
    try {
      const res = await fetch('/api/developer/self-healing-logs', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'run_audit' }),
      });
      const json = await res.json();
      if (res.ok && json?.success) {
        setNotice(
          `Safe audit complete: ${json.report?.clustersFound ?? 0} clusters analyzed, health score ${json.report?.healthScore ?? 98}%. Synced to Central ML.`,
        );
        await loadData();
      } else {
        setNotice(json?.error || 'Audit failed.');
      }
    } catch {
      setNotice('Network error while running self-healing audit.');
    } finally {
      setRunningAudit(false);
    }
  };

  const sh = data?.selfHealingState;
  const imgMl = data?.imageMlState;
  const ollama = data?.ollamaInfo;
  const commits: CommitRow[] = Array.isArray(data?.commits) ? data.commits : [];

  return (
    <div className="space-y-6">
      {/* Header Banner */}
      <div className="rounded-3xl bg-slate-900 border border-cyan-500/30 p-5 flex flex-wrap items-center justify-between gap-4">
        <div className="space-y-1">
          <div className="flex items-center gap-2">
            <Activity className="w-5 h-5 text-cyan-400" />
            <h2 className="text-lg font-black text-white">
              Self-Healing ML & Autonomous Coding Audit Log
            </h2>
          </div>
          <p className="text-xs text-slate-400">
            रात 2:00 AM IST सेल्फ-हीलिंग विश्लेषण (Gemma 4 + Llama 3 + Central ML सिंक), कोडिंग अपडेट्स और परफॉर्मेंस ऑप्टिमाइज़ेशन की पूरी समरी।
          </p>
          {data?.schedule && (
            <div className="text-[11px] font-mono text-cyan-300/90 flex items-center gap-1.5 pt-1">
              <Clock className="w-3.5 h-3.5" />
              {data.schedule}
            </div>
          )}
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={handleRunManualAudit}
            disabled={runningAudit}
            className="px-4 py-2 rounded-xl bg-cyan-600 hover:bg-cyan-500 disabled:opacity-50 text-white text-xs font-bold flex items-center gap-1.5"
          >
            <Play className={`w-3.5 h-3.5 ${runningAudit ? 'animate-pulse' : ''}`} />
            {runningAudit ? 'Running Audit...' : 'Run Safe Audit Now'}
          </button>
          <button
            type="button"
            onClick={loadData}
            className="px-3 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-200 text-xs font-bold flex items-center gap-1.5"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            Refresh
          </button>
        </div>
      </div>

      {notice && (
        <div className="rounded-2xl bg-emerald-950/60 border border-emerald-500/40 px-4 py-3 text-xs text-emerald-200 flex items-center gap-2">
          <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
          <span>{notice}</span>
        </div>
      )}

      {/* Top KPI Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="rounded-2xl bg-slate-900 border border-slate-800 p-4">
          <div className="text-[11px] text-slate-400 font-semibold flex items-center gap-1.5">
            <ShieldCheck className="w-4 h-4 text-emerald-400" />
            Self-Healing Health Score
          </div>
          <div className="text-2xl font-black text-emerald-300 mt-1">
            {sh?.healthScore ?? data?.centralSelfHealEntry?.healthScore ?? 96}%
          </div>
          <div className="text-[10px] text-slate-500 mt-1">
            Last Run: {sh?.lastRunAt ? new Date(sh.lastRunAt).toLocaleString() : 'Scheduled 2:00 AM IST'}
          </div>
        </div>

        <div className="rounded-2xl bg-slate-900 border border-slate-800 p-4">
          <div className="text-[11px] text-slate-400 font-semibold flex items-center gap-1.5">
            <Cpu className="w-4 h-4 text-cyan-400" />
            24h Failure / Latency Clusters
          </div>
          <div className="text-2xl font-black text-cyan-300 mt-1">{sh?.clustersFound ?? 0}</div>
          <div className="text-[10px] text-slate-500 mt-1">
            Auto-Patches Applied: {Array.isArray(sh?.patchesApplied) ? sh.patchesApplied.length : 0}
          </div>
        </div>

        <div className="rounded-2xl bg-slate-900 border border-slate-800 p-4">
          <div className="text-[11px] text-slate-400 font-semibold flex items-center gap-1.5">
            <Bot className="w-4 h-4 text-purple-400" />
            Local Ollama AI Models
          </div>
          <div className="text-2xl font-black text-purple-300 mt-1">
            {ollama?.models?.length ?? 0} Loaded
          </div>
          <div className="text-[10px] text-slate-500 mt-1 truncate">
            {ollama?.reachable
              ? (ollama.models || []).map((m: any) => m.name).join(', ') || 'Syncing gemma4:e4b + llama3'
              : 'Ollama offline / Cloud API active'}
          </div>
        </div>

        <div className="rounded-2xl bg-slate-900 border border-slate-800 p-4">
          <div className="text-[11px] text-slate-400 font-semibold flex items-center gap-1.5">
            <Sparkles className="w-4 h-4 text-amber-400" />
            All-Image ML Telemetry
          </div>
          <div className="text-2xl font-black text-amber-300 mt-1">
            {imgMl?.imagesAnalyzed ?? 0} Images
          </div>
          <div className="text-[10px] text-slate-500 mt-1">
            Avg Confidence: {imgMl?.avgConfidence ? `${Math.round(imgMl.avgConfidence * 100)}%` : 'Ready'}
          </div>
        </div>
      </div>

      {/* Latest Nightly Diagnosis & Central ML Sync Summary */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
        <div className="rounded-3xl bg-slate-900 border border-slate-800 p-5 space-y-3">
          <h3 className="text-sm font-black text-white flex items-center gap-2">
            <Code2 className="w-4 h-4 text-cyan-400" />
            Nightly Diagnosis & Central ML Sync Summary
          </h3>
          <div className="rounded-2xl bg-slate-950 border border-slate-800 p-3.5 text-xs text-slate-200 whitespace-pre-wrap leading-relaxed">
            {sh?.diagnosisSummary ||
              'अभी तक कोई क्रिटिकल फेलियर नहीं मिला है। रोज़ रात 2:00 AM IST पर Gemma 4 + Llama 3 पिछले 24 घंटे के लॉग्स एनालाइज़ कर यहाँ समरी सेव करेंगे (या ऊपर "Run Safe Audit Now" दबाएँ)।'}
          </div>

          {Array.isArray(sh?.centralMlRecommendations) && sh.centralMlRecommendations.length > 0 && (
            <div className="space-y-1.5">
              <div className="text-[11px] font-bold text-cyan-300">Central ML Improvement Recommendations:</div>
              <ul className="space-y-1 text-xs text-slate-300 list-disc pl-4">
                {sh.centralMlRecommendations.map((rec: string, idx: number) => (
                  <li key={idx}>{rec}</li>
                ))}
              </ul>
            </div>
          )}

          {Array.isArray(sh?.patchesApplied) && sh.patchesApplied.length > 0 && (
            <div className="space-y-1">
              <div className="text-[11px] font-bold text-emerald-300">Verified Patches Applied:</div>
              <div className="flex flex-wrap gap-1.5">
                {sh.patchesApplied.map((p: string, idx: number) => (
                  <span key={idx} className="px-2 py-0.5 rounded bg-emerald-500/20 text-emerald-300 text-[11px] font-mono">
                    {p}
                  </span>
                ))}
              </div>
            </div>
          )}
        </div>

        {/* Local Ollama Models & Background Sync Log */}
        <div className="rounded-3xl bg-slate-900 border border-slate-800 p-5 space-y-3">
          <h3 className="text-sm font-black text-white flex items-center gap-2">
            <Cpu className="w-4 h-4 text-purple-400" />
            VPS Ollama AI Models (Gemma 4 + Llama 3 + Embeddings)
          </h3>
          {ollama?.models?.length > 0 ? (
            <div className="space-y-2">
              {ollama.models.map((m: any) => (
                <div
                  key={m.name}
                  className="flex items-center justify-between px-3 py-2 rounded-xl bg-slate-950 border border-slate-800 text-xs"
                >
                  <span className="font-mono font-bold text-purple-300">{m.name}</span>
                  <span className="text-slate-400 font-mono">{m.sizeGb}</span>
                </div>
              ))}
            </div>
          ) : (
            <div className="text-xs text-slate-400 bg-slate-950 rounded-xl p-3 border border-slate-800">
              Ollama मॉडल्स बैकग्राउंड में डाउनलोड हो रहे हैं (या क्लाउड Groq/Gemini सक्रिय है)।
            </div>
          )}
          {ollama?.pullLogTail && (
            <pre className="text-[10px] font-mono text-slate-400 bg-slate-950 border border-slate-800 rounded-xl p-3 overflow-x-auto max-h-40">
              {ollama.pullLogTail}
            </pre>
          )}
        </div>
      </div>

      {/* Code Updates & Optimization Changelog Table */}
      <div className="rounded-3xl bg-slate-900 border border-slate-800 overflow-hidden">
        <div className="px-5 py-3.5 border-b border-slate-800 flex items-center justify-between">
          <div className="flex items-center gap-2">
            <GitCommit className="w-4 h-4 text-emerald-400" />
            <h3 className="text-sm font-black text-white">
              Coding Updates, Fixes & Optimization Changelog ({commits.length})
            </h3>
          </div>
          <span className="text-[11px] text-slate-400">Live Git Commit History on Server</span>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="bg-slate-950 text-slate-400 uppercase text-[10px]">
              <tr>
                <th className="px-4 py-2.5">Commit</th>
                <th className="px-4 py-2.5">Category</th>
                <th className="px-4 py-2.5">What Changed & Optimized</th>
                <th className="px-4 py-2.5">Files Impact</th>
                <th className="px-4 py-2.5">Time</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/80">
              {commits.length === 0 ? (
                <tr>
                  <td colSpan={5} className="px-4 py-6 text-center text-slate-500">
                    No git changelog entries found.
                  </td>
                </tr>
              ) : (
                commits.map((c) => (
                  <tr key={c.hash} className="hover:bg-slate-800/40">
                    <td className="px-4 py-2.5 font-mono text-cyan-300 font-bold whitespace-nowrap">{c.hash}</td>
                    <td className="px-4 py-2.5 whitespace-nowrap">
                      <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-slate-800 text-emerald-300 border border-slate-700">
                        {c.category}
                      </span>
                    </td>
                    <td className="px-4 py-2.5 text-slate-200 max-w-md">{c.summary}</td>
                    <td className="px-4 py-2.5 font-mono text-[10px] text-slate-400 whitespace-nowrap">
                      {c.stats || '—'}
                    </td>
                    <td className="px-4 py-2.5 text-[10px] text-slate-400 whitespace-nowrap">
                      {c.date ? new Date(c.date).toLocaleString() : '—'}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
