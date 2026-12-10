'use client';

import React, { useEffect, useMemo, useState } from 'react';
import * as XLSX from 'xlsx';
import {
  AlertTriangle,
  Boxes,
  CheckCircle2,
  Download,
  PackageCheck,
  Plus,
  RefreshCw,
  Scale,
  ShieldCheck,
  Sparkles,
  Warehouse,
  X,
  Ban,
} from 'lucide-react';

interface AvailableReceiptOption {
  receipt: string;
  warehouse: string;
  party: string;
  main_marka: string;
  commodity: string;
  date: string;
  cartons: number;
  cbm: number;
  weight_kg: number;
}

interface LoadingSequenceItem {
  sequence_no: number;
  zone: 'FRONT_SAFE' | 'MID_MODERATE' | 'DOOR_RISKY';
  zone_label: string;
  receipt: string;
  warehouse: string;
  warehouse_entry?: string;
  party: string;
  phone?: string;
  main_marka: string;
  sub_marka?: string;
  packaging?: string;
  commodity: string;
  chinese?: string;
  english: string;
  item_category?: string;
  item_use?: string;
  cargo_type?: string;
  hsn_code: string;
  gst_rate?: number;
  rate?: string;
  date: string;
  china_raw_date?: string;
  warehouse_notes?: string;
  warehouse_remarks?: string;
  sales_remarks?: string;
  is_labbler_goods?: boolean;
  warehouse_status?: string;
  stock_status?: string;
  china_customs_remarks?: string;
  india_customs_remarks?: string;
  china_export_tax_flag?: boolean;
  china_export_tax_reason?: string;
  ai_clearance_summary?: string;
  risk_score: number;
  risk_tier: 'SAFE' | 'MODERATE' | 'HIGH_RISK';
  risk_reasons: string[];
  bis_required: boolean;
  received_cartons?: number;
  loaded_cartons: number;
  available_cartons: number;
  loaded_cbm: number;
  loaded_weight_kg: number;
  density_kg_per_cbm: number;
  is_partial_split: boolean;
  mandatory_included: boolean;
}

interface OptimizedContainer {
  container_index: number;
  container_no: string;
  target_cbm: number;
  max_weight_kg: number;
  total_cbm: number;
  cbm_utilization_pct: number;
  total_weight_kg: number;
  weight_utilization_pct: number;
  total_cartons: number;
  item_count: number;
  risk_ratio_pct: number;
  safe_cbm: number;
  safe_cbm_pct: number;
  moderate_cbm: number;
  moderate_cbm_pct: number;
  high_risk_cbm: number;
  high_risk_cbm_pct: number;
  symmetry_status: string;
  loading_sequence: LoadingSequenceItem[];
}

interface UnassignedItem {
  receipt: string;
  warehouse: string;
  party: string;
  main_marka: string;
  commodity: string;
  english: string;
  date: string;
  remaining_cartons: number;
  remaining_cbm: number;
  remaining_weight_kg: number;
  risk_score: number;
  risk_tier: 'SAFE' | 'MODERATE' | 'HIGH_RISK';
  excluded_by_user: boolean;
  reason: string;
}

interface LiveDraftPlan {
  plan_key: string;
  trigger_source: string;
  computed_at: string;
  target_cbm: number;
  max_weight_kg: number;
  include_receipts: string[];
  exclude_receipts: string[];
  warehouse_filter: string[];
  historical_profile: {
    containers_analyzed: number;
    learned_safe_cbm_pct: number;
    learned_risky_cbm_pct: number;
    learned_safe_to_risk_ratio: number;
    risk_cap_per_container_cbm: number;
  };
  summary: {
    total_containers: number;
    total_assigned_cbm: number;
    total_assigned_weight_kg: number;
    total_assigned_cartons: number;
    total_unassigned_receipts: number;
    total_unassigned_cbm: number;
    avg_cbm_utilization_pct: number;
  };
  containers: OptimizedContainer[];
  unassigned_warehouse_goods: UnassignedItem[];
}

export default function LiveAutoLoadingPlanPanel() {
  const [plan, setPlan] = useState<LiveDraftPlan | null>(null);
  const [availableReceipts, setAvailableReceipts] = useState<AvailableReceiptOption[]>([]);
  const [availableWarehouses, setAvailableWarehouses] = useState<string[]>([]);
  const [includeReceipts, setIncludeReceipts] = useState<string[]>([]);
  const [excludeReceipts, setExcludeReceipts] = useState<string[]>([]);
  const [warehouseFilter, setWarehouseFilter] = useState<string[]>([]);
  const [includeSearch, setIncludeSearch] = useState('');
  const [excludeSearch, setExcludeSearch] = useState('');
  const [selectedContainerIdx, setSelectedContainerIdx] = useState(0);
  const [showUnassigned, setShowUnassigned] = useState(false);
  const [loading, setLoading] = useState(true);
  const [generating, setGenerating] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const loadLiveDraft = async (refresh = false) => {
    setLoading(true);
    setErrorMsg(null);
    try {
      const res = await fetch(`/api/loading-plan/generate${refresh ? '?refresh=1' : ''}`, { cache: 'no-store' });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error || 'Failed to fetch live loading plan');
      setPlan(data.plan || null);
      setAvailableReceipts(Array.isArray(data.available_receipts) ? data.available_receipts : []);
      setAvailableWarehouses(Array.isArray(data.available_warehouses) ? data.available_warehouses : []);
      if (Array.isArray(data.plan?.include_receipts)) setIncludeReceipts(data.plan.include_receipts);
      if (Array.isArray(data.plan?.exclude_receipts)) setExcludeReceipts(data.plan.exclude_receipts);
      if (Array.isArray(data.plan?.warehouse_filter)) setWarehouseFilter(data.plan.warehouse_filter);
    } catch (err: any) {
      setErrorMsg(err?.message || 'Unable to load live auto-updated container plan');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadLiveDraft(false);
  }, []);

  const handleMakeLoadingPlan = async () => {
    setGenerating(true);
    setErrorMsg(null);
    try {
      const res = await fetch('/api/loading-plan/generate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          include_receipts: includeReceipts,
          exclude_receipts: excludeReceipts,
          warehouse_filter: warehouseFilter,
          target_cbm: 68.0,
          max_weight_kg: 28000,
          persist_draft: true,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error || 'Failed to generate loading plan');
      setPlan(data.plan || null);
      setAvailableReceipts(Array.isArray(data.available_receipts) ? data.available_receipts : availableReceipts);
      setAvailableWarehouses(Array.isArray(data.available_warehouses) ? data.available_warehouses : availableWarehouses);
      setSelectedContainerIdx(0);
    } catch (err: any) {
      setErrorMsg(err?.message || 'Failed to generate container loading plan');
    } finally {
      setGenerating(false);
    }
  };

  const addInclude = (receipt: string) => {
    const clean = receipt.trim().toUpperCase();
    if (!clean) return;
    setExcludeReceipts((prev) => prev.filter((r) => r !== clean));
    setIncludeReceipts((prev) => (prev.includes(clean) ? prev : [...prev, clean]));
    setIncludeSearch('');
  };

  const addExclude = (receipt: string) => {
    const clean = receipt.trim().toUpperCase();
    if (!clean) return;
    setIncludeReceipts((prev) => prev.filter((r) => r !== clean));
    setExcludeReceipts((prev) => (prev.includes(clean) ? prev : [...prev, clean]));
    setExcludeSearch('');
  };

  const toggleWarehouse = (wh: string) => {
    setWarehouseFilter((prev) => (prev.includes(wh) ? prev.filter((w) => w !== wh) : [...prev, wh]));
  };

  const filteredIncludeOptions = useMemo(() => {
    const q = includeSearch.trim().toUpperCase();
    return availableReceipts
      .filter((r) => !includeReceipts.includes(r.receipt.toUpperCase()))
      .filter(
        (r) =>
          !q ||
          r.receipt.toUpperCase().includes(q) ||
          r.commodity.toUpperCase().includes(q) ||
          r.main_marka.toUpperCase().includes(q) ||
          r.warehouse.toUpperCase().includes(q)
      )
      .slice(0, 8);
  }, [availableReceipts, includeReceipts, includeSearch]);

  const filteredExcludeOptions = useMemo(() => {
    const q = excludeSearch.trim().toUpperCase();
    return availableReceipts
      .filter((r) => !excludeReceipts.includes(r.receipt.toUpperCase()))
      .filter(
        (r) =>
          !q ||
          r.receipt.toUpperCase().includes(q) ||
          r.commodity.toUpperCase().includes(q) ||
          r.main_marka.toUpperCase().includes(q) ||
          r.warehouse.toUpperCase().includes(q)
      )
      .slice(0, 8);
  }, [availableReceipts, excludeReceipts, excludeSearch]);

  const activeContainer = plan?.containers?.[selectedContainerIdx] || plan?.containers?.[0] || null;

  const handleDownloadFullLoadingExcel = () => {
    if (!plan || !plan.containers.length) return;
    const wb = XLSX.utils.book_new();
    for (const c of plan.containers) {
      const rows = c.loading_sequence.map((r) => ({
        'Seq #': r.sequence_no,
        'Loading Zone': r.zone,
        'Warehouse': r.warehouse,
        'WH Entry': r.warehouse_entry || '',
        'Receipt Date': r.date || r.china_raw_date || '',
        'Receipt #': r.receipt,
        'Party': r.party || '',
        'Phone': r.phone || '',
        'Main Marka': r.main_marka || '',
        'Sub Marka': r.sub_marka || '',
        'English Item Name': r.english || r.commodity,
        'Chinese Item Name (中文品名)': r.chinese || '',
        'Packaging': r.packaging || 'Carton',
        'HSN Code': r.hsn_code || '',
        'GST %': r.gst_rate ?? 18,
        'BIS Required': r.bis_required ? 'YES' : 'NO',
        'Loaded CTN': r.loaded_cartons,
        'Available CTN': r.available_cartons,
        'Loaded CBM': r.loaded_cbm,
        'Loaded Weight (KG)': r.loaded_weight_kg,
        'Density (KG/CBM)': r.density_kg_per_cbm,
        'Risk Tier': r.risk_tier,
        'Risk %': Math.round(r.risk_score * 100),
        'WH Remarks / Notes': [r.warehouse_remarks, r.warehouse_notes, r.sales_remarks].filter(Boolean).join(' | '),
        'China Customs Remarks (GACC)': r.china_customs_remarks || '',
        'India Customs Remarks (CBIC)': r.india_customs_remarks || '',
        'AI Clearance Summary': r.ai_clearance_summary || '',
      }));
      const ws = XLSX.utils.json_to_sheet(rows);
      XLSX.utils.book_append_sheet(wb, ws, c.container_no.slice(0, 31));
    }
    if (plan.unassigned_warehouse_goods.length > 0) {
      const uRows = plan.unassigned_warehouse_goods.map((u: any) => ({
        'Receipt #': u.receipt,
        'Warehouse': u.warehouse,
        'Date': u.date || '',
        'Party': u.party || '',
        'Main Marka': u.main_marka || '',
        'Sub Marka': u.sub_marka || '',
        'English': u.english || u.commodity,
        'Chinese': u.chinese || '',
        'CTN': u.remaining_cartons,
        'CBM': u.remaining_cbm,
        'Weight (KG)': u.remaining_weight_kg,
        'Risk Tier': u.risk_tier,
        'Excluded By User': u.excluded_by_user ? 'YES' : 'NO',
        'China Customs Remarks': u.china_customs_remarks || '',
        'India Customs Remarks': u.india_customs_remarks || '',
        'Reason': u.reason,
      }));
      XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(uRows), 'Unassigned_WH_Stock');
    }
    XLSX.writeFile(wb, `Auto_40FT_Loading_Plan_68CBM_${new Date().toISOString().slice(0, 10)}.xlsx`);
  };

  return (
    <div className="rounded-2xl border-2 border-indigo-200 bg-gradient-to-br from-slate-50 via-white to-indigo-50/40 p-4 sm:p-5 space-y-4 shadow-sm">
      {/* Live Auto-Updated Header (Zero Freezing) */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
        <div>
          <div className="flex items-center flex-wrap gap-2">
            <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-emerald-100 text-emerald-800 border border-emerald-300 text-[11px] font-black">
              <span className="w-2 h-2 rounded-full bg-emerald-500 animate-pulse" />
              LIVE AUTO-UPDATED DRAFT (NO FREEZING)
            </span>
            <span className="px-2 py-0.5 rounded-full bg-indigo-100 text-indigo-800 text-[11px] font-bold">
              40ft Target: 68.0 CBM • Max 28,000 kg
            </span>
            <span className="px-2 py-0.5 rounded-full bg-slate-900 text-white text-[11px] font-bold">
              Sequence: Front Safe → Mid → Door Risky
            </span>
          </div>
          <h3 className="text-base sm:text-lg font-black text-slate-900 mt-1.5">
            Automated 40ft Container Loading Plan &amp; Risk-Distribution Engine
          </h3>
          <p className="text-xs text-slate-600">
            Continuously recalculated when China warehouse inventory updates.{' '}
            {plan?.computed_at && (
              <span>
                Last updated: <strong>{new Date(plan.computed_at).toLocaleString()}</strong> ({plan.trigger_source})
              </span>
            )}
            {plan?.historical_profile && (
              <span>
                {' '}
                • Learned Risk Cap: <strong>{plan.historical_profile.learned_risky_cbm_pct}%</strong> risky CBM (
                {plan.historical_profile.containers_analyzed} past containers)
              </span>
            )}
          </p>
        </div>

        <div className="flex items-center gap-2 shrink-0 flex-wrap">
          {plan && plan.containers.length > 0 && (
            <button
              type="button"
              onClick={handleDownloadFullLoadingExcel}
              className="px-3 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold flex items-center gap-1.5 shadow-sm transition"
              title="Download full loading plan Excel with all Chinese warehouse details + China & India Customs remarks"
            >
              <Download className="w-3.5 h-3.5" />
              <span>Export Full .xlsx</span>
            </button>
          )}
          <button
            type="button"
            disabled={loading || generating}
            onClick={() => loadLiveDraft(true)}
            className="px-3 py-2 rounded-xl border border-slate-300 bg-white hover:bg-slate-100 text-slate-800 text-xs font-bold flex items-center gap-1.5 transition"
            title="Re-sync live draft from current China warehouse stock"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            <span>Sync Live Stock</span>
          </button>
          <button
            type="button"
            disabled={generating || loading}
            onClick={handleMakeLoadingPlan}
            className="px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 text-white text-xs font-black shadow-md flex items-center gap-1.5 transition"
          >
            <Sparkles className="w-4 h-4" />
            <span>{generating ? 'Optimizing 68 CBM...' : 'Make Loading Plan'}</span>
          </button>
        </div>
      </div>

      {/* On-Demand User Override Controls: Include Receipts, Exclude Receipts, Warehouse Filter */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-3 bg-white rounded-xl border border-slate-200 p-3.5">
        {/* Include Receipts Multi-Select */}
        <div className="space-y-2">
          <label className="text-[11px] font-black text-emerald-800 uppercase tracking-wider flex items-center justify-between">
            <span className="flex items-center gap-1">
              <PackageCheck className="w-3.5 h-3.5" />
              Include Receipts (Mandatory)
            </span>
            <span className="font-mono text-[10px] text-emerald-700">{includeReceipts.length} selected</span>
          </label>
          <div className="flex gap-1">
            <input
              type="text"
              value={includeSearch}
              onChange={(e) => setIncludeSearch(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && includeSearch.trim()) {
                  e.preventDefault();
                  addInclude(includeSearch);
                }
              }}
              placeholder="Search receipt #, marka, item..."
              className="flex-1 px-2.5 py-1.5 text-xs rounded-lg border border-slate-300 focus:outline-none focus:ring-2 focus:ring-emerald-400"
            />
            <button
              type="button"
              onClick={() => addInclude(includeSearch)}
              disabled={!includeSearch.trim()}
              className="px-2.5 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 disabled:opacity-40 text-white text-xs font-bold"
              title="Add receipt to Include list"
            >
              <Plus className="w-3.5 h-3.5" />
            </button>
          </div>
          {includeSearch.trim().length > 0 && filteredIncludeOptions.length > 0 && (
            <div className="max-h-32 overflow-y-auto rounded-lg border border-emerald-200 bg-emerald-50/40 divide-y divide-emerald-100">
              {filteredIncludeOptions.map((opt) => (
                <button
                  key={opt.receipt}
                  type="button"
                  onClick={() => addInclude(opt.receipt)}
                  className="w-full px-2 py-1 text-left text-[11px] hover:bg-emerald-100 flex items-center justify-between gap-2"
                >
                  <span className="font-mono font-bold text-slate-900 truncate">
                    #{opt.receipt} ({opt.warehouse})
                  </span>
                  <span className="text-[10px] text-slate-600 truncate">
                    {opt.cbm}m³ • {opt.commodity}
                  </span>
                </button>
              ))}
            </div>
          )}
          <div className="flex flex-wrap gap-1.5 min-h-[24px]">
            {includeReceipts.map((r) => (
              <span
                key={r}
                className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-emerald-100 border border-emerald-300 text-emerald-900 text-[11px] font-mono font-bold"
              >
                +{r}
                <button type="button" onClick={() => setIncludeReceipts((p) => p.filter((x) => x !== r))}>
                  <X className="w-3 h-3 hover:text-rose-600" />
                </button>
              </span>
            ))}
          </div>
        </div>

        {/* Exclude Receipts Multi-Select */}
        <div className="space-y-2">
          <label className="text-[11px] font-black text-rose-800 uppercase tracking-wider flex items-center justify-between">
            <span className="flex items-center gap-1">
              <Ban className="w-3.5 h-3.5" />
              Exclude Receipts (Keep in WH)
            </span>
            <span className="font-mono text-[10px] text-rose-700">{excludeReceipts.length} excluded</span>
          </label>
          <div className="flex gap-1">
            <input
              type="text"
              value={excludeSearch}
              onChange={(e) => setExcludeSearch(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && excludeSearch.trim()) {
                  e.preventDefault();
                  addExclude(excludeSearch);
                }
              }}
              placeholder="Exclude receipt #, marka, item..."
              className="flex-1 px-2.5 py-1.5 text-xs rounded-lg border border-slate-300 focus:outline-none focus:ring-2 focus:ring-rose-400"
            />
            <button
              type="button"
              onClick={() => addExclude(excludeSearch)}
              disabled={!excludeSearch.trim()}
              className="px-2.5 py-1.5 rounded-lg bg-rose-600 hover:bg-rose-700 disabled:opacity-40 text-white text-xs font-bold"
              title="Add receipt to Exclude list"
            >
              <Plus className="w-3.5 h-3.5" />
            </button>
          </div>
          {excludeSearch.trim().length > 0 && filteredExcludeOptions.length > 0 && (
            <div className="max-h-32 overflow-y-auto rounded-lg border border-rose-200 bg-rose-50/40 divide-y divide-rose-100">
              {filteredExcludeOptions.map((opt) => (
                <button
                  key={opt.receipt}
                  type="button"
                  onClick={() => addExclude(opt.receipt)}
                  className="w-full px-2 py-1 text-left text-[11px] hover:bg-rose-100 flex items-center justify-between gap-2"
                >
                  <span className="font-mono font-bold text-slate-900 truncate">
                    #{opt.receipt} ({opt.warehouse})
                  </span>
                  <span className="text-[10px] text-slate-600 truncate">
                    {opt.cbm}m³ • {opt.commodity}
                  </span>
                </button>
              ))}
            </div>
          )}
          <div className="flex flex-wrap gap-1.5 min-h-[24px]">
            {excludeReceipts.map((r) => (
              <span
                key={r}
                className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-rose-100 border border-rose-300 text-rose-900 text-[11px] font-mono font-bold"
              >
                −{r}
                <button type="button" onClick={() => setExcludeReceipts((p) => p.filter((x) => x !== r))}>
                  <X className="w-3 h-3 hover:text-slate-900" />
                </button>
              </span>
            ))}
          </div>
        </div>

        {/* Warehouse Filter & Quick Summary */}
        <div className="space-y-2">
          <label className="text-[11px] font-black text-slate-700 uppercase tracking-wider flex items-center gap-1">
            <Warehouse className="w-3.5 h-3.5 text-indigo-600" />
            Warehouse Filter (Optional)
          </label>
          <div className="flex flex-wrap gap-1.5">
            {availableWarehouses.length === 0 ? (
              <span className="text-xs text-slate-400">All active China warehouses</span>
            ) : (
              availableWarehouses.map((wh) => {
                const active = warehouseFilter.includes(wh);
                return (
                  <button
                    key={wh}
                    type="button"
                    onClick={() => toggleWarehouse(wh)}
                    className={`px-2.5 py-1 rounded-lg text-[11px] font-bold border transition ${
                      active
                        ? 'bg-indigo-600 text-white border-indigo-600'
                        : 'bg-slate-50 text-slate-700 border-slate-300 hover:bg-slate-100'
                    }`}
                  >
                    {wh}
                  </button>
                );
              })
            )}
          </div>
          {plan?.summary && (
            <div className="grid grid-cols-3 gap-1.5 pt-1 text-center">
              <div className="rounded-lg bg-indigo-50 border border-indigo-200 p-1.5">
                <div className="text-[9px] font-bold text-indigo-700 uppercase">Containers</div>
                <div className="text-sm font-black font-mono text-indigo-950">{plan.summary.total_containers}</div>
              </div>
              <div className="rounded-lg bg-emerald-50 border border-emerald-200 p-1.5">
                <div className="text-[9px] font-bold text-emerald-700 uppercase">Avg CBM Fill</div>
                <div className="text-sm font-black font-mono text-emerald-950">
                  {plan.summary.avg_cbm_utilization_pct}%
                </div>
              </div>
              <div className="rounded-lg bg-amber-50 border border-amber-200 p-1.5">
                <div className="text-[9px] font-bold text-amber-700 uppercase">Unassigned</div>
                <div className="text-sm font-black font-mono text-amber-950">
                  {plan.summary.total_unassigned_receipts}
                </div>
              </div>
            </div>
          )}
        </div>
      </div>

      {errorMsg && (
        <div className="rounded-xl bg-rose-50 border border-rose-300 px-3 py-2 text-xs text-rose-800 font-semibold flex items-center gap-2">
          <AlertTriangle className="w-4 h-4 shrink-0" />
          <span>{errorMsg}</span>
        </div>
      )}

      {/* Container Symmetry Cards */}
      {plan && plan.containers.length > 0 && (
        <div className="space-y-3">
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
            {plan.containers.map((c, idx) => {
              const isSelected = idx === selectedContainerIdx;
              return (
                <button
                  key={c.container_no}
                  type="button"
                  onClick={() => setSelectedContainerIdx(idx)}
                  className={`text-left rounded-xl border-2 p-3 space-y-2 transition ${
                    isSelected
                      ? 'bg-indigo-50/70 border-indigo-600 shadow-sm'
                      : 'bg-white border-slate-200 hover:border-indigo-300'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-mono font-black text-xs text-slate-900 flex items-center gap-1.5">
                      <Boxes className="w-3.5 h-3.5 text-indigo-600" />
                      {c.container_no}
                    </span>
                    <span
                      className={`px-2 py-0.5 rounded-full text-[10px] font-black ${
                        c.symmetry_status === 'OPTIMAL_68_CBM'
                          ? 'bg-emerald-100 text-emerald-800'
                          : 'bg-amber-100 text-amber-800'
                      }`}
                    >
                      {c.total_cbm} / {c.target_cbm} CBM ({c.cbm_utilization_pct}%)
                    </span>
                  </div>

                  <div className="grid grid-cols-3 gap-1.5 text-[11px] font-mono bg-slate-50 rounded-lg p-1.5 border border-slate-200">
                    <div>
                      <div className="text-[9px] text-slate-500">WEIGHT</div>
                      <div className="font-black text-slate-900">
                        {Math.round(c.total_weight_kg).toLocaleString()} kg
                      </div>
                    </div>
                    <div>
                      <div className="text-[9px] text-slate-500">CARTONS</div>
                      <div className="font-black text-slate-900">{c.total_cartons}</div>
                    </div>
                    <div>
                      <div className="text-[9px] text-slate-500">HIGH RISK</div>
                      <div className="font-black text-rose-700">{c.risk_ratio_pct}%</div>
                    </div>
                  </div>

                  {/* Safe -> Moderate -> Risky Visual Loading Bar */}
                  <div className="space-y-1">
                    <div className="w-full h-2 bg-slate-200 rounded-full overflow-hidden flex">
                      <div
                        className="bg-emerald-500 h-full"
                        style={{ width: `${Math.min(100, c.safe_cbm_pct)}%` }}
                        title={`Zone 1 Front Safe: ${c.safe_cbm} CBM`}
                      />
                      <div
                        className="bg-amber-400 h-full"
                        style={{ width: `${Math.min(100, c.moderate_cbm_pct)}%` }}
                        title={`Zone 2 Mid Moderate: ${c.moderate_cbm} CBM`}
                      />
                      <div
                        className="bg-rose-500 h-full"
                        style={{ width: `${Math.min(100, c.high_risk_cbm_pct)}%` }}
                        title={`Zone 3 Door Risky: ${c.high_risk_cbm} CBM`}
                      />
                    </div>
                    <div className="flex justify-between text-[9px] font-bold text-slate-600">
                      <span className="text-emerald-700">Front Safe {c.safe_cbm_pct}%</span>
                      <span className="text-amber-700">Mid {c.moderate_cbm_pct}%</span>
                      <span className="text-rose-700">Door Risky {c.high_risk_cbm_pct}%</span>
                    </div>
                  </div>
                </button>
              );
            })}
          </div>

          {/* Active Container Physical Loading Sequence Table (Safe -> Risky) */}
          {activeContainer && (
            <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
              <div className="px-4 py-2.5 bg-slate-900 text-white flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2 text-xs font-black">
                  <ShieldCheck className="w-4 h-4 text-emerald-400" />
                  <span>
                    {activeContainer.container_no} Physical Loading Sequence (Safe Nose → Risky Door)
                  </span>
                </div>
                <div className="flex items-center gap-3 text-[11px] font-mono text-slate-300">
                  <span className="flex items-center gap-1">
                    <Scale className="w-3.5 h-3.5 text-sky-400" />
                    {Math.round(activeContainer.total_weight_kg).toLocaleString()} / 28,000 kg
                  </span>
                  <span>
                    <CheckCircle2 className="w-3.5 h-3.5 inline text-emerald-400 mr-1" />
                    {activeContainer.total_cbm} / {activeContainer.target_cbm} CBM
                  </span>
                </div>
              </div>
              <div className="overflow-x-auto max-h-[420px]">
                <table className="w-full text-xs text-left">
                  <thead className="bg-slate-100 text-slate-700 sticky top-0 text-[10px] uppercase z-10">
                    <tr>
                      <th className="px-2.5 py-2">#</th>
                      <th className="px-2.5 py-2">Zone</th>
                      <th className="px-2.5 py-2">Warehouse / Entry / Date</th>
                      <th className="px-2.5 py-2">Receipt / Party</th>
                      <th className="px-2.5 py-2">Main Marka</th>
                      <th className="px-2.5 py-2">Sub Marka</th>
                      <th className="px-2.5 py-2">Item (English &amp; 中文) / Pkg / HSN</th>
                      <th className="px-2.5 py-2 text-right">CTN</th>
                      <th className="px-2.5 py-2 text-right">CBM</th>
                      <th className="px-2.5 py-2 text-right">Weight (kg)</th>
                      <th className="px-2.5 py-2">WH Remarks</th>
                      <th className="px-2.5 py-2 min-w-[210px]">China Customs Remarks (GACC)</th>
                      <th className="px-2.5 py-2 min-w-[220px]">India Customs Remarks (CBIC)</th>
                      <th className="px-2.5 py-2 text-right">Risk</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {activeContainer.loading_sequence.map((row) => (
                      <tr key={`${row.receipt}-${row.sequence_no}`} className="hover:bg-slate-50 align-top">
                        <td className="px-2.5 py-2 font-mono font-bold text-slate-500">{row.sequence_no}</td>
                        <td className="px-2.5 py-2 whitespace-nowrap">
                          <span
                            className={`px-2 py-0.5 rounded-full text-[10px] font-black ${
                              row.zone === 'FRONT_SAFE'
                                ? 'bg-emerald-100 text-emerald-800'
                                : row.zone === 'MID_MODERATE'
                                  ? 'bg-amber-100 text-amber-800'
                                  : 'bg-rose-100 text-rose-800'
                            }`}
                          >
                            {row.zone === 'FRONT_SAFE'
                              ? 'Z1: FRONT SAFE'
                              : row.zone === 'MID_MODERATE'
                                ? 'Z2: MIDDLE'
                                : 'Z3: DOOR RISKY'}
                          </span>
                        </td>
                        <td className="px-2.5 py-2 whitespace-nowrap">
                          <div className="font-mono font-bold text-slate-900">{row.warehouse}</div>
                          {row.warehouse_entry && (
                            <div className="text-[10px] font-mono text-slate-500">Entry: {row.warehouse_entry}</div>
                          )}
                          <div className="text-[10px] text-slate-500">{row.date || row.china_raw_date || '-'}</div>
                        </td>
                        <td className="px-2.5 py-2">
                          <div className="font-mono font-bold text-slate-900 flex items-center gap-1 flex-wrap">
                            <span>{row.receipt}</span>
                            {row.mandatory_included && (
                              <span className="px-1.5 py-0.5 rounded bg-indigo-100 text-indigo-800 text-[9px] font-black">
                                INCLUDED
                              </span>
                            )}
                            {row.is_partial_split && (
                              <span className="px-1.5 py-0.5 rounded bg-sky-100 text-sky-800 text-[9px] font-black">
                                SPLIT
                              </span>
                            )}
                          </div>
                          <div className="text-[10px] font-semibold text-slate-700 truncate max-w-[160px]">
                            {row.party || '-'}
                            {row.phone ? ` (${row.phone})` : ''}
                          </div>
                        </td>
                        <td className="px-2.5 py-2 font-mono font-bold text-indigo-800 whitespace-nowrap">
                          {row.main_marka || '—'}
                        </td>
                        <td className="px-2.5 py-2 font-mono text-slate-700 whitespace-nowrap">
                          {row.sub_marka || '—'}
                        </td>
                        <td className="px-2.5 py-2">
                          <div className="font-semibold text-slate-900 max-w-[220px]">
                            {row.english || row.commodity}
                          </div>
                          {row.chinese && (
                            <div className="text-[10px] text-slate-600 max-w-[220px]">{row.chinese}</div>
                          )}
                          <div className="text-[10px] text-slate-500 mt-0.5">
                            {row.packaging || 'Carton'}
                            {row.hsn_code ? ` • HSN ${row.hsn_code}` : ''}
                            {row.gst_rate ? ` • GST ${row.gst_rate}%` : ''}
                            {row.bis_required ? ' • BIS' : ''}
                          </div>
                        </td>
                        <td className="px-2.5 py-2 text-right font-mono font-bold whitespace-nowrap">
                          {row.loaded_cartons}
                          {row.is_partial_split && (
                            <div className="text-[9px] text-slate-500 font-normal">of {row.available_cartons}</div>
                          )}
                        </td>
                        <td className="px-2.5 py-2 text-right font-mono font-bold text-indigo-700 whitespace-nowrap">
                          {row.loaded_cbm}
                        </td>
                        <td className="px-2.5 py-2 text-right font-mono whitespace-nowrap">
                          <div className="font-bold text-slate-900">
                            {Math.round(row.loaded_weight_kg).toLocaleString()}
                          </div>
                          <div className="text-[9px] text-slate-500">{row.density_kg_per_cbm} kg/m³</div>
                        </td>
                        <td className="px-2.5 py-2 text-[10px] text-slate-600 max-w-[150px]">
                          {[row.warehouse_remarks, row.warehouse_notes, row.sales_remarks].filter(Boolean).join(' • ') ||
                            '-'}
                          {row.is_labbler_goods && (
                            <div className="mt-0.5 inline-block px-1 py-0.5 rounded bg-amber-100 text-amber-800 text-[9px] font-bold">
                              LABBLER
                            </div>
                          )}
                        </td>
                        <td className="px-2.5 py-2 text-[10px] leading-snug">
                          <div
                            className={`rounded-lg px-2 py-1 border ${
                              row.china_export_tax_flag
                                ? 'bg-amber-50 border-amber-300 text-amber-950 font-semibold'
                                : 'bg-red-50/50 border-red-200/80 text-slate-800'
                            }`}
                          >
                            <span className="font-black text-red-700 mr-1">CN:</span>
                            {row.china_customs_remarks || 'China GACC Standard Export Declaration'}
                          </div>
                        </td>
                        <td className="px-2.5 py-2 text-[10px] leading-snug">
                          <div
                            className={`rounded-lg px-2 py-1 border ${
                              row.bis_required || row.risk_tier === 'HIGH_RISK'
                                ? 'bg-rose-50 border-rose-300 text-rose-950 font-semibold'
                                : 'bg-sky-50/60 border-sky-200 text-slate-800'
                            }`}
                          >
                            <span className="font-black text-sky-800 mr-1">IN:</span>
                            {row.india_customs_remarks || 'India CBIC Standard Assessment'}
                          </div>
                        </td>
                        <td className="px-2.5 py-2 text-right font-mono font-bold whitespace-nowrap">
                          <span
                            className={
                              row.risk_tier === 'HIGH_RISK'
                                ? 'text-rose-700'
                                : row.risk_tier === 'MODERATE'
                                  ? 'text-amber-700'
                                  : 'text-emerald-700'
                            }
                          >
                            {Math.round(row.risk_score * 100)}%
                          </span>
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

      {/* Unassigned / Excluded Warehouse Goods Toggle */}
      {plan && plan.unassigned_warehouse_goods.length > 0 && (
        <div className="rounded-xl border border-slate-200 bg-white p-3">
          <button
            type="button"
            onClick={() => setShowUnassigned((s) => !s)}
            className="w-full flex items-center justify-between text-xs font-black text-slate-800"
          >
            <span>
              Unassigned / Excluded Warehouse Goods ({plan.unassigned_warehouse_goods.length} receipts •{' '}
              {plan.summary.total_unassigned_cbm} CBM ready for next container)
            </span>
            <span className="text-indigo-600">{showUnassigned ? 'Hide ▲' : 'Show ▼'}</span>
          </button>
          {showUnassigned && (
            <div className="mt-2 max-h-56 overflow-y-auto divide-y divide-slate-100 text-xs">
              {plan.unassigned_warehouse_goods.map((u, idx) => (
                <div key={`${u.receipt}-${idx}`} className="py-1.5 flex items-center justify-between gap-2">
                  <div className="min-w-0">
                    <span className="font-mono font-bold text-slate-900">#{u.receipt}</span>{' '}
                    <span className="text-slate-600">({u.warehouse})</span> —{' '}
                    <span className="text-slate-800">{u.english || u.commodity}</span>
                    {u.excluded_by_user && (
                      <span className="ml-1.5 px-1.5 py-0.5 rounded bg-rose-100 text-rose-800 text-[10px] font-black">
                        EXCLUDED
                      </span>
                    )}
                    <div className="text-[10px] text-slate-500">{u.reason}</div>
                  </div>
                  <div className="font-mono text-[11px] text-right shrink-0">
                    <strong>{u.remaining_cbm} m³</strong> • {Math.round(u.remaining_weight_kg)} kg • {u.remaining_cartons}{' '}
                    CTN
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
