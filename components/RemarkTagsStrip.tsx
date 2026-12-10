'use client';

import React from 'react';
import type { ICostTagDetails, IPartyProfileDetails } from '@/lib/costTagLookup';

interface RemarkTagsStripProps {
  row: {
    receipt?: string;
    costTag?: string;
    costTagDetails?: ICostTagDetails | null;
    partyProfileTag?: string;
    partyProfileDetails?: IPartyProfileDetails | null;
    warehouseEntryAnomaly?: {
      entryStatus?: string;
      isPackingAnomaly?: boolean;
      deviationPct?: number;
      expectedWeightKg?: number;
      expectedCbm?: number;
      shortTag?: string;
      hindiAlertLabel?: string;
      reasonSummary?: string;
    } | null;
    copyProbabilityPct?: number;
    copyVerdict?: 'CONFIRMED_COPY' | 'POSSIBLE_COPY' | 'CLEAN';
    hasCpMarka?: boolean;
    copyReasons?: string[];
  };
  onOpenModal: (tab: 'all' | 'present' | 'history') => void;
}

const fmtInr = (v: any) => `₹${Math.round(Number(v || 0)).toLocaleString('en-IN')}`;

export default function RemarkTagsStrip({ row, onOpenModal }: RemarkTagsStripProps) {
  const ct = row.costTagDetails;
  const pp = row.partyProfileDetails;

  const otherActiveCount = pp
    ? (pp.activeNonDeliveredItems || []).filter((x) => !row.receipt || x.receipt !== row.receipt).length
    : 0;
  const historyDoneCount = pp
    ? (pp.deliveredHistoryItems || []).filter((x) => !row.receipt || x.receipt !== row.receipt).length
    : 0;

  const lowCbm = ct ? fmtInr(ct.estRangeLowCbm || ct.totalEstPerCbm || ct.displayCostPerCbm) : '';
  const highCbm = ct ? fmtInr(ct.estRangeHighCbm || ct.totalEstPerCbm || ct.displayCostPerCbm) : '';
  const lowKg = ct ? Math.round(Number(ct.estRangeLowKg || ct.totalEstPerKg || ct.displayCostPerKg || 0)) : 0;
  const highKg = ct ? Math.round(Number(ct.estRangeHighKg || ct.totalEstPerKg || ct.displayCostPerKg || 0)) : 0;

  const copyPct = Number(row.copyProbabilityPct || 0);
  const copyVerdict = row.copyVerdict || 'CLEAN';
  const showCopyBadge = copyVerdict !== 'CLEAN' && copyPct >= 35;

  if (!pp && !ct && !showCopyBadge) return null;

  const hasHistory = historyDoneCount > 0;
  const estTooltip = ct
    ? `Est: ${lowCbm}–${highCbm}/m³ (₹${lowKg}–₹${highKg}/kg) · Duty ${fmtInr(ct.dutyPerCbm || 0)} + Other ${fmtInr(ct.otherPerCbm || 0)} + Risk ${fmtInr(ct.riskPerCbm || 0)}`
    : '';
  const plTooltip = row.warehouseEntryAnomaly?.isPackingAnomaly
    ? ` | ${row.warehouseEntryAnomaly.shortTag || 'PL Anomaly'}`
    : '';

  return (
    <>
      {showCopyBadge && (
        <button
          type="button"
          onClick={() => onOpenModal('all')}
          title={`Copy ML ${copyPct}% (${copyVerdict.replace(/_/g, ' ')})${row.copyReasons?.length ? ` — ${row.copyReasons.join('; ')}` : ''}`}
          className={`inline-flex h-5 items-center justify-center rounded-md px-1.5 text-[9.5px] font-black tracking-tight shadow-2xs transition cursor-pointer ${
            copyVerdict === 'CONFIRMED_COPY'
              ? 'bg-rose-600 text-white hover:bg-rose-700'
              : 'bg-amber-500 text-white hover:bg-amber-600'
          }`}
        >
          {copyVerdict === 'CONFIRMED_COPY' ? `COPY ${copyPct}%` : `COPY? ${copyPct}%`}
        </button>
      )}
      {(pp || ct) && (
        <button
          type="button"
          onClick={() => onOpenModal('history')}
          title={`${hasHistory ? `History Found (${historyDoneCount} Done)` : 'History Not Found'} · Present: ${otherActiveCount} Active${estTooltip ? ` | ${estTooltip}` : ''}${plTooltip}`}
          className={`inline-flex h-5 min-w-[20px] items-center justify-center rounded-md px-1.5 text-[10px] font-black tracking-tight shadow-2xs transition cursor-pointer ${
            hasHistory
              ? 'bg-emerald-600 text-white hover:bg-emerald-700'
              : 'bg-rose-600 text-white hover:bg-rose-700'
          }`}
        >
          H
        </button>
      )}
    </>
  );
}
