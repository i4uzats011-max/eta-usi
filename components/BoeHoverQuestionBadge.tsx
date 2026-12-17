'use client';

import React, { useState } from 'react';
import { RefreshCw, X, ShieldCheck, CheckCircle2, AlertCircle } from 'lucide-react';
import SundayKiteCodeBadge from '@/components/SundayKiteCodeBadge';
import { encodeSundayKiteContainer } from '@/lib/sundayKiteContainer';
import type { IBoeClearanceRecord } from '@/lib/boeClearanceAgent';

interface BoeHoverQuestionBadgeProps {
  container: string;
  containerNumber?: string;
  initialBoeDetails?: Partial<IBoeClearanceRecord> | null;
  children?: React.ReactNode;
}

export default function BoeHoverQuestionBadge({
  container,
  containerNumber,
  initialBoeDetails,
  children,
}: BoeHoverQuestionBadgeProps) {
  const [modalOpen, setModalOpen] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [loadedOnce, setLoadedOnce] = useState(Boolean(initialBoeDetails));
  const [liveDetails, setLiveDetails] = useState<Partial<IBoeClearanceRecord> | null>(
    initialBoeDetails || null
  );

  const rec = liveDetails || initialBoeDetails || {};
  const coding = rec.codingContainer || encodeSundayKiteContainer(container);
  const actualIso = rec.containerNumber || containerNumber || '';
  const todayYmd = new Date(Date.now() + 5.5 * 3600 * 1000).toISOString().slice(0, 10);

  const openAndFetchIfNeeded = async (e: React.MouseEvent) => {
    e.stopPropagation();
    setModalOpen(true);
    if (!loadedOnce) {
      setLoadedOnce(true);
      try {
        const res = await fetch(`/api/clearance/boe-tracker?container=${encodeURIComponent(container)}`);
        const data = await res.json();
        if (res.ok && data.record) {
          setLiveDetails(data.record);
        }
      } catch {
        // ignore
      }
    }
  };

  const handleSyncNow = async (e: React.MouseEvent) => {
    e.stopPropagation();
    setSyncing(true);
    try {
      const res = await fetch('/api/clearance/boe-tracker', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'run_agent', container }),
      });
      const data = await res.json();
      if (res.ok && data.records?.[0]) {
        setLiveDetails(data.records[0]);
      }
    } catch {
      // ignore
    } finally {
      setSyncing(false);
    }
  };

  const pillClass = (ok: boolean) =>
    ok
      ? 'bg-emerald-50 text-emerald-800 border-emerald-300'
      : 'bg-rose-50 text-rose-800 border-rose-300';

  const seaArrived = Boolean(rec.portDate && rec.portDate <= todayYmd);
  const chinaDeparted = Boolean(rec.loadingDate && rec.loadingDate <= todayYmd);
  const isCleared = Boolean(rec.isDelivered || rec.gateOutDate);

  return (
    <>
      <button
        type="button"
        onClick={openAndFetchIfNeeded}
        title="Click Container Number to view Live Online Carrier & LDB Port/ICD Tracking Details"
        className="inline-flex items-center rounded-md hover:ring-2 hover:ring-indigo-400/50 transition cursor-pointer"
      >
        {children || (
          <span className="inline-flex items-center gap-1">
            <span className="font-mono font-black text-slate-900 text-xs">{container}</span>
            <SundayKiteCodeBadge code={coding} showPill className="text-xs" />
          </span>
        )}
      </button>

      {modalOpen && (
        <div
          className="fixed inset-0 z-50 bg-black/60 backdrop-blur-xs flex items-center justify-center p-4"
          onClick={(e) => {
            e.stopPropagation();
            setModalOpen(false);
          }}
        >
          <div
            className="bg-white rounded-2xl shadow-2xl border border-slate-300 max-w-2xl w-full overflow-hidden text-xs font-sans text-slate-900"
            onClick={(e) => e.stopPropagation()}
          >
            {/* Header with ALL 3 Container Numbers: USSI-123 + CODING + ACTUAL CARRIER */}
            <div className="bg-slate-900 text-white p-4 flex items-center justify-between">
              <div className="flex items-center gap-2.5">
                <ShieldCheck className="w-5 h-5 text-emerald-400 shrink-0" />
                <div>
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="font-extrabold text-sm">Live Online Container &amp; Port Tracking</span>
                    <span className="px-2 py-0.5 rounded bg-indigo-600 text-white font-mono font-black text-xs">
                      {container}
                    </span>
                    <SundayKiteCodeBadge code={coding} showPill className="text-[11px]" />
                  </div>
                  <div className="text-[11px] text-slate-300 font-mono mt-1">
                    Internal: <strong className="text-white">{container}</strong> • Coding: <strong className="text-amber-300">{coding}</strong> • Actual Carrier: <strong className="text-cyan-300">{actualIso && actualIso !== '—' ? actualIso : 'Pending'}</strong>
                  </div>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setModalOpen(false)}
                className="p-1 rounded-lg text-slate-400 hover:text-white cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-4 space-y-3 max-h-[72vh] overflow-y-auto">
              <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5">
                {[
                  {
                    label: 'Shipping Line',
                    val: rec.shippingLine,
                    ok: Boolean(rec.shippingLine),
                  },
                  {
                    label: 'Vessel & Voyage',
                    val: rec.vesselName ? `${rec.vesselName}${rec.voyageNumber ? ` (${rec.voyageNumber})` : ''}` : 'In Schedule',
                    ok: Boolean(rec.vesselName),
                  },
                  {
                    label: '1. China Departure',
                    val: rec.loadingDate ? `${rec.loadingDate}${rec.shippedFrom ? ` (${rec.shippedFrom})` : ''}` : '',
                    ok: chinaDeparted,
                  },
                  {
                    label: seaArrived ? '2. Sea Port Arrival (ATA)' : '2. Sea Port ETA',
                    val: rec.portDate
                      ? `${rec.portDate}${rec.seaPortCode ? ` (${rec.seaPortCode})` : ''}${rec.seaPortDistanceFromDelhiKm ? ` · ${rec.seaPortDistanceFromDelhiKm}km to Delhi` : ''}`
                      : '',
                    ok: seaArrived,
                  },
                  {
                    label: `3. Rail Out (+${rec.shipUnloadToRailDays || 3}d Ship->Train)`,
                    val: rec.railOutDate || (rec.estimatedRailOutDate ? `Est. ${rec.estimatedRailOutDate}` : 'Pending'),
                    ok: Boolean((rec.railOutDate && rec.railOutDate <= todayYmd) || isCleared),
                  },
                  {
                    label: '4. Dry Port / ICD Arrival',
                    val: rec.destinationDate
                      ? `${rec.destinationDate <= todayYmd ? rec.destinationDate : `Est. ${rec.destinationDate}`}${rec.dryPortCode ? ` (${rec.dryPortCode})` : ''}${rec.dryPortDistanceFromDelhiKm ? ` · ${rec.dryPortDistanceFromDelhiKm}km to Delhi` : ''}`
                      : 'Pending',
                    ok: Boolean((rec.destinationDate && rec.destinationDate <= todayYmd) || isCleared),
                  },
                  {
                    label: '5. Duty Paid / BOE',
                    val: rec.dutyPaidDate || (rec.boeNumber ? `BOE #${rec.boeNumber}` : 'Pending'),
                    ok: Boolean(rec.dutyPaidDate || isCleared),
                  },
                  {
                    label: `6. Customs Cleared ETA (Dry+${rec.mlPostRailBufferDays || 7}d / Sea+15d)`,
                    val: rec.gateOutDate ? `Cleared (${rec.gateOutDate})` : rec.mlPostRailEta || 'Pending',
                    ok: isCleared,
                  },
                  {
                    label: 'Live Location (3-Portal Consensus)',
                    val: rec.currentLocation || rec.shippedTo,
                    ok: Boolean(rec.currentLocation),
                  },
                ].map((item) => (
                  <div key={item.label} className={`p-2.5 rounded-xl border ${pillClass(item.ok)}`}>
                    <div className="flex items-center justify-between text-[10px] font-bold uppercase opacity-80">
                      <span>{item.label}</span>
                      {item.ok ? (
                        <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                      ) : (
                        <AlertCircle className="w-3.5 h-3.5 text-rose-600 shrink-0" />
                      )}
                    </div>
                    <div className="mt-0.5 font-mono font-extrabold text-xs truncate" title={String(item.val || '')}>
                      {item.val || 'Pending'}
                    </div>
                  </div>
                ))}
              </div>
            </div>

            <div className="px-4 py-3 bg-slate-100 border-t border-slate-200 flex items-center justify-between">
              <span className="text-[11px] text-slate-600 font-medium">
                Source: <strong>3-Portal Majority Verified (Carrier + LDB Gatishakti + Global Vessel Portal)</strong>
              </span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={handleSyncNow}
                  disabled={syncing}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 text-white text-xs font-bold cursor-pointer"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${syncing ? 'animate-spin' : ''}`} />
                  <span>{syncing ? 'Syncing Online...' : 'Sync Online Now'}</span>
                </button>
                <button
                  type="button"
                  onClick={() => setModalOpen(false)}
                  className="px-3 py-1.5 rounded-lg bg-slate-900 hover:bg-slate-800 text-white text-xs font-bold cursor-pointer"
                >
                  Close
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
