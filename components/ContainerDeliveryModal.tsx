'use client';

import React, { useEffect, useState } from 'react';
import { PackageCheck, AlertCircle, X, CheckCircle2, Clock } from 'lucide-react';
import {
  StatusSuccessAnimatedPopup,
  type StatusSuccessPayload,
} from '@/components/StatusUpdateAnimatedPopup';

interface ContainerDeliveryModalProps {
  isOpen: boolean;
  container: string;
  receiptNo: string;
  onClose: () => void;
  onDeliveredSuccess?: (container: string) => void;
}

export default function ContainerDeliveryModal({
  isOpen,
  container,
  receiptNo,
  onClose,
  onDeliveredSuccess,
}: ContainerDeliveryModalProps) {
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [deliveryDate, setDeliveryDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [successPayload, setSuccessPayload] = useState<StatusSuccessPayload | null>(null);

  useEffect(() => {
    if (isOpen) {
      setDeliveryDate(new Date().toISOString().slice(0, 10));
      setError(null);
    }
  }, [isOpen, container]);

  if (successPayload) {
    return (
      <StatusSuccessAnimatedPopup
        payload={successPayload}
        onClose={() => {
          setSuccessPayload(null);
          onClose();
        }}
      />
    );
  }

  if (!isOpen || !container) return null;

  const handleConfirmDeliver = async () => {
    if (!deliveryDate) {
      setError('Delivery date is mandatory.');
      return;
    }

    setIsSubmitting(true);
    setError(null);

    try {
      const res = await fetch('/api/containers/deliver', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          container: container.trim(),
          isDelivered: true,
          deliveryDate,
          // Biller is allowed to override ETA/status gates, but must provide the date above.
          confirmBeforeEta: true,
        }),
      });

      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || 'Failed to update container status');
      }

      if (onDeliveredSuccess) {
        onDeliveredSuccess(container.trim());
      }
      setSuccessPayload({
        targetLabel: `Container ${container.trim()}`,
        status: 'Delivered',
        dateLabel: 'Delivery Date',
        dateValue: deliveryDate,
        message: `Container '${container.trim()}' marked as Delivered.`,
      });
    } catch (err: any) {
      console.error('Error marking container delivered:', err);
      setError(err?.message || 'Error updating container status');
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-[100] flex items-center justify-center p-4 bg-black/80 backdrop-blur-md animate-in fade-in duration-200">
      <div className="bg-slate-900 border-2 border-emerald-500/50 rounded-3xl p-5 sm:p-6 max-w-md w-full shadow-2xl space-y-4">
        {/* Header */}
        <div className="flex items-center justify-between border-b border-slate-800 pb-3">
          <div className="flex items-center space-x-2.5">
            <div className="p-2.5 bg-emerald-500/20 text-emerald-400 rounded-2xl border border-emerald-500/30">
              <PackageCheck className="w-6 h-6" />
            </div>
            <div>
              <h3 className="text-base font-black text-white flex items-center space-x-1.5">
                <span>Mark Container as Delivered?</span>
              </h3>
              <p className="text-xs text-emerald-400 font-bold">
                Container: {container}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 text-slate-400 hover:text-white rounded-xl hover:bg-slate-800 transition"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Content */}
        <div className="space-y-3 text-xs">
          <div className="p-3.5 bg-emerald-950/40 border border-emerald-500/30 rounded-2xl space-y-2">
            <div className="flex items-start space-x-2 text-emerald-200">
              <CheckCircle2 className="w-4 h-4 text-emerald-400 mt-0.5 flex-shrink-0" />
              <span>
                Cargo selected from Container <strong className="text-white font-mono">{container}</strong>{receiptNo ? ` (Marka: ${receiptNo})` : ''}.
              </span>
            </div>
            <p className="text-slate-300 leading-relaxed pl-6">
              Need to mark container <strong className="text-emerald-300">{container}</strong> as{' '}
              <span className="font-bold text-white underline">Delivered</span>?
              <br />
              <span className="text-[11px] text-amber-300 block mt-1">
                ⚠️ Container must be marked as Delivered before creating bills.
              </span>
            </p>
          </div>

          <label className="block space-y-1.5">
            <span className="text-xs font-black uppercase tracking-wide text-amber-300">Delivery Date (Required)</span>
            <input
              type="date"
              value={deliveryDate}
              onChange={(event) => setDeliveryDate(event.target.value)}
              required
              className="w-full rounded-xl border border-amber-500/50 bg-slate-950 px-3 py-2.5 text-sm font-bold text-white outline-none focus:ring-2 focus:ring-amber-500"
            />
            <span className="block text-[10px] text-slate-400">Biller override is recorded using this delivery date.</span>
          </label>

          <div className="flex items-center space-x-2 text-[11px] text-slate-400 bg-slate-950/60 p-2.5 rounded-xl border border-slate-800">
            <Clock className="w-4 h-4 text-amber-400 flex-shrink-0" />
            <span>
              Once marked delivered, tracking will show "Delivered" and this popup will not appear again for this container.
            </span>
          </div>

          {error && (
            <div className="p-3 bg-red-950/80 border border-red-500/50 rounded-xl text-red-200 text-xs flex items-center space-x-2">
              <AlertCircle className="w-4 h-4 text-red-400 flex-shrink-0" />
              <span>{error}</span>
            </div>
          )}
        </div>

        {/* Action Buttons (Mobile friendly full-width flex) */}
        <div className="pt-2 flex flex-col sm:flex-row gap-2.5">
          <button
            type="button"
            disabled={isSubmitting}
            onClick={handleConfirmDeliver}
            className="flex-1 py-3 px-4 bg-gradient-to-r from-emerald-600 to-teal-600 hover:from-emerald-500 hover:to-teal-500 active:scale-95 text-white font-black rounded-2xl text-xs sm:text-sm transition flex items-center justify-center space-x-2 shadow-lg shadow-emerald-950/50 disabled:opacity-50"
          >
            <CheckCircle2 className="w-4 h-4" />
            <span>{isSubmitting ? 'Updating Status...' : 'Yes, Mark Delivered (हाँ, डिलीवर करें)'}</span>
          </button>

          <button
            type="button"
            disabled={isSubmitting}
            onClick={onClose}
            className="py-3 px-4 bg-slate-800 hover:bg-slate-700 text-slate-300 font-bold rounded-2xl text-xs sm:text-sm transition flex items-center justify-center space-x-1 border border-slate-700 hover:border-slate-600"
          >
            <span>Not Now (बाद में)</span>
          </button>
        </div>
      </div>
    </div>
  );
}
