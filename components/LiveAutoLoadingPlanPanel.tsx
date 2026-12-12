'use client';

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowDown,
  ArrowLeftRight,
  ArrowUp,
  Ban,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Download,
  Edit3,
  Eye,
  FileSpreadsheet,
  Filter,
  GripVertical,
  Layers,
  Lock,
  Package,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  Send,
  ShieldAlert,
  SlidersHorizontal,
  Sparkles,
  Star,
  Unlock,
  Upload,
  X,
} from 'lucide-react';
import MlParameterRulerScales, { MlRulerParameters } from '@/components/MlParameterRulerScales';
import ReceiptHistoryModal, { type PlanAllocationSummary } from '@/components/ReceiptHistoryModal';
import StockBalanceMlExceptionReport from '@/components/StockBalanceMlExceptionReport';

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
  ai_clearance_summary?: string;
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

interface UnverifiedStockOption {
  receipt_id: string;
  receipt: string;
  warehouse: string;
  party: string;
  main_marka: string;
  commodity: string;
  date: string;
  cartons: number;
  cbm: number;
  weight_kg: number;
  china_cartons?: number | null;
  china_cbm?: number | null;
  china_weight_kg?: number | null;
  china_status?: string;
  db_cartons?: number;
  db_cbm?: number;
  db_weight_kg?: number;
  diff_cartons?: number | null;
  diff_cbm?: number | null;
  diff_weight_kg?: number | null;
  reason: string;
  mismatch_id?: string;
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

interface ChinaVsDbExceptionItem {
  id: string;
  source: 'CHINA_PORTAL_MISMATCH' | 'CHINA_DISPATCHED_DB_OPEN' | 'DB_LOADED_CHINA_OPEN' | 'INVENTORY_BALANCE_VARIANCE';
  severity: 'CRITICAL' | 'WARNING';
  receipt: string;
  warehouse: string;
  main_marka: string;
  commodity: string;
  exception_type: string;
  china_status: string;
  china_balance: string;
  db_status: string;
  db_balance: string;
  diff_summary: string;
  blocked_from_loading: boolean;
  mismatch_id?: string;
  detected_at: string;
}

interface ChinaSyncAuditReport {
  last_sync_at: string | null;
  minutes_since_sync: number | null;
  is_stale: boolean;
  total_exceptions: number;
  critical_count: number;
  warning_count: number;
  exceptions: ChinaVsDbExceptionItem[];
}

interface LivePlanPayload {
  plan_key: string;
  trigger_source: string;
  computed_at: string;
  target_cbm: number;
  max_weight_kg: number;
  strict_target_cbm?: boolean;
  only_safe_containers?: boolean;
  safe_containers_count?: number;
  goods_order_mode?: 'LIFO_RECENT' | 'BALANCED' | 'FIFO_OLDEST';
  recent_days_only?: number;
  china_synced_only?: boolean;
  include_rnf_receipts?: boolean;
  include_receipts: string[];
  exclude_receipts: string[];
  include_markas?: string[];
  exclude_markas?: string[];
  container_overrides?: Array<{
    container_no?: string;
    warehouse?: string;
    container_slot: number;
    target_cbm?: number;
    max_weight_kg?: number;
    min_safe_pct?: number;
    human_suggestion?: string;
  }>;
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
  spaceWeightRatioPct: 50,
  fifoSpeedPriorityPct: 70,
  riskCapPct: 20,
  fastCustomerPct: 35,
  spaceUtilizationPct: 100,
  weightUtilizationPct: 98,
  targetDensityKgPerCbm: 411,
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

/**
 * Clean & translate raw Chinese warehouse remarks (e.g. "何/11托" -> "11 Pallets", "特" -> "Special Handling",
 * strip meaningless 1-char staff surnames like "管", "方", "何") into readable English remarks.
 */
function formatWarehouseRemarkEnglish(raw?: string): string {
  const s = String(raw || '').trim();
  if (!s) return '';
  // Skip standalone single Chinese staff surname/initial characters
  if (/^[管方何王李张刘陈杨黄赵周吴徐孙胡朱高林郭马罗梁宋郑谢韩唐冯于董萧程曹袁邓许傅沈曾彭吕苏卢蒋蔡贾丁魏薛叶阎余潘杜戴夏钟汪田任姜范方石姚谭廖邹熊金陆郝孔白崔康毛邱秦江史顾侯邵孟龙万段雷钱汤尹黎易常武乔贺赖龚文]$/.test(s)) {
    return '';
  }
  let out = s
    .replace(/([0-9]+)\s*托(?:盘)?/g, '$1 Pallets')
    .replace(/托盘|托/g, 'Pallet')
    .replace(/木箱/g, 'Wooden Case')
    .replace(/木架/g, 'Wooden Frame')
    .replace(/易碎/g, 'Fragile')
    .replace(/带电|含电/g, 'Contains Battery')
    .replace(/带磁/g, 'Magnetic')
    .replace(/液体/g, 'Liquid')
    .replace(/粉末/g, 'Powder')
    .replace(/急货|加急|急/g, 'Urgent')
    .replace(/特货|特/g, 'Special Cargo')
    .replace(/散货/g, 'Loose Cargo')
    .replace(/拼箱/g, 'LCL Consolidated')
    .replace(/重货/g, 'Heavy Cargo')
    .replace(/泡货/g, 'Light/Bulky Cargo')
    .replace(/查验/g, 'Inspection')
    .replace(/已出库|出库/g, 'Dispatched')
    .replace(/压货/g, 'Hold')
    .replace(/^[管方何王李张刘陈杨黄赵周吴徐孙]\s*[/\\-]\s*/, '')
    .trim();
  // If nothing meaningful remains after stripping single Chinese surname/slashes
  if (!out || /^[/\\\-.\s]+$/.test(out)) return '';
  return out;
}

export default function LiveAutoLoadingPlanPanel({
  readOnly = false,
  onSendPlanToClearance,
}: LiveAutoLoadingPlanPanelProps) {
  const [plan, setPlan] = useState<LivePlanPayload | null>(null);
  const [availableReceipts, setAvailableReceipts] = useState<AvailableReceiptOption[]>([]);
  const [unverifiedReceipts, setUnverifiedReceipts] = useState<UnverifiedStockOption[]>([]);
  const [availableWarehouses, setAvailableWarehouses] = useState<string[]>([]);
  const [warehouseTotals, setWarehouseTotals] = useState<WarehouseStockSummary[]>([]);
  const [diagnostics, setDiagnostics] = useState<StockDiagnostics | null>(null);
  const [frozenPlans, setFrozenPlans] = useState<FrozenPlanRecord[]>([]);
  const [chinaAudit, setChinaAudit] = useState<ChinaSyncAuditReport | null>(null);
  const [syncingChina, setSyncingChina] = useState(false);
  const [showChinaExceptions, setShowChinaExceptions] = useState(false);
  const [unverifiedPartyFilter, setUnverifiedPartyFilter] = useState<string>('ALL');
  const [unverifiedWhFilter, setUnverifiedWhFilter] = useState<string>('ALL');
  const [unverifiedReasonFilter, setUnverifiedReasonFilter] = useState<string>('ALL');
  const [unverifiedSearch, setUnverifiedSearch] = useState<string>('');
  const [editingUnverified, setEditingUnverified] = useState<{
    receipt: string;
    cartons: number;
    cbm: number;
    weight_kg: number;
  } | null>(null);
  const [resolvingReceipt, setResolvingReceipt] = useState<string | null>(null);
  const [historyModalTarget, setHistoryModalTarget] = useState<{
    receipt: string;
    warehouse?: string;
    receiptId?: string;
    splitKey?: string;
  } | null>(null);
  const [planViewMode, setPlanViewMode] = useState<'plan' | 'exceptions'>('plan');
  const [runningPrePlanAudit, setRunningPrePlanAudit] = useState(false);
  const [prePlanAudit, setPrePlanAudit] = useState<{
    auditedAt: string;
    verifiedCount: number;
    exceptionCount: number;
    verifiedCbm: number;
    exceptionCbm: number;
    modelAccuracyPct: number;
  } | null>(null);
  const autoChinaSyncTriggeredRef = useRef(false);

  // Core directly-adjustable optimizer parameters
  const [selectedWarehouses, setSelectedWarehouses] = useState<string[]>([]);
  const [mixWarehouses, setMixWarehouses] = useState(false);
  const [targetCbm, setTargetCbm] = useState<number>(68.0);
  const [maxWeightKg, setMaxWeightKg] = useState<number>(28000);
  const [strictTargetCbm, setStrictTargetCbm] = useState<boolean>(true);
  const [onlySafeContainers, setOnlySafeContainers] = useState<boolean>(false);
  const [safeContainersCount, setSafeContainersCount] = useState<number>(0);
  const [goodsOrderMode, setGoodsOrderMode] = useState<'LIFO_RECENT' | 'BALANCED' | 'FIFO_OLDEST'>('LIFO_RECENT');
  const [recentDaysOnly, setRecentDaysOnly] = useState<number>(0);
  const [chinaSyncedOnly, setChinaSyncedOnly] = useState<boolean>(true);
  const [includeRnfReceipts, setIncludeRnfReceipts] = useState<boolean>(false);
  const [splitMode, setSplitMode] = useState<'EXCEPTION_ONLY' | 'NO_SPLIT' | 'ALLOW_SPLIT'>('EXCEPTION_ONLY');
  const [containerCountInput, setContainerCountInput] = useState<number>(0);
  const [includeReceipts, setIncludeReceipts] = useState<string[]>([]);
  const [excludeReceipts, setExcludeReceipts] = useState<string[]>([]);
  const [includeMarkas, setIncludeMarkas] = useState<string[]>([]);
  const [excludeMarkas, setExcludeMarkas] = useState<string[]>([]);
  const [rulers, setRulers] = useState<MlRulerParameters>(DEFAULT_RULERS);
  const [containerOverrides, setContainerOverrides] = useState<
    Record<
      string,
      {
        container_no: string;
        warehouse: string;
        container_slot: number;
        target_cbm: number;
        max_weight_kg: number;
        min_safe_pct: number;
        human_suggestion: string;
      }
    >
  >({});
  const [compulsoryReceiptPick, setCompulsoryReceiptPick] = useState<string>('');
  const [showGlobalDefaults, setShowGlobalDefaults] = useState<boolean>(false);
  const [simple68Mode, setSimple68Mode] = useState<boolean>(true);

  // UI state
  const [loading, setLoading] = useState(true);
  const [generating, setGenerating] = useState(false);
  const [busyFreezeId, setBusyFreezeId] = useState<string | null>(null);
  // -1 = ALL Containers view, >= 0 = specific container tab index
  const [activeContainerIdx, setActiveContainerIdx] = useState<number>(-1);
  const [editMode, setEditMode] = useState<boolean>(true);
  const [savingArrangement, setSavingArrangement] = useState(false);
  const [selectedRowKeys, setSelectedRowKeys] = useState<string[]>([]);
  const [expandedDocKey, setExpandedDocKey] = useState<string | null>(null);
  const [inspectComplianceRow, setInspectComplianceRow] = useState<LoadingSequenceItem | null>(null);
  const [bulkMoveTarget, setBulkMoveTarget] = useState<string>('');
  const [dragInfo, setDragInfo] = useState<{ containerNo: string; itemIdx: number } | null>(null);
  const [manualPins, setManualPins] = useState<
    Record<string, { receipt: string; warehouse: string; container_slot: number; loaded_cartons?: number }>
  >({});
  const [error, setError] = useState<string | null>(null);
  const [balanceWarnings, setBalanceWarnings] = useState<string[]>([]);
  const [toast, setToast] = useState<string | null>(null);
  const [tableSearch, setTableSearch] = useState('');
  const [tableRiskFilter, setTableRiskFilter] = useState<'ALL' | 'SAFE' | 'MODERATE' | 'HIGH_RISK'>('ALL');
  const [tableBisFilter, setTableBisFilter] = useState<'ALL' | 'BIS' | 'NO_BIS'>('ALL');
  const [tableMarkaFilter, setTableMarkaFilter] = useState<string>('ALL');
  const [showOtherDescription, setShowOtherDescription] = useState<boolean>(false);

  // Clean collapsible drawers
  const [showReceiptOverrides, setShowReceiptOverrides] = useState(false);
  const [overrideTab, setOverrideTab] = useState<'receipts' | 'markas'>('receipts');
  const [overrideSearch, setOverrideSearch] = useState('');
  const [showRulers, setShowRulers] = useState(false);
  const [showUnassigned, setShowUnassigned] = useState(true);
  const [unassignedSearch, setUnassignedSearch] = useState('');
  const [unassignedWhFilter, setUnassignedWhFilter] = useState<string>('ALL');
  const [unassignedMarkaFilter, setUnassignedMarkaFilter] = useState<string>('ALL');
  const unassignedSectionRef = useRef<HTMLDivElement | null>(null);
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
    setUnverifiedReceipts(Array.isArray(data.unverified_receipts) ? data.unverified_receipts : []);
    setAvailableWarehouses(Array.isArray(data.available_warehouses) ? data.available_warehouses : []);
    setWarehouseTotals(Array.isArray(data.warehouse_totals) ? data.warehouse_totals : []);
    setDiagnostics(data.stock_diagnostics || p?.stock_diagnostics || null);
    setFrozenPlans(Array.isArray(data.frozen_plans) ? data.frozen_plans : []);
    if (data.china_sync_audit) {
      setChinaAudit(data.china_sync_audit);
    }
    if (p) {
      setIncludeReceipts(p.include_receipts || []);
      setExcludeReceipts(p.exclude_receipts || []);
      setIncludeMarkas(p.include_markas || []);
      setExcludeMarkas(p.exclude_markas || []);
      setSelectedWarehouses(p.warehouse_filter || []);
      setMixWarehouses(Boolean(p.mix_warehouses));
      if (p.split_mode) setSplitMode(p.split_mode);
      if (Number(p.target_cbm) > 0) setTargetCbm(Number(p.target_cbm));
      if (Number(p.max_weight_kg) > 0) setMaxWeightKg(Number(p.max_weight_kg));
      if (p.strict_target_cbm !== undefined) setStrictTargetCbm(Boolean(p.strict_target_cbm));
      if (p.only_safe_containers !== undefined) setOnlySafeContainers(Boolean(p.only_safe_containers));
      if (p.safe_containers_count !== undefined) setSafeContainersCount(Number(p.safe_containers_count || 0));
      if (p.goods_order_mode) setGoodsOrderMode(p.goods_order_mode);
      if (p.recent_days_only !== undefined) setRecentDaysOnly(Number(p.recent_days_only || 0));
      if (p.china_synced_only !== undefined) setChinaSyncedOnly(Boolean(p.china_synced_only));
      if (p.include_rnf_receipts !== undefined) setIncludeRnfReceipts(Boolean(p.include_rnf_receipts));
      if (Array.isArray(p.container_overrides)) {
        const map: Record<string, {
          container_no: string;
          warehouse: string;
          container_slot: number;
          target_cbm: number;
          max_weight_kg: number;
          min_safe_pct: number;
          human_suggestion: string;
        }> = {};
        for (const ov of p.container_overrides) {
          if (!ov || !ov.container_no) continue;
          map[ov.container_no] = {
            container_no: ov.container_no,
            warehouse: ov.warehouse || '',
            container_slot: Number(ov.container_slot || 1),
            target_cbm: Number(ov.target_cbm ?? p.target_cbm ?? 68),
            max_weight_kg: Number(ov.max_weight_kg ?? p.max_weight_kg ?? 28000),
            min_safe_pct: Number(ov.min_safe_pct ?? 80),
            human_suggestion: String(ov.human_suggestion || ''),
          };
        }
        setContainerOverrides(map);
      }
    }
    setSelectedRowKeys([]);
    setActiveContainerIdx((prev) => {
      const len = p?.containers?.length || 0;
      const hasBal = (p?.unassigned_warehouse_goods?.length || 0) > 0;
      if (len === 0 && hasBal) return -2;
      if (prev === -2) return hasBal ? -2 : -1;
      if (prev === -1) return -1;
      if (len === 0) return -1;
      return Math.min(prev, len - 1);
    });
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

  const handleSyncChinaWarehouse = useCallback(
    async (silent = false) => {
      setSyncingChina(true);
      if (!silent) setError(null);
      try {
        const res = await fetch('/api/loading-plan/china-sync', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'sync_all', days_back: 21 }),
        });
        const data = await res.json();
        if (!res.ok || !data.success) throw new Error(data.error || 'China Warehouse sync failed');
        hydrateResponse(data);
        if (data.message) showToast(data.message);
      } catch (err: any) {
        if (!silent) setError(err?.message || 'Failed to sync China Warehouse status');
      } finally {
        setSyncingChina(false);
      }
    },
    [hydrateResponse, showToast]
  );

  const handleUpdateAndVerifyReceipt = async () => {
    if (!editingUnverified || readOnly) return;
    setResolvingReceipt(editingUnverified.receipt);
    setError(null);
    try {
      const res = await fetch('/api/loading-plan/china-sync', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'update_and_verify_receipt',
          receipt: editingUnverified.receipt,
          cartons: editingUnverified.cartons,
          cbm: editingUnverified.cbm,
          weight_kg: editingUnverified.weight_kg,
        }),
      });
      const data = await res.json();
      if (!res.ok || !data.success) throw new Error(data.error || 'Failed to update receipt');
      hydrateResponse(data);
      setEditingUnverified(null);
      if (data.message) showToast(data.message);
    } catch (err: any) {
      setError(err?.message || 'Update & verify failed');
    } finally {
      setResolvingReceipt(null);
    }
  };

  const unverifiedParties = useMemo(() => {
    const s = new Set<string>();
    for (const u of unverifiedReceipts) {
      const p = (u.main_marka || u.party || '').trim();
      if (p) s.add(p);
    }
    return Array.from(s).sort((a, b) => a.localeCompare(b));
  }, [unverifiedReceipts]);

  const unverifiedReasons = useMemo(() => {
    const s = new Set<string>();
    for (const u of unverifiedReceipts) {
      if (u.reason) s.add(u.reason);
    }
    return Array.from(s).sort();
  }, [unverifiedReceipts]);

  const filteredUnverifiedReceipts = useMemo(() => {
    const q = unverifiedSearch.trim().toLowerCase();
    return unverifiedReceipts.filter((u) => {
      if (unverifiedWhFilter !== 'ALL' && u.warehouse !== unverifiedWhFilter) return false;
      const pLabel = (u.main_marka || u.party || '').trim();
      if (unverifiedPartyFilter !== 'ALL' && pLabel !== unverifiedPartyFilter) return false;
      if (unverifiedReasonFilter !== 'ALL' && u.reason !== unverifiedReasonFilter) return false;
      if (!q) return true;
      return (
        u.receipt.toLowerCase().includes(q) ||
        pLabel.toLowerCase().includes(q) ||
        u.commodity.toLowerCase().includes(q) ||
        u.reason.toLowerCase().includes(q)
      );
    });
  }, [unverifiedReceipts, unverifiedPartyFilter, unverifiedWhFilter, unverifiedReasonFilter, unverifiedSearch]);

  const unverifiedTotals = useMemo(() => {
    let dbCtn = 0;
    let dbCbm = 0;
    let dbKg = 0;
    let syncedDbCtn = 0;
    let syncedDbCbm = 0;
    let syncedDbKg = 0;
    let cnCtn = 0;
    let cnCbm = 0;
    let cnKg = 0;
    let syncedCount = 0;
    for (const u of filteredUnverifiedReceipts) {
      const dCtn = u.db_cartons ?? u.cartons ?? 0;
      const dCbm = u.db_cbm ?? u.cbm ?? 0;
      const dKg = u.db_weight_kg ?? u.weight_kg ?? 0;
      dbCtn += dCtn;
      dbCbm += dCbm;
      dbKg += dKg;
      if (u.china_cartons !== null && u.china_cartons !== undefined) {
        syncedCount++;
        syncedDbCtn += dCtn;
        syncedDbCbm += dCbm;
        syncedDbKg += dKg;
        cnCtn += u.china_cartons;
        cnCbm += u.china_cbm ?? 0;
        cnKg += u.china_weight_kg ?? 0;
      }
    }
    return {
      syncedCount,
      dbCtn: Math.round(dbCtn),
      dbCbm: Math.round(dbCbm * 100) / 100,
      dbKg: Math.round(dbKg),
      syncedDbCtn: Math.round(syncedDbCtn),
      syncedDbCbm: Math.round(syncedDbCbm * 100) / 100,
      syncedDbKg: Math.round(syncedDbKg),
      cnCtn: Math.round(cnCtn),
      cnCbm: Math.round(cnCbm * 100) / 100,
      cnKg: Math.round(cnKg),
      diffCtn: Math.round(cnCtn - syncedDbCtn),
      diffCbm: Math.round((cnCbm - syncedDbCbm) * 100) / 100,
      diffKg: Math.round(cnKg - syncedDbKg),
    };
  }, [filteredUnverifiedReceipts]);

  // Remaining Warehouse Balance (Verified stock NOT included in current optimized Loading Plan)
  const unassignedStats = useMemo(() => {
    const list = plan?.unassigned_warehouse_goods || [];
    let ctn = 0;
    let cbm = 0;
    let kg = 0;
    const whs = new Set<string>();
    const markas = new Set<string>();
    for (const u of list) {
      ctn += Number(u.remaining_cartons || 0);
      cbm += Number(u.remaining_cbm || 0);
      kg += Number(u.remaining_weight_kg || 0);
      if (u.warehouse) whs.add(u.warehouse);
      const m = (u.main_marka || u.party || '').trim();
      if (m) markas.add(m);
    }
    const loadedCtn = Number(plan?.summary.total_assigned_cartons || 0);
    const loadedCbm = Number(plan?.summary.total_assigned_cbm || 0);
    const loadedKg = Number(plan?.summary.total_assigned_weight_kg || 0);
    const loadedReceipts = (plan?.containers || []).reduce((acc, c) => acc + c.loading_sequence.length, 0);
    return {
      count: list.length,
      ctn: Math.round(ctn),
      cbm: Math.round(cbm * 100) / 100,
      kg: Math.round(kg),
      warehouses: Array.from(whs).sort(),
      markas: Array.from(markas).sort((a, b) => a.localeCompare(b)),
      loadedReceipts,
      loadedCtn: Math.round(loadedCtn),
      loadedCbm: Math.round(loadedCbm * 100) / 100,
      loadedKg: Math.round(loadedKg),
      totalAvailReceipts: loadedReceipts + list.length,
      totalAvailCtn: Math.round(loadedCtn + ctn),
      totalAvailCbm: Math.round((loadedCbm + cbm) * 100) / 100,
      totalAvailKg: Math.round(loadedKg + kg),
    };
  }, [plan]);

  const filteredUnassignedGoods = useMemo(() => {
    const list = plan?.unassigned_warehouse_goods || [];
    const q = unassignedSearch.trim().toLowerCase();
    return list
      .map((u, idx) => ({ u, idx }))
      .filter(({ u }) => {
        if (unassignedWhFilter !== 'ALL' && u.warehouse !== unassignedWhFilter) return false;
        const m = (u.main_marka || u.party || '').trim();
        if (unassignedMarkaFilter !== 'ALL' && m !== unassignedMarkaFilter) return false;
        if (!q) return true;
        return (
          u.receipt.toLowerCase().includes(q) ||
          m.toLowerCase().includes(q) ||
          (u.english || u.commodity || '').toLowerCase().includes(q) ||
          (u.warehouse || '').toLowerCase().includes(q) ||
          (u.reason || '').toLowerCase().includes(q)
        );
      });
  }, [plan, unassignedSearch, unassignedWhFilter, unassignedMarkaFilter]);

  const handleAcceptChinaException = async (receipt: string, mismatchId?: string) => {
    if (readOnly) return;
    setResolvingReceipt(receipt);
    setError(null);
    try {
      const res = await fetch('/api/loading-plan/china-sync', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'accept_china', receipt, mismatch_id: mismatchId }),
      });
      const data = await res.json();
      if (!res.ok || !data.success) throw new Error(data.error || 'Failed to accept China status');
      hydrateResponse(data);
      if (data.message) showToast(data.message);
    } catch (err: any) {
      setError(err?.message || 'Reconciliation failed');
    } finally {
      setResolvingReceipt(null);
    }
  };

  const handleAcceptAllChinaDispatched = async () => {
    if (readOnly) return;
    setResolvingReceipt('__ALL_DISPATCHED__');
    setError(null);
    try {
      const res = await fetch('/api/loading-plan/china-sync', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'accept_all_china_dispatched' }),
      });
      const data = await res.json();
      if (!res.ok || !data.success) throw new Error(data.error || 'Batch China sync failed');
      hydrateResponse(data);
      if (data.message) showToast(data.message);
    } catch (err: any) {
      setError(err?.message || 'Batch reconciliation failed');
    } finally {
      setResolvingReceipt(null);
    }
  };

  useEffect(() => {
    fetchLivePlan(false);
  }, [fetchLivePlan]);

  // Automatically check live China Warehouse status when Loading Plan tab opens (if last sync > 10 min ago)
  useEffect(() => {
    if (loading || autoChinaSyncTriggeredRef.current || !chinaAudit) return;
    if (chinaAudit.is_stale) {
      autoChinaSyncTriggeredRef.current = true;
      handleSyncChinaWarehouse(true);
    }
  }, [loading, chinaAudit, handleSyncChinaWarehouse]);

  const buildRequestPayload = useCallback(
    (overrides?: Partial<{
      include: string[];
      exclude: string[];
      includeMarkas: string[];
      excludeMarkas: string[];
      warehouses: string[];
      mix: boolean;
      split: 'EXCEPTION_ONLY' | 'NO_SPLIT' | 'ALLOW_SPLIT';
      containers: number;
      targetCbm: number;
      maxWeightKg: number;
      strictTargetCbm: boolean;
      onlySafeContainers: boolean;
      safeContainersCount: number;
      goodsOrderMode: 'LIFO_RECENT' | 'BALANCED' | 'FIFO_OLDEST';
      recentDaysOnly: number;
      chinaSyncedOnly: boolean;
      includeRnfReceipts: boolean;
      rulers: MlRulerParameters;
      containerOverrides: Array<{
        container_no?: string;
        warehouse?: string;
        container_slot: number;
        target_cbm?: number;
        max_weight_kg?: number;
        min_safe_pct?: number;
        human_suggestion?: string;
      }>;
      pinnedAssignments: Array<{
        receipt: string;
        warehouse?: string;
        container_slot: number;
        loaded_cartons?: number;
      }>;
    }>) => {
      const r = overrides?.rulers ?? rulers;
      const activeOverridesList = overrides?.containerOverrides ?? Object.values(containerOverrides);
      return {
        include_receipts: overrides?.include ?? includeReceipts,
        exclude_receipts: overrides?.exclude ?? excludeReceipts,
        include_markas: overrides?.includeMarkas ?? includeMarkas,
        exclude_markas: overrides?.excludeMarkas ?? excludeMarkas,
        pinned_assignments: overrides?.pinnedAssignments,
        container_overrides: activeOverridesList.length > 0 ? activeOverridesList : undefined,
        warehouse_filter: overrides?.warehouses ?? selectedWarehouses,
        mix_warehouses: overrides?.mix ?? mixWarehouses,
        split_mode: overrides?.split ?? splitMode,
        max_containers: overrides?.containers ?? containerCountInput,
        target_cbm: overrides?.targetCbm ?? targetCbm,
        max_weight_kg: overrides?.maxWeightKg ?? maxWeightKg,
        strict_target_cbm: overrides?.strictTargetCbm ?? strictTargetCbm,
        only_safe_containers: overrides?.onlySafeContainers ?? onlySafeContainers,
        safe_containers_count: overrides?.safeContainersCount ?? safeContainersCount,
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
      includeMarkas,
      excludeMarkas,
      selectedWarehouses,
      mixWarehouses,
      splitMode,
      containerCountInput,
      targetCbm,
      maxWeightKg,
      strictTargetCbm,
      onlySafeContainers,
      safeContainersCount,
      goodsOrderMode,
      recentDaysOnly,
      chinaSyncedOnly,
      includeRnfReceipts,
      containerOverrides,
    ]
  );

  const runPrePlanStockAudit = useCallback(async (showNotification = true) => {
    setRunningPrePlanAudit(true);
    try {
      const res = await fetch('/api/ml/stock-balance-audit', { cache: 'no-store' });
      const data = await res.json();
      if (res.ok && data?.success && data?.report) {
        const t = data.report.totals;
        const verifiedCount = Number(t?.verified_receipts || 0);
        const exceptionCount = Number(t?.exception_receipts || 0);
        const verifiedCbm = Number(t?.synced_db_balance?.cbm || 0);
        const exceptionCbm = Math.max(0, Number(t?.db_balance?.cbm || 0) - verifiedCbm);
        setPrePlanAudit({
          auditedAt: data.report.generated_at || new Date().toISOString(),
          verifiedCount,
          exceptionCount,
          verifiedCbm,
          exceptionCbm,
          modelAccuracyPct: Number(data.report.model_meta?.validation_accuracy_pct || 0),
        });
        if (showNotification) {
          showToast(`Stock Audit Done: ${verifiedCount} Verified, ${exceptionCount} Unverified/Exceptions`);
        }
        return true;
      }
    } catch {
      // Non-blocking fallback
    } finally {
      setRunningPrePlanAudit(false);
    }
    return false;
  }, [showToast]);

  const handleGeneratePlan = async (overrides?: Parameters<typeof buildRequestPayload>[0]) => {
    setGenerating(true);
    setError(null);
    try {
      // Always run Stock Audit BEFORE generating Loading Plan
      await runPrePlanStockAudit(false);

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

  // Stage-2: Freeze ALL planned containers in one click
  const handleFreezeAllPlans = async () => {
    if (readOnly || !plan || plan.containers.length === 0) return;
    setBusyFreezeId('__ALL__');
    setError(null);
    try {
      const res = await fetch('/api/loading-plan/generate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'freeze_all_plans',
          containers: plan.containers,
          ...buildRequestPayload(),
        }),
      });
      const data = await res.json();
      if (!res.ok || !data.success) throw new Error(data.error || 'Failed to freeze all plans');
      hydrateResponse(data);
      showToast(`Frozen all ${plan.containers.length} planned container(s) for China.`);
    } catch (err: any) {
      setError(err?.message || 'Freeze all failed');
    } finally {
      setBusyFreezeId(null);
    }
  };

  const handleResetDefaults = () => {
    setSelectedWarehouses([]);
    setMixWarehouses(false);
    setTargetCbm(68.0);
    setMaxWeightKg(28000);
    setStrictTargetCbm(true);
    setOnlySafeContainers(false);
    setSafeContainersCount(0);
    setGoodsOrderMode('LIFO_RECENT');
    setRecentDaysOnly(0);
    setChinaSyncedOnly(true);
    setIncludeRnfReceipts(false);
    setSplitMode('EXCEPTION_ONLY');
    setContainerCountInput(0);
    setIncludeReceipts([]);
    setExcludeReceipts([]);
    setContainerOverrides({});
    setIncludeMarkas([]);
    setExcludeMarkas([]);
    setRulers(DEFAULT_RULERS);
    handleGeneratePlan({
      include: [],
      exclude: [],
      includeMarkas: [],
      excludeMarkas: [],
      warehouses: [],
      mix: false,
      split: 'EXCEPTION_ONLY',
      containers: 0,
      targetCbm: 68.0,
      maxWeightKg: 28000,
      strictTargetCbm: true,
      onlySafeContainers: false,
      safeContainersCount: 0,
      goodsOrderMode: 'LIFO_RECENT',
      recentDaysOnly: 0,
      chinaSyncedOnly: true,
      includeRnfReceipts: false,
      rulers: DEFAULT_RULERS,
    });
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
    setBalanceWarnings([]);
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
      if (!res.ok || !data.success) {
        if (Array.isArray(data.balance_warnings) && data.balance_warnings.length > 0) {
          setBalanceWarnings(data.balance_warnings);
        }
        throw new Error(data.error || 'Failed to freeze uploaded plan');
      }
      if (Array.isArray(data.balance_warnings) && data.balance_warnings.length > 0) {
        setBalanceWarnings(data.balance_warnings);
      }
      hydrateResponse(data);
      setShowUploadFreezeModal(false);
      setUploadFile(null);
      setUploadPlanName('');
      setUploadWarehouse('');
      setUploadNotes('');
      showToast(
        `Uploaded & frozen "${data.frozen_record?.plan_name}" (${data.total_rows_frozen} receipts balance-verified & locked for China).`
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

  const toggleIncludeMarka = (marka: string) => {
    const k = marka.trim().toUpperCase();
    if (!k) return;
    setExcludeMarkas((prev) => prev.filter((x) => x !== k));
    setIncludeMarkas((prev) => (prev.includes(k) ? prev.filter((x) => x !== k) : [...prev, k]));
  };

  const toggleExcludeMarka = (marka: string) => {
    const k = marka.trim().toUpperCase();
    if (!k) return;
    setIncludeMarkas((prev) => prev.filter((x) => x !== k));
    setExcludeMarkas((prev) => (prev.includes(k) ? prev.filter((x) => x !== k) : [...prev, k]));
  };

  const toggleWarehouse = (wh: string) => {
    setSelectedWarehouses((prev) => (prev.includes(wh) ? prev.filter((w) => w !== wh) : [...prev, wh]));
  };

  const availableMarkas = useMemo(() => {
    const map = new Map<string, { marka: string; receipts: number; cartons: number; cbm: number; weight_kg: number; warehouses: Set<string> }>();
    for (const r of availableReceipts) {
      if (selectedWarehouses.length > 0 && !selectedWarehouses.includes(r.warehouse)) continue;
      const m = (r.main_marka || r.party || '').trim().toUpperCase();
      if (!m) continue;
      const cur = map.get(m) || { marka: m, receipts: 0, cartons: 0, cbm: 0, weight_kg: 0, warehouses: new Set<string>() };
      cur.receipts += 1;
      cur.cartons += r.cartons;
      cur.cbm += r.cbm;
      cur.weight_kg += r.weight_kg;
      cur.warehouses.add(r.warehouse);
      map.set(m, cur);
    }
    const q = overrideSearch.trim().toLowerCase();
    return Array.from(map.values())
      .filter((x) => !q || x.marka.toLowerCase().includes(q))
      .sort((a, b) => b.cbm - a.cbm)
      .slice(0, 60);
  }, [availableReceipts, overrideSearch, selectedWarehouses]);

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

  const isAllView = activeContainerIdx === -1;
  const activeContainer: OptimizedContainerManifest | null =
    !isAllView && plan && plan.containers.length > 0
      ? plan.containers[Math.min(Math.max(0, activeContainerIdx), plan.containers.length - 1)]
      : null;

  const tableMarkas = useMemo(() => {
    if (!plan) return [] as string[];
    const s = new Set<string>();
    const targetContainers = isAllView
      ? plan.containers
      : activeContainer
        ? [activeContainer]
        : [];
    for (const c of targetContainers) {
      for (const r of c.loading_sequence) {
        const m = (r.main_marka || '').trim();
        if (m) s.add(m);
      }
    }
    return Array.from(s).sort((a, b) => a.localeCompare(b));
  }, [plan, isAllView, activeContainer]);

  const receiptSplitMeta = useMemo(() => {
    const counts = new Map<string, { loadedSlices: number; loadedCtnSum: number; maxAvailCtn: number; anyPartial: boolean }>();
    if (!plan) return new Map<string, number>();
    const unassignedKeys = new Set<string>();
    const unassignedArr: any[] = (plan as any).unassigned || (plan as any).unassigned_items || [];
    for (const u of unassignedArr) {
      const uk = String(u.receipt_id || u.receipt || '').trim().toUpperCase();
      if (uk) unassignedKeys.add(uk);
    }
    for (const c of plan.containers) {
      for (const r of c.loading_sequence) {
        const key = String(r.receipt_id || r.receipt || '').trim().toUpperCase();
        if (!key) continue;
        const cur = counts.get(key) || { loadedSlices: 0, loadedCtnSum: 0, maxAvailCtn: 0, anyPartial: false };
        cur.loadedSlices += 1;
        cur.loadedCtnSum += Math.round(Number(r.loaded_cartons || 0));
        cur.maxAvailCtn = Math.max(cur.maxAvailCtn, Math.round(Number(r.available_cartons || 0)));
        if (r.is_partial_split) cur.anyPartial = true;
        counts.set(key, cur);
      }
    }
    const totals = new Map<string, number>();
    counts.forEach((v, k) => {
      const hasRemainder = unassignedKeys.has(k) || v.maxAvailCtn > v.loadedCtnSum || (v.loadedSlices === 1 && v.anyPartial);
      totals.set(k, Math.max(1, v.loadedSlices + (hasRemainder ? 1 : 0)));
    });
    return totals;
  }, [plan]);

  const receiptPlanBreakdown = useMemo(() => {
    const map = new Map<string, PlanAllocationSummary>();
    if (!plan) return map;

    const getOrInit = (key: string): PlanAllocationSummary => {
      let entry = map.get(key);
      if (!entry) {
        entry = {
          optimizedContainers: [],
          pendingContainers: [],
          unassigned: { ctn: 0, cbm: 0, kg: 0 },
          optimizedTotal: { ctn: 0, cbm: 0, kg: 0 },
          pendingTotal: { ctn: 0, cbm: 0, kg: 0 },
        };
        map.set(key, entry);
      }
      return entry;
    };

    for (const c of plan.containers) {
      const isPendingContainer = c.symmetry_status === 'PARTIAL_REMAINDER';
      for (const r of c.loading_sequence) {
        const key = String(r.receipt_id || r.receipt || '').trim().toUpperCase();
        if (!key) continue;
        const entry = getOrInit(key);
        const ctn = Math.round(Number(r.loaded_cartons || 0));
        const cbm = Number(r.loaded_cbm || 0);
        const kg = Number(r.loaded_weight_kg || 0);
        const slice = {
          container_no: c.container_no,
          ctn,
          cbm,
          kg,
          total_cbm: c.total_cbm,
          target_cbm: c.target_cbm,
          symmetry_status: c.symmetry_status,
        };
        if (isPendingContainer) {
          entry.pendingContainers.push(slice);
          entry.pendingTotal.ctn += ctn;
          entry.pendingTotal.cbm += cbm;
          entry.pendingTotal.kg += kg;
        } else {
          entry.optimizedContainers.push(slice);
          entry.optimizedTotal.ctn += ctn;
          entry.optimizedTotal.cbm += cbm;
          entry.optimizedTotal.kg += kg;
        }
      }
    }

    const unassignedArr: any[] = (plan as any).unassigned || (plan as any).unassigned_items || [];
    for (const u of unassignedArr) {
      const key = String(u.receipt_id || u.receipt || '').trim().toUpperCase();
      if (!key) continue;
      const entry = getOrInit(key);
      const uCtn = Math.round(Number(u.remaining_cartons || 0));
      const uCbm = Number(u.remaining_cbm || 0);
      const uKg = Number(u.remaining_weight_kg || 0);
      entry.unassigned.ctn += uCtn;
      entry.unassigned.cbm += uCbm;
      entry.unassigned.kg += uKg;
      entry.pendingTotal.ctn += uCtn;
      entry.pendingTotal.cbm += uCbm;
      entry.pendingTotal.kg += uKg;
    }

    return map;
  }, [plan]);

  const displayedRows = useMemo(() => {
    if (!plan) return [] as Array<{ containerNo: string; containerIdx: number; itemIdx: number; rowKey: string; row: LoadingSequenceItem }>;
    const list: Array<{ containerNo: string; containerIdx: number; itemIdx: number; rowKey: string; row: LoadingSequenceItem }> = [];
    const targetContainers = isAllView
      ? plan.containers.map((c, idx) => ({ c, idx }))
      : activeContainer
        ? [{ c: activeContainer, idx: Math.min(Math.max(0, activeContainerIdx), plan.containers.length - 1) }]
        : [];
    const q = tableSearch.trim().toLowerCase();
    for (const { c, idx } of targetContainers) {
      c.loading_sequence.forEach((row, itemIdx) => {
        if (tableRiskFilter !== 'ALL' && row.risk_tier !== tableRiskFilter) return;
        if (tableBisFilter === 'BIS' && !row.bis_required) return;
        if (tableBisFilter === 'NO_BIS' && row.bis_required) return;
        if (tableMarkaFilter !== 'ALL' && (row.main_marka || '').trim() !== tableMarkaFilter) return;
        if (q) {
          const hit =
            c.container_no.toLowerCase().includes(q) ||
            row.receipt.toLowerCase().includes(q) ||
            (row.main_marka || '').toLowerCase().includes(q) ||
            (row.sub_marka || '').toLowerCase().includes(q) ||
            (row.english || row.commodity || '').toLowerCase().includes(q) ||
            (row.hsn_code || '').toLowerCase().includes(q);
          if (!hit) return;
        }
        list.push({
          containerNo: c.container_no,
          containerIdx: idx,
          itemIdx,
          rowKey: `${c.container_no}__${itemIdx}__${row.receipt_id}`,
          row,
        });
      });
    }
    return list;
  }, [plan, isAllView, activeContainer, activeContainerIdx, tableSearch, tableRiskFilter, tableBisFilter, tableMarkaFilter]);

  // ML-Learned Risky-Goods Split Suggestions when user is in NO_SPLIT mode
  const noSplitRiskySuggestions = useMemo(() => {
    if (splitMode !== 'NO_SPLIT' || !plan || !Array.isArray(plan.containers) || plan.containers.length === 0) {
      return [];
    }
    const learnedCap = Math.max(
      10,
      Number(plan.historical_profile?.risk_cap_per_container_cbm || Math.round((targetCbm * rulers.riskCapPct) / 100) || 17)
    );
    const out: Array<{
      rowKey: string;
      containerNo: string;
      itemIdx: number;
      receipt: string;
      english: string;
      riskPct: number;
      loadedCartons: number;
      suggestedCartons: number;
      savedCbm: number;
      containerRiskCbm: number;
      learnedCap: number;
    }> = [];

    for (const c of plan.containers) {
      const cRiskyCbm = c.loading_sequence
        .filter((x) => x.risk_tier === 'HIGH_RISK' || x.risk_score >= 0.48)
        .reduce((s, x) => s + Number(x.loaded_cbm || 0), 0);
      const overCap = cRiskyCbm > learnedCap + 0.25;
      c.loading_sequence.forEach((row, itemIdx) => {
        const isHighRisk = row.risk_tier === 'HIGH_RISK' || row.risk_score >= 0.48;
        if (!isHighRisk || row.loaded_cartons < 2 || row.is_partial_split) return;
        if (!overCap && row.loaded_cbm < 3.0) return;

        const excessCbm = Math.max(row.loaded_cbm * 0.45, cRiskyCbm - learnedCap);
        const keepRatio = Math.max(0.35, Math.min(0.65, 1 - excessCbm / Math.max(0.1, row.loaded_cbm)));
        const suggestedCartons = Math.max(1, Math.min(row.loaded_cartons - 1, Math.round(row.loaded_cartons * keepRatio)));
        const savedCbm = Math.round((row.loaded_cbm - (row.loaded_cbm * suggestedCartons) / row.loaded_cartons) * 100) / 100;

        out.push({
          rowKey: `${c.container_no}__${itemIdx}__${row.receipt_id}`,
          containerNo: c.container_no,
          itemIdx,
          receipt: row.receipt,
          english: (row.english || row.commodity || row.receipt).trim(),
          riskPct: Math.round(row.risk_score * 100),
          loadedCartons: row.loaded_cartons,
          suggestedCartons,
          savedCbm,
          containerRiskCbm: cRiskyCbm,
          learnedCap,
        });
      });
    }
    return out.sort((a, b) => b.riskPct - a.riskPct || b.savedCbm - a.savedCbm);
  }, [splitMode, plan, targetCbm, rulers.riskCapPct]);

  const noSplitSuggestionByRowKey = useMemo(() => {
    const map = new Map<string, (typeof noSplitRiskySuggestions)[number]>();
    for (const s of noSplitRiskySuggestions) {
      map.set(s.rowKey, s);
    }
    return map;
  }, [noSplitRiskySuggestions]);

  // -------------------------------------------------------------------------
  // Visual Interactive Plan Editor Helpers (Shift / Swap / Reorder / Inline Qty / ML Re-Balance)
  // -------------------------------------------------------------------------
  const recomputeContainerManifest = useCallback(
    (c: OptimizedContainerManifest, indexNum: number): OptimizedContainerManifest => {
      const seq = c.loading_sequence.map((item, i) => ({
        ...item,
        sequence_no: i + 1,
      }));
      const totalCbm = Math.round(seq.reduce((s, x) => s + Number(x.loaded_cbm || 0), 0) * 1000) / 1000;
      const totalWt = Math.round(seq.reduce((s, x) => s + Number(x.loaded_weight_kg || 0), 0) * 100) / 100;
      const totalCtn = seq.reduce((s, x) => s + Math.round(Number(x.loaded_cartons || 0)), 0);
      const safeCbm = Math.round(seq.filter((x) => x.risk_tier === 'SAFE').reduce((s, x) => s + x.loaded_cbm, 0) * 1000) / 1000;
      const modCbm = Math.round(seq.filter((x) => x.risk_tier === 'MODERATE').reduce((s, x) => s + x.loaded_cbm, 0) * 1000) / 1000;
      const highCbm = Math.round(seq.filter((x) => x.risk_tier === 'HIGH_RISK').reduce((s, x) => s + x.loaded_cbm, 0) * 1000) / 1000;
      const denom = Math.max(0.001, totalCbm);
      const tCbm = c.target_cbm || targetCbm || 68.0;
      const mWt = c.max_weight_kg || maxWeightKg || 28000;
      const whs = Array.from(new Set(seq.map((x) => x.warehouse).filter(Boolean)));
      return {
        ...c,
        container_index: indexNum,
        warehouses_included: whs.length > 0 ? whs : c.warehouses_included,
        is_mixed_warehouse: whs.length > 1,
        total_cbm: totalCbm,
        cbm_utilization_pct: Math.round((totalCbm / Math.max(1, tCbm)) * 10000) / 100,
        total_weight_kg: totalWt,
        weight_utilization_pct: Math.round((totalWt / Math.max(1, mWt)) * 10000) / 100,
        total_cartons: totalCtn,
        item_count: seq.length,
        risk_ratio_pct: Math.round((highCbm / denom) * 10000) / 100,
        safe_cbm: safeCbm,
        safe_cbm_pct: Math.round((safeCbm / denom) * 10000) / 100,
        moderate_cbm: modCbm,
        moderate_cbm_pct: Math.round((modCbm / denom) * 10000) / 100,
        high_risk_cbm: highCbm,
        high_risk_cbm_pct: Math.round((highCbm / denom) * 10000) / 100,
        symmetry_status:
          Math.abs(totalCbm - tCbm) <= 0.5
            ? 'OPTIMAL_68_CBM'
            : totalWt >= mWt * 0.96
              ? 'WEIGHT_BALANCED'
              : 'PARTIAL_REMAINDER',
        loading_sequence: seq,
      };
    },
    [targetCbm, maxWeightKg]
  );

  const computeWarehouseSlot = (containers: OptimizedContainerManifest[], targetContainerNo: string, warehouse: string) => {
    const whUpper = (warehouse || '').trim().toUpperCase();
    const sameWh = mixWarehouses
      ? containers
      : containers.filter((c) => (c.warehouse || '').trim().toUpperCase() === whUpper);
    const pos = sameWh.findIndex((c) => c.container_no === targetContainerNo);
    if (pos >= 0) return pos + 1;
    const globalPos = containers.findIndex((c) => c.container_no === targetContainerNo);
    return Math.max(1, globalPos + 1);
  };

  const commitManualPlan = useCallback(
    async (
      nextContainersRaw: OptimizedContainerManifest[],
      nextUnassigned: UnassignedWarehouseItem[],
      toastMsg?: string
    ) => {
      if (!plan) return;
      const nonEmpty = nextContainersRaw
        .filter((c) => c.loading_sequence.length > 0)
        .map((c, i) => recomputeContainerManifest(c, i + 1));

      const totalAssignedCbm = Math.round(nonEmpty.reduce((s, c) => s + c.total_cbm, 0) * 1000) / 1000;
      const totalAssignedWt = Math.round(nonEmpty.reduce((s, c) => s + c.total_weight_kg, 0) * 100) / 100;
      const totalAssignedCtn = nonEmpty.reduce((s, c) => s + c.total_cartons, 0);
      const totalUnassignedCbm = Math.round(nextUnassigned.reduce((s, u) => s + u.remaining_cbm, 0) * 1000) / 1000;
      const avgUtil =
        nonEmpty.length > 0
          ? Math.round((nonEmpty.reduce((s, c) => s + c.cbm_utilization_pct, 0) / nonEmpty.length) * 100) / 100
          : 0;

      const nextPlan: LivePlanPayload = {
        ...plan,
        containers: nonEmpty,
        unassigned_warehouse_goods: nextUnassigned,
        summary: {
          total_containers: nonEmpty.length,
          total_assigned_cbm: totalAssignedCbm,
          total_assigned_weight_kg: totalAssignedWt,
          total_assigned_cartons: totalAssignedCtn,
          total_unassigned_receipts: nextUnassigned.length,
          total_unassigned_cbm: totalUnassignedCbm,
          avg_cbm_utilization_pct: avgUtil,
        },
      };

      setPlan(nextPlan);
      setSelectedRowKeys([]);
      if (toastMsg) showToast(toastMsg);

      // Persist asynchronously to MongoDB draft_loading_plan
      setSavingArrangement(true);
      try {
        await fetch('/api/loading-plan/generate', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            action: 'save_manual_arrangement',
            containers: nonEmpty,
            unassigned_warehouse_goods: nextUnassigned,
          }),
        });
      } catch {
        // Non-blocking save warning
      } finally {
        setSavingArrangement(false);
      }
    },
    [plan, recomputeContainerManifest, showToast]
  );

  const handleReorderRow = (containerNo: string, fromIdx: number, toIdx: number) => {
    if (!plan || readOnly) return;
    const cIdx = plan.containers.findIndex((c) => c.container_no === containerNo);
    if (cIdx < 0) return;
    const seq = [...plan.containers[cIdx].loading_sequence];
    if (fromIdx < 0 || fromIdx >= seq.length || toIdx < 0 || toIdx >= seq.length || fromIdx === toIdx) return;
    const [moved] = seq.splice(fromIdx, 1);
    seq.splice(toIdx, 0, moved);
    const nextContainers = plan.containers.map((c, idx) => (idx === cIdx ? { ...c, loading_sequence: seq } : c));
    commitManualPlan(nextContainers, plan.unassigned_warehouse_goods, `Reordered #${moved.receipt} to position ${toIdx + 1} in ${containerNo}.`);
  };

  const handleMoveRowToContainer = (fromContainerNo: string, itemIdx: number, targetContainerNo: string) => {
    if (!plan || readOnly || fromContainerNo === targetContainerNo) return;
    const srcIdx = plan.containers.findIndex((c) => c.container_no === fromContainerNo);
    if (srcIdx < 0) return;
    const srcSeq = [...plan.containers[srcIdx].loading_sequence];
    const [moved] = srcSeq.splice(itemIdx, 1);
    if (!moved) return;

    if (targetContainerNo === '__UNASSIGN__') {
      const nextContainers = plan.containers.map((c, i) => (i === srcIdx ? { ...c, loading_sequence: srcSeq } : c));
      const nextUnassigned: UnassignedWarehouseItem[] = [
        ...plan.unassigned_warehouse_goods,
        {
          receipt_id: moved.receipt_id,
          receipt: moved.receipt,
          warehouse: moved.warehouse,
          party: moved.party,
          main_marka: moved.main_marka,
          sub_marka: moved.sub_marka,
          commodity: moved.commodity,
          english: moved.english,
          hsn_code: moved.hsn_code,
          date: moved.date,
          remaining_cartons: moved.loaded_cartons,
          remaining_cbm: moved.loaded_cbm,
          remaining_weight_kg: moved.loaded_weight_kg,
          risk_score: moved.risk_score,
          risk_tier: moved.risk_tier,
          excluded_by_user: false,
          reason: `Moved out of ${fromContainerNo} by user`,
        },
      ];
      setManualPins((prev) => {
        const copy = { ...prev };
        delete copy[moved.receipt.toUpperCase()];
        return copy;
      });
      commitManualPlan(nextContainers, nextUnassigned, `Removed #${moved.receipt} from ${fromContainerNo} to Unassigned Stock.`);
      return;
    }

    let nextContainers = plan.containers.map((c, i) => (i === srcIdx ? { ...c, loading_sequence: srcSeq } : { ...c, loading_sequence: [...c.loading_sequence] }));
    let finalTargetNo = targetContainerNo;

    if (targetContainerNo === '__NEW_CONTAINER__') {
      const whPrefix = moved.warehouse || 'CHINA';
      const newNo = `${whPrefix}-40FT-C${nextContainers.length + 1}`;
      finalTargetNo = newNo;
      nextContainers.push({
        container_index: nextContainers.length + 1,
        container_no: newNo,
        warehouse: whPrefix,
        warehouses_included: [whPrefix],
        is_mixed_warehouse: false,
        target_cbm: targetCbm,
        max_weight_kg: maxWeightKg,
        total_cbm: 0,
        cbm_utilization_pct: 0,
        total_weight_kg: 0,
        weight_utilization_pct: 0,
        total_cartons: 0,
        item_count: 0,
        risk_ratio_pct: 0,
        safe_cbm: 0,
        safe_cbm_pct: 0,
        moderate_cbm: 0,
        moderate_cbm_pct: 0,
        high_risk_cbm: 0,
        high_risk_cbm_pct: 0,
        symmetry_status: 'PARTIAL_REMAINDER',
        loading_sequence: [{ ...moved, mandatory_included: true }],
      });
    } else {
      const dstIdx = nextContainers.findIndex((c) => c.container_no === targetContainerNo);
      if (dstIdx < 0) return;
      nextContainers[dstIdx].loading_sequence.push({ ...moved, mandatory_included: true });
    }

    const slot = computeWarehouseSlot(nextContainers, finalTargetNo, moved.warehouse);
    setManualPins((prev) => ({
      ...prev,
      [moved.receipt.toUpperCase()]: {
        receipt: moved.receipt,
        warehouse: moved.warehouse,
        container_slot: slot,
        loaded_cartons: moved.loaded_cartons,
      },
    }));

    commitManualPlan(
      nextContainers,
      plan.unassigned_warehouse_goods,
      `Shifted #${moved.receipt} (${moved.loaded_cbm.toFixed(2)} m³) from ${fromContainerNo} → ${finalTargetNo}. Click "ML Re-Optimize (+/-)" to auto-balance!`
    );
  };

  const handleSwapSelectedRows = () => {
    if (!plan || readOnly || selectedRowKeys.length !== 2) return;
    const findLoc = (key: string) => {
      for (let ci = 0; ci < plan.containers.length; ci++) {
        const c = plan.containers[ci];
        for (let ii = 0; ii < c.loading_sequence.length; ii++) {
          if (`${c.container_no}__${ii}__${c.loading_sequence[ii].receipt_id}` === key) {
            return { ci, ii, item: c.loading_sequence[ii], containerNo: c.container_no };
          }
        }
      }
      return null;
    };
    const locA = findLoc(selectedRowKeys[0]);
    const locB = findLoc(selectedRowKeys[1]);
    if (!locA || !locB) return;

    const nextContainers = plan.containers.map((c) => ({ ...c, loading_sequence: [...c.loading_sequence] }));
    nextContainers[locA.ci].loading_sequence[locA.ii] = { ...locB.item, mandatory_included: true };
    nextContainers[locB.ci].loading_sequence[locB.ii] = { ...locA.item, mandatory_included: true };

    const slotForA = computeWarehouseSlot(nextContainers, locB.containerNo, locA.item.warehouse);
    const slotForB = computeWarehouseSlot(nextContainers, locA.containerNo, locB.item.warehouse);
    setManualPins((prev) => ({
      ...prev,
      [locA.item.receipt.toUpperCase()]: {
        receipt: locA.item.receipt,
        warehouse: locA.item.warehouse,
        container_slot: slotForA,
        loaded_cartons: locA.item.loaded_cartons,
      },
      [locB.item.receipt.toUpperCase()]: {
        receipt: locB.item.receipt,
        warehouse: locB.item.warehouse,
        container_slot: slotForB,
        loaded_cartons: locB.item.loaded_cartons,
      },
    }));

    commitManualPlan(
      nextContainers,
      plan.unassigned_warehouse_goods,
      `Swapped #${locA.item.receipt} (${locA.containerNo}) ⇄ #${locB.item.receipt} (${locB.containerNo}).`
    );
  };

  const handleBulkMoveSelected = (targetContainerNo: string) => {
    if (!plan || readOnly || selectedRowKeys.length === 0 || !targetContainerNo) return;
    const keySet = new Set(selectedRowKeys);
    const movedItems: LoadingSequenceItem[] = [];
    const nextContainers = plan.containers.map((c) => {
      const kept: LoadingSequenceItem[] = [];
      c.loading_sequence.forEach((it, ii) => {
        const rk = `${c.container_no}__${ii}__${it.receipt_id}`;
        if (keySet.has(rk)) {
          movedItems.push({ ...it, mandatory_included: true });
        } else {
          kept.push(it);
        }
      });
      return { ...c, loading_sequence: kept };
    });

    if (movedItems.length === 0) return;

    if (targetContainerNo === '__UNASSIGN__') {
      const addedUnassigned: UnassignedWarehouseItem[] = movedItems.map((m) => ({
        receipt_id: m.receipt_id,
        receipt: m.receipt,
        warehouse: m.warehouse,
        party: m.party,
        main_marka: m.main_marka,
        sub_marka: m.sub_marka,
        commodity: m.commodity,
        english: m.english,
        hsn_code: m.hsn_code,
        date: m.date,
        remaining_cartons: m.loaded_cartons,
        remaining_cbm: m.loaded_cbm,
        remaining_weight_kg: m.loaded_weight_kg,
        risk_score: m.risk_score,
        risk_tier: m.risk_tier,
        excluded_by_user: false,
        reason: 'Moved to unassigned stock by user',
      }));
      commitManualPlan(nextContainers, [...plan.unassigned_warehouse_goods, ...addedUnassigned], `Moved ${movedItems.length} item(s) to Unassigned Stock.`);
      return;
    }

    const dstIdx = nextContainers.findIndex((c) => c.container_no === targetContainerNo);
    if (dstIdx < 0) return;
    nextContainers[dstIdx].loading_sequence.push(...movedItems);

    setManualPins((prev) => {
      const next = { ...prev };
      for (const m of movedItems) {
        next[m.receipt.toUpperCase()] = {
          receipt: m.receipt,
          warehouse: m.warehouse,
          container_slot: computeWarehouseSlot(nextContainers, targetContainerNo, m.warehouse),
          loaded_cartons: m.loaded_cartons,
        };
      }
      return next;
    });

    setBulkMoveTarget('');
    commitManualPlan(nextContainers, plan.unassigned_warehouse_goods, `Moved ${movedItems.length} item(s) into ${targetContainerNo}.`);
  };

  const handleInlineCartonChange = (containerNo: string, itemIdx: number, nextCtnRaw: number) => {
    if (!plan || readOnly) return;
    const cIdx = plan.containers.findIndex((c) => c.container_no === containerNo);
    if (cIdx < 0) return;
    const item = plan.containers[cIdx].loading_sequence[itemIdx];
    if (!item) return;

    const maxBalCtn = Math.max(1, item.available_cartons);
    const nextCtn = Math.max(1, Math.min(maxBalCtn, Math.round(nextCtnRaw || 1)));
    if (nextCtn === item.loaded_cartons) return;

    const ratio = maxBalCtn > 0 ? nextCtn / maxBalCtn : 1;
    const nextCbm = Math.round(item.available_cbm * ratio * 1000) / 1000;
    const nextWt = Math.round(item.available_weight_kg * ratio * 100) / 100;
    const updatedItem: LoadingSequenceItem = {
      ...item,
      loaded_cartons: nextCtn,
      loaded_cbm: nextCbm,
      loaded_weight_kg: nextWt,
      is_partial_split: nextCtn < maxBalCtn,
      split_reason: nextCtn < maxBalCtn ? `Manual qty (${nextCtn}/${maxBalCtn} bal)` : '',
      mandatory_included: true,
    };

    const nextContainers = plan.containers.map((c, idx) =>
      idx === cIdx
        ? { ...c, loading_sequence: c.loading_sequence.map((x, i) => (i === itemIdx ? updatedItem : x)) }
        : c
    );

    const slot = computeWarehouseSlot(nextContainers, containerNo, item.warehouse);
    setManualPins((prev) => ({
      ...prev,
      [item.receipt.toUpperCase()]: {
        receipt: item.receipt,
        warehouse: item.warehouse,
        container_slot: slot,
        loaded_cartons: nextCtn,
      },
    }));

    commitManualPlan(
      nextContainers,
      plan.unassigned_warehouse_goods,
      `Updated #${item.receipt} to ${nextCtn}/${maxBalCtn} CTN (${nextCbm.toFixed(2)} m³).`
    );
  };

  const handleAddUnassignedToContainer = (unassignedIdx: number, targetContainerNo: string) => {
    if (!plan || readOnly || !targetContainerNo) return;
    const u = plan.unassigned_warehouse_goods[unassignedIdx];
    if (!u) return;
    const dstIdx = plan.containers.findIndex((c) => c.container_no === targetContainerNo);
    if (dstIdx < 0) return;

    const zone = u.risk_tier === 'SAFE' ? 'FRONT_SAFE' : u.risk_tier === 'MODERATE' ? 'MID_MODERATE' : 'DOOR_RISKY';
    const newItem: LoadingSequenceItem = {
      sequence_no: plan.containers[dstIdx].loading_sequence.length + 1,
      zone,
      zone_label: zone === 'FRONT_SAFE' ? 'Zone 1 — Front' : zone === 'MID_MODERATE' ? 'Zone 2 — Middle' : 'Zone 3 — Door',
      receipt_id: u.receipt_id,
      receipt: u.receipt,
      warehouse: u.warehouse,
      date: u.date,
      party: u.party,
      main_marka: u.main_marka,
      sub_marka: u.sub_marka,
      commodity: u.commodity,
      english: u.english || u.commodity,
      hsn_code: u.hsn_code,
      why_loading: 'Added manually by user from unassigned warehouse balance',
      document_remarks: u.hsn_code ? `HSN ${u.hsn_code}` : 'Standard clearance',
      other_remarks: '',
      why_risky: u.risk_tier === 'SAFE' ? 'Safe — Standard Cargo' : `${u.risk_tier} (${Math.round(u.risk_score * 100)}%)`,
      risk_score: u.risk_score,
      risk_tier: u.risk_tier,
      risk_reasons: [],
      bis_required: false,
      received_cartons: u.remaining_cartons,
      received_cbm: u.remaining_cbm,
      received_weight_kg: u.remaining_weight_kg,
      loaded_cartons: u.remaining_cartons,
      available_cartons: u.remaining_cartons,
      available_cbm: u.remaining_cbm,
      loaded_cbm: u.remaining_cbm,
      available_weight_kg: u.remaining_weight_kg,
      loaded_weight_kg: u.remaining_weight_kg,
      density_kg_per_cbm: u.remaining_cbm > 0 ? Math.round((u.remaining_weight_kg / u.remaining_cbm) * 100) / 100 : 0,
      is_partial_split: false,
      mandatory_included: true,
    };

    const nextContainers = plan.containers.map((c, idx) =>
      idx === dstIdx ? { ...c, loading_sequence: [...c.loading_sequence, newItem] } : c
    );
    const nextUnassigned = plan.unassigned_warehouse_goods.filter((_, i) => i !== unassignedIdx);

    const slot = computeWarehouseSlot(nextContainers, targetContainerNo, u.warehouse);
    setManualPins((prev) => ({
      ...prev,
      [u.receipt.toUpperCase()]: {
        receipt: u.receipt,
        warehouse: u.warehouse,
        container_slot: slot,
        loaded_cartons: u.remaining_cartons,
      },
    }));

    commitManualPlan(nextContainers, nextUnassigned, `Added #${u.receipt} (${u.remaining_cbm.toFixed(2)} m³) into ${targetContainerNo}.`);
  };

  const handleSortSafeToRisky = (containerNo?: string) => {
    if (!plan || readOnly) return;
    const rank = { SAFE: 0, MODERATE: 1, HIGH_RISK: 2 };
    const nextContainers = plan.containers.map((c) => {
      if (containerNo && c.container_no !== containerNo) return c;
      const sorted = [...c.loading_sequence].sort(
        (a, b) => rank[a.risk_tier] - rank[b.risk_tier] || a.risk_score - b.risk_score || b.loaded_weight_kg - a.loaded_weight_kg
      );
      return { ...c, loading_sequence: sorted };
    });
    commitManualPlan(nextContainers, plan.unassigned_warehouse_goods, `Sorted ${containerNo || 'all containers'} strictly Safe → Risky.`);
  };

  // ML Re-Optimize (+/-) Around User's Manual Container Pins!
  const handleMlRebalanceAroundChanges = async () => {
    const pins = Object.values(manualPins);
    if (pins.length === 0) {
      handleGeneratePlan();
      return;
    }
    setGenerating(true);
    setError(null);
    try {
      const res = await fetch('/api/loading-plan/generate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'generate',
          ...buildRequestPayload(),
          pinned_assignments: pins,
        }),
      });
      const data = await res.json();
      if (!res.ok || !data.success) throw new Error(data.error || 'ML re-balance failed');
      hydrateResponse(data);
      showToast(
        `ML re-optimized (+/-) all containers around your ${pins.length} pinned item(s) to hit ${targetCbm} m³ & balanced weight!`
      );
    } catch (err: any) {
      setError(err?.message || 'ML re-optimization failed');
    } finally {
      setGenerating(false);
    }
  };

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
        { header: 'Balance WH CTN', key: 'b_ctn', width: 14 },
        { header: 'Balance WH CBM', key: 'b_cbm', width: 14 },
        { header: 'Balance WH Weight (kg)', key: 'b_wt', width: 18 },
        { header: 'Received WH CTN', key: 'r_ctn', width: 14 },
        { header: 'Received WH CBM', key: 'r_cbm', width: 14 },
        { header: 'Received WH Weight (kg)', key: 'r_wt', width: 18 },
        { header: 'Remarks — Why Loading', key: 'why_loading', width: 32 },
        { header: 'Document / BIS Remarks', key: 'doc_remarks', width: 36 },
        { header: 'Highlighted Other Remarks', key: 'other_remarks', width: 36 },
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
          totBCtn = 0,
          totBCbm = 0,
          totBWt = 0,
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
          totBCtn += item.available_cartons;
          totBCbm += item.available_cbm;
          totBWt += item.available_weight_kg;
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
            b_ctn: item.available_cartons,
            b_cbm: Number(item.available_cbm.toFixed(3)),
            b_wt: Number(item.available_weight_kg.toFixed(1)),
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
          // Highlight Document/BIS Remarks & Special Warehouse/Sales/Risk Remarks cells in Excel
          const hasImportantDoc = item.bis_required || /bis|qco|restricted|tax|ipr/i.test(item.document_remarks || '');
          if (hasImportantDoc) {
            const docCell = row.getCell('doc_remarks');
            docCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFE4E6' } };
            docCell.font = { bold: true, size: 9.5, color: { argb: '9F1239' } };
          }
          const hasSpecialRemark = Boolean(
            item.warehouse_remarks || item.warehouse_notes || item.sales_remarks || item.is_labbler_goods || item.risk_tier === 'HIGH_RISK'
          );
          if (hasSpecialRemark) {
            const remCell = row.getCell('other_remarks');
            remCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FEF3C7' } };
            remCell.font = { bold: true, size: 9.5, color: { argb: '92400E' } };
          }
        }

        const totRow = ws.addRow({
          container: 'TOTAL',
          receipt: `${rows.length} lots`,
          l_ctn: totLCtn,
          l_cbm: Number(totLCbm.toFixed(3)),
          l_wt: Number(totLWt.toFixed(1)),
          b_ctn: totBCtn,
          b_cbm: Number(totBCbm.toFixed(3)),
          b_wt: Number(totBWt.toFixed(1)),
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
              <h2 className="text-xl font-semibold tracking-tight text-slate-900">68 CBM Container Loading List</h2>
              <div className="inline-flex rounded-xl border border-slate-200 bg-slate-100 p-0.5 text-xs">
                <button
                  type="button"
                  onClick={() => setPlanViewMode('plan')}
                  className={`rounded-lg px-3 py-1 font-bold transition cursor-pointer ${
                    planViewMode === 'plan' ? 'bg-indigo-600 text-white shadow-xs' : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  📦 Loading Plan (Verified)
                </button>
                <button
                  type="button"
                  onClick={() => setPlanViewMode('exceptions')}
                  className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1 font-bold transition cursor-pointer ${
                    planViewMode === 'exceptions' ? 'bg-rose-600 text-white shadow-xs' : 'text-rose-700 hover:bg-rose-50'
                  }`}
                >
                  <ShieldAlert className="h-3.5 w-3.5" />
                  <span>Exception Report ({unverifiedReceipts.length})</span>
                </button>
              </div>
              <div className="inline-flex rounded-xl border border-slate-200 bg-slate-100 p-0.5 text-xs">
                <button
                  type="button"
                  onClick={() => {
                    setSimple68Mode(true);
                    setShowGlobalDefaults(false);
                    setShowReceiptOverrides(false);
                    setShowChinaExceptions(false);
                  }}
                  className={`rounded-lg px-2.5 py-1 font-bold transition cursor-pointer ${
                    simple68Mode ? 'bg-emerald-600 text-white shadow-xs' : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  Simple 68 CBM View
                </button>
                <button
                  type="button"
                  onClick={() => setSimple68Mode(false)}
                  className={`rounded-lg px-2.5 py-1 font-bold transition cursor-pointer ${
                    !simple68Mode ? 'bg-slate-900 text-white shadow-xs' : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  Advanced Controls
                </button>
              </div>
              <span className="inline-flex items-center gap-1.5 rounded-full bg-emerald-50 px-2.5 py-0.5 text-xs font-medium text-emerald-700 ring-1 ring-inset ring-emerald-200">
                <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" />
                Standard: {targetCbm.toFixed(0)} CBM + Max {(maxWeightKg / 1000).toFixed(0)}T Weight
              </span>
              <div className="inline-flex items-center gap-1 rounded-xl border border-slate-200 bg-slate-50 px-1.5 py-0.5 text-[11px]">
                <span className="font-semibold text-slate-500 px-1">Risk Split:</span>
                <button
                  type="button"
                  onClick={() => {
                    setOnlySafeContainers(false);
                    setSafeContainersCount(0);
                    setRulers((r) => ({ ...r, riskCapPct: 20 }));
                  }}
                  className={`rounded-md px-2 py-0.5 font-bold cursor-pointer ${
                    !onlySafeContainers && rulers.riskCapPct === 20 ? 'bg-indigo-600 text-white' : 'text-slate-600 hover:bg-white'
                  }`}
                >
                  Balanced 20%
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setOnlySafeContainers(false);
                    setSafeContainersCount(0);
                    setRulers((r) => ({ ...r, riskCapPct: 12 }));
                  }}
                  className={`rounded-md px-2 py-0.5 font-bold cursor-pointer ${
                    !onlySafeContainers && rulers.riskCapPct === 12 ? 'bg-indigo-600 text-white' : 'text-slate-600 hover:bg-white'
                  }`}
                >
                  Low 12%
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setOnlySafeContainers(true);
                    setSafeContainersCount(0);
                  }}
                  className={`rounded-md px-2 py-0.5 font-bold cursor-pointer ${
                    onlySafeContainers ? 'bg-emerald-600 text-white' : 'text-slate-600 hover:bg-white'
                  }`}
                >
                  100% Safe (0% Copy/BIS)
                </button>
              </div>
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
            <button
              type="button"
              onClick={() => handleSyncChinaWarehouse(false)}
              disabled={syncingChina}
              className="inline-flex items-center gap-1.5 rounded-xl border border-sky-300 bg-sky-50 px-3 py-2 text-xs font-semibold text-sky-900 transition hover:bg-sky-100 disabled:opacity-50"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${syncingChina ? 'animate-spin' : ''}`} />
              {syncingChina
                ? 'Syncing China WH...'
                : chinaAudit?.minutes_since_sync !== null && chinaAudit?.minutes_since_sync !== undefined
                  ? `Sync China WH (${chinaAudit.minutes_since_sync}m ago)`
                  : 'Sync China WH Now'}
            </button>
            {!readOnly && plan && plan.containers.length > 1 && (
              <button
                type="button"
                disabled={busyFreezeId === '__ALL__'}
                onClick={handleFreezeAllPlans}
                className="inline-flex items-center gap-1.5 rounded-xl border border-amber-300 bg-white px-3 py-2 text-xs font-semibold text-amber-800 transition hover:bg-amber-50 disabled:opacity-50"
              >
                <Lock className="h-3.5 w-3.5" />
                {busyFreezeId === '__ALL__' ? 'Freezing All...' : `Freeze All (${plan.containers.length})`}
              </button>
            )}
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
      </div>

      {/* Toast & Error Alerts */}
      {planViewMode === 'exceptions' ? (
        <StockBalanceMlExceptionReport readOnly={readOnly} />
      ) : (
        <>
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
      {balanceWarnings.length > 0 && (
        <div className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-xs text-amber-900">
          <div className="flex items-center justify-between gap-2 font-semibold">
            <span className="flex items-center gap-1.5">
              <AlertTriangle className="h-4 w-4 text-amber-600" />
              Balance Verification Adjustments ({balanceWarnings.length})
            </span>
            <button type="button" onClick={() => setBalanceWarnings([])} className="text-amber-700 hover:text-amber-950">
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
          <ul className="mt-1.5 list-disc space-y-0.5 pl-5 text-[11px]">
            {balanceWarnings.slice(0, 6).map((w, i) => (
              <li key={i}>{w}</li>
            ))}
          </ul>
        </div>
      )}

      {/* PRE-PLAN STOCK AUDIT GATE (Step 1: Audit Stock -> Step 2: Loading Plan) */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-indigo-200 bg-indigo-50/60 px-4 py-3 text-xs">
        <div className="flex flex-wrap items-center gap-2.5">
          <span className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-2.5 py-1 text-[11px] font-bold text-white">
            Step 1: Stock Audit
          </span>
          {prePlanAudit ? (
            <span className="text-slate-700">
              <strong className="text-emerald-700">{prePlanAudit.verifiedCount} Verified</strong> •{' '}
              <strong className="text-rose-700">{prePlanAudit.exceptionCount} Unverified/Excluded</strong>{' '}
              <span className="text-slate-500">
                (ML {prePlanAudit.modelAccuracyPct.toFixed(1)}% · Audited {new Date(prePlanAudit.auditedAt).toLocaleTimeString()})
              </span>
            </span>
          ) : (
            <span className="text-slate-600">
              Audit compares China WH vs DB Warehouse (CTN/CBM/KG) before building the Loading Plan.
            </span>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={runningPrePlanAudit}
            onClick={() => runPrePlanStockAudit(true)}
            className="inline-flex items-center gap-1.5 rounded-xl border border-indigo-300 bg-white px-3 py-1.5 text-xs font-bold text-indigo-700 hover:bg-indigo-100 disabled:opacity-50"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${runningPrePlanAudit ? 'animate-spin' : ''}`} />
            <span>{runningPrePlanAudit ? 'Auditing...' : 'Run Stock Audit'}</span>
          </button>
          <button
            type="button"
            onClick={() => setPlanViewMode('exceptions')}
            className="inline-flex items-center gap-1.5 rounded-xl border border-rose-200 bg-rose-50 px-3 py-1.5 text-xs font-bold text-rose-700 hover:bg-rose-100"
          >
            <ShieldAlert className="h-3.5 w-3.5" />
            <span>Edit / Include Unverified ({unverifiedReceipts.length})</span>
          </button>
        </div>
      </div>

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

        <button
          type="button"
          onClick={() => {
            setShowUnassigned(true);
            setTimeout(() => {
              unassignedSectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
            }, 60);
          }}
          className="rounded-2xl border border-amber-200 bg-amber-50/40 p-4 text-left transition hover:border-amber-400 hover:bg-amber-50"
          title="Click to jump to Remaining Balance Stock not included in the loading plan"
        >
          <div className="flex items-center justify-between text-[11px] font-semibold uppercase tracking-wider text-amber-700">
            <span>Remaining Balance</span>
            <span className="text-[10px] font-bold underline">View ↓</span>
          </div>
          <div className="mt-1 flex items-baseline gap-2">
            <span className="text-2xl font-bold tracking-tight text-slate-900">
              {(plan?.summary.total_unassigned_cbm || 0).toFixed(1)}
            </span>
            <span className="text-xs font-medium text-slate-500">m³</span>
            <span className="text-xs font-semibold text-amber-800">
              · {unassignedStats.ctn.toLocaleString()} CTN
            </span>
          </div>
          <div className="mt-1 text-[11px] text-slate-600">
            {plan?.summary.total_unassigned_receipts || 0} receipt(s) not loaded yet · ready to pick
          </div>
        </button>
      </div>

      {/* 3. CLEAN PARAMETER & STOCK CONTROL BAR */}
      <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm space-y-4">
        {/* Row A0: 3-Mode Split & 68 CBM = 28T Optimization Selector (Always Visible!) */}
        <div className="grid grid-cols-1 gap-2 border-b border-slate-100 pb-3.5 sm:grid-cols-3">
          {(
            [
              {
                mode: 'NO_SPLIT' as const,
                title: '1. No Split',
                badge: '0 Splits',
                desc: 'Never split receipts • Packs whole lots to 68 CBM & up to 28T (no half-empty container)',
              },
              {
                mode: 'EXCEPTION_ONLY' as const,
                title: '2. Exceptionally Split',
                badge: 'Moderate',
                desc: 'Splits ONLY if needed (max 1–2 lots) • Moderate 68 CBM & 28T balance',
              },
              {
                mode: 'ALLOW_SPLIT' as const,
                title: '3. Normal / Optimize (68m³ = 28T)',
                badge: 'Aggressive Cut & Fit',
                desc: 'Splits freely across lots to aggressively hit exact 68.0 CBM & max 28 Ton weight',
              },
            ] as const
          ).map((opt) => {
            const active = splitMode === opt.mode;
            return (
              <button
                key={opt.mode}
                type="button"
                disabled={generating || readOnly}
                onClick={() => {
                  setSplitMode(opt.mode);
                  if (!readOnly) {
                    handleGeneratePlan({ split: opt.mode });
                  }
                }}
                className={`rounded-xl border p-3 text-left transition cursor-pointer disabled:opacity-60 ${
                  active
                    ? 'border-indigo-600 bg-indigo-50/70 ring-2 ring-indigo-600/20 shadow-xs'
                    : 'border-slate-200 bg-slate-50/50 hover:border-indigo-300 hover:bg-white'
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className={`text-xs font-extrabold ${active ? 'text-indigo-950' : 'text-slate-900'}`}>
                    {opt.title}
                  </span>
                  <span
                    className={`rounded-full px-2 py-0.5 text-[10px] font-bold ${
                      active ? 'bg-indigo-600 text-white' : 'bg-slate-200 text-slate-700'
                    }`}
                  >
                    {opt.badge}
                  </span>
                </div>
                <p className="mt-1 text-[11px] leading-snug text-slate-600">{opt.desc}</p>
              </button>
            );
          })}
        </div>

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
            <span className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-200 bg-emerald-50 px-2.5 py-1 text-xs font-semibold text-emerald-800">
              <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600" />
              Verified Stock Only (Unverified Auto-Excluded)
            </span>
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

        {/* Row B: Collapsed by default — Base Global Defaults (per-container controls inside each selected container are PRIMARY!) */}
        {showGlobalDefaults && (
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4 lg:grid-cols-8">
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
            <div className="flex items-center justify-between">
              <label className="text-[11px] font-semibold text-slate-500">Recent Goods</label>
              {recentDaysOnly > 0 && <span className="text-[10px] font-semibold text-indigo-600">{recentDaysOnly}d</span>}
            </div>
            <div className="mt-1 flex items-center gap-1">
              <select
                value={[0, 7, 15, 30, 45, 60].includes(recentDaysOnly) ? recentDaysOnly : -1}
                onChange={(e) => {
                  const v = Number(e.target.value);
                  setRecentDaysOnly(v < 0 ? 10 : v);
                }}
                className="h-7 w-full rounded-lg border border-slate-200 bg-white px-1.5 text-xs font-semibold text-slate-800 focus:border-indigo-500 focus:outline-none"
              >
                <option value={0}>All Dates</option>
                <option value={7}>Last 7d</option>
                <option value={15}>Last 15d</option>
                <option value={30}>Last 30d</option>
                <option value={45}>Last 45d</option>
                <option value={60}>Last 60d</option>
                <option value={-1}>Custom</option>
              </select>
              {![0, 7, 15, 30, 45, 60].includes(recentDaysOnly) && (
                <input
                  type="number"
                  min={1}
                  max={365}
                  value={recentDaysOnly}
                  onChange={(e) => setRecentDaysOnly(Math.max(1, Math.min(365, parseInt(e.target.value || '7', 10) || 7)))}
                  className="h-7 w-14 rounded-lg border border-slate-200 bg-white text-center text-xs font-bold text-slate-900 focus:border-indigo-500 focus:outline-none"
                />
              )}
            </div>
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
              <option value="NO_SPLIT">1. No Split (Whole Lots Only)</option>
              <option value="EXCEPTION_ONLY">2. Exceptionally Split (Moderate)</option>
              <option value="ALLOW_SPLIT">3. Normal / Optimize (Aggressive 68m³ = 28T)</option>
            </select>
          </div>

          {/* Safe Container Mode (Build 1, 2, or Only Fully Safe 0% Risk Containers!) */}
          <div className="rounded-xl border border-emerald-200 bg-emerald-50/40 px-3 py-2">
            <div className="flex items-center justify-between">
              <label className="text-[11px] font-semibold text-emerald-800">Safe Container</label>
              {(onlySafeContainers || safeContainersCount > 0) && (
                <span className="text-[10px] font-bold text-emerald-700">0% Risk</span>
              )}
            </div>
            <select
              value={onlySafeContainers ? 'ONLY_SAFE' : String(safeContainersCount)}
              onChange={(e) => {
                const v = e.target.value;
                if (v === 'ONLY_SAFE') {
                  setOnlySafeContainers(true);
                  setSafeContainersCount(0);
                } else {
                  setOnlySafeContainers(false);
                  setSafeContainersCount(parseInt(v, 10) || 0);
                }
              }}
              className="mt-1 h-7 w-full rounded-lg border border-emerald-200 bg-white px-1.5 text-xs font-semibold text-slate-800 focus:border-emerald-500 focus:outline-none"
            >
              <option value="0">Normal (Risk Cap)</option>
              <option value="1">1 Safe + Balanced</option>
              <option value="2">2 Safe + Balanced</option>
              <option value="ONLY_SAFE">Only Safe (0% Risk)</option>
            </select>
          </div>

          {/* Max Risk Cap % */}
          <div className="rounded-xl border border-slate-200 bg-slate-50/70 px-3 py-2">
            <div className="flex items-center justify-between">
              <label className="text-[11px] font-semibold text-slate-500">Risk Cap (%)</label>
              <span className="text-[10px] font-medium text-rose-600">{rulers.riskCapPct}% max</span>
            </div>
            <input
              type="number"
              min={5}
              max={80}
              step={1}
              value={rulers.riskCapPct}
              onChange={(e) => {
                const v = Math.max(5, Math.min(80, parseInt(e.target.value || '20', 10) || 20));
                setRulers((prev) => ({ ...prev, riskCapPct: v }));
              }}
              className="mt-1 h-7 w-full rounded-lg border border-slate-200 bg-white px-2 text-center text-xs font-bold text-slate-900 focus:border-indigo-500 focus:outline-none"
            />
          </div>
        </div>
        )}

        {/* Visual 68 CBM Fill Gauge Cards in Simple 68 CBM View */}
        {plan && plan.containers.length > 0 && (
          <div className="grid grid-cols-1 gap-2.5 pt-1 sm:grid-cols-2 lg:grid-cols-3">
            {plan.containers.map((c, idx) => {
              const fillPct = Math.min(104, Math.round((c.total_cbm / Math.max(1, c.target_cbm)) * 1000) / 10);
              const isOptimal = c.total_cbm >= c.target_cbm - 0.5 && c.total_cbm <= c.target_cbm + 0.5;
              const isOver = c.total_cbm > c.target_cbm + 0.5;
              return (
                <button
                  key={`gauge-${c.container_no}`}
                  type="button"
                  onClick={() => setActiveContainerIdx(idx)}
                  className={`rounded-xl border p-3 text-left transition cursor-pointer ${
                    activeContainerIdx === idx
                      ? 'border-indigo-600 bg-indigo-50/40 ring-1 ring-indigo-600/20'
                      : isOptimal
                        ? 'border-emerald-300 bg-emerald-50/40 hover:bg-emerald-50'
                        : isOver
                          ? 'border-rose-300 bg-rose-50/40 hover:bg-rose-50'
                          : 'border-amber-300 bg-amber-50/40 hover:bg-amber-50'
                  }`}
                >
                  <div className="flex items-center justify-between text-xs">
                    <span className="font-extrabold text-slate-900">
                      {c.container_no} <span className="text-[11px] font-medium text-slate-500">({c.warehouse})</span>
                    </span>
                    <span
                      className={`rounded-full px-2 py-0.5 text-[10px] font-extrabold ${
                        isOptimal
                          ? 'bg-emerald-600 text-white'
                          : isOver
                            ? 'bg-rose-600 text-white'
                            : 'bg-amber-500 text-white'
                      }`}
                    >
                      {c.total_cbm.toFixed(2)} / {c.target_cbm} m³ ({fillPct}%)
                    </span>
                  </div>
                  <div className="mt-2 h-2 w-full overflow-hidden rounded-full bg-slate-200">
                    <div
                      className={`h-full rounded-full transition-all ${
                        isOptimal ? 'bg-emerald-500' : isOver ? 'bg-rose-500' : 'bg-amber-500'
                      }`}
                      style={{ width: `${Math.min(100, fillPct)}%` }}
                    />
                  </div>
                  <div className="mt-1.5 flex items-center justify-between text-[11px] text-slate-600">
                    <span>{c.total_cartons} CTN · {(c.total_weight_kg / 1000).toFixed(2)} MT · {c.item_count} lots</span>
                    <span className="font-semibold text-emerald-700">
                      {isOptimal ? '✓ 68 CBM Optimal' : isOver ? 'Trim Excess' : `${(c.target_cbm - c.total_cbm).toFixed(2)} m³ left`}
                    </span>
                  </div>
                </button>
              );
            })}
          </div>
        )}

        {/* Row C: Clean Single Action Bar (hidden in Simple 68 CBM Mode unless user switches to Advanced Controls) */}
        {!simple68Mode && (
        <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => setShowReceiptOverrides((v) => !v)}
              className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-semibold transition ${
                showReceiptOverrides ||
                includeReceipts.length > 0 ||
                excludeReceipts.length > 0 ||
                includeMarkas.length > 0 ||
                excludeMarkas.length > 0
                  ? 'border-indigo-300 bg-indigo-50 text-indigo-800'
                  : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
              }`}
            >
              <Filter className="h-3.5 w-3.5" />
              Compulsory Load / Exclude
              {includeReceipts.length + includeMarkas.length > 0 && (
                <span className="rounded-full bg-emerald-600 px-1.5 py-0.5 text-[10px] font-bold text-white">
                  +{includeReceipts.length + includeMarkas.length} Load
                </span>
              )}
              {excludeReceipts.length + excludeMarkas.length > 0 && (
                <span className="rounded-full bg-rose-600 px-1.5 py-0.5 text-[10px] font-bold text-white">
                  −{excludeReceipts.length + excludeMarkas.length} Exclude
                </span>
              )}
              {showReceiptOverrides ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
            </button>

            <button
              type="button"
              onClick={() => setShowChinaExceptions((v) => !v)}
              className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-semibold transition ${
                showChinaExceptions
                  ? 'border-amber-400 bg-amber-50 text-amber-900'
                  : unverifiedReceipts.length > 0
                    ? 'border-amber-300 bg-amber-50/70 text-amber-900 hover:bg-amber-100/70'
                    : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50'
              }`}
            >
              <AlertTriangle className="h-3.5 w-3.5 text-amber-600" />
              Exceptions / Unverified Stock ({unverifiedReceipts.length})
              {showChinaExceptions ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
            </button>

            <button
              type="button"
              onClick={() => setShowGlobalDefaults((v) => !v)}
              className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-medium transition ${
                showGlobalDefaults
                  ? 'border-slate-800 bg-slate-800 text-white'
                  : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50'
              }`}
              title="Base defaults for newly generated containers (select any container below to tune individually)"
            >
              <SlidersHorizontal className="h-3.5 w-3.5" />
              Base Defaults ({targetCbm}m³ · {(maxWeightKg / 1000).toFixed(1)}T)
              {showGlobalDefaults ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
            </button>

            <button
              type="button"
              onClick={handleResetDefaults}
              disabled={generating || readOnly}
              className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-500 hover:bg-slate-50 hover:text-slate-800 disabled:opacity-50"
            >
              <RotateCcw className="h-3 w-3" />
              Reset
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
        )}

        {/* Always-Visible Active Compulsory Load / Exclude Chips (even when picker is collapsed) */}
        {(includeReceipts.length > 0 ||
          excludeReceipts.length > 0 ||
          includeMarkas.length > 0 ||
          excludeMarkas.length > 0) && (
          <div className="flex flex-wrap items-center gap-1.5 rounded-xl bg-slate-50 px-3 py-2 text-[11px]">
            <span className="mr-1 font-semibold text-slate-500">Active Rules:</span>
            {includeReceipts.map((r) => (
              <span
                key={`inc-r-${r}`}
                className="inline-flex items-center gap-1 rounded-md bg-emerald-100 px-2 py-0.5 font-semibold text-emerald-800"
              >
                ★ Load #{r}
                <button type="button" onClick={() => toggleInclude(r)}>
                  <X className="h-3 w-3" />
                </button>
              </span>
            ))}
            {includeMarkas.map((m) => (
              <span
                key={`inc-m-${m}`}
                className="inline-flex items-center gap-1 rounded-md bg-emerald-600 px-2 py-0.5 font-semibold text-white"
              >
                ★ Load Marka: {m}
                <button type="button" onClick={() => toggleIncludeMarka(m)}>
                  <X className="h-3 w-3" />
                </button>
              </span>
            ))}
            {excludeReceipts.map((r) => (
              <span
                key={`exc-r-${r}`}
                className="inline-flex items-center gap-1 rounded-md bg-rose-100 px-2 py-0.5 font-semibold text-rose-800"
              >
                ✕ Exclude #{r}
                <button type="button" onClick={() => toggleExclude(r)}>
                  <X className="h-3 w-3" />
                </button>
              </span>
            ))}
            {excludeMarkas.map((m) => (
              <span
                key={`exc-m-${m}`}
                className="inline-flex items-center gap-1 rounded-md bg-rose-600 px-2 py-0.5 font-semibold text-white"
              >
                ✕ Exclude Marka: {m}
                <button type="button" onClick={() => toggleExcludeMarka(m)}>
                  <X className="h-3 w-3" />
                </button>
              </span>
            ))}
            <button
              type="button"
              onClick={() => {
                setIncludeReceipts([]);
                setExcludeReceipts([]);
                setIncludeMarkas([]);
                setExcludeMarkas([]);
              }}
              className="ml-auto text-[11px] font-medium text-slate-500 hover:text-rose-600"
            >
              Clear all
            </button>
          </div>
        )}

        {/* Collapsible Compulsory Load / Exclude Picker (Receipts & Party/Marka Tabs, with Verified Balance!) */}
        {showReceiptOverrides && (
          <div className="rounded-xl border border-slate-200 bg-slate-50/80 p-3.5 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="inline-flex rounded-lg bg-white p-0.5 text-xs ring-1 ring-slate-200">
                <button
                  type="button"
                  onClick={() => setOverrideTab('receipts')}
                  className={`rounded-md px-3 py-1 font-semibold transition ${
                    overrideTab === 'receipts' ? 'bg-slate-900 text-white' : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  By Receipt ({availableReceipts.length})
                </button>
                <button
                  type="button"
                  onClick={() => setOverrideTab('markas')}
                  className={`rounded-md px-3 py-1 font-semibold transition ${
                    overrideTab === 'markas' ? 'bg-slate-900 text-white' : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  By Marka / Party ({availableMarkas.length})
                </button>
              </div>

              <div className="relative flex-1 min-w-[220px]">
                <Search className="pointer-events-none absolute left-3 top-2.5 h-3.5 w-3.5 text-slate-400" />
                <input
                  type="text"
                  value={overrideSearch}
                  onChange={(e) => setOverrideSearch(e.target.value)}
                  placeholder={
                    overrideTab === 'receipts'
                      ? 'Search receipt #, marka, item, or party (shows verified balance)...'
                      : 'Search Main Marka or Party to compulsory load or exclude all their lots...'
                  }
                  className="w-full rounded-lg border border-slate-200 bg-white py-2 pl-8 pr-3 text-xs text-slate-800 focus:border-indigo-500 focus:outline-none"
                />
              </div>
            </div>

            {overrideTab === 'receipts' ? (
              <div className="grid max-h-60 grid-cols-1 gap-1.5 overflow-y-auto sm:grid-cols-2 lg:grid-cols-3">
                {filteredOverrideReceipts.map((r) => {
                  const k = r.receipt.toUpperCase();
                  const isInc = includeReceipts.includes(k);
                  const isExc = excludeReceipts.includes(k);
                  return (
                    <div
                      key={r.receipt_id}
                      className={`flex items-center justify-between gap-2 rounded-lg border bg-white px-2.5 py-2 text-xs ${
                        isInc
                          ? 'border-emerald-400 bg-emerald-50/50'
                          : isExc
                            ? 'border-rose-400 bg-rose-50/50'
                            : 'border-slate-200'
                      }`}
                    >
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5 font-semibold text-slate-800">
                          <span>{r.receipt}</span>
                          <span className="rounded bg-slate-100 px-1 text-[10px] font-medium text-slate-500">{r.warehouse}</span>
                          {r.main_marka && (
                            <span className="truncate text-[10px] font-medium text-indigo-600">{r.main_marka}</span>
                          )}
                        </div>
                        <div className="truncate text-[11px] text-slate-600">{r.commodity}</div>
                        <div className="text-[10px] font-semibold text-emerald-700">
                          Bal: {r.cartons} ctn · {r.cbm.toFixed(2)} m³ · {Math.round(r.weight_kg)} kg
                        </div>
                      </div>
                      <div className="flex shrink-0 flex-col gap-1">
                        <button
                          type="button"
                          onClick={() => toggleInclude(r.receipt)}
                          className={`rounded-md px-2 py-1 text-[10px] font-semibold ${
                            isInc ? 'bg-emerald-600 text-white' : 'bg-emerald-50 text-emerald-700 hover:bg-emerald-100'
                          }`}
                        >
                          {isInc ? '★ Load' : '+ Load'}
                        </button>
                        <button
                          type="button"
                          onClick={() => toggleExclude(r.receipt)}
                          className={`rounded-md px-2 py-1 text-[10px] font-semibold ${
                            isExc ? 'bg-rose-600 text-white' : 'bg-rose-50 text-rose-700 hover:bg-rose-100'
                          }`}
                        >
                          {isExc ? '✕ Excl' : '− Excl'}
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            ) : (
              <div className="grid max-h-60 grid-cols-1 gap-1.5 overflow-y-auto sm:grid-cols-2 lg:grid-cols-3">
                {availableMarkas.map((m) => {
                  const isInc = includeMarkas.includes(m.marka);
                  const isExc = excludeMarkas.includes(m.marka);
                  return (
                    <div
                      key={m.marka}
                      className={`flex items-center justify-between gap-2 rounded-lg border bg-white px-2.5 py-2 text-xs ${
                        isInc
                          ? 'border-emerald-400 bg-emerald-50/50'
                          : isExc
                            ? 'border-rose-400 bg-rose-50/50'
                            : 'border-slate-200'
                      }`}
                    >
                      <div className="min-w-0">
                        <div className="truncate font-semibold text-slate-900">{m.marka}</div>
                        <div className="text-[11px] text-slate-500">
                          {m.receipts} lots • {Array.from(m.warehouses).join(', ')}
                        </div>
                        <div className="text-[10px] font-semibold text-emerald-700">
                          Bal: {m.cartons} ctn · {m.cbm.toFixed(2)} m³ · {Math.round(m.weight_kg)} kg
                        </div>
                      </div>
                      <div className="flex shrink-0 flex-col gap-1">
                        <button
                          type="button"
                          onClick={() => toggleIncludeMarka(m.marka)}
                          className={`rounded-md px-2 py-1 text-[10px] font-semibold ${
                            isInc ? 'bg-emerald-600 text-white' : 'bg-emerald-50 text-emerald-700 hover:bg-emerald-100'
                          }`}
                        >
                          {isInc ? '★ Load' : '+ Load'}
                        </button>
                        <button
                          type="button"
                          onClick={() => toggleExcludeMarka(m.marka)}
                          className={`rounded-md px-2 py-1 text-[10px] font-semibold ${
                            isExc ? 'bg-rose-600 text-white' : 'bg-rose-50 text-rose-700 hover:bg-rose-100'
                          }`}
                        >
                          {isExc ? '✕ Excl' : '− Excl'}
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}

        {/* Collapsible Unverified / System-Excluded Stock Drawer (Party Filter + Manual Include + Inline Edit & Verify!) */}
        {showChinaExceptions && (
          <div className="rounded-xl border border-amber-200 bg-amber-50/30 p-3.5 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <div className="flex flex-wrap items-center gap-2">
                  <div className="text-xs font-bold text-slate-900">
                    Unverified Stock — Always Excluded Automatically by System ({filteredUnverifiedReceipts.length} of {unverifiedReceipts.length})
                  </div>
                  <a
                    href="/exception-report?tab=stock_ml"
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1 rounded-md border border-indigo-200 bg-indigo-50 px-2 py-0.5 text-[10px] font-bold text-indigo-700 hover:bg-indigo-100"
                  >
                    Open Full 6-Pillar ML Exception Report ↗
                  </a>
                </div>
                <div className="text-[11px] text-slate-500">
                  Compare Our DB vs China WH across CTN / CBM / KG, filter by Party / Reason, or manually Include / Verify.
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <select
                  value={unverifiedPartyFilter}
                  onChange={(e) => setUnverifiedPartyFilter(e.target.value)}
                  className="h-8 rounded-lg border border-slate-200 bg-white px-2 text-xs font-semibold text-slate-700"
                >
                  <option value="ALL">All Parties / Markas ({unverifiedParties.length})</option>
                  {unverifiedParties.map((p) => (
                    <option key={p} value={p}>
                      {p}
                    </option>
                  ))}
                </select>
                <select
                  value={unverifiedWhFilter}
                  onChange={(e) => setUnverifiedWhFilter(e.target.value)}
                  className="h-8 rounded-lg border border-slate-200 bg-white px-2 text-xs font-semibold text-slate-700"
                >
                  <option value="ALL">All WH</option>
                  {availableWarehouses.map((w) => (
                    <option key={w} value={w}>
                      {w}
                    </option>
                  ))}
                </select>
                <select
                  value={unverifiedReasonFilter}
                  onChange={(e) => setUnverifiedReasonFilter(e.target.value)}
                  className="h-8 max-w-[200px] rounded-lg border border-slate-200 bg-white px-2 text-xs font-semibold text-slate-700"
                >
                  <option value="ALL">All Reasons ({unverifiedReasons.length})</option>
                  {unverifiedReasons.map((r) => (
                    <option key={r} value={r}>
                      {r}
                    </option>
                  ))}
                </select>
                <div className="relative">
                  <Search className="pointer-events-none absolute left-2.5 top-2 h-3.5 w-3.5 text-slate-400" />
                  <input
                    type="text"
                    value={unverifiedSearch}
                    onChange={(e) => setUnverifiedSearch(e.target.value)}
                    placeholder="Search receipt, party, item..."
                    className="h-8 w-44 rounded-lg border border-slate-200 bg-white pl-8 pr-2.5 text-xs focus:border-indigo-500 focus:outline-none"
                  />
                </div>
              </div>
            </div>

            {/* Stacked 3-Tier Summary: 1. Total in DB -> 2. Total in China WH -> 3. Synced Balance Difference */}
            <div className="grid grid-cols-1 gap-2 rounded-xl border border-slate-200 bg-white p-2.5 text-[11px] sm:grid-cols-3">
              <div className="rounded-lg bg-slate-50 px-3 py-1.5">
                <div className="text-[10px] font-bold uppercase text-slate-500">
                  1. Our DB ({unverifiedTotals.syncedCount} synced: {unverifiedTotals.syncedDbCtn.toLocaleString()} ctn)
                </div>
                <div className="mt-0.5 font-bold tabular-nums text-slate-900">
                  {unverifiedTotals.dbCtn.toLocaleString()} ctn · {unverifiedTotals.dbCbm.toFixed(2)} m³ · {unverifiedTotals.dbKg.toLocaleString()} kg
                </div>
              </div>
              <div className="rounded-lg bg-sky-50/70 px-3 py-1.5">
                <div className="text-[10px] font-bold uppercase text-sky-700">
                  2. Total in China WH ({unverifiedTotals.syncedCount} synced)
                </div>
                <div className="mt-0.5 font-bold tabular-nums text-sky-900">
                  {unverifiedTotals.cnCtn.toLocaleString()} ctn · {unverifiedTotals.cnCbm.toFixed(2)} m³ · {unverifiedTotals.cnKg.toLocaleString()} kg
                </div>
              </div>
              <div className="rounded-lg bg-rose-50/70 px-3 py-1.5">
                <div className="text-[10px] font-bold uppercase text-rose-700">3. Synced Difference (China − DB)</div>
                <div className="mt-0.5 font-bold tabular-nums text-rose-800">
                  {unverifiedTotals.diffCtn > 0 ? `+${unverifiedTotals.diffCtn}` : unverifiedTotals.diffCtn} ctn ·{' '}
                  {unverifiedTotals.diffCbm > 0 ? `+${unverifiedTotals.diffCbm.toFixed(2)}` : unverifiedTotals.diffCbm.toFixed(2)} m³ ·{' '}
                  {unverifiedTotals.diffKg > 0 ? `+${unverifiedTotals.diffKg}` : unverifiedTotals.diffKg} kg
                </div>
              </div>
            </div>

            {filteredUnverifiedReceipts.length === 0 ? (
              <div className="rounded-lg bg-white px-4 py-3 text-xs text-slate-500">
                No unverified receipts match the selected filter.
              </div>
            ) : (
              <div className="max-h-80 overflow-auto rounded-xl border border-slate-200 bg-white">
                <table className="w-full min-w-[1140px] border-collapse text-left text-xs">
                  <thead className="sticky top-0 bg-slate-50 text-[10px] font-semibold uppercase tracking-wider text-slate-500">
                    <tr className="border-b border-slate-200">
                      <th rowSpan={2} className="px-2.5 py-2">Receipt & WH</th>
                      <th rowSpan={2} className="px-2.5 py-2">Party / Marka</th>
                      <th rowSpan={2} className="px-2.5 py-2">Item</th>
                      <th colSpan={3} className="border-x border-slate-200 bg-sky-50/70 px-2 py-1 text-center text-sky-800">
                        China Warehouse
                      </th>
                      <th colSpan={3} className="border-r border-slate-200 bg-slate-100/80 px-2 py-1 text-center text-slate-700">
                        Our DB Warehouse
                      </th>
                      <th colSpan={3} className="border-r border-slate-200 bg-rose-50/70 px-2 py-1 text-center text-rose-800">
                        Difference (China − DB)
                      </th>
                      <th rowSpan={2} className="px-2.5 py-2">Why Excluded</th>
                      {!readOnly && (
                        <th rowSpan={2} className="sticky right-0 z-20 bg-slate-50 px-2.5 py-2 text-right shadow-[-6px_0_12px_-6px_rgba(0,0,0,0.08)]">
                          Actions
                        </th>
                      )}
                    </tr>
                    <tr className="border-b border-slate-200">
                      <th className="border-l border-slate-200 bg-sky-50/40 px-2 py-1 text-right text-sky-700">CTN</th>
                      <th className="bg-sky-50/40 px-2 py-1 text-right text-sky-700">CBM</th>
                      <th className="border-r border-slate-200 bg-sky-50/40 px-2 py-1 text-right text-sky-700">KG</th>
                      <th className="px-2 py-1 text-right text-slate-700">CTN</th>
                      <th className="px-2 py-1 text-right text-slate-700">CBM</th>
                      <th className="border-r border-slate-200 px-2 py-1 text-right text-slate-700">KG</th>
                      <th className="bg-rose-50/40 px-2 py-1 text-right text-rose-700">Δ CTN</th>
                      <th className="bg-rose-50/40 px-2 py-1 text-right text-rose-700">Δ CBM</th>
                      <th className="border-r border-slate-200 bg-rose-50/40 px-2 py-1 text-right text-rose-700">Δ KG</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {filteredUnverifiedReceipts.slice(0, 150).map((u) => {
                      const isEditing = editingUnverified?.receipt === u.receipt;
                      const isBusy = resolvingReceipt === u.receipt;
                      const fmtDiff = (val?: number | null, dec = 0) => {
                        if (val === null || val === undefined) return '—';
                        if (Math.abs(val) < (dec > 0 ? 0.01 : 1)) return '0';
                        const s = dec > 0 ? val.toFixed(dec) : Math.round(val).toString();
                        return val > 0 ? `+${s}` : s;
                      };
                      const diffClass = (val?: number | null, tol = 0.01) => {
                        if (val === null || val === undefined) return 'text-slate-400';
                        if (Math.abs(val) <= tol) return 'text-emerald-600';
                        return 'font-bold text-rose-700';
                      };
                      return (
                        <tr key={u.receipt_id} className="hover:bg-amber-50/40">
                          <td className="px-2.5 py-2">
                            <button
                              type="button"
                              onClick={() => setHistoryModalTarget({ receipt: u.receipt, warehouse: u.warehouse, receiptId: u.receipt_id })}
                              title="Click to view full receipt loading & container history"
                              className="cursor-pointer text-left font-bold text-indigo-700 underline decoration-indigo-300 underline-offset-2 transition hover:text-indigo-900 hover:decoration-indigo-600"
                            >
                              {u.receipt}
                            </button>
                            <div className="text-[10px] text-slate-400">
                              {u.warehouse} {u.date ? `• ${u.date}` : ''}
                            </div>
                          </td>
                          <td className="px-2.5 py-2 font-medium text-slate-700">
                            {u.main_marka || u.party || '-'}
                          </td>
                          <td className="max-w-[160px] whitespace-normal break-words px-2.5 py-2 text-[11px] text-slate-700">
                            {u.commodity}
                          </td>
                          {/* China Warehouse CTN / CBM / KG */}
                          <td className="border-l border-slate-100 bg-sky-50/20 px-2 py-2 text-right tabular-nums font-semibold text-sky-900">
                            {u.china_cartons !== null && u.china_cartons !== undefined ? u.china_cartons : '—'}
                          </td>
                          <td className="bg-sky-50/20 px-2 py-2 text-right tabular-nums text-sky-800">
                            {u.china_cbm !== null && u.china_cbm !== undefined ? u.china_cbm.toFixed(2) : '—'}
                          </td>
                          <td className="border-r border-slate-100 bg-sky-50/20 px-2 py-2 text-right tabular-nums text-sky-800">
                            {u.china_weight_kg !== null && u.china_weight_kg !== undefined ? Math.round(u.china_weight_kg).toLocaleString() : '—'}
                          </td>
                          {/* Our DB Warehouse CTN / CBM / KG (inline editable!) */}
                          <td className="px-2 py-2 text-right tabular-nums font-semibold text-slate-900">
                            {isEditing ? (
                              <input
                                type="number"
                                min={0}
                                value={editingUnverified.cartons}
                                onChange={(e) =>
                                  setEditingUnverified((prev) =>
                                    prev ? { ...prev, cartons: Math.max(0, parseInt(e.target.value || '0', 10) || 0) } : null
                                  )
                                }
                                className="w-14 rounded border border-indigo-300 px-1 py-0.5 text-right text-xs font-bold"
                              />
                            ) : (
                              u.db_cartons ?? u.cartons
                            )}
                          </td>
                          <td className="px-2 py-2 text-right tabular-nums text-slate-700">
                            {isEditing ? (
                              <input
                                type="number"
                                step={0.01}
                                min={0}
                                value={editingUnverified.cbm}
                                onChange={(e) =>
                                  setEditingUnverified((prev) =>
                                    prev ? { ...prev, cbm: Math.max(0, parseFloat(e.target.value || '0') || 0) } : null
                                  )
                                }
                                className="w-14 rounded border border-indigo-300 px-1 py-0.5 text-right text-xs font-bold"
                              />
                            ) : (
                              (u.db_cbm ?? u.cbm).toFixed(2)
                            )}
                          </td>
                          <td className="border-r border-slate-100 px-2 py-2 text-right tabular-nums text-slate-700">
                            {isEditing ? (
                              <input
                                type="number"
                                step={1}
                                min={0}
                                value={editingUnverified.weight_kg}
                                onChange={(e) =>
                                  setEditingUnverified((prev) =>
                                    prev ? { ...prev, weight_kg: Math.max(0, parseFloat(e.target.value || '0') || 0) } : null
                                  )
                                }
                                className="w-16 rounded border border-indigo-300 px-1 py-0.5 text-right text-xs font-bold"
                              />
                            ) : (
                              Math.round(u.db_weight_kg ?? u.weight_kg).toLocaleString()
                            )}
                          </td>
                          {/* Difference (China - DB) across CTN / CBM / KG */}
                          <td className={`bg-rose-50/20 px-2 py-2 text-right tabular-nums ${diffClass(u.diff_cartons, 0)}`}>
                            {fmtDiff(u.diff_cartons, 0)}
                          </td>
                          <td className={`bg-rose-50/20 px-2 py-2 text-right tabular-nums ${diffClass(u.diff_cbm, 0.05)}`}>
                            {fmtDiff(u.diff_cbm, 2)}
                          </td>
                          <td className={`border-r border-slate-100 bg-rose-50/20 px-2 py-2 text-right tabular-nums ${diffClass(u.diff_weight_kg, 1)}`}>
                            {fmtDiff(u.diff_weight_kg, 0)}
                          </td>
                          <td className="px-2.5 py-2">
                            <span className="inline-block rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-semibold text-amber-900">
                              {u.reason}
                            </span>
                            {u.china_status && (
                              <div className="mt-0.5 text-[9px] font-medium text-sky-700">{u.china_status}</div>
                            )}
                          </td>
                          {!readOnly && (
                            <td className="sticky right-0 z-10 bg-white px-2.5 py-2 text-right shadow-[-6px_0_12px_-6px_rgba(0,0,0,0.08)]">
                              <div className="inline-flex items-center gap-1">
                                {isEditing ? (
                                  <>
                                    <button
                                      type="button"
                                      disabled={isBusy}
                                      onClick={handleUpdateAndVerifyReceipt}
                                      className="rounded-md bg-emerald-600 px-2 py-1 text-[10px] font-semibold text-white hover:bg-emerald-700 disabled:opacity-50"
                                    >
                                      {isBusy ? 'Saving...' : 'Save & Verify'}
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => setEditingUnverified(null)}
                                      className="rounded-md border border-slate-200 px-2 py-1 text-[10px] font-medium text-slate-600 hover:bg-slate-50"
                                    >
                                      Cancel
                                    </button>
                                  </>
                                ) : (
                                  <>
                                    <button
                                      type="button"
                                      onClick={() => {
                                        const nextInc = Array.from(new Set([...includeReceipts, u.receipt.toUpperCase()]));
                                        const nextExc = excludeReceipts.filter((x) => x !== u.receipt.toUpperCase());
                                        setIncludeReceipts(nextInc);
                                        setExcludeReceipts(nextExc);
                                        handleGeneratePlan({ include: nextInc, exclude: nextExc });
                                      }}
                                      className="rounded-md bg-indigo-50 px-2 py-1 text-[10px] font-semibold text-indigo-700 hover:bg-indigo-100"
                                    >
                                      + Include
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() =>
                                        setEditingUnverified({
                                          receipt: u.receipt,
                                          cartons: u.cartons,
                                          cbm: u.cbm,
                                          weight_kg: u.weight_kg,
                                        })
                                      }
                                      className="rounded-md border border-slate-200 bg-white px-2 py-1 text-[10px] font-semibold text-slate-700 hover:bg-slate-50"
                                    >
                                      Edit / Verify
                                    </button>
                                    {u.mismatch_id && (
                                      <button
                                        type="button"
                                        disabled={isBusy}
                                        onClick={() => handleAcceptChinaException(u.receipt, u.mismatch_id)}
                                        className="rounded-md bg-slate-900 px-2 py-1 text-[10px] font-semibold text-white hover:bg-indigo-600 disabled:opacity-50"
                                      >
                                        Sync China
                                      </button>
                                    )}
                                  </>
                                )}
                              </div>
                            </td>
                          )}
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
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
                            Free / Unfreeze Plan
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

      {/* 4B. TOTAL VERIFIED AVAILABLE STOCK = LOADED IN PLAN + REMAINING UNLOADED BALANCE */}
      {plan && (
        <div className="grid grid-cols-1 gap-2.5 rounded-2xl border border-slate-200 bg-gradient-to-r from-slate-50 via-white to-amber-50/40 p-3 shadow-sm md:grid-cols-3">
          <div className="rounded-xl border border-slate-200 bg-white px-3.5 py-2.5">
            <div className="text-[10px] font-bold uppercase tracking-wider text-slate-500">
              1. Total Available Stock (Verified for Plan)
            </div>
            <div className="mt-1 flex flex-wrap items-baseline gap-x-2.5 gap-y-0.5 tabular-nums">
              <span className="text-base font-extrabold text-slate-900">
                {unassignedStats.totalAvailCbm.toFixed(2)} m³
              </span>
              <span className="text-xs font-bold text-slate-700">
                {unassignedStats.totalAvailCtn.toLocaleString()} CTN
              </span>
              <span className="text-xs text-slate-500">
                {unassignedStats.totalAvailKg.toLocaleString()} kg
              </span>
              <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-semibold text-slate-600">
                {unassignedStats.totalAvailReceipts} receipts
              </span>
            </div>
          </div>

          <div className="rounded-xl border border-emerald-200 bg-emerald-50/50 px-3.5 py-2.5">
            <div className="text-[10px] font-bold uppercase tracking-wider text-emerald-700">
              2. Included in Loading Plan ({plan.containers.length} Container{plan.containers.length === 1 ? '' : 's'})
            </div>
            <div className="mt-1 flex flex-wrap items-baseline gap-x-2.5 gap-y-0.5 tabular-nums">
              <span className="text-base font-extrabold text-emerald-900">
                {unassignedStats.loadedCbm.toFixed(2)} m³
              </span>
              <span className="text-xs font-bold text-emerald-800">
                {unassignedStats.loadedCtn.toLocaleString()} CTN
              </span>
              <span className="text-xs text-emerald-700">
                {unassignedStats.loadedKg.toLocaleString()} kg
              </span>
              <span className="rounded bg-emerald-100 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-800">
                {unassignedStats.loadedReceipts} items
              </span>
            </div>
          </div>

          <button
            type="button"
            onClick={() => {
              setShowUnassigned(true);
              setTimeout(() => {
                unassignedSectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
              }, 60);
            }}
            className="rounded-xl border border-amber-300 bg-amber-50/70 px-3.5 py-2.5 text-left transition hover:border-amber-400 hover:bg-amber-50"
          >
            <div className="flex items-center justify-between text-[10px] font-bold uppercase tracking-wider text-amber-800">
              <span>3. Remaining Balance (Not Loaded Yet)</span>
              <span className="underline">Pick Stock ↓</span>
            </div>
            <div className="mt-1 flex flex-wrap items-baseline gap-x-2.5 gap-y-0.5 tabular-nums">
              <span className="text-base font-extrabold text-amber-950">
                {unassignedStats.cbm.toFixed(2)} m³
              </span>
              <span className="text-xs font-bold text-amber-900">
                {unassignedStats.ctn.toLocaleString()} CTN
              </span>
              <span className="text-xs text-amber-800">
                {unassignedStats.kg.toLocaleString()} kg
              </span>
              <span className="rounded bg-amber-200/80 px-1.5 py-0.5 text-[10px] font-bold text-amber-950">
                {unassignedStats.count} receipts
              </span>
            </div>
          </button>
        </div>
      )}

      {/* 5. CONTAINER TABS & FOCUSED MANIFEST WORKSPACE */}
      {!plan || (plan.containers.length === 0 && (plan.unassigned_warehouse_goods?.length || 0) === 0) ? (
        <div className="rounded-2xl border border-dashed border-slate-300 bg-white p-12 text-center">
          <Package className="mx-auto mb-3 h-8 w-8 text-slate-300" />
          <p className="text-sm font-semibold text-slate-700">No containers generated for the current filter.</p>
          <p className="mt-1 text-xs text-slate-500">
            Try expanding the Recent Goods window, switching to All Balance, or selecting another warehouse.
          </p>
        </div>
      ) : (
        <div className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm">
          {/* Sleek Container Tabs: ALL PLANS + Individual Containers (Drag-Drop Targets!) */}
          <div className="flex items-center gap-1.5 overflow-x-auto border-b border-slate-200 bg-slate-50/70 px-4 py-2.5">
            {plan.containers.length > 0 && (
              <button
                type="button"
                onClick={() => setActiveContainerIdx(-1)}
                className={`shrink-0 rounded-xl border px-3.5 py-2 text-left transition ${
                  isAllView
                    ? 'border-slate-900 bg-slate-900 text-white shadow-sm'
                    : 'border-slate-200 bg-white hover:border-slate-300'
                }`}
              >
                <div className="flex items-center gap-2">
                  <span className={`text-xs font-bold ${isAllView ? 'text-white' : 'text-slate-900'}`}>
                    All Plans ({plan.containers.length})
                  </span>
                  <span
                    className={`rounded px-1.5 py-0.5 text-[10px] font-semibold ${
                      isAllView ? 'bg-white/20 text-white' : 'bg-indigo-50 text-indigo-700'
                    }`}
                  >
                    {plan.summary.total_assigned_cbm.toFixed(1)} m³
                  </span>
                </div>
                <div className={`mt-1 flex items-center gap-1.5 text-[10px] ${isAllView ? 'text-slate-300' : 'text-slate-500'}`}>
                  <span>{(plan.summary.total_assigned_weight_kg / 1000).toFixed(1)}T</span>
                  <span>·</span>
                  <span>{plan.summary.total_assigned_cartons} CTN</span>
                  <span>·</span>
                  <span>Unified View</span>
                </div>
              </button>
            )}

            {plan.containers.map((c, idx) => {
              const active = idx === activeContainerIdx;
              const isOverCbm = c.total_cbm > c.target_cbm + 0.5;
              const isUnderCbm = c.total_cbm < c.target_cbm - 0.5 && c.total_weight_kg < c.max_weight_kg * 0.94;
              const isOverWt = c.total_weight_kg > c.max_weight_kg;
              return (
                <button
                  key={c.container_no}
                  type="button"
                  onClick={() => setActiveContainerIdx(idx)}
                  onDragOver={(e) => {
                    if (editMode && !readOnly) e.preventDefault();
                  }}
                  onDrop={(e) => {
                    e.preventDefault();
                    if (dragInfo && dragInfo.containerNo !== c.container_no) {
                      handleMoveRowToContainer(dragInfo.containerNo, dragInfo.itemIdx, c.container_no);
                    }
                    setDragInfo(null);
                  }}
                  className={`group shrink-0 rounded-xl border px-3.5 py-2 text-left transition ${
                    active
                      ? 'border-indigo-600 bg-white shadow-sm ring-1 ring-indigo-600/20'
                      : isOverCbm || isOverWt
                        ? 'border-rose-300 bg-rose-50/40 hover:bg-rose-50'
                        : isUnderCbm
                          ? 'border-amber-300 bg-amber-50/40 hover:bg-amber-50'
                          : 'border-slate-200 bg-white/70 hover:border-indigo-300 hover:bg-white'
                  }`}
                >
                  <div className="flex items-center gap-2">
                    <span className={`text-xs font-bold ${active ? 'text-indigo-700' : 'text-slate-800'}`}>
                      {c.container_no}
                    </span>
                    <span
                      className={`rounded px-1.5 py-0.5 text-[10px] font-semibold ${
                        isOverCbm
                          ? 'bg-rose-600 text-white'
                          : isUnderCbm
                            ? 'bg-amber-500 text-white'
                            : c.symmetry_status === 'OPTIMAL_68_CBM'
                              ? 'bg-emerald-50 text-emerald-700'
                              : 'bg-slate-100 text-slate-600'
                      }`}
                    >
                      {c.total_cbm.toFixed(1)} m³ {isUnderCbm ? '⚠' : isOverCbm ? '!' : '✓'}
                    </span>
                    {c.high_risk_cbm_pct === 0 ? (
                      <span className="rounded bg-emerald-600 px-1.5 py-0.5 text-[9px] font-bold text-white">
                        100% SAFE
                      </span>
                    ) : (
                      <span className="rounded bg-rose-50 px-1.5 py-0.5 text-[9px] font-semibold text-rose-700">
                        Risk {c.high_risk_cbm_pct}%
                      </span>
                    )}
                  </div>
                  <div className="mt-1 flex items-center gap-2 text-[10px] text-slate-500">
                    <span className={isOverWt ? 'font-bold text-rose-600' : ''}>{(c.total_weight_kg / 1000).toFixed(1)}T</span>
                    <span>·</span>
                    <span>{c.total_cartons} CTN</span>
                    <span>·</span>
                    <span>{c.item_count} lots</span>
                  </div>
                </button>
              );
            })}

            {/* Top-Level Remaining Warehouse Balance / Incomplete Loading Plan Tab */}
            {(plan.unassigned_warehouse_goods?.length || 0) > 0 && (() => {
              const balActive = activeContainerIdx === -2;
              const balList = plan.unassigned_warehouse_goods || [];
              const balCbm = balList.reduce((s, u) => s + Number(u.remaining_cbm || 0), 0);
              const balWt = balList.reduce((s, u) => s + Number(u.remaining_weight_kg || 0), 0);
              const balCtn = balList.reduce((s, u) => s + Number(u.remaining_cartons || 0), 0);
              const balRiskCbm = balList.filter((u) => u.risk_tier === 'HIGH_RISK').reduce((s, u) => s + Number(u.remaining_cbm || 0), 0);
              const balRiskPct = balCbm > 0 ? Math.round((balRiskCbm / balCbm) * 100) : 0;
              const balNeedCbm = Math.max(0, targetCbm - balCbm);
              const balPct = Math.round((balCbm / Math.max(1, targetCbm)) * 100);
              return (
                <button
                  type="button"
                  onClick={() => setActiveContainerIdx(-2)}
                  className={`shrink-0 rounded-xl border px-3.5 py-2 text-left transition ${
                    balActive
                      ? 'border-amber-500 bg-amber-50 shadow-sm ring-1 ring-amber-500/30'
                      : 'border-amber-200 bg-amber-50/40 hover:border-amber-400 hover:bg-amber-50'
                  }`}
                >
                  <div className="flex items-center gap-2">
                    <span className={`text-xs font-bold ${balActive ? 'text-amber-900' : 'text-amber-800'}`}>
                      Incomplete Plan (Balance)
                    </span>
                    <span className="rounded bg-amber-200/80 px-1.5 py-0.5 text-[10px] font-bold text-amber-900">
                      {balCbm.toFixed(1)} / {targetCbm} m³ ({balPct}%)
                    </span>
                    {balRiskPct > 0 && (
                      <span className="rounded bg-rose-100 px-1.5 py-0.5 text-[9px] font-semibold text-rose-700">
                        Risk {balRiskPct}%
                      </span>
                    )}
                  </div>
                  <div className="mt-1 flex items-center gap-2 text-[10px] text-amber-700/90">
                    <span>{(balWt / 1000).toFixed(1)}T</span>
                    <span>·</span>
                    <span>{balCtn} CTN</span>
                    <span>·</span>
                    <span>
                      {balList.length} lots · {balNeedCbm > 0 ? `Need ${balNeedCbm.toFixed(1)} m³` : `Auto-pack ready`}
                    </span>
                  </div>
                </button>
              );
            })()}
          </div>

          {/* Top-Level Incomplete Loading Plan (Balance) View */}
          {activeContainerIdx === -2 && (plan.unassigned_warehouse_goods?.length || 0) > 0 && (() => {
            const balList = plan.unassigned_warehouse_goods || [];
            const balCbm = balList.reduce((s, u) => s + Number(u.remaining_cbm || 0), 0);
            const balWt = balList.reduce((s, u) => s + Number(u.remaining_weight_kg || 0), 0);
            const balCtn = balList.reduce((s, u) => s + Number(u.remaining_cartons || 0), 0);
            const balSafeCbm = balList.filter((u) => u.risk_tier === 'SAFE').reduce((s, u) => s + Number(u.remaining_cbm || 0), 0);
            const balModCbm = balList.filter((u) => u.risk_tier === 'MODERATE').reduce((s, u) => s + Number(u.remaining_cbm || 0), 0);
            const balRiskCbm = balList.filter((u) => u.risk_tier === 'HIGH_RISK').reduce((s, u) => s + Number(u.remaining_cbm || 0), 0);
            const safePct = balCbm > 0 ? Math.round((balSafeCbm / balCbm) * 100) : 100;
            const modPct = balCbm > 0 ? Math.round((balModCbm / balCbm) * 100) : 0;
            const riskPct = balCbm > 0 ? Math.round((balRiskCbm / balCbm) * 100) : 0;
            const needMoreCbm = Math.max(0, targetCbm - balCbm);
            const fillPct = Math.min(100, Math.round((balCbm / Math.max(1, targetCbm)) * 100));
            return (
              <div className="border-b border-slate-200 bg-amber-50/20 p-4 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="space-y-1.5">
                    <div className="flex flex-wrap items-center gap-2">
                      <h3 className="text-base font-bold text-amber-950">
                        Incomplete Loading Plan — Balance ({balList.length} Verified Lots)
                      </h3>
                      <span className="rounded-md bg-amber-500 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide text-white">
                        INCOMPLETE PLAN
                      </span>
                      <span className="rounded-md bg-amber-100 px-2 py-0.5 text-xs font-bold text-amber-900">
                        {balCbm.toFixed(2)} / {targetCbm} m³ ({Math.round((balCbm / Math.max(1, targetCbm)) * 100)}%)
                      </span>
                      <span className="text-xs font-semibold text-slate-700">
                        {Math.round(balWt).toLocaleString()} kg · {balCtn.toLocaleString()} CTN
                      </span>
                      {needMoreCbm > 0 ? (
                        <span className="rounded-md bg-indigo-50 px-2 py-0.5 text-[11px] font-semibold text-indigo-700">
                          Need {needMoreCbm.toFixed(2)} m³ more to auto-complete {targetCbm} m³
                        </span>
                      ) : (
                        <span className="rounded-md bg-emerald-50 px-2 py-0.5 text-[11px] font-semibold text-emerald-700">
                          Enough stock for {targetCbm} m³ container — click Refresh or Convert
                        </span>
                      )}
                      <span className="inline-flex items-center gap-1 rounded-md bg-slate-100 px-2 py-0.5 text-[10px] font-semibold text-slate-700">
                        <Lock className="h-3 w-3 text-slate-500" />
                        Auto-updates on new stock (Frozen plans locked)
                      </span>
                    </div>
                    <div className="flex flex-wrap items-center gap-3">
                      <div className="flex items-center gap-2">
                        <span className="text-[10px] font-semibold text-amber-900">Fill {fillPct}%</span>
                        <div className="h-2 w-40 overflow-hidden rounded-full bg-amber-200/70">
                          <div style={{ width: `${fillPct}%` }} className="h-full bg-amber-500 transition-all" />
                        </div>
                      </div>
                      <div className="flex h-2 w-44 overflow-hidden rounded-full bg-slate-200">
                        <div style={{ width: `${safePct}%` }} className="bg-emerald-500" />
                        <div style={{ width: `${modPct}%` }} className="bg-amber-400" />
                        <div style={{ width: `${riskPct}%` }} className="bg-rose-500" />
                      </div>
                      <div className="flex items-center gap-3 text-[11px] text-slate-600">
                        <span className="inline-flex items-center gap-1"><span className="h-2 w-2 rounded-full bg-emerald-500" />Safe {safePct}%</span>
                        <span className="inline-flex items-center gap-1"><span className="h-2 w-2 rounded-full bg-amber-400" />Mod {modPct}%</span>
                        <span className="inline-flex items-center gap-1"><span className="h-2 w-2 rounded-full bg-rose-500" />Risk {riskPct}%</span>
                      </div>
                    </div>
                  </div>
                  {!readOnly && (
                    <button
                      type="button"
                      disabled={generating}
                      onClick={() => {
                        const nextInc = Array.from(new Set([...includeReceipts, ...balList.map((u) => u.receipt)]));
                        setIncludeReceipts(nextInc);
                        handleGeneratePlan({ include: nextInc, strictTargetCbm: false });
                      }}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-amber-600 px-3 py-1.5 text-xs font-semibold text-white shadow-sm hover:bg-amber-700 disabled:opacity-50"
                    >
                      <Sparkles className="h-3.5 w-3.5" />
                      Convert Balance into Active Container Plan
                    </button>
                  )}
                </div>

                <div className="overflow-x-auto rounded-xl border border-amber-200 bg-white">
                  <table className="w-full text-left text-xs">
                    <thead className="bg-amber-50/70 text-[10px] font-bold uppercase text-amber-900">
                      <tr>
                        <th className="px-3 py-2">Receipt</th>
                        <th className="px-3 py-2">WH</th>
                        <th className="px-3 py-2">Marka / Party</th>
                        <th className="px-3 py-2">Commodity</th>
                        <th className="px-3 py-2 text-right">CTN</th>
                        <th className="px-3 py-2 text-right">CBM</th>
                        <th className="px-3 py-2 text-right">Weight (kg)</th>
                        <th className="px-3 py-2">Risk</th>
                        <th className="px-3 py-2">Action</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {balList.map((u) => (
                        <tr key={`top-bal-${u.receipt}`} className="hover:bg-amber-50/30">
                          <td className="px-3 py-2 font-mono font-bold text-indigo-700">
                            <button type="button" onClick={() => setHistoryModalTarget({ receipt: u.receipt, warehouse: u.warehouse, receiptId: u.receipt_id })} className="hover:underline">
                              #{u.receipt}
                            </button>
                          </td>
                          <td className="px-3 py-2 text-slate-600">{u.warehouse}</td>
                          <td className="px-3 py-2 font-semibold text-slate-800">{u.main_marka || u.party || '-'}</td>
                          <td className="px-3 py-2 text-slate-700 max-w-xs truncate">{u.english || u.commodity}</td>
                          <td className="px-3 py-2 text-right font-semibold">{u.remaining_cartons}</td>
                          <td className="px-3 py-2 text-right font-bold text-amber-800">{Number(u.remaining_cbm || 0).toFixed(2)}</td>
                          <td className="px-3 py-2 text-right">{Math.round(u.remaining_weight_kg || 0).toLocaleString()}</td>
                          <td className="px-3 py-2">
                            <span className={`rounded px-1.5 py-0.5 text-[10px] font-bold ${
                              u.risk_tier === 'HIGH_RISK' ? 'bg-rose-100 text-rose-700' : u.risk_tier === 'MODERATE' ? 'bg-amber-100 text-amber-800' : 'bg-emerald-100 text-emerald-700'
                            }`}>
                              {u.risk_tier}
                            </span>
                          </td>
                          <td className="px-3 py-2">
                            {!readOnly && (
                              <div className="flex flex-wrap items-center gap-1">
                                {(plan.containers || []).map((c, ci) => (
                                  <button
                                    key={`mv-${u.receipt}-${c.container_no}`}
                                    type="button"
                                    disabled={generating}
                                    onClick={() => {
                                      const nextInc = Array.from(new Set([...includeReceipts, u.receipt]));
                                      setIncludeReceipts(nextInc);
                                      const sMatch = String(c.container_no || '').match(/-C(\d+)$/i);
                                      const cSlot = sMatch ? parseInt(sMatch[1], 10) : ci + 1;
                                      handleGeneratePlan({
                                        include: nextInc,
                                        pinnedAssignments: [{ receipt: u.receipt, warehouse: c.warehouse, container_slot: cSlot }],
                                      });
                                    }}
                                    className="rounded border border-indigo-200 bg-indigo-50 px-1.5 py-0.5 text-[10px] font-semibold text-indigo-700 hover:bg-indigo-100"
                                  >
                                    + C{ci + 1}
                                  </button>
                                ))}
                              </div>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            );
          })()}

          {/* Active Container / ALL Plans Action & Metrics Header */}
          {(isAllView || activeContainer) && (
            <>
              <div className="flex flex-col gap-3 border-b border-slate-200 p-4 lg:flex-row lg:items-center lg:justify-between">
                <div className="space-y-2">
                  {isAllView ? (
                    <>
                      <div className="flex flex-wrap items-center gap-2">
                        <h3 className="text-base font-bold text-slate-900">All Loading Plans ({plan.containers.length} Containers)</h3>
                        <span className="rounded-md bg-indigo-50 px-2 py-0.5 font-mono text-[11px] font-semibold text-indigo-700">
                          Plan ID: {plan.plan_key}
                        </span>
                        <span className="text-xs font-medium text-slate-600">
                          {plan.summary.total_assigned_cbm.toFixed(2)} m³ total •{' '}
                          {Math.round(plan.summary.total_assigned_weight_kg).toLocaleString()} kg •{' '}
                          {plan.summary.total_assigned_cartons.toLocaleString()} CTN
                        </span>
                      </div>
                      <p className="text-[11px] text-slate-500">
                        Use the container dropdown on any row to shift goods between containers, check 2 items to swap, or drag a row onto any container tab above.
                      </p>
                    </>
                  ) : activeContainer ? (
                    <>
                      <div className="flex flex-wrap items-center gap-2">
                        <h3 className="text-base font-bold text-slate-900">Plan ID: {activeContainer.container_no}</h3>
                        <span className="rounded-md bg-slate-100 px-2 py-0.5 text-[11px] font-semibold text-slate-700">
                          {activeContainer.warehouse}
                        </span>
                        <span
                          className={`text-xs font-semibold ${
                            activeContainer.total_cbm > activeContainer.target_cbm + 0.5
                              ? 'text-rose-600'
                              : activeContainer.total_cbm < activeContainer.target_cbm - 0.5 &&
                                  activeContainer.total_weight_kg < activeContainer.max_weight_kg * 0.94
                                ? 'text-amber-600'
                                : 'text-emerald-700'
                          }`}
                        >
                          {activeContainer.total_cbm.toFixed(2)} / {activeContainer.target_cbm} m³ ({activeContainer.cbm_utilization_pct}%)
                          {activeContainer.total_cbm < activeContainer.target_cbm - 0.5 &&
                            activeContainer.total_weight_kg < activeContainer.max_weight_kg * 0.94 &&
                            ' • Under Compulsory 68 CBM!'}
                        </span>
                        <span className="text-slate-300">|</span>
                        <span
                          className={`text-xs font-semibold ${
                            activeContainer.total_weight_kg > activeContainer.max_weight_kg ? 'text-rose-600' : 'text-slate-600'
                          }`}
                        >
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

                      {/* PRIMARY Selected-Container Tuner: Safe Level %, CBM, Max Weight, Compulsory Receipt & Human Suggestion */}
                      {!readOnly && (() => {
                        const slotMatch = String(activeContainer.container_no || '').match(/-C(\d+)$/i);
                        const whSlot = slotMatch ? parseInt(slotMatch[1], 10) : Math.max(1, activeContainer.container_index || 1);
                        const curOv = containerOverrides[activeContainer.container_no] || {
                          container_no: activeContainer.container_no,
                          warehouse: activeContainer.warehouse,
                          container_slot: whSlot,
                          target_cbm: Number(activeContainer.target_cbm || targetCbm || 68),
                          max_weight_kg: Number(activeContainer.max_weight_kg || maxWeightKg || 28000),
                          min_safe_pct: Math.max(50, Math.min(100, Math.round(100 - Number(activeContainer.high_risk_cbm_pct || 20)))),
                          human_suggestion: '',
                        };
                        const setCurOv = (patch: Partial<typeof curOv>) => {
                          setContainerOverrides((prev) => ({
                            ...prev,
                            [activeContainer.container_no]: { ...curOv, ...patch },
                          }));
                        };
                        const inThisContainer = new Set((activeContainer.loading_sequence || []).map((x) => x.receipt));
                        const pickableReceipts = availableReceipts.filter(
                          (r) =>
                            !inThisContainer.has(r.receipt) &&
                            (mixWarehouses || !activeContainer.warehouse || r.warehouse === activeContainer.warehouse)
                        );
                        return (
                          <div className="mt-2.5 rounded-xl border border-indigo-200 bg-indigo-50/40 p-2.5 space-y-2">
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <span className="text-[11px] font-bold text-indigo-900">
                                ⚡ Tune {activeContainer.container_no} (Primary Override — Auto-Rebalances Other Plans &amp; Balance)
                              </span>
                              <div className="flex items-center gap-1.5">
                                {containerOverrides[activeContainer.container_no] && (
                                  <button
                                    type="button"
                                    disabled={generating}
                                    onClick={() => {
                                      const next = { ...containerOverrides };
                                      delete next[activeContainer.container_no];
                                      setContainerOverrides(next);
                                      handleGeneratePlan({ containerOverrides: Object.values(next) });
                                    }}
                                    className="rounded-md border border-slate-200 bg-white px-2 py-1 text-[11px] font-medium text-slate-600 hover:bg-slate-50"
                                  >
                                    Reset {activeContainer.container_no}
                                  </button>
                                )}
                                <button
                                  type="button"
                                  disabled={generating}
                                  onClick={() => {
                                    const nextMap = { ...containerOverrides, [activeContainer.container_no]: curOv };
                                    setContainerOverrides(nextMap);
                                    // Preserve ALL OTHER already-tuned/saved containers as fixed baseline pins
                                    // so editing C2 NEVER alters C1 (only C2 + remaining stock rebalance!)
                                    const baselinePins: Array<{ receipt: string; warehouse?: string; container_slot: number; loaded_cartons?: number }> = [];
                                    for (const otherC of plan?.containers || []) {
                                      if (otherC.container_no === activeContainer.container_no) continue;
                                      if (!nextMap[otherC.container_no]) continue;
                                      const oSlotM = String(otherC.container_no || '').match(/-C(\d+)$/i);
                                      const oSlot = oSlotM ? parseInt(oSlotM[1], 10) : Math.max(1, otherC.container_index || 1);
                                      for (const it of otherC.loading_sequence || []) {
                                        baselinePins.push({
                                          receipt: it.receipt,
                                          warehouse: otherC.warehouse,
                                          container_slot: oSlot,
                                          loaded_cartons: it.loaded_cartons,
                                        });
                                      }
                                    }
                                    handleGeneratePlan({
                                      containerOverrides: Object.values(nextMap),
                                      pinnedAssignments: baselinePins.length > 0 ? baselinePins : undefined,
                                    });
                                  }}
                                  className="inline-flex items-center gap-1 rounded-md bg-indigo-600 px-2.5 py-1 text-[11px] font-semibold text-white shadow-sm hover:bg-indigo-700 disabled:opacity-50"
                                >
                                  {generating ? <RefreshCw className="h-3 w-3 animate-spin" /> : <Sparkles className="h-3 w-3" />}
                                  Apply &amp; Rebalance All Plans
                                </button>
                                <button
                                  type="button"
                                  disabled={generating || busyFreezeId === activeContainer.container_no}
                                  onClick={() => handleDirectFreezeContainer(activeContainer)}
                                  className="inline-flex items-center gap-1 rounded-md bg-amber-500 px-2.5 py-1 text-[11px] font-semibold text-white shadow-sm hover:bg-amber-600 disabled:opacity-50"
                                  title="Freeze & Lock this loading plan so its receipts are removed from remaining stock and never impact other plans"
                                >
                                  <Lock className="h-3 w-3" />
                                  {busyFreezeId === activeContainer.container_no ? 'Freezing...' : 'Freeze Loading Plan'}
                                </button>
                              </div>
                            </div>

                            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 xl:grid-cols-5">
                              {/* 1. Safe Level Adjuster */}
                              <div className="rounded-lg border border-emerald-200 bg-white px-2.5 py-1.5">
                                <div className="flex items-center justify-between text-[10px] font-semibold text-emerald-800">
                                  <span>Safe Level</span>
                                  <span>{curOv.min_safe_pct}% (Risk ≤ {100 - curOv.min_safe_pct}%)</span>
                                </div>
                                <div className="mt-1 flex items-center gap-1.5">
                                  <input
                                    type="range"
                                    min={50}
                                    max={100}
                                    step={5}
                                    value={curOv.min_safe_pct}
                                    onChange={(e) => setCurOv({ min_safe_pct: Number(e.target.value) })}
                                    className="h-1.5 w-full accent-emerald-600"
                                  />
                                  <button
                                    type="button"
                                    onClick={() => setCurOv({ min_safe_pct: 100 })}
                                    className={`shrink-0 rounded px-1.5 py-0.5 text-[10px] font-bold ${
                                      curOv.min_safe_pct >= 100
                                        ? 'bg-emerald-600 text-white'
                                        : 'bg-emerald-50 text-emerald-700 hover:bg-emerald-100'
                                    }`}
                                  >
                                    100%
                                  </button>
                                </div>
                              </div>

                              {/* 2. Target CBM Adjuster */}
                              <div className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5">
                                <div className="flex items-center justify-between text-[10px] font-semibold text-slate-600">
                                  <span>Target CBM (m³)</span>
                                  <span className="text-indigo-700">{curOv.target_cbm.toFixed(1)} m³</span>
                                </div>
                                <div className="mt-1 flex items-center gap-1">
                                  <button
                                    type="button"
                                    onClick={() => setCurOv({ target_cbm: Math.max(40, Math.round((curOv.target_cbm - 0.5) * 10) / 10) })}
                                    className="h-6 w-6 rounded border border-slate-200 bg-slate-50 text-xs font-bold text-slate-700 hover:bg-slate-100"
                                  >
                                    −
                                  </button>
                                  <input
                                    type="number"
                                    step={0.5}
                                    min={40}
                                    max={74}
                                    value={curOv.target_cbm}
                                    onChange={(e) => setCurOv({ target_cbm: Math.max(40, Math.min(74, Number(e.target.value) || 68)) })}
                                    className="h-6 w-full rounded border border-slate-200 px-1.5 text-center text-xs font-semibold text-slate-900"
                                  />
                                  <button
                                    type="button"
                                    onClick={() => setCurOv({ target_cbm: Math.min(74, Math.round((curOv.target_cbm + 0.5) * 10) / 10) })}
                                    className="h-6 w-6 rounded border border-slate-200 bg-slate-50 text-xs font-bold text-slate-700 hover:bg-slate-100"
                                  >
                                    +
                                  </button>
                                </div>
                              </div>

                              {/* 3. Max Weight Adjuster */}
                              <div className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5">
                                <div className="flex items-center justify-between text-[10px] font-semibold text-slate-600">
                                  <span>Max Weight (kg)</span>
                                  <span className="text-indigo-700">{(curOv.max_weight_kg / 1000).toFixed(1)} MT</span>
                                </div>
                                <div className="mt-1 flex items-center gap-1">
                                  <button
                                    type="button"
                                    onClick={() => setCurOv({ max_weight_kg: Math.max(8000, curOv.max_weight_kg - 500) })}
                                    className="h-6 w-6 rounded border border-slate-200 bg-slate-50 text-xs font-bold text-slate-700 hover:bg-slate-100"
                                  >
                                    −
                                  </button>
                                  <input
                                    type="number"
                                    step={500}
                                    min={8000}
                                    max={30000}
                                    value={curOv.max_weight_kg}
                                    onChange={(e) => setCurOv({ max_weight_kg: Math.max(8000, Math.min(30000, Number(e.target.value) || 28000)) })}
                                    className="h-6 w-full rounded border border-slate-200 px-1.5 text-center text-xs font-semibold text-slate-900"
                                  />
                                  <button
                                    type="button"
                                    onClick={() => setCurOv({ max_weight_kg: Math.min(30000, curOv.max_weight_kg + 500) })}
                                    className="h-6 w-6 rounded border border-slate-200 bg-slate-50 text-xs font-bold text-slate-700 hover:bg-slate-100"
                                  >
                                    +
                                  </button>
                                </div>
                              </div>

                              {/* 4. Compulsory Receipt Picker for THIS Container */}
                              <div className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5">
                                <div className="text-[10px] font-semibold text-slate-600">Compulsory Receipt → {activeContainer.container_no}</div>
                                <div className="mt-1 flex items-center gap-1">
                                  <select
                                    value={compulsoryReceiptPick}
                                    onChange={(e) => setCompulsoryReceiptPick(e.target.value)}
                                    className="h-6 w-full rounded border border-slate-200 bg-white px-1 text-[11px] text-slate-800"
                                  >
                                    <option value="">Select receipt ({pickableReceipts.length})...</option>
                                    {pickableReceipts.slice(0, 60).map((r) => (
                                      <option key={`pin-opt-${r.receipt}`} value={r.receipt}>
                                        #{r.receipt} · {r.main_marka || r.party} ({r.cbm.toFixed(1)}m³)
                                      </option>
                                    ))}
                                  </select>
                                  <button
                                    type="button"
                                    disabled={!compulsoryReceiptPick || generating}
                                    onClick={() => {
                                      if (!compulsoryReceiptPick) return;
                                      const nextInc = Array.from(new Set([...includeReceipts, compulsoryReceiptPick]));
                                      setIncludeReceipts(nextInc);
                                      const nextMap = { ...containerOverrides, [activeContainer.container_no]: curOv };
                                      setContainerOverrides(nextMap);
                                      handleGeneratePlan({
                                        include: nextInc,
                                        containerOverrides: Object.values(nextMap),
                                        pinnedAssignments: [
                                          {
                                            receipt: compulsoryReceiptPick,
                                            warehouse: activeContainer.warehouse,
                                            container_slot: whSlot,
                                          },
                                        ],
                                      });
                                      setCompulsoryReceiptPick('');
                                    }}
                                    className="h-6 shrink-0 rounded bg-emerald-600 px-2 text-[10px] font-bold text-white hover:bg-emerald-700 disabled:opacity-40"
                                  >
                                    + Pin
                                  </button>
                                </div>
                              </div>

                              {/* 5. Human Suggestion / Priority Input */}
                              <div className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5">
                                <div className="text-[10px] font-semibold text-slate-600">Human Suggestion</div>
                                <input
                                  type="text"
                                  value={curOv.human_suggestion}
                                  onChange={(e) => setCurOv({ human_suggestion: e.target.value })}
                                  placeholder="e.g. Prefer HB, avoid heavy..."
                                  className="mt-1 h-6 w-full rounded border border-slate-200 px-1.5 text-[11px] text-slate-800 placeholder:text-slate-400"
                                />
                              </div>
                            </div>
                          </div>
                        );
                      })()}
                    </>
                  ) : null}
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  {/* Show Plan vs Change Plan Toggle */}
                  {!readOnly && (
                    <div className="inline-flex h-8 rounded-lg bg-slate-100 p-0.5 text-xs">
                      <button
                        type="button"
                        onClick={() => setEditMode(false)}
                        className={`inline-flex items-center gap-1 rounded-md px-2.5 font-semibold transition ${
                          !editMode ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-500 hover:text-slate-700'
                        }`}
                      >
                        <Eye className="h-3.5 w-3.5" />
                        Show Plan
                      </button>
                      <button
                        type="button"
                        onClick={() => setEditMode(true)}
                        className={`inline-flex items-center gap-1 rounded-md px-2.5 font-semibold transition ${
                          editMode ? 'bg-indigo-600 text-white shadow-sm' : 'text-slate-500 hover:text-slate-700'
                        }`}
                      >
                        <Edit3 className="h-3.5 w-3.5" />
                        Change Plan
                      </button>
                    </div>
                  )}

                  {/* ML Re-Optimize (+/-) Around User Changes */}
                  {!readOnly && Object.keys(manualPins).length > 0 && (
                    <button
                      type="button"
                      disabled={generating}
                      onClick={handleMlRebalanceAroundChanges}
                      className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-indigo-600 px-3 text-xs font-semibold text-white shadow-sm transition hover:bg-indigo-700 disabled:opacity-50"
                    >
                      <Sparkles className="h-3.5 w-3.5" />
                      ML Re-Optimize (+/-) ({Object.keys(manualPins).length} pinned)
                    </button>
                  )}

                  {!readOnly && editMode && (
                    <button
                      type="button"
                      onClick={() => handleSortSafeToRisky(isAllView ? undefined : activeContainer?.container_no)}
                      className="inline-flex h-8 items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 text-[11px] font-semibold text-slate-700 hover:bg-slate-50"
                    >
                      Sort Safe→Risky
                    </button>
                  )}

                  {!readOnly && !isAllView && activeContainer && (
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
                    onClick={() => handleExportWorkbook(isAllView ? undefined : activeContainer || undefined)}
                    className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                  >
                    <Download className="h-3.5 w-3.5" />
                    .xlsx
                  </button>

                  {onSendPlanToClearance && !isAllView && activeContainer && (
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

              {/* Clean Table Filter Strip (Filter Data + Toggle Other Description) */}
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 bg-slate-50/60 px-4 py-2 text-xs">
                <div className="flex flex-wrap items-center gap-2">
                  <select
                  value={unverifiedReasonFilter}
                  onChange={(e) => setUnverifiedReasonFilter(e.target.value)}
                  className="h-8 max-w-[200px] rounded-lg border border-slate-200 bg-white px-2 text-xs font-semibold text-slate-700"
                >
                  <option value="ALL">All Reasons ({unverifiedReasons.length})</option>
                  {unverifiedReasons.map((r) => (
                    <option key={r} value={r}>
                      {r}
                    </option>
                  ))}
                </select>
                <div className="relative">
                    <Search className="pointer-events-none absolute left-2.5 top-2 h-3.5 w-3.5 text-slate-400" />
                    <input
                      type="text"
                      value={tableSearch}
                      onChange={(e) => setTableSearch(e.target.value)}
                      placeholder="Filter receipt, item, marka, HSN..."
                      className="h-7 w-48 rounded-lg border border-slate-200 bg-white pl-8 pr-2.5 text-xs focus:border-indigo-500 focus:outline-none"
                    />
                  </div>
                  <select
                    value={tableRiskFilter}
                    onChange={(e) => setTableRiskFilter(e.target.value as any)}
                    className="h-7 rounded-lg border border-slate-200 bg-white px-2 text-xs font-medium text-slate-700"
                  >
                    <option value="ALL">All Zones</option>
                    <option value="SAFE">Safe Zone Only</option>
                    <option value="MODERATE">Moderate Only</option>
                    <option value="HIGH_RISK">Door / Risky Only</option>
                  </select>
                  <select
                    value={tableBisFilter}
                    onChange={(e) => setTableBisFilter(e.target.value as any)}
                    className="h-7 rounded-lg border border-slate-200 bg-white px-2 text-xs font-medium text-slate-700"
                  >
                    <option value="ALL">All BIS</option>
                    <option value="BIS">BIS Required Only</option>
                    <option value="NO_BIS">No BIS Only</option>
                  </select>
                  <select
                    value={tableMarkaFilter}
                    onChange={(e) => setTableMarkaFilter(e.target.value)}
                    className="h-7 max-w-[160px] rounded-lg border border-slate-200 bg-white px-2 text-xs font-medium text-slate-700"
                  >
                    <option value="ALL">All Markas ({tableMarkas.length})</option>
                    {tableMarkas.map((m) => (
                      <option key={m} value={m}>
                        {m}
                      </option>
                    ))}
                  </select>
                  {(tableSearch || tableRiskFilter !== 'ALL' || tableBisFilter !== 'ALL' || tableMarkaFilter !== 'ALL') && (
                    <button
                      type="button"
                      onClick={() => {
                        setTableSearch('');
                        setTableRiskFilter('ALL');
                        setTableBisFilter('ALL');
                        setTableMarkaFilter('ALL');
                      }}
                      className="text-[11px] font-semibold text-indigo-600 hover:underline"
                    >
                      Clear filters
                    </button>
                  )}
                </div>

                <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-[11px] font-semibold text-slate-700 hover:bg-slate-50">
                  <input
                    type="checkbox"
                    checked={showOtherDescription}
                    onChange={(e) => setShowOtherDescription(e.target.checked)}
                    className="h-3.5 w-3.5 rounded border-slate-300 text-indigo-600"
                  />
                  Show Other Description
                </label>
              </div>

              {/* Bulk Swap / Move Action Strip when items are checked */}
              {!readOnly && editMode && selectedRowKeys.length > 0 && (
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-indigo-200 bg-indigo-50/70 px-4 py-2 text-xs">
                  <div className="flex items-center gap-2 font-semibold text-indigo-900">
                    <span>{selectedRowKeys.length} item(s) selected</span>
                    {savingArrangement && <span className="text-[11px] font-normal text-indigo-600">Saving...</span>}
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    {selectedRowKeys.length === 2 && (
                      <button
                        type="button"
                        onClick={handleSwapSelectedRows}
                        className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-semibold text-white shadow-sm hover:bg-indigo-700"
                      >
                        <ArrowLeftRight className="h-3.5 w-3.5" />
                        Swap These 2 Items
                      </button>
                    )}
                    <div className="flex items-center gap-1.5">
                      <select
                        value={bulkMoveTarget}
                        onChange={(e) => setBulkMoveTarget(e.target.value)}
                        className="h-7 rounded-lg border border-indigo-200 bg-white px-2 text-xs font-medium text-slate-800"
                      >
                        <option value="">Move selected to...</option>
                        {plan.containers.map((c) => (
                          <option key={c.container_no} value={c.container_no}>
                            {c.container_no} ({c.total_cbm.toFixed(1)} m³)
                          </option>
                        ))}
                        <option value="__UNASSIGN__">Remove to Unassigned WH Stock</option>
                      </select>
                      <button
                        type="button"
                        disabled={!bulkMoveTarget}
                        onClick={() => handleBulkMoveSelected(bulkMoveTarget)}
                        className="h-7 rounded-lg bg-slate-900 px-3 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-40"
                      >
                        Move
                      </button>
                    </div>
                    <button
                      type="button"
                      onClick={() => setSelectedRowKeys([])}
                      className="text-xs font-medium text-slate-500 hover:text-slate-900"
                    >
                      Clear
                    </button>
                  </div>
                </div>
              )}

              {/* ML RISKY-GOODS SPLIT SUGGESTION BANNER (Active in NO_SPLIT Mode) */}
              {!readOnly && splitMode === 'NO_SPLIT' && noSplitRiskySuggestions.length > 0 && (
                <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-300 bg-gradient-to-r from-amber-50 via-orange-50/70 to-rose-50/60 px-3.5 py-2.5 shadow-sm">
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="inline-flex items-center rounded-full bg-amber-600 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide text-white">
                        ML Risk Split Suggestion
                      </span>
                      <span className="text-xs font-bold text-amber-950">
                        {noSplitRiskySuggestions.length} high-risk lot{noSplitRiskySuggestions.length > 1 ? 's' : ''} detected in No Split mode (learned cap ~{Math.round(noSplitRiskySuggestions[0].learnedCap)} m³/container). Splitting reduces customs hold risk:
                      </span>
                    </div>
                    <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                      {noSplitRiskySuggestions.slice(0, 3).map((s) => (
                        <button
                          key={s.rowKey}
                          type="button"
                          onClick={() => handleInlineCartonChange(s.containerNo, s.itemIdx, s.suggestedCartons)}
                          className="inline-flex items-center gap-1 rounded-lg border border-rose-300 bg-white px-2.5 py-1 text-[11px] font-semibold text-rose-900 shadow-xs transition hover:bg-rose-50"
                          title={`Split #${s.receipt} (${s.english}) in ${s.containerNo} from ${s.loadedCartons} to ${s.suggestedCartons} CTN to save ${s.savedCbm.toFixed(2)} m³ risk`}
                        >
                          <span>Split #{s.receipt}</span>
                          <span className="text-rose-600">
                            ({s.loadedCartons}→{s.suggestedCartons} CTN, -{s.savedCbm.toFixed(1)}m³)
                          </span>
                        </button>
                      ))}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      setSplitMode('EXCEPTION_ONLY');
                      handleGeneratePlan({ split: 'EXCEPTION_ONLY' });
                    }}
                    className="shrink-0 rounded-lg bg-amber-700 px-3 py-1.5 text-[11px] font-bold text-white shadow-xs transition hover:bg-amber-800"
                  >
                    Switch to Exception Split
                  </button>
                </div>
              )}

              {/* RAZOR-SHARP COMPACT INTERACTIVE LOADING MANIFEST TABLE */}
              <div className="overflow-x-auto">
                <table className="w-full min-w-[1140px] border-collapse text-left text-xs">
                  <thead>
                    <tr className="border-b border-slate-200 bg-slate-50 text-[10px] font-semibold uppercase tracking-wider text-slate-500">
                      {!readOnly && editMode && <th rowSpan={2} className="w-16 px-2 py-2 text-center">Move</th>}
                      <th rowSpan={2} className="w-36 px-2.5 py-2">Container</th>
                      <th rowSpan={2} className="w-32 px-2.5 py-2">Receipt & Zone</th>
                      <th rowSpan={2} className="w-24 px-2.5 py-2">Marka</th>
                      <th rowSpan={2} className="min-w-[175px] max-w-[220px] px-2.5 py-2">Item & Description</th>
                      <th colSpan={3} className="border-x border-slate-200 bg-indigo-50/60 px-2 py-1 text-center text-indigo-700">
                        Loading
                      </th>
                      <th colSpan={3} className="border-r border-slate-200 bg-emerald-50/60 px-2 py-1 text-center text-emerald-700">
                        Balance
                      </th>
                      <th colSpan={3} className="border-r border-slate-200 bg-slate-100/80 px-2 py-1 text-center text-slate-600">
                        Received
                      </th>
                      <th rowSpan={2} className="w-36 px-2.5 py-2">Why Loading</th>
                      <th rowSpan={2} className="w-48 px-2.5 py-2">Doc / BIS</th>
                      <th rowSpan={2} className="w-44 px-2.5 py-2">Remarks</th>
                      {!readOnly && <th rowSpan={2} className="w-14 px-2 py-2 text-center">Rules</th>}
                    </tr>
                    <tr className="border-b border-slate-200 bg-slate-50 text-[10px] font-semibold uppercase tracking-wider text-slate-500">
                      <th className="border-l border-slate-200 bg-indigo-50/30 px-2 py-1 text-right text-indigo-700">CTN</th>
                      <th className="bg-indigo-50/30 px-2 py-1 text-right text-indigo-700">CBM</th>
                      <th className="border-r border-slate-200 bg-indigo-50/30 px-2 py-1 text-right text-indigo-700">KG</th>
                      <th className="bg-emerald-50/30 px-2 py-1 text-right text-emerald-700">CTN</th>
                      <th className="bg-emerald-50/30 px-2 py-1 text-right text-emerald-700">CBM</th>
                      <th className="border-r border-slate-200 bg-emerald-50/30 px-2 py-1 text-right text-emerald-700">KG</th>
                      <th className="px-2 py-1 text-right">CTN</th>
                      <th className="px-2 py-1 text-right">CBM</th>
                      <th className="border-r border-slate-200 px-2 py-1 text-right">KG</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {displayedRows.map(({ containerNo, containerIdx, itemIdx, rowKey, row }) => {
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
                      const balOk =
                        row.loaded_cartons <= row.available_cartons &&
                        row.loaded_cbm <= row.available_cbm + 0.05;

                      // Clean deduplicated & English-translated warehouse/sales/labbler remarks
                      const seenRem = new Set<string>();
                      const pushUniqueRem = (prefix: string, val?: string, isWh = false) => {
                        const rawClean = String(val || '').trim();
                        const clean = isWh ? formatWarehouseRemarkEnglish(rawClean) : rawClean;
                        if (!clean) return '';
                        const norm = clean.toLowerCase();
                        if (seenRem.has(norm)) return '';
                        seenRem.add(norm);
                        return `${prefix}: ${clean}`;
                      };
                      const customRemarkLines = [
                        pushUniqueRem('WH', row.warehouse_remarks, true),
                        pushUniqueRem('Note', row.warehouse_notes, true),
                        pushUniqueRem('Sales', row.sales_remarks, false),
                        row.is_labbler_goods ? 'LABBLER GOODS' : '',
                      ].filter(Boolean);
                      const hasSpecialRemark = customRemarkLines.length > 0 || row.risk_tier === 'HIGH_RISK';

                      // Full readable Item & Description (NEVER hidden/truncated!)
                      const itemTitle = (row.english || row.commodity || '').trim();
                      const cleanCategory =
                        row.customer_description &&
                        !row.customer_description.toLowerCase().includes('teether') &&
                        !row.customer_description.toLowerCase().includes('hair shampoo')
                          ? row.customer_description
                          : '';
                      let subDesc = cleanCategory.trim();
                      if (subDesc.toLowerCase().startsWith(itemTitle.toLowerCase())) {
                        subDesc = subDesc.slice(itemTitle.length).replace(/^[\s\-—:(]+/, '').replace(/\)+$/, '').trim();
                      }
                      if (subDesc.toLowerCase() === itemTitle.toLowerCase()) subDesc = '';
                      if (!subDesc && row.chinese && row.chinese !== itemTitle) {
                        subDesc = row.chinese;
                      }

                      // Extract short tax/duty digest from long document_remarks so rows stay compact (~50px tall!)
                      const rawDoc = row.document_remarks || '';
                      const totalDutyMatch = rawDoc.match(/Total\s*~?([0-9.]+%)/i);
                      const vatRebateMatch = rawDoc.match(/VAT\s*Rebate\s*([0-9.]+%)/i);
                      const shortDocSummary = [
                        vatRebateMatch ? `CN Rebate ${vatRebateMatch[1]}` : '',
                        totalDutyMatch ? `IN Duty ~${totalDutyMatch[1]}` : '',
                      ]
                        .filter(Boolean)
                        .join(' • ');
                      const isDocExpanded = expandedDocKey === rowKey;

                      const rKey = row.receipt.trim().toUpperCase();
                      const splitKey = String(row.receipt_id || row.receipt || '').trim().toUpperCase();
                      const splitTotalSlices = receiptSplitMeta.get(splitKey) || 1;
                      const splitTag = `S${splitTotalSlices}`;
                      const isLockedInclude = includeReceipts.includes(rKey);
                      const isChecked = selectedRowKeys.includes(rowKey);
                      const containerLen = plan.containers[containerIdx]?.loading_sequence.length || 0;
                      const isPinnedByUser = Boolean(manualPins[rKey]);
                      const shortContainerLabel = (no: string) => no.replace('-40FT-', '-');

                      return (
                        <tr
                          key={rowKey}
                          draggable={!readOnly && editMode}
                          onDragStart={() => setDragInfo({ containerNo, itemIdx })}
                          onDragOver={(e) => {
                            if (!readOnly && editMode) e.preventDefault();
                          }}
                          onDrop={(e) => {
                            e.preventDefault();
                            if (!dragInfo) return;
                            if (dragInfo.containerNo === containerNo) {
                              handleReorderRow(containerNo, dragInfo.itemIdx, itemIdx);
                            } else {
                              handleMoveRowToContainer(dragInfo.containerNo, dragInfo.itemIdx, containerNo);
                            }
                            setDragInfo(null);
                          }}
                          className={`${accentBar} ${isChecked ? 'bg-indigo-50/50' : 'hover:bg-slate-50/90'}`}
                        >
                          {!readOnly && editMode && (
                            <td className="px-2 py-2 align-middle">
                              <div className="flex items-center justify-center gap-1">
                                <input
                                  type="checkbox"
                                  checked={isChecked}
                                  onChange={() =>
                                    setSelectedRowKeys((prev) =>
                                      prev.includes(rowKey) ? prev.filter((k) => k !== rowKey) : [...prev, rowKey]
                                    )
                                  }
                                  className="h-3.5 w-3.5 rounded border-slate-300 text-indigo-600"
                                />
                                <span title="Drag row to reorder or drop onto a container tab" className="cursor-grab text-slate-400 hover:text-slate-700">
                                  <GripVertical className="h-3.5 w-3.5" />
                                </span>
                                <div className="flex flex-col">
                                  <button
                                    type="button"
                                    disabled={itemIdx === 0}
                                    title="Move Up"
                                    onClick={() => handleReorderRow(containerNo, itemIdx, itemIdx - 1)}
                                    className="rounded p-0.5 text-slate-500 hover:bg-slate-200 disabled:opacity-25"
                                  >
                                    <ArrowUp className="h-2.5 w-2.5" />
                                  </button>
                                  <button
                                    type="button"
                                    disabled={itemIdx >= containerLen - 1}
                                    title="Move Down"
                                    onClick={() => handleReorderRow(containerNo, itemIdx, itemIdx + 1)}
                                    className="rounded p-0.5 text-slate-500 hover:bg-slate-200 disabled:opacity-25"
                                  >
                                    <ArrowDown className="h-2.5 w-2.5" />
                                  </button>
                                </div>
                              </div>
                            </td>
                          )}

                          {/* Container / Plan ID */}
                          <td className="px-2.5 py-2 align-middle">
                            {!readOnly && editMode ? (
                              <select
                                value={containerNo}
                                title={containerNo}
                                onChange={(e) => handleMoveRowToContainer(containerNo, itemIdx, e.target.value)}
                                className="w-full rounded-md border border-slate-200 bg-white px-1.5 py-1 text-[11px] font-bold text-indigo-700 focus:border-indigo-500 focus:outline-none"
                              >
                                {plan.containers.map((c) => (
                                  <option key={c.container_no} value={c.container_no}>
                                    {shortContainerLabel(c.container_no)} ({c.total_cbm.toFixed(1)}m³)
                                  </option>
                                ))}
                                <option value="__NEW_CONTAINER__">+ New Container</option>
                                <option value="__UNASSIGN__">✕ Remove to WH</option>
                              </select>
                            ) : (
                              <span className="inline-block rounded bg-indigo-50 px-1.5 py-0.5 font-mono text-[10px] font-bold text-indigo-700">
                                {shortContainerLabel(containerNo)}
                              </span>
                            )}
                            {isPinnedByUser && (
                              <div className="mt-0.5 text-[9px] font-semibold text-indigo-600">Pinned</div>
                            )}
                          </td>

                          {/* Receipt, Date & Zone (compact 2-line cell) */}
                          <td className="px-2.5 py-2 align-middle">
                            <div className="flex items-center gap-1.5">
                              <button
                                type="button"
                                onClick={() =>
                                  setHistoryModalTarget({
                                    receipt: row.receipt,
                                    warehouse: row.warehouse,
                                    receiptId: row.receipt_id,
                                    splitKey,
                                  })
                                }
                                title={
                                  splitTotalSlices === 1
                                    ? `${row.receipt}-S1: Single whole-lot slice (not split). Click to view history.`
                                    : `${row.receipt}-${splitTag}: Split into ${splitTotalSlices} slices. Click to view history.`
                                }
                                className="cursor-pointer text-left font-bold text-indigo-700 underline decoration-indigo-300 underline-offset-2 transition hover:text-indigo-900 hover:decoration-indigo-600 whitespace-nowrap"
                              >
                                {row.receipt}
                                <span
                                  className={`font-mono font-black ${
                                    splitTotalSlices > 1 ? 'text-amber-700' : 'text-slate-600'
                                  }`}
                                >
                                  -{splitTag}
                                </span>
                              </button>
                              <span className={`rounded px-1.5 py-0.5 text-[9px] font-bold ${zonePill}`}>
                                #{row.sequence_no} {row.zone === 'FRONT_SAFE' ? 'Safe' : row.zone === 'MID_MODERATE' ? 'Mid' : 'Door'}
                              </span>
                            </div>
                            <div className="mt-0.5 flex items-center gap-1.5 text-[10px] text-slate-400">
                              <span>{row.date || '-'}</span>
                              {balOk ? (
                                <span className="font-semibold text-emerald-600">✓ Bal</span>
                              ) : (
                                <span className="font-bold text-rose-600">! Bal</span>
                              )}
                              {row.mandatory_included && (
                                <span className="rounded bg-emerald-600 px-1 text-[9px] font-bold text-white">★</span>
                              )}
                            </div>
                          </td>

                          {/* Main / Sub Marka */}
                          <td className="px-2.5 py-2 align-middle">
                            <div className="truncate font-semibold text-slate-800">{row.main_marka || '-'}</div>
                            {row.sub_marka && <div className="truncate text-[10px] text-slate-400">{row.sub_marka}</div>}
                          </td>

                          {/* Item -> Description -> Toggleable Other Description (NEVER hidden!) */}
                          <td className="min-w-[210px] max-w-[270px] px-2.5 py-2 align-middle">
                            <div className="flex flex-wrap items-center gap-1">
                              <span className="whitespace-normal break-words font-semibold leading-snug text-slate-900">
                                {itemTitle}
                              </span>
                              {(() => {
                                const descStr = row.customer_description || '';
                                const isConfirmedCopy = /^\[COPY\b/i.test(descStr);
                                const isPossibleCopy = /^\[POSSIBLE COPY\b/i.test(descStr);
                                return (
                                  <span
                                    className={`inline-block rounded px-1.5 py-0.2 text-[9px] font-bold ${
                                      isConfirmedCopy
                                        ? 'bg-rose-600 text-white'
                                        : isPossibleCopy
                                          ? 'bg-amber-500 text-white'
                                          : 'bg-emerald-50 text-emerald-700 ring-1 ring-emerald-200'
                                    }`}
                                  >
                                    {isConfirmedCopy ? 'COPY' : isPossibleCopy ? 'POSSIBLE COPY' : 'NON-COPY'}
                                  </span>
                                );
                              })()}
                              <button
                                type="button"
                                onClick={() => setInspectComplianceRow(row)}
                                title="Click (?) to view all Sales Head & Customs tags, Risk %, BIS, HSN, Copy ML & Remarks"
                                className="inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-full bg-indigo-600 text-[10px] font-black text-white shadow-2xs hover:bg-indigo-700"
                              >
                                ?
                              </button>
                            </div>
                            {subDesc && (
                              <div className="mt-0.5 whitespace-normal break-words text-[11px] leading-snug text-slate-600">
                                {subDesc.replace(/^\[(COPY[^\]]*|POSSIBLE COPY[^\]]*|NON-COPY)\]\s*/i, '')}
                              </div>
                            )}
                            {showOtherDescription && (
                              <div className="mt-1.5 space-y-0.5 rounded-md border border-slate-200 bg-slate-50 px-2 py-1 text-[10px] leading-snug text-slate-600">
                                {row.party && (
                                  <div>
                                    <span className="font-semibold text-slate-700">Party:</span> {row.party}
                                  </div>
                                )}
                                {row.packaging && (
                                  <div>
                                    <span className="font-semibold text-slate-700">Pkg:</span> {row.packaging}
                                    {row.density_kg_per_cbm > 0 ? ` • ${Math.round(row.density_kg_per_cbm)} kg/m³` : ''}
                                  </div>
                                )}
                                {row.chinese && row.chinese !== itemTitle && (
                                  <div>
                                    <span className="font-semibold text-slate-700">CN:</span> {row.chinese}
                                  </div>
                                )}
                                {row.why_loading && (
                                  <div>
                                    <span className="font-semibold text-slate-700">Plan:</span> {row.why_loading}
                                  </div>
                                )}
                                {rawDoc && (
                                  <div className="text-slate-500">{rawDoc}</div>
                                )}
                              </div>
                            )}
                            {row.is_partial_split && (
                              <span className="mt-0.5 inline-block rounded bg-amber-100 px-1.5 py-0.5 text-[9px] font-bold text-amber-800">
                                Split {row.loaded_cartons}/{row.available_cartons}
                              </span>
                            )}
                          </td>

                          {/* Loading to Container */}
                          <td className="border-l border-slate-100 bg-indigo-50/15 px-1.5 py-2 text-right align-middle font-bold tabular-nums text-slate-900">
                            {!readOnly && editMode ? (
                              <input
                                type="number"
                                min={1}
                                max={Math.max(1, row.available_cartons)}
                                defaultValue={row.loaded_cartons}
                                key={`${rowKey}-ctn-${row.loaded_cartons}`}
                                onBlur={(e) => {
                                  const val = parseInt(e.target.value, 10);
                                  if (Number.isFinite(val) && val !== row.loaded_cartons) {
                                    handleInlineCartonChange(containerNo, itemIdx, val);
                                  }
                                }}
                                onKeyDown={(e) => {
                                  if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
                                }}
                                className="w-12 rounded border border-indigo-200 bg-white px-1 py-0.5 text-right text-xs font-bold text-slate-900 focus:border-indigo-500 focus:outline-none"
                              />
                            ) : (
                              row.loaded_cartons
                            )}
                          </td>
                          <td className="bg-indigo-50/15 px-1.5 py-2 text-right align-middle font-bold tabular-nums text-indigo-700">
                            {row.loaded_cbm.toFixed(2)}
                          </td>
                          <td className="border-r border-slate-100 bg-indigo-50/15 px-1.5 py-2 text-right align-middle font-medium tabular-nums text-slate-700">
                            {Math.round(row.loaded_weight_kg).toLocaleString()}
                          </td>

                          {/* Pending / Non-Optimized Container Balance */}
                          {(() => {
                            const breakdown = receiptPlanBreakdown.get(splitKey);
                            const pendCtn = breakdown ? Math.round(breakdown.pendingTotal.ctn) : 0;
                            const pendCbm = breakdown ? breakdown.pendingTotal.cbm : 0;
                            const pendKg = breakdown ? Math.round(breakdown.pendingTotal.kg) : 0;
                            const hasPending = pendCtn > 0;
                            const pendingCntrNames = breakdown?.pendingContainers.map((pc) => shortContainerLabel(pc.container_no)) || [];
                            return (
                              <>
                                <td
                                  className={`bg-emerald-50/15 px-1.5 py-2 text-right align-middle font-semibold tabular-nums ${
                                    hasPending ? 'text-amber-700' : 'text-slate-400'
                                  }`}
                                  title={
                                    hasPending
                                      ? pendingCntrNames.length > 0
                                        ? `In pending/incomplete container(s): ${pendingCntrNames.join(', ')}`
                                        : 'Unassigned pending warehouse stock'
                                      : '0 pending — 100% allocated to 68 CBM optimized containers'
                                  }
                                >
                                  <div>{pendCtn}</div>
                                  {hasPending && pendingCntrNames.length > 0 && (
                                    <div className="text-[9px] font-bold text-amber-600 leading-none mt-0.5">
                                      Pending ({pendingCntrNames.join(', ')})
                                    </div>
                                  )}
                                  {hasPending && pendingCntrNames.length === 0 && (
                                    <div className="text-[9px] font-bold text-slate-500 leading-none mt-0.5">
                                      Unassigned
                                    </div>
                                  )}
                                </td>
                                <td
                                  className={`bg-emerald-50/15 px-1.5 py-2 text-right align-middle font-semibold tabular-nums ${
                                    hasPending ? 'text-amber-700' : 'text-slate-400'
                                  }`}
                                >
                                  {pendCbm.toFixed(2)}
                                </td>
                                <td
                                  className={`border-r border-slate-100 bg-emerald-50/15 px-1.5 py-2 text-right align-middle tabular-nums ${
                                    hasPending ? 'text-amber-700 font-medium' : 'text-slate-400'
                                  }`}
                                >
                                  {pendKg.toLocaleString()}
                                </td>
                              </>
                            );
                          })()}

                          {/* Received in WH */}
                          <td className="px-1.5 py-2 text-right align-middle tabular-nums text-slate-500">
                            {row.received_cartons ?? row.available_cartons}
                          </td>
                          <td className="px-1.5 py-2 text-right align-middle tabular-nums text-slate-500">
                            {(row.received_cbm ?? row.available_cbm).toFixed(2)}
                          </td>
                          <td className="border-r border-slate-100 px-1.5 py-2 text-right align-middle tabular-nums text-slate-500">
                            {Math.round(row.received_weight_kg ?? row.available_weight_kg).toLocaleString()}
                          </td>

                          {/* Compact Why Loading Pills */}
                          <td className="px-2.5 py-2 align-middle">
                            <div className="flex flex-wrap gap-1">
                              <span className={`rounded px-1.5 py-0.5 text-[10px] font-semibold ${zonePill}`}>
                                {row.zone === 'FRONT_SAFE' ? 'Front Safe' : row.zone === 'MID_MODERATE' ? 'Mid Zone' : 'Door Risk'}
                              </span>
                              <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-medium text-slate-600">
                                {row.mandatory_included
                                  ? 'User Lock'
                                  : row.is_partial_split
                                    ? '68 CBM Split'
                                    : 'Whole Lot'}
                              </span>
                            </div>
                          </td>

                          {/* Compact Doc / BIS (2 lines + expandable full details!) */}
                          <td className="px-2.5 py-2 align-middle">
                            <div className="flex flex-wrap items-center gap-1">
                              {row.bis_required ? (
                                <span className="rounded bg-rose-100 px-1.5 py-0.5 text-[10px] font-bold text-rose-800">
                                  BIS REQ
                                </span>
                              ) : (
                                <span className="rounded bg-emerald-50 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-700">
                                  No BIS
                                </span>
                              )}
                              {row.hsn_code && (
                                <span className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-slate-700">
                                  {row.hsn_code}
                                </span>
                              )}
                            </div>
                            <div className="mt-0.5 flex items-center gap-1.5 text-[10px] text-slate-500">
                              <span className="truncate">{shortDocSummary || 'Standard Clearance'}</span>
                              {rawDoc && (
                                <button
                                  type="button"
                                  onClick={() => setExpandedDocKey(isDocExpanded ? null : rowKey)}
                                  className="shrink-0 font-semibold text-indigo-600 hover:underline"
                                >
                                  {isDocExpanded ? 'Hide' : 'Details'}
                                </button>
                              )}
                            </div>
                            {isDocExpanded && (
                              <div className="mt-1.5 max-w-[260px] rounded-md border border-slate-200 bg-slate-50 p-2 text-[10px] leading-relaxed text-slate-700">
                                {rawDoc}
                              </div>
                            )}
                          </td>

                          {/* Highlighted Clean English Remarks (NEVER hidden/clipped!) */}
                          <td className="min-w-[160px] max-w-[230px] px-2.5 py-2 align-middle text-[11px]">
                            {hasSpecialRemark ? (
                              <div
                                className={`space-y-0.5 rounded border-l-2 px-2 py-1 text-[10px] font-semibold leading-snug ${
                                  row.risk_tier === 'HIGH_RISK'
                                    ? 'border-rose-500 bg-rose-50 text-rose-900'
                                    : 'border-amber-400 bg-amber-50 text-amber-950'
                                }`}
                              >
                                {customRemarkLines.length > 0 && (
                                  <div className="whitespace-normal break-words">{customRemarkLines.join(' • ')}</div>
                                )}
                                {row.why_risky && row.risk_tier !== 'SAFE' && (
                                  <div className="whitespace-normal break-words text-rose-700">⚠ {row.why_risky}</div>
                                )}
                                {!readOnly && splitMode === 'NO_SPLIT' && noSplitSuggestionByRowKey.has(rowKey) && (() => {
                                  const sug = noSplitSuggestionByRowKey.get(rowKey)!;
                                  return (
                                    <button
                                      type="button"
                                      onClick={() => handleInlineCartonChange(containerNo, itemIdx, sug.suggestedCartons)}
                                      className="mt-1 inline-flex items-center gap-1 rounded bg-amber-600 px-1.5 py-0.5 text-[10px] font-bold text-white hover:bg-amber-700"
                                      title={`ML Suggestion: Split risky lot to ${sug.suggestedCartons} CTN (-${sug.savedCbm.toFixed(1)} m³ risk)`}
                                    >
                                      🤖 Split {sug.loadedCartons}→{sug.suggestedCartons} CTN
                                    </button>
                                  );
                                })()}
                              </div>
                            ) : (
                              <span className="text-[11px] text-slate-400">Safe General Cargo</span>
                            )}
                          </td>

                          {!readOnly && (
                            <td className="px-1.5 py-2 align-middle text-center">
                              <div className="flex items-center justify-center gap-1">
                                <button
                                  type="button"
                                  title={isLockedInclude ? 'Remove Compulsory Load' : 'Compulsory Load'}
                                  onClick={() => {
                                    const nextInc = isLockedInclude
                                      ? includeReceipts.filter((x) => x !== rKey)
                                      : Array.from(new Set([...includeReceipts, rKey]));
                                    const nextExc = excludeReceipts.filter((x) => x !== rKey);
                                    setIncludeReceipts(nextInc);
                                    setExcludeReceipts(nextExc);
                                    handleGeneratePlan({ include: nextInc, exclude: nextExc });
                                  }}
                                  className={`rounded p-1 transition ${
                                    isLockedInclude
                                      ? 'bg-emerald-600 text-white'
                                      : 'bg-slate-100 text-slate-500 hover:bg-emerald-100 hover:text-emerald-700'
                                  }`}
                                >
                                  <Star className="h-3 w-3" />
                                </button>
                                <button
                                  type="button"
                                  title="Compulsory Exclude"
                                  onClick={() => {
                                    const nextExc = Array.from(new Set([...excludeReceipts, rKey]));
                                    const nextInc = includeReceipts.filter((x) => x !== rKey);
                                    setExcludeReceipts(nextExc);
                                    setIncludeReceipts(nextInc);
                                    handleGeneratePlan({ include: nextInc, exclude: nextExc });
                                  }}
                                  className="rounded bg-slate-100 p-1 text-slate-500 transition hover:bg-rose-100 hover:text-rose-700"
                                >
                                  <Ban className="h-3 w-3" />
                                </button>
                              </div>
                            </td>
                          )}
                        </tr>
                      );
                    })}
                  </tbody>
                  {displayedRows.length > 0 && (
                    <tfoot>
                      <tr className="border-t-2 border-slate-200 bg-slate-50 font-bold text-slate-900">
                        <td colSpan={!readOnly && editMode ? 5 : 4} className="px-3 py-2.5 text-xs">
                          TOTAL ({displayedRows.length} lots)
                        </td>
                        <td className="border-l border-slate-200 bg-indigo-50/40 px-1.5 py-2.5 text-right tabular-nums">
                          {displayedRows.reduce((s, d) => s + d.row.loaded_cartons, 0).toLocaleString()}
                        </td>
                        <td className="bg-indigo-50/40 px-1.5 py-2.5 text-right tabular-nums text-indigo-700">
                          {displayedRows.reduce((s, d) => s + d.row.loaded_cbm, 0).toFixed(2)}
                        </td>
                        <td className="border-r border-slate-200 bg-indigo-50/40 px-1.5 py-2.5 text-right tabular-nums">
                          {Math.round(displayedRows.reduce((s, d) => s + d.row.loaded_weight_kg, 0)).toLocaleString()}
                        </td>
                        <td className="bg-emerald-50/40 px-1.5 py-2.5 text-right tabular-nums text-emerald-800">
                          {displayedRows.reduce((s, d) => s + d.row.available_cartons, 0).toLocaleString()}
                        </td>
                        <td className="bg-emerald-50/40 px-1.5 py-2.5 text-right tabular-nums text-emerald-700">
                          {displayedRows.reduce((s, d) => s + d.row.available_cbm, 0).toFixed(2)}
                        </td>
                        <td className="border-r border-slate-200 bg-emerald-50/40 px-1.5 py-2.5 text-right tabular-nums text-emerald-700">
                          {Math.round(displayedRows.reduce((s, d) => s + d.row.available_weight_kg, 0)).toLocaleString()}
                        </td>
                        <td className="px-1.5 py-2.5 text-right tabular-nums text-slate-600">
                          {displayedRows.reduce((s, d) => s + (d.row.received_cartons ?? d.row.available_cartons), 0).toLocaleString()}
                        </td>
                        <td className="px-1.5 py-2.5 text-right tabular-nums text-slate-600">
                          {displayedRows.reduce((s, d) => s + (d.row.received_cbm ?? d.row.available_cbm), 0).toFixed(2)}
                        </td>
                        <td className="border-r border-slate-200 px-1.5 py-2.5 text-right tabular-nums text-slate-600">
                          {Math.round(displayedRows.reduce((s, d) => s + (d.row.received_weight_kg ?? d.row.available_weight_kg), 0)).toLocaleString()}
                        </td>
                        <td colSpan={!readOnly ? 4 : 3} className="px-2.5 py-2.5 text-[11px] font-medium text-slate-500">
                          {isAllView ? `${plan.containers.length} full 40ft container(s)` : activeContainer ? `${activeContainer.cbm_utilization_pct}% of ${activeContainer.target_cbm} m³` : ''}
                        </td>
                      </tr>
                    </tfoot>
                  )}
                </table>
              </div>
            </>
          )}
        </div>
      )}

      {/* 6. REMAINING WAREHOUSE BALANCE (NOT INCLUDED IN LOADING PLAN — ALWAYS VISIBLE TO PICK) */}
      {plan && (
        <div
          ref={unassignedSectionRef}
          className="overflow-hidden rounded-2xl border border-amber-200 bg-white shadow-sm"
        >
          <div className="flex flex-wrap items-center justify-between gap-2 bg-amber-50/80 px-4 py-3">
            <button
              type="button"
              onClick={() => setShowUnassigned((v) => !v)}
              className="flex items-center gap-2 text-left"
            >
              <Layers className="h-4 w-4 text-amber-700" />
              <div>
                <div className="text-xs font-bold text-amber-950">
                  Remaining Warehouse Balance — Not Included in Loading Plan ({unassignedStats.count} receipts •{' '}
                  {unassignedStats.ctn.toLocaleString()} CTN • {unassignedStats.cbm.toFixed(2)} m³ •{' '}
                  {unassignedStats.kg.toLocaleString()} kg)
                </div>
                <div className="text-[11px] text-amber-800">
                  Verified stock left over after optimizing containers — pick any receipt directly into a container or mark Compulsory.
                </div>
              </div>
            </button>
            <button
              type="button"
              onClick={() => setShowUnassigned((v) => !v)}
              className="inline-flex items-center gap-1 rounded-lg border border-amber-300 bg-white px-2.5 py-1 text-[11px] font-semibold text-amber-900 hover:bg-amber-50"
            >
              {showUnassigned ? 'Hide' : 'Show'}
              {showUnassigned ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
            </button>
          </div>

          {showUnassigned && (
            <div className="border-t border-amber-100">
              {unassignedStats.count === 0 ? (
                <div className="flex items-center gap-2 px-4 py-3 text-xs font-medium text-emerald-700">
                  <CheckCircle2 className="h-4 w-4 text-emerald-600" />
                  100% of verified available warehouse stock has been included in the Loading Plan — 0 remaining balance.
                </div>
              ) : (
                <>
                  {/* Filter bar for Remaining Balance */}
                  <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 bg-slate-50/70 px-4 py-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <div className="relative">
                        <Search className="pointer-events-none absolute left-2.5 top-2 h-3.5 w-3.5 text-slate-400" />
                        <input
                          type="text"
                          value={unassignedSearch}
                          onChange={(e) => setUnassignedSearch(e.target.value)}
                          placeholder="Search receipt, marka, item..."
                          className="h-7 w-52 rounded-lg border border-slate-200 bg-white pl-7 pr-2.5 text-xs focus:border-amber-500 focus:outline-none"
                        />
                      </div>
                      {unassignedStats.warehouses.length > 1 && (
                        <select
                          value={unassignedWhFilter}
                          onChange={(e) => setUnassignedWhFilter(e.target.value)}
                          className="h-7 rounded-lg border border-slate-200 bg-white px-2 text-xs font-medium text-slate-700 focus:border-amber-500 focus:outline-none"
                        >
                          <option value="ALL">All Warehouses ({unassignedStats.warehouses.length})</option>
                          {unassignedStats.warehouses.map((w) => (
                            <option key={w} value={w}>
                              {w}
                            </option>
                          ))}
                        </select>
                      )}
                      {unassignedStats.markas.length > 1 && (
                        <select
                          value={unassignedMarkaFilter}
                          onChange={(e) => setUnassignedMarkaFilter(e.target.value)}
                          className="h-7 max-w-[180px] rounded-lg border border-slate-200 bg-white px-2 text-xs font-medium text-slate-700 focus:border-amber-500 focus:outline-none"
                        >
                          <option value="ALL">All Markas ({unassignedStats.markas.length})</option>
                          {unassignedStats.markas.map((m) => (
                            <option key={m} value={m}>
                              {m}
                            </option>
                          ))}
                        </select>
                      )}
                    </div>
                    <span className="text-[11px] font-medium text-slate-500">
                      Showing {filteredUnassignedGoods.length} of {unassignedStats.count} remaining receipt(s)
                    </span>
                  </div>

                  <div className="max-h-[420px] overflow-auto">
                    <table className="w-full min-w-[980px] text-left text-xs">
                      <thead className="sticky top-0 bg-slate-50 text-[10px] font-semibold uppercase tracking-wider text-slate-500">
                        <tr className="border-b border-slate-200">
                          <th className="px-3 py-2">WH</th>
                          <th className="px-3 py-2">Receipt</th>
                          <th className="px-3 py-2">Date</th>
                          <th className="px-3 py-2">Marka</th>
                          <th className="px-3 py-2">Item & Risk</th>
                          <th className="px-3 py-2 text-right">CTN</th>
                          <th className="px-3 py-2 text-right">CBM</th>
                          <th className="px-3 py-2 text-right">Weight (kg)</th>
                          <th className="px-3 py-2">Why Not Loaded</th>
                          <th className="px-3 py-2 text-right">Pick into Plan</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {filteredUnassignedGoods.map(({ u, idx }) => {
                          const riskPill =
                            u.risk_tier === 'HIGH_RISK'
                              ? 'bg-rose-100 text-rose-800'
                              : u.risk_tier === 'MODERATE'
                                ? 'bg-amber-100 text-amber-900'
                                : 'bg-emerald-100 text-emerald-800';
                          return (
                            <tr key={`${u.receipt_id}-${idx}`} className="hover:bg-amber-50/40">
                              <td className="px-3 py-2 font-semibold text-slate-700">{u.warehouse}</td>
                              <td className="px-3 py-2">
                                <button
                                  type="button"
                                  onClick={() => setHistoryModalTarget({ receipt: u.receipt, warehouse: u.warehouse, receiptId: u.receipt_id })}
                                  title="Click to view full receipt loading & container history"
                                  className="cursor-pointer text-left font-bold text-indigo-700 underline decoration-indigo-300 underline-offset-2 transition hover:text-indigo-900 hover:decoration-indigo-600"
                                >
                                  {u.receipt}
                                </button>
                              </td>
                              <td className="px-3 py-2 text-slate-500">{u.date || '-'}</td>
                              <td className="px-3 py-2 font-medium text-slate-800">{u.main_marka || u.party || '-'}</td>
                              <td className="max-w-[240px] whitespace-normal break-words px-3 py-2 text-slate-800">
                                <div className="font-medium leading-snug">{u.english || u.commodity}</div>
                                <span className={`mt-0.5 inline-block rounded px-1.5 py-0.5 text-[9px] font-bold ${riskPill}`}>
                                  {u.risk_tier === 'HIGH_RISK' ? 'High Risk' : u.risk_tier === 'MODERATE' ? 'Moderate' : 'Safe'} ·{' '}
                                  {Math.round((u.risk_score || 0) * 100)}%
                                </span>
                              </td>
                              <td className="px-3 py-2 text-right font-semibold tabular-nums text-slate-900">
                                {u.remaining_cartons}
                              </td>
                              <td className="px-3 py-2 text-right font-semibold tabular-nums text-slate-900">
                                {u.remaining_cbm.toFixed(2)}
                              </td>
                              <td className="px-3 py-2 text-right tabular-nums text-slate-700">
                                {Math.round(u.remaining_weight_kg).toLocaleString()}
                              </td>
                              <td className="max-w-[200px] whitespace-normal break-words px-3 py-2 text-[11px] text-slate-500">
                                {u.reason}
                              </td>
                              <td className="px-3 py-2 text-right">
                                <div className="inline-flex items-center gap-1.5">
                                  {!readOnly && plan.containers.length > 0 && (
                                    <select
                                      defaultValue=""
                                      onChange={(e) => {
                                        if (e.target.value) {
                                          handleAddUnassignedToContainer(idx, e.target.value);
                                          e.target.value = '';
                                        }
                                      }}
                                      className="rounded-md border border-emerald-300 bg-emerald-50 px-2 py-1 text-[11px] font-semibold text-emerald-800 focus:outline-none"
                                    >
                                      <option value="">+ Pick to Container...</option>
                                      {plan.containers.map((c) => (
                                        <option key={c.container_no} value={c.container_no}>
                                          {c.container_no} ({c.total_cbm.toFixed(1)}m³)
                                        </option>
                                      ))}
                                    </select>
                                  )}
                                  {!readOnly && (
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
                                      + Compulsory
                                    </button>
                                  )}
                                </div>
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

      {/* ? Compliance, Sales Head Tagging & Risk Inspector Modal */}
      {inspectComplianceRow && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/55 p-4 backdrop-blur-sm"
          onClick={() => setInspectComplianceRow(null)}
        >
          <div
            className="flex max-h-[85vh] w-full max-w-2xl flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between gap-2 bg-slate-900 px-5 py-3.5 text-white">
              <div>
                <h3 className="text-sm font-black">
                  Receipt #{inspectComplianceRow.receipt} • {inspectComplianceRow.english || inspectComplianceRow.commodity}
                </h3>
                <p className="mt-0.5 text-[11px] text-slate-300">
                  {inspectComplianceRow.warehouse} · Marka: {inspectComplianceRow.main_marka || '-'}
                  {inspectComplianceRow.sub_marka ? ` / ${inspectComplianceRow.sub_marka}` : ''} · Date: {inspectComplianceRow.date || '-'}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setInspectComplianceRow(null)}
                className="rounded-lg bg-slate-800 p-1.5 text-slate-200 hover:bg-slate-700"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="flex-1 space-y-3 overflow-y-auto p-4 text-xs text-slate-800">
              {/* Tag Summary Strip */}
              <div className="flex flex-wrap items-center gap-1.5">
                <span
                  className={`rounded-md px-2 py-0.5 text-[11px] font-bold ${
                    inspectComplianceRow.zone === 'FRONT_SAFE'
                      ? 'bg-emerald-100 text-emerald-800'
                      : inspectComplianceRow.zone === 'MID_MODERATE'
                        ? 'bg-amber-100 text-amber-900'
                        : 'bg-rose-100 text-rose-800'
                  }`}
                >
                  #{inspectComplianceRow.sequence_no} {inspectComplianceRow.zone_label || inspectComplianceRow.zone}
                </span>
                <span className="rounded-md bg-slate-100 px-2 py-0.5 text-[11px] font-bold text-slate-800">
                  Risk {Math.round(inspectComplianceRow.risk_score * 100)}% ({inspectComplianceRow.risk_tier})
                </span>
                <span
                  className={`rounded-md px-2 py-0.5 text-[11px] font-bold ${
                    inspectComplianceRow.bis_required ? 'bg-amber-100 text-amber-900' : 'bg-emerald-100 text-emerald-800'
                  }`}
                >
                  {inspectComplianceRow.bis_required ? 'BIS Mandatory' : 'No BIS'}
                </span>
                {inspectComplianceRow.hsn_code && (
                  <span className="rounded-md bg-indigo-50 px-2 py-0.5 font-mono text-[11px] font-bold text-indigo-800">
                    HSN {inspectComplianceRow.hsn_code} · {inspectComplianceRow.gst_rate ?? 18}% GST
                  </span>
                )}
              </div>

              {/* Description & Copy ML */}
              {inspectComplianceRow.customer_description && (
                <div className="rounded-xl border border-slate-200 bg-slate-50 p-3">
                  <div className="text-[10px] font-bold uppercase text-slate-500">Description &amp; Copy ML Tag</div>
                  <div className="mt-1 font-semibold text-slate-900">{inspectComplianceRow.customer_description}</div>
                </div>
              )}

              {/* Loading vs Balance vs Received */}
              <div className="grid grid-cols-3 gap-2 rounded-xl border border-slate-200 bg-white p-3 text-center">
                <div className="rounded-lg bg-indigo-50/70 p-2">
                  <div className="text-[10px] font-bold uppercase text-indigo-700">Loading Now</div>
                  <div className="mt-0.5 font-bold text-slate-900">
                    {inspectComplianceRow.loaded_cartons} ctn · {inspectComplianceRow.loaded_cbm.toFixed(2)} m³ ·{' '}
                    {Math.round(inspectComplianceRow.loaded_weight_kg)} kg
                  </div>
                </div>
                <div className="rounded-lg bg-emerald-50/70 p-2">
                  <div className="text-[10px] font-bold uppercase text-emerald-700">WH Balance</div>
                  <div className="mt-0.5 font-bold text-slate-900">
                    {inspectComplianceRow.available_cartons} ctn · {inspectComplianceRow.available_cbm.toFixed(2)} m³ ·{' '}
                    {Math.round(inspectComplianceRow.available_weight_kg)} kg
                  </div>
                </div>
                <div className="rounded-lg bg-slate-50 p-2">
                  <div className="text-[10px] font-bold uppercase text-slate-500">Total Received</div>
                  <div className="mt-0.5 font-bold text-slate-900">
                    {inspectComplianceRow.received_cartons ?? inspectComplianceRow.available_cartons} ctn ·{' '}
                    {(inspectComplianceRow.received_cbm ?? inspectComplianceRow.available_cbm).toFixed(2)} m³ ·{' '}
                    {Math.round(inspectComplianceRow.received_weight_kg ?? inspectComplianceRow.available_weight_kg)} kg
                  </div>
                </div>
              </div>

              {/* Risk Reasons & Customs Rules */}
              <div className="space-y-2 rounded-xl border border-amber-200 bg-amber-50/40 p-3">
                <div className="text-[11px] font-black text-amber-950">Risk &amp; Special Cargo Reasons</div>
                <ul className="list-disc space-y-1 pl-4 text-[11px] text-slate-700">
                  {(inspectComplianceRow.risk_reasons || []).map((r, i) => (
                    <li key={i}>{r}</li>
                  ))}
                </ul>
              </div>

              {/* China & India Customs + Documents */}
              <div className="space-y-1.5 rounded-xl border border-indigo-200 bg-indigo-50/40 p-3 text-[11px]">
                <div>
                  <span className="font-bold text-rose-800">China Customs:</span>{' '}
                  {inspectComplianceRow.china_customs_remarks || 'Standard Export Declaration'}
                </div>
                <div>
                  <span className="font-bold text-emerald-800">India Customs:</span>{' '}
                  {inspectComplianceRow.india_customs_remarks || 'Standard CBIC Assessment'}
                </div>
                {inspectComplianceRow.document_remarks && (
                  <div>
                    <span className="font-bold text-indigo-900">Documents:</span> {inspectComplianceRow.document_remarks}
                  </div>
                )}
              </div>

              {/* Warehouse & Sales Head Remarks */}
              {(inspectComplianceRow.sales_remarks || inspectComplianceRow.warehouse_remarks || inspectComplianceRow.warehouse_notes || inspectComplianceRow.ai_clearance_summary) && (
                <div className="space-y-1.5 rounded-xl border border-slate-200 bg-white p-3 text-[11px]">
                  {inspectComplianceRow.sales_remarks && (
                    <div>
                      <span className="font-bold text-slate-900">Sales Head Note:</span> {inspectComplianceRow.sales_remarks}
                    </div>
                  )}
                  {(inspectComplianceRow.warehouse_remarks || inspectComplianceRow.warehouse_notes) && (
                    <div>
                      <span className="font-bold text-slate-700">Warehouse Note:</span>{' '}
                      {inspectComplianceRow.warehouse_remarks || inspectComplianceRow.warehouse_notes}
                    </div>
                  )}
                  {inspectComplianceRow.ai_clearance_summary && (
                    <div className="whitespace-pre-line text-slate-600">{inspectComplianceRow.ai_clearance_summary}</div>
                  )}
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Full Receipt History Modal (Received / Loaded in Containers / DB vs China Balance) */}
        </>
      )}
      <ReceiptHistoryModal
        receipt={historyModalTarget?.receipt || null}
        warehouse={historyModalTarget?.warehouse || null}
        receiptId={historyModalTarget?.receiptId || null}
        planAllocation={
          historyModalTarget?.splitKey
            ? receiptPlanBreakdown.get(historyModalTarget.splitKey) || null
            : historyModalTarget?.receipt
              ? receiptPlanBreakdown.get(String(historyModalTarget.receiptId || historyModalTarget.receipt).trim().toUpperCase()) || null
              : null
        }
        onClose={() => setHistoryModalTarget(null)}
      />
    </div>
  );
}
