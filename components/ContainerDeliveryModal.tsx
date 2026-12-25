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
  const [confirmStep, setConfirmStep] = useState<1 | 2>(1);
  const [manualContainerInput, setManualContainerInput] = useState('');
  const [existingDeliveryDate, setExistingDeliveryDate] = useState('');
  const [isContainerAlreadyDelivered, setIsContainerAlreadyDelivered] = useState(false);
  const [confirmDateInput, setConfirmDateInput] = useState('');
  const [successPayload, setSuccessPayload] = useState<StatusSuccessPayload | null>(null);

  useEffect(() => {
    if (isOpen && container) {
      setDeliveryDate(new Date().toISOString().slice(0, 10));
      setConfirmStep(1);
      setManualContainerInput('');
      setConfirmDateInput('');
      setExistingDeliveryDate('');
      setIsContainerAlreadyDelivered(false);
      setError(null);
      fetch(`/api/admin/container-details?container=${encodeURIComponent(container.trim())}`)
        .then((r) => (r.ok ? r.json() : null))
        .then((d) => {
          if (d?.deliveryDate) {
            setExistingDeliveryDate(d.deliveryDate);
            setDeliveryDate(d.deliveryDate);
          }
          if (d?.isDelivered || /^delivered$/i.test(String(d?.status || ''))) {
            setIsContainerAlreadyDelivered(true);
          }
        })
        .catch(() => {});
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

  const normalizedTarget = container.trim().toLowerCase();
  const isManualMatch = Boolean(normalizedTarget && manualContainerInput.trim().toLowerCase() === normalizedTarget);
  const isChangingLockedDate = Boolean(
    isContainerAlreadyDelivered &&
      existingDeliveryDate &&
      deliveryDate &&
      deliveryDate.trim() !== existingDeliveryDate.trim()
  );
  const isDateConfirmMatch = !isChangingLockedDate || confirmDateInput.trim() === deliveryDate.trim();

  const handleFirstConfirmStep = () => {
    if (!deliveryDate) {
      setError('Delivery date is mandatory.');
      return;
    }
    if (isChangingLockedDate) {
      const ok1 = window.confirm(
        `Confirmation 1/2: Container "${container.trim()}" is already Delivered on ${existingDeliveryDate}. Are you sure you want to change its delivery date to ${deliveryDate}?`
      );
      if (!ok1) return;
    }
    setError(null);
    setManualContainerInput('');
    setConfirmDateInput('');
    setConfirmStep(2);
  };

  const handleConfirmDeliver = async () => {
    if (!deliveryDate) {
      setError('Delivery date is mandatory.');
      return;
    }
    if (!isManualMatch) {
      setError(`Please type exact container number "${container.trim()}" to confirm.`);
      return;
    }
    if (isChangingLockedDate && confirmDateInput.trim() !== deliveryDate.trim()) {
      setError(`Confirmation 2/2: Please re-enter the exact new delivery date "${deliveryDate}" below.`);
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
          confirmBeforeEta: true,
          confirmedContainer: manualContainerInput.trim(),
          confirmDeliveryDateChange1: isChangingLockedDate ? true : undefined,
          confirmDeliveryDateChange2: isChangingLockedDate ? confirmDateInput.trim() : undefined,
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
        {confirmStep === 1 ? (
          <>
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
                <span className="block text-[10px] text-slate-400">
                  ML ETA updates continue normally; user manual delivery confirmation is allowed on any date after 2-step verification.
                </span>
              </label>

              {error && (
                <div className="p-3 bg-red-950/80 border border-red-500/50 rounded-xl text-red-200 text-xs flex items-center space-x-2">
                  <AlertCircle className="w-4 h-4 text-red-400 flex-shrink-0" />
                  <span>{error}</span>
                </div>
              )}
            </div>

            <div className="pt-2 flex flex-col sm:flex-row gap-2.5">
              <button
                type="button"
                disabled={isSubmitting}
                onClick={handleFirstConfirmStep}
                className="flex-1 py-3 px-4 bg-gradient-to-r from-emerald-600 to-teal-600 hover:from-emerald-500 hover:to-teal-500 active:scale-95 text-white font-black rounded-2xl text-xs sm:text-sm transition flex items-center justify-center space-x-2 shadow-lg shadow-emerald-950/50 disabled:opacity-50"
              >
                <CheckCircle2 className="w-4 h-4" />
                <span>Yes, Mark Delivered (हाँ, डिलीवर करें)</span>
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
          </>
        ) : (
          <>
            <div className="space-y-3 text-xs">
              <div className="p-3.5 bg-amber-950/40 border border-amber-500/40 rounded-2xl space-y-1.5">
                <p className="text-amber-200 font-black text-xs sm:text-sm">
                  दोहरी पुष्टि / Second Confirmation Required
                </p>
                <p className="text-slate-200 leading-relaxed">
                  क्या आप सचमुच कंटेनर <strong className="text-white font-mono">{container}</strong> को तारीख{' '}
                  <strong className="text-amber-300 font-mono">{deliveryDate}</strong> को{' '}
                  <strong className="text-emerald-300">Delivered</strong> मार्क करना चाहते हैं?
                </p>
                <p className="text-[11px] text-slate-400">
                  Are you sure you want to mark container {container} as Delivered on {deliveryDate}?
                </p>
              </div>

              <label className="block space-y-1.5">
                <span className="text-xs font-black uppercase tracking-wide text-emerald-300">
                  कंटेनर नंबर मैन्युअल दर्ज करें / Enter Exact Container No ({container.trim()})
                </span>
                <input
                  type="text"
                  autoComplete="off"
                  autoFocus
                  value={manualContainerInput}
                  onChange={(event) => {
                    setManualContainerInput(event.target.value);
                    if (error) setError(null);
                  }}
                  placeholder={`Type ${container.trim()} manually`}
                  className="w-full rounded-xl border border-emerald-500/50 bg-slate-950 px-3 py-2.5 text-sm font-mono font-bold text-white outline-none focus:ring-2 focus:ring-emerald-500 uppercase"
                />
                <span className={`block text-[11px] font-bold ${isManualMatch ? 'text-emerald-400' : 'text-slate-400'}`}>
                  {isManualMatch
                    ? `✓ Container "${container.trim()}" verified manually`
                    : `पुष्टि के लिए ऊपर "${container.trim()}" टाइप करें`}
                </span>
              </label>

              {isChangingLockedDate && (
                <label className="block space-y-1.5 pt-2 border-t border-amber-500/30">
                  <span className="text-xs font-black text-rose-300 block">
                    Confirmation 2/2: Re-enter new Delivery Date ({deliveryDate}) to unlock locked date
                  </span>
                  <input
                    type="date"
                    value={confirmDateInput}
                    onChange={(event) => {
                      setConfirmDateInput(event.target.value);
                      if (error) setError(null);
                    }}
                    className="w-full rounded-xl border border-rose-500/60 bg-slate-950 px-3 py-2.5 text-sm font-mono font-bold text-white outline-none focus:ring-2 focus:ring-rose-500"
                  />
                </label>
              )}

              {error && (
                <div className="p-3 bg-red-950/80 border border-red-500/50 rounded-xl text-red-200 text-xs flex items-center space-x-2">
                  <AlertCircle className="w-4 h-4 text-red-400 flex-shrink-0" />
                  <span>{error}</span>
                </div>
              )}
            </div>

            <div className="pt-2 flex flex-col sm:flex-row gap-2.5">
              <button
                type="button"
                disabled={isSubmitting || !isManualMatch || !isDateConfirmMatch}
                onClick={handleConfirmDeliver}
                className="flex-1 py-3 px-4 bg-gradient-to-r from-emerald-600 to-teal-600 hover:from-emerald-500 hover:to-teal-500 active:scale-95 text-white font-black rounded-2xl text-xs sm:text-sm transition flex items-center justify-center space-x-2 shadow-lg shadow-emerald-950/50 disabled:opacity-40 disabled:cursor-not-allowed"
              >
                <CheckCircle2 className="w-4 h-4" />
                <span>{isSubmitting ? 'Updating Status...' : 'Final Confirm Delivery (पक्का करें)'}</span>
              </button>

              <button
                type="button"
                disabled={isSubmitting}
                onClick={() => {
                  setConfirmStep(1);
                  setManualContainerInput('');
                  setError(null);
                }}
                className="py-3 px-4 bg-slate-800 hover:bg-slate-700 text-slate-300 font-bold rounded-2xl text-xs sm:text-sm transition flex items-center justify-center space-x-1 border border-slate-700 hover:border-slate-600"
              >
                <span>← Back (वापस)</span>
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
