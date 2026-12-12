'use client';

import React, { useEffect, useState } from 'react';
import { AlertTriangle, CheckCircle2, Lock, Package, RefreshCw, Ship, Warehouse, X } from 'lucide-react';

interface Triple {
  ctn: number;
  cbm: number;
  kg: number;
}

interface ReceiptHistoryResponse {
  receipt_summary: {
    receipt: string;
    warehouse: string;
    date: string;
    party: string;
    main_marka: string;
    sub_marka: string;
    commodity: string;
    status: string;
    stockstatus: string;
    china_synced: boolean;
    china_status: string;
    last_china_sync_at: string | null;
  };
  db_totals: {
    received: Triple;
    loaded_in_containers: Triple;
    balance_in_db: Triple;
  };
  china_totals: {
    received: Triple;
    delivered: Triple;
    balance: Triple;
  } | null;
  comparison?: {
    diff_received: Triple;
    diff_delivered_vs_loaded: Triple;
    diff_balance: Triple;
  } | null;
  ml_audit?: {
    is_verified_for_loading: boolean;
    exception_category: string;
    severity: string;
    ml_anomaly_score: number;
    ml_confidence_pct: number;
    ml_diagnosis: string;
    recommended_action: string;
    hard_rule_violations: string[];
  } | null;
  container_history: Array<{
    container: string;
    container_number: string;
    loading_date: string;
    eta: string;
    delivery_date: string;
    is_delivered: boolean;
    status: string;
    cartons: number;
    cbm: number;
    weight_kg: number;
  }>;
  frozen_locks: Array<{
    freeze_id: string;
    plan_name: string;
    warehouse: string;
    frozen_at: string;
    cartons: number;
    cbm: number;
    weight_kg: number;
  }>;
  mismatches: Array<{
    type: string;
    status: string;
    summary: string;
    detected_at: string;
    resolved_at?: string | null;
    resolved_by?: string;
  }>;
  db_history?: Array<{
    event: string;
    date: string;
    timestamp: string | null;
    details: string;
    actor: string;
    type: string;
  }>;
  china_history?: Array<{
    event: string;
    date: string;
    timestamp: string | null;
    details: string;
    status: string;
    resolved_at?: string | null;
    resolved_by?: string;
  }>;
}

function fmtTriple(t: Triple | null | undefined) {
  if (!t) return '—';
  return `${Math.round(t.ctn).toLocaleString()} ctn · ${Number(t.cbm || 0).toFixed(2)} m³ · ${Math.round(t.kg || 0).toLocaleString()} kg`;
}

export interface PlanContainerSlice {
  container_no: string;
  ctn: number;
  cbm: number;
  kg: number;
  total_cbm: number;
  target_cbm: number;
  symmetry_status: 'OPTIMAL_68_CBM' | 'PARTIAL_REMAINDER' | 'WEIGHT_BALANCED';
}

export interface PlanAllocationSummary {
  optimizedContainers: PlanContainerSlice[];
  pendingContainers: PlanContainerSlice[];
  unassigned: Triple;
  optimizedTotal: Triple;
  pendingTotal: Triple;
}

export default function ReceiptHistoryModal({
  receipt,
  warehouse,
  receiptId,
  planAllocation,
  onClose,
}: {
  receipt: string | null;
  warehouse?: string | null;
  receiptId?: string | null;
  planAllocation?: PlanAllocationSummary | null;
  onClose: () => void;
}) {
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [data, setData] = useState<ReceiptHistoryResponse | null>(null);

  useEffect(() => {
    if (!receipt) {
      setData(null);
      return;
    }
    let active = true;
    setLoading(true);
    setError(null);
    const params = new URLSearchParams({ receipt });
    if (warehouse) params.set('warehouse', warehouse);
    if (receiptId) params.set('receiptId', receiptId);
    fetch(`/api/warehouse/receipt-history?${params.toString()}`, { cache: 'no-store' })
      .then((res) => res.json().then((d) => ({ ok: res.ok, d })))
      .then(({ ok, d }) => {
        if (!active) return;
        if (!ok || !d?.success) throw new Error(d?.error || 'Could not load receipt history');
        setData(d);
      })
      .catch((e) => {
        if (active) setError(e?.message || 'Error loading receipt history');
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [receipt, warehouse, receiptId]);

  if (!receipt) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 p-4 backdrop-blur-sm"
      onClick={onClose}
    >
      <div
        className="flex max-h-[88vh] w-full max-w-3xl flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between gap-2 bg-slate-900 px-5 py-3.5 text-white">
          <div className="flex items-center gap-2.5">
            <span className="inline-flex h-8 w-8 items-center justify-center rounded-xl bg-indigo-600">
              <Package className="h-4 w-4 text-white" />
            </span>
            <div>
              <h3 className="text-sm font-black">Receipt History • #{receipt}</h3>
              {data && (
                <p className="text-[11px] text-slate-300">
                  {data.receipt_summary.warehouse} · {data.receipt_summary.date || '-'} ·{' '}
                  {data.receipt_summary.main_marka || data.receipt_summary.party || '-'} ·{' '}
                  {data.receipt_summary.commodity}
                </p>
              )}
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg bg-slate-800 p-1.5 text-slate-200 hover:bg-slate-700"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="flex-1 space-y-3.5 overflow-y-auto p-4 text-xs text-slate-800">
          {loading ? (
            <div className="flex items-center justify-center gap-2 py-12 text-slate-500">
              <RefreshCw className="h-5 w-5 animate-spin text-indigo-600" />
              <span>Loading complete receipt loading &amp; container history…</span>
            </div>
          ) : error ? (
            <div className="rounded-xl border border-rose-200 bg-rose-50 p-4 text-rose-800">{error}</div>
          ) : data ? (
            <>
              {/* ML Verification Status Banner */}
              {data.ml_audit && (
                <div
                  className={`rounded-xl border p-3 ${
                    data.ml_audit.is_verified_for_loading
                      ? 'border-emerald-200 bg-emerald-50/70 text-emerald-950'
                      : 'border-rose-200 bg-rose-50/70 text-rose-950'
                  }`}
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2 font-bold">
                      {data.ml_audit.is_verified_for_loading ? (
                        <CheckCircle2 className="h-4 w-4 text-emerald-600" />
                      ) : (
                        <AlertTriangle className="h-4 w-4 text-rose-600" />
                      )}
                      <span>
                        {data.ml_audit.is_verified_for_loading
                          ? 'Verified Stock — Safe for Loading Plan'
                          : `Unverified Stock — Excluded from Loading (${data.ml_audit.severity})`}
                      </span>
                    </div>
                    <span className="rounded-full bg-white/80 px-2 py-0.5 text-[10px] font-bold text-slate-700 border border-slate-200">
                      ML Score: {data.ml_audit.ml_anomaly_score}/100 ({data.ml_audit.ml_confidence_pct}% conf.)
                    </span>
                  </div>
                  <div className="mt-1 text-[11px]">{data.ml_audit.ml_diagnosis}</div>
                  {data.ml_audit.hard_rule_violations.length > 0 && (
                    <ul className="mt-1.5 list-disc pl-4 text-[11px] font-medium text-rose-800 space-y-0.5">
                      {data.ml_audit.hard_rule_violations.map((v, idx) => (
                        <li key={idx}>{v}</li>
                      ))}
                    </ul>
                  )}
                </div>
              )}

              {/* Full Side-by-Side Comparison: Our DB Warehouse vs China Warehouse (CTN / CBM / KG) */}
              <div className="overflow-x-auto rounded-xl border border-slate-200">
                <table className="w-full text-left text-xs">
                  <thead className="bg-slate-100 text-[10px] font-bold uppercase text-slate-600">
                    <tr className="border-b border-slate-200">
                      <th className="px-3 py-2">Stock Pillar</th>
                      <th className="px-3 py-2 bg-slate-50">Our DB Warehouse</th>
                      <th className="px-3 py-2 bg-sky-50/70 text-sky-900">
                        China Warehouse ({data.receipt_summary.china_status})
                      </th>
                      <th className="px-3 py-2 bg-rose-50/60 text-rose-900">Diff (China − DB)</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 tabular-nums">
                    <tr>
                      <td className="px-3 py-2 font-bold text-slate-800">
                        1. Original / Total Received
                      </td>
                      <td className="px-3 py-2 font-bold text-slate-900 bg-slate-50/40">
                        {fmtTriple(data.db_totals.received)}
                      </td>
                      <td className="px-3 py-2 font-bold text-sky-900 bg-sky-50/30">
                        {data.china_totals ? fmtTriple(data.china_totals.received) : <span className="text-slate-400 font-normal">Not Synced</span>}
                      </td>
                      <td className="px-3 py-2 font-bold bg-rose-50/20">
                        {data.comparison ? fmtTriple(data.comparison.diff_received) : '—'}
                      </td>
                    </tr>
                    <tr>
                      <td className="px-3 py-2 font-bold text-indigo-800">
                        2. Loaded in Container / China Delivered
                      </td>
                      <td className="px-3 py-2 font-bold text-indigo-900 bg-slate-50/40">
                        {fmtTriple(data.db_totals.loaded_in_containers)}
                      </td>
                      <td className="px-3 py-2 font-bold text-sky-900 bg-sky-50/30">
                        {data.china_totals ? fmtTriple(data.china_totals.delivered) : <span className="text-slate-400 font-normal">Not Synced</span>}
                      </td>
                      <td className="px-3 py-2 font-bold bg-rose-50/20">
                        {data.comparison ? fmtTriple(data.comparison.diff_delivered_vs_loaded) : '—'}
                      </td>
                    </tr>
                    <tr>
                      <td className="px-3 py-2 font-bold text-emerald-800">
                        3. Balance Available
                      </td>
                      <td className="px-3 py-2 font-bold text-emerald-900 bg-slate-50/40">
                        {fmtTriple(data.db_totals.balance_in_db)}
                      </td>
                      <td className="px-3 py-2 font-bold text-sky-950 bg-sky-50/30">
                        {data.china_totals ? fmtTriple(data.china_totals.balance) : <span className="text-slate-400 font-normal">Not Synced</span>}
                      </td>
                      <td className="px-3 py-2 font-bold bg-rose-50/20">
                        {data.comparison ? fmtTriple(data.comparison.diff_balance) : '—'}
                      </td>
                    </tr>
                  </tbody>
                </table>
              </div>

              {/* Estimated Loading Plan Breakdown (Optimized vs Pending Containers) */}
              {planAllocation && (
                <div className="space-y-2.5 rounded-xl border border-indigo-200 bg-indigo-50/40 p-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5 text-xs font-bold text-indigo-950">
                      <Ship className="h-4 w-4 text-indigo-600" />
                      Estimated Loading Plan (Optimized vs Pending Containers)
                    </div>
                    <div className="flex flex-wrap items-center gap-1.5 text-[10px] font-bold">
                      <span className="rounded-full bg-emerald-100 px-2 py-0.5 text-emerald-800">
                        Optimized: {Math.round(planAllocation.optimizedTotal.ctn)} ctn ({planAllocation.optimizedTotal.cbm.toFixed(2)} m³)
                      </span>
                      <span
                        className={`rounded-full px-2 py-0.5 ${
                          planAllocation.pendingTotal.ctn > 0
                            ? 'bg-amber-100 text-amber-900'
                            : 'bg-slate-100 text-slate-600'
                        }`}
                      >
                        Pending Balance: {Math.round(planAllocation.pendingTotal.ctn)} ctn ({planAllocation.pendingTotal.cbm.toFixed(2)} m³)
                      </span>
                    </div>
                  </div>

                  <div className="grid grid-cols-1 gap-2.5 md:grid-cols-2">
                    {/* Optimized Containers */}
                    <div className="rounded-lg border border-emerald-200 bg-white p-2.5">
                      <div className="text-[11px] font-bold text-emerald-800 mb-1.5">
                        Optimized Containers ({planAllocation.optimizedContainers.length})
                      </div>
                      {planAllocation.optimizedContainers.length === 0 ? (
                        <div className="text-[11px] text-slate-400">Not in any 68 CBM optimized container yet.</div>
                      ) : (
                        <div className="space-y-1">
                          {planAllocation.optimizedContainers.map((c, idx) => (
                            <div key={`${c.container_no}-${idx}`} className="flex items-center justify-between rounded bg-emerald-50/60 px-2 py-1 text-[11px]">
                              <div>
                                <span className="font-mono font-bold text-emerald-900">{c.container_no}</span>
                                <span className="ml-1.5 text-[10px] text-emerald-700">
                                  ({c.total_cbm.toFixed(1)}/{c.target_cbm} m³)
                                </span>
                              </div>
                              <span className="font-bold tabular-nums text-emerald-950">
                                {c.ctn} ctn · {c.cbm.toFixed(2)} m³ · {Math.round(c.kg)} kg
                              </span>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>

                    {/* Pending / Non-Optimized Containers & Unassigned */}
                    <div className="rounded-lg border border-amber-200 bg-white p-2.5">
                      <div className="text-[11px] font-bold text-amber-900 mb-1.5">
                        Pending / Incomplete Containers ({planAllocation.pendingContainers.length})
                      </div>
                      {planAllocation.pendingContainers.length === 0 && planAllocation.unassigned.ctn === 0 ? (
                        <div className="text-[11px] text-emerald-700 font-medium">
                          0 pending — 100% allocated to optimized containers.
                        </div>
                      ) : (
                        <div className="space-y-1">
                          {planAllocation.pendingContainers.map((c, idx) => (
                            <div key={`${c.container_no}-${idx}`} className="flex items-center justify-between rounded bg-amber-50/70 px-2 py-1 text-[11px]">
                              <div>
                                <span className="font-mono font-bold text-amber-950">{c.container_no}</span>
                                <span className="ml-1.5 text-[10px] text-amber-700">
                                  ({c.total_cbm.toFixed(1)}/{c.target_cbm} m³ • Pending)
                                </span>
                              </div>
                              <span className="font-bold tabular-nums text-amber-950">
                                {c.ctn} ctn · {c.cbm.toFixed(2)} m³ · {Math.round(c.kg)} kg
                              </span>
                            </div>
                          ))}
                          {planAllocation.unassigned.ctn > 0 && (
                            <div className="flex items-center justify-between rounded bg-slate-100 px-2 py-1 text-[11px]">
                              <span className="font-semibold text-slate-700">Unassigned WH Leftover</span>
                              <span className="font-bold tabular-nums text-slate-900">
                                {Math.round(planAllocation.unassigned.ctn)} ctn · {planAllocation.unassigned.cbm.toFixed(2)} m³ · {Math.round(planAllocation.unassigned.kg)} kg
                              </span>
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                  </div>
                </div>
              )}

              {/* Container-Wise Loading History */}
              <div className="space-y-2">
                <div className="flex items-center gap-1.5 text-xs font-bold text-slate-900">
                  <Ship className="h-4 w-4 text-indigo-600" />
                  Container-Wise Loading History ({data.container_history.length})
                </div>
                {data.container_history.length === 0 ? (
                  <div className="flex items-start gap-2 rounded-xl border border-amber-200 bg-amber-50 p-3 text-[11px] text-amber-900">
                    <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-600" />
                    <div>
                      <div className="font-bold">Not loaded into any Container Shipment in our DB yet.</div>
                      {data.china_totals && data.china_totals.delivered.ctn > 0 && (
                        <div className="mt-0.5">
                          China Warehouse shows <strong>{data.china_totals.delivered.ctn} CTN</strong> already dispatched/delivered — add the container loading sheet to reconcile this balance.
                        </div>
                      )}
                    </div>
                  </div>
                ) : (
                  <div className="overflow-x-auto rounded-xl border border-slate-200">
                    <table className="w-full text-left text-xs">
                      <thead className="bg-slate-50 text-[10px] font-bold uppercase text-slate-500">
                        <tr className="border-b border-slate-200">
                          <th className="px-3 py-2">Container</th>
                          <th className="px-3 py-2">Loading Date</th>
                          <th className="px-3 py-2 text-right">Loaded CTN</th>
                          <th className="px-3 py-2 text-right">CBM</th>
                          <th className="px-3 py-2 text-right">KG</th>
                          <th className="px-3 py-2">Status / ETA</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100 tabular-nums">
                        {data.container_history.map((c, idx) => (
                          <tr key={`${c.container}-${idx}`} className="hover:bg-slate-50">
                            <td className="px-3 py-2 font-mono font-bold text-indigo-700">{c.container}</td>
                            <td className="px-3 py-2 text-slate-600">{c.loading_date || '—'}</td>
                            <td className="px-3 py-2 text-right font-bold text-slate-900">{c.cartons}</td>
                            <td className="px-3 py-2 text-right text-slate-700">{c.cbm.toFixed(2)}</td>
                            <td className="px-3 py-2 text-right text-slate-700">{Math.round(c.weight_kg).toLocaleString()}</td>
                            <td className="px-3 py-2">
                              {c.is_delivered ? (
                                <span className="inline-flex items-center gap-1 rounded bg-emerald-100 px-1.5 py-0.5 text-[10px] font-bold text-emerald-800">
                                  <CheckCircle2 className="h-3 w-3" /> Delivered {c.delivery_date || ''}
                                </span>
                              ) : (
                                <span className="rounded bg-blue-50 px-1.5 py-0.5 text-[10px] font-semibold text-blue-800">
                                  {c.status} {c.eta ? `• ETA ${c.eta}` : ''}
                                </span>
                              )}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>

              {/* Active Stage-2 Frozen Locks */}
              {data.frozen_locks.length > 0 && (
                <div className="space-y-1.5 rounded-xl border border-amber-200 bg-amber-50/40 p-3">
                  <div className="flex items-center gap-1.5 text-[11px] font-bold text-amber-900">
                    <Lock className="h-3.5 w-3.5" /> Locked in Frozen Loading Plan ({data.frozen_locks.length})
                  </div>
                  {data.frozen_locks.map((fl) => (
                    <div key={fl.freeze_id} className="text-[11px] text-amber-800">
                      <strong>{fl.plan_name}</strong> ({fl.warehouse}): {fl.cartons} ctn · {fl.cbm.toFixed(2)} m³ · {Math.round(fl.weight_kg)} kg
                    </div>
                  ))}
                </div>
              )}

              {/* DB Warehouse History & China Warehouse History */}
              <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                {/* DB Warehouse History */}
                <div className="space-y-2 rounded-xl border border-slate-200 bg-slate-50/50 p-3">
                  <div className="flex items-center gap-1.5 text-xs font-bold text-slate-900">
                    <Warehouse className="h-4 w-4 text-emerald-600" />
                    Our DB Warehouse History ({data.db_history?.length || 0})
                  </div>
                  {!data.db_history || data.db_history.length === 0 ? (
                    <div className="text-[11px] text-slate-500">No DB warehouse events recorded.</div>
                  ) : (
                    <div className="max-h-56 space-y-2 overflow-y-auto pr-1">
                      {data.db_history.map((ev, idx) => (
                        <div key={idx} className="rounded-lg border border-slate-200/80 bg-white p-2 text-[11px]">
                          <div className="flex items-center justify-between gap-2">
                            <span className="font-bold text-slate-800">{ev.event}</span>
                            <span className="text-[10px] text-slate-400">
                              {ev.date || (ev.timestamp ? new Date(ev.timestamp).toLocaleDateString() : '—')}
                            </span>
                          </div>
                          <div className="mt-0.5 text-slate-600">{ev.details}</div>
                          {ev.actor && <div className="mt-0.5 text-[10px] text-slate-400">By: {ev.actor}</div>}
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                {/* China Warehouse History */}
                <div className="space-y-2 rounded-xl border border-sky-200 bg-sky-50/30 p-3">
                  <div className="flex items-center gap-1.5 text-xs font-bold text-sky-950">
                    <Warehouse className="h-4 w-4 text-sky-600" />
                    China Warehouse History ({data.china_history?.length || 0})
                  </div>
                  {!data.china_history || data.china_history.length === 0 ? (
                    <div className="text-[11px] text-slate-500">No China Warehouse sync history yet.</div>
                  ) : (
                    <div className="max-h-56 space-y-2 overflow-y-auto pr-1">
                      {data.china_history.map((ev, idx) => (
                        <div key={idx} className="rounded-lg border border-sky-200/70 bg-white p-2 text-[11px]">
                          <div className="flex items-center justify-between gap-2">
                            <span className="font-bold text-sky-900">{ev.event}</span>
                            <span className="rounded bg-sky-100 px-1.5 py-0.5 text-[9px] font-bold text-sky-800">
                              {ev.status}
                            </span>
                          </div>
                          <div className="mt-0.5 text-slate-600">{ev.details}</div>
                          <div className="mt-0.5 text-[10px] text-slate-400">
                            {ev.date || (ev.timestamp ? new Date(ev.timestamp).toLocaleString() : '—')}
                            {ev.resolved_at ? ` • Resolved ${new Date(ev.resolved_at).toLocaleDateString()}` : ''}
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>

              {/* Mismatches */}
              {data.mismatches.length > 0 && (
                <div className="space-y-1 rounded-xl border border-rose-200 bg-rose-50/40 p-3">
                  <div className="text-[11px] font-bold text-rose-900">Sync Mismatch Log</div>
                  {data.mismatches.map((m, i) => (
                    <div key={i} className="text-[11px] text-rose-800">
                      <span className="font-bold">[{m.status}]</span> {m.summary}
                    </div>
                  ))}
                </div>
              )}
            </>
          ) : null}
        </div>
      </div>
    </div>
  );
}
