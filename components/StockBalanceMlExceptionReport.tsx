'use client';

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import * as XLSX from 'xlsx';
import {
  AlertTriangle,
  Brain,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Download,
  Edit3,
  RefreshCw,
  Search,
  ShieldAlert,
  Sparkles,
  Warehouse,
} from 'lucide-react';
import type {
  ExceptionSeverity,
  MetricTriple,
  StockBalanceMlAuditReport,
  StockBalanceMlItem,
  StockExceptionCategory,
  ZeroBalanceErrorType,
} from '@/lib/stockBalanceMlEngine';
import ReceiptHistoryModal from '@/components/ReceiptHistoryModal';

const ERROR_TYPE_LABELS: Record<ZeroBalanceErrorType, { label: string; tone: string }> = {
  NO_CONTAINER_RECORD: { label: 'No Container Record', tone: 'bg-rose-100 text-rose-800' },
  OVER_LOADED_RECORD: { label: 'Loaded > Received', tone: 'bg-orange-100 text-orange-800' },
  PARTIAL_CONTAINER_RECORD: { label: 'Partial Container Record', tone: 'bg-amber-100 text-amber-900' },
  FULLY_LOADED_DELIVERED: { label: 'Fully Loaded / Delivered', tone: 'bg-slate-200 text-slate-700' },
};

interface Props {
  readOnly?: boolean;
  initialWarehouse?: string;
}

const CATEGORY_LABELS: Record<StockExceptionCategory, { label: string; short: string; tone: string }> = {
  CHINA_DELIVERED_NOT_LOADED_IN_DB: {
    label: 'China Delivered / DB Still Open',
    short: 'China Delivered',
    tone: 'bg-rose-100 text-rose-800 border-rose-200',
  },
  DB_LOADED_STILL_IN_CHINA_WH: {
    label: 'DB Loaded / Still in China WH',
    short: 'Still in China WH',
    tone: 'bg-rose-100 text-rose-800 border-rose-200',
  },
  BALANCE_MISMATCH: {
    label: 'Balance Mismatch (China ≠ DB)',
    short: 'Balance Diff',
    tone: 'bg-amber-100 text-amber-900 border-amber-200',
  },
  DELIVERED_VS_LOADED_MISMATCH: {
    label: 'China Delivered ≠ DB Container Loaded',
    short: 'Deliv vs Load',
    tone: 'bg-orange-100 text-orange-900 border-orange-200',
  },
  RECEIVING_MISMATCH: {
    label: 'Total Received Mismatch',
    short: 'Received Diff',
    tone: 'bg-yellow-100 text-yellow-900 border-yellow-200',
  },
  DB_INTERNAL_LEDGER_DRIFT: {
    label: 'DB Internal Ledger Drift',
    short: 'DB Ledger Drift',
    tone: 'bg-purple-100 text-purple-900 border-purple-200',
  },
  METRIC_DENSITY_OUTLIER: {
    label: 'ML Density Outlier',
    short: 'ML Outlier',
    tone: 'bg-sky-100 text-sky-900 border-sky-200',
  },
  UNSYNCED_NOT_IN_CHINA: {
    label: 'Not Synced with China WH',
    short: 'Not Synced',
    tone: 'bg-slate-200 text-slate-800 border-slate-300',
  },
  VERIFIED_MATCH: {
    label: 'Verified Match (All 6 Pillars)',
    short: 'Verified',
    tone: 'bg-emerald-100 text-emerald-800 border-emerald-200',
  },
};

const SEV_BADGE: Record<ExceptionSeverity, string> = {
  CRITICAL: 'bg-rose-600 text-white',
  HIGH: 'bg-amber-500 text-white',
  MEDIUM: 'bg-sky-600 text-white',
  LOW: 'bg-slate-500 text-white',
  VERIFIED: 'bg-emerald-600 text-white',
};

function fmtSigned(val: number | null | undefined, dec = 0): string {
  if (val === null || val === undefined) return '—';
  const tol = dec > 0 ? 0.01 : 0.5;
  if (Math.abs(val) < tol) return '0';
  const s = dec > 0 ? val.toFixed(dec) : Math.round(val).toLocaleString();
  return val > 0 ? `+${s}` : s;
}

function diffColor(val: number | null | undefined, tol = 0.01): string {
  if (val === null || val === undefined) return 'text-slate-400';
  if (Math.abs(val) <= tol) return 'text-emerald-600';
  return 'font-bold text-rose-700';
}

function TripleCompact({
  triple,
  tone = 'slate',
  muted = false,
}: {
  triple: MetricTriple | null;
  tone?: 'slate' | 'sky' | 'emerald' | 'rose' | 'indigo';
  muted?: boolean;
}) {
  if (!triple) {
    return <span className="text-[11px] text-slate-400">Not Synced</span>;
  }
  const colorMap = {
    slate: 'text-slate-900',
    sky: 'text-sky-900',
    emerald: 'text-emerald-800',
    rose: 'text-rose-700',
    indigo: 'text-indigo-900',
  };
  return (
    <div className={`tabular-nums leading-tight ${muted ? 'text-slate-500' : colorMap[tone]}`}>
      <span className="font-bold">{Math.round(triple.ctn).toLocaleString()}</span>
      <span className="text-[10px] text-slate-400"> ctn</span>
      <span className="mx-1 text-slate-300">·</span>
      <span className="font-semibold">{triple.cbm.toFixed(2)}</span>
      <span className="text-[10px] text-slate-400"> m³</span>
      <span className="mx-1 text-slate-300">·</span>
      <span>{Math.round(triple.kg).toLocaleString()}</span>
      <span className="text-[10px] text-slate-400"> kg</span>
    </div>
  );
}

export default function StockBalanceMlExceptionReport({ readOnly = false, initialWarehouse = 'ALL' }: Props) {
  const [report, setReport] = useState<StockBalanceMlAuditReport | null>(null);
  const [loading, setLoading] = useState(true);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Clean Filters
  const [warehouseFilter, setWarehouseFilter] = useState<string>(initialWarehouse);
  const [categoryFilter, setCategoryFilter] = useState<string>('EXCEPTIONS_ONLY');
  const [paramFilter, setParamFilter] = useState<'ALL' | 'CTN' | 'CBM' | 'KG'>('ALL');
  const [partyFilter, setPartyFilter] = useState<string>('ALL');
  const [search, setSearch] = useState<string>('');
  const [expandedReceipt, setExpandedReceipt] = useState<string | null>(null);
  const [historyModalReceipt, setHistoryModalReceipt] = useState<string | null>(null);
  const [showErrorReport, setShowErrorReport] = useState(false);
  const [errorTypeFilter, setErrorTypeFilter] = useState<'ALL' | ZeroBalanceErrorType>('ALL');
  const [editingRow, setEditingRow] = useState<{
    receipt: string;
    cartons: number;
    cbm: number;
    weight_kg: number;
  } | null>(null);

  const showToast = (msg: string) => {
    setToast(msg);
    setTimeout(() => setToast(null), 5000);
  };

  const fetchReport = useCallback(async (wh = warehouseFilter) => {
    setLoading(true);
    setError(null);
    try {
      const qs = new URLSearchParams();
      if (wh && wh !== 'ALL') qs.set('warehouse', wh);
      const res = await fetch(`/api/ml/stock-balance-audit?${qs.toString()}`, { cache: 'no-store' });
      const data = await res.json();
      if (!res.ok || !data?.success) throw new Error(data?.error || 'Failed to load ML Stock Balance Audit');
      setReport(data.report);
    } catch (e: any) {
      setError(e?.message || 'Error loading ML stock audit');
    } finally {
      setLoading(false);
    }
  }, [warehouseFilter]);

  useEffect(() => {
    fetchReport(warehouseFilter);
  }, [warehouseFilter, fetchReport]);

  const runPostAction = async (payload: Record<string, any>, actionTag: string) => {
    if (readOnly) return;
    setBusyAction(actionTag);
    setError(null);
    try {
      const res = await fetch('/api/ml/stock-balance-audit', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...payload, warehouse: warehouseFilter }),
      });
      const data = await res.json();
      if (!res.ok || !data?.success) throw new Error(data?.error || 'Action failed');
      if (data.report) setReport(data.report);
      if (data.message) showToast(data.message);
      setEditingRow(null);
    } catch (e: any) {
      setError(e?.message || 'Action failed');
    } finally {
      setBusyAction(null);
    }
  };

  const filteredItems = useMemo(() => {
    if (!report) return [] as StockBalanceMlItem[];
    const q = search.trim().toLowerCase();
    return report.items.filter((it) => {
      if (categoryFilter === 'EXCEPTIONS_ONLY' && it.is_verified_for_loading) return false;
      if (
        categoryFilter !== 'ALL' &&
        categoryFilter !== 'EXCEPTIONS_ONLY' &&
        it.exception_category !== categoryFilter
      ) {
        return false;
      }
      if (paramFilter === 'CTN' && !it.has_ctn_diff) return false;
      if (paramFilter === 'CBM' && !it.has_cbm_diff) return false;
      if (paramFilter === 'KG' && !it.has_kg_diff) return false;
      if (partyFilter !== 'ALL' && (it.main_marka || it.party) !== partyFilter) return false;
      if (q) {
        const hit =
          it.receipt.toLowerCase().includes(q) ||
          it.warehouse.toLowerCase().includes(q) ||
          (it.main_marka || '').toLowerCase().includes(q) ||
          (it.party || '').toLowerCase().includes(q) ||
          (it.commodity || '').toLowerCase().includes(q) ||
          it.containers.join(' ').toLowerCase().includes(q);
        if (!hit) return false;
      }
      return true;
    });
  }, [report, categoryFilter, paramFilter, partyFilter, search]);

  const handleDownloadExcel = () => {
    if (!report) return;
    const rows = filteredItems.map((it) => ({
      'Receipt No': it.receipt,
      Warehouse: it.warehouse,
      Date: it.date,
      'Party / Marka': it.main_marka || it.party,
      Item: it.commodity,
      Containers: it.containers.join(', '),
      'DB Received CTN': it.db_received.ctn,
      'DB Received CBM': it.db_received.cbm,
      'DB Received KG': it.db_received.kg,
      'DB Loaded in Container CTN': it.db_loaded.ctn,
      'DB Loaded in Container CBM': it.db_loaded.cbm,
      'DB Loaded in Container KG': it.db_loaded.kg,
      'DB Balance CTN': it.db_balance.ctn,
      'DB Balance CBM': it.db_balance.cbm,
      'DB Balance KG': it.db_balance.kg,
      'China Sync Status': it.china_sync_label,
      'China Total Stock CTN': it.china_received?.ctn ?? '',
      'China Total Stock CBM': it.china_received?.cbm ?? '',
      'China Total Stock KG': it.china_received?.kg ?? '',
      'China Delivered CTN': it.china_delivered?.ctn ?? '',
      'China Delivered CBM': it.china_delivered?.cbm ?? '',
      'China Delivered KG': it.china_delivered?.kg ?? '',
      'China Balance CTN': it.china_balance?.ctn ?? '',
      'China Balance CBM': it.china_balance?.cbm ?? '',
      'China Balance KG': it.china_balance?.kg ?? '',
      'Diff Balance CTN (China-DB)': it.diff_balance?.ctn ?? '',
      'Diff Balance CBM (China-DB)': it.diff_balance?.cbm ?? '',
      'Diff Balance KG (China-DB)': it.diff_balance?.kg ?? '',
      'Diff Deliv vs Load CTN': it.diff_delivered_vs_loaded?.ctn ?? '',
      'Diff Received CTN': it.diff_received?.ctn ?? '',
      'Verified for Loading': it.is_verified_for_loading ? 'YES' : 'NO',
      Severity: it.severity,
      'ML Score': it.ml_anomaly_score,
      Category: CATEGORY_LABELS[it.exception_category]?.label || it.exception_category,
      'ML Diagnosis': it.ml_diagnosis,
      'Recommended Action': it.recommended_action,
    }));

    const wb = XLSX.utils.book_new();
    const ws = XLSX.utils.json_to_sheet(rows);
    XLSX.utils.book_append_sheet(wb, ws, 'ML_Stock_Balance_Exceptions');

    const summaryRows = report.warehouse_totals.map((w) => ({
      Warehouse: w.warehouse,
      'Total Receipts': w.total_receipts,
      Verified: w.verified_receipts,
      Exceptions: w.exception_receipts,
      'DB Received CTN': w.db_received.ctn,
      'DB Received CBM': w.db_received.cbm,
      'DB Loaded CTN': w.db_loaded.ctn,
      'DB Loaded CBM': w.db_loaded.cbm,
      'DB Balance CTN': w.db_balance.ctn,
      'DB Balance CBM': w.db_balance.cbm,
      'China Total CTN': w.china_received.ctn,
      'China Total CBM': w.china_received.cbm,
      'China Delivered CTN': w.china_delivered.ctn,
      'China Delivered CBM': w.china_delivered.cbm,
      'China Balance CTN': w.china_balance.ctn,
      'China Balance CBM': w.china_balance.cbm,
      'Balance Diff CTN': w.diff_balance.ctn,
      'Balance Diff CBM': w.diff_balance.cbm,
      'Balance Diff KG': w.diff_balance.kg,
    }));
    const wsSum = XLSX.utils.json_to_sheet(summaryRows);
    XLSX.utils.book_append_sheet(wb, wsSum, 'Warehouse_6Pillar_Summary');

    const errRows = (report.error_report || []).map((e) => ({
      'Receipt No': e.receipt,
      Warehouse: e.warehouse,
      Date: e.date,
      'Party / Marka': e.main_marka || e.party,
      Item: e.commodity,
      'DB Status': e.db_status,
      'Received CTN': e.db_received.ctn,
      'Loaded in Container CTN': e.db_loaded.ctn,
      'Available to Load CTN': 0,
      'DB Stored Remaining CTN': e.db_stored_remaining.ctn,
      Containers: e.containers.join(', '),
      'China Status': e.china_sync_label,
      'Error Type': ERROR_TYPE_LABELS[e.error_type].label,
      'Error Reason': e.error_reason,
    }));
    if (errRows.length > 0) {
      XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(errRows), 'Error_Report_Zero_Balance');
    }

    XLSX.writeFile(wb, `ML_Stock_Balance_Exception_Report_${new Date().toISOString().slice(0, 10)}.xlsx`);
  };

  if (loading && !report) {
    return (
      <div className="flex flex-col items-center justify-center rounded-2xl border border-slate-200 bg-white py-16 text-center">
        <RefreshCw className="h-7 w-7 animate-spin text-indigo-600" />
        <p className="mt-3 text-sm font-semibold text-slate-800">Running 6-Pillar ML Stock Balance Reconciliation…</p>
        <p className="mt-1 text-xs text-slate-500">
          Matching Our DB (Received / Container Loaded / Balance) vs China Warehouse (Total / Delivered / Balance)
        </p>
      </div>
    );
  }

  if (!report) {
    return (
      <div className="rounded-2xl border border-rose-200 bg-rose-50 p-6 text-sm text-rose-800">
        {error || 'Unable to load ML Stock Balance Exception Report.'}
      </div>
    );
  }

  const { totals, model_meta } = report;
  const ghostCount = report.category_counts.CHINA_DELIVERED_NOT_LOADED_IN_DB || 0;

  return (
    <div className="space-y-4">
      {/* Top Header & ML Model Status Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-slate-200 bg-white px-5 py-4 shadow-sm">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="inline-flex h-8 w-8 items-center justify-center rounded-xl bg-indigo-600 text-white">
              <Brain className="h-4 w-4" />
            </span>
            <h2 className="text-base font-bold text-slate-900">
              ML Stock Balance Exception Report (Our DB vs China Warehouse)
            </h2>
            <span className="rounded-full bg-emerald-50 px-2.5 py-0.5 text-[11px] font-bold text-emerald-700 ring-1 ring-emerald-200">
              {model_meta.version} · {model_meta.validation_accuracy_pct}% Val Accuracy · F1 {model_meta.validation_f1_pct}%
            </span>
            <span className="rounded-full bg-slate-100 px-2.5 py-0.5 text-[11px] font-semibold text-slate-600">
              Hard Rules + ML Active
            </span>
          </div>
          <p className="text-xs text-slate-500">
            Trained on <span className="font-semibold text-slate-700">{model_meta.sample_count}</span> receipts
            ({totals.verified_receipts} Verified Match ·{' '}
            <span className="font-bold text-rose-700">{totals.exception_receipts} Exceptions Excluded from Loading Plan</span>)
            · China Total = China Delivered + China Available Balance.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {!readOnly && ghostCount > 0 && (
            <button
              type="button"
              disabled={busyAction !== null}
              onClick={() => runPostAction({ action: 'accept_all_china_dispatched' }, 'clear_ghost')}
              className="inline-flex items-center gap-1.5 rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-xs font-semibold text-rose-700 hover:bg-rose-100 disabled:opacity-50"
            >
              <ShieldAlert className="h-3.5 w-3.5" />
              {busyAction === 'clear_ghost' ? 'Clearing…' : `Clear ${ghostCount} China-Delivered`}
            </button>
          )}
          {!readOnly && (
            <button
              type="button"
              disabled={busyAction !== null}
              onClick={() => runPostAction({ action: 'train' }, 'train')}
              className="inline-flex items-center gap-1.5 rounded-xl border border-indigo-200 bg-indigo-50 px-3 py-2 text-xs font-semibold text-indigo-700 hover:bg-indigo-100 disabled:opacity-50"
            >
              <Sparkles className={`h-3.5 w-3.5 ${busyAction === 'train' ? 'animate-spin' : ''}`} />
              {busyAction === 'train' ? 'Training ML…' : 'Re-Train ML'}
            </button>
          )}
          {!readOnly && (
            <button
              type="button"
              disabled={busyAction !== null}
              onClick={() => runPostAction({ action: 'sync_and_train' }, 'sync_train')}
              className="inline-flex items-center gap-1.5 rounded-xl bg-indigo-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-indigo-700 disabled:opacity-50"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${busyAction === 'sync_train' ? 'animate-spin' : ''}`} />
              {busyAction === 'sync_train' ? 'Syncing China WH…' : 'Sync China + Audit'}
            </button>
          )}
          <button
            type="button"
            onClick={handleDownloadExcel}
            className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50"
          >
            <Download className="h-3.5 w-3.5" />
            Excel
          </button>
        </div>
      </div>

      {toast && (
        <div className="flex items-center gap-2 rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-2.5 text-xs font-semibold text-emerald-800">
          <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-600" />
          {toast}
        </div>
      )}
      {error && (
        <div className="flex items-center gap-2 rounded-xl border border-rose-200 bg-rose-50 px-4 py-2.5 text-xs font-semibold text-rose-800">
          <AlertTriangle className="h-4 w-4 shrink-0 text-rose-600" />
          {error}
        </div>
      )}

      {/* 3-Tier Stacked Comparison Cards: 1) Our DB Warehouse -> 2) China Warehouse -> 3) Balance Difference */}
      <div className="space-y-2.5">
        {/* Tier 1: Total in Our DB Warehouse */}
        <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
          <div className="mb-2.5 flex items-center justify-between">
            <span className="inline-flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-slate-800">
              <Warehouse className="h-3.5 w-3.5 text-slate-600" />
              1. Total in Our DB Warehouse ({totals.total_receipts} Receipts)
            </span>
            <span className="text-[11px] font-medium text-slate-500">
              Equation: DB Balance = DB Received − Loaded in Container
            </span>
          </div>
          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
            <div className="rounded-xl border border-slate-100 bg-slate-50/80 px-3.5 py-2.5">
              <div className="text-[10px] font-bold uppercase tracking-wider text-slate-500">Total Received in DB WH</div>
              <div className="mt-1 text-sm">
                <TripleCompact triple={totals.db_received} tone="slate" />
              </div>
            </div>
            <div className="rounded-xl border border-indigo-100 bg-indigo-50/50 px-3.5 py-2.5">
              <div className="text-[10px] font-bold uppercase tracking-wider text-indigo-700">Loaded in Container (DB)</div>
              <div className="mt-1 text-sm">
                <TripleCompact triple={totals.db_loaded} tone="indigo" />
              </div>
            </div>
            <div className="rounded-xl border border-emerald-200 bg-emerald-50/60 px-3.5 py-2.5">
              <div className="text-[10px] font-bold uppercase tracking-wider text-emerald-800">Balance Available in DB WH</div>
              <div className="mt-1 text-sm">
                <TripleCompact triple={totals.db_balance} tone="emerald" />
              </div>
            </div>
          </div>
        </div>

        {/* Tier 2: Total in China Warehouse */}
        <div className="rounded-2xl border border-sky-200 bg-sky-50/30 p-4 shadow-sm">
          <div className="mb-2.5 flex items-center justify-between">
            <span className="inline-flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-sky-900">
              <Warehouse className="h-3.5 w-3.5 text-sky-600" />
              2. Total in China Warehouse ({totals.total_receipts - totals.unsynced_receipts} Synced · {totals.unsynced_receipts} Unsynced)
            </span>
            <span className="text-[11px] font-medium text-sky-700">
              Equation: China Total = China Delivered + China Balance Available
            </span>
          </div>
          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
            <div className="rounded-xl border border-sky-200/80 bg-white px-3.5 py-2.5">
              <div className="text-[10px] font-bold uppercase tracking-wider text-sky-700">Total Stock in China WH</div>
              <div className="mt-1 text-sm">
                <TripleCompact triple={totals.china_received} tone="sky" />
              </div>
            </div>
            <div className="rounded-xl border border-sky-200/80 bg-white px-3.5 py-2.5">
              <div className="text-[10px] font-bold uppercase tracking-wider text-sky-700">Delivered from China WH</div>
              <div className="mt-1 text-sm">
                <TripleCompact triple={totals.china_delivered} tone="sky" />
              </div>
            </div>
            <div className="rounded-xl border border-sky-300 bg-white px-3.5 py-2.5">
              <div className="text-[10px] font-bold uppercase tracking-wider text-sky-900">Balance Available in China WH</div>
              <div className="mt-1 text-sm">
                <TripleCompact triple={totals.china_balance} tone="sky" />
              </div>
            </div>
          </div>
        </div>

        {/* Tier 3: Net Difference (China WH − Our DB) */}
        <div className="rounded-2xl border border-rose-200 bg-rose-50/40 p-4 shadow-sm">
          <div className="mb-2.5 flex items-center justify-between">
            <span className="inline-flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-rose-900">
              <AlertTriangle className="h-3.5 w-3.5 text-rose-600" />
              3. Balance Difference (China Warehouse − Our DB Warehouse)
            </span>
            <span className="text-[11px] font-semibold text-rose-700">
              CTN Diff: {report.parameter_counts.ctn_diff} · CBM Diff: {report.parameter_counts.cbm_diff} · KG Diff: {report.parameter_counts.kg_diff}
            </span>
          </div>
          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
            <div className="rounded-xl border border-rose-200/70 bg-white px-3.5 py-2.5">
              <div className="text-[10px] font-bold uppercase tracking-wider text-slate-600">Δ Total Received (China − DB)</div>
              <div className="mt-1 flex flex-wrap gap-3 text-sm tabular-nums">
                <span className={diffColor(totals.diff_received.ctn, 0)}>{fmtSigned(totals.diff_received.ctn, 0)} ctn</span>
                <span className={diffColor(totals.diff_received.cbm, 0.05)}>{fmtSigned(totals.diff_received.cbm, 2)} m³</span>
                <span className={diffColor(totals.diff_received.kg, 1)}>{fmtSigned(totals.diff_received.kg, 0)} kg</span>
              </div>
            </div>
            <div className="rounded-xl border border-rose-200/70 bg-white px-3.5 py-2.5">
              <div className="text-[10px] font-bold uppercase tracking-wider text-slate-600">Δ Delivered vs Loaded (China − DB)</div>
              <div className="mt-1 flex flex-wrap gap-3 text-sm tabular-nums">
                <span className={diffColor(totals.diff_delivered_vs_loaded.ctn, 0)}>{fmtSigned(totals.diff_delivered_vs_loaded.ctn, 0)} ctn</span>
                <span className={diffColor(totals.diff_delivered_vs_loaded.cbm, 0.05)}>{fmtSigned(totals.diff_delivered_vs_loaded.cbm, 2)} m³</span>
                <span className={diffColor(totals.diff_delivered_vs_loaded.kg, 1)}>{fmtSigned(totals.diff_delivered_vs_loaded.kg, 0)} kg</span>
              </div>
            </div>
            <div className="rounded-xl border border-rose-300 bg-white px-3.5 py-2.5">
              <div className="text-[10px] font-bold uppercase tracking-wider text-rose-800">Δ Available Balance (China − DB)</div>
              <div className="mt-1 flex flex-wrap gap-3 text-sm tabular-nums">
                <span className={diffColor(totals.diff_balance.ctn, 0)}>{fmtSigned(totals.diff_balance.ctn, 0)} ctn</span>
                <span className={diffColor(totals.diff_balance.cbm, 0.05)}>{fmtSigned(totals.diff_balance.cbm, 2)} m³</span>
                <span className={diffColor(totals.diff_balance.kg, 1)}>{fmtSigned(totals.diff_balance.kg, 0)} kg</span>
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* Warehouse-Wise Quick Selector Strip */}
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={() => setWarehouseFilter('ALL')}
          className={`rounded-xl border px-3 py-2 text-xs font-semibold transition ${
            warehouseFilter === 'ALL'
              ? 'border-slate-900 bg-slate-900 text-white'
              : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
          }`}
        >
          All Warehouses ({totals.total_receipts})
        </button>
        {report.warehouse_totals.map((w) => (
          <button
            key={w.warehouse}
            type="button"
            onClick={() => setWarehouseFilter(w.warehouse)}
            className={`inline-flex items-center gap-2 rounded-xl border px-3 py-2 text-xs font-semibold transition ${
              warehouseFilter === w.warehouse
                ? 'border-indigo-600 bg-indigo-50 text-indigo-900 ring-1 ring-indigo-300'
                : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
            }`}
          >
            <span>{w.warehouse}</span>
            <span className="text-[11px] font-normal text-slate-500">
              DB {w.db_balance.cbm.toFixed(1)} m³ vs CN {w.china_balance.cbm.toFixed(1)} m³
            </span>
            {w.exception_receipts > 0 ? (
              <span className="rounded-full bg-rose-100 px-1.5 py-0.5 text-[10px] font-bold text-rose-700">
                {w.exception_receipts} exc
              </span>
            ) : (
              <span className="rounded-full bg-emerald-100 px-1.5 py-0.5 text-[10px] font-bold text-emerald-700">
                Clean
              </span>
            )}
          </button>
        ))}
      </div>

      {/* Filter Bar (Category Pills + Parameter Diff Pills + Party + Search) */}
      <div className="space-y-2.5 rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
        <div className="flex flex-wrap items-center gap-1.5">
          {[
            { id: 'EXCEPTIONS_ONLY', label: `All Exceptions (${totals.exception_receipts})` },
            {
              id: 'CHINA_DELIVERED_NOT_LOADED_IN_DB',
              label: `China Delivered / DB Open (${report.category_counts.CHINA_DELIVERED_NOT_LOADED_IN_DB || 0})`,
            },
            {
              id: 'BALANCE_MISMATCH',
              label: `Balance Mismatch (${report.category_counts.BALANCE_MISMATCH || 0})`,
            },
            {
              id: 'DB_LOADED_STILL_IN_CHINA_WH',
              label: `Loaded / Still in China (${report.category_counts.DB_LOADED_STILL_IN_CHINA_WH || 0})`,
            },
            {
              id: 'DELIVERED_VS_LOADED_MISMATCH',
              label: `Deliv vs Load (${report.category_counts.DELIVERED_VS_LOADED_MISMATCH || 0})`,
            },
            {
              id: 'RECEIVING_MISMATCH',
              label: `Received Diff (${report.category_counts.RECEIVING_MISMATCH || 0})`,
            },
            {
              id: 'DB_INTERNAL_LEDGER_DRIFT',
              label: `DB Ledger Drift (${report.category_counts.DB_INTERNAL_LEDGER_DRIFT || 0})`,
            },
            {
              id: 'UNSYNCED_NOT_IN_CHINA',
              label: `Not Synced (${report.category_counts.UNSYNCED_NOT_IN_CHINA || 0})`,
            },
            {
              id: 'VERIFIED_MATCH',
              label: `Verified Match (${report.category_counts.VERIFIED_MATCH || 0})`,
            },
          ].map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => setCategoryFilter(tab.id)}
              className={`rounded-lg px-2.5 py-1.5 text-[11px] font-semibold transition ${
                categoryFilter === tab.id
                  ? 'bg-slate-900 text-white'
                  : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-[11px] font-semibold text-slate-500">Parameter Diff:</span>
            {(
              [
                { id: 'ALL', label: 'All Params' },
                { id: 'CTN', label: `CTN Diff (${report.parameter_counts.ctn_diff})` },
                { id: 'CBM', label: `CBM Diff (${report.parameter_counts.cbm_diff})` },
                { id: 'KG', label: `Weight Diff (${report.parameter_counts.kg_diff})` },
              ] as const
            ).map((p) => (
              <button
                key={p.id}
                type="button"
                onClick={() => setParamFilter(p.id)}
                className={`rounded-md border px-2 py-1 text-[11px] font-semibold transition ${
                  paramFilter === p.id
                    ? 'border-indigo-500 bg-indigo-50 text-indigo-800'
                    : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50'
                }`}
              >
                {p.label}
              </button>
            ))}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <select
              value={partyFilter}
              onChange={(e) => setPartyFilter(e.target.value)}
              className="h-8 max-w-[200px] rounded-lg border border-slate-200 bg-white px-2 text-xs font-semibold text-slate-700"
            >
              <option value="ALL">All Parties / Markas ({report.available_parties.length})</option>
              {report.available_parties.map((p) => (
                <option key={p} value={p}>
                  {p}
                </option>
              ))}
            </select>
            <div className="relative">
              <Search className="pointer-events-none absolute left-2.5 top-2 h-3.5 w-3.5 text-slate-400" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search receipt, marka, item, container..."
                className="h-8 w-56 rounded-lg border border-slate-200 bg-white pl-8 pr-3 text-xs focus:border-indigo-500 focus:outline-none"
              />
            </div>
          </div>
        </div>
      </div>

      {/* Error Report: Zero Available-to-Load in Our Warehouse (Received − Loaded in Container = 0) */}
      {(report.error_report || []).length > 0 && (
        <div className="overflow-hidden rounded-2xl border border-rose-200 bg-white shadow-sm">
          <button
            type="button"
            onClick={() => setShowErrorReport((v) => !v)}
            className="flex w-full items-center justify-between gap-2 bg-rose-50 px-4 py-3 text-left"
          >
            <div>
              <div className="flex items-center gap-2 text-xs font-bold text-rose-900">
                <ShieldAlert className="h-4 w-4 text-rose-600" />
                Error Report — Zero Balance in Our Warehouse ({report.error_report.length})
              </div>
              <div className="text-[11px] text-rose-700">
                Available to Load = Total Received in DB − Loaded in Container = 0 CTN. Removed from Exception Report &amp; Loading Plan.
              </div>
            </div>
            <div className="flex items-center gap-1.5 text-[10px] font-bold">
              {(Object.keys(ERROR_TYPE_LABELS) as ZeroBalanceErrorType[]).map((t) =>
                report.error_counts?.[t] ? (
                  <span key={t} className={`rounded px-1.5 py-0.5 ${ERROR_TYPE_LABELS[t].tone}`}>
                    {ERROR_TYPE_LABELS[t].label}: {report.error_counts[t]}
                  </span>
                ) : null
              )}
              {showErrorReport ? <ChevronDown className="h-4 w-4 text-rose-700" /> : <ChevronRight className="h-4 w-4 text-rose-700" />}
            </div>
          </button>
          {showErrorReport && (
            <div className="space-y-2 p-3">
              <div className="flex flex-wrap gap-1.5">
                {(['ALL', ...Object.keys(ERROR_TYPE_LABELS)] as Array<'ALL' | ZeroBalanceErrorType>).map((t) => (
                  <button
                    key={t}
                    type="button"
                    onClick={() => setErrorTypeFilter(t)}
                    className={`rounded-md px-2 py-1 text-[11px] font-semibold ${
                      errorTypeFilter === t ? 'bg-rose-700 text-white' : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
                    }`}
                  >
                    {t === 'ALL' ? `All (${report.error_report.length})` : `${ERROR_TYPE_LABELS[t].label} (${report.error_counts?.[t] || 0})`}
                  </button>
                ))}
              </div>
              <div className="max-h-[420px] overflow-auto rounded-xl border border-slate-200">
                <table className="w-full min-w-[1000px] border-collapse text-left text-xs">
                  <thead className="sticky top-0 bg-slate-50 text-[10px] font-bold uppercase tracking-wider text-slate-500">
                    <tr className="border-b border-slate-200">
                      <th className="px-2.5 py-2">Receipt / WH</th>
                      <th className="px-2.5 py-2">Party / Marka</th>
                      <th className="px-2.5 py-2">Item</th>
                      <th className="px-2.5 py-2 text-right">Received CTN</th>
                      <th className="px-2.5 py-2 text-right">Loaded CTN</th>
                      <th className="px-2.5 py-2 text-right">Avail. to Load</th>
                      <th className="px-2.5 py-2 text-right">DB Stored Rem.</th>
                      <th className="px-2.5 py-2">Containers</th>
                      <th className="px-2.5 py-2">Error</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {report.error_report
                      .filter((e) => errorTypeFilter === 'ALL' || e.error_type === errorTypeFilter)
                      .filter((e) => warehouseFilter === 'ALL' || e.warehouse === warehouseFilter)
                      .slice(0, 300)
                      .map((e) => (
                        <tr key={e.receipt_id} className="hover:bg-rose-50/30">
                          <td className="px-2.5 py-2">
                            <button
                              type="button"
                              onClick={() => setHistoryModalReceipt(e.receipt)}
                              title="Click to view full receipt loading & container history"
                              className="cursor-pointer text-left font-bold text-indigo-700 underline decoration-indigo-300 underline-offset-2 transition hover:text-indigo-900 hover:decoration-indigo-600"
                            >
                              {e.receipt}
                            </button>
                            <div className="text-[10px] text-slate-500">{e.warehouse} {e.date ? `• ${e.date}` : ''}</div>
                          </td>
                          <td className="px-2.5 py-2 font-semibold text-indigo-700">{e.main_marka || e.party || '-'}</td>
                          <td className="max-w-[180px] whitespace-normal break-words px-2.5 py-2 text-[11px] text-slate-700">{e.commodity}</td>
                          <td className="px-2.5 py-2 text-right tabular-nums">{e.db_received.ctn}</td>
                          <td className="px-2.5 py-2 text-right tabular-nums text-indigo-800">{e.db_loaded.ctn}</td>
                          <td className="px-2.5 py-2 text-right font-bold tabular-nums text-rose-700">0</td>
                          <td className={`px-2.5 py-2 text-right tabular-nums ${e.db_stored_remaining.ctn > 0 ? 'font-bold text-orange-700' : 'text-slate-500'}`}>
                            {e.db_stored_remaining.ctn}
                          </td>
                          <td className="px-2.5 py-2 text-[10px] text-slate-600">{e.containers.join(', ') || '—'}</td>
                          <td className="max-w-[280px] whitespace-normal break-words px-2.5 py-2">
                            <span className={`rounded px-1.5 py-0.5 text-[10px] font-bold ${ERROR_TYPE_LABELS[e.error_type].tone}`}>
                              {ERROR_TYPE_LABELS[e.error_type].label}
                            </span>
                            <p className="mt-0.5 text-[11px] text-slate-600">{e.error_reason}</p>
                          </td>
                        </tr>
                      ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>
      )}

      {/* Main 6-Pillar Comparison & ML Exception Table */}
      <div className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm">
        <div className="flex items-center justify-between border-b border-slate-200 bg-slate-50 px-4 py-2.5 text-xs">
          <span className="font-bold text-slate-800">
            Showing {Math.min(filteredItems.length, 200)} of {filteredItems.length} records
          </span>
          <span className="text-[11px] text-slate-500">
            Click any row to inspect the full 3×3 matrix (Received / Delivered-Loaded / Balance × CTN·CBM·KG)
          </span>
        </div>

        <div className="max-h-[620px] overflow-auto">
          <table className="w-full min-w-[1220px] border-collapse text-left text-xs">
            <thead className="sticky top-0 z-10 bg-slate-50 text-[10px] font-bold uppercase tracking-wider text-slate-500">
              <tr className="border-b border-slate-200">
                <th className="w-7 px-2 py-2.5" />
                <th className="px-2.5 py-2.5">Receipt / WH / Marka</th>
                <th className="px-2.5 py-2.5">Item</th>
                <th className="border-l border-slate-200 bg-slate-100/70 px-2.5 py-2.5 text-slate-800">
                  Our DB Warehouse (Recv / Load / Bal)
                </th>
                <th className="border-l border-slate-200 bg-sky-50/70 px-2.5 py-2.5 text-sky-900">
                  China Warehouse (Total / Deliv / Bal)
                </th>
                <th className="border-l border-slate-200 bg-rose-50/70 px-2.5 py-2.5 text-rose-900">
                  Balance Diff (China − DB)
                </th>
                <th className="border-l border-slate-200 px-2.5 py-2.5">ML Verdict & Root Cause</th>
                {!readOnly && <th className="px-2.5 py-2.5 text-right">Action</th>}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {filteredItems.length === 0 ? (
                <tr>
                  <td colSpan={readOnly ? 7 : 8} className="px-6 py-10 text-center text-slate-500">
                    No records match the active filter.
                  </td>
                </tr>
              ) : (
                filteredItems.slice(0, 200).map((it) => {
                  const isExpanded = expandedReceipt === it.receipt_id;
                  const isEditing = editingRow?.receipt === it.receipt;
                  const catInfo = CATEGORY_LABELS[it.exception_category] || CATEGORY_LABELS.VERIFIED_MATCH;
                  return (
                    <React.Fragment key={it.receipt_id}>
                      <tr
                        onClick={() => setExpandedReceipt(isExpanded ? null : it.receipt_id)}
                        className={`cursor-pointer transition hover:bg-slate-50 ${
                          !it.is_verified_for_loading ? 'bg-amber-50/15' : ''
                        }`}
                      >
                        <td className="px-2 py-2.5 text-slate-400">
                          {isExpanded ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
                        </td>
                        <td className="px-2.5 py-2.5 align-top">
                          <button
                            type="button"
                            onClick={(ev) => {
                              ev.stopPropagation();
                              setHistoryModalReceipt(it.receipt);
                            }}
                            title="Click to view full receipt loading & container history"
                            className="cursor-pointer text-left font-bold text-indigo-700 underline decoration-indigo-300 underline-offset-2 transition hover:text-indigo-900 hover:decoration-indigo-600"
                          >
                            {it.receipt}
                          </button>
                          <div className="text-[10px] text-slate-500">
                            {it.warehouse} {it.date ? `• ${it.date}` : ''}
                          </div>
                          <div className="mt-0.5 text-[11px] font-semibold text-indigo-700">
                            {it.main_marka || it.party || '-'}
                          </div>
                          {it.containers.length > 0 && (
                            <div className="mt-0.5 text-[10px] text-slate-500">
                              Cntr: {it.containers.join(', ')}
                            </div>
                          )}
                        </td>
                        <td className="max-w-[170px] whitespace-normal break-words px-2.5 py-2.5 align-top text-[11px] text-slate-700">
                          {it.commodity}
                        </td>

                        {/* Our DB 3 Pillars */}
                        <td className="border-l border-slate-100 bg-slate-50/40 px-2.5 py-2.5 align-top space-y-1">
                          <div className="flex items-center justify-between gap-2 text-[11px]">
                            <span className="text-[10px] font-semibold text-slate-400">Recv</span>
                            <TripleCompact triple={it.db_received} muted />
                          </div>
                          <div className="flex items-center justify-between gap-2 text-[11px]">
                            <span className="text-[10px] font-semibold text-indigo-500">Load</span>
                            <TripleCompact triple={it.db_loaded} tone="indigo" />
                          </div>
                          <div className="flex items-center justify-between gap-2 border-t border-slate-200/70 pt-1 text-[11px]">
                            <span className="text-[10px] font-bold text-emerald-700">Bal</span>
                            <TripleCompact triple={it.db_balance} tone="emerald" />
                          </div>
                        </td>

                        {/* China WH 3 Pillars */}
                        <td className="border-l border-slate-100 bg-sky-50/20 px-2.5 py-2.5 align-top space-y-1">
                          {it.china_synced ? (
                            <>
                              <div className="flex items-center justify-between gap-2 text-[11px]">
                                <span className="text-[10px] font-semibold text-sky-500">Total</span>
                                <TripleCompact triple={it.china_received} muted />
                              </div>
                              <div className="flex items-center justify-between gap-2 text-[11px]">
                                <span className="text-[10px] font-semibold text-sky-600">Deliv</span>
                                <TripleCompact triple={it.china_delivered} tone="sky" />
                              </div>
                              <div className="flex items-center justify-between gap-2 border-t border-sky-200/70 pt-1 text-[11px]">
                                <span className="text-[10px] font-bold text-sky-900">Bal</span>
                                <TripleCompact triple={it.china_balance} tone="sky" />
                              </div>
                            </>
                          ) : (
                            <div className="py-2 text-[11px] font-semibold text-slate-400">
                              Not verified in live China WH sync
                            </div>
                          )}
                        </td>

                        {/* Balance Diff (China - DB) across CTN / CBM / KG */}
                        <td className="border-l border-slate-100 bg-rose-50/15 px-2.5 py-2.5 align-top space-y-1 tabular-nums">
                          {it.diff_balance ? (
                            <>
                              <div className="flex items-center justify-between gap-2 text-[11px]">
                                <span className="text-[10px] text-slate-500">Δ CTN</span>
                                <span className={diffColor(it.diff_balance.ctn, 0)}>
                                  {fmtSigned(it.diff_balance.ctn, 0)} ctn
                                </span>
                              </div>
                              <div className="flex items-center justify-between gap-2 text-[11px]">
                                <span className="text-[10px] text-slate-500">Δ CBM</span>
                                <span className={diffColor(it.diff_balance.cbm, 0.05)}>
                                  {fmtSigned(it.diff_balance.cbm, 2)} m³
                                </span>
                              </div>
                              <div className="flex items-center justify-between gap-2 text-[11px]">
                                <span className="text-[10px] text-slate-500">Δ KG</span>
                                <span className={diffColor(it.diff_balance.kg, 1)}>
                                  {fmtSigned(it.diff_balance.kg, 0)} kg
                                </span>
                              </div>
                              {it.diff_delivered_vs_loaded && Math.abs(it.diff_delivered_vs_loaded.ctn) > 0 && (
                                <div className="border-t border-rose-200/70 pt-1 text-[10px] font-semibold text-orange-700">
                                  Deliv−Load: {fmtSigned(it.diff_delivered_vs_loaded.ctn, 0)} ctn
                                </div>
                              )}
                            </>
                          ) : (
                            <span className="text-[11px] text-slate-400">Awaiting Sync</span>
                          )}
                        </td>

                        {/* ML Verdict & Root Cause */}
                        <td className="max-w-[260px] whitespace-normal break-words border-l border-slate-100 px-2.5 py-2.5 align-top">
                          <div className="flex flex-wrap items-center gap-1">
                            <span className={`rounded px-1.5 py-0.5 text-[9px] font-bold ${SEV_BADGE[it.severity]}`}>
                              {it.severity}
                            </span>
                            <span className={`rounded border px-1.5 py-0.5 text-[10px] font-semibold ${catInfo.tone}`}>
                              {catInfo.short}
                            </span>
                            <span className="text-[10px] font-bold text-slate-500">ML {it.ml_anomaly_score}%</span>
                          </div>
                          <p className="mt-1 text-[11px] leading-snug text-slate-700">{it.ml_diagnosis}</p>
                        </td>

                        {/* Actions */}
                        {!readOnly && (
                          <td
                            className="px-2.5 py-2.5 text-right align-top"
                            onClick={(e) => e.stopPropagation()}
                          >
                            {it.is_verified_for_loading ? (
                              <span className="inline-flex items-center gap-1 rounded-md bg-emerald-50 px-2 py-1 text-[10px] font-bold text-emerald-700">
                                <CheckCircle2 className="h-3 w-3" /> Verified
                              </span>
                            ) : isEditing ? (
                              <div className="space-y-1.5 rounded-lg border border-indigo-200 bg-indigo-50/40 p-2 text-left">
                                <div className="grid grid-cols-3 gap-1">
                                  <input
                                    type="number"
                                    min={0}
                                    value={editingRow.cartons}
                                    onChange={(e) =>
                                      setEditingRow((prev) =>
                                        prev ? { ...prev, cartons: Math.max(0, parseInt(e.target.value || '0', 10) || 0) } : null
                                      )
                                    }
                                    placeholder="CTN"
                                    className="w-14 rounded border border-indigo-300 bg-white px-1 py-0.5 text-right text-[11px] font-bold"
                                  />
                                  <input
                                    type="number"
                                    step={0.01}
                                    min={0}
                                    value={editingRow.cbm}
                                    onChange={(e) =>
                                      setEditingRow((prev) =>
                                        prev ? { ...prev, cbm: Math.max(0, parseFloat(e.target.value || '0') || 0) } : null
                                      )
                                    }
                                    placeholder="CBM"
                                    className="w-14 rounded border border-indigo-300 bg-white px-1 py-0.5 text-right text-[11px] font-bold"
                                  />
                                  <input
                                    type="number"
                                    step={1}
                                    min={0}
                                    value={editingRow.weight_kg}
                                    onChange={(e) =>
                                      setEditingRow((prev) =>
                                        prev ? { ...prev, weight_kg: Math.max(0, parseFloat(e.target.value || '0') || 0) } : null
                                      )
                                    }
                                    placeholder="KG"
                                    className="w-14 rounded border border-indigo-300 bg-white px-1 py-0.5 text-right text-[11px] font-bold"
                                  />
                                </div>
                                <div className="flex justify-end gap-1">
                                  <button
                                    type="button"
                                    disabled={busyAction !== null}
                                    onClick={() =>
                                      runPostAction(
                                        {
                                          action: 'manual_verify',
                                          receipt: editingRow.receipt,
                                          cartons: editingRow.cartons,
                                          cbm: editingRow.cbm,
                                          weight_kg: editingRow.weight_kg,
                                        },
                                        `verify_${editingRow.receipt}`
                                      )
                                    }
                                    className="rounded bg-emerald-600 px-2 py-0.5 text-[10px] font-bold text-white hover:bg-emerald-700"
                                  >
                                    Save
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => setEditingRow(null)}
                                    className="rounded border border-slate-200 bg-white px-2 py-0.5 text-[10px] text-slate-600"
                                  >
                                    Cancel
                                  </button>
                                </div>
                              </div>
                            ) : (
                              <div className="inline-flex flex-col items-end gap-1">
                                {it.china_synced && (
                                  <button
                                    type="button"
                                    disabled={busyAction !== null}
                                    onClick={() =>
                                      runPostAction(
                                        {
                                          action: 'accept_china',
                                          receipt: it.receipt,
                                          mismatch_id: it.mismatch_id,
                                        },
                                        `accept_${it.receipt}`
                                      )
                                    }
                                    className="rounded-md bg-sky-600 px-2 py-1 text-[10px] font-semibold text-white hover:bg-sky-700 disabled:opacity-50"
                                  >
                                    Sync China
                                  </button>
                                )}
                                <button
                                  type="button"
                                  onClick={() =>
                                    setEditingRow({
                                      receipt: it.receipt,
                                      cartons: it.china_balance?.ctn ?? it.db_balance.ctn,
                                      cbm: it.china_balance?.cbm ?? it.db_balance.cbm,
                                      weight_kg: it.china_balance?.kg ?? it.db_balance.kg,
                                    })
                                  }
                                  className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2 py-1 text-[10px] font-semibold text-slate-700 hover:bg-slate-50"
                                >
                                  <Edit3 className="h-3 w-3" /> Edit / Verify
                                </button>
                              </div>
                            )}
                          </td>
                        )}
                      </tr>

                      {/* Expanded 3x3 Full Reconciliation Matrix */}
                      {isExpanded && (
                        <tr className="bg-slate-50/90">
                          <td colSpan={readOnly ? 7 : 8} className="px-6 py-4">
                            <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
                              <div className="lg:col-span-2 overflow-x-auto rounded-xl border border-slate-200 bg-white">
                                <table className="w-full text-xs">
                                  <thead className="bg-slate-100 text-[10px] font-bold uppercase text-slate-600">
                                    <tr>
                                      <th className="px-3 py-2 text-left">Pillar</th>
                                      <th className="px-3 py-2 text-right">Our DB (CTN / CBM / KG)</th>
                                      <th className="px-3 py-2 text-right">China WH (CTN / CBM / KG)</th>
                                      <th className="px-3 py-2 text-right">Diff (China − DB)</th>
                                    </tr>
                                  </thead>
                                  <tbody className="divide-y divide-slate-100 tabular-nums">
                                    <tr>
                                      <td className="px-3 py-2 font-semibold text-slate-700">1. Total Received</td>
                                      <td className="px-3 py-2 text-right">
                                        <TripleCompact triple={it.db_received} />
                                      </td>
                                      <td className="px-3 py-2 text-right">
                                        <TripleCompact triple={it.china_received} tone="sky" />
                                      </td>
                                      <td className="px-3 py-2 text-right">
                                        {it.diff_received ? (
                                          <span className={diffColor(it.diff_received.ctn, 0)}>
                                            {fmtSigned(it.diff_received.ctn, 0)} ctn · {fmtSigned(it.diff_received.cbm, 2)} m³ ·{' '}
                                            {fmtSigned(it.diff_received.kg, 0)} kg
                                          </span>
                                        ) : (
                                          '—'
                                        )}
                                      </td>
                                    </tr>
                                    <tr>
                                      <td className="px-3 py-2 font-semibold text-slate-700">2. Loaded in Container / China Delivered</td>
                                      <td className="px-3 py-2 text-right">
                                        <TripleCompact triple={it.db_loaded} tone="indigo" />
                                      </td>
                                      <td className="px-3 py-2 text-right">
                                        <TripleCompact triple={it.china_delivered} tone="sky" />
                                      </td>
                                      <td className="px-3 py-2 text-right">
                                        {it.diff_delivered_vs_loaded ? (
                                          <span className={diffColor(it.diff_delivered_vs_loaded.ctn, 0)}>
                                            {fmtSigned(it.diff_delivered_vs_loaded.ctn, 0)} ctn ·{' '}
                                            {fmtSigned(it.diff_delivered_vs_loaded.cbm, 2)} m³ ·{' '}
                                            {fmtSigned(it.diff_delivered_vs_loaded.kg, 0)} kg
                                          </span>
                                        ) : (
                                          '—'
                                        )}
                                      </td>
                                    </tr>
                                    <tr className="bg-emerald-50/30">
                                      <td className="px-3 py-2 font-bold text-slate-900">3. Balance Available</td>
                                      <td className="px-3 py-2 text-right">
                                        <TripleCompact triple={it.db_balance} tone="emerald" />
                                      </td>
                                      <td className="px-3 py-2 text-right">
                                        <TripleCompact triple={it.china_balance} tone="sky" />
                                      </td>
                                      <td className="px-3 py-2 text-right">
                                        {it.diff_balance ? (
                                          <span className={diffColor(it.diff_balance.ctn, 0)}>
                                            {fmtSigned(it.diff_balance.ctn, 0)} ctn · {fmtSigned(it.diff_balance.cbm, 2)} m³ ·{' '}
                                            {fmtSigned(it.diff_balance.kg, 0)} kg
                                          </span>
                                        ) : (
                                          '—'
                                        )}
                                      </td>
                                    </tr>
                                  </tbody>
                                </table>
                              </div>

                              <div className="space-y-2 rounded-xl border border-slate-200 bg-white p-3 text-xs">
                                <div className="font-bold text-slate-900">
                                  Hard Rules + ML Analysis (Score {it.ml_anomaly_score}% · Conf {it.ml_confidence_pct}%)
                                </div>
                                <div className="text-[11px] text-slate-600">
                                  <span className="font-semibold">Recommended:</span> {it.recommended_action}
                                </div>
                                {it.hard_rule_violations.length > 0 && (
                                  <ul className="list-disc space-y-0.5 pl-4 text-[11px] text-rose-700">
                                    {it.hard_rule_violations.map((v, idx) => (
                                      <li key={idx}>{v}</li>
                                    ))}
                                  </ul>
                                )}
                                <div className="pt-1 text-[10px] text-slate-400">
                                  Density: {it.density_kg_per_cbm} kg/m³ (z={it.density_z_score}) · DB Stored Remaining:{' '}
                                  {it.db_stored_remaining.ctn} ctn
                                </div>
                              </div>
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
      </div>

      {/* Full Receipt History Modal (Received / Loaded in Containers / DB vs China Balance) */}
      <ReceiptHistoryModal
        receipt={historyModalReceipt}
        onClose={() => setHistoryModalReceipt(null)}
      />
    </div>
  );
}
