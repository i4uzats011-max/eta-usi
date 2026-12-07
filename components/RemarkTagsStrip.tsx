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
  };
  onOpenModal: (tab: 'all' | 'present' | 'history') => void;
}

const fmtInr = (v: any) => `₹${Math.round(Number(v || 0)).toLocaleString()}`;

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
      {/* Row of Clickable Pills: Costing (KG + CBM) + Red Present + Green History */}
      {(ct || pp) && (
        <div className="flex flex-wrap items-center gap-1 text-[10px]">
          {ct && (
            <button
              type="button"
              onClick={() => onOpenModal('all')}
              title={row.costTag || 'Click for full Weight (KG) & Volume (CBM) MIN/AVG/MAX Total Cost breakdown'}
              className={`px-1.5 py-0.5 rounded font-black border cursor-pointer ${
                ct.mode === 'ACTUAL_BOE'
                  ? 'bg-emerald-100 text-emerald-900 border-emerald-300 hover:bg-emerald-200'
                  : 'bg-cyan-100 text-cyan-900 border-cyan-300 hover:bg-cyan-200'
              }`}
            >
              {ct.mode === 'ACTUAL_BOE' ? 'ACTUAL BOE' : 'ESTIMATED ML'} ₹{ct.displayCostPerKg}/kg · ₹{Number(ct.displayCostPerCbm || 0).toLocaleString()}/CBM
              {ct.estimatedTotalDutyInr ? ` (Tot ${fmtInr(ct.estimatedTotalDutyInr)})` : ''}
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
        </div>
      )}

      {/* Compact KG + CBM MIN / AVG / MAX Rate & Total Cost Strip */}
      {ct && (
        <div className="px-2 py-1 rounded bg-slate-100 border border-slate-200 text-[9.5px] text-slate-700 leading-tight space-y-0.5">
          <div>
            <strong>KG{ct.itemWeightKg ? ` (${ct.itemWeightKg}kg)` : ''}:</strong>{' '}
            AVG ₹{ct.pastAvgPerKg}{ct.avgTotalKgInr ? ` (${fmtInr(ct.avgTotalKgInr)})` : ''} ({ct.avgSampleCount}x) ·{' '}
            <span className="text-emerald-700 font-bold">MIN ₹{ct.pastMinPerKg}{ct.minTotalKgInr ? ` (${fmtInr(ct.minTotalKgInr)})` : ''}</span> ·{' '}
            <span className="text-rose-700 font-bold">MAX ₹{ct.pastMaxPerKg}{ct.maxTotalKgInr ? ` (${fmtInr(ct.maxTotalKgInr)})` : ''}</span> ·{' '}
            <span className="text-indigo-700 font-bold">{ct.todayVsAvgRatio}x</span>
          </div>
          {ct.displayCostPerCbm !== undefined && (
            <div>
              <strong>CBM{ct.itemVolumeCbm ? ` (${ct.itemVolumeCbm}m³)` : ''}:</strong>{' '}
              AVG ₹{Number(ct.pastAvgPerCbm || 0).toLocaleString()}{ct.avgTotalCbmInr ? ` (${fmtInr(ct.avgTotalCbmInr)})` : ''} ({ct.avgCbmSampleCount || ct.avgSampleCount}x) ·{' '}
              <span className="text-emerald-700 font-bold">MIN ₹{Number(ct.pastMinPerCbm || 0).toLocaleString()}{ct.minTotalCbmInr ? ` (${fmtInr(ct.minTotalCbmInr)})` : ''}</span> ·{' '}
              <span className="text-rose-700 font-bold">MAX ₹{Number(ct.pastMaxPerCbm || 0).toLocaleString()}{ct.maxTotalCbmInr ? ` (${fmtInr(ct.maxTotalCbmInr)})` : ''}</span>
            </div>
          )}
          {Array.isArray(ct.whyChangedReasons) && ct.whyChangedReasons.length > 0 && (
            <div className="text-slate-600 truncate">
              Why: {ct.whyChangedReasons.slice(0, 2).join(' | ')}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
