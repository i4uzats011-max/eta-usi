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
  }>;
}

function fmtTriple(t: Triple | null | undefined) {
  if (!t) return '—';
  return `${Math.round(t.ctn).toLocaleString()} ctn · ${Number(t.cbm || 0).toFixed(2)} m³ · ${Math.round(t.kg || 0).toLocaleString()} kg`;
}

export default function ReceiptHistoryModal({
  receipt,
  onClose,
}: {
  receipt: string | null;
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
    fetch(`/api/warehouse/receipt-history?receipt=${encodeURIComponent(receipt)}`, { cache: 'no-store' })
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
  }, [receipt]);

  if (!receipt) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 p-4 backdrop-blur-sm"
      onClick={onClose}
    >
      <div
        className="flex max-h-[86vh] w-full max-w-2xl flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl"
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
              {/* Our DB 3-Pillar Breakdown */}
              <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-3 space-y-2">
                <div className="flex items-center gap-1.5 text-[11px] font-bold uppercase text-slate-600">
                  <Warehouse className="h-3.5 w-3.5" /> Our DB Warehouse Ledger
                </div>
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                  <div className="rounded-lg bg-white p-2.5 border border-slate-200">
                    <div className="text-[10px] font-bold uppercase text-slate-400">Total Received</div>
                    <div className="mt-0.5 font-bold text-slate-900 tabular-nums">{fmtTriple(data.db_totals.received)}</div>
                  </div>
                  <div className="rounded-lg bg-indigo-50/60 p-2.5 border border-indigo-200">
                    <div className="text-[10px] font-bold uppercase text-indigo-700">Loaded in Containers</div>
                    <div className="mt-0.5 font-bold text-indigo-900 tabular-nums">{fmtTriple(data.db_totals.loaded_in_containers)}</div>
                  </div>
                  <div className="rounded-lg bg-emerald-50/70 p-2.5 border border-emerald-200">
                    <div className="text-[10px] font-bold uppercase text-emerald-700">Balance in Our DB</div>
                    <div className="mt-0.5 font-bold text-emerald-900 tabular-nums">{fmtTriple(data.db_totals.balance_in_db)}</div>
                  </div>
                </div>
              </div>

              {/* China Warehouse 3-Pillar Breakdown */}
              {data.china_totals && (
                <div className="rounded-xl border border-sky-200 bg-sky-50/40 p-3 space-y-2">
                  <div className="flex items-center justify-between text-[11px] font-bold uppercase text-sky-800">
                    <span className="inline-flex items-center gap-1.5">
                      <Warehouse className="h-3.5 w-3.5" /> China Warehouse ({data.receipt_summary.china_status})
                    </span>
                    {data.receipt_summary.last_china_sync_at && (
                      <span className="text-[10px] font-normal text-sky-600">
                        Synced: {new Date(data.receipt_summary.last_china_sync_at).toLocaleString()}
                      </span>
                    )}
                  </div>
                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                    <div className="rounded-lg bg-white p-2.5 border border-sky-200">
                      <div className="text-[10px] font-bold uppercase text-sky-600">China Total Stock</div>
                      <div className="mt-0.5 font-bold text-sky-900 tabular-nums">{fmtTriple(data.china_totals.received)}</div>
                    </div>
                    <div className="rounded-lg bg-white p-2.5 border border-sky-200">
                      <div className="text-[10px] font-bold uppercase text-sky-600">China Delivered</div>
                      <div className="mt-0.5 font-bold text-sky-900 tabular-nums">{fmtTriple(data.china_totals.delivered)}</div>
                    </div>
                    <div className="rounded-lg bg-white p-2.5 border border-sky-300">
                      <div className="text-[10px] font-bold uppercase text-sky-800">China Balance Left</div>
                      <div className="mt-0.5 font-bold text-sky-950 tabular-nums">{fmtTriple(data.china_totals.balance)}</div>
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
