'use client';

import { useCallback, useEffect, useState } from 'react';
import { CheckCircle2, AlertTriangle, XCircle, RefreshCw, Play, Clock, Database, ShieldCheck } from 'lucide-react';

interface TableBackupStat {
  name: string;
  sourceRows: number;
  syncedRows: number;
  verifiedDestRows: number;
  matchPercent: number;
  status: string;
  error?: string;
}

interface BackupHistoryEntry {
  startedAt: string;
  completedAt?: string;
  completedAtIst?: string;
  trigger?: string;
  status: string;
  is100Percent: boolean;
  completionPercent: number;
  completedTables: number;
  totalTables: number;
  failedTables: number;
  totalSourceRows: number;
  totalSyncedRows: number;
  durationMs: number;
  errorMessage?: string;
}

interface SupabaseBackupResponse {
  configured: boolean;
  scheduleCronUtc: string;
  scheduleDisplayIst: string;
  nextRunIst: string;
  hoursRemaining: number;
  status: string;
  is100Percent: boolean;
  completionPercent: number;
  lastTrigger: string;
  startedAtIst?: string | null;
  completedAtIst?: string | null;
  durationMs: number;
  totalTables: number;
  completedTables: number;
  failedTables: number;
  totalSourceRows: number;
  totalSyncedRows: number;
  totalVerifiedDestRows: number;
  errorMessage?: string;
  tables: TableBackupStat[];
  history: BackupHistoryEntry[];
}

export default function DeveloperSupabaseBackupPanel() {
  const [data, setData] = useState<SupabaseBackupResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [runningManual, setRunningManual] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const loadStats = useCallback(async (silent = false) => {
    if (!silent) setLoading(true);
    try {
      const res = await fetch('/api/developer/supabase-backup', { cache: 'no-store' });
      const json = await res.json();
      if (!res.ok) throw new Error(json?.error || 'Failed to load Supabase backup stats');
      setData(json);
      setError(null);
    } catch (e: any) {
      setError(e?.message || 'Error loading Supabase backup telemetry');
    } finally {
      if (!silent) setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadStats();
  }, [loadStats]);

  // Poll every 4 seconds while backup is actively running
  useEffect(() => {
    if (data?.status !== 'RUNNING') return;
    const id = setInterval(() => loadStats(true), 4000);
    return () => clearInterval(id);
  }, [data?.status, loadStats]);

  const handleRunNow = async () => {
    setRunningManual(true);
    setError(null);
    try {
      const res = await fetch('/api/developer/supabase-backup', { method: 'POST' });
      const json = await res.json();
      if (!res.ok) throw new Error(json?.error || 'Failed to start backup');
      setTimeout(() => loadStats(true), 1200);
    } catch (e: any) {
      setError(e?.message || 'Could not trigger manual backup');
    } finally {
      setRunningManual(false);
    }
  };

  if (loading && !data) {
    return (
      <div className="bg-slate-900 border border-slate-800 rounded-2xl p-8 text-center text-slate-400 text-sm">
        Loading Supabase Daily Midnight Backup Telemetry...
      </div>
    );
  }

  const pct = data?.completionPercent ?? 0;
  const is100 = Boolean(data?.is100Percent);
  const isRunning = data?.status === 'RUNNING';
  const isFailed = data?.status === 'FAILED';

  return (
    <div className="space-y-4">
      {/* Header Status Banner */}
      <div className="bg-slate-900 border border-slate-800 rounded-2xl p-5 shadow-xl">
        <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-4">
          <div className="flex items-start gap-3">
            <div
              className={`p-3 rounded-xl border ${
                is100
                  ? 'bg-emerald-950/70 border-emerald-700 text-emerald-400'
                  : isRunning
                  ? 'bg-cyan-950/70 border-cyan-700 text-cyan-400'
                  : isFailed
                  ? 'bg-rose-950/70 border-rose-700 text-rose-400'
                  : 'bg-amber-950/70 border-amber-700 text-amber-400'
              }`}
            >
              {is100 ? (
                <CheckCircle2 className="w-6 h-6" />
              ) : isRunning ? (
                <RefreshCw className="w-6 h-6 animate-spin" />
              ) : isFailed ? (
                <XCircle className="w-6 h-6" />
              ) : (
                <AlertTriangle className="w-6 h-6" />
              )}
            </div>
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="text-lg font-bold text-white">Supabase Automated Daily Backup</h2>
                <span
                  className={`px-2.5 py-0.5 rounded-full text-xs font-bold border ${
                    is100
                      ? 'bg-emerald-500/20 text-emerald-300 border-emerald-500/50'
                      : isRunning
                      ? 'bg-cyan-500/20 text-cyan-300 border-cyan-500/50'
                      : isFailed
                      ? 'bg-rose-500/20 text-rose-300 border-rose-500/50'
                      : 'bg-amber-500/20 text-amber-300 border-amber-500/50'
                  }`}
                >
                  {is100 ? '100% VERIFIED' : `${pct}% — ${data?.status || 'PENDING'}`}
                </span>
              </div>
              <p className="text-xs text-slate-400 mt-1 flex flex-wrap items-center gap-x-4 gap-y-1">
                <span className="inline-flex items-center gap-1">
                  <Clock className="w-3.5 h-3.5 text-emerald-400" />
                  Schedule: <strong className="text-slate-200">{data?.scheduleDisplayIst || '12:00 AM IST (Midnight Daily)'}</strong>
                </span>
                <span>
                  Next Run: <strong className="text-cyan-300">{data?.nextRunIst || '-'}</strong> ({data?.hoursRemaining ?? '-'}h)
                </span>
                <span>
                  Last Completed: <strong className="text-slate-200">{data?.completedAtIst || 'Not yet completed'}</strong>
                </span>
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <button
              onClick={() => loadStats()}
              className="px-3 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-200 text-xs font-semibold flex items-center gap-1.5 transition"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              Refresh
            </button>
            <button
              onClick={handleRunNow}
              disabled={runningManual || isRunning}
              className="px-3.5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-white text-xs font-bold flex items-center gap-1.5 shadow-md transition"
            >
              <Play className="w-3.5 h-3.5" />
              {isRunning ? 'Backup Running...' : runningManual ? 'Starting...' : 'Run Backup Now'}
            </button>
          </div>
        </div>

        {/* Live Progress Bar */}
        <div className="mt-4">
          <div className="flex items-center justify-between text-xs mb-1">
            <span className="text-slate-400">Backup Completion & Row-Count Verification</span>
            <span className={`font-bold ${is100 ? 'text-emerald-400' : isFailed ? 'text-rose-400' : 'text-cyan-300'}`}>
              {pct}% ({data?.completedTables || 0}/{data?.totalTables || 0} tables verified)
            </span>
          </div>
          <div className="w-full h-3 rounded-full bg-slate-800 overflow-hidden border border-slate-700">
            <div
              className={`h-full transition-all duration-500 ${
                is100 ? 'bg-emerald-500' : isFailed ? 'bg-rose-500' : 'bg-cyan-500'
              }`}
              style={{ width: `${Math.max(2, Math.min(100, pct))}%` }}
            />
          </div>
        </div>

        {error && (
          <div className="mt-3 p-2.5 rounded-xl bg-rose-950/60 border border-rose-800 text-rose-300 text-xs">
            {error}
          </div>
        )}
        {data?.errorMessage && (
          <div className="mt-3 p-2.5 rounded-xl bg-rose-950/60 border border-rose-800 text-rose-300 text-xs font-mono">
            Last Error: {data.errorMessage}
          </div>
        )}
      </div>

      {/* KPI Cards */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <div className="bg-slate-900 border border-slate-800 rounded-xl p-4">
          <div className="text-[11px] uppercase tracking-wider text-slate-400 flex items-center gap-1.5">
            <ShieldCheck className="w-3.5 h-3.5 text-emerald-400" />
            100% Status
          </div>
          <div className={`text-2xl font-extrabold mt-1 ${is100 ? 'text-emerald-400' : 'text-amber-400'}`}>
            {is100 ? 'YES (100%)' : `${pct}%`}
          </div>
          <div className="text-[11px] text-slate-500 mt-0.5">Trigger: {data?.lastTrigger || 'none'}</div>
        </div>
        <div className="bg-slate-900 border border-slate-800 rounded-xl p-4">
          <div className="text-[11px] uppercase tracking-wider text-slate-400 flex items-center gap-1.5">
            <Database className="w-3.5 h-3.5 text-cyan-400" />
            Tables Synced
          </div>
          <div className="text-2xl font-extrabold text-white mt-1">
            {data?.completedTables || 0} / {data?.totalTables || 0}
          </div>
          <div className="text-[11px] text-slate-500 mt-0.5">Failed: {data?.failedTables || 0}</div>
        </div>
        <div className="bg-slate-900 border border-slate-800 rounded-xl p-4">
          <div className="text-[11px] uppercase tracking-wider text-slate-400">Rows Backed Up</div>
          <div className="text-2xl font-extrabold text-white mt-1">
            {(data?.totalSyncedRows || 0).toLocaleString()}
          </div>
          <div className="text-[11px] text-slate-500 mt-0.5">
            VPS Source: {(data?.totalSourceRows || 0).toLocaleString()}
          </div>
        </div>
        <div className="bg-slate-900 border border-slate-800 rounded-xl p-4">
          <div className="text-[11px] uppercase tracking-wider text-slate-400">Sync Duration</div>
          <div className="text-2xl font-extrabold text-white mt-1">
            {data?.durationMs ? `${(data.durationMs / 1000).toFixed(1)}s` : '—'}
          </div>
          <div className="text-[11px] text-slate-500 mt-0.5">
            Supabase Verified Rows: {(data?.totalVerifiedDestRows || 0).toLocaleString()}
          </div>
        </div>
      </div>

      {/* Table-by-Table Verification Table */}
      <div className="bg-slate-900 border border-slate-800 rounded-2xl overflow-hidden">
        <div className="px-4 py-3 border-b border-slate-800 flex items-center justify-between">
          <h3 className="text-sm font-bold text-white">Table-by-Table Supabase Backup Verification</h3>
          <span className="text-xs text-slate-400">{data?.tables?.length || 0} PostgreSQL tables</span>
        </div>
        <div className="overflow-x-auto max-h-80 overflow-y-auto">
          <table className="w-full text-left text-xs">
            <thead className="bg-slate-950/80 text-slate-400 uppercase text-[11px] sticky top-0">
              <tr>
                <th className="px-4 py-2.5">Table</th>
                <th className="px-4 py-2.5 text-right">VPS Source Rows</th>
                <th className="px-4 py-2.5 text-right">Synced Rows</th>
                <th className="px-4 py-2.5 text-right">Supabase Rows</th>
                <th className="px-4 py-2.5 text-right">Match %</th>
                <th className="px-4 py-2.5">Status</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/70">
              {(data?.tables || []).map((t) => (
                <tr key={t.name} className="hover:bg-slate-800/40">
                  <td className="px-4 py-2 font-mono text-slate-200">{t.name}</td>
                  <td className="px-4 py-2 text-right font-mono text-slate-300">{t.sourceRows.toLocaleString()}</td>
                  <td className="px-4 py-2 text-right font-mono text-slate-300">{t.syncedRows.toLocaleString()}</td>
                  <td className="px-4 py-2 text-right font-mono text-cyan-300">{t.verifiedDestRows.toLocaleString()}</td>
                  <td className="px-4 py-2 text-right font-bold">
                    <span className={t.matchPercent >= 100 ? 'text-emerald-400' : 'text-amber-400'}>
                      {t.matchPercent}%
                    </span>
                  </td>
                  <td className="px-4 py-2">
                    <span
                      className={`px-2 py-0.5 rounded text-[11px] font-bold ${
                        t.status === 'OK'
                          ? 'bg-emerald-500/20 text-emerald-300'
                          : t.status === 'FAILED'
                          ? 'bg-rose-500/20 text-rose-300'
                          : 'bg-slate-700 text-slate-300'
                      }`}
                    >
                      {t.status}
                    </span>
                    {t.error && <span className="ml-2 text-rose-400 text-[11px]">{t.error}</span>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      {/* Recent Nightly Run History */}
      <div className="bg-slate-900 border border-slate-800 rounded-2xl overflow-hidden">
        <div className="px-4 py-3 border-b border-slate-800 flex items-center justify-between">
          <h3 className="text-sm font-bold text-white">Recent 12:00 AM IST Backup History</h3>
          <span className="text-xs text-slate-400">Last {data?.history?.length || 0} runs</span>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="bg-slate-950/80 text-slate-400 uppercase text-[11px]">
              <tr>
                <th className="px-4 py-2.5">Completed (IST)</th>
                <th className="px-4 py-2.5">Trigger</th>
                <th className="px-4 py-2.5 text-right">Completion</th>
                <th className="px-4 py-2.5 text-right">Tables</th>
                <th className="px-4 py-2.5 text-right">Rows Synced</th>
                <th className="px-4 py-2.5 text-right">Duration</th>
                <th className="px-4 py-2.5">Status</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/70">
              {(data?.history || []).length === 0 ? (
                <tr>
                  <td colSpan={7} className="px-4 py-6 text-center text-slate-500">
                    No backup runs recorded yet. Click &quot;Run Backup Now&quot; or wait for the 12:00 AM IST cron.
                  </td>
                </tr>
              ) : (
                data!.history.map((h, i) => (
                  <tr key={`${h.startedAt}-${i}`} className="hover:bg-slate-800/40">
                    <td className="px-4 py-2 font-mono text-slate-200">{h.completedAtIst || h.startedAt}</td>
                    <td className="px-4 py-2 text-slate-300">{h.trigger || 'cron'}</td>
                    <td className="px-4 py-2 text-right font-bold">
                      <span className={h.is100Percent ? 'text-emerald-400' : 'text-amber-400'}>
                        {h.completionPercent}%
                      </span>
                    </td>
                    <td className="px-4 py-2 text-right font-mono text-slate-300">
                      {h.completedTables}/{h.totalTables}
                    </td>
                    <td className="px-4 py-2 text-right font-mono text-slate-300">
                      {(h.totalSyncedRows || 0).toLocaleString()}
                    </td>
                    <td className="px-4 py-2 text-right font-mono text-slate-400">
                      {(h.durationMs / 1000).toFixed(1)}s
                    </td>
                    <td className="px-4 py-2">
                      <span
                        className={`px-2 py-0.5 rounded text-[11px] font-bold ${
                          h.is100Percent
                            ? 'bg-emerald-500/20 text-emerald-300'
                            : h.status === 'FAILED'
                            ? 'bg-rose-500/20 text-rose-300'
                            : 'bg-amber-500/20 text-amber-300'
                        }`}
                      >
                        {h.status}
                      </span>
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
