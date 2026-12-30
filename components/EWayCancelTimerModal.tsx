'use client';

import React, { useState, useEffect, useMemo } from 'react';
import {
  Clock,
  Timer,
  CheckCircle2,
  AlertCircle,
  X,
  ShieldAlert,
  Sparkles,
  Building2,
  UserCheck,
  Truck,
  IndianRupee,
  MapPin,
  Calendar,
  Hourglass,
  Ban,
  Copy,
  Check,
  ChevronDown,
  Search,
  ExternalLink,
  Zap,
} from 'lucide-react';

interface EWayCancelTimerModalProps {
  isOpen: boolean;
  onClose: () => void;
  bill: any | null;
  allBills?: any[];
  initialMode?: 'cancel' | 'extend';
  onSuccess?: (billId: string, scheduledAt: string | null, actionType?: 'cancel' | 'extend') => void;
}

export default function EWayCancelTimerModal({
  isOpen,
  onClose,
  bill: propBill,
  allBills = [],
  initialMode = 'cancel',
  onSuccess,
}: EWayCancelTimerModalProps) {
  // Active Bill Selection State
  const [selectedBillId, setSelectedBillId] = useState<string>('');
  const [activeTab, setActiveTab] = useState<'cancel' | 'extend'>(initialMode);
  const [searchFilter, setSearchFilter] = useState<string>('');
  const [filterSellerGstin, setFilterSellerGstin] = useState<string>('');
  const [filterDate, setFilterDate] = useState<string>('');
  const [isUserManualDistance, setIsUserManualDistance] = useState<boolean>(false);
  const [copiedEwb, setCopiedEwb] = useState<boolean>(false);

  // Cancellation State
  const [cancelDateTime, setCancelDateTime] = useState<string>('');
  const [cancelReasonCode, setCancelReasonCode] = useState<string>('2');
  const [cancelRemarks, setCancelRemarks] = useState<string>('Order cancelled by customer before dispatch');

  // Validity Extension State
  const [extendDateTime, setExtendDateTime] = useState<string>('');
  const [extendRemainingDistance, setExtendRemainingDistance] = useState<number>(100);
  const [extendReasonCode, setExtendReasonCode] = useState<number>(4);
  const [extendRemarks, setExtendRemarks] = useState<string>('Validity auto-extended by AI Agent due to transit congestion');
  const [extendFromPlace, setExtendFromPlace] = useState<string>('Delhi');
  const [extendFromPincode, setExtendFromPincode] = useState<string>('110042');
  const [extendVehicleNo, setExtendVehicleNo] = useState<string>('');

  // Status & Submission State
  const [isSubmitting, setIsSubmitting] = useState<boolean>(false);
  const [isExecutingImmediate, setIsExecutingImmediate] = useState<boolean>(false);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  // Unique Sellers List for Company Filter
  const sellerOptions = useMemo(() => {
    const map = new Map<string, string>();
    (allBills || []).forEach((b) => {
      const gstin = (b.sellerGstin || b.sellerGst || '').trim();
      const name = (b.sellerName || 'Nordex International').trim();
      if (gstin) map.set(gstin, name);
    });
    return Array.from(map.entries()).map(([gstin, name]) => ({ gstin, name }));
  }, [allBills]);

  // Robust Date and Time Parser (guarantees both Date AND Time are displayed cleanly)
  const parseAndFormatDateTime = (dateStr?: string | null, fallbackDate?: string | null) => {
    if (!dateStr && !fallbackDate) return '—';
    const raw = (dateStr || fallbackDate || '').trim();
    if (!raw) return '—';

    const ddmmyyyyMatch = raw.match(/^(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{4})(?:\s+(\d{1,2}):(\d{2})(?::(\d{2}))?(?:\s*(AM|PM))?)?/i);
    if (ddmmyyyyMatch) {
      const [, d, m, y, h, min, , ampm] = ddmmyyyyMatch;
      let hour = h ? parseInt(h, 10) : 0;
      let minute = min ? parseInt(min, 10) : 0;
      if (ampm) {
        if (ampm.toUpperCase() === 'PM' && hour < 12) hour += 12;
        if (ampm.toUpperCase() === 'AM' && hour === 12) hour = 0;
      }
      if (!h && fallbackDate) {
        try {
          const fb = new Date(fallbackDate);
          if (!isNaN(fb.getTime())) {
            hour = fb.getHours();
            minute = fb.getMinutes();
          }
        } catch {}
      }
      const dObj = new Date(parseInt(y, 10), parseInt(m, 10) - 1, parseInt(d, 10), hour, minute);
      return dObj.toLocaleString('en-IN', {
        day: '2-digit',
        month: 'short',
        year: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
        hour12: true,
      });
    }

    try {
      const d = new Date(raw);
      if (!isNaN(d.getTime())) {
        return d.toLocaleString('en-IN', {
          day: '2-digit',
          month: 'short',
          year: 'numeric',
          hour: '2-digit',
          minute: '2-digit',
          hour12: true,
        });
      }
    } catch {}

    return raw;
  };

  // Filter bills that have an E-Way Bill Number, filtered by Seller Company and Date
  const filteredEwayBills = useMemo(() => {
    return (allBills || []).filter((b) => {
      if (!b || !b.eWayBillNo) return false;

      // Filter by Seller Company
      if (filterSellerGstin) {
        const bGst = String(b.sellerGstin || b.sellerGst || '').trim().toUpperCase();
        if (bGst && bGst !== filterSellerGstin.trim().toUpperCase()) return false;
      }

      // Filter by Date
      if (filterDate) {
        const rawDate = b.eWayBillDate || b.createdAt || '';
        if (rawDate) {
          let billDatePart = '';
          const match = rawDate.match(/^(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{4})/);
          if (match) {
            const [, d, m, y] = match;
            billDatePart = `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
          } else {
            try {
              const d = new Date(rawDate);
              if (!isNaN(d.getTime())) billDatePart = d.toISOString().slice(0, 10);
            } catch {}
          }
          if (billDatePart && billDatePart !== filterDate) return false;
        }
      }

      return true;
    });
  }, [allBills, filterSellerGstin, filterDate]);

  // Fallback list of all active eway bills
  const ewayBillsList = useMemo(() => {
    return (allBills || []).filter((b) => Boolean(b && b.eWayBillNo));
  }, [allBills]);

  // Resolve currently active bill (defaults to first filtered bill so fields are NEVER blank!)
  const currentBill = useMemo(() => {
    if (selectedBillId) {
      const found = (allBills || []).find((b) => b._id === selectedBillId);
      if (found) return found;
    }
    if (filteredEwayBills.length > 0) return filteredEwayBills[0];
    if (propBill) return propBill;
    if (ewayBillsList.length > 0) return ewayBillsList[0];
    return null;
  }, [selectedBillId, filteredEwayBills, propBill, allBills, ewayBillsList]);

  // Distance calculations (70% and 40%, never zero)
  const transitDist = Number(currentBill?.distance || 100);
  const calc70 = Math.max(10, Math.round(transitDist * 0.70));
  const calc40 = Math.max(10, Math.round(transitDist * 0.40));

  const applyDistancePreset = (pct: number) => {
    const val = Math.max(10, Math.round(transitDist * (pct / 100)));
    setExtendRemainingDistance(val);
    setIsUserManualDistance(true);
  };

  // Statutory 24-Hour Cancellation Limit Check
  const billGenTimestamp = useMemo(() => {
    if (!currentBill) return 0;
    const raw = (currentBill.eWayBillDate || currentBill.createdAt || '').trim();
    if (!raw) return 0;
    const match = raw.match(/^(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{4})(?:\s+(\d{1,2}):(\d{2})(?::(\d{2}))?(?:\s*(AM|PM))?)?/i);
    if (match) {
      const [, d, m, y, h, min, , ampm] = match;
      let hour = h ? parseInt(h, 10) : 0;
      let minute = min ? parseInt(min, 10) : 0;
      if (ampm) {
        if (ampm.toUpperCase() === 'PM' && hour < 12) hour += 12;
        if (ampm.toUpperCase() === 'AM' && hour === 12) hour = 0;
      }
      return new Date(parseInt(y, 10), parseInt(m, 10) - 1, parseInt(d, 10), hour, minute).getTime();
    }
    const parsed = new Date(raw).getTime();
    if (!isNaN(parsed)) return parsed;
    if (currentBill.createdAt) {
      const c = new Date(currentBill.createdAt).getTime();
      if (!isNaN(c)) return c;
    }
    return 0;
  }, [currentBill]);

  const maxCancelTimestamp = useMemo(() => {
    return billGenTimestamp > 0 ? billGenTimestamp + 24 * 3600 * 1000 : 0;
  }, [billGenTimestamp]);

  const safeMaxCancelTimestamp = useMemo(() => {
    return billGenTimestamp > 0 ? billGenTimestamp + 23.5 * 3600 * 1000 : 0;
  }, [billGenTimestamp]);

  const cancelValidation = useMemo(() => {
    if (!cancelDateTime) return { isInvalid: false, isPast: false, isExceeded24h: false };
    const cancelTime = new Date(cancelDateTime).getTime();
    if (isNaN(cancelTime)) return { isInvalid: false, isPast: false, isExceeded24h: false };
    const isPast = cancelTime <= Date.now();
    const isExceeded24h = maxCancelTimestamp > 0 && cancelTime > maxCancelTimestamp;
    return {
      isInvalid: isPast || isExceeded24h,
      isPast,
      isExceeded24h,
    };
  }, [cancelDateTime, maxCancelTimestamp]);

  // Synchronize when modal opens or bill changes
  useEffect(() => {
    if (!isOpen) return;

    setErrorMsg(null);
    setSuccessMsg(null);
    setActiveTab(initialMode);

    if (propBill?._id) {
      setSelectedBillId(propBill._id);
    } else if (ewayBillsList.length > 0 && !selectedBillId) {
      setSelectedBillId(ewayBillsList[0]._id);
    }
  }, [isOpen, propBill, initialMode, ewayBillsList]);

  // Populate form fields based on active currentBill
  useEffect(() => {
    if (!currentBill) return;

    setErrorMsg(null);
    setSuccessMsg(null);

    // 1. Populate Cancellation schedule
    if (currentBill.autoCancelScheduledAt) {
      const dt = new Date(currentBill.autoCancelScheduledAt);
      if (!isNaN(dt.getTime())) {
        const tzOffset = dt.getTimezoneOffset() * 60000;
        const localISOTime = new Date(dt.getTime() - tzOffset).toISOString().slice(0, 16);
        setCancelDateTime(localISOTime);
      }
      setCancelReasonCode(currentBill.autoCancelReasonCode || '2');
      setCancelRemarks(currentBill.autoCancelRemarks || 'Order cancelled by customer before dispatch');
    } else {
      // Default cancel preset: +2 hours from now
      applyPresetCancelHours(2);
      setCancelReasonCode('2');
      setCancelRemarks('Order cancelled by customer before dispatch');
    }

    // 2. Populate Extension schedule
    if (currentBill.autoExtendScheduledAt) {
      const dt = new Date(currentBill.autoExtendScheduledAt);
      if (!isNaN(dt.getTime())) {
        const tzOffset = dt.getTimezoneOffset() * 60000;
        const localISOTime = new Date(dt.getTime() - tzOffset).toISOString().slice(0, 16);
        setExtendDateTime(localISOTime);
      }
      setExtendRemainingDistance(currentBill.autoExtendRemainingDistance || 100);
      setExtendReasonCode(currentBill.autoExtendReasonCode || 4);
      setExtendRemarks(currentBill.autoExtendRemarks || 'Validity auto-extended by AI Agent due to transit congestion');
    } else {
      // Default extend preset: 2 hours before validUpto or +12 hours
      if (currentBill.eWayBillValidUpto) {
        applyPresetExtendFromExpiry(currentBill.eWayBillValidUpto, 2);
      } else {
        applyPresetExtendHours(12);
      }
      if (!isUserManualDistance) {
        setExtendRemainingDistance(Math.max(10, Math.round((Number(currentBill.distance) || 100) * 0.70)));
      }
      setExtendReasonCode(4);
      setExtendRemarks('Validity auto-extended by AI Agent due to transit progress');
    }

    setExtendFromPlace(currentBill.sellerCity || 'Delhi');
    setExtendFromPincode(currentBill.sellerPincode || '110042');
    setExtendVehicleNo(currentBill.vehicleNumber || '');
  }, [currentBill]);

  // Helper date presets for Auto-Cancel
  const applyPresetCancelHours = (hours: number) => {
    const target = new Date(Date.now() + hours * 3600 * 1000);
    const tzOffset = target.getTimezoneOffset() * 60000;
    const localISOTime = new Date(target.getTime() - tzOffset).toISOString().slice(0, 16);
    setCancelDateTime(localISOTime);
  };

  const applyPresetCancelMinutes = (mins: number) => {
    const target = new Date(Date.now() + mins * 60 * 1000);
    const tzOffset = target.getTimezoneOffset() * 60000;
    const localISOTime = new Date(target.getTime() - tzOffset).toISOString().slice(0, 16);
    setCancelDateTime(localISOTime);
  };

  // Helper date presets for Auto-Extend
  const applyPresetExtendHours = (hours: number) => {
    const target = new Date(Date.now() + hours * 3600 * 1000);
    const tzOffset = target.getTimezoneOffset() * 60000;
    const localISOTime = new Date(target.getTime() - tzOffset).toISOString().slice(0, 16);
    setExtendDateTime(localISOTime);
  };

  const applyPresetExtendFromExpiry = (expiryDateStr: string, hoursBefore: number) => {
    try {
      const expDate = new Date(expiryDateStr);
      if (!isNaN(expDate.getTime())) {
        const target = new Date(expDate.getTime() - hoursBefore * 3600 * 1000);
        const tzOffset = target.getTimezoneOffset() * 60000;
        const localISOTime = new Date(target.getTime() - tzOffset).toISOString().slice(0, 16);
        setExtendDateTime(localISOTime);
        return;
      }
    } catch {}
    applyPresetExtendHours(12);
  };

  const handleCopyEwb = () => {
    if (!currentBill?.eWayBillNo) return;
    if (typeof navigator !== 'undefined' && navigator.clipboard) {
      navigator.clipboard.writeText(currentBill.eWayBillNo);
      setCopiedEwb(true);
      setTimeout(() => setCopiedEwb(false), 2000);
    }
  };

  // -------------------------------------------------------------
  // Submit: Schedule AI Agent to Auto-Cancel at Date & Time
  // -------------------------------------------------------------
  const handleScheduleCancel = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!currentBill?._id) {
      setErrorMsg('Please select an E-Way Bill to schedule.');
      return;
    }

    if (!cancelDateTime) {
      setErrorMsg('Please select a cancellation date and time for the AI Agent.');
      return;
    }

    const scheduledDate = new Date(cancelDateTime);
    if (isNaN(scheduledDate.getTime())) {
      setErrorMsg('Invalid date/time format.');
      return;
    }

    if (scheduledDate.getTime() <= Date.now()) {
      setErrorMsg('Please choose a future date and time for the auto-cancel schedule.');
      return;
    }

    setIsSubmitting(true);
    setErrorMsg(null);
    setSuccessMsg(null);

    try {
      const res = await fetch('/api/billing/ewaybill/automation', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'schedule_cancel',
          billId: currentBill._id,
          ewaybill_no: currentBill.eWayBillNo,
          cancelAt: scheduledDate.toISOString(),
          reasonCode: cancelReasonCode,
          remarks: cancelRemarks.trim() || 'Auto-cancelled per user cancellation schedule',
        }),
      });

      const data = await res.json();
      if (!res.ok || !data.success) {
        throw new Error(data.error || 'Failed to schedule auto-cancellation');
      }

      const formattedTime = scheduledDate.toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' });
      const formattedDate = scheduledDate.toLocaleDateString('en-IN');
      setSuccessMsg(
        `✓ AI Agent Auto-Cancel Scheduled! At ${formattedTime} on ${formattedDate}, the agent will automatically cancel E-Way Bill ${currentBill.eWayBillNo} on the Government NIC Portal.`
      );

      if (onSuccess) {
        onSuccess(currentBill._id, scheduledDate.toISOString(), 'cancel');
      }
    } catch (err: any) {
      setErrorMsg(err?.message || 'Failed to schedule auto-cancellation');
    } finally {
      setIsSubmitting(false);
    }
  };

  // -------------------------------------------------------------
  // Submit: Schedule AI Agent to Auto-Extend Validity at Date & Time
  // -------------------------------------------------------------
  const handleScheduleExtend = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!currentBill?._id) {
      setErrorMsg('Please select an E-Way Bill to schedule validity extension.');
      return;
    }

    if (!extendDateTime) {
      setErrorMsg('Please select a date and time for the AI Agent to extend validity.');
      return;
    }

    const scheduledDate = new Date(extendDateTime);
    if (isNaN(scheduledDate.getTime())) {
      setErrorMsg('Invalid date/time format.');
      return;
    }

    if (scheduledDate.getTime() <= Date.now()) {
      setErrorMsg('Please choose a future date and time for the auto-extension schedule.');
      return;
    }

    setIsSubmitting(true);
    setErrorMsg(null);
    setSuccessMsg(null);

    try {
      const res = await fetch('/api/billing/ewaybill/automation', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'schedule_extend',
          billId: currentBill._id,
          ewaybill_no: currentBill.eWayBillNo,
          extendAt: scheduledDate.toISOString(),
          remainingDistance: Number(extendRemainingDistance) || 100,
          reasonCode: Number(extendReasonCode) || 4,
          remarks: extendRemarks.trim() || 'Validity auto-extended by AI Agent timer',
          vehicleNo: extendVehicleNo.trim() || currentBill.vehicleNumber,
        }),
      });

      const data = await res.json();
      if (!res.ok || !data.success) {
        throw new Error(data.error || 'Failed to schedule validity auto-extension');
      }

      const formattedTime = scheduledDate.toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' });
      const formattedDate = scheduledDate.toLocaleDateString('en-IN');
      setSuccessMsg(
        `✓ AI Agent Auto-Extend Scheduled! At ${formattedTime} on ${formattedDate}, the agent will automatically extend validity for E-Way Bill ${currentBill.eWayBillNo} on the Government NIC Portal.`
      );

      if (onSuccess) {
        onSuccess(currentBill._id, scheduledDate.toISOString(), 'extend');
      }
    } catch (err: any) {
      setErrorMsg(err?.message || 'Failed to schedule validity auto-extension');
    } finally {
      setIsSubmitting(false);
    }
  };

  // -------------------------------------------------------------
  // Cancel / Remove Active Timers
  // -------------------------------------------------------------
  const handleRemoveTimer = async (scheduleType: 'cancel' | 'extend') => {
    if (!currentBill?._id) return;
    setIsSubmitting(true);
    setErrorMsg(null);
    setSuccessMsg(null);

    try {
      const res = await fetch('/api/billing/ewaybill/automation', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'cancel_schedule',
          billId: currentBill._id,
          scheduleType,
        }),
      });

      const data = await res.json();
      if (!res.ok || !data.success) {
        throw new Error(data.error || 'Failed to remove automation schedule');
      }

      setSuccessMsg(
        scheduleType === 'cancel'
          ? '✓ Auto-cancellation timer removed. This bill will NOT be cancelled automatically.'
          : '✓ Auto-extension timer removed. This bill will NOT be extended automatically.'
      );

      if (onSuccess) {
        onSuccess(currentBill._id, null, scheduleType);
      }
    } catch (err: any) {
      setErrorMsg(err?.message || 'Failed to remove timer');
    } finally {
      setIsSubmitting(false);
    }
  };

  // -------------------------------------------------------------
  // Immediate Action: Officially Cancel E-Way Bill on Portal Now
  // -------------------------------------------------------------
  const handleImmediateCancel = async () => {
    if (!currentBill?.eWayBillNo) return;
    const confirmMsg = `Are you sure you want to officially cancel E-Way Bill ${currentBill.eWayBillNo} on the Government Portal right now? This action is irreversible.`;
    if (!window.confirm(confirmMsg)) return;

    setIsExecutingImmediate(true);
    setErrorMsg(null);
    setSuccessMsg(null);

    try {
      const res = await fetch('/api/billing/ewaybill', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'cancel',
          ewaybill_no: currentBill.eWayBillNo,
          cancel_reason_code: Number(cancelReasonCode) || 2,
          cancel_remarks: cancelRemarks.trim() || 'Cancelled by user on portal',
          billId: currentBill._id,
        }),
      });

      const data = await res.json();
      if (!res.ok || !data.success) {
        throw new Error(data.error || 'Official cancellation failed');
      }

      setSuccessMsg(`✓ E-Way Bill ${currentBill.eWayBillNo} officially CANCELLED on Government Portal! Cancel Date: ${data.cancel_date || 'Today'}`);
      if (onSuccess) {
        onSuccess(currentBill._id, null, 'cancel');
      }
    } catch (err: any) {
      setErrorMsg(err?.message || 'Failed to execute immediate cancellation');
    } finally {
      setIsExecutingImmediate(false);
    }
  };

  // -------------------------------------------------------------
  // Immediate Action: Officially Extend Validity on Portal Now
  // -------------------------------------------------------------
  const handleImmediateExtend = async () => {
    if (!currentBill?.eWayBillNo) return;
    const confirmMsg = `Extend validity for E-Way Bill ${currentBill.eWayBillNo} on Government NIC Portal now?`;
    if (!window.confirm(confirmMsg)) return;

    setIsExecutingImmediate(true);
    setErrorMsg(null);
    setSuccessMsg(null);

    try {
      const res = await fetch('/api/billing/ewaybill', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'extend_validity',
          ewaybill_no: currentBill.eWayBillNo,
          remaining_distance: Number(extendRemainingDistance) || 100,
          extension_reason_code: Number(extendReasonCode) || 4,
          extension_remark: extendRemarks.trim() || 'Transit extension requested by user',
          from_place: extendFromPlace.trim() || 'Delhi',
          from_pincode: extendFromPincode.trim() || '110042',
          from_state: Number(currentBill.sellerStateCode) || 7,
          vehicle_no: extendVehicleNo.trim() || currentBill.vehicleNumber,
          billId: currentBill._id,
        }),
      });

      const data = await res.json();
      if (!res.ok || !data.success) {
        throw new Error(data.error || 'Validity extension failed');
      }

      setSuccessMsg(`✓ E-Way Bill ${currentBill.eWayBillNo} validity officially EXTENDED! New Valid Upto: ${data.valid_upto || 'Extended'}`);
      if (onSuccess) {
        onSuccess(currentBill._id, null, 'extend');
      }
    } catch (err: any) {
      setErrorMsg(err?.message || 'Failed to execute immediate validity extension');
    } finally {
      setIsExecutingImmediate(false);
    }
  };

  if (!isOpen) return null;

  const isCancelScheduled = Boolean(currentBill?.autoCancelScheduledAt);
  const isExtendScheduled = Boolean(currentBill?.autoExtendScheduledAt);

  // Formatting helpers
  const formatDateTime = (val?: string | null) => {
    if (!val) return '—';
    try {
      const d = new Date(val);
      if (isNaN(d.getTime())) return String(val);
      return d.toLocaleString('en-IN', {
        day: '2-digit',
        month: 'short',
        year: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
        hour12: true,
      });
    } catch {
      return String(val);
    }
  };

  const formatCurrency = (amt?: number | string) => {
    const n = Number(amt) || 0;
    return `₹${n.toLocaleString('en-IN')}`;
  };

  return (
    <div className="fixed inset-0 z-[120] flex items-center justify-center p-2.5 sm:p-5 bg-black/85 backdrop-blur-md animate-in fade-in duration-200">
      <div className="bg-slate-900 border-2 border-amber-500/70 rounded-3xl max-w-2xl w-full shadow-2xl overflow-hidden flex flex-col my-auto max-h-[94vh]">
        {/* ========================================================================= */}
        {/* MODAL HEADER                                                              */}
        {/* ========================================================================= */}
        <div className="p-4 sm:p-5 border-b border-slate-800 bg-slate-950 flex items-center justify-between gap-3">
          <div className="flex items-center space-x-3">
            <div className="p-2.5 bg-gradient-to-br from-amber-500 to-yellow-600 rounded-2xl text-slate-950 font-black shadow-lg shadow-amber-500/30 shrink-0">
              <Clock className="w-5 h-5 stroke-[2.5]" />
            </div>
            <div>
              <div className="flex items-center gap-2 flex-wrap">
                <h4 className="text-sm sm:text-base font-black text-white">
                  E-Way Bill Details &amp; Manual Cancel / Extend
                </h4>
                <span className="text-[10px] px-2.5 py-0.5 rounded-full bg-amber-500/15 text-amber-300 font-black border border-amber-500/30 uppercase tracking-wider">
                  Human-Only · GST Rule 138
                </span>
              </div>
              <p className="text-[11px] text-slate-400 mt-0.5">
                Automation is removed. Only an authorized person can cancel (within 24h of generation) or extend validity (within 8h before/after expiry).
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            className="p-1.5 text-slate-400 hover:text-white rounded-xl hover:bg-slate-800 transition shrink-0"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* ========================================================================= */}
        {/* MODAL BODY (SCROLLABLE)                                                   */}
        {/* ========================================================================= */}
        <div className="p-4 sm:p-5 overflow-y-auto space-y-4 text-xs">
          {/* STEP 1: BILLING COMPANY & DATE FILTER TOOLBAR */}
          <div className="p-3 bg-slate-950/80 border border-slate-800 rounded-2xl space-y-2.5">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 border-b border-slate-800/80 pb-2">
              <div className="flex items-center space-x-2">
                <Building2 className="w-4 h-4 text-amber-400 shrink-0" />
                <span className="text-[11px] font-bold text-white">Filter by Billing Company:</span>
              </div>
              <select
                value={filterSellerGstin}
                onChange={(e) => setFilterSellerGstin(e.target.value)}
                className="px-2.5 py-1 bg-slate-900 border border-slate-700 rounded-xl text-xs text-white font-bold outline-none cursor-pointer"
              >
                <option value="">All Billing Companies (सभी कंपनियां)</option>
                {sellerOptions.map((s) => (
                  <option key={s.gstin} value={s.gstin}>
                    {s.name} ({s.gstin})
                  </option>
                ))}
              </select>
            </div>

            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
              <div className="flex items-center space-x-2">
                <Calendar className="w-4 h-4 text-cyan-400 shrink-0" />
                <span className="text-[11px] font-bold text-white">Select Date (दिनांक चुनें):</span>
              </div>
              <div className="flex items-center gap-1.5 flex-wrap">
                <input
                  type="date"
                  value={filterDate}
                  onChange={(e) => setFilterDate(e.target.value)}
                  className="px-2.5 py-1 bg-slate-900 border border-slate-700 rounded-xl text-xs text-white font-mono outline-none"
                />
                <button
                  type="button"
                  onClick={() => setFilterDate(new Date().toISOString().slice(0, 10))}
                  className="px-2 py-1 bg-slate-800 hover:bg-slate-700 text-amber-300 rounded-lg text-[10px] font-bold"
                >
                  Today
                </button>
                {filterDate && (
                  <button
                    type="button"
                    onClick={() => setFilterDate('')}
                    className="px-2 py-1 bg-slate-800 hover:bg-slate-700 text-slate-400 hover:text-white rounded-lg text-[10px] font-bold"
                  >
                    All Dates
                  </button>
                )}
              </div>
            </div>

            {/* E-Way Bill Dropdown Selector */}
            <div className="pt-2 border-t border-slate-800/80 space-y-1.5">
              <div className="flex items-center justify-between">
                <label className="text-[11px] font-bold text-amber-300 flex items-center gap-1.5">
                  <Search className="w-3.5 h-3.5" />
                  <span>Select E-Way Bill to Cancel / Extend (ई-वे बिल नंबर चुनें) *</span>
                </label>
                <span className="text-[10px] text-slate-400 font-mono">
                  {filteredEwayBills.length} Matching E-Way Bills
                </span>
              </div>

              {filteredEwayBills.length > 0 ? (
                <select
                  value={currentBill?._id || selectedBillId || ''}
                  onChange={(e) => {
                    setSelectedBillId(e.target.value);
                    setIsUserManualDistance(false);
                  }}
                  className="w-full px-3 py-2.5 bg-slate-900 border border-slate-700 focus:border-amber-400 rounded-xl text-xs text-white font-mono font-bold outline-none cursor-pointer"
                >
                  {filteredEwayBills.map((b) => (
                    <option key={b._id} value={b._id}>
                      EWB #{b.eWayBillNo} | Inv: {b.billNumber || b.receipt} | Party: {b.purchaserName || b.party || 'General'} | {formatCurrency(b.totalAmount)} {b.autoCancelScheduledAt ? '· 🤖 Cancel Scheduled' : ''} {b.autoExtendScheduledAt ? '· 🤖 Extend Scheduled' : ''}
                    </option>
                  ))}
                </select>
              ) : (
                <div className="p-2.5 bg-amber-950/30 border border-amber-500/30 rounded-xl text-[11px] text-amber-200 flex items-center justify-between gap-2">
                  <span>No E-Way bills found for selected filters.</span>
                  <button
                    type="button"
                    onClick={() => {
                      setFilterDate('');
                      setFilterSellerGstin('');
                    }}
                    className="px-2 py-1 bg-amber-500 text-slate-950 font-bold rounded-lg text-[10px]"
                  >
                    Clear Filters
                  </button>
                </div>
              )}
            </div>
          </div>

          {/* If No E-Way Bill exists */}
          {!currentBill && (
            <div className="p-4 bg-amber-950/40 border border-amber-500/40 rounded-2xl text-amber-200 text-center space-y-2">
              <AlertCircle className="w-6 h-6 mx-auto text-amber-400" />
              <p className="font-bold text-xs">No active E-Way Bill found to manage.</p>
              <p className="text-[11px] text-slate-400">
                Please generate an E-Way Bill first using the official E-Way Bill generator or upload bulk invoices.
              </p>
            </div>
          )}

          {/* STEP 2: BASIC DETAILS CARD (Basic Details of E-Way Bill) */}
          {currentBill && (
            <div className="bg-slate-950/90 border-2 border-slate-800 rounded-2xl p-4 shadow-xl space-y-3 relative overflow-hidden">
              <div className="absolute top-0 right-0 w-48 h-48 bg-amber-500/5 rounded-full blur-2xl pointer-events-none" />

              {/* Card Header: EWB No + Status + Bill No */}
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 pb-2.5 border-b border-slate-800/80">
                <div className="flex items-center space-x-2">
                  <div className="font-mono text-sm sm:text-base font-black text-amber-300 tracking-wider flex items-center gap-1.5">
                    <span>EWB: {currentBill.eWayBillNo || '—'}</span>
                    <button
                      type="button"
                      onClick={handleCopyEwb}
                      title="Copy E-Way Bill Number"
                      className="p-1 hover:bg-slate-800 text-slate-400 hover:text-white rounded-lg transition"
                    >
                      {copiedEwb ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
                    </button>
                  </div>

                  {/* Status Badge */}
                  {currentBill.eWayBillStatus === 'CANCELLED' ? (
                    <span className="px-2 py-0.5 rounded-full text-[10px] font-black bg-red-950 text-red-300 border border-red-500/50 flex items-center gap-1">
                      <Ban className="w-3 h-3" />
                      <span>CANCELLED (रद्द)</span>
                    </span>
                  ) : currentBill.autoCancelScheduledAt && !currentBill.autoCancelExecuted ? (
                    <span className="px-2 py-0.5 rounded-full text-[10px] font-black bg-amber-950 text-amber-300 border border-amber-500/50 flex items-center gap-1 animate-pulse">
                      <Clock className="w-3 h-3 text-amber-400" />
                      <span>🤖 CANCEL SCHEDULED</span>
                    </span>
                  ) : (
                    <span className="px-2 py-0.5 rounded-full text-[10px] font-black bg-emerald-950 text-emerald-300 border border-emerald-500/50 flex items-center gap-1">
                      <CheckCircle2 className="w-3 h-3 text-emerald-400" />
                      <span>ACTIVE (सक्रिय)</span>
                    </span>
                  )}
                </div>

                <div className="text-[11px] text-slate-300 font-mono">
                  Invoice: <span className="font-bold text-white">#{currentBill.billNumber || currentBill.receipt || '—'}</span>
                  {currentBill.receipt && (
                    <span className="text-slate-400 ml-2">Receipt: #{currentBill.receipt}</span>
                  )}
                </div>
              </div>

              {/* Details Grid: Date & Time, Amounts, Seller, Purchaser */}
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">
                {/* 1. Date & Time Box */}
                <div className="p-3 bg-slate-900/80 border border-slate-800/80 rounded-xl space-y-1.5">
                  <div className="flex items-center space-x-1.5 text-amber-300 font-bold text-[11px]">
                    <Calendar className="w-3.5 h-3.5" />
                    <span>Date &amp; Time (दिनांक एवं समय)</span>
                  </div>
                  <div className="grid grid-cols-2 gap-2 text-[11px]">
                    <div>
                      <span className="text-slate-400 block text-[10px]">Generation Date &amp; Time:</span>
                      <span className="font-semibold text-slate-200">
                        {parseAndFormatDateTime(currentBill.eWayBillDate, currentBill.createdAt)}
                      </span>
                    </div>
                    <div>
                      <span className="text-slate-400 block text-[10px]">Valid Upto (समाप्ति समय):</span>
                      <span className="font-semibold text-emerald-300">
                        {parseAndFormatDateTime(currentBill.eWayBillValidUpto, null)}
                      </span>
                    </div>
                  </div>
                </div>

                {/* 2. Total Amounts Box */}
                <div className="p-3 bg-slate-900/80 border border-slate-800/80 rounded-xl space-y-1.5">
                  <div className="flex items-center space-x-1.5 text-emerald-400 font-bold text-[11px]">
                    <IndianRupee className="w-3.5 h-3.5" />
                    <span>Total Amounts (कुल बिल राशि)</span>
                  </div>
                  <div className="grid grid-cols-3 gap-1.5 text-[11px]">
                    <div>
                      <span className="text-slate-400 block text-[10px]">Taxable Value:</span>
                      <span className="font-bold text-slate-200">
                        {formatCurrency(currentBill.taxableValue)}
                      </span>
                    </div>
                    <div>
                      <span className="text-slate-400 block text-[10px]">Tax (IGST/GST):</span>
                      <span className="font-bold text-slate-200">
                        {formatCurrency(currentBill.igstAmount || (currentBill.totalAmount - currentBill.taxableValue))}
                      </span>
                    </div>
                    <div className="border-l border-slate-700/60 pl-2">
                      <span className="text-amber-400 block text-[10px] font-black uppercase">Grand Total:</span>
                      <span className="font-black text-amber-300 text-xs">
                        {formatCurrency(currentBill.totalAmount)}
                      </span>
                    </div>
                  </div>
                </div>

                {/* 3. Seller (Party Name of Seller) Box */}
                <div className="p-3 bg-slate-900/80 border border-slate-800/80 rounded-xl space-y-1">
                  <div className="flex items-center space-x-1.5 text-cyan-300 font-bold text-[11px]">
                    <Building2 className="w-3.5 h-3.5" />
                    <span>Party Name of Seller (विक्रेता / Billed By)</span>
                  </div>
                  <div className="text-[11px] space-y-0.5">
                    <span className="font-bold text-white block">
                      {currentBill.sellerName || 'NORDEX INTERNATIONAL'}
                    </span>
                    <span className="font-mono text-[10px] text-amber-400 block font-semibold">
                      GSTIN: {currentBill.sellerGstin || '07AAIHH1727F1ZH'}
                    </span>
                    <p className="text-[10px] text-slate-400 truncate">
                      {currentBill.sellerAddress || 'Badli, New Delhi'} {currentBill.sellerCity ? `, ${currentBill.sellerCity}` : ''} {currentBill.sellerState ? `(${currentBill.sellerState})` : ''}
                    </p>
                  </div>
                </div>

                {/* 4. Purchaser (Party Name of Purchase) Box */}
                <div className="p-3 bg-slate-900/80 border border-slate-800/80 rounded-xl space-y-1">
                  <div className="flex items-center space-x-1.5 text-purple-300 font-bold text-[11px]">
                    <UserCheck className="w-3.5 h-3.5" />
                    <span>Party Name of Purchaser (क्रेता / Billed To / Consignee)</span>
                  </div>
                  <div className="text-[11px] space-y-0.5">
                    <span className="font-bold text-white block">
                      {currentBill.purchaserName || currentBill.party || currentBill.buyerName || 'General Party'}
                    </span>
                    <span className="font-mono text-[10px] text-purple-300 block font-semibold">
                      GSTIN: {currentBill.purchaserGstin || currentBill.buyerGstin || 'URP (Unregistered)'}
                    </span>
                    <p className="text-[10px] text-slate-400 truncate">
                      {currentBill.purchaserAddress || currentBill.consigneeAddress || currentBill.destination || 'Destination Address'} {currentBill.consigneeState ? `(${currentBill.consigneeState})` : ''}
                    </p>
                  </div>
                </div>
              </div>

              {/* Transit Details Footer */}
              <div className="pt-2 border-t border-slate-800/80 flex items-center justify-between text-[11px] text-slate-400 flex-wrap gap-2">
                <span className="flex items-center gap-1 font-mono text-slate-300">
                  <Truck className="w-3.5 h-3.5 text-cyan-400" />
                  <span>Vehicle: <strong className="text-white">{currentBill.vehicleNumber || 'Not assigned'}</strong></span>
                </span>
                <span>Distance: <strong className="text-slate-200">{currentBill.distance || 100} KM</strong></span>
                <span>Commodity: <strong className="text-slate-200">{currentBill.commodity || 'Commercial Cargo'}</strong></span>
              </div>
            </div>
          )}

          {/* Success / Error Banners */}
          {successMsg && (
            <div className="p-3.5 bg-emerald-950/80 border-2 border-emerald-500/60 rounded-2xl text-emerald-200 text-xs font-medium flex items-start space-x-2.5 shadow-lg animate-fadeIn">
              <CheckCircle2 className="w-5 h-5 text-emerald-400 shrink-0 mt-0.5" />
              <div className="flex-1 leading-relaxed">{successMsg}</div>
            </div>
          )}
          {errorMsg && (
            <div className="p-3.5 bg-red-950/80 border-2 border-red-500/60 rounded-2xl text-red-200 text-xs font-medium flex items-start space-x-2.5 shadow-lg animate-shake">
              <AlertCircle className="w-5 h-5 text-red-400 shrink-0 mt-0.5" />
              <div className="flex-1 leading-relaxed">{errorMsg}</div>
            </div>
          )}

          {/* Active Timer Banners if already scheduled */}
          {currentBill && isCancelScheduled && (
            <div className="p-3 bg-amber-950/60 border border-amber-500/50 rounded-2xl flex items-center justify-between gap-3 shadow-md">
              <div className="flex items-center space-x-2">
                <Timer className="w-4 h-4 text-amber-400 animate-pulse shrink-0" />
                <span className="text-xs text-amber-200">
                  <strong>Legacy Cancel Timer Found (Inactive):</strong> Automation is disabled — cancel manually within 24h if needed. Previous time:{' '}
                  <strong className="text-white">{formatDateTime(currentBill.autoCancelScheduledAt)}</strong>
                </span>
              </div>
              <button
                type="button"
                disabled={isSubmitting}
                onClick={() => handleRemoveTimer('cancel')}
                className="px-2.5 py-1 bg-red-600 hover:bg-red-500 text-white rounded-lg text-[10px] font-black transition shrink-0"
              >
                Cancel Timer
              </button>
            </div>
          )}

          {currentBill && isExtendScheduled && (
            <div className="p-3 bg-emerald-950/60 border border-emerald-500/50 rounded-2xl flex items-center justify-between gap-3 shadow-md">
              <div className="flex items-center space-x-2">
                <Hourglass className="w-4 h-4 text-emerald-400 animate-pulse shrink-0" />
                <span className="text-xs text-emerald-200">
                  <strong>Legacy Extend Timer Found (Inactive):</strong> Automation is disabled — extend manually within 8h of expiry if needed. Previous time:{' '}
                  <strong className="text-white">{formatDateTime(currentBill.autoExtendScheduledAt)}</strong>
                </span>
              </div>
              <button
                type="button"
                disabled={isSubmitting}
                onClick={() => handleRemoveTimer('extend')}
                className="px-2.5 py-1 bg-red-600 hover:bg-red-500 text-white rounded-lg text-[10px] font-black transition shrink-0"
              >
                Cancel Timer
              </button>
            </div>
          )}

          {/* STEP 3: ACTION TABS (Auto-Cancel vs Auto-Extend) */}
          <div className="border-b border-slate-800 flex items-center space-x-2 pt-1">
            <button
              type="button"
              onClick={() => setActiveTab('cancel')}
              className={`px-4 py-2.5 rounded-t-2xl text-xs font-black transition flex items-center space-x-2 ${
                activeTab === 'cancel'
                  ? 'bg-amber-500 text-slate-950 shadow'
                  : 'bg-slate-800 text-slate-400 hover:text-white'
              }`}
            >
              <Clock className="w-3.5 h-3.5 stroke-[2.5]" />
              <span>1. Manual Cancel (GST Rule 138(9) · 24h)</span>
            </button>

            <button
              type="button"
              onClick={() => setActiveTab('extend')}
              className={`px-4 py-2.5 rounded-t-2xl text-xs font-black transition flex items-center space-x-2 ${
                activeTab === 'extend'
                  ? 'bg-emerald-500 text-slate-950 shadow'
                  : 'bg-slate-800 text-slate-400 hover:text-white'
              }`}
            >
              <Hourglass className="w-3.5 h-3.5 stroke-[2.5]" />
              <span>2. Manual Extend (GST Rule 138(10) · ±8h)</span>
            </button>
          </div>

          {/* ========================================================================= */}
          {/* TAB 1: AUTO-CANCEL SCHEDULER & IMMEDIATE CANCEL                           */}
          {/* ========================================================================= */}
          {activeTab === 'cancel' && (
            <form onSubmit={(e) => { e.preventDefault(); handleImmediateCancel(); }} className="space-y-4 animate-fadeIn">
              {/* Quick Presets */}
              <div className="space-y-1.5">
                <label className="text-[11px] font-bold text-slate-300 flex items-center space-x-1.5">
                  <Sparkles className="w-3.5 h-3.5 text-amber-400" />
                  <span>Select Time Limit (Quick Presets - समय सीमा तुरंत चुनें):</span>
                </label>
                <div className="flex items-center gap-1.5 flex-wrap">
                  {[
                    { label: '+30 Mins', fn: () => applyPresetCancelMinutes(30) },
                    { label: '+1 Hour', fn: () => applyPresetCancelHours(1) },
                    { label: '+2 Hours', fn: () => applyPresetCancelHours(2) },
                    { label: '+4 Hours', fn: () => applyPresetCancelHours(4) },
                    { label: '+6 Hours', fn: () => applyPresetCancelHours(6) },
                    { label: '+12 Hours', fn: () => applyPresetCancelHours(12) },
                  ].map((p, idx) => (
                    <button
                      key={idx}
                      type="button"
                      onClick={p.fn}
                      className="px-2.5 py-1.5 bg-slate-800 hover:bg-amber-500/25 hover:text-amber-300 hover:border-amber-500/50 border border-slate-700 rounded-xl text-[10px] font-bold text-slate-200 transition text-center"
                    >
                      {p.label}
                    </button>
                  ))}
                  {safeMaxCancelTimestamp > 0 && safeMaxCancelTimestamp > Date.now() ? (
                    <button
                      type="button"
                      onClick={() => {
                        const dt = new Date(safeMaxCancelTimestamp);
                        const tzOffset = dt.getTimezoneOffset() * 60000;
                        setCancelDateTime(new Date(dt.getTime() - tzOffset).toISOString().slice(0, 16));
                      }}
                      className="px-3 py-1.5 bg-gradient-to-r from-red-600 via-rose-600 to-amber-600 hover:from-red-500 hover:to-amber-500 text-white rounded-xl text-[10px] font-black transition shadow flex items-center space-x-1"
                      title="Set safe maximum cancellation time (30 minutes before 24h statutory limit)"
                    >
                      <Zap className="w-3 h-3 text-yellow-300 fill-current" />
                      <span>⚡ Set Safe Max Time (23.5 Hours)</span>
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={() => applyPresetCancelHours(23)}
                      className="px-2.5 py-1.5 bg-slate-800 hover:bg-emerald-500/30 border border-emerald-500/40 rounded-xl text-[10px] font-bold text-emerald-300 transition text-center"
                    >
                      +23 Hours (Max)
                    </button>
                  )}
                </div>
              </div>

              {/* Exact Date & Time Picker */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <div className="flex items-center justify-between mb-1">
                    <label className="text-[11px] font-bold text-slate-300 block">
                      Exact Cancellation Date &amp; Time (कैंसल करने का सटीक समय) *
                    </label>
                    {maxCancelTimestamp > 0 && (
                      <span className="text-[10px] text-amber-400 font-mono">
                        Max: {new Date(maxCancelTimestamp).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', hour12: true })}
                      </span>
                    )}
                  </div>
                  <input
                    type="datetime-local"
                    value={cancelDateTime}
                    onChange={(e) => setCancelDateTime(e.target.value)}
                    className={`w-full px-3.5 py-2.5 bg-slate-950 border rounded-xl text-xs font-mono font-bold outline-none transition ${
                      cancelValidation.isInvalid
                        ? 'border-2 border-red-500 bg-red-950/40 text-red-200 ring-2 ring-red-500/50'
                        : 'border-slate-700 text-white focus:border-amber-400'
                    }`}
                    required
                  />
                  {/* Statutory Violation Alert Card */}
                  {cancelValidation.isExceeded24h && (
                    <div className="mt-2 p-2.5 bg-red-950/90 border-2 border-red-500 rounded-xl text-red-200 text-[11px] space-y-1.5 animate-shake">
                      <div className="flex items-center space-x-1.5 font-black text-red-300">
                        <AlertCircle className="w-4 h-4 text-red-400 shrink-0" />
                        <span>Statutory 24-Hour Limit Violation (समय सीमा समाप्त)</span>
                      </div>
                      <p className="text-[10px] text-slate-200 leading-relaxed">
                        Under GST Rule 138(9), an E-Way Bill <strong>cannot be cancelled after 24 hours</strong> of generation.
                        Maximum allowed deadline: <strong className="text-white font-mono underline">{new Date(maxCancelTimestamp).toLocaleString('en-IN')}</strong>.
                      </p>
                      {safeMaxCancelTimestamp > 0 && safeMaxCancelTimestamp > Date.now() && (
                        <button
                          type="button"
                          onClick={() => {
                            const dt = new Date(safeMaxCancelTimestamp);
                            const tzOffset = dt.getTimezoneOffset() * 60000;
                            setCancelDateTime(new Date(dt.getTime() - tzOffset).toISOString().slice(0, 16));
                          }}
                          className="px-2.5 py-1 bg-red-600 hover:bg-red-500 text-white rounded-lg text-[10px] font-black transition flex items-center space-x-1 shadow"
                        >
                          <Zap className="w-3 h-3 text-yellow-300 fill-current" />
                          <span>⚡ Auto-Correct to Safe Max (23.5 Hours)</span>
                        </button>
                      )}
                    </div>
                  )}
                  {cancelValidation.isPast && !cancelValidation.isExceeded24h && (
                    <div className="mt-2 p-2 bg-red-950/80 border border-red-500/50 rounded-xl text-red-300 text-[11px] flex items-center space-x-1.5">
                      <AlertCircle className="w-3.5 h-3.5 text-red-400 shrink-0" />
                      <span>Cancellation date &amp; time must be in the future.</span>
                    </div>
                  )}
                  <span className="text-[10px] text-slate-400 mt-1 block">
                    Government Rule: E-Way Bills can only be cancelled within 24 hours of generation.
                  </span>
                </div>

                <div>
                  <label className="text-[11px] font-bold text-slate-300 block mb-1">
                    Government Cancellation Reason (रद्द करने का कारण) *
                  </label>
                  <select
                    value={cancelReasonCode}
                    onChange={(e) => setCancelReasonCode(e.target.value)}
                    className="w-full px-3 py-2.5 bg-slate-950 border border-slate-700 focus:border-amber-400 rounded-xl text-xs text-white font-bold outline-none"
                  >
                    <option value="2">2: Order Cancelled (ऑर्डर रद्द हुआ)</option>
                    <option value="1">1: Duplicate (डुप्लिकेट बिल)</option>
                    <option value="3">3: Data Entry Error (डाटा एंट्री त्रुटि)</option>
                    <option value="4">4: Others (अन्य कारण)</option>
                  </select>
                </div>
              </div>

              <div>
                <label className="text-[11px] font-bold text-slate-300 block mb-1">
                  Cancellation Remarks / Notes (कैंसल रिमार्क) *
                </label>
                <input
                  type="text"
                  value={cancelRemarks}
                  onChange={(e) => setCancelRemarks(e.target.value)}
                  placeholder="e.g. Order cancelled by buyer before truck dispatch"
                  className="w-full px-3.5 py-2 bg-slate-950 border border-slate-700 focus:border-amber-400 rounded-xl text-xs text-white outline-none"
                  required
                />
              </div>

              {/* Action Buttons */}
              <div className="pt-2 flex flex-col sm:flex-row items-center justify-between gap-2.5 border-t border-slate-800">
                <button
                  type="button"
                  disabled={isExecutingImmediate || !currentBill?.eWayBillNo}
                  onClick={handleImmediateCancel}
                  className="w-full sm:w-auto px-4 py-2.5 bg-red-950/80 hover:bg-red-900 border border-red-500/50 text-red-200 rounded-xl text-xs font-bold transition flex items-center justify-center space-x-1.5 shadow active:scale-95 disabled:opacity-50"
                >
                  <Ban className="w-3.5 h-3.5 text-red-400" />
                  <span>{isExecutingImmediate ? 'Cancelling on Portal...' : 'Officially Cancel on Portal Now (अभी रद्द करें)'}</span>
                </button>

                <div className="flex items-center space-x-2 w-full sm:w-auto">
                  <button
                    type="button"
                    onClick={onClose}
                    className="px-4 py-2.5 bg-slate-800 hover:bg-slate-700 text-slate-300 rounded-xl text-xs font-bold transition flex-1 sm:flex-initial"
                  >
                    Close
                  </button>
                </div>
              </div>
            </form>
          )}

          {/* ========================================================================= */}
          {/* TAB 2: AUTO-EXTEND VALIDITY SCHEDULER & IMMEDIATE EXTEND                 */}
          {/* ========================================================================= */}
          {activeTab === 'extend' && (
            <form onSubmit={(e) => { e.preventDefault(); handleImmediateExtend(); }} className="space-y-4 animate-fadeIn">
              <div className="p-3 bg-emerald-950/40 border border-emerald-500/30 rounded-xl text-emerald-200 text-xs">
                ℹ Government NIC Portal rules (GST Rule 138(10)) allow extending E-Way Bill validity within <strong>8 hours before or after</strong> official expiration date. Automated extension is disabled — only an authorized person can extend manually.
              </div>

              {/* Quick Presets for Extension */}
              <div className="space-y-1.5">
                <label className="text-[11px] font-bold text-slate-300 flex items-center space-x-1.5">
                  <Sparkles className="w-3.5 h-3.5 text-emerald-400" />
                  <span>Select Extension Time (Quick Presets - वैधता विस्तार समय):</span>
                </label>
                <div className="grid grid-cols-2 sm:grid-cols-4 md:grid-cols-5 gap-1.5">
                  {[
                    {
                      label: 'Expiry - 2h (2 घंटे पहले)',
                      fn: () => currentBill?.eWayBillValidUpto && applyPresetExtendFromExpiry(currentBill.eWayBillValidUpto, 2),
                    },
                    {
                      label: 'Expiry - 4h (4 घंटे पहले)',
                      fn: () => currentBill?.eWayBillValidUpto && applyPresetExtendFromExpiry(currentBill.eWayBillValidUpto, 4),
                    },
                    {
                      label: 'Expiry - 1h (1 घंटा पहले)',
                      fn: () => currentBill?.eWayBillValidUpto && applyPresetExtendFromExpiry(currentBill.eWayBillValidUpto, 1),
                    },
                    { label: '+12 Hours from Now', fn: () => applyPresetExtendHours(12) },
                    { label: '+24 Hours from Now', fn: () => applyPresetExtendHours(24) },
                  ].map((p, idx) => (
                    <button
                      key={idx}
                      type="button"
                      onClick={p.fn}
                      className="px-2.5 py-1.5 bg-slate-800 hover:bg-emerald-500/25 hover:text-emerald-300 hover:border-emerald-500/50 border border-slate-700 rounded-xl text-[10px] font-bold text-slate-200 transition text-center"
                    >
                      {p.label}
                    </button>
                  ))}
                </div>
              </div>

              {/* Extension Inputs */}
              <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-3">
                <div>
                  <label className="text-[11px] font-bold text-slate-300 block mb-1">
                    Exact Extension Date &amp; Time (विस्तार समय) *
                  </label>
                  <input
                    type="datetime-local"
                    value={extendDateTime}
                    onChange={(e) => setExtendDateTime(e.target.value)}
                    className="w-full px-3 py-2 bg-slate-950 border border-slate-700 focus:border-emerald-400 rounded-xl text-xs text-white font-mono font-bold outline-none"
                    required
                  />
                </div>

                <div>
                  <div className="flex items-center justify-between mb-1">
                    <label className="text-[11px] font-bold text-slate-300 block">
                      Remaining Distance (बची दूरी KM) *
                    </label>
                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        onClick={() => applyDistancePreset(70)}
                        className="px-2 py-0.5 bg-emerald-950 border border-emerald-500/40 text-emerald-300 rounded text-[10px] font-bold hover:bg-emerald-900"
                      >
                        70% ({calc70} KM)
                      </button>
                      <button
                        type="button"
                        onClick={() => applyDistancePreset(40)}
                        className="px-2 py-0.5 bg-cyan-950 border border-cyan-500/40 text-cyan-300 rounded text-[10px] font-bold hover:bg-cyan-900"
                      >
                        40% ({calc40} KM)
                      </button>
                    </div>
                  </div>
                  <input
                    type="number"
                    min="10"
                    value={extendRemainingDistance}
                    onChange={(e) => {
                      const v = parseInt(e.target.value, 10);
                      setExtendRemainingDistance(isNaN(v) ? 10 : Math.max(10, v));
                      setIsUserManualDistance(true);
                    }}
                    onBlur={() => {
                      if (!extendRemainingDistance || Number(extendRemainingDistance) < 10) {
                        setExtendRemainingDistance(Math.max(10, calc70));
                      }
                    }}
                    placeholder="e.g. 150"
                    className="w-full px-3 py-2 bg-slate-950 border border-slate-700 focus:border-emerald-400 rounded-xl text-xs text-white font-mono font-bold outline-none"
                    required
                  />
                  <span className="text-[10px] text-slate-400 mt-0.5 block">
                    Transit: {transitDist} KM · Default 70% (Never 0 KM)
                  </span>
                </div>

                <div>
                  <label className="text-[11px] font-bold text-slate-300 block mb-1">
                    Extension Reason (विस्तार का कारण) *
                  </label>
                  <select
                    value={extendReasonCode}
                    onChange={(e) => setExtendReasonCode(Number(e.target.value) || 4)}
                    className="w-full px-3 py-2 bg-slate-950 border border-slate-700 focus:border-emerald-400 rounded-xl text-xs text-white font-bold outline-none"
                  >
                    <option value="4">4: Transshipment (हब / गाड़ी ट्रांसफर)</option>
                    <option value="1">1: Natural Calamity (प्राकृतिक आपदा)</option>
                    <option value="2">2: Law &amp; Order (कानून एवं व्यवस्था)</option>
                    <option value="5">5: Accident (दुर्घटना)</option>
                    <option value="99">99: Others (अन्य कारण)</option>
                  </select>
                </div>

                <div>
                  <label className="text-[11px] font-bold text-slate-300 block mb-1">Current Transit Place</label>
                  <input
                    type="text"
                    value={extendFromPlace}
                    onChange={(e) => setExtendFromPlace(e.target.value)}
                    placeholder="e.g. Delhi or Jaipur"
                    className="w-full px-3 py-2 bg-slate-950 border border-slate-700 rounded-xl text-xs text-white"
                  />
                </div>

                <div>
                  <label className="text-[11px] font-bold text-slate-300 block mb-1">Current Transit Pincode</label>
                  <input
                    type="text"
                    maxLength={6}
                    value={extendFromPincode}
                    onChange={(e) => setExtendFromPincode(e.target.value.replace(/\D/g, ''))}
                    placeholder="e.g. 110042"
                    className="w-full px-3 py-2 bg-slate-950 border border-slate-700 rounded-xl text-xs text-white font-mono"
                  />
                </div>

                <div>
                  <label className="text-[11px] font-bold text-slate-300 block mb-1">Vehicle Number</label>
                  <input
                    type="text"
                    value={extendVehicleNo}
                    onChange={(e) => setExtendVehicleNo(e.target.value.toUpperCase())}
                    placeholder="e.g. DL01AB1234"
                    className="w-full px-3 py-2 bg-slate-950 border border-slate-700 rounded-xl text-xs text-white font-mono uppercase"
                  />
                </div>
              </div>

              <div>
                <label className="text-[11px] font-bold text-slate-300 block mb-1">Extension Remarks *</label>
                <input
                  type="text"
                  value={extendRemarks}
                  onChange={(e) => setExtendRemarks(e.target.value)}
                  placeholder="e.g. Delayed due to heavy transit congestion"
                  className="w-full px-3.5 py-2 bg-slate-950 border border-slate-700 focus:border-emerald-400 rounded-xl text-xs text-white outline-none"
                  required
                />
              </div>

              {/* Action Buttons */}
              <div className="pt-2 flex flex-col sm:flex-row items-center justify-between gap-2.5 border-t border-slate-800">
                <button
                  type="button"
                  disabled={isExecutingImmediate || !currentBill?.eWayBillNo}
                  onClick={handleImmediateExtend}
                  className="w-full sm:w-auto px-4 py-2.5 bg-emerald-950/80 hover:bg-emerald-900 border border-emerald-500/50 text-emerald-200 rounded-xl text-xs font-bold transition flex items-center justify-center space-x-1.5 shadow active:scale-95 disabled:opacity-50"
                >
                  <Hourglass className="w-3.5 h-3.5 text-emerald-400" />
                  <span>{isExecutingImmediate ? 'Extending on Portal...' : 'Officially Extend on Portal Now (अभी वैधता बढ़ाएं)'}</span>
                </button>

                <div className="flex items-center space-x-2 w-full sm:w-auto">
                  <button
                    type="button"
                    onClick={onClose}
                    className="px-4 py-2.5 bg-slate-800 hover:bg-slate-700 text-slate-300 rounded-xl text-xs font-bold transition flex-1 sm:flex-initial"
                  >
                    Close
                  </button>
                </div>
              </div>
            </form>
          )}
        </div>
      </div>
    </div>
  );
}
