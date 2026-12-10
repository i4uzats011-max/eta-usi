'use client';

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Bell,
  Brain,
  Calendar,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Lock,
  PauseCircle,
  Plus,
  RefreshCw,
  Search,
  ShieldAlert,
  Tag,
  Unlock,
  X,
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

function normalizeYmd(raw?: string): string {
  const s = String(raw || '').trim();
  const m = s.match(/(\d{4}-\d{2}-\d{2})/);
  return m ? m[1] : '';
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

  // Calendar state (Red = has alerts, Green = no alerts)
  const now = new Date();
  const [calYear, setCalYear] = useState<number>(now.getFullYear());
  const [calMonth, setCalMonth] = useState<number>(now.getMonth()); // 0..11
  const [selectedDate, setSelectedDate] = useState<string>('ALL'); // 'ALL' or 'YYYY-MM-DD'
  const [search, setSearch] = useState('');

  // Quick Hold form
  const [holdReceiptInput, setHoldReceiptInput] = useState('');
  const [holdReasonInput, setHoldReasonInput] = useState('');

  // Super-simple 1-field inputs for Item Alert & Marka Alert
  const [quickItemName, setQuickItemName] = useState('');
  const [quickMarkaName, setQuickMarkaName] = useState('');

  const showToast = (msg: string) => {
    setToast(msg);
    setTimeout(() => setToast(null), 4500);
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

  // Count alerts per YYYY-MM-DD date for the calendar
  const alertsByDate = useMemo(() => {
    const map: Record<string, number> = {};
    for (const a of alerts) {
      const d = normalizeYmd(a.date);
      if (d) map[d] = (map[d] || 0) + 1;
    }
    return map;
  }, [alerts]);

  const calendarDays = useMemo(() => {
    const firstDay = new Date(calYear, calMonth, 1);
    const startWeekday = firstDay.getDay(); // 0=Sun
    const daysInMonth = new Date(calYear, calMonth + 1, 0).getDate();
    const cells: Array<{ ymd: string | null; day: number | null; count: number }> = [];
    for (let i = 0; i < startWeekday; i++) cells.push({ ymd: null, day: null, count: 0 });
    for (let d = 1; d <= daysInMonth; d++) {
      const ymd = `${calYear}-${String(calMonth + 1).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
      cells.push({ ymd, day: d, count: alertsByDate[ymd] || 0 });
    }
    return cells;
  }, [calYear, calMonth, alertsByDate]);

  const monthLabel = new Date(calYear, calMonth, 1).toLocaleString('en-US', { month: 'long', year: 'numeric' });

  const filteredAlerts = useMemo(() => {
    const q = search.trim().toLowerCase();
    return alerts
      .filter((a) => {
        if (selectedDate !== 'ALL' && normalizeYmd(a.date) !== selectedDate) return false;
        if (!q) return true;
        return (
          a.receipt.toLowerCase().includes(q) ||
          a.main_marka.toLowerCase().includes(q) ||
          a.party.toLowerCase().includes(q) ||
          a.commodity.toLowerCase().includes(q) ||
          a.matched_groups.join(' ').toLowerCase().includes(q)
        );
      })
      .sort((a, b) => {
        const da = normalizeYmd(a.date) || '0000-00-00';
        const db = normalizeYmd(b.date) || '0000-00-00';
        if (db !== da) return db.localeCompare(da); // Today on top, yesterday below
        return b.copy_probability_pct - a.copy_probability_pct;
      });
  }, [alerts, selectedDate, search]);

  const itemRules = useMemo(() => rules.filter((r) => r.ruleType === 'ITEM_CATEGORY'), [rules]);
  const markaRules = useMemo(() => rules.filter((r) => r.ruleType === 'MARKA_RISK'), [rules]);

  if (loading && alerts.length === 0 && rules.length === 0) {
    return (
      <div className="flex flex-col items-center justify-center rounded-2xl border border-slate-200 bg-white py-14">
        <RefreshCw className="h-6 w-6 animate-spin text-indigo-600" />
        <p className="mt-2 text-xs font-semibold text-slate-600">Loading Alerts, Copy ML &amp; Holding List…</p>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {/* Top Header & Sub-Tabs */}
      <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <span className="inline-flex h-8 w-8 items-center justify-center rounded-xl bg-rose-600 text-white">
              <Bell className="h-4 w-4" />
            </span>
            <div>
              <h2 className="text-base font-bold text-slate-900">
                Sales Head Alerts, Copy ML (/CP) &amp; Loading Hold
              </h2>
              <p className="text-[11px] text-slate-500">
                Red dates = Alerts received · Green dates = Clean (No Alerts). Click any date to see line-by-line alerts.
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {copyStats && (
              <span className="inline-flex items-center gap-1 rounded-full bg-indigo-50 px-2.5 py-1 text-[11px] font-bold text-indigo-700 ring-1 ring-indigo-200">
                <Brain className="h-3 w-3" />
                Copy ML: {copyStats.active_confirmed_copy} Copy · {copyStats.active_possible_copy} Possible
              </span>
            )}
            <button
              type="button"
              onClick={fetchData}
              disabled={loading}
              className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
              Refresh
            </button>
          </div>
        </div>

        <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 pt-3">
          <div className="inline-flex rounded-xl bg-slate-100 p-1 text-xs font-semibold">
            <button
              type="button"
              onClick={() => setSubTab('ALERTS')}
              className={`rounded-lg px-3 py-1.5 transition ${
                subTab === 'ALERTS' ? 'bg-slate-900 text-white' : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Date-Wise Alerts ({alerts.length})
            </button>
            <button
              type="button"
              onClick={() => setSubTab('RULES')}
              className={`rounded-lg px-3 py-1.5 transition ${
                subTab === 'RULES' ? 'bg-indigo-600 text-white' : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Add Item / Marka Alert ({rules.length})
            </button>
            <button
              type="button"
              onClick={() => setSubTab('HOLDING')}
              className={`rounded-lg px-3 py-1.5 transition ${
                subTab === 'HOLDING' ? 'bg-rose-600 text-white' : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Holding List ({holdingList.length})
            </button>
          </div>
        </div>
      </div>

      {toast && (
        <div className="flex items-center gap-2 rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-2 text-xs font-semibold text-emerald-800">
          <CheckCircle2 className="h-4 w-4 text-emerald-600" />
          {toast}
        </div>
      )}
      {error && (
        <div className="flex items-center gap-2 rounded-xl border border-rose-200 bg-rose-50 px-4 py-2 text-xs font-semibold text-rose-800">
          <AlertTriangle className="h-4 w-4 text-rose-600" />
          {error}
        </div>
      )}

      {/* TAB 1: DATE-WISE CALENDAR (RED = ALERTS, GREEN = NO ALERTS) + SIMPLE LINE-BY-LINE ALERTS */}
      {subTab === 'ALERTS' && (
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
          {/* Left: Clean Monthly Calendar */}
          <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm lg:col-span-4">
            <div className="mb-3 flex items-center justify-between">
              <button
                type="button"
                onClick={() => {
                  if (calMonth === 0) {
                    setCalMonth(11);
                    setCalYear((y) => y - 1);
                  } else {
                    setCalMonth((m) => m - 1);
                  }
                }}
                className="rounded-lg border border-slate-200 p-1.5 text-slate-600 hover:bg-slate-50"
              >
                <ChevronLeft className="h-4 w-4" />
              </button>
              <div className="flex items-center gap-1.5 text-xs font-bold text-slate-900">
                <Calendar className="h-3.5 w-3.5 text-indigo-600" />
                {monthLabel}
              </div>
              <button
                type="button"
                onClick={() => {
                  if (calMonth === 11) {
                    setCalMonth(0);
                    setCalYear((y) => y + 1);
                  } else {
                    setCalMonth((m) => m + 1);
                  }
                }}
                className="rounded-lg border border-slate-200 p-1.5 text-slate-600 hover:bg-slate-50"
              >
                <ChevronRight className="h-4 w-4" />
              </button>
            </div>

            <div className="grid grid-cols-7 gap-1 text-center text-[10px] font-bold text-slate-400">
              {['Su', 'Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa'].map((d) => (
                <div key={d} className="py-1">
                  {d}
                </div>
              ))}
            </div>

            <div className="mt-1 grid grid-cols-7 gap-1">
              {calendarDays.map((cell, idx) =>
                !cell.ymd ? (
                  <div key={`empty-${idx}`} />
                ) : (
                  <button
                    key={cell.ymd}
                    type="button"
                    onClick={() => setSelectedDate(selectedDate === cell.ymd ? 'ALL' : cell.ymd!)}
                    className={`relative flex h-9 flex-col items-center justify-center rounded-lg border text-xs font-bold transition ${
                      selectedDate === cell.ymd
                        ? 'ring-2 ring-slate-900 ring-offset-1'
                        : ''
                    } ${
                      cell.count > 0
                        ? 'border-rose-500 bg-rose-600 text-white hover:bg-rose-700'
                        : 'border-emerald-200 bg-emerald-50 text-emerald-800 hover:bg-emerald-100'
                    }`}
                    title={cell.count > 0 ? `${cell.ymd}: ${cell.count} Alert(s)` : `${cell.ymd}: No Alerts (Clean)`}
                  >
                    <span>{cell.day}</span>
                    {cell.count > 0 && (
                      <span className="text-[8px] font-black leading-none text-rose-100">{cell.count}</span>
                    )}
                  </button>
                )
              )}
            </div>

            <div className="mt-3 flex items-center justify-between border-t border-slate-100 pt-2.5 text-[10px] font-semibold">
              <div className="flex items-center gap-3">
                <span className="inline-flex items-center gap-1 text-rose-700">
                  <span className="h-2.5 w-2.5 rounded bg-rose-600" /> Alert Day
                </span>
                <span className="inline-flex items-center gap-1 text-emerald-700">
                  <span className="h-2.5 w-2.5 rounded border border-emerald-300 bg-emerald-100" /> No Alert
                </span>
              </div>
              {selectedDate !== 'ALL' && (
                <button
                  type="button"
                  onClick={() => setSelectedDate('ALL')}
                  className="font-bold text-indigo-600 hover:underline"
                >
                  Show All Dates
                </button>
              )}
            </div>
          </div>

          {/* Right: Clean Line-by-Line Alert Feed */}
          <div className="space-y-3 rounded-2xl border border-slate-200 bg-white p-4 shadow-sm lg:col-span-8">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setSelectedDate('ALL')}
                  className={`rounded-lg px-2.5 py-1 text-xs font-bold transition ${
                    selectedDate === 'ALL'
                      ? 'bg-slate-900 text-white'
                      : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
                  }`}
                >
                  All Alerts — Latest First ({alerts.length})
                </button>
                {selectedDate !== 'ALL' && (
                  <span className="rounded-lg bg-rose-50 px-2.5 py-1 text-xs font-bold text-rose-700">
                    {selectedDate} ({filteredAlerts.length})
                  </span>
                )}
              </div>
              <div className="relative">
                <Search className="pointer-events-none absolute left-2.5 top-2 h-3.5 w-3.5 text-slate-400" />
                <input
                  type="text"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="Search receipt, marka, item..."
                  className="h-8 w-52 rounded-lg border border-slate-200 pl-8 pr-3 text-xs focus:border-indigo-500 focus:outline-none"
                />
              </div>
            </div>

            {filteredAlerts.length === 0 ? (
              <div className="flex flex-col items-center justify-center rounded-xl border border-emerald-200 bg-emerald-50/50 py-10 text-center">
                <CheckCircle2 className="h-7 w-7 text-emerald-600" />
                <p className="mt-2 text-xs font-bold text-emerald-900">
                  {selectedDate === 'ALL' ? 'No active alerts!' : `No alerts on ${selectedDate} — Clean day!`}
                </p>
              </div>
            ) : (
              <div className="max-h-[480px] divide-y divide-slate-100 overflow-y-auto rounded-xl border border-slate-200">
                {filteredAlerts.slice(0, 150).map((a) => (
                  <div
                    key={a.receipt_id}
                    className={`flex flex-wrap items-center justify-between gap-2 px-3 py-2.5 text-xs ${
                      a.is_restricted_block ? 'bg-rose-50/50' : 'hover:bg-slate-50'
                    }`}
                  >
                    <div className="min-w-0 flex-1 space-y-0.5">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="font-mono font-black text-slate-900">#{a.receipt}</span>
                        <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-bold text-slate-600">
                          {a.warehouse}
                        </span>
                        {a.date && <span className="text-[10px] text-slate-400">{a.date}</span>}
                        <span className="font-bold text-indigo-800">{a.main_marka || a.party || '-'}</span>
                        <span className="text-slate-300">•</span>
                        <span className="font-semibold text-slate-900">{a.commodity}</span>
                        <span className="text-[10px] text-slate-500">
                          ({a.cartons} ctn · {a.cbm.toFixed(2)} m³)
                        </span>
                      </div>
                      <div className="flex flex-wrap items-center gap-1">
                        {a.copy_probability_pct >= 35 && (
                          <span
                            className={`rounded px-1.5 py-0.5 text-[9.5px] font-bold ${
                              a.copy_verdict === 'CONFIRMED_COPY'
                                ? 'bg-rose-600 text-white'
                                : 'bg-amber-500 text-white'
                            }`}
                          >
                            {a.copy_verdict === 'CONFIRMED_COPY'
                              ? `COPY ${a.copy_probability_pct}%`
                              : `POSSIBLE COPY ${a.copy_probability_pct}%`}
                          </span>
                        )}
                        {a.matched_groups.map((g) => (
                          <span
                            key={g}
                            className={`rounded px-1.5 py-0.5 text-[9.5px] font-semibold ${
                              /RESTRICTED/i.test(g)
                                ? 'bg-rose-100 text-rose-800'
                                : 'bg-amber-100 text-amber-900'
                            }`}
                          >
                            {g}
                          </span>
                        ))}
                      </div>
                    </div>

                    <div className="flex shrink-0 items-center gap-1.5">
                      {a.is_held ? (
                        a.can_release ? (
                          <button
                            type="button"
                            disabled={busy !== null}
                            onClick={() => runAction({ action: 'release_receipt', receipt: a.receipt }, `rel_${a.receipt}`)}
                            className="inline-flex items-center gap-1 rounded-md bg-emerald-600 px-2 py-1 text-[10px] font-bold text-white hover:bg-emerald-700"
                          >
                            <Unlock className="h-3 w-3" /> Unhold
                          </button>
                        ) : (
                          <span className="inline-flex items-center gap-1 rounded-md bg-rose-100 px-2 py-1 text-[10px] font-bold text-rose-700">
                            <Lock className="h-3 w-3" /> Held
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
                            <PauseCircle className="h-3 w-3" /> Hold
                          </button>
                        )
                      )}
                      {currentUser?.can_manage_rules && (
                        <button
                          type="button"
                          disabled={busy !== null}
                          onClick={() =>
                            runAction(
                              { action: 'acknowledge_alert', receipt: a.receipt, acknowledged: true },
                              `ack_${a.receipt}`
                            )
                          }
                          className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2 py-1 text-[10px] font-semibold text-slate-700 hover:border-emerald-300 hover:bg-emerald-50 hover:text-emerald-800"
                          title="Mark alert understood and remove from list"
                        >
                          <CheckCircle2 className="h-3 w-3" /> OK
                        </button>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {/* TAB 2: DEAD-SIMPLE 2-BOX ITEM & MARKA ALERT ADDER */}
      {subTab === 'RULES' && (
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
          {/* Box 1: Item Name Alert */}
          <div className="space-y-3 rounded-2xl border border-indigo-200 bg-white p-4 shadow-sm">
            <div>
              <h3 className="flex items-center gap-1.5 text-sm font-bold text-slate-900">
                <Tag className="h-4 w-4 text-indigo-600" />
                Item Name Alerts ({itemRules.length})
              </h3>
              <p className="mt-0.5 text-[11px] text-slate-500">
                Type any item name below — ML automatically catches exact &amp; similar item names.
              </p>
            </div>

            {currentUser?.can_manage_rules && (
              <form
                onSubmit={async (e) => {
                  e.preventDefault();
                  const val = quickItemName.trim();
                  if (!val) return;
                  const ok = await runAction(
                    {
                      action: 'add_rule',
                      ruleType: 'ITEM_CATEGORY',
                      name: val,
                      keywords: [val],
                      severity: 'HIGH_RISK',
                      blockAutoLoading: false,
                    },
                    'add_item_simple'
                  );
                  if (ok) setQuickItemName('');
                }}
                className="flex gap-2"
              >
                <input
                  type="text"
                  value={quickItemName}
                  onChange={(e) => setQuickItemName(e.target.value)}
                  placeholder="Enter item name (e.g. Smart Watch, Drone, Perfume)..."
                  className="h-9 flex-1 rounded-xl border border-slate-200 px-3 text-xs focus:border-indigo-500 focus:outline-none"
                />
                <button
                  type="submit"
                  disabled={busy !== null || !quickItemName.trim()}
                  className="inline-flex h-9 items-center gap-1 rounded-xl bg-indigo-600 px-4 text-xs font-bold text-white hover:bg-indigo-700 disabled:opacity-50"
                >
                  <Plus className="h-3.5 w-3.5" /> Add Item
                </button>
              </form>
            )}

            <div className="flex flex-wrap gap-1.5 pt-1">
              {itemRules.map((r) => (
                <span
                  key={r._id}
                  className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-xs font-semibold ${
                    r.severity === 'RESTRICTED'
                      ? 'border-rose-200 bg-rose-50 text-rose-800'
                      : 'border-indigo-200 bg-indigo-50/70 text-indigo-900'
                  }`}
                >
                  <span>{r.name}</span>
                  {currentUser?.can_manage_rules && (
                    <button
                      type="button"
                      onClick={() => runAction({ action: 'delete_rule', ruleId: r._id }, `del_${r._id}`)}
                      className="rounded-full p-0.5 text-slate-400 hover:bg-rose-100 hover:text-rose-700"
                      title="Remove item alert"
                    >
                      <X className="h-3 w-3" />
                    </button>
                  )}
                </span>
              ))}
            </div>
          </div>

          {/* Box 2: Marka Alert */}
          <div className="space-y-3 rounded-2xl border border-purple-200 bg-white p-4 shadow-sm">
            <div>
              <h3 className="flex items-center gap-1.5 text-sm font-bold text-slate-900">
                <Tag className="h-4 w-4 text-purple-600" />
                Marka Alerts ({markaRules.length})
              </h3>
              <p className="mt-0.5 text-[11px] text-slate-500">
                Type any Marka below — whenever cargo arrives for that Marka (exact or similar), you get an alert.
              </p>
            </div>

            {currentUser?.can_manage_rules && (
              <form
                onSubmit={async (e) => {
                  e.preventDefault();
                  const val = quickMarkaName.trim();
                  if (!val) return;
                  const ok = await runAction(
                    {
                      action: 'add_rule',
                      ruleType: 'MARKA_RISK',
                      name: val,
                      keywords: [val],
                      severity: 'HIGH_RISK',
                      blockAutoLoading: false,
                    },
                    'add_marka_simple'
                  );
                  if (ok) setQuickMarkaName('');
                }}
                className="flex gap-2"
              >
                <input
                  type="text"
                  value={quickMarkaName}
                  onChange={(e) => setQuickMarkaName(e.target.value)}
                  placeholder="Enter Marka (e.g. ABC/CP, SR/MK, XYZ)..."
                  className="h-9 flex-1 rounded-xl border border-slate-200 px-3 text-xs focus:border-purple-500 focus:outline-none"
                />
                <button
                  type="submit"
                  disabled={busy !== null || !quickMarkaName.trim()}
                  className="inline-flex h-9 items-center gap-1 rounded-xl bg-purple-600 px-4 text-xs font-bold text-white hover:bg-purple-700 disabled:opacity-50"
                >
                  <Plus className="h-3.5 w-3.5" /> Add Marka
                </button>
              </form>
            )}

            <div className="flex flex-wrap gap-1.5 pt-1">
              {markaRules.map((r) => (
                <span
                  key={r._id}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-purple-200 bg-purple-50/70 px-2.5 py-1 text-xs font-semibold text-purple-900"
                >
                  <span>{r.name}</span>
                  {currentUser?.can_manage_rules && (
                    <button
                      type="button"
                      onClick={() => runAction({ action: 'delete_rule', ruleId: r._id }, `del_${r._id}`)}
                      className="rounded-full p-0.5 text-slate-400 hover:bg-rose-100 hover:text-rose-700"
                      title="Remove marka alert"
                    >
                      <X className="h-3 w-3" />
                    </button>
                  )}
                </span>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* TAB 3: HOLDING LIST FOR LOADING */}
      {subTab === 'HOLDING' && (
        <div className="space-y-3 rounded-2xl border border-rose-200 bg-white p-4 shadow-sm">
          {currentUser?.can_place_hold && (
            <div className="flex flex-wrap items-end gap-2 rounded-xl border border-slate-200 bg-slate-50 p-3">
              <div className="min-w-[200px] flex-1">
                <label className="block text-[10px] font-bold uppercase text-slate-500">
                  Put Receipt on Hold for Loading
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
                <label className="block text-[10px] font-bold uppercase text-slate-500">Reason</label>
                <input
                  type="text"
                  value={holdReasonInput}
                  onChange={(e) => setHoldReasonInput(e.target.value)}
                  placeholder="Optional hold reason..."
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
                <PauseCircle className="h-3.5 w-3.5" /> Hold
              </button>
            </div>
          )}

          <div className="max-h-[460px] divide-y divide-slate-100 overflow-y-auto rounded-xl border border-slate-200">
            {holdingList.length === 0 ? (
              <div className="px-4 py-8 text-center text-xs text-slate-500">
                No receipts are currently on Loading Hold (all goods are Unheld by default).
              </div>
            ) : (
              holdingList.map((h) => (
                <div key={h.receipt_id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2.5 text-xs hover:bg-rose-50/30">
                  <div className="space-y-0.5">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="font-mono font-black text-slate-900">#{h.receipt}</span>
                      <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-bold text-slate-600">{h.warehouse}</span>
                      <span className="font-bold text-indigo-800">{h.main_marka || h.party || '-'}</span>
                      <span className="text-slate-300">•</span>
                      <span className="font-semibold text-slate-800">{h.commodity}</span>
                      <span className="text-[10px] text-slate-500">({h.cartons} ctn · {h.cbm.toFixed(2)} m³)</span>
                    </div>
                    <div className="flex items-center gap-2 text-[10px] text-slate-500">
                      <span className="inline-flex items-center gap-1 rounded bg-rose-100 px-1.5 py-0.5 font-bold text-rose-800">
                        <Lock className="h-2.5 w-2.5" /> Held by {h.held_by} ({h.held_by_role})
                      </span>
                      <span>{h.hold_reason}</span>
                    </div>
                  </div>
                  {h.can_release ? (
                    <button
                      type="button"
                      disabled={busy !== null}
                      onClick={() => runAction({ action: 'release_receipt', receipt: h.receipt }, `rel_${h.receipt}`)}
                      className="inline-flex items-center gap-1 rounded-md bg-emerald-600 px-2.5 py-1 text-[10px] font-bold text-white hover:bg-emerald-700"
                    >
                      <Unlock className="h-3 w-3" /> Unhold
                    </button>
                  ) : (
                    <span
                      title={h.release_blocked_reason}
                      className="inline-flex items-center gap-1 rounded-md bg-slate-100 px-2 py-1 text-[10px] font-semibold text-slate-500"
                    >
                      <ShieldAlert className="h-3 w-3" /> Owner Only
                    </span>
                  )}
                </div>
              ))
            )}
          </div>
        </div>
      )}
    </div>
  );
}
