'use client';

import React, { useEffect, useMemo, useRef, useState } from 'react';
import * as XLSX from 'xlsx';
import ExcelJS from 'exceljs';
import {
  Bot,
  Boxes,
  CheckCircle2,
  Cpu,
  Download,
  FileSpreadsheet,
  GitCompare,
  HelpCircle,
  Layers,
  Lock,
  AlertTriangle,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  Split,
  Truck,
  Warehouse,
  Scale,
  Clock,
  Info,
  Trash2,
  BarChart3,
} from 'lucide-react';

export type PredictorAnalyticsSection =
  | 'risk-analysis'
  | 'warehouse-stock'
  | 'if-loaded'
  | 'fifo-time'
  | 'model-learning'
  | 'scenarios';

interface MlLoadingPlanPredictorProps {
  readOnly?: boolean;
  canApplyToDb?: boolean;
  onPlanApplied?: () => void;
  onOpenPlansTab?: () => void;
  onOpenAnalyticsTab?: (section?: PredictorAnalyticsSection) => void;
  onSendPlanToClearance?: (plan: any) => void;
}

async function safeParseJson(res: Response): Promise<any> {
  const text = await res.text();
  if (!text) return {};
  try {
    return JSON.parse(text);
  } catch {
    const cleanSnippet = text.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 140);
    throw new Error(
      `Server returned HTTP ${res.status} (non-JSON response)${cleanSnippet ? `: ${cleanSnippet}` : ''}`
    );
  }
}

interface HistoricalParameterScaleCardProps {
  title: string;
  value: number;
  scaleMin: number;
  scaleMax: number;
  step: number;
  unit: string;
  histMin: number;
  histMinCount?: number;
  histAvg: number;
  histMedian: number;
  histMode: number;
  histModeCount?: number;
  histMax: number;
  histStdDev: number;
  isRiskReverse?: boolean;
  displayValue?: string;
  onChange: (val: number) => void;
  onPresetClick: (mode: 'min' | 'histAvg' | 'median' | 'mode' | 'max', val: number) => void;
  onOpenHelp: () => void;
  onOpenChart?: () => void;
}

function HistoricalParameterScaleCard({
  title,
  value,
  scaleMin,
  scaleMax,
  step,
  unit,
  histMin,
  histMinCount,
  histAvg,
  histMedian,
  histMode,
  histModeCount,
  histMax,
  histStdDev,
  isRiskReverse = false,
  displayValue,
  onChange,
  onPresetClick,
  onOpenHelp,
  onOpenChart,
}: HistoricalParameterScaleCardProps) {
  const span = Math.max(0.0001, scaleMax - scaleMin);
  const toPct = (v: number) => Math.max(0, Math.min(100, ((v - scaleMin) / span) * 100));

  const curPos = toPct(value);
  const avgPos = toPct(histAvg);
  const medPos = toPct(histMedian);
  const modePos = toPct(histMode);
  const minPos = toPct(histMin);
  const maxPos = toPct(histMax);
  const bandLeft = toPct(histAvg - Math.max(0.1, histStdDev));
  const bandRight = toPct(histAvg + Math.max(0.1, histStdDev));

  const deltaAvg = Math.round((value - histAvg) * 10) / 10;
  const effStd = Math.max(unit === '%' ? 5 : 1, histStdDev);
  const zScore = Math.round((Math.abs(value - histAvg) / effStd) * 100) / 100;
  const errMarginReductionPct = Math.max(0, Math.min(100, Math.round((1 - Math.min(2, zScore) / 2) * 100)));
  const distToMin = Math.round((value - histMin) * 10) / 10;
  const distToMax = Math.round((histMax - value) * 10) / 10;

  // Dynamic visual color coding: neutral black base by default, turns green/cyan/amber/red dynamically!
  let cardTone = 'bg-slate-950 border-slate-800 text-white';
  let statusBadgeTone = 'bg-slate-800 text-slate-200 border-slate-700';
  let pointerTone = 'bg-white border-slate-950';
  let statusText = 'Custom Setting';

  if (isRiskReverse) {
    if (value <= histAvg + 0.5) {
      cardTone = 'bg-slate-950 border-emerald-500 ring-1 ring-emerald-500/40 text-white';
      statusBadgeTone = 'bg-emerald-500/20 text-emerald-300 border-emerald-500/40';
      pointerTone = 'bg-emerald-400 border-slate-950';
      statusText = value <= histMin + 1 ? '✓ Lowest Risk Safe' : '✓ Safe ≤ Hist Avg';
    } else if (value <= histAvg + effStd) {
      cardTone = 'bg-slate-950 border-amber-500 ring-1 ring-amber-500/40 text-white';
      statusBadgeTone = 'bg-amber-500/20 text-amber-300 border-amber-500/40';
      pointerTone = 'bg-amber-400 border-slate-950';
      statusText = `⚠ +${deltaAvg}${unit} Above Avg Risk`;
    } else {
      cardTone = 'bg-slate-950 border-rose-500 ring-2 ring-rose-500/50 text-white';
      statusBadgeTone = 'bg-rose-500/25 text-rose-300 border-rose-500/50';
      pointerTone = 'bg-rose-500 border-slate-950';
      statusText = `🚨 Exceeds Avg + σ Risk (+${deltaAvg}${unit})`;
    }
  } else if (Math.abs(value - histAvg) <= Math.max(2, effStd * 0.25)) {
    cardTone = 'bg-slate-950 border-emerald-500 ring-1 ring-emerald-500/40 text-white';
    statusBadgeTone = 'bg-emerald-500/20 text-emerald-300 border-emerald-500/40';
    pointerTone = 'bg-emerald-400 border-slate-950';
    statusText = `✓ Near Mean (${errMarginReductionPct}% σ Fit)`;
  } else if (Math.abs(value - histMode) <= Math.max(2, effStd * 0.2)) {
    cardTone = 'bg-slate-950 border-cyan-400 ring-1 ring-cyan-400/40 text-white';
    statusBadgeTone = 'bg-cyan-500/20 text-cyan-300 border-cyan-400/40';
    pointerTone = 'bg-cyan-400 border-slate-950';
    statusText = `★ Mode Peak (${histModeCount || 1}× Occurred)`;
  } else if (Math.abs(value - histMin) <= Math.max(2, step * 1.5)) {
    cardTone = 'bg-slate-950 border-amber-500 ring-1 ring-amber-500/35 text-white';
    statusBadgeTone = 'bg-amber-500/20 text-amber-300 border-amber-500/40';
    pointerTone = 'bg-amber-400 border-slate-950';
    statusText = `▼ Near Historical Min (${histMinCount || 1}×)`;
  } else if (zScore <= 1) {
    cardTone = 'bg-slate-950 border-sky-500/80 ring-1 ring-sky-500/30 text-white';
    statusBadgeTone = 'bg-sky-500/20 text-sky-300 border-sky-500/40';
    pointerTone = 'bg-sky-400 border-slate-950';
    statusText = `● Within ±1σ (${deltaAvg >= 0 ? '+' : ''}${deltaAvg}${unit})`;
  } else {
    cardTone = 'bg-slate-950 border-violet-500 ring-1 ring-violet-500/40 text-white';
    statusBadgeTone = 'bg-violet-500/20 text-violet-300 border-violet-500/40';
    pointerTone = 'bg-violet-400 border-slate-950';
    statusText = `▲ High Divergence (${zScore}σ vs Avg)`;
  }

  const presetItems: Array<{ mode: 'min' | 'histAvg' | 'median' | 'mode' | 'max'; label: string; target: number }> = [
    { mode: 'min', label: `Min ${histMin}${unit}`, target: histMin },
    { mode: 'histAvg', label: `Mean ${histAvg}${unit}`, target: histAvg },
    { mode: 'median', label: `Med ${histMedian}${unit}`, target: histMedian },
    { mode: 'mode', label: `Mode ${histMode}${unit}`, target: histMode },
    { mode: 'max', label: `Max ${histMax}${unit}`, target: histMax },
  ];

  return (
    <div className={`rounded-xl p-3 border transition-all duration-200 space-y-2 flex flex-col justify-between ${cardTone}`}>
      <div className="space-y-2">
        {/* Card Header + Help + Chart Jump */}
        <div className="flex items-center justify-between gap-1">
          <span className="text-[11px] font-black text-white truncate">{title}</span>
          <div className="flex items-center gap-1 shrink-0">
            <button
              type="button"
              onClick={onOpenHelp}
              className="px-1.5 py-0.5 rounded bg-slate-900 border border-slate-700 text-slate-200 text-[9px] font-black flex items-center space-x-0.5 hover:bg-slate-800"
            >
              <HelpCircle className="w-2.5 h-2.5" />
              <span>Help</span>
            </button>
            {onOpenChart && (
              <button
                type="button"
                onClick={onOpenChart}
                className="px-1.5 py-0.5 rounded bg-slate-800 border border-slate-700 text-indigo-300 text-[9px] font-black hover:bg-indigo-600 hover:text-white"
              >
                Chart→
              </button>
            )}
          </div>
        </div>

        {/* Dynamic Proximity Status Badge + Granular Numeric Stepper */}
        <div className="flex items-center justify-between gap-2">
          <span className={`px-2 py-0.5 rounded-md border text-[9px] font-mono font-black truncate ${statusBadgeTone}`}>
            {statusText}
          </span>
          <div className="flex items-center space-x-1 shrink-0">
            <button
              type="button"
              onClick={() => onChange(Math.max(scaleMin, Math.round((value - step) * 100) / 100))}
              className="w-5 h-5 rounded bg-slate-800 hover:bg-slate-700 text-white text-xs font-black flex items-center justify-center border border-slate-700"
            >
              -
            </button>
            <span className="font-mono text-[11px] font-black text-white px-1 min-w-[3.2rem] text-center">
              {displayValue || `${value}${unit}`}
            </span>
            <button
              type="button"
              onClick={() => onChange(Math.min(scaleMax, Math.round((value + step) * 100) / 100))}
              className="w-5 h-5 rounded bg-slate-800 hover:bg-slate-700 text-white text-xs font-black flex items-center justify-center border border-slate-700"
            >
              +
            </button>
          </div>
        </div>

        {/* Interactive Slider */}
        <input
          type="range"
          min={scaleMin}
          max={scaleMax}
          step={step}
          value={value}
          onChange={(e) => onChange(parseFloat(e.target.value))}
          className="w-full accent-white cursor-pointer"
        />

        {/* Visual Calibrated Ruler ("फुट्टे पे मार्क" with Min / Mean / Median / Mode / Max Pointers & ±1σ Band) */}
        <div className="space-y-0.5">
          <div className="relative h-6 bg-slate-900 rounded-md border border-slate-800 overflow-hidden px-1">
            {/* Ruler Tick Notches */}
            <div className="absolute inset-x-0 bottom-0 h-2 flex justify-between px-1 pointer-events-none opacity-45">
              {Array.from({ length: 11 }).map((_, idx) => (
                <span key={idx} className={`w-px ${idx % 5 === 0 ? 'h-2 bg-slate-300' : 'h-1 bg-slate-500'}`} />
              ))}
            </div>
            {/* ±1σ Comfort Band */}
            <div
              className="absolute top-0 bottom-0 bg-emerald-500/15 border-x border-emerald-500/30"
              style={{ left: `${bandLeft}%`, width: `${Math.max(2, bandRight - bandLeft)}%` }}
              title={`±1σ StdDev Band (${Math.round((histAvg - histStdDev) * 10) / 10}..${Math.round((histAvg + histStdDev) * 10) / 10}${unit})`}
            />
            {/* Historical Pins */}
            <span
              className="absolute top-0 text-[8px] font-mono font-black text-amber-400 -translate-x-1/2"
              style={{ left: `${minPos}%` }}
              title={`Min: ${histMin}${unit}`}
            >
              m
            </span>
            <span
              className="absolute top-0 text-[8px] font-mono font-black text-emerald-400 -translate-x-1/2"
              style={{ left: `${avgPos}%` }}
              title={`Mean Avg: ${histAvg}${unit}`}
            >
              A
            </span>
            <span
              className="absolute bottom-0.5 text-[8px] font-mono font-bold text-indigo-300 -translate-x-1/2"
              style={{ left: `${medPos}%` }}
              title={`Median: ${histMedian}${unit}`}
            >
              D
            </span>
            <span
              className="absolute top-0 text-[8px] font-mono font-black text-cyan-300 -translate-x-1/2"
              style={{ left: `${modePos}%` }}
              title={`Mode (Most Freq ×${histModeCount || 1}): ${histMode}${unit}`}
            >
              ★
            </span>
            <span
              className="absolute top-0 text-[8px] font-mono font-black text-rose-400 -translate-x-1/2"
              style={{ left: `${maxPos}%` }}
              title={`Max: ${histMax}${unit}`}
            >
              M
            </span>
            {/* Live Sliding Pointer */}
            <div
              className={`absolute top-1/2 -translate-y-1/2 -translate-x-1/2 w-2.5 h-4 rounded-sm border shadow ${pointerTone}`}
              style={{ left: `${curPos}%` }}
            />
          </div>
          <div className="flex justify-between text-[8px] font-mono text-slate-400 px-0.5">
            <span>Avg Δ: {deltaAvg >= 0 ? '+' : ''}{deltaAvg}{unit}</span>
            <span>σ Err Fit: {errMarginReductionPct}% ({zScore}σ)</span>
            <span>Min+{distToMin} / Max-{distToMax}</span>
          </div>
        </div>
      </div>

      {/* Real Statistical Preset Buttons: Min | Mean | Median | Mode | Max */}
      <div className="flex items-center gap-1 flex-wrap pt-1 border-t border-slate-800/80">
        {presetItems.map((pr) => {
          const isMatch = Math.abs(value - pr.target) <= Math.max(0.5, step * 0.6);
          return (
            <button
              key={pr.mode}
              type="button"
              onClick={() => onPresetClick(pr.mode, Math.max(scaleMin, Math.min(scaleMax, pr.target)))}
              className={`px-1.5 py-0.5 rounded text-[8px] font-mono font-black border transition ${
                isMatch
                  ? 'bg-white text-slate-950 border-white'
                  : 'bg-slate-900 text-slate-300 border-slate-700 hover:bg-slate-800'
              }`}
            >
              {pr.label}
            </button>
          );
        })}
      </div>
    </div>
  );
}

export default function MlLoadingPlanPredictor({ readOnly = false, canApplyToDb = true, onPlanApplied, onOpenPlansTab, onOpenAnalyticsTab, onSendPlanToClearance }: MlLoadingPlanPredictorProps) {
  const [loading, setLoading] = useState(true);
  const [training, setTraining] = useState(false);
  const [predicting, setPredicting] = useState(false);
  const [matching, setMatching] = useState(false);
  const [applyingId, setApplyingId] = useState<string | null>(null);
  const [reviewingId, setReviewingId] = useState<string | null>(null);

  const [modelState, setModelState] = useState<any>(null);
  const [stockSummary, setStockSummary] = useState<any>(null);
  const [predictions, setPredictions] = useState<any[]>([]);
  const [recentContainers, setRecentContainers] = useState<any[]>([]);
  const [selectedPredictionId, setSelectedPredictionId] = useState<string | null>(null);

  const [bannerMsg, setBannerMsg] = useState<{ type: 'success' | 'error' | 'info'; text: string } | null>(null);

  // Prediction Parameters (Warehouse-first + Exact Container Count)
  const [warehouseGroup, setWarehouseGroup] = useState<string>('ALL');
  const [selectedWarehouses, setSelectedWarehouses] = useState<string[]>(['AS-14', 'YW-55', 'RS-21']);
  const [yiwuContainersCount, setYiwuContainersCount] = useState<number>(1);
  const [gzContainersCount, setGzContainersCount] = useState<number>(1);
  const [spaceUtilizationPct, setSpaceUtilizationPct] = useState<number>(100);
  const [weightUtilizationPct, setWeightUtilizationPct] = useState<number>(100);
  const [targetCbm, setTargetCbm] = useState<number>(68.0);
  const [tareWeightKg, setTareWeightKg] = useState<number>(3750);
  const [targetMaxPayloadKg, setTargetMaxPayloadKg] = useState<number>(28000);
  const [targetWeightDensityKgPerCbm, setTargetWeightDensityKgPerCbm] = useState<number>(253);
  const [hardMaxPayloadKg, setHardMaxPayloadKg] = useState<number>(28750);
  const [maxGrossWeightKg, setMaxGrossWeightKg] = useState<number>(32500);
  const [fifoWeight, setFifoWeight] = useState<number>(0.65);
  const [customerVelocityWeight, setCustomerVelocityWeight] = useState<number>(0.35);
  const [spaceWeightBalance, setSpaceWeightBalance] = useState<number>(0.5);
  const [riskSplitEnabled, setRiskSplitEnabled] = useState<boolean>(true);
  const [containersPerGroup, setContainersPerGroup] = useState<number>(1);
  const [withAiReview, setWithAiReview] = useState<boolean>(true);
  const [maxRiskyCbmRatio, setMaxRiskyCbmRatio] = useState<number>(0.30);
  const [showAdvancedControls, setShowAdvancedControls] = useState<boolean>(false);
  const [batchApplying, setBatchApplying] = useState<boolean>(false);
  const [freezing, setFreezing] = useState<boolean>(false);
  const [calibratingFrozen, setCalibratingFrozen] = useState<boolean>(false);
  const [calibrationResult, setCalibrationResult] = useState<any | null>(null);
  const [historicalBenchmarks, setHistoricalBenchmarks] = useState<any>(null);
  const [activeHelpParam, setActiveHelpParam] = useState<
    'spaceWeight' | 'fifo' | 'riskCap' | 'fastCustomer' | 'spaceUtil' | 'weightUtil' | 'weightDensity' | null
  >(null);
  const [paramPresetMode, setParamPresetMode] = useState<'histAvg' | 'median' | 'mode' | 'min' | 'max' | 'mlBest' | 'custom'>('histAvg');
  const [mandatoryParties, setMandatoryParties] = useState<string[]>([]);
  const [mandatoryPartyRules, setMandatoryPartyRules] = useState<
    Record<string, { mode: 'FULLY' | 'PARTLY'; targetContainerSlot: number }>
  >({});
  const [mandatoryReceiptIds, setMandatoryReceiptIds] = useState<string[]>([]);
  const [mandatoryReceiptOverrides, setMandatoryReceiptOverrides] = useState<
    Record<
      string,
      {
        plannedQty: number;
        plannedCbm: number;
        plannedWeightKg: number;
        mode?: 'FULLY' | 'PARTLY';
        targetContainerSlot?: number;
      }
    >
  >({});
  const [blockedReceiptIds, setBlockedReceiptIds] = useState<string[]>([]);
  const [blockedParties, setBlockedParties] = useState<string[]>([]);
  const [blockedCommodities, setBlockedCommodities] = useState<string[]>([]);
  const [blockedCommodityInput, setBlockedCommodityInput] = useState<string>('');
  const [blockSearch, setBlockSearch] = useState<string>('');
  const [runningNightlyOpt, setRunningNightlyOpt] = useState<boolean>(false);
  const [partySearch, setPartySearch] = useState<string>('');
  const [receiptSearch, setReceiptSearch] = useState<string>('');
  const [dbSearchedReceipts, setDbSearchedReceipts] = useState<any[]>([]);
  const [searchingReceiptDb, setSearchingReceiptDb] = useState<boolean>(false);
  const [compulsoryTab, setCompulsoryTab] = useState<'receipts' | 'customers' | 'blocked'>('receipts');
  const hasAppliedHistDefaultsRef = useRef<boolean>(false);

  // Inline editable planned quantities & apply alias
  const [editedQtyMap, setEditedQtyMap] = useState<Record<string, number>>({});
  const [applyAliasMap, setApplyAliasMap] = useState<Record<string, string>>({});
  const [applyDateMap, setApplyDateMap] = useState<Record<string, string>>({});
  const [manualMatchContMap, setManualMatchContMap] = useState<Record<string, string>>({});
  const [showUnloadedPreviewGroup, setShowUnloadedPreviewGroup] = useState<string | null>(null);

  // Trained Historical Loading Plans Browser, Review & Excel Download
  const [showTrainedDataset, setShowTrainedDataset] = useState<boolean>(false);
  const [trainedLoading, setTrainedLoading] = useState<boolean>(false);
  const [trainedContainers, setTrainedContainers] = useState<any[]>([]);
  const [trainedPagination, setTrainedPagination] = useState<{ page: number; totalPages: number; totalCount: number; hasMore: boolean } | null>(null);
  const [trainedSearch, setTrainedSearch] = useState<string>('');
  const [reviewedTrainedPlan, setReviewedTrainedPlan] = useState<any | null>(null);
  const [reviewingTrainedAlias, setReviewingTrainedAlias] = useState<string | null>(null);

  const fetchTrainedHistory = async (page = 1, search = trainedSearch) => {
    setTrainedLoading(true);
    try {
      const q = new URLSearchParams({ trainedHistory: '1', page: String(page), limit: '15' });
      if (search.trim()) q.set('search', search.trim());
      const res = await fetch(`/api/ml/loading-plan?${q.toString()}`);
      const data = await safeParseJson(res);
      if (!res.ok) throw new Error(data.error || 'Failed to load trained plans');
      setTrainedContainers(Array.isArray(data.trainedContainers) ? data.trainedContainers : []);
      setTrainedPagination(data.pagination || null);
    } catch (err: any) {
      setBannerMsg({ type: 'error', text: err?.message || 'Failed to load trained dataset' });
    } finally {
      setTrainedLoading(false);
    }
  };

  const handleReviewTrainedPlan = async (containerAlias: string) => {
    setReviewingTrainedAlias(containerAlias);
    try {
      const res = await fetch(`/api/ml/loading-plan?trainedContainer=${encodeURIComponent(containerAlias)}`);
      const data = await safeParseJson(res);
      if (!res.ok) throw new Error(data.error || 'Failed to load trained plan details');
      setReviewedTrainedPlan(data.trainedPlan || null);
    } catch (err: any) {
      setBannerMsg({ type: 'error', text: err?.message || 'Failed to load trained plan review' });
    } finally {
      setReviewingTrainedAlias(null);
    }
  };

  const handleDownloadTrainedPlanExcel = async (containerAlias: string) => {
    try {
      let plan = reviewedTrainedPlan?.container === containerAlias ? reviewedTrainedPlan : null;
      if (!plan) {
        const res = await fetch(`/api/ml/loading-plan?trainedContainer=${encodeURIComponent(containerAlias)}`);
        const data = await safeParseJson(res);
        if (!res.ok) throw new Error(data.error || 'Failed to fetch trained plan for export');
        plan = data.trainedPlan;
      }
      if (!plan) return;
      const rows = (plan.items || []).map((it: any) => ({
        'S.No': it.sNo,
        'Container Alias': plan.container,
        'Carrier Container': plan.containerNumber || '',
        'Shipping Line': plan.shippingLine || '',
        'Warehouse Group': plan.warehouseGroup,
        'Warehouse': it.warehouse,
        'Loading Date': plan.loadingDate || '',
        'Receipt No': it.receipt,
        'Receipt Date': it.date,
        'Party': it.party,
        'Main Marka': it.mainMarka,
        'Sub Marka': it.subMarka,
        'Item Name (EN)': it.commodity,
        'Item Name (CN)': it.chinese,
        'Item Use': it.itemUse,
        'HSN Code': it.hsnCode,
        'Packaging': it.packaging,
        'Type': it.cargoType,
        'Risk Level': it.riskLevel,
        'Risk Score': it.riskScore,
        'Loaded CTN': it.quantity,
        'Original CTN': it.originalTotalQuantity,
        'Partial Split': it.isSplit ? 'YES' : 'NO',
        'CBM': it.cbm,
        'Weight (KG)': it.weightKg,
        'India Customs Rule': it.indiaCustomsRule,
        'China Export Rule': it.chinaCustomsRule,
        'Remarks': it.remarks,
      }));
      const exportRows = rows.length > 0 ? rows : [{ Notice: `No items found in ${plan.container}` }];
      const ws = XLSX.utils.json_to_sheet(exportRows);
      const wb = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(wb, ws, 'Trained_Loading_Plan');
      const safeAlias = String(plan.container || 'Trained_Plan').replace(/[^a-zA-Z0-9_-]/g, '_');
      XLSX.writeFile(wb, `Trained_Plan_${safeAlias}_${new Date().toISOString().slice(0, 10)}.xlsx`);
    } catch (err: any) {
      setBannerMsg({ type: 'error', text: err?.message || 'Failed to export trained plan Excel' });
    }
  };

  const handleDownloadTrainedDatasetSummaryExcel = () => {
    try {
      const wb = XLSX.utils.book_new();
      const containersSource = trainedContainers.length > 0 ? trainedContainers : recentContainers;
      const containerRows = containersSource.map((c: any, idx: number) => ({
        'S.No': idx + 1,
        'Container Alias': c.container,
        'Carrier Container': c.containerNumber || '',
        'Shipping Line': c.shippingLine || '',
        'Warehouse': c.warehouse || '',
        'Warehouse Group': c.warehouseGroup || '',
        'Loading Date': c.loadingDate || '',
        'Plan Status': c.planStatus || '',
        'Items': c.shipmentCount || 0,
        'Total CTN': c.totalQuantity || 0,
        'Total CBM': c.totalVolume || '',
        'Total Weight': c.totalWeight || '',
      }));
      XLSX.utils.book_append_sheet(
        wb,
        XLSX.utils.json_to_sheet(containerRows.length ? containerRows : [{ Notice: 'No trained plans loaded' }]),
        'Trained_Containers'
      );

      const typeRates = modelState?.featureWeights?.typeLoadRates || {};
      const catRates = modelState?.featureWeights?.categoryLoadRates || {};
      const whRates = modelState?.featureWeights?.warehouseLoadRates || {};
      const rateRows: any[] = [];
      for (const [k, v] of Object.entries(typeRates) as any[]) {
        rateRows.push({ Dimension: 'Cargo Type', Key: k, LoadRate: v.loadRate, SplitRate: v.splitRate, AvgSplitFraction: v.avgSplitFraction, Samples: v.sampleCount });
      }
      for (const [k, v] of Object.entries(catRates) as any[]) {
        rateRows.push({ Dimension: 'Category', Key: k, LoadRate: v.loadRate, SplitRate: v.splitRate, AvgSplitFraction: v.avgSplitFraction, Samples: v.sampleCount });
      }
      for (const [k, v] of Object.entries(whRates) as any[]) {
        rateRows.push({ Dimension: 'Warehouse', Key: k, LoadRate: v.loadRate, SplitRate: '', AvgSplitFraction: '', Samples: v.sampleCount });
      }
      if (rateRows.length > 0) {
        XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(rateRows), 'Trained_Model_Weights');
      }

      XLSX.writeFile(wb, `ML_Trained_Dataset_Summary_${new Date().toISOString().slice(0, 10)}.xlsx`);
    } catch (err: any) {
      setBannerMsg({ type: 'error', text: err?.message || 'Failed to download trained dataset summary' });
    }
  };

  const notifyAnalyticsUpdated = () => {
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new Event('loading-analytics-updated'));
    }
  };

  const applyHistoricalAverages = (hb: any, mode: 'histAvg' | 'median' | 'mode' | 'min' | 'max' = 'histAvg') => {
    const rec =
      mode === 'median'
        ? hb?.medianDefaults
        : mode === 'mode'
        ? hb?.mostFrequentDefaults
        : mode === 'min'
        ? hb?.minimumDefaults
        : mode === 'max'
        ? hb?.maxDefaults
        : hb?.recommendedDefaults;
    if (!rec) return;
    setSpaceUtilizationPct(rec.spaceUtilizationPct ?? 100);
    setWeightUtilizationPct(rec.weightUtilizationPct ?? 100);
    setTargetCbm(rec.targetCbm ?? 68.0);
    setTargetMaxPayloadKg(rec.targetMaxPayloadKg ?? 28000);
    setTargetWeightDensityKgPerCbm(
      rec.targetWeightDensityKgPerCbm ??
        Math.round((rec.targetMaxPayloadKg ?? 28000) / Math.max(1, rec.targetCbm ?? 68.0))
    );
    setFifoWeight(rec.fifoWeight ?? 0.65);
    setMaxRiskyCbmRatio(rec.maxRiskyCbmRatio ?? 0.30);
    setCustomerVelocityWeight(rec.customerVelocityWeight ?? 0.35);
    setSpaceWeightBalance(rec.spaceWeightBalance ?? 0.5);
    setParamPresetMode(mode);
  };

  const fetchStatus = async (includeStock = true) => {
    setLoading(true);
    try {
      // Phase 1: Instant load of trained modelState + historical benchmarks + predicted plans (<1s)
      const res = await fetch('/api/ml/loading-plan?includeStock=false');
      const data = await safeParseJson(res);
      if (!res.ok) throw new Error(data.error || 'Failed to load ML predictor state');
      setModelState(data.modelState || null);
      setPredictions(Array.isArray(data.predictions) ? data.predictions : []);
      setRecentContainers(Array.isArray(data.recentContainers) ? data.recentContainers : []);
      if (data.historicalBenchmarks) {
        setHistoricalBenchmarks(data.historicalBenchmarks);
        if (!hasAppliedHistDefaultsRef.current) {
          hasAppliedHistDefaultsRef.current = true;
          applyHistoricalAverages(data.historicalBenchmarks);
        }
      }
      if (data.predictions?.length > 0 && !selectedPredictionId) {
        setSelectedPredictionId(data.predictions[0]._id);
      }
      setLoading(false);

      // Phase 2: Load unloaded warehouse stock summary asynchronously without blocking predictions
      if (includeStock) {
        fetch('/api/ml/loading-plan?stockOnly=1')
          .then((r) => safeParseJson(r).then((d) => ({ ok: r.ok, d })))
          .then(({ ok, d }) => {
            if (ok && d?.stockSummary) {
              setStockSummary(d.stockSummary);
            }
          })
          .catch(() => {});
      }
    } catch (err: any) {
      setBannerMsg({ type: 'error', text: err?.message || 'Failed to fetch ML state' });
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchStatus();
  }, []);

  // Direct DB lookup when user searches a Receipt # in Compulsory Receipt Search (>=2 chars)
  useEffect(() => {
    const q = receiptSearch.trim();
    if (q.length < 2) {
      setDbSearchedReceipts([]);
      setSearchingReceiptDb(false);
      return;
    }
    const t = setTimeout(async () => {
      setSearchingReceiptDb(true);
      try {
        const res = await fetch(`/api/ml/loading-plan?lookupReceipt=${encodeURIComponent(q)}`);
        const data = await safeParseJson(res);
        if (res.ok && Array.isArray(data.receipts)) {
          setDbSearchedReceipts(data.receipts);
        }
      } catch {
        // non-fatal
      } finally {
        setSearchingReceiptDb(false);
      }
    }, 280);
    return () => clearTimeout(t);
  }, [receiptSearch]);

  const activePrediction = useMemo(() => {
    if (!predictions.length) return null;
    return predictions.find((p) => p._id === selectedPredictionId) || predictions[0];
  }, [predictions, selectedPredictionId]);

  const activeBatchPlans = useMemo(() => {
    if (!activePrediction) return [];
    if (!activePrediction.predictionBatchId) return [activePrediction];
    return predictions
      .filter((p) => p.predictionBatchId === activePrediction.predictionBatchId)
      .sort((a, b) => (a.planSequence || 1) - (b.planSequence || 1));
  }, [activePrediction, predictions]);

  const planTagById = useMemo(() => {
    const map = new Map<string, string>();
    activeBatchPlans.forEach((p, idx) => {
      map.set(p._id, p.optionKey || `P${idx + 1}`);
    });
    return map;
  }, [activeBatchPlans]);

  const frozenPlans = useMemo(
    () => predictions.filter((p) => p.status === 'Frozen'),
    [predictions]
  );

  const activeSlotsGrouped = useMemo(() => {
    return activeBatchPlans.map((p, idx) => ({
      slotKey: `${p.warehouseGroup}::${p._id}`,
      slotLabel: p.optionKey || p.containerSlotLabel || `P${idx + 1}`,
      warehouseGroup: p.warehouseGroup || '',
      containerSlot: p.containerSlot || idx + 1,
      items: [p],
    }));
  }, [activeBatchPlans]);

  const handleFreezePlans = async (predictionIds: string[], label: string) => {
    if (predictionIds.length === 0 || freezing) return;
    setFreezing(true);
    setBannerMsg(null);
    try {
      const res = await fetch('/api/ml/loading-plan', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'freeze-plans', predictionIds }),
      });
      const data = await safeParseJson(res);
      if (!res.ok) throw new Error(data.error || 'Freeze failed');
      const frozenTargets = predictions.filter((p) => predictionIds.includes(p._id));
      if (Array.isArray(data.predictions)) {
        setPredictions(data.predictions);
      } else {
        await fetchStatus(false);
      }
      // Auto-download Consolidated Multi-Sheet Workbook right when freezing (All Warehouse Stock + P1/P2... tabs + Summary)
      if (frozenTargets.length >= 1) {
        await handleDownloadCombinedBalancePlanExcel();
      }
      setBannerMsg({
        type: 'success',
        text: `❄️ Frozen ${label} (${predictionIds.length} plan${predictionIds.length > 1 ? 's' : ''}) & downloaded .xlsx sheet! After uploading your actual loading sheet, click "Calculate Success/Failure, Tune & Clear".`,
      });
      notifyAnalyticsUpdated();
    } catch (err: any) {
      setBannerMsg({ type: 'error', text: err?.message || 'Failed to freeze plans' });
    } finally {
      setFreezing(false);
    }
  };

  const handleMoveItemInPlan = (planId: string, receiptId: string, direction: 'up' | 'down') => {
    setPredictions((prev) =>
      prev.map((p) => {
        if (p._id !== planId || !Array.isArray(p.items)) return p;
        const idx = p.items.findIndex((it: any) => String(it.receiptId) === String(receiptId));
        if (idx < 0) return p;
        const targetIdx = direction === 'up' ? idx - 1 : idx + 1;
        if (targetIdx < 0 || targetIdx >= p.items.length) return p;
        const copy = p.items.slice();
        const [moved] = copy.splice(idx, 1);
        copy.splice(targetIdx, 0, moved);
        return { ...p, items: copy };
      })
    );
  };

  const handleReassignItemPlan = (sourcePlanId: string, item: any, targetPlanIdOrUnalloc: string) => {
    if (targetPlanIdOrUnalloc === sourcePlanId) return;
    if (targetPlanIdOrUnalloc === 'UNALLOCATED') {
      const k = `${sourcePlanId}_${item.receiptId}`;
      setEditedQtyMap((prev) => ({ ...prev, [k]: 0 }));
      setBannerMsg({ type: 'info', text: `Moved #${item.receipt} to Unallocated (Remaining Warehouse Stock).` });
      return;
    }
    setPredictions((prev) => {
      let movedItem: any = null;
      const srcRemoved = prev.map((p) => {
        if (p._id !== sourcePlanId) return p;
        const kept = (p.items || []).filter((it: any) => {
          if (String(it.receiptId) === String(item.receiptId)) {
            movedItem = { ...it, selectionReason: `Manually moved to ${planTagById.get(targetPlanIdOrUnalloc) || 'Target Plan'}` };
            return false;
          }
          return true;
        });
        return { ...p, items: kept };
      });
      if (!movedItem) return prev;
      return srcRemoved.map((p) => {
        if (p._id !== targetPlanIdOrUnalloc) return p;
        const existing = (p.items || []).some((it: any) => String(it.receiptId) === String(movedItem.receiptId));
        if (existing) return p;
        return { ...p, items: [...(p.items || []), movedItem] };
      });
    });
    const tgtTag = planTagById.get(targetPlanIdOrUnalloc) || 'Target Plan';
    setBannerMsg({ type: 'success', text: `Moved #${item.receipt} to ${tgtTag}. Download Excel to export updated ${tgtTag} sheet.` });
  };

  const handleCalibrateFrozenAndClear = async (predictionIds?: string[]) => {
    if (calibratingFrozen) return;
    setCalibratingFrozen(true);
    setBannerMsg(null);
    try {
      const res = await fetch('/api/ml/loading-plan', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'calibrate-frozen',
          ...(predictionIds && predictionIds.length > 0 ? { predictionIds } : {}),
        }),
      });
      const data = await safeParseJson(res);
      if (!res.ok) throw new Error(data.error || 'Calibration failed');
      setCalibrationResult(data);
      if (data.modelState) setModelState(data.modelState);
      if (Array.isArray(data.predictions)) {
        setPredictions(data.predictions);
        setSelectedPredictionId(data.predictions[0]?._id || null);
      } else {
        await fetchStatus(false);
      }
      setBannerMsg({
        type: data.calibratedCount > 0 ? 'success' : 'error',
        text: data.message,
      });
      notifyAnalyticsUpdated();
    } catch (err: any) {
      setBannerMsg({ type: 'error', text: err?.message || 'Calibration failed' });
    } finally {
      setCalibratingFrozen(false);
    }
  };

  const buildNextSequentialAliases = (count: number) => {
    let maxNum = 0;
    for (const c of recentContainers) {
      const m = String(c.container || '').match(/(\d+)$/);
      if (m) {
        const n = parseInt(m[1], 10);
        if (!isNaN(n) && n > maxNum) maxNum = n;
      }
    }
    const base = maxNum > 0 ? maxNum + 1 : 369;
    return Array.from({ length: Math.max(1, count) }, (_, i) => `USSI-${base + i}`);
  };

  const suggestedNextContainerAlias = useMemo(() => {
    return buildNextSequentialAliases(1)[0];
  }, [recentContainers]);

  const computeAndApplyBestMlParameters = (ms: any, hb: any) => {
    const lc = ms?.learnedConstraints || {};
    const hbRec = hb?.recommendedDefaults || {};
    const bestSpacePct = 100;
    const bestTargetCbm = 68.0;
    const bestTargetPayloadKg = Math.min(
      28000,
      Math.max(18000, Math.round(Number(lc.targetMaxPayloadKg || hbRec.targetMaxPayloadKg || 26500)))
    );
    const bestWeightPct = Math.max(50, Math.min(100, Math.round((bestTargetPayloadKg / 28000) * 100)));
    const bestDensity = Math.max(
      160,
      Math.min(500, Math.round(Number(hb?.spaceAndWeight?.weightDensity?.avg || hbRec.targetWeightDensityKgPerCbm || 253)))
    );
    const bestFifo = 0.72;
    const bestVelocity = 0.42;
    const bestBalance = 0.55;
    const bestRiskCap = Math.min(0.28, Math.max(0.20, Number(lc.maxRiskyCbmRatio ?? 0.25)));

    setSpaceUtilizationPct(bestSpacePct);
    setTargetCbm(bestTargetCbm);
    setWeightUtilizationPct(bestWeightPct);
    setTargetMaxPayloadKg(bestTargetPayloadKg);
    setTargetWeightDensityKgPerCbm(bestDensity);
    setFifoWeight(bestFifo);
    setCustomerVelocityWeight(bestVelocity);
    setSpaceWeightBalance(bestBalance);
    setMaxRiskyCbmRatio(Math.round(bestRiskCap * 100) / 100);
    setRiskSplitEnabled(true);
    setParamPresetMode('mlBest');
    return { bestTargetCbm, bestTargetPayloadKg, bestDensity, bestRiskCap };
  };

  const handleTrainModel = async (isFromBestPreset = false) => {
    setTraining(true);
    setBannerMsg(null);
    try {
      const res = await fetch('/api/ml/loading-plan', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'train' }),
      });
      const data = await safeParseJson(res);
      if (!res.ok) throw new Error(data.error || 'Model training failed');
      setModelState(data.modelState);

      // Refresh status & benchmarks, then recalibrate Best parameters if Best mode is active
      const stRes = await fetch('/api/ml/loading-plan?includeStock=false');
      const stData = await safeParseJson(stRes);
      const freshHb = stRes.ok && stData?.historicalBenchmarks ? stData.historicalBenchmarks : historicalBenchmarks;
      const freshMs = (stRes.ok && stData?.modelState) || data.modelState;
      if (stRes.ok) {
        if (stData.modelState) setModelState(stData.modelState);
        if (stData.historicalBenchmarks) setHistoricalBenchmarks(stData.historicalBenchmarks);
        if (Array.isArray(stData.predictions)) setPredictions(stData.predictions);
        if (Array.isArray(stData.recentContainers)) setRecentContainers(stData.recentContainers);
      }

      if (isFromBestPreset || paramPresetMode === 'mlBest') {
        const applied = computeAndApplyBestMlParameters(freshMs, freshHb);
        setBannerMsg({
          type: 'success',
          text: `✨ Best Loading Plan Parameters Auto-Set & Stage-1 ML Recalibrated (${applied.bestTargetCbm} CBM, ${(applied.bestTargetPayloadKg / 1000).toFixed(1)}t, ${applied.bestDensity} kg/m³, Risk ≤${Math.round(applied.bestRiskCap * 100)}%). Click "Generate ML Prediction" for Stage-2 training & Excel download!`,
        });
      } else {
        setBannerMsg({ type: 'success', text: data.message });
      }
      notifyAnalyticsUpdated();
    } catch (err: any) {
      setBannerMsg({ type: 'error', text: err?.message || 'Training failed' });
    } finally {
      setTraining(false);
    }
  };

  const toggleWarehouse = (wh: string) => {
    setSelectedWarehouses((prev) => {
      const next = prev.includes(wh) ? prev.filter((x) => x !== wh) : [...prev, wh];
      const hasYiwu = next.some((w) => w === 'AS-14' || w === 'YW-55');
      const hasGz = next.some((w) => w === 'RS-21');
      if (hasYiwu && hasGz) setWarehouseGroup('ALL');
      else if (hasYiwu) setWarehouseGroup('YIWU_GROUP');
      else if (hasGz) setWarehouseGroup('GUANGZHOU_GROUP');
      return next;
    });
  };

  const handlePredict = async () => {
    if (selectedWarehouses.length === 0) {
      setBannerMsg({ type: 'error', text: 'Select at least one warehouse (e.g. AS-14, YW-55, RS-21).' });
      return;
    }
    setPredicting(true);
    setBannerMsg(null);
    try {
      const warehouseContainerCounts: Record<string, number> = {
        YIWU_GROUP: yiwuContainersCount,
        GUANGZHOU_GROUP: gzContainersCount,
      };
      const res = await fetch('/api/ml/loading-plan', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'predict',
          reflectAllLearning: true,
          warehouseGroup,
          selectedWarehouses,
          warehouseContainerCounts,
          targetCbm,
          spaceUtilizationPct,
          weightUtilizationPct,
          tareWeightKg,
          targetMaxPayloadKg,
          targetWeightDensityKgPerCbm,
          hardMaxPayloadKg,
          maxGrossWeightKg,
          fifoWeight,
          customerVelocityWeight,
          spaceWeightBalance,
          maxRiskyCbmRatio,
          mandatoryParties,
          mandatoryPartyRules,
          mandatoryReceiptIds,
          mandatoryReceiptOverrides,
          blockedReceiptIds,
          blockedParties,
          blockedCommodities,
          bestLoadingPlanAutopilot: paramPresetMode === 'mlBest',
          riskSplitEnabled,
          containersPerGroup,
          withAiReview,
        }),
      });
      const data = await safeParseJson(res);
      if (!res.ok) throw new Error(data.error || 'Prediction failed');
      setBannerMsg({
        type: 'success',
        text:
          paramPresetMode === 'mlBest'
            ? `✨ Stage-2 Live Feedback Training Complete — Your Best Loading Plan (${data.plans?.length || 0} container plan${(data.plans?.length || 0) === 1 ? '' : 's'}) is READY! Review items below & click Download (.xlsx).`
            : data.message,
      });
      if (data.modelState) setModelState(data.modelState);
      if (Array.isArray(data.plans) && data.plans.length > 0) {
        const seqAliases = buildNextSequentialAliases(data.plans.length);
        setApplyAliasMap((prev) => {
          const next = { ...prev };
          data.plans.forEach((p: any, idx: number) => {
            if (!next[p._id]) next[p._id] = seqAliases[idx] || p.suggestedPlanAlias;
          });
          return next;
        });
        const newIds = new Set(data.plans.map((p: any) => p._id));
        setPredictions((prev) => [...data.plans, ...prev.filter((p) => !newIds.has(p._id))]);
        setSelectedPredictionId(data.plans[0]._id);
      } else {
        await fetchStatus(false);
      }
      notifyAnalyticsUpdated();
    } catch (err: any) {
      setBannerMsg({ type: 'error', text: err?.message || 'Prediction failed' });
    } finally {
      setPredicting(false);
    }
  };

  /**
   * Clicking "Best Loading Plan" in the preset row:
   * 1) Immediately auto-sets all 7 calibrated parameters (Space/Weight, FIFO, Risk Cap, Velocity, Space %, Weight %, Weight Density)
   * 2) Runs Stage-1 ML Model Training / Recalibration so the parameters dynamically refine from live DB data
   * 3) User then clicks "Generate ML Prediction" to run Stage-2 live learning + generate the Best Loading Plan for review & Excel download.
   */
  const handleBestMlPlanAutopilot = async () => {
    computeAndApplyBestMlParameters(modelState, historicalBenchmarks);
    await handleTrainModel(true);
  };

  const handleMatchFeedback = async (predictionId?: string, actualContainerAlias?: string) => {
    setMatching(true);
    setBannerMsg(null);
    try {
      const res = await fetch('/api/ml/loading-plan', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'match-feedback',
          predictionId,
          actualContainerAlias,
        }),
      });
      const data = await safeParseJson(res);
      if (!res.ok) throw new Error(data.error || 'Feedback match failed');
      setBannerMsg({
        type: data.matchedCount > 0 ? 'success' : 'info',
        text: data.message,
      });
      await fetchStatus(false);
      notifyAnalyticsUpdated();
    } catch (err: any) {
      setBannerMsg({ type: 'error', text: err?.message || 'Match failed' });
    } finally {
      setMatching(false);
    }
  };

  const handleAiReview = async (predictionId: string) => {
    setReviewingId(predictionId);
    try {
      const res = await fetch('/api/ml/loading-plan', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'ai-review', predictionId }),
      });
      const data = await safeParseJson(res);
      if (!res.ok) throw new Error(data.error || 'AI review failed');
      setPredictions((prev) =>
        prev.map((p) => (p._id === predictionId ? { ...p, aiAgentReview: data.aiAgentReview } : p))
      );
    } catch (err: any) {
      setBannerMsg({ type: 'error', text: err?.message || 'AI review failed' });
    } finally {
      setReviewingId(null);
    }
  };

  const handleConfirmApply = async (pred: any) => {
    if (readOnly) return;
    const alias = (applyAliasMap[pred._id] || pred.suggestedPlanAlias || '').trim().toUpperCase();
    if (!alias) {
      alert('Please enter a Container / Plan Alias (e.g., USSI-369) before applying.');
      return;
    }

    const itemsOverride = (pred.items || []).map((it: any) => {
      const editKey = `${pred._id}_${it.receiptId}`;
      const editedQty = editedQtyMap[editKey];
      if (editedQty === undefined || editedQty === it.plannedQty) return it;
      const safeQty = Math.max(0, Math.min(it.availableQty, editedQty));
      const scale = it.plannedQty > 0 ? safeQty / it.plannedQty : 0;
      return {
        ...it,
        plannedQty: safeQty,
        plannedCbm: Math.round(it.plannedCbm * scale * 1000) / 1000,
        plannedWeightKg: Math.round(it.plannedWeightKg * scale * 100) / 100,
      };
    }).filter((it: any) => it.plannedQty > 0);

    if (!confirm(`Create Loading Plan '${alias}' in database with ${itemsOverride.length} items?`)) {
      return;
    }

    setApplyingId(pred._id);
    setBannerMsg(null);
    try {
      const res = await fetch('/api/ml/loading-plan', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'confirm-apply',
          predictionId: pred._id,
          containerAlias: alias,
          loadingDate: applyDateMap[pred._id] || new Date().toISOString().slice(0, 10),
          itemsOverride,
        }),
      });
      const data = await safeParseJson(res);
      if (!res.ok) throw new Error(data.error || 'Failed to apply plan');
      setBannerMsg({ type: 'success', text: data.message });
      await fetchStatus(true);
      notifyAnalyticsUpdated();
      if (onPlanApplied) onPlanApplied();
    } catch (err: any) {
      setBannerMsg({ type: 'error', text: err?.message || 'Apply failed' });
    } finally {
      setApplyingId(null);
    }
  };

  const handleConfirmApplyAll = async () => {
    if (readOnly || activeBatchPlans.length === 0) return;
    const unconfirmed = activeBatchPlans.filter((p) => p.status !== 'Confirmed');
    if (unconfirmed.length === 0) {
      setBannerMsg({ type: 'info', text: 'All plans in this batch are already uploaded to Loading List.' });
      return;
    }
    const seqAliases = buildNextSequentialAliases(unconfirmed.length);
    const planSummary = unconfirmed
      .map((p, idx) => `${planTagById.get(p._id) || `P${idx + 1}`} → ${(applyAliasMap[p._id] || seqAliases[idx]).trim().toUpperCase()}`)
      .join(', ');
    if (!confirm(`Upload ${unconfirmed.length} reviewed predicted plan(s) to Loading List Containers?\n${planSummary}`)) {
      return;
    }

    setBatchApplying(true);
    setBannerMsg(null);
    const uploadedAliases: string[] = [];
    try {
      for (let i = 0; i < unconfirmed.length; i++) {
        const pred = unconfirmed[i];
        const alias = (applyAliasMap[pred._id] || seqAliases[i] || pred.suggestedPlanAlias || '').trim().toUpperCase();
        if (!alias) continue;
        const itemsOverride = (pred.items || [])
          .map((it: any) => {
            const editKey = `${pred._id}_${it.receiptId}`;
            const editedQty = editedQtyMap[editKey];
            if (editedQty === undefined || editedQty === it.plannedQty) return it;
            const safeQty = Math.max(0, Math.min(it.availableQty, editedQty));
            const scale = it.plannedQty > 0 ? safeQty / it.plannedQty : 0;
            return {
              ...it,
              plannedQty: safeQty,
              plannedCbm: Math.round(it.plannedCbm * scale * 1000) / 1000,
              plannedWeightKg: Math.round(it.plannedWeightKg * scale * 100) / 100,
            };
          })
          .filter((it: any) => it.plannedQty > 0);
        if (itemsOverride.length === 0) continue;

        const res = await fetch('/api/ml/loading-plan', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            action: 'confirm-apply',
            predictionId: pred._id,
            containerAlias: alias,
            loadingDate: applyDateMap[pred._id] || new Date().toISOString().slice(0, 10),
            itemsOverride,
          }),
        });
        const data = await safeParseJson(res);
        if (!res.ok) throw new Error(data.error || `Failed to upload ${alias}`);
        uploadedAliases.push(alias);
      }
      setBannerMsg({
        type: 'success',
        text: `Uploaded ${uploadedAliases.length} final reviewed container plan(s) to Loading List: ${uploadedAliases.join(', ')}.`,
      });
      await fetchStatus(true);
      if (onPlanApplied) onPlanApplied();
    } catch (err: any) {
      setBannerMsg({ type: 'error', text: err?.message || 'Batch upload failed' });
    } finally {
      setBatchApplying(false);
    }
  };

  const parseSortableDateMs = (dateStr: string): number => {
    const raw = String(dateStr || '').trim();
    if (!raw) return Number.MAX_SAFE_INTEGER;
    const mIso = raw.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})/);
    if (mIso) return new Date(Number(mIso[1]), Number(mIso[2]) - 1, Number(mIso[3])).getTime();
    const mDmy = raw.match(/^(\d{1,2})[-/](\d{1,2})[-/](\d{4})/);
    if (mDmy) return new Date(Number(mDmy[3]), Number(mDmy[2]) - 1, Number(mDmy[1])).getTime();
    const parsed = Date.parse(raw);
    return isNaN(parsed) ? Number.MAX_SAFE_INTEGER : parsed;
  };

  const CONTAINER_LIST_HEADERS = [
    'Container Number',
    'Allocation Status',
    'Shipping Line',
    'Receipt / Bill No',
    'Receipt Date',
    'Party / Client',
    'Chinese Commodity (中文品名)',
    'Item Description',
    'Packaging',
    'Quantity (Cartons)',
    'Weight (KG)',
    'Volume (CBM)',
    'Main Marka',
    'Sub Marka',
    'Warehouse Origin',
    'Risk Level',
    'Include / Exclude Reason',
  ];

  const getRiskExcelStyle = (riskLevelRaw?: string, riskScoreRaw?: number, isAllocated?: boolean) => {
    const level = String(riskLevelRaw || '').toUpperCase();
    const score = Number(riskScoreRaw || 0);
    if (level === 'CRITICAL' || score >= 80) {
      return { fill: 'FFFFD6D9', font: 'FF8B0000', bold: true };
    }
    if (level === 'HIGH' || score >= 60) {
      return { fill: 'FFFFE4C4', font: 'FF9A3412', bold: true };
    }
    if (level === 'MEDIUM' || score >= 35) {
      return { fill: 'FFFFF4CC', font: 'FF854D0E', bold: false };
    }
    return isAllocated
      ? { fill: 'FFE8F8EC', font: 'FF065F46', bold: false }
      : { fill: 'FFF4FBF6', font: 'FF1E293B', bold: false };
  };

  const exportRiskColoredPlanExcel = async (
    rowsData: Array<{
      row: Record<string, any>;
      riskLevel?: string;
      riskScore?: number;
    }>,
    sheetName: string,
    filename: string,
    extraWorkbookData?: {
      perPlanTabs?: Array<{
        tag: string;
        alias: string;
        warehouseGroup: string;
        warehouses: string[];
        analytics: Array<[string, string | number]>;
        items: Array<{ riskLevel?: string; riskScore?: number; row: Record<string, any> }>;
        totals: { ctn: number; wt: number; cbm: number };
      }>;
      summaryComparisonRows?: Array<Record<string, any>>;
    }
  ) => {
    const wb = new ExcelJS.Workbook();
    wb.creator = 'ML Loading Plan Predictor';
    wb.created = new Date();

    const ws = wb.addWorksheet(sheetName.slice(0, 31), {
      views: [{ state: 'frozen', ySplit: 1 }],
    });

    const widths = [16, 20, 12, 18, 13, 20, 26, 28, 12, 16, 13, 13, 15, 14, 15, 18, 46];
    ws.columns = CONTAINER_LIST_HEADERS.map((h, i) => ({
      header: h,
      key: h,
      width: widths[i] || 15,
    }));

    const headerRow = ws.getRow(1);
    headerRow.height = 26;
    headerRow.eachCell((cell) => {
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1E293B' } };
      cell.font = { bold: true, color: { argb: 'FFFFFFFF' }, size: 10 };
      cell.alignment = { vertical: 'middle', horizontal: 'center', wrapText: true };
      cell.border = {
        top: { style: 'thin', color: { argb: 'FF334155' } },
        bottom: { style: 'medium', color: { argb: 'FF0F172A' } },
        left: { style: 'thin', color: { argb: 'FF334155' } },
        right: { style: 'thin', color: { argb: 'FF334155' } },
      };
    });

    for (const rec of rowsData) {
      const vals = CONTAINER_LIST_HEADERS.map((h) => rec.row[h] ?? '');
      const addedRow = ws.addRow(vals);
      addedRow.height = 22;
      const ctnMarker = String(rec.row['Container Number'] || '').trim();
      const isAllocated = Boolean(ctnMarker && ctnMarker !== 'NOT LOADED');
      const st = getRiskExcelStyle(rec.riskLevel, rec.riskScore, isAllocated);

      addedRow.eachCell((cell, colNumber) => {
        cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: st.fill } };
        const isContainerCol = colNumber === 1 && isAllocated;
        cell.font = {
          bold: isContainerCol || st.bold,
          color: { argb: isContainerCol ? 'FF312E81' : st.font },
          size: 10,
        };
        cell.alignment = {
          vertical: 'middle',
          horizontal: colNumber === 10 || colNumber === 11 || colNumber === 12 ? 'right' : 'left',
          wrapText: colNumber === 17,
        };
        cell.border = {
          top: { style: 'thin', color: { argb: 'FFCBD5E1' } },
          bottom: { style: 'thin', color: { argb: 'FFCBD5E1' } },
          left: { style: 'thin', color: { argb: 'FFCBD5E1' } },
          right: { style: 'thin', color: { argb: 'FFCBD5E1' } },
        };
      });
    }

    if (rowsData.length > 0) {
      ws.autoFilter = {
        from: { row: 1, column: 1 },
        to: { row: rowsData.length + 1, column: CONTAINER_LIST_HEADERS.length },
      };
    }

    // Individual Per-Container Tabs (P1_Sheet, P2_Sheet, P3_Sheet, ...) with Analytics + Item Manifest
    const PLAN_SHEET_HEADERS = [
      'S.No',
      'Receipt No',
      'Receipt Date',
      'FIFO Age (Days)',
      'Party / Client',
      'Item Name (EN)',
      'Chinese Name',
      'Packaging',
      'Quantity (CTN)',
      'Weight (KG)',
      'Volume (CBM)',
      'Density (kg/m3)',
      'Main Marka',
      'Sub Marka',
      'Warehouse',
      'Risk Level',
      'Why Included Reason',
    ];
    for (const pTab of extraWorkbookData?.perPlanTabs || []) {
      const pWs = wb.addWorksheet(`${pTab.tag}_Sheet`.slice(0, 31));
      const titleRow = pWs.addRow([`${pTab.tag} Container Loading Plan & Analytics — ${pTab.alias} (${pTab.warehouseGroup}: ${pTab.warehouses.join(', ')})`]);
      titleRow.font = { bold: true, size: 12, color: { argb: 'FFFFFFFF' } };
      pWs.mergeCells(1, 1, 1, PLAN_SHEET_HEADERS.length);
      titleRow.getCell(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF0F172A' } };
      titleRow.height = 24;

      // Top Analytics Summary Block (pairs across columns)
      for (const [metricLabel, metricVal] of pTab.analytics) {
        const aRow = pWs.addRow([metricLabel, metricVal]);
        aRow.getCell(1).font = { bold: true, size: 10, color: { argb: 'FF1E293B' } };
        aRow.getCell(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF1F5F9' } };
        aRow.getCell(2).font = { bold: true, size: 10, color: { argb: 'FF0F766E' } };
      }
      pWs.addRow([]);

      const hdr = pWs.addRow(PLAN_SHEET_HEADERS);
      hdr.height = 24;
      hdr.eachCell((cell) => {
        cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1E3A8A' } };
        cell.font = { bold: true, color: { argb: 'FFFFFFFF' }, size: 10 };
        cell.alignment = { vertical: 'middle', horizontal: 'center', wrapText: true };
      });

      pTab.items.forEach((rec, i) => {
        const rowVals = PLAN_SHEET_HEADERS.map((h) => (h === 'S.No' ? i + 1 : rec.row[h] ?? ''));
        const dr = pWs.addRow(rowVals);
        const st = getRiskExcelStyle(rec.riskLevel, rec.riskScore, true);
        dr.eachCell((cell, colNo) => {
          cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: st.fill } };
          cell.font = { bold: st.bold, color: { argb: st.font }, size: 10 };
          if (colNo === 9 || colNo === 10 || colNo === 11 || colNo === 12) {
            cell.alignment = { horizontal: 'right', vertical: 'middle' };
          }
          cell.border = {
            top: { style: 'thin', color: { argb: 'FFCBD5E1' } },
            bottom: { style: 'thin', color: { argb: 'FFCBD5E1' } },
            left: { style: 'thin', color: { argb: 'FFCBD5E1' } },
            right: { style: 'thin', color: { argb: 'FFCBD5E1' } },
          };
        });
      });

      const totRow = pWs.addRow([
        'TOTAL',
        `${pTab.items.length} Items`,
        '',
        '',
        '',
        '',
        '',
        '',
        pTab.totals.ctn,
        pTab.totals.wt,
        pTab.totals.cbm,
        pTab.totals.cbm > 0 ? Math.round(pTab.totals.wt / pTab.totals.cbm) : 0,
        '',
        '',
        '',
        '',
        `${pTab.tag} Plan Total`,
      ]);
      totRow.font = { bold: true, size: 10 };
      const pWidths = [8, 16, 13, 12, 20, 28, 22, 12, 14, 13, 13, 14, 15, 14, 13, 18, 42];
      pWidths.forEach((w, idx) => { pWs.getColumn(idx + 1).width = w; });
    }

    // Side-by-Side Analytics Summary Sheet across P1, P2... and Unallocated Warehouse Balance
    if (extraWorkbookData?.summaryComparisonRows && extraWorkbookData.summaryComparisonRows.length > 0) {
      const sumWs = wb.addWorksheet('Summary_Analytics');
      const sumHeaders = Object.keys(extraWorkbookData.summaryComparisonRows[0]);
      sumWs.columns = sumHeaders.map((h) => ({ header: h, key: h, width: 20 }));
      const shRow = sumWs.getRow(1);
      shRow.height = 25;
      shRow.eachCell((c) => {
        c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF0F172A' } };
        c.font = { bold: true, color: { argb: 'FFFFFFFF' }, size: 10 };
        c.alignment = { vertical: 'middle', horizontal: 'center', wrapText: true };
      });
      for (const sRec of extraWorkbookData.summaryComparisonRows) {
        const added = sumWs.addRow(sumHeaders.map((h) => sRec[h] ?? ''));
        const bucketStr = String(sRec['Plan / Bucket'] || '');
        const isPrimary = /^P\d+/i.test(bucketStr);
        const isOverflow = /^OP\d+/i.test(bucketStr);
        added.eachCell((c) => {
          c.fill = {
            type: 'pattern',
            pattern: 'solid',
            fgColor: { argb: isPrimary ? 'FFE8F8EC' : isOverflow ? 'FFE0F2FE' : 'FFF8FAFC' },
          };
          c.font = { bold: true, size: 10, color: { argb: 'FF0F172A' } };
          c.border = {
            top: { style: 'thin', color: { argb: 'FFCBD5E1' } },
            bottom: { style: 'thin', color: { argb: 'FFCBD5E1' } },
            left: { style: 'thin', color: { argb: 'FFCBD5E1' } },
            right: { style: 'thin', color: { argb: 'FFCBD5E1' } },
          };
        });
      }
    }

    // Add color-coding legend sheet
    const legendWs = wb.addWorksheet('Risk_Color_Legend');
    legendWs.columns = [
      { header: 'Risk Level', key: 'level', width: 18 },
      { header: 'Color Code', key: 'color', width: 22 },
      { header: 'Meaning / Cargo Rule', key: 'meaning', width: 52 },
    ];
    const legendHeader = legendWs.getRow(1);
    legendHeader.eachCell((c) => {
      c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1E293B' } };
      c.font = { bold: true, color: { argb: 'FFFFFFFF' } };
    });
    const legendEntries = [
      { level: 'CRITICAL (80-100)', color: 'Red', meaning: 'Battery / IMDG / High Customs Sensitivity — Strict Limit & Partial Split', fill: 'FFFFD6D9', font: 'FF8B0000' },
      { level: 'HIGH (60-79)', color: 'Orange / Amber', meaning: 'Copy / IPR / BIS RMS Trigger — Split Across Containers', fill: 'FFFFE4C4', font: 'FF9A3412' },
      { level: 'MEDIUM (35-59)', color: 'Yellow', meaning: 'Custom / Mixed Hardware / Moderate Inspection Sensitivity', fill: 'FFFFF4CC', font: 'FF854D0E' },
      { level: 'LOW (0-34) [P1/P2]', color: 'Green', meaning: 'Safe Normal Cargo Allocated to Predicted Container', fill: 'FFE8F8EC', font: 'FF065F46' },
      { level: 'LOW (0-34) [Balance]', color: 'Light Mint', meaning: 'Safe Unallocated Warehouse Balance Stock', fill: 'FFF4FBF6', font: 'FF1E293B' },
    ];
    for (const lg of legendEntries) {
      const r = legendWs.addRow([lg.level, lg.color, lg.meaning]);
      r.eachCell((c) => {
        c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: lg.fill } };
        c.font = { bold: true, color: { argb: lg.font } };
      });
    }

    const buffer = await wb.xlsx.writeBuffer();
    const blob = new Blob([buffer], {
      type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  };

  const handleDownloadCombinedBalancePlanExcel = async () => {
    try {
      const plansToMark = activeBatchPlans.length > 0 ? activeBatchPlans : activePrediction ? [activePrediction] : [];
      if (plansToMark.length === 0) {
        setBannerMsg({ type: 'error', text: 'Generate a Predicted Loading Plan first before downloading.' });
        return;
      }

      // Build allocation entries keyed by receiptId & fallback warehouse+receipt
      const allocByKey = new Map<string, Array<{ tag: string; qty: number; wt: number; cbm: number; item: any; sortMs: number }>>();
      const addAlloc = (k: string, entry: { tag: string; qty: number; wt: number; cbm: number; item: any; sortMs: number }) => {
        if (!allocByKey.has(k)) allocByKey.set(k, []);
        allocByKey.get(k)!.push(entry);
      };

      const targetWarehousesSet = new Set<string>(
        selectedWarehouses.length > 0
          ? selectedWarehouses.map((w) => w.trim().toUpperCase())
          : plansToMark.flatMap((p) => (p.warehouses || []).map((w: string) => String(w).trim().toUpperCase()))
      );

      plansToMark.forEach((pred, idx) => {
        const tag = `P${idx + 1}`;
        for (const it of pred.items || []) {
          const editKey = `${pred._id}_${it.receiptId}`;
          const curQty = editedQtyMap[editKey] !== undefined ? editedQtyMap[editKey] : it.plannedQty;
          if (!curQty || curQty <= 0) continue;
          const scale = it.plannedQty > 0 ? curQty / it.plannedQty : 0;
          const curCbm = Math.round((it.plannedCbm || 0) * scale * 1000) / 1000;
          const curWt = Math.round((it.plannedWeightKg || 0) * scale * 100) / 100;
          const entry = {
            tag,
            qty: curQty,
            wt: curWt,
            cbm: curCbm,
            item: it,
            sortMs: parseSortableDateMs(it.date),
          };
          if (it.receiptId) addAlloc(`id:${String(it.receiptId)}`, entry);
          const recWhKey = `rw:${String(it.receipt || '').trim().toUpperCase()}__${String(it.warehouse || '').trim().toUpperCase()}`;
          addAlloc(recWhKey, entry);
        }
      });

      const rawBalance: any[] = Array.isArray(stockSummary?.balanceStockRows) ? stockSummary.balanceStockRows : [];
      const filteredBalance = (
        targetWarehousesSet.size > 0
          ? rawBalance.filter((b) => targetWarehousesSet.has(String(b.warehouse || '').trim().toUpperCase()))
          : rawBalance
      )
        .slice()
        .sort((a, b) => {
          const dDiff = (a.effectiveSortDateMs || parseSortableDateMs(a.date)) - (b.effectiveSortDateMs || parseSortableDateMs(b.date));
          if (dDiff !== 0) return dDiff;
          return String(a.receipt || '').localeCompare(String(b.receipt || ''));
        });

      const rowRecords: Array<{
        sortMs: number;
        tagOrder: number;
        receipt: string;
        riskLevel?: string;
        riskScore?: number;
        row: Record<string, any>;
      }> = [];
      const consumedAllocIds = new Set<any>();

      const formatRiskCol = (lvl?: string, sc?: number, cType?: string) => {
        const l = String(lvl || 'LOW').toUpperCase();
        const s = Number(sc ?? 15);
        const t = cType ? String(cType).toUpperCase() : 'NORMAL';
        return `${l} (${s}) • ${t}`;
      };

      const buildExcludedReason = (item: any, isRemainder: boolean, remQtyVal = 0, remCbmVal = 0, packedTagsStr = '') => {
        if (isRemainder) {
          return `Partial Split Remainder (${remQtyVal} CTN / ${remCbmVal} m³ left in WH after packing ${packedTagsStr || 'plan'}) — kept balanced per Risk/CBM Cap`;
        }
        const st = String(item.salesStatus || '').trim();
        if (st && !/^normal$/i.test(st)) {
          return `Not Included: Held / Exception status in Sales (${st})`;
        }
        const rs = Number(item.riskScore ?? 15);
        const rl = String(item.riskLevel || 'LOW').toUpperCase();
        const ct = String(item.cargoType || 'normal').toUpperCase();
        if (rl === 'CRITICAL' || ct === 'BATTERY' || rs >= 80) {
          return `Not Included: Very High / Battery Customs Risk (${ct}, Score ${rs}/100) — deferred to keep risky CBM cap safe`;
        }
        if (rl === 'HIGH' || ct === 'COPY' || ct === 'CUSTOM' || rs >= 60) {
          return `Not Included: High Customs Risk (${ct}, Score ${rs}/100) — container Risky CBM Cap reached`;
        }
        return `Not Included: Container ${plansToMark.map((_, i) => `P${i + 1}`).join('/')} capacity filled by higher-FIFO/optimal-density cargo`;
      };

      // Build EP1, EP2, EP3... extra overflow plans warehouse-wise across all remaining balance stock (excluding BLOCKED goods)
      const opPlans = computeOverflowContainersWarehouseWise(
        plansToMark,
        editedQtyMap,
        Array.from(targetWarehousesSet),
        targetCbm || 67.7,
        hardMaxPayloadKg || 28750,
        Math.max(0.25, maxRiskyCbmRatio || 0.35)
      );
      const opByKey = new Map<string, Array<{ opTag: string; cluster: string; qty: number; wt: number; cbm: number; item: any }>>();
      for (const op of opPlans) {
        for (const it of op.items) {
          const idK = `id:${String(it.receiptId)}`;
          const rwK = `rw:${String(it.receipt || '').trim().toUpperCase()}__${String(it.warehouse || '').trim().toUpperCase()}`;
          const payload = { opTag: op.tag, cluster: op.cluster, qty: it.remQty, wt: it.remWt, cbm: it.remCbm, item: it };
          if (!opByKey.has(idK)) opByKey.set(idK, []);
          opByKey.get(idK)!.push(payload);
          if (!opByKey.has(rwK)) opByKey.set(rwK, []);
          opByKey.get(rwK)!.push(payload);
        }
      }

      let unallocatedStats = { items: 0, ctn: 0, wt: 0, cbm: 0 };

      for (const b of filteredBalance) {
        const idAllocs = allocByKey.get(`id:${String(b.receiptId)}`) || [];
        const rwAllocs =
          idAllocs.length > 0
            ? idAllocs
            : allocByKey.get(`rw:${String(b.receipt || '').trim().toUpperCase()}__${String(b.warehouse || '').trim().toUpperCase()}`) || [];

        const sortMs = b.effectiveSortDateMs || parseSortableDateMs(b.date);
        const bRiskLevel = b.riskLevel || rwAllocs[0]?.item?.riskLevel || 'LOW';
        const bRiskScore = b.riskScore ?? rwAllocs[0]?.item?.riskScore ?? 15;
        const bCargoType = b.cargoType || rwAllocs[0]?.item?.cargoType || 'normal';

        const bBlockReason = isBlockedBalanceItem(b);
        if (bBlockReason) {
          unallocatedStats.items += 1;
          unallocatedStats.ctn += Number(b.availableQty || 0);
          unallocatedStats.wt += Number(b.availableWeightKg || 0);
          unallocatedStats.cbm += Number(b.availableCbm || 0);
          rowRecords.push({
            sortMs,
            tagOrder: 950,
            receipt: String(b.receipt || ''),
            riskLevel: bRiskLevel,
            riskScore: bRiskScore,
            row: {
              'Container Number': 'BLOCKED',
              'Allocation Status': 'BLOCKED (Excluded by Special Rule)',
              'Shipping Line': 'HOLD-WH',
              'Receipt / Bill No': b.receipt || '',
              'Receipt Date': b.date || '',
              'Party / Client': b.party || '',
              'Chinese Commodity (中文品名)': b.chinese || '',
              'Item Description': b.english || '',
              'Packaging': b.packaging || 'Carton',
              'Quantity (Cartons)': b.availableQty || 0,
              'Weight (KG)': Math.round(Number(b.availableWeightKg || 0) * 100) / 100,
              'Volume (CBM)': Math.round(Number(b.availableCbm || 0) * 1000) / 1000,
              'Main Marka': b.mainMarka || '',
              'Sub Marka': b.subMarka || '',
              'Warehouse Origin': b.warehouse || '',
              'Risk Level': formatRiskCol(bRiskLevel, bRiskScore, bCargoType),
              'Include / Exclude Reason': bBlockReason,
            },
          });
          continue;
        }

        if (rwAllocs.length === 0) {
          const opAllocs =
            opByKey.get(`id:${String(b.receiptId)}`) ||
            opByKey.get(`rw:${String(b.receipt || '').trim().toUpperCase()}__${String(b.warehouse || '').trim().toUpperCase()}`) ||
            [];
          if (opAllocs.length > 0) {
            for (const opA of opAllocs) {
              const opNum = parseInt(opA.opTag.replace(/\D/g, ''), 10) || 1;
              rowRecords.push({
                sortMs,
                tagOrder: 100 + opNum,
                receipt: String(b.receipt || ''),
                riskLevel: bRiskLevel,
                riskScore: bRiskScore,
                row: {
                  'Container Number': opA.opTag,
                  'Allocation Status': `EXTRA PLAN (${opA.opTag})`,
                  'Shipping Line': 'OPT-WAREHOUSE',
                  'Receipt / Bill No': b.receipt || '',
                  'Receipt Date': b.date || '',
                  'Party / Client': b.party || '',
                  'Chinese Commodity (中文品名)': b.chinese || '',
                  'Item Description': b.english || '',
                  'Packaging': b.packaging || 'Carton',
                  'Quantity (Cartons)': opA.qty,
                  'Weight (KG)': Math.round(opA.wt * 100) / 100,
                  'Volume (CBM)': Math.round(opA.cbm * 1000) / 1000,
                  'Main Marka': b.mainMarka || '',
                  'Sub Marka': b.subMarka || '',
                  'Warehouse Origin': b.warehouse || '',
                  'Risk Level': formatRiskCol(bRiskLevel, bRiskScore, bCargoType),
                  'Include / Exclude Reason': `Packed in ${opA.opTag} (${opA.cluster}): Remaining WH balance after filling ${plansToMark.map((_, i) => `P${i + 1}`).join(', ')} (${buildExcludedReason(b, false).replace('Not Included: ', '')})`,
                },
              });
            }
          } else {
            const exReason = buildExcludedReason(b, false);
            unallocatedStats.items += 1;
            unallocatedStats.ctn += Number(b.availableQty || 0);
            unallocatedStats.wt += Number(b.availableWeightKg || 0);
            unallocatedStats.cbm += Number(b.availableCbm || 0);
            rowRecords.push({
              sortMs,
              tagOrder: 999,
              receipt: String(b.receipt || ''),
              riskLevel: bRiskLevel,
              riskScore: bRiskScore,
              row: {
                'Container Number': '',
                'Allocation Status': 'NOT INCLUDED',
                'Shipping Line': '',
                'Receipt / Bill No': b.receipt || '',
                'Receipt Date': b.date || '',
                'Party / Client': b.party || '',
                'Chinese Commodity (中文品名)': b.chinese || '',
                'Item Description': b.english || '',
                'Packaging': b.packaging || 'Carton',
                'Quantity (Cartons)': b.availableQty || 0,
                'Weight (KG)': Math.round(Number(b.availableWeightKg || 0) * 100) / 100,
                'Volume (CBM)': Math.round(Number(b.availableCbm || 0) * 1000) / 1000,
                'Main Marka': b.mainMarka || '',
                'Sub Marka': b.subMarka || '',
                'Warehouse Origin': b.warehouse || '',
                'Risk Level': formatRiskCol(bRiskLevel, bRiskScore, bCargoType),
                'Include / Exclude Reason': exReason,
              },
            });
          }
        } else {
          let totalPackedQty = 0;
          let totalPackedWt = 0;
          let totalPackedCbm = 0;

          for (const al of rwAllocs) {
            consumedAllocIds.add(al);
            totalPackedQty += al.qty;
            totalPackedWt += al.wt;
            totalPackedCbm += al.cbm;
            const pNum = parseInt(al.tag.replace(/\D/g, ''), 10) || 1;
            const itRiskLvl = al.item.riskLevel || bRiskLevel;
            const itRiskSc = al.item.riskScore ?? bRiskScore;
            const itCargoType = al.item.cargoType || bCargoType;
            const isPartial = al.qty < Number(b.availableQty || al.item.availableQty || al.qty);
            const incReason = `Included in ${al.tag}: ${al.item.selectionReason || `FIFO #${al.item.fifoRank || '-'} (${al.item.fifoAgeDays || 0}d old) | Safe/Optimal Balance`}`;
            rowRecords.push({
              sortMs,
              tagOrder: pNum,
              receipt: String(b.receipt || ''),
              riskLevel: itRiskLvl,
              riskScore: itRiskSc,
              row: {
                'Container Number': al.tag,
                'Allocation Status': isPartial ? `PARTIAL SPLIT (${al.tag})` : `INCLUDED (${al.tag})`,
                'Shipping Line': 'MSC',
                'Receipt / Bill No': b.receipt || al.item.receipt || '',
                'Receipt Date': b.date || al.item.date || '',
                'Party / Client': b.party || al.item.party || '',
                'Chinese Commodity (中文品名)': b.chinese || al.item.chinese || '',
                'Item Description': b.english || al.item.english || al.item.commodity || '',
                'Packaging': b.packaging || al.item.packaging || 'Carton',
                'Quantity (Cartons)': al.qty,
                'Weight (KG)': Math.round(al.wt * 100) / 100,
                'Volume (CBM)': Math.round(al.cbm * 1000) / 1000,
                'Main Marka': b.mainMarka || al.item.mainMarka || '',
                'Sub Marka': b.subMarka || al.item.subMarka || '',
                'Warehouse Origin': b.warehouse || al.item.warehouse || '',
                'Risk Level': formatRiskCol(itRiskLvl, itRiskSc, itCargoType),
                'Include / Exclude Reason': incReason,
              },
            });
          }

          const remQty = Math.max(0, Number(b.availableQty || 0) - totalPackedQty);
          if (remQty > 0) {
            const remWt = Math.max(0, Math.round((Number(b.availableWeightKg || 0) - totalPackedWt) * 100) / 100);
            const remCbm = Math.max(0, Math.round((Number(b.availableCbm || 0) - totalPackedCbm) * 1000) / 1000);
            const packedTagsStr = Array.from(new Set(rwAllocs.map((x) => x.tag))).join('+');
            const remOpAllocs =
              opByKey.get(`id:${String(b.receiptId)}`) ||
              opByKey.get(`rw:${String(b.receipt || '').trim().toUpperCase()}__${String(b.warehouse || '').trim().toUpperCase()}`) ||
              [];
            if (remOpAllocs.length > 0) {
              for (const opA of remOpAllocs) {
                const opNum = parseInt(opA.opTag.replace(/\D/g, ''), 10) || 1;
                rowRecords.push({
                  sortMs,
                  tagOrder: 100 + opNum,
                  receipt: String(b.receipt || ''),
                  riskLevel: bRiskLevel,
                  riskScore: bRiskScore,
                  row: {
                    'Container Number': opA.opTag,
                    'Allocation Status': `EXTRA PLAN (${opA.opTag} Split Rem)`,
                    'Shipping Line': 'OPT-WAREHOUSE',
                    'Receipt / Bill No': b.receipt || '',
                    'Receipt Date': b.date || '',
                    'Party / Client': b.party || '',
                    'Chinese Commodity (中文品名)': b.chinese || '',
                    'Item Description': b.english || '',
                    'Packaging': b.packaging || 'Carton',
                    'Quantity (Cartons)': opA.qty,
                    'Weight (KG)': Math.round(opA.wt * 100) / 100,
                    'Volume (CBM)': Math.round(opA.cbm * 1000) / 1000,
                    'Main Marka': b.mainMarka || '',
                    'Sub Marka': b.subMarka || '',
                    'Warehouse Origin': b.warehouse || '',
                    'Risk Level': formatRiskCol(bRiskLevel, bRiskScore, bCargoType),
                    'Include / Exclude Reason': `Packed remainder in ${opA.opTag} (${opA.cluster}) after ${packedTagsStr} partial split`,
                  },
                });
              }
            } else {
              unallocatedStats.items += 1;
              unallocatedStats.ctn += remQty;
              unallocatedStats.wt += remWt;
              unallocatedStats.cbm += remCbm;
              rowRecords.push({
                sortMs,
                tagOrder: 999,
                receipt: String(b.receipt || ''),
                riskLevel: bRiskLevel,
                riskScore: bRiskScore,
                row: {
                  'Container Number': '',
                  'Allocation Status': 'NOT INCLUDED (Split Rem)',
                  'Shipping Line': '',
                  'Receipt / Bill No': b.receipt || '',
                  'Receipt Date': b.date || '',
                  'Party / Client': b.party || '',
                  'Chinese Commodity (中文品名)': b.chinese || '',
                  'Item Description': b.english || '',
                  'Packaging': b.packaging || 'Carton',
                  'Quantity (Cartons)': remQty,
                  'Weight (KG)': remWt,
                  'Volume (CBM)': remCbm,
                  'Main Marka': b.mainMarka || '',
                  'Sub Marka': b.subMarka || '',
                  'Warehouse Origin': b.warehouse || '',
                  'Risk Level': formatRiskCol(bRiskLevel, bRiskScore, bCargoType),
                  'Include / Exclude Reason': buildExcludedReason(b, true, remQty, remCbm, packedTagsStr),
                },
              });
            }
          }
        }
      }

      // Include any predicted item if balanceStockRows missed it
      for (const [key, list] of allocByKey.entries()) {
        if (!key.startsWith('id:')) continue;
        for (const al of list) {
          if (consumedAllocIds.has(al)) continue;
          const pNum = parseInt(al.tag.replace(/\D/g, ''), 10) || 1;
          rowRecords.push({
            sortMs: al.sortMs,
            tagOrder: pNum,
            receipt: String(al.item.receipt || ''),
            riskLevel: al.item.riskLevel || 'LOW',
            riskScore: al.item.riskScore ?? 15,
            row: {
              'Container Number': al.tag,
              'Allocation Status': `INCLUDED (${al.tag})`,
              'Shipping Line': 'MSC',
              'Receipt / Bill No': al.item.receipt || '',
              'Receipt Date': al.item.date || '',
              'Party / Client': al.item.party || '',
              'Chinese Commodity (中文品名)': al.item.chinese || '',
              'Item Description': al.item.english || al.item.commodity || '',
              'Packaging': al.item.packaging || 'Carton',
              'Quantity (Cartons)': al.qty,
              'Weight (KG)': Math.round(al.wt * 100) / 100,
              'Volume (CBM)': Math.round(al.cbm * 1000) / 1000,
              'Main Marka': al.item.mainMarka || '',
              'Sub Marka': al.item.subMarka || '',
              'Warehouse Origin': al.item.warehouse || '',
              'Risk Level': formatRiskCol(al.item.riskLevel, al.item.riskScore, al.item.cargoType),
              'Include / Exclude Reason': `Included in ${al.tag}: ${al.item.selectionReason || 'ML Selected'}`,
            },
          });
        }
      }

      // Sort ALL data strictly by Warehouse Entry Date ascending (oldest FIFO first) -> Plan tag -> Receipt
      rowRecords.sort((a, b) => {
        if (a.sortMs !== b.sortMs) return a.sortMs - b.sortMs;
        if (a.tagOrder !== b.tagOrder) return a.tagOrder - b.tagOrder;
        return a.receipt.localeCompare(b.receipt);
      });

      // Build Dedicated Sheet Data for Each Plan (P1, P2, P3, P4...) + Summary Comparison Sheet
      const perPlanTabs = plansToMark.map((pred, idx) => {
        const tag = pred.optionKey || `P${idx + 1}`;
        const rm = computePlanRiskMetrics(pred, editedQtyMap);
        const tare = Number(pred.targetSpecs?.tareWeightKg ?? 3750);
        const grossKg = Math.round((rm.payloadKg + tare) * 10) / 10;
        const density = rm.cbm > 0 ? Math.round(rm.payloadKg / rm.cbm) : 0;
        const cbmUtilPct = Math.round((rm.cbm / Math.max(1, pred.targetSpecs?.targetCbm ?? 67.7)) * 1000) / 10;
        const wtUtilPct = Math.round((rm.payloadKg / Math.max(1, pred.targetSpecs?.hardMaxPayloadKg ?? 28750)) * 1000) / 10;
        const pItems: Array<{ riskLevel?: string; riskScore?: number; row: Record<string, any> }> = [];
        let totCtn = 0, totWt = 0, totCbm = 0, splitCnt = 0, fifoSum = 0;

        for (const it of pred.items || []) {
          const editKey = `${pred._id}_${it.receiptId}`;
          const curQty = editedQtyMap[editKey] !== undefined ? editedQtyMap[editKey] : it.plannedQty;
          if (!curQty || curQty <= 0) continue;
          const scale = it.plannedQty > 0 ? curQty / it.plannedQty : 0;
          const curCbm = Math.round((it.plannedCbm || 0) * scale * 1000) / 1000;
          const curWt = Math.round((it.plannedWeightKg || 0) * scale * 100) / 100;
          totCtn += curQty;
          totWt += curWt;
          totCbm += curCbm;
          if (curQty < (it.availableQty || curQty) || it.isPartialSplit) splitCnt++;
          fifoSum += Number(it.fifoAgeDays || 0);
          const dens = curCbm > 0 ? Math.round(curWt / curCbm) : 0;
          pItems.push({
            riskLevel: it.riskLevel || 'LOW',
            riskScore: it.riskScore ?? 15,
            row: {
              'Receipt No': it.receipt || '',
              'Receipt Date': it.date || '',
              'FIFO Age (Days)': it.fifoAgeDays || 0,
              'Party / Client': it.party || '',
              'Item Name (EN)': it.english || it.commodity || '',
              'Chinese Name': it.chinese || '',
              'Packaging': it.packaging || 'Carton',
              'Quantity (CTN)': curQty,
              'Weight (KG)': curWt,
              'Volume (CBM)': curCbm,
              'Density (kg/m3)': dens,
              'Main Marka': it.mainMarka || '',
              'Sub Marka': it.subMarka || '',
              'Warehouse': it.warehouse || '',
              'Risk Level': formatRiskCol(it.riskLevel, it.riskScore, it.cargoType),
              'Why Included Reason': `Included in ${tag}: ${it.selectionReason || 'ML FIFO + Risk Optimal'}`,
            },
          });
        }
        const avgFifo = pItems.length > 0 ? Math.round((fifoSum / pItems.length) * 10) / 10 : 0;
        return {
          tag,
          alias: pred.suggestedPlanAlias || tag,
          warehouseGroup: pred.warehouseGroup || '',
          warehouses: pred.warehouses || [],
          analytics: [
            ['Plan / Container Slot', `${tag} (${pred.suggestedPlanAlias || tag})`],
            ['Total Lots / Total CTN', `${pItems.length} Lots | ${totCtn} CTN (${splitCnt} Split)`],
            ['Volume & Utilization', `${Math.round(totCbm * 100) / 100} CBM (${cbmUtilPct}% of 67.7 m³)`],
            ['Payload / Gross Weight', `${Math.round(totWt).toLocaleString()} kg (${wtUtilPct}%) | Gross: ${grossKg.toLocaleString()} kg | Density: ${density} kg/m³`],
            ['Risk Profile (Safe / Mod / Risky / Very Risky)', `Safe ${rm.safeCbmPct}% | Mod ${rm.modCbmPct}% | Risky ${rm.riskyTierCbmPct}% | Very Risky ${rm.vrCbmPct}%`],
            ['BIS Lots / Avg FIFO Age / Score', `BIS Lots: ${rm.bisCnt} | Avg FIFO: ${avgFifo}d | Compliance Score: ${pred.predictedTotals?.complianceScore ?? 90}/100`],
          ] as Array<[string, string | number]>,
          items: pItems,
          totals: { ctn: totCtn, wt: Math.round(totWt * 100) / 100, cbm: Math.round(totCbm * 1000) / 1000 },
          metricsRow: {
            'Plan / Bucket': `${tag} (${pred.suggestedPlanAlias || tag})`,
            'Warehouses': (pred.warehouses || []).join(', '),
            'Items Count': pItems.length,
            'Total Cartons': totCtn,
            'Total CBM': Math.round(totCbm * 100) / 100,
            'CBM Util %': `${cbmUtilPct}%`,
            'Payload KG': Math.round(totWt),
            'Gross KG': Math.round(grossKg),
            'Density (kg/m3)': density,
            'Safe CBM %': `${rm.safeCbmPct}%`,
            'Risky+VR CBM %': `${rm.riskyCombinedPct}%`,
            'BIS Lots': rm.bisCnt,
            'Partial Splits': splitCnt,
            'Avg FIFO Days': avgFifo,
            'Compliance Score': pred.predictedTotals?.complianceScore ?? 90,
          },
        };
      });

      const opPlanTabs = opPlans.slice(0, 18).map((op) => {
        const capCbmSafe = Math.max(1, targetCbm || 67.7);
        const capWtSafe = Math.max(1, hardMaxPayloadKg || 28750);
        const dens = op.totalCbm > 0 ? Math.round(op.totalWt / op.totalCbm) : 0;
        const cbmUtil = Math.round((op.totalCbm / capCbmSafe) * 1000) / 10;
        const wtUtil = Math.round((op.totalWt / capWtSafe) * 1000) / 10;
        const grossKg = Math.round(op.totalWt + (tareWeightKg || 3750));
        const safePct = op.totalCbm > 0 ? Math.round((op.safeCbm / op.totalCbm) * 1000) / 10 : 100;
        const riskyPct = op.totalCbm > 0 ? Math.round((op.riskyCbm / op.totalCbm) * 1000) / 10 : 0;
        let fifoSum = 0;
        const pItems = op.items.map((it: any) => {
          fifoSum += Number(it.fifoAgeDays || 0);
          return {
            riskLevel: it.riskLevel || 'LOW',
            riskScore: it.riskScore ?? 15,
            row: {
              'Receipt No': it.receipt || '',
              'Receipt Date': it.date || '',
              'FIFO Age (Days)': it.fifoAgeDays || 0,
              'Party / Client': it.party || '',
              'Item Name (EN)': it.english || it.commodity || '',
              'Chinese Name': it.chinese || '',
              'Packaging': it.packaging || 'Carton',
              'Quantity (CTN)': it.remQty,
              'Weight (KG)': it.remWt,
              'Volume (CBM)': it.remCbm,
              'Density (kg/m3)': it.remCbm > 0 ? Math.round(it.remWt / it.remCbm) : 0,
              'Main Marka': it.mainMarka || '',
              'Sub Marka': it.subMarka || '',
              'Warehouse': it.warehouse || '',
              'Risk Level': formatRiskCol(it.riskLevel, it.riskScore, it.cargoType),
              'Why Included Reason': `Overflow ${op.tag} (${op.cluster}): Warehouse-wise ML balanced remaining stock`,
            },
          };
        });
        const avgFifo = pItems.length > 0 ? Math.round((fifoSum / pItems.length) * 10) / 10 : 0;
        return {
          tag: op.tag,
          alias: `${op.tag} (${op.cluster})`,
          warehouseGroup: op.cluster,
          warehouses: op.warehouses,
          analytics: [
            ['Plan / Container Slot', `${op.tag} — ${op.cluster}`],
            ['Total Lots / Total CTN', `${pItems.length} Lots | ${op.totalCtn} CTN`],
            ['Volume & Utilization', `${op.totalCbm} CBM (${cbmUtil}% of ${capCbmSafe} m³)`],
            ['Payload / Gross Weight', `${Math.round(op.totalWt).toLocaleString()} kg (${wtUtil}%) | Gross: ${grossKg.toLocaleString()} kg | Density: ${dens} kg/m³`],
            ['Risk Mix', `Safe ${safePct}% | Risky+Very Risky ${riskyPct}% | BIS Lots: ${op.bisCnt}`],
          ] as Array<[string, string | number]>,
          items: pItems,
          totals: { ctn: op.totalCtn, wt: op.totalWt, cbm: op.totalCbm },
          metricsRow: {
            'Plan / Bucket': `${op.tag} (${op.cluster})`,
            'Warehouses': op.warehouses.join(', '),
            'Items Count': pItems.length,
            'Total Cartons': op.totalCtn,
            'Total CBM': op.totalCbm,
            'CBM Util %': `${cbmUtil}%`,
            'Payload KG': Math.round(op.totalWt),
            'Gross KG': grossKg,
            'Density (kg/m3)': dens,
            'Safe CBM %': `${safePct}%`,
            'Risky+VR CBM %': `${riskyPct}%`,
            'BIS Lots': op.bisCnt,
            'Partial Splits': 0,
            'Avg FIFO Days': avgFifo,
            'Compliance Score': Math.max(70, Math.round(100 - riskyPct * 0.4)),
          },
        };
      });

      const summaryComparisonRows = [
        ...perPlanTabs.map((pt) => pt.metricsRow),
        ...opPlanTabs.map((ot) => ot.metricsRow),
        {
          'Plan / Bucket': 'NOT INCLUDED (Deferred / Beyond Cap)',
          'Warehouses': Array.from(targetWarehousesSet).join(', '),
          'Items Count': unallocatedStats.items,
          'Total Cartons': unallocatedStats.ctn,
          'Total CBM': Math.round(unallocatedStats.cbm * 100) / 100,
          'CBM Util %': 'Left in WH',
          'Payload KG': Math.round(unallocatedStats.wt),
          'Gross KG': '-',
          'Density (kg/m3)': unallocatedStats.cbm > 0 ? Math.round(unallocatedStats.wt / unallocatedStats.cbm) : 0,
          'Safe CBM %': '-',
          'Risky+VR CBM %': '-',
          'BIS Lots': '-',
          'Partial Splits': '-',
          'Avg FIFO Days': '-',
          'Compliance Score': '-',
        },
      ];

      const whTag = targetWarehousesSet.size > 0 ? Array.from(targetWarehousesSet).join('_') : 'ALL';
      await exportRiskColoredPlanExcel(
        rowRecords.map((r) => ({ row: r.row, riskLevel: r.riskLevel, riskScore: r.riskScore })),
        'All_Warehouse_Stock',
        `Predicted_Loading_Plan_${whTag}_${new Date().toISOString().slice(0, 10)}.xlsx`,
        {
          perPlanTabs: [...perPlanTabs, ...opPlanTabs],
          summaryComparisonRows,
        }
      );
    } catch (err: any) {
      setBannerMsg({ type: 'error', text: err?.message || 'Failed to download combined balance & predicted Excel' });
    }
  };

  const isBlockedBalanceItem = (b: any): string | null => {
    const rNoU = String(b?.receipt || '').toUpperCase().trim();
    const rIdU = String(b?.receiptId || '').toUpperCase().trim();
    const partyU = String(b?.party || '').toUpperCase().trim();
    const markaU = String(b?.mainMarka || '').toUpperCase().trim();
    const subMarkaU = String(b?.subMarka || '').toUpperCase().trim();
    if (blockedReceiptIds.some((x) => x.toUpperCase().trim() === rNoU || x.toUpperCase().trim() === rIdU)) {
      return `BLOCKED: Receipt #${b.receipt} blocked by user rule`;
    }
    if (blockedParties.some((p) => {
      const pu = p.toUpperCase().trim();
      return pu && (pu === partyU || pu === markaU || pu === subMarkaU);
    })) {
      return `BLOCKED: Party/Marka "${b.party || b.mainMarka}" blocked by user rule`;
    }
    const textU = `${b?.english || ''} ${b?.commodity || ''} ${b?.chinese || ''} ${b?.itemUse || ''}`.toUpperCase();
    const hitKw = blockedCommodities.find((kw) => kw.trim().length >= 2 && textU.includes(kw.toUpperCase().trim()));
    if (hitKw) {
      return `BLOCKED: Keyword "${hitKw}" blocked by user rule`;
    }
    return null;
  };

  const handleRunNightlyFullWhOpt = async () => {
    setRunningNightlyOpt(true);
    setBannerMsg(null);
    try {
      const res = await fetch('/api/ml/loading-plan', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'run-nightly-optimization', force: true }),
      });
      const data = await safeParseJson(res);
      if (!res.ok) throw new Error(data.error || 'Nightly optimization failed');
      if (data.modelState) setModelState(data.modelState);
      if (Array.isArray(data.predictions)) setPredictions(data.predictions);
      setBannerMsg({ type: 'success', text: data.message || 'Nightly full-warehouse optimization complete.' });
    } catch (err: any) {
      setBannerMsg({ type: 'error', text: err?.message || 'Nightly baseline optimization failed' });
    } finally {
      setRunningNightlyOpt(false);
    }
  };

  const handleDeletePrediction = async (predictionId: string) => {
    try {
      await fetch('/api/ml/loading-plan', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'delete-prediction', predictionId }),
      });
      setPredictions((prev) => prev.filter((p) => p._id !== predictionId));
      if (selectedPredictionId === predictionId) setSelectedPredictionId(null);
    } catch {
      // ignore
    }
  };

  const handleDownloadPredictionExcel = async (pred: any, mode: 'container_list' | 'upload' | 'detailed' = 'container_list') => {
    try {
      const items = Array.isArray(pred?.items) ? pred.items : [];
      const planTag = planTagById.get(pred._id) || 'P1';
      const targetContainerAlias = (
        applyAliasMap[pred._id] ||
        pred.appliedContainer ||
        pred.suggestedPlanAlias ||
        'ML_PLAN'
      )
        .trim()
        .toUpperCase();

      if (mode === 'container_list') {
        const sortedItems = items
          .slice()
          .sort((a: any, b: any) => {
            const dDiff = parseSortableDateMs(a.date) - parseSortableDateMs(b.date);
            if (dDiff !== 0) return dDiff;
            return String(a.receipt || '').localeCompare(String(b.receipt || ''));
          });

        const listRows = sortedItems
          .map((it: any) => {
            const editKey = `${pred._id}_${it.receiptId}`;
            const curQty = editedQtyMap[editKey] !== undefined ? editedQtyMap[editKey] : it.plannedQty;
            if (!curQty || curQty <= 0) return null;
            const scale = it.plannedQty > 0 ? curQty / it.plannedQty : 0;
            const curCbm = Math.round((it.plannedCbm || 0) * scale * 1000) / 1000;
            const curWt = Math.round((it.plannedWeightKg || 0) * scale * 100) / 100;
            const rLvl = String(it.riskLevel || 'LOW').toUpperCase();
            const rSc = Number(it.riskScore ?? 15);
            const rType = String(it.cargoType || 'normal').toUpperCase();
            return {
              riskLevel: rLvl,
              riskScore: rSc,
              row: {
                'Container Number': planTag,
                'Allocation Status': curQty < (it.availableQty || curQty) ? `PARTIAL SPLIT (${planTag})` : `INCLUDED (${planTag})`,
                'Shipping Line': 'MSC',
                'Receipt / Bill No': it.receipt || '',
                'Receipt Date': it.date || '',
                'Party / Client': it.party || '',
                'Chinese Commodity (中文品名)': it.chinese || '',
                'Item Description': it.english || it.commodity || '',
                'Packaging': it.packaging || 'Carton',
                'Quantity (Cartons)': curQty,
                'Weight (KG)': curWt,
                'Volume (CBM)': curCbm,
                'Main Marka': it.mainMarka || '',
                'Sub Marka': it.subMarka || '',
                'Warehouse Origin': it.warehouse || '',
                'Risk Tier': `${rSc >= 80 || rType === 'BATTERY' || rLvl === 'CRITICAL' ? 'VERY RISKY' : rSc >= 60 || rType === 'CUSTOM' || rType === 'COPY' || rLvl === 'HIGH' ? 'RISKY' : rSc >= 35 || rLvl === 'MEDIUM' ? 'MODERATE' : 'SAFE'}`,
                'Risk Level': `${rLvl} (${rSc}) • ${rType}`,
                'BIS / Customs Rule': it.indiaCustomsRule || '',
                'Include / Exclude Reason': `Included in ${planTag}: ${it.selectionReason || 'ML FIFO & Risk Optimal'}`,
              },
            };
          })
          .filter(Boolean) as Array<{ row: Record<string, any>; riskLevel: string; riskScore: number }>;

        const safeAlias = targetContainerAlias.replace(/[^a-zA-Z0-9_-]/g, '_');
        await exportRiskColoredPlanExcel(
          listRows,
          `Plan_${planTag}`,
          `Predicted_${planTag}_${safeAlias}_${new Date().toISOString().slice(0, 10)}.xlsx`
        );
        return;
      }

      if (mode === 'upload') {
        const uploadHeaders = [
          'stockstatus',
          'warehouse',
          'date',
          'Warehouse entry',
          'Receipt',
          'quantity',
          'weight',
          'volumem³',
          'commodity',
          'packaging',
          'mark',
          'plate',
          'phone',
          'delivery',
          'type',
          'Container No. ',
          'Container No. (Actual)',
        ];

        const uploadRows = items
          .map((it: any) => {
            const editKey = `${pred._id}_${it.receiptId}`;
            const curQty = editedQtyMap[editKey] !== undefined ? editedQtyMap[editKey] : it.plannedQty;
            if (!curQty || curQty <= 0) return null;
            const scale = it.plannedQty > 0 ? curQty / it.plannedQty : 0;
            const curCbm = Math.round((it.plannedCbm || 0) * scale * 1000) / 1000;
            const curWt = Math.round((it.plannedWeightKg || 0) * scale * 100) / 100;
            const markVal = [it.mainMarka, it.subMarka].filter(Boolean).join(' / ');
            return {
              stockstatus: '库存中',
              warehouse: it.warehouse || '',
              date: it.date || '',
              'Warehouse entry': it.warehouse || '',
              Receipt: it.receipt || '',
              quantity: curQty,
              weight: curWt,
              'volumem³': curCbm,
              commodity: it.chinese || it.english || it.commodity || '',
              packaging: it.packaging || 'Carton',
              mark: markVal,
              plate: '',
              phone: '',
              delivery: it.party && it.party !== 'General Party' ? it.party : '',
              type: it.cargoType || 'normal',
              'Container No. ': targetContainerAlias,
              'Container No. (Actual)': '',
            };
          })
          .filter(Boolean);

        const ws = XLSX.utils.json_to_sheet(
          uploadRows.length > 0 ? uploadRows : [{}],
          { header: uploadHeaders }
        );
        ws['!cols'] = [
          { wch: 14 }, { wch: 14 }, { wch: 14 }, { wch: 16 }, { wch: 16 },
          { wch: 12 }, { wch: 12 }, { wch: 12 }, { wch: 24 }, { wch: 14 },
          { wch: 14 }, { wch: 12 }, { wch: 14 }, { wch: 18 }, { wch: 12 },
          { wch: 18 }, { wch: 24 },
        ];
        const wb = XLSX.utils.book_new();
        XLSX.utils.book_append_sheet(wb, ws, 'Loading_Plan_Upload');
        const safeAlias = targetContainerAlias.replace(/[^a-zA-Z0-9_-]/g, '_');
        XLSX.writeFile(wb, `Loading_Plan_${safeAlias}_${new Date().toISOString().slice(0, 10)}.xlsx`);
        return;
      }

      const rows = items.map((it: any, i: number) => {
        const editKey = `${pred._id}_${it.receiptId}`;
        const curQty = editedQtyMap[editKey] !== undefined ? editedQtyMap[editKey] : it.plannedQty;
        const scale = it.plannedQty > 0 ? curQty / it.plannedQty : 0;
        const curCbm = Math.round((it.plannedCbm || 0) * scale * 1000) / 1000;
        const curWt = Math.round((it.plannedWeightKg || 0) * scale * 100) / 100;
        return {
          'S.No': i + 1,
          'Plan Alias': targetContainerAlias,
          'Warehouse Group': pred.warehouseGroup,
          'Warehouse': it.warehouse,
          'Receipt No': it.receipt,
          'Receipt Date': it.date,
          'FIFO Age (Days)': it.fifoAgeDays,
          'FIFO Rank': it.fifoRank,
          'Party': it.party,
          'Main Marka': it.mainMarka,
          'Sub Marka': it.subMarka,
          'Item Name (EN)': it.english,
          'Item Name (CN)': it.chinese,
          'Item Use': it.itemUse,
          'HSN Code': it.hsnCode,
          'Packaging': it.packaging,
          'Type': it.cargoType,
          'Risk Level': it.riskLevel,
          'Risk Score': it.riskScore,
          'Available CTN': it.availableQty,
          'Planned Load CTN': curQty,
          'Partial Split': curQty < it.availableQty ? 'YES' : 'NO',
          'Planned CBM': curCbm,
          'Planned Weight (KG)': curWt,
          'Density (KG/CBM)': it.densityKgPerCbm,
          'India Customs Rule': it.indiaCustomsRule,
          'China Export Rule': it.chinaCustomsRule,
          'Notes / Remarks': [it.notes, it.remarks].filter(Boolean).join(' | '),
          'ML Reason': it.selectionReason,
        };
      });

      const exportRows =
        rows.length > 0
          ? rows
          : [{ Notice: `No cargo items in predicted plan ${targetContainerAlias}` }];

      const ws = XLSX.utils.json_to_sheet(exportRows);
      const wb = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(wb, ws, 'Predicted_Loading_Plan');
      const safeAlias = targetContainerAlias.replace(/[^a-zA-Z0-9_-]/g, '_');
      XLSX.writeFile(wb, `${safeAlias}_ML_Report_${new Date().toISOString().slice(0, 10)}.xlsx`);
    } catch (err: any) {
      setBannerMsg({ type: 'error', text: err?.message || 'Failed to download predicted Excel sheet' });
    }
  };

  const computePlanRiskMetrics = (pred: any, editsMap: Record<string, number> = {}) => {
    let cbm = 0, wt = 0, ctn = 0, safeCbm = 0, modCbm = 0, riskyTierCbm = 0, vrCbm = 0;
    let safeCnt = 0, modCnt = 0, riskyTierCnt = 0, vrCnt = 0, bisCnt = 0;
    const itemsList = pred?.items || [];
    for (const it of itemsList) {
      const k = `${pred._id}_${it.receiptId}`;
      const q = editsMap[k] !== undefined ? editsMap[k] : Number(it.plannedQty || 0);
      if (q <= 0) continue;
      const scale = Number(it.plannedQty || 0) > 0 ? q / Number(it.plannedQty || 1) : 1;
      const iCbm = Number(it.plannedCbm || 0) * scale;
      const iWt = Number(it.plannedWeightKg || 0) * scale;
      cbm += iCbm;
      wt += iWt;
      ctn += q;
      const rl = String(it.riskLevel || 'LOW').toUpperCase();
      const rs = Number(it.riskScore || 0);
      const ct = String(it.cargoType || 'normal').toLowerCase();
      if (rl === 'CRITICAL' || ct === 'battery' || rs >= 80) {
        vrCbm += iCbm;
        vrCnt++;
      } else if (rl === 'HIGH' || ct === 'custom' || ct === 'copy' || rs >= 60) {
        riskyTierCbm += iCbm;
        riskyTierCnt++;
      } else if (rl === 'MEDIUM' || rs >= 35) {
        modCbm += iCbm;
        modCnt++;
      } else {
        safeCbm += iCbm;
        safeCnt++;
      }
      const txtU = `${it.commodity || ''} ${it.english || ''} ${it.itemCategory || ''} ${it.indiaCustomsRule || ''}`.toUpperCase();
      if (/BIS|QCO|CRS|IS-|IS\/IEC|TOY|FOOTWEAR|LED|SMPS|BATTERY|LITHIUM|STEEL|FMCS|WPC|CDSCO/.test(txtU)) {
        bisCnt++;
      }
    }
    const pct = (part: number) => (cbm > 0 ? Math.round((part / cbm) * 1000) / 10 : 0);
    const totalRiskyCombinedCbm = riskyTierCbm + vrCbm;
    const pt = pred?.predictedTotals || {};
    const requiredSafePct =
      pt.requiredSafeCbmPct ??
      pred?.warehouseRiskAssessment?.requiredSafeCbmPct ??
      Math.max(55, Math.min(95, Math.round((100 - (pred?.targetSpecs?.maxRiskyCbmRatio ?? 0.30) * 100) * 10) / 10));
    const safePct = editsMap && Object.keys(editsMap).length > 0 ? pct(safeCbm) : (pt.safeCbmPct ?? pct(safeCbm));
    return {
      cbm: Math.round(cbm * 100) / 100,
      payloadKg: Math.round(wt * 10) / 10,
      ctn,
      entries: safeCnt + modCnt + riskyTierCnt + vrCnt,
      safeCnt,
      safeCbmPct: safePct,
      modCnt,
      modCbmPct: pt.moderateCbmPct ?? pct(modCbm),
      riskyTierCnt,
      riskyTierCbmPct: pt.riskyTierCbmPct ?? pct(riskyTierCbm),
      vrCnt,
      vrCbmPct: pt.veryRiskyCbmPct ?? pct(vrCbm),
      riskyCombinedPct: pct(totalRiskyCombinedCbm),
      requiredSafePct,
      bisCnt: pred?.bisRequirementsSummary?.bisItemCount ?? bisCnt,
    };
  };

  // Live recalculated totals when user edits quantities inline
  const liveEditedTotals = useMemo(() => {
    if (!activePrediction) return null;
    const rm = computePlanRiskMetrics(activePrediction, editedQtyMap);
    const tare = activePrediction.targetSpecs?.tareWeightKg ?? tareWeightKg;
    const tCbm = activePrediction.targetSpecs?.targetCbm ?? 68.0;
    const hPayload = activePrediction.targetSpecs?.hardMaxPayloadKg ?? 28750;
    return {
      ...rm,
      grossKg: Math.round((tare + rm.payloadKg) * 10) / 10,
      riskyCbmPct: rm.riskyCombinedPct,
      cbmPct: Math.round((rm.cbm / Math.max(1, tCbm)) * 1000) / 10,
      payloadPct: Math.round((rm.payloadKg / Math.max(1, hPayload)) * 1000) / 10,
    };
  }, [activePrediction, editedQtyMap, tareWeightKg]);

  // Searchable Customer / Party inventory aggregated from unloaded warehouse stock (for Compulsory Customer Loading)
  const availablePartiesForSelection = useMemo(() => {
    const rows: any[] = stockSummary?.balanceStockRows || [];
    const selWhSet = new Set(selectedWarehouses.map((w) => w.toUpperCase()));
    const map = new Map<
      string,
      { party: string; itemsCount: number; totalCbm: number; totalWeightKg: number; totalCartons: number; earliestDate: string; warehouses: Set<string> }
    >();
    for (const r of rows) {
      const whUpper = String(r.warehouse || '').toUpperCase().trim();
      if (selWhSet.size > 0 && whUpper && !selWhSet.has(whUpper)) continue;
      const party = String(r.party || '').trim();
      if (!party) continue;
      const key = party.toUpperCase();
      if (!map.has(key)) {
        map.set(key, {
          party,
          itemsCount: 0,
          totalCbm: 0,
          totalWeightKg: 0,
          totalCartons: 0,
          earliestDate: String(r.date || ''),
          warehouses: new Set<string>(),
        });
      }
      const g = map.get(key)!;
      g.itemsCount += 1;
      g.totalCbm += Number(r.availableCbm || 0);
      g.totalWeightKg += Number(r.availableWeightKg || 0);
      g.totalCartons += Number(r.availableQty || 0);
      if (whUpper) g.warehouses.add(whUpper);
      if (r.date && (!g.earliestDate || r.date < g.earliestDate)) g.earliestDate = r.date;
    }
    const q = partySearch.trim().toUpperCase();
    return Array.from(map.values())
      .map((g) => ({
        ...g,
        totalCbm: Math.round(g.totalCbm * 100) / 100,
        totalWeightKg: Math.round(g.totalWeightKg),
        warehouses: Array.from(g.warehouses),
      }))
      .filter((g) => !q || g.party.toUpperCase().includes(q))
      .sort((a, b) => b.totalCbm - a.totalCbm);
  }, [stockSummary, selectedWarehouses, partySearch]);

  // Searchable Individual Warehouse Receipts (local stockSummary + live MongoDB lookup so ANY receipt can be locked compulsorily)
  const allSearchableReceipts = useMemo(() => {
    const base: any[] = stockSummary?.balanceStockRows || [];
    const seen = new Set<string>(base.map((r) => String(r.receipt || '').trim().toUpperCase()));
    const merged = [...base];
    for (const d of dbSearchedReceipts) {
      const rc = String(d.receipt || '').trim().toUpperCase();
      if (rc && !seen.has(rc)) {
        seen.add(rc);
        merged.push(d);
      }
    }
    return merged;
  }, [stockSummary, dbSearchedReceipts]);

  const availableReceiptsForSelection = useMemo(() => {
    const selWhSet = new Set(selectedWarehouses.map((w) => w.toUpperCase()));
    const q = receiptSearch.trim().toUpperCase();
    return allSearchableReceipts
      .filter((r) => {
        const whUpper = String(r.warehouse || '').toUpperCase().trim();
        if (!q && selWhSet.size > 0 && whUpper && !selWhSet.has(whUpper)) return false;
        if (!q) return true;
        return (
          String(r.receipt || '').toUpperCase().includes(q) ||
          String(r.party || '').toUpperCase().includes(q) ||
          String(r.english || '').toUpperCase().includes(q) ||
          String(r.mainMarka || '').toUpperCase().includes(q)
        );
      })
      .slice(0, 60);
  }, [allSearchableReceipts, selectedWarehouses, receiptSearch]);

  // Pack all remaining unallocated balance stock (warehouse-wise) into EP1, EP2, EP3... containers (excluding BLOCKED goods)
  const computeOverflowContainersWarehouseWise = (
    plansToExclude: any[],
    editsMap: Record<string, number>,
    warehousesScope: string[],
    capCbm = 67.7,
    capKg = 28750,
    riskCapRatio = 0.35
  ) => {
    const balanceRows: any[] = Array.isArray(stockSummary?.balanceStockRows) ? stockSummary.balanceStockRows : [];
    const scopeSet = new Set(
      (warehousesScope.length > 0
        ? warehousesScope
        : plansToExclude.flatMap((p) => (p.warehouses || []) as string[])
      ).map((w) => String(w).trim().toUpperCase())
    );
    const allocatedByIdOrRw = new Map<string, number>();
    for (const pred of plansToExclude) {
      for (const it of pred.items || []) {
        const k = `${pred._id}_${it.receiptId}`;
        const q = editsMap[k] !== undefined ? editsMap[k] : Number(it.plannedQty || 0);
        if (!q || q <= 0) continue;
        if (it.receiptId) {
          const idKey = `id:${String(it.receiptId)}`;
          allocatedByIdOrRw.set(idKey, (allocatedByIdOrRw.get(idKey) || 0) + q);
        }
        const rwKey = `rw:${String(it.receipt || '').trim().toUpperCase()}__${String(it.warehouse || '').trim().toUpperCase()}`;
        allocatedByIdOrRw.set(rwKey, (allocatedByIdOrRw.get(rwKey) || 0) + q);
      }
    }

    const leftovers: any[] = [];
    for (const b of balanceRows) {
      if (isBlockedBalanceItem(b)) continue;
      const whU = String(b.warehouse || '').trim().toUpperCase();
      if (scopeSet.size > 0 && whU && !scopeSet.has(whU)) continue;
      const totQ = Number(b.availableQty || 0);
      if (totQ <= 0) continue;
      const packedQ =
        allocatedByIdOrRw.get(`id:${String(b.receiptId)}`) ??
        allocatedByIdOrRw.get(`rw:${String(b.receipt || '').trim().toUpperCase()}__${whU}`) ??
        0;
      const remQ = Math.max(0, totQ - packedQ);
      if (remQ <= 0) continue;
      const scale = remQ / totQ;
      const cluster = whU === 'RS-21' ? 'GUANGZHOU (RS-21)' : `YIWU (${whU || 'AS-14/YW-55'})`;
      leftovers.push({
        ...b,
        cluster,
        remQty: remQ,
        remCbm: Math.round(Number(b.availableCbm || 0) * scale * 1000) / 1000,
        remWt: Math.round(Number(b.availableWeightKg || 0) * scale * 100) / 100,
        sortMs: b.effectiveSortDateMs || parseSortableDateMs(b.date),
      });
    }

    // Group strictly by warehouse cluster so Yiwu and Guangzhou never mix in OP containers
    const byCluster = new Map<string, any[]>();
    for (const row of leftovers) {
      if (!byCluster.has(row.cluster)) byCluster.set(row.cluster, []);
      byCluster.get(row.cluster)!.push(row);
    }

    const opContainers: Array<{
      tag: string;
      cluster: string;
      warehouses: string[];
      totalCbm: number;
      totalWt: number;
      totalCtn: number;
      safeCbm: number;
      riskyCbm: number;
      bisCnt: number;
      items: any[];
    }> = [];

    let opIdx = 1;
    for (const [cluster, clusterRows] of Array.from(byCluster.entries()).sort((a, b) => a[0].localeCompare(b[0]))) {
      const sorted = clusterRows.slice().sort((a, b) => {
        const rA = Number(a.riskScore ?? 15) >= 60 ? 1 : 0;
        const rB = Number(b.riskScore ?? 15) >= 60 ? 1 : 0;
        if (rA !== rB) return rA - rB; // Safe/Medium FIFO first, spread risky cleanly
        if (a.sortMs !== b.sortMs) return a.sortMs - b.sortMs;
        return String(a.receipt || '').localeCompare(String(b.receipt || ''));
      });

      const pool = sorted.slice();
      while (pool.length > 0) {
        const cont = {
          tag: `EP${opIdx++}`,
          cluster,
          warehouses: Array.from(new Set(pool.map((x) => String(x.warehouse || '').toUpperCase()).filter(Boolean))),
          totalCbm: 0,
          totalWt: 0,
          totalCtn: 0,
          safeCbm: 0,
          riskyCbm: 0,
          bisCnt: 0,
          items: [] as any[],
        };
        const deferred: any[] = [];
        for (const row of pool) {
          const isRisky = Number(row.riskScore ?? 15) >= 60 || /copy|custom|battery/i.test(String(row.cargoType || ''));
          const nextCbm = cont.totalCbm + row.remCbm;
          const nextWt = cont.totalWt + row.remWt;
          const nextRisky = cont.riskyCbm + (isRisky ? row.remCbm : 0);
          const fits = nextCbm <= capCbm + 0.5 && nextWt <= capKg + 50;
          const riskyOk = !isRisky || cont.items.length === 0 || nextRisky <= capCbm * riskCapRatio + 2;
          if ((fits && riskyOk) || cont.items.length === 0) {
            cont.items.push(row);
            cont.totalCbm = Math.round(nextCbm * 1000) / 1000;
            cont.totalWt = Math.round(nextWt * 100) / 100;
            cont.totalCtn += row.remQty;
            if (isRisky) cont.riskyCbm += row.remCbm;
            else cont.safeCbm += row.remCbm;
            if (/BIS|QCO|LED|TOY|SPEAKER|CAMERA/i.test(`${row.english || ''} ${row.chinese || ''}`)) cont.bisCnt += 1;
          } else {
            deferred.push(row);
          }
        }
        cont.warehouses = Array.from(new Set(cont.items.map((x) => String(x.warehouse || '').toUpperCase()).filter(Boolean)));
        opContainers.push(cont);
        if (deferred.length === pool.length) break;
        pool.length = 0;
        pool.push(...deferred);
      }
    }
    return opContainers;
  };

  const overflowOpPlans = useMemo(() => {
    if (!activeBatchPlans.length || !stockSummary?.balanceStockRows?.length) return [];
    return computeOverflowContainersWarehouseWise(
      activeBatchPlans,
      editedQtyMap,
      selectedWarehouses,
      targetCbm || 67.7,
      hardMaxPayloadKg || 28750,
      Math.max(0.25, maxRiskyCbmRatio || 0.35)
    );
  }, [activeBatchPlans, editedQtyMap, selectedWarehouses, stockSummary, targetCbm, hardMaxPayloadKg, maxRiskyCbmRatio, blockedReceiptIds, blockedParties, blockedCommodities]);

  if (loading && !modelState) {
    return (
      <div className="bg-white rounded-2xl border border-slate-200 p-10 text-center">
        <RefreshCw className="w-7 h-7 animate-spin text-indigo-600 mx-auto mb-2" />
        <p className="text-xs font-bold text-slate-600">Loading ML Loading Plan Predictor & Warehouse Stock...</p>
      </div>
    );
  }

  const metrics = modelState?.metrics || {};
  const fbLogs = modelState?.feedbackCalibration?.recentMatchLogs || [];

  return (
    <div className="space-y-6">
      {/* Banner Notification */}
      {bannerMsg && (
        <div
          className={`p-3.5 rounded-2xl border flex items-center justify-between text-xs font-bold ${
            bannerMsg.type === 'success'
              ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
              : bannerMsg.type === 'error'
              ? 'bg-rose-50 border-rose-200 text-rose-900'
              : 'bg-blue-50 border-blue-200 text-blue-900'
          }`}
        >
          <span>{bannerMsg.text}</span>
          <button onClick={() => setBannerMsg(null)} className="ml-3 opacity-70 hover:opacity-100">
            ✕
          </button>
        </div>
      )}

      {/* 1. Compact Simplified Header & Optional Advanced Telemetry Drawer */}
      <div className="bg-gradient-to-br from-slate-900 via-indigo-950 to-slate-900 text-white rounded-2xl p-4 sm:p-5 shadow-lg border border-indigo-800/40 space-y-3">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
          <div className="flex items-center space-x-3">
            <div className="w-10 h-10 rounded-xl bg-indigo-500/20 border border-indigo-400/30 flex items-center justify-center shrink-0">
              <Bot className="w-5 h-5 text-indigo-300" />
            </div>
            <div>
              <div className="flex items-center space-x-2 flex-wrap">
                <h3 className="text-base font-black tracking-tight">
                  Make New Loading Plan (AI/ML Predictor)
                </h3>
                <span className="px-2 py-0.5 rounded-full text-[10px] font-mono font-bold bg-emerald-500/20 border border-emerald-400/30 text-emerald-300">
                  AUTO-LEARN ON
                </span>
                {metrics.avgMatchedAccuracyPct ? (
                  <span className="px-2 py-0.5 rounded-full text-[10px] font-mono font-bold bg-white/10 text-indigo-200">
                    Accuracy {metrics.avgMatchedAccuracyPct}%
                  </span>
                ) : null}
              </div>
              <p className="text-xs text-slate-300 mt-0.5">
                Pick warehouse(s), set container count &amp; FIFO/Risk priority, then click <strong>1 button</strong> to train, reflect all learning &amp; predict.
              </p>
            </div>
          </div>

          <div className="flex items-center flex-wrap gap-2">
            {onOpenAnalyticsTab && (
              <button
                type="button"
                onClick={() => onOpenAnalyticsTab()}
                className="flex items-center space-x-1.5 px-3 py-1.5 rounded-xl bg-emerald-500/20 hover:bg-emerald-500/30 border border-emerald-400/30 text-emerald-200 text-xs font-bold transition"
              >
                <BarChart3 className="w-3.5 h-3.5" />
                <span>Analytics &amp; Risk Charts Tab</span>
              </button>
            )}

            <button
              type="button"
              onClick={() => setShowAdvancedControls((v) => !v)}
              className="flex items-center space-x-1.5 px-3 py-1.5 rounded-xl bg-white/10 hover:bg-white/20 text-xs font-bold transition"
            >
              <Cpu className="w-3.5 h-3.5 text-indigo-300" />
              <span>{showAdvancedControls ? 'Hide Advanced ML' : 'Advanced ML & Telemetry'}</span>
            </button>

            <button
              type="button"
              disabled={loading}
              onClick={() => fetchStatus(true)}
              className="flex items-center space-x-1.5 px-3 py-1.5 rounded-xl bg-white/10 hover:bg-white/20 text-xs font-semibold transition"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
              <span>Refresh</span>
            </button>
          </div>
        </div>

        {/* Collapsible Advanced ML Telemetry & Standalone Actions */}
        {showAdvancedControls && (
          <div className="space-y-3 pt-3 border-t border-white/10">
            <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-300">
              <span>
                Trained on <strong className="text-white">{modelState?.historicalContainersAnalyzed || 0}</strong> plans &amp;{' '}
                <strong className="text-white">{modelState?.historicalShipmentsAnalyzed || 0}</strong> shipments • Model:{' '}
                <strong className="text-indigo-200">{modelState?.modelVersion || 'lp-ml-v2'}</strong>
              </span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={training}
                  onClick={() => handleTrainModel(false)}
                  className="flex items-center space-x-1 px-2.5 py-1 rounded-lg bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 text-[11px] font-bold transition"
                >
                  <Cpu className={`w-3 h-3 ${training ? 'animate-spin' : ''}`} />
                  <span>{training ? 'Training...' : 'Standalone Retrain'}</span>
                </button>
                <button
                  type="button"
                  disabled={matching}
                  onClick={() => handleMatchFeedback()}
                  className="flex items-center space-x-1 px-2.5 py-1 rounded-lg bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-[11px] font-bold transition"
                >
                  <GitCompare className={`w-3 h-3 ${matching ? 'animate-spin' : ''}`} />
                  <span>{matching ? 'Matching...' : 'Match Actual DB Plans'}</span>
                </button>
              </div>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
              <div className="bg-white/5 rounded-xl p-2.5 border border-white/10">
                <div className="text-[10px] uppercase tracking-wider text-slate-400 font-bold">Ensemble ROC-AUC</div>
                <div className="text-lg font-black text-indigo-300 font-mono">
                  {metrics.selectionRocAuc ? (metrics.selectionRocAuc * 100).toFixed(1) + '%' : '—'}
                </div>
                <div className="text-[10px] text-slate-400">
                  MAE: {metrics.splitRatioMae !== undefined ? (metrics.splitRatioMae * 100).toFixed(1) + '%' : '—'}
                </div>
              </div>
              <div className="bg-white/5 rounded-xl p-2.5 border border-white/10">
                <div className="text-[10px] uppercase tracking-wider text-slate-400 font-bold">NLP + TF.js API</div>
                <div className="text-lg font-black text-cyan-300 font-mono">
                  {metrics.nlpAccuracy ? (metrics.nlpAccuracy * 100).toFixed(1) + '%' : '—'}
                </div>
                <div className="text-[10px] text-emerald-300 font-semibold">
                  {modelState?.tfModelWeights ? 'TF.js CPU Active' : 'TF.js Ready'}
                </div>
              </div>
              <div className="bg-white/5 rounded-xl p-2.5 border border-white/10">
                <div className="text-[10px] uppercase tracking-wider text-slate-400 font-bold">
                  {metrics.clusteringAlgorithm || 'DBSCAN'} + GNN
                </div>
                <div className="text-lg font-black text-violet-300 font-mono">
                  {metrics.clusteringSilhouette !== undefined ? `${(metrics.clusteringSilhouette * 100).toFixed(1)}%` : '—'} sil
                </div>
                <div className="text-[10px] text-slate-400">
                  {metrics.dbscanOutlierPct !== undefined ? `${metrics.dbscanOutlierPct}% out • ` : ''}
                  {metrics.gnnNodesCount || 0} GNN nodes
                </div>
              </div>
              <div className="bg-white/5 rounded-xl p-2.5 border border-white/10">
                <div className="text-[10px] uppercase tracking-wider text-slate-400 font-bold">RL Policy Reward</div>
                <div className="text-lg font-black text-amber-300 font-mono">
                  {metrics.rlAvgEpisodeReward !== undefined ? metrics.rlAvgEpisodeReward.toFixed(2) : '—'}
                </div>
                <div className="text-[10px] text-slate-400">
                  {metrics.rlStatesLearned || 0} Q-states • {metrics.anomalyFlaggedInStock ?? 0} anom
                </div>
              </div>
              <div className="bg-white/5 rounded-xl p-2.5 border border-white/10">
                <div className="text-[10px] uppercase tracking-wider text-slate-400 font-bold">Hist. 40ft Avg</div>
                <div className="text-lg font-black text-emerald-300 font-mono">
                  {metrics.containerCbmAvg || 67.7} CBM
                </div>
                <div className="text-[10px] text-slate-400">
                  {metrics.containerPayloadKgAvg ? `${Math.round(metrics.containerPayloadKgAvg).toLocaleString()} kg` : '—'}
                </div>
              </div>
              <div className="bg-white/5 rounded-xl p-2.5 border border-white/10">
                <div className="text-[10px] uppercase tracking-wider text-slate-400 font-bold flex items-center justify-between">
                  <span>Feedback &amp; Drift</span>
                  <span
                    className={`px-1.5 py-0.5 rounded text-[9px] font-bold ${
                      modelState?.driftStatus?.status === 'DRIFT_ALERT'
                        ? 'bg-rose-500/25 text-rose-300'
                        : modelState?.driftStatus?.status === 'MODERATE_DRIFT'
                        ? 'bg-amber-500/25 text-amber-300'
                        : 'bg-emerald-500/20 text-emerald-300'
                    }`}
                  >
                    {modelState?.driftStatus?.overallDriftPct !== undefined
                      ? `DRIFT ${modelState.driftStatus.overallDriftPct}%`
                      : 'AUTO ON'}
                  </span>
                </div>
                <div className="text-lg font-black text-pink-300 font-mono">
                  {modelState?.confirmedFeedbackCount || 0}{' '}
                  {metrics.avgMatchedAccuracyPct ? (
                    <span className="text-xs font-bold text-emerald-300">({metrics.avgMatchedAccuracyPct}%)</span>
                  ) : null}
                </div>
                <div
                  className="text-[10px] text-slate-400 truncate"
                  title={modelState?.driftStatus?.lastTriggerReason || 'Automatically monitors feature drift & learns from confirmed plans'}
                >
                  {modelState?.driftStatus?.autoRetrainTriggered
                    ? 'Auto-Retrained on Drift'
                    : modelState?.lastAutoLearnedAt
                    ? `Synced ${new Date(modelState.lastAutoLearnedAt).toLocaleDateString()}`
                    : modelState?.driftStatus?.lastTriggerReason || 'Learns on Same / Partial / Diff'}
                </div>
              </div>
            </div>
          </div>
        )}
      </div>

      {/* 2. Warehouse Group Balance Summary (AS-14+YW-55 vs RS-21) */}
      {stockSummary?.groups?.length > 0 && (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {stockSummary.groups.map((g: any) => (
            <div key={g.warehouseGroup} className="bg-white rounded-2xl border border-slate-200 p-4 shadow-sm space-y-3">
              <div className="flex items-center justify-between">
                <div className="flex items-center space-x-2.5">
                  <div
                    className={`w-9 h-9 rounded-xl flex items-center justify-center ${
                      g.warehouseGroup === 'YIWU_GROUP'
                        ? 'bg-amber-100 text-amber-700'
                        : 'bg-blue-100 text-blue-700'
                    }`}
                  >
                    <Warehouse className="w-5 h-5" />
                  </div>
                  <div>
                    <h4 className="text-sm font-black text-slate-900">{g.label}</h4>
                    <div className="text-[11px] text-slate-500">
                      Warehouses: <strong className="text-slate-700">{g.warehouses.join(' + ')}</strong> •{' '}
                      {g.warehouseGroup === 'YIWU_GROUP'
                        ? 'Combined Yiwu Container Allowed'
                        : 'Separate Guangzhou Container Only'}
                    </div>
                  </div>
                </div>
                <span className="px-2.5 py-1 rounded-full text-[11px] font-black bg-slate-100 text-slate-800">
                  ~{g.estimatedContainersNeeded} x 40ft Needed
                </span>
              </div>

              <div className="grid grid-cols-4 gap-2 text-center bg-slate-50 rounded-xl p-2.5 border border-slate-100">
                <div>
                  <div className="text-[10px] font-bold text-slate-400 uppercase">Unloaded Lots</div>
                  <div className="text-sm font-black text-slate-900">{g.receiptCount}</div>
                </div>
                <div>
                  <div className="text-[10px] font-bold text-slate-400 uppercase">Balance CTN</div>
                  <div className="text-sm font-black text-slate-900">{g.totalQty.toLocaleString()}</div>
                </div>
                <div>
                  <div className="text-[10px] font-bold text-slate-400 uppercase">Balance CBM</div>
                  <div className="text-sm font-black text-indigo-700">{g.totalCbm}</div>
                </div>
                <div>
                  <div className="text-[10px] font-bold text-slate-400 uppercase">Balance Weight</div>
                  <div className="text-sm font-black text-emerald-700">{Math.round(g.totalWeightKg).toLocaleString()} kg</div>
                </div>
              </div>

              <div className="flex items-center justify-between text-[11px] text-slate-500">
                <span>
                  Earliest FIFO Date: <strong className="text-slate-800 font-mono">{g.earliestDate}</strong> • Risky Lots:{' '}
                  <strong className="text-amber-700">{g.riskyCount} ({g.riskyCbm} CBM)</strong>
                </span>
                <button
                  type="button"
                  onClick={() =>
                    setShowUnloadedPreviewGroup(showUnloadedPreviewGroup === g.warehouseGroup ? null : g.warehouseGroup)
                  }
                  className="text-indigo-600 hover:text-indigo-800 font-bold underline"
                >
                  {showUnloadedPreviewGroup === g.warehouseGroup ? 'Hide Stock Queue' : 'Inspect FIFO Queue'}
                </button>
              </div>

              {showUnloadedPreviewGroup === g.warehouseGroup && (
                <div className="max-h-64 overflow-auto border border-slate-200 rounded-xl">
                  <table className="w-full text-[11px] text-left">
                    <thead className="bg-slate-100 text-slate-600 font-bold sticky top-0">
                      <tr>
                        <th className="p-2">FIFO</th>
                        <th className="p-2">Date</th>
                        <th className="p-2">WH</th>
                        <th className="p-2">Receipt / Marka</th>
                        <th className="p-2">Item &amp; Use (HSN)</th>
                        <th className="p-2">Risk</th>
                        <th className="p-2 text-right">Bal CTN / CBM / KG</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {(g.topFifoItems || []).map((it: any) => (
                        <tr key={it.receiptId} className="hover:bg-slate-50">
                          <td className="p-2 font-mono font-bold text-slate-500">#{it.fifoRank}</td>
                          <td className="p-2 font-mono whitespace-nowrap">
                            {it.date}
                            {it.dateAnomaly && <span className="ml-1 text-rose-600" title="Anomaly date">⚠</span>}
                          </td>
                          <td className="p-2 font-bold">{it.warehouse}</td>
                          <td className="p-2">
                            <div className="font-mono font-bold text-slate-900">{it.receipt}</div>
                            <div className="text-[10px] text-slate-400">{it.mainMarka || '—'}</div>
                          </td>
                          <td className="p-2">
                            <div className="font-semibold text-slate-800">{it.commodity}</div>
                            <div className="text-[10px] text-slate-400">
                              {it.itemUse} • HSN {it.hsnCode}
                            </div>
                          </td>
                          <td className="p-2">
                            <span
                              className={`px-1.5 py-0.5 rounded text-[10px] font-bold ${
                                it.riskLevel === 'CRITICAL'
                                  ? 'bg-rose-100 text-rose-800'
                                  : it.riskLevel === 'HIGH'
                                  ? 'bg-amber-100 text-amber-800'
                                  : it.riskLevel === 'MEDIUM'
                                  ? 'bg-yellow-100 text-yellow-800'
                                  : 'bg-emerald-100 text-emerald-800'
                              }`}
                            >
                              {it.cargoType.toUpperCase()} ({it.riskScore})
                            </span>
                          </td>
                          <td className="p-2 text-right font-mono whitespace-nowrap">
                            {it.availableQty} CTN | {it.availableCbm} m³ | {Math.round(it.availableWeightKg)} kg
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          ))}
        </div>
      )}

      {/* 3. Simplified One-Click Make New Loading Plan Workflow */}
      <div className="bg-white rounded-2xl border border-slate-200 p-5 shadow-sm space-y-4">
        {/* Nightly Auto-Optimization vs Morning User Re-Optimization Banner */}
        <div className="rounded-xl bg-gradient-to-r from-slate-900 via-indigo-950 to-slate-900 text-white px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2 text-[11px]">
          <div className="flex flex-wrap items-center gap-2">
            <span className="px-2 py-0.5 rounded bg-indigo-500/30 border border-indigo-400/40 font-mono font-black text-indigo-200">
              🌙 Nightly Full-WH Optimizer
            </span>
            <span className="text-slate-300">
              {modelState?.driftStatus?.lastNightlyOptimizedAt
                ? `Last night full warehouse auto-optimized: ${new Date(modelState.driftStatus.lastNightlyOptimizedAt).toLocaleString()} (${modelState.driftStatus.lastNightlyPlanCount || 0} slots)`
                : 'Runs automatically every night across all warehouse stock; re-optimizes fresh on your morning inputs.'}
            </span>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={runningNightlyOpt || predicting}
              onClick={handleRunNightlyFullWhOpt}
              className="px-2.5 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-600 text-[10px] font-bold text-slate-200 disabled:opacity-50 transition"
              title="Run full-warehouse baseline optimization across all warehouses now"
            >
              {runningNightlyOpt ? 'Running Nightly Opt...' : '🌙 Refresh Night Baseline'}
            </button>
          </div>
        </div>

        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
          <div>
            <h4 className="text-sm font-black text-slate-900 flex items-center space-x-2">
              <Sparkles className="w-4 h-4 text-indigo-600" />
              <span>☀️ Morning Loading Plan Optimizer (P1, P2... + Remaining Stock EP1, EP2, EP3...)</span>
            </h4>
            <p className="text-[11px] text-slate-500">
              1. Pick Warehouse &amp; Container Count (e.g. 2 → P1, P2) • 2. Set Special Rules (Fully/Partly, Container, Party, Block) • 3. Click Optimize &amp; Download All WH Data (.xlsx)
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {activeBatchPlans.length > 0 && (
              <button
                type="button"
                onClick={handleDownloadCombinedBalancePlanExcel}
                className="flex items-center space-x-1.5 px-3.5 py-2.5 rounded-xl bg-sky-600 hover:bg-sky-700 text-white text-xs font-black shadow transition"
              >
                <Download className="w-4 h-4" />
                <span>Download All WH (P1..Pn + EP1..EP{overflowOpPlans.length})</span>
              </button>
            )}
            <button
              type="button"
              disabled={predicting}
              onClick={handlePredict}
              className="flex items-center justify-center space-x-2 px-5 py-3 rounded-xl bg-gradient-to-r from-indigo-600 via-violet-600 to-emerald-600 hover:from-indigo-700 hover:to-emerald-700 disabled:opacity-50 text-white text-xs sm:text-sm font-black shadow-lg transition active:scale-95"
            >
              {predicting ? (
                <>
                  <RefreshCw className="w-4 h-4 animate-spin" />
                  <span>Re-Optimizing Morning Plan...</span>
                </>
              ) : (
                <>
                  <Bot className="w-4 h-4" />
                  <span>☀️ Re-Optimize &amp; Predict Plan</span>
                </>
              )}
            </button>
          </div>
        </div>

        {/* Warehouse Selector + Container Count */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-3 bg-slate-50 rounded-xl p-3.5 border border-slate-200">
          {/* Warehouse Buttons (col-span-6) */}
          <div className="lg:col-span-7 space-y-1.5">
            <div className="text-[10px] font-black uppercase tracking-wider text-slate-500">
              1. Select Warehouse Name(s)
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {['AS-14', 'YW-55', 'RS-21'].map((wh) => {
                const active = selectedWarehouses.includes(wh);
                const isGz = wh === 'RS-21';
                return (
                  <button
                    key={wh}
                    type="button"
                    onClick={() => toggleWarehouse(wh)}
                    className={`px-3 py-1.5 rounded-lg border text-xs font-black transition flex items-center space-x-1.5 ${
                      active
                        ? isGz
                          ? 'bg-blue-600 text-white border-blue-600 shadow-sm'
                          : 'bg-amber-600 text-white border-amber-600 shadow-sm'
                        : 'bg-white text-slate-600 border-slate-300 hover:bg-slate-100'
                    }`}
                  >
                    <span>{wh}</span>
                    <span className="text-[10px] font-semibold opacity-80">
                      ({isGz ? 'GZ' : 'YW'})
                    </span>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Number of Containers (col-span-5) */}
          <div className="lg:col-span-5 grid grid-cols-2 gap-3">
            <div>
              <label className="block text-[10px] font-black uppercase text-amber-700 mb-1">
                Yiwu Containers
              </label>
              <input
                type="number"
                min={1}
                max={10}
                disabled={!selectedWarehouses.some((w) => w === 'AS-14' || w === 'YW-55')}
                value={yiwuContainersCount}
                onChange={(e) => setYiwuContainersCount(Math.max(1, Math.min(10, parseInt(e.target.value, 10) || 1)))}
                className="w-full px-2.5 py-1.5 rounded-lg border border-amber-200 bg-white text-xs font-mono font-black text-slate-900 disabled:opacity-40"
              />
            </div>
            <div>
              <label className="block text-[10px] font-black uppercase text-blue-700 mb-1">
                Guangzhou Containers
              </label>
              <input
                type="number"
                min={1}
                max={10}
                disabled={!selectedWarehouses.includes('RS-21')}
                value={gzContainersCount}
                onChange={(e) => setGzContainersCount(Math.max(1, Math.min(10, parseInt(e.target.value, 10) || 1)))}
                className="w-full px-2.5 py-1.5 rounded-lg border border-blue-200 bg-white text-xs font-mono font-black text-slate-900 disabled:opacity-40"
              />
            </div>
          </div>
        </div>

        {/* 1B. Special Loading Plan Rules: Compulsory (Fully/Partly + Container), Party Rules & Block Goods */}
        <div className="bg-slate-950 text-white rounded-xl p-3.5 border border-slate-800 space-y-2.5">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
            <div className="flex items-center space-x-2 flex-wrap">
              <Lock className="w-4 h-4 text-amber-400" />
              <span className="text-[11px] font-black uppercase tracking-wider text-white">
                1B. Special Loading Plan &amp; Block Goods Rules
              </span>
              <span className="px-2 py-0.5 rounded bg-amber-500/20 border border-amber-400/40 text-amber-300 text-[9px] font-mono font-black">
                {mandatoryReceiptIds.length} Receipts &bull; {mandatoryParties.length} Parties &bull; {blockedReceiptIds.length + blockedParties.length + blockedCommodities.length} Blocked
              </span>
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              {(
                [
                  ['receipts', 'Compulsory Receipts (Full / Partly)'],
                  ['customers', 'Party / Marka Rules'],
                  ['blocked', '🚫 Block Goods'],
                ] as const
              ).map(([tab, lbl]) => (
                <button
                  key={tab}
                  type="button"
                  onClick={() => setCompulsoryTab(tab)}
                  className={`px-2.5 py-1 rounded-lg text-[10px] font-black border transition ${
                    compulsoryTab === tab
                      ? tab === 'blocked'
                        ? 'bg-rose-600 text-white border-rose-400'
                        : 'bg-amber-500 text-slate-950 border-amber-400'
                      : 'bg-slate-900 text-slate-300 border-slate-700 hover:bg-slate-800'
                  }`}
                >
                  {lbl}
                </button>
              ))}
              {(mandatoryReceiptIds.length > 0 ||
                mandatoryParties.length > 0 ||
                blockedReceiptIds.length > 0 ||
                blockedParties.length > 0 ||
                blockedCommodities.length > 0) && (
                <button
                  type="button"
                  onClick={() => {
                    setMandatoryReceiptIds([]);
                    setMandatoryReceiptOverrides({});
                    setMandatoryParties([]);
                    setMandatoryPartyRules({});
                    setBlockedReceiptIds([]);
                    setBlockedParties([]);
                    setBlockedCommodities([]);
                  }}
                  className="text-[10px] font-bold text-rose-400 underline ml-1"
                >
                  Clear All
                </button>
              )}
            </div>
          </div>

          {/* Locked Badges + Per-Receipt Compulsory FULLY/PARTLY & Target Container (P1/P2/Auto) Editor */}
          {(mandatoryReceiptIds.length > 0 || mandatoryParties.length > 0) && (
            <div className="space-y-2">
              <div className="flex flex-wrap gap-1.5">
                {mandatoryReceiptIds.map((rid) => {
                  const ov = mandatoryReceiptOverrides[rid];
                  const modeLbl = ov?.mode === 'PARTLY' ? `PARTLY (${ov.plannedQty} CTN)` : 'FULLY';
                  const slotLbl = ov?.targetContainerSlot ? `→ P${ov.targetContainerSlot}` : '→ Auto';
                  return (
                    <span
                      key={rid}
                      className="inline-flex items-center space-x-1.5 px-2.5 py-1 rounded-lg bg-emerald-600 text-white text-[10px] font-mono font-black"
                    >
                      <Lock className="w-3 h-3" />
                      <span>#{rid}</span>
                      <span className="px-1 py-0.2 rounded bg-black/30 text-amber-200 text-[9px]">
                        {modeLbl} {slotLbl}
                      </span>
                      <button
                        type="button"
                        onClick={() => {
                          setMandatoryReceiptIds((prev) => prev.filter((x) => x !== rid));
                          setMandatoryReceiptOverrides((prev) => {
                            const next = { ...prev };
                            delete next[rid];
                            return next;
                          });
                        }}
                        className="ml-1 hover:text-emerald-200 font-bold"
                      >
                        ✕
                      </button>
                    </span>
                  );
                })}
                {mandatoryParties.map((mp) => {
                  const pr = mandatoryPartyRules[mp];
                  const modeLbl = pr?.mode === 'PARTLY' ? 'PARTLY' : 'FULL';
                  const slotLbl = pr?.targetContainerSlot ? `→ P${pr.targetContainerSlot}` : '→ Auto';
                  return (
                    <span
                      key={mp}
                      className="inline-flex items-center space-x-1.5 px-2.5 py-1 rounded-lg bg-amber-500 text-slate-950 text-[10px] font-black"
                    >
                      <Lock className="w-3 h-3" />
                      <span>PARTY: {mp} ({modeLbl} {slotLbl})</span>
                      <button
                        type="button"
                        onClick={() => {
                          setMandatoryParties((prev) => prev.filter((x) => x !== mp));
                          setMandatoryPartyRules((prev) => {
                            const next = { ...prev };
                            delete next[mp];
                            return next;
                          });
                        }}
                        className="ml-1 hover:text-slate-700 font-bold"
                      >
                        ✕
                      </button>
                    </span>
                  );
                })}
              </div>

              {mandatoryReceiptIds.length > 0 && (
                <div className="bg-slate-900/95 border border-emerald-700/50 rounded-xl p-2.5 space-y-1.5">
                  <div className="flex items-center justify-between text-[10px] flex-wrap gap-1">
                    <span className="font-black uppercase text-emerald-300 tracking-wide">
                      Special Loading Controls: Compulsory (FULLY vs PARTLY) &amp; Target Container (P1 / P2 / Auto)
                    </span>
                    <span className="text-slate-400 font-mono text-[9px]">
                      PARTLY keeps remaining CTNs in warehouse → flows into EP1, EP2, EP3...
                    </span>
                  </div>
                  <div className="space-y-1.5 max-h-56 overflow-y-auto pr-1">
                    {mandatoryReceiptIds.map((rid) => {
                      const rec = allSearchableReceipts.find(
                        (r: any) =>
                          String(r.receipt || '').trim() === rid || String(r.receiptId || '').trim() === rid
                      );
                      if (!rec) return null;
                      const maxQty = Math.max(1, Number(rec.availableQty || 1));
                      const maxCbm = Math.max(0.001, Number(rec.availableCbm || 0.1));
                      const maxWt = Math.max(1, Number(rec.availableWeightKg || 1));
                      const cbmPerCtn = maxCbm / maxQty;
                      const wtPerCtn = maxWt / maxQty;
                      const ov = mandatoryReceiptOverrides[rid];
                      const activeMode: 'FULLY' | 'PARTLY' = ov?.mode || (ov && ov.plannedQty < maxQty ? 'PARTLY' : 'FULLY');
                      const targetSlot = Number(ov?.targetContainerSlot || 0) || 0;
                      const curQty = ov ? ov.plannedQty : maxQty;
                      const curCbm = ov ? ov.plannedCbm : Math.round(maxCbm * 100) / 100;
                      const curWt = ov ? ov.plannedWeightKg : Math.round(maxWt);

                      const setRuleState = (nextQty: number, nextMode: 'FULLY' | 'PARTLY', nextSlot: number) => {
                        const safeQty = Math.max(1, Math.min(maxQty, Math.round(nextQty || 1)));
                        setMandatoryReceiptOverrides((prev) => ({
                          ...prev,
                          [rid]: {
                            plannedQty: nextMode === 'FULLY' ? maxQty : safeQty,
                            plannedCbm: nextMode === 'FULLY' ? Math.round(maxCbm * 1000) / 1000 : Math.round(safeQty * cbmPerCtn * 1000) / 1000,
                            plannedWeightKg: nextMode === 'FULLY' ? Math.round(maxWt * 10) / 10 : Math.round(safeQty * wtPerCtn * 10) / 10,
                            mode: nextMode,
                            targetContainerSlot: nextSlot,
                          },
                        }));
                      };

                      const totalSlotChoices = Math.max(2, yiwuContainersCount, gzContainersCount, containersPerGroup);

                      return (
                        <div
                          key={rid}
                          className="grid grid-cols-1 md:grid-cols-12 gap-2 items-center bg-slate-950/90 border border-slate-800 rounded-lg px-2.5 py-1.5 text-[10px]"
                        >
                          <div className="md:col-span-4 min-w-0">
                            <div className="font-mono font-black text-emerald-300 truncate">
                              #{rec.receipt} ({rec.warehouse}) &bull; {rec.party || 'General'}
                            </div>
                            <div className="text-[9px] text-slate-400 truncate">
                              {rec.english || rec.chinese || 'Cargo'} &bull; Stock: {maxQty} CTN / {maxCbm.toFixed(2)} m³ / {Math.round(maxWt)} kg
                            </div>
                          </div>

                          {/* Compulsory Mode: FULLY vs PARTLY */}
                          <div className="md:col-span-2 flex items-center gap-1">
                            <button
                              type="button"
                              onClick={() => setRuleState(maxQty, 'FULLY', targetSlot)}
                              className={`flex-1 py-1 rounded text-[9px] font-black border ${
                                activeMode === 'FULLY'
                                  ? 'bg-emerald-600 border-emerald-400 text-white'
                                  : 'bg-slate-900 border-slate-700 text-slate-400'
                              }`}
                            >
                              FULLY
                            </button>
                            <button
                              type="button"
                              onClick={() =>
                                setRuleState(
                                  curQty < maxQty ? curQty : Math.max(1, Math.floor(maxQty * 0.5)),
                                  'PARTLY',
                                  targetSlot
                                )
                              }
                              className={`flex-1 py-1 rounded text-[9px] font-black border ${
                                activeMode === 'PARTLY'
                                  ? 'bg-amber-500 border-amber-400 text-slate-950'
                                  : 'bg-slate-900 border-slate-700 text-slate-400'
                              }`}
                            >
                              PARTLY
                            </button>
                          </div>

                          {/* Target Container Slot (Auto / P1 / P2 ...) */}
                          <div className="md:col-span-2">
                            <select
                              value={targetSlot}
                              onChange={(e) => setRuleState(curQty, activeMode, Number(e.target.value) || 0)}
                              className="w-full px-1.5 py-1 rounded bg-slate-900 border border-indigo-500/50 text-indigo-200 font-mono font-bold text-[10px]"
                            >
                              <option value={0}>Slot: Auto</option>
                              {Array.from({ length: totalSlotChoices }, (_, idx) => idx + 1).map((s) => (
                                <option key={s} value={s}>
                                  Only P{s}
                                </option>
                              ))}
                            </select>
                          </div>

                          <div className="md:col-span-1 flex items-center space-x-1">
                            <span className="text-[9px] text-slate-400 font-bold">CTN</span>
                            <input
                              type="number"
                              min={1}
                              max={maxQty}
                              disabled={activeMode === 'FULLY'}
                              value={activeMode === 'FULLY' ? maxQty : curQty}
                              onChange={(e) => setRuleState(Number(e.target.value), 'PARTLY', targetSlot)}
                              className="w-full px-1 py-1 rounded bg-slate-900 border border-slate-700 text-white font-mono font-bold text-[10px] disabled:opacity-50"
                            />
                          </div>
                          <div className="md:col-span-1 flex items-center space-x-1">
                            <span className="text-[9px] text-cyan-300 font-bold">m³</span>
                            <input
                              type="number"
                              step="0.01"
                              min={0.01}
                              max={maxCbm}
                              disabled={activeMode === 'FULLY'}
                              value={activeMode === 'FULLY' ? Math.round(maxCbm * 100) / 100 : curCbm}
                              onChange={(e) => {
                                const cbmInput = Number(e.target.value);
                                if (cbmInput > 0) setRuleState(cbmInput / cbmPerCtn, 'PARTLY', targetSlot);
                              }}
                              className="w-full px-1 py-1 rounded bg-slate-900 border border-slate-700 text-cyan-200 font-mono font-bold text-[10px] disabled:opacity-50"
                            />
                          </div>
                          <div className="md:col-span-2 flex items-center space-x-1">
                            <span className="text-[9px] text-amber-300 font-bold">KG</span>
                            <input
                              type="number"
                              step="1"
                              min={1}
                              max={Math.round(maxWt)}
                              disabled={activeMode === 'FULLY'}
                              value={activeMode === 'FULLY' ? Math.round(maxWt) : Math.round(curWt)}
                              onChange={(e) => {
                                const wtInput = Number(e.target.value);
                                if (wtInput > 0) setRuleState(wtInput / wtPerCtn, 'PARTLY', targetSlot);
                              }}
                              className="w-full px-1.5 py-1 rounded bg-slate-900 border border-slate-700 text-amber-200 font-mono font-bold text-[10px] disabled:opacity-50"
                            />
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}

              {mandatoryParties.length > 0 && (
                <div className="bg-slate-900/95 border border-amber-600/40 rounded-xl p-2.5 space-y-1.5">
                  <div className="text-[10px] font-black uppercase text-amber-300">
                    Locked Party / Marka Container Assignment &amp; Mode
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2">
                    {mandatoryParties.map((mp) => {
                      const pr = mandatoryPartyRules[mp] || { mode: 'FULLY', targetContainerSlot: 0 };
                      const totalSlotChoices = Math.max(2, yiwuContainersCount, gzContainersCount, containersPerGroup);
                      return (
                        <div key={mp} className="flex items-center justify-between gap-1.5 bg-slate-950 border border-slate-800 rounded-lg px-2 py-1 text-[10px]">
                          <span className="font-mono font-black text-amber-200 truncate">{mp}</span>
                          <div className="flex items-center gap-1 shrink-0">
                            <button
                              type="button"
                              onClick={() =>
                                setMandatoryPartyRules((prev) => ({
                                  ...prev,
                                  [mp]: { ...pr, mode: pr.mode === 'PARTLY' ? 'FULLY' : 'PARTLY' },
                                }))
                              }
                              className={`px-1.5 py-0.5 rounded font-black text-[9px] ${
                                pr.mode === 'PARTLY' ? 'bg-amber-500 text-slate-950' : 'bg-emerald-600 text-white'
                              }`}
                            >
                              {pr.mode === 'PARTLY' ? 'PARTLY' : 'FULL'}
                            </button>
                            <select
                              value={pr.targetContainerSlot || 0}
                              onChange={(e) =>
                                setMandatoryPartyRules((prev) => ({
                                  ...prev,
                                  [mp]: { ...pr, targetContainerSlot: Number(e.target.value) || 0 },
                                }))
                              }
                              className="px-1 py-0.5 rounded bg-slate-900 border border-slate-700 text-indigo-200 font-mono text-[9px]"
                            >
                              <option value={0}>Auto</option>
                              {Array.from({ length: totalSlotChoices }, (_, idx) => idx + 1).map((s) => (
                                <option key={s} value={s}>P{s}</option>
                              ))}
                            </select>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>
          )}

          {compulsoryTab === 'receipts' ? (
            <div className="space-y-2">
              <div className="flex flex-wrap items-center gap-2">
                <input
                  type="text"
                  value={receiptSearch}
                  onChange={(e) => setReceiptSearch(e.target.value)}
                  placeholder="Enter ANY Receipt #, commodity, marka, or party (searches WH + live DB)..."
                  className="w-full sm:w-96 px-3 py-1.5 rounded-lg border border-slate-700 bg-slate-900 text-xs text-white placeholder:text-slate-400"
                />
                {searchingReceiptDb && (
                  <span className="text-[10px] font-mono text-cyan-300 animate-pulse">Searching MongoDB receipts...</span>
                )}
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-1.5 max-h-36 overflow-y-auto pt-1">
                {availableReceiptsForSelection.map((r: any) => {
                  const rCode = String(r.receipt || r.receiptId || '').trim();
                  const checked = mandatoryReceiptIds.includes(rCode) || mandatoryReceiptIds.includes(r.receiptId);
                  return (
                    <button
                      key={r.receiptId}
                      type="button"
                      onClick={() =>
                        setMandatoryReceiptIds((prev) =>
                          prev.includes(rCode) ? prev.filter((x) => x !== rCode) : [...prev, rCode]
                        )
                      }
                      className={`text-left px-2.5 py-1.5 rounded-lg border text-[10px] font-mono transition ${
                        checked
                          ? 'bg-emerald-600 border-emerald-400 text-white font-black'
                          : 'bg-slate-900 border-slate-800 text-slate-300 hover:bg-slate-800'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-1">
                        <span className="truncate font-black">{checked ? '✓ ' : '+ '}#{r.receipt} ({r.warehouse})</span>
                        <span className="shrink-0 opacity-85">{r.availableCbm}m³ / {Math.round(r.availableWeightKg)}kg</span>
                      </div>
                      <div className="truncate text-[9px] text-slate-400 font-sans">
                        {r.party || 'General'} &bull; {r.english || r.chinese || 'Cargo'} ({r.availableQty} CTN)
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>
          ) : compulsoryTab === 'customers' ? (
            <div className="space-y-2">
              <input
                type="text"
                value={partySearch}
                onChange={(e) => setPartySearch(e.target.value)}
                placeholder="Search customer / party name to lock compulsorily (Full Party / Container)..."
                className="w-full sm:w-80 px-3 py-1.5 rounded-lg border border-slate-700 bg-slate-900 text-xs text-white placeholder:text-slate-400"
              />
              <div className="flex flex-wrap gap-1.5 max-h-28 overflow-y-auto pt-1">
                {availablePartiesForSelection.slice(0, 28).map((p) => {
                  const locked = mandatoryParties.includes(p.party);
                  return (
                    <button
                      key={p.party}
                      type="button"
                      onClick={() =>
                        setMandatoryParties((prev) =>
                          prev.includes(p.party) ? prev.filter((x) => x !== p.party) : [...prev, p.party]
                        )
                      }
                      className={`px-2 py-1 rounded-lg border text-[10px] font-mono transition flex items-center space-x-1 ${
                        locked
                          ? 'bg-amber-500 text-slate-950 border-amber-400 font-black'
                          : 'bg-slate-900 text-slate-300 border-slate-800 hover:bg-slate-800'
                      }`}
                    >
                      <span>{locked ? '✓ ' : '+ '}{p.party}</span>
                      <span className="opacity-75">({p.totalCbm}m³ / {Math.round(p.totalWeightKg)}kg)</span>
                    </button>
                  );
                })}
              </div>
            </div>
          ) : (
            /* 3rd Tab: Block Goods from Loading Plan */
            <div className="space-y-2.5">
              <div className="flex flex-wrap items-center gap-2">
                <input
                  type="text"
                  value={blockedCommodityInput}
                  onChange={(e) => setBlockedCommodityInput(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && blockedCommodityInput.trim().length >= 2) {
                      e.preventDefault();
                      const kw = blockedCommodityInput.trim().toUpperCase();
                      setBlockedCommodities((prev) => (prev.includes(kw) ? prev : [...prev, kw]));
                      setBlockedCommodityInput('');
                    }
                  }}
                  placeholder="Block item / keyword (e.g. BATTERY, LIQUID, LED)... press Enter"
                  className="w-full sm:w-80 px-3 py-1.5 rounded-lg border border-rose-700/60 bg-slate-900 text-xs text-rose-100 placeholder:text-slate-400"
                />
                <button
                  type="button"
                  onClick={() => {
                    const kw = blockedCommodityInput.trim().toUpperCase();
                    if (kw.length >= 2) {
                      setBlockedCommodities((prev) => (prev.includes(kw) ? prev : [...prev, kw]));
                      setBlockedCommodityInput('');
                    }
                  }}
                  className="px-3 py-1.5 rounded-lg bg-rose-600 hover:bg-rose-700 text-white text-[10px] font-black"
                >
                  + Block Item Keyword
                </button>
                <input
                  type="text"
                  value={blockSearch}
                  onChange={(e) => setBlockSearch(e.target.value)}
                  placeholder="Filter receipts or parties to block..."
                  className="w-full sm:w-64 px-3 py-1.5 rounded-lg border border-slate-700 bg-slate-900 text-xs text-white placeholder:text-slate-400"
                />
              </div>

              {(blockedCommodities.length > 0 || blockedParties.length > 0 || blockedReceiptIds.length > 0) && (
                <div className="flex flex-wrap gap-1.5">
                  {blockedCommodities.map((kw) => (
                    <span key={kw} className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-rose-700 text-white text-[10px] font-mono font-bold">
                      🚫 ITEM: {kw}
                      <button type="button" onClick={() => setBlockedCommodities((prev) => prev.filter((x) => x !== kw))}>✕</button>
                    </span>
                  ))}
                  {blockedParties.map((bp) => (
                    <span key={bp} className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-rose-700 text-white text-[10px] font-mono font-bold">
                      🚫 PARTY: {bp}
                      <button type="button" onClick={() => setBlockedParties((prev) => prev.filter((x) => x !== bp))}>✕</button>
                    </span>
                  ))}
                  {blockedReceiptIds.map((br) => (
                    <span key={br} className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-rose-700 text-white text-[10px] font-mono font-bold">
                      🚫 RECEIPT #{br}
                      <button type="button" onClick={() => setBlockedReceiptIds((prev) => prev.filter((x) => x !== br))}>✕</button>
                    </span>
                  ))}
                </div>
              )}

              <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
                <div className="space-y-1">
                  <div className="text-[10px] font-bold text-rose-300">Block Specific Receipts:</div>
                  <div className="flex flex-wrap gap-1 max-h-24 overflow-y-auto">
                    {allSearchableReceipts
                      .filter((r: any) => {
                        const q = blockSearch.trim().toLowerCase();
                        return (
                          !q ||
                          String(r.receipt || '').toLowerCase().includes(q) ||
                          String(r.party || '').toLowerCase().includes(q) ||
                          String(r.english || r.commodity || '').toLowerCase().includes(q)
                        );
                      })
                      .slice(0, 18)
                      .map((r: any) => {
                        const rCode = String(r.receipt || '').trim();
                        const isBlk = blockedReceiptIds.includes(rCode);
                        return (
                          <button
                            key={r.receiptId}
                            type="button"
                            onClick={() =>
                              setBlockedReceiptIds((prev) =>
                                prev.includes(rCode) ? prev.filter((x) => x !== rCode) : [...prev, rCode]
                              )
                            }
                            className={`px-2 py-1 rounded text-[10px] font-mono border ${
                              isBlk
                                ? 'bg-rose-600 border-rose-400 text-white font-black'
                                : 'bg-slate-900 border-slate-800 text-slate-300 hover:bg-slate-800'
                            }`}
                          >
                            {isBlk ? '🚫 ' : ''}{rCode} ({r.warehouse})
                          </button>
                        );
                      })}
                  </div>
                </div>
                <div className="space-y-1">
                  <div className="text-[10px] font-bold text-rose-300">Block Specific Party / Marka:</div>
                  <div className="flex flex-wrap gap-1 max-h-24 overflow-y-auto">
                    {availablePartiesForSelection
                      .filter((p) => !blockSearch.trim() || p.party.toLowerCase().includes(blockSearch.trim().toLowerCase()))
                      .slice(0, 18)
                      .map((p) => {
                        const isBlk = blockedParties.includes(p.party);
                        return (
                          <button
                            key={p.party}
                            type="button"
                            onClick={() =>
                              setBlockedParties((prev) =>
                                prev.includes(p.party) ? prev.filter((x) => x !== p.party) : [...prev, p.party]
                              )
                            }
                            className={`px-2 py-1 rounded text-[10px] font-mono border ${
                              isBlk
                                ? 'bg-rose-600 border-rose-400 text-white font-black'
                                : 'bg-slate-900 border-slate-800 text-slate-300 hover:bg-slate-800'
                            }`}
                          >
                            {isBlk ? '🚫 ' : ''}{p.party}
                          </button>
                        );
                      })}
                  </div>
                </div>
              </div>
            </div>
          )}
        </div>

        {/* Global Statistical Preset Strip (Neutral Dark UI: Min | Mean Avg | Median | Mode Most-Freq | Max) */}
        <div className="bg-slate-950 text-white rounded-xl p-3 border border-slate-800 flex flex-wrap items-center justify-between gap-2">
          <div className="text-[10px] font-black uppercase tracking-wider text-slate-200">
            2. ML Parameter Ruler Scales (Default Black • Dynamic Green/Cyan/Amber/Red by Historical Proximity &amp; σ)
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            {(
              [
                ['min', 'Historical Min'],
                ['histAvg', 'Mean (Avg)'],
                ['median', 'Median (50%)'],
                ['mode', 'Mode (Max-Freq ★)'],
                ['max', 'Historical Max'],
              ] as const
            ).map(([mKey, mLbl]) => (
              <button
                key={mKey}
                type="button"
                onClick={() => applyHistoricalAverages(historicalBenchmarks, mKey)}
                className={`px-2.5 py-1 rounded-lg text-[10px] font-mono font-black border transition ${
                  paramPresetMode === mKey
                    ? 'bg-white text-slate-950 border-white shadow'
                    : 'bg-slate-900 text-slate-300 border-slate-700 hover:bg-slate-800'
                }`}
              >
                {mLbl}
              </button>
            ))}

            {/* 1-Click ML Best Loading Plan Preset: Auto-Sets All 7 Parameters + Runs Stage-1 ML Recalibration */}
            <button
              type="button"
              onClick={handleBestMlPlanAutopilot}
              disabled={training || predicting}
              className={`px-3 py-1 rounded-lg text-[10px] font-mono font-black border transition flex items-center space-x-1 shadow-md ${
                paramPresetMode === 'mlBest'
                  ? 'bg-gradient-to-r from-emerald-400 to-amber-300 text-slate-950 border-white ring-2 ring-emerald-300/60'
                  : 'bg-gradient-to-r from-emerald-600 to-teal-600 hover:from-emerald-500 hover:to-teal-500 text-white border-emerald-400'
              } disabled:opacity-60`}
              title="Auto-sets all 7 ML optimal parameters and runs Stage-1 ML model recalibration before generating prediction"
            >
              <Sparkles className="w-3 h-3" />
              <span>{training && paramPresetMode === 'mlBest' ? 'Auto-Setting & Retraining...' : 'Best Loading Plan'}</span>
            </button>
          </div>
        </div>

        {/* 4 Unified Black Parameter Scale Cards (Turn Green / Cyan / Amber / Red Dynamically) */}
        <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-3">
          <HistoricalParameterScaleCard
            title="#1 Space / Weight Ratio"
            value={Math.round(spaceWeightBalance * 100)}
            scaleMin={0}
            scaleMax={100}
            step={5}
            unit="%"
            displayValue={`${Math.round((1 - spaceWeightBalance) * 100)}C/${Math.round(spaceWeightBalance * 100)}W`}
            histMin={25}
            histAvg={Math.round((historicalBenchmarks?.recommendedDefaults?.spaceWeightBalance ?? 0.5) * 100)}
            histMedian={Math.round((historicalBenchmarks?.medianDefaults?.spaceWeightBalance ?? 0.5) * 100)}
            histMode={Math.round((historicalBenchmarks?.mostFrequentDefaults?.spaceWeightBalance ?? 0.5) * 100)}
            histModeCount={historicalBenchmarks?.spaceAndWeight?.cbm?.mostFrequentCount || 1}
            histMax={80}
            histStdDev={15}
            onChange={(val) => {
              setParamPresetMode('custom');
              setSpaceWeightBalance(Math.max(0, Math.min(1, val / 100)));
            }}
            onPresetClick={(_, val) => {
              setParamPresetMode('custom');
              setSpaceWeightBalance(Math.max(0, Math.min(1, val / 100)));
            }}
            onOpenHelp={() => setActiveHelpParam('spaceWeight')}
            onOpenChart={onOpenAnalyticsTab ? () => onOpenAnalyticsTab('if-loaded') : undefined}
          />

          <HistoricalParameterScaleCard
            title="#2 FIFO Speed Priority"
            value={Math.round(fifoWeight * 100)}
            scaleMin={0}
            scaleMax={100}
            step={5}
            unit="%"
            histMin={35}
            histMinCount={historicalBenchmarks?.fifo?.minCount || 0}
            histAvg={Math.round((historicalBenchmarks?.recommendedDefaults?.fifoWeight ?? 0.65) * 100)}
            histMedian={Math.round((historicalBenchmarks?.medianDefaults?.fifoWeight ?? 0.65) * 100)}
            histMode={Math.round((historicalBenchmarks?.mostFrequentDefaults?.fifoWeight ?? 0.7) * 100)}
            histModeCount={historicalBenchmarks?.fifo?.mostFrequentCount || 0}
            histMax={95}
            histStdDev={Math.max(10, Math.round(historicalBenchmarks?.fifo?.stdDev || 15))}
            onChange={(val) => {
              setParamPresetMode('custom');
              setFifoWeight(Math.max(0, Math.min(1, val / 100)));
            }}
            onPresetClick={(_, val) => {
              setParamPresetMode('custom');
              setFifoWeight(Math.max(0, Math.min(1, val / 100)));
            }}
            onOpenHelp={() => setActiveHelpParam('fifo')}
            onOpenChart={onOpenAnalyticsTab ? () => onOpenAnalyticsTab('fifo-time') : undefined}
          />

          <HistoricalParameterScaleCard
            title="#3 Min Clearance Risk Cap"
            value={Math.round(maxRiskyCbmRatio * 100)}
            scaleMin={0}
            scaleMax={100}
            step={5}
            unit="%"
            isRiskReverse={true}
            histMin={Math.round(historicalBenchmarks?.riskCap?.min || 0)}
            histMinCount={historicalBenchmarks?.riskCap?.minCount || 0}
            histAvg={Math.round(historicalBenchmarks?.riskCap?.avg || 25)}
            histMedian={Math.round(historicalBenchmarks?.riskCap?.median || 20)}
            histMode={Math.round(historicalBenchmarks?.riskCap?.mostFrequent || 15)}
            histModeCount={historicalBenchmarks?.riskCap?.mostFrequentCount || 0}
            histMax={Math.round(historicalBenchmarks?.riskCap?.max || 100)}
            histStdDev={Math.round(historicalBenchmarks?.riskCap?.stdDev || 20)}
            onChange={(val) => {
              setParamPresetMode('custom');
              setMaxRiskyCbmRatio(Math.max(0, Math.min(1, val / 100)));
            }}
            onPresetClick={(_, val) => {
              setParamPresetMode('custom');
              setMaxRiskyCbmRatio(Math.max(0, Math.min(1, val / 100)));
            }}
            onOpenHelp={() => setActiveHelpParam('riskCap')}
            onOpenChart={onOpenAnalyticsTab ? () => onOpenAnalyticsTab('risk-analysis') : undefined}
          />

          <HistoricalParameterScaleCard
            title="#4 Fast-Moving Customer"
            value={Math.round(customerVelocityWeight * 100)}
            scaleMin={0}
            scaleMax={100}
            step={5}
            unit="%"
            histMin={Math.round((historicalBenchmarks?.minimumDefaults?.customerVelocityWeight ?? 0) * 100)}
            histMinCount={historicalBenchmarks?.fastMovingCustomer?.minCount || 0}
            histAvg={Math.round((historicalBenchmarks?.recommendedDefaults?.customerVelocityWeight ?? 0.35) * 100)}
            histMedian={Math.round((historicalBenchmarks?.medianDefaults?.customerVelocityWeight ?? 0.35) * 100)}
            histMode={Math.round((historicalBenchmarks?.mostFrequentDefaults?.customerVelocityWeight ?? 0.5) * 100)}
            histModeCount={historicalBenchmarks?.fastMovingCustomer?.mostFrequentCount || 0}
            histMax={Math.round((historicalBenchmarks?.maxDefaults?.customerVelocityWeight ?? 0.9) * 100)}
            histStdDev={Math.max(10, Math.round((historicalBenchmarks?.fastMovingCustomer?.stdDev || 25) * 0.6))}
            onChange={(val) => {
              setParamPresetMode('custom');
              setCustomerVelocityWeight(Math.max(0, Math.min(1, val / 100)));
            }}
            onPresetClick={(_, val) => {
              setParamPresetMode('custom');
              setCustomerVelocityWeight(Math.max(0, Math.min(1, val / 100)));
            }}
            onOpenHelp={() => setActiveHelpParam('fastCustomer')}
            onOpenChart={onOpenAnalyticsTab ? () => onOpenAnalyticsTab('scenarios') : undefined}
          />
        </div>

        {/* 3. Space Utilization %, Weight Utilization % & Weight Density Target Calibrated Scale Cards + Live Alerts + Static Stat Help Modal */}
        <div className="bg-slate-50 rounded-xl p-3.5 border border-slate-200 space-y-3">
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
            <HistoricalParameterScaleCard
              title="Desired Space Utilization (% of 68 CBM)"
              value={spaceUtilizationPct}
              scaleMin={30}
              scaleMax={105}
              step={1}
              unit="%"
              displayValue={`${spaceUtilizationPct}% (${targetCbm}m³)`}
              histMin={Math.round(historicalBenchmarks?.spaceAndWeight?.spaceUtilPct?.min || 32)}
              histMinCount={historicalBenchmarks?.spaceAndWeight?.spaceUtilPct?.minCount || 0}
              histAvg={Math.round(historicalBenchmarks?.spaceAndWeight?.spaceUtilPct?.avg || 97)}
              histMedian={Math.round(historicalBenchmarks?.spaceAndWeight?.spaceUtilPct?.median || 98)}
              histMode={Math.round(historicalBenchmarks?.spaceAndWeight?.spaceUtilPct?.mostFrequent || 98)}
              histModeCount={historicalBenchmarks?.spaceAndWeight?.spaceUtilPct?.mostFrequentCount || 0}
              histMax={Math.round(historicalBenchmarks?.spaceAndWeight?.spaceUtilPct?.max || 105)}
              histStdDev={Math.round(historicalBenchmarks?.spaceAndWeight?.spaceUtilPct?.stdDev || 10)}
              onChange={(pct) => {
                setParamPresetMode('custom');
                const safePct = Math.max(30, Math.min(105, Math.round(pct)));
                setSpaceUtilizationPct(safePct);
                setTargetCbm(Math.round(68.0 * (safePct / 100) * 10) / 10);
              }}
              onPresetClick={(_, pct) => {
                setParamPresetMode('custom');
                const safePct = Math.max(30, Math.min(105, Math.round(pct)));
                setSpaceUtilizationPct(safePct);
                setTargetCbm(Math.round(68.0 * (safePct / 100) * 10) / 10);
              }}
              onOpenHelp={() => setActiveHelpParam('spaceUtil')}
              onOpenChart={onOpenAnalyticsTab ? () => onOpenAnalyticsTab('warehouse-stock') : undefined}
            />

            <HistoricalParameterScaleCard
              title="Desired Weight Utilization (% of 28 Ton)"
              value={weightUtilizationPct}
              scaleMin={10}
              scaleMax={105}
              step={1}
              unit="%"
              displayValue={`${weightUtilizationPct}% (${(targetMaxPayloadKg / 1000).toFixed(1)}t)`}
              histMin={Math.round(historicalBenchmarks?.spaceAndWeight?.weightUtilPct?.min || 12)}
              histMinCount={historicalBenchmarks?.spaceAndWeight?.weightUtilPct?.minCount || 0}
              histAvg={Math.round(historicalBenchmarks?.spaceAndWeight?.weightUtilPct?.avg || 59)}
              histMedian={Math.round(historicalBenchmarks?.spaceAndWeight?.weightUtilPct?.median || 58)}
              histMode={Math.round(historicalBenchmarks?.spaceAndWeight?.weightUtilPct?.mostFrequent || 56)}
              histModeCount={historicalBenchmarks?.spaceAndWeight?.weightUtilPct?.mostFrequentCount || 0}
              histMax={Math.round(historicalBenchmarks?.spaceAndWeight?.weightUtilPct?.max || 98)}
              histStdDev={Math.round(historicalBenchmarks?.spaceAndWeight?.weightUtilPct?.stdDev || 20)}
              onChange={(pct) => {
                setParamPresetMode('custom');
                const safePct = Math.max(10, Math.min(105, Math.round(pct)));
                setWeightUtilizationPct(safePct);
                setTargetMaxPayloadKg(Math.round(28000 * (safePct / 100)));
              }}
              onPresetClick={(_, pct) => {
                setParamPresetMode('custom');
                const safePct = Math.max(10, Math.min(105, Math.round(pct)));
                setWeightUtilizationPct(safePct);
                setTargetMaxPayloadKg(Math.round(28000 * (safePct / 100)));
              }}
              onOpenHelp={() => setActiveHelpParam('weightUtil')}
              onOpenChart={onOpenAnalyticsTab ? () => onOpenAnalyticsTab('warehouse-stock') : undefined}
            />

            <HistoricalParameterScaleCard
              title="Weight Density Target (kg/m³)"
              value={targetWeightDensityKgPerCbm}
              scaleMin={50}
              scaleMax={600}
              step={5}
              unit=" kg/m³"
              displayValue={`${targetWeightDensityKgPerCbm} kg/m³`}
              histMin={Math.round(historicalBenchmarks?.spaceAndWeight?.weightDensity?.min || 62)}
              histMinCount={historicalBenchmarks?.spaceAndWeight?.weightDensity?.minCount || 0}
              histAvg={Math.round(historicalBenchmarks?.spaceAndWeight?.weightDensity?.avg || 253)}
              histMedian={Math.round(historicalBenchmarks?.spaceAndWeight?.weightDensity?.median || 253)}
              histMode={Math.round(historicalBenchmarks?.spaceAndWeight?.weightDensity?.mostFrequent || 240)}
              histModeCount={historicalBenchmarks?.spaceAndWeight?.weightDensity?.mostFrequentCount || 0}
              histMax={Math.round(historicalBenchmarks?.spaceAndWeight?.weightDensity?.max || 502)}
              histStdDev={Math.round(historicalBenchmarks?.spaceAndWeight?.weightDensity?.stdDev || 84)}
              onChange={(den) => {
                setParamPresetMode('custom');
                setTargetWeightDensityKgPerCbm(Math.max(50, Math.min(600, Math.round(den))));
              }}
              onPresetClick={(_, den) => {
                setParamPresetMode('custom');
                setTargetWeightDensityKgPerCbm(Math.max(50, Math.min(600, Math.round(den))));
              }}
              onOpenHelp={() => setActiveHelpParam('weightDensity')}
              onOpenChart={onOpenAnalyticsTab ? () => onOpenAnalyticsTab('warehouse-stock') : undefined}
            />
          </div>

          {/* Live Operational Alerts Strip */}
          {historicalBenchmarks?.alerts?.length > 0 && (
            <div className="bg-slate-950 text-slate-200 border border-slate-800 rounded-xl p-2.5 space-y-1">
              <div className="text-[10px] font-black uppercase text-amber-400 flex items-center space-x-1.5">
                <AlertTriangle className="w-3.5 h-3.5 text-amber-400" />
                <span>Historical Benchmarks &amp; Live Adjustment Alerts ({historicalBenchmarks.containerSampleCount || 0} Containers / {historicalBenchmarks.receiptSampleCount || 0} Receipts)</span>
              </div>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-1 text-[10px] font-mono">
                {historicalBenchmarks.alerts.map((al: string, idx: number) => (
                  <div key={idx} className="bg-slate-900 rounded px-2 py-1 border border-slate-800">
                    • {al}
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Static Statistical Parameter Help Modal (Mean, Median, Mode, Min, Max, StdDev & Warehouse-Wise Stats) */}
          {activeHelpParam && (
            <div className="bg-slate-950 text-white rounded-2xl border border-slate-700 p-4 shadow-xl space-y-3">
              <div className="flex items-center justify-between border-b border-slate-800 pb-2">
                <div className="flex items-center space-x-2">
                  <HelpCircle className="w-4 h-4 text-emerald-400" />
                  <h5 className="text-xs font-black uppercase tracking-wider">
                    Parameter Historical Statistics —{' '}
                    {activeHelpParam === 'spaceWeight'
                      ? '#1 Space & Weight Ratio'
                      : activeHelpParam === 'fifo'
                      ? '#2 FIFO Load Speed'
                      : activeHelpParam === 'riskCap'
                      ? '#3 Min Clearance Risk Cap'
                      : activeHelpParam === 'fastCustomer'
                      ? '#4 Fast-Moving Customer Velocity'
                      : activeHelpParam === 'spaceUtil'
                      ? 'Desired Space Utilization (%)'
                      : activeHelpParam === 'weightDensity'
                      ? 'Weight Density Target (kg/m³)'
                      : 'Desired Weight Utilization (%)'}
                  </h5>
                </div>
                <button
                  type="button"
                  onClick={() => setActiveHelpParam(null)}
                  className="px-2 py-0.5 rounded bg-slate-800 hover:bg-slate-700 text-xs font-bold"
                >
                  ✕ Close
                </button>
              </div>

              {(() => {
                const st =
                  activeHelpParam === 'spaceUtil'
                    ? historicalBenchmarks?.spaceAndWeight?.spaceUtilPct
                    : activeHelpParam === 'weightUtil'
                    ? historicalBenchmarks?.spaceAndWeight?.weightUtilPct
                    : activeHelpParam === 'weightDensity'
                    ? historicalBenchmarks?.spaceAndWeight?.weightDensity
                    : activeHelpParam === 'spaceWeight'
                    ? historicalBenchmarks?.spaceAndWeight?.cbm
                    : activeHelpParam === 'fifo'
                    ? historicalBenchmarks?.fifo
                    : activeHelpParam === 'riskCap'
                    ? historicalBenchmarks?.riskCap
                    : historicalBenchmarks?.fastMovingCustomer;
                const unit =
                  activeHelpParam === 'spaceWeight'
                    ? ' m³'
                    : activeHelpParam === 'weightDensity'
                    ? ' kg/m³'
                    : activeHelpParam === 'fifo'
                    ? ' days'
                    : '%';
                return (
                  <div className="grid grid-cols-2 sm:grid-cols-6 gap-2 text-center font-mono">
                    <div className="bg-slate-900 rounded-lg p-2 border border-slate-800">
                      <div className="text-[9px] text-slate-400 uppercase">Mean (Avg)</div>
                      <div className="text-sm font-black text-emerald-400">{st?.avg ?? 0}{unit}</div>
                    </div>
                    <div className="bg-slate-900 rounded-lg p-2 border border-slate-800">
                      <div className="text-[9px] text-slate-400 uppercase">Median (50%)</div>
                      <div className="text-sm font-black text-indigo-300">{st?.median ?? 0}{unit}</div>
                    </div>
                    <div className="bg-slate-900 rounded-lg p-2 border border-slate-800">
                      <div className="text-[9px] text-slate-400 uppercase">Mode (Max-Freq)</div>
                      <div className="text-sm font-black text-cyan-300">{st?.mostFrequent ?? 0}{unit} ({st?.mostFrequentCount ?? 0}×)</div>
                    </div>
                    <div className="bg-slate-900 rounded-lg p-2 border border-slate-800">
                      <div className="text-[9px] text-slate-400 uppercase">StdDev (±σ)</div>
                      <div className="text-sm font-black text-white">±{st?.stdDev ?? 0}{unit}</div>
                    </div>
                    <div className="bg-slate-900 rounded-lg p-2 border border-slate-800">
                      <div className="text-[9px] text-slate-400 uppercase">Minimum</div>
                      <div className="text-sm font-black text-amber-300">{st?.min ?? 0}{unit} ({st?.minCount ?? 0}×)</div>
                    </div>
                    <div className="bg-slate-900 rounded-lg p-2 border border-slate-800">
                      <div className="text-[9px] text-slate-400 uppercase">Maximum</div>
                      <div className="text-sm font-black text-rose-400">{st?.max ?? 0}{unit} ({st?.maxCount ?? 0}×)</div>
                    </div>
                  </div>
                );
              })()}

              {activeHelpParam === 'fastCustomer' ? (
                <div className="overflow-x-auto rounded-xl border border-slate-800">
                  <table className="w-full text-[11px] text-left">
                    <thead className="bg-slate-900 text-[10px] uppercase text-slate-300">
                      <tr>
                        <th className="p-2">Top Customer</th>
                        <th className="p-2 text-right">Load Rate %</th>
                        <th className="p-2 text-right">Avg Load Days</th>
                        <th className="p-2 text-right">Samples</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-800 font-mono">
                      {(historicalBenchmarks?.fastMovingCustomer?.topFastParties || []).map((fp: any) => (
                        <tr key={fp.party}>
                          <td className="p-2 font-sans font-bold text-white">{fp.party}</td>
                          <td className="p-2 text-right text-emerald-400">{fp.loadRatePct}%</td>
                          <td className="p-2 text-right text-amber-300">{fp.avgAgeDays}d</td>
                          <td className="p-2 text-right text-slate-300">{fp.sampleCount}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : (
                <div className="overflow-x-auto rounded-xl border border-slate-800">
                  <table className="w-full text-[11px] text-left">
                    <thead className="bg-slate-900 text-[10px] uppercase text-slate-300">
                      <tr>
                        <th className="p-2">Warehouse</th>
                        <th className="p-2 text-right">Containers</th>
                        <th className="p-2 text-right">Space Mean / Med (m³)</th>
                        <th className="p-2 text-right">Weight Mean / Med (t)</th>
                        <th className="p-2 text-right">Density Mean / Med</th>
                        <th className="p-2 text-right">FIFO Mean (Min ×N)</th>
                        <th className="p-2 text-right">Risk Mean / Mode</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-800 font-mono">
                      {(historicalBenchmarks?.byWarehouse || []).map((bw: any) => (
                        <tr key={bw.warehouse}>
                          <td className="p-2 font-sans font-black text-amber-300">{bw.warehouse}</td>
                          <td className="p-2 text-right">{bw.containersCount}</td>
                          <td className="p-2 text-right text-indigo-200">
                            {bw.cbm?.avg ?? 0} / {bw.cbm?.median ?? 0} (±{bw.cbm?.stdDev ?? 0})
                          </td>
                          <td className="p-2 text-right text-emerald-300">
                            {((bw.weightKg?.avg || 0) / 1000).toFixed(1)}t / {((bw.weightKg?.median || 0) / 1000).toFixed(1)}t
                          </td>
                          <td className="p-2 text-right text-amber-200">
                            {bw.weightDensity?.avg ?? 0} / {bw.weightDensity?.median ?? 0} kg/m³
                          </td>
                          <td className="p-2 text-right text-cyan-200">
                            {bw.fifoDays?.avg ?? 0}d (Min {bw.fifoDays?.min ?? 0}d ×{bw.fifoDays?.minCount ?? 0})
                          </td>
                          <td className="p-2 text-right text-rose-300">
                            {bw.riskPct?.avg ?? 0}% / Mode {bw.riskPct?.mostFrequent ?? 0}%
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}

              <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => {
                    applyHistoricalAverages(historicalBenchmarks, 'histAvg');
                    setActiveHelpParam(null);
                  }}
                  className="px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-black"
                >
                  Apply Historical Mean (Avg)
                </button>
                {onOpenAnalyticsTab && (
                  <button
                    type="button"
                    onClick={() => {
                      const sec =
                        activeHelpParam === 'fifo'
                          ? 'fifo-time'
                          : activeHelpParam === 'riskCap'
                          ? 'risk-analysis'
                          : activeHelpParam === 'fastCustomer'
                          ? 'scenarios'
                          : activeHelpParam === 'spaceWeight'
                          ? 'if-loaded'
                          : 'warehouse-stock';
                      setActiveHelpParam(null);
                      onOpenAnalyticsTab(sec);
                    }}
                    className="px-3.5 py-1.5 rounded-lg bg-indigo-500 hover:bg-indigo-400 text-white text-xs font-black"
                  >
                    See Visual Chart for This Parameter →
                  </button>
                )}
              </div>
            </div>
          )}

          <div className="grid grid-cols-2 sm:grid-cols-5 gap-2.5">
            <div>
              <label className="flex items-center justify-between text-[10px] font-bold text-slate-600 mb-0.5">
                <span>Target CBM</span>
                <span className="text-[9px] font-mono text-emerald-700">Rec: 68.0</span>
              </label>
              <input
                type="number"
                step="0.1"
                value={targetCbm}
                onChange={(e) => {
                  const val = parseFloat(e.target.value) || 68.0;
                  setTargetCbm(val);
                  setSpaceUtilizationPct(Math.max(40, Math.min(105, Math.round((val / 68.0) * 100))));
                }}
                className="w-full px-2.5 py-1 rounded-lg border border-slate-300 bg-white text-xs font-mono font-bold text-slate-900"
              />
            </div>
            <div>
              <label className="flex items-center justify-between text-[10px] font-bold text-slate-600 mb-0.5">
                <span>Target Weight (KG)</span>
                <span className="text-[9px] font-mono text-emerald-700">Rec: 28,000</span>
              </label>
              <input
                type="number"
                step="250"
                value={targetMaxPayloadKg}
                onChange={(e) => {
                  const val = parseInt(e.target.value, 10) || 28000;
                  setTargetMaxPayloadKg(val);
                  setWeightUtilizationPct(Math.max(40, Math.min(105, Math.round((val / 28000) * 100))));
                }}
                className="w-full px-2.5 py-1 rounded-lg border border-slate-300 bg-white text-xs font-mono font-bold text-slate-900"
              />
            </div>
            <div>
              <label className="flex items-center justify-between text-[10px] font-bold text-slate-600 mb-0.5">
                <span>Max Payload (KG)</span>
                <span className="text-[9px] font-mono text-slate-500">Rec: 28,750</span>
              </label>
              <input
                type="number"
                step="50"
                value={hardMaxPayloadKg}
                onChange={(e) => setHardMaxPayloadKg(parseInt(e.target.value, 10) || 28750)}
                className="w-full px-2.5 py-1 rounded-lg border border-slate-300 bg-white text-xs font-mono font-bold text-slate-900"
              />
            </div>
            <div>
              <label className="flex items-center justify-between text-[10px] font-bold text-slate-600 mb-0.5">
                <span>Tare Wt (KG)</span>
                <span className="text-[9px] font-mono text-slate-500">Rec: 3,750</span>
              </label>
              <input
                type="number"
                step="50"
                value={tareWeightKg}
                onChange={(e) => setTareWeightKg(parseInt(e.target.value, 10) || 3750)}
                className="w-full px-2.5 py-1 rounded-lg border border-slate-300 bg-white text-xs font-mono font-bold text-slate-900"
              />
            </div>
            <div>
              <label className="flex items-center justify-between text-[10px] font-bold text-slate-600 mb-0.5">
                <span>Max Gross (KG)</span>
                <span className="text-[9px] font-mono text-slate-500">Rec: 32,500</span>
              </label>
              <input
                type="number"
                step="100"
                value={maxGrossWeightKg}
                onChange={(e) => setMaxGrossWeightKg(parseInt(e.target.value, 10) || 32500)}
                className="w-full px-2.5 py-1 rounded-lg border border-slate-300 bg-white text-xs font-mono font-bold text-slate-900"
              />
            </div>
          </div>
        </div>

        {/* Fine-Grained ML Toggles (shown inside Advanced Toggle) */}
        {showAdvancedControls && (
          <div className="space-y-3 pt-2 border-t border-slate-100">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-[10px] font-bold uppercase text-slate-500 mb-1">Group Filter</label>
                <select
                  value={warehouseGroup}
                  onChange={(e) => {
                    const v = e.target.value;
                    setWarehouseGroup(v);
                    if (v === 'YIWU_GROUP') setSelectedWarehouses(['AS-14', 'YW-55']);
                    else if (v === 'GUANGZHOU_GROUP') setSelectedWarehouses(['RS-21']);
                    else setSelectedWarehouses(['AS-14', 'YW-55', 'RS-21']);
                  }}
                  className="w-full px-2.5 py-1.5 rounded-lg border border-slate-200 text-xs font-bold text-slate-800 bg-slate-50"
                >
                  <option value="ALL">All Groups</option>
                  <option value="YIWU_GROUP">Yiwu (AS-14 + YW-55)</option>
                  <option value="GUANGZHOU_GROUP">Guangzhou (RS-21)</option>
                </select>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-4 pt-1 text-xs">
              <label className="flex items-center space-x-2 cursor-pointer font-semibold text-slate-700">
                <input
                  type="checkbox"
                  checked={riskSplitEnabled}
                  onChange={(e) => setRiskSplitEnabled(e.target.checked)}
                  className="rounded text-indigo-600"
                />
                <span>Load Risky Items Partly (Split Custom / Copy / Battery across containers)</span>
              </label>

              <label className="flex items-center space-x-2 cursor-pointer font-semibold text-slate-700">
                <input
                  type="checkbox"
                  checked={withAiReview}
                  onChange={(e) => setWithAiReview(e.target.checked)}
                  className="rounded text-indigo-600"
                />
                <span>Auto-Run AI Customs &amp; Loading Agent Review</span>
              </label>
            </div>
          </div>
        )}

        {stockSummary?.lastContainersSummary?.length > 0 && (
          <div className="pt-2 border-t border-slate-100 flex flex-wrap items-center gap-2 text-[11px]">
            <span className="font-bold text-slate-500 uppercase text-[10px]">Last Loading Plans (ML Context):</span>
            {stockSummary.lastContainersSummary.slice(0, 5).map((lc: any) => (
              <span
                key={lc.container}
                className="px-2 py-0.5 rounded-lg bg-slate-100 border border-slate-200 font-mono text-slate-700"
              >
                <strong>{lc.container}</strong> ({lc.warehouseGroup === 'YIWU_GROUP' ? 'Yiwu' : 'GZ'} &bull; {lc.cbm} m³ &bull;{' '}
                {Math.round(lc.payloadKg || 0).toLocaleString()} kg)
              </span>
            ))}
          </div>
        )}
      </div>

      {/* 4. Saved & Newly Predicted Loading Plans */}
      {predictions.length > 0 && (
        <div className="space-y-4">
          {/* Primary Batch Export & Loading List Upload Bar */}
          {activeBatchPlans.length > 0 && (
            <div className="bg-gradient-to-r from-emerald-50 via-blue-50 to-indigo-50 rounded-2xl border border-emerald-200 p-4 flex flex-col md:flex-row md:items-center justify-between gap-3 shadow-xs">
              <div>
                <div className="text-xs font-black text-slate-900 flex items-center space-x-2">
                  <FileSpreadsheet className="w-4 h-4 text-emerald-700" />
                  <span>
                    Predicted Loading Plan Output ({activeBatchPlans.length} Container{activeBatchPlans.length > 1 ? 's' : ''}:{' '}
                    {activeBatchPlans.map((_, idx) => `P${idx + 1}`).join(', ')})
                  </span>
                </div>
                <p className="text-[11px] text-slate-600 mt-0.5">
                  Multi-sheet Excel: <strong>Sheet 1</strong> = All Warehouse Stock sorted by Date with <strong>{activeBatchPlans.map((_, idx) => `P${idx + 1}`).join(', ')}</strong> &amp; <strong>Include/Exclude Reasons</strong> •{' '}
                  <strong>{activeBatchPlans.map((_, idx) => `P${idx + 1}_Sheet`).join(', ')}</strong> = Individual Container Analytics &amp; Manifests • <strong>Summary_Analytics</strong>.
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={handleDownloadCombinedBalancePlanExcel}
                  className="flex items-center space-x-1.5 px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-black shadow transition"
                >
                  <Download className="w-4 h-4" />
                  <span>Download Predicted Plan (.xlsx — Sorted by Date)</span>
                </button>
                {activeBatchPlans.some((p) => p.status === 'Predicted') && (
                  <button
                    type="button"
                    disabled={freezing}
                    onClick={() =>
                      handleFreezePlans(
                        activeBatchPlans.filter((p) => p.status === 'Predicted').map((p) => p._id),
                        `All Containers (${activeBatchPlans.map((p, idx) => p.optionKey || `P${idx + 1}`).join(', ')})`
                      )
                    }
                    className="flex items-center space-x-1.5 px-4 py-2 rounded-xl bg-cyan-600 hover:bg-cyan-700 disabled:opacity-50 text-white text-xs font-black shadow transition"
                  >
                    <Lock className="w-4 h-4" />
                    <span>{freezing ? 'Freezing & Downloading...' : `Freeze All & Download (${activeBatchPlans.filter((p) => p.status === 'Predicted').length})`}</span>
                  </button>
                )}
                {!readOnly && activeBatchPlans.some((p) => p.status !== 'Confirmed') && (
                  <button
                    type="button"
                    disabled={batchApplying}
                    onClick={handleConfirmApplyAll}
                    className="flex items-center space-x-1.5 px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 text-white text-xs font-black shadow transition"
                  >
                    <CheckCircle2 className="w-4 h-4" />
                    <span>
                      {batchApplying
                        ? 'Uploading All to Loading List...'
                        : `Confirm & Upload All (${activeBatchPlans.filter((p) => p.status !== 'Confirmed').length}) to Loading List`}
                    </span>
                  </button>
                )}
              </div>
            </div>
          )}

          {/* Container Plan Assessment Blocks (1 Container = P1, 2 Containers = P1 & P2, 3 Containers = P1, P2, P3) — Click Card to Download .xlsx */}
          {activeBatchPlans.length > 0 && (
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
              {activeBatchPlans.map((p, idx) => {
                const pTag = planTagById.get(p._id) || p.optionKey || `P${idx + 1}`;
                const isSel = activePrediction?._id === p._id;
                const isFrozen = p.status === 'Frozen';
                const rm = computePlanRiskMetrics(p, editedQtyMap);
                const wra = p.warehouseRiskAssessment;
                const bis = p.bisRequirementsSummary;
                const safeDelta = Math.round((rm.safeCbmPct - rm.requiredSafePct) * 10) / 10;

                return (
                  <div
                    key={p._id}
                    role="button"
                    tabIndex={0}
                    onClick={() => {
                      setSelectedPredictionId(p._id);
                      handleDownloadPredictionExcel(p, 'container_list');
                    }}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        setSelectedPredictionId(p._id);
                        handleDownloadPredictionExcel(p, 'container_list');
                      }
                    }}
                    title={`Click ${pTag} block to select & download ${p.suggestedPlanAlias}.xlsx immediately`}
                    className={`rounded-2xl border-2 p-3.5 space-y-2.5 text-left cursor-pointer transition shadow-xs hover:shadow-md ${
                      isSel
                        ? 'bg-indigo-50/70 border-indigo-600 ring-2 ring-indigo-200'
                        : isFrozen
                        ? 'bg-cyan-50/80 border-cyan-400'
                        : 'bg-white border-slate-200 hover:border-indigo-300'
                    }`}
                  >
                    {/* Header Row: P1 Badge, Alias, Freeze & Inspect buttons */}
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-1.5 min-w-0">
                        <span className="px-2 py-0.5 rounded-lg bg-slate-900 text-white font-mono text-xs font-black">
                          {pTag}
                        </span>
                        <span className="font-mono font-black text-xs text-slate-900 truncate">
                          {p.suggestedPlanAlias}
                        </span>
                        <span className="px-1.5 py-0.5 rounded bg-slate-100 text-slate-600 text-[10px] font-bold">
                          {p.warehouseGroup === 'YIWU_GROUP' ? 'Yiwu' : 'RS-21'}
                        </span>
                      </div>
                      <div className="flex items-center gap-1 shrink-0" onClick={(e) => e.stopPropagation()}>
                        <button
                          type="button"
                          onClick={() => setSelectedPredictionId(p._id)}
                          className={`px-2 py-1 rounded-lg text-[10px] font-bold border transition ${
                            isSel
                              ? 'bg-indigo-600 text-white border-indigo-600'
                              : 'bg-slate-100 text-slate-700 border-slate-200 hover:bg-slate-200'
                          }`}
                          title="Inspect items table below without downloading"
                        >
                          Inspect
                        </button>
                        {p.status === 'Predicted' ? (
                          <button
                            type="button"
                            disabled={freezing}
                            onClick={() => handleFreezePlans([p._id], `${pTag} (${p.suggestedPlanAlias})`)}
                            className="px-2 py-1 rounded-lg bg-cyan-600 hover:bg-cyan-700 disabled:opacity-50 text-white text-[10px] font-black transition"
                            title="Freeze this plan & download .xlsx"
                          >
                            Freeze {pTag}
                          </button>
                        ) : (
                          <span className="px-2 py-0.5 rounded bg-cyan-700 text-white text-[10px] font-black">
                            {isFrozen ? '❄️ Frozen' : p.status}
                          </span>
                        )}
                      </div>
                    </div>

                    {/* Core Volume, Weight & Entry Count Metrics */}
                    <div className="grid grid-cols-3 gap-1.5 bg-slate-50 rounded-xl p-2 border border-slate-200/80 text-center">
                      <div>
                        <div className="text-[9px] font-bold text-slate-500 uppercase">Volume</div>
                        <div className="text-xs font-black font-mono text-indigo-700">{rm.cbm} m³</div>
                      </div>
                      <div>
                        <div className="text-[9px] font-bold text-slate-500 uppercase">Weight</div>
                        <div className="text-xs font-black font-mono text-slate-900">
                          {Math.round(rm.payloadKg).toLocaleString()} kg
                        </div>
                      </div>
                      <div>
                        <div className="text-[9px] font-bold text-slate-500 uppercase">Entries / CTN</div>
                        <div className="text-xs font-black font-mono text-slate-900">
                          {rm.entries} <span className="text-[10px] font-semibold text-slate-500">({rm.ctn})</span>
                        </div>
                      </div>
                    </div>

                    {/* Safe Taken % vs Required Safe % & Total Risky % */}
                    <div className="rounded-xl bg-slate-900 text-white p-2.5 space-y-1.5">
                      <div className="flex items-center justify-between text-[10px] font-mono">
                        <span>
                          Safe Taken: <strong className="text-emerald-400">{rm.safeCbmPct}%</strong>{' '}
                          <span className="text-slate-300">(Req: {rm.requiredSafePct}%)</span>
                        </span>
                        <span className={safeDelta >= -2 ? 'text-emerald-300 font-bold' : 'text-amber-300 font-bold'}>
                          {safeDelta >= 0 ? `+${safeDelta}%` : `${safeDelta}%`}
                        </span>
                      </div>
                      <div className="w-full h-1.5 bg-slate-700 rounded-full overflow-hidden flex">
                        <div className="bg-emerald-400 h-full" style={{ width: `${Math.min(100, rm.safeCbmPct)}%` }} />
                        <div className="bg-amber-400 h-full" style={{ width: `${Math.min(100, rm.modCbmPct)}%` }} />
                        <div className="bg-orange-500 h-full" style={{ width: `${Math.min(100, rm.riskyTierCbmPct)}%` }} />
                        <div className="bg-rose-500 h-full" style={{ width: `${Math.min(100, rm.vrCbmPct)}%` }} />
                      </div>
                      <div className="flex items-center justify-between text-[10px] font-mono text-slate-300">
                        <span>Risky + Very Risky: <strong className="text-rose-300">{rm.riskyCombinedPct}%</strong></span>
                        <span>WH Pool Safe: <strong>{wra?.warehouseSafeCbmPct ?? rm.requiredSafePct}%</strong></span>
                      </div>
                    </div>

                    {/* 4-Tier Risk Category Breakdown (Safe / Moderate / Risky / Very Risky) */}
                    <div className="grid grid-cols-4 gap-1 text-[10px] font-mono">
                      <div className="rounded-lg bg-emerald-50 border border-emerald-200 px-1.5 py-1 text-center">
                        <div className="font-bold text-emerald-800 text-[9px]">Safe</div>
                        <div className="font-black text-emerald-950">{rm.safeCbmPct}%</div>
                        <div className="text-[9px] text-emerald-700">{rm.safeCnt} lot</div>
                      </div>
                      <div className="rounded-lg bg-amber-50 border border-amber-200 px-1.5 py-1 text-center">
                        <div className="font-bold text-amber-800 text-[9px]">Moderate</div>
                        <div className="font-black text-amber-950">{rm.modCbmPct}%</div>
                        <div className="text-[9px] text-amber-700">{rm.modCnt} lot</div>
                      </div>
                      <div className="rounded-lg bg-orange-50 border border-orange-200 px-1.5 py-1 text-center">
                        <div className="font-bold text-orange-800 text-[9px]">Risky</div>
                        <div className="font-black text-orange-950">{rm.riskyTierCbmPct}%</div>
                        <div className="text-[9px] text-orange-700">{rm.riskyTierCnt} lot</div>
                      </div>
                      <div className="rounded-lg bg-rose-50 border border-rose-200 px-1.5 py-1 text-center">
                        <div className="font-bold text-rose-800 text-[9px]">Very Risky</div>
                        <div className="font-black text-rose-950">{rm.vrCbmPct}%</div>
                        <div className="text-[9px] text-rose-700">{rm.vrCnt} lot</div>
                      </div>
                    </div>

                    {/* BIS + Monthly Clearance Regime & Direct Click-to-Download Footer */}
                    <div className="flex items-center justify-between text-[10px] pt-0.5 border-t border-slate-100">
                      <span className="text-slate-600 font-semibold truncate">
                        BIS: <strong>{bis?.bisItemCount ?? rm.bisCnt}</strong> •{' '}
                        {wra?.monthLabel || 'Month'} Clearance:{' '}
                        <strong
                          className={
                            wra?.monthlyClearanceRegime === 'SMOOTH'
                              ? 'text-emerald-700'
                              : wra?.monthlyClearanceRegime === 'STRICT'
                              ? 'text-rose-700'
                              : 'text-amber-700'
                          }
                        >
                          {wra?.monthlyClearanceRegime || 'MODERATE'}
                        </strong>
                      </span>
                      <div className="flex items-center gap-2 shrink-0">
                        <span className="text-blue-700 font-black flex items-center gap-1">
                          <Download className="w-3 h-3" />
                          <span>Download .xlsx</span>
                        </span>
                        {onSendPlanToClearance && (
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              onSendPlanToClearance(p);
                            }}
                            className="px-2 py-1 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-[10px] font-black transition"
                          >
                            Send to PL/CI →
                          </button>
                        )}
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          {/* Other Warehouse-Wise Auto-Optimized Containers (EP1, EP2, EP3...) for All Remaining Stock */}
          {overflowOpPlans.length > 0 && (
            <div className="bg-sky-50/80 border border-sky-200 rounded-2xl p-4 space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h4 className="text-xs font-black text-sky-950 uppercase tracking-wider flex items-center gap-1.5">
                    <Boxes className="w-4 h-4 text-sky-600" />
                    <span>
                      Remaining Warehouse Containers (EP1..EP{overflowOpPlans.length}:{' '}
                      {overflowOpPlans.map((o) => o.tag).join(', ')})
                    </span>
                  </h4>
                  <p className="text-[11px] text-sky-800">
                    All remaining unblocked warehouse stock beyond requested containers is auto-packed into balanced 40ft containers ({overflowOpPlans.map((o) => o.tag).join(', ')}) — included cleanly in Sheet 1 + Summary when you download!
                  </p>
                </div>
                <button
                  type="button"
                  onClick={handleDownloadCombinedBalancePlanExcel}
                  className="px-3 py-1.5 rounded-xl bg-sky-600 hover:bg-sky-700 text-white text-[11px] font-black shadow-xs transition flex items-center gap-1"
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>Download All P1..Pn + EP1..EP{overflowOpPlans.length} Sheet (.xlsx)</span>
                </button>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2">
                {overflowOpPlans.slice(0, 8).map((op) => (
                  <div
                    key={op.tag}
                    className="rounded-xl bg-white border border-sky-200 p-2.5 text-[11px] space-y-1 shadow-2xs"
                  >
                    <div className="flex items-center justify-between font-black text-slate-900">
                      <span className="px-2 py-0.5 rounded bg-sky-600 text-white font-mono text-[10px]">
                        {op.tag}
                      </span>
                      <span className="text-[10px] text-sky-800 font-mono truncate">{op.cluster}</span>
                    </div>
                    <div className="font-mono text-slate-700 flex items-center justify-between">
                      <span><strong>{op.totalCbm}</strong> m³</span>
                      <span><strong>{Math.round(op.totalWt).toLocaleString()}</strong> kg</span>
                      <span><strong>{op.totalCtn}</strong> CTN</span>
                    </div>
                    <div className="text-[10px] text-slate-500 flex items-center justify-between gap-1">
                      <span>{op.items.length} lots • WH: {op.warehouses.join(', ')}</span>
                      <span>BIS: {op.bisCnt}</span>
                    </div>
                    {onSendPlanToClearance && (
                      <button
                        type="button"
                        onClick={() =>
                          onSendPlanToClearance({
                            optionKey: op.tag,
                            suggestedPlanAlias: op.tag,
                            warehouses: op.warehouses,
                            items: op.items.map((it: any) => ({
                              ...it,
                              plannedQty: it.remQty,
                              plannedCbm: it.remCbm,
                              plannedWeightKg: it.remWt,
                            })),
                          })
                        }
                        className="w-full mt-1 px-2 py-1 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-[10px] font-black transition"
                      >
                        Send {op.tag} to PL/CI →
                      </button>
                    )}
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Frozen P1/P2/P3 Queue & Actual Sheet Calibration Bar */}
          {(frozenPlans.length > 0 || calibrationResult) && (
            <div className="rounded-2xl border-2 border-cyan-400 bg-gradient-to-r from-cyan-50 via-sky-50 to-emerald-50 p-4 space-y-3 shadow-sm">
              <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
                <div>
                  <h4 className="text-xs font-black text-cyan-950 uppercase tracking-wider flex items-center gap-2">
                    <span>❄️ Frozen Plans Queue ({frozenPlans.length} P1/P2/P3 Option{frozenPlans.length === 1 ? '' : 's'} Saved)</span>
                  </h4>
                  <p className="text-[11px] text-cyan-900 mt-0.5">
                    {frozenPlans.length > 0
                      ? 'After uploading your actual loading sheet, click below to score P1/P2/P3 (Success & Failure %), tune ML weights, and clear these frozen plans for next prediction.'
                      : 'Calibration completed and previous frozen P1/P2/P3 options have been cleared cleanly. Click "Generate ML Prediction" for fresh P1, P2, P3.'}
                  </p>
                </div>
                {frozenPlans.length > 0 && (
                  <button
                    type="button"
                    disabled={calibratingFrozen}
                    onClick={() => handleCalibrateFrozenAndClear()}
                    className="px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white text-xs font-black shadow transition whitespace-nowrap"
                  >
                    {calibratingFrozen
                      ? 'Calibrating P1/P2/P3 & Tuning...'
                      : 'Actual Uploaded — Calculate Success/Failure, Tune & Clear'}
                  </button>
                )}
              </div>

              {calibrationResult?.winnerSummaries?.length > 0 && (
                <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5 pt-1">
                  {calibrationResult.winnerSummaries.map((w: any, idx: number) => (
                    <div key={idx} className="bg-white rounded-xl border border-emerald-300 p-3 space-y-1.5 text-[11px]">
                      <div className="flex items-center justify-between font-black text-slate-900">
                        <span>
                          🏆 {w.containerSlotLabel} Best Match: <span className="text-emerald-700">{w.winningOption}</span> → {w.matchedContainer}
                        </span>
                        <span className="font-mono text-emerald-700">
                          Success {w.successRatePct}% • Failure {w.failureRatePct}%
                        </span>
                      </div>
                      <div className="flex flex-wrap gap-1.5 font-mono text-[10px]">
                        {(w.optionsCompared || []).map((oc: any) => (
                          <span
                            key={oc.optionKey}
                            className={`px-2 py-0.5 rounded border ${
                              oc.isWinner
                                ? 'bg-emerald-100 border-emerald-400 text-emerald-950 font-bold'
                                : 'bg-slate-50 border-slate-200 text-slate-600'
                            }`}
                          >
                            {oc.optionKey}: {oc.overallAccuracyPct}% (F1 {oc.receiptF1}%)
                          </span>
                        ))}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* Prediction Selector Pills */}
          <div className="flex items-center space-x-2 overflow-x-auto pb-1">
            {predictions.map((p) => {
              const isSel = activePrediction?._id === p._id;
              const batchTag = planTagById.get(p._id);
              const timeStr = p.createdAt
                ? new Date(p.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
                : '';
              return (
                <button
                  key={p._id}
                  type="button"
                  onClick={() => setSelectedPredictionId(p._id)}
                  className={`px-3.5 py-2 rounded-xl border text-xs font-bold whitespace-nowrap transition flex items-center space-x-2 ${
                    isSel
                      ? 'bg-indigo-600 text-white border-indigo-600 shadow-md'
                      : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
                  }`}
                >
                  {batchTag && (
                    <span className={`px-1.5 py-0.5 rounded font-mono text-[10px] font-black ${isSel ? 'bg-emerald-400 text-slate-950' : 'bg-emerald-100 text-emerald-800'}`}>
                      {batchTag}
                    </span>
                  )}
                  <span>{p.suggestedPlanAlias}</span>
                  <span className={`text-[10px] px-1.5 py-0.5 rounded-full ${isSel ? 'bg-white/20 text-white' : 'bg-slate-100 text-slate-600'}`}>
                    {p.warehouseGroup === 'YIWU_GROUP' ? 'AS-14+YW-55' : 'RS-21'}
                  </span>
                  <span className={`text-[10px] font-mono ${isSel ? 'text-indigo-100' : 'text-slate-500'}`}>
                    {p.predictedTotals?.totalCbm} m³{timeStr ? ` • ${timeStr}` : ''}
                  </span>
                  {p.status === 'Matched' && (
                    <span className="px-1.5 py-0.5 rounded-full text-[9px] bg-emerald-500 text-white font-black">
                      Matched {p.feedbackMatch?.overallAccuracyPct}%
                    </span>
                  )}
                  {p.status === 'Confirmed' && (
                    <span className="px-1.5 py-0.5 rounded-full text-[9px] bg-blue-500 text-white font-black">
                      Loaded: {p.appliedContainer}
                    </span>
                  )}
                </button>
              );
            })}
          </div>

          {activePrediction && (
            <div className="bg-white rounded-2xl border border-slate-200 shadow-sm overflow-hidden">
              {/* Plan Summary Header */}
              <div className="p-5 bg-slate-50 border-b border-slate-200 space-y-4">
                <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
                  <div>
                    <div className="flex items-center space-x-2 flex-wrap">
                      {planTagById.get(activePrediction._id) && (
                        <span className="px-2.5 py-0.5 rounded-lg text-xs font-mono font-black bg-emerald-600 text-white">
                          {planTagById.get(activePrediction._id)}
                        </span>
                      )}
                      <h4 className="text-lg font-black text-slate-900 font-mono">
                        {activePrediction.suggestedPlanAlias}
                      </h4>
                      <span className="px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-indigo-100 text-indigo-800">
                        {activePrediction.warehouseGroup === 'YIWU_GROUP'
                          ? 'Yiwu Group (AS-14 + YW-55)'
                          : 'Guangzhou Group (RS-21)'}
                      </span>
                      <span className="px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-slate-200 text-slate-700">
                        Status: {activePrediction.status}
                        {activePrediction.appliedContainer ? ` → ${activePrediction.appliedContainer}` : ''}
                      </span>
                    </div>
                    <p className="text-[11px] text-slate-500 mt-0.5">
                      Warehouses: {(activePrediction.warehouses || []).join(', ')} •{' '}
                      {activePrediction.predictedTotals?.itemCount || 0} items •{' '}
                      Avg FIFO Age: <strong>{activePrediction.predictedTotals?.avgFifoAgeDays || 0} days</strong>
                    </p>
                  </div>

                  <div className="flex items-center flex-wrap gap-2">
                    {activePrediction.status === 'Predicted' && (
                      <button
                        type="button"
                        disabled={freezing}
                        onClick={() =>
                          handleFreezePlans(
                            [activePrediction._id],
                            planTagById.get(activePrediction._id) || activePrediction.suggestedPlanAlias
                          )
                        }
                        className="flex items-center space-x-1.5 px-3 py-1.5 rounded-xl bg-cyan-600 hover:bg-cyan-700 disabled:opacity-50 text-white text-xs font-bold shadow-sm transition"
                        title="Freeze ONLY this selected plan option (P1, P2, or P3)"
                      >
                        <Lock className="w-3.5 h-3.5" />
                        <span>Freeze Only {planTagById.get(activePrediction._id) || 'Plan'}</span>
                      </button>
                    )}

                    <button
                      type="button"
                      disabled={reviewingId === activePrediction._id}
                      onClick={() => handleAiReview(activePrediction._id)}
                      className="flex items-center space-x-1.5 px-3 py-1.5 rounded-xl bg-violet-600 hover:bg-violet-700 disabled:opacity-50 text-white text-xs font-bold shadow-sm transition"
                    >
                      <Bot className="w-3.5 h-3.5" />
                      <span>{reviewingId === activePrediction._id ? 'Reviewing...' : 'AI Customs Review'}</span>
                    </button>

                    <button
                      type="button"
                      onClick={() => handleDownloadPredictionExcel(activePrediction, 'container_list')}
                      className="flex items-center space-x-1.5 px-3 py-1.5 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold shadow-sm transition"
                      title="Download this single container plan with Receipt Date & Risk Color Coding"
                    >
                      <Download className="w-3.5 h-3.5" />
                      <span>Download {planTagById.get(activePrediction._id) || 'Plan'} (.xlsx)</span>
                    </button>

                    <button
                      type="button"
                      onClick={() => handleDownloadPredictionExcel(activePrediction, 'upload')}
                      className="flex items-center space-x-1.5 px-2.5 py-1.5 rounded-xl border border-slate-300 bg-white hover:bg-slate-100 text-slate-700 text-xs font-bold shadow-xs transition"
                      title="Download in 17-column Official Upload Template format (.xlsx)"
                    >
                      <FileSpreadsheet className="w-3.5 h-3.5" />
                      <span>17-Col Template</span>
                    </button>

                    <button
                      type="button"
                      onClick={() => handleDownloadPredictionExcel(activePrediction, 'detailed')}
                      className="flex items-center space-x-1.5 px-2.5 py-1.5 rounded-xl border border-slate-300 bg-white hover:bg-slate-100 text-slate-700 text-xs font-bold shadow-xs transition"
                      title="Download detailed ML & Customs analysis sheet"
                    >
                      <FileSpreadsheet className="w-3.5 h-3.5" />
                      <span>ML Details</span>
                    </button>

                    <button
                      type="button"
                      onClick={() => handleDeletePrediction(activePrediction._id)}
                      className="p-1.5 rounded-xl border border-slate-200 text-slate-400 hover:text-rose-600 hover:border-rose-200 transition"
                      title="Delete Prediction"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </div>
                </div>

                {/* 40ft Container Utilization Gauges */}
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
                  <div className="bg-white rounded-xl p-3 border border-slate-200">
                    <div className="flex items-center justify-between text-[11px] font-bold text-slate-500 mb-1">
                      <span>Volume (Target 67.7 CBM)</span>
                      <span className="font-mono text-indigo-700">{liveEditedTotals?.cbmPct ?? activePrediction.predictedTotals?.cbmUtilizationPct}%</span>
                    </div>
                    <div className="text-base font-black text-slate-900 font-mono">
                      {liveEditedTotals?.cbm ?? activePrediction.predictedTotals?.totalCbm} / {activePrediction.targetSpecs?.targetCbm || 67.7} CBM
                    </div>
                    <div className="w-full h-2 bg-slate-100 rounded-full mt-1.5 overflow-hidden">
                      <div
                        className="h-full bg-indigo-600 rounded-full"
                        style={{ width: `${Math.min(100, liveEditedTotals?.cbmPct ?? 0)}%` }}
                      />
                    </div>
                  </div>

                  <div className="bg-white rounded-xl p-3 border border-slate-200">
                    <div className="flex items-center justify-between text-[11px] font-bold text-slate-500 mb-1">
                      <span>Cargo Payload (Max 28,750 kg)</span>
                      <span className="font-mono text-emerald-700">{liveEditedTotals?.payloadPct ?? activePrediction.predictedTotals?.payloadUtilizationPct}%</span>
                    </div>
                    <div className="text-base font-black text-slate-900 font-mono">
                      {(liveEditedTotals?.payloadKg ?? activePrediction.predictedTotals?.totalPayloadKg ?? 0).toLocaleString()} kg
                    </div>
                    <div className="w-full h-2 bg-slate-100 rounded-full mt-1.5 overflow-hidden">
                      <div
                        className={`h-full rounded-full ${
                          (liveEditedTotals?.payloadKg ?? 0) > 28000 ? 'bg-amber-500' : 'bg-emerald-600'
                        }`}
                        style={{ width: `${Math.min(100, liveEditedTotals?.payloadPct ?? 0)}%` }}
                      />
                    </div>
                  </div>

                  <div className="bg-white rounded-xl p-3 border border-slate-200">
                    <div className="text-[11px] font-bold text-slate-500 mb-1">Gross Weight (Tare + Cargo)</div>
                    <div className="text-base font-black text-slate-900 font-mono">
                      {(liveEditedTotals?.grossKg ?? activePrediction.predictedTotals?.totalGrossWeightKg ?? 0).toLocaleString()} / 32,500 kg
                    </div>
                    <div className="text-[10px] text-slate-500 mt-1">
                      Tare: {(activePrediction.targetSpecs?.tareWeightKg || 3750).toLocaleString()} kg •{' '}
                      Total CTN: <strong>{(liveEditedTotals?.ctn ?? activePrediction.predictedTotals?.totalCartons ?? 0).toLocaleString()}</strong>
                    </div>
                  </div>

                  <div className="bg-white rounded-xl p-3 border border-slate-200">
                    <div className="flex items-center justify-between text-[11px] font-bold text-slate-500 mb-1">
                      <span>Safe vs Risky Balance (India/China)</span>
                      <span className="px-1.5 py-0.5 rounded bg-emerald-100 text-emerald-800 font-mono text-[10px]">
                        {activePrediction.predictedTotals?.complianceScore || 90}/100
                      </span>
                    </div>
                    <div className="text-xs font-black text-slate-900 font-mono">
                      Safe: <span className="text-emerald-700">{liveEditedTotals?.safeCbmPct ?? activePrediction.predictedTotals?.safeCbmPct ?? 0}%</span>{' '}
                      <span className="text-slate-400">(Req {liveEditedTotals?.requiredSafePct ?? activePrediction.predictedTotals?.requiredSafeCbmPct ?? 70}%)</span>
                    </div>
                    <div className="text-[10px] text-slate-600 mt-1 font-mono">
                      Mod: {liveEditedTotals?.modCbmPct ?? 0}% • Risky: {liveEditedTotals?.riskyTierCbmPct ?? 0}% • Very Risky: {liveEditedTotals?.vrCbmPct ?? 0}%
                    </div>
                  </div>
                </div>

                {/* Warehouse Proportional Risk Allocation, Seasonal Clearance & BIS Requirements */}
                {(activePrediction.warehouseRiskAssessment || activePrediction.bisRequirementsSummary) && (
                  <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
                    {activePrediction.warehouseRiskAssessment && (
                      <div className="bg-white rounded-xl p-3.5 border border-slate-200 space-y-2 text-xs">
                        <div className="flex items-center justify-between gap-2 flex-wrap">
                          <div className="font-black text-slate-800 flex items-center space-x-1.5">
                            <ShieldCheck className="w-4 h-4 text-indigo-600" />
                            <span>Warehouse Inventory Risk vs Container Balance</span>
                          </div>
                          <span
                            className={`px-2 py-0.5 rounded-full text-[10px] font-mono font-black ${
                              activePrediction.warehouseRiskAssessment.monthlyClearanceRegime === 'SMOOTH'
                                ? 'bg-emerald-100 text-emerald-800'
                                : activePrediction.warehouseRiskAssessment.monthlyClearanceRegime === 'STRICT'
                                ? 'bg-rose-100 text-rose-800'
                                : 'bg-amber-100 text-amber-800'
                            }`}
                          >
                            {activePrediction.warehouseRiskAssessment.monthLabel} Clearance:{' '}
                            {activePrediction.warehouseRiskAssessment.monthlyClearanceRegime}
                          </span>
                        </div>
                        <div className="grid grid-cols-4 gap-2 text-[10px] font-mono">
                          <div className="rounded-lg bg-slate-50 border border-slate-200 p-1.5 text-center">
                            <div className="text-slate-500">WH Safe</div>
                            <div className="font-black text-emerald-700">{activePrediction.warehouseRiskAssessment.warehouseSafeCbmPct}%</div>
                            <div className="text-[9px] text-slate-400">{activePrediction.warehouseRiskAssessment.warehouseSafeItemCount} lots</div>
                          </div>
                          <div className="rounded-lg bg-slate-50 border border-slate-200 p-1.5 text-center">
                            <div className="text-slate-500">WH Moderate</div>
                            <div className="font-black text-amber-700">{activePrediction.warehouseRiskAssessment.warehouseModerateCbmPct}%</div>
                            <div className="text-[9px] text-slate-400">{activePrediction.warehouseRiskAssessment.warehouseModerateCount} lots</div>
                          </div>
                          <div className="rounded-lg bg-slate-50 border border-slate-200 p-1.5 text-center">
                            <div className="text-slate-500">WH Risky</div>
                            <div className="font-black text-orange-700">{activePrediction.warehouseRiskAssessment.warehouseRiskyCbmPct}%</div>
                            <div className="text-[9px] text-slate-400">{activePrediction.warehouseRiskAssessment.warehouseRiskyCount} lots</div>
                          </div>
                          <div className="rounded-lg bg-slate-50 border border-slate-200 p-1.5 text-center">
                            <div className="text-slate-500">WH Very Risky</div>
                            <div className="font-black text-rose-700">{activePrediction.warehouseRiskAssessment.warehouseVeryRiskyCbmPct}%</div>
                            <div className="text-[9px] text-slate-400">{activePrediction.warehouseRiskAssessment.warehouseVeryRiskyCount} lots</div>
                          </div>
                        </div>
                        <p className="text-[11px] text-slate-600 leading-snug">
                          {activePrediction.warehouseRiskAssessment.rationale}
                        </p>
                      </div>
                    )}

                    {activePrediction.bisRequirementsSummary && (
                      <div className="bg-white rounded-xl p-3.5 border border-slate-200 space-y-2 text-xs">
                        <div className="flex items-center justify-between gap-2">
                          <div className="font-black text-slate-800 flex items-center space-x-1.5">
                            <ShieldCheck className="w-4 h-4 text-emerald-600" />
                            <span>BIS QCO / CRS &amp; Regulatory Requirements</span>
                          </div>
                          <span className="px-2 py-0.5 rounded bg-slate-900 text-white font-mono text-[10px] font-bold">
                            {activePrediction.bisRequirementsSummary.bisItemCount} BIS Lots ({activePrediction.bisRequirementsSummary.bisCbm} m³ • {activePrediction.bisRequirementsSummary.bisCbmPct}%)
                          </span>
                        </div>
                        {(activePrediction.bisRequirementsSummary.qcoCategories || []).length > 0 && (
                          <div className="space-y-1 max-h-24 overflow-auto">
                            {activePrediction.bisRequirementsSummary.qcoCategories.map((qc: any, idx: number) => (
                              <div key={idx} className="text-[10px] bg-amber-50 border border-amber-200 rounded-lg px-2 py-1 text-amber-950">
                                <strong>{qc.ruleName}</strong> — {qc.count} lot(s), {qc.cbm} m³ ({(qc.receipts || []).join(', ')})
                              </div>
                            ))}
                          </div>
                        )}
                        <div className="space-y-1">
                          {(activePrediction.bisRequirementsSummary.checklist || []).slice(0, 4).map((ck: string, i: number) => (
                            <div key={i} className="text-[10px] text-slate-700 bg-slate-50 px-2 py-1 rounded border border-slate-200">
                              ✓ {ck}
                            </div>
                          ))}
                        </div>
                      </div>
                    )}
                  </div>
                )}

                {/* 3D Container Space Management (GNN Bays + Weight Balance) & Anomaly / RL Telemetry */}
                {(activePrediction.stackingSummary || activePrediction.anomalyReport || activePrediction.rlPolicySummary) && (
                  <div className="grid grid-cols-1 lg:grid-cols-3 gap-3">
                    {activePrediction.stackingSummary && (
                      <div className="lg:col-span-2 bg-white rounded-xl p-3.5 border border-slate-200 space-y-2 text-xs">
                        <div className="flex items-center justify-between flex-wrap gap-2">
                          <div className="font-black text-slate-800 flex items-center space-x-1.5">
                            <Layers className="w-4 h-4 text-indigo-600" />
                            <span>3D Container Space Management (GNN Bays &amp; Axle Balance)</span>
                          </div>
                          <div className="flex items-center space-x-2 text-[10px] font-mono">
                            <span className="px-2 py-0.5 rounded bg-indigo-50 text-indigo-700 font-bold">
                              Axle Balance: {activePrediction.stackingSummary.axleBalanceScore ?? 95}/100
                            </span>
                            <span className="px-2 py-0.5 rounded bg-violet-50 text-violet-700 font-bold">
                              GNN Cohesion: {activePrediction.stackingSummary.gnnSpatialCohesionScore ?? 85}/100
                            </span>
                            <span className="px-2 py-0.5 rounded bg-emerald-50 text-emerald-700 font-bold">
                              Stacking: {activePrediction.stackingSummary.stackingEfficiencyScore ?? 88}/100
                            </span>
                          </div>
                        </div>

                        {activePrediction.stackingSummary.bayBreakdown?.length > 0 && (
                          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                            {activePrediction.stackingSummary.bayBreakdown.map((bay: any) => (
                              <div key={bay.bay} className="bg-slate-50 rounded-lg p-2 border border-slate-200">
                                <div className="flex items-center justify-between text-[10px] font-black text-slate-700">
                                  <span>
                                    Bay {bay.bay} {bay.bay === 1 ? '(Nose)' : bay.bay === 4 ? '(Door)' : ''}
                                  </span>
                                  <span className="text-indigo-700 font-mono">{bay.items} lots</span>
                                </div>
                                <div className="text-xs font-mono font-bold text-slate-900 mt-0.5">
                                  {bay.cbm} m³ • {Math.round(bay.weightKg).toLocaleString()} kg
                                </div>
                              </div>
                            ))}
                          </div>
                        )}

                        <div className="flex flex-wrap gap-2 text-[10px] text-slate-600 pt-1">
                          <span>Floor Heavy: <strong>{activePrediction.stackingSummary.floorHeavyCbm || 0} m³</strong></span>
                          <span>• Lower Dense: <strong>{activePrediction.stackingSummary.lowerDenseCbm || 0} m³</strong></span>
                          <span>• Mid Std: <strong>{activePrediction.stackingSummary.midStandardCbm || 0} m³</strong></span>
                          <span>• Upper Light: <strong>{activePrediction.stackingSummary.upperLightCbm || 0} m³</strong></span>
                          <span>• Top Bulky: <strong>{activePrediction.stackingSummary.topBulkyCbm || 0} m³</strong></span>
                        </div>
                      </div>
                    )}

                    <div className="bg-white rounded-xl p-3.5 border border-slate-200 space-y-2 text-xs">
                      <div className="font-black text-slate-800 flex items-center space-x-1.5">
                        <AlertTriangle className="w-4 h-4 text-amber-600" />
                        <span>Anomaly &amp; RL Policy Signals</span>
                      </div>
                      {activePrediction.rlPolicySummary && (
                        <div className="flex items-center justify-between text-[11px] bg-amber-50/70 px-2.5 py-1.5 rounded-lg border border-amber-200">
                          <span className="font-bold text-amber-900">RL Q-Bonus / Splits</span>
                          <span className="font-mono font-bold text-amber-800">
                            +{activePrediction.rlPolicySummary.rlAvgQBonus} ({activePrediction.rlPolicySummary.partialSplitActionsChosen} splits)
                          </span>
                        </div>
                      )}
                      {activePrediction.anomalyReport?.flaggedCount > 0 ? (
                        <div className="space-y-1 max-h-24 overflow-auto">
                          <div className="text-[11px] font-bold text-rose-700">
                            {activePrediction.anomalyReport.flaggedCount} Anomaly Lot(s) Flagged:
                          </div>
                          {(activePrediction.anomalyReport.flaggedItems || []).slice(0, 4).map((a: any, i: number) => (
                            <div key={i} className="text-[10px] bg-rose-50 text-rose-800 px-2 py-1 rounded border border-rose-200">
                              <strong>#{a.receipt}</strong> ({a.anomalyScore}): {(a.reasons || []).slice(0, 2).join(', ')}
                            </div>
                          ))}
                        </div>
                      ) : (
                        <div className="text-[11px] text-emerald-700 bg-emerald-50 px-2.5 py-1.5 rounded-lg border border-emerald-200">
                          ✓ No dimension/weight/date anomalies detected in this load.
                        </div>
                      )}
                    </div>
                  </div>
                )}

                {/* Customs Compliance & AI Agent Review */}
                {(activePrediction.customsComplianceReport?.recommendations?.length > 0 ||
                  activePrediction.customsComplianceReport?.warnings?.length > 0 ||
                  activePrediction.aiAgentReview) && (
                  <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
                    <div className="bg-white rounded-xl p-3.5 border border-slate-200 space-y-1.5 text-xs">
                      <div className="font-black text-slate-800 flex items-center space-x-1.5">
                        <ShieldCheck className="w-4 h-4 text-emerald-600" />
                        <span>India &amp; China Customs Rules Summary</span>
                      </div>
                      {(activePrediction.customsComplianceReport?.warnings || []).map((w: string, i: number) => (
                        <div key={i} className="text-[11px] text-amber-800 bg-amber-50 px-2.5 py-1 rounded-lg border border-amber-200">
                          ⚠ {w}
                        </div>
                      ))}
                      {(activePrediction.customsComplianceReport?.recommendations || []).map((r: string, i: number) => (
                        <div key={i} className="text-[11px] text-emerald-800 bg-emerald-50 px-2.5 py-1 rounded-lg border border-emerald-200">
                          ✓ {r}
                        </div>
                      ))}
                    </div>

                    {activePrediction.aiAgentReview && (
                      <div className="bg-indigo-50/70 rounded-xl p-3.5 border border-indigo-200 text-xs space-y-1">
                        <div className="font-black text-indigo-900 flex items-center space-x-1.5">
                          <Bot className="w-4 h-4 text-indigo-600" />
                          <span>AI Loading &amp; Customs Advisor Review</span>
                        </div>
                        <pre className="whitespace-pre-wrap font-sans text-[11px] text-slate-700 leading-relaxed max-h-36 overflow-auto">
                          {activePrediction.aiAgentReview}
                        </pre>
                      </div>
                    )}
                  </div>
                )}
              </div>

              {/* Predicted Items Table (Full Warehouse Details) */}
              <div className="overflow-x-auto">
                <table className="w-full text-xs text-left">
                  <thead className="bg-slate-100 text-slate-600 font-bold text-[11px] uppercase">
                    <tr>
                      <th className="p-3">Move / Plan</th>
                      <th className="p-3">FIFO / Date</th>
                      <th className="p-3">Receipt / WH</th>
                      <th className="p-3">Item Name &amp; Use (HSN)</th>
                      <th className="p-3">Marks / Party / Notes</th>
                      <th className="p-3">Type &amp; Customs Rule</th>
                      <th className="p-3 text-right">Planned CTN</th>
                      <th className="p-3 text-right">CBM / Weight</th>
                      <th className="p-3">ML Selection Reason</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {(activePrediction.items || []).map((it: any, rowIdx: number) => {
                      const editKey = `${activePrediction._id}_${it.receiptId}`;
                      const curQty = editedQtyMap[editKey] !== undefined ? editedQtyMap[editKey] : it.plannedQty;
                      const scale = it.plannedQty > 0 ? curQty / it.plannedQty : 0;
                      const curCbm = Math.round(it.plannedCbm * scale * 100) / 100;
                      const curWt = Math.round(it.plannedWeightKg * scale * 10) / 10;

                      return (
                        <tr key={it.receiptId} className="hover:bg-slate-50/80 align-top">
                          <td className="p-3 whitespace-nowrap">
                            <div className="flex items-center gap-1 mb-1">
                              <button
                                type="button"
                                disabled={readOnly || activePrediction.status === 'Confirmed' || rowIdx === 0}
                                onClick={() => handleMoveItemInPlan(activePrediction._id, it.receiptId, 'up')}
                                className="px-1.5 py-0.5 rounded border border-slate-200 bg-white hover:bg-slate-100 disabled:opacity-35 text-[10px] font-bold"
                                title="Move item up"
                              >
                                ↑
                              </button>
                              <button
                                type="button"
                                disabled={readOnly || activePrediction.status === 'Confirmed' || rowIdx === (activePrediction.items || []).length - 1}
                                onClick={() => handleMoveItemInPlan(activePrediction._id, it.receiptId, 'down')}
                                className="px-1.5 py-0.5 rounded border border-slate-200 bg-white hover:bg-slate-100 disabled:opacity-35 text-[10px] font-bold"
                                title="Move item down"
                              >
                                ↓
                              </button>
                            </div>
                            <select
                              disabled={readOnly || activePrediction.status === 'Confirmed'}
                              value={curQty <= 0 ? 'UNALLOCATED' : activePrediction._id}
                              onChange={(e) => handleReassignItemPlan(activePrediction._id, it, e.target.value)}
                              className="px-1.5 py-0.5 rounded border border-indigo-200 bg-indigo-50 text-indigo-900 font-mono text-[10px] font-bold"
                              title="Move item between P1 / P2 / P3 or Unallocated Balance Stock"
                            >
                              {activeBatchPlans.map((bp, bpIdx) => (
                                <option key={bp._id} value={bp._id}>
                                  {bp.optionKey || `P${bpIdx + 1}`}
                                </option>
                              ))}
                              <option value="UNALLOCATED">Not Loaded</option>
                            </select>
                          </td>
                          <td className="p-3 whitespace-nowrap">
                            <div className="font-mono font-bold text-slate-900">FIFO #{it.fifoRank}</div>
                            <div className="text-[11px] text-slate-500 font-mono">{it.date}</div>
                            <div className="text-[10px] text-slate-400">{it.fifoAgeDays}d in WH</div>
                          </td>
                          <td className="p-3 whitespace-nowrap">
                            <div className="font-mono font-black text-indigo-700">#{it.receipt}</div>
                            <span className="inline-block mt-0.5 px-1.5 py-0.5 rounded bg-slate-100 text-slate-700 text-[10px] font-bold">
                              {it.warehouse}
                            </span>
                          </td>
                          <td className="p-3 min-w-[200px]">
                            <div className="font-bold text-slate-900">{it.english || it.commodity}</div>
                            {it.chinese && <div className="text-[11px] text-slate-500">{it.chinese}</div>}
                            <div className="text-[10px] text-indigo-700 font-semibold mt-0.5">
                              {it.itemUse} (HSN {it.hsnCode})
                            </div>
                          </td>
                          <td className="p-3 min-w-[150px]">
                            <div className="font-semibold text-slate-800">
                              {it.mainMarka || '—'} {it.subMarka ? `/ ${it.subMarka}` : ''}
                            </div>
                            <div className="text-[10px] text-slate-500">
                              {it.party || 'General Party'} • {it.packaging || 'Carton'}
                            </div>
                            {(it.remarks || it.notes) && (
                              <div className="text-[10px] text-amber-700 mt-0.5">
                                Note: {it.remarks || it.notes}
                              </div>
                            )}
                          </td>
                          <td className="p-3 min-w-[190px]">
                            <div className="flex items-center space-x-1.5">
                              <span
                                className={`px-1.5 py-0.5 rounded text-[10px] font-black uppercase ${
                                  it.cargoType === 'battery'
                                    ? 'bg-rose-100 text-rose-800'
                                    : it.cargoType === 'copy'
                                    ? 'bg-purple-100 text-purple-800'
                                    : it.cargoType === 'custom'
                                    ? 'bg-amber-100 text-amber-800'
                                    : 'bg-emerald-100 text-emerald-800'
                                }`}
                              >
                                {it.cargoType}
                              </span>
                              <span className="text-[10px] font-mono text-slate-500">
                                Risk {it.riskScore}/100
                              </span>
                            </div>
                            <div className="text-[10px] text-slate-600 mt-1 leading-snug space-y-0.5">
                              <div>
                                <strong className="text-indigo-700">India:</strong> {it.indiaCustomsRule}
                              </div>
                              {it.chinaCustomsRule && (
                                <div className="text-slate-500">
                                  <strong className="text-amber-700">China:</strong> {it.chinaCustomsRule}
                                </div>
                              )}
                            </div>
                            <div className="flex flex-wrap gap-1 mt-1">
                              {it.nlpPredictedRiskClass && (
                                <span className="px-1.5 py-0.5 rounded bg-slate-100 text-slate-700 text-[9px] font-bold">
                                  NLP: {it.nlpPredictedRiskClass}
                                </span>
                              )}
                              {it.anomalyDetected && (
                                <span
                                  className="px-1.5 py-0.5 rounded bg-rose-100 text-rose-800 text-[9px] font-black"
                                  title={(it.anomalyReasons || []).join(' | ')}
                                >
                                  ANOMALY ({it.anomalyScore})
                                </span>
                              )}
                            </div>
                          </td>
                          <td className="p-3 text-right whitespace-nowrap">
                            <div className="flex items-center justify-end space-x-1">
                              <input
                                type="number"
                                min={0}
                                max={it.availableQty}
                                disabled={readOnly || activePrediction.status === 'Confirmed'}
                                value={curQty}
                                onChange={(e) =>
                                  setEditedQtyMap((prev) => ({
                                    ...prev,
                                    [editKey]: Math.max(0, Math.min(it.availableQty, parseInt(e.target.value, 10) || 0)),
                                  }))
                                }
                                className="w-16 px-1.5 py-1 border border-slate-200 rounded text-right font-mono font-bold text-slate-900"
                              />
                              <span className="text-[10px] text-slate-400">/ {it.availableQty}</span>
                            </div>
                            {curQty < it.availableQty && (
                              <span className="inline-block mt-1 px-1.5 py-0.5 rounded bg-amber-100 text-amber-800 text-[9px] font-black">
                                PARTIAL SPLIT ({Math.round((curQty / Math.max(1, it.availableQty)) * 100)}%)
                              </span>
                            )}
                          </td>
                          <td className="p-3 text-right font-mono whitespace-nowrap">
                            <div className="font-bold text-indigo-700">{curCbm} m³</div>
                            <div className="text-[11px] text-slate-700">{curWt.toLocaleString()} kg</div>
                            <div className="text-[10px] text-slate-400">{it.densityKgPerCbm} kg/m³</div>
                          </td>
                          <td className="p-3 min-w-[200px] text-[11px] text-slate-600">
                            <div>{it.selectionReason}</div>
                            {(it.spatialPlacement || it.stackingZone) && (
                              <div className="flex flex-wrap gap-1 mt-1">
                                {it.spatialPlacement && (
                                  <span className="px-1.5 py-0.5 rounded bg-indigo-50 text-indigo-800 font-mono text-[9px] font-bold">
                                    Bay {it.spatialPlacement.bay} • {it.spatialPlacement.layer} • {it.spatialPlacement.side}
                                  </span>
                                )}
                                {it.stackingZone && (
                                  <span className="px-1.5 py-0.5 rounded bg-violet-50 text-violet-800 text-[9px] font-bold">
                                    {it.stackingZone}
                                  </span>
                                )}
                              </div>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>

              {/* Action Footer: Apply to DB + Manual Feedback Match */}
              <div className="p-4 bg-slate-50 border-t border-slate-200 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
                {!readOnly && canApplyToDb && activePrediction.status !== 'Confirmed' ? (
                  <div className="flex flex-wrap items-center gap-2">
                    <input
                      type="text"
                      placeholder={`Container Alias (e.g. ${suggestedNextContainerAlias})`}
                      value={applyAliasMap[activePrediction._id] ?? ''}
                      onChange={(e) =>
                        setApplyAliasMap((prev) => ({ ...prev, [activePrediction._id]: e.target.value.toUpperCase() }))
                      }
                      className="px-3 py-2 rounded-xl border border-slate-300 text-xs font-mono font-bold text-slate-900 w-48"
                    />
                    <button
                      type="button"
                      onClick={() =>
                        setApplyAliasMap((prev) => ({ ...prev, [activePrediction._id]: suggestedNextContainerAlias }))
                      }
                      className="px-2.5 py-2 rounded-xl border border-indigo-200 bg-indigo-50 hover:bg-indigo-100 text-indigo-700 text-[11px] font-bold transition"
                      title="Fill next available container alias"
                    >
                      Use {suggestedNextContainerAlias}
                    </button>
                    <input
                      type="date"
                      value={applyDateMap[activePrediction._id] ?? new Date().toISOString().slice(0, 10)}
                      onChange={(e) =>
                        setApplyDateMap((prev) => ({ ...prev, [activePrediction._id]: e.target.value }))
                      }
                      className="px-3 py-2 rounded-xl border border-slate-300 text-xs font-mono text-slate-800"
                    />
                    <button
                      type="button"
                      disabled={applyingId === activePrediction._id}
                      onClick={() => handleConfirmApply(activePrediction)}
                      className="flex items-center space-x-1.5 px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white text-xs font-black shadow transition"
                    >
                      <CheckCircle2 className="w-4 h-4" />
                      <span>
                        {applyingId === activePrediction._id
                          ? 'Uploading to Loading List...'
                          : 'Confirm & Upload to Loading List'}
                      </span>
                    </button>
                  </div>
                ) : activePrediction.status === 'Confirmed' && onOpenPlansTab ? (
                  <div className="flex items-center space-x-2">
                    <span className="text-xs font-bold text-emerald-700">
                      ✓ Uploaded to Loading List as {activePrediction.appliedContainer}
                    </span>
                    <button
                      type="button"
                      onClick={onOpenPlansTab}
                      className="px-3 py-1.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold shadow-sm transition"
                    >
                      Open Loading Plans Tab
                    </button>
                  </div>
                ) : null}

                <div className="flex flex-wrap items-center gap-2">
                  <select
                    value={manualMatchContMap[activePrediction._id] ?? ''}
                    onChange={(e) =>
                      setManualMatchContMap((prev) => ({ ...prev, [activePrediction._id]: e.target.value }))
                    }
                    className="px-3 py-2 rounded-xl border border-slate-300 text-xs font-bold text-slate-800 bg-white"
                  >
                    <option value="">Auto-Match or Pick DB Container...</option>
                    {recentContainers.map((c) => (
                      <option key={c.container} value={c.container}>
                        {c.container} ({c.warehouse} | {c.loadingDate || 'Draft'} | {c.shipmentCount} items)
                      </option>
                    ))}
                  </select>
                  <button
                    type="button"
                    disabled={matching}
                    onClick={() =>
                      handleMatchFeedback(
                        activePrediction._id,
                        manualMatchContMap[activePrediction._id] || undefined
                      )
                    }
                    className="flex items-center space-x-1.5 px-3.5 py-2 rounded-xl bg-slate-800 hover:bg-slate-900 disabled:opacity-50 text-white text-xs font-bold transition"
                  >
                    <GitCompare className="w-3.5 h-3.5" />
                    <span>Match &amp; Calibrate ML</span>
                  </button>
                </div>
              </div>

              {/* Closed-Loop Feedback Comparison Report */}
              {activePrediction.feedbackMatch && (
                <div className="p-4 bg-emerald-50/70 border-t border-emerald-200 space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h5 className="text-xs font-black text-emerald-900 flex items-center space-x-1.5">
                      <GitCompare className="w-4 h-4 text-emerald-700" />
                      <span>
                        Closed-Loop Match Report: {activePrediction.suggestedPlanAlias} ↔{' '}
                        {activePrediction.feedbackMatch.matchedContainer}
                      </span>
                    </h5>
                    <div className="flex items-center space-x-3 text-xs font-mono font-bold">
                      <span className="text-emerald-800">F1: {activePrediction.feedbackMatch.receiptF1}%</span>
                      <span className="text-indigo-800">Qty Acc: {activePrediction.feedbackMatch.quantityMatchPct}%</span>
                      <span className="text-slate-800">
                        CBM Diff: {activePrediction.feedbackMatch.cbmDiff >= 0 ? '+' : ''}
                        {activePrediction.feedbackMatch.cbmDiff}
                      </span>
                      <span className="px-2 py-0.5 rounded-full bg-emerald-600 text-white">
                        Overall {activePrediction.feedbackMatch.overallAccuracyPct}%
                      </span>
                    </div>
                  </div>

                  <div className="grid grid-cols-1 md:grid-cols-3 gap-3 text-[11px]">
                    <div className="bg-white rounded-xl p-2.5 border border-emerald-200">
                      <div className="font-bold text-slate-700 mb-1">
                        Split Quantity Differences ({activePrediction.feedbackMatch.splitDiffs?.length || 0})
                      </div>
                      {(activePrediction.feedbackMatch.splitDiffs || []).slice(0, 5).map((sd: any, idx: number) => (
                        <div key={idx} className="text-slate-600">
                          #{sd.receipt}: Pred {sd.predictedQty} vs Actual {sd.actualQty}
                        </div>
                      ))}
                      {(!activePrediction.feedbackMatch.splitDiffs || activePrediction.feedbackMatch.splitDiffs.length === 0) && (
                        <div className="text-emerald-700">Exact CTN quantities matched!</div>
                      )}
                    </div>

                    <div className="bg-white rounded-xl p-2.5 border border-emerald-200">
                      <div className="font-bold text-slate-700 mb-1">
                        User Added (ML Missed: {activePrediction.feedbackMatch.missedReceipts?.length || 0})
                      </div>
                      {(activePrediction.feedbackMatch.missedReceipts || []).slice(0, 5).map((m: any, idx: number) => (
                        <div key={idx} className="text-slate-600">
                          #{m.receipt} ({m.commodity}) — {m.actualQty} CTN
                        </div>
                      ))}
                    </div>

                    <div className="bg-white rounded-xl p-2.5 border border-emerald-200">
                      <div className="font-bold text-slate-700 mb-1">
                        ML Calibration Learned ({activePrediction.feedbackMatch.learnedAdjustments?.length || 0})
                      </div>
                      {(activePrediction.feedbackMatch.learnedAdjustments || []).slice(0, 5).map((adj: string, idx: number) => (
                        <div key={idx} className="text-emerald-800">• {adj}</div>
                      ))}
                    </div>
                  </div>
                </div>
              )}

              {/* Deferred Items Summary */}
              {activePrediction.deferredItemsSummary?.length > 0 && (
                <div className="p-4 bg-white border-t border-slate-100">
                  <div className="text-xs font-bold text-slate-700 mb-2">
                    Top Warehouse Stock Deferred to Next Container ({activePrediction.deferredItemsSummary.length} shown)
                  </div>
                  <div className="flex flex-wrap gap-2">
                    {activePrediction.deferredItemsSummary.slice(0, 8).map((d: any, idx: number) => (
                      <div
                        key={idx}
                        className="px-2.5 py-1.5 rounded-lg bg-slate-50 border border-slate-200 text-[11px] text-slate-600"
                      >
                        <strong className="font-mono text-slate-800">#{d.receipt}</strong> ({d.warehouse}) • {d.commodity} •{' '}
                        {d.remainingQty} CTN ({d.remainingCbm} m³) — <span className="text-amber-700">{d.reason}</span>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* 5. Trained Historical Loading Plans & Dataset (View, Review & Download) */}
      <div className="bg-white rounded-2xl border border-slate-200 p-5 shadow-sm space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <h4 className="text-sm font-black text-slate-900 flex items-center space-x-2">
              <FileSpreadsheet className="w-4 h-4 text-emerald-600" />
              <span>
                Trained Historical Loading Plans &amp; Dataset (
                {modelState?.historicalContainersAnalyzed || recentContainers.length || 0} Plans &bull;{' '}
                {modelState?.historicalShipmentsAnalyzed || 0} Shipments)
              </span>
            </h4>
            <p className="text-[11px] text-slate-500">
              View, review item-level manifests, and download Excel sheets for the historical loading plans used to train the ML model.
            </p>
          </div>
          <div className="flex items-center flex-wrap gap-2">
            <button
              type="button"
              onClick={handleDownloadTrainedDatasetSummaryExcel}
              className="flex items-center space-x-1.5 px-3 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold shadow-sm transition"
            >
              <Download className="w-3.5 h-3.5" />
              <span>Download Trained Summary (.xlsx)</span>
            </button>
            <button
              type="button"
              onClick={() => {
                const next = !showTrainedDataset;
                setShowTrainedDataset(next);
                if (next && trainedContainers.length === 0) {
                  fetchTrainedHistory(1, trainedSearch);
                }
              }}
              className="flex items-center space-x-1.5 px-3.5 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 text-white text-xs font-bold shadow-sm transition"
            >
              <Boxes className="w-3.5 h-3.5" />
              <span>{showTrainedDataset ? 'Hide Trained Plans' : 'Browse & Review Trained Plans'}</span>
            </button>
          </div>
        </div>

        {showTrainedDataset && (
          <div className="space-y-4 pt-2 border-t border-slate-100">
            <div className="flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-2">
              <div className="flex items-center space-x-2 flex-1 max-w-md">
                <input
                  type="text"
                  value={trainedSearch}
                  onChange={(e) => setTrainedSearch(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') fetchTrainedHistory(1, trainedSearch);
                  }}
                  placeholder="Search container alias, number, warehouse..."
                  className="w-full px-3 py-1.5 rounded-xl border border-slate-200 text-xs font-medium text-slate-800"
                />
                <button
                  type="button"
                  onClick={() => fetchTrainedHistory(1, trainedSearch)}
                  disabled={trainedLoading}
                  className="px-3 py-1.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold"
                >
                  Search
                </button>
              </div>
              {trainedPagination && (
                <div className="flex items-center space-x-2 text-xs text-slate-600">
                  <span>
                    Page <strong>{trainedPagination.page}</strong> of <strong>{trainedPagination.totalPages}</strong> (
                    {trainedPagination.totalCount} trained plans)
                  </span>
                  <button
                    type="button"
                    disabled={trainedLoading || trainedPagination.page <= 1}
                    onClick={() => fetchTrainedHistory(trainedPagination.page - 1, trainedSearch)}
                    className="px-2.5 py-1 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 font-bold disabled:opacity-40"
                  >
                    Prev
                  </button>
                  <button
                    type="button"
                    disabled={trainedLoading || !trainedPagination.hasMore}
                    onClick={() => fetchTrainedHistory(trainedPagination.page + 1, trainedSearch)}
                    className="px-2.5 py-1 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 font-bold disabled:opacity-40"
                  >
                    Next
                  </button>
                </div>
              )}
            </div>

            {trainedLoading ? (
              <div className="p-6 text-center text-xs text-slate-500">Loading trained loading plans...</div>
            ) : (
              <div className="overflow-x-auto border border-slate-200 rounded-xl">
                <table className="w-full text-xs text-left">
                  <thead className="bg-slate-100 text-slate-600 font-bold text-[11px] uppercase">
                    <tr>
                      <th className="p-2.5">Container Alias</th>
                      <th className="p-2.5">Carrier No.</th>
                      <th className="p-2.5">Warehouse</th>
                      <th className="p-2.5">Loading Date</th>
                      <th className="p-2.5 text-right">Items / CTN</th>
                      <th className="p-2.5 text-right">CBM / Weight</th>
                      <th className="p-2.5 text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {trainedContainers.map((c: any) => (
                      <tr key={c.container} className="hover:bg-slate-50">
                        <td className="p-2.5 font-mono font-black text-indigo-700">{c.container}</td>
                        <td className="p-2.5 font-mono text-slate-600">{c.containerNumber || '—'}</td>
                        <td className="p-2.5">
                          <span className="font-bold text-slate-800">{c.warehouse || '—'}</span>
                          <span className="ml-1.5 text-[10px] text-slate-400">
                            ({c.warehouseGroup === 'YIWU_GROUP' ? 'Yiwu' : c.warehouseGroup === 'GUANGZHOU_GROUP' ? 'GZ' : 'Other'})
                          </span>
                        </td>
                        <td className="p-2.5 font-mono text-slate-600">{c.loadingDate || '—'}</td>
                        <td className="p-2.5 text-right font-mono">
                          {c.shipmentCount} lots / {Number(c.totalQuantity || 0).toLocaleString()} CTN
                        </td>
                        <td className="p-2.5 text-right font-mono">
                          {c.totalVolume ? `${c.totalVolume} m³` : '—'} / {c.totalWeight ? `${c.totalWeight} kg` : '—'}
                        </td>
                        <td className="p-2.5 text-right whitespace-nowrap space-x-1.5">
                          <button
                            type="button"
                            disabled={reviewingTrainedAlias === c.container}
                            onClick={() => handleReviewTrainedPlan(c.container)}
                            className="px-2.5 py-1 rounded-lg bg-indigo-50 hover:bg-indigo-100 text-indigo-700 font-bold text-[11px] transition"
                          >
                            {reviewingTrainedAlias === c.container ? 'Loading...' : 'Review'}
                          </button>
                          <button
                            type="button"
                            onClick={() => handleDownloadTrainedPlanExcel(c.container)}
                            className="px-2.5 py-1 rounded-lg bg-blue-600 hover:bg-blue-700 text-white font-bold text-[11px] transition inline-flex items-center space-x-1"
                          >
                            <Download className="w-3 h-3" />
                            <span>Excel</span>
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}

            {reviewedTrainedPlan && (
              <div className="bg-slate-50 rounded-2xl border border-indigo-200 p-4 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h5 className="text-sm font-black text-slate-900 font-mono">
                      Trained Plan Review: {reviewedTrainedPlan.container}{' '}
                      {reviewedTrainedPlan.containerNumber ? `(${reviewedTrainedPlan.containerNumber})` : ''}
                    </h5>
                    <p className="text-[11px] text-slate-600">
                      {reviewedTrainedPlan.groupLabel} &bull; {reviewedTrainedPlan.itemCount} items &bull;{' '}
                      <strong>{reviewedTrainedPlan.totalCartons} CTN</strong> &bull;{' '}
                      <strong>{reviewedTrainedPlan.totalCbm} CBM</strong> &bull;{' '}
                      <strong>{reviewedTrainedPlan.totalWeightKg?.toLocaleString()} kg</strong> &bull;{' '}
                      Splits: <strong>{reviewedTrainedPlan.splitCount}</strong> &bull; Risky Lots:{' '}
                      <strong>{reviewedTrainedPlan.riskyCount}</strong>
                    </p>
                  </div>
                  <div className="flex items-center space-x-2">
                    <button
                      type="button"
                      onClick={() => handleDownloadTrainedPlanExcel(reviewedTrainedPlan.container)}
                      className="flex items-center space-x-1 px-3 py-1.5 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold"
                    >
                      <Download className="w-3.5 h-3.5" />
                      <span>Download Plan Excel</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setReviewedTrainedPlan(null)}
                      className="px-2.5 py-1.5 rounded-xl border border-slate-300 bg-white text-xs font-bold text-slate-600 hover:bg-slate-100"
                    >
                      Close
                    </button>
                  </div>
                </div>

                <div className="max-h-80 overflow-auto border border-slate-200 rounded-xl bg-white">
                  <table className="w-full text-[11px] text-left">
                    <thead className="bg-slate-100 text-slate-600 font-bold sticky top-0">
                      <tr>
                        <th className="p-2">#</th>
                        <th className="p-2">Receipt / Date</th>
                        <th className="p-2">WH / Marka</th>
                        <th className="p-2">Item Name &amp; HSN</th>
                        <th className="p-2">Customs Risk</th>
                        <th className="p-2 text-right">Loaded / Orig CTN</th>
                        <th className="p-2 text-right">CBM / KG</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {(reviewedTrainedPlan.items || []).map((it: any) => (
                        <tr key={`${it.receipt}_${it.sNo}`} className="hover:bg-slate-50">
                          <td className="p-2 font-mono text-slate-400">{it.sNo}</td>
                          <td className="p-2 font-mono">
                            <div className="font-bold text-indigo-700">#{it.receipt}</div>
                            <div className="text-[10px] text-slate-400">{it.date || '—'}</div>
                          </td>
                          <td className="p-2">
                            <div className="font-bold text-slate-800">{it.warehouse}</div>
                            <div className="text-[10px] text-slate-500">{it.mainMarka || '—'}</div>
                          </td>
                          <td className="p-2">
                            <div className="font-semibold text-slate-900">{it.commodity}</div>
                            <div className="text-[10px] text-slate-500">
                              {it.itemUse} &bull; HSN {it.hsnCode}
                            </div>
                          </td>
                          <td className="p-2">
                            <span
                              className={`px-1.5 py-0.5 rounded text-[10px] font-bold uppercase ${
                                it.cargoType === 'battery'
                                  ? 'bg-rose-100 text-rose-800'
                                  : it.cargoType === 'copy'
                                  ? 'bg-purple-100 text-purple-800'
                                  : it.cargoType === 'custom'
                                  ? 'bg-amber-100 text-amber-800'
                                  : 'bg-emerald-100 text-emerald-800'
                              }`}
                            >
                              {it.cargoType} ({it.riskScore})
                            </span>
                          </td>
                          <td className="p-2 text-right font-mono">
                            <strong>{it.quantity}</strong> / {it.originalTotalQuantity}
                            {it.isSplit && (
                              <span className="ml-1 px-1 py-0.5 rounded bg-amber-100 text-amber-800 text-[9px] font-bold">
                                SPLIT
                              </span>
                            )}
                          </td>
                          <td className="p-2 text-right font-mono whitespace-nowrap">
                            {it.cbm} m³ / {it.weightKg} kg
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
      </div>

      {/* Recent Closed-Loop Match History */}
      {fbLogs.length > 0 && (
        <div className="bg-white rounded-2xl border border-slate-200 p-4 shadow-sm">
          <h4 className="text-xs font-black text-slate-800 uppercase tracking-wider mb-2">
            Recent Closed-Loop Learning History (Predicted ↔ Actual Confirmed DB)
          </h4>
          <div className="space-y-1.5 text-xs">
            {fbLogs.slice(0, 5).map((l: any, idx: number) => (
              <div key={idx} className="flex items-center justify-between px-3 py-2 rounded-xl bg-slate-50 border border-slate-100">
                <div>
                  <strong className="font-mono text-indigo-700">{l.predictedAlias}</strong> ↔{' '}
                  <strong className="font-mono text-emerald-700">{l.actualContainer}</strong>{' '}
                  <span className="text-slate-500">({l.warehouseGroup})</span>
                </div>
                <div className="text-slate-600 font-mono text-[11px]">{l.notes}</div>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
