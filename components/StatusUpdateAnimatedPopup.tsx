'use client';

import React, { useEffect } from 'react';
import { Calendar, CheckCircle2, PackageCheck, Ship, Sparkles, Truck, X } from 'lucide-react';

export interface StatusConfirmPayload {
  title?: string;
  targetLabel: string; // e.g. "Container USSI-383"
  oldStatus: string;
  newStatus: string;
  dateLabel?: string; // e.g. "Actual Delivery Date *" or "Port Arrival Date"
  dateValue: string;
  requiresDate: boolean;
  onDateChange: (val: string) => void;
  onConfirm: () => void;
  onCancel: () => void;
  isSubmitting?: boolean;
}

export interface StatusSuccessPayload {
  targetLabel: string;
  status: string;
  dateLabel?: string;
  dateValue?: string;
  updatedBy?: string;
  message?: string;
}

function getStatusTheme(status: string) {
  const s = (status || '').toLowerCase();
  if (s.includes('deliver')) {
    return {
      gradient: 'from-emerald-500 via-teal-500 to-green-600',
      badge: 'bg-emerald-100 text-emerald-800 border-emerald-300',
      ring: 'ring-emerald-400/50',
      icon: PackageCheck,
    };
  }
  if (s.includes('clearance') || s.includes('custom')) {
    return {
      gradient: 'from-purple-500 via-indigo-500 to-violet-600',
      badge: 'bg-purple-100 text-purple-800 border-purple-300',
      ring: 'ring-purple-400/50',
      icon: Sparkles,
    };
  }
  if (s.includes('arriv')) {
    return {
      gradient: 'from-teal-500 via-cyan-500 to-sky-600',
      badge: 'bg-teal-100 text-teal-800 border-teal-300',
      ring: 'ring-teal-400/50',
      icon: Ship,
    };
  }
  if (s.includes('transit')) {
    return {
      gradient: 'from-blue-500 via-indigo-500 to-sky-600',
      badge: 'bg-blue-100 text-blue-800 border-blue-300',
      ring: 'ring-blue-400/50',
      icon: Truck,
    };
  }
  return {
    gradient: 'from-amber-500 via-orange-500 to-amber-600',
    badge: 'bg-amber-100 text-amber-800 border-amber-300',
    ring: 'ring-amber-400/50',
    icon: CheckCircle2,
  };
}

export function StatusConfirmPopup({ payload }: { payload: StatusConfirmPayload | null }) {
  if (!payload) return null;
  const theme = getStatusTheme(payload.newStatus);
  const Icon = theme.icon;

  return (
    <div
      className="fixed inset-0 z-[120] flex items-center justify-center bg-slate-950/70 p-4 backdrop-blur-sm animate-in fade-in duration-200"
      onClick={payload.onCancel}
    >
      <div
        className="w-full max-w-md overflow-hidden rounded-3xl border border-slate-200 bg-white shadow-2xl animate-in zoom-in-95 duration-200"
        onClick={(e) => e.stopPropagation()}
      >
        <div className={`bg-gradient-to-r ${theme.gradient} px-5 py-4 text-white flex items-center justify-between`}>
          <div className="flex items-center gap-2.5">
            <div className="rounded-xl bg-white/20 p-2 backdrop-blur-xs">
              <Icon className="h-5 w-5 text-white" />
            </div>
            <div>
              <h3 className="text-sm font-black tracking-wide">
                {payload.title || 'Confirm Status Update'}
              </h3>
              <p className="text-[11px] text-white/90 font-medium">{payload.targetLabel}</p>
            </div>
          </div>
          <button
            type="button"
            onClick={payload.onCancel}
            className="rounded-lg bg-white/15 p-1 text-white hover:bg-white/25"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="p-5 space-y-4">
          <div className="flex items-center justify-center gap-2 rounded-2xl border border-slate-200 bg-slate-50 px-3 py-3 text-xs">
            <span className="rounded-lg border border-slate-300 bg-white px-2.5 py-1 font-bold text-slate-600">
              {payload.oldStatus || 'Pending'}
            </span>
            <span className="font-black text-slate-400">➔</span>
            <span className={`rounded-lg border px-2.5 py-1 font-black ${theme.badge}`}>
              {payload.newStatus}
            </span>
          </div>

          {payload.requiresDate && (
            <div className="space-y-1.5 rounded-2xl border border-emerald-200 bg-emerald-50/60 p-3.5">
              <label className="flex items-center gap-1.5 text-[11px] font-black uppercase tracking-wider text-emerald-900">
                <Calendar className="h-3.5 w-3.5 text-emerald-600" />
                <span>{payload.dateLabel || 'Applicable Status Date *'}</span>
              </label>
              <input
                type="date"
                value={payload.dateValue}
                onChange={(e) => payload.onDateChange(e.target.value)}
                className="w-full rounded-xl border border-emerald-300 bg-white px-3 py-2 font-mono text-xs font-bold text-slate-900 focus:outline-none focus:ring-2 focus:ring-emerald-500"
              />
              <p className="text-[10px] text-emerald-800">
                Today&apos;s date is selected by default. You can change it if needed.
              </p>
            </div>
          )}

          <div className="flex items-center justify-end gap-2.5 pt-1">
            <button
              type="button"
              onClick={payload.onCancel}
              disabled={payload.isSubmitting}
              className="rounded-xl border border-slate-200 bg-slate-100 px-4 py-2 text-xs font-bold text-slate-700 hover:bg-slate-200 transition"
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={payload.isSubmitting || (payload.requiresDate && !payload.dateValue)}
              onClick={payload.onConfirm}
              className={`rounded-xl bg-gradient-to-r ${theme.gradient} px-5 py-2 text-xs font-black text-white shadow-lg transition hover:opacity-95 disabled:opacity-50`}
            >
              {payload.isSubmitting ? 'Updating...' : 'Confirm & Update Status'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

export function StatusSuccessAnimatedPopup({
  payload,
  onClose,
}: {
  payload: StatusSuccessPayload | null;
  onClose: () => void;
}) {
  useEffect(() => {
    if (!payload) return;
    const t = setTimeout(onClose, 4500);
    return () => clearTimeout(t);
  }, [payload, onClose]);

  if (!payload) return null;
  const theme = getStatusTheme(payload.status);
  const Icon = theme.icon;

  return (
    <div
      className="fixed inset-0 z-[130] flex items-center justify-center bg-slate-950/60 p-4 backdrop-blur-sm animate-in fade-in duration-200"
      onClick={onClose}
    >
      <div
        className={`relative w-full max-w-sm overflow-hidden rounded-3xl border border-white/40 bg-white p-6 text-center shadow-2xl ring-4 ${theme.ring} animate-in zoom-in-95 duration-300`}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="mx-auto mb-3 flex h-16 w-16 items-center justify-center rounded-full bg-gradient-to-br from-emerald-400 to-teal-600 text-white shadow-lg animate-bounce">
          <Icon className="h-8 w-8" />
        </div>
        <div className="inline-flex items-center gap-1 rounded-full bg-emerald-50 px-3 py-0.5 text-[10px] font-black uppercase tracking-wider text-emerald-700 border border-emerald-200 mb-2">
          <Sparkles className="h-3 w-3" /> Status Updated
        </div>
        <h3 className="text-base font-black text-slate-900">{payload.targetLabel}</h3>
        <div className="mt-2 flex items-center justify-center">
          <span className={`rounded-xl border px-3.5 py-1 text-xs font-black ${theme.badge}`}>
            ✓ {payload.status}
          </span>
        </div>
        {payload.dateValue && (
          <div className="mt-2.5 inline-flex items-center gap-1.5 rounded-lg bg-slate-100 px-3 py-1 text-[11px] font-mono font-bold text-slate-700">
            <Calendar className="h-3.5 w-3.5 text-slate-500" />
            <span>
              {payload.dateLabel ? `${payload.dateLabel}: ` : ''}
              {payload.dateValue}
            </span>
          </div>
        )}
        <p className="mt-2.5 text-xs text-slate-600">
          {payload.message || 'Your container status has been updated successfully.'}
        </p>
        {payload.updatedBy && (
          <p className="mt-1 text-[10px] font-medium text-slate-400">Updated by {payload.updatedBy}</p>
        )}
        <button
          type="button"
          onClick={onClose}
          className={`mt-4 w-full rounded-xl bg-gradient-to-r ${theme.gradient} py-2.5 text-xs font-black text-white shadow-md hover:opacity-95 transition`}
        >
          Done
        </button>
      </div>
    </div>
  );
}
