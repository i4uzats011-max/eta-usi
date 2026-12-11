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
  /** Clicking directly on the wrapped Container Number opens the full BOE & Live Tracking Modal (no extra tag or hover clutter) */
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

  return (
    <>
      <button
        type="button"
        onClick={openAndFetchIfNeeded}
        title="Click Container Number to view full BOE, Duty, B/L & Live Internet Tracking Details"
        className="inline-flex items-center rounded-md hover:ring-2 hover:ring-indigo-400/50 transition cursor-pointer"
      >
        {children || <SundayKiteCodeBadge code={coding} showPill className="text-xs" />}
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
            <div className="bg-slate-900 text-white p-4 flex items-center justify-between">
              <div className="flex items-center gap-2.5">
                <ShieldCheck className="w-5 h-5 text-emerald-400 shrink-0" />
                <div>
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="font-extrabold text-sm">Container Live Tracking &amp; BOE Clearance Details</span>
                    <SundayKiteCodeBadge code={coding} showPill className="text-[11px]" />
                  </div>
                  <div className="text-[11px] text-slate-400 font-mono mt-0.5">
                    Actual Carrier Container: <strong className="text-cyan-300">{actualIso && actualIso !== '—' ? actualIso : 'Pending'}</strong> • Line: {rec.shippingLine || '—'} • Port Code: {rec.portCode || 'Pending'}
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
                  { label: 'BOE Number', val: rec.boeNumber, ok: Boolean(rec.boeNumber) },
                  { label: 'BOE Filing Date', val: rec.boeDate, ok: Boolean(rec.boeDate) },
                  { label: 'BOE Clearance Status', val: rec.boeStatus || 'Pending Filing', ok: Boolean(rec.boeNumber) },
                  { label: 'B/L Number', val: rec.blNumber, ok: Boolean(rec.blNumber) },
                  { label: 'Port / ICD Code', val: rec.portCode, ok: Boolean(rec.portCode) },
                  { label: 'IGM Number', val: rec.igmNumber, ok: Boolean(rec.igmNumber) },
                  {
                    label: 'Vessel & Voyage',
                    val: rec.vesselName ? `${rec.vesselName}${rec.voyageNumber ? ` (${rec.voyageNumber})` : ''}` : '',
                    ok: Boolean(rec.vesselName),
                  },
                  {
                    label: 'Live Location / ICD',
                    val: rec.currentLocation || rec.shippedTo,
                    ok: Boolean(rec.currentLocation),
                  },
                  { label: 'Sea Port Arrival (ATA)', val: rec.portDate, ok: Boolean(rec.portDate) },
                  { label: 'Rail-Out Date (LDB)', val: rec.railOutDate, ok: Boolean(rec.railOutDate) },
                  {
                    label: `ML Post-Rail ETA (+${rec.mlPostRailBufferDays || 5}d)`,
                    val: rec.mlPostRailEta,
                    ok: Boolean(rec.mlPostRailEta && rec.mlPostRailEta !== 'Pending'),
                  },
                  {
                    label: 'Invoice Amount (USD)',
                    val: rec.invoiceAmountUsd ? `$${Number(rec.invoiceAmountUsd).toLocaleString('en-US', { minimumFractionDigits: 2 })}` : '',
                    ok: Boolean(rec.invoiceAmountUsd),
                  },
                  {
                    label: 'Customs Duty (INR)',
                    val: rec.dutyAmountInr ? `₹${Number(rec.dutyAmountInr).toLocaleString('en-IN')}` : '',
                    ok: Boolean(rec.dutyAmountInr),
                  },
                  {
                    label: 'Duty Payment Status',
                    val: rec.dutyPaidStatus,
                    ok: Boolean(rec.dutyPaidStatus && /paid/i.test(rec.dutyPaidStatus)),
                  },
                  { label: 'Out of Charge (OOC)', val: rec.oocDate, ok: Boolean(rec.oocDate) },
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

              {(rec.importerParty || (rec.customerParties && rec.customerParties.length > 0)) && (
                <div className="p-2.5 rounded-xl bg-emerald-50/70 border border-emerald-200 text-[11px] text-slate-800">
                  <strong>Party / Importer:</strong>{' '}
                  {[rec.importerParty, ...(rec.customerParties || [])].filter(Boolean).join(' • ')}
                </div>
              )}

              {rec.mlPostRailReason && (
                <div className="p-2.5 rounded-xl bg-slate-50 border border-slate-200 text-[11px] text-slate-700">
                  <strong>ML Post-Rail-Out 4–7d Holiday Buffer:</strong> {rec.mlPostRailReason}
                </div>
              )}
            </div>

            <div className="bg-slate-100 px-4 py-3 border-t border-slate-200 flex items-center justify-between">
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={handleSyncNow}
                  disabled={syncing}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white font-bold text-xs cursor-pointer disabled:opacity-50"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${syncing ? 'animate-spin' : ''}`} />
                  <span>{syncing ? 'Syncing Agent...' : 'Sync Live Now'}</span>
                </button>
                <span className="text-[10px] text-slate-500 font-semibold">
                  Auto-updates nightly at 12:00 AM IST
                </span>
              </div>
              <button
                type="button"
                onClick={() => setModalOpen(false)}
                className="px-4 py-1.5 rounded-lg bg-slate-900 text-white font-bold text-xs cursor-pointer"
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
