'use client';

import React, { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import {
  AlertCircle,
  ArrowLeft,
  Ban,
  CheckCircle2,
  Clock,
  FileCode,
  FileDown,
  FlaskConical,
  Key,
  Loader2,
  Lock,
  LogOut,
  Play,
  RefreshCw,
  ShieldCheck,
  Smartphone,
  Sparkles,
  Truck,
  Upload,
  Zap,
} from 'lucide-react';
import { parseAndNormalizeAnyEwayJson } from '@/lib/ewayBillJson';

interface EwayRights {
  authenticated: boolean;
  granted: boolean;
  canGenerate: boolean;
  canTest: boolean;
  canExtend: boolean;
  canCancel: boolean;
  canManage: boolean;
  role: string;
  username: string;
}

const SAMPLE_TEMPLATES: Record<string, { label: string; json: any }> = {
  outward_inv: {
    label: 'Outward Tax Invoice (INV)',
    json: {
      supplyType: 'O',
      subSupplyType: 1,
      docType: 'INV',
      docNo: 'INV-MOB-001',
      docDate: '08/12/2026',
      transactionType: 1,
      fromGstin: '07AABCU9603R1ZM',
      fromTrdName: 'NORDEX INTERNATIONAL',
      fromAddr1: 'Badli Industrial Area, Delhi',
      fromPlace: 'Delhi',
      fromPincode: 110042,
      fromStateCode: 7,
      toGstin: 'URP',
      toTrdName: 'ABC Traders',
      toAddr1: 'Karol Bagh, New Delhi',
      toPlace: 'New Delhi',
      toPincode: 110005,
      toStateCode: 7,
      totalValue: 65000,
      cgstValue: 5850,
      sgstValue: 5850,
      igstValue: 0,
      totInvValue: 76700,
      transMode: '1',
      transDistance: 35,
      vehicleNo: 'DL01AB1234',
      vehicleType: 'R',
      itemList: [
        {
          productName: 'LED Drivers & Bulbs',
          productDesc: 'Electronic Lighting Goods',
          hsnCode: 8539,
          quantity: 100,
          qtyUnit: 'PCS',
          taxableAmount: 65000,
          cgstRate: 9,
          sgstRate: 9,
          igstRate: 0,
        },
      ],
    },
  },
  inward_boe: {
    label: 'Inward Import BOE',
    json: {
      supplyType: 'I',
      subSupplyType: 2,
      docType: 'BOE',
      docNo: 'BOE-998877',
      docDate: '08/12/2026',
      transactionType: 1,
      fromGstin: 'URP',
      fromTrdName: 'ICD Tughlakabad Customs',
      fromAddr1: 'ICD TKD, New Delhi',
      fromPlace: 'New Delhi',
      fromPincode: 110020,
      fromStateCode: 7,
      toGstin: '07AABCU9603R1ZM',
      toTrdName: 'NORDEX INTERNATIONAL',
      toAddr1: 'Badli Warehouse, Delhi',
      toPlace: 'Delhi',
      toPincode: 110042,
      toStateCode: 7,
      totalValue: 180000,
      igstValue: 32400,
      totInvValue: 212400,
      transMode: '1',
      transDistance: 42,
      vehicleNo: 'HR55AC4321',
      vehicleType: 'R',
      itemList: [
        {
          productName: 'Imported Hardware',
          hsnCode: 7318,
          quantity: 50,
          qtyUnit: 'CTN',
          taxableAmount: 180000,
          igstRate: 18,
        },
      ],
    },
  },
  challan_jobwork: {
    label: 'Delivery Challan / Job Work (CHL)',
    json: {
      supplyType: 'O',
      subSupplyType: 4,
      docType: 'CHL',
      docNo: 'CHL-2026-09',
      docDate: '08/12/2026',
      transactionType: 1,
      fromGstin: '07AABCU9603R1ZM',
      fromTrdName: 'NORDEX INTERNATIONAL',
      fromAddr1: 'Badli, Delhi',
      fromPlace: 'Delhi',
      fromPincode: 110042,
      fromStateCode: 7,
      toGstin: '06AABCU9603R1ZN',
      toTrdName: 'Partner Processing Unit',
      toAddr1: 'Sector 18, Gurugram',
      toPlace: 'Gurugram',
      toPincode: 122015,
      toStateCode: 6,
      totalValue: 90000,
      igstValue: 16200,
      totInvValue: 106200,
      transMode: '1',
      transDistance: 48,
      vehicleNo: 'DL01CK9001',
      vehicleType: 'R',
      itemList: [
        {
          productName: 'Metal Components',
          hsnCode: 7326,
          quantity: 200,
          qtyUnit: 'KGS',
          taxableAmount: 90000,
          igstRate: 18,
        },
      ],
    },
  },
};

export default function MobileEwayPortalPage() {
  const [loadingAuth, setLoadingAuth] = useState(true);
  const [rights, setRights] = useState<EwayRights | null>(null);
  const [credentials, setCredentials] = useState<any[]>([]);
  const [recentBills, setRecentBills] = useState<any[]>([]);
  const [creditsRemaining, setCreditsRemaining] = useState<number | null>(null);

  // Login State (if unauthenticated on mobile)
  const [loginUser, setLoginUser] = useState('');
  const [loginPass, setLoginPass] = useState('');
  const [loginErr, setLoginErr] = useState('');
  const [loggingIn, setLoggingIn] = useState(false);

  // Selected Seller / GSTIN Profile
  const [selectedProfileId, setSelectedProfileId] = useState('');
  const [gstin, setGstin] = useState('');
  const [apiUsername, setApiUsername] = useState('');
  const [apiPassword, setApiPassword] = useState('');
  const [testMode, setTestMode] = useState(true); // Safe default: switch ON/OFF visibly!

  // Active Mobile Tab
  const [tab, setTab] = useState<'make' | 'test' | 'extend' | 'cancel' | 'saved'>('make');

  // Make / JSON Upload State
  const [rawJson, setRawJson] = useState('');
  const [fileName, setFileName] = useState('');
  const [parsedEntries, setParsedEntries] = useState<any[]>([]);
  const [selectedIdx, setSelectedIdx] = useState(0);
  const [formatBadge, setFormatBadge] = useState('');
  const [parseErr, setParseErr] = useState('');
  const [busyGen, setBusyGen] = useState(false);
  const [genStatusMsg, setGenStatusMsg] = useState('');
  const [genErrMsg, setGenErrMsg] = useState('');
  const [lastResult, setLastResult] = useState<any>(null);

  // Extend Validity State
  const [extEwbNo, setExtEwbNo] = useState('');
  const [extPlace, setExtPlace] = useState('Delhi');
  const [extState, setExtState] = useState(7);
  const [extPin, setExtPin] = useState('110042');
  const [extDist, setExtDist] = useState(120);
  const [extReason, setExtReason] = useState(4);
  const [extVehicle, setExtVehicle] = useState('');
  const [extRemark, setExtRemark] = useState('Transit progress / transshipment delay');
  const [extScheduleAt, setExtScheduleAt] = useState('');
  const [busyExt, setBusyExt] = useState(false);
  const [extMsg, setExtMsg] = useState('');

  // Cancel State
  const [canEwbNo, setCanEwbNo] = useState('');
  const [canReason, setCanReason] = useState(2);
  const [canRemark, setCanRemark] = useState('Order cancelled / entry revision');
  const [canScheduleAt, setCanScheduleAt] = useState('');
  const [busyCan, setBusyCan] = useState(false);
  const [canMsg, setCanMsg] = useState('');

  // Saved Tab Vehicle Update
  const [vehEwbNo, setVehEwbNo] = useState('');
  const [vehNewNo, setVehNewNo] = useState('');
  const [vehMsg, setVehMsg] = useState('');

  // ML Auto-Fill State (Container + Marka + Qty + Vehicle Type -> All Details + Taxable Value)
  const [mlContainers, setMlContainers] = useState<string[]>([]);
  const [mlMarkas, setMlMarkas] = useState<string[]>([]);
  const [mlVehicleProfiles, setMlVehicleProfiles] = useState<Array<{ vehicleTypeKey: string; label: string }>>([]);
  const [mlContainer, setMlContainer] = useState('');
  const [mlMarka, setMlMarka] = useState('');
  const [mlQty, setMlQty] = useState('10');
  const [mlVehicleType, setMlVehicleType] = useState('TATA_ACE');
  const [mlVehicleNo, setMlVehicleNo] = useState('');
  const [mlItemType, setMlItemType] = useState('');
  const [mlBusy, setMlBusy] = useState(false);
  const [mlBanner, setMlBanner] = useState('');
  const [mlErr, setMlErr] = useState('');

  // Quick Direct Mobile Form State (Make E-Way Bill directly without needing a JSON file)
  const [showQuickForm, setShowQuickForm] = useState(false);
  const [qSupplyType, setQSupplyType] = useState<'O' | 'I'>('O');
  const [qDocType, setQDocType] = useState<'INV' | 'BOE' | 'CHL' | 'BIL'>('INV');
  const [qDocNo, setQDocNo] = useState(() => `MOB-${Date.now().toString().slice(-5)}`);
  const [qBuyerName, setQBuyerName] = useState('');
  const [qBuyerGstin, setQBuyerGstin] = useState('URP');
  const [qToAddr, setQToAddr] = useState('');
  const [qToPin, setQToPin] = useState('110006');
  const [qItemName, setQItemName] = useState('Commercial Cargo Goods');
  const [qHsn, setQHsn] = useState('85399090');
  const [qQty, setQQty] = useState('10');
  const [qUnit, setQUnit] = useState('CTN');
  const [qTaxable, setQTaxable] = useState('65000');
  const [qIgst, setQIgst] = useState('18');
  const [qVehNo, setQVehNo] = useState('');
  const [qDistKm, setQDistKm] = useState('35');

  const loadPortalData = useCallback(async () => {
    try {
      const res = await fetch('/api/billing/ewaybill', { cache: 'no-store' });
      if (res.status === 401) {
        setRights(null);
        setLoadingAuth(false);
        return;
      }
      const data = await res.json();
      if (res.ok && data.success) {
        setRights(data.permissions || null);
        const creds = Array.isArray(data.credentials) ? data.credentials : [];
        setCredentials(creds);
        setRecentBills(Array.isArray(data.recentBills) ? data.recentBills : []);
        if (data.stats?.credits_remaining !== undefined) {
          setCreditsRemaining(data.stats.credits_remaining);
        }
        if (creds.length > 0 && !selectedProfileId) {
          const def = creds.find((c: any) => c.isDefault && c.hasEwayCredentials) || creds[0];
          setSelectedProfileId(def.id || '');
          setGstin(def.gstin || '');
          setApiUsername(def.gstin_username || '');
        }
      }
    } catch {
      // ignore transient network error
    } finally {
      setLoadingAuth(false);
    }
  }, [selectedProfileId]);

  useEffect(() => {
    loadPortalData();
  }, [loadPortalData]);

  // Load Container / Marka options & ML Vehicle Type Profiles once authenticated
  useEffect(() => {
    if (!rights?.authenticated || !rights?.granted) return;
    (async () => {
      try {
        const [optRes, vehRes] = await Promise.all([
          fetch('/api/billing/lookup?options=true', { cache: 'no-store' }),
          fetch('/api/billing/ml-autofill', { cache: 'no-store' }),
        ]);
        if (optRes.ok) {
          const optData = await optRes.json();
          if (Array.isArray(optData.containers)) setMlContainers(optData.containers);
          if (Array.isArray(optData.markas)) setMlMarkas(optData.markas);
        }
        if (vehRes.ok) {
          const vehData = await vehRes.json();
          if (Array.isArray(vehData.vehicleTypes)) setMlVehicleProfiles(vehData.vehicleTypes);
        }
      } catch {
        // non-fatal
      }
    })();
  }, [rights?.authenticated, rights?.granted]);

  const handleMlContainerChange = async (cont: string) => {
    setMlContainer(cont);
    if (!cont.trim()) return;
    try {
      const res = await fetch(`/api/billing/lookup?container=${encodeURIComponent(cont.trim())}`, {
        cache: 'no-store',
      });
      if (res.ok) {
        const data = await res.json();
        if (Array.isArray(data.markas) && data.markas.length > 0) {
          setMlMarkas(data.markas);
          setMlMarka(data.markas[0]);
        }
        if (Array.isArray(data.shipments) && data.shipments[0]?.quantityCtn) {
          setMlQty(String(data.shipments[0].quantityCtn));
        }
      }
    } catch {
      // non-fatal
    }
  };

  const handleRunMlAutofill = async () => {
    setMlErr('');
    setMlBanner('');
    setMlBusy(true);
    try {
      const res = await fetch('/api/billing/ml-autofill', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          container: mlContainer.trim(),
          marka: mlMarka.trim(),
          quantity: Number(mlQty) || undefined,
          vehicleType: mlVehicleType,
          vehicleNumber: mlVehicleNo.trim() || undefined,
          itemType: mlItemType.trim() || undefined,
          sellerId: selectedProfileId || undefined,
        }),
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        throw new Error(data.error || 'ML Auto-Fill failed');
      }
      if (data.ewayJsonBulk) {
        parseJsonText(JSON.stringify(data.ewayJsonBulk, null, 2));
      }
      const draft = data.billDraft || {};
      const meta = data.mlMeta || {};
      setMlBanner(
        `🤖 ML Auto-Filled (${meta.confidencePct || 85}% conf.) · Taxable Value: ₹${Number(
          draft.taxableValue || 0
        ).toLocaleString('en-IN')} · HSN: ${draft.hsnCode || '-'} · ${meta.learnedPatternSummary || ''}`
      );
    } catch (err: any) {
      setMlErr(err?.message || 'ML Auto-Fill failed');
    } finally {
      setMlBusy(false);
    }
  };

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoginErr('');
    setLoggingIn(true);
    try {
      const res = await fetch('/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: loginUser.trim(), password: loginPass }),
      });
      const data = await res.json();
      if (!res.ok) {
        setLoginErr(data?.error || 'Invalid credentials');
        return;
      }
      setLoginPass('');
      await loadPortalData();
    } catch {
      setLoginErr('Login request failed');
    } finally {
      setLoggingIn(false);
    }
  };

  const handleSelectProfile = (id: string) => {
    setSelectedProfileId(id);
    const found = credentials.find((c) => c.id === id);
    if (found) {
      setGstin(found.gstin || '');
      setApiUsername(found.gstin_username || '');
      setExtPlace(found.fromPlace || 'Delhi');
      setExtPin(found.fromPincode || '110042');
      setExtState(Number(found.fromStateCode) || 7);
    }
  };

  const parseJsonText = (txt: string) => {
    setRawJson(txt);
    if (!txt.trim()) {
      setParsedEntries([]);
      setParseErr('');
      setFormatBadge('');
      return;
    }
    const parsed = parseAndNormalizeAnyEwayJson(txt);
    if (parsed.error) {
      setParseErr(parsed.error);
      setParsedEntries([]);
      setFormatBadge('');
      return;
    }
    setParsedEntries(parsed.entries);
    setSelectedIdx(0);
    setFormatBadge(parsed.detectedFormat);
    setParseErr('');
  };

  const handleFileUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const f = e.target.files?.[0];
    if (!f) return;
    setFileName(f.name);
    const reader = new FileReader();
    reader.onload = (ev) => {
      parseJsonText(String(ev.target?.result || ''));
    };
    reader.readAsText(f);
  };

  const downloadBase64Pdf = (b64: string, ewbNo: string) => {
    const bin = atob(b64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    const blob = new Blob([bytes], { type: 'application/pdf' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `EWayBill_${ewbNo}.pdf`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  const handleDownloadPdf = async (ewbNo: string, billId?: string) => {
    if (!ewbNo) return;
    try {
      const res = await fetch('/api/billing/ewaybill/pdf', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ewaybill_no: ewbNo,
          billId,
          sellerId: selectedProfileId || undefined,
          gstin,
          gstin_username: apiUsername,
          password: apiPassword,
          test_mode: testMode,
        }),
      });
      const data = await res.json();
      if (res.ok && data.pdf_base64) {
        downloadBase64Pdf(data.pdf_base64, ewbNo);
      } else {
        alert(data.error || 'PDF download unavailable');
      }
    } catch (e: any) {
      alert(e?.message || 'PDF download failed');
    }
  };

  const handleGenerateEntries = async (generateAll: boolean) => {
    if (parsedEntries.length === 0) {
      setGenErrMsg('Upload or paste valid E-Way JSON first.');
      return;
    }
    setBusyGen(true);
    setGenErrMsg('');
    setGenStatusMsg('');
    setLastResult(null);

    const targets = generateAll ? parsedEntries : [parsedEntries[selectedIdx]];
    const created: any[] = [];
    const errors: string[] = [];

    for (let i = 0; i < targets.length; i++) {
      const entry = {
        ...targets[i],
        userGstin: gstin.trim().toUpperCase() || targets[i]?.userGstin || targets[i]?.fromGstin,
      };
      try {
        const res = await fetch('/api/billing/ewaybill', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            action: 'generate',
            sellerId: selectedProfileId || undefined,
            credentialId: selectedProfileId || undefined,
            gstin: gstin.trim().toUpperCase(),
            gstin_username: apiUsername.trim(),
            password: apiPassword.trim(),
            payload: entry,
            test_mode: testMode,
            vehicleNumber: entry.vehicleNo,
          }),
        });
        const data = await res.json();
        if (!res.ok || !data.success) {
          errors.push(`Doc ${entry.docNo || i + 1}: ${data.error || 'Failed'}`);
        } else {
          created.push(data);
          if (data.credits_remaining !== undefined) setCreditsRemaining(data.credits_remaining);
        }
      } catch (err: any) {
        errors.push(`Doc ${entry.docNo || i + 1}: ${err?.message || 'Network error'}`);
      }
    }

    if (created.length > 0) {
      const last = created[created.length - 1];
      setLastResult(last);
      setGenStatusMsg(
        `✅ ${created.length}/${targets.length} E-Way Bill(s) generated & saved! Latest: ${last.ewaybill_no}${testMode ? ' (TEST MODE)' : ''}`
      );
      await loadPortalData();
    }
    if (errors.length > 0) {
      setGenErrMsg(errors.join(' | '));
    }
    setBusyGen(false);
  };

  const handleFreeAction = async (action: 'validate' | 'test_credentials') => {
    setGenErrMsg('');
    setGenStatusMsg('');
    try {
      const res = await fetch('/api/billing/ewaybill', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action,
          sellerId: selectedProfileId || undefined,
          credentialId: selectedProfileId || undefined,
          gstin,
          gstin_username: apiUsername,
          password: apiPassword,
          payload: parsedEntries[selectedIdx],
        }),
      });
      const data = await res.json();
      if (action === 'validate') {
        if (data.valid) {
          setGenStatusMsg('✅ Free Pre-Validation Passed (0 credits used) — NIC JSON Ready!');
        } else {
          const msg = Array.isArray(data.errors) && data.errors[0]?.message
            ? data.errors.map((x: any) => `${x.field || ''}: ${x.message}`).join(' | ')
            : data.error || 'Validation failed';
          setGenErrMsg(msg);
        }
      } else {
        if (res.ok && data.success) {
          setGenStatusMsg(`✅ Credentials Valid (0 credits used): ${data.message || 'Connected to NIC'}`);
        } else {
          setGenErrMsg(data.error || 'Credential check failed');
        }
      }
    } catch (e: any) {
      setGenErrMsg(e?.message || 'Action failed');
    }
  };

  const handleExtend = async (scheduled: boolean) => {
    if (!extEwbNo.trim()) {
      setExtMsg('Enter 12-digit E-Way Bill Number');
      return;
    }
    setBusyExt(true);
    setExtMsg('');
    try {
      const url = scheduled ? '/api/billing/ewaybill/automation' : '/api/billing/ewaybill';
      const body = scheduled
        ? {
            action: 'schedule_extend',
            ewaybill_no: extEwbNo.trim(),
            extendAt: extScheduleAt,
            remainingDistance: extDist,
            reasonCode: extReason,
            remarks: extRemark,
            vehicleNo: extVehicle,
          }
        : {
            action: 'extend_validity',
            sellerId: selectedProfileId || undefined,
            credentialId: selectedProfileId || undefined,
            gstin,
            gstin_username: apiUsername,
            password: apiPassword,
            ewaybill_no: extEwbNo.trim(),
            from_place: extPlace,
            from_state: extState,
            from_pincode: extPin,
            remaining_distance: extDist,
            extension_reason_code: extReason,
            extension_remark: extRemark,
            vehicle_no: extVehicle,
            test_mode: testMode,
          };
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      const data = await res.json();
      if (!res.ok || !data.success) throw new Error(data.error || 'Extend failed');
      setExtMsg(`✅ ${data.message || `Extended until ${data.valid_upto || 'new validity'}`}`);
      await loadPortalData();
    } catch (e: any) {
      setExtMsg(`❌ ${e?.message || 'Extend error'}`);
    } finally {
      setBusyExt(false);
    }
  };

  const handleCancel = async (scheduled: boolean) => {
    if (!canEwbNo.trim()) {
      setCanMsg('Enter 12-digit E-Way Bill Number');
      return;
    }
    setBusyCan(true);
    setCanMsg('');
    try {
      const url = scheduled ? '/api/billing/ewaybill/automation' : '/api/billing/ewaybill';
      const body = scheduled
        ? {
            action: 'schedule_cancel',
            ewaybill_no: canEwbNo.trim(),
            cancelAt: canScheduleAt,
            reasonCode: String(canReason),
            remarks: canRemark,
          }
        : {
            action: 'cancel',
            sellerId: selectedProfileId || undefined,
            credentialId: selectedProfileId || undefined,
            gstin,
            gstin_username: apiUsername,
            password: apiPassword,
            ewaybill_no: canEwbNo.trim(),
            cancel_reason_code: canReason,
            cancel_remarks: canRemark,
            test_mode: testMode,
          };
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      const data = await res.json();
      if (!res.ok || !data.success) throw new Error(data.error || 'Cancel failed');
      setCanMsg(`✅ ${data.message || 'E-Way Bill cancelled'}`);
      await loadPortalData();
    } catch (e: any) {
      setCanMsg(`❌ ${e?.message || 'Cancel error'}`);
    } finally {
      setBusyCan(false);
    }
  };

  const handleUpdateVehicle = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!vehEwbNo.trim() || !vehNewNo.trim()) return;
    setVehMsg('');
    try {
      const res = await fetch('/api/billing/ewaybill', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'update_vehicle',
          sellerId: selectedProfileId || undefined,
          credentialId: selectedProfileId || undefined,
          gstin,
          gstin_username: apiUsername,
          password: apiPassword,
          ewaybill_no: vehEwbNo.trim(),
          vehicle_no: vehNewNo.trim(),
          from_place: extPlace,
          from_state: extState,
          test_mode: testMode,
        }),
      });
      const data = await res.json();
      if (!res.ok || !data.success) throw new Error(data.error || 'Update failed');
      setVehMsg(`✅ ${data.message}`);
      await loadPortalData();
    } catch (err: any) {
      setVehMsg(`❌ ${err?.message || 'Vehicle update failed'}`);
    }
  };

  if (loadingAuth) {
    return (
      <div className="min-h-screen bg-slate-950 text-white flex flex-col items-center justify-center p-6">
        <Loader2 className="w-9 h-9 text-amber-400 animate-spin mb-3" />
        <p className="text-xs font-mono text-slate-300">Loading Mobile E-Way Bill Portal...</p>
      </div>
    );
  }

  if (!rights?.authenticated) {
    return (
      <div className="min-h-screen bg-slate-950 text-white flex items-center justify-center p-4">
        <div className="w-full max-w-md bg-slate-900 border border-amber-500/30 rounded-3xl p-6 space-y-5 shadow-2xl">
          <div className="flex items-center justify-between">
            <span className="px-3 py-1 rounded-full bg-amber-500/15 border border-amber-500/30 text-amber-300 text-[11px] font-bold flex items-center gap-1.5">
              <Smartphone className="w-3.5 h-3.5" /> Mobile E-Way Bill App
            </span>
            <Link href="/" className="text-xs text-slate-400 hover:text-white flex items-center gap-1">
              <ArrowLeft className="w-3.5 h-3.5" /> Home
            </Link>
          </div>
          <div>
            <h1 className="text-xl font-black">Employee Login Required</h1>
            <p className="text-xs text-slate-400 mt-1">
              मोबाइल से E-Way Bill बनाने, JSON अपलोड, Test, Extend व Cancel करने के लिए अपनी Employee ID से लॉगिन करें।
            </p>
          </div>
          <form onSubmit={handleLogin} className="space-y-3">
            <input
              type="text"
              required
              value={loginUser}
              onChange={(e) => setLoginUser(e.target.value)}
              placeholder="Employee ID / Username"
              className="w-full px-4 py-3 rounded-xl bg-slate-950 border border-slate-700 text-sm text-white outline-none focus:border-amber-400"
            />
            <input
              type="password"
              required
              value={loginPass}
              onChange={(e) => setLoginPass(e.target.value)}
              placeholder="Password"
              className="w-full px-4 py-3 rounded-xl bg-slate-950 border border-slate-700 text-sm text-white outline-none focus:border-amber-400"
            />
            {loginErr && (
              <div className="p-2.5 rounded-xl bg-rose-500/15 border border-rose-500/40 text-xs text-rose-300">{loginErr}</div>
            )}
            <button
              type="submit"
              disabled={loggingIn}
              className="w-full py-3 rounded-xl bg-amber-500 hover:bg-amber-400 text-slate-950 font-black text-sm cursor-pointer"
            >
              {loggingIn ? 'Logging in...' : 'Login to Mobile E-Way Portal'}
            </button>
          </form>
        </div>
      </div>
    );
  }

  if (!rights.granted) {
    return (
      <div className="min-h-screen bg-slate-950 text-white flex items-center justify-center p-4">
        <div className="max-w-md w-full bg-slate-900 border border-rose-500/40 rounded-3xl p-6 text-center space-y-4">
          <Lock className="w-12 h-12 text-rose-400 mx-auto" />
          <h2 className="text-lg font-black">E-Way Bill Rights Not Granted</h2>
          <p className="text-xs text-slate-400 leading-relaxed">
            खाता <strong className="text-white">@{rights.username}</strong> ({rights.role}) को अभी Developer द्वारा E-Way Bill Rights नहीं दिए गए हैं। User Manager में जाकर <strong>E-Way Rights</strong> चालू कराएं।
          </p>
          <div className="flex gap-2 justify-center">
            <Link href="/admin/view" className="px-4 py-2 rounded-xl bg-slate-800 text-xs font-bold">
              Back
            </Link>
            <button
              onClick={async () => {
                await fetch('/api/auth/logout', { method: 'POST' });
                setRights(null);
              }}
              className="px-4 py-2 rounded-xl bg-rose-500/20 text-rose-300 text-xs font-bold"
            >
              Logout
            </button>
          </div>
        </div>
      </div>
    );
  }

  const activeEntry = parsedEntries[selectedIdx] || null;

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100 pb-20 sm:pb-8">
      {/* Sticky Mobile-First Top Bar */}
      <header className="sticky top-0 z-30 bg-slate-900/95 backdrop-blur border-b border-slate-800 px-3 sm:px-6 py-3">
        <div className="max-w-5xl mx-auto flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2.5">
            <div className="p-2 rounded-xl bg-amber-500/15 border border-amber-500/30 text-amber-400">
              <Truck className="w-5 h-5" />
            </div>
            <div>
              <h1 className="text-sm sm:text-base font-black text-white flex items-center gap-2">
                <span>E-Way Bill Mobile &amp; JSON</span>
                <span className="text-[10px] px-2 py-0.5 rounded-full bg-emerald-500/20 border border-emerald-500/30 text-emerald-300">
                  @{rights.username}
                </span>
              </h1>
              <div className="flex flex-wrap gap-1 mt-0.5 text-[10px] text-slate-400">
                {rights.canGenerate && <span className="text-emerald-300">✓Make</span>}
                {rights.canTest && <span className="text-cyan-300">✓Test</span>}
                {rights.canExtend && <span className="text-amber-300">✓Extend</span>}
                {rights.canCancel && <span className="text-rose-300">✓Cancel</span>}
                {creditsRemaining !== null && <span className="text-slate-300">· Credits: {creditsRemaining}</span>}
              </div>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setTestMode(!testMode)}
              className={`px-2.5 py-1.5 rounded-xl text-[11px] font-black border transition cursor-pointer ${
                testMode
                  ? 'bg-cyan-500/20 border-cyan-400 text-cyan-200'
                  : 'bg-rose-500/20 border-rose-500 text-rose-200'
              }`}
            >
              {testMode ? '🧪 TEST MODE' : '🔴 LIVE NIC'}
            </button>
            <Link
              href="/admin/view"
              className="p-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200"
              title="Employee Portal"
            >
              <ArrowLeft className="w-4 h-4" />
            </Link>
            <button
              onClick={async () => {
                await fetch('/api/auth/logout', { method: 'POST' });
                setRights(null);
              }}
              className="p-2 rounded-xl bg-rose-500/15 text-rose-300"
              title="Logout"
            >
              <LogOut className="w-4 h-4" />
            </button>
          </div>
        </div>
      </header>

      <main className="max-w-5xl mx-auto p-3 sm:p-6 space-y-4">
        {/* Seller / GSTIN Bar (Compact & Touch Friendly) */}
        <div className="bg-slate-900 border border-slate-800 rounded-2xl p-3.5 space-y-2.5">
          <div className="grid grid-cols-1 sm:grid-cols-4 gap-2">
            <select
              value={selectedProfileId}
              onChange={(e) => handleSelectProfile(e.target.value)}
              className="px-3 py-2 rounded-xl bg-slate-950 border border-slate-700 text-xs text-white"
            >
              <option value="">-- Select Seller GSTIN --</option>
              {credentials.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.label} ({c.gstin})
                </option>
              ))}
            </select>
            <input
              type="text"
              value={gstin}
              onChange={(e) => setGstin(e.target.value.toUpperCase())}
              placeholder="Seller GSTIN"
              className="px-3 py-2 rounded-xl bg-slate-950 border border-slate-700 text-xs font-mono text-white"
            />
            <input
              type="text"
              value={apiUsername}
              onChange={(e) => setApiUsername(e.target.value)}
              placeholder="NIC API Username"
              className="px-3 py-2 rounded-xl bg-slate-950 border border-slate-700 text-xs text-white"
            />
            <input
              type="password"
              value={apiPassword}
              onChange={(e) => setApiPassword(e.target.value)}
              placeholder="Password (blank = saved)"
              className="px-3 py-2 rounded-xl bg-slate-950 border border-slate-700 text-xs text-white"
            />
          </div>
        </div>

        {/* Navigation Tabs (Mobile Grid / Desktop Flex) */}
        <div className="grid grid-cols-5 gap-1.5 bg-slate-900 p-1.5 rounded-2xl border border-slate-800">
          {[
            { id: 'make', label: 'JSON Make', icon: Upload },
            { id: 'test', label: 'Test', icon: FlaskConical },
            { id: 'extend', label: 'Extend', icon: Clock },
            { id: 'cancel', label: 'Cancel', icon: Ban },
            { id: 'saved', label: 'Bills/PDF', icon: FileDown },
          ].map((t) => {
            const Icon = t.icon;
            const active = tab === t.id;
            return (
              <button
                key={t.id}
                type="button"
                onClick={() => setTab(t.id as any)}
                className={`py-2 px-1 rounded-xl text-[11px] font-bold flex flex-col sm:flex-row items-center justify-center gap-1 transition cursor-pointer ${
                  active ? 'bg-amber-500 text-slate-950' : 'text-slate-300 hover:bg-slate-800'
                }`}
              >
                <Icon className="w-4 h-4 shrink-0" />
                <span className="truncate">{t.label}</span>
              </button>
            );
          })}
        </div>

        {/* TAB 1: ML AUTO-FILL + ALL-TYPES JSON UPLOAD & MAKE E-WAY BILL */}
        {tab === 'make' && (
          <div className="space-y-4">
            <div className="bg-slate-900 border border-indigo-500/30 rounded-2xl p-4 sm:p-5 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="text-sm font-black text-indigo-300 flex items-center gap-2">
                  <Sparkles className="w-4 h-4 text-indigo-400" />
                  <span>ML Smart Auto-Fill (Container + Marka + Qty + Vehicle Type)</span>
                </h2>
                <span className="text-[10px] px-2 py-0.5 rounded-full bg-indigo-500/15 border border-indigo-500/30 text-indigo-200 font-bold">
                  Taxable Value & GST Predictor
                </span>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                <div>
                  <label className="block text-[10px] text-slate-400 mb-1">Container No.</label>
                  <input
                    list="ml-container-list"
                    value={mlContainer}
                    onChange={(e) => handleMlContainerChange(e.target.value)}
                    placeholder="Select or type Container No."
                    className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-slate-700 text-xs text-white"
                  />
                  <datalist id="ml-container-list">
                    {mlContainers.map((c) => (
                      <option key={c} value={c} />
                    ))}
                  </datalist>
                </div>
                <div>
                  <label className="block text-[10px] text-slate-400 mb-1">Marka</label>
                  <input
                    list="ml-marka-list"
                    value={mlMarka}
                    onChange={(e) => setMlMarka(e.target.value)}
                    placeholder="Select or type Marka"
                    className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-slate-700 text-xs text-white"
                  />
                  <datalist id="ml-marka-list">
                    {mlMarkas.map((m) => (
                      <option key={m} value={m} />
                    ))}
                  </datalist>
                </div>
                <div>
                  <label className="block text-[10px] text-slate-400 mb-1">Quantity (CTN / Units)</label>
                  <input
                    type="number"
                    min={1}
                    value={mlQty}
                    onChange={(e) => setMlQty(e.target.value)}
                    className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-slate-700 text-xs text-white"
                  />
                </div>
                <div>
                  <label className="block text-[10px] text-slate-400 mb-1">Vehicle Type (ML Weight)</label>
                  <select
                    value={mlVehicleType}
                    onChange={(e) => setMlVehicleType(e.target.value)}
                    className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-slate-700 text-xs text-white"
                  >
                    {(mlVehicleProfiles.length > 0
                      ? mlVehicleProfiles
                      : [
                          { vehicleTypeKey: '3W_ERICKSHAW', label: '3-Wheeler / E-Rickshaw (<600kg)' },
                          { vehicleTypeKey: 'TATA_ACE', label: 'Tata Ace / Chhota Hathi / Pickup' },
                          { vehicleTypeKey: 'TATA_407_14FT', label: 'Tata 407 / Canter 14ft' },
                          { vehicleTypeKey: 'EICHER_17FT_19FT', label: 'Eicher 17ft / 19ft Truck' },
                          { vehicleTypeKey: 'TRUCK_20FT_22FT', label: '20ft / 22ft Closed Container' },
                          { vehicleTypeKey: 'CONTAINER_32FT', label: '32ft SXL / MXL Container' },
                          { vehicleTypeKey: 'TRAILER_40FT', label: '40ft Heavy Trailer' },
                        ]
                    ).map((vp) => (
                      <option key={vp.vehicleTypeKey} value={vp.vehicleTypeKey}>
                        {vp.label}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-[10px] text-slate-400 mb-1">Vehicle No. (Optional)</label>
                  <input
                    type="text"
                    value={mlVehicleNo}
                    onChange={(e) => setMlVehicleNo(e.target.value.toUpperCase())}
                    placeholder="e.g. DL1LAB1234"
                    className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-slate-700 text-xs font-mono text-white"
                  />
                </div>
                <div>
                  <label className="block text-[10px] text-slate-400 mb-1">Item Type (Optional Hint)</label>
                  <input
                    type="text"
                    value={mlItemType}
                    onChange={(e) => setMlItemType(e.target.value)}
                    placeholder="e.g. Electronics / Hardware / Shoes"
                    className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-slate-700 text-xs text-white"
                  />
                </div>
              </div>
              <button
                type="button"
                disabled={mlBusy}
                onClick={handleRunMlAutofill}
                className="w-full py-2.5 rounded-xl bg-indigo-500 hover:bg-indigo-400 text-white font-black text-xs flex items-center justify-center gap-2 cursor-pointer"
              >
                {mlBusy ? <Loader2 className="w-4 h-4 animate-spin" /> : <Sparkles className="w-4 h-4" />}
                <span>Auto-Fill All E-Way Details & Predict Taxable Value</span>
              </button>
              {mlBanner && (
                <div className="p-2.5 rounded-xl bg-indigo-500/15 border border-indigo-400/40 text-[11px] text-indigo-100">
                  {mlBanner}
                </div>
              )}
              {mlErr && (
                <div className="p-2.5 rounded-xl bg-rose-500/15 border border-rose-500/40 text-[11px] text-rose-200">
                  {mlErr}
                </div>
              )}
            </div>

            <div className="bg-slate-900 border border-slate-800 rounded-2xl p-4 sm:p-5 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <h2 className="text-sm font-black text-emerald-300 flex items-center gap-2">
                  <Truck className="w-4 h-4 text-emerald-400" />
                  <span>Direct Mobile E-Way Form (Bina JSON Upload Ke Banaye)</span>
                </h2>
                <button
                  type="button"
                  onClick={() => setShowQuickForm((v) => !v)}
                  className="px-2.5 py-1 rounded-lg bg-emerald-500/15 border border-emerald-500/40 text-emerald-300 text-[11px] font-bold cursor-pointer"
                >
                  {showQuickForm ? 'Hide Form' : 'Open Quick Form'}
                </button>
              </div>
              {showQuickForm && (
                <div className="space-y-2.5 pt-1">
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                    <select
                      value={qSupplyType}
                      onChange={(e) => setQSupplyType(e.target.value as 'O' | 'I')}
                      className="px-2.5 py-2 rounded-xl bg-slate-950 border border-slate-700 text-xs text-white"
                    >
                      <option value="O">Outward (O)</option>
                      <option value="I">Inward (I)</option>
                    </select>
                    <select
                      value={qDocType}
                      onChange={(e) => setQDocType(e.target.value as any)}
                      className="px-2.5 py-2 rounded-xl bg-slate-950 border border-slate-700 text-xs text-white"
                    >
                      <option value="INV">Tax Invoice (INV)</option>
                      <option value="BOE">Import BOE (BOE)</option>
                      <option value="CHL">Challan (CHL)</option>
                      <option value="BIL">Bill of Supply (BIL)</option>
                    </select>
                    <input
                      type="text"
                      value={qDocNo}
                      onChange={(e) => setQDocNo(e.target.value)}
                      placeholder="Doc / Invoice No."
                      className="px-2.5 py-2 rounded-xl bg-slate-950 border border-slate-700 text-xs font-mono text-white"
                    />
                    <input
                      type="text"
                      value={qVehNo}
                      onChange={(e) => setQVehNo(e.target.value.toUpperCase())}
                      placeholder="Vehicle No. DL01AB1234"
                      className="px-2.5 py-2 rounded-xl bg-slate-950 border border-slate-700 text-xs font-mono text-white"
                    />
                    <input
                      type="text"
                      value={qBuyerName}
                      onChange={(e) => setQBuyerName(e.target.value)}
                      placeholder="Party / Consignee Name"
                      className="px-2.5 py-2 rounded-xl bg-slate-950 border border-slate-700 text-xs text-white"
                    />
                    <input
                      type="text"
                      value={qBuyerGstin}
                      onChange={(e) => setQBuyerGstin(e.target.value.toUpperCase())}
                      placeholder="Party GSTIN or URP"
                      className="px-2.5 py-2 rounded-xl bg-slate-950 border border-slate-700 text-xs font-mono text-white"
                    />
                    <input
                      type="text"
                      value={qToAddr}
                      onChange={(e) => {
                        const addrVal = e.target.value;
                        setQToAddr(addrVal);
                        if (addrVal.trim().length >= 3) {
                          fetch(`/api/pincode?address=${encodeURIComponent(addrVal)}`)
                            .then((r) => (r.ok ? r.json() : null))
                            .then((d) => {
                              const detected = String(d?.detectedPincode || d?.matches?.[0]?.pincode || '').replace(/\D/g, '').slice(0, 6);
                              if (detected.length === 6) {
                                setQToPin(detected);
                                const origPin = String(extPin || '110042').replace(/\D/g, '').slice(0, 6);
                                if (origPin.length === 6) {
                                  fetch(`/api/billing/ewaybill/distance?from=${origPin}&to=${detected}`)
                                    .then((dr) => (dr.ok ? dr.json() : null))
                                    .then((dd) => {
                                      if (dd?.distanceKm) setQDistKm(String(dd.distanceKm));
                                    })
                                    .catch(() => {});
                                }
                              }
                            })
                            .catch(() => {});
                        }
                      }}
                      placeholder="Delivery Address / Locality (Auto-detects PIN)"
                      className="px-2.5 py-2 rounded-xl bg-slate-950 border border-slate-700 text-xs text-white"
                    />
                    <input
                      type="text"
                      value={qToPin}
                      onChange={(e) => setQToPin(e.target.value.replace(/\D/g, '').slice(0, 6))}
                      placeholder="To Pincode (Auto from Address)"
                      className="px-2.5 py-2 rounded-xl bg-slate-950 border border-slate-700 text-xs font-mono text-white"
                    />
                    <input
                      type="number"
                      min={1}
                      value={qDistKm}
                      onChange={(e) => setQDistKm(e.target.value)}
                      placeholder="Distance KM"
                      className="px-2.5 py-2 rounded-xl bg-slate-950 border border-slate-700 text-xs font-mono text-white"
                    />
                    <input
                      type="text"
                      value={qItemName}
                      onChange={(e) => setQItemName(e.target.value)}
                      placeholder="Item Description"
                      className="px-2.5 py-2 rounded-xl bg-slate-950 border border-slate-700 text-xs text-white"
                    />
                    <input
                      type="text"
                      value={qHsn}
                      onChange={(e) => setQHsn(e.target.value.replace(/\D/g, '').slice(0, 8))}
                      placeholder="HSN Code"
                      className="px-2.5 py-2 rounded-xl bg-slate-950 border border-slate-700 text-xs font-mono text-white"
                    />
                    <div className="flex gap-1">
                      <input
                        type="number"
                        min={1}
                        value={qQty}
                        onChange={(e) => setQQty(e.target.value)}
                        placeholder="Qty"
                        className="w-2/3 px-2.5 py-2 rounded-xl bg-slate-950 border border-slate-700 text-xs font-mono text-white"
                      />
                      <input
                        type="text"
                        value={qUnit}
                        onChange={(e) => setQUnit(e.target.value.toUpperCase())}
                        placeholder="Unit"
                        className="w-1/3 px-2 py-2 rounded-xl bg-slate-950 border border-slate-700 text-xs font-mono text-white"
                      />
                    </div>
                    <div className="flex gap-1">
                      <input
                        type="number"
                        min={1}
                        value={qTaxable}
                        onChange={(e) => setQTaxable(e.target.value)}
                        placeholder="Taxable ₹"
                        className="w-2/3 px-2.5 py-2 rounded-xl bg-slate-950 border border-slate-700 text-xs font-mono text-white"
                      />
                      <input
                        type="number"
                        value={qIgst}
                        onChange={(e) => setQIgst(e.target.value)}
                        placeholder="GST%"
                        className="w-1/3 px-2 py-2 rounded-xl bg-slate-950 border border-slate-700 text-xs font-mono text-white"
                      />
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      const val = Number(qTaxable) || 55000;
                      const gst = Number(qIgst) || 18;
                      const fromG = gstin.trim().toUpperCase() || '07AAIHH1727F1ZH';
                      const toG = qBuyerGstin.trim().toUpperCase() || 'URP';
                      const fromSt = Number(fromG.slice(0, 2)) || extState || 7;
                      const toSt = /^\d{2}/.test(toG) ? Number(toG.slice(0, 2)) : fromSt;
                      const sameState = fromSt === toSt;
                      const taxAmt = Number(((val * gst) / 100).toFixed(2));
                      const now = new Date();
                      const dd = `${String(now.getDate()).padStart(2, '0')}/${String(now.getMonth() + 1).padStart(2, '0')}/${now.getFullYear()}`;
                      const built = {
                        version: '1.0.0621',
                        billLists: [
                          {
                            userGstin: fromG,
                            supplyType: qSupplyType,
                            subSupplyType: qDocType === 'BOE' ? 2 : qDocType === 'CHL' ? 4 : 1,
                            docType: qDocType,
                            docNo: qDocNo.trim() || `MOB-${Date.now().toString().slice(-5)}`,
                            docDate: dd,
                            transactionType: 1,
                            fromGstin: qSupplyType === 'I' ? toG : fromG,
                            fromTrdName: 'US LOGISTICS',
                            fromAddr1: extPlace || 'Badli Industrial Area',
                            fromPlace: extPlace || 'Delhi',
                            fromPincode: Number(extPin) || 110042,
                            fromStateCode: qSupplyType === 'I' ? toSt : fromSt,
                            actualFromStateCode: qSupplyType === 'I' ? toSt : fromSt,
                            toGstin: qSupplyType === 'I' ? fromG : toG,
                            toTrdName: qBuyerName.trim() || 'Consignee Party',
                            toAddr1: qToAddr.trim() || 'Delivery Address',
                            toPlace: qToAddr.trim() ? qToAddr.trim().split(',').slice(-1)[0].trim().slice(0, 50) : 'Delivery City',
                            toPincode: Number(qToPin) || 110006,
                            toStateCode: qSupplyType === 'I' ? fromSt : toSt,
                            actualToStateCode: qSupplyType === 'I' ? fromSt : toSt,
                            totalValue: val,
                            cgstValue: sameState ? Number((taxAmt / 2).toFixed(2)) : 0,
                            sgstValue: sameState ? Number((taxAmt / 2).toFixed(2)) : 0,
                            igstValue: sameState ? 0 : taxAmt,
                            totInvValue: Number((val + taxAmt).toFixed(2)),
                            transMode: 1,
                            transDistance: Number(qDistKm) || 35,
                            ...(qVehNo.trim() ? { vehicleNo: qVehNo.trim(), vehicleType: 'R' } : {}),
                            itemList: [
                              {
                                productName: qItemName.trim() || 'Commercial Cargo',
                                hsnCode: Number(qHsn) || 85399090,
                                quantity: Number(qQty) || 1,
                                qtyUnit: qUnit.trim() || 'CTN',
                                taxableAmount: val,
                                cgstRate: sameState ? gst / 2 : 0,
                                sgstRate: sameState ? gst / 2 : 0,
                                igstRate: sameState ? 0 : gst,
                              },
                            ],
                          },
                        ],
                      };
                      parseJsonText(JSON.stringify(built, null, 2));
                    }}
                    className="w-full py-2.5 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-black text-xs cursor-pointer"
                  >
                    ⚡ Prepare Mobile E-Way JSON & Load Below
                  </button>
                </div>
              )}
            </div>

            <div className="bg-slate-900 border border-slate-800 rounded-2xl p-4 sm:p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-sm font-black text-white flex items-center gap-2">
                <FileCode className="w-4 h-4 text-amber-400" />
                <span>JSON Upload — Har Tarike Ka E-Way Bill (Outward / Import BOE / Challan / Bulk)</span>
              </h2>
              <div className="flex flex-wrap gap-1.5">
                {Object.entries(SAMPLE_TEMPLATES).map(([k, tpl]) => (
                  <button
                    key={k}
                    type="button"
                    onClick={() => parseJsonText(JSON.stringify({ version: '1.0.0621', billLists: [tpl.json] }, null, 2))}
                    className="px-2.5 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-[10px] font-bold text-cyan-300 border border-slate-700 cursor-pointer"
                  >
                    + {tpl.label}
                  </button>
                ))}
              </div>
            </div>

            <label className="flex flex-col items-center justify-center p-5 border-2 border-dashed border-amber-500/40 rounded-2xl bg-slate-950/60 hover:bg-slate-950 cursor-pointer text-center">
              <Upload className="w-7 h-7 text-amber-400 mb-1.5" />
              <span className="text-xs font-bold text-white">
                {fileName ? `Loaded: ${fileName}` : 'Tap to Upload NIC .json File (Mobile / PC)'}
              </span>
              <span className="text-[10px] text-slate-400 mt-0.5">
                Supports NIC bulk billLists[], JSON array, wrapped payload, Inward/Outward, BOE, CHL, INV
              </span>
              <input type="file" accept=".json,application/json,text/plain,*/*" onChange={handleFileUpload} className="hidden" />
            </label>

            <textarea
              rows={6}
              value={rawJson}
              onChange={(e) => parseJsonText(e.target.value)}
              placeholder='Paste ANY E-Way JSON here (NIC billLists, single invoice, Import BOE, Job Work CHL)...'
              className="w-full p-3 rounded-xl bg-slate-950 border border-slate-700 text-xs font-mono text-emerald-300 outline-none focus:border-amber-400"
            />

            {parseErr && (
              <div className="p-3 rounded-xl bg-rose-500/15 border border-rose-500/40 text-xs text-rose-300 flex items-center gap-2">
                <AlertCircle className="w-4 h-4 shrink-0" /> {parseErr}
              </div>
            )}

            {parsedEntries.length > 0 && activeEntry && (
              <div className="p-3.5 rounded-2xl bg-slate-950 border border-slate-800 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                  <span className="font-black text-amber-300">{formatBadge}</span>
                  <span className="px-2 py-0.5 rounded-full bg-emerald-500/20 text-emerald-300 text-[10px] font-bold">
                    {activeEntry.supplyType === 'I' ? 'Inward (I)' : 'Outward (O)'} · {activeEntry.docType} · TransType {activeEntry.transactionType}
                  </span>
                </div>

                {parsedEntries.length > 1 && (
                  <div className="flex flex-wrap gap-1.5">
                    {parsedEntries.map((en, i) => (
                      <button
                        key={`${en.docNo}-${i}`}
                        type="button"
                        onClick={() => setSelectedIdx(i)}
                        className={`px-2.5 py-1 rounded-lg text-[11px] font-bold border ${
                          selectedIdx === i ? 'bg-amber-500 text-slate-950 border-amber-400' : 'bg-slate-900 text-slate-300 border-slate-700'
                        }`}
                      >
                        #{i + 1} {en.docNo}
                      </button>
                    ))}
                  </div>
                )}

                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs">
                  <div>
                    <span className="text-[10px] text-slate-400 block">Doc No / Date</span>
                    <strong className="font-mono">{activeEntry.docNo} ({activeEntry.docDate})</strong>
                  </div>
                  <div>
                    <span className="text-[10px] text-slate-400 block">From &rarr; To GSTIN</span>
                    <strong className="font-mono text-[11px]">{activeEntry.fromGstin} &rarr; {activeEntry.toGstin}</strong>
                  </div>
                  <div>
                    <span className="text-[10px] text-slate-400 block">Vehicle / KM</span>
                    <strong className="font-mono">{activeEntry.vehicleNo || 'Part-A Only'} · {activeEntry.transDistance}km</strong>
                  </div>
                  <div>
                    <span className="text-[10px] text-slate-400 block">Total Value</span>
                    <strong className="text-emerald-400 font-mono">₹{Number(activeEntry.totInvValue || 0).toLocaleString('en-IN')}</strong>
                  </div>
                </div>
              </div>
            )}

            <div className="flex flex-wrap items-center justify-between gap-2 p-2.5 rounded-xl bg-slate-950 border border-slate-800 text-xs">
              <span className="font-bold text-slate-300">Filing Mode (Switch Here):</span>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => setTestMode(true)}
                  className={`px-3 py-1.5 rounded-lg font-black text-[11px] cursor-pointer ${
                    testMode ? 'bg-cyan-500 text-slate-950' : 'bg-slate-800 text-slate-300'
                  }`}
                >
                  🧪 TEST SANDBOX (0 Credits)
                </button>
                <button
                  type="button"
                  onClick={() => setTestMode(false)}
                  className={`px-3 py-1.5 rounded-lg font-black text-[11px] cursor-pointer ${
                    !testMode ? 'bg-rose-500 text-white' : 'bg-slate-800 text-slate-300'
                  }`}
                >
                  🔴 LIVE GST PORTAL
                </button>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
              <button
                type="button"
                onClick={() => handleFreeAction('validate')}
                disabled={parsedEntries.length === 0}
                className="py-3 px-4 rounded-xl bg-slate-800 hover:bg-slate-700 text-cyan-300 font-bold text-xs border border-cyan-500/30 disabled:opacity-50 cursor-pointer"
              >
                ✓ Pre-Validate (0 Credits)
              </button>
              <button
                type="button"
                disabled={busyGen || parsedEntries.length === 0 || (!testMode && !rights.canGenerate) || (testMode && !rights.canTest && !rights.canGenerate)}
                onClick={() => handleGenerateEntries(false)}
                className="py-3 px-4 rounded-xl bg-amber-500 hover:bg-amber-400 text-slate-950 font-black text-xs flex items-center justify-center gap-1.5 disabled:opacity-50 cursor-pointer"
              >
                {busyGen ? <Loader2 className="w-4 h-4 animate-spin" /> : <Zap className="w-4 h-4" />}
                <span>{testMode ? 'Generate TEST E-Way' : 'Generate & Save E-Way'}</span>
              </button>
              {parsedEntries.length > 1 && (
                <button
                  type="button"
                  disabled={busyGen}
                  onClick={() => handleGenerateEntries(true)}
                  className="py-3 px-4 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-black text-xs cursor-pointer"
                >
                  Generate ALL ({parsedEntries.length} Bills)
                </button>
              )}
            </div>

            {genStatusMsg && (
              <div className="p-3.5 rounded-xl bg-emerald-500/15 border border-emerald-500/40 text-xs text-emerald-200 flex flex-wrap items-center justify-between gap-2">
                <span>{genStatusMsg}</span>
                {lastResult?.ewaybill_no && (
                  <button
                    type="button"
                    onClick={() =>
                      lastResult.pdf_base64
                        ? downloadBase64Pdf(lastResult.pdf_base64, lastResult.ewaybill_no)
                        : handleDownloadPdf(lastResult.ewaybill_no, lastResult.savedBillId)
                    }
                    className="px-3 py-1.5 rounded-lg bg-emerald-500 text-slate-950 font-black text-xs flex items-center gap-1 cursor-pointer"
                  >
                    <FileDown className="w-3.5 h-3.5" /> Download PDF
                  </button>
                )}
              </div>
            )}
            {genErrMsg && (
              <div className="p-3 rounded-xl bg-rose-500/15 border border-rose-500/40 text-xs text-rose-200">{genErrMsg}</div>
            )}
            </div>
          </div>
        )}

        {/* TAB 2: TEST LAB (0-Credit Checks + Sandbox Dry-Run) */}
        {tab === 'test' && (
          <div className="bg-slate-900 border border-slate-800 rounded-2xl p-5 space-y-4">
            <h2 className="text-sm font-black text-cyan-300 flex items-center gap-2">
              <FlaskConical className="w-4 h-4" /> E-Way Bill Test Lab (Zero Risk)
            </h2>
            <p className="text-xs text-slate-400">
              लाइव क्रेडिट खर्च किए बिना अपने NIC क्रेडेंशियल चेक करें और टेस्ट मोड ऑन करके Generate / Extend / Cancel टेस्ट करें।
            </p>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <button
                type="button"
                onClick={() => handleFreeAction('test_credentials')}
                className="py-3 px-4 rounded-xl bg-cyan-500/20 hover:bg-cyan-500/30 border border-cyan-500/40 text-cyan-200 font-bold text-xs flex items-center justify-center gap-2 cursor-pointer"
              >
                <Key className="w-4 h-4" /> Test NIC Portal Credentials (0 Credits)
              </button>
              <button
                type="button"
                onClick={() => {
                  setTestMode(true);
                  setTab('make');
                }}
                className="py-3 px-4 rounded-xl bg-amber-500/20 hover:bg-amber-500/30 border border-amber-500/40 text-amber-200 font-bold text-xs flex items-center justify-center gap-2 cursor-pointer"
              >
                <Sparkles className="w-4 h-4" /> Open Sandbox Test Mode in JSON Maker
              </button>
            </div>
            {genStatusMsg && <div className="p-3 rounded-xl bg-emerald-500/15 border border-emerald-500/30 text-xs text-emerald-200">{genStatusMsg}</div>}
            {genErrMsg && <div className="p-3 rounded-xl bg-rose-500/15 border border-rose-500/30 text-xs text-rose-200">{genErrMsg}</div>}
          </div>
        )}

        {/* TAB 3: EXTEND VALIDITY */}
        {tab === 'extend' && (
          <div className="bg-slate-900 border border-slate-800 rounded-2xl p-5 space-y-4">
            <h2 className="text-sm font-black text-amber-300 flex items-center gap-2">
              <Clock className="w-4 h-4" /> Extend E-Way Bill Validity
            </h2>
            {recentBills.length > 0 && (
              <div className="flex gap-1.5 overflow-x-auto pb-1">
                {recentBills.slice(0, 10).map((b) => (
                  <button
                    key={b._id}
                    type="button"
                    onClick={() => {
                      setExtEwbNo(b.eWayBillNo || '');
                      setExtVehicle(b.vehicleNumber || '');
                    }}
                    className="px-2.5 py-1.5 rounded-xl bg-slate-950 border border-slate-700 text-[11px] whitespace-nowrap hover:border-amber-400 cursor-pointer"
                  >
                    <strong className="text-amber-300">{b.eWayBillNo}</strong> · {b.billNumber}
                  </button>
                ))}
              </div>
            )}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
              <input value={extEwbNo} onChange={(e) => setExtEwbNo(e.target.value)} placeholder="12-digit E-Way Bill No *" className="px-3 py-2.5 rounded-xl bg-slate-950 border border-slate-700 font-mono" />
              <input value={extVehicle} onChange={(e) => setExtVehicle(e.target.value.toUpperCase())} placeholder="Vehicle No (e.g. DL01AB1234)" className="px-3 py-2.5 rounded-xl bg-slate-950 border border-slate-700 font-mono" />
              <input value={extPlace} onChange={(e) => setExtPlace(e.target.value)} placeholder="Current Place (e.g. Delhi)" className="px-3 py-2.5 rounded-xl bg-slate-950 border border-slate-700" />
              <input type="number" value={extDist} onChange={(e) => setExtDist(Number(e.target.value))} placeholder="Remaining KM" className="px-3 py-2.5 rounded-xl bg-slate-950 border border-slate-700" />
              <select value={extReason} onChange={(e) => setExtReason(Number(e.target.value))} className="px-3 py-2.5 rounded-xl bg-slate-950 border border-slate-700">
                <option value={4}>4 - Transshipment / Delay</option>
                <option value={1}>1 - Natural Calamity</option>
                <option value={2}>2 - Law &amp; Order Situation</option>
                <option value={5}>5 - Accident</option>
                <option value={99}>99 - Others</option>
              </select>
              <input value={extRemark} onChange={(e) => setExtRemark(e.target.value)} placeholder="Extension Remarks" className="px-3 py-2.5 rounded-xl bg-slate-950 border border-slate-700" />
              <input type="datetime-local" value={extScheduleAt} onChange={(e) => setExtScheduleAt(e.target.value)} className="px-3 py-2.5 rounded-xl bg-slate-950 border border-slate-700 sm:col-span-2" />
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              <button
                type="button"
                disabled={busyExt || !rights.canExtend}
                onClick={() => handleExtend(false)}
                className="py-3 rounded-xl bg-amber-500 hover:bg-amber-400 text-slate-950 font-black text-xs disabled:opacity-50 cursor-pointer"
              >
                {busyExt ? 'Extending...' : testMode ? 'Extend Now (TEST MODE)' : 'Extend Validity Now'}
              </button>
              <button
                type="button"
                disabled={busyExt || !extScheduleAt || !rights.canExtend}
                onClick={() => handleExtend(true)}
                className="py-3 rounded-xl bg-slate-800 hover:bg-slate-700 border border-amber-500/40 text-amber-300 font-bold text-xs disabled:opacity-50 cursor-pointer"
              >
                Schedule Auto-Extend
              </button>
            </div>
            {extMsg && <div className="p-3 rounded-xl bg-slate-950 border border-slate-800 text-xs">{extMsg}</div>}
          </div>
        )}

        {/* TAB 4: CANCEL E-WAY BILL */}
        {tab === 'cancel' && (
          <div className="bg-slate-900 border border-slate-800 rounded-2xl p-5 space-y-4">
            <h2 className="text-sm font-black text-rose-400 flex items-center gap-2">
              <Ban className="w-4 h-4" /> Cancel E-Way Bill (Within 24 Hours)
            </h2>
            {recentBills.length > 0 && (
              <div className="flex gap-1.5 overflow-x-auto pb-1">
                {recentBills.slice(0, 10).map((b) => (
                  <button
                    key={b._id}
                    type="button"
                    onClick={() => setCanEwbNo(b.eWayBillNo || '')}
                    className="px-2.5 py-1.5 rounded-xl bg-slate-950 border border-slate-700 text-[11px] whitespace-nowrap hover:border-rose-400 cursor-pointer"
                  >
                    <strong className="text-rose-300">{b.eWayBillNo}</strong> · {b.billNumber}
                  </button>
                ))}
              </div>
            )}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
              <input value={canEwbNo} onChange={(e) => setCanEwbNo(e.target.value)} placeholder="12-digit E-Way Bill No *" className="px-3 py-2.5 rounded-xl bg-slate-950 border border-slate-700 font-mono" />
              <select value={canReason} onChange={(e) => setCanReason(Number(e.target.value))} className="px-3 py-2.5 rounded-xl bg-slate-950 border border-slate-700">
                <option value={1}>1 - Duplicate</option>
                <option value={2}>2 - Order Cancelled</option>
                <option value={3}>3 - Data Entry Mistake</option>
                <option value={4}>4 - Others</option>
              </select>
              <input value={canRemark} onChange={(e) => setCanRemark(e.target.value)} placeholder="Cancellation Remarks *" className="px-3 py-2.5 rounded-xl bg-slate-950 border border-slate-700 sm:col-span-2" />
              <input type="datetime-local" value={canScheduleAt} onChange={(e) => setCanScheduleAt(e.target.value)} className="px-3 py-2.5 rounded-xl bg-slate-950 border border-slate-700 sm:col-span-2" />
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              <button
                type="button"
                disabled={busyCan || !rights.canCancel}
                onClick={() => handleCancel(false)}
                className="py-3 rounded-xl bg-rose-600 hover:bg-rose-500 text-white font-black text-xs disabled:opacity-50 cursor-pointer"
              >
                {busyCan ? 'Cancelling...' : testMode ? 'Cancel Now (TEST MODE)' : 'Cancel E-Way Bill Now'}
              </button>
              <button
                type="button"
                disabled={busyCan || !canScheduleAt || !rights.canCancel}
                onClick={() => handleCancel(true)}
                className="py-3 rounded-xl bg-slate-800 hover:bg-slate-700 border border-rose-500/40 text-rose-300 font-bold text-xs disabled:opacity-50 cursor-pointer"
              >
                Schedule Auto-Cancel
              </button>
            </div>
            {canMsg && <div className="p-3 rounded-xl bg-slate-950 border border-slate-800 text-xs">{canMsg}</div>}
          </div>
        )}

        {/* TAB 5: SAVED E-WAY BILLS, PDF DOWNLOAD & VEHICLE UPDATE */}
        {tab === 'saved' && (
          <div className="space-y-4">
            <form onSubmit={handleUpdateVehicle} className="bg-slate-900 border border-slate-800 rounded-2xl p-4 space-y-3">
              <div className="text-xs font-black text-cyan-300">Quick Part-B Vehicle Update</div>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 text-xs">
                <input value={vehEwbNo} onChange={(e) => setVehEwbNo(e.target.value)} placeholder="12-digit EWB No" className="px-3 py-2 rounded-xl bg-slate-950 border border-slate-700 font-mono" />
                <input value={vehNewNo} onChange={(e) => setVehNewNo(e.target.value.toUpperCase())} placeholder="New Vehicle (DL01AB1234)" className="px-3 py-2 rounded-xl bg-slate-950 border border-slate-700 font-mono" />
                <button type="submit" disabled={!rights.canManage && !rights.canGenerate} className="py-2 px-4 rounded-xl bg-cyan-500 text-slate-950 font-black cursor-pointer">
                  Update Vehicle
                </button>
              </div>
              {vehMsg && <div className="text-xs text-slate-200">{vehMsg}</div>}
            </form>

            <div className="bg-slate-900 border border-slate-800 rounded-2xl p-4 space-y-2.5">
              <div className="flex items-center justify-between">
                <h2 className="text-sm font-black text-white">Saved E-Way Bills ({recentBills.length})</h2>
                <button type="button" onClick={loadPortalData} className="p-1.5 rounded-lg bg-slate-800 text-slate-300">
                  <RefreshCw className="w-3.5 h-3.5" />
                </button>
              </div>
              <div className="space-y-2 max-h-96 overflow-y-auto">
                {recentBills.map((b) => (
                  <div key={b._id} className="p-3 rounded-xl bg-slate-950 border border-slate-800 flex flex-wrap items-center justify-between gap-2 text-xs">
                    <div>
                      <div className="font-mono font-black text-amber-300">
                        {b.eWayBillNo}{' '}
                        <span className={`text-[10px] px-2 py-0.5 rounded-full ${b.eWayBillStatus === 'CANCELLED' ? 'bg-rose-500/20 text-rose-300' : 'bg-emerald-500/20 text-emerald-300'}`}>
                          {b.eWayBillStatus}
                        </span>
                      </div>
                      <div className="text-[11px] text-slate-400">
                        Doc: {b.billNumber} · {b.customerName || b.destination || '—'} · ₹{Number(b.totalAmount || 0).toLocaleString('en-IN')} · Valid: {b.eWayBillValidUpto || '—'}
                      </div>
                    </div>
                    <div className="flex gap-1.5">
                      <button
                        type="button"
                        onClick={() => handleDownloadPdf(b.eWayBillNo, b._id)}
                        className="px-2.5 py-1.5 rounded-lg bg-emerald-500 text-slate-950 font-black text-[11px] flex items-center gap-1 cursor-pointer"
                      >
                        <FileDown className="w-3.5 h-3.5" /> PDF
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setExtEwbNo(b.eWayBillNo);
                          setExtVehicle(b.vehicleNumber || '');
                          setTab('extend');
                        }}
                        className="px-2.5 py-1.5 rounded-lg bg-slate-800 text-amber-300 font-bold text-[11px] cursor-pointer"
                      >
                        Extend
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setCanEwbNo(b.eWayBillNo);
                          setTab('cancel');
                        }}
                        className="px-2.5 py-1.5 rounded-lg bg-slate-800 text-rose-300 font-bold text-[11px] cursor-pointer"
                      >
                        Cancel
                      </button>
                    </div>
                  </div>
                ))}
                {recentBills.length === 0 && (
                  <div className="py-8 text-center text-xs text-slate-500">No saved E-Way bills found yet.</div>
                )}
              </div>
            </div>
          </div>
        )}
      </main>
    </div>
  );
}
