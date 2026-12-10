'use client';

import React, { useEffect, useMemo, useState } from 'react';
import ExcelJS from 'exceljs';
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
  customer_description?: string;
  document_remarks?: string;
  why_risky?: string;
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
  available_cbm?: number;
  loaded_cbm: number;
  available_weight_kg?: number;
  loaded_weight_kg: number;
  density_kg_per_cbm: number;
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
  mix_warehouses?: boolean;
  split_mode?: 'EXCEPTION_ONLY' | 'NO_SPLIT' | 'ALLOW_SPLIT';
  historical_profile: {
    containers_analyzed: number;
    learned_safe_cbm_pct: number;
    learned_risky_cbm_pct: number;
    learned_safe_to_risk_ratio: number;
    risk_cap_per_container_cbm: number;
    learned_avg_cbm?: number;
    learned_avg_weight_kg?: number;
    learned_split_rate_pct?: number;
    learned_top_markas?: string[];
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
  readOnly = false,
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
  // -1 = ALL PLANS COMBINED view, 0..N = individual container sheet view
  const [selectedContainerIdx, setSelectedContainerIdx] = useState(-1);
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
      if (typeof data.plan?.mix_warehouses === 'boolean') setMixWarehouses(data.plan.mix_warehouses);
      if (data.plan?.split_mode === 'NO_SPLIT' || data.plan?.split_mode === 'ALLOW_SPLIT' || data.plan?.split_mode === 'EXCEPTION_ONLY') {
        setSplitMode(data.plan.split_mode);
      }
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
      setSelectedContainerIdx(-1);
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

  const activeContainer =
    selectedContainerIdx >= 0 ? plan?.containers?.[selectedContainerIdx] || null : null;
  const visibleRows: Array<LoadingSequenceItem & { container_no: string }> = useMemo(() => {
    if (!plan) return [];
    if (activeContainer) {
      return activeContainer.loading_sequence.map((r) => ({ ...r, container_no: activeContainer.container_no }));
    }
    return plan.containers.flatMap((c) =>
      c.loading_sequence.map((r) => ({ ...r, container_no: c.container_no }))
    );
  }, [plan, activeContainer]);

  const handleDownloadFullLoadingExcel = async () => {
    if (!plan || !plan.containers.length) return;

    const wb = new ExcelJS.Workbook();
    wb.creator = 'Automated 40ft Container Loading Engine';
    wb.created = new Date();

    const HEADER_FILL = { type: 'pattern' as const, pattern: 'solid' as const, fgColor: { argb: 'FF17365D' } };
    const TOTAL_FILL = { type: 'pattern' as const, pattern: 'solid' as const, fgColor: { argb: 'FFE2E8F0' } };
    const RISK_FILL: Record<'SAFE' | 'MODERATE' | 'HIGH_RISK', { bg: string; text: string }> = {
      SAFE: { bg: 'FFDCFCE7', text: 'FF166534' },       // Green — Zone 1 Front Safe
      MODERATE: { bg: 'FFFEF3C7', text: 'FF92400E' },   // Amber — Zone 2 Middle Moderate
      HIGH_RISK: { bg: 'FFFFE4E6', text: 'FF9F1239' },  // Rose Red — Zone 3 Door Risky
    };

    const styleHeader = (ws: ExcelJS.Worksheet, widths: number[]) => {
      ws.views = [{ state: 'frozen', ySplit: 1 }];
      const hdr = ws.getRow(1);
      hdr.height = 24;
      hdr.eachCell((cell) => {
        cell.fill = HEADER_FILL;
        cell.font = { bold: true, color: { argb: 'FFFFFFFF' }, size: 10 };
        cell.alignment = { vertical: 'middle', horizontal: 'center', wrapText: true };
        cell.border = {
          top: { style: 'thin', color: { argb: 'FFCBD5E1' } },
          bottom: { style: 'medium', color: { argb: 'FF0F172A' } },
          left: { style: 'thin', color: { argb: 'FFCBD5E1' } },
          right: { style: 'thin', color: { argb: 'FFCBD5E1' } },
        };
      });
      widths.forEach((w, idx) => {
        ws.getColumn(idx + 1).width = w;
      });
      ws.autoFilter = {
        from: { row: 1, column: 1 },
        to: { row: 1, column: widths.length },
      };
    };

    const styleRiskRow = (row: ExcelJS.Row, tier: 'SAFE' | 'MODERATE' | 'HIGH_RISK') => {
      const palette = RISK_FILL[tier] || RISK_FILL.SAFE;
      row.eachCell((cell, colNumber) => {
        cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: palette.bg } };
        cell.font = {
          size: 10,
          bold: colNumber === 1 || colNumber === 2,
          color: { argb: colNumber === 1 ? palette.text : 'FF0F172A' },
        };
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
        cell.border = {
          top: { style: 'medium', color: { argb: 'FF475569' } },
          bottom: { style: 'medium', color: { argb: 'FF0F172A' } },
        };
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

    // 1. FIRST SHEET: ALL PLANS COMBINED (Color-Coded Safe -> Risky)
    const allWs = wb.addWorksheet('ALL_LOADING_PLANS');
    allWs.addRow(['Container Plan', 'Warehouse', ...CORE_HEADERS]);
    let grandLoadCtn = 0;
    let grandLoadCbm = 0;
    let grandLoadWt = 0;

    for (const c of plan.containers) {
      for (const r of c.loading_sequence) {
        const xlRow = allWs.addRow([c.container_no, c.warehouse || r.warehouse, ...formatRowCells(r)]);
        styleRiskRow(xlRow, r.risk_tier);
      }
      const subRow = allWs.addRow([
        `${c.container_no} TOTAL`,
        c.warehouse || '',
        `Safe ${c.safe_cbm_pct}% | Mid ${c.moderate_cbm_pct}% | Risky ${c.high_risk_cbm_pct}%`,
        '',
        '',
        '',
        '',
        `${c.item_count} lots`,
        '',
        '',
        c.total_cartons,
        '',
        c.total_cbm,
        '',
        c.total_weight_kg,
        `Target ${c.target_cbm} CBM (${c.cbm_utilization_pct}%) | Max 28,000 kg`,
        `Risk Ratio: ${c.risk_ratio_pct}%`,
      ]);
      styleTotalRow(subRow);
      grandLoadCtn += c.total_cartons;
      grandLoadCbm += c.total_cbm;
      grandLoadWt += c.total_weight_kg;
    }

    const grandRow = allWs.addRow([
      'GRAND TOTAL',
      `${plan.containers.length} Containers`,
      '',
      '',
      '',
      '',
      '',
      '',
      '',
      '',
      grandLoadCtn,
      '',
      Math.round(grandLoadCbm * 1000) / 1000,
      '',
      Math.round(grandLoadWt * 100) / 100,
      plan.mix_warehouses ? 'Mode: Mixed Warehouses' : 'Mode: Strictly Warehouse-Wise',
      '',
    ]);
    styleTotalRow(grandRow);
    styleHeader(allWs, [18, 12, ...CORE_WIDTHS]);

    // 2. SHEET-WISE PLANS: One dedicated color-coded tab per container
    const usedSheetNames = new Set<string>(['ALL_LOADING_PLANS']);
    for (const c of plan.containers) {
      let tabName = c.container_no.replace(/[\\/?*[\]:]/g, '_').slice(0, 31) || `Plan_${c.container_index}`;
      while (usedSheetNames.has(tabName)) {
        tabName = `${tabName.slice(0, 28)}_${c.container_index}`;
      }
      usedSheetNames.add(tabName);

      const ws = wb.addWorksheet(tabName);
      ws.addRow(CORE_HEADERS);
      for (const r of c.loading_sequence) {
        const xlRow = ws.addRow(formatRowCells(r));
        styleRiskRow(xlRow, r.risk_tier);
      }
      const totRow = ws.addRow([
        `TOTAL (${c.container_no})`,
        '',
        '',
        '',
        '',
        `${c.item_count} lots`,
        `Safe ${c.safe_cbm_pct}% | Mid ${c.moderate_cbm_pct}% | Risky ${c.high_risk_cbm_pct}%`,
        '',
        c.total_cartons,
        '',
        c.total_cbm,
        '',
        c.total_weight_kg,
        `Target ${c.target_cbm} CBM (${c.cbm_utilization_pct}%) | Weight ${Math.round(c.total_weight_kg).toLocaleString()} / 28,000 kg`,
        `High-Risk Share: ${c.risk_ratio_pct}%`,
      ]);
      styleTotalRow(totRow);
      styleHeader(ws, CORE_WIDTHS);
    }

    // 3. UNASSIGNED / EXCLUDED WAREHOUSE STOCK SHEET (Color-Coded)
    if (plan.unassigned_warehouse_goods.length > 0) {
      const uWs = wb.addWorksheet('Unassigned_WH_Stock');
      uWs.addRow([
        'Status',
        'Warehouse',
        'Receipt No.',
        'Receipt Date',
        'Main Marka',
        'Sub Marka',
        'Item Name',
        'Total CTN',
        'Total CBM',
        'Total Weight (KG)',
        'Remarks for Document',
        'Why Risky / Hold Reason',
      ]);
      for (const u of plan.unassigned_warehouse_goods as any[]) {
        const uRow = uWs.addRow([
          u.excluded_by_user ? 'EXCLUDED BY USER' : 'QUEUED NEXT CONTAINER',
          u.warehouse || '',
          u.receipt || '',
          u.date || '',
          u.main_marka || '',
          u.sub_marka || '',
          [u.english || u.commodity, u.chinese ? `(${u.chinese})` : ''].filter(Boolean).join(' '),
          u.remaining_cartons,
          u.remaining_cbm,
          u.remaining_weight_kg,
          `CN: ${u.china_customs_remarks || 'GACC Standard'} | IN: ${u.india_customs_remarks || 'CBIC Standard'}`,
          `${u.reason || ''} (${Math.round(Number(u.risk_score || 0) * 100)}%)`,
        ]);
        styleRiskRow(uRow, (u.risk_tier as 'SAFE' | 'MODERATE' | 'HIGH_RISK') || 'SAFE');
      }
      styleHeader(uWs, [22, 12, 15, 13, 16, 14, 28, 11, 11, 15, 42, 34]);
    }

    const buffer = await wb.xlsx.writeBuffer();
    const blob = new Blob([buffer], {
      type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `Auto_40FT_Loading_Plan_68CBM_${new Date().toISOString().slice(0, 10)}.xlsx`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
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
          <p className="text-xs text-slate-600 mt-0.5">
            Auto-updated on every China warehouse change •{' '}
            {plan?.computed_at && (
              <span>
                Updated <strong>{new Date(plan.computed_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</strong>
              </span>
            )}
            {plan?.historical_profile && (
              <span>
                {' '}
                • Learned from <strong>{plan.historical_profile.containers_analyzed}</strong> past loading plans (Risk Cap{' '}
                <strong>{plan.historical_profile.learned_risky_cbm_pct}%</strong>
                {plan.historical_profile.learned_split_rate_pct !== undefined && (
                  <> • Past Split Rate <strong>{plan.historical_profile.learned_split_rate_pct}%</strong></>
                )}
                )
              </span>
            )}
          </p>
        </div>

        <div className="flex items-center gap-2 shrink-0 flex-wrap">
          {onOpenAnalyticsTab && (
            <button
              type="button"
              onClick={onOpenAnalyticsTab}
              className="px-3 py-2 rounded-xl border border-slate-300 bg-white hover:bg-slate-100 text-slate-700 text-xs font-bold transition"
            >
              Analytics →
            </button>
          )}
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

        {/* Warehouse Filter & Mix Mode Override */}
        <div className="space-y-2">
          <label className="text-[11px] font-black text-slate-700 uppercase tracking-wider flex items-center justify-between gap-1">
            <span className="flex items-center gap-1">
              <Warehouse className="w-3.5 h-3.5 text-indigo-600" />
              Warehouse Mode (Default: Warehouse-Wise)
            </span>
          </label>
          <div className="flex flex-wrap gap-1.5">
            {availableWarehouses.length === 0 ? (
              <span className="text-xs text-slate-400">All active China warehouses (separate per WH)</span>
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
          <label className="flex items-center gap-2 pt-0.5 cursor-pointer select-none">
            <input
              type="checkbox"
              checked={mixWarehouses}
              onChange={(e) => setMixWarehouses(e.target.checked)}
              className="rounded border-slate-300 text-indigo-600 focus:ring-indigo-500"
            />
            <span className="text-[11px] font-bold text-slate-700">
              Mix Warehouses Manually{' '}
              <span className="font-normal text-slate-500">
                ({mixWarehouses ? 'ON — combining selected warehouses' : 'OFF — Warehouse-Wise Only'})
              </span>
            </span>
          </label>
          <div className="pt-1 space-y-1">
            <div className="text-[10px] font-black uppercase text-slate-600">Goods Split Preference</div>
            <div className="grid grid-cols-3 gap-1">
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
                  className={`px-2 py-1 rounded-lg text-[10px] font-bold border transition ${
                    splitMode === mode
                      ? 'bg-slate-900 text-white border-slate-900'
                      : 'bg-slate-50 text-slate-700 border-slate-300 hover:bg-slate-100'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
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

      {/* Container Symmetry Cards + All Plans Switcher */}
      {plan && plan.containers.length > 0 && (
        <div className="space-y-3">
          <div className="flex items-center flex-wrap gap-2">
            <button
              type="button"
              onClick={() => setSelectedContainerIdx(-1)}
              className={`px-3 py-1.5 rounded-xl text-xs font-black border transition ${
                selectedContainerIdx === -1
                  ? 'bg-slate-900 text-white border-slate-900 shadow-xs'
                  : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-100'
              }`}
            >
              Sheet 1: All Plans ({plan.containers.length})
            </button>
            {plan.containers.map((c, idx) => (
              <button
                key={`tab-${c.container_no}`}
                type="button"
                onClick={() => setSelectedContainerIdx(idx)}
                className={`px-3 py-1.5 rounded-xl text-xs font-bold font-mono border transition ${
                  selectedContainerIdx === idx
                    ? 'bg-indigo-600 text-white border-indigo-600 shadow-xs'
                    : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-100'
                }`}
              >
                {c.container_no} ({c.total_cbm}m³)
              </button>
            ))}
          </div>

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
                  {onSendPlanToClearance && (
                    <div className="pt-1">
                      <span
                        role="button"
                        tabIndex={0}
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
                              hsnCode: row.hsn_code,
                              plannedQty: row.loaded_cartons,
                              plannedWeightKg: row.loaded_weight_kg,
                              plannedCbm: row.loaded_cbm,
                            })),
                          });
                        }}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' || e.key === ' ') {
                            e.preventDefault();
                            e.stopPropagation();
                          }
                        }}
                        className="inline-flex w-full justify-center items-center px-2.5 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-[11px] font-black transition"
                      >
                        Send {c.container_no} to PL/CI →
                      </span>
                    </div>
                  )}
                </button>
              );
            })}
          </div>

          {/* Active Container OR All-Plans Physical Loading Sequence Table (Color-Coded Safe -> Risky) */}
          {visibleRows.length > 0 && (
            <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
              <div className="px-4 py-2.5 bg-slate-900 text-white flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2 text-xs font-black">
                  <ShieldCheck className="w-4 h-4 text-emerald-400" />
                  <span>
                    {activeContainer
                      ? `${activeContainer.container_no} Sheet-Wise Plan (Safe Front → Risky Door)`
                      : `All Plans Combined (${plan.containers.length} Containers • Color-Coded Safe → Risky)`}
                  </span>
                </div>
                <div className="flex items-center gap-3 text-[11px] font-mono text-slate-300">
                  <span className="flex items-center gap-1">
                    <Scale className="w-3.5 h-3.5 text-sky-400" />
                    {activeContainer
                      ? `${Math.round(activeContainer.total_weight_kg).toLocaleString()} / 28,000 kg`
                      : `${Math.round(plan.summary.total_assigned_weight_kg).toLocaleString()} kg total`}
                  </span>
                  <span>
                    <CheckCircle2 className="w-3.5 h-3.5 inline text-emerald-400 mr-1" />
                    {activeContainer
                      ? `${activeContainer.total_cbm} / ${activeContainer.target_cbm} CBM`
                      : `${plan.summary.total_assigned_cbm} CBM total`}
                  </span>
                </div>
              </div>
              <div className="overflow-x-auto max-h-[480px]">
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
                      <th className="px-2.5 py-2.5 min-w-[240px]">Remarks for Document</th>
                      <th className="px-2.5 py-2.5 min-w-[200px]">Why Risky This Product</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {visibleRows.map((row, rIdx) => {
                      const whRemark = [row.warehouse_remarks, row.warehouse_notes, row.sales_remarks]
                        .filter(Boolean)
                        .join(' • ');
                      const docRemarks =
                        row.document_remarks ||
                        `CN: ${row.china_customs_remarks || 'China GACC Standard'} | IN: ${row.india_customs_remarks || 'India CBIC Standard'}`;
                      const whyRisky =
                        row.why_risky ||
                        (row.risk_tier === 'SAFE'
                          ? 'Safe — Standard General Cargo'
                          : (row.risk_reasons || []).join(' • ') || `${row.risk_tier} (${Math.round(row.risk_score * 100)}%)`);
                      return (
                        <tr
                          key={`${row.container_no}-${row.receipt}-${row.sequence_no}-${rIdx}`}
                          className={`align-top border-l-4 transition ${
                            row.risk_tier === 'HIGH_RISK'
                              ? 'bg-rose-50/70 hover:bg-rose-100/70 border-l-rose-500'
                              : row.risk_tier === 'MODERATE'
                                ? 'bg-amber-50/60 hover:bg-amber-100/60 border-l-amber-400'
                                : 'bg-emerald-50/50 hover:bg-emerald-100/60 border-l-emerald-500'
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
                              {row.zone === 'FRONT_SAFE'
                                ? 'Z1 FRONT SAFE'
                                : row.zone === 'MID_MODERATE'
                                  ? 'Z2 MIDDLE'
                                  : 'Z3 DOOR RISKY'}
                            </span>
                            {whRemark && <div className="text-[10px] text-slate-600 mt-0.5 max-w-[150px] whitespace-normal">{whRemark}</div>}
                          </td>
                          <td className="px-2.5 py-2 font-mono font-bold text-slate-900 whitespace-nowrap">
                            {row.receipt}
                            {row.mandatory_included && (
                              <span className="ml-1 px-1 py-0.5 rounded bg-indigo-100 text-indigo-800 text-[9px] font-black">
                                INC
                              </span>
                            )}
                            {row.is_partial_split && (
                              <span
                                className="ml-1 px-1 py-0.5 rounded bg-sky-100 text-sky-800 text-[9px] font-black"
                                title={row.split_reason || 'Exception Split'}
                              >
                                EXP SPLIT
                              </span>
                            )}
                          </td>
                          <td className="px-2.5 py-2 font-mono text-slate-600 whitespace-nowrap">
                            {row.date || row.china_raw_date || '—'}
                          </td>
                          <td className="px-2.5 py-2 font-mono font-bold text-indigo-800 whitespace-nowrap">
                            {row.main_marka || '—'}
                          </td>
                          <td className="px-2.5 py-2 font-mono text-slate-700 whitespace-nowrap">
                            {row.sub_marka || '—'}
                          </td>
                          <td className="px-2.5 py-2">
                            <div className="font-semibold text-slate-900">{row.english || row.commodity}</div>
                            {row.chinese && <div className="text-[10px] text-slate-500">{row.chinese}</div>}
                          </td>
                          <td className="px-2.5 py-2 text-slate-800">
                            {row.customer_description || row.english || row.commodity}
                          </td>
                          <td className="px-2.5 py-2 text-right font-mono text-slate-600 whitespace-nowrap">
                            {row.available_cartons}
                          </td>
                          <td className="px-2.5 py-2 text-right font-mono font-bold text-slate-900 whitespace-nowrap">
                            {row.loaded_cartons}
                          </td>
                          <td className="px-2.5 py-2 text-right font-mono text-slate-600 whitespace-nowrap">
                            {row.available_cbm ?? row.loaded_cbm}
                          </td>
                          <td className="px-2.5 py-2 text-right font-mono font-bold text-indigo-700 whitespace-nowrap">
                            {row.loaded_cbm}
                          </td>
                          <td className="px-2.5 py-2 text-right font-mono text-slate-600 whitespace-nowrap">
                            {Math.round(row.available_weight_kg ?? row.loaded_weight_kg).toLocaleString()}
                          </td>
                          <td className="px-2.5 py-2 text-right font-mono font-bold text-slate-900 whitespace-nowrap">
                            {Math.round(row.loaded_weight_kg).toLocaleString()}
                          </td>
                          <td className="px-2.5 py-2 text-[10px] leading-snug text-slate-800">{docRemarks}</td>
                          <td className="px-2.5 py-2 text-[10px] leading-snug">
                            <span
                              className={`inline-block rounded-lg px-2 py-1 border font-semibold ${
                                row.risk_tier === 'HIGH_RISK'
                                  ? 'bg-rose-50 border-rose-300 text-rose-900'
                                  : row.risk_tier === 'MODERATE'
                                    ? 'bg-amber-50 border-amber-300 text-amber-900'
                                    : 'bg-emerald-50 border-emerald-200 text-emerald-900'
                              }`}
                            >
                              {whyRisky} ({Math.round(row.risk_score * 100)}%)
                            </span>
                          </td>
                        </tr>
                      );
                    })}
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
