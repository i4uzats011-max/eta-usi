'use client';

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Bell,
  Brain,
  CheckCircle2,
  Lock,
  PauseCircle,
  Plus,
  RefreshCw,
  Search,
  ShieldAlert,
  Tag,
  Trash2,
  Unlock,
} from 'lucide-react';

interface AlertRule {
  _id: string;
  ruleKey?: string;
  ruleType: 'ITEM_CATEGORY' | 'MARKA_RISK';
  name: string;
  keywords: string[];
  severity: 'RESTRICTED' | 'HIGH_RISK' | 'WATCH';
  blockAutoLoading: boolean;
  lastPriorityLoading: boolean;
  active: boolean;
  notes?: string;
  createdBy?: string;
}

interface LiveAlertItem {
  receipt_id: string;
  receipt: string;
  warehouse: string;
  date: string;
  party: string;
  main_marka: string;
  sub_marka: string;
  commodity: string;
  cartons: number;
  cbm: number;
  weight_kg: number;
  is_held: boolean;
  is_acknowledged?: boolean;
  acknowledged_by?: string;
  held_by: string;
  held_by_role: string;
  can_release: boolean;
  is_restricted_block: boolean;
  restricted_approved: boolean;
  is_copy_shoes_alert: boolean;
  is_last_priority: boolean;
  matched_groups: string[];
  matched_rules: Array<{ rule_name: string; rule_type: string; severity: string; matched_keyword: string }>;
  copy_probability_pct: number;
  copy_verdict: 'CONFIRMED_COPY' | 'POSSIBLE_COPY' | 'CLEAN';
  has_cp_marka: boolean;
  copy_reasons: string[];
  severity: 'RESTRICTED' | 'HIGH_RISK' | 'WATCH';
}

interface HoldingItem {
  receipt_id: string;
  receipt: string;
  warehouse: string;
  date: string;
  party: string;
  main_marka: string;
  commodity: string;
  cartons: number;
  cbm: number;
  weight_kg: number;
  hold_reason: string;
  held_by: string;
  held_by_role: string;
  held_at: string | null;
  can_release: boolean;
  release_blocked_reason: string;
  copy_probability_pct: number;
  matched_groups: string[];
}

interface OpenReceiptOption {
  receipt_id: string;
  receipt: string;
  warehouse: string;
  main_marka: string;
  party: string;
  commodity: string;
  cartons: number;
  cbm: number;
  copy_probability_pct: number;
}

export default function SalesHeadAlertsAndHoldPanel() {
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);

  const [subTab, setSubTab] = useState<'ALERTS' | 'HOLDING' | 'RULES'>('ALERTS');
  const [currentUser, setCurrentUser] = useState<{
    username: string;
    role: string;
    can_manage_rules: boolean;
    can_place_hold: boolean;
  } | null>(null);
  const [rules, setRules] = useState<AlertRule[]>([]);
  const [alerts, setAlerts] = useState<LiveAlertItem[]>([]);
  const [holdingList, setHoldingList] = useState<HoldingItem[]>([]);
  const [openReceipts, setOpenReceipts] = useState<OpenReceiptOption[]>([]);
  const [copyStats, setCopyStats] = useState<{
    total_scanned: number;
    historical_cp_count: number;
    known_cp_markas: number;
    active_confirmed_copy: number;
    active_possible_copy: number;
    active_restricted: number;
  } | null>(null);

  // Filters
  const [alertFilter, setAlertFilter] = useState<'ALL' | 'RESTRICTED' | 'COPY' | 'MARKA'>('ALL');
  const [search, setSearch] = useState('');

  // Quick Hold form
  const [holdReceiptInput, setHoldReceiptInput] = useState('');
  const [holdReasonInput, setHoldReasonInput] = useState('');

  // Add Rule form
  const [newRuleType, setNewRuleType] = useState<'ITEM_CATEGORY' | 'MARKA_RISK'>('ITEM_CATEGORY');
  const [newRuleName, setNewRuleName] = useState('');
  const [newRuleKeywords, setNewRuleKeywords] = useState('');
  const [newRuleSeverity, setNewRuleSeverity] = useState<'RESTRICTED' | 'HIGH_RISK' | 'WATCH'>('HIGH_RISK');
  const [newRuleBlock, setNewRuleBlock] = useState(false);

  const showToast = (msg: string) => {
    setToast(msg);
    setTimeout(() => setToast(null), 5000);
  };

  const fetchData = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch('/api/sales/alerts-and-hold', { cache: 'no-store' });
      const data = await res.json();
      if (!res.ok || !data?.success) throw new Error(data?.error || 'Failed to load alerts & holding list');
      setCurrentUser(data.current_user || null);
      setRules(data.rules || []);
      setAlerts(data.alerts || []);
      setHoldingList(data.holding_list || []);
      setOpenReceipts(data.open_receipts || []);
      setCopyStats(data.copy_ml_summary || null);
    } catch (e: any) {
      setError(e?.message || 'Error loading alerts');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchData();
  }, [fetchData]);

  const runAction = async (payload: Record<string, any>, tag: string) => {
    setBusy(tag);
    setError(null);
    try {
      const res = await fetch('/api/sales/alerts-and-hold', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const data = await res.json();
      if (!res.ok || !data?.success) throw new Error(data?.error || 'Action failed');
      if (data.message) showToast(data.message);
      await fetchData();
      return true;
    } catch (e: any) {
      setError(e?.message || 'Action failed');
      return false;
    } finally {
      setBusy(null);
    }
  };

  const filteredAlerts = useMemo(() => {
    const q = search.trim().toLowerCase();
    return alerts.filter((a) => {
      if (alertFilter === 'RESTRICTED' && !a.is_restricted_block && a.severity !== 'RESTRICTED') return false;
      if (alertFilter === 'COPY' && a.copy_probability_pct < 35) return false;
      if (alertFilter === 'MARKA' && !a.has_cp_marka && !a.matched_rules.some((r) => r.rule_type === 'MARKA_RISK')) {
        return false;
      }
      if (!q) return true;
      return (
        a.receipt.toLowerCase().includes(q) ||
        a.main_marka.toLowerCase().includes(q) ||
        a.party.toLowerCase().includes(q) ||
        a.commodity.toLowerCase().includes(q) ||
        a.matched_groups.join(' ').toLowerCase().includes(q)
      );
    });
  }, [alerts, alertFilter, search]);

  if (loading && alerts.length === 0 && rules.length === 0) {
    return (
      <div className="flex flex-col items-center justify-center rounded-2xl border border-slate-200 bg-white py-14">
        <RefreshCw className="h-6 w-6 animate-spin text-indigo-600" />
        <p className="mt-2 text-xs font-semibold text-slate-600">Scanning Copy-Item ML, Alerts &amp; Holding List…</p>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {/* Top Banner */}
      <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <span className="inline-flex h-8 w-8 items-center justify-center rounded-xl bg-rose-600 text-white">
                <Bell className="h-4 w-4" />
              </span>
              <h2 className="text-base font-bold text-slate-900">
                Sales Head Alerts, Copy-Item ML (/CP) &amp; Loading Holding List
              </h2>
              {copyStats && (
                <span className="inline-flex items-center gap-1 rounded-full bg-indigo-50 px-2.5 py-0.5 text-[11px] font-bold text-indigo-700 ring-1 ring-indigo-200">
                  <Brain className="h-3 w-3" />
                  Copy ML ({copyStats.total_scanned} scanned · {copyStats.known_cp_markas} /CP markas learned)
                </span>
              )}
            </div>
            <p className="mt-1 text-xs text-slate-500">
              Restricted items (Lighter Parts, Sex Toys) auto-block unless approved. Sales Head holds can ONLY be released by Sales Head; Loader holds ONLY by the same user.
            </p>
          </div>

          <button
            type="button"
            onClick={fetchData}
            disabled={loading}
            className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
            Refresh
          </button>
        </div>

        {/* KPI Strip + Sub-Tabs */}
        <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 pt-3">
          <div className="inline-flex rounded-xl bg-slate-100 p-1 text-xs font-semibold">
            <button
              type="button"
              onClick={() => setSubTab('ALERTS')}
              className={`rounded-lg px-3 py-1.5 transition ${
                subTab === 'ALERTS' ? 'bg-slate-900 text-white' : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Live Alerts &amp; Copy ML ({alerts.length})
            </button>
            <button
              type="button"
              onClick={() => setSubTab('HOLDING')}
              className={`rounded-lg px-3 py-1.5 transition ${
                subTab === 'HOLDING' ? 'bg-rose-600 text-white' : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Holding List for Loading ({holdingList.length})
            </button>
            <button
              type="button"
              onClick={() => setSubTab('RULES')}
              className={`rounded-lg px-3 py-1.5 transition ${
                subTab === 'RULES' ? 'bg-indigo-600 text-white' : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Item &amp; Marka Alert Rules ({rules.length})
            </button>
          </div>

          {copyStats && (
            <div className="flex flex-wrap items-center gap-2 text-[11px] font-semibold">
              <span className="rounded-lg bg-rose-50 px-2.5 py-1 text-rose-700 ring-1 ring-rose-200">
                Restricted: {copyStats.active_restricted}
              </span>
              <span className="rounded-lg bg-amber-50 px-2.5 py-1 text-amber-800 ring-1 ring-amber-200">
                Confirmed Copy (/CP): {copyStats.active_confirmed_copy}
              </span>
              <span className="rounded-lg bg-sky-50 px-2.5 py-1 text-sky-800 ring-1 ring-sky-200">
                Possible Copy ML: {copyStats.active_possible_copy}
              </span>
            </div>
          )}
        </div>
      </div>

      {toast && (
        <div className="flex items-center gap-2 rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-2.5 text-xs font-semibold text-emerald-800">
          <CheckCircle2 className="h-4 w-4 text-emerald-600" />
          {toast}
        </div>
      )}
      {error && (
        <div className="flex items-center gap-2 rounded-xl border border-rose-200 bg-rose-50 px-4 py-2.5 text-xs font-semibold text-rose-800">
          <AlertTriangle className="h-4 w-4 text-rose-600" />
          {error}
        </div>
      )}

      {/* TAB 1: LIVE ALERTS & COPY ML */}
      {subTab === 'ALERTS' && (
        <div className="space-y-3 rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-1.5">
              {(
                [
                  { id: 'ALL', label: `All Alerts (${alerts.length})` },
                  { id: 'RESTRICTED', label: 'Restricted (Lighter / Sex Toys)' },
                  { id: 'COPY', label: 'Copy ML / /CP Marka' },
                  { id: 'MARKA', label: 'Marka Risk Alerts' },
                ] as const
              ).map((f) => (
                <button
                  key={f.id}
                  type="button"
                  onClick={() => setAlertFilter(f.id)}
                  className={`rounded-lg px-2.5 py-1.5 text-[11px] font-semibold transition ${
                    alertFilter === f.id ? 'bg-slate-900 text-white' : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
                  }`}
                >
                  {f.label}
                </button>
              ))}
            </div>
            <div className="relative">
              <Search className="pointer-events-none absolute left-2.5 top-2 h-3.5 w-3.5 text-slate-400" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search receipt, marka, item..."
                className="h-8 w-56 rounded-lg border border-slate-200 pl-8 pr-3 text-xs focus:border-indigo-500 focus:outline-none"
              />
            </div>
          </div>

          <div className="max-h-[540px] overflow-auto rounded-xl border border-slate-200">
            <table className="w-full min-w-[1000px] border-collapse text-left text-xs">
              <thead className="sticky top-0 bg-slate-50 text-[10px] font-bold uppercase tracking-wider text-slate-500">
                <tr className="border-b border-slate-200">
                  <th className="px-3 py-2">Receipt &amp; WH</th>
                  <th className="px-3 py-2">Marka / Party</th>
                  <th className="px-3 py-2">Item &amp; Balance</th>
                  <th className="px-3 py-2">Copy ML (/CP)</th>
                  <th className="px-3 py-2">Alert Triggers &amp; Loading Rule</th>
                  <th className="px-3 py-2 text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {filteredAlerts.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="px-4 py-8 text-center text-slate-500">
                      No active warehouse receipts match this alert filter.
                    </td>
                  </tr>
                ) : (
                  filteredAlerts.slice(0, 150).map((a) => (
                    <tr key={a.receipt_id} className={a.is_restricted_block ? 'bg-rose-50/40' : 'hover:bg-slate-50'}>
                      <td className="px-3 py-2.5 align-top">
                        <div className="font-bold text-slate-900">{a.receipt}</div>
                        <div className="text-[10px] text-slate-500">
                          {a.warehouse} {a.date ? `• ${a.date}` : ''}
                        </div>
                      </td>
                      <td className="px-3 py-2.5 align-top">
                        <div className="font-semibold text-indigo-800">{a.main_marka || a.party || '-'}</div>
                        {a.has_cp_marka && (
                          <span className="mt-0.5 inline-block rounded bg-rose-600 px-1.5 py-0.5 text-[9px] font-bold text-white">
                            /CP COPY MARKA
                          </span>
                        )}
                      </td>
                      <td className="max-w-[220px] whitespace-normal break-words px-3 py-2.5 align-top">
                        <div className="font-medium text-slate-900">{a.commodity}</div>
                        <div className="mt-0.5 text-[10px] text-slate-500">
                          {a.cartons} ctn · {a.cbm.toFixed(2)} m³ · {a.weight_kg} kg
                        </div>
                      </td>
                      <td className="px-3 py-2.5 align-top">
                        {a.copy_probability_pct >= 35 ? (
                          <div>
                            <span
                              className={`inline-block rounded px-1.5 py-0.5 text-[10px] font-bold ${
                                a.copy_verdict === 'CONFIRMED_COPY'
                                  ? 'bg-rose-100 text-rose-800'
                                  : 'bg-amber-100 text-amber-900'
                              }`}
                            >
                              {a.copy_probability_pct}% {a.copy_verdict === 'CONFIRMED_COPY' ? 'COPY' : 'POSSIBLE'}
                            </span>
                            {a.copy_reasons[0] && (
                              <div className="mt-0.5 max-w-[180px] text-[10px] text-slate-500">{a.copy_reasons[0]}</div>
                            )}
                          </div>
                        ) : (
                          <span className="text-[11px] text-slate-400">Clean ({a.copy_probability_pct}%)</span>
                        )}
                      </td>
                      <td className="max-w-[260px] whitespace-normal px-3 py-2.5 align-top">
                        <div className="flex flex-wrap gap-1">
                          {a.matched_groups.map((g) => (
                            <span
                              key={g}
                              className={`rounded px-1.5 py-0.5 text-[10px] font-semibold ${
                                /RESTRICTED/i.test(g)
                                  ? 'bg-rose-600 text-white'
                                  : 'bg-amber-100 text-amber-900'
                              }`}
                            >
                              {g}
                            </span>
                          ))}
                        </div>
                        <div className="mt-1 text-[10px] text-slate-500">
                          {a.is_held
                            ? `HELD by ${a.held_by} (${a.held_by_role}) — Blocked from loading`
                            : a.is_restricted_block && !a.restricted_approved
                              ? 'Blocked from auto-loading until Sales Head approves'
                              : 'Auto-placed LAST (Door Side) in Loading Plan'}
                        </div>
                      </td>
                      <td className="px-3 py-2.5 text-right align-top">
                        <div className="inline-flex flex-col items-end gap-1">
                          {a.is_held ? (
                            a.can_release ? (
                              <button
                                type="button"
                                disabled={busy !== null}
                                onClick={() => runAction({ action: 'release_receipt', receipt: a.receipt }, `rel_${a.receipt}`)}
                                className="inline-flex items-center gap-1 rounded-md bg-emerald-600 px-2 py-1 text-[10px] font-bold text-white hover:bg-emerald-700"
                              >
                                <Unlock className="h-3 w-3" /> Release Hold
                              </button>
                            ) : (
                              <span className="inline-flex items-center gap-1 rounded-md bg-slate-100 px-2 py-1 text-[10px] font-semibold text-slate-500">
                                <Lock className="h-3 w-3" /> Held by {a.held_by}
                              </span>
                            )
                          ) : (
                            currentUser?.can_place_hold && (
                              <button
                                type="button"
                                disabled={busy !== null}
                                onClick={() =>
                                  runAction(
                                    {
                                      action: 'hold_receipt',
                                      receipt: a.receipt,
                                      reason: `Alert hold: ${a.matched_groups.join(', ') || 'Sales Head review'}`,
                                    },
                                    `hold_${a.receipt}`
                                  )
                                }
                                className="inline-flex items-center gap-1 rounded-md bg-rose-600 px-2 py-1 text-[10px] font-bold text-white hover:bg-rose-700"
                              >
                                <PauseCircle className="h-3 w-3" /> Hold for Loading
                              </button>
                            )
                          )}
                          <button
                            type="button"
                            disabled={busy !== null}
                            onClick={() =>
                              runAction(
                                { action: 'acknowledge_alert', receipt: a.receipt, acknowledged: !a.is_acknowledged },
                                `ack_${a.receipt}`
                              )
                            }
                            className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-slate-50 px-2 py-0.5 text-[10px] font-semibold text-slate-700 hover:bg-emerald-50 hover:text-emerald-800 hover:border-emerald-300"
                            title="Mark alert understood / action taken and remove from active list"
                          >
                            <CheckCircle2 className="h-3 w-3" /> {a.is_acknowledged ? 'Restore' : 'OK / Remove'}
                          </button>
                          {a.is_restricted_block && currentUser?.can_manage_rules && (
                            <button
                              type="button"
                              disabled={busy !== null}
                              onClick={() =>
                                runAction(
                                  {
                                    action: 'approve_restricted',
                                    receipt: a.receipt,
                                    approve: !a.restricted_approved,
                                  },
                                  `appr_${a.receipt}`
                                )
                              }
                              className={`rounded-md border px-2 py-0.5 text-[10px] font-semibold ${
                                a.restricted_approved
                                  ? 'border-rose-300 bg-rose-50 text-rose-700'
                                  : 'border-emerald-300 bg-emerald-50 text-emerald-700'
                              }`}
                            >
                              {a.restricted_approved ? 'Revoke Approval' : 'Approve Restricted'}
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* TAB 2: HOLDING LIST FOR LOADING */}
      {subTab === 'HOLDING' && (
        <div className="space-y-3 rounded-2xl border border-rose-200 bg-white p-4 shadow-sm">
          {currentUser?.can_place_hold && (
            <div className="flex flex-wrap items-end gap-2 rounded-xl border border-slate-200 bg-slate-50 p-3">
              <div className="min-w-[200px] flex-1">
                <label className="block text-[10px] font-bold uppercase text-slate-500">
                  Put Any Receipt on Hold for Loading
                </label>
                <input
                  list="open-receipts-hold-list"
                  value={holdReceiptInput}
                  onChange={(e) => setHoldReceiptInput(e.target.value)}
                  placeholder="Enter or select receipt #..."
                  className="mt-1 h-8 w-full rounded-lg border border-slate-200 bg-white px-2.5 text-xs focus:border-rose-500 focus:outline-none"
                />
                <datalist id="open-receipts-hold-list">
                  {openReceipts.map((r) => (
                    <option key={r.receipt_id} value={r.receipt}>
                      {r.warehouse} · {r.main_marka || r.party} · {r.commodity} ({r.cartons} ctn)
                    </option>
                  ))}
                </datalist>
              </div>
              <div className="min-w-[220px] flex-[2]">
                <label className="block text-[10px] font-bold uppercase text-slate-500">Hold Reason</label>
                <input
                  type="text"
                  value={holdReasonInput}
                  onChange={(e) => setHoldReasonInput(e.target.value)}
                  placeholder="e.g. Payment pending / Copy check / Sales Head permission required"
                  className="mt-1 h-8 w-full rounded-lg border border-slate-200 bg-white px-2.5 text-xs focus:border-rose-500 focus:outline-none"
                />
              </div>
              <button
                type="button"
                disabled={busy !== null || !holdReceiptInput.trim()}
                onClick={async () => {
                  const ok = await runAction(
                    {
                      action: 'hold_receipt',
                      receipt: holdReceiptInput.trim(),
                      reason: holdReasonInput.trim() || 'Held for loading',
                    },
                    'quick_hold'
                  );
                  if (ok) {
                    setHoldReceiptInput('');
                    setHoldReasonInput('');
                  }
                }}
                className="inline-flex h-8 items-center gap-1 rounded-lg bg-rose-600 px-3 text-xs font-bold text-white hover:bg-rose-700 disabled:opacity-50"
              >
                <PauseCircle className="h-3.5 w-3.5" /> Put on Hold
              </button>
            </div>
          )}

          <div className="max-h-[480px] overflow-auto rounded-xl border border-slate-200">
            <table className="w-full min-w-[900px] border-collapse text-left text-xs">
              <thead className="sticky top-0 bg-rose-50 text-[10px] font-bold uppercase tracking-wider text-rose-800">
                <tr className="border-b border-rose-200">
                  <th className="px-3 py-2">Receipt &amp; WH</th>
                  <th className="px-3 py-2">Marka / Party</th>
                  <th className="px-3 py-2">Item &amp; Balance</th>
                  <th className="px-3 py-2">Held By (Owner Lock)</th>
                  <th className="px-3 py-2">Reason</th>
                  <th className="px-3 py-2 text-right">Release</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {holdingList.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="px-4 py-8 text-center text-slate-500">
                      No receipts are currently on Loading Hold.
                    </td>
                  </tr>
                ) : (
                  holdingList.map((h) => (
                    <tr key={h.receipt_id} className="hover:bg-rose-50/30">
                      <td className="px-3 py-2.5">
                        <div className="font-bold text-slate-900">{h.receipt}</div>
                        <div className="text-[10px] text-slate-500">{h.warehouse} {h.date ? `• ${h.date}` : ''}</div>
                      </td>
                      <td className="px-3 py-2.5 font-semibold text-indigo-800">{h.main_marka || h.party || '-'}</td>
                      <td className="px-3 py-2.5">
                        <div className="font-medium text-slate-800">{h.commodity}</div>
                        <div className="text-[10px] text-slate-500">
                          {h.cartons} ctn · {h.cbm.toFixed(2)} m³ · {h.weight_kg} kg
                        </div>
                      </td>
                      <td className="px-3 py-2.5">
                        <span className="inline-flex items-center gap-1 rounded bg-rose-100 px-2 py-0.5 text-[10px] font-bold text-rose-800">
                          <Lock className="h-3 w-3" /> {h.held_by} ({h.held_by_role})
                        </span>
                      </td>
                      <td className="max-w-[240px] whitespace-normal px-3 py-2.5 text-[11px] text-slate-700">
                        {h.hold_reason}
                      </td>
                      <td className="px-3 py-2.5 text-right">
                        {h.can_release ? (
                          <button
                            type="button"
                            disabled={busy !== null}
                            onClick={() => runAction({ action: 'release_receipt', receipt: h.receipt }, `rel_${h.receipt}`)}
                            className="inline-flex items-center gap-1 rounded-md bg-emerald-600 px-2.5 py-1 text-[10px] font-bold text-white hover:bg-emerald-700"
                          >
                            <Unlock className="h-3 w-3" /> Release with Permission
                          </button>
                        ) : (
                          <span
                            title={h.release_blocked_reason}
                            className="inline-flex items-center gap-1 rounded-md bg-slate-100 px-2 py-1 text-[10px] font-semibold text-slate-500"
                          >
                            <ShieldAlert className="h-3 w-3" /> Owner Only
                          </span>
                        )}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* TAB 3: CONFIGURABLE ITEM & MARKA ALERT RULES */}
      {subTab === 'RULES' && (
        <div className="space-y-3 rounded-2xl border border-indigo-200 bg-white p-4 shadow-sm">
          {currentUser?.can_manage_rules && (
            <div className="grid grid-cols-1 gap-2 rounded-xl border border-indigo-100 bg-indigo-50/40 p-3 sm:grid-cols-12">
              <div className="sm:col-span-2">
                <label className="block text-[10px] font-bold uppercase text-slate-500">Alert Type</label>
                <select
                  value={newRuleType}
                  onChange={(e) => setNewRuleType(e.target.value as 'ITEM_CATEGORY' | 'MARKA_RISK')}
                  className="mt-1 h-8 w-full rounded-lg border border-slate-200 bg-white px-2 text-xs font-semibold"
                >
                  <option value="ITEM_CATEGORY">Item Category Alert</option>
                  <option value="MARKA_RISK">Marka Risk Alert</option>
                </select>
              </div>
              <div className="sm:col-span-3">
                <label className="block text-[10px] font-bold uppercase text-slate-500">Rule Name</label>
                <input
                  type="text"
                  value={newRuleName}
                  onChange={(e) => setNewRuleName(e.target.value)}
                  placeholder={newRuleType === 'MARKA_RISK' ? 'e.g. Risky Marka XYZ' : 'e.g. Drones / Walkie Talkie'}
                  className="mt-1 h-8 w-full rounded-lg border border-slate-200 bg-white px-2.5 text-xs"
                />
              </div>
              <div className="sm:col-span-4">
                <label className="block text-[10px] font-bold uppercase text-slate-500">
                  {newRuleType === 'MARKA_RISK' ? 'Marka Keywords (comma separated)' : 'Item Keywords (comma separated)'}
                </label>
                <input
                  type="text"
                  value={newRuleKeywords}
                  onChange={(e) => setNewRuleKeywords(e.target.value)}
                  placeholder={newRuleType === 'MARKA_RISK' ? 'e.g. ABC/CP, RISKY01, MK-9' : 'e.g. drone, walkie talkie, gps'}
                  className="mt-1 h-8 w-full rounded-lg border border-slate-200 bg-white px-2.5 text-xs"
                />
              </div>
              <div className="sm:col-span-2">
                <label className="block text-[10px] font-bold uppercase text-slate-500">Severity</label>
                <select
                  value={newRuleSeverity}
                  onChange={(e) => {
                    const v = e.target.value as 'RESTRICTED' | 'HIGH_RISK' | 'WATCH';
                    setNewRuleSeverity(v);
                    if (v === 'RESTRICTED') setNewRuleBlock(true);
                  }}
                  className="mt-1 h-8 w-full rounded-lg border border-slate-200 bg-white px-2 text-xs font-semibold"
                >
                  <option value="HIGH_RISK">High Risk (Last Priority)</option>
                  <option value="RESTRICTED">Restricted (Block Auto-Load)</option>
                  <option value="WATCH">Watch Alert Only</option>
                </select>
              </div>
              <div className="flex items-end sm:col-span-1">
                <button
                  type="button"
                  disabled={busy !== null || !newRuleName.trim() || !newRuleKeywords.trim()}
                  onClick={async () => {
                    const ok = await runAction(
                      {
                        action: 'add_rule',
                        ruleType: newRuleType,
                        name: newRuleName.trim(),
                        keywords: newRuleKeywords.trim(),
                        severity: newRuleSeverity,
                        blockAutoLoading: newRuleBlock || newRuleSeverity === 'RESTRICTED',
                      },
                      'add_rule'
                    );
                    if (ok) {
                      setNewRuleName('');
                      setNewRuleKeywords('');
                      setNewRuleBlock(false);
                    }
                  }}
                  className="inline-flex h-8 w-full items-center justify-center gap-1 rounded-lg bg-indigo-600 px-2.5 text-xs font-bold text-white hover:bg-indigo-700 disabled:opacity-50"
                >
                  <Plus className="h-3.5 w-3.5" /> Add
                </button>
              </div>
            </div>
          )}

          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
            {rules.map((r) => (
              <div
                key={r._id}
                className={`rounded-xl border p-3 text-xs ${
                  !r.active
                    ? 'border-slate-200 bg-slate-50 opacity-60'
                    : r.severity === 'RESTRICTED'
                      ? 'border-rose-200 bg-rose-50/40'
                      : 'border-slate-200 bg-white'
                }`}
              >
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <div className="flex flex-wrap items-center gap-1">
                      <span
                        className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[9px] font-bold ${
                          r.ruleType === 'MARKA_RISK'
                            ? 'bg-purple-100 text-purple-800'
                            : 'bg-indigo-100 text-indigo-800'
                        }`}
                      >
                        <Tag className="h-2.5 w-2.5" />
                        {r.ruleType === 'MARKA_RISK' ? 'MARKA' : 'ITEM'}
                      </span>
                      <span
                        className={`rounded px-1.5 py-0.5 text-[9px] font-bold ${
                          r.severity === 'RESTRICTED'
                            ? 'bg-rose-600 text-white'
                            : r.severity === 'HIGH_RISK'
                              ? 'bg-amber-100 text-amber-900'
                              : 'bg-slate-200 text-slate-700'
                        }`}
                      >
                        {r.severity}
                      </span>
                    </div>
                    <div className="mt-1 font-bold text-slate-900">{r.name}</div>
                  </div>

                  {currentUser?.can_manage_rules && (
                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        onClick={() => runAction({ action: 'toggle_rule', ruleId: r._id }, `tog_${r._id}`)}
                        className={`rounded px-2 py-0.5 text-[10px] font-bold ${
                          r.active ? 'bg-emerald-100 text-emerald-800' : 'bg-slate-200 text-slate-600'
                        }`}
                      >
                        {r.active ? 'ON' : 'OFF'}
                      </button>
                      {!r.ruleKey && (
                        <button
                          type="button"
                          onClick={() => runAction({ action: 'delete_rule', ruleId: r._id }, `del_${r._id}`)}
                          className="rounded p-1 text-slate-400 hover:bg-rose-50 hover:text-rose-600"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      )}
                    </div>
                  )}
                </div>

                <div className="mt-2 flex flex-wrap gap-1">
                  {r.keywords.slice(0, 10).map((kw) => (
                    <span key={kw} className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-medium text-slate-700">
                      {kw}
                    </span>
                  ))}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
