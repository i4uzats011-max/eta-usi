'use client';

import React, { useState, useEffect, useMemo } from 'react';
import {
  Truck,
  CheckCircle2,
  AlertTriangle,
  X,
  FileDown,
  ShieldCheck,
  Zap,
  Save,
  RotateCw,
  Coins,
  ChevronDown,
  Upload,
  FileCode,
  Trash2,
  Building,
  RefreshCw,
  AlertCircle,
  Ban,
  Edit3,
  HelpCircle,
  Copy,
  Check,
  Clock,
  Calendar,
  Hourglass,
  Timer,
  Navigation,
  Building2,
  UserCheck,
  IndianRupee,
  MapPin,
  Search,
  Sparkles,
} from 'lucide-react';
import {
  convertBillToEWayEntry,
  extractPincode,
  parseAndNormalizeAnyEwayJson,
  sanitizeVehicleNumber,
} from '@/lib/ewayBillJson';

interface EWayBillGeneratorModalProps {
  isOpen: boolean;
  onClose: () => void;
  billData?: any;
  allBills?: any[];
  onSuccess?: (ewayBillNo: string) => void;
  initialTab?: 'json_upload' | 'manage_ewb';
  activeSellerId?: string;
  onOpenSellerModal?: (sellerId?: string) => void;
}

export default function EWayBillGeneratorModal({
  isOpen,
  onClose,
  billData,
  allBills = [],
  onSuccess,
  initialTab = 'json_upload',
  activeSellerId,
  onOpenSellerModal,
}: EWayBillGeneratorModalProps) {
  // Navigation Tabs: 'json_upload' | 'manage_ewb'
  const [activeTab, setActiveTab] = useState<'json_upload' | 'manage_ewb'>(initialTab);

  // ---------------------------------------------------------------------------
  // Billing Company / Seller Credentials State
  // ---------------------------------------------------------------------------
  const [savedProfiles, setSavedProfiles] = useState<any[]>([]);
  const [selectedProfileId, setSelectedProfileId] = useState<string>('');
  const [gstin, setGstin] = useState<string>('');
  const [username, setUsername] = useState<string>('');
  const [password, setPassword] = useState<string>('');
  const [fromPlace, setFromPlace] = useState<string>('Delhi');
  const [fromPincode, setFromPincode] = useState<string>('110006');
  const [fromStateCode, setFromStateCode] = useState<number>(7);
  const [fromAddress, setFromAddress] = useState<string>('');

  // ---------------------------------------------------------------------------
  // Form Generation State (Tab 1)
  // ---------------------------------------------------------------------------
  const [vehicleNumber, setVehicleNumber] = useState<string>('');
  const [transDistance, setTransDistance] = useState<number>(50);
  const [toPincode, setToPincode] = useState<string>('110006');
  const [isCalculatingDistance, setIsCalculatingDistance] = useState<boolean>(false);
  const [distanceMethodNote, setDistanceMethodNote] = useState<string | null>(null);
  const [fromPinArea, setFromPinArea] = useState<string>('');
  const [toPinArea, setToPinArea] = useState<string>('');
  const [testMode, setTestMode] = useState<boolean>(false);
  const [saveForFuture, setSaveForFuture] = useState<boolean>(true);

  // ---------------------------------------------------------------------------
  // Standalone JSON Upload State (Tab 2)
  // ---------------------------------------------------------------------------
  const [jsonInputMode, setJsonInputMode] = useState<'upload' | 'paste'>('upload');
  const [uploadedJsonString, setUploadedJsonString] = useState<string>('');
  const [jsonFileName, setJsonFileName] = useState<string>('');
  const [parsedJsonPayload, setParsedJsonPayload] = useState<any | null>(null);
  const [parsedJsonList, setParsedJsonList] = useState<any[]>([]);
  const [selectedJsonIndex, setSelectedJsonIndex] = useState<number>(0);
  const [jsonFormatBadge, setJsonFormatBadge] = useState<string>('');
  const [jsonParseError, setJsonParseError] = useState<string | null>(null);

  // ---------------------------------------------------------------------------
  // Lifecycle Management State (Tab 3: Vehicle, Extend, Auto-Schedule, Transporter, Cancel)
  // ---------------------------------------------------------------------------
  const [manageSubTab, setManageSubTab] = useState<'vehicle' | 'extend' | 'auto_schedule' | 'transporter' | 'cancel'>('vehicle');
  const [manageEwbNo, setManageEwbNo] = useState<string>('');
  const [newVehicleNo, setNewVehicleNo] = useState<string>('');
  const [vehReasonCode, setVehReasonCode] = useState<string>('2'); // 1: Break Down, 2: Transhipment, 3: Others, 4: First Time
  const [vehFromPlace, setVehFromPlace] = useState<string>('Delhi');
  const [vehFromState, setVehFromState] = useState<number>(7);
  const [vehTransMode, setVehTransMode] = useState<string>('1'); // 1: Road, 2: Rail, 3: Air, 4: Ship
  const [newTransporterId, setNewTransporterId] = useState<string>('');
  const [cancelReasonCode, setCancelReasonCode] = useState<string>('2'); // 1: Duplicate, 2: Order Cancelled, 3: Data Entry Error, 4: Others
  const [cancelRemarks, setCancelRemarks] = useState<string>('Order cancelled by consignee/customer');
  const [isExecutingManage, setIsExecutingManage] = useState<boolean>(false);
  const [manageSuccessMsg, setManageSuccessMsg] = useState<string | null>(null);

  // Extend Validity Period
  const [extendRemainingDistance, setExtendRemainingDistance] = useState<number>(100);
  const [extendReasonCode, setExtendReasonCode] = useState<number>(4); // 1 Natural Calamity, 2 Law & Order, 4 Transshipment, 5 Accident, 99 Others
  const [extendRemarks, setExtendRemarks] = useState<string>('Extended validity due to transit delay and transshipment');
  const [extendFromPlace, setExtendFromPlace] = useState<string>('Delhi');
  const [extendFromPincode, setExtendFromPincode] = useState<string>('110006');
  const [extendFromState, setExtendFromState] = useState<number>(7);
  const [extendVehicleNo, setExtendVehicleNo] = useState<string>('');

  // Auto-Schedule State (AI Agent Automated Timers)
  const [selectedManageBillId, setSelectedManageBillId] = useState<string>('');
  const [autoScheduleSubTab, setAutoScheduleSubTab] = useState<'cancel' | 'extend'>('cancel');
  const [copiedEwb, setCopiedEwb] = useState<boolean>(false);
  const [autoCancelDateTime, setAutoCancelDateTime] = useState<string>('');
  const [autoCancelReason, setAutoCancelReason] = useState<string>('2');
  const [autoCancelNote, setAutoCancelNote] = useState<string>('Auto-cancelled on scheduled time');
  const [scheduledCancelAt, setScheduledCancelAt] = useState<string | null>(null);
  const [autoExtendDateTime, setAutoExtendDateTime] = useState<string>('');
  const [scheduledExtendAt, setScheduledExtendAt] = useState<string | null>(null);
  const [isSettingSchedule, setIsSettingSchedule] = useState<boolean>(false);
  const [scheduleSuccessMsg, setScheduleSuccessMsg] = useState<string | null>(null);

  // Filter & Distance Management State
  const [filterEwbDate, setFilterEwbDate] = useState<string>('');
  const [isUserManualDistance, setIsUserManualDistance] = useState<boolean>(false);

  // Active Billing Company Profile
  const activeProfile = useMemo(() => {
    return savedProfiles.find((p) => p.id === selectedProfileId) || savedProfiles[0] || null;
  }, [savedProfiles, selectedProfileId]);

  // Filter bills with E-Way Bill Number, filtered by selected Billing Company and selected Date
  const filteredEwayBillsList = useMemo(() => {
    return (allBills || []).filter((b) => {
      if (!b || !b.eWayBillNo) return false;

      // 1. Filter by Billing Company / Seller (if specific profile selected)
      if (activeProfile?.gstin) {
        const profileGstin = activeProfile.gstin.trim().toUpperCase();
        const billSellerGstin = String(b.sellerGstin || b.sellerGst || '').trim().toUpperCase();
        const profileName = (activeProfile.name || activeProfile.label || '').trim().toLowerCase();
        const billSellerName = String(b.sellerName || '').trim().toLowerCase();

        if (billSellerGstin && billSellerGstin !== profileGstin) {
          return false;
        }
        if (!billSellerGstin && billSellerName && profileName && !billSellerName.includes(profileName) && !profileName.includes(billSellerName)) {
          return false;
        }
      }

      // 2. Filter by Date if selected
      if (filterEwbDate) {
        const rawDate = b.eWayBillDate || b.createdAt || '';
        if (rawDate) {
          let billDatePart = '';
          const ddmmyyyy = rawDate.match(/^(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{4})/);
          if (ddmmyyyy) {
            const [, d, m, y] = ddmmyyyy;
            billDatePart = `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
          } else {
            try {
              const d = new Date(rawDate);
              if (!isNaN(d.getTime())) {
                billDatePart = d.toISOString().slice(0, 10);
              }
            } catch {}
          }
          if (billDatePart && billDatePart !== filterEwbDate) {
            return false;
          }
        }
      }

      return true;
    });
  }, [allBills, activeProfile, filterEwbDate]);

  // All E-Way bills fallback
  const ewayBillsList = useMemo(() => {
    return (allBills || []).filter((b) => Boolean(b && b.eWayBillNo));
  }, [allBills]);

  // Active Bill for Manage view (auto-binds to first filtered bill so fields are NEVER blank)
  const selectedManageBill = useMemo(() => {
    if (selectedManageBillId) {
      const found = (allBills || []).find((b) => b._id === selectedManageBillId);
      if (found) return found;
    }
    if (manageEwbNo) {
      const found = (allBills || []).find((b) => String(b.eWayBillNo).trim() === manageEwbNo.trim());
      if (found) return found;
    }
    if (filteredEwayBillsList.length > 0) {
      return filteredEwayBillsList[0];
    }
    if (ewayBillsList.length > 0) {
      return ewayBillsList[0];
    }
    if (billData?.eWayBillNo) return billData;
    return null;
  }, [selectedManageBillId, manageEwbNo, filteredEwayBillsList, ewayBillsList, allBills, billData]);

  // Robust Date and Time Parser (guarantees both Date AND Time are displayed cleanly)
  const parseAndFormatDateTime = (dateStr?: string | null, fallbackDate?: string | null) => {
    if (!dateStr && !fallbackDate) return '—';
    const raw = (dateStr || fallbackDate || '').trim();
    if (!raw) return '—';

    // 1. Try DD/MM/YYYY with optional time
    const ddmmyyyyMatch = raw.match(/^(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{4})(?:\s+(\d{1,2}):(\d{2})(?::(\d{2}))?(?:\s*(AM|PM))?)?/i);
    if (ddmmyyyyMatch) {
      const [, d, m, y, h, min, , ampm] = ddmmyyyyMatch;
      let hour = h ? parseInt(h, 10) : 0;
      let minute = min ? parseInt(min, 10) : 0;
      if (ampm) {
        if (ampm.toUpperCase() === 'PM' && hour < 12) hour += 12;
        if (ampm.toUpperCase() === 'AM' && hour === 12) hour = 0;
      }
      // If time was not in dateStr but fallback has time, get time from fallback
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

    // 2. Try parsing ISO string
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

    // 3. Fallback to fallbackDate if valid
    if (fallbackDate && fallbackDate !== dateStr) {
      try {
        const fb = new Date(fallbackDate);
        if (!isNaN(fb.getTime())) {
          return fb.toLocaleString('en-IN', {
            day: '2-digit',
            month: 'short',
            year: 'numeric',
            hour: '2-digit',
            minute: '2-digit',
            hour12: true,
          });
        }
      } catch {}
    }

    return raw;
  };

  // Helpers for copy and formatting
  const handleCopyEwb = () => {
    const num = manageEwbNo || selectedManageBill?.eWayBillNo || generatedEwb?.ewaybill_no;
    if (!num) return;
    navigator.clipboard.writeText(num);
    setCopiedEwb(true);
    setTimeout(() => setCopiedEwb(false), 2000);
  };

  const formatCurrency = (amt?: number | string) => {
    const n = Number(amt) || 0;
    return `₹${n.toLocaleString('en-IN')}`;
  };

  // Apply Remaining Distance Preset (70% or 40% - Never Zero!)
  const applyDistancePreset = (percentage: number) => {
    const totalDist = Number(selectedManageBill?.distance || transDistance || 100);
    const calculated = Math.max(10, Math.round(totalDist * (percentage / 100)));
    setExtendRemainingDistance(calculated);
    setIsUserManualDistance(true);
  };

  // Explicit selection handler
  const handleSelectManageBill = (billId: string) => {
    setSelectedManageBillId(billId);
    const b = (allBills || []).find((item) => item._id === billId);
    if (b) {
      if (b.eWayBillNo) setManageEwbNo(b.eWayBillNo);
      if (b.vehicleNumber) {
        setNewVehicleNo(b.vehicleNumber);
        setExtendVehicleNo(b.vehicleNumber);
      }
      if (b.autoCancelScheduledAt) {
        setScheduledCancelAt(b.autoCancelScheduledAt);
        const dt = new Date(b.autoCancelScheduledAt);
        if (!isNaN(dt.getTime())) {
          const tzOffset = dt.getTimezoneOffset() * 60000;
          setAutoCancelDateTime(new Date(dt.getTime() - tzOffset).toISOString().slice(0, 16));
        }
      } else {
        setScheduledCancelAt(null);
      }
      if (b.autoExtendScheduledAt) {
        setScheduledExtendAt(b.autoExtendScheduledAt);
        const dt = new Date(b.autoExtendScheduledAt);
        if (!isNaN(dt.getTime())) {
          const tzOffset = dt.getTimezoneOffset() * 60000;
          setAutoExtendDateTime(new Date(dt.getTime() - tzOffset).toISOString().slice(0, 16));
        }
      } else {
        setScheduledExtendAt(null);
      }

      // Auto-compute remaining distance (70% of total distance, never 0) unless user entered manually
      if (!isUserManualDistance) {
        const totalDist = Number(b.distance || transDistance || 100);
        setExtendRemainingDistance(Math.max(10, Math.round(totalDist * 0.70)));
      }
    }
  };

  // Auto-synchronize active bill to inputs and remaining distance (never leaves fields blank!)
  useEffect(() => {
    if (!selectedManageBill) return;

    if (selectedManageBill._id && selectedManageBill._id !== selectedManageBillId) {
      setSelectedManageBillId(selectedManageBill._id);
    }
    if (selectedManageBill.eWayBillNo && selectedManageBill.eWayBillNo !== manageEwbNo) {
      setManageEwbNo(selectedManageBill.eWayBillNo);
    }
    if (selectedManageBill.vehicleNumber && !extendVehicleNo) {
      setExtendVehicleNo(selectedManageBill.vehicleNumber);
      setNewVehicleNo(selectedManageBill.vehicleNumber);
    }

    // Auto-calculate Remaining Distance: default to 70% of total distance (never zero!)
    if (!isUserManualDistance) {
      const totalDist = Number(selectedManageBill.distance || transDistance || 100);
      const calc70 = Math.max(10, Math.round(totalDist * 0.70));
      setExtendRemainingDistance(calc70);
    }

    if (selectedManageBill.autoCancelScheduledAt) {
      setScheduledCancelAt(selectedManageBill.autoCancelScheduledAt);
      const dt = new Date(selectedManageBill.autoCancelScheduledAt);
      if (!isNaN(dt.getTime())) {
        const tzOffset = dt.getTimezoneOffset() * 60000;
        setAutoCancelDateTime(new Date(dt.getTime() - tzOffset).toISOString().slice(0, 16));
      }
    } else {
      setScheduledCancelAt(null);
    }

    if (selectedManageBill.autoExtendScheduledAt) {
      setScheduledExtendAt(selectedManageBill.autoExtendScheduledAt);
      const dt = new Date(selectedManageBill.autoExtendScheduledAt);
      if (!isNaN(dt.getTime())) {
        const tzOffset = dt.getTimezoneOffset() * 60000;
        setAutoExtendDateTime(new Date(dt.getTime() - tzOffset).toISOString().slice(0, 16));
      }
    } else {
      setScheduledExtendAt(null);
    }
  }, [selectedManageBill, isUserManualDistance]);

  // Statutory 24-Hour Cancellation Limit (Under GST Rule 138(9))
  const selectedBillGenTimestamp = useMemo(() => {
    const b = selectedManageBill || billData;
    if (!b) return 0;
    const raw = (b.eWayBillDate || b.createdAt || '').trim();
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
    if (b.createdAt) {
      const c = new Date(b.createdAt).getTime();
      if (!isNaN(c)) return c;
    }
    return 0;
  }, [selectedManageBill, billData]);

  const maxCancelTimestamp = useMemo(() => {
    return selectedBillGenTimestamp > 0 ? selectedBillGenTimestamp + 24 * 3600 * 1000 : 0;
  }, [selectedBillGenTimestamp]);

  const safeMaxCancelTimestamp = useMemo(() => {
    return selectedBillGenTimestamp > 0 ? selectedBillGenTimestamp + 23.5 * 3600 * 1000 : 0;
  }, [selectedBillGenTimestamp]);

  const cancelValidation = useMemo(() => {
    if (!autoCancelDateTime) return { isInvalid: false, isPast: false, isExceeded24h: false };
    const cancelTime = new Date(autoCancelDateTime).getTime();
    if (isNaN(cancelTime)) return { isInvalid: false, isPast: false, isExceeded24h: false };
    const isPast = cancelTime <= Date.now();
    const isExceeded24h = maxCancelTimestamp > 0 && cancelTime > maxCancelTimestamp;
    return {
      isInvalid: isPast || isExceeded24h,
      isPast,
      isExceeded24h,
    };
  }, [autoCancelDateTime, maxCancelTimestamp]);

  // Distance calculations (70% and 40%, never zero)
  const currentTransitDistance = Number(selectedManageBill?.distance || transDistance || 100);
  const calc70Km = Math.max(10, Math.round(currentTransitDistance * 0.70));
  const calc40Km = Math.max(10, Math.round(currentTransitDistance * 0.40));

  // ---------------------------------------------------------------------------
  // Status, Telemetry & Download
  // ---------------------------------------------------------------------------
  const [creditsRemaining, setCreditsRemaining] = useState<number | null>(null);
  const [isValidating, setIsValidating] = useState<boolean>(false);
  const [isGenerating, setIsGenerating] = useState<boolean>(false);
  const [isDownloadingPdf, setIsDownloadingPdf] = useState<boolean>(false);
  const [generalError, setGeneralError] = useState<string | null>(null);

  const [validationResult, setValidationResult] = useState<{
    tested: boolean;
    valid?: boolean;
    errors?: any[];
    warnings?: any[];
    message?: string;
  } | null>(null);

  const [generatedEwb, setGeneratedEwb] = useState<{
    ewaybill_no?: string;
    ewaybill_date?: string;
    valid_upto?: string;
    test_mode?: boolean;
    message?: string;
  } | null>(null);

  // On Modal Open
  useEffect(() => {
    if (!isOpen) return;

    fetchInitialData();

    if (billData) {
      setVehicleNumber(sanitizeVehicleNumber(billData.vehicleNumber || ''));
      if (billData.sellerGstin) setGstin(billData.sellerGstin.trim().toUpperCase());
      if (billData.eWayBillNo) {
        setManageEwbNo(billData.eWayBillNo);
        setGeneratedEwb({
          ewaybill_no: billData.eWayBillNo,
          message: 'Existing E-Way Bill found for this invoice.',
        });
      } else {
        setGeneratedEwb(null);
      }

      if (billData.autoCancelScheduledAt) {
        setScheduledCancelAt(new Date(billData.autoCancelScheduledAt).toISOString());
      } else {
        setScheduledCancelAt(null);
      }
      if (billData.autoExtendScheduledAt) {
        setScheduledExtendAt(new Date(billData.autoExtendScheduledAt).toISOString());
      } else {
        setScheduledExtendAt(null);
      }

      // Auto-extract destination PIN in strict priority: exact deliveryPincode -> deliveryAddress -> consigneeAddress -> purchaser/buyer/destination
      const deliveryAddrOnly = String(billData.deliveryAddress || '').trim();
      const consigneeAddrOnly = String(billData.consigneeAddress || '').trim();
      const combinedDestAddress = [
        deliveryAddrOnly,
        consigneeAddrOnly,
        billData.purchaserAddress,
        billData.buyerAddress,
        billData.destination,
        billData.consigneeState || billData.purchaserState || billData.buyerState,
      ]
        .filter(Boolean)
        .join(', ');
      const explicitDeliveryPin = String(
        billData.deliveryPincode || billData.consigneePincode || ''
      )
        .replace(/\D/g, '')
        .slice(0, 6);
      const explicitBuyerPin = String(
        billData.purchaserPincode || billData.buyerPincode || ''
      )
        .replace(/\D/g, '')
        .slice(0, 6);
      const deliveryDetectedPin = deliveryAddrOnly
        ? String(extractPincode(deliveryAddrOnly, 0) || '')
        : '';
      const consigneeDetectedPin = !deliveryDetectedPin && consigneeAddrOnly
        ? String(extractPincode(consigneeAddrOnly, 0) || '')
        : '';
      const localDetectedPin =
        explicitDeliveryPin.length === 6
          ? explicitDeliveryPin
          : deliveryDetectedPin.length === 6
          ? deliveryDetectedPin
          : consigneeDetectedPin.length === 6
          ? consigneeDetectedPin
          : explicitBuyerPin.length === 6
          ? explicitBuyerPin
          : String(extractPincode(combinedDestAddress, 0) || '');
      const destPin = localDetectedPin.length === 6 ? localDetectedPin : '110006';
      setToPincode(destPin);

      // Auto-populate JSON payload from billData
      try {
        const autoEntry = convertBillToEWayEntry(billData);
        if (autoEntry) {
          if (destPin.length === 6) autoEntry.toPincode = Number(destPin);
          setParsedJsonPayload(autoEntry);
          setUploadedJsonString(JSON.stringify(autoEntry, null, 2));
        }
      } catch (e) {
        console.warn('Failed to convert bill to eway entry:', e);
      }

      // Calculate distance using Agent (0 paid API credits used)
      const activeDispatchAddr = String(
        billData.sellerDispatchAddress || billData.dispatchAddress || billData.sellerAddress || ''
      ).trim();
      const explicitDispatchPin = String(
        billData.sellerDispatchPincode || billData.dispatchPincode || billData.sellerPincode || ''
      )
        .replace(/\D/g, '')
        .slice(0, 6);
      const localSellerPin =
        explicitDispatchPin.length === 6
          ? explicitDispatchPin
          : String(extractPincode(activeDispatchAddr, 0) || '').replace(/\D/g, '').slice(0, 6);
      const originPin = localSellerPin.length === 6 ? localSellerPin : String(fromPincode || '110006');
      if (localSellerPin.length === 6) {
        setFromPincode(localSellerPin);
      }
      handleCalculateDistance(originPin, destPin, false);

      // Async India Post / `/api/pincode?address=` fallback for Origin (Dispatch Address) when no 6-digit PIN matched locally
      if (localSellerPin.length !== 6 && activeDispatchAddr.length >= 3) {
        fetch(`/api/pincode?address=${encodeURIComponent(activeDispatchAddr)}`)
          .then((r) => (r.ok ? r.json() : null))
          .then((d) => {
            const resolvedPin = String(d?.detectedPincode || d?.matches?.[0]?.pincode || '').replace(/\D/g, '').slice(0, 6);
            if (resolvedPin.length === 6) {
              setFromPincode(resolvedPin);
              if (d?.detectedEntry?.area) setFromPinArea(d.detectedEntry.area);
              setParsedJsonPayload((prev: any) => {
                if (!prev) return prev;
                const next = { ...prev, fromPincode: Number(resolvedPin), fromAddr2: resolvedPin };
                setUploadedJsonString(JSON.stringify(next, null, 2));
                return next;
              });
            }
          })
          .catch(() => {});
      }

      // Async India Post / `/api/pincode?address=` fallback when address has locality words without a locally matched 6-digit PIN
      const asyncLookupAddress = deliveryAddrOnly || consigneeAddrOnly || combinedDestAddress;
      if (localDetectedPin.length !== 6 && asyncLookupAddress.trim().length >= 3) {
        fetch(`/api/pincode?address=${encodeURIComponent(asyncLookupAddress)}`)
          .then((r) => (r.ok ? r.json() : null))
          .then((d) => {
            const resolvedPin = String(d?.detectedPincode || d?.matches?.[0]?.pincode || '').replace(/\D/g, '').slice(0, 6);
            if (resolvedPin.length === 6) {
              setToPincode(resolvedPin);
              if (d?.detectedEntry?.area) setToPinArea(d.detectedEntry.area);
              setParsedJsonPayload((prev: any) => {
                if (!prev) return prev;
                const next = { ...prev, toPincode: Number(resolvedPin) };
                setUploadedJsonString(JSON.stringify(next, null, 2));
                return next;
              });
            }
          })
          .catch(() => {});
      }
    } else if (ewayBillsList.length > 0 && !selectedManageBillId) {
      handleSelectManageBill(ewayBillsList[0]._id);
    }

    setValidationResult(null);
    setGeneralError(null);
    setManageSuccessMsg(null);
  }, [isOpen, billData]);

  const handleCalculateDistance = async (fromPin: string, toPin: string, forceApi: boolean = false) => {
    const cleanFrom = String(fromPin || '').replace(/\D/g, '').slice(0, 6);
    const cleanTo = String(toPin || '').replace(/\D/g, '').slice(0, 6);
    if (cleanFrom.length !== 6 || cleanTo.length !== 6) return;
    setIsCalculatingDistance(true);
    try {
      const res = await fetch(
        `/api/billing/ewaybill/distance?from=${encodeURIComponent(cleanFrom)}&to=${encodeURIComponent(cleanTo)}&force_api=${forceApi}`
      );
      if (res.ok) {
        const data = await res.json();
        if (data.fromArea) setFromPinArea(String(data.fromArea));
        if (data.toArea) setToPinArea(String(data.toArea));
        if (data.distanceKm) {
          setTransDistance(data.distanceKm);
          setDistanceMethodNote(data.note || `Auto-calculated ${data.distanceKm} KM`);
          setParsedJsonPayload((prev: any) =>
            prev
              ? {
                  ...prev,
                  fromPincode: Number(cleanFrom),
                  toPincode: Number(cleanTo),
                  transDistance: data.distanceKm,
                }
              : prev
          );
        }
      }
    } catch (err) {
      console.warn('Distance calculation error:', err);
    } finally {
      setIsCalculatingDistance(false);
    }
  };

  // Automatic Pin-to-Pin address & distance calculation whenever 6-digit PINs change
  useEffect(() => {
    if (!isOpen) return;
    const cleanFrom = String(fromPincode || '').replace(/\D/g, '');
    const cleanTo = String(toPincode || '').replace(/\D/g, '');
    if (cleanFrom.length !== 6 || cleanTo.length !== 6) return;
    const timer = setTimeout(() => {
      handleCalculateDistance(cleanFrom, cleanTo, false);
    }, 350);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen, fromPincode, toPincode]);

  const fetchInitialData = async () => {
    try {
      const res = await fetch('/api/billing/ewaybill');
      if (res.ok) {
        const data = await res.json();
        if (data.credentials && data.credentials.length > 0) {
          setSavedProfiles(data.credentials);
          const sellerGstinUpper = String(billData?.sellerGstin || '').trim().toUpperCase();
          const sellerMatch = sellerGstinUpper
            ? data.credentials.find((c: any) => String(c.gstin || '').trim().toUpperCase() === sellerGstinUpper)
            : null;
          const def = sellerMatch || data.credentials.find((c: any) => c.isDefault) || data.credentials[0];
          if (def && (!selectedProfileId || sellerMatch)) {
            applyProfile(def);
          }
        }
        if (data.stats && data.stats.credits_remaining !== undefined) {
          setCreditsRemaining(data.stats.credits_remaining);
        } else {
          setCreditsRemaining(60);
        }
      }
    } catch (err) {
      console.warn('Failed to fetch e-way settings:', err);
    }
  };

  const applyProfile = (p: any) => {
    setSelectedProfileId(p.id);
    setGstin(p.gstin);
    setUsername(p.gstin_username);
    setFromPlace(p.fromPlace || 'Delhi');
    setFromPincode(p.fromPincode || '110006');
    setVehFromPlace(p.fromPlace || 'Delhi');
    setVehFromState(p.fromStateCode || 7);
  };

  const handleSelectProfile = (id: string) => {
    const found = savedProfiles.find((p) => p.id === id);
    if (found) {
      applyProfile(found);
    }
  };

  const applyParsedJsonText = (rawText: string) => {
    const res = parseAndNormalizeAnyEwayJson(rawText);
    if (res.error || res.entries.length === 0) {
      setJsonParseError(res.error || 'Invalid E-Way JSON.');
      setParsedJsonPayload(null);
      setParsedJsonList([]);
      setJsonFormatBadge('');
      return;
    }
    setParsedJsonList(res.entries);
    setSelectedJsonIndex(0);
    setParsedJsonPayload(res.entries[0]);
    setJsonFormatBadge(res.detectedFormat);
    setJsonParseError(null);
    if (res.entries[0]?.fromPincode) setFromPincode(String(res.entries[0].fromPincode));
    if (res.entries[0]?.toPincode) setToPincode(String(res.entries[0].toPincode));
    if (res.entries[0]?.transDistance !== undefined) setTransDistance(Number(res.entries[0].transDistance) || 50);
  };

  // Handle File Upload for ALL E-Way Bill JSON Formats (billLists, array, payload, single)
  const handleJsonFileUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    setJsonFileName(file.name);
    const reader = new FileReader();
    reader.onload = (event) => {
      const content = event.target?.result as string;
      setUploadedJsonString(content);
      applyParsedJsonText(content);
    };
    reader.readAsText(file);
  };

  // Handle Raw JSON Paste (Tab 2)
  const handleJsonPasteChange = (val: string) => {
    setUploadedJsonString(val);
    if (!val.trim()) {
      setParsedJsonPayload(null);
      setParsedJsonList([]);
      setJsonFormatBadge('');
      setJsonParseError(null);
      return;
    }
    applyParsedJsonText(val);
  };

  // 1. Free Pre-Validation (0 Credits Consumed)
  const handlePreValidate = async (customPayload?: any) => {
    setGeneralError(null);
    setValidationResult(null);
    setIsValidating(true);

    const payloadToValidate = customPayload || parsedJsonPayload;

    if (!payloadToValidate) {
      setGeneralError('Please upload or enter a valid JSON payload first.');
      setIsValidating(false);
      return;
    }

    try {
      const res = await fetch('/api/billing/ewaybill', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'validate',
          payload: {
            ...payloadToValidate,
            transactionType: Number(payloadToValidate.transactionType || payloadToValidate.transType || 1) || 1,
            transType: Number(payloadToValidate.transactionType || payloadToValidate.transType || 1) || 1,
            transDistance: Number(transDistance) || Number(payloadToValidate.transDistance) || 50,
          },
        }),
      });

      const data = await res.json();
      setValidationResult({
        tested: true,
        valid: data.valid,
        errors: data.errors || [],
        warnings: data.warnings || [],
        message: data.valid
          ? '✓ 100% Free Schema Pre-Validation Passed! JSON is compliant with NIC Government standards.'
          : '⚠️ Schema Pre-Validation Failed. Please fix the highlighted issues before generating.',
      });
    } catch (err: any) {
      setGeneralError(err?.message || 'Pre-validation service error');
    } finally {
      setIsValidating(false);
    }
  };

  // 2. Generate Official E-Way Bill
  const handleGenerateOfficialEwb = async (customPayload?: any) => {
    if (!gstin.trim() || !username.trim()) {
      setGeneralError('Please configure E-Way API Username & Password in Seller Party for this company.');
      return;
    }

    const payloadToUse = customPayload || parsedJsonPayload;

    if (!payloadToUse) {
      setGeneralError('No valid E-Way Bill JSON found to submit. Please upload or paste a JSON first.');
      return;
    }

    setIsGenerating(true);
    setGeneralError(null);

    try {
      const res = await fetch('/api/billing/ewaybill', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'generate',
          billId: billData?._id,
          sellerId: selectedProfileId || undefined,
          credentialId: selectedProfileId || undefined,
          gstin: gstin.trim().toUpperCase(),
          gstin_username: username.trim(),
          password: password.trim(),
          payload: { ...payloadToUse, transDistance: Number(transDistance) || Number(payloadToUse.transDistance) || 50 },
          test_mode: testMode,
          vehicleNumber: payloadToUse.vehicleNo,
        }),
      });

      const data = await res.json();

      if (!res.ok || !data.success) {
        throw new Error(data.error || 'Failed to generate E-Way Bill');
      }

      setGeneratedEwb({
        ewaybill_no: data.ewaybill_no,
        ewaybill_date: data.ewaybill_date,
        valid_upto: data.valid_upto,
        test_mode: data.test_mode,
        message: data.message || `Official E-Way Bill ${data.ewaybill_no} successfully generated!`,
      });

      setManageEwbNo(data.ewaybill_no);

      if (data.credits_remaining !== undefined) {
        setCreditsRemaining(data.credits_remaining);
      }

      if (onSuccess && data.ewaybill_no) {
        onSuccess(data.ewaybill_no);
      }
    } catch (err: any) {
      setGeneralError(err?.message || 'Error occurred while generating E-Way Bill');
    } finally {
      setIsGenerating(false);
    }
  };

  // 3. Download Official Government PDF
  const handleDownloadOfficialPdf = async () => {
    const ewbNo = generatedEwb?.ewaybill_no || manageEwbNo || billData?.eWayBillNo;
    if (!ewbNo) return;

    setIsDownloadingPdf(true);
    try {
      const res = await fetch('/api/billing/ewaybill/pdf', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          billId: billData?._id,
          credentialId: selectedProfileId || undefined,
          sellerId: billData?.sellerId || undefined,
          ewaybill_no: ewbNo,
          gstin: gstin || undefined,
          gstin_username: username || undefined,
          password: password || undefined,
          test_mode: Boolean(generatedEwb?.test_mode || testMode),
        }),
      });

      const data = await res.json();
      if (!res.ok || !data.pdf_base64) {
        throw new Error(data.error || 'Failed to download official PDF');
      }

      const link = document.createElement('a');
      link.href = `data:application/pdf;base64,${data.pdf_base64}`;
      link.download = `Official_EWayBill_${ewbNo}.pdf`;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
    } catch (err: any) {
      alert(err?.message || 'Failed to download official E-Way Bill PDF');
    } finally {
      setIsDownloadingPdf(false);
    }
  };

  // 4. Update Vehicle (Part-B) Execution
  const handleExecuteVehicleUpdate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!manageEwbNo.trim() || !newVehicleNo.trim()) {
      alert('E-Way Bill Number and New Vehicle Number are required.');
      return;
    }

    setIsExecutingManage(true);
    setManageSuccessMsg(null);
    setGeneralError(null);

    try {
      const res = await fetch('/api/billing/ewaybill', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'update_vehicle',
          credentialId: selectedProfileId || undefined,
          gstin,
          gstin_username: username,
          password,
          ewaybill_no: manageEwbNo.trim(),
          vehicle_no: newVehicleNo.trim(),
          from_place: vehFromPlace.trim(),
          from_state: vehFromState,
          reason_code: vehReasonCode,
          trans_mode: vehTransMode || '1',
          test_mode: testMode,
        }),
      });

      const data = await res.json();
      if (!res.ok || !data.success) throw new Error(data.error || 'Vehicle update failed');

      setManageSuccessMsg(data.message || `Vehicle ${newVehicleNo} successfully updated on E-Way Bill ${manageEwbNo}`);
      if (data.credits_remaining !== undefined) setCreditsRemaining(data.credits_remaining);
    } catch (err: any) {
      setGeneralError(err?.message || 'Failed to update vehicle');
    } finally {
      setIsExecutingManage(false);
    }
  };

  // 4b. Extend Validity Period Execution
  const handleExecuteExtendValidity = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!manageEwbNo.trim()) {
      alert('E-Way Bill Number is required.');
      return;
    }

    setIsExecutingManage(true);
    setManageSuccessMsg(null);
    setGeneralError(null);

    try {
      const res = await fetch('/api/billing/ewaybill', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'extend_validity',
          credentialId: selectedProfileId || undefined,
          sellerId: selectedProfileId || undefined,
          gstin,
          gstin_username: username,
          password,
          ewaybill_no: manageEwbNo.trim(),
          from_place: extendFromPlace.trim() || vehFromPlace.trim() || 'Delhi',
          from_state: extendFromState || vehFromState || 7,
          from_pincode: extendFromPincode || '110006',
          remaining_distance: Number(extendRemainingDistance) || 100,
          extension_reason_code: Number(extendReasonCode) || 4,
          extension_remark: extendRemarks.trim() || 'Extended validity due to transit delay and transshipment',
          consignment_status: 'M',
          vehicle_no: (extendVehicleNo || newVehicleNo || vehicleNumber || 'DL01AB1234').trim(),
          test_mode: testMode,
        }),
      });

      const data = await res.json();
      if (!res.ok || !data.success) throw new Error(data.error || 'Validity extension failed');

      setManageSuccessMsg(data.message || `E-Way Bill ${manageEwbNo} validity successfully extended until ${data.valid_upto || 'extended date'}!`);
      if (data.credits_remaining !== undefined) setCreditsRemaining(data.credits_remaining);
    } catch (err: any) {
      setGeneralError(err?.message || 'Failed to extend E-Way Bill validity');
    } finally {
      setIsExecutingManage(false);
    }
  };

  // 4c. Auto-Cancel Preset Selector
  const applyCancelPreset = (hours: number) => {
    const target = new Date(Date.now() + hours * 3600 * 1000);
    const pad = (n: number) => String(n).padStart(2, '0');
    const formatted = `${target.getFullYear()}-${pad(target.getMonth() + 1)}-${pad(target.getDate())}T${pad(target.getHours())}:${pad(target.getMinutes())}`;
    setAutoCancelDateTime(formatted);
  };

  // 4d. Schedule Auto-Cancellation by AI Agent Timer
  const handleScheduleAutoCancel = async (e: React.FormEvent) => {
    e.preventDefault();
    const effectiveBill = selectedManageBill || billData;
    if (!manageEwbNo.trim() && !effectiveBill?._id) {
      alert('E-Way Bill Number or Bill is required.');
      return;
    }
    if (!autoCancelDateTime) {
      alert('Please select a cancellation date & time.');
      return;
    }

    const cancelDate = new Date(autoCancelDateTime);
    if (cancelDate.getTime() <= Date.now()) {
      alert('Scheduled cancellation time must be in the future.');
      return;
    }

    setIsSettingSchedule(true);
    setScheduleSuccessMsg(null);
    setGeneralError(null);

    try {
      const res = await fetch('/api/billing/ewaybill/automation', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'schedule_cancel',
          billId: effectiveBill?._id,
          ewaybill_no: manageEwbNo.trim(),
          cancelAt: cancelDate.toISOString(),
          reasonCode: autoCancelReason,
          remarks: autoCancelNote.trim(),
        }),
      });

      const data = await res.json();
      if (!res.ok || !data.success) throw new Error(data.error || 'Failed to schedule auto-cancellation');

      setScheduledCancelAt(data.scheduledAt);
      setScheduleSuccessMsg(data.message || 'Auto-cancellation scheduled successfully!');
    } catch (err: any) {
      setGeneralError(err?.message || 'Failed to set schedule');
    } finally {
      setIsSettingSchedule(false);
    }
  };

  // 4e. Remove Scheduled Cancellation Timer
  const handleCancelScheduledTimer = async () => {
    if (!window.confirm('Remove the scheduled automated cancellation timer?')) return;
    setIsSettingSchedule(true);
    try {
      const effectiveBill = selectedManageBill || billData;
      const res = await fetch('/api/billing/ewaybill/automation', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'cancel_schedule',
          billId: effectiveBill?._id,
          ewaybill_no: manageEwbNo.trim(),
          scheduleType: 'cancel',
        }),
      });
      const data = await res.json();
      if (!res.ok || !data.success) throw new Error(data.error || 'Failed to remove timer');
      setScheduledCancelAt(null);
      setScheduleSuccessMsg('Automated cancellation timer removed.');
    } catch (err: any) {
      setGeneralError(err?.message || 'Failed to remove timer');
    } finally {
      setIsSettingSchedule(false);
    }
  };

  // 4f. Auto-Extend Preset Selector
  const applyExtendPreset = (hours: number) => {
    const target = new Date(Date.now() + hours * 3600 * 1000);
    const pad = (n: number) => String(n).padStart(2, '0');
    const formatted = `${target.getFullYear()}-${pad(target.getMonth() + 1)}-${pad(target.getDate())}T${pad(target.getHours())}:${pad(target.getMinutes())}`;
    setAutoExtendDateTime(formatted);
  };

  const applyExtendPresetFromExpiry = (expiryDateStr: string, hoursBefore: number) => {
    try {
      const expDate = new Date(expiryDateStr);
      if (!isNaN(expDate.getTime())) {
        const target = new Date(expDate.getTime() - hoursBefore * 3600 * 1000);
        const pad = (n: number) => String(n).padStart(2, '0');
        const formatted = `${target.getFullYear()}-${pad(target.getMonth() + 1)}-${pad(target.getDate())}T${pad(target.getHours())}:${pad(target.getMinutes())}`;
        setAutoExtendDateTime(formatted);
        return;
      }
    } catch {}
    applyExtendPreset(12);
  };

  // 4g. Schedule Auto-Extension by AI Agent Timer
  const handleScheduleAutoExtend = async (e: React.FormEvent) => {
    e.preventDefault();
    const effectiveBill = selectedManageBill || billData;
    if (!manageEwbNo.trim() && !effectiveBill?._id) {
      alert('E-Way Bill Number or Bill is required.');
      return;
    }
    if (!autoExtendDateTime) {
      alert('Please select an extension date & time.');
      return;
    }

    const extendDate = new Date(autoExtendDateTime);
    if (extendDate.getTime() <= Date.now()) {
      alert('Scheduled extension time must be in the future.');
      return;
    }

    setIsSettingSchedule(true);
    setScheduleSuccessMsg(null);
    setGeneralError(null);

    try {
      const res = await fetch('/api/billing/ewaybill/automation', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'schedule_extend',
          billId: effectiveBill?._id,
          ewaybill_no: manageEwbNo.trim(),
          extendAt: extendDate.toISOString(),
          remainingDistance: Number(extendRemainingDistance) || 100,
          reasonCode: Number(extendReasonCode) || 4,
          remarks: extendRemarks.trim() || 'Validity auto-extended by AI Agent timer',
          vehicleNo: extendVehicleNo.trim() || effectiveBill?.vehicleNumber,
        }),
      });

      const data = await res.json();
      if (!res.ok || !data.success) throw new Error(data.error || 'Failed to schedule auto-extension');

      setScheduledExtendAt(data.scheduledAt);
      setScheduleSuccessMsg(data.message || 'Auto-extension scheduled successfully!');
    } catch (err: any) {
      setGeneralError(err?.message || 'Failed to set extension schedule');
    } finally {
      setIsSettingSchedule(false);
    }
  };

  // 4h. Remove Scheduled Validity Extension Timer
  const handleCancelScheduledExtendTimer = async () => {
    if (!window.confirm('Remove the scheduled automated validity extension timer?')) return;
    setIsSettingSchedule(true);
    try {
      const effectiveBill = selectedManageBill || billData;
      const res = await fetch('/api/billing/ewaybill/automation', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'cancel_schedule',
          billId: effectiveBill?._id,
          ewaybill_no: manageEwbNo.trim(),
          scheduleType: 'extend',
        }),
      });
      const data = await res.json();
      if (!res.ok || !data.success) throw new Error(data.error || 'Failed to remove timer');
      setScheduledExtendAt(null);
      setScheduleSuccessMsg('Automated validity extension timer removed.');
    } catch (err: any) {
      setGeneralError(err?.message || 'Failed to remove timer');
    } finally {
      setIsSettingSchedule(false);
    }
  };

  // 5. Cancel E-Way Bill Execution
  const handleExecuteCancelEwb = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!manageEwbNo.trim()) {
      alert('E-Way Bill Number is required.');
      return;
    }
    if (!window.confirm(`Are you sure you want to officially cancel E-Way Bill ${manageEwbNo}? This action is irreversible on government records.`)) {
      return;
    }

    setIsExecutingManage(true);
    setManageSuccessMsg(null);
    setGeneralError(null);

    try {
      const res = await fetch('/api/billing/ewaybill', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'cancel',
          credentialId: selectedProfileId || undefined,
          gstin,
          gstin_username: username,
          password,
          ewaybill_no: manageEwbNo.trim(),
          cancel_reason_code: cancelReasonCode,
          cancel_remarks: cancelRemarks.trim(),
          test_mode: testMode,
        }),
      });

      const data = await res.json();
      if (!res.ok || !data.success) throw new Error(data.error || 'Cancellation failed');

      setManageSuccessMsg(data.message || `E-Way Bill ${manageEwbNo} officially CANCELLED.`);
      if (data.credits_remaining !== undefined) setCreditsRemaining(data.credits_remaining);
    } catch (err: any) {
      setGeneralError(err?.message || 'Failed to cancel E-Way Bill');
    } finally {
      setIsExecutingManage(false);
    }
  };

  // 6. Update Transporter Execution
  const handleExecuteTransporterUpdate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!manageEwbNo.trim() || !newTransporterId.trim()) {
      alert('E-Way Bill Number and New Transporter ID are required.');
      return;
    }

    setIsExecutingManage(true);
    setManageSuccessMsg(null);
    setGeneralError(null);

    try {
      const res = await fetch('/api/billing/ewaybill', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'update_transporter',
          credentialId: selectedProfileId || undefined,
          gstin,
          gstin_username: username,
          password,
          ewaybill_no: manageEwbNo.trim(),
          transporter_id: newTransporterId.trim().toUpperCase(),
          test_mode: testMode,
        }),
      });

      const data = await res.json();
      if (!res.ok || !data.success) throw new Error(data.error || 'Transporter update failed');

      setManageSuccessMsg(data.message || `Transporter ID updated to ${newTransporterId}`);
      if (data.credits_remaining !== undefined) setCreditsRemaining(data.credits_remaining);
    } catch (err: any) {
      setGeneralError(err?.message || 'Failed to update transporter');
    } finally {
      setIsExecutingManage(false);
    }
  };

  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 z-[100] flex items-center justify-center p-2 sm:p-5 bg-black/85 backdrop-blur-md animate-in fade-in duration-200 overflow-y-auto overscroll-contain">
      <div className="bg-slate-900 border-2 border-amber-500/60 rounded-2xl sm:rounded-3xl max-w-3xl w-full shadow-2xl overflow-hidden flex flex-col my-auto max-h-[92dvh]">
        {/* Sticky Header */}
        <div className="p-4 sm:p-5 border-b border-slate-800 bg-slate-950/90 flex items-center justify-between flex-shrink-0">
          <div className="flex items-center space-x-3">
            <div className="p-2.5 bg-gradient-to-br from-amber-500 to-yellow-600 rounded-2xl text-slate-950 font-black shadow-lg shadow-amber-500/30">
              <Zap className="w-5 h-5 sm:w-6 sm:h-6 fill-current" />
            </div>
            <div>
              <div className="flex items-center space-x-2 flex-wrap">
                <h3 className="text-sm sm:text-base font-black text-white">Government E-Way Bill Studio</h3>
                <span className="px-2 py-0.5 rounded-full bg-emerald-500/20 text-emerald-300 font-bold text-[10px] border border-emerald-500/30">
                  Official NIC API
                </span>
              </div>
              <p className="text-[11px] text-slate-400">
                Direct JSON Upload &amp; Live NIC Filing, Update Vehicle (Part-B) &amp; Cancel Bills
              </p>
            </div>
          </div>

          <div className="flex items-center space-x-2">
            {/* Credit Tracker Badge */}
            <div className="hidden sm:flex items-center space-x-1.5 px-3 py-1 bg-amber-950/70 border border-amber-500/40 rounded-xl text-amber-300 text-xs font-bold shadow-sm">
              <Coins className="w-3.5 h-3.5 text-amber-400" />
              <span>Credits: <strong className="text-white font-mono">{creditsRemaining !== null ? creditsRemaining : 60}</strong></span>
            </div>

            <button
              type="button"
              onClick={onClose}
              className="p-1.5 text-slate-400 hover:text-white rounded-xl hover:bg-slate-800 transition cursor-pointer"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>

        {/* Studio Top Navigation Bar (Tabs) */}
        <div className="flex items-center px-4 pt-3 border-b border-slate-800 bg-slate-950/50 gap-2 overflow-x-auto">
          <button
            type="button"
            onClick={() => setActiveTab('json_upload')}
            className={`px-3.5 py-2 rounded-t-xl text-xs font-bold transition flex items-center space-x-1.5 whitespace-nowrap border-b-2 ${
              activeTab === 'json_upload'
                ? 'border-amber-400 text-amber-300 bg-amber-500/10'
                : 'border-transparent text-slate-400 hover:text-slate-200'
            }`}
          >
            <Upload className="w-3.5 h-3.5 text-amber-400" />
            <span>📁 Direct JSON Upload &amp; Generate</span>
          </button>

          <button
            type="button"
            onClick={() => setActiveTab('manage_ewb')}
            className={`px-3.5 py-2 rounded-t-xl text-xs font-bold transition flex items-center space-x-1.5 whitespace-nowrap border-b-2 ${
              activeTab === 'manage_ewb'
                ? 'border-amber-400 text-amber-300 bg-amber-500/10'
                : 'border-transparent text-slate-400 hover:text-slate-200'
            }`}
          >
            <RotateCw className="w-3.5 h-3.5 text-cyan-400" />
            <span>🛠️ Update Vehicle / Cancel</span>
          </button>
        </div>

        {/* Scrollable Body */}
        <div className="p-4 sm:p-6 overflow-y-auto space-y-4 text-xs">
          {/* Universal Billing Company / Seller Selector */}
          <div className="p-3.5 bg-slate-950/70 border border-slate-800 rounded-2xl flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="flex items-center space-x-2.5">
              <Building className="w-4 h-4 text-amber-400 shrink-0" />
              <div>
                <span className="text-[11px] font-bold text-white block">Billing Company / Seller (Invoice Header):</span>
                <span className="text-[10px] text-slate-400">Credentials &amp; dispatch details are saved in Seller Party</span>
              </div>
            </div>

            <div className="flex items-center flex-wrap gap-2">
              {savedProfiles.length > 0 ? (
                <div className="flex items-center gap-2 flex-wrap">
                  <select
                    value={selectedProfileId}
                    onChange={(e) => handleSelectProfile(e.target.value)}
                    className="px-3 py-1.5 bg-slate-900 border border-slate-700 rounded-xl text-xs text-white font-bold outline-none cursor-pointer"
                  >
                    {savedProfiles.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.label || p.name} ({p.gstin})
                      </option>
                    ))}
                  </select>

                  {/* Status Indicator */}
                  {(() => {
                    const activeP = savedProfiles.find((p) => p.id === selectedProfileId);
                    const isConfigured = Boolean(activeP?.gstin_username && (activeP?.hasPassword || activeP?.password));
                    return isConfigured ? (
                      <span className="px-2 py-0.5 rounded-full bg-emerald-500/15 text-emerald-300 border border-emerald-500/30 text-[10px] font-black flex items-center space-x-1">
                        <Check className="w-3 h-3 text-emerald-400" />
                        <span>API Ready ({activeP.gstin_username})</span>
                      </span>
                    ) : (
                      <span className="px-2 py-0.5 rounded-full bg-amber-500/15 text-amber-300 border border-amber-500/30 text-[10px] font-bold">
                        ⚠️ API ID/Password Needed
                      </span>
                    );
                  })()}
                </div>
              ) : (
                <span className="text-[11px] text-amber-400 font-medium">No billing companies found.</span>
              )}

              {onOpenSellerModal && (
                <button
                  type="button"
                  onClick={() => onOpenSellerModal(selectedProfileId)}
                  className="px-2.5 py-1.5 bg-slate-800 hover:bg-slate-700 text-sky-300 rounded-xl text-[11px] font-bold transition whitespace-nowrap flex items-center space-x-1"
                >
                  <Edit3 className="w-3 h-3 text-sky-400" />
                  <span>Configure in Seller Party</span>
                </button>
              )}

              {/* Live vs Sandbox Test Mode Toggle */}
              <button
                type="button"
                onClick={() => setTestMode(!testMode)}
                className={`px-3 py-1.5 rounded-xl text-[11px] font-black transition flex items-center space-x-1.5 border ${
                  testMode
                    ? 'bg-purple-600/30 border-purple-500/60 text-purple-200 shadow-md shadow-purple-950/40'
                    : 'bg-emerald-950/60 border-emerald-500/50 text-emerald-300'
                }`}
                title={testMode ? 'Click to switch to Live NIC Government Filing' : 'Click to switch to Test Mode (0 Credits)'}
              >
                <span>{testMode ? '🧪 Test Mode (0 Credits)' : '🟢 Live NIC Govt Filing'}</span>
              </button>
            </div>
          </div>

          {/* ========================================================================= */}
          {/* TAB 2: STANDALONE DIRECT JSON UPLOAD & GENERATE                           */}
          {/* ========================================================================= */}
          {activeTab === 'json_upload' && (
            <div className="space-y-4 animate-fadeIn">
              <div className="bg-gradient-to-r from-indigo-950/60 via-slate-950 to-blue-950/40 p-4 border border-indigo-500/30 rounded-2xl">
                <h4 className="text-xs font-black text-white flex items-center space-x-1.5">
                  <FileCode className="w-4 h-4 text-indigo-400" />
                  <span>Upload Existing E-Way Bill JSON File</span>
                </h4>
                <p className="text-[11px] text-slate-300 mt-1">
                  Upload any pre-generated or offline government E-Way Bill JSON. The system will pre-validate it against government schema (0 credits) and submit it using your selected Company Profile.
                </p>
              </div>

              {/* Mode Toggle: File Upload vs Raw Text */}
              <div className="flex items-center space-x-2">
                <button
                  type="button"
                  onClick={() => setJsonInputMode('upload')}
                  className={`px-3 py-1.5 rounded-xl text-xs font-bold transition flex items-center space-x-1.5 ${
                    jsonInputMode === 'upload' ? 'bg-amber-500 text-slate-950' : 'bg-slate-800 text-slate-400'
                  }`}
                >
                  <Upload className="w-3.5 h-3.5" />
                  <span>Upload .json File</span>
                </button>
                <button
                  type="button"
                  onClick={() => setJsonInputMode('paste')}
                  className={`px-3 py-1.5 rounded-xl text-xs font-bold transition flex items-center space-x-1.5 ${
                    jsonInputMode === 'paste' ? 'bg-amber-500 text-slate-950' : 'bg-slate-800 text-slate-400'
                  }`}
                >
                  <FileCode className="w-3.5 h-3.5" />
                  <span>Paste Raw JSON</span>
                </button>
              </div>

              {jsonInputMode === 'upload' ? (
                <label className="border-2 border-dashed border-slate-700 hover:border-amber-500/60 rounded-2xl p-6 flex flex-col items-center justify-center text-center cursor-pointer transition bg-slate-950/40">
                  <Upload className="w-8 h-8 text-amber-400 mb-2 animate-bounce" />
                  <span className="font-bold text-white text-xs">
                    {jsonFileName ? `✓ Selected: ${jsonFileName}` : 'Click to browse or drop .json file here'}
                  </span>
                  <span className="text-[10px] text-slate-400 mt-1">Government JSON Schema Compliant</span>
                  <input
                    type="file"
                    accept=".json,application/json,text/plain,*/*"
                    onChange={handleJsonFileUpload}
                    className="hidden"
                  />
                </label>
              ) : (
                <div>
                  <label className="text-[11px] font-bold text-slate-300 block mb-1">Paste Raw E-Way Bill JSON:</label>
                  <textarea
                    rows={7}
                    value={uploadedJsonString}
                    onChange={(e) => handleJsonPasteChange(e.target.value)}
                    placeholder='{"supplyType": "O", "docType": "INV", "docNo": "INV-1001", "totalValue": 55000, ...}'
                    className="w-full p-3 bg-slate-950 border border-slate-700 rounded-xl text-xs font-mono text-emerald-300 focus:outline-none focus:ring-2 focus:ring-amber-500"
                  />
                </div>
              )}

              {jsonParseError && (
                <div className="p-2.5 bg-red-950/80 border border-red-500/60 rounded-xl text-red-200 text-xs flex items-center space-x-2">
                  <AlertCircle className="w-4 h-4 text-red-400 shrink-0" />
                  <span>{jsonParseError}</span>
                </div>
              )}

              {/* JSON Summary Preview */}
              {parsedJsonPayload && (
                <div className="p-3 bg-slate-950 border border-slate-800 rounded-2xl space-y-2">
                  <div className="flex items-center justify-between text-xs font-black text-amber-400">
                    <span>Parsed JSON Inspection {jsonFormatBadge ? `· ${jsonFormatBadge}` : ''}</span>
                    <span className="px-2 py-0.5 bg-emerald-500/20 text-emerald-300 text-[10px] rounded-full">
                      {parsedJsonPayload.supplyType === 'I' ? 'Inward' : 'Outward'} · {parsedJsonPayload.docType || 'INV'}
                    </span>
                  </div>
                  {parsedJsonList.length > 1 && (
                    <div className="flex flex-wrap gap-1.5 pb-1">
                      {parsedJsonList.map((entry, idx) => (
                        <button
                          key={`${entry.docNo || idx}-${idx}`}
                          type="button"
                          onClick={() => {
                            setSelectedJsonIndex(idx);
                            setParsedJsonPayload(entry);
                          }}
                          className={`px-2 py-1 rounded-lg text-[10px] font-bold border transition ${
                            selectedJsonIndex === idx
                              ? 'bg-amber-500 text-slate-950 border-amber-400'
                              : 'bg-slate-900 text-slate-300 border-slate-700 hover:border-amber-400/50'
                          }`}
                        >
                          #{idx + 1} {entry.docNo || 'Doc'}
                        </button>
                      ))}
                    </div>
                  )}
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-[11px]">
                    <div>
                      <span className="text-slate-400 block">Doc No / Date:</span>
                      <strong className="text-white font-mono">{parsedJsonPayload.docNo || '—'} ({parsedJsonPayload.docDate || '—'})</strong>
                    </div>
                    <div>
                      <span className="text-slate-400 block">From GSTIN:</span>
                      <strong className="text-white font-mono">{parsedJsonPayload.fromGstin || gstin || '—'}</strong>
                    </div>
                    <div>
                      <span className="text-slate-400 block">To GSTIN:</span>
                      <strong className="text-white font-mono">{parsedJsonPayload.toGstin || 'URP'}</strong>
                    </div>
                    <div>
                      <span className="text-slate-400 block">Total Invoice Value:</span>
                      <strong className="text-emerald-400 font-mono">₹{Number(parsedJsonPayload.totInvValue || parsedJsonPayload.totalValue || 0).toLocaleString('en-IN')}</strong>
                    </div>
                  </div>
                  {gstin && (
                    (parsedJsonPayload.supplyType === 'I' && String(parsedJsonPayload.toGstin || '').toUpperCase() !== gstin.trim().toUpperCase()) ||
                    (parsedJsonPayload.supplyType !== 'I' && String(parsedJsonPayload.fromGstin || '').toUpperCase() !== gstin.trim().toUpperCase()) ||
                    String(parsedJsonPayload.userGstin || '').toUpperCase() !== gstin.trim().toUpperCase()
                  ) && (
                    <div className="mt-2 pt-2 border-t border-slate-800 flex flex-wrap items-center justify-between gap-2">
                      <span className="text-[11px] text-amber-300">
                        ⚠️ JSON GSTIN differs from selected profile (<strong className="font-mono">{gstin}</strong>). Align copy in memory before generating?
                      </span>
                      <button
                        type="button"
                        onClick={() => {
                          const g = gstin.trim().toUpperCase();
                          const isInward = parsedJsonPayload.supplyType === 'I';
                          const updated = {
                            ...parsedJsonPayload,
                            userGstin: g,
                            ...(isInward ? { toGstin: g } : { fromGstin: g }),
                          };
                          setParsedJsonPayload(updated);
                          if (parsedJsonList.length > 0) {
                            setParsedJsonList((prev) => prev.map((it, i) => (i === selectedJsonIndex ? updated : it)));
                          }
                        }}
                        className="px-2.5 py-1 rounded-lg bg-amber-500/20 hover:bg-amber-500/30 border border-amber-500/50 text-amber-200 font-bold text-[10px] cursor-pointer"
                      >
                        🔄 Align JSON GSTIN with Profile ({gstin})
                      </button>
                    </div>
                  )}
                </div>
              )}

              {/* Pin-to-Pin Transit Distance Calculation by Agent (User can also modify) */}
              <div className="p-3.5 bg-slate-950 border border-amber-500/40 rounded-2xl space-y-2.5">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 border-b border-slate-800 pb-2">
                  <div className="flex items-center space-x-2">
                    <div className="p-1.5 rounded-lg bg-amber-500/20 text-amber-400">
                      <Navigation className="w-4 h-4" />
                    </div>
                    <div>
                      <h5 className="font-black text-white text-xs">Automatic Pin-to-Pin Address &amp; Distance</h5>
                      <div className="flex flex-wrap items-center gap-1.5 mt-1 text-[10px] text-slate-300">
                        <span className="text-slate-400">From:</span>
                        <input
                          type="text"
                          maxLength={6}
                          value={fromPincode}
                          onChange={(e) => setFromPincode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                          className="w-16 px-1.5 py-0.5 bg-slate-900 border border-slate-700 rounded text-white font-mono text-center text-[11px]"
                        />
                        {fromPinArea && <span className="text-cyan-300 font-semibold">({fromPinArea})</span>}
                        <span className="text-amber-400 font-black">➔</span>
                        <span className="text-slate-400">To:</span>
                        <input
                          type="text"
                          maxLength={6}
                          value={toPincode}
                          onChange={(e) => setToPincode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                          className="w-16 px-1.5 py-0.5 bg-slate-900 border border-slate-700 rounded text-white font-mono text-center text-[11px]"
                        />
                        {toPinArea && <span className="text-emerald-300 font-semibold">({toPinArea})</span>}
                      </div>
                    </div>
                  </div>

                  <span className="text-[10px] px-2 py-0.5 rounded-full bg-emerald-500/15 border border-emerald-500/30 text-emerald-300 font-bold self-start sm:self-auto">
                    {isCalculatingDistance ? '🔄 Calculating Pin-to-Pin...' : `⚡ ${distanceMethodNote || `Auto ${transDistance} KM`}`}
                  </span>
                </div>

                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div className="flex items-center space-x-2">
                    <label className="text-[11px] font-bold text-slate-300 whitespace-nowrap">Distance (KM) *</label>
                    <input
                      type="number"
                      min={1}
                      max={4000}
                      value={transDistance}
                      onChange={(e) => {
                        const val = Number(e.target.value) || 0;
                        setTransDistance(val);
                        if (parsedJsonPayload) {
                          setParsedJsonPayload({ ...parsedJsonPayload, transDistance: val });
                        }
                      }}
                      className="w-24 px-3 py-1.5 bg-slate-900 border border-amber-500/60 rounded-xl text-xs font-mono font-black text-amber-300 text-center focus:ring-2 focus:ring-amber-500 outline-none"
                    />
                    <span className="text-xs font-bold text-slate-400">KM</span>
                  </div>

                  {/* Quick Presets */}
                  <div className="flex items-center gap-1.5 flex-wrap">
                    <span className="text-[10px] text-slate-400 font-bold mr-1">Quick Select:</span>
                    {[
                      { label: '30 KM (Local)', val: 30 },
                      { label: '50 KM (NCR)', val: 50 },
                      { label: '100 KM', val: 100 },
                      { label: '250 KM', val: 250 },
                      { label: '500 KM', val: 500 },
                    ].map((p) => (
                      <button
                        key={p.val}
                        type="button"
                        onClick={() => {
                          setTransDistance(p.val);
                          if (parsedJsonPayload) {
                            setParsedJsonPayload({ ...parsedJsonPayload, transDistance: p.val });
                          }
                        }}
                        className={`px-2 py-1 rounded-lg text-[10px] font-bold border transition ${
                          transDistance === p.val
                            ? 'bg-amber-500 text-slate-950 border-amber-400'
                            : 'bg-slate-800 text-slate-300 hover:text-white border-slate-700'
                        }`}
                      >
                        {p.label}
                      </button>
                    ))}

                    {/* Recalculate Agent Button */}
                    <button
                      type="button"
                      disabled={isCalculatingDistance}
                      onClick={() => handleCalculateDistance(fromPincode || '110006', toPincode || '110006', false)}
                      className="px-2.5 py-1 rounded-lg bg-sky-950/80 border border-sky-500/50 hover:bg-sky-900 text-sky-300 text-[10px] font-bold transition flex items-center space-x-1"
                      title="Recalculate Pin-to-Pin distance via AI Agent without consuming API credits"
                    >
                      <RotateCw className={`w-3 h-3 ${isCalculatingDistance ? 'animate-spin' : ''}`} />
                      <span>{isCalculatingDistance ? 'Calculating...' : '🤖 Recalculate'}</span>
                    </button>

                    {/* Fallback to Government API Button */}
                    <button
                      type="button"
                      disabled={isCalculatingDistance}
                      onClick={() => handleCalculateDistance(fromPincode || '110006', toPincode || '110006', true)}
                      className="px-2.5 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-400 hover:text-amber-300 text-[10px] font-bold transition"
                      title="Force verification via Official Government NIC Distance API (uses 1 credit)"
                    >
                      <span>NIC API Verify</span>
                    </button>
                  </div>
                </div>
              </div>

              {/* Action Buttons for JSON Upload */}
              <div className="flex flex-col sm:flex-row items-center justify-between gap-3 pt-2">
                <button
                  type="button"
                  disabled={isValidating || !parsedJsonPayload}
                  onClick={() => handlePreValidate(parsedJsonPayload)}
                  className="w-full sm:w-auto min-h-[42px] px-4 py-2.5 rounded-xl bg-slate-800 hover:bg-slate-700 disabled:opacity-40 border border-slate-700 text-slate-200 text-xs font-bold transition touch-manipulation flex items-center justify-center space-x-1.5"
                >
                  <ShieldCheck className="w-4 h-4 text-emerald-400" />
                  <span>{isValidating ? 'Checking Schema...' : '🔍 Pre-Validate JSON (0 Credits Free)'}</span>
                </button>

                <button
                  type="button"
                  disabled={isGenerating || !parsedJsonPayload}
                  onClick={() => handleGenerateOfficialEwb(parsedJsonPayload)}
                  className="w-full sm:w-auto min-h-[42px] px-6 py-2.5 rounded-xl bg-gradient-to-r from-amber-500 via-amber-400 to-yellow-500 hover:from-amber-400 hover:to-yellow-400 disabled:opacity-40 text-slate-950 text-xs font-black transition touch-manipulation shadow-lg shadow-amber-500/20 flex items-center justify-center space-x-2"
                >
                  <Zap className="w-4 h-4 fill-current text-slate-950" />
                  <span>{isGenerating ? 'Generating E-Way Bill...' : '⚡ Generate E-Way Bill from JSON'}</span>
                </button>
              </div>
            </div>
          )}

          {/* ========================================================================= */}
          {/* TAB 3: MANAGE ACTIVE E-WAY BILL (Update Vehicle, Transporter, Cancel)     */}
          {/* ========================================================================= */}
          {activeTab === 'manage_ewb' && (
            <div className="space-y-4 animate-fadeIn">
              {/* Universal Billing Company & Date Filter Bar */}
              <div className="p-3.5 bg-slate-950/80 border border-slate-800 rounded-2xl space-y-2.5">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 border-b border-slate-800/80 pb-2">
                  <div className="flex items-center space-x-2">
                    <Building className="w-4 h-4 text-amber-400 shrink-0" />
                    <span className="text-[11px] font-bold text-white">
                      Active Company: <strong className="text-amber-300">{activeProfile?.name || activeProfile?.label || 'All Companies'}</strong>
                      {activeProfile?.gstin && <span className="text-slate-400 font-mono ml-1.5">({activeProfile.gstin})</span>}
                    </span>
                  </div>

                  {/* Filter by Date Selector */}
                  <div className="flex items-center space-x-1.5 flex-wrap">
                    <Calendar className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                    <span className="text-[10px] font-bold text-slate-300">Select Date (दिनांक):</span>
                    <input
                      type="date"
                      value={filterEwbDate}
                      onChange={(e) => setFilterEwbDate(e.target.value)}
                      className="px-2 py-1 bg-slate-900 border border-slate-700 rounded-lg text-[11px] text-white font-mono outline-none"
                    />
                    <button
                      type="button"
                      onClick={() => setFilterEwbDate(new Date().toISOString().slice(0, 10))}
                      className={`px-2 py-1 rounded-lg text-[10px] font-bold transition border ${
                        filterEwbDate === new Date().toISOString().slice(0, 10)
                          ? 'bg-amber-500 text-slate-950 border-amber-400 font-black'
                          : 'bg-slate-800 text-slate-300 hover:text-white border-slate-700'
                      }`}
                    >
                      Today
                    </button>
                    {filterEwbDate && (
                      <button
                        type="button"
                        onClick={() => setFilterEwbDate('')}
                        className="px-2 py-1 bg-slate-800 hover:bg-slate-700 text-slate-400 hover:text-white rounded-lg text-[10px] font-bold"
                      >
                        All Dates
                      </button>
                    )}
                  </div>
                </div>

                {/* E-Way Bill Selector Dropdown */}
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between">
                    <label className="text-[11px] font-bold text-amber-300 flex items-center gap-1.5">
                      <Search className="w-3.5 h-3.5" />
                      <span>Select E-Way Bill to Manage (ई-वे बिल चुनें) *</span>
                    </label>
                    <span className="text-[10px] text-slate-400 font-mono">
                      {filteredEwayBillsList.length} Matching E-Way Bills
                    </span>
                  </div>

                  {filteredEwayBillsList.length > 0 ? (
                    <select
                      value={selectedManageBill?._id || selectedManageBillId || ''}
                      onChange={(e) => handleSelectManageBill(e.target.value)}
                      className="w-full px-3 py-2.5 bg-slate-900 border border-slate-700 focus:border-amber-400 rounded-xl text-xs text-white font-mono font-bold outline-none cursor-pointer"
                    >
                      {filteredEwayBillsList.map((b) => (
                        <option key={b._id} value={b._id}>
                          EWB #{b.eWayBillNo} | Inv: {b.billNumber || b.receipt || '—'} | Party: {b.purchaserName || b.customerName || b.party || 'General'} | {formatCurrency(b.totalAmount)} {b.autoCancelScheduledAt ? '· 🤖 Cancel Scheduled' : ''} {b.autoExtendScheduledAt ? '· 🤖 Extend Scheduled' : ''}
                        </option>
                      ))}
                    </select>
                  ) : (
                    <div className="p-2.5 bg-amber-950/30 border border-amber-500/30 rounded-xl text-[11px] text-amber-200 flex items-center justify-between gap-2">
                      <span>No E-Way bills found for this company on {filterEwbDate || 'selected date'}.</span>
                      <button
                        type="button"
                        onClick={() => setFilterEwbDate('')}
                        className="px-2 py-1 bg-amber-500 text-slate-950 font-bold rounded-lg text-[10px]"
                      >
                        Show All Dates
                      </button>
                    </div>
                  )}
                </div>
              </div>

              {/* E-Way Bill Target Number Input (Always populated with selected bill) */}
              <div className="p-3 bg-slate-950/70 border border-slate-800 rounded-2xl">
                <div className="flex items-center justify-between mb-1">
                  <label className="text-[11px] font-bold text-slate-300">
                    E-Way Bill Number (ई-वे बिल नंबर) *
                  </label>
                  {(manageEwbNo || selectedManageBill?.eWayBillNo) && (
                    <button
                      type="button"
                      onClick={handleCopyEwb}
                      className="text-[10px] text-amber-400 hover:text-amber-300 flex items-center space-x-1"
                    >
                      {copiedEwb ? <Check className="w-3 h-3 text-emerald-400" /> : <Copy className="w-3 h-3" />}
                      <span>{copiedEwb ? 'Copied' : 'Copy'}</span>
                    </button>
                  )}
                </div>
                <input
                  type="text"
                  value={manageEwbNo || selectedManageBill?.eWayBillNo || ''}
                  onChange={(e) => {
                    const val = e.target.value.trim();
                    setManageEwbNo(val);
                    const match = (allBills || []).find((b) => String(b.eWayBillNo).trim() === val);
                    if (match) setSelectedManageBillId(match._id);
                  }}
                  placeholder="e.g. 771694590170"
                  className="w-full px-3 py-2 bg-slate-900 border border-slate-700 rounded-xl text-xs font-mono font-bold text-white tracking-wider focus:outline-none focus:ring-2 focus:ring-amber-500"
                />
              </div>

              {/* Basic Details Card of Selected E-Way Bill */}
              {selectedManageBill && (
                <div className="bg-slate-950/90 border-2 border-slate-800 rounded-2xl p-4 shadow-xl space-y-3 relative overflow-hidden">
                  <div className="absolute top-0 right-0 w-48 h-48 bg-amber-500/5 rounded-full blur-2xl pointer-events-none" />

                  {/* Header: EWB No + Status + Bill No */}
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 pb-2.5 border-b border-slate-800/80">
                    <div className="flex items-center space-x-2">
                      <div className="font-mono text-sm sm:text-base font-black text-amber-300 tracking-wider flex items-center gap-1.5">
                        <span>EWB: {selectedManageBill.eWayBillNo || manageEwbNo || '—'}</span>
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
                      {selectedManageBill.eWayBillStatus === 'CANCELLED' ? (
                        <span className="px-2 py-0.5 rounded-full text-[10px] font-black bg-red-950 text-red-300 border border-red-500/50 flex items-center gap-1">
                          <Ban className="w-3 h-3" />
                          <span>CANCELLED (रद्द)</span>
                        </span>
                      ) : selectedManageBill.autoCancelScheduledAt && !selectedManageBill.autoCancelExecuted ? (
                        <span className="px-2 py-0.5 rounded-full text-[10px] font-black bg-amber-950 text-amber-300 border border-amber-500/50 flex items-center gap-1 animate-pulse">
                          <Clock className="w-3 h-3 text-amber-400" />
                          <span>🤖 CANCEL SCHEDULED</span>
                        </span>
                      ) : selectedManageBill.autoExtendScheduledAt && !selectedManageBill.autoExtendExecuted ? (
                        <span className="px-2 py-0.5 rounded-full text-[10px] font-black bg-emerald-950 text-emerald-300 border border-emerald-500/50 flex items-center gap-1 animate-pulse">
                          <Hourglass className="w-3 h-3 text-emerald-400" />
                          <span>🤖 EXTEND SCHEDULED</span>
                        </span>
                      ) : (
                        <span className="px-2 py-0.5 rounded-full text-[10px] font-black bg-emerald-950 text-emerald-300 border border-emerald-500/50 flex items-center gap-1">
                          <CheckCircle2 className="w-3 h-3 text-emerald-400" />
                          <span>ACTIVE (सक्रिय)</span>
                        </span>
                      )}
                    </div>

                    <div className="text-[11px] text-slate-300 font-mono">
                      Invoice: <span className="font-bold text-white">#{selectedManageBill.billNumber || selectedManageBill.receipt || '—'}</span>
                      {selectedManageBill.receipt && (
                        <span className="text-slate-400 ml-2">Receipt: #{selectedManageBill.receipt}</span>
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
                            {parseAndFormatDateTime(selectedManageBill.eWayBillDate, selectedManageBill.createdAt)}
                          </span>
                        </div>
                        <div>
                          <span className="text-slate-400 block text-[10px]">Valid Upto (समाप्ति समय):</span>
                          <span className="font-semibold text-emerald-300">
                            {parseAndFormatDateTime(selectedManageBill.eWayBillValidUpto, null)}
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
                            {formatCurrency(selectedManageBill.taxableValue || selectedManageBill.totalAmount)}
                          </span>
                        </div>
                        <div>
                          <span className="text-slate-400 block text-[10px]">Tax (IGST/GST):</span>
                          <span className="font-bold text-slate-200">
                            {formatCurrency(selectedManageBill.taxAmount || 0)}
                          </span>
                        </div>
                        <div>
                          <span className="text-slate-400 block text-[10px]">Grand Total:</span>
                          <span className="font-black text-emerald-400">
                            {formatCurrency(selectedManageBill.totalAmount)}
                          </span>
                        </div>
                      </div>
                    </div>

                    {/* 3. Seller (Party Name of Seller & Dispatch Address) */}
                    <div className="p-3 bg-slate-900/80 border border-slate-800/80 rounded-xl space-y-1.5">
                      <div className="flex items-center space-x-1.5 text-cyan-300 font-bold text-[11px]">
                        <Building2 className="w-3.5 h-3.5" />
                        <span>Party Name of Seller (विक्रेता विवरण)</span>
                      </div>
                      <div className="space-y-0.5 text-[11px]">
                        <div className="font-bold text-white text-xs">
                          {selectedManageBill.sellerName || 'Nordex International'}
                        </div>
                        <div className="text-slate-400 font-mono text-[10px]">
                          GSTIN: <span className="text-cyan-300 font-semibold">{selectedManageBill.sellerGstin || selectedManageBill.sellerGst || '07AAGCN9361N1Z5'}</span>
                        </div>
                        <div className="text-slate-300 text-[10px] flex items-start gap-1">
                          <MapPin className="w-3 h-3 text-slate-400 shrink-0 mt-0.5" />
                          <span className="line-clamp-2">
                            {selectedManageBill.sellerDispatchAddress || selectedManageBill.dispatchAddress || selectedManageBill.sellerAddress || 'Delhi, 110006'}
                          </span>
                        </div>
                      </div>
                    </div>

                    {/* 4. Purchaser (Party Name of Purchaser & Delivery Address) */}
                    <div className="p-3 bg-slate-900/80 border border-slate-800/80 rounded-xl space-y-1.5">
                      <div className="flex items-center space-x-1.5 text-teal-300 font-bold text-[11px]">
                        <UserCheck className="w-3.5 h-3.5" />
                        <span>Party Name of Purchaser (क्रेता विवरण)</span>
                      </div>
                      <div className="space-y-0.5 text-[11px]">
                        <div className="font-bold text-white text-xs">
                          {selectedManageBill.purchaserName || selectedManageBill.customerName || selectedManageBill.party || 'Purchaser'}
                        </div>
                        <div className="text-slate-400 font-mono text-[10px]">
                          GSTIN: <span className="text-teal-300 font-semibold">{selectedManageBill.purchaserGstin || selectedManageBill.customerGst || 'URP (Unregistered)'}</span>
                        </div>
                        <div className="text-slate-300 text-[10px] flex items-start gap-1">
                          <MapPin className="w-3 h-3 text-slate-400 shrink-0 mt-0.5" />
                          <span className="line-clamp-2">
                            {selectedManageBill.purchaserAddress || selectedManageBill.deliveryAddress || selectedManageBill.destination || 'Destination Address'}
                          </span>
                        </div>
                      </div>
                    </div>
                  </div>

                  {/* Vehicle & Distance Strip */}
                  <div className="p-2.5 bg-slate-900 border border-slate-800 rounded-xl flex flex-wrap items-center justify-between gap-2 text-[11px]">
                    <div className="flex items-center space-x-2">
                      <Truck className="w-4 h-4 text-cyan-400" />
                      <span className="text-slate-400">Assigned Vehicle:</span>
                      <strong className="text-white font-mono uppercase">{selectedManageBill.vehicleNumber || 'Not Assigned'}</strong>
                    </div>
                    <div className="flex items-center space-x-2">
                      <Navigation className="w-4 h-4 text-amber-400" />
                      <span className="text-slate-400">Transit Distance:</span>
                      <strong className="text-amber-300 font-mono">{selectedManageBill.distance || transDistance || 100} KM</strong>
                    </div>
                    {selectedManageBill.commodity && (
                      <div className="text-slate-400">
                        Goods: <span className="text-slate-200 font-bold">{selectedManageBill.commodity}</span>
                      </div>
                    )}
                  </div>
                </div>
              )}

              {/* Sub-tabs for Manage */}
              <div className="flex items-center space-x-2 border-b border-slate-800 pb-2 overflow-x-auto scrollbar-thin">
                <button
                  type="button"
                  onClick={() => setManageSubTab('auto_schedule')}
                  className={`px-3 py-1.5 rounded-xl text-xs font-bold transition flex items-center space-x-1.5 shrink-0 ${
                    manageSubTab === 'auto_schedule' ? 'bg-gradient-to-r from-amber-500 to-yellow-500 text-slate-950 font-black' : 'bg-slate-800 text-slate-300 hover:text-white'
                  }`}
                >
                  <Timer className="w-3.5 h-3.5" />
                  <span>🤖 AI Agent Auto-Schedule</span>
                </button>
                <button
                  type="button"
                  onClick={() => setManageSubTab('vehicle')}
                  className={`px-3 py-1.5 rounded-xl text-xs font-bold transition flex items-center space-x-1.5 shrink-0 ${
                    manageSubTab === 'vehicle' ? 'bg-cyan-500 text-slate-950 font-black' : 'bg-slate-800 text-slate-400'
                  }`}
                >
                  <Truck className="w-3.5 h-3.5" />
                  <span>Update Vehicle (Part-B)</span>
                </button>
                <button
                  type="button"
                  onClick={() => setManageSubTab('extend')}
                  className={`px-3 py-1.5 rounded-xl text-xs font-bold transition flex items-center space-x-1.5 shrink-0 ${
                    manageSubTab === 'extend' ? 'bg-emerald-500 text-slate-950 font-black' : 'bg-slate-800 text-slate-400'
                  }`}
                >
                  <Hourglass className="w-3.5 h-3.5" />
                  <span>Direct Extend</span>
                </button>
                <button
                  type="button"
                  onClick={() => setManageSubTab('cancel')}
                  className={`px-3 py-1.5 rounded-xl text-xs font-bold transition flex items-center space-x-1.5 shrink-0 ${
                    manageSubTab === 'cancel' ? 'bg-red-500 text-white font-bold' : 'bg-slate-800 text-slate-400'
                  }`}
                >
                  <Ban className="w-3.5 h-3.5" />
                  <span>Direct Cancel</span>
                </button>
                <button
                  type="button"
                  onClick={() => setManageSubTab('transporter')}
                  className={`px-3 py-1.5 rounded-xl text-xs font-bold transition flex items-center space-x-1.5 shrink-0 ${
                    manageSubTab === 'transporter' ? 'bg-indigo-500 text-white font-bold' : 'bg-slate-800 text-slate-400'
                  }`}
                >
                  <Building className="w-3.5 h-3.5" />
                  <span>Update Transporter</span>
                </button>
              </div>

              {/* 1. Update Vehicle Sub-Tab */}
              {manageSubTab === 'vehicle' && (
                <form onSubmit={handleExecuteVehicleUpdate} className="space-y-3">
                  <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-3">
                    <div>
                      <label className="text-[11px] font-bold text-slate-300 block mb-1">New Vehicle Number *</label>
                      <input
                        type="text"
                        value={newVehicleNo}
                        onChange={(e) => setNewVehicleNo(sanitizeVehicleNumber(e.target.value))}
                        placeholder="e.g. HR55AB1234"
                        className="w-full px-3 py-2 bg-slate-900 border border-slate-700 rounded-xl text-xs font-mono font-bold uppercase text-white"
                        required
                      />
                    </div>
                    <div>
                      <label className="text-[11px] font-bold text-slate-300 block mb-1">Transport Mode *</label>
                      <select
                        value={vehTransMode}
                        onChange={(e) => setVehTransMode(e.target.value)}
                        className="w-full px-3 py-2 bg-slate-900 border border-slate-700 rounded-xl text-xs text-white font-bold"
                      >
                        <option value="1">1: Road (सड़क परिवहन)</option>
                        <option value="2">2: Rail (रेल परिवहन)</option>
                        <option value="3">3: Air (हवाई परिवहन)</option>
                        <option value="4">4: Ship (जल परिवहन)</option>
                      </select>
                    </div>
                    <div>
                      <label className="text-[11px] font-bold text-slate-300 block mb-1">Reason for Change *</label>
                      <select
                        value={vehReasonCode}
                        onChange={(e) => setVehReasonCode(e.target.value)}
                        className="w-full px-3 py-2 bg-slate-900 border border-slate-700 rounded-xl text-xs text-white font-bold"
                      >
                        <option value="1">1: Vehicle Breakdown</option>
                        <option value="2">2: Transhipment (Hub / Multi-vehicle transfer)</option>
                        <option value="3">3: Others</option>
                        <option value="4">4: First Time Vehicle Entry</option>
                      </select>
                    </div>
                    <div>
                      <label className="text-[11px] font-bold text-slate-300 block mb-1">Current Transit Place</label>
                      <input
                        type="text"
                        value={vehFromPlace}
                        onChange={(e) => setVehFromPlace(e.target.value)}
                        placeholder="e.g. Jaipur"
                        className="w-full px-3 py-2 bg-slate-900 border border-slate-700 rounded-xl text-xs text-white"
                      />
                    </div>
                    <div>
                      <label className="text-[11px] font-bold text-slate-300 block mb-1">Current State Code</label>
                      <input
                        type="number"
                        value={vehFromState}
                        onChange={(e) => setVehFromState(Number(e.target.value) || 7)}
                        placeholder="e.g. 7 for Delhi, 8 for Rajasthan"
                        className="w-full px-3 py-2 bg-slate-900 border border-slate-700 rounded-xl text-xs text-white"
                      />
                    </div>
                  </div>

                  <button
                    type="submit"
                    disabled={isExecutingManage}
                    className="px-6 py-2.5 rounded-xl bg-cyan-500 hover:bg-cyan-400 text-slate-950 text-xs font-black transition flex items-center space-x-1.5 shadow"
                  >
                    <Truck className="w-4 h-4" />
                    <span>{isExecutingManage ? 'Updating Vehicle...' : 'Update Vehicle (Part-B)'}</span>
                  </button>
                </form>
              )}

              {/* 2. Extend Validity Sub-Tab */}
              {manageSubTab === 'extend' && (
                <form onSubmit={handleExecuteExtendValidity} className="space-y-3">
                  <div className="p-3 bg-emerald-950/40 border border-emerald-500/30 rounded-xl text-emerald-200 text-xs">
                    ℹ Government NIC rules allow extending E-Way Bill validity within <strong>8 hours before or after</strong> official expiration date.
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-3">
                    <div>
                      <div className="flex items-center justify-between mb-1">
                        <label className="text-[11px] font-bold text-slate-300 block">Remaining Distance (KM) *</label>
                        <div className="flex items-center gap-1">
                          <button
                            type="button"
                            onClick={() => applyDistancePreset(70)}
                            className="px-2 py-0.5 bg-emerald-950 border border-emerald-500/40 text-emerald-300 rounded text-[10px] font-bold hover:bg-emerald-900"
                          >
                            70% ({calc70Km} KM)
                          </button>
                          <button
                            type="button"
                            onClick={() => applyDistancePreset(40)}
                            className="px-2 py-0.5 bg-cyan-950 border border-cyan-500/40 text-cyan-300 rounded text-[10px] font-bold hover:bg-cyan-900"
                          >
                            40% ({calc40Km} KM)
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
                            setExtendRemainingDistance(Math.max(10, calc70Km));
                          }
                        }}
                        placeholder="e.g. 150"
                        className="w-full px-3 py-2 bg-slate-900 border border-slate-700 rounded-xl text-xs text-white font-mono font-bold"
                        required
                      />
                      <span className="text-[10px] text-slate-400 mt-0.5 block">
                        Transit: {currentTransitDistance} KM · Default 70% (Never 0 KM)
                      </span>
                    </div>
                    <div>
                      <label className="text-[11px] font-bold text-slate-300 block mb-1">Current Location Place *</label>
                      <input
                        type="text"
                        value={extendFromPlace}
                        onChange={(e) => setExtendFromPlace(e.target.value)}
                        placeholder="e.g. Jaipur"
                        className="w-full px-3 py-2 bg-slate-900 border border-slate-700 rounded-xl text-xs text-white font-bold"
                        required
                      />
                    </div>
                    <div>
                      <label className="text-[11px] font-bold text-slate-300 block mb-1">Current Pincode *</label>
                      <input
                        type="text"
                        maxLength={6}
                        value={extendFromPincode}
                        onChange={(e) => setExtendFromPincode(e.target.value.replace(/\D/g, ''))}
                        placeholder="e.g. 302001"
                        className="w-full px-3 py-2 bg-slate-900 border border-slate-700 rounded-xl text-xs text-white font-mono font-bold"
                        required
                      />
                    </div>
                    <div>
                      <label className="text-[11px] font-bold text-slate-300 block mb-1">Extension Reason *</label>
                      <select
                        value={extendReasonCode}
                        onChange={(e) => setExtendReasonCode(Number(e.target.value) || 4)}
                        className="w-full px-3 py-2 bg-slate-900 border border-slate-700 rounded-xl text-xs text-white font-bold"
                      >
                        <option value="4">4: Transshipment (हब / गाड़ी ट्रांसफर)</option>
                        <option value="1">1: Natural Calamity (प्राकृतिक आपदा)</option>
                        <option value="2">2: Law &amp; Order (कानून एवं व्यवस्था)</option>
                        <option value="5">5: Accident (दुर्घटना)</option>
                        <option value="99">99: Others (अन्य कारण)</option>
                      </select>
                    </div>
                    <div>
                      <label className="text-[11px] font-bold text-slate-300 block mb-1">Vehicle Number</label>
                      <input
                        type="text"
                        value={extendVehicleNo || newVehicleNo}
                        onChange={(e) => setExtendVehicleNo(sanitizeVehicleNumber(e.target.value))}
                        placeholder="e.g. DL01AB1234"
                        className="w-full px-3 py-2 bg-slate-900 border border-slate-700 rounded-xl text-xs font-mono font-bold uppercase text-white"
                      />
                    </div>
                    <div>
                      <label className="text-[11px] font-bold text-slate-300 block mb-1">Extension Remarks *</label>
                      <input
                        type="text"
                        value={extendRemarks}
                        onChange={(e) => setExtendRemarks(e.target.value)}
                        placeholder="e.g. Delayed due to road repair"
                        className="w-full px-3 py-2 bg-slate-900 border border-slate-700 rounded-xl text-xs text-white"
                        required
                      />
                    </div>
                  </div>

                  <button
                    type="submit"
                    disabled={isExecutingManage}
                    className="px-6 py-2.5 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 text-xs font-black transition flex items-center space-x-1.5 shadow-lg shadow-emerald-500/20"
                  >
                    <Hourglass className="w-4 h-4" />
                    <span>{isExecutingManage ? 'Extending Validity...' : 'Extend E-Way Bill Validity'}</span>
                  </button>
                </form>
              )}

              {/* 3. Auto-Schedule Timer Sub-Tab (AI Agent Auto-Cancel & Auto-Extend) */}
              {manageSubTab === 'auto_schedule' && (
                <div className="space-y-4">
                  {/* Sub-selector: Auto-Cancel vs Auto-Extend */}
                  <div className="grid grid-cols-2 gap-2 p-1 bg-slate-950 border border-slate-800 rounded-2xl">
                    <button
                      type="button"
                      onClick={() => setAutoScheduleSubTab('cancel')}
                      className={`py-2 px-3 rounded-xl text-xs font-black transition flex items-center justify-center space-x-2 ${
                        autoScheduleSubTab === 'cancel'
                          ? 'bg-gradient-to-r from-red-600 via-rose-600 to-amber-600 text-white shadow-lg'
                          : 'text-slate-400 hover:text-white'
                      }`}
                    >
                      <Ban className="w-3.5 h-3.5" />
                      <span>1. 🤖 Schedule Auto-Cancel</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setAutoScheduleSubTab('extend')}
                      className={`py-2 px-3 rounded-xl text-xs font-black transition flex items-center justify-center space-x-2 ${
                        autoScheduleSubTab === 'extend'
                          ? 'bg-gradient-to-r from-emerald-600 via-teal-500 to-cyan-500 text-slate-950 font-black shadow-lg'
                          : 'text-slate-400 hover:text-white'
                      }`}
                    >
                      <Hourglass className="w-3.5 h-3.5" />
                      <span>2. 🤖 Schedule Auto-Extend</span>
                    </button>
                  </div>

                  {scheduleSuccessMsg && (
                    <div className="p-3 bg-emerald-950/60 border border-emerald-500/40 rounded-xl text-emerald-300 text-xs flex items-center space-x-2">
                      <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
                      <span>{scheduleSuccessMsg}</span>
                    </div>
                  )}

                  {/* ========================================================= */}
                  {/* SUB-PANEL A: AUTO-CANCEL SCHEDULE                         */}
                  {/* ========================================================= */}
                  {autoScheduleSubTab === 'cancel' && (
                    <form onSubmit={handleScheduleAutoCancel} className="space-y-3">
                      {/* Active Timer Banner if scheduled */}
                      {scheduledCancelAt && (
                        <div className="p-3.5 bg-amber-950/70 border border-amber-500/50 rounded-2xl flex flex-col sm:flex-row sm:items-center justify-between gap-3 shadow-lg">
                          <div className="flex items-center space-x-2.5">
                            <Timer className="w-5 h-5 text-amber-400 animate-pulse shrink-0" />
                            <div>
                              <span className="text-xs font-black text-white block">🤖 Active Auto-Cancel Timer Scheduled:</span>
                              <span className="text-[11px] text-amber-300">
                                Scheduled for {new Date(scheduledCancelAt).toLocaleString('en-IN')}. AI Agent will auto-cancel this bill via API at this exact time!
                              </span>
                            </div>
                          </div>
                          <button
                            type="button"
                            disabled={isSettingSchedule}
                            onClick={handleCancelScheduledTimer}
                            className="px-3.5 py-1.5 bg-red-600 hover:bg-red-500 text-white rounded-xl text-[11px] font-black transition whitespace-nowrap self-start sm:self-auto shadow"
                          >
                            {isSettingSchedule ? 'Removing...' : 'Remove Timer'}
                          </button>
                        </div>
                      )}

                      <div className="bg-slate-950/80 border border-slate-800 rounded-2xl p-4 space-y-3">
                        <div className="flex items-center justify-between border-b border-slate-800 pb-2">
                          <div className="flex items-center space-x-2">
                            <Clock className="w-4 h-4 text-amber-400" />
                            <h5 className="font-bold text-white text-xs">Set Auto-Cancellation Date &amp; Time (कैंसल समय चुनें)</h5>
                          </div>
                          <span className="text-[10px] text-slate-400 font-mono">Agent checks every 20 seconds</span>
                        </div>

                        {/* Quick Presets */}
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <span className="text-[11px] text-slate-400 font-semibold mr-1">Quick Presets:</span>
                          <button
                            type="button"
                            onClick={() => applyCancelPreset(0.5)}
                            className="px-2.5 py-1 bg-slate-800 hover:bg-slate-700 text-amber-300 rounded-lg text-[10px] font-bold transition border border-slate-700"
                          >
                            +30 Min
                          </button>
                          <button
                            type="button"
                            onClick={() => applyCancelPreset(1)}
                            className="px-2.5 py-1 bg-slate-800 hover:bg-slate-700 text-amber-300 rounded-lg text-[10px] font-bold transition border border-slate-700"
                          >
                            +1 Hour
                          </button>
                          <button
                            type="button"
                            onClick={() => applyCancelPreset(2)}
                            className="px-2.5 py-1 bg-slate-800 hover:bg-slate-700 text-amber-300 rounded-lg text-[10px] font-bold transition border border-slate-700"
                          >
                            +2 Hours
                          </button>
                          <button
                            type="button"
                            onClick={() => applyCancelPreset(4)}
                            className="px-2.5 py-1 bg-slate-800 hover:bg-slate-700 text-amber-300 rounded-lg text-[10px] font-bold transition border border-slate-700"
                          >
                            +4 Hours
                          </button>
                          <button
                            type="button"
                            onClick={() => applyCancelPreset(12)}
                            className="px-2.5 py-1 bg-slate-800 hover:bg-slate-700 text-amber-300 rounded-lg text-[10px] font-bold transition border border-slate-700"
                          >
                            +12 Hours
                          </button>
                          {safeMaxCancelTimestamp > 0 && safeMaxCancelTimestamp > Date.now() ? (
                            <button
                              type="button"
                              onClick={() => {
                                const dt = new Date(safeMaxCancelTimestamp);
                                const tzOffset = dt.getTimezoneOffset() * 60000;
                                setAutoCancelDateTime(new Date(dt.getTime() - tzOffset).toISOString().slice(0, 16));
                              }}
                              className="px-2.5 py-1 bg-gradient-to-r from-red-600 via-rose-600 to-amber-600 hover:from-red-500 hover:to-amber-500 text-white rounded-lg text-[10px] font-black transition shadow flex items-center space-x-1"
                              title="Set safe maximum cancellation time (30 minutes before 24h statutory limit)"
                            >
                              <Zap className="w-3 h-3 text-yellow-300 fill-current" />
                              <span>⚡ Set Safe Max Time (23.5 Hours)</span>
                            </button>
                          ) : (
                            <button
                              type="button"
                              onClick={() => applyCancelPreset(23)}
                              className="px-2.5 py-1 bg-slate-800 hover:bg-slate-700 text-emerald-300 rounded-lg text-[10px] font-bold transition border border-emerald-500/30"
                            >
                              +23 Hours (Before 24h Expiry)
                            </button>
                          )}
                        </div>

                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                          <div>
                            <div className="flex items-center justify-between mb-1">
                              <label className="text-[11px] font-bold text-slate-300 block">
                                Exact Cancellation Date &amp; Time *
                              </label>
                              {maxCancelTimestamp > 0 && (
                                <span className="text-[10px] text-amber-400 font-mono">
                                  Max: {new Date(maxCancelTimestamp).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', hour12: true })}
                                </span>
                              )}
                            </div>
                            <input
                              type="datetime-local"
                              value={autoCancelDateTime}
                              onChange={(e) => setAutoCancelDateTime(e.target.value)}
                              className={`w-full px-3 py-2 bg-slate-900 border rounded-xl text-xs font-mono font-bold outline-none transition ${
                                cancelValidation.isInvalid
                                  ? 'border-2 border-red-500 bg-red-950/40 text-red-200 ring-2 ring-red-500/50'
                                  : 'border-slate-700 text-white focus:ring-2 focus:ring-amber-500'
                              }`}
                              required
                            />
                            {/* Statutory Violation Warning Box */}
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
                                      setAutoCancelDateTime(new Date(dt.getTime() - tzOffset).toISOString().slice(0, 16));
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
                          </div>
                          <div>
                            <label className="text-[11px] font-bold text-slate-300 block mb-1">Cancellation Reason *</label>
                            <select
                              value={autoCancelReason}
                              onChange={(e) => setAutoCancelReason(e.target.value)}
                              className="w-full px-3 py-2 bg-slate-900 border border-slate-700 rounded-xl text-xs text-white font-bold"
                            >
                              <option value="1">1: Duplicate E-Way Bill</option>
                              <option value="2">2: Order Cancelled</option>
                              <option value="3">3: Data Entry Error</option>
                              <option value="4">4: Others</option>
                            </select>
                          </div>
                        </div>

                        <div>
                          <label className="text-[11px] font-bold text-slate-300 block mb-1">Notes / Remarks</label>
                          <input
                            type="text"
                            value={autoCancelNote}
                            onChange={(e) => setAutoCancelNote(e.target.value)}
                            placeholder="e.g. Scheduled cancellation before 24h statutory limit"
                            className="w-full px-3 py-2 bg-slate-900 border border-slate-700 rounded-xl text-xs text-white"
                          />
                        </div>
                      </div>

                      <div className="flex flex-col sm:flex-row items-center justify-between gap-2.5 pt-1">
                        <button
                          type="button"
                          disabled={isExecutingManage}
                          onClick={handleExecuteCancelEwb}
                          className="w-full sm:w-auto px-4 py-2.5 rounded-xl bg-red-950/80 hover:bg-red-900 border border-red-500/50 text-red-200 text-xs font-bold transition flex items-center justify-center space-x-1.5 shadow"
                        >
                          <Ban className="w-3.5 h-3.5 text-red-400" />
                          <span>Officially Cancel on Portal Now (अभी रद्द करें)</span>
                        </button>

                        <button
                          type="submit"
                          disabled={isSettingSchedule || cancelValidation.isInvalid}
                          className={`w-full sm:w-auto px-6 py-2.5 rounded-xl text-xs font-black transition flex items-center justify-center space-x-1.5 shadow-lg ${
                            cancelValidation.isInvalid
                              ? 'bg-slate-800 text-slate-500 cursor-not-allowed opacity-60'
                              : 'bg-gradient-to-r from-amber-500 to-yellow-500 hover:from-amber-400 hover:to-yellow-400 text-slate-950 shadow-amber-500/20'
                          }`}
                        >
                          <Timer className="w-4 h-4 text-slate-950" />
                          <span>{isSettingSchedule ? 'Saving Schedule...' : '🤖 Set Auto-Cancel Schedule (AI Agent ऑटो-कैंसल लगाएं)'}</span>
                        </button>
                      </div>
                    </form>
                  )}

                  {/* ========================================================= */}
                  {/* SUB-PANEL B: AUTO-EXTEND VALIDITY SCHEDULE                */}
                  {/* ========================================================= */}
                  {autoScheduleSubTab === 'extend' && (
                    <form onSubmit={handleScheduleAutoExtend} className="space-y-3">
                      {/* Active Extend Timer Banner if scheduled */}
                      {scheduledExtendAt && (
                        <div className="p-3.5 bg-emerald-950/70 border border-emerald-500/50 rounded-2xl flex flex-col sm:flex-row sm:items-center justify-between gap-3 shadow-lg">
                          <div className="flex items-center space-x-2.5">
                            <Hourglass className="w-5 h-5 text-emerald-400 animate-pulse shrink-0" />
                            <div>
                              <span className="text-xs font-black text-white block">🤖 Active Auto-Extend Timer Scheduled:</span>
                              <span className="text-[11px] text-emerald-300">
                                Scheduled for {new Date(scheduledExtendAt).toLocaleString('en-IN')}. AI Agent will auto-extend validity via API at this exact time!
                              </span>
                            </div>
                          </div>
                          <button
                            type="button"
                            disabled={isSettingSchedule}
                            onClick={handleCancelScheduledExtendTimer}
                            className="px-3.5 py-1.5 bg-red-600 hover:bg-red-500 text-white rounded-xl text-[11px] font-black transition whitespace-nowrap self-start sm:self-auto shadow"
                          >
                            {isSettingSchedule ? 'Removing...' : 'Remove Timer'}
                          </button>
                        </div>
                      )}

                      <div className="bg-slate-950/80 border border-slate-800 rounded-2xl p-4 space-y-3">
                        <div className="flex items-center justify-between border-b border-slate-800 pb-2">
                          <div className="flex items-center space-x-2">
                            <Hourglass className="w-4 h-4 text-emerald-400" />
                            <h5 className="font-bold text-white text-xs">Set Auto-Extend Date &amp; Time (वैधता विस्तार समय चुनें)</h5>
                          </div>
                          <span className="text-[10px] text-slate-400 font-mono">Agent checks every 20 seconds</span>
                        </div>

                        {/* Quick Presets for Extend */}
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <span className="text-[11px] text-slate-400 font-semibold mr-1">Quick Presets:</span>
                          {selectedManageBill?.eWayBillValidUpto && (
                            <>
                              <button
                                type="button"
                                onClick={() => applyExtendPresetFromExpiry(selectedManageBill.eWayBillValidUpto, 2)}
                                className="px-2.5 py-1 bg-slate-800 hover:bg-slate-700 text-emerald-300 rounded-lg text-[10px] font-bold transition border border-emerald-500/30"
                              >
                                2h Before Expiry
                              </button>
                              <button
                                type="button"
                                onClick={() => applyExtendPresetFromExpiry(selectedManageBill.eWayBillValidUpto, 4)}
                                className="px-2.5 py-1 bg-slate-800 hover:bg-slate-700 text-emerald-300 rounded-lg text-[10px] font-bold transition border border-emerald-500/30"
                              >
                                4h Before Expiry
                              </button>
                            </>
                          )}
                          <button
                            type="button"
                            onClick={() => applyExtendPreset(12)}
                            className="px-2.5 py-1 bg-slate-800 hover:bg-slate-700 text-teal-300 rounded-lg text-[10px] font-bold transition border border-slate-700"
                          >
                            +12 Hours
                          </button>
                          <button
                            type="button"
                            onClick={() => applyExtendPreset(24)}
                            className="px-2.5 py-1 bg-slate-800 hover:bg-slate-700 text-teal-300 rounded-lg text-[10px] font-bold transition border border-slate-700"
                          >
                            +24 Hours
                          </button>
                        </div>

                        <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-3">
                          <div className="sm:col-span-2 md:col-span-1">
                            <label className="text-[11px] font-bold text-slate-300 block mb-1">
                              Exact Extension Date &amp; Time *
                            </label>
                            <input
                              type="datetime-local"
                              value={autoExtendDateTime}
                              onChange={(e) => setAutoExtendDateTime(e.target.value)}
                              className="w-full px-3 py-2 bg-slate-900 border border-slate-700 rounded-xl text-xs text-white font-mono font-bold focus:ring-2 focus:ring-emerald-500 outline-none"
                              required
                            />
                          </div>

                          <div>
                            <div className="flex items-center justify-between mb-1">
                              <label className="text-[11px] font-bold text-slate-300 block">Remaining Distance (KM) *</label>
                              <div className="flex items-center gap-1">
                                <button
                                  type="button"
                                  onClick={() => applyDistancePreset(70)}
                                  className="px-2 py-0.5 bg-emerald-950 border border-emerald-500/40 text-emerald-300 rounded text-[10px] font-bold hover:bg-emerald-900"
                                >
                                  70% ({calc70Km} KM)
                                </button>
                                <button
                                  type="button"
                                  onClick={() => applyDistancePreset(40)}
                                  className="px-2 py-0.5 bg-cyan-950 border border-cyan-500/40 text-cyan-300 rounded text-[10px] font-bold hover:bg-cyan-900"
                                >
                                  40% ({calc40Km} KM)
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
                                  setExtendRemainingDistance(Math.max(10, calc70Km));
                                }
                              }}
                              className="w-full px-3 py-2 bg-slate-900 border border-slate-700 rounded-xl text-xs text-white font-mono font-bold"
                              required
                            />
                            <span className="text-[10px] text-slate-400 mt-0.5 block">
                              Transit: {currentTransitDistance} KM · Default 70% (Never 0 KM)
                            </span>
                          </div>

                          <div>
                            <label className="text-[11px] font-bold text-slate-300 block mb-1">Extension Reason *</label>
                            <select
                              value={extendReasonCode}
                              onChange={(e) => setExtendReasonCode(Number(e.target.value) || 4)}
                              className="w-full px-3 py-2 bg-slate-900 border border-slate-700 rounded-xl text-xs text-white font-bold"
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
                              className="w-full px-3 py-2 bg-slate-900 border border-slate-700 rounded-xl text-xs text-white"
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
                              className="w-full px-3 py-2 bg-slate-900 border border-slate-700 rounded-xl text-xs text-white font-mono"
                            />
                          </div>

                          <div>
                            <label className="text-[11px] font-bold text-slate-300 block mb-1">Vehicle Number</label>
                            <input
                              type="text"
                              value={extendVehicleNo || newVehicleNo}
                              onChange={(e) => setExtendVehicleNo(sanitizeVehicleNumber(e.target.value))}
                              placeholder="e.g. DL01AB1234"
                              className="w-full px-3 py-2 bg-slate-900 border border-slate-700 rounded-xl text-xs font-mono font-bold uppercase text-white"
                            />
                          </div>
                        </div>

                        <div>
                          <label className="text-[11px] font-bold text-slate-300 block mb-1">Extension Remarks *</label>
                          <input
                            type="text"
                            value={extendRemarks}
                            onChange={(e) => setExtendRemarks(e.target.value)}
                            placeholder="e.g. Delayed due to transit congestion"
                            className="w-full px-3 py-2 bg-slate-900 border border-slate-700 rounded-xl text-xs text-white"
                            required
                          />
                        </div>
                      </div>

                      <div className="flex flex-col sm:flex-row items-center justify-between gap-2.5 pt-1">
                        <button
                          type="button"
                          disabled={isExecutingManage}
                          onClick={handleExecuteExtendValidity}
                          className="w-full sm:w-auto px-4 py-2.5 rounded-xl bg-emerald-950/80 hover:bg-emerald-900 border border-emerald-500/50 text-emerald-200 text-xs font-bold transition flex items-center justify-center space-x-1.5 shadow"
                        >
                          <Hourglass className="w-3.5 h-3.5 text-emerald-400" />
                          <span>Officially Extend on Portal Now (अभी वैधता बढ़ाएं)</span>
                        </button>

                        <button
                          type="submit"
                          disabled={isSettingSchedule}
                          className="w-full sm:w-auto px-6 py-2.5 rounded-xl bg-gradient-to-r from-emerald-500 via-teal-400 to-green-500 hover:from-emerald-400 hover:to-teal-300 text-slate-950 text-xs font-black transition flex items-center justify-center space-x-1.5 shadow-lg shadow-emerald-500/20"
                        >
                          <Hourglass className="w-4 h-4 text-slate-950" />
                          <span>{isSettingSchedule ? 'Saving Schedule...' : '🤖 Set Auto-Extend Schedule (AI Agent वैधता विस्तार लगाएं)'}</span>
                        </button>
                      </div>
                    </form>
                  )}
                </div>
              )}

              {/* 4. Update Transporter Sub-Tab */}
              {manageSubTab === 'transporter' && (
                <form onSubmit={handleExecuteTransporterUpdate} className="space-y-3">
                  <div>
                    <label className="text-[11px] font-bold text-slate-300 block mb-1">New Transporter ID / GSTIN *</label>
                    <input
                      type="text"
                      value={newTransporterId}
                      onChange={(e) => setNewTransporterId(e.target.value.toUpperCase())}
                      placeholder="e.g. 07AAAAA0000A1Z5 or TRANSIN"
                      className="w-full px-3 py-2 bg-slate-900 border border-slate-700 rounded-xl text-xs font-mono font-bold uppercase text-white"
                      required
                    />
                  </div>
                  <button
                    type="submit"
                    disabled={isExecutingManage}
                    className="px-6 py-2.5 rounded-xl bg-indigo-500 hover:bg-indigo-400 text-white text-xs font-black transition flex items-center space-x-1.5"
                  >
                    <Building className="w-4 h-4" />
                    <span>{isExecutingManage ? 'Updating...' : 'Assign / Update Transporter'}</span>
                  </button>
                </form>
              )}

              {/* 5. Cancel E-Way Bill Sub-Tab */}
              {manageSubTab === 'cancel' && (
                <form onSubmit={handleExecuteCancelEwb} className="space-y-3">
                  <div className="p-3 bg-red-950/40 border border-red-500/30 rounded-xl text-red-200 text-xs">
                    ⚠️ Official E-Way Bills can be cancelled only within <strong>24 hours</strong> of generation. Once cancelled, it cannot be reused.
                  </div>

                  <div>
                    <label className="text-[11px] font-bold text-slate-300 block mb-1">Cancellation Reason *</label>
                    <select
                      value={cancelReasonCode}
                      onChange={(e) => setCancelReasonCode(e.target.value)}
                      className="w-full px-3 py-2 bg-slate-900 border border-slate-700 rounded-xl text-xs text-white font-bold"
                    >
                      <option value="1">1: Duplicate E-Way Bill</option>
                      <option value="2">2: Order Cancelled</option>
                      <option value="3">3: Data Entry Error</option>
                      <option value="4">4: Others</option>
                    </select>
                  </div>

                  <div>
                    <label className="text-[11px] font-bold text-slate-300 block mb-1">Cancellation Remarks *</label>
                    <input
                      type="text"
                      value={cancelRemarks}
                      onChange={(e) => setCancelRemarks(e.target.value)}
                      placeholder="e.g. Goods cancelled by buyer"
                      className="w-full px-3 py-2 bg-slate-900 border border-slate-700 rounded-xl text-xs text-white"
                      required
                    />
                  </div>

                  <button
                    type="submit"
                    disabled={isExecutingManage}
                    className="px-6 py-2.5 rounded-xl bg-red-600 hover:bg-red-500 text-white text-xs font-black transition flex items-center space-x-1.5 shadow-lg shadow-red-600/30"
                  >
                    <Ban className="w-4 h-4" />
                    <span>{isExecutingManage ? 'Cancelling on Portal...' : 'Officially Cancel E-Way Bill (अभी रद्द करें)'}</span>
                  </button>
                </form>
              )}

              {manageSuccessMsg && (
                <div className="p-3 bg-emerald-950/80 border border-emerald-500/50 rounded-xl text-emerald-200 text-xs font-bold flex items-center space-x-2">
                  <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
                  <span>{manageSuccessMsg}</span>
                </div>
              )}
            </div>
          )}

          {/* ========================================================================= */}
          {/* UNIVERSAL FEEDBACK: Validation / Generation Result Display               */}
          {/* ========================================================================= */}
          {validationResult && (
            <div
              className={`p-3.5 rounded-2xl border text-xs space-y-2 animate-fadeIn ${
                validationResult.valid
                  ? 'bg-emerald-950/60 border-emerald-500/50 text-emerald-200'
                  : 'bg-red-950/60 border-red-500/50 text-red-200'
              }`}
            >
              <div className="flex items-center space-x-2 font-bold">
                {validationResult.valid ? (
                  <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
                ) : (
                  <AlertTriangle className="w-4 h-4 text-red-400 shrink-0" />
                )}
                <span>{validationResult.message}</span>
              </div>

              {validationResult.errors && validationResult.errors.length > 0 && (
                <ul className="list-disc pl-5 space-y-1 text-[11px] text-red-300">
                  {validationResult.errors.map((err: any, i: number) => (
                    <li key={i}>
                      <strong>{err.field || 'Field'}:</strong> {err.message}
                      {err.fix && <span className="text-amber-300 ml-1">({err.fix})</span>}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}

          {generalError && (
            <div className="p-3 bg-red-950/80 border border-red-500/60 rounded-2xl text-red-200 text-xs flex items-center space-x-2 animate-fadeIn">
              <AlertCircle className="w-4 h-4 text-red-400 shrink-0" />
              <span>{generalError}</span>
            </div>
          )}

          {/* SUCCESS BANNER: Generated E-Way Bill & Official PDF Action */}
          {generatedEwb && generatedEwb.ewaybill_no && (
            <div className="p-4 bg-gradient-to-r from-emerald-950/90 via-slate-900 to-emerald-950/90 border-2 border-emerald-400/80 rounded-2xl text-xs space-y-3 shadow-xl animate-fadeIn">
              <div className="flex items-center justify-between">
                <div className="flex items-center space-x-2">
                  <CheckCircle2 className="w-5 h-5 text-emerald-400" />
                  <span className="font-black text-sm text-white">Official E-Way Bill Ready!</span>
                </div>
                <span className="px-2 py-0.5 rounded-full bg-emerald-500 text-slate-950 font-black text-[10px] uppercase">
                  Verified Active
                </span>
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 bg-slate-950/80 p-3 rounded-xl border border-slate-800">
                <div>
                  <span className="text-slate-400 text-[10px] block">E-Way Bill Number:</span>
                  <span className="font-mono font-black text-emerald-300 text-sm tracking-wider select-all">
                    {generatedEwb.ewaybill_no}
                  </span>
                </div>
                <div>
                  <span className="text-slate-400 text-[10px] block">Generated Date:</span>
                  <span className="text-white font-bold">{generatedEwb.ewaybill_date || 'Today'}</span>
                </div>
                <div>
                  <span className="text-slate-400 text-[10px] block">Valid Until:</span>
                  <span className="text-amber-300 font-bold">{generatedEwb.valid_upto || 'Calculated by NIC'}</span>
                </div>
              </div>

              <div className="flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-2 pt-1 border-t border-slate-800/80">
                <span className="text-[11px] text-slate-300">{generatedEwb.message}</span>

                <div className="flex items-center space-x-2">
                  <button
                    type="button"
                    onClick={() => {
                      if (generatedEwb.ewaybill_no) {
                        setManageEwbNo(generatedEwb.ewaybill_no);
                      }
                      setActiveTab('manage_ewb');
                      setManageSubTab('auto_schedule');
                      setAutoScheduleSubTab('cancel');
                    }}
                    className="px-3 py-2 bg-slate-800 hover:bg-slate-700 text-amber-300 font-bold rounded-xl text-xs transition border border-amber-500/30 flex items-center space-x-1"
                    title="Schedule AI Agent to Auto-Cancel at a specific date and time"
                  >
                    <Clock className="w-3.5 h-3.5 text-amber-400" />
                    <span>🤖 Auto-Cancel</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => {
                      if (generatedEwb.ewaybill_no) {
                        setManageEwbNo(generatedEwb.ewaybill_no);
                      }
                      setActiveTab('manage_ewb');
                      setManageSubTab('auto_schedule');
                      setAutoScheduleSubTab('extend');
                    }}
                    className="px-3 py-2 bg-slate-800 hover:bg-slate-700 text-emerald-300 font-bold rounded-xl text-xs transition border border-emerald-500/30 flex items-center space-x-1"
                    title="Schedule AI Agent to Auto-Extend validity at a specific date and time"
                  >
                    <Hourglass className="w-3.5 h-3.5 text-emerald-400" />
                    <span>🤖 Auto-Extend</span>
                  </button>

                  <button
                    type="button"
                    disabled={isDownloadingPdf}
                    onClick={handleDownloadOfficialPdf}
                    className="px-4 py-2 bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-black rounded-xl text-xs transition shadow flex items-center space-x-1.5 cursor-pointer"
                  >
                    <FileDown className="w-4 h-4" />
                    <span>{isDownloadingPdf ? 'Fetching PDF...' : '📥 Download Official PDF'}</span>
                  </button>
                </div>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
