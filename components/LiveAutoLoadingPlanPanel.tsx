'use client';

import React, { useEffect, useMemo, useState } from 'react';
import ExcelJS from 'exceljs';
import {
  AlertTriangle,
  Download,
  Plus,
  RefreshCw,
  Sparkles,
  X,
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
  party: string;
  main_marka: string;
  sub_marka?: string;
  commodity: string;
  chinese?: string;
  english: string;
  date: string;
  china_raw_date?: string;
  warehouse_notes?: string;
  warehouse_remarks?: string;
  sales_remarks?: string;
  china_customs_remarks?: string;
  india_customs_remarks?: string;
  customer_description?: string;
  document_remarks?: string;
  why_risky?: string;
  risk_score: number;
  risk_tier: 'SAFE' | 'MODERATE' | 'HIGH_RISK';
  risk_reasons: string[];
  bis_required: boolean;
  loaded_cartons: number;
  available_cartons: number;
  available_cbm?: number;
  loaded_cbm: number;
  available_weight_kg?: number;
  loaded_weight_kg: number;
  is_partial_split: boolean;
  split_reason?: string;
  mandatory_included: boolean;
}

interface OptimizedContainer {
  container_index: number;
  container_no: string;
  warehouse?: string;
  warehouses_included?: string[];
  is_mixed_warehouse?: boolean;
  target_cbm: number;
  max_weight_kg: number;
  total_cbm: number;
  cbm_utilization_pct: number;
  total_weight_kg: number;
  total_cartons: number;
  item_count: number;
  risk_ratio_pct: number;
  safe_cbm_pct: number;
  moderate_cbm_pct: number;
  high_risk_cbm_pct: number;
  loading_sequence: LoadingSequenceItem[];
}

interface UnassignedItem {
  receipt: string;
  warehouse: string;
  party: string;
  main_marka: string;
  sub_marka?: string;
  commodity: string;
  chinese?: string;
  english: string;
  date: string;
  china_customs_remarks?: string;
  india_customs_remarks?: string;
  remaining_cartons: number;
  remaining_cbm: number;
  remaining_weight_kg: number;
  risk_score: number;
  risk_tier: 'SAFE' | 'MODERATE' | 'HIGH_RISK';
  excluded_by_user: boolean;
  reason: string;
}

interface LiveDraftPlan {
  computed_at: string;
  include_receipts: string[];
  exclude_receipts: string[];
  warehouse_filter: string[];
  mix_warehouses?: boolean;
  split_mode?: 'EXCEPTION_ONLY' | 'NO_SPLIT' | 'ALLOW_SPLIT';
  historical_profile: {
    containers_analyzed: number;
    learned_risky_cbm_pct: number;
    learned_split_rate_pct?: number;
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

export interface LiveAutoLoadingPlanPanelProps {
  readOnly?: boolean;
  onOpenAnalyticsTab?: () => void;
  onSendPlanToClearance?: (plan: any) => void;
}

export default function LiveAutoLoadingPlanPanel({
  onOpenAnalyticsTab,
  onSendPlanToClearance,
}: LiveAutoLoadingPlanPanelProps = {}) {
  const [plan, setPlan] = useState<LiveDraftPlan | null>(null);
  const [availableReceipts, setAvailableReceipts] = useState<AvailableReceiptOption[]>([]);
  const [availableWarehouses, setAvailableWarehouses] = useState<string[]>([]);
  const [includeReceipts, setIncludeReceipts] = useState<string[]>([]);
  const [excludeReceipts, setExcludeReceipts] = useState<string[]>([]);
  const [warehouseFilter, setWarehouseFilter] = useState<string[]>([]);
  const [mixWarehouses, setMixWarehouses] = useState<boolean>(false);
  const [splitMode, setSplitMode] = useState<'EXCEPTION_ONLY' | 'NO_SPLIT' | 'ALLOW_SPLIT'>('EXCEPTION_ONLY');
  const [includeSearch, setIncludeSearch] = useState('');
  const [excludeSearch, setExcludeSearch] = useState('');
  const [selectedIdx, setSelectedIdx] = useState<number>(-1); // -1 = Sheet 1 All Plans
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
      if (!res.ok) throw new Error(data?.error || 'Failed to load live loading plan');
      setPlan(data.plan || null);
      setAvailableReceipts(Array.isArray(data.available_receipts) ? data.available_receipts : []);
      setAvailableWarehouses(Array.isArray(data.available_warehouses) ? data.available_warehouses : []);
      if (Array.isArray(data.plan?.include_receipts)) setIncludeReceipts(data.plan.include_receipts);
      if (Array.isArray(data.plan?.exclude_receipts)) setExcludeReceipts(data.plan.exclude_receipts);
      if (Array.isArray(data.plan?.warehouse_filter)) setWarehouseFilter(data.plan.warehouse_filter);
      if (typeof data.plan?.mix_warehouses === 'boolean') setMixWarehouses(data.plan.mix_warehouses);
      if (data.plan?.split_mode) setSplitMode(data.plan.split_mode);
    } catch (err: any) {
      setErrorMsg(err?.message || 'Unable to load loading plan');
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
          mix_warehouses: mixWarehouses,
          split_mode: splitMode,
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
      setSelectedIdx(-1);
    } catch (err: any) {
      setErrorMsg(err?.message || 'Failed to generate loading plan');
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
    if (!q) return [];
    return availableReceipts
      .filter((r) => !includeReceipts.includes(r.receipt.toUpperCase()))
      .filter(
        (r) =>
          r.receipt.toUpperCase().includes(q) ||
          r.commodity.toUpperCase().includes(q) ||
          r.main_marka.toUpperCase().includes(q)
      )
      .slice(0, 6);
  }, [availableReceipts, includeReceipts, includeSearch]);

  const filteredExcludeOptions = useMemo(() => {
    const q = excludeSearch.trim().toUpperCase();
    if (!q) return [];
    return availableReceipts
      .filter((r) => !excludeReceipts.includes(r.receipt.toUpperCase()))
      .filter(
        (r) =>
          r.receipt.toUpperCase().includes(q) ||
          r.commodity.toUpperCase().includes(q) ||
          r.main_marka.toUpperCase().includes(q)
      )
      .slice(0, 6);
  }, [availableReceipts, excludeReceipts, excludeSearch]);

  const activeContainer = selectedIdx >= 0 ? plan?.containers?.[selectedIdx] || null : null;
  const visibleRows = useMemo(() => {
    if (!plan) return [];
    if (activeContainer) {
      return activeContainer.loading_sequence.map((r) => ({ ...r, container_no: activeContainer.container_no }));
    }
    return plan.containers.flatMap((c) =>
      c.loading_sequence.map((r) => ({ ...r, container_no: c.container_no }))
    );
  }, [plan, activeContainer]);

  const handleDownloadExcel = async () => {
    if (!plan || !plan.containers.length) return;
    const wb = new ExcelJS.Workbook();
    wb.creator = 'Auto 40ft Loading Plan Engine';
    wb.created = new Date();

    const HEADER_FILL = { type: 'pattern' as const, pattern: 'solid' as const, fgColor: { argb: 'FF17365D' } };
    const TOTAL_FILL = { type: 'pattern' as const, pattern: 'solid' as const, fgColor: { argb: 'FFE2E8F0' } };
    const RISK_FILL: Record<'SAFE' | 'MODERATE' | 'HIGH_RISK', { bg: string; text: string }> = {
      SAFE: { bg: 'FFDCFCE7', text: 'FF166534' },
      MODERATE: { bg: 'FFFEF3C7', text: 'FF92400E' },
      HIGH_RISK: { bg: 'FFFFE4E6', text: 'FF9F1239' },
    };

    const styleHeader = (ws: ExcelJS.Worksheet, widths: number[]) => {
      ws.views = [{ state: 'frozen', ySplit: 1 }];
      const hdr = ws.getRow(1);
      hdr.height = 24;
      hdr.eachCell((cell) => {
        cell.fill = HEADER_FILL;
        cell.font = { bold: true, color: { argb: 'FFFFFFFF' }, size: 10 };
        cell.alignment = { vertical: 'middle', horizontal: 'center', wrapText: true };
      });
      widths.forEach((w, idx) => {
        ws.getColumn(idx + 1).width = w;
      });
      ws.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: widths.length } };
    };

    const styleRiskRow = (row: ExcelJS.Row, tier: 'SAFE' | 'MODERATE' | 'HIGH_RISK') => {
      const p = RISK_FILL[tier] || RISK_FILL.SAFE;
      row.eachCell((cell, col) => {
        cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: p.bg } };
        cell.font = { size: 10, bold: col <= 2, color: { argb: col === 1 ? p.text : 'FF0F172A' } };
        cell.alignment = { vertical: 'top', wrapText: true };
        cell.border = {
          top: { style: 'thin', color: { argb: 'FFE2E8F0' } },
          bottom: { style: 'thin', color: { argb: 'FFE2E8F0' } },
          left: { style: 'thin', color: { argb: 'FFE2E8F0' } },
          right: { style: 'thin', color: { argb: 'FFE2E8F0' } },
        };
      });
    };

    const styleTotalRow = (row: ExcelJS.Row) => {
      row.height = 20;
      row.eachCell((cell) => {
        cell.fill = TOTAL_FILL;
        cell.font = { bold: true, size: 10, color: { argb: 'FF0F172A' } };
        cell.border = { top: { style: 'medium', color: { argb: 'FF475569' } }, bottom: { style: 'medium', color: { argb: 'FF0F172A' } } };
      });
    };

    const formatRowCells = (r: LoadingSequenceItem) => {
      const remarkCell = [
        r.zone === 'FRONT_SAFE' ? 'Z1 FRONT SAFE' : r.zone === 'MID_MODERATE' ? 'Z2 MIDDLE' : 'Z3 DOOR RISKY',
        r.warehouse_remarks,
        r.warehouse_notes,
        r.sales_remarks,
      ]
        .filter(Boolean)
        .join(' | ');
      const docRemark =
        r.document_remarks ||
        `CN: ${r.china_customs_remarks || 'GACC Standard'} | IN: ${r.india_customs_remarks || 'CBIC Standard'}`;
      const whyRisky =
        r.why_risky ||
        (r.risk_tier === 'SAFE'
          ? 'Safe — Standard General Cargo'
          : (r.risk_reasons || []).join(' • ') || `${r.risk_tier} (${Math.round(r.risk_score * 100)}%)`);
      return [
        remarkCell,
        r.receipt,
        r.date || r.china_raw_date || '',
        r.main_marka || '',
        r.sub_marka || '',
        [r.english || r.commodity, r.chinese ? `(${r.chinese})` : ''].filter(Boolean).join(' '),
        r.customer_description || r.english || r.commodity,
        r.available_cartons,
        r.loaded_cartons,
        r.available_cbm ?? r.loaded_cbm,
        r.loaded_cbm,
        r.available_weight_kg ?? r.loaded_weight_kg,
        r.loaded_weight_kg,
        docRemark,
        `${whyRisky} (${Math.round(r.risk_score * 100)}%)`,
      ];
    };

    const CORE_HEADERS = [
      'Remark',
      'Receipt No.',
      'Receipt Date',
      'Main Marka',
      'Sub Marka',
      'Item Name',
      'Description As Per Customer',
      'Total CTN',
      'Loading CTN',
      'Total CBM',
      'Loading CBM',
      'Total Weight (KG)',
      'Loading Weight (KG)',
      'Remarks for Document',
      'Why Risky This Product',
    ];
    const CORE_WIDTHS = [20, 15, 13, 16, 14, 28, 30, 11, 12, 11, 12, 15, 15, 42, 30];

    // Sheet 1: ALL PLANS COMBINED
    const allWs = wb.addWorksheet('ALL_LOADING_PLANS');
    allWs.addRow(['Container Plan', 'Warehouse', ...CORE_HEADERS]);
    let gCtn = 0;
    let gCbm = 0;
    let gWt = 0;
    for (const c of plan.containers) {
      for (const r of c.loading_sequence) {
        styleRiskRow(allWs.addRow([c.container_no, c.warehouse || r.warehouse, ...formatRowCells(r)]), r.risk_tier);
      }
      styleTotalRow(
        allWs.addRow([
          `${c.container_no} TOTAL`,
          c.warehouse || '',
          `Safe ${c.safe_cbm_pct}% | Mid ${c.moderate_cbm_pct}% | Risky ${c.high_risk_cbm_pct}%`,
          '', '', '', '', `${c.item_count} lots`, '', '', c.total_cartons, '', c.total_cbm, '', c.total_weight_kg,
          `Target 68 CBM (${c.cbm_utilization_pct}%) | Max 28,000 kg`,
          `Risk ${c.risk_ratio_pct}%`,
        ])
      );
      gCtn += c.total_cartons;
      gCbm += c.total_cbm;
      gWt += c.total_weight_kg;
    }
    styleTotalRow(
      allWs.addRow([
        'GRAND TOTAL',
        `${plan.containers.length} Containers`,
        '', '', '', '', '', '', '', '', gCtn, '', Math.round(gCbm * 1000) / 1000, '', Math.round(gWt * 100) / 100,
        plan.mix_warehouses ? 'Mixed Warehouses' : 'Warehouse-Wise Only',
        '',
      ])
    );
    styleHeader(allWs, [18, 12, ...CORE_WIDTHS]);

    // Sheet 2..N: Sheet-Wise Container Plans
    const usedNames = new Set<string>(['ALL_LOADING_PLANS']);
    for (const c of plan.containers) {
      let tab = c.container_no.replace(/[\\/?*[\]:]/g, '_').slice(0, 31) || `Plan_${c.container_index}`;
      while (usedNames.has(tab)) tab = `${tab.slice(0, 28)}_${c.container_index}`;
      usedNames.add(tab);
      const ws = wb.addWorksheet(tab);
      ws.addRow(CORE_HEADERS);
      for (const r of c.loading_sequence) {
        styleRiskRow(ws.addRow(formatRowCells(r)), r.risk_tier);
      }
      styleTotalRow(
        ws.addRow([
          `TOTAL (${c.container_no})`, '', '', '', '', `${c.item_count} lots`,
          `Safe ${c.safe_cbm_pct}% | Mid ${c.moderate_cbm_pct}% | Risky ${c.high_risk_cbm_pct}%`,
          '', c.total_cartons, '', c.total_cbm, '', c.total_weight_kg,
          `Target 68 CBM (${c.cbm_utilization_pct}%) | Max 28,000 kg`,
          `Risk ${c.risk_ratio_pct}%`,
        ])
      );
      styleHeader(ws, CORE_WIDTHS);
    }

    // Final Sheet: Unassigned / Excluded Stock
    if (plan.unassigned_warehouse_goods.length > 0) {
      const uWs = wb.addWorksheet('Unassigned_WH_Stock');
      uWs.addRow([
        'Status', 'Warehouse', 'Receipt No.', 'Receipt Date', 'Main Marka', 'Sub Marka',
        'Item Name', 'Total CTN', 'Total CBM', 'Total Weight (KG)', 'Remarks for Document', 'Reason',
      ]);
      for (const u of plan.unassigned_warehouse_goods) {
        styleRiskRow(
          uWs.addRow([
            u.excluded_by_user ? 'EXCLUDED' : 'NEXT CONTAINER',
            u.warehouse, u.receipt, u.date || '', u.main_marka || '', u.sub_marka || '',
            [u.english || u.commodity, u.chinese ? `(${u.chinese})` : ''].filter(Boolean).join(' '),
            u.remaining_cartons, u.remaining_cbm, u.remaining_weight_kg,
            `CN: ${u.china_customs_remarks || 'GACC Standard'} | IN: ${u.india_customs_remarks || 'CBIC Standard'}`,
            u.reason,
          ]),
          u.risk_tier || 'SAFE'
        );
      }
      styleHeader(uWs, [18, 12, 15, 13, 16, 14, 28, 11, 11, 15, 42, 34]);
    }

    const buf = await wb.xlsx.writeBuffer();
    const url = URL.createObjectURL(
      new Blob([buf], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' })
    );
    const a = document.createElement('a');
    a.href = url;
    a.download = `Loading_Plan_68CBM_${new Date().toISOString().slice(0, 10)}.xlsx`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  return (
    <div className="space-y-4">
      {/* 1. Simple Top Bar */}
      <div className="bg-white rounded-2xl border border-slate-200 p-4 flex flex-col md:flex-row md:items-center justify-between gap-3 shadow-2xs">
        <div>
          <div className="flex items-center gap-2 flex-wrap">
            <h2 className="text-base sm:text-lg font-black text-slate-900">40ft Auto Loading Plan</h2>
            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-800 text-[10px] font-black">
              <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 animate-pulse" />
              Live • 68 CBM / 28T
            </span>
            {plan?.historical_profile && (
              <span className="text-[11px] text-slate-500 font-medium">
                Learned from <strong>{plan.historical_profile.containers_analyzed}</strong> past plans
              </span>
            )}
          </div>
          <p className="text-xs text-slate-500 mt-0.5">
            Warehouse-wise by default • Safe (Nose) → Risky (Door) • Auto-updated when China warehouse changes
          </p>
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          {onOpenAnalyticsTab && (
            <button
              type="button"
              onClick={onOpenAnalyticsTab}
              className="px-3 py-2 rounded-xl border border-slate-200 bg-slate-50 hover:bg-slate-100 text-slate-700 text-xs font-bold"
            >
              Analytics
            </button>
          )}
          <button
            type="button"
            disabled={loading || generating}
            onClick={() => loadLiveDraft(true)}
            className="p-2 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-slate-700"
            title="Refresh from live China warehouse stock"
          >
            <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
          </button>
          {plan && plan.containers.length > 0 && (
            <button
              type="button"
              onClick={handleDownloadExcel}
              className="px-3.5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold flex items-center gap-1.5 shadow-xs"
            >
              <Download className="w-3.5 h-3.5" />
              <span>Download Excel</span>
            </button>
          )}
          <button
            type="button"
            disabled={generating || loading}
            onClick={handleMakeLoadingPlan}
            className="px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 text-white text-xs font-black flex items-center gap-1.5 shadow-sm"
          >
            <Sparkles className="w-3.5 h-3.5" />
            <span>{generating ? 'Calculating...' : 'Make Loading Plan'}</span>
          </button>
        </div>
      </div>

      {/* 2. Simple Controls: Warehouse, Split Preference, Include & Exclude Receipts */}
      <div className="bg-white rounded-2xl border border-slate-200 p-4 space-y-3 shadow-2xs">
        <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-slate-100">
          {/* Warehouse selector + Mix toggle */}
          <div className="flex items-center flex-wrap gap-2">
            <span className="text-[11px] font-bold text-slate-500 uppercase">Warehouse:</span>
            <button
              type="button"
              onClick={() => setWarehouseFilter([])}
              className={`px-2.5 py-1 rounded-lg text-xs font-bold border ${
                warehouseFilter.length === 0
                  ? 'bg-slate-900 text-white border-slate-900'
                  : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-50'
              }`}
            >
              All
            </button>
            {availableWarehouses.map((wh) => (
              <button
                key={wh}
                type="button"
                onClick={() => toggleWarehouse(wh)}
                className={`px-2.5 py-1 rounded-lg text-xs font-bold border ${
                  warehouseFilter.includes(wh)
                    ? 'bg-indigo-600 text-white border-indigo-600'
                    : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-50'
                }`}
              >
                {wh}
              </button>
            ))}
            <label className="ml-2 inline-flex items-center gap-1.5 text-xs font-semibold text-slate-700 cursor-pointer">
              <input
                type="checkbox"
                checked={mixWarehouses}
                onChange={(e) => setMixWarehouses(e.target.checked)}
                className="rounded border-slate-300 text-indigo-600"
              />
              <span>Mix Warehouses</span>
            </label>
          </div>

          {/* Split preference */}
          <div className="flex items-center gap-1.5">
            <span className="text-[11px] font-bold text-slate-500 uppercase">Split:</span>
            {(
              [
                ['EXCEPTION_ONLY', 'Exception Only'],
                ['NO_SPLIT', 'No Split'],
                ['ALLOW_SPLIT', 'Allow Split'],
              ] as const
            ).map(([mode, label]) => (
              <button
                key={mode}
                type="button"
                onClick={() => setSplitMode(mode)}
                className={`px-2.5 py-1 rounded-lg text-xs font-bold border ${
                  splitMode === mode
                    ? 'bg-slate-900 text-white border-slate-900'
                    : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-50'
                }`}
              >
                {label}
              </button>
            ))}
          </div>
        </div>

        {/* Include / Exclude Receipts Inputs */}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          {/* Include */}
          <div className="space-y-1.5">
            <div className="flex gap-1.5">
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
                placeholder="+ Include Receipt # (must load)"
                className="flex-1 px-3 py-1.5 text-xs rounded-xl border border-emerald-300 focus:outline-none focus:ring-2 focus:ring-emerald-400"
              />
              <button
                type="button"
                onClick={() => addInclude(includeSearch)}
                disabled={!includeSearch.trim()}
                className="px-3 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-40 text-white text-xs font-bold"
              >
                <Plus className="w-3.5 h-3.5" />
              </button>
            </div>
            {filteredIncludeOptions.length > 0 && (
              <div className="rounded-xl border border-emerald-200 bg-emerald-50/50 divide-y divide-emerald-100 max-h-28 overflow-y-auto">
                {filteredIncludeOptions.map((opt) => (
                  <button
                    key={opt.receipt}
                    type="button"
                    onClick={() => addInclude(opt.receipt)}
                    className="w-full px-2.5 py-1 text-left text-[11px] hover:bg-emerald-100 flex justify-between gap-2"
                  >
                    <span className="font-mono font-bold">#{opt.receipt} ({opt.warehouse})</span>
                    <span className="text-slate-600 truncate">{opt.cbm}m³ • {opt.commodity}</span>
                  </button>
                ))}
              </div>
            )}
            {includeReceipts.length > 0 && (
              <div className="flex flex-wrap gap-1">
                {includeReceipts.map((r) => (
                  <span key={r} className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-900 text-[11px] font-mono font-bold">
                    +{r}
                    <button type="button" onClick={() => setIncludeReceipts((p) => p.filter((x) => x !== r))}>
                      <X className="w-3 h-3" />
                    </button>
                  </span>
                ))}
              </div>
            )}
          </div>

          {/* Exclude */}
          <div className="space-y-1.5">
            <div className="flex gap-1.5">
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
                placeholder="− Exclude Receipt # (keep in warehouse)"
                className="flex-1 px-3 py-1.5 text-xs rounded-xl border border-rose-300 focus:outline-none focus:ring-2 focus:ring-rose-400"
              />
              <button
                type="button"
                onClick={() => addExclude(excludeSearch)}
                disabled={!excludeSearch.trim()}
                className="px-3 py-1.5 rounded-xl bg-rose-600 hover:bg-rose-700 disabled:opacity-40 text-white text-xs font-bold"
              >
                <Plus className="w-3.5 h-3.5" />
              </button>
            </div>
            {filteredExcludeOptions.length > 0 && (
              <div className="rounded-xl border border-rose-200 bg-rose-50/50 divide-y divide-rose-100 max-h-28 overflow-y-auto">
                {filteredExcludeOptions.map((opt) => (
                  <button
                    key={opt.receipt}
                    type="button"
                    onClick={() => addExclude(opt.receipt)}
                    className="w-full px-2.5 py-1 text-left text-[11px] hover:bg-rose-100 flex justify-between gap-2"
                  >
                    <span className="font-mono font-bold">#{opt.receipt} ({opt.warehouse})</span>
                    <span className="text-slate-600 truncate">{opt.cbm}m³ • {opt.commodity}</span>
                  </button>
                ))}
              </div>
            )}
            {excludeReceipts.length > 0 && (
              <div className="flex flex-wrap gap-1">
                {excludeReceipts.map((r) => (
                  <span key={r} className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-rose-100 text-rose-900 text-[11px] font-mono font-bold">
                    −{r}
                    <button type="button" onClick={() => setExcludeReceipts((p) => p.filter((x) => x !== r))}>
                      <X className="w-3 h-3" />
                    </button>
                  </span>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>

      {errorMsg && (
        <div className="rounded-xl bg-rose-50 border border-rose-300 px-3 py-2 text-xs text-rose-800 font-semibold flex items-center gap-2">
          <AlertTriangle className="w-4 h-4 shrink-0" />
          <span>{errorMsg}</span>
        </div>
      )}

      {/* 3. Single Unified Container Selector Strip (Sheet 1 All Plans + Sheet-Wise Container Cards) */}
      {plan && plan.containers.length > 0 && (
        <div className="flex items-stretch gap-2.5 overflow-x-auto pb-1">
          <button
            type="button"
            onClick={() => setSelectedIdx(-1)}
            className={`shrink-0 w-44 text-left rounded-xl border-2 p-3 transition flex flex-col justify-between ${
              selectedIdx === -1
                ? 'bg-slate-900 text-white border-slate-900 shadow-sm'
                : 'bg-white text-slate-800 border-slate-200 hover:border-slate-400'
            }`}
          >
            <div className="text-xs font-black">All Plans ({plan.containers.length})</div>
            <div className="font-mono text-[11px] mt-1 opacity-90">
              {plan.summary.total_assigned_cbm} m³ • {Math.round(plan.summary.total_assigned_weight_kg).toLocaleString()} kg
            </div>
            <div className="text-[10px] opacity-75 mt-1">Sheet 1 Combined View</div>
          </button>

          {plan.containers.map((c, idx) => {
            const active = idx === selectedIdx;
            return (
              <div
                key={c.container_no}
                role="button"
                tabIndex={0}
                onClick={() => setSelectedIdx(idx)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    setSelectedIdx(idx);
                  }
                }}
                className={`shrink-0 w-56 text-left rounded-xl border-2 p-3 cursor-pointer transition space-y-1.5 ${
                  active
                    ? 'bg-indigo-50 border-indigo-600 shadow-sm'
                    : 'bg-white border-slate-200 hover:border-indigo-300'
                }`}
              >
                <div className="flex items-center justify-between gap-1">
                  <span className="font-mono font-black text-xs text-slate-900">{c.container_no}</span>
                  <span className="font-mono text-[11px] font-black text-indigo-700">{c.total_cbm} m³</span>
                </div>
                <div className="flex items-center justify-between text-[11px] font-mono text-slate-600">
                  <span>{Math.round(c.total_weight_kg).toLocaleString()} kg</span>
                  <span>{c.total_cartons} CTN</span>
                  <span className="text-rose-700 font-bold">{c.risk_ratio_pct}% Risk</span>
                </div>
                <div className="w-full h-1.5 bg-slate-200 rounded-full overflow-hidden flex">
                  <div className="bg-emerald-500 h-full" style={{ width: `${Math.min(100, c.safe_cbm_pct)}%` }} />
                  <div className="bg-amber-400 h-full" style={{ width: `${Math.min(100, c.moderate_cbm_pct)}%` }} />
                  <div className="bg-rose-500 h-full" style={{ width: `${Math.min(100, c.high_risk_cbm_pct)}%` }} />
                </div>
                {onSendPlanToClearance && (
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      onSendPlanToClearance({
                        optionKey: c.container_no,
                        suggestedPlanAlias: c.container_no,
                        warehouseGroup: c.warehouse || 'ALL',
                        warehouses: c.warehouses_included || (c.warehouse ? [c.warehouse] : []),
                        items: c.loading_sequence.map((row) => ({
                          receipt: row.receipt,
                          mainMarka: row.main_marka,
                          subMarka: row.sub_marka,
                          english: row.english,
                          commodity: row.commodity,
                          chinese: row.chinese,
                          plannedQty: row.loaded_cartons,
                          plannedWeightKg: row.loaded_weight_kg,
                          plannedCbm: row.loaded_cbm,
                        })),
                      });
                    }}
                    className="w-full mt-1 py-1 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-[10px] font-black"
                  >
                    Send to PL/CI →
                  </button>
                )}
              </div>
            );
          })}
        </div>
      )}

      {/* 4. Color-Coded Safe -> Risky Loading Table (Exact 15 Columns) */}
      {visibleRows.length > 0 && (
        <div className="bg-white rounded-2xl border border-slate-200 overflow-hidden shadow-2xs">
          <div className="overflow-x-auto max-h-[540px]">
            <table className="w-full text-xs text-left">
              <thead className="bg-slate-900 text-white sticky top-0 text-[10px] uppercase z-10">
                <tr>
                  {!activeContainer && <th className="px-2.5 py-2.5 whitespace-nowrap">Plan</th>}
                  <th className="px-2.5 py-2.5 whitespace-nowrap">Remark</th>
                  <th className="px-2.5 py-2.5 whitespace-nowrap">Receipt No.</th>
                  <th className="px-2.5 py-2.5 whitespace-nowrap">Receipt Date</th>
                  <th className="px-2.5 py-2.5 whitespace-nowrap">Main Marka</th>
                  <th className="px-2.5 py-2.5 whitespace-nowrap">Sub Marka</th>
                  <th className="px-2.5 py-2.5 min-w-[160px]">Item Name</th>
                  <th className="px-2.5 py-2.5 min-w-[180px]">Description As Per Customer</th>
                  <th className="px-2.5 py-2.5 text-right whitespace-nowrap">Total CTN</th>
                  <th className="px-2.5 py-2.5 text-right whitespace-nowrap">Loading CTN</th>
                  <th className="px-2.5 py-2.5 text-right whitespace-nowrap">Total CBM</th>
                  <th className="px-2.5 py-2.5 text-right whitespace-nowrap">Loading CBM</th>
                  <th className="px-2.5 py-2.5 text-right whitespace-nowrap">Total Weight</th>
                  <th className="px-2.5 py-2.5 text-right whitespace-nowrap">Loading Weight</th>
                  <th className="px-2.5 py-2.5 min-w-[230px]">Remarks for Document</th>
                  <th className="px-2.5 py-2.5 min-w-[190px]">Why Risky This Product</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {visibleRows.map((row, idx) => {
                  const whRemark = [row.warehouse_remarks, row.warehouse_notes, row.sales_remarks].filter(Boolean).join(' • ');
                  const docRemarks =
                    row.document_remarks ||
                    `CN: ${row.china_customs_remarks || 'GACC Standard'} | IN: ${row.india_customs_remarks || 'CBIC Standard'}`;
                  const whyRisky =
                    row.why_risky ||
                    (row.risk_tier === 'SAFE'
                      ? 'Safe — Standard General Cargo'
                      : (row.risk_reasons || []).join(' • ') || `${row.risk_tier}`);
                  return (
                    <tr
                      key={`${row.container_no}-${row.receipt}-${idx}`}
                      className={`align-top border-l-4 ${
                        row.risk_tier === 'HIGH_RISK'
                          ? 'bg-rose-50/75 hover:bg-rose-100/70 border-l-rose-500'
                          : row.risk_tier === 'MODERATE'
                            ? 'bg-amber-50/65 hover:bg-amber-100/60 border-l-amber-400'
                            : 'bg-emerald-50/55 hover:bg-emerald-100/60 border-l-emerald-500'
                      }`}
                    >
                      {!activeContainer && (
                        <td className="px-2.5 py-2 font-mono font-black text-indigo-800 whitespace-nowrap">
                          {row.container_no}
                        </td>
                      )}
                      <td className="px-2.5 py-2 whitespace-nowrap">
                        <span
                          className={`inline-block px-2 py-0.5 rounded-full text-[10px] font-black ${
                            row.zone === 'FRONT_SAFE'
                              ? 'bg-emerald-100 text-emerald-800'
                              : row.zone === 'MID_MODERATE'
                                ? 'bg-amber-100 text-amber-800'
                                : 'bg-rose-100 text-rose-800'
                          }`}
                        >
                          {row.zone === 'FRONT_SAFE' ? 'SAFE (FRONT)' : row.zone === 'MID_MODERATE' ? 'MID' : 'RISKY (DOOR)'}
                        </span>
                        {whRemark && <div className="text-[10px] text-slate-600 mt-0.5 max-w-[150px] whitespace-normal">{whRemark}</div>}
                      </td>
                      <td className="px-2.5 py-2 font-mono font-bold text-slate-900 whitespace-nowrap">
                        {row.receipt}
                        {row.mandatory_included && (
                          <span className="ml-1 px-1 py-0.5 rounded bg-indigo-100 text-indigo-800 text-[9px] font-black">INC</span>
                        )}
                        {row.is_partial_split && (
                          <span className="ml-1 px-1 py-0.5 rounded bg-sky-100 text-sky-800 text-[9px] font-black" title={row.split_reason || 'Exception Split'}>
                            SPLIT
                          </span>
                        )}
                      </td>
                      <td className="px-2.5 py-2 font-mono text-slate-600 whitespace-nowrap">
                        {row.date || row.china_raw_date || '—'}
                      </td>
                      <td className="px-2.5 py-2 font-mono font-bold text-indigo-800 whitespace-nowrap">{row.main_marka || '—'}</td>
                      <td className="px-2.5 py-2 font-mono text-slate-700 whitespace-nowrap">{row.sub_marka || '—'}</td>
                      <td className="px-2.5 py-2">
                        <div className="font-semibold text-slate-900">{row.english || row.commodity}</div>
                        {row.chinese && <div className="text-[10px] text-slate-500">{row.chinese}</div>}
                      </td>
                      <td className="px-2.5 py-2 text-slate-800">{row.customer_description || row.english || row.commodity}</td>
                      <td className="px-2.5 py-2 text-right font-mono text-slate-600">{row.available_cartons}</td>
                      <td className="px-2.5 py-2 text-right font-mono font-bold text-slate-900">{row.loaded_cartons}</td>
                      <td className="px-2.5 py-2 text-right font-mono text-slate-600">{row.available_cbm ?? row.loaded_cbm}</td>
                      <td className="px-2.5 py-2 text-right font-mono font-bold text-indigo-700">{row.loaded_cbm}</td>
                      <td className="px-2.5 py-2 text-right font-mono text-slate-600">
                        {Math.round(row.available_weight_kg ?? row.loaded_weight_kg).toLocaleString()}
                      </td>
                      <td className="px-2.5 py-2 text-right font-mono font-bold text-slate-900">
                        {Math.round(row.loaded_weight_kg).toLocaleString()}
                      </td>
                      <td className="px-2.5 py-2 text-[10px] leading-snug text-slate-800">{docRemarks}</td>
                      <td className="px-2.5 py-2 text-[10px] leading-snug font-semibold text-slate-800">
                        {whyRisky} ({Math.round(row.risk_score * 100)}%)
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* 5. Compact Unassigned / Excluded Stock Drawer */}
      {plan && plan.unassigned_warehouse_goods.length > 0 && (
        <div className="bg-white rounded-2xl border border-slate-200 px-4 py-3">
          <button
            type="button"
            onClick={() => setShowUnassigned((s) => !s)}
            className="w-full flex items-center justify-between text-xs font-bold text-slate-700"
          >
            <span>
              Remaining / Excluded Warehouse Stock ({plan.unassigned_warehouse_goods.length} receipts • {plan.summary.total_unassigned_cbm} m³)
            </span>
            <span className="text-indigo-600">{showUnassigned ? 'Hide ▲' : 'Show ▼'}</span>
          </button>
          {showUnassigned && (
            <div className="mt-2 max-h-48 overflow-y-auto divide-y divide-slate-100 text-xs">
              {plan.unassigned_warehouse_goods.map((u, idx) => (
                <div key={`${u.receipt}-${idx}`} className="py-1.5 flex items-center justify-between gap-2">
                  <div>
                    <span className="font-mono font-bold text-slate-900">#{u.receipt}</span>{' '}
                    <span className="text-slate-500">({u.warehouse})</span> — {u.english || u.commodity}
                    {u.excluded_by_user && (
                      <span className="ml-1.5 px-1.5 py-0.5 rounded bg-rose-100 text-rose-800 text-[10px] font-black">EXCLUDED</span>
                    )}
                    <div className="text-[10px] text-slate-500">{u.reason}</div>
                  </div>
                  <div className="font-mono text-[11px] shrink-0">
                    {u.remaining_cbm} m³ • {Math.round(u.remaining_weight_kg)} kg • {u.remaining_cartons} CTN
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
