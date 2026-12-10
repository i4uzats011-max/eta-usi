'use client';

import React, { useState } from 'react';
import { AlertTriangle, HelpCircle, Sparkles } from 'lucide-react';

export interface MlRulerParameters {
  spaceWeightRatioPct: number;       // 25..80 (e.g. 40 => 60C/40W)
  fifoSpeedPriorityPct: number;      // 35..95
  riskCapPct: number;                // 8..98
  fastCustomerPct: number;           // 8..85
  spaceUtilizationPct: number;       // 32..106 (% of 68 CBM)
  weightUtilizationPct: number;      // 12..98 (% of 28 Ton)
  targetDensityKgPerCbm: number;     // 62..502 kg/m³
}

export interface RulerStatBenchmarks {
  min: number;
  mean: number;
  median: number;
  mode: number;
  max: number;
  stdDev: number;
}

export interface HistoricalBenchmarkProfile {
  containersAnalyzed: number;
  receiptsAnalyzed: number;
  avgCbm: number;
  avgWeightKg: number;
  avgDensityKgPerCbm: number;
  avgRiskPct: number;
  avgFifoDays: number;
}

interface MlParameterRulerScalesProps {
  value: MlRulerParameters;
  onChange: (next: MlRulerParameters) => void;
  onApplyBestPlan: (bestParams: MlRulerParameters) => void;
  onApplyCurrentParams?: (currentParams: MlRulerParameters) => void;
  benchmarks?: Partial<HistoricalBenchmarkProfile>;
  generating?: boolean;
}

type PresetMode = 'min' | 'mean' | 'median' | 'mode' | 'max';

interface SingleCardProps {
  title: string;
  helpText: string;
  value: number;
  scaleMin: number;
  scaleMax: number;
  step: number;
  unit: string;
  stats: RulerStatBenchmarks;
  isRiskReverse?: boolean;
  displayValue?: string;
  onChange: (val: number) => void;
}

function RulerScaleCard({
  title,
  helpText,
  value,
  scaleMin,
  scaleMax,
  step,
  unit,
  stats,
  isRiskReverse = false,
  displayValue,
  onChange,
}: SingleCardProps) {
  const [showHelp, setShowHelp] = useState(false);
  const span = Math.max(0.0001, scaleMax - scaleMin);
  const toPct = (v: number) => Math.max(0, Math.min(100, ((v - scaleMin) / span) * 100));

  const curPos = toPct(value);
  const avgPos = toPct(stats.mean);
  const medPos = toPct(stats.median);
  const modePos = toPct(stats.mode);
  const minPos = toPct(stats.min);
  const maxPos = toPct(stats.max);
  const bandLeft = toPct(stats.mean - Math.max(0.5, stats.stdDev));
  const bandRight = toPct(stats.mean + Math.max(0.5, stats.stdDev));

  const deltaAvg = Math.round((value - stats.mean) * 10) / 10;
  const effStd = Math.max(unit === '%' ? 5 : 10, stats.stdDev);
  const zScore = Math.round((Math.abs(value - stats.mean) / effStd) * 100) / 100;
  const errFitPct = Math.max(0, Math.min(100, Math.round((1 - Math.min(2, zScore) / 2) * 100)));

  let cardTone = 'bg-slate-950 border-slate-800';
  let badgeTone = 'bg-slate-800 text-slate-200 border-slate-700';
  let statusText = 'Custom Setting';

  if (isRiskReverse) {
    if (value <= stats.mean + 0.5) {
      cardTone = 'bg-slate-950 border-emerald-500 ring-1 ring-emerald-500/35';
      badgeTone = 'bg-emerald-500/20 text-emerald-300 border-emerald-500/40';
      statusText = '✓ Safe ≤ Hist Avg';
    } else if (value <= stats.mean + effStd) {
      cardTone = 'bg-slate-950 border-amber-500 ring-1 ring-amber-500/35';
      badgeTone = 'bg-amber-500/20 text-amber-300 border-amber-500/40';
      statusText = `⚠ +${deltaAvg}${unit} Above Avg Risk`;
    } else {
      cardTone = 'bg-slate-950 border-rose-500 ring-1 ring-rose-500/50';
      badgeTone = 'bg-rose-500/25 text-rose-300 border-rose-500/40';
      statusText = `High Risk (+${deltaAvg}${unit})`;
    }
  } else if (Math.abs(value - stats.mean) <= Math.max(2, effStd * 0.25)) {
    cardTone = 'bg-slate-950 border-emerald-500 ring-1 ring-emerald-500/35';
    badgeTone = 'bg-emerald-500/20 text-emerald-300 border-emerald-500/40';
    statusText = `✓ Near Mean (${errFitPct}% σ Fit)`;
  } else if (Math.abs(value - stats.mode) <= Math.max(2, effStd * 0.2)) {
    cardTone = 'bg-slate-950 border-cyan-400 ring-1 ring-cyan-400/35';
    badgeTone = 'bg-cyan-500/20 text-cyan-300 border-cyan-400/40';
    statusText = '★ Near Mode Peak';
  } else if (zScore <= 1.0) {
    cardTone = 'bg-slate-950 border-sky-500/80 ring-1 ring-sky-500/30';
    badgeTone = 'bg-sky-500/20 text-sky-300 border-sky-500/40';
    statusText = `Within ±1σ (${deltaAvg >= 0 ? '+' : ''}${deltaAvg}${unit})`;
  } else {
    cardTone = 'bg-slate-950 border-amber-500 ring-1 ring-amber-500/35';
    badgeTone = 'bg-amber-500/20 text-amber-300 border-amber-500/40';
    statusText = `Divergence (${zScore}σ)`;
  }

  const presets: Array<{ key: PresetMode; label: string; target: number }> = [
    { key: 'min', label: `Min ${stats.min}${unit}`, target: stats.min },
    { key: 'mean', label: `Mean ${stats.mean}${unit}`, target: stats.mean },
    { key: 'median', label: `Med ${stats.median}${unit}`, target: stats.median },
    { key: 'mode', label: `Mode ${stats.mode}${unit}`, target: stats.mode },
    { key: 'max', label: `Max ${stats.max}${unit}`, target: stats.max },
  ];

  return (
    <div className={`rounded-xl p-3 border text-white transition-all flex flex-col justify-between space-y-2 ${cardTone}`}>
      <div className="space-y-2">
        <div className="flex items-center justify-between gap-1">
          <span className="text-[11px] font-black text-white truncate">{title}</span>
          <button
            type="button"
            onClick={() => setShowHelp((s) => !s)}
            className="px-1.5 py-0.5 rounded bg-slate-900 border border-slate-700 text-slate-300 hover:text-white text-[9px] font-bold flex items-center gap-0.5 shrink-0"
          >
            <HelpCircle className="w-2.5 h-2.5" />
            Help
          </button>
        </div>

        {showHelp && (
          <div className="text-[10px] text-slate-300 bg-slate-900 border border-slate-700 rounded-lg px-2 py-1.5">
            {helpText}
          </div>
        )}

        <div className="flex items-center justify-between gap-2">
          <span className={`px-2 py-0.5 rounded-md border text-[9px] font-mono font-bold truncate ${badgeTone}`}>
            {statusText}
          </span>
          <div className="flex items-center gap-1 shrink-0">
            <button
              type="button"
              onClick={() => onChange(Math.max(scaleMin, Math.round((value - step) * 100) / 100))}
              className="w-5 h-5 rounded bg-slate-800 hover:bg-slate-700 border border-slate-700 text-xs font-black flex items-center justify-center"
            >
              −
            </button>
            {displayValue ? (
              <div className="flex items-center gap-1">
                <input
                  type="number"
                  min={scaleMin}
                  max={scaleMax}
                  step={step}
                  value={value}
                  onChange={(e) => {
                    const n = parseFloat(e.target.value);
                    if (Number.isFinite(n)) onChange(Math.max(scaleMin, Math.min(scaleMax, n)));
                  }}
                  className="w-11 px-1 py-0.5 rounded bg-slate-900 border border-slate-700 text-center text-[11px] font-mono font-black text-white focus:outline-none focus:border-emerald-400"
                  title={`Type exact value (${scaleMin}–${scaleMax})`}
                />
                <span className="text-[10px] font-mono font-bold text-emerald-300 whitespace-nowrap">
                  {displayValue}
                </span>
              </div>
            ) : (
              <div className="flex items-center">
                <input
                  type="number"
                  min={scaleMin}
                  max={scaleMax}
                  step={step}
                  value={value}
                  onChange={(e) => {
                    const n = parseFloat(e.target.value);
                    if (Number.isFinite(n)) onChange(Math.max(scaleMin, Math.min(scaleMax, n)));
                  }}
                  className="w-12 px-1 py-0.5 rounded bg-slate-900 border border-slate-700 text-center text-[11px] font-mono font-black text-white focus:outline-none focus:border-emerald-400"
                  title={`Type exact value (${scaleMin}–${scaleMax})`}
                />
                <span className="text-[10px] font-mono font-bold text-slate-300 ml-0.5 whitespace-nowrap">{unit}</span>
              </div>
            )}
            <button
              type="button"
              onClick={() => onChange(Math.min(scaleMax, Math.round((value + step) * 100) / 100))}
              className="w-5 h-5 rounded bg-slate-800 hover:bg-slate-700 border border-slate-700 text-xs font-black flex items-center justify-center"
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
          onChange={(e) => onChange(Number(e.target.value))}
          className="w-full h-1.5 rounded-lg appearance-none bg-slate-800 accent-white cursor-pointer"
        />

        {/* Historical Proximity Ruler Track (μ ± σ band + D/★/M markers) */}
        <div className="relative h-6 rounded bg-slate-900 border border-slate-800 overflow-hidden select-none">
          <div
            className="absolute top-0 bottom-0 bg-emerald-500/20 border-x border-emerald-500/40"
            style={{ left: `${bandLeft}%`, width: `${Math.max(2, bandRight - bandLeft)}%` }}
            title="Historical Mean ± 1σ Safe Band"
          />
          <span
            className="absolute top-0.5 -ml-1 text-[8px] font-black text-amber-400 leading-none"
            style={{ left: `${minPos}%` }}
            title={`Min ${stats.min}${unit}`}
          >
            ▪
          </span>
          <span
            className="absolute top-0.5 -ml-1 text-[8px] font-black text-rose-400 leading-none"
            style={{ left: `${maxPos}%` }}
            title={`Max ${stats.max}${unit}`}
          >
            M
          </span>
          <span
            className="absolute bottom-0.5 -ml-1 text-[8px] font-black text-sky-300 leading-none"
            style={{ left: `${medPos}%` }}
            title={`Median ${stats.median}${unit}`}
          >
            D
          </span>
          <span
            className="absolute top-0.5 -ml-1 text-[9px] font-black text-cyan-300 leading-none"
            style={{ left: `${modePos}%` }}
            title={`Mode ${stats.mode}${unit}`}
          >
            ★
          </span>
          <div className="absolute top-0 bottom-0 w-0.5 bg-emerald-400/70" style={{ left: `${avgPos}%` }} title={`Mean ${stats.mean}${unit}`} />
          <div
            className="absolute top-1 bottom-1 w-2 -ml-1 rounded-sm bg-emerald-400 border border-slate-950 shadow"
            style={{ left: `${curPos}%` }}
            title={`Current ${value}${unit}`}
          />
        </div>

        <div className="flex items-center justify-between text-[9px] font-mono text-slate-400">
          <span>Avg Δ: {deltaAvg >= 0 ? `+${deltaAvg}` : deltaAvg}{unit}</span>
          <span>σ Err Fit: {errFitPct}% ({zScore}σ)</span>
          <span>Min{Math.round(value - stats.min) >= 0 ? '+' : ''}{Math.round(value - stats.min)} / Max{Math.round(value - stats.max)}</span>
        </div>
      </div>

      {/* Preset Chips */}
      <div className="flex flex-wrap gap-1 pt-1">
        {presets.map((p) => {
          const isActive = Math.abs(value - p.target) <= Math.max(step * 0.6, 0.5);
          return (
            <button
              key={p.key}
              type="button"
              onClick={() => onChange(p.target)}
              className={`px-1.5 py-0.5 rounded text-[9px] font-mono font-bold border transition ${
                isActive
                  ? 'bg-white text-slate-950 border-white'
                  : 'bg-slate-900 text-slate-300 border-slate-700 hover:bg-slate-800'
              }`}
            >
              {p.label}
            </button>
          );
        })}
      </div>
    </div>
  );
}

export default function MlParameterRulerScales({
  value,
  onChange,
  onApplyBestPlan,
  onApplyCurrentParams,
  benchmarks,
  generating = false,
}: MlParameterRulerScalesProps) {
  const [activeTopPreset, setActiveTopPreset] = useState<PresetMode | 'best'>('mean');

  const rawAvgCbm = benchmarks?.avgCbm && benchmarks.avgCbm > 20 ? benchmarks.avgCbm : 65.8;
  const avgCbm = Math.round(Math.min(72.0, Math.max(25.0, rawAvgCbm)) * 10) / 10;
  const avgSpacePct = Math.max(60, Math.min(102, Math.round((avgCbm / 68.0) * 100)));
  const avgWtKg = benchmarks?.avgWeightKg && benchmarks.avgWeightKg > 3000 ? Math.round(benchmarks.avgWeightKg) : 16600;
  const avgWtPct = Math.max(25, Math.min(95, Math.round((avgWtKg / 28000) * 100)));
  const avgDensity = benchmarks?.avgDensityKgPerCbm && benchmarks.avgDensityKgPerCbm > 60 ? Math.round(benchmarks.avgDensityKgPerCbm) : 253;
  const avgRiskPct = benchmarks?.avgRiskPct && benchmarks.avgRiskPct > 5 ? Math.round(benchmarks.avgRiskPct) : 22;
  const containersAnalyzed = benchmarks?.containersAnalyzed ?? 0;

  const STAT_MAP = {
    spaceWeightRatioPct: { min: 25, mean: 40, median: 40, mode: 40, max: 80, stdDev: 10 },
    fifoSpeedPriorityPct: { min: 35, mean: 70, median: 65, mode: 80, max: 95, stdDev: 12 },
    riskCapPct: { min: 8, mean: avgRiskPct, median: Math.max(10, avgRiskPct - 4), mode: Math.max(12, avgRiskPct - 2), max: 45, stdDev: 8 },
    fastCustomerPct: { min: 8, mean: 35, median: 35, mode: 15, max: 85, stdDev: 14 },
    spaceUtilizationPct: { min: 70, mean: Math.max(96, avgSpacePct), median: 99, mode: 100, max: 102, stdDev: 4 },
    weightUtilizationPct: { min: 25, mean: avgWtPct, median: Math.min(92, avgWtPct + 4), mode: Math.min(92, avgWtPct + 6), max: 98, stdDev: 14 },
    targetDensityKgPerCbm: { min: 100, mean: avgDensity, median: avgDensity, mode: Math.max(120, avgDensity - 13), max: 450, stdDev: 55 },
  };

  const applyTopPreset = (mode: PresetMode) => {
    setActiveTopPreset(mode);
    onChange({
      spaceWeightRatioPct: STAT_MAP.spaceWeightRatioPct[mode],
      fifoSpeedPriorityPct: STAT_MAP.fifoSpeedPriorityPct[mode],
      riskCapPct: STAT_MAP.riskCapPct[mode],
      fastCustomerPct: STAT_MAP.fastCustomerPct[mode],
      spaceUtilizationPct: STAT_MAP.spaceUtilizationPct[mode],
      weightUtilizationPct: STAT_MAP.weightUtilizationPct[mode],
      targetDensityKgPerCbm: STAT_MAP.targetDensityKgPerCbm[mode],
    });
  };

  const handleBestLoadingPlan = () => {
    setActiveTopPreset('best');
    const best: MlRulerParameters = {
      spaceWeightRatioPct: 40,       // 60C/40W (CBM primary + systematic weight balance)
      fifoSpeedPriorityPct: 70,
      riskCapPct: Math.min(24, avgRiskPct),
      fastCustomerPct: 35,
      spaceUtilizationPct: 100,      // Mandatory 68.0 CBM
      weightUtilizationPct: Math.min(96, Math.max(60, avgWtPct)),
      targetDensityKgPerCbm: avgDensity,
    };
    onChange(best);
    onApplyBestPlan(best);
  };

  const targetCbmDisplay = Math.round(((value.spaceUtilizationPct / 100) * 68.0) * 10) / 10;
  const targetTonsDisplay = Math.round(((value.weightUtilizationPct / 100) * 28.0) * 10) / 10;

  return (
    <div className="space-y-3">
      {/* Top Dark Preset Header Bar */}
      <div className="rounded-xl bg-slate-950 border border-slate-800 px-3.5 py-2.5 space-y-2">
        <div className="text-[10px] font-black uppercase tracking-wider text-slate-200">
          ML PARAMETER RULER SCALES (DYNAMIC GREEN / CYAN / AMBER / RED BY HISTORICAL PROXIMITY &amp; Σ)
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          {(
            [
              ['min', 'Historical Min'],
              ['mean', 'Mean (Avg)'],
              ['median', 'Median (50%)'],
              ['mode', 'Mode (Max-Freq ★)'],
              ['max', 'Historical Max'],
            ] as const
          ).map(([mode, label]) => (
            <button
              key={mode}
              type="button"
              onClick={() => applyTopPreset(mode)}
              className={`px-3 py-1 rounded-lg text-[11px] font-bold border transition ${
                activeTopPreset === mode
                  ? 'bg-white text-slate-950 border-white shadow-xs'
                  : 'bg-slate-900 text-slate-300 border-slate-700 hover:bg-slate-800'
              }`}
            >
              {label}
            </button>
          ))}
          <button
            type="button"
            disabled={generating}
            onClick={handleBestLoadingPlan}
            className="px-3.5 py-1 rounded-lg bg-emerald-500 hover:bg-emerald-400 disabled:opacity-50 text-slate-950 text-[11px] font-black flex items-center gap-1.5 shadow transition"
          >
            <Sparkles className="w-3.5 h-3.5" />
            <span>{generating ? 'Applying...' : 'Best Loading Plan'}</span>
          </button>
          {onApplyCurrentParams && (
            <button
              type="button"
              disabled={generating}
              onClick={() => onApplyCurrentParams(value)}
              className="px-3.5 py-1 rounded-lg bg-indigo-500 hover:bg-indigo-400 disabled:opacity-50 text-white text-[11px] font-black flex items-center gap-1.5 shadow transition"
            >
              <Sparkles className="w-3.5 h-3.5" />
              <span>{generating ? 'Building...' : 'Make Plan with My Parameters'}</span>
            </button>
          )}
        </div>
      </div>

      {/* Row 1: 4 Primary Weighting Rulers */}
      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-3">
        <RulerScaleCard
          title="#1 Space / Weight Ratio"
          helpText="Balance between 68 CBM volume fill and systematic weight distribution across containers (e.g. 60C/40W)."
          value={value.spaceWeightRatioPct}
          scaleMin={20}
          scaleMax={80}
          step={5}
          unit="%"
          stats={STAT_MAP.spaceWeightRatioPct}
          displayValue={`${100 - value.spaceWeightRatioPct}C/${value.spaceWeightRatioPct}W`}
          onChange={(v) => onChange({ ...value, spaceWeightRatioPct: v })}
        />
        <RulerScaleCard
          title="#2 FIFO Speed Priority"
          helpText="How strongly older warehouse receipts (higher days in China warehouse) are prioritized first."
          value={value.fifoSpeedPriorityPct}
          scaleMin={20}
          scaleMax={100}
          step={5}
          unit="%"
          stats={STAT_MAP.fifoSpeedPriorityPct}
          onChange={(v) => onChange({ ...value, fifoSpeedPriorityPct: v })}
        />
        <RulerScaleCard
          title="#3 Min Clearance Risk Cap"
          helpText="Maximum % of high-risk CBM allowed per 40ft container. Lower = safer customs clearance."
          value={value.riskCapPct}
          scaleMin={8}
          scaleMax={50}
          step={2}
          unit="%"
          stats={STAT_MAP.riskCapPct}
          isRiskReverse
          onChange={(v) => onChange({ ...value, riskCapPct: v })}
        />
        <RulerScaleCard
          title="#4 Fast-Moving Customer"
          helpText="Priority weight given to frequent, fast-moving historical parties / markas."
          value={value.fastCustomerPct}
          scaleMin={5}
          scaleMax={85}
          step={5}
          unit="%"
          stats={STAT_MAP.fastCustomerPct}
          onChange={(v) => onChange({ ...value, fastCustomerPct: v })}
        />
      </div>

      {/* Row 2: 3 Capacity & Density Rulers */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
        <RulerScaleCard
          title="Desired Space Utilization (% of 68 CBM)"
          helpText="Target 40ft container volume fill percentage. 100% = mandatory 68.0 CBM target."
          value={value.spaceUtilizationPct}
          scaleMin={60}
          scaleMax={103}
          step={1}
          unit="%"
          stats={STAT_MAP.spaceUtilizationPct}
          displayValue={`${value.spaceUtilizationPct}% (${targetCbmDisplay}m³)`}
          onChange={(v) => onChange({ ...value, spaceUtilizationPct: v })}
        />
        <RulerScaleCard
          title="Desired Weight Utilization (% of 28 Ton)"
          helpText="Target payload ceiling as % of 28,000 kg max payload for systematic heavy/light cargo balancing."
          value={value.weightUtilizationPct}
          scaleMin={25}
          scaleMax={100}
          step={2}
          unit="%"
          stats={STAT_MAP.weightUtilizationPct}
          displayValue={`${value.weightUtilizationPct}% (${targetTonsDisplay}t)`}
          onChange={(v) => onChange({ ...value, weightUtilizationPct: v })}
        />
        <RulerScaleCard
          title="Weight Density Target (kg/m³)"
          helpText="Target average density (kg per CBM) used to pair heavy and light receipts systematically."
          value={value.targetDensityKgPerCbm}
          scaleMin={80}
          scaleMax={480}
          step={5}
          unit=" kg/m³"
          stats={STAT_MAP.targetDensityKgPerCbm}
          onChange={(v) => onChange({ ...value, targetDensityKgPerCbm: v })}
        />
      </div>

      {/* Bottom Historical Benchmarks & Live Adjustment Alerts Strip */}
      <div className="rounded-xl bg-slate-950 border border-slate-800 p-3 space-y-2 text-[11px] text-slate-300">
        <div className="flex items-center gap-1.5 text-[10px] font-black uppercase tracking-wider text-amber-400">
          <AlertTriangle className="w-3.5 h-3.5" />
          <span>
            HISTORICAL BENCHMARKS &amp; LIVE ADJUSTMENT ALERTS ({containersAnalyzed} CONTAINERS ANALYZED)
          </span>
        </div>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-2 font-mono text-[10px]">
          <div className="rounded-lg bg-slate-900 border border-slate-800 px-3 py-2">
            • Space Avg: <strong className="text-white">{avgCbm} m³</strong> ({avgSpacePct}% of 68m³) | Weight Avg:{' '}
            <strong className="text-white">{(avgWtKg / 1000).toFixed(1)}t</strong> ({avgWtPct}% of 28t) | Density Avg:{' '}
            <strong className="text-white">{avgDensity} kg/m³</strong> (28t/68m³ Ideal = 412 kg/m³)
          </div>
          <div className="rounded-lg bg-slate-900 border border-slate-800 px-3 py-2">
            • Historical Container Risk Avg: <strong className="text-emerald-300">{avgRiskPct}%</strong> — Keep Risk Cap near{' '}
            <strong className="text-white">{Math.min(24, avgRiskPct)}%</strong> &amp; load{' '}
            <strong className="text-white">Safe (Nose) → Mid → Risky (Door)</strong>.
          </div>
        </div>
      </div>
    </div>
  );
}
