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

  return (
    <div className="space-y-1">
      {/* Row of Clickable Pills: Tight Estimated Cost Range + Present + History */}
      {(ct || pp) && (
        <div className="flex flex-wrap items-center gap-1 text-[10px]">
          {ct && (
            <button
              type="button"
              onClick={() => onOpenModal('all')}
              title={row.costTag || 'Click for full Estimated Duty, CHA, Shipping Line & Risk Cost Breakdown'}
              className={`px-1.5 py-0.5 rounded font-black border cursor-pointer ${
                ct.deliveryStatus === 'DELIVERED'
                  ? 'bg-emerald-100 text-emerald-900 border-emerald-300 hover:bg-emerald-200'
                  : 'bg-cyan-100 text-cyan-900 border-cyan-300 hover:bg-cyan-200'
              }`}
            >
              {ct.deliveryStatus === 'DELIVERED' ? 'ESTIMATED (Delivered): ' : 'ESTIMATED: '}
              {fmtInr(ct.estRangeLowCbm || ct.totalEstPerCbm || ct.displayCostPerCbm)}–{fmtInr(ct.estRangeHighCbm || ct.totalEstPerCbm || ct.displayCostPerCbm)}/CBM · ₹
              {ct.estRangeLowKg || ct.totalEstPerKg || ct.displayCostPerKg}–₹{ct.estRangeHighKg || ct.totalEstPerKg || ct.displayCostPerKg}/kg
            </button>
          )}
          {pp && (
            <button
              type="button"
              onClick={() => onOpenModal('history')}
              title={`Click for History (${historyDoneCount} Done) & Present (${otherActiveCount} Active)`}
              className={`px-1.5 py-0.5 rounded font-black border cursor-pointer ${
                historyDoneCount > 0
                  ? 'bg-emerald-100 text-emerald-900 border-emerald-300 hover:bg-emerald-200'
                  : 'bg-rose-50 text-rose-800 border-rose-200 hover:bg-rose-100'
              }`}
            >
              History: {historyDoneCount > 0 ? `${historyDoneCount} Done` : 'No Record'}
            </button>
          )}
          {row.warehouseEntryAnomaly?.isPackingAnomaly && (
            <button
              type="button"
              onClick={() => onOpenModal('all')}
              title={row.warehouseEntryAnomaly.reasonSummary || row.warehouseEntryAnomaly.hindiAlertLabel}
              className="px-1.5 py-0.5 rounded font-black border cursor-pointer bg-amber-100 text-amber-950 border-amber-400 hover:bg-amber-200 animate-pulse"
            >
              {row.warehouseEntryAnomaly.shortTag || `⚠️ PL Gadbadi (${row.warehouseEntryAnomaly.deviationPct}%)`}
            </button>
          )}
          {ct && (
            <button
              type="button"
              onClick={() => onOpenModal('all')}
              title={`Est. Today: Duty ${fmtInr(ct.dutyPerCbm || 0)} + Other ${fmtInr(ct.otherPerCbm || 0)} + Risk ${fmtInr(ct.riskPerCbm || 0)} | Avg ${fmtInr(ct.totalAvgPerCbm || ct.pastAvgPerCbm)}/CBM | Max ${fmtInr(ct.totalMaxPerCbm || ct.pastMaxPerCbm)} | Min ${fmtInr(ct.totalMinPerCbm || ct.pastMinPerCbm)}`}
              className="inline-flex h-4 w-4 items-center justify-center rounded-full border border-slate-300 bg-slate-100 text-[9px] font-black text-slate-600 hover:bg-indigo-100 hover:text-indigo-700"
            >
              ?
            </button>
          )}
        </div>
      )}
    </div>
  );
}
