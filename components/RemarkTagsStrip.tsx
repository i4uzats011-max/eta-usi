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
              title={row.costTag || 'Click for full Weight (KG) & Volume (CBM) MIN/AVG/MAX Estimated Cost breakdown'}
              className={`px-1.5 py-0.5 rounded font-black border cursor-pointer ${
                ct.deliveryStatus === 'DELIVERED'
                  ? 'bg-emerald-100 text-emerald-900 border-emerald-300 hover:bg-emerald-200'
                  : 'bg-cyan-100 text-cyan-900 border-cyan-300 hover:bg-cyan-200'
              }`}
            >
              {ct.deliveryStatus === 'DELIVERED' ? 'ESTIMATED ML (Delivered)' : 'ESTIMATED ML'} ₹{ct.todayEstimatedPerKg || ct.displayCostPerKg}/kg · ₹{Number(ct.todayEstimatedPerCbm || ct.displayCostPerCbm || 0).toLocaleString()}/CBM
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

      {/* Compact Duty + Other = Total Cost Breakdown Strip (CBM & KG, MIN / AVG / MAX) */}
      {ct && (
        <div className="px-2 py-1 rounded bg-slate-100 border border-slate-200 text-[9.5px] text-slate-700 leading-tight space-y-0.5">
          {ct.dutyPerCbm !== undefined ? (
            <div>
              <strong>CBM{ct.itemVolumeCbm ? ` (${ct.itemVolumeCbm}m³)` : ''}:</strong>{' '}
              Duty ₹{Math.round(ct.dutyPerCbm).toLocaleString()} + Other ₹{Math.round(ct.otherPerCbm || 0).toLocaleString()} ={' '}
              <span className={`font-black ${ct.aboveStd15kCbm ? 'text-rose-700' : 'text-emerald-700'}`}>
                Tot ₹{Math.round(ct.totalEstPerCbm || ct.displayCostPerCbm || 0).toLocaleString()}/CBM
              </span>{' '}
              (MIN ₹{Math.round(ct.totalMinPerCbm || ct.pastMinPerCbm || 0).toLocaleString()} · MAX ₹{Math.round(ct.totalMaxPerCbm || ct.pastMaxPerCbm || 0).toLocaleString()})
              {ct.aboveStd15kCbm ? (
                <span className="ml-1 px-1 py-0.2 rounded bg-rose-100 text-rose-800 font-bold">&gt;₹15k Std</span>
              ) : (
                <span className="ml-1 px-1 py-0.2 rounded bg-emerald-100 text-emerald-800 font-bold">₹12k–15k OK</span>
              )}
            </div>
          ) : null}
          <div>
            <strong>KG{ct.itemWeightKg ? ` (${ct.itemWeightKg}kg)` : ''}:</strong>{' '}
            {ct.dutyPerKg !== undefined ? (
              <>
                Duty ₹{ct.dutyPerKg} + Other ₹{ct.otherPerKg || 0} = <strong>Tot ₹{ct.totalEstPerKg || ct.displayCostPerKg}/kg</strong>{' '}
              </>
            ) : (
              <>AVG ₹{ct.pastAvgPerKg} </>
            )}
            · <span className="text-emerald-700 font-bold">MIN ₹{ct.totalMinPerKg ?? ct.pastMinPerKg}</span> ·{' '}
            <span className="text-rose-700 font-bold">MAX ₹{ct.totalMaxPerKg ?? ct.pastMaxPerKg}</span>
          </div>
          {Array.isArray(ct.whyChangedReasons) && ct.whyChangedReasons.length > 0 && (
            <div className="text-slate-600 truncate" title={ct.whyChangedReasons.join(' | ')}>
              Why: {ct.whyChangedReasons.slice(0, 2).join(' | ')}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
