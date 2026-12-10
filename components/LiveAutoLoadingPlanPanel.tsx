'use client';

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Download,
  FileSpreadsheet,
  Filter,
  Layers,
  Lock,
  Package,
  RefreshCw,
  Search,
  Send,
  SlidersHorizontal,
  Sparkles,
  Unlock,
  Upload,
  X,
} from 'lucide-react';
import MlParameterRulerScales, { MlRulerParameters } from '@/components/MlParameterRulerScales';

interface LoadingSequenceItem {
  sequence_no: number;
  zone: 'FRONT_SAFE' | 'MID_MODERATE' | 'DOOR_RISKY';
  zone_label: string;
  receipt_id: string;
  receipt: string;
  warehouse: string;
  warehouse_entry?: string;
  date: string;
  party: string;
  main_marka: string;
  sub_marka?: string;
  packaging?: string;
  commodity: string;
  chinese?: string;
  english: string;
  hsn_code: string;
  gst_rate?: number;
  warehouse_notes?: string;
  warehouse_remarks?: string;
  sales_remarks?: string;
  is_labbler_goods?: boolean;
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
  available_cbm: number;
  loaded_cbm: number;
  available_weight_kg: number;
  loaded_weight_kg: number;
  density_kg_per_cbm: number;
  is_partial_split: boolean;
  split_reason?: string;
  mandatory_included: boolean;
}

interface OptimizedContainerManifest {
  container_index: number;
  container_no: string;
  warehouse: string;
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
  symmetry_status: 'OPTIMAL_68_CBM' | 'PARTIAL_REMAINDER' | 'WEIGHT_BALANCED';
  loading_sequence: LoadingSequenceItem[];
}

interface UnassignedWarehouseItem {
  receipt_id: string;
  receipt: string;
  warehouse: string;
  party: string;
  main_marka: string;
  sub_marka?: string;
  commodity: string;
  english: string;
  hsn_code: string;
  date: string;
  remaining_cartons: number;
  remaining_cbm: number;
  remaining_weight_kg: number;
  risk_score: number;
  risk_tier: 'SAFE' | 'MODERATE' | 'HIGH_RISK';
  excluded_by_user: boolean;
  reason: string;
}

interface AvailableReceiptOption {
  receipt_id: string;
  receipt: string;
  warehouse: string;
  party: string;
  main_marka: string;
  sub_marka?: string;
  commodity: string;
  date: string;
  cartons: number;
  cbm: number;
  weight_kg: number;
  is_china_synced?: boolean;
  frozen_locked_cartons?: number;
}

interface WarehouseStockSummary {
  warehouse: string;
  receipts: number;
  cartons: number;
  cbm: number;
  weight_kg: number;
}

interface StockDiagnostics {
  raw_matched_docs: number;
  available_receipts: number;
  available_cbm: number;
  excluded_shipped_or_zero: number;
  excluded_frozen_in_process: number;
  excluded_unsynced_legacy: number;
  excluded_rnf_placeholders: number;
  excluded_outside_recent_days: number;
  frozen_plans_active: number;
  frozen_cbm_locked: number;
}

interface FrozenPlanItem {
  receipt: string;
  warehouse: string;
  main_marka: string;
  sub_marka?: string;
  commodity: string;
  date?: string;
  loaded_cartons: number;
  loaded_cbm: number;
  loaded_weight_kg: number;
  zone?: string;
  risk_tier?: string;
}

interface FrozenPlanRecord {
  freeze_id: string;
  plan_name: string;
  warehouse: string;
  source: 'DIRECT_FREEZE' | 'UPLOADED_EXCEL';
  source_filename?: string;
  status: 'IN_PROCESS_CHINA' | 'ACTUAL_LOADED' | 'RELEASED';
  notes?: string;
  total_cartons: number;
  total_cbm: number;
  total_weight_kg: number;
  item_count: number;
  items: FrozenPlanItem[];
  frozen_at: string;
  loaded_at?: string | null;
}

interface LivePlanPayload {
  plan_key: string;
  trigger_source: string;
  computed_at: string;
  target_cbm: number;
  max_weight_kg: number;
  strict_target_cbm?: boolean;
  goods_order_mode?: 'LIFO_RECENT' | 'BALANCED' | 'FIFO_OLDEST';
  recent_days_only?: number;
  china_synced_only?: boolean;
  include_rnf_receipts?: boolean;
  include_receipts: string[];
  exclude_receipts: string[];
  warehouse_filter: string[];
  mix_warehouses?: boolean;
  split_mode?: 'EXCEPTION_ONLY' | 'NO_SPLIT' | 'ALLOW_SPLIT';
  stock_diagnostics?: StockDiagnostics;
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
  containers: OptimizedContainerManifest[];
  unassigned_warehouse_goods: UnassignedWarehouseItem[];
}

export interface LiveAutoLoadingPlanPanelProps {
  readOnly?: boolean;
  onSendPlanToClearance?: (plan: any) => void;
  onOpenAnalyticsTab?: () => void;
}

const DEFAULT_RULERS: MlRulerParameters = {
  spaceWeightRatioPct: 40,
  fifoSpeedPriorityPct: 70,
  riskCapPct: 20,
  fastCustomerPct: 35,
  spaceUtilizationPct: 100,
  weightUtilizationPct: 60,
  targetDensityKgPerCbm: 253,
};

function sanitizeSheetName(name: string, used: Set<string>): string {
  const base = (name || 'Plan').replace(/[\\/?*[\]:]/g, '-').trim().slice(0, 28) || 'Plan';
  let candidate = base;
  let n = 2;
  while (used.has(candidate)) {
    candidate = `${base.slice(0, 25)}_${n++}`;
  }
  used.add(candidate);
  return candidate;
}

function fmtDateShort(iso?: string): string {
  if (!iso) return '-';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso.slice(0, 10);
  return d.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' });
}

export default function LiveAutoLoadingPlanPanel({
  readOnly = false,
  onSendPlanToClearance,
}: LiveAutoLoadingPlanPanelProps) {
  const [plan, setPlan] = useState<LivePlanPayload | null>(null);
  const [availableReceipts, setAvailableReceipts] = useState<AvailableReceiptOption[]>([]);
  const [availableWarehouses, setAvailableWarehouses] = useState<string[]>([]);
  const [warehouseTotals, setWarehouseTotals] = useState<WarehouseStockSummary[]>([]);
  const [diagnostics, setDiagnostics] = useState<StockDiagnostics | null>(null);
  const [frozenPlans, setFrozenPlans] = useState<FrozenPlanRecord[]>([]);

  // Core directly-adjustable optimizer parameters
  const [selectedWarehouses, setSelectedWarehouses] = useState<string[]>([]);
  const [mixWarehouses, setMixWarehouses] = useState(false);
  const [targetCbm, setTargetCbm] = useState<number>(68.0);
  const [maxWeightKg, setMaxWeightKg] = useState<number>(28000);
  const [strictTargetCbm, setStrictTargetCbm] = useState<boolean>(true);
  const [goodsOrderMode, setGoodsOrderMode] = useState<'LIFO_RECENT' | 'BALANCED' | 'FIFO_OLDEST'>('LIFO_RECENT');
  const [recentDaysOnly, setRecentDaysOnly] = useState<number>(0);
  const [chinaSyncedOnly, setChinaSyncedOnly] = useState<boolean>(true);
  const [includeRnfReceipts, setIncludeRnfReceipts] = useState<boolean>(false);
  const [splitMode, setSplitMode] = useState<'EXCEPTION_ONLY' | 'NO_SPLIT' | 'ALLOW_SPLIT'>('EXCEPTION_ONLY');
  const [containerCountInput, setContainerCountInput] = useState<number>(0);
  const [includeReceipts, setIncludeReceipts] = useState<string[]>([]);
  const [excludeReceipts, setExcludeReceipts] = useState<string[]>([]);
  const [rulers, setRulers] = useState<MlRulerParameters>(DEFAULT_RULERS);

  // UI state
  const [loading, setLoading] = useState(true);
  const [generating, setGenerating] = useState(false);
  const [busyFreezeId, setBusyFreezeId] = useState<string | null>(null);
  const [activeContainerIdx, setActiveContainerIdx] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [tableSearch, setTableSearch] = useState('');

  // Clean collapsible drawers
  const [showReceiptOverrides, setShowReceiptOverrides] = useState(false);
  const [overrideSearch, setOverrideSearch] = useState('');
  const [showRulers, setShowRulers] = useState(false);
  const [showUnassigned, setShowUnassigned] = useState(false);
  const [expandedFrozenId, setExpandedFrozenId] = useState<string | null>(null);
  const [showLoadedHistory, setShowLoadedHistory] = useState(false);

  // Stage-2 Upload Final Plan to Freeze modal
  const [showUploadFreezeModal, setShowUploadFreezeModal] = useState(false);
  const [uploadFile, setUploadFile] = useState<File | null>(null);
  const [uploadPlanName, setUploadPlanName] = useState('');
  const [uploadWarehouse, setUploadWarehouse] = useState('');
  const [uploadNotes, setUploadNotes] = useState('');
  const [uploadingFreeze, setUploadingFreeze] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    setTimeout(() => setToast((cur) => (cur === msg ? null : cur)), 4500);
  }, []);

  const hydrateResponse = useCallback((data: any) => {
    const p: LivePlanPayload | null = data.plan || null;
    setPlan(p);
    setAvailableReceipts(Array.isArray(data.available_receipts) ? data.available_receipts : []);
    setAvailableWarehouses(Array.isArray(data.available_warehouses) ? data.available_warehouses : []);
    setWarehouseTotals(Array.isArray(data.warehouse_totals) ? data.warehouse_totals : []);
    setDiagnostics(data.stock_diagnostics || p?.stock_diagnostics || null);
    setFrozenPlans(Array.isArray(data.frozen_plans) ? data.frozen_plans : []);
    if (p) {
      setIncludeReceipts(p.include_receipts || []);
      setExcludeReceipts(p.exclude_receipts || []);
      setSelectedWarehouses(p.warehouse_filter || []);
      setMixWarehouses(Boolean(p.mix_warehouses));
      if (p.split_mode) setSplitMode(p.split_mode);
      if (Number(p.target_cbm) > 0) setTargetCbm(Number(p.target_cbm));
      if (Number(p.max_weight_kg) > 0) setMaxWeightKg(Number(p.max_weight_kg));
      if (p.strict_target_cbm !== undefined) setStrictTargetCbm(Boolean(p.strict_target_cbm));
      if (p.goods_order_mode) setGoodsOrderMode(p.goods_order_mode);
      if (p.recent_days_only !== undefined) setRecentDaysOnly(Number(p.recent_days_only || 0));
      if (p.china_synced_only !== undefined) setChinaSyncedOnly(Boolean(p.china_synced_only));
      if (p.include_rnf_receipts !== undefined) setIncludeRnfReceipts(Boolean(p.include_rnf_receipts));
    }
    setActiveContainerIdx(0);
  }, []);

  const fetchLivePlan = useCallback(
    async (refresh = false) => {
      setLoading(true);
      setError(null);
      try {
        const res = await fetch(`/api/loading-plan/generate${refresh ? '?refresh=1' : ''}`, { cache: 'no-store' });
        const data = await res.json();
        if (!res.ok || !data.success) throw new Error(data.error || 'Failed to load loading plan');
        hydrateResponse(data);
      } catch (err: any) {
        setError(err?.message || 'Failed to fetch live container loading plan');
      } finally {
        setLoading(false);
      }
    },
    [hydrateResponse]
  );

  useEffect(() => {
    fetchLivePlan(false);
  }, [fetchLivePlan]);

  const buildRequestPayload = useCallback(
    (overrides?: Partial<{
      include: string[];
      exclude: string[];
      warehouses: string[];
      mix: boolean;
      split: 'EXCEPTION_ONLY' | 'NO_SPLIT' | 'ALLOW_SPLIT';
      containers: number;
      targetCbm: number;
      maxWeightKg: number;
      strictTargetCbm: boolean;
      goodsOrderMode: 'LIFO_RECENT' | 'BALANCED' | 'FIFO_OLDEST';
      recentDaysOnly: number;
      chinaSyncedOnly: boolean;
      includeRnfReceipts: boolean;
      rulers: MlRulerParameters;
    }>) => {
      const r = overrides?.rulers ?? rulers;
      return {
        include_receipts: overrides?.include ?? includeReceipts,
        exclude_receipts: overrides?.exclude ?? excludeReceipts,
        warehouse_filter: overrides?.warehouses ?? selectedWarehouses,
        mix_warehouses: overrides?.mix ?? mixWarehouses,
        split_mode: overrides?.split ?? splitMode,
        max_containers: overrides?.containers ?? containerCountInput,
        target_cbm: overrides?.targetCbm ?? targetCbm,
        max_weight_kg: overrides?.maxWeightKg ?? maxWeightKg,
        strict_target_cbm: overrides?.strictTargetCbm ?? strictTargetCbm,
        goods_order_mode: overrides?.goodsOrderMode ?? goodsOrderMode,
        recent_days_only: overrides?.recentDaysOnly ?? recentDaysOnly,
        china_synced_only: overrides?.chinaSyncedOnly ?? chinaSyncedOnly,
        include_rnf_receipts: overrides?.includeRnfReceipts ?? includeRnfReceipts,
        risk_cap_pct: r.riskCapPct,
        fifo_priority_pct: r.fifoSpeedPriorityPct,
        fast_customer_pct: r.fastCustomerPct,
        space_weight_ratio_pct: r.spaceWeightRatioPct,
        target_density_kg_per_cbm: r.targetDensityKgPerCbm,
        persist_draft: true,
      };
    },
    [
      rulers,
      includeReceipts,
      excludeReceipts,
      selectedWarehouses,
      mixWarehouses,
      splitMode,
      containerCountInput,
      targetCbm,
      maxWeightKg,
      strictTargetCbm,
      goodsOrderMode,
      recentDaysOnly,
      chinaSyncedOnly,
      includeRnfReceipts,
    ]
  );

  const handleGeneratePlan = async (overrides?: Parameters<typeof buildRequestPayload>[0]) => {
    setGenerating(true);
    setError(null);
    try {
      const res = await fetch('/api/loading-plan/generate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'generate', ...buildRequestPayload(overrides) }),
      });
      const data = await res.json();
      if (!res.ok || !data.success) throw new Error(data.error || 'Failed to optimize loading plan');
      hydrateResponse(data);
      showToast(
        `Optimized ${data.plan?.summary?.total_containers || 0} container(s) • ${(data.plan?.summary?.total_assigned_cbm || 0).toFixed(1)} m³ assigned`
      );
    } catch (err: any) {
      setError(err?.message || 'Error generating loading plan');
    } finally {
      setGenerating(false);
    }
  };

  // Stage-2: Direct Freeze of a generated container plan
  const handleDirectFreezeContainer = async (container: OptimizedContainerManifest) => {
    if (readOnly) return;
    setBusyFreezeId(container.container_no);
    setError(null);
    try {
      const res = await fetch('/api/loading-plan/generate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'freeze_plan',
          container,
          plan_name: container.container_no,
          ...buildRequestPayload(),
        }),
      });
      const data = await res.json();
      if (!res.ok || !data.success) throw new Error(data.error || 'Failed to freeze plan');
      hydrateResponse(data);
      showToast(
        `Frozen ${container.container_no} (${container.total_cbm.toFixed(1)} m³) for China — locked out of next optimization.`
      );
    } catch (err: any) {
      setError(err?.message || 'Freeze failed');
    } finally {
      setBusyFreezeId(null);
    }
  };

  // Stage-2: Upload user's finalized Excel loading plan to Freeze
  const handleUploadFreezeSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!uploadFile) {
      setError('Please choose an Excel (.xlsx / .xls / .csv) file first.');
      return;
    }
    setUploadingFreeze(true);
    setError(null);
    try {
      const fd = new FormData();
      fd.append('file', uploadFile);
      if (uploadPlanName.trim()) fd.append('plan_name', uploadPlanName.trim());
      if (uploadWarehouse.trim()) fd.append('warehouse', uploadWarehouse.trim());
      if (uploadNotes.trim()) fd.append('notes', uploadNotes.trim());

      const res = await fetch('/api/loading-plan/freeze-upload', {
        method: 'POST',
        body: fd,
      });
      const data = await res.json();
      if (!res.ok || !data.success) throw new Error(data.error || 'Failed to freeze uploaded plan');
      hydrateResponse(data);
      setShowUploadFreezeModal(false);
      setUploadFile(null);
      setUploadPlanName('');
      setUploadWarehouse('');
      setUploadNotes('');
      showToast(
        `Uploaded & frozen "${data.frozen_record?.plan_name}" (${data.total_rows_frozen} receipts locked for China). Remaining stock re-optimized.`
      );
    } catch (err: any) {
      setError(err?.message || 'Failed to upload & freeze loading plan');
    } finally {
      setUploadingFreeze(false);
    }
  };

  // Stage-2 -> Stage-3: Mark Actual Loaded OR Unfreeze
  const handleFrozenLifecycleAction = async (freezeId: string, action: 'unfreeze_plan' | 'mark_loaded', label: string) => {
    if (readOnly) return;
    setBusyFreezeId(freezeId);
    setError(null);
    try {
      const res = await fetch('/api/loading-plan/generate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action,
          freeze_id: freezeId,
          ...buildRequestPayload(),
        }),
      });
      const data = await res.json();
      if (!res.ok || !data.success) throw new Error(data.error || 'Action failed');
      hydrateResponse(data);
      showToast(
        action === 'mark_loaded'
          ? `Marked "${label}" as Actual Loaded (Stage 3 complete).`
          : `Unfroze "${label}" — goods returned to available warehouse balance.`
      );
    } catch (err: any) {
      setError(err?.message || 'Frozen plan update failed');
    } finally {
      setBusyFreezeId(null);
    }
  };

  const toggleInclude = (receipt: string) => {
    const k = receipt.trim().toUpperCase();
    setExcludeReceipts((prev) => prev.filter((x) => x !== k));
    setIncludeReceipts((prev) => (prev.includes(k) ? prev.filter((x) => x !== k) : [...prev, k]));
  };

  const toggleExclude = (receipt: string) => {
    const k = receipt.trim().toUpperCase();
    setIncludeReceipts((prev) => prev.filter((x) => x !== k));
    setExcludeReceipts((prev) => (prev.includes(k) ? prev.filter((x) => x !== k) : [...prev, k]));
  };

  const toggleWarehouse = (wh: string) => {
    setSelectedWarehouses((prev) => (prev.includes(wh) ? prev.filter((w) => w !== wh) : [...prev, wh]));
  };

  const filteredOverrideReceipts = useMemo(() => {
    const q = overrideSearch.trim().toLowerCase();
    return availableReceipts
      .filter((r) => {
        if (selectedWarehouses.length > 0 && !selectedWarehouses.includes(r.warehouse)) return false;
        if (!q) return true;
        return (
          r.receipt.toLowerCase().includes(q) ||
          r.commodity.toLowerCase().includes(q) ||
          r.main_marka.toLowerCase().includes(q) ||
          r.party.toLowerCase().includes(q)
        );
      })
      .slice(0, 60);
  }, [availableReceipts, overrideSearch, selectedWarehouses]);

  const activeContainer: OptimizedContainerManifest | null =
    plan && plan.containers.length > 0 ? plan.containers[Math.min(activeContainerIdx, plan.containers.length - 1)] : null;

  const filteredManifestRows = useMemo(() => {
    if (!activeContainer) return [];
    const q = tableSearch.trim().toLowerCase();
    if (!q) return activeContainer.loading_sequence;
    return activeContainer.loading_sequence.filter(
      (r) =>
        r.receipt.toLowerCase().includes(q) ||
        (r.main_marka || '').toLowerCase().includes(q) ||
        (r.sub_marka || '').toLowerCase().includes(q) ||
        (r.english || r.commodity || '').toLowerCase().includes(q) ||
        (r.hsn_code || '').toLowerCase().includes(q)
    );
  }, [activeContainer, tableSearch]);

  const activeFrozenList = useMemo(
    () => frozenPlans.filter((f) => f.status === 'IN_PROCESS_CHINA'),
    [frozenPlans]
  );
  const loadedFrozenList = useMemo(
    () => frozenPlans.filter((f) => f.status === 'ACTUAL_LOADED'),
    [frozenPlans]
  );

  // Multi-sheet Excel export (Sheet 1: ALL_LOADING_PLANS + Sheet-Wise Container Tabs + Unassigned Stock)
  const handleExportWorkbook = async (singleContainer?: OptimizedContainerManifest) => {
    if (!plan) return;
    try {
      const ExcelJS = (await import('exceljs')).default;
      const wb = new ExcelJS.Workbook();
      wb.creator = 'Container Loading Plan Optimizer';
      wb.created = new Date();
      const usedNames = new Set<string>();
      const containersToExport = singleContainer ? [singleContainer] : plan.containers;

      const columns = [
        { header: 'Container', key: 'container', width: 16 },
        { header: 'WH', key: 'wh', width: 9 },
        { header: 'Zone (Safe -> Risky)', key: 'zone', width: 17 },
        { header: 'Receipt No.', key: 'receipt', width: 15 },
        { header: 'Receipt Date', key: 'date', width: 13 },
        { header: 'Main Marka', key: 'main_marka', width: 14 },
        { header: 'Sub Marka', key: 'sub_marka', width: 13 },
        { header: 'Item', key: 'item', width: 24 },
        { header: 'Item Description', key: 'desc', width: 28 },
        { header: 'Loading CTN', key: 'l_ctn', width: 12 },
        { header: 'Loading CBM', key: 'l_cbm', width: 12 },
        { header: 'Loading Weight (kg)', key: 'l_wt', width: 16 },
        { header: 'Received WH CTN', key: 'r_ctn', width: 14 },
        { header: 'Received WH CBM', key: 'r_cbm', width: 14 },
        { header: 'Received WH Weight (kg)', key: 'r_wt', width: 18 },
        { header: 'Remarks — Why Loading', key: 'why_loading', width: 32 },
        { header: 'Document / BIS Remarks', key: 'doc_remarks', width: 34 },
        { header: 'Other Remarks', key: 'other_remarks', width: 32 },
      ];

      const riskFill = (tier: string) => {
        if (tier === 'SAFE') return 'ECFDF5';
        if (tier === 'MODERATE') return 'FFFBEB';
        return 'FFF1F2';
      };

      const populateSheet = (sheetName: string, rows: Array<{ containerNo: string; item: LoadingSequenceItem }>) => {
        const ws = wb.addWorksheet(sanitizeSheetName(sheetName, usedNames));
        ws.columns = columns;
        ws.views = [{ state: 'frozen', ySplit: 1 }];
        const hdr = ws.getRow(1);
        hdr.height = 24;
        hdr.eachCell((cell) => {
          cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: '0F172A' } };
          cell.font = { bold: true, color: { argb: 'FFFFFF' }, size: 10 };
          cell.alignment = { vertical: 'middle', horizontal: 'center', wrapText: true };
        });

        let totLCtn = 0,
          totLCbm = 0,
          totLWt = 0,
          totRCtn = 0,
          totRCbm = 0,
          totRWt = 0;

        for (const { containerNo, item } of rows) {
          const rCtn = item.received_cartons ?? item.available_cartons;
          const rCbm = item.received_cbm ?? item.available_cbm;
          const rWt = item.received_weight_kg ?? item.available_weight_kg;
          totLCtn += item.loaded_cartons;
          totLCbm += item.loaded_cbm;
          totLWt += item.loaded_weight_kg;
          totRCtn += rCtn;
          totRCbm += rCbm;
          totRWt += rWt;

          const row = ws.addRow({
            container: containerNo,
            wh: item.warehouse,
            zone: item.zone === 'FRONT_SAFE' ? '1. Front Safe' : item.zone === 'MID_MODERATE' ? '2. Mid Moderate' : '3. Door Risky',
            receipt: item.receipt,
            date: item.date || '-',
            main_marka: item.main_marka || '-',
            sub_marka: item.sub_marka || '-',
            item: item.english || item.commodity,
            desc: item.customer_description || item.english || item.commodity,
            l_ctn: item.loaded_cartons,
            l_cbm: Number(item.loaded_cbm.toFixed(3)),
            l_wt: Number(item.loaded_weight_kg.toFixed(1)),
            r_ctn: rCtn,
            r_cbm: Number(rCbm.toFixed(3)),
            r_wt: Number(rWt.toFixed(1)),
            why_loading: item.why_loading || '',
            doc_remarks: item.document_remarks || '',
            other_remarks: item.other_remarks || '',
          });
          const fillHex = riskFill(item.risk_tier);
          row.eachCell((cell) => {
            cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: fillHex } };
            cell.font = { size: 9.5, color: { argb: '0F172A' } };
            cell.border = {
              top: { style: 'thin', color: { argb: 'E2E8F0' } },
              bottom: { style: 'thin', color: { argb: 'E2E8F0' } },
              left: { style: 'thin', color: { argb: 'E2E8F0' } },
              right: { style: 'thin', color: { argb: 'E2E8F0' } },
            };
          });
        }

        const totRow = ws.addRow({
          container: 'TOTAL',
          receipt: `${rows.length} lots`,
          l_ctn: totLCtn,
          l_cbm: Number(totLCbm.toFixed(3)),
          l_wt: Number(totLWt.toFixed(1)),
          r_ctn: totRCtn,
          r_cbm: Number(totRCbm.toFixed(3)),
          r_wt: Number(totRWt.toFixed(1)),
        });
        totRow.eachCell((cell) => {
          cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'E2E8F0' } };
          cell.font = { bold: true, size: 10, color: { argb: '0F172A' } };
        });
      };

      if (!singleContainer && containersToExport.length > 0) {
        const allRows = containersToExport.flatMap((c) => c.loading_sequence.map((item) => ({ containerNo: c.container_no, item })));
        populateSheet('ALL_LOADING_PLANS', allRows);
      }

      for (const c of containersToExport) {
        populateSheet(
          c.container_no,
          c.loading_sequence.map((item) => ({ containerNo: c.container_no, item }))
        );
      }

      if (!singleContainer && plan.unassigned_warehouse_goods.length > 0) {
        const uWs = wb.addWorksheet(sanitizeSheetName('Unassigned_WH_Stock', usedNames));
        uWs.columns = [
          { header: 'WH', key: 'wh', width: 10 },
          { header: 'Receipt No.', key: 'receipt', width: 16 },
          { header: 'Date', key: 'date', width: 13 },
          { header: 'Main Marka', key: 'main_marka', width: 15 },
          { header: 'Sub Marka', key: 'sub_marka', width: 14 },
          { header: 'Item', key: 'item', width: 26 },
          { header: 'Balance CTN', key: 'ctn', width: 13 },
          { header: 'Balance CBM', key: 'cbm', width: 13 },
          { header: 'Balance Weight (kg)', key: 'wt', width: 17 },
          { header: 'Reason', key: 'reason', width: 34 },
        ];
        uWs.getRow(1).eachCell((cell) => {
          cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: '334155' } };
          cell.font = { bold: true, color: { argb: 'FFFFFF' }, size: 10 };
        });
        for (const u of plan.unassigned_warehouse_goods) {
          uWs.addRow({
            wh: u.warehouse,
            receipt: u.receipt,
            date: u.date || '-',
            main_marka: u.main_marka || '-',
            sub_marka: u.sub_marka || '-',
            item: u.english || u.commodity,
            ctn: u.remaining_cartons,
            cbm: Number(u.remaining_cbm.toFixed(3)),
            wt: Number(u.remaining_weight_kg.toFixed(1)),
            reason: u.reason,
          });
        }
      }

      const buf = await wb.xlsx.writeBuffer();
      const blob = new Blob([buf], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${singleContainer ? singleContainer.container_no : 'Loading_Plan_All'}_${new Date().toISOString().slice(0, 10)}.xlsx`;
      a.click();
      URL.revokeObjectURL(url);
    } catch (err: any) {
      setError(err?.message || 'Excel export failed');
    }
  };

  const handleExportFrozenPlan = async (fp: FrozenPlanRecord) => {
    try {
      const ExcelJS = (await import('exceljs')).default;
      const wb = new ExcelJS.Workbook();
      const ws = wb.addWorksheet('Frozen_China_Plan');
      ws.columns = [
        { header: 'WH', key: 'wh', width: 10 },
        { header: 'Receipt No.', key: 'receipt', width: 16 },
        { header: 'Receipt Date', key: 'date', width: 13 },
        { header: 'Main Marka', key: 'main_marka', width: 16 },
        { header: 'Sub Marka', key: 'sub_marka', width: 14 },
        { header: 'Item', key: 'item', width: 28 },
        { header: 'Loading CTN', key: 'ctn', width: 13 },
        { header: 'Loading CBM', key: 'cbm', width: 13 },
        { header: 'Loading Weight (kg)', key: 'wt', width: 18 },
      ];
      ws.getRow(1).eachCell((cell) => {
        cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: '0F172A' } };
        cell.font = { bold: true, color: { argb: 'FFFFFF' }, size: 10 };
      });
      for (const it of fp.items || []) {
        ws.addRow({
          wh: it.warehouse,
          receipt: it.receipt,
          date: it.date || '-',
          main_marka: it.main_marka || '-',
          sub_marka: it.sub_marka || '-',
          item: it.commodity,
          ctn: it.loaded_cartons,
          cbm: Number((it.loaded_cbm || 0).toFixed(3)),
          wt: Number((it.loaded_weight_kg || 0).toFixed(1)),
        });
      }
      const buf = await wb.xlsx.writeBuffer();
      const blob = new Blob([buf], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${fp.plan_name.replace(/[^A-Za-z0-9_-]/g, '_')}_FROZEN.xlsx`;
      a.click();
      URL.revokeObjectURL(url);
    } catch (err: any) {
      setError(err?.message || 'Export failed');
    }
  };

  const handleSendToClearance = (container: OptimizedContainerManifest) => {
    if (!onSendPlanToClearance) return;
    onSendPlanToClearance({
      containerAlias: container.container_no,
      warehouse: container.warehouse,
      predictedCbm: container.total_cbm,
      predictedWeightKg: container.total_weight_kg,
      predictedCartons: container.total_cartons,
      items: container.loading_sequence.map((r) => ({
        receipt: r.receipt,
        warehouse: r.warehouse,
        party: r.party,
        mainMarka: r.main_marka,
        subMarka: r.sub_marka || '',
        commodity: r.english || r.commodity,
        english: r.english || r.commodity,
        chinese: r.chinese || '',
        hsnCode: r.hsn_code,
        plannedQty: r.loaded_cartons,
        plannedCbm: r.loaded_cbm,
        plannedWeightKg: r.loaded_weight_kg,
        bisRequired: r.bis_required,
      })),
    });
  };

  const totalAvailCbm = useMemo(
    () => warehouseTotals.reduce((s, w) => s + w.cbm, 0),
    [warehouseTotals]
  );
  const totalAvailReceipts = useMemo(
    () => warehouseTotals.reduce((s, w) => s + w.receipts, 0),
    [warehouseTotals]
  );

  if (loading && !plan) {
    return (
      <div className="rounded-2xl border border-slate-200 bg-white p-14 text-center">
        <RefreshCw className="mx-auto mb-3 h-7 w-7 animate-spin text-indigo-600" />
        <p className="text-sm font-medium text-slate-700">Verifying China warehouse balance stock & optimizing containers...</p>
      </div>
    );
  }

  return (
    <div className="space-y-5 text-slate-900">
      {/* 1. CLEAN TOP HEADER + 3-STEP WORKFLOW STRIP */}
      <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
        <div className="flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
          <div>
            <div className="flex flex-wrap items-center gap-2.5">
              <h2 className="text-xl font-semibold tracking-tight text-slate-900">Container Loading Plan</h2>
              <span className="inline-flex items-center gap-1.5 rounded-full bg-emerald-50 px-2.5 py-0.5 text-xs font-medium text-emerald-700 ring-1 ring-inset ring-emerald-200">
                <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" />
                {chinaSyncedOnly ? 'Live China-Synced Balance' : 'All Warehouse Balance'}
              </span>
              {activeFrozenList.length > 0 && (
                <span className="inline-flex items-center gap-1 rounded-full bg-amber-50 px-2.5 py-0.5 text-xs font-medium text-amber-700 ring-1 ring-inset ring-amber-200">
                  <Lock className="h-3 w-3" />
                  {activeFrozenList.length} Frozen in China ({(diagnostics?.frozen_cbm_locked || 0).toFixed(1)} m³)
                </span>
              )}
            </div>
            <p className="mt-1 text-xs text-slate-500">
              Verified balance stock after subtracting loaded shipments & frozen in-process plans • Safe-to-Risky loading sequence
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {!readOnly && (
              <button
                type="button"
                onClick={() => setShowUploadFreezeModal(true)}
                className="inline-flex items-center gap-1.5 rounded-xl border border-amber-300 bg-amber-50 px-3.5 py-2 text-xs font-semibold text-amber-900 transition hover:bg-amber-100"
              >
                <Upload className="h-3.5 w-3.5" />
                Upload & Freeze Final Plan
              </button>
            )}
            <button
              type="button"
              onClick={() => handleExportWorkbook()}
              disabled={!plan || plan.containers.length === 0}
              className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3.5 py-2 text-xs font-semibold text-slate-700 transition hover:bg-slate-50 disabled:opacity-50"
            >
              <Download className="h-3.5 w-3.5" />
              Download All (.xlsx)
            </button>
            <button
              type="button"
              onClick={() => handleGeneratePlan()}
              disabled={generating || readOnly}
              className="inline-flex items-center gap-1.5 rounded-xl bg-slate-900 px-4 py-2 text-xs font-semibold text-white shadow-sm transition hover:bg-indigo-600 disabled:opacity-50"
            >
              {generating ? <RefreshCw className="h-3.5 w-3.5 animate-spin" /> : <Sparkles className="h-3.5 w-3.5" />}
              {generating ? 'Optimizing...' : 'Optimize Plan'}
            </button>
          </div>
        </div>

        {/* Clean 3-Stage Process Bar */}
        <div className="mt-4 grid grid-cols-1 gap-2 rounded-xl bg-slate-50 p-2.5 sm:grid-cols-3">
          <div className="flex items-center gap-2.5 rounded-lg bg-white px-3 py-2 ring-1 ring-slate-200/70">
            <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-indigo-600 text-xs font-bold text-white">1</span>
            <div className="min-w-0">
              <div className="text-xs font-semibold text-slate-800">System Draft Plan</div>
              <div className="truncate text-[11px] text-slate-500">Adjust CBM, Weight & Recent Goods → Download</div>
            </div>
          </div>
          <div className="flex items-center gap-2.5 rounded-lg bg-white px-3 py-2 ring-1 ring-slate-200/70">
            <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-amber-500 text-xs font-bold text-white">2</span>
            <div className="min-w-0">
              <div className="text-xs font-semibold text-slate-800">Freeze & Send to China</div>
              <div className="truncate text-[11px] text-slate-500">Freeze directly or upload final Excel → locked from next run</div>
            </div>
          </div>
          <div className="flex items-center gap-2.5 rounded-lg bg-white px-3 py-2 ring-1 ring-slate-200/70">
            <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-emerald-600 text-xs font-bold text-white">3</span>
            <div className="min-w-0">
              <div className="text-xs font-semibold text-slate-800">Actual Loaded from China</div>
              <div className="truncate text-[11px] text-slate-500">Mark loaded once actual loading sheet arrives</div>
            </div>
          </div>
        </div>
      </div>

      {/* Toast & Error Alerts */}
      {toast && (
        <div className="flex items-center justify-between rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-2.5 text-xs font-medium text-emerald-800">
          <span className="flex items-center gap-2">
            <CheckCircle2 className="h-4 w-4 text-emerald-600" />
            {toast}
          </span>
          <button type="button" onClick={() => setToast(null)} className="text-emerald-600 hover:text-emerald-900">
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}
      {error && (
        <div className="flex items-center justify-between rounded-xl border border-rose-200 bg-rose-50 px-4 py-2.5 text-xs font-medium text-rose-800">
          <span>{error}</span>
          <button type="button" onClick={() => setError(null)} className="text-rose-600 hover:text-rose-900">
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {/* 2. FOUR CLEAN MINIMAL KPI CARDS */}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <div className="rounded-2xl border border-slate-200 bg-white p-4">
          <div className="text-[11px] font-medium uppercase tracking-wider text-slate-400">Available Balance</div>
          <div className="mt-1 flex items-baseline gap-2">
            <span className="text-2xl font-bold tracking-tight text-slate-900">{totalAvailCbm.toFixed(1)}</span>
            <span className="text-xs font-medium text-slate-500">m³</span>
          </div>
          <div className="mt-1 text-[11px] text-slate-500">
            {totalAvailReceipts} verified receipts
            {diagnostics && (diagnostics.excluded_unsynced_legacy > 0 || diagnostics.excluded_rnf_placeholders > 0) && (
              <span className="text-slate-400">
                {' '}• {diagnostics.excluded_unsynced_legacy + diagnostics.excluded_rnf_placeholders} old/RNF hidden
              </span>
            )}
          </div>
        </div>

        <div className="rounded-2xl border border-slate-200 bg-white p-4">
          <div className="text-[11px] font-medium uppercase tracking-wider text-slate-400">Planned Containers</div>
          <div className="mt-1 flex items-baseline gap-2">
            <span className="text-2xl font-bold tracking-tight text-indigo-600">{plan?.summary.total_containers || 0}</span>
            <span className="text-xs font-medium text-slate-500">× 40ft</span>
          </div>
          <div className="mt-1 text-[11px] text-slate-500">
            {(plan?.summary.total_assigned_cbm || 0).toFixed(1)} m³ • Avg {plan?.summary.avg_cbm_utilization_pct || 0}% of {targetCbm} m³
          </div>
        </div>

        <div className="rounded-2xl border border-slate-200 bg-white p-4">
          <div className="text-[11px] font-medium uppercase tracking-wider text-slate-400">In-Process (Frozen)</div>
          <div className="mt-1 flex items-baseline gap-2">
            <span className="text-2xl font-bold tracking-tight text-amber-600">{activeFrozenList.length}</span>
            <span className="text-xs font-medium text-slate-500">plan(s)</span>
          </div>
          <div className="mt-1 text-[11px] text-slate-500">
            {(diagnostics?.frozen_cbm_locked || 0).toFixed(1)} m³ locked for China
          </div>
        </div>

        <div className="rounded-2xl border border-slate-200 bg-white p-4">
          <div className="text-[11px] font-medium uppercase tracking-wider text-slate-400">Unassigned Stock</div>
          <div className="mt-1 flex items-baseline gap-2">
            <span className="text-2xl font-bold tracking-tight text-slate-900">
              {(plan?.summary.total_unassigned_cbm || 0).toFixed(1)}
            </span>
            <span className="text-xs font-medium text-slate-500">m³</span>
          </div>
          <div className="mt-1 text-[11px] text-slate-500">
            {plan?.summary.total_unassigned_receipts || 0} receipt(s) waiting for next container
          </div>
        </div>
      </div>

      {/* 3. CLEAN PARAMETER & STOCK CONTROL BAR */}
      <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm space-y-4">
        {/* Row A: Warehouse Pills + Stock Freshness Scope */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 pb-3.5">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="mr-1 text-[11px] font-semibold uppercase tracking-wider text-slate-400">Warehouse</span>
            <button
              type="button"
              onClick={() => setSelectedWarehouses([])}
              className={`rounded-lg px-3 py-1.5 text-xs font-medium transition ${
                selectedWarehouses.length === 0
                  ? 'bg-slate-900 text-white shadow-sm'
                  : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
              }`}
            >
              All ({totalAvailReceipts})
            </button>
            {availableWarehouses.map((wh) => {
              const sum = warehouseTotals.find((x) => x.warehouse === wh);
              const active = selectedWarehouses.includes(wh);
              return (
                <button
                  key={wh}
                  type="button"
                  onClick={() => toggleWarehouse(wh)}
                  className={`rounded-lg px-3 py-1.5 text-xs font-medium transition ${
                    active
                      ? 'bg-indigo-600 text-white shadow-sm'
                      : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
                  }`}
                >
                  {wh} <span className={active ? 'text-indigo-200' : 'text-slate-400'}>· {Math.round(sum?.cbm || 0)}m³</span>
                </button>
              );
            })}
            <label className="ml-2 inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs font-medium text-slate-600 hover:bg-slate-50">
              <input
                type="checkbox"
                checked={mixWarehouses}
                onChange={(e) => setMixWarehouses(e.target.checked)}
                className="h-3.5 w-3.5 rounded border-slate-300 text-indigo-600"
              />
              Mix WH
            </label>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="inline-flex rounded-lg bg-slate-100 p-0.5 text-xs">
              <button
                type="button"
                onClick={() => setChinaSyncedOnly(true)}
                className={`rounded-md px-2.5 py-1 font-medium transition ${
                  chinaSyncedOnly ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-500 hover:text-slate-700'
                }`}
              >
                Live China Synced
              </button>
              <button
                type="button"
                onClick={() => setChinaSyncedOnly(false)}
                className={`rounded-md px-2.5 py-1 font-medium transition ${
                  !chinaSyncedOnly ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-500 hover:text-slate-700'
                }`}
              >
                All Legacy + Live
              </button>
            </div>
            <label className="inline-flex cursor-pointer items-center gap-1.5 text-xs text-slate-500">
              <input
                type="checkbox"
                checked={includeRnfReceipts}
                onChange={(e) => setIncludeRnfReceipts(e.target.checked)}
                className="h-3.5 w-3.5 rounded border-slate-300 text-indigo-600"
              />
              Include RNF
            </label>
          </div>
        </div>

        {/* Row B: Directly Adjustable Parameters (CBM, Weight, Recent Goods, Priority, Containers, Split) */}
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
          {/* Target CBM */}
          <div className="rounded-xl border border-slate-200 bg-slate-50/70 px-3 py-2">
            <div className="flex items-center justify-between">
              <label className="text-[11px] font-semibold text-slate-500">Target CBM (m³)</label>
              <label className="inline-flex cursor-pointer items-center gap-1 text-[10px] font-medium text-indigo-600">
                <input
                  type="checkbox"
                  checked={strictTargetCbm}
                  onChange={(e) => setStrictTargetCbm(e.target.checked)}
                  className="h-3 w-3 rounded border-slate-300 text-indigo-600"
                />
                Strict
              </label>
            </div>
            <div className="mt-1 flex items-center gap-1">
              <button
                type="button"
                onClick={() => setTargetCbm((v) => Math.max(20, Math.round((v - 0.5) * 10) / 10))}
                className="flex h-7 w-7 items-center justify-center rounded-lg border border-slate-200 bg-white text-sm font-semibold text-slate-600 hover:bg-slate-100"
              >
                −
              </button>
              <input
                type="number"
                step={0.5}
                min={20}
                max={78}
                value={targetCbm}
                onChange={(e) => {
                  const v = parseFloat(e.target.value);
                  if (Number.isFinite(v)) setTargetCbm(Math.max(20, Math.min(78, v)));
                }}
                className="h-7 w-full rounded-lg border border-slate-200 bg-white text-center text-xs font-bold text-slate-900 focus:border-indigo-500 focus:outline-none"
              />
              <button
                type="button"
                onClick={() => setTargetCbm((v) => Math.min(78, Math.round((v + 0.5) * 10) / 10))}
                className="flex h-7 w-7 items-center justify-center rounded-lg border border-slate-200 bg-white text-sm font-semibold text-slate-600 hover:bg-slate-100"
              >
                +
              </button>
            </div>
          </div>

          {/* Max Weight */}
          <div className="rounded-xl border border-slate-200 bg-slate-50/70 px-3 py-2">
            <div className="flex items-center justify-between">
              <label className="text-[11px] font-semibold text-slate-500">Max Weight (kg)</label>
              <span className="text-[10px] font-medium text-slate-400">{(maxWeightKg / 1000).toFixed(1)} MT</span>
            </div>
            <div className="mt-1 flex items-center gap-1">
              <button
                type="button"
                onClick={() => setMaxWeightKg((v) => Math.max(5000, v - 500))}
                className="flex h-7 w-7 items-center justify-center rounded-lg border border-slate-200 bg-white text-sm font-semibold text-slate-600 hover:bg-slate-100"
              >
                −
              </button>
              <input
                type="number"
                step={500}
                min={5000}
                max={32000}
                value={maxWeightKg}
                onChange={(e) => {
                  const v = parseInt(e.target.value, 10);
                  if (Number.isFinite(v)) setMaxWeightKg(Math.max(5000, Math.min(32000, v)));
                }}
                className="h-7 w-full rounded-lg border border-slate-200 bg-white text-center text-xs font-bold text-slate-900 focus:border-indigo-500 focus:outline-none"
              />
              <button
                type="button"
                onClick={() => setMaxWeightKg((v) => Math.min(32000, v + 500))}
                className="flex h-7 w-7 items-center justify-center rounded-lg border border-slate-200 bg-white text-sm font-semibold text-slate-600 hover:bg-slate-100"
              >
                +
              </button>
            </div>
          </div>

          {/* Recent Goods Filter */}
          <div className="rounded-xl border border-slate-200 bg-slate-50/70 px-3 py-2">
            <label className="block text-[11px] font-semibold text-slate-500">Recent Goods Window</label>
            <select
              value={recentDaysOnly}
              onChange={(e) => setRecentDaysOnly(Number(e.target.value))}
              className="mt-1 h-7 w-full rounded-lg border border-slate-200 bg-white px-2 text-xs font-semibold text-slate-800 focus:border-indigo-500 focus:outline-none"
            >
              <option value={0}>All Available Dates</option>
              <option value={7}>Only Last 7 Days</option>
              <option value={15}>Only Last 15 Days</option>
              <option value={30}>Only Last 30 Days</option>
              <option value={45}>Only Last 45 Days</option>
              <option value={60}>Only Last 60 Days</option>
            </select>
          </div>

          {/* Loading Order Priority */}
          <div className="rounded-xl border border-slate-200 bg-slate-50/70 px-3 py-2">
            <label className="block text-[11px] font-semibold text-slate-500">Loading Priority</label>
            <select
              value={goodsOrderMode}
              onChange={(e) => setGoodsOrderMode(e.target.value as any)}
              className="mt-1 h-7 w-full rounded-lg border border-slate-200 bg-white px-2 text-xs font-semibold text-slate-800 focus:border-indigo-500 focus:outline-none"
            >
              <option value="LIFO_RECENT">Recent Goods First</option>
              <option value="BALANCED">ML Balanced</option>
              <option value="FIFO_OLDEST">Oldest First (FIFO)</option>
            </select>
          </div>

          {/* Container Count */}
          <div className="rounded-xl border border-slate-200 bg-slate-50/70 px-3 py-2">
            <div className="flex items-center justify-between">
              <label className="text-[11px] font-semibold text-slate-500">Containers</label>
              <span className="text-[10px] font-medium text-indigo-600">
                {containerCountInput === 0 ? 'ML Auto' : `Top ${containerCountInput}`}
              </span>
            </div>
            <input
              type="number"
              min={0}
              max={25}
              value={containerCountInput}
              onChange={(e) => setContainerCountInput(Math.max(0, Math.min(25, parseInt(e.target.value || '0', 10) || 0)))}
              className="mt-1 h-7 w-full rounded-lg border border-slate-200 bg-white px-2 text-center text-xs font-bold text-slate-900 focus:border-indigo-500 focus:outline-none"
            />
          </div>

          {/* Split Policy */}
          <div className="rounded-xl border border-slate-200 bg-slate-50/70 px-3 py-2">
            <label className="block text-[11px] font-semibold text-slate-500">Split Policy</label>
            <select
              value={splitMode}
              onChange={(e) => setSplitMode(e.target.value as any)}
              className="mt-1 h-7 w-full rounded-lg border border-slate-200 bg-white px-2 text-xs font-semibold text-slate-800 focus:border-indigo-500 focus:outline-none"
            >
              <option value="EXCEPTION_ONLY">Exception Split Only</option>
              <option value="NO_SPLIT">Never Split Lots</option>
              <option value="ALLOW_SPLIT">Allow Smart Split</option>
            </select>
          </div>
        </div>

        {/* Row C: Secondary Clean Drawer Buttons (Include/Exclude Receipts + ML Rulers) */}
        <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => setShowReceiptOverrides((v) => !v)}
              className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-medium transition ${
                showReceiptOverrides || includeReceipts.length > 0 || excludeReceipts.length > 0
                  ? 'border-indigo-200 bg-indigo-50 text-indigo-700'
                  : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50'
              }`}
            >
              <Filter className="h-3.5 w-3.5" />
              Include / Exclude Receipts
              {(includeReceipts.length > 0 || excludeReceipts.length > 0) && (
                <span className="rounded-full bg-indigo-600 px-1.5 py-0.5 text-[10px] font-bold text-white">
                  +{includeReceipts.length} / −{excludeReceipts.length}
                </span>
              )}
              {showReceiptOverrides ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
            </button>

            <button
              type="button"
              onClick={() => setShowRulers((v) => !v)}
              className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-medium transition ${
                showRulers
                  ? 'border-slate-900 bg-slate-900 text-white'
                  : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50'
              }`}
            >
              <SlidersHorizontal className="h-3.5 w-3.5" />
              ML Parameter Rulers
              {showRulers ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
            </button>
          </div>

          <button
            type="button"
            onClick={() => handleGeneratePlan()}
            disabled={generating || readOnly}
            className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3.5 py-1.5 text-xs font-semibold text-white transition hover:bg-indigo-700 disabled:opacity-50"
          >
            {generating ? <RefreshCw className="h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="h-3.5 w-3.5" />}
            Apply Parameters
          </button>
        </div>

        {/* Collapsible Include / Exclude Receipts Drawer */}
        {showReceiptOverrides && (
          <div className="rounded-xl border border-slate-200 bg-slate-50/80 p-3.5 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="relative flex-1 min-w-[220px]">
                <Search className="pointer-events-none absolute left-3 top-2.5 h-3.5 w-3.5 text-slate-400" />
                <input
                  type="text"
                  value={overrideSearch}
                  onChange={(e) => setOverrideSearch(e.target.value)}
                  placeholder="Search receipt #, marka, item, or party to force-include or exclude..."
                  className="w-full rounded-lg border border-slate-200 bg-white py-2 pl-8 pr-3 text-xs text-slate-800 focus:border-indigo-500 focus:outline-none"
                />
              </div>
              {(includeReceipts.length > 0 || excludeReceipts.length > 0) && (
                <button
                  type="button"
                  onClick={() => {
                    setIncludeReceipts([]);
                    setExcludeReceipts([]);
                  }}
                  className="text-xs font-medium text-slate-500 hover:text-rose-600"
                >
                  Clear all overrides
                </button>
              )}
            </div>

            {(includeReceipts.length > 0 || excludeReceipts.length > 0) && (
              <div className="flex flex-wrap gap-1.5">
                {includeReceipts.map((r) => (
                  <span
                    key={`inc-${r}`}
                    className="inline-flex items-center gap-1 rounded-md bg-emerald-100 px-2 py-0.5 text-[11px] font-semibold text-emerald-800"
                  >
                    + {r}
                    <button type="button" onClick={() => toggleInclude(r)}>
                      <X className="h-3 w-3" />
                    </button>
                  </span>
                ))}
                {excludeReceipts.map((r) => (
                  <span
                    key={`exc-${r}`}
                    className="inline-flex items-center gap-1 rounded-md bg-rose-100 px-2 py-0.5 text-[11px] font-semibold text-rose-800"
                  >
                    − {r}
                    <button type="button" onClick={() => toggleExclude(r)}>
                      <X className="h-3 w-3" />
                    </button>
                  </span>
                ))}
              </div>
            )}

            <div className="grid max-h-52 grid-cols-1 gap-1.5 overflow-y-auto sm:grid-cols-2 lg:grid-cols-3">
              {filteredOverrideReceipts.map((r) => {
                const k = r.receipt.toUpperCase();
                const isInc = includeReceipts.includes(k);
                const isExc = excludeReceipts.includes(k);
                return (
                  <div
                    key={r.receipt_id}
                    className={`flex items-center justify-between gap-2 rounded-lg border bg-white px-2.5 py-2 text-xs ${
                      isInc
                        ? 'border-emerald-300 bg-emerald-50/40'
                        : isExc
                          ? 'border-rose-300 bg-rose-50/40'
                          : 'border-slate-200'
                    }`}
                  >
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5 font-semibold text-slate-800">
                        <span>{r.receipt}</span>
                        <span className="rounded bg-slate-100 px-1 text-[10px] font-medium text-slate-500">{r.warehouse}</span>
                      </div>
                      <div className="truncate text-[11px] text-slate-500">
                        {r.commodity} • {r.cbm.toFixed(2)} m³ · {r.cartons} ctn
                      </div>
                    </div>
                    <div className="flex shrink-0 items-center gap-1">
                      <button
                        type="button"
                        onClick={() => toggleInclude(r.receipt)}
                        className={`rounded-md px-2 py-1 text-[10px] font-semibold ${
                          isInc ? 'bg-emerald-600 text-white' : 'bg-emerald-50 text-emerald-700 hover:bg-emerald-100'
                        }`}
                      >
                        {isInc ? 'In' : '+In'}
                      </button>
                      <button
                        type="button"
                        onClick={() => toggleExclude(r.receipt)}
                        className={`rounded-md px-2 py-1 text-[10px] font-semibold ${
                          isExc ? 'bg-rose-600 text-white' : 'bg-rose-50 text-rose-700 hover:bg-rose-100'
                        }`}
                      >
                        {isExc ? 'Out' : '−Out'}
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {/* Collapsible ML Parameter Rulers */}
        {showRulers && (
          <div className="pt-1">
            <MlParameterRulerScales
              value={rulers}
              onChange={(next) => {
                setRulers(next);
                setTargetCbm(Math.round(((68 * next.spaceUtilizationPct) / 100) * 10) / 10);
              }}
              onApplyBestPlan={(best) => {
                setRulers(best);
                const nextCbm = Math.round(((68 * best.spaceUtilizationPct) / 100) * 10) / 10;
                setTargetCbm(nextCbm);
                handleGeneratePlan({ rulers: best, targetCbm: nextCbm });
              }}
              benchmarks={{
                containersAnalyzed: plan?.historical_profile?.containers_analyzed || 0,
                avgCbm: plan?.historical_profile?.learned_avg_cbm || 68,
                avgWeightKg: plan?.historical_profile?.learned_avg_weight_kg || 19500,
                avgRiskPct: plan?.historical_profile?.learned_risky_cbm_pct || 22,
              }}
              generating={generating}
            />
          </div>
        )}
      </div>

      {/* 4. STAGE-2 IN-PROCESS / FROZEN PLANS SENT TO CHINA */}
      {(activeFrozenList.length > 0 || loadedFrozenList.length > 0) && (
        <div className="rounded-2xl border border-amber-200 bg-white p-4 shadow-sm space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <div className="flex h-7 w-7 items-center justify-center rounded-lg bg-amber-100 text-amber-700">
                <Lock className="h-4 w-4" />
              </div>
              <div>
                <h3 className="text-sm font-semibold text-slate-900">
                  In-Process Frozen Plans (Sent to China)
                </h3>
                <p className="text-[11px] text-slate-500">
                  These receipts are locked out of automatic optimization until marked Actual Loaded or Unfrozen.
                </p>
              </div>
            </div>
            {loadedFrozenList.length > 0 && (
              <button
                type="button"
                onClick={() => setShowLoadedHistory((v) => !v)}
                className="text-xs font-medium text-slate-500 hover:text-slate-800"
              >
                {showLoadedHistory ? 'Hide' : 'Show'} Actual Loaded History ({loadedFrozenList.length})
              </button>
            )}
          </div>

          {activeFrozenList.length === 0 ? (
            <div className="rounded-xl bg-slate-50 px-4 py-3 text-xs text-slate-500">
              No loading plans currently frozen in-process.
            </div>
          ) : (
            <div className="grid grid-cols-1 gap-2.5 md:grid-cols-2">
              {activeFrozenList.map((fp) => {
                const isExpanded = expandedFrozenId === fp.freeze_id;
                const isBusy = busyFreezeId === fp.freeze_id;
                return (
                  <div
                    key={fp.freeze_id}
                    className="rounded-xl border border-amber-200/80 bg-amber-50/30 p-3.5 space-y-2.5"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="text-sm font-semibold text-slate-900">{fp.plan_name}</span>
                          <span className="rounded bg-slate-900 px-1.5 py-0.5 text-[10px] font-semibold text-white">
                            {fp.warehouse}
                          </span>
                          <span className="rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-semibold text-amber-800">
                            {fp.source === 'UPLOADED_EXCEL' ? 'Uploaded Excel' : 'Direct Freeze'}
                          </span>
                        </div>
                        <div className="mt-1 text-xs text-slate-600">
                          <span className="font-semibold text-slate-900">{fp.total_cbm.toFixed(2)} m³</span> •{' '}
                          {Math.round(fp.total_weight_kg).toLocaleString()} kg • {fp.total_cartons} CTN • {fp.item_count} lots
                        </div>
                        <div className="mt-0.5 text-[11px] text-slate-400">
                          Frozen {fmtDateShort(fp.frozen_at)}
                          {fp.source_filename ? ` • ${fp.source_filename}` : ''}
                          {fp.notes ? ` • ${fp.notes}` : ''}
                        </div>
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-1.5 pt-1">
                      <button
                        type="button"
                        onClick={() => setExpandedFrozenId(isExpanded ? null : fp.freeze_id)}
                        className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-50"
                      >
                        {isExpanded ? 'Hide Items' : `View ${fp.item_count} Items`}
                      </button>
                      <button
                        type="button"
                        onClick={() => handleExportFrozenPlan(fp)}
                        className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-50"
                      >
                        <Download className="h-3 w-3" />
                        .xlsx
                      </button>
                      {!readOnly && (
                        <>
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => handleFrozenLifecycleAction(fp.freeze_id, 'mark_loaded', fp.plan_name)}
                            className="inline-flex items-center gap-1 rounded-lg bg-emerald-600 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-emerald-700 disabled:opacity-50"
                          >
                            <CheckCircle2 className="h-3 w-3" />
                            Mark Actual Loaded
                          </button>
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => handleFrozenLifecycleAction(fp.freeze_id, 'unfreeze_plan', fp.plan_name)}
                            className="inline-flex items-center gap-1 rounded-lg border border-rose-200 bg-white px-2.5 py-1 text-[11px] font-medium text-rose-700 hover:bg-rose-50 disabled:opacity-50"
                          >
                            <Unlock className="h-3 w-3" />
                            Unfreeze
                          </button>
                        </>
                      )}
                    </div>

                    {isExpanded && (
                      <div className="max-h-48 overflow-y-auto rounded-lg border border-slate-200 bg-white">
                        <table className="w-full text-left text-[11px]">
                          <thead className="sticky top-0 bg-slate-50 text-slate-500">
                            <tr>
                              <th className="px-2.5 py-1.5 font-semibold">Receipt</th>
                              <th className="px-2.5 py-1.5 font-semibold">Marka</th>
                              <th className="px-2.5 py-1.5 font-semibold">Item</th>
                              <th className="px-2.5 py-1.5 text-right font-semibold">CTN</th>
                              <th className="px-2.5 py-1.5 text-right font-semibold">CBM</th>
                              <th className="px-2.5 py-1.5 text-right font-semibold">KG</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-slate-100">
                            {(fp.items || []).map((it, i) => (
                              <tr key={`${fp.freeze_id}-${i}`}>
                                <td className="px-2.5 py-1 font-medium text-slate-800">{it.receipt}</td>
                                <td className="px-2.5 py-1 text-slate-600">{it.main_marka || '-'}</td>
                                <td className="max-w-[160px] truncate px-2.5 py-1 text-slate-600">{it.commodity}</td>
                                <td className="px-2.5 py-1 text-right tabular-nums">{it.loaded_cartons}</td>
                                <td className="px-2.5 py-1 text-right tabular-nums">{Number(it.loaded_cbm || 0).toFixed(2)}</td>
                                <td className="px-2.5 py-1 text-right tabular-nums">{Math.round(it.loaded_weight_kg || 0)}</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}

          {showLoadedHistory && loadedFrozenList.length > 0 && (
            <div className="border-t border-slate-100 pt-3">
              <div className="mb-2 text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                Completed / Actual Loaded (Stage 3)
              </div>
              <div className="flex flex-wrap gap-2">
                {loadedFrozenList.map((fp) => (
                  <div
                    key={fp.freeze_id}
                    className="inline-flex items-center gap-2 rounded-lg border border-emerald-200 bg-emerald-50/50 px-3 py-1.5 text-xs text-slate-700"
                  >
                    <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600" />
                    <span className="font-semibold">{fp.plan_name}</span>
                    <span className="text-slate-500">
                      {fp.total_cbm.toFixed(1)} m³ · {fp.item_count} lots
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      )}

      {/* 5. CONTAINER TABS & FOCUSED MANIFEST WORKSPACE */}
      {!plan || plan.containers.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-slate-300 bg-white p-12 text-center">
          <Package className="mx-auto mb-3 h-8 w-8 text-slate-300" />
          <p className="text-sm font-semibold text-slate-700">No containers generated for the current filter.</p>
          <p className="mt-1 text-xs text-slate-500">
            Try expanding the Recent Goods window, switching to All Balance, or selecting another warehouse.
          </p>
        </div>
      ) : (
        <div className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm">
          {/* Sleek Container Tabs */}
          <div className="flex items-center gap-1.5 overflow-x-auto border-b border-slate-200 bg-slate-50/70 px-4 py-2.5">
            {plan.containers.map((c, idx) => {
              const active = idx === activeContainerIdx;
              return (
                <button
                  key={c.container_no}
                  type="button"
                  onClick={() => setActiveContainerIdx(idx)}
                  className={`group shrink-0 rounded-xl border px-3.5 py-2 text-left transition ${
                    active
                      ? 'border-indigo-600 bg-white shadow-sm ring-1 ring-indigo-600/20'
                      : 'border-slate-200 bg-white/60 hover:border-slate-300 hover:bg-white'
                  }`}
                >
                  <div className="flex items-center gap-2">
                    <span className={`text-xs font-bold ${active ? 'text-indigo-700' : 'text-slate-800'}`}>
                      {c.container_no}
                    </span>
                    <span
                      className={`rounded px-1.5 py-0.5 text-[10px] font-semibold ${
                        c.symmetry_status === 'OPTIMAL_68_CBM'
                          ? 'bg-emerald-50 text-emerald-700'
                          : 'bg-slate-100 text-slate-600'
                      }`}
                    >
                      {c.total_cbm.toFixed(1)} m³
                    </span>
                  </div>
                  <div className="mt-1 flex items-center gap-2 text-[10px] text-slate-500">
                    <span>{(c.total_weight_kg / 1000).toFixed(1)}T</span>
                    <span>·</span>
                    <span>{c.total_cartons} CTN</span>
                    <span>·</span>
                    <span>{c.item_count} lots</span>
                  </div>
                </button>
              );
            })}
          </div>

          {/* Active Container Action & Metrics Header */}
          {activeContainer && (
            <>
              <div className="flex flex-col gap-3 border-b border-slate-200 p-4 lg:flex-row lg:items-center lg:justify-between">
                <div className="space-y-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <h3 className="text-base font-bold text-slate-900">{activeContainer.container_no}</h3>
                    <span className="rounded-md bg-slate-100 px-2 py-0.5 text-[11px] font-semibold text-slate-700">
                      {activeContainer.warehouse}
                    </span>
                    <span className="text-xs font-medium text-slate-500">
                      {activeContainer.total_cbm.toFixed(2)} / {activeContainer.target_cbm} m³ ({activeContainer.cbm_utilization_pct}%)
                    </span>
                    <span className="text-slate-300">|</span>
                    <span className="text-xs font-medium text-slate-500">
                      {Math.round(activeContainer.total_weight_kg).toLocaleString()} / {activeContainer.max_weight_kg.toLocaleString()} kg (
                      {activeContainer.weight_utilization_pct}%)
                    </span>
                    <span className="text-slate-300">|</span>
                    <span className="text-xs font-medium text-slate-500">
                      {activeContainer.total_cartons.toLocaleString()} CTN
                    </span>
                  </div>

                  {/* Clean Thin Safe -> Moderate -> Risky Bar */}
                  <div className="flex flex-wrap items-center gap-3">
                    <div className="flex h-2 w-56 overflow-hidden rounded-full bg-slate-100">
                      <div style={{ width: `${activeContainer.safe_cbm_pct}%` }} className="bg-emerald-500" />
                      <div style={{ width: `${activeContainer.moderate_cbm_pct}%` }} className="bg-amber-400" />
                      <div style={{ width: `${activeContainer.high_risk_cbm_pct}%` }} className="bg-rose-500" />
                    </div>
                    <div className="flex items-center gap-3 text-[11px] text-slate-600">
                      <span className="inline-flex items-center gap-1">
                        <span className="h-2 w-2 rounded-full bg-emerald-500" />
                        Safe {activeContainer.safe_cbm_pct}%
                      </span>
                      <span className="inline-flex items-center gap-1">
                        <span className="h-2 w-2 rounded-full bg-amber-400" />
                        Mod {activeContainer.moderate_cbm_pct}%
                      </span>
                      <span className="inline-flex items-center gap-1">
                        <span className="h-2 w-2 rounded-full bg-rose-500" />
                        Risk {activeContainer.high_risk_cbm_pct}%
                      </span>
                    </div>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <div className="relative">
                    <Search className="pointer-events-none absolute left-2.5 top-2 h-3.5 w-3.5 text-slate-400" />
                    <input
                      type="text"
                      value={tableSearch}
                      onChange={(e) => setTableSearch(e.target.value)}
                      placeholder="Filter rows..."
                      className="h-8 w-40 rounded-lg border border-slate-200 bg-slate-50 pl-8 pr-2.5 text-xs focus:border-indigo-500 focus:bg-white focus:outline-none"
                    />
                  </div>
                  {!readOnly && (
                    <button
                      type="button"
                      disabled={busyFreezeId === activeContainer.container_no}
                      onClick={() => handleDirectFreezeContainer(activeContainer)}
                      className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-amber-500 px-3 text-xs font-semibold text-white shadow-sm transition hover:bg-amber-600 disabled:opacity-50"
                    >
                      <Lock className="h-3.5 w-3.5" />
                      {busyFreezeId === activeContainer.container_no ? 'Freezing...' : 'Freeze for China'}
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => handleExportWorkbook(activeContainer)}
                    className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                  >
                    <Download className="h-3.5 w-3.5" />
                    .xlsx
                  </button>
                  {onSendPlanToClearance && (
                    <button
                      type="button"
                      onClick={() => handleSendToClearance(activeContainer)}
                      className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-emerald-600 px-3 text-xs font-semibold text-white hover:bg-emerald-700"
                    >
                      <Send className="h-3.5 w-3.5" />
                      PL / CI
                    </button>
                  )}
                </div>
              </div>

              {/* ULTRA-CLEAN LOADING MANIFEST TABLE */}
              <div className="overflow-x-auto">
                <table className="w-full min-w-[1160px] border-collapse text-left text-xs">
                  <thead>
                    <tr className="border-b border-slate-200 bg-slate-50 text-[10px] font-semibold uppercase tracking-wider text-slate-500">
                      <th rowSpan={2} className="w-24 px-3 py-2.5">Zone</th>
                      <th rowSpan={2} className="px-3 py-2.5">Receipt & Date</th>
                      <th rowSpan={2} className="px-3 py-2.5">Main / Sub Marka</th>
                      <th rowSpan={2} className="px-3 py-2.5">Item & Description</th>
                      <th colSpan={3} className="border-x border-slate-200 bg-indigo-50/50 px-3 py-1.5 text-center text-indigo-700">
                        Loading to Container
                      </th>
                      <th colSpan={3} className="border-r border-slate-200 bg-slate-100/70 px-3 py-1.5 text-center text-slate-600">
                        Received in WH
                      </th>
                      <th rowSpan={2} className="px-3 py-2.5">Why Loading</th>
                      <th rowSpan={2} className="px-3 py-2.5">Document / BIS</th>
                      <th rowSpan={2} className="px-3 py-2.5">Other Remarks</th>
                    </tr>
                    <tr className="border-b border-slate-200 bg-slate-50 text-[10px] font-semibold uppercase tracking-wider text-slate-500">
                      <th className="border-l border-slate-200 bg-indigo-50/30 px-2.5 py-1.5 text-right text-indigo-700">CTN</th>
                      <th className="bg-indigo-50/30 px-2.5 py-1.5 text-right text-indigo-700">CBM</th>
                      <th className="border-r border-slate-200 bg-indigo-50/30 px-2.5 py-1.5 text-right text-indigo-700">KG</th>
                      <th className="px-2.5 py-1.5 text-right">CTN</th>
                      <th className="px-2.5 py-1.5 text-right">CBM</th>
                      <th className="border-r border-slate-200 px-2.5 py-1.5 text-right">KG</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {filteredManifestRows.map((row) => {
                      const accentBar =
                        row.risk_tier === 'SAFE'
                          ? 'border-l-[3px] border-l-emerald-500'
                          : row.risk_tier === 'MODERATE'
                            ? 'border-l-[3px] border-l-amber-400'
                            : 'border-l-[3px] border-l-rose-500';
                      const zonePill =
                        row.risk_tier === 'SAFE'
                          ? 'bg-emerald-50 text-emerald-700'
                          : row.risk_tier === 'MODERATE'
                            ? 'bg-amber-50 text-amber-700'
                            : 'bg-rose-50 text-rose-700';

                      return (
                        <tr key={`${row.receipt_id}-${row.sequence_no}`} className={`${accentBar} hover:bg-slate-50/80`}>
                          <td className="px-3 py-2.5 align-top">
                            <span className={`inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[10px] font-semibold ${zonePill}`}>
                              #{row.sequence_no} {row.zone === 'FRONT_SAFE' ? 'Safe' : row.zone === 'MID_MODERATE' ? 'Mid' : 'Door'}
                            </span>
                          </td>
                          <td className="px-3 py-2.5 align-top">
                            <div className="font-semibold text-slate-900">{row.receipt}</div>
                            <div className="text-[11px] text-slate-400">{row.date || '-'}</div>
                            {row.mandatory_included && (
                              <span className="mt-0.5 inline-block rounded bg-indigo-50 px-1.5 py-0.5 text-[9px] font-semibold text-indigo-700">
                                Mandatory
                              </span>
                            )}
                          </td>
                          <td className="px-3 py-2.5 align-top">
                            <div className="font-medium text-slate-800">{row.main_marka || '-'}</div>
                            {row.sub_marka && <div className="text-[11px] text-slate-400">{row.sub_marka}</div>}
                          </td>
                          <td className="max-w-[220px] px-3 py-2.5 align-top">
                            <div className="font-medium text-slate-900">{row.english || row.commodity}</div>
                            {row.customer_description && row.customer_description !== (row.english || row.commodity) && (
                              <div className="mt-0.5 text-[11px] text-slate-500 line-clamp-2">{row.customer_description}</div>
                            )}
                            {row.is_partial_split && (
                              <span className="mt-1 inline-block rounded bg-amber-50 px-1.5 py-0.5 text-[10px] font-medium text-amber-700">
                                Exception Split
                              </span>
                            )}
                          </td>
                          <td className="border-l border-slate-100 bg-indigo-50/15 px-2.5 py-2.5 text-right align-top font-semibold tabular-nums text-slate-900">
                            {row.loaded_cartons}
                          </td>
                          <td className="bg-indigo-50/15 px-2.5 py-2.5 text-right align-top font-semibold tabular-nums text-indigo-700">
                            {row.loaded_cbm.toFixed(2)}
                          </td>
                          <td className="border-r border-slate-100 bg-indigo-50/15 px-2.5 py-2.5 text-right align-top font-medium tabular-nums text-slate-700">
                            {Math.round(row.loaded_weight_kg).toLocaleString()}
                          </td>
                          <td className="px-2.5 py-2.5 text-right align-top tabular-nums text-slate-500">
                            {row.received_cartons ?? row.available_cartons}
                          </td>
                          <td className="px-2.5 py-2.5 text-right align-top tabular-nums text-slate-500">
                            {(row.received_cbm ?? row.available_cbm).toFixed(2)}
                          </td>
                          <td className="border-r border-slate-100 px-2.5 py-2.5 text-right align-top tabular-nums text-slate-500">
                            {Math.round(row.received_weight_kg ?? row.available_weight_kg).toLocaleString()}
                          </td>
                          <td className="max-w-[180px] px-3 py-2.5 align-top text-[11px] text-slate-600">
                            {row.why_loading || '-'}
                          </td>
                          <td className="max-w-[200px] px-3 py-2.5 align-top text-[11px] text-slate-600">
                            {row.bis_required && (
                              <span className="mr-1 inline-block rounded bg-rose-50 px-1.5 py-0.5 text-[10px] font-semibold text-rose-700">
                                BIS
                              </span>
                            )}
                            {row.hsn_code && (
                              <span className="mr-1 font-mono text-[10px] text-slate-500">HSN {row.hsn_code}</span>
                            )}
                            <div className="mt-0.5 line-clamp-2 text-[11px] text-slate-500">{row.document_remarks || '-'}</div>
                          </td>
                          <td className="max-w-[180px] px-3 py-2.5 align-top text-[11px] text-slate-500">
                            <div className="line-clamp-2">{row.other_remarks || row.why_risky || '-'}</div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </>
          )}
        </div>
      )}

      {/* 6. COLLAPSIBLE UNASSIGNED WAREHOUSE STOCK */}
      {plan && plan.unassigned_warehouse_goods.length > 0 && (
        <div className="rounded-2xl border border-slate-200 bg-white shadow-sm">
          <button
            type="button"
            onClick={() => setShowUnassigned((v) => !v)}
            className="flex w-full items-center justify-between px-4 py-3 text-left"
          >
            <div className="flex items-center gap-2">
              <Layers className="h-4 w-4 text-slate-400" />
              <span className="text-xs font-semibold text-slate-700">
                Unassigned Warehouse Balance ({plan.unassigned_warehouse_goods.length} receipts •{' '}
                {plan.summary.total_unassigned_cbm.toFixed(1)} m³)
              </span>
            </div>
            {showUnassigned ? (
              <ChevronUp className="h-4 w-4 text-slate-400" />
            ) : (
              <ChevronDown className="h-4 w-4 text-slate-400" />
            )}
          </button>
          {showUnassigned && (
            <div className="overflow-x-auto border-t border-slate-100">
              <table className="w-full text-left text-xs">
                <thead className="bg-slate-50 text-[10px] font-semibold uppercase tracking-wider text-slate-500">
                  <tr>
                    <th className="px-3 py-2">WH</th>
                    <th className="px-3 py-2">Receipt</th>
                    <th className="px-3 py-2">Date</th>
                    <th className="px-3 py-2">Marka</th>
                    <th className="px-3 py-2">Item</th>
                    <th className="px-3 py-2 text-right">CTN</th>
                    <th className="px-3 py-2 text-right">CBM</th>
                    <th className="px-3 py-2 text-right">Weight</th>
                    <th className="px-3 py-2">Status</th>
                    <th className="px-3 py-2 text-right">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {plan.unassigned_warehouse_goods.map((u, idx) => (
                    <tr key={`${u.receipt_id}-${idx}`} className="hover:bg-slate-50">
                      <td className="px-3 py-2 font-medium text-slate-700">{u.warehouse}</td>
                      <td className="px-3 py-2 font-semibold text-slate-900">{u.receipt}</td>
                      <td className="px-3 py-2 text-slate-500">{u.date || '-'}</td>
                      <td className="px-3 py-2 text-slate-700">{u.main_marka || '-'}</td>
                      <td className="max-w-[200px] truncate px-3 py-2 text-slate-700">{u.english || u.commodity}</td>
                      <td className="px-3 py-2 text-right tabular-nums">{u.remaining_cartons}</td>
                      <td className="px-3 py-2 text-right tabular-nums">{u.remaining_cbm.toFixed(2)}</td>
                      <td className="px-3 py-2 text-right tabular-nums">{Math.round(u.remaining_weight_kg)}</td>
                      <td className="px-3 py-2 text-[11px] text-slate-500">{u.reason}</td>
                      <td className="px-3 py-2 text-right">
                        <button
                          type="button"
                          onClick={() => {
                            const nextInc = Array.from(new Set([...includeReceipts, u.receipt.toUpperCase()]));
                            const nextExc = excludeReceipts.filter((x) => x !== u.receipt.toUpperCase());
                            setIncludeReceipts(nextInc);
                            setExcludeReceipts(nextExc);
                            handleGeneratePlan({ include: nextInc, exclude: nextExc });
                          }}
                          className="rounded-md bg-indigo-50 px-2 py-1 text-[11px] font-semibold text-indigo-700 hover:bg-indigo-100"
                        >
                          + Include
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* 7. MODAL: UPLOAD FINAL PLAN TO FREEZE (.xlsx) */}
      {showUploadFreezeModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/45 p-4 backdrop-blur-sm">
          <div className="w-full max-w-lg rounded-2xl border border-slate-200 bg-white p-6 shadow-xl">
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-2.5">
                <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-amber-100 text-amber-700">
                  <FileSpreadsheet className="h-5 w-5" />
                </div>
                <div>
                  <h3 className="text-base font-bold text-slate-900">Upload & Freeze Final Loading Plan</h3>
                  <p className="text-xs text-slate-500">
                    Upload your finalized Excel before sending to China — all receipts inside will be locked out of the next optimization.
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setShowUploadFreezeModal(false)}
                className="rounded-lg p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-600"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <form onSubmit={handleUploadFreezeSubmit} className="mt-5 space-y-4">
              <div>
                <label className="block text-xs font-semibold text-slate-700">Finalized Loading Plan (.xlsx / .xls / .csv)</label>
                <div
                  onClick={() => fileInputRef.current?.click()}
                  className="mt-1.5 flex cursor-pointer flex-col items-center justify-center rounded-xl border-2 border-dashed border-slate-300 bg-slate-50 px-4 py-6 text-center transition hover:border-amber-400 hover:bg-amber-50/30"
                >
                  <Upload className="mb-2 h-6 w-6 text-slate-400" />
                  <span className="text-xs font-semibold text-slate-700">
                    {uploadFile ? uploadFile.name : 'Click to choose your finalized Excel loading plan'}
                  </span>
                  <span className="mt-0.5 text-[11px] text-slate-400">
                    Auto-reads Receipt No., Loading CTN, Loading CBM, Loading Weight & Warehouse
                  </span>
                  <input
                    ref={fileInputRef}
                    type="file"
                    accept=".xlsx,.xls,.csv"
                    className="hidden"
                    onChange={(e) => {
                      const f = e.target.files?.[0] || null;
                      setUploadFile(f);
                      if (f && !uploadPlanName) {
                        setUploadPlanName(f.name.replace(/\.(xlsx|xls|csv)$/i, ''));
                      }
                    }}
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label className="block text-xs font-semibold text-slate-700">Plan Name</label>
                  <input
                    type="text"
                    value={uploadPlanName}
                    onChange={(e) => setUploadPlanName(e.target.value)}
                    placeholder="e.g. RS-21 Final Plan 10-Dec"
                    className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-2 text-xs text-slate-900 focus:border-indigo-500 focus:outline-none"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700">Warehouse (optional)</label>
                  <select
                    value={uploadWarehouse}
                    onChange={(e) => setUploadWarehouse(e.target.value)}
                    className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-2 text-xs text-slate-900 focus:border-indigo-500 focus:outline-none"
                  >
                    <option value="">Auto-detect from sheet</option>
                    {availableWarehouses.map((w) => (
                      <option key={w} value={w}>
                        {w}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700">Notes (optional)</label>
                <input
                  type="text"
                  value={uploadNotes}
                  onChange={(e) => setUploadNotes(e.target.value)}
                  placeholder="e.g. Sent to Guangzhou team for loading on Friday"
                  className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-2 text-xs text-slate-900 focus:border-indigo-500 focus:outline-none"
                />
              </div>

              <div className="flex items-center justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setShowUploadFreezeModal(false)}
                  className="rounded-xl border border-slate-200 px-4 py-2 text-xs font-semibold text-slate-600 hover:bg-slate-50"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={!uploadFile || uploadingFreeze}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-amber-500 px-4 py-2 text-xs font-semibold text-white shadow-sm hover:bg-amber-600 disabled:opacity-50"
                >
                  {uploadingFreeze ? <RefreshCw className="h-3.5 w-3.5 animate-spin" /> : <Lock className="h-3.5 w-3.5" />}
                  {uploadingFreeze ? 'Freezing & Re-Optimizing...' : 'Freeze Plan for China'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
