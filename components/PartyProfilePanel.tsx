'use client';

import React, { useState } from 'react';
import type { IPartyProfileDetails } from '@/lib/costTagLookup';

interface PartyProfilePanelProps {
  profile: IPartyProfileDetails;
  currentReceipt?: string;
  initialMode?: 'present' | 'history';
}

export default function PartyProfilePanel({
  profile,
  currentReceipt = '',
  initialMode = 'present',
}: PartyProfilePanelProps) {
  const [viewMode, setViewMode] = useState<'present' | 'history'>(initialMode);

  const otherActive = (profile.activeNonDeliveredItems || []).filter(
    (x) => !currentReceipt || x.receipt !== currentReceipt
  );
  const historyList = (profile.deliveredHistoryItems || []).filter(
    (x) => !currentReceipt || x.receipt !== currentReceipt
  );

  return (
    <div className="p-3 rounded-xl border border-slate-200 bg-slate-50 space-y-2.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <div className="font-black text-slate-900 text-xs">
            ML Party Profile: {profile.resolvedPartyLabel} ({profile.tier})
          </div>
          <div className="text-[10.5px] text-slate-600">
            Trade Lines: {(profile.tradeLines || []).join(', ') || '—'} · Marks: {(profile.markasUsed || []).join(', ') || '—'}
          </div>
        </div>
        <span className="font-mono text-[10px] bg-white px-2 py-0.5 rounded border border-slate-200 text-slate-700">
          {profile.totalReceipts}x Total · {profile.inContainerCount} Container · {profile.inWarehouseCount} WH · {profile.deliveredCount} Delivered
        </span>
      </div>

      {/* Color-Coded Toggle: RED = Present/Active (Container + WH) | GREEN = History (Delivered) */}
      <div className="grid grid-cols-2 gap-2">
        <button
          type="button"
          onClick={() => setViewMode('present')}
          className={`py-2 px-3 rounded-xl text-xs font-black border transition flex items-center justify-between cursor-pointer ${
            viewMode === 'present'
              ? 'bg-rose-600 text-white border-rose-700 shadow-sm'
              : 'bg-rose-50 text-rose-800 border-rose-200 hover:bg-rose-100'
          }`}
        >
          <span>Present (Container / WH)</span>
          <span className={`px-1.5 py-0.5 rounded text-[10px] font-mono ${viewMode === 'present' ? 'bg-rose-800 text-white' : 'bg-white text-rose-800 border border-rose-200'}`}>
            {otherActive.length > 0 ? `${otherActive.length} Active` : 'No Record Found'}
          </span>
        </button>

        <button
          type="button"
          onClick={() => setViewMode('history')}
          className={`py-2 px-3 rounded-xl text-xs font-black border transition flex items-center justify-between cursor-pointer ${
            viewMode === 'history'
              ? 'bg-emerald-600 text-white border-emerald-700 shadow-sm'
              : 'bg-emerald-50 text-emerald-800 border-emerald-200 hover:bg-emerald-100'
          }`}
        >
          <span>History (Delivered)</span>
          <span className={`px-1.5 py-0.5 rounded text-[10px] font-mono ${viewMode === 'history' ? 'bg-emerald-800 text-white' : 'bg-white text-emerald-800 border border-emerald-200'}`}>
            {historyList.length > 0 ? `${historyList.length} Done` : 'No Record Found'}
          </span>
        </button>
      </div>

      {/* Content View */}
      {viewMode === 'present' ? (
        otherActive.length === 0 ? (
          <div className="p-3 rounded-lg bg-rose-100 border border-rose-300 text-rose-900 font-bold text-xs text-center">
            No Record Found — No other active goods in Container or Warehouse for this party.
          </div>
        ) : (
          <div className="border border-rose-200 rounded-lg overflow-hidden bg-white">
            <div className="px-2.5 py-1.5 bg-rose-600 text-white text-[10px] font-bold flex justify-between">
              <span>PRESENT / UPCOMING GOODS (Container + Warehouse, Excl. Delivered)</span>
              <span>{otherActive.length} receipt(s)</span>
            </div>
            <div className="max-h-44 overflow-y-auto divide-y divide-rose-100 text-[10.5px]">
              {otherActive.map((item, ix) => (
                <div key={ix} className="px-2.5 py-1.5 flex items-center justify-between gap-2 hover:bg-rose-50/40">
                  <div className="truncate">
                    <span className="font-mono font-bold text-slate-900">#{item.receipt}</span>{' '}
                    <span className="font-semibold text-slate-800">{item.commodity}</span>{' '}
                    <span className="text-slate-500">({item.mark || '—'} · {item.ctn || 0} CTN · {item.date || '—'})</span>
                  </div>
                  <span className={`px-1.5 py-0.5 rounded font-bold shrink-0 ${
                    item.stage === 'IN_CONTAINER'
                      ? 'bg-rose-100 text-rose-900 border border-rose-300'
                      : 'bg-amber-100 text-amber-900 border border-amber-300'
                  }`}>
                    {item.stage === 'IN_CONTAINER' ? `Container ${item.container || ''}` : `WH ${item.warehouse || ''}`}
                  </span>
                </div>
              ))}
            </div>
          </div>
        )
      ) : historyList.length === 0 ? (
        <div className="p-3 rounded-lg bg-rose-100 border border-rose-300 text-rose-900 font-bold text-xs text-center">
          No Record Found — No past delivered shipments recorded for this party.
        </div>
      ) : (
        <div className="border border-emerald-200 rounded-lg overflow-hidden bg-white">
          <div className="px-2.5 py-1.5 bg-emerald-600 text-white text-[10px] font-bold flex justify-between">
            <span>HISTORY — PAST DELIVERED GOODS (Completed)</span>
            <span>{historyList.length} receipt(s)</span>
          </div>
          <div className="max-h-44 overflow-y-auto divide-y divide-emerald-100 text-[10.5px]">
            {historyList.map((item, ix) => (
              <div key={ix} className="px-2.5 py-1.5 flex items-center justify-between gap-2 hover:bg-emerald-50/40">
                <div className="truncate">
                  <span className="font-mono font-bold text-slate-900">#{item.receipt}</span>{' '}
                  <span className="font-semibold text-slate-800">{item.commodity}</span>{' '}
                  <span className="text-slate-500">({item.mark || '—'} · {item.ctn || 0} CTN · {item.date || '—'})</span>
                </div>
                <span className="px-1.5 py-0.5 rounded font-bold shrink-0 bg-emerald-100 text-emerald-900 border border-emerald-300">
                  Delivered {item.container ? `(${item.container})` : ''}
                </span>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
