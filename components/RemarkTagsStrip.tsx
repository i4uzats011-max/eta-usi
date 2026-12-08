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
            <>
              <button
                type="button"
                onClick={() => onOpenModal('present')}
                title={row.partyProfileTag || 'Click for active goods in Container / Warehouse'}
                className="px-1.5 py-0.5 rounded font-black border cursor-pointer bg-rose-100 text-rose-900 border-rose-300 hover:bg-rose-200"
              >
                Present: {otherActiveCount > 0 ? `${otherActiveCount} Active` : 'No Record Found'}
              </button>
              <button
                type="button"
                onClick={() => onOpenModal('history')}
                title="Click for past Delivered shipments of this party"
                className={`px-1.5 py-0.5 rounded font-black border cursor-pointer ${
                  historyDoneCount > 0
                    ? 'bg-emerald-100 text-emerald-900 border-emerald-300 hover:bg-emerald-200'
                    : 'bg-rose-50 text-rose-800 border-rose-200 hover:bg-rose-100'
                }`}
              >
                History: {historyDoneCount > 0 ? `${historyDoneCount} Done` : 'No Record Found'}
              </button>
            </>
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
        </div>
      )}

      {/* Strict Ordered Tagging Strip (NO New Columns): Estimated Range -> Average -> Max -> Min */}
      {ct && (
        <div className="px-2 py-1 rounded bg-slate-100 border border-slate-200 text-[9.5px] text-slate-700 leading-tight space-y-0.5">
          <div>
            <strong className={ct.aboveStd15kCbm ? 'text-rose-800' : 'text-emerald-800'}>Est. Today:</strong>{' '}
            Duty {fmtInr(ct.dutyPerCbm || 0)} + Other (CHA &amp; Line) {fmtInr(ct.otherPerCbm || 0)} + Risk {fmtInr(ct.riskPerCbm || 0)} ={' '}
            <strong>{fmtInr(ct.estRangeLowCbm || ct.totalEstPerCbm)}–{fmtInr(ct.estRangeHighCbm || ct.totalEstPerCbm)}/CBM</strong>{' '}
            (₹{ct.estRangeLowKg || ct.totalEstPerKg}–₹{ct.estRangeHighKg || ct.totalEstPerKg}/kg)
            {ct.aboveStd15kCbm ? (
              <span className="ml-1 px-1 py-0.2 rounded bg-rose-100 text-rose-800 font-bold">&gt;₹15k Std</span>
            ) : (
              <span className="ml-1 px-1 py-0.2 rounded bg-emerald-100 text-emerald-800 font-bold">₹12k–15k OK</span>
            )}
          </div>
          <div className="text-[9px] text-slate-600">
            <strong>Actual Avg:</strong> {fmtInr(ct.totalAvgPerCbm || ct.pastAvgPerCbm)}/CBM (₹{ct.totalAvgPerKg || ct.pastAvgPerKg}/kg) ·{' '}
            <strong>Max:</strong> {fmtInr(ct.totalMaxPerCbm || ct.pastMaxPerCbm)} (₹{ct.totalMaxPerKg || ct.pastMaxPerKg}/kg) ·{' '}
            <strong>Min:</strong> {fmtInr(ct.totalMinPerCbm || ct.pastMinPerCbm)} (₹{ct.totalMinPerKg || ct.pastMinPerKg}/kg)
          </div>
          {Array.isArray(ct.whyChangedReasons) && ct.whyChangedReasons[0] && (
            <div className="text-[9px] text-slate-600 truncate" title={ct.whyChangedReasons.join(' | ')}>
              {ct.whyChangedReasons[0]}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
