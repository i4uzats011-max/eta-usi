'use client';

import React, { useEffect, useMemo, useState } from 'react';
import ExcelJS from 'exceljs';
import MlParameterRulerScales, { MlRulerParameters } from '@/components/MlParameterRulerScales';
import {
  AlertTriangle,
  Boxes,
  CheckCircle2,
  Download,
  Filter,
  PackageCheck,
  Plus,
  RefreshCw,
  RotateCcw,
  Scale,
  Search,
  ShieldCheck,
  Sparkles,
  Truck,
  Warehouse,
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
  why_loading?: string;
  document_remarks?: string;
  other_remarks?: string;
  why_risky?: string;
  risk_score: number;
  risk_tier: 'SAFE' | 'MODERATE' | 'HIGH_RISK';
  risk_reasons: string[];
  bis_required: boolean;
  received_cartons?: number;
  received_cbm?: number;
  received_weight_kg?: number;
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
  weight_utilization_pct?: number;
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
  trigger_source?: string;
  include_receipts: string[];
  exclude_receipts: string[];
  warehouse_filter: string[];
  mix_warehouses?: boolean;
  split_mode?: 'EXCEPTION_ONLY' | 'NO_SPLIT' | 'ALLOW_SPLIT';
  historical_profile: {
    containers_analyzed: number;
    learned_risky_cbm_pct: number;
    learned_split_rate_pct?: number;
    learned_avg_cbm?: number;
    learned_avg_weight_kg?: number;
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

const CORE_HEADERS = [
  'Receipt No.',
  'Receipt Date',
  'Main Marka',
  'Sub Marka',
  'Item',
  'Item Description',
  'Loading CTN',
  'Loading CBM',
  'Loading Weight (KG)',
  'WH Received CTN',
  'WH Received CBM',
  'WH Received Weight (KG)',
  'Remarks — Why Loading',
  'Remarks for Document (BIS / Other Docs)',
  'Other Remarks',
];
const CORE_WIDTHS = [15, 13, 15, 13, 26, 28, 12, 12, 16, 14, 14, 18, 32, 42, 30];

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
  const [containerCountInput, setContainerCountInput] = useState<number>(0); // 0 = ML Auto-Estimate optimal 68 CBM containers
  const [showRulers, setShowRulers] = useState<boolean>(false); // Simple default — open ML Rulers anytime with 1 click
  const [rulerParams, setRulerParams] = useState<MlRulerParameters>({
    spaceWeightRatioPct: 40,
    fifoSpeedPriorityPct: 70,
    riskCapPct: 20,
    fastCustomerPct: 35,
    spaceUtilizationPct: 100,
    weightUtilizationPct: 100,
    targetDensityKgPerCbm: 253,
  });
  const [includeSearch, setIncludeSearch] = useState('');
  const [excludeSearch, setExcludeSearch] = useState('');
  const [tableSearch, setTableSearch] = useState('');
  const [zoneFilter, setZoneFilter] = useState<'ALL' | 'SAFE' | 'MODERATE' | 'HIGH_RISK'>('ALL');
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

  const handleMakeLoadingPlan = async (overrideRulers?: MlRulerParameters) => {
    const activeRulers = overrideRulers || rulerParams;
    setGenerating(true);
    setErrorMsg(null);
    try {
      const effTargetCbm = Math.max(40, Math.min(72, Math.round((activeRulers.spaceUtilizationPct / 100) * 68.0 * 10) / 10));
      const effMaxWeightKg = Math.max(10000, Math.min(28000, Math.round((activeRulers.weightUtilizationPct / 100) * 28000)));
      const res = await fetch('/api/loading-plan/generate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          include_receipts: includeReceipts,
          exclude_receipts: excludeReceipts,
          warehouse_filter: warehouseFilter,
          mix_warehouses: mixWarehouses,
          split_mode: splitMode,
          max_containers: containerCountInput,
          target_cbm: effTargetCbm,
          max_weight_kg: effMaxWeightKg,
          risk_cap_pct: activeRulers.riskCapPct,
          fifo_priority_pct: activeRulers.fifoSpeedPriorityPct,
          fast_customer_pct: activeRulers.fastCustomerPct,
          space_weight_ratio_pct: activeRulers.spaceWeightRatioPct,
          target_density_kg_per_cbm: activeRulers.targetDensityKgPerCbm,
          persist_draft: true,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error || 'Failed to generate loading plan');
      setPlan(data.plan || null);
      setAvailableReceipts(Array.isArray(data.available_receipts) ? data.available_receipts : availableReceipts);
      setAvailableWarehouses(Array.isArray(data.available_warehouses) ? data.available_warehouses : availableWarehouses);
      setSelectedIdx(-1);
      setZoneFilter('ALL');
    } catch (err: any) {
      setErrorMsg(err?.message || 'Failed to generate loading plan');
    } finally {
      setGenerating(false);
    }
  };

  const resetFilters = () => {
    setWarehouseFilter([]);
    setMixWarehouses(false);
    setSplitMode('EXCEPTION_ONLY');
    setContainerCountInput(0);
    setIncludeReceipts([]);
    setExcludeReceipts([]);
    setIncludeSearch('');
    setExcludeSearch('');
    setTableSearch('');
    setZoneFilter('ALL');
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

  const whCounts = useMemo(() => {
    const m = new Map<string, { count: number; cbm: number }>();
    for (const r of availableReceipts) {
      const prev = m.get(r.warehouse) || { count: 0, cbm: 0 };
      prev.count += 1;
      prev.cbm += r.cbm || 0;
      m.set(r.warehouse, prev);
    }
    return m;
  }, [availableReceipts]);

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

  const baseRows = useMemo(() => {
    if (!plan) return [];
    if (activeContainer) {
      return activeContainer.loading_sequence.map((r) => ({ ...r, container_no: activeContainer.container_no }));
    }
    return plan.containers.flatMap((c) =>
      c.loading_sequence.map((r) => ({ ...r, container_no: c.container_no }))
    );
  }, [plan, activeContainer]);

  const zoneCounts = useMemo(
    () => ({
      ALL: baseRows.length,
      SAFE: baseRows.filter((r) => r.risk_tier === 'SAFE').length,
      MODERATE: baseRows.filter((r) => r.risk_tier === 'MODERATE').length,
      HIGH_RISK: baseRows.filter((r) => r.risk_tier === 'HIGH_RISK').length,
    }),
    [baseRows]
  );

  const visibleRows = useMemo(() => {
    const q = tableSearch.trim().toUpperCase();
    return baseRows.filter((r) => {
      if (zoneFilter !== 'ALL' && r.risk_tier !== zoneFilter) return false;
      if (!q) return true;
      return (
        r.receipt.toUpperCase().includes(q) ||
        (r.main_marka || '').toUpperCase().includes(q) ||
        (r.sub_marka || '').toUpperCase().includes(q) ||
        (r.english || r.commodity || '').toUpperCase().includes(q) ||
        (r.chinese || '').toUpperCase().includes(q) ||
        (r.container_no || '').toUpperCase().includes(q)
      );
    });
  }, [baseRows, zoneFilter, tableSearch]);

  const visibleTotals = useMemo(
    () =>
      visibleRows.reduce(
        (acc, r) => {
          acc.recvCtn += r.received_cartons ?? r.available_cartons ?? 0;
          acc.loadCtn += r.loaded_cartons || 0;
          acc.recvCbm += r.received_cbm ?? r.available_cbm ?? r.loaded_cbm;
          acc.loadCbm += r.loaded_cbm || 0;
          acc.recvWt += r.received_weight_kg ?? r.available_weight_kg ?? r.loaded_weight_kg;
          acc.loadWt += r.loaded_weight_kg || 0;
          return acc;
        },
        { recvCtn: 0, loadCtn: 0, recvCbm: 0, loadCbm: 0, recvWt: 0, loadWt: 0 }
      ),
    [visibleRows]
  );

  const exportExcel = async (onlyContainer?: OptimizedContainer) => {
    if (!plan || !plan.containers.length) return;
    const targetContainers = onlyContainer ? [onlyContainer] : plan.containers;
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
        cell.border = {
          top: { style: 'medium', color: { argb: 'FF475569' } },
          bottom: { style: 'medium', color: { argb: 'FF0F172A' } },
        };
      });
    };

    const formatRowCells = (r: LoadingSequenceItem) => {
      const whyLoading =
        r.why_loading ||
        [
          r.zone === 'FRONT_SAFE' ? 'Zone 1 Front (Safe)' : r.zone === 'MID_MODERATE' ? 'Zone 2 Middle' : 'Zone 3 Door (Risky)',
          r.mandatory_included ? 'Included by User' : 'Balance WH Stock — 68 CBM Optimal',
          r.is_partial_split ? (r.split_reason || 'Exception Split') : 'Whole Lot',
        ].join(' • ');
      const docRemark =
        r.document_remarks ||
        `${r.bis_required ? 'BIS Mandatory | ' : ''}CN: ${r.china_customs_remarks || 'GACC Standard'} | IN: ${r.india_customs_remarks || 'CBIC Standard'}`;
      const otherRemark =
        r.other_remarks ||
        [r.warehouse_remarks, r.warehouse_notes, r.sales_remarks, r.why_risky].filter(Boolean).join(' • ') ||
        '—';
      return [
        r.receipt,
        r.date || r.china_raw_date || '',
        r.main_marka || '',
        r.sub_marka || '',
        [r.english || r.commodity, r.chinese ? `(${r.chinese})` : ''].filter(Boolean).join(' '),
        r.customer_description || r.english || r.commodity,
        r.loaded_cartons,
        r.loaded_cbm,
        r.loaded_weight_kg,
        r.received_cartons ?? r.available_cartons,
        r.received_cbm ?? r.available_cbm ?? r.loaded_cbm,
        r.received_weight_kg ?? r.available_weight_kg ?? r.loaded_weight_kg,
        whyLoading,
        docRemark,
        otherRemark,
      ];
    };

    // Sheet 1: ALL_LOADING_PLANS (only when exporting all containers)
    const usedNames = new Set<string>();
    if (!onlyContainer) {
      usedNames.add('ALL_LOADING_PLANS');
      const allWs = wb.addWorksheet('ALL_LOADING_PLANS');
      allWs.addRow(['Container Plan', 'Warehouse', ...CORE_HEADERS]);
      let gCtn = 0;
      let gCbm = 0;
      let gWt = 0;
      for (const c of targetContainers) {
        for (const r of c.loading_sequence) {
          styleRiskRow(allWs.addRow([c.container_no, c.warehouse || r.warehouse, ...formatRowCells(r)]), r.risk_tier);
        }
        styleTotalRow(
          allWs.addRow([
            `${c.container_no} TOTAL`,
            c.warehouse || '',
            '',
            '',
            '',
            '',
            `${c.item_count} lots`,
            `Safe ${c.safe_cbm_pct}% | Mid ${c.moderate_cbm_pct}% | Risky ${c.high_risk_cbm_pct}%`,
            c.total_cartons,
            c.total_cbm,
            c.total_weight_kg,
            '',
            '',
            '',
            `Target 68 CBM (${c.cbm_utilization_pct}%) | Max 28,000 kg`,
            `Risk Ratio: ${c.risk_ratio_pct}%`,
            '',
          ])
        );
        gCtn += c.total_cartons;
        gCbm += c.total_cbm;
        gWt += c.total_weight_kg;
      }
      styleTotalRow(
        allWs.addRow([
          'GRAND TOTAL',
          `${targetContainers.length} Containers`,
          '',
          '',
          '',
          '',
          '',
          '',
          gCtn,
          Math.round(gCbm * 1000) / 1000,
          Math.round(gWt * 100) / 100,
          '',
          '',
          '',
          plan.mix_warehouses ? 'Mixed Warehouses' : 'Warehouse-Wise Only',
          '',
          '',
        ])
      );
      styleHeader(allWs, [18, 12, ...CORE_WIDTHS]);
    }

    // Sheet-Wise Container Plans
    for (const c of targetContainers) {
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
          `TOTAL (${c.container_no})`,
          '',
          '',
          '',
          `${c.item_count} lots`,
          `Safe ${c.safe_cbm_pct}% | Mid ${c.moderate_cbm_pct}% | Risky ${c.high_risk_cbm_pct}%`,
          c.total_cartons,
          c.total_cbm,
          c.total_weight_kg,
          '',
          '',
          '',
          `Target 68 CBM (${c.cbm_utilization_pct}%) | Max 28,000 kg`,
          `Risk ${c.risk_ratio_pct}%`,
          '',
        ])
      );
      styleHeader(ws, CORE_WIDTHS);
    }

    // Unassigned / Excluded Sheet (full workbook export)
    if (!onlyContainer && plan.unassigned_warehouse_goods.length > 0) {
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
    a.download = onlyContainer
      ? `${onlyContainer.container_no}_Loading_Plan_${new Date().toISOString().slice(0, 10)}.xlsx`
      : `All_Loading_Plans_68CBM_${new Date().toISOString().slice(0, 10)}.xlsx`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  const hasCustomFilters =
    warehouseFilter.length > 0 ||
    mixWarehouses ||
    splitMode !== 'EXCEPTION_ONLY' ||
    includeReceipts.length > 0 ||
    excludeReceipts.length > 0;

  return (
    <div className="space-y-4">
      {/* 1. Executive Header + Live KPI Strip */}
      <div className="rounded-2xl bg-gradient-to-br from-slate-900 via-indigo-950 to-slate-900 text-white p-5 shadow-md space-y-4">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
          <div>
            <div className="flex items-center gap-2 flex-wrap">
              <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-emerald-500/20 border border-emerald-400/40 text-emerald-300 text-[10px] font-black tracking-wide">
                <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse" />
                LIVE AUTO-SYNCED
              </span>
              <span className="text-[11px] text-indigo-200 font-medium">
                {plan?.mix_warehouses ? 'Mixed Warehouses' : 'Warehouse-Wise Only'} • 68 CBM Mandatory • ≤ 28T Balanced
              </span>
            </div>
            <h2 className="text-xl font-black tracking-tight mt-1 flex items-center gap-2">
              <Truck className="w-5 h-5 text-indigo-400" />
              40ft Container Loading Plan
            </h2>
          </div>

          <div className="flex items-center gap-2 flex-wrap">
            <button
              type="button"
              onClick={() => setShowRulers((v) => !v)}
              className="px-3 py-2 rounded-xl bg-white/10 hover:bg-white/15 border border-white/15 text-white text-xs font-bold transition"
            >
              {showRulers ? 'Hide ML Rulers' : 'Show ML Rulers'}
            </button>
            {onOpenAnalyticsTab && (
              <button
                type="button"
                onClick={onOpenAnalyticsTab}
                className="px-3 py-2 rounded-xl bg-white/10 hover:bg-white/15 border border-white/15 text-white text-xs font-bold transition"
              >
                Analytics
              </button>
            )}
            <button
              type="button"
              disabled={loading || generating}
              onClick={() => loadLiveDraft(true)}
              className="p-2 rounded-xl bg-white/10 hover:bg-white/15 border border-white/15 text-white transition"
              title="Sync live China warehouse stock"
            >
              <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
            </button>
            {plan && plan.containers.length > 0 && (
              <button
                type="button"
                onClick={() => exportExcel()}
                className="px-4 py-2 rounded-xl bg-emerald-500 hover:bg-emerald-600 text-white text-xs font-black flex items-center gap-1.5 shadow-sm transition"
              >
                <Download className="w-3.5 h-3.5" />
                <span>Download All (.xlsx)</span>
              </button>
            )}
            <button
              type="button"
              disabled={generating || loading}
              onClick={() => handleMakeLoadingPlan()}
              className="px-4 py-2 rounded-xl bg-indigo-500 hover:bg-indigo-400 disabled:opacity-50 text-white text-xs font-black flex items-center gap-1.5 shadow-md transition"
            >
              <Sparkles className="w-3.5 h-3.5" />
              <span>{generating ? 'Optimizing...' : 'Make Loading Plan'}</span>
            </button>
          </div>
        </div>

        {/* 4 Clean KPI Tiles */}
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-2.5">
          <div className="rounded-xl bg-white/5 border border-white/10 px-3.5 py-2.5">
            <div className="text-[10px] font-bold text-indigo-200 uppercase">Planned Containers</div>
            <div className="text-lg font-black font-mono mt-0.5">
              {plan?.summary.total_containers ?? 0}{' '}
              <span className="text-xs font-normal text-slate-300">× 40ft</span>
            </div>
          </div>
          <div className="rounded-xl bg-white/5 border border-white/10 px-3.5 py-2.5">
            <div className="text-[10px] font-bold text-indigo-200 uppercase">Volume Utilization</div>
            <div className="text-lg font-black font-mono mt-0.5 text-emerald-300">
              {plan?.summary.total_assigned_cbm ?? 0} m³{' '}
              <span className="text-xs font-normal text-slate-300">
                ({plan?.summary.avg_cbm_utilization_pct ?? 0}%)
              </span>
            </div>
          </div>
          <div className="rounded-xl bg-white/5 border border-white/10 px-3.5 py-2.5">
            <div className="text-[10px] font-bold text-indigo-200 uppercase">Total Payload Weight</div>
            <div className="text-lg font-black font-mono mt-0.5">
              {Math.round(plan?.summary.total_assigned_weight_kg ?? 0).toLocaleString()}{' '}
              <span className="text-xs font-normal text-slate-300">kg</span>
            </div>
          </div>
          <div className="rounded-xl bg-white/5 border border-white/10 px-3.5 py-2.5">
            <div className="text-[10px] font-bold text-indigo-200 uppercase">ML Learned From</div>
            <div className="text-lg font-black font-mono mt-0.5 text-sky-300">
              {plan?.historical_profile.containers_analyzed ?? 0}{' '}
              <span className="text-xs font-normal text-slate-300">
                plans • {plan?.historical_profile.learned_risky_cbm_pct ?? 24}% cap
              </span>
            </div>
          </div>
        </div>
      </div>

      {/* 2. Clean 1-Card Preferences & Receipt Override Bar */}
      <div className="bg-white rounded-2xl border border-slate-200 p-4 space-y-3.5 shadow-2xs">
        <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-slate-100">
          {/* Warehouse Selection */}
          <div className="flex items-center flex-wrap gap-1.5">
            <span className="text-[11px] font-black text-slate-500 uppercase mr-1 flex items-center gap-1">
              <Warehouse className="w-3.5 h-3.5 text-indigo-600" />
              Warehouse:
            </span>
            <button
              type="button"
              onClick={() => setWarehouseFilter([])}
              className={`px-3 py-1 rounded-lg text-xs font-bold border transition ${
                warehouseFilter.length === 0
                  ? 'bg-slate-900 text-white border-slate-900'
                  : 'bg-slate-50 text-slate-700 border-slate-200 hover:bg-slate-100'
              }`}
            >
              All ({availableReceipts.length})
            </button>
            {availableWarehouses.map((wh) => {
              const info = whCounts.get(wh);
              const active = warehouseFilter.includes(wh);
              return (
                <button
                  key={wh}
                  type="button"
                  onClick={() => toggleWarehouse(wh)}
                  className={`px-3 py-1 rounded-lg text-xs font-bold border transition ${
                    active
                      ? 'bg-indigo-600 text-white border-indigo-600'
                      : 'bg-slate-50 text-slate-700 border-slate-200 hover:bg-slate-100'
                  }`}
                >
                  {wh}
                  {info ? ` (${Math.round(info.cbm)}m³)` : ''}
                </button>
              );
            })}
            <label className="ml-2 inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-slate-50 border border-slate-200 text-xs font-semibold text-slate-700 cursor-pointer">
              <input
                type="checkbox"
                checked={mixWarehouses}
                onChange={(e) => setMixWarehouses(e.target.checked)}
                className="rounded border-slate-300 text-indigo-600"
              />
              <span>Mix Warehouses</span>
            </label>
          </div>

          {/* Split Mode + Container Count (0 = ML Auto) + Reset */}
          <div className="flex items-center flex-wrap gap-2">
            <div className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-xl bg-slate-950 text-white border border-slate-800 text-[11px]">
              <span className="font-bold text-slate-300">Containers:</span>
              <input
                type="number"
                min={0}
                max={20}
                value={containerCountInput}
                onChange={(e) => {
                  const n = parseInt(e.target.value, 10);
                  setContainerCountInput(Number.isNaN(n) ? 0 : Math.max(0, Math.min(20, n)));
                }}
                className="w-10 px-1 py-0.5 rounded bg-slate-800 border border-slate-700 text-center font-mono font-black text-white focus:outline-none focus:border-emerald-400"
                title="0 = ML Auto-Estimated optimal 68 CBM containers"
              />
              <span className="text-[10px] font-bold text-emerald-400">
                {containerCountInput === 0 ? 'ML Auto' : `Max ${containerCountInput}`}
              </span>
            </div>
            <div className="inline-flex rounded-xl bg-slate-100 p-0.5 border border-slate-200">
              {(
                [
                  ['EXCEPTION_ONLY', 'Exception Split'],
                  ['NO_SPLIT', 'No Split'],
                  ['ALLOW_SPLIT', 'Allow Split'],
                ] as const
              ).map(([mode, label]) => (
                <button
                  key={mode}
                  type="button"
                  onClick={() => setSplitMode(mode)}
                  className={`px-2.5 py-1 rounded-lg text-[11px] font-bold transition ${
                    splitMode === mode ? 'bg-white text-slate-900 shadow-2xs' : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
            {hasCustomFilters && (
              <button
                type="button"
                onClick={resetFilters}
                className="px-2.5 py-1.5 rounded-lg text-[11px] font-bold text-slate-600 hover:bg-slate-100 flex items-center gap-1"
              >
                <RotateCcw className="w-3 h-3" />
                Reset
              </button>
            )}
          </div>
        </div>

        {/* Include / Exclude Receipts */}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          {/* Include */}
          <div className="space-y-1.5">
            <div className="flex gap-1.5">
              <div className="relative flex-1">
                <PackageCheck className="w-3.5 h-3.5 text-emerald-600 absolute left-3 top-1/2 -translate-y-1/2" />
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
                  placeholder="Include Receipt # (must load)"
                  className="w-full pl-8 pr-3 py-1.5 text-xs rounded-xl border border-emerald-200 bg-emerald-50/30 focus:bg-white focus:outline-none focus:ring-2 focus:ring-emerald-400"
                />
              </div>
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
              <div className="rounded-xl border border-emerald-200 bg-white shadow-sm divide-y divide-slate-100 max-h-32 overflow-y-auto">
                {filteredIncludeOptions.map((opt) => (
                  <button
                    key={opt.receipt}
                    type="button"
                    onClick={() => addInclude(opt.receipt)}
                    className="w-full px-3 py-1.5 text-left text-[11px] hover:bg-emerald-50 flex justify-between gap-2"
                  >
                    <span className="font-mono font-bold text-slate-900">
                      #{opt.receipt} <span className="text-slate-500">({opt.warehouse})</span>
                    </span>
                    <span className="text-slate-600 truncate">
                      {opt.cbm}m³ • {opt.commodity}
                    </span>
                  </button>
                ))}
              </div>
            )}
            {includeReceipts.length > 0 && (
              <div className="flex flex-wrap gap-1.5">
                {includeReceipts.map((r) => (
                  <span
                    key={r}
                    className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-emerald-100 border border-emerald-300 text-emerald-900 text-[11px] font-mono font-bold"
                  >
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
              <div className="relative flex-1">
                <X className="w-3.5 h-3.5 text-rose-600 absolute left-3 top-1/2 -translate-y-1/2" />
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
                  placeholder="Exclude Receipt # (keep in warehouse)"
                  className="w-full pl-8 pr-3 py-1.5 text-xs rounded-xl border border-rose-200 bg-rose-50/30 focus:bg-white focus:outline-none focus:ring-2 focus:ring-rose-400"
                />
              </div>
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
              <div className="rounded-xl border border-rose-200 bg-white shadow-sm divide-y divide-slate-100 max-h-32 overflow-y-auto">
                {filteredExcludeOptions.map((opt) => (
                  <button
                    key={opt.receipt}
                    type="button"
                    onClick={() => addExclude(opt.receipt)}
                    className="w-full px-3 py-1.5 text-left text-[11px] hover:bg-rose-50 flex justify-between gap-2"
                  >
                    <span className="font-mono font-bold text-slate-900">
                      #{opt.receipt} <span className="text-slate-500">({opt.warehouse})</span>
                    </span>
                    <span className="text-slate-600 truncate">
                      {opt.cbm}m³ • {opt.commodity}
                    </span>
                  </button>
                ))}
              </div>
            )}
            {excludeReceipts.length > 0 && (
              <div className="flex flex-wrap gap-1.5">
                {excludeReceipts.map((r) => (
                  <span
                    key={r}
                    className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-rose-100 border border-rose-300 text-rose-900 text-[11px] font-mono font-bold"
                  >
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

      {/* 2B. ML Parameter Ruler Scales (Live Historical Proximity & Best Loading Plan) */}
      {showRulers && (
        <MlParameterRulerScales
          value={rulerParams}
          onChange={setRulerParams}
          onApplyBestPlan={(best) => handleMakeLoadingPlan(best)}
          generating={generating}
          benchmarks={{
            containersAnalyzed: plan?.historical_profile?.containers_analyzed ?? 0,
            receiptsAnalyzed: availableReceipts.length,
            avgCbm: plan?.historical_profile?.learned_avg_cbm,
            avgWeightKg: plan?.historical_profile?.learned_avg_weight_kg,
            avgDensityKgPerCbm:
              plan?.historical_profile?.learned_avg_cbm && plan?.historical_profile?.learned_avg_weight_kg
                ? Math.round(plan.historical_profile.learned_avg_weight_kg / plan.historical_profile.learned_avg_cbm)
                : 253,
            avgRiskPct: plan?.historical_profile?.learned_risky_cbm_pct,
          }}
        />
      )}

      {errorMsg && (
        <div className="rounded-xl bg-rose-50 border border-rose-300 px-4 py-3 text-xs text-rose-800 font-semibold flex items-center gap-2">
          <AlertTriangle className="w-4 h-4 shrink-0" />
          <span>{errorMsg}</span>
        </div>
      )}

      {/* Loading Skeleton */}
      {loading && !plan && (
        <div className="bg-white rounded-2xl border border-slate-200 p-10 text-center space-y-2">
          <RefreshCw className="w-6 h-6 animate-spin text-indigo-600 mx-auto" />
          <div className="text-xs font-bold text-slate-600">Calculating optimal 68 CBM warehouse-wise loading plans...</div>
        </div>
      )}

      {/* Empty State */}
      {!loading && plan && plan.containers.length === 0 && (
        <div className="bg-white rounded-2xl border border-slate-200 p-10 text-center space-y-2">
          <Boxes className="w-8 h-8 text-slate-300 mx-auto" />
          <div className="text-sm font-black text-slate-700">No Active China Warehouse Stock Found</div>
          <p className="text-xs text-slate-500">
            Adjust your warehouse filter or exclude list, or sync fresh receipts from China warehouse stock.
          </p>
        </div>
      )}

      {/* 3. Container Cards Deck (Sheet 1 All Plans + Sheet-Wise Container Cards) */}
      {plan && plan.containers.length > 0 && (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
          {/* Master Sheet 1 Card */}
          <button
            type="button"
            onClick={() => setSelectedIdx(-1)}
            className={`text-left rounded-2xl border-2 p-3.5 transition flex flex-col justify-between ${
              selectedIdx === -1
                ? 'bg-slate-900 text-white border-slate-900 shadow-md'
                : 'bg-white text-slate-800 border-slate-200 hover:border-slate-400'
            }`}
          >
            <div>
              <div className="flex items-center justify-between">
                <span className="text-[10px] font-black uppercase tracking-wider opacity-75">Sheet 1 • Combined</span>
                <span
                  className={`px-2 py-0.5 rounded-full text-[10px] font-black ${
                    selectedIdx === -1 ? 'bg-indigo-500 text-white' : 'bg-slate-100 text-slate-700'
                  }`}
                >
                  {plan.containers.length} Plans
                </span>
              </div>
              <div className="text-base font-black mt-1">All Loading Plans</div>
            </div>
            <div className="mt-3 pt-2.5 border-t border-current/10 flex items-center justify-between text-[11px] font-mono">
              <span>{plan.summary.total_assigned_cbm} m³</span>
              <span>{Math.round(plan.summary.total_assigned_weight_kg).toLocaleString()} kg</span>
              <span>{plan.summary.total_assigned_cartons} CTN</span>
            </div>
          </button>

          {/* Sheet-Wise Container Cards */}
          {plan.containers.map((c, idx) => {
            const active = idx === selectedIdx;
            const cbmPct = Math.min(100, c.cbm_utilization_pct || (c.total_cbm / 68) * 100);
            const wtPct = Math.min(100, (c.total_weight_kg / (c.max_weight_kg || 28000)) * 100);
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
                className={`rounded-2xl border-2 p-3.5 cursor-pointer transition space-y-2.5 ${
                  active
                    ? 'bg-indigo-50/70 border-indigo-600 shadow-md'
                    : 'bg-white border-slate-200 hover:border-indigo-300'
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="min-w-0">
                    <div className="font-mono font-black text-xs text-slate-900 truncate">{c.container_no}</div>
                    <div className="text-[10px] text-slate-500 font-semibold">
                      {c.item_count} lots • {c.total_cartons} CTN
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      exportExcel(c);
                    }}
                    className="p-1.5 rounded-lg bg-slate-100 hover:bg-emerald-600 hover:text-white text-slate-600 transition"
                    title={`Download ${c.container_no}.xlsx`}
                  >
                    <Download className="w-3.5 h-3.5" />
                  </button>
                </div>

                {/* CBM & Weight Progress */}
                <div className="space-y-1.5 text-[10px] font-mono">
                  <div>
                    <div className="flex justify-between text-slate-700 font-bold">
                      <span>CBM</span>
                      <span className="text-indigo-700">{c.total_cbm} / 68 m³</span>
                    </div>
                    <div className="w-full h-1.5 bg-slate-200 rounded-full overflow-hidden mt-0.5">
                      <div className="bg-indigo-600 h-full rounded-full" style={{ width: `${cbmPct}%` }} />
                    </div>
                  </div>
                  <div>
                    <div className="flex justify-between text-slate-700 font-bold">
                      <span>Weight</span>
                      <span>{Math.round(c.total_weight_kg).toLocaleString()} / 28,000 kg</span>
                    </div>
                    <div className="w-full h-1.5 bg-slate-200 rounded-full overflow-hidden mt-0.5">
                      <div className="bg-sky-500 h-full rounded-full" style={{ width: `${wtPct}%` }} />
                    </div>
                  </div>
                </div>

                {/* Safe -> Mid -> Risky Bar */}
                <div>
                  <div className="w-full h-2 bg-slate-200 rounded-full overflow-hidden flex">
                    <div className="bg-emerald-500 h-full" style={{ width: `${Math.min(100, c.safe_cbm_pct)}%` }} />
                    <div className="bg-amber-400 h-full" style={{ width: `${Math.min(100, c.moderate_cbm_pct)}%` }} />
                    <div className="bg-rose-500 h-full" style={{ width: `${Math.min(100, c.high_risk_cbm_pct)}%` }} />
                  </div>
                  <div className="flex justify-between text-[9px] font-bold mt-0.5">
                    <span className="text-emerald-700">Safe {c.safe_cbm_pct}%</span>
                    <span className="text-amber-700">Mid {c.moderate_cbm_pct}%</span>
                    <span className="text-rose-700">Risky {c.high_risk_cbm_pct}%</span>
                  </div>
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
                    className="w-full py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-[10px] font-black transition"
                  >
                    Send to PL/CI →
                  </button>
                )}
              </div>
            );
          })}
        </div>
      )}

      {/* 4. Color-Coded Safe -> Risky Table with Instant Search & Zone Pills */}
      {plan && baseRows.length > 0 && (
        <div className="bg-white rounded-2xl border border-slate-200 overflow-hidden shadow-sm">
          {/* Table Toolbar */}
          <div className="px-4 py-3 bg-slate-50 border-b border-slate-200 flex flex-col md:flex-row md:items-center justify-between gap-2.5">
            <div className="flex items-center gap-2 flex-wrap">
              <span className="text-xs font-black text-slate-900 flex items-center gap-1.5">
                <ShieldCheck className="w-4 h-4 text-emerald-600" />
                {activeContainer ? `${activeContainer.container_no} Manifest` : 'All Loading Plans Manifest'}
              </span>
              <div className="flex items-center gap-1">
                {(
                  [
                    ['ALL', `All (${zoneCounts.ALL})`, 'bg-slate-900 text-white'],
                    ['SAFE', `Safe (${zoneCounts.SAFE})`, 'bg-emerald-600 text-white'],
                    ['MODERATE', `Mid (${zoneCounts.MODERATE})`, 'bg-amber-500 text-white'],
                    ['HIGH_RISK', `Risky (${zoneCounts.HIGH_RISK})`, 'bg-rose-600 text-white'],
                  ] as const
                ).map(([z, label, activeCls]) => (
                  <button
                    key={z}
                    type="button"
                    onClick={() => setZoneFilter(z)}
                    className={`px-2 py-0.5 rounded-full text-[10px] font-bold border transition ${
                      zoneFilter === z
                        ? `${activeCls} border-transparent`
                        : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-100'
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>

            <div className="relative w-full md:w-64">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={tableSearch}
                onChange={(e) => setTableSearch(e.target.value)}
                placeholder="Search receipt, marka, item..."
                className="w-full pl-8 pr-3 py-1.5 text-xs rounded-xl border border-slate-300 bg-white focus:outline-none focus:ring-2 focus:ring-indigo-400"
              />
            </div>
          </div>

          <div className="overflow-x-auto max-h-[540px]">
            <table className="w-full text-xs text-left">
              <thead className="bg-slate-900 text-white sticky top-0 text-[10px] uppercase z-10">
                <tr className="border-b border-slate-700/70 text-[9px] text-indigo-200">
                  <th colSpan={activeContainer ? 6 : 7} className="px-2.5 py-1.5 text-left">
                    Balance Warehouse Goods (Available to Load)
                  </th>
                  <th colSpan={3} className="px-2.5 py-1.5 text-center bg-indigo-950/90 text-emerald-300 border-x border-slate-700">
                    Loading to Container
                  </th>
                  <th colSpan={3} className="px-2.5 py-1.5 text-center bg-slate-800 text-sky-200 border-r border-slate-700">
                    Received in Warehouse
                  </th>
                  <th colSpan={3} className="px-2.5 py-1.5 text-left">
                    Remarks &amp; Documentation
                  </th>
                </tr>
                <tr>
                  {!activeContainer && <th className="px-2.5 py-2 whitespace-nowrap">Plan</th>}
                  <th className="px-2.5 py-2 whitespace-nowrap">Receipt No.</th>
                  <th className="px-2.5 py-2 whitespace-nowrap">Receipt Date</th>
                  <th className="px-2.5 py-2 whitespace-nowrap">Main Marka</th>
                  <th className="px-2.5 py-2 whitespace-nowrap">Sub Marka</th>
                  <th className="px-2.5 py-2 min-w-[160px]">Item</th>
                  <th className="px-2.5 py-2 min-w-[170px]">Item Description</th>
                  <th className="px-2.5 py-2 text-right whitespace-nowrap bg-indigo-950/70">CTN</th>
                  <th className="px-2.5 py-2 text-right whitespace-nowrap bg-indigo-950/70">CBM</th>
                  <th className="px-2.5 py-2 text-right whitespace-nowrap bg-indigo-950/70 border-r border-slate-700">Weight</th>
                  <th className="px-2.5 py-2 text-right whitespace-nowrap bg-slate-800/80">CTN</th>
                  <th className="px-2.5 py-2 text-right whitespace-nowrap bg-slate-800/80">CBM</th>
                  <th className="px-2.5 py-2 text-right whitespace-nowrap bg-slate-800/80 border-r border-slate-700">Weight</th>
                  <th className="px-2.5 py-2 min-w-[190px]">Remarks — Why Loading</th>
                  <th className="px-2.5 py-2 min-w-[230px]">Document / BIS Remarks</th>
                  <th className="px-2.5 py-2 min-w-[180px]">Other Remarks</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200/70">
                {visibleRows.map((row, idx) => {
                  const whyLoading =
                    row.why_loading ||
                    [
                      row.zone === 'FRONT_SAFE' ? 'Safe (Front)' : row.zone === 'MID_MODERATE' ? 'Middle' : 'Risky (Door)',
                      row.mandatory_included ? 'Included by User' : 'Balance WH Stock',
                    ].join(' • ');
                  const docRemarks =
                    row.document_remarks ||
                    `${row.bis_required ? 'BIS Mandatory | ' : ''}CN: ${row.china_customs_remarks || 'GACC Standard'} | IN: ${row.india_customs_remarks || 'CBIC Standard'}`;
                  const otherRemarks =
                    row.other_remarks ||
                    [row.warehouse_remarks, row.warehouse_notes, row.sales_remarks, row.why_risky]
                      .filter(Boolean)
                      .join(' • ') ||
                    '—';
                  return (
                    <tr
                      key={`${row.container_no}-${row.receipt}-${idx}`}
                      className={`align-top border-l-4 transition ${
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
                      <td className="px-2.5 py-2 font-mono font-bold text-slate-900 whitespace-nowrap">
                        <div>{row.receipt}</div>
                        <div className="flex items-center gap-1 mt-0.5 flex-wrap">
                          <span
                            className={`px-1.5 py-0.5 rounded-full text-[9px] font-black ${
                              row.zone === 'FRONT_SAFE'
                                ? 'bg-emerald-100 text-emerald-800'
                                : row.zone === 'MID_MODERATE'
                                  ? 'bg-amber-100 text-amber-800'
                                  : 'bg-rose-100 text-rose-800'
                            }`}
                          >
                            {row.zone === 'FRONT_SAFE' ? 'SAFE' : row.zone === 'MID_MODERATE' ? 'MID' : 'RISKY'}
                          </span>
                          {row.mandatory_included && (
                            <span className="px-1 py-0.5 rounded bg-indigo-100 text-indigo-800 text-[9px] font-black">
                              INC
                            </span>
                          )}
                          {row.is_partial_split && (
                            <span
                              className="px-1 py-0.5 rounded bg-sky-100 text-sky-800 text-[9px] font-black"
                              title={row.split_reason || 'Exception Split'}
                            >
                              SPLIT
                            </span>
                          )}
                        </div>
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
                      <td className="px-2.5 py-2 text-right font-mono font-bold text-slate-900 bg-indigo-50/40">
                        {row.loaded_cartons}
                      </td>
                      <td className="px-2.5 py-2 text-right font-mono font-bold text-indigo-700 bg-indigo-50/40">
                        {row.loaded_cbm}
                      </td>
                      <td className="px-2.5 py-2 text-right font-mono font-bold text-slate-900 bg-indigo-50/40 border-r border-slate-200/70">
                        {Math.round(row.loaded_weight_kg).toLocaleString()}
                      </td>
                      <td className="px-2.5 py-2 text-right font-mono text-slate-600">
                        {row.received_cartons ?? row.available_cartons}
                      </td>
                      <td className="px-2.5 py-2 text-right font-mono text-slate-600">
                        {row.received_cbm ?? row.available_cbm ?? row.loaded_cbm}
                      </td>
                      <td className="px-2.5 py-2 text-right font-mono text-slate-600 border-r border-slate-200/70">
                        {Math.round(row.received_weight_kg ?? row.available_weight_kg ?? row.loaded_weight_kg).toLocaleString()}
                      </td>
                      <td className="px-2.5 py-2 text-[10px] leading-snug font-semibold text-slate-800">
                        {whyLoading}
                      </td>
                      <td className="px-2.5 py-2 text-[10px] leading-snug text-slate-800">
                        {row.bis_required && (
                          <span className="inline-block mb-0.5 mr-1 px-1.5 py-0.5 rounded bg-rose-100 text-rose-800 text-[9px] font-black">
                            BIS REQ
                          </span>
                        )}
                        {docRemarks}
                      </td>
                      <td className="px-2.5 py-2 text-[10px] leading-snug text-slate-700">
                        {otherRemarks}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
              {/* Sticky Totals Footer */}
              <tfoot className="bg-slate-100 font-black text-slate-900 sticky bottom-0 border-t-2 border-slate-300">
                <tr>
                  <td colSpan={activeContainer ? 6 : 7} className="px-2.5 py-2 text-xs">
                    TOTAL ({visibleRows.length} balance items)
                  </td>
                  <td className="px-2.5 py-2 text-right font-mono">{visibleTotals.loadCtn}</td>
                  <td className="px-2.5 py-2 text-right font-mono text-indigo-700">
                    {Math.round(visibleTotals.loadCbm * 100) / 100}
                  </td>
                  <td className="px-2.5 py-2 text-right font-mono border-r border-slate-300">
                    {Math.round(visibleTotals.loadWt).toLocaleString()}
                  </td>
                  <td className="px-2.5 py-2 text-right font-mono text-slate-600">{visibleTotals.recvCtn}</td>
                  <td className="px-2.5 py-2 text-right font-mono text-slate-600">
                    {Math.round(visibleTotals.recvCbm * 100) / 100}
                  </td>
                  <td className="px-2.5 py-2 text-right font-mono text-slate-600 border-r border-slate-300">
                    {Math.round(visibleTotals.recvWt).toLocaleString()}
                  </td>
                  <td colSpan={3} className="px-2.5 py-2 text-[10px] text-slate-600 font-semibold">
                    <CheckCircle2 className="w-3.5 h-3.5 inline text-emerald-600 mr-1" />
                    <Scale className="w-3.5 h-3.5 inline text-sky-600 mr-1" />
                    Safe (Nose) → Mid → Risky (Door)
                  </td>
                </tr>
              </tfoot>
            </table>
          </div>
        </div>
      )}

      {/* 5. Compact Remaining / Excluded Warehouse Stock Drawer */}
      {plan && plan.unassigned_warehouse_goods.length > 0 && (
        <div className="bg-white rounded-2xl border border-slate-200 px-4 py-3 shadow-2xs">
          <button
            type="button"
            onClick={() => setShowUnassigned((s) => !s)}
            className="w-full flex items-center justify-between text-xs font-bold text-slate-700"
          >
            <span className="flex items-center gap-1.5">
              <Filter className="w-3.5 h-3.5 text-slate-500" />
              Remaining / Excluded Warehouse Stock ({plan.unassigned_warehouse_goods.length} receipts •{' '}
              {plan.summary.total_unassigned_cbm} m³)
            </span>
            <span className="text-indigo-600">{showUnassigned ? 'Hide ▲' : 'Show ▼'}</span>
          </button>
          {showUnassigned && (
            <div className="mt-2.5 max-h-52 overflow-y-auto divide-y divide-slate-100 text-xs">
              {plan.unassigned_warehouse_goods.map((u, idx) => (
                <div key={`${u.receipt}-${idx}`} className="py-1.5 flex items-center justify-between gap-2">
                  <div>
                    <span className="font-mono font-bold text-slate-900">#{u.receipt}</span>{' '}
                    <span className="text-slate-500">({u.warehouse})</span> — {u.english || u.commodity}
                    {u.excluded_by_user && (
                      <span className="ml-1.5 px-1.5 py-0.5 rounded bg-rose-100 text-rose-800 text-[10px] font-black">
                        EXCLUDED
                      </span>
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
