'use client';

import React, { useState, useEffect, useCallback, useMemo } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import {
  Calculator,
  Phone,
  AlertTriangle,
  Plus,
  Search,
  RefreshCw,
  LogOut,
  CheckCircle2,
  Link2,
  Unlink,
  FileText,
  IndianRupee,
  MessageSquare,
  Send,
  ExternalLink,
  Users,
  Layers,
  ShieldCheck,
  Edit3,
  Trash2,
  X,
  Key,
  Sparkles,
  QrCode,
  ArrowRight,
  Warehouse,
  Calendar,
  Tag,
  Hash,
  FolderTree,
  BookOpen,
} from 'lucide-react';
import { clearMobileSession, verifyOrRestoreAuthSession } from '@/lib/mobileBridge';
import ChangePasswordModal from '@/components/ChangePasswordModal';
import TallyChartOfAccounts from '@/components/TallyChartOfAccounts';
import TallyVoucherModal, { TallyModalVoucherType } from '@/components/TallyVoucherModal';
import TallyReportsPanel from '@/components/TallyReportsPanel';
import TallyPrimeWorkspace from '@/components/TallyPrimeWorkspace';

interface RelatedLedgerMini {
  _id: string;
  ledgerCode: string;
  ledgerName: string;
  currentBalance: number;
  defaultMarkas?: string[];
  matchedMobiles?: string[];
}

interface LedgerItem {
  _id: string;
  ledgerCode: string;
  ledgerName: string;
  partyName: string;
  mobileNo: string;
  secondaryMobileNos: string[];
  alternateMobileNo?: string;
  partyGroupKey: string;
  defaultMarkas: string[];
  gstin?: string;
  address?: string;
  notes?: string;
  openingBalance: number;
  totalDebits: number;
  totalCredits: number;
  currentBalance: number;
  activationStatus?: 'pending_mobile' | 'active';
  isActive?: boolean;
  groupId?: string;
  groupName?: string;
  primaryGroup?: string;
  groupPath?: string | string[];
  whatsappAutoNotify: boolean;
  preferredWhatsappChatKey?: string;
  mappedReceiptsCount: number;
  totalMappedAmount: number;
  sameMobileLedgerCount: number;
  hasMultipleLedgersOnSameMobile: boolean;
  relatedPartyLedgers: RelatedLedgerMini[];
  partyCombinedBalance: number;
}

interface ReceiptMappingCandidate {
  receiptUniqueKey: string;
  uniqueDisplay: string;
  warehouseReceiptId: string | null;
  warehouse: string;
  receiptNo: string;
  receiptDate: string;
  marks: string;
  party: string;
  phone: string;
  commodity: string;
  quantity: number;
  weight: number;
  volume: number;
  container: string;
  cargoStatus: string;
  suggestedRate: number;
  suggestedRateUnit: 'CBM' | 'KG' | 'CTN' | 'FIXED';
  isMapped: boolean;
  mapping: {
    _id: string;
    ledgerId: string;
    ledgerCode: string;
    ledgerName: string;
    mobileNo: string;
    rate: number;
    rateUnit: 'CBM' | 'KG' | 'CTN' | 'FIXED';
    totalChargeAmount: number;
    whatsappNotified: boolean;
    updatedAt: string;
  } | null;
  suggestedLedger: {
    _id: string;
    ledgerCode: string;
    ledgerName: string;
    mobileNo: string;
    matchReason: string;
  } | null;
}

function fmtINR(val: number): string {
  const n = Number(val) || 0;
  const abs = Math.abs(n);
  return `₹${abs.toLocaleString('en-IN', { minimumFractionDigits: 0, maximumFractionDigits: 2 })}`;
}

export default function AccountingProfilePage() {
  const router = useRouter();
  const [authChecking, setAuthChecking] = useState(true);
  const [currentUser, setCurrentUser] = useState<{ username: string; role: string; name?: string } | null>(null);
  const [showPasswordModal, setShowPasswordModal] = useState(false);

  // UI Mode ('tally' = authentic TallyPrime Gateway clone; 'dark' = EasyAccount dark tabs)
  const [uiMode, setUiMode] = useState<'tally' | 'dark'>('tally');

  // Active Tab
  const [activeTab, setActiveTab] = useState<'ledgers' | 'chart' | 'mapping' | 'statement' | 'reports' | 'whatsapp'>('ledgers');

  // Global feedback banners
  const [bannerError, setBannerError] = useState<string | null>(null);
  const [bannerSuccess, setBannerSuccess] = useState<string | null>(null);
  const [bannerWarning, setBannerWarning] = useState<string | null>(null);

  // Ledgers & Tally Groups / Voucher state
  const [ledgers, setLedgers] = useState<LedgerItem[]>([]);
  const [tallyGroups, setTallyGroups] = useState<any[]>([]);
  const [ledgerSummary, setLedgerSummary] = useState({
    totalLedgers: 0,
    activeCount: 0,
    pendingMobileCount: 0,
    uniquePartyCount: 0,
    multiLedgerPartyCount: 0,
    totalReceivable: 0,
    totalPayable: 0,
  });
  const [loadingLedgers, setLoadingLedgers] = useState(true);
  const [ledgerSearch, setLedgerSearch] = useState('');
  const [ledgerFilter, setLedgerFilter] = useState<'active' | 'pending_mobile' | 'all' | 'multi_mobile' | 'receivable' | 'payable'>('active');

  // Tally Prime Voucher Gateway Modal
  const [showTallyVoucherModal, setShowTallyVoucherModal] = useState(false);
  const [tallyModalType, setTallyModalType] = useState<TallyModalVoucherType>('SALE');

  // Create / Edit Ledger Modal
  const [showLedgerModal, setShowLedgerModal] = useState(false);
  const [editingLedger, setEditingLedger] = useState<LedgerItem | null>(null);
  const [formAllowPendingMobile, setFormAllowPendingMobile] = useState(false);
  const [formGroupId, setFormGroupId] = useState('');
  const [formMobile, setFormMobile] = useState('');
  const [formSecondaries, setFormSecondaries] = useState<string[]>([]);
  const [formLedgerName, setFormLedgerName] = useState('');
  const [formPartyName, setFormPartyName] = useState('');
  const [formMarkas, setFormMarkas] = useState('');
  const [formGstin, setFormGstin] = useState('');
  const [formOpening, setFormOpening] = useState('0');
  const [formOpeningType, setFormOpeningType] = useState<'DR' | 'CR'>('DR');
  const [formWaAuto, setFormWaAuto] = useState(true);
  const [formWaChatKey, setFormWaChatKey] = useState('');
  const [formNotes, setFormNotes] = useState('');
  const [savingLedger, setSavingLedger] = useState(false);

  // Live Same-Mobile Multi-Ledger Warning State
  const [mobileDupCheck, setMobileDupCheck] = useState<{
    checking: boolean;
    hasSameMobile: boolean;
    warningMessage: string;
    relatedLedgers: RelatedLedgerMini[];
    combinedBalance: number;
    acknowledged: boolean;
  }>({
    checking: false,
    hasSameMobile: false,
    warningMessage: '',
    relatedLedgers: [],
    combinedBalance: 0,
    acknowledged: false,
  });

  // Receipt Mapping state
  const [receiptRows, setReceiptRows] = useState<ReceiptMappingCandidate[]>([]);
  const [receiptWarehouses, setReceiptWarehouses] = useState<string[]>([]);
  const [receiptCounts, setReceiptCounts] = useState({
    totalUniqueReceipts: 0,
    mappedCount: 0,
    unmappedCount: 0,
  });
  const [loadingReceipts, setLoadingReceipts] = useState(false);
  const [mapStatusFilter, setMapStatusFilter] = useState<'unmapped' | 'mapped' | 'all'>('unmapped');
  const [mapWarehouseFilter, setMapWarehouseFilter] = useState('ALL');
  const [mapSearch, setMapSearch] = useState('');
  const [targetMapLedgerId, setTargetMapLedgerId] = useState('');
  const [selectedReceiptKeys, setSelectedReceiptKeys] = useState<Set<string>>(new Set());
  const [batchRate, setBatchRate] = useState('');
  const [batchRateUnit, setBatchRateUnit] = useState<'CBM' | 'KG' | 'CTN' | 'FIXED'>('CBM');
  const [batchSendWa, setBatchSendWa] = useState(true);
  const [mappingBusy, setMappingBusy] = useState(false);

  // Manual Unique Receipt Entry + Map modal
  const [showManualMapModal, setShowManualMapModal] = useState(false);
  const [manualWh, setManualWh] = useState('Yiwu');
  const [manualRecNo, setManualRecNo] = useState('');
  const [manualDate, setManualDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [manualMarks, setManualMarks] = useState('');
  const [manualQty, setManualQty] = useState('');
  const [manualCbm, setManualCbm] = useState('');
  const [manualKg, setManualKg] = useState('');
  const [manualCommodity, setManualCommodity] = useState('');
  const [manualRate, setManualRate] = useState('');
  const [manualRateUnit, setManualRateUnit] = useState<'CBM' | 'KG' | 'CTN' | 'FIXED'>('CBM');

  // Statement & Vouchers state
  const [statementLedgerId, setStatementLedgerId] = useState('');
  const [consolidatedSameMobile, setConsolidatedSameMobile] = useState(false);
  const [statementData, setStatementData] = useState<any>(null);
  const [loadingStatement, setLoadingStatement] = useState(false);
  const [showVoucherModal, setShowVoucherModal] = useState(false);
  const [vchLedgerId, setVchLedgerId] = useState('');
  const [vchType, setVchType] = useState<'PAYMENT_RECEIVED' | 'PAYMENT_PAID' | 'JOURNAL_DEBIT' | 'JOURNAL_CREDIT'>('PAYMENT_RECEIVED');
  const [vchAmount, setVchAmount] = useState('');
  const [vchMode, setVchMode] = useState<'UPI' | 'BANK' | 'NEFT_RTGS' | 'CASH' | 'CHEQUE' | 'OTHER'>('UPI');
  const [vchDate, setVchDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [vchRef, setVchRef] = useState('');
  const [vchNarration, setVchNarration] = useState('');
  const [vchSendWa, setVchSendWa] = useState(true);
  const [savingVoucher, setSavingVoucher] = useState(false);

  // WhatsApp Automation tab state
  const [waBotInfo, setWaBotInfo] = useState<any>(null);
  const [waTargetLedgerId, setWaTargetLedgerId] = useState('');
  const [waMode, setWaMode] = useState<'SINGLE_LEDGER' | 'CONSOLIDATED_PARTY'>('SINGLE_LEDGER');
  const [waSelectedMobiles, setWaSelectedMobiles] = useState<string[]>([]);
  const [waPreviewText, setWaPreviewText] = useState('');
  const [waDirectUrl, setWaDirectUrl] = useState('');
  const [waDirectLinks, setWaDirectLinks] = useState<Array<{ mobile: string; label: string; url: string }>>([]);
  const [waSending, setWaSending] = useState(false);

  // Auth Check
  useEffect(() => {
    let mounted = true;
    verifyOrRestoreAuthSession().then((sess) => {
      if (!mounted) return;
      const allowed =
        sess.authenticated &&
        (sess.role === 'accountant' ||
          sess.role === 'developer' ||
          (sess.role === 'admin' && sess.adminAccessGranted));
      if (!allowed) {
        router.replace('/accounting/login');
        return;
      }
      setCurrentUser({
        username: sess.username || sess.role || 'accountant',
        role: sess.role || 'accountant',
        name: sess.name || undefined,
      });
      setAuthChecking(false);
    });
    return () => {
      mounted = false;
    };
  }, [router]);

  const fetchLedgers = useCallback(async () => {
    setLoadingLedgers(true);
    try {
      const [res, grpRes] = await Promise.all([
        fetch('/api/accounting/ledgers?scope=all', { cache: 'no-store' }),
        fetch('/api/accounting/groups', { cache: 'no-store' }),
      ]);
      const [data, grpData] = await Promise.all([res.json(), grpRes.json()]);
      if (grpRes.ok && Array.isArray(grpData.groups)) {
        setTallyGroups(grpData.groups);
      }
      if (res.ok && data.success) {
        const list: LedgerItem[] = data.ledgers || [];
        setLedgers(list);
        if (data.summary) setLedgerSummary(data.summary);
        const firstActive = list.find((l) => Boolean(l.mobileNo) && l.activationStatus !== 'pending_mobile');
        if (!statementLedgerId && firstActive) {
          setStatementLedgerId(firstActive._id);
          setWaTargetLedgerId(firstActive._id);
          setTargetMapLedgerId(firstActive._id);
        }
      }
    } catch (err: any) {
      setBannerError(err?.message || 'Failed to load ledgers');
    } finally {
      setLoadingLedgers(false);
    }
  }, [statementLedgerId]);

  const fetchReceiptCandidates = useCallback(async () => {
    setLoadingReceipts(true);
    try {
      const params = new URLSearchParams({
        status: mapStatusFilter,
        warehouse: mapWarehouseFilter,
      });
      const res = await fetch(`/api/accounting/receipt-mappings?${params.toString()}`, {
        cache: 'no-store',
      });
      const data = await res.json();
      if (res.ok && data.success) {
        setReceiptRows(data.receipts || []);
        setReceiptWarehouses(data.warehouses || []);
        if (data.counts) setReceiptCounts(data.counts);
      }
    } catch (err: any) {
      setBannerError(err?.message || 'Failed to load receipts');
    } finally {
      setLoadingReceipts(false);
    }
  }, [mapStatusFilter, mapWarehouseFilter]);

  const fetchStatement = useCallback(async () => {
    if (!statementLedgerId) return;
    setLoadingStatement(true);
    try {
      const res = await fetch(
        `/api/accounting/vouchers?ledgerId=${statementLedgerId}&consolidated=${consolidatedSameMobile}`,
        { cache: 'no-store' }
      );
      const data = await res.json();
      if (res.ok && data.success) {
        setStatementData(data);
      }
    } catch {
      // non-fatal
    } finally {
      setLoadingStatement(false);
    }
  }, [statementLedgerId, consolidatedSameMobile]);

  const fetchWhatsappStatus = useCallback(async () => {
    try {
      const res = await fetch('/api/accounting/whatsapp', { cache: 'no-store' });
      const data = await res.json();
      if (res.ok && data.success) {
        setWaBotInfo(data);
      }
    } catch {
      // non-fatal
    }
  }, []);

  useEffect(() => {
    if (authChecking) return;
    fetchLedgers();
    fetchReceiptCandidates();
    fetchWhatsappStatus();
  }, [authChecking, fetchLedgers, fetchReceiptCandidates, fetchWhatsappStatus]);

  useEffect(() => {
    if (!authChecking && activeTab === 'statement' && statementLedgerId) {
      fetchStatement();
    }
  }, [authChecking, activeTab, statementLedgerId, consolidatedSameMobile, fetchStatement]);

  // Live check Primary + Secondary Mobile Nos. as user types in Create/Edit Ledger Modal
  useEffect(() => {
    if (!showLedgerModal) return;
    const primaryDigits = formMobile.replace(/\D/g, '');
    const validSecs = formSecondaries.map((s) => s.trim()).filter((s) => s.replace(/\D/g, '').length >= 10);
    if (primaryDigits.length < 10 && validSecs.length === 0) {
      setMobileDupCheck({
        checking: false,
        hasSameMobile: false,
        warningMessage: '',
        relatedLedgers: [],
        combinedBalance: 0,
        acknowledged: false,
      });
      return;
    }

    const timer = setTimeout(async () => {
      setMobileDupCheck((prev) => ({ ...prev, checking: true }));
      try {
        const excludeQ = editingLedger ? `&excludeId=${editingLedger._id}` : '';
        const secQ = validSecs.length > 0 ? `&secondaryMobiles=${encodeURIComponent(validSecs.join(','))}` : '';
        const res = await fetch(
          `/api/accounting/ledgers?checkMobile=${encodeURIComponent(formMobile)}${secQ}${excludeQ}`,
          { cache: 'no-store' }
        );
        const data = await res.json();
        if (res.ok && data.success) {
          setMobileDupCheck((prev) => ({
            checking: false,
            hasSameMobile: Boolean(data.hasSameMobile),
            warningMessage: data.warningMessage || '',
            relatedLedgers: data.relatedLedgers || [],
            combinedBalance: Number(data.combinedBalance) || 0,
            acknowledged: Boolean(editingLedger && editingLedger.mobileNo === data.cleanMobile) || prev.acknowledged,
          }));
        }
      } catch {
        setMobileDupCheck((prev) => ({ ...prev, checking: false }));
      }
    }, 280);

    return () => clearTimeout(timer);
  }, [formMobile, formSecondaries, showLedgerModal, editingLedger]);

  // Sync selected WhatsApp target mobiles when ledger changes
  useEffect(() => {
    const found = ledgers.find((l) => l._id === waTargetLedgerId);
    if (found) {
      setWaSelectedMobiles([found.mobileNo]);
    }
  }, [waTargetLedgerId, ledgers]);

  // Generate WhatsApp statement preview whenever ledger/mode changes on WhatsApp tab
  useEffect(() => {
    if (activeTab !== 'whatsapp' || !waTargetLedgerId) return;
    fetch('/api/accounting/whatsapp', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        ledgerId: waTargetLedgerId,
        mode: waMode,
        previewOnly: true,
      }),
    })
      .then((r) => r.json())
      .then((d) => {
        if (d.success) {
          setWaPreviewText(d.messageText || '');
          setWaDirectUrl(d.waMeUrl || '');
          setWaDirectLinks(Array.isArray(d.waMeLinks) ? d.waMeLinks : []);
        }
      })
      .catch(() => {});
  }, [activeTab, waTargetLedgerId, waMode]);

  // Tally Keyboard Shortcuts (Dark view only; TallyPrimeWorkspace owns shortcuts when uiMode==='tally')
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (uiMode !== 'dark' || authChecking || showLedgerModal || showPasswordModal || showManualMapModal) return;
      if (e.key === 'F4') {
        e.preventDefault();
        setTallyModalType('CONTRA');
        setShowTallyVoucherModal(true);
      } else if (e.altKey && e.key === '5') {
        e.preventDefault();
        setTallyModalType('PAYMENT');
        setShowTallyVoucherModal(true);
      } else if (e.key === 'F6') {
        e.preventDefault();
        setTallyModalType('RECEIPT');
        setShowTallyVoucherModal(true);
      } else if (e.key === 'F7') {
        e.preventDefault();
        setTallyModalType('JOURNAL');
        setShowTallyVoucherModal(true);
      } else if (e.ctrlKey && e.key === 'F8') {
        e.preventDefault();
        setTallyModalType('CREDIT_NOTE');
        setShowTallyVoucherModal(true);
      } else if (e.key === 'F8') {
        e.preventDefault();
        setTallyModalType('SALE');
        setShowTallyVoucherModal(true);
      } else if (e.ctrlKey && e.key === 'F9') {
        e.preventDefault();
        setTallyModalType('DEBIT_NOTE');
        setShowTallyVoucherModal(true);
      } else if (e.key === 'F9') {
        e.preventDefault();
        setTallyModalType('PURCHASE');
        setShowTallyVoucherModal(true);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [uiMode, authChecking, showLedgerModal, showPasswordModal, showManualMapModal]);

  const openCreateLedgerModal = (presetGroupId = '') => {
    setEditingLedger(null);
    setFormAllowPendingMobile(false);
    setFormGroupId(presetGroupId);
    setFormMobile('');
    setFormSecondaries([]);
    setFormLedgerName('');
    setFormPartyName('');
    setFormMarkas('');
    setFormGstin('');
    setFormOpening('0');
    setFormOpeningType('DR');
    setFormWaAuto(true);
    setFormWaChatKey('');
    setFormNotes('');
    setMobileDupCheck({
      checking: false,
      hasSameMobile: false,
      warningMessage: '',
      relatedLedgers: [],
      combinedBalance: 0,
      acknowledged: false,
    });
    setShowLedgerModal(true);
  };

  const openEditLedgerModal = (l: LedgerItem) => {
    setEditingLedger(l);
    const hasMobile = Boolean(l.mobileNo) && l.activationStatus !== 'pending_mobile';
    setFormAllowPendingMobile(!hasMobile);
    setFormGroupId(l.groupId || '');
    setFormMobile(l.mobileNo || '');
    setFormSecondaries(Array.isArray(l.secondaryMobileNos) ? [...l.secondaryMobileNos] : []);
    setFormLedgerName(l.ledgerName || '');
    setFormPartyName(l.partyName || '');
    setFormMarkas((l.defaultMarkas || []).join(', '));
    setFormGstin(l.gstin || '');
    setFormOpening(String(Math.abs(l.openingBalance || 0)));
    setFormOpeningType((l.openingBalance || 0) < 0 ? 'CR' : 'DR');
    setFormWaAuto(l.whatsappAutoNotify !== false);
    setFormWaChatKey(l.preferredWhatsappChatKey || '');
    setFormNotes(l.notes || '');
    setMobileDupCheck({
      checking: false,
      hasSameMobile: l.hasMultipleLedgersOnSameMobile,
      warningMessage: '',
      relatedLedgers: l.relatedPartyLedgers || [],
      combinedBalance: l.partyCombinedBalance || 0,
      acknowledged: true,
    });
    setShowLedgerModal(true);
  };

  const handleSaveLedger = async (e: React.FormEvent) => {
    e.preventDefault();
    setBannerError(null);
    setBannerWarning(null);

    if (mobileDupCheck.hasSameMobile && !mobileDupCheck.acknowledged) {
      setBannerWarning(
        mobileDupCheck.warningMessage ||
          'Same Mobile No. is already used on another ledger. Please tick the confirmation box inside the warning banner to allow linking both ledgers to the same party.'
      );
      return;
    }

    setSavingLedger(true);
    try {
      const method = editingLedger ? 'PUT' : 'POST';
      const res = await fetch('/api/accounting/ledgers', {
        method,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ledgerId: editingLedger?._id,
          ledgerName: formLedgerName.trim(),
          partyName: formPartyName.trim(),
          groupId: formGroupId || undefined,
          allowPendingMobile: formAllowPendingMobile || !formMobile.trim(),
          mobileNo: formMobile.trim(),
          secondaryMobileNos: formSecondaries.map((s) => s.trim()).filter(Boolean),
          defaultMarkas: formMarkas,
          gstin: formGstin.trim(),
          openingBalance: Number(formOpening) || 0,
          openingBalanceType: formOpeningType,
          whatsappAutoNotify: formWaAuto,
          preferredWhatsappChatKey: formWaChatKey.trim(),
          notes: formNotes.trim(),
          allowDuplicateMobile: mobileDupCheck.acknowledged,
        }),
      });
      const data = await res.json();

      if (res.status === 409 && data.requiresMobileWarningConfirm) {
        setMobileDupCheck({
          checking: false,
          hasSameMobile: true,
          warningMessage: data.warning,
          relatedLedgers: data.relatedLedgers || [],
          combinedBalance: Number(data.combinedBalance) || 0,
          acknowledged: false,
        });
        return;
      }

      if (!res.ok || !data.success) {
        throw new Error(data.error || 'Failed to save ledger');
      }

      setShowLedgerModal(false);
      const isPending = data.ledger.activationStatus === 'pending_mobile' || !data.ledger.mobileNo;
      setBannerSuccess(
        isPending
          ? `Ledger "${data.ledger.ledgerName}" saved in Profiling Mode (Pending Mobile). Add Mobile No. anytime to activate.`
          : editingLedger
          ? `Ledger "${data.ledger.ledgerName}" activated/updated (+91-${data.ledger.mobileNo}).`
          : `Ledger "${data.ledger.ledgerName}" (${data.ledger.ledgerCode}) created with Primary Mobile +91-${data.ledger.mobileNo}.`
      );
      if (data.samePartyWarning) {
        setBannerWarning(data.samePartyWarning);
      }
      await fetchLedgers();
      await fetchReceiptCandidates();
    } catch (err: any) {
      setBannerError(err?.message || 'Error saving ledger');
    } finally {
      setSavingLedger(false);
    }
  };

  const handleDeleteLedger = async (l: LedgerItem) => {
    if (!window.confirm(`Delete ledger "${l.ledgerName}" (${l.ledgerCode})?`)) return;
    setBannerError(null);
    try {
      const res = await fetch(`/api/accounting/ledgers?ledgerId=${l._id}`, { method: 'DELETE' });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Delete failed');
      setBannerSuccess(`Deleted ledger ${l.ledgerName}`);
      fetchLedgers();
    } catch (err: any) {
      setBannerError(err?.message || 'Unable to delete ledger');
    }
  };

  const handleMapReceipts = async (
    itemsToMap: Array<{
      warehouseReceiptId?: string | null;
      warehouse: string;
      receiptNo: string;
      receiptDate: string;
      marks: string;
      quantity?: number;
      weight?: number;
      volume?: number;
      commodity?: string;
      container?: string;
      rate?: number;
      rateUnit?: 'CBM' | 'KG' | 'CTN' | 'FIXED';
    }>,
    overrideLedgerId?: string
  ) => {
    const chosenLedgerId = overrideLedgerId || targetMapLedgerId;
    if (!chosenLedgerId) {
      setBannerError('Please select a Target Ledger first.');
      return;
    }
    setMappingBusy(true);
    setBannerError(null);
    try {
      const res = await fetch('/api/accounting/receipt-mappings', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ledgerId: chosenLedgerId,
          sendWhatsapp: batchSendWa,
          allowReassign: true,
          receipts: itemsToMap,
        }),
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        throw new Error(data.error || 'Failed to map receipt(s)');
      }
      setSelectedReceiptKeys(new Set());
      setBannerSuccess(
        `Mapped ${data.mappedCount} unique receipt(s) to ${data.ledger?.ledgerName} (${data.ledger?.ledgerCode}).${
          data.whatsapp?.queuedToLocalBot ? ' WhatsApp alert queued!' : ''
        }`
      );
      await Promise.all([fetchLedgers(), fetchReceiptCandidates(), fetchWhatsappStatus()]);
    } catch (err: any) {
      setBannerError(err?.message || 'Receipt mapping failed');
    } finally {
      setMappingBusy(false);
    }
  };

  const handleManualReceiptMapSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!targetMapLedgerId) {
      setBannerError('Select a Target Ledger first.');
      return;
    }
    await handleMapReceipts([
      {
        warehouse: manualWh.trim(),
        receiptNo: manualRecNo.trim(),
        receiptDate: manualDate.trim(),
        marks: manualMarks.trim(),
        quantity: Number(manualQty) || 0,
        volume: Number(manualCbm) || 0,
        weight: Number(manualKg) || 0,
        commodity: manualCommodity.trim(),
        rate: Number(manualRate) || 0,
        rateUnit: manualRateUnit,
      },
    ]);
    setShowManualMapModal(false);
    setManualRecNo('');
    setManualMarks('');
    setManualQty('');
    setManualCbm('');
    setManualKg('');
    setManualCommodity('');
    setManualRate('');
  };

  const handleUnmapReceipt = async (mappingId: string) => {
    if (!window.confirm('Unmap this receipt from its ledger and reverse any auto-posted bill charge?')) return;
    setBannerError(null);
    try {
      const res = await fetch(`/api/accounting/receipt-mappings?mappingId=${mappingId}`, {
        method: 'DELETE',
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to unmap');
      setBannerSuccess('Receipt unmapped and ledger balance updated.');
      await Promise.all([fetchLedgers(), fetchReceiptCandidates()]);
    } catch (err: any) {
      setBannerError(err?.message || 'Unmap error');
    }
  };

  const handleCreateVoucher = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!vchLedgerId) {
      setBannerError('Please select a ledger.');
      return;
    }
    setSavingVoucher(true);
    setBannerError(null);
    try {
      const res = await fetch('/api/accounting/vouchers', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ledgerId: vchLedgerId,
          entryType: vchType,
          amount: Number(vchAmount) || 0,
          paymentMode: vchMode,
          date: vchDate,
          referenceNo: vchRef.trim(),
          narration: vchNarration.trim(),
          sendWhatsapp: vchSendWa,
        }),
      });
      const data = await res.json();
      if (!res.ok || !data.success) throw new Error(data.error || 'Failed to save voucher');
      setShowVoucherModal(false);
      setVchAmount('');
      setVchRef('');
      setVchNarration('');
      setBannerSuccess(
        `Saved voucher ${data.voucher.voucherNo}.${
          data.whatsapp?.queuedToLocalBot ? ' WhatsApp payment confirmation queued!' : ''
        }`
      );
      await Promise.all([fetchLedgers(), fetchStatement(), fetchWhatsappStatus()]);
    } catch (err: any) {
      setBannerError(err?.message || 'Voucher creation failed');
    } finally {
      setSavingVoucher(false);
    }
  };

  const handleQueueWhatsappStatement = async () => {
    if (!waTargetLedgerId) return;
    setWaSending(true);
    setBannerError(null);
    try {
      const res = await fetch('/api/accounting/whatsapp', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ledgerId: waTargetLedgerId,
          mode: waMode,
          targetMobiles: waSelectedMobiles,
          customMessage: waPreviewText,
        }),
      });
      const data = await res.json();
      if (!res.ok || !data.success) throw new Error(data.error || 'Failed to queue WhatsApp message');
      if (data.waMeUrl) setWaDirectUrl(data.waMeUrl);
      if (Array.isArray(data.waMeLinks)) setWaDirectLinks(data.waMeLinks);
      setBannerSuccess(data.note || 'WhatsApp statement queued.');
      fetchWhatsappStatus();
    } catch (err: any) {
      setBannerError(err?.message || 'WhatsApp queue failed');
    } finally {
      setWaSending(false);
    }
  };

  const handleLogout = async () => {
    try {
      if (typeof window !== 'undefined') {
        sessionStorage.setItem('user_logged_out', 'true');
      }
      await clearMobileSession();
      await fetch('/api/auth/logout', { method: 'POST' });
    } catch {
      // ignore
    }
    router.replace('/accounting/login?logged_out=true');
  };

  const activeLedgers = useMemo(
    () =>
      ledgers.filter(
        (l) => Boolean(l.mobileNo) && l.activationStatus !== 'pending_mobile' && l.isActive !== false
      ),
    [ledgers]
  );

  const filteredLedgers = useMemo(() => {
    const q = ledgerSearch.trim().toLowerCase();
    return ledgers.filter((l) => {
      const isAct = Boolean(l.mobileNo) && l.activationStatus !== 'pending_mobile' && l.isActive !== false;
      if (ledgerFilter === 'active' && !isAct) return false;
      if (ledgerFilter === 'pending_mobile' && isAct) return false;
      if (ledgerFilter === 'multi_mobile' && (!isAct || !l.hasMultipleLedgersOnSameMobile)) return false;
      if (ledgerFilter === 'receivable' && l.currentBalance <= 0) return false;
      if (ledgerFilter === 'payable' && l.currentBalance >= 0) return false;
      if (!q) return true;
      return (
        l.ledgerName.toLowerCase().includes(q) ||
        l.ledgerCode.toLowerCase().includes(q) ||
        l.mobileNo.toLowerCase().includes(q) ||
        (l.groupName || '').toLowerCase().includes(q) ||
        (l.primaryGroup || '').toLowerCase().includes(q) ||
        (l.secondaryMobileNos || []).some((sm) => sm.toLowerCase().includes(q)) ||
        (l.partyName || '').toLowerCase().includes(q) ||
        (l.defaultMarkas || []).some((m) => m.toLowerCase().includes(q))
      );
    });
  }, [ledgers, ledgerSearch, ledgerFilter]);

  const filteredReceipts = useMemo(() => {
    const q = mapSearch.trim().toLowerCase();
    if (!q) return receiptRows;
    return receiptRows.filter(
      (r) =>
        r.receiptNo.toLowerCase().includes(q) ||
        r.warehouse.toLowerCase().includes(q) ||
        r.marks.toLowerCase().includes(q) ||
        r.receiptDate.toLowerCase().includes(q) ||
        r.party.toLowerCase().includes(q) ||
        r.phone.toLowerCase().includes(q) ||
        (r.mapping?.ledgerName || '').toLowerCase().includes(q) ||
        (r.mapping?.mobileNo || '').toLowerCase().includes(q)
    );
  }, [receiptRows, mapSearch]);

  if (authChecking) {
    return (
      <div className="min-h-screen bg-slate-950 flex items-center justify-center text-indigo-300 font-mono text-sm">
        Loading Accounting Profile...
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100 flex flex-col">
      {uiMode === 'tally' ? (
        <div className="relative flex-1 flex flex-col">
          {(bannerError || bannerSuccess || bannerWarning) && (
            <div className="fixed bottom-4 right-4 z-[60] max-w-md space-y-2 text-xs">
              {bannerError && (
                <div className="p-3 rounded-lg bg-rose-900 border border-rose-500 text-white shadow-xl flex items-center justify-between gap-2">
                  <span>{bannerError}</span>
                  <button type="button" onClick={() => setBannerError(null)} className="font-bold cursor-pointer">×</button>
                </div>
              )}
              {bannerWarning && (
                <div className="p-3 rounded-lg bg-amber-900 border border-amber-500 text-white shadow-xl flex items-center justify-between gap-2">
                  <span>{bannerWarning}</span>
                  <button type="button" onClick={() => setBannerWarning(null)} className="font-bold cursor-pointer">×</button>
                </div>
              )}
              {bannerSuccess && (
                <div className="p-3 rounded-lg bg-emerald-900 border border-emerald-500 text-white shadow-xl flex items-center justify-between gap-2">
                  <span>{bannerSuccess}</span>
                  <button type="button" onClick={() => setBannerSuccess(null)} className="font-bold cursor-pointer">×</button>
                </div>
              )}
            </div>
          )}

          <TallyPrimeWorkspace
            username={currentUser?.username || 'accountant'}
            userRole={currentUser?.role || 'accountant'}
            ledgers={ledgers}
            groups={tallyGroups}
            receiptCounts={receiptCounts}
            onRefreshAll={async () => {
              await Promise.all([fetchLedgers(), fetchReceiptCandidates(), fetchWhatsappStatus()]);
            }}
            onOpenLedgerModal={(l, presetGroupId) => {
              if (l) {
                const full = ledgers.find((x) => x._id === l._id);
                if (full) openEditLedgerModal(full);
                else openCreateLedgerModal(presetGroupId || '');
              } else {
                openCreateLedgerModal(presetGroupId || '');
              }
            }}
            onJumpToTab={(tab) => {
              setActiveTab(tab);
              setUiMode('dark');
            }}
            onLogout={handleLogout}
            onOpenChangePassword={() => setShowPasswordModal(true)}
            onBanner={(type, msg) => {
              if (type === 'success') setBannerSuccess(msg);
              else setBannerError(msg);
            }}
          />
        </div>
      ) : (
        <>
      {/* Top Navbar */}
      <header className="sticky top-0 z-30 bg-slate-900/95 backdrop-blur-md border-b border-slate-800 px-4 sm:px-6 py-3">
        <div className="max-w-7xl mx-auto flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="p-2.5 rounded-2xl bg-indigo-500/15 border border-indigo-500/30 text-indigo-400">
              <Calculator className="w-5 h-5" />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <span className="font-black text-sm tracking-wide text-white uppercase">
                  US International Accounting
                </span>
                <span className="text-[10px] font-mono px-2 py-0.5 rounded-full bg-indigo-500/20 text-indigo-300 border border-indigo-500/30 font-bold uppercase">
                  {currentUser?.role === 'developer' ? 'Developer Admin' : 'Accounting Profile'}
                </span>
              </div>
              <p className="text-[11px] text-slate-400">
                Signed in as <span className="text-slate-200 font-semibold">@{currentUser?.username}</span>
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 text-xs">
            <button
              onClick={() => setUiMode('tally')}
              className="px-3 py-1.5 rounded-xl bg-[#1E5AA8] hover:bg-[#17488A] border border-blue-400/50 text-white font-bold flex items-center gap-1.5 transition cursor-pointer shadow"
            >
              <span>TallyPrime Classic UI</span>
            </button>

            <button
              onClick={() => {
                fetchLedgers();
                fetchReceiptCandidates();
                fetchWhatsappStatus();
                if (activeTab === 'statement') fetchStatement();
              }}
              className="px-3 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-200 flex items-center gap-1.5 transition cursor-pointer"
            >
              <RefreshCw className="w-3.5 h-3.5 text-indigo-400" />
              <span>Refresh</span>
            </button>

            <Link
              href="/whatsapp"
              className="px-3 py-1.5 rounded-xl bg-emerald-950/70 hover:bg-emerald-900/60 border border-emerald-700/50 text-emerald-300 flex items-center gap-1.5 transition"
            >
              <QrCode className="w-3.5 h-3.5" />
              <span>WhatsApp QR Bot</span>
            </Link>

            {currentUser?.role === 'developer' && (
              <Link
                href="/admin/visitors"
                className="px-3 py-1.5 rounded-xl bg-cyan-950/60 hover:bg-cyan-900/60 border border-cyan-800/60 text-cyan-300 flex items-center gap-1.5 transition"
              >
                <span>Dev Console</span>
              </Link>
            )}

            <button
              onClick={() => setShowPasswordModal(true)}
              className="px-2.5 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 border border-slate-700 text-amber-300 flex items-center gap-1 transition cursor-pointer"
              title="Change Password"
            >
              <Key className="w-3.5 h-3.5" />
            </button>

            <button
              onClick={handleLogout}
              className="px-3 py-1.5 rounded-xl bg-rose-950/60 hover:bg-rose-900/60 border border-rose-800/60 text-rose-300 flex items-center gap-1.5 transition cursor-pointer"
            >
              <LogOut className="w-3.5 h-3.5" />
              <span>Logout</span>
            </button>
          </div>
        </div>
      </header>

      <main className="max-w-7xl w-full mx-auto px-4 sm:px-6 py-5 space-y-5 flex-1">
        {/* Core Business Rules Strip */}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          <div className="p-3.5 rounded-2xl bg-indigo-950/40 border border-indigo-700/40 flex items-start gap-3">
            <ShieldCheck className="w-5 h-5 text-indigo-400 shrink-0 mt-0.5" />
            <div className="text-xs">
              <span className="font-bold text-indigo-200 block">
                1. Unique Receipt Definition (Strictly Enforced)
              </span>
              <span className="text-slate-300 font-mono text-[11px]">
                Warehouse Name + Receipt No. + Date + Marks = ALWAYS UNIQUE
              </span>
            </div>
          </div>

          <div className="p-3.5 rounded-2xl bg-amber-950/35 border border-amber-700/40 flex items-start gap-3">
            <Phone className="w-5 h-5 text-amber-400 shrink-0 mt-0.5" />
            <div className="text-xs">
              <span className="font-bold text-amber-200 block">
                2. Primary Party Key = Mobile No. (Multi-Ledger Allowed with Warning)
              </span>
              <span className="text-slate-300 text-[11px]">
                Every Ledger requires a Mobile No. Multiple ledgers sharing a Mobile No. link to the same party &amp; trigger a warning.
              </span>
            </div>
          </div>
        </div>

        {/* Feedback Banners */}
        {bannerError && (
          <div className="p-3.5 rounded-2xl bg-rose-950/80 border border-rose-700 text-rose-200 text-xs flex items-center justify-between gap-3">
            <span>{bannerError}</span>
            <button onClick={() => setBannerError(null)} className="text-rose-300 hover:text-white">
              <X className="w-4 h-4" />
            </button>
          </div>
        )}
        {bannerWarning && (
          <div className="p-3.5 rounded-2xl bg-amber-950/80 border border-amber-600 text-amber-200 text-xs flex items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0" />
              <span>{bannerWarning}</span>
            </div>
            <button onClick={() => setBannerWarning(null)} className="text-amber-300 hover:text-white">
              <X className="w-4 h-4" />
            </button>
          </div>
        )}
        {bannerSuccess && (
          <div className="p-3.5 rounded-2xl bg-emerald-950/80 border border-emerald-700 text-emerald-200 text-xs flex items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
              <span>{bannerSuccess}</span>
            </div>
            <button onClick={() => setBannerSuccess(null)} className="text-emerald-300 hover:text-white">
              <X className="w-4 h-4" />
            </button>
          </div>
        )}

        {/* KPI Cards */}
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3">
          <div className="bg-slate-900/80 border border-slate-800 rounded-2xl p-3.5">
            <span className="text-[10px] font-mono uppercase text-slate-400 block">Total Ledgers</span>
            <span className="text-xl font-black font-mono text-white mt-0.5 block">
              {ledgerSummary.totalLedgers}
            </span>
            <span className="text-[11px] text-indigo-300">
              {ledgerSummary.activeCount || activeLedgers.length} active · {ledgerSummary.pendingMobileCount || Math.max(0, ledgers.length - activeLedgers.length)} pending mobile
            </span>
          </div>

          <div className="bg-slate-900/80 border border-amber-800/40 rounded-2xl p-3.5">
            <span className="text-[10px] font-mono uppercase text-amber-400 flex items-center gap-1">
              <AlertTriangle className="w-3 h-3" /> Same-Mobile Parties
            </span>
            <span className="text-xl font-black font-mono text-amber-300 mt-0.5 block">
              {ledgerSummary.multiLedgerPartyCount}
            </span>
            <span className="text-[11px] text-slate-400">Multi-ledger linked parties</span>
          </div>

          <div className="bg-slate-900/80 border border-cyan-800/40 rounded-2xl p-3.5">
            <span className="text-[10px] font-mono uppercase text-cyan-400 block">Receipt Mapping</span>
            <span className="text-xl font-black font-mono text-cyan-300 mt-0.5 block">
              {receiptCounts.mappedCount} / {receiptCounts.totalUniqueReceipts}
            </span>
            <span className="text-[11px] text-slate-400">{receiptCounts.unmappedCount} unmapped receipts</span>
          </div>

          <div className="bg-slate-900/80 border border-rose-800/40 rounded-2xl p-3.5">
            <span className="text-[10px] font-mono uppercase text-rose-400 block">Total Receivable (Dr)</span>
            <span className="text-xl font-black font-mono text-rose-300 mt-0.5 block">
              {fmtINR(ledgerSummary.totalReceivable)}
            </span>
            <span className="text-[11px] text-slate-400">Lena Hai (To Receive)</span>
          </div>

          <div className="bg-slate-900/80 border border-emerald-800/40 rounded-2xl p-3.5">
            <span className="text-[10px] font-mono uppercase text-emerald-400 block">Advance / Payable (Cr)</span>
            <span className="text-xl font-black font-mono text-emerald-300 mt-0.5 block">
              {fmtINR(ledgerSummary.totalPayable)}
            </span>
            <span className="text-[11px] text-slate-400">Dena Hai / Advance</span>
          </div>
        </div>

        {/* Tally Prime Quick Gateway Function Bar */}
        <div className="bg-slate-900/90 border border-indigo-800/40 rounded-2xl p-2.5 flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-1.5 text-[11px] font-bold">
            <span className="px-2 py-1 text-[10px] font-mono uppercase text-amber-300">Tally Gateway:</span>
            {(
              [
                { type: 'CONTRA', label: 'F4 Contra', cls: 'bg-cyan-950/70 border-cyan-700/50 text-cyan-200 hover:bg-cyan-900/70' },
                { type: 'PAYMENT', label: 'F5 Payment', cls: 'bg-rose-950/70 border-rose-700/50 text-rose-200 hover:bg-rose-900/70' },
                { type: 'RECEIPT', label: 'F6 Receipt', cls: 'bg-emerald-950/70 border-emerald-700/50 text-emerald-200 hover:bg-emerald-900/70' },
                { type: 'JOURNAL', label: 'F7 Journal', cls: 'bg-violet-950/70 border-violet-700/50 text-violet-200 hover:bg-violet-900/70' },
                { type: 'SALE', label: 'F8 Sales + PDF', cls: 'bg-indigo-600 border-indigo-400 text-white hover:bg-indigo-500 shadow' },
                { type: 'PURCHASE', label: 'F9 Purchase', cls: 'bg-amber-950/70 border-amber-700/50 text-amber-200 hover:bg-amber-900/70' },
              ] as const
            ).map((btn) => (
              <button
                key={btn.type}
                type="button"
                onClick={() => {
                  setTallyModalType(btn.type);
                  setShowTallyVoucherModal(true);
                }}
                className={`px-3 py-1.5 rounded-xl border transition cursor-pointer ${btn.cls}`}
              >
                {btn.label}
              </button>
            ))}
          </div>
          <span className="text-[10px] font-mono text-slate-400 hidden sm:inline">
            Shortcuts: F4 Contra · Alt+5 Payment · F6 Receipt · F7 Journal · F8 Sales · F9 Purchase
          </span>
        </div>

        {/* Navigation Tabs */}
        <div className="flex flex-wrap items-center gap-2 border-b border-slate-800 pb-3">
          {[
            { id: 'ledgers', label: `1. Active Party Ledgers (${activeLedgers.length})`, icon: <Users className="w-4 h-4" /> },
            { id: 'chart', label: `2. Master Groups & Profiling (${ledgers.length})`, icon: <FolderTree className="w-4 h-4" /> },
            {
              id: 'mapping',
              label: `3. Map Receipts (${receiptCounts.unmappedCount} Unmapped)`,
              icon: <Link2 className="w-4 h-4" />,
            },
            { id: 'statement', label: '4. Khata Statement', icon: <IndianRupee className="w-4 h-4" /> },
            { id: 'reports', label: '5. Tally Reports & P&L', icon: <BookOpen className="w-4 h-4" /> },
            { id: 'whatsapp', label: '6. WhatsApp Automation', icon: <MessageSquare className="w-4 h-4" /> },
          ].map((t) => (
            <button
              key={t.id}
              onClick={() => setActiveTab(t.id as any)}
              className={`px-4 py-2.5 rounded-xl text-xs font-bold flex items-center gap-2 transition cursor-pointer ${
                activeTab === t.id
                  ? 'bg-indigo-600 text-white shadow-lg shadow-indigo-950/50'
                  : 'bg-slate-900 text-slate-300 border border-slate-800 hover:bg-slate-800'
              }`}
            >
              {t.icon}
              <span>{t.label}</span>
            </button>
          ))}
        </div>

        {/* ───────────────── TAB 1: PARTY LEDGERS (MOBILE PRIMARY) ───────────────── */}
        {activeTab === 'ledgers' && (
          <div className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3 bg-slate-900/70 border border-slate-800 p-4 rounded-2xl">
              <div className="relative flex-1 min-w-[230px]">
                <Search className="w-4 h-4 text-slate-500 absolute left-3.5 top-3" />
                <input
                  type="text"
                  value={ledgerSearch}
                  onChange={(e) => setLedgerSearch(e.target.value)}
                  placeholder="Search by Primary Mobile No., Ledger Name, Code, or Marks..."
                  className="w-full pl-10 pr-4 py-2.5 rounded-xl bg-slate-950 border border-slate-800 text-xs text-white placeholder-slate-500 focus:outline-none focus:border-indigo-500"
                />
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <select
                  value={ledgerFilter}
                  onChange={(e) => setLedgerFilter(e.target.value as any)}
                  className="px-3 py-2.5 rounded-xl bg-slate-950 border border-slate-800 text-xs text-slate-200"
                >
                  <option value="active">Active Ledgers ({activeLedgers.length})</option>
                  <option value="pending_mobile">⏳ Pending Mobile ({Math.max(0, ledgers.length - activeLedgers.length)})</option>
                  <option value="all">All Ledgers ({ledgers.length})</option>
                  <option value="multi_mobile">⚠️ Same-Mobile Multi-Ledger Only</option>
                  <option value="receivable">Receivable (Lena &gt; 0)</option>
                  <option value="payable">Payable / Advance (Cr)</option>
                </select>

                <button
                  onClick={() => openCreateLedgerModal()}
                  className="px-4 py-2.5 rounded-xl bg-gradient-to-r from-indigo-600 to-violet-600 hover:from-indigo-500 hover:to-violet-500 text-white text-xs font-bold flex items-center gap-1.5 shadow-md cursor-pointer"
                >
                  <Plus className="w-4 h-4" />
                  <span>+ Create Ledger (with Mobile No.)</span>
                </button>
              </div>
            </div>

            <div className="bg-slate-900/70 border border-slate-800 rounded-2xl overflow-hidden">
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="bg-slate-950 border-b border-slate-800 text-slate-400 font-mono uppercase text-[11px]">
                      <th className="py-3 px-4">Ledger &amp; Marks</th>
                      <th className="py-3 px-4">Primary &amp; Secondary Mobiles</th>
                      <th className="py-3 px-4">Same-Party Link / Warning</th>
                      <th className="py-3 px-4">Mapped Receipts</th>
                      <th className="py-3 px-4 text-right">Ledger Balance</th>
                      <th className="py-3 px-4 text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/70">
                    {loadingLedgers ? (
                      <tr>
                        <td colSpan={6} className="py-10 text-center text-slate-400">
                          Loading ledgers...
                        </td>
                      </tr>
                    ) : filteredLedgers.length === 0 ? (
                      <tr>
                        <td colSpan={6} className="py-10 text-center text-slate-400">
                          No ledgers found. Click <b>+ Create Ledger (with Mobile No.)</b> to start.
                        </td>
                      </tr>
                    ) : (
                      filteredLedgers.map((l) => (
                        <tr key={l._id} className="hover:bg-slate-800/40 transition">
                          <td className="py-3 px-4">
                            <div className="flex items-center gap-2">
                              <span className="font-mono text-[10px] px-1.5 py-0.5 rounded bg-indigo-500/20 text-indigo-300 border border-indigo-500/30">
                                {l.ledgerCode}
                              </span>
                              <span className="font-bold text-white text-sm">{l.ledgerName}</span>
                            </div>
                            {l.defaultMarkas?.length > 0 && (
                              <div className="text-[11px] text-slate-400 mt-0.5">
                                Marks: <span className="text-cyan-300 font-mono">{l.defaultMarkas.join(', ')}</span>
                              </div>
                            )}
                          </td>

                          <td className="py-3 px-4">
                            <div className="space-y-1">
                              {l.mobileNo && l.activationStatus !== 'pending_mobile' ? (
                                <div className="inline-flex items-center gap-1.5 font-mono font-bold text-emerald-300 bg-emerald-950/60 border border-emerald-700/50 px-2.5 py-1 rounded-lg">
                                  <Phone className="w-3.5 h-3.5 text-emerald-400" />
                                  <span>Primary: +91-{l.mobileNo}</span>
                                </div>
                              ) : (
                                <button
                                  type="button"
                                  onClick={() => openEditLedgerModal(l)}
                                  className="inline-flex items-center gap-1.5 font-mono font-bold text-amber-200 bg-amber-950/70 hover:bg-amber-900 border border-amber-600/50 px-2.5 py-1 rounded-lg cursor-pointer"
                                >
                                  <Phone className="w-3.5 h-3.5 text-amber-400" />
                                  <span>⏳ Pending Mobile · Add to Activate</span>
                                </button>
                              )}
                              {Array.isArray(l.secondaryMobileNos) && l.secondaryMobileNos.length > 0 && (
                                <div className="flex flex-wrap gap-1">
                                  {l.secondaryMobileNos.map((sm, idx) => (
                                    <span
                                      key={sm}
                                      className="inline-flex items-center gap-1 font-mono text-[10.5px] text-indigo-200 bg-indigo-950/60 border border-indigo-700/40 px-2 py-0.5 rounded-md"
                                    >
                                      <span>Sec #{idx + 1}: +91-{sm}</span>
                                    </span>
                                  ))}
                                </div>
                              )}
                            </div>
                          </td>

                          <td className="py-3 px-4">
                            {l.hasMultipleLedgersOnSameMobile ? (
                              <div className="p-2 rounded-xl bg-amber-950/60 border border-amber-600/50 text-amber-200 space-y-0.5 max-w-xs">
                                <div className="flex items-center gap-1 font-bold text-[11px] text-amber-300">
                                  <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                                  <span>Same Party: {l.sameMobileLedgerCount} Ledgers share Mobile</span>
                                </div>
                                <div className="text-[10.5px] text-amber-100/90">
                                  Also linked:{' '}
                                  {l.relatedPartyLedgers.map((sib) => `${sib.ledgerName} (${sib.ledgerCode})`).join(', ')}
                                </div>
                                <div className="text-[10.5px] font-mono text-amber-300">
                                  Combined Party Balance: {fmtINR(l.partyCombinedBalance)}{' '}
                                  {l.partyCombinedBalance >= 0 ? 'Dr' : 'Cr'}
                                </div>
                              </div>
                            ) : (
                              <span className="text-[11px] text-slate-500">Single ledger on this mobile</span>
                            )}
                          </td>

                          <td className="py-3 px-4">
                            <button
                              onClick={() => {
                                setTargetMapLedgerId(l._id);
                                setActiveTab('mapping');
                              }}
                              className="px-2.5 py-1 rounded-lg bg-slate-800 hover:bg-indigo-950 border border-slate-700 hover:border-indigo-500 text-cyan-300 font-mono text-xs transition cursor-pointer"
                            >
                              {l.mappedReceiptsCount} Receipt(s) → Map
                            </button>
                          </td>

                          <td className="py-3 px-4 text-right font-mono">
                            <div
                              className={`text-sm font-black ${
                                l.currentBalance > 0
                                  ? 'text-rose-400'
                                  : l.currentBalance < 0
                                  ? 'text-emerald-400'
                                  : 'text-slate-300'
                              }`}
                            >
                              {fmtINR(l.currentBalance)}{' '}
                              <span className="text-[10px]">
                                {l.currentBalance > 0 ? 'Dr (Lena)' : l.currentBalance < 0 ? 'Cr (Dena)' : ''}
                              </span>
                            </div>
                            <div className="text-[10px] text-slate-500">
                              Dr {fmtINR(l.totalDebits)} · Cr {fmtINR(l.totalCredits)}
                            </div>
                          </td>

                          <td className="py-3 px-4 text-right">
                            <div className="inline-flex flex-wrap items-center justify-end gap-1.5">
                              <button
                                onClick={() => {
                                  setVchLedgerId(l._id);
                                  setVchType('PAYMENT_RECEIVED');
                                  setShowVoucherModal(true);
                                }}
                                className="px-2.5 py-1 rounded-lg bg-emerald-600/20 hover:bg-emerald-600/30 border border-emerald-500/40 text-emerald-300 font-bold text-[11px] cursor-pointer"
                              >
                                + Payment
                              </button>
                              <button
                                onClick={() => {
                                  setStatementLedgerId(l._id);
                                  setConsolidatedSameMobile(false);
                                  setActiveTab('statement');
                                }}
                                className="px-2.5 py-1 rounded-lg bg-indigo-600/20 hover:bg-indigo-600/30 border border-indigo-500/40 text-indigo-300 font-bold text-[11px] cursor-pointer"
                              >
                                Khata
                              </button>
                              <button
                                onClick={() => {
                                  setWaTargetLedgerId(l._id);
                                  setWaMode(l.hasMultipleLedgersOnSameMobile ? 'CONSOLIDATED_PARTY' : 'SINGLE_LEDGER');
                                  setActiveTab('whatsapp');
                                }}
                                className="px-2 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700 text-emerald-400 cursor-pointer"
                                title="WhatsApp Statement"
                              >
                                <MessageSquare className="w-3.5 h-3.5" />
                              </button>
                              <button
                                onClick={() => openEditLedgerModal(l)}
                                className="px-2 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-300 cursor-pointer"
                                title="Edit Ledger"
                              >
                                <Edit3 className="w-3.5 h-3.5" />
                              </button>
                              <button
                                onClick={() => handleDeleteLedger(l)}
                                className="px-2 py-1 rounded-lg bg-slate-800 hover:bg-rose-950 border border-slate-700 text-rose-400 cursor-pointer"
                                title="Delete Empty Ledger"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            </div>
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        )}

        {/* ───────────────── TAB 2: TALLY ACCOUNT MASTER & GROUP TREE ───────────────── */}
        {activeTab === 'chart' && (
          <TallyChartOfAccounts
            ledgers={ledgers}
            onRefreshAll={fetchLedgers}
            onActivateOrEditLedger={(l) => {
              const full = ledgers.find((x) => x._id === l._id);
              if (full) openEditLedgerModal(full);
            }}
            onCreateLedgerInGroup={(gid) => openCreateLedgerModal(gid)}
            onBanner={(type, msg) => {
              if (type === 'success') setBannerSuccess(msg);
              else setBannerError(msg);
            }}
          />
        )}

        {/* ───────────────── TAB 3: MAP RECEIPTS TO LEDGER ───────────────── */}
        {activeTab === 'mapping' && (
          <div className="space-y-4">
            {/* Target Ledger & Batch Mapping Bar */}
            <div className="p-4 rounded-2xl bg-indigo-950/35 border border-indigo-700/40 space-y-3">
              <div className="grid grid-cols-1 lg:grid-cols-12 gap-3 items-end">
                <div className="lg:col-span-5">
                  <label className="block text-[11px] font-mono uppercase text-indigo-300 mb-1">
                    Select Target Ledger (Mobile No. Primary)
                  </label>
                  <select
                    value={targetMapLedgerId}
                    onChange={(e) => setTargetMapLedgerId(e.target.value)}
                    className="w-full px-3 py-2.5 rounded-xl bg-slate-950 border border-indigo-600/50 text-xs text-white font-semibold"
                  >
                    <option value="">-- Choose Active Ledger to Map Receipts --</option>
                    {activeLedgers.map((l) => (
                      <option key={l._id} value={l._id}>
                        {l.ledgerName} ({l.ledgerCode}) — 📱 {l.mobileNo}
                        {l.hasMultipleLedgersOnSameMobile ? ` [⚠️ ${l.sameMobileLedgerCount} Same-Mobile Ledgers]` : ''}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="lg:col-span-2">
                  <label className="block text-[11px] font-mono uppercase text-slate-300 mb-1">
                    Optional Rate (₹)
                  </label>
                  <input
                    type="number"
                    value={batchRate}
                    onChange={(e) => setBatchRate(e.target.value)}
                    placeholder="e.g. 24000"
                    className="w-full px-3 py-2.5 rounded-xl bg-slate-950 border border-slate-800 text-xs text-white"
                  />
                </div>

                <div className="lg:col-span-2">
                  <label className="block text-[11px] font-mono uppercase text-slate-300 mb-1">Rate Unit</label>
                  <select
                    value={batchRateUnit}
                    onChange={(e) => setBatchRateUnit(e.target.value as any)}
                    className="w-full px-3 py-2.5 rounded-xl bg-slate-950 border border-slate-800 text-xs text-white"
                  >
                    <option value="CBM">Per CBM</option>
                    <option value="KG">Per KG</option>
                    <option value="CTN">Per Carton</option>
                    <option value="FIXED">Fixed Total</option>
                  </select>
                </div>

                <div className="lg:col-span-3 flex items-center gap-2">
                  <button
                    disabled={mappingBusy || selectedReceiptKeys.size === 0 || !targetMapLedgerId}
                    onClick={() => {
                      const chosen = receiptRows
                        .filter((r) => selectedReceiptKeys.has(r.receiptUniqueKey))
                        .map((r) => ({
                          warehouseReceiptId: r.warehouseReceiptId,
                          warehouse: r.warehouse,
                          receiptNo: r.receiptNo,
                          receiptDate: r.receiptDate,
                          marks: r.marks,
                          quantity: r.quantity,
                          weight: r.weight,
                          volume: r.volume,
                          commodity: r.commodity,
                          container: r.container,
                          rate: batchRate !== '' ? Number(batchRate) : r.suggestedRate,
                          rateUnit: batchRate !== '' ? batchRateUnit : r.suggestedRateUnit,
                        }));
                      handleMapReceipts(chosen);
                    }}
                    className="flex-1 py-2.5 px-3 rounded-xl bg-gradient-to-r from-indigo-600 to-violet-600 hover:from-indigo-500 hover:to-violet-500 text-white text-xs font-bold disabled:opacity-40 transition cursor-pointer"
                  >
                    {mappingBusy ? 'Mapping...' : `Map Selected (${selectedReceiptKeys.size})`}
                  </button>

                  <button
                    type="button"
                    onClick={() => setShowManualMapModal(true)}
                    className="py-2.5 px-3 rounded-xl bg-slate-800 hover:bg-slate-700 border border-slate-700 text-cyan-300 text-xs font-bold cursor-pointer"
                    title="Manually enter & map a unique receipt"
                  >
                    + Manual
                  </button>
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 pt-1 text-xs">
                <label className="inline-flex items-center gap-2 text-slate-300 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={batchSendWa}
                    onChange={(e) => setBatchSendWa(e.target.checked)}
                    className="rounded border-slate-700"
                  />
                  <span>Auto-queue WhatsApp Receipt Mapped notification to Ledger&apos;s Primary Mobile No.</span>
                </label>

                <span className="text-[11px] font-mono text-indigo-300">
                  Unique Key: Warehouse Name + Receipt No. + Date + Marks
                </span>
              </div>
            </div>

            {/* Filters */}
            <div className="flex flex-wrap items-center justify-between gap-3 bg-slate-900/70 border border-slate-800 p-3.5 rounded-2xl">
              <div className="relative flex-1 min-w-[220px]">
                <Search className="w-4 h-4 text-slate-500 absolute left-3 top-2.5" />
                <input
                  type="text"
                  value={mapSearch}
                  onChange={(e) => setMapSearch(e.target.value)}
                  placeholder="Search Receipt No., Warehouse, Marks, Date, Party, Mobile..."
                  className="w-full pl-9 pr-4 py-2 rounded-xl bg-slate-950 border border-slate-800 text-xs text-white"
                />
              </div>

              <div className="flex flex-wrap items-center gap-2 text-xs">
                {(['unmapped', 'mapped', 'all'] as const).map((st) => (
                  <button
                    key={st}
                    onClick={() => setMapStatusFilter(st)}
                    className={`px-3 py-2 rounded-xl font-bold capitalize cursor-pointer ${
                      mapStatusFilter === st
                        ? 'bg-indigo-600 text-white'
                        : 'bg-slate-950 text-slate-400 border border-slate-800'
                    }`}
                  >
                    {st}
                  </button>
                ))}

                <select
                  value={mapWarehouseFilter}
                  onChange={(e) => setMapWarehouseFilter(e.target.value)}
                  className="px-3 py-2 rounded-xl bg-slate-950 border border-slate-800 text-slate-200"
                >
                  <option value="ALL">All Warehouses</option>
                  {receiptWarehouses.map((w) => (
                    <option key={w} value={w}>
                      {w}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            {/* Receipts Table */}
            <div className="bg-slate-900/70 border border-slate-800 rounded-2xl overflow-hidden">
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="bg-slate-950 border-b border-slate-800 text-slate-400 font-mono uppercase text-[11px]">
                      <th className="py-3 px-3 w-9">
                        <input
                          type="checkbox"
                          checked={
                            filteredReceipts.length > 0 &&
                            filteredReceipts.every((r) => selectedReceiptKeys.has(r.receiptUniqueKey))
                          }
                          onChange={(e) => {
                            if (e.target.checked) {
                              setSelectedReceiptKeys(new Set(filteredReceipts.map((r) => r.receiptUniqueKey)));
                            } else {
                              setSelectedReceiptKeys(new Set());
                            }
                          }}
                        />
                      </th>
                      <th className="py-3 px-3">1. Warehouse</th>
                      <th className="py-3 px-3">2. Receipt No.</th>
                      <th className="py-3 px-3">3. Date</th>
                      <th className="py-3 px-3">4. Marks</th>
                      <th className="py-3 px-3">Cargo (CTN / CBM / KG)</th>
                      <th className="py-3 px-3">Mapped Ledger / Auto-Match</th>
                      <th className="py-3 px-3 text-right">Action</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/70">
                    {loadingReceipts ? (
                      <tr>
                        <td colSpan={8} className="py-10 text-center text-slate-400">
                          Loading unique receipts...
                        </td>
                      </tr>
                    ) : filteredReceipts.length === 0 ? (
                      <tr>
                        <td colSpan={8} className="py-10 text-center text-slate-400">
                          No receipts match this filter.
                        </td>
                      </tr>
                    ) : (
                      filteredReceipts.map((r) => {
                        const checked = selectedReceiptKeys.has(r.receiptUniqueKey);
                        return (
                          <tr key={r.receiptUniqueKey} className="hover:bg-slate-800/40">
                            <td className="py-2.5 px-3">
                              <input
                                type="checkbox"
                                checked={checked}
                                onChange={(e) => {
                                  const next = new Set(selectedReceiptKeys);
                                  if (e.target.checked) next.add(r.receiptUniqueKey);
                                  else next.delete(r.receiptUniqueKey);
                                  setSelectedReceiptKeys(next);
                                }}
                              />
                            </td>
                            <td className="py-2.5 px-3 font-semibold text-cyan-300">{r.warehouse}</td>
                            <td className="py-2.5 px-3 font-mono font-bold text-white">#{r.receiptNo}</td>
                            <td className="py-2.5 px-3 font-mono text-slate-300">{r.receiptDate || '—'}</td>
                            <td className="py-2.5 px-3 font-mono text-amber-300 font-semibold">
                              {r.marks || 'NO-MARK'}
                            </td>
                            <td className="py-2.5 px-3 text-slate-300">
                              <div className="font-mono text-[11px]">
                                {r.quantity} CTN · {r.volume} CBM · {r.weight} KG
                              </div>
                              <div className="text-[10.5px] text-slate-400 truncate max-w-[190px]">
                                {r.commodity || r.cargoStatus}
                              </div>
                            </td>
                            <td className="py-2.5 px-3">
                              {r.isMapped && r.mapping ? (
                                <div className="p-2 rounded-xl bg-emerald-950/50 border border-emerald-700/50">
                                  <div className="font-bold text-emerald-300">
                                    {r.mapping.ledgerName} ({r.mapping.ledgerCode})
                                  </div>
                                  <div className="text-[10.5px] font-mono text-slate-300">
                                    📱 +91-{r.mapping.mobileNo}
                                    {r.mapping.totalChargeAmount > 0
                                      ? ` · Bill: ${fmtINR(r.mapping.totalChargeAmount)}`
                                      : ''}
                                  </div>
                                </div>
                              ) : r.suggestedLedger ? (
                                <div className="p-2 rounded-xl bg-indigo-950/50 border border-indigo-600/40 flex items-center justify-between gap-2">
                                  <div>
                                    <span className="text-[10px] text-indigo-300 font-mono block">
                                      ✨ {r.suggestedLedger.matchReason}
                                    </span>
                                    <span className="font-bold text-white">
                                      {r.suggestedLedger.ledgerName} (📱 {r.suggestedLedger.mobileNo})
                                    </span>
                                  </div>
                                  <button
                                    disabled={mappingBusy}
                                    onClick={() =>
                                      handleMapReceipts(
                                        [
                                          {
                                            warehouseReceiptId: r.warehouseReceiptId,
                                            warehouse: r.warehouse,
                                            receiptNo: r.receiptNo,
                                            receiptDate: r.receiptDate,
                                            marks: r.marks,
                                            quantity: r.quantity,
                                            weight: r.weight,
                                            volume: r.volume,
                                            commodity: r.commodity,
                                            container: r.container,
                                            rate: batchRate !== '' ? Number(batchRate) : r.suggestedRate,
                                            rateUnit: batchRate !== '' ? batchRateUnit : r.suggestedRateUnit,
                                          },
                                        ],
                                        r.suggestedLedger!._id
                                      )
                                    }
                                    className="px-2.5 py-1 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white font-bold text-[10.5px] shrink-0 cursor-pointer"
                                  >
                                    1-Click Map
                                  </button>
                                </div>
                              ) : (
                                <span className="text-slate-500 text-[11px]">Unmapped</span>
                              )}
                            </td>
                            <td className="py-2.5 px-3 text-right">
                              {r.isMapped && r.mapping ? (
                                <button
                                  onClick={() => handleUnmapReceipt(r.mapping!._id)}
                                  className="px-2.5 py-1 rounded-lg bg-rose-950/60 hover:bg-rose-900/70 border border-rose-800 text-rose-300 inline-flex items-center gap-1 text-[11px] cursor-pointer"
                                >
                                  <Unlink className="w-3 h-3" />
                                  <span>Unmap</span>
                                </button>
                              ) : (
                                <button
                                  disabled={!targetMapLedgerId || mappingBusy}
                                  onClick={() =>
                                    handleMapReceipts([
                                      {
                                        warehouseReceiptId: r.warehouseReceiptId,
                                        warehouse: r.warehouse,
                                        receiptNo: r.receiptNo,
                                        receiptDate: r.receiptDate,
                                        marks: r.marks,
                                        quantity: r.quantity,
                                        weight: r.weight,
                                        volume: r.volume,
                                        commodity: r.commodity,
                                        container: r.container,
                                        rate: batchRate !== '' ? Number(batchRate) : r.suggestedRate,
                                        rateUnit: batchRate !== '' ? batchRateUnit : r.suggestedRateUnit,
                                      },
                                    ])
                                  }
                                  className="px-2.5 py-1 rounded-lg bg-indigo-600/25 hover:bg-indigo-600/40 border border-indigo-500/40 text-indigo-200 font-bold text-[11px] disabled:opacity-40 cursor-pointer"
                                >
                                  Map →
                                </button>
                              )}
                            </td>
                          </tr>
                        );
                      })
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        )}

        {/* ───────────────── TAB 3: KHATA STATEMENT & PAYMENTS ───────────────── */}
        {activeTab === 'statement' && (
          <div className="space-y-4">
            <div className="p-4 rounded-2xl bg-slate-900/80 border border-slate-800 flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-3 flex-1 min-w-[260px]">
                <select
                  value={statementLedgerId}
                  onChange={(e) => setStatementLedgerId(e.target.value)}
                  className="px-3.5 py-2.5 rounded-xl bg-slate-950 border border-slate-700 text-xs text-white font-semibold min-w-[270px]"
                >
                  <option value="">-- Select Active Ledger --</option>
                  {activeLedgers.map((l) => (
                    <option key={l._id} value={l._id}>
                      {l.ledgerName} ({l.ledgerCode}) — 📱 {l.mobileNo} ({fmtINR(l.currentBalance)}{' '}
                      {l.currentBalance >= 0 ? 'Dr' : 'Cr'})
                    </option>
                  ))}
                </select>

                {statementData?.samePartySummary?.ledgerCount > 1 && (
                  <button
                    onClick={() => setConsolidatedSameMobile(!consolidatedSameMobile)}
                    className={`px-3.5 py-2 rounded-xl text-xs font-bold border flex items-center gap-1.5 transition cursor-pointer ${
                      consolidatedSameMobile
                        ? 'bg-amber-500 text-slate-950 border-amber-400'
                        : 'bg-amber-950/50 text-amber-300 border-amber-600/50 hover:bg-amber-900/50'
                    }`}
                  >
                    <Layers className="w-3.5 h-3.5" />
                    <span>
                      {consolidatedSameMobile
                        ? `Showing Consolidated Party (${statementData.samePartySummary.ledgerCount} Same-Mobile Ledgers)`
                        : `Switch to Consolidated Same-Mobile View (${statementData.samePartySummary.ledgerCount} Ledgers)`}
                    </span>
                  </button>
                )}
              </div>

              <div className="flex items-center gap-2">
                <button
                  onClick={() => {
                    setTallyModalType('SALE');
                    setShowTallyVoucherModal(true);
                  }}
                  className="px-4 py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-bold flex items-center gap-1.5 cursor-pointer"
                >
                  <FileText className="w-4 h-4" />
                  <span>+ Tally Voucher (F4-F9 / Invoice PDF)</span>
                </button>
                <button
                  onClick={() => {
                    setVchLedgerId(statementLedgerId || activeLedgers[0]?._id || '');
                    setVchType('PAYMENT_RECEIVED');
                    setShowVoucherModal(true);
                  }}
                  className="px-4 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold flex items-center gap-1.5 cursor-pointer"
                >
                  <Plus className="w-4 h-4" />
                  <span>+ Record Payment / Voucher</span>
                </button>
              </div>
            </div>

            {statementData?.samePartySummary?.ledgerCount > 1 && (
              <div className="p-3.5 rounded-2xl bg-amber-950/40 border border-amber-600/50 text-xs flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2 text-amber-200">
                  <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0" />
                  <span>
                    <b>Same-Party Multi-Ledger Notice:</b> Mobile{' '}
                    <span className="font-mono font-bold">+91-{statementData.ledger?.mobileNo}</span> links{' '}
                    <b>{statementData.samePartySummary.ledgerCount} ledgers</b>:{' '}
                    {statementData.samePartySummary.ledgers
                      .map((x: any) => `${x.ledgerName} (${fmtINR(x.currentBalance)} ${x.currentBalance >= 0 ? 'Dr' : 'Cr'})`)
                      .join(' • ')}
                  </span>
                </div>
                <span className="font-mono font-bold text-amber-300">
                  Combined Party Net: {fmtINR(statementData.samePartySummary.combinedBalance)}{' '}
                  {statementData.samePartySummary.combinedBalance >= 0 ? 'Dr' : 'Cr'}
                </span>
              </div>
            )}

            <div className="bg-slate-900/70 border border-slate-800 rounded-2xl overflow-hidden">
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="bg-slate-950 border-b border-slate-800 text-slate-400 font-mono uppercase text-[11px]">
                      <th className="py-3 px-4">Date</th>
                      <th className="py-3 px-4">Voucher No.</th>
                      {consolidatedSameMobile && <th className="py-3 px-4">Ledger</th>}
                      <th className="py-3 px-4">Particulars / Narration</th>
                      <th className="py-3 px-4 text-right">Debit (Bill / Dr)</th>
                      <th className="py-3 px-4 text-right">Credit (Paid / Cr)</th>
                      <th className="py-3 px-4 text-right">Running Balance</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/70">
                    {loadingStatement ? (
                      <tr>
                        <td colSpan={7} className="py-10 text-center text-slate-400">
                          Loading statement...
                        </td>
                      </tr>
                    ) : !statementData ? (
                      <tr>
                        <td colSpan={7} className="py-10 text-center text-slate-400">
                          Select a ledger above to view its Khata statement.
                        </td>
                      </tr>
                    ) : (
                      <>
                        <tr className="bg-slate-950/40 font-mono text-slate-300">
                          <td className="py-2.5 px-4">—</td>
                          <td className="py-2.5 px-4">OPENING</td>
                          {consolidatedSameMobile && <td className="py-2.5 px-4">All Linked</td>}
                          <td className="py-2.5 px-4 font-sans font-semibold">Opening Balance</td>
                          <td className="py-2.5 px-4 text-right">—</td>
                          <td className="py-2.5 px-4 text-right">—</td>
                          <td className="py-2.5 px-4 text-right font-bold">
                            {fmtINR(
                              consolidatedSameMobile
                                ? statementData.samePartySummary?.combinedOpening || 0
                                : statementData.ledger?.openingBalance || 0
                            )}
                          </td>
                        </tr>
                        {(statementData.vouchers || []).map((v: any) => (
                          <tr key={v._id} className="hover:bg-slate-800/40">
                            <td className="py-2.5 px-4 font-mono text-slate-300">{v.date}</td>
                            <td className="py-2.5 px-4 font-mono text-indigo-300">{v.voucherNo}</td>
                            {consolidatedSameMobile && (
                              <td className="py-2.5 px-4 font-semibold text-amber-200">{v.ledgerName}</td>
                            )}
                            <td className="py-2.5 px-4 text-slate-200">
                              <div>{v.narration}</div>
                              {v.referenceNo && (
                                <span className="text-[10.5px] font-mono text-slate-400">
                                  Mode: {v.paymentMode} · Ref: {v.referenceNo}
                                </span>
                              )}
                            </td>
                            <td className="py-2.5 px-4 text-right font-mono text-rose-300">
                              {v.debit > 0 ? fmtINR(v.debit) : '—'}
                            </td>
                            <td className="py-2.5 px-4 text-right font-mono text-emerald-300">
                              {v.credit > 0 ? fmtINR(v.credit) : '—'}
                            </td>
                            <td className="py-2.5 px-4 text-right font-mono font-bold text-white">
                              {fmtINR(v.runningBalance)}{' '}
                              <span className="text-[10px] text-slate-400">
                                {v.runningBalance >= 0 ? 'Dr' : 'Cr'}
                              </span>
                            </td>
                          </tr>
                        ))}
                      </>
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        )}

        {/* ───────────────── TAB 5: TALLY REPORTS (DAY BOOK, TRIAL BALANCE, P&L, B/S) ───────────────── */}
        {activeTab === 'reports' && (
          <TallyReportsPanel
            onRefreshAll={fetchLedgers}
            onBanner={(type, msg) => {
              if (type === 'success') setBannerSuccess(msg);
              else setBannerError(msg);
            }}
          />
        )}

        {/* ───────────────── TAB 6: WHATSAPP AUTOMATION ───────────────── */}
        {activeTab === 'whatsapp' && (
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
            {/* Left: How Accounting WhatsApp Automation Works + Bot Status */}
            <div className="lg:col-span-5 space-y-4">
              <div className="p-5 rounded-2xl bg-slate-900/80 border border-slate-800 space-y-3">
                <div className="flex items-center justify-between">
                  <h3 className="font-black text-sm text-white flex items-center gap-2">
                    <QrCode className="w-4 h-4 text-emerald-400" />
                    <span>Local 24/7 WhatsApp Bot Status</span>
                  </h3>
                  <span
                    className={`px-2.5 py-0.5 rounded-full text-[10px] font-mono font-bold ${
                      waBotInfo?.botRunning
                        ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/40'
                        : 'bg-amber-500/20 text-amber-300 border border-amber-500/40'
                    }`}
                  >
                    {waBotInfo?.botRunning ? `ACTIVE (${waBotInfo.botStatus})` : 'BOT STOPPED / WA.ME READY'}
                  </span>
                </div>

                <p className="text-xs text-slate-400 leading-relaxed">
                  Pending Accounting Queue:{' '}
                  <b className="text-white">{waBotInfo?.pendingAccountingQueue?.length || 0} message(s)</b>
                </p>

                <Link
                  href="/whatsapp"
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-emerald-600/20 hover:bg-emerald-600/30 border border-emerald-500/40 text-emerald-300 text-xs font-bold transition"
                >
                  <span>Open WhatsApp QR Scanner &amp; Bot Controller</span>
                  <ArrowRight className="w-3.5 h-3.5" />
                </Link>
              </div>

              <div className="p-5 rounded-2xl bg-indigo-950/30 border border-indigo-800/40 space-y-3 text-xs">
                <h3 className="font-black text-sm text-indigo-200 flex items-center gap-2">
                  <Sparkles className="w-4 h-4 text-indigo-400" />
                  <span>How Accounting WhatsApp Automation Works</span>
                </h3>
                <ol className="space-y-2.5 text-slate-300 list-decimal list-inside">
                  <li>
                    <b>Mobile No. Primary Routing:</b> Every Ledger stores a mandatory Primary Mobile No., so every receipt mapped to that ledger immediately inherits a verified WhatsApp destination.
                  </li>
                  <li>
                    <b>Auto-Trigger on Receipt Mapping &amp; Payment:</b> When you map unique receipts (<span className="font-mono text-indigo-300">Warehouse + Receipt + Date + Marks</span>) or record a payment, the message is queued to <span className="font-mono">whatsapp_notification_queue.json</span> and typed out automatically by your Local WhatsApp QR Bot with anti-ban human pacing.
                  </li>
                  <li>
                    <b>Same-Party Consolidated Statements:</b> When multiple ledgers share the same Mobile No., you can send either a <b>Single-Ledger Statement</b> or a <b>Consolidated Multi-Ledger Party Statement</b> in 1 click!
                  </li>
                </ol>
              </div>
            </div>

            {/* Right: Live Statement / Reminder Composer & Sender */}
            <div className="lg:col-span-7 p-5 rounded-2xl bg-slate-900/80 border border-slate-800 space-y-4">
              <h3 className="font-black text-sm text-white flex items-center gap-2">
                <MessageSquare className="w-4 h-4 text-emerald-400" />
                <span>Send Automated Ledger / Same-Party Statement on WhatsApp</span>
              </h3>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-[11px] font-mono uppercase text-slate-400 mb-1">
                    Select Party Ledger
                  </label>
                  <select
                    value={waTargetLedgerId}
                    onChange={(e) => setWaTargetLedgerId(e.target.value)}
                    className="w-full px-3 py-2.5 rounded-xl bg-slate-950 border border-slate-800 text-xs text-white"
                  >
                    {activeLedgers.map((l) => (
                      <option key={l._id} value={l._id}>
                        {l.ledgerName} ({l.ledgerCode}) — 📱 +91-{l.mobileNo}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block text-[11px] font-mono uppercase text-slate-400 mb-1">
                    Statement Scope
                  </label>
                  <select
                    value={waMode}
                    onChange={(e) => setWaMode(e.target.value as any)}
                    className="w-full px-3 py-2.5 rounded-xl bg-slate-950 border border-slate-800 text-xs text-white"
                  >
                    <option value="SINGLE_LEDGER">Single Ledger Statement</option>
                    <option value="CONSOLIDATED_PARTY">
                      Consolidated Same-Party Statement (All Ledgers on Mobile)
                    </option>
                  </select>
                </div>
              </div>

              {(() => {
                const chosenLedger = ledgers.find((l) => l._id === waTargetLedgerId);
                if (!chosenLedger) return null;
                const allMobs = [
                  { num: chosenLedger.mobileNo, label: `Primary (+91-${chosenLedger.mobileNo})` },
                  ...(chosenLedger.secondaryMobileNos || []).map((sm, i) => ({
                    num: sm,
                    label: `Secondary #${i + 1} (+91-${sm})`,
                  })),
                ];
                return (
                  <div className="p-3 rounded-xl bg-slate-950 border border-slate-800 space-y-2">
                    <span className="block text-[11px] font-mono uppercase text-slate-400">
                      Recipient Mobile Nos. (Primary + Secondary)
                    </span>
                    <div className="flex flex-wrap items-center gap-2.5">
                      {allMobs.map((m) => {
                        const checked = waSelectedMobiles.includes(m.num);
                        return (
                          <label
                            key={m.num}
                            className={`px-3 py-1.5 rounded-lg border text-xs font-mono flex items-center gap-2 cursor-pointer transition ${
                              checked
                                ? 'bg-emerald-950/70 border-emerald-500 text-emerald-200 font-bold'
                                : 'bg-slate-900 border-slate-700 text-slate-400'
                            }`}
                          >
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={(e) => {
                                if (e.target.checked) {
                                  setWaSelectedMobiles((prev) => Array.from(new Set([...prev, m.num])));
                                } else if (waSelectedMobiles.length > 1) {
                                  setWaSelectedMobiles((prev) => prev.filter((x) => x !== m.num));
                                }
                              }}
                            />
                            <span>{m.label}</span>
                          </label>
                        );
                      })}
                    </div>
                  </div>
                );
              })()}

              <div>
                <label className="block text-[11px] font-mono uppercase text-slate-400 mb-1">
                  WhatsApp Message Preview (Editable)
                </label>
                <textarea
                  rows={11}
                  value={waPreviewText}
                  onChange={(e) => setWaPreviewText(e.target.value)}
                  className="w-full p-3.5 rounded-xl bg-slate-950 border border-slate-800 text-xs font-mono text-slate-200 focus:outline-none focus:border-emerald-500"
                />
              </div>

              <div className="flex flex-wrap items-center gap-3">
                <button
                  disabled={waSending || !waTargetLedgerId}
                  onClick={handleQueueWhatsappStatement}
                  className="px-4 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold flex items-center gap-2 disabled:opacity-50 cursor-pointer"
                >
                  <Send className="w-4 h-4" />
                  <span>{waSending ? 'Queueing...' : 'Queue for Local 24/7 Bot Auto-Send'}</span>
                </button>

                {waDirectLinks.length > 0 ? (
                  waDirectLinks.map((lnk) => (
                    <a
                      key={lnk.mobile}
                      href={lnk.url}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="px-3.5 py-2.5 rounded-xl bg-slate-800 hover:bg-slate-700 border border-emerald-600/50 text-emerald-300 text-xs font-bold flex items-center gap-1.5"
                    >
                      <ExternalLink className="w-3.5 h-3.5" />
                      <span>wa.me {lnk.label}</span>
                    </a>
                  ))
                ) : waDirectUrl ? (
                  <a
                    href={waDirectUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="px-4 py-2.5 rounded-xl bg-slate-800 hover:bg-slate-700 border border-emerald-600/50 text-emerald-300 text-xs font-bold flex items-center gap-2"
                  >
                    <ExternalLink className="w-4 h-4" />
                    <span>Instant Send via WhatsApp App / Web (wa.me)</span>
                  </a>
                ) : null}
              </div>
            </div>
          </div>
        )}
      </main>
        </>
      )}

      {/* ───────────────── MODAL: CREATE / EDIT LEDGER (MOBILE PRIMARY + DUPLICATE WARNING) ───────────────── */}
      {showLedgerModal && (
        <div className="fixed inset-0 z-50 bg-slate-950/80 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="w-full max-w-lg bg-slate-900 border border-slate-800 rounded-3xl shadow-2xl overflow-hidden max-h-[92vh] overflow-y-auto">
            <div className="p-5 bg-slate-950 border-b border-slate-800 flex items-center justify-between">
              <div>
                <h3 className="font-black text-base text-white">
                  {editingLedger ? `Edit Ledger (${editingLedger.ledgerCode})` : 'Create Party Ledger (Mobile Primary)'}
                </h3>
                <p className="text-xs text-slate-400">
                  Every ledger requires a Primary Mobile No. Same Mobile across multiple ledgers links them to the same party.
                </p>
              </div>
              <button onClick={() => setShowLedgerModal(false)} className="text-slate-400 hover:text-white">
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleSaveLedger} className="p-6 space-y-4 text-xs">
              {/* Group Hierarchy Selector + Profiling Mode Toggle */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block font-mono uppercase text-amber-300 mb-1 font-bold">
                    Under Tally Group / Sub-Group
                  </label>
                  <select
                    value={formGroupId}
                    onChange={(e) => setFormGroupId(e.target.value)}
                    className="w-full px-3 py-2.5 rounded-xl bg-slate-950 border border-slate-800 text-white"
                  >
                    <option value="">Sundry Debtors (Default)</option>
                    {tallyGroups.map((g) => (
                      <option key={g._id} value={g._id}>
                        {g.pathNames && g.pathNames.length > 0 ? g.pathNames.join(' → ') : g.groupName}
                      </option>
                    ))}
                  </select>
                </div>

                <label className="p-2.5 rounded-xl bg-amber-950/40 border border-amber-700/40 flex items-center gap-2 cursor-pointer self-end">
                  <input
                    type="checkbox"
                    checked={formAllowPendingMobile}
                    onChange={(e) => setFormAllowPendingMobile(e.target.checked)}
                  />
                  <span className="text-[11px] text-amber-200 leading-tight">
                    <b>Profiling Mode:</b> Save without Mobile first (activate later)
                  </span>
                </label>
              </div>

              {/* 1. Primary Mobile No. FIRST */}
              <div>
                <label className="block font-mono uppercase text-emerald-300 mb-1 font-bold">
                  1. Primary Mobile No. {formAllowPendingMobile ? '(Enter to Activate Ledger)' : '(Mandatory to Activate) *'}
                </label>
                <div className="relative">
                  <Phone className="w-4 h-4 text-emerald-400 absolute left-3.5 top-3" />
                  <input
                    type="tel"
                    required={!formAllowPendingMobile}
                    value={formMobile}
                    onChange={(e) => setFormMobile(e.target.value)}
                    placeholder="10-digit Primary WhatsApp / Mobile No. (e.g. 9876543210)"
                    className="w-full pl-10 pr-4 py-2.5 rounded-xl bg-slate-950 border border-emerald-600/50 text-white font-mono text-sm focus:outline-none focus:ring-2 focus:ring-emerald-500"
                  />
                </div>
              </div>

              {/* 2. Multiple Secondary Mobile Nos. */}
              <div className="p-3.5 rounded-2xl bg-slate-950/70 border border-slate-800 space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <div>
                    <span className="font-mono uppercase text-indigo-300 font-bold block">
                      2. Secondary Mobile Nos. (Optional — Add Multiple)
                    </span>
                    <span className="text-[11px] text-slate-400">
                      Add extra numbers for partners, staff, or alternate WhatsApp accounts of this party.
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={() => setFormSecondaries((prev) => [...prev, ''])}
                    className="px-3 py-1.5 rounded-xl bg-indigo-600/25 hover:bg-indigo-600/40 border border-indigo-500/50 text-indigo-200 font-bold text-[11px] flex items-center gap-1 shrink-0 cursor-pointer"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    <span>+ Add Secondary No.</span>
                  </button>
                </div>

                {formSecondaries.length === 0 ? (
                  <p className="text-[11px] text-slate-500 italic">
                    No secondary mobile added yet. Click <b>+ Add Secondary No.</b> to add one or more numbers.
                  </p>
                ) : (
                  <div className="space-y-2">
                    {formSecondaries.map((secVal, idx) => (
                      <div key={idx} className="flex items-center gap-2">
                        <span className="font-mono text-[11px] text-indigo-300 w-16 shrink-0">
                          Sec #{idx + 1}
                        </span>
                        <input
                          type="tel"
                          value={secVal}
                          onChange={(e) => {
                            const val = e.target.value;
                            setFormSecondaries((prev) => prev.map((item, i) => (i === idx ? val : item)));
                          }}
                          placeholder={`Secondary Mobile No. #${idx + 1} (10–15 digits)`}
                          className="flex-1 px-3.5 py-2 rounded-xl bg-slate-900 border border-slate-700 text-white font-mono text-xs focus:outline-none focus:border-indigo-500"
                        />
                        <button
                          type="button"
                          onClick={() =>
                            setFormSecondaries((prev) => prev.filter((_, i) => i !== idx))
                          }
                          className="p-2 rounded-xl bg-rose-950/60 hover:bg-rose-900/70 border border-rose-800/60 text-rose-300 cursor-pointer"
                          title="Remove secondary mobile"
                        >
                          <X className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* LIVE SAME-MOBILE MULTI-LEDGER WARNING */}
              {mobileDupCheck.hasSameMobile && (
                <div className="p-4 rounded-2xl bg-amber-950/80 border-2 border-amber-500 text-amber-100 space-y-2.5">
                  <div className="flex items-start gap-2.5">
                    <AlertTriangle className="w-5 h-5 text-amber-400 shrink-0 mt-0.5" />
                    <div>
                      <div className="font-black text-amber-300 text-xs uppercase">
                        Same-Party Warning: Mobile No. Already Used in {mobileDupCheck.relatedLedgers.length} Ledger(s)
                      </div>
                      <p className="text-[11px] text-amber-100/90 mt-0.5">
                        Using the same Mobile No. for multiple ledgers is <b>allowed</b>, and all ledgers below will be linked as the <b>Same Party</b>:
                      </p>
                    </div>
                  </div>

                  <div className="bg-slate-950/70 rounded-xl p-2.5 space-y-1 font-mono text-[11px]">
                    {mobileDupCheck.relatedLedgers.map((rl) => (
                      <div key={rl._id} className="flex items-center justify-between gap-2">
                        <span className="text-white">
                          • {rl.ledgerName} ({rl.ledgerCode})
                          {rl.matchedMobiles && rl.matchedMobiles.length > 0 && (
                            <span className="text-amber-300 ml-1.5">
                              [📱 {rl.matchedMobiles.join(', ')}]
                            </span>
                          )}
                        </span>
                        <span className="text-amber-300 shrink-0">
                          {fmtINR(rl.currentBalance)} {rl.currentBalance >= 0 ? 'Dr' : 'Cr'}
                        </span>
                      </div>
                    ))}
                  </div>

                  <label className="flex items-center gap-2 pt-1 cursor-pointer font-bold text-amber-200">
                    <input
                      type="checkbox"
                      checked={mobileDupCheck.acknowledged}
                      onChange={(e) =>
                        setMobileDupCheck((prev) => ({ ...prev, acknowledged: e.target.checked }))
                      }
                      className="w-4 h-4 rounded"
                    />
                    <span>Yes, allow same Mobile No. and link this ledger to the same party</span>
                  </label>
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block font-mono uppercase text-slate-300 mb-1">Ledger Name *</label>
                  <input
                    type="text"
                    required
                    value={formLedgerName}
                    onChange={(e) => setFormLedgerName(e.target.value)}
                    placeholder="e.g. RK Plastics - Yiwu"
                    className="w-full px-3.5 py-2.5 rounded-xl bg-slate-950 border border-slate-800 text-white"
                  />
                </div>

                <div>
                  <label className="block font-mono uppercase text-slate-300 mb-1">
                    Master Party Name (Optional)
                  </label>
                  <input
                    type="text"
                    value={formPartyName}
                    onChange={(e) => setFormPartyName(e.target.value)}
                    placeholder="e.g. Ramesh Kumar"
                    className="w-full px-3.5 py-2.5 rounded-xl bg-slate-950 border border-slate-800 text-white"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block font-mono uppercase text-slate-300 mb-1">
                    Default Marks (Comma-separated)
                  </label>
                  <input
                    type="text"
                    value={formMarkas}
                    onChange={(e) => setFormMarkas(e.target.value)}
                    placeholder="e.g. RK-01, RK-DELHI"
                    className="w-full px-3.5 py-2.5 rounded-xl bg-slate-950 border border-slate-800 text-white font-mono"
                  />
                </div>

                <div>
                  <label className="block font-mono uppercase text-slate-300 mb-1">GSTIN (Optional)</label>
                  <input
                    type="text"
                    value={formGstin}
                    onChange={(e) => setFormGstin(e.target.value)}
                    placeholder="Optional GSTIN"
                    className="w-full px-3.5 py-2.5 rounded-xl bg-slate-950 border border-slate-800 text-white font-mono uppercase"
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block font-mono uppercase text-slate-300 mb-1">Opening Balance (₹)</label>
                  <input
                    type="number"
                    value={formOpening}
                    onChange={(e) => setFormOpening(e.target.value)}
                    className="w-full px-3.5 py-2.5 rounded-xl bg-slate-950 border border-slate-800 text-white font-mono"
                  />
                </div>
                <div>
                  <label className="block font-mono uppercase text-slate-300 mb-1">Balance Type</label>
                  <select
                    value={formOpeningType}
                    onChange={(e) => setFormOpeningType(e.target.value as 'DR' | 'CR')}
                    className="w-full px-3.5 py-2.5 rounded-xl bg-slate-950 border border-slate-800 text-white"
                  >
                    <option value="DR">Receivable / Lena (Dr)</option>
                    <option value="CR">Advance / Payable (Cr)</option>
                  </select>
                </div>
              </div>

              <div>
                <label className="block font-mono uppercase text-slate-300 mb-1">
                  WhatsApp Contact Title (Optional — if saved in WhatsApp Web)
                </label>
                <input
                  type="text"
                  value={formWaChatKey}
                  onChange={(e) => setFormWaChatKey(e.target.value)}
                  placeholder="Leave blank to search by Mobile No. automatically"
                  className="w-full px-3.5 py-2.5 rounded-xl bg-slate-950 border border-slate-800 text-white"
                />
              </div>

              <label className="flex items-center gap-2 text-slate-300 cursor-pointer">
                <input
                  type="checkbox"
                  checked={formWaAuto}
                  onChange={(e) => setFormWaAuto(e.target.checked)}
                />
                <span>Enable automatic WhatsApp alerts when receipts or payments are posted</span>
              </label>

              <div className="pt-2 flex items-center justify-end gap-2.5">
                <button
                  type="button"
                  onClick={() => setShowLedgerModal(false)}
                  className="px-4 py-2.5 rounded-xl bg-slate-800 text-slate-300 font-semibold cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={savingLedger || (mobileDupCheck.hasSameMobile && !mobileDupCheck.acknowledged)}
                  className="px-5 py-2.5 rounded-xl bg-gradient-to-r from-indigo-600 to-violet-600 text-white font-bold disabled:opacity-40 cursor-pointer"
                >
                  {savingLedger ? 'Saving...' : editingLedger ? 'Update Ledger' : 'Create Ledger'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ───────────────── MODAL: MANUAL UNIQUE RECEIPT ENTRY + MAP ───────────────── */}
      {showManualMapModal && (
        <div className="fixed inset-0 z-50 bg-slate-950/80 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="w-full max-w-lg bg-slate-900 border border-slate-800 rounded-3xl shadow-2xl overflow-hidden">
            <div className="p-5 bg-slate-950 border-b border-slate-800 flex items-center justify-between">
              <div>
                <h3 className="font-black text-base text-white">Map Unique Receipt to Ledger</h3>
                <p className="text-[11px] text-indigo-300 font-mono">
                  Unique Key: Warehouse Name + Receipt No. + Date + Marks
                </p>
              </div>
              <button onClick={() => setShowManualMapModal(false)} className="text-slate-400 hover:text-white">
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleManualReceiptMapSubmit} className="p-6 space-y-3.5 text-xs">
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block font-mono uppercase text-cyan-300 mb-1">1. Warehouse Name *</label>
                  <input
                    type="text"
                    required
                    value={manualWh}
                    onChange={(e) => setManualWh(e.target.value)}
                    placeholder="e.g. Yiwu / Guangzhou"
                    className="w-full px-3 py-2.5 rounded-xl bg-slate-950 border border-slate-800 text-white"
                  />
                </div>
                <div>
                  <label className="block font-mono uppercase text-cyan-300 mb-1">2. Receipt No. *</label>
                  <input
                    type="text"
                    required
                    value={manualRecNo}
                    onChange={(e) => setManualRecNo(e.target.value)}
                    placeholder="e.g. 26120501"
                    className="w-full px-3 py-2.5 rounded-xl bg-slate-950 border border-slate-800 text-white font-mono"
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block font-mono uppercase text-cyan-300 mb-1">3. Receipt Date *</label>
                  <input
                    type="date"
                    required
                    value={manualDate}
                    onChange={(e) => setManualDate(e.target.value)}
                    className="w-full px-3 py-2.5 rounded-xl bg-slate-950 border border-slate-800 text-white font-mono"
                  />
                </div>
                <div>
                  <label className="block font-mono uppercase text-amber-300 mb-1">4. Marks *</label>
                  <input
                    type="text"
                    required
                    value={manualMarks}
                    onChange={(e) => setManualMarks(e.target.value)}
                    placeholder="e.g. RK-01"
                    className="w-full px-3 py-2.5 rounded-xl bg-slate-950 border border-slate-800 text-white font-mono"
                  />
                </div>
              </div>

              <div className="grid grid-cols-3 gap-2.5">
                <div>
                  <label className="block font-mono uppercase text-slate-400 mb-1">Cartons</label>
                  <input
                    type="number"
                    value={manualQty}
                    onChange={(e) => setManualQty(e.target.value)}
                    className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-slate-800 text-white"
                  />
                </div>
                <div>
                  <label className="block font-mono uppercase text-slate-400 mb-1">CBM</label>
                  <input
                    type="number"
                    step="0.001"
                    value={manualCbm}
                    onChange={(e) => setManualCbm(e.target.value)}
                    className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-slate-800 text-white"
                  />
                </div>
                <div>
                  <label className="block font-mono uppercase text-slate-400 mb-1">Weight (KG)</label>
                  <input
                    type="number"
                    step="0.01"
                    value={manualKg}
                    onChange={(e) => setManualKg(e.target.value)}
                    className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-slate-800 text-white"
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block font-mono uppercase text-slate-400 mb-1">Rate (₹)</label>
                  <input
                    type="number"
                    value={manualRate}
                    onChange={(e) => setManualRate(e.target.value)}
                    placeholder="Optional rate"
                    className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-slate-800 text-white"
                  />
                </div>
                <div>
                  <label className="block font-mono uppercase text-slate-400 mb-1">Rate Basis</label>
                  <select
                    value={manualRateUnit}
                    onChange={(e) => setManualRateUnit(e.target.value as any)}
                    className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-slate-800 text-white"
                  >
                    <option value="CBM">Per CBM</option>
                    <option value="KG">Per KG</option>
                    <option value="CTN">Per Carton</option>
                    <option value="FIXED">Fixed Amount</option>
                  </select>
                </div>
              </div>

              <div className="pt-2 flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setShowManualMapModal(false)}
                  className="px-4 py-2 rounded-xl bg-slate-800 text-slate-300 cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={mappingBusy}
                  className="px-5 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white font-bold cursor-pointer"
                >
                  Map Receipt to Selected Ledger
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ───────────────── MODAL: RECORD PAYMENT / VOUCHER ───────────────── */}
      {showVoucherModal && (
        <div className="fixed inset-0 z-50 bg-slate-950/80 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="w-full max-w-md bg-slate-900 border border-slate-800 rounded-3xl shadow-2xl overflow-hidden">
            <div className="p-5 bg-slate-950 border-b border-slate-800 flex items-center justify-between">
              <h3 className="font-black text-base text-white">Record Payment / Ledger Voucher</h3>
              <button onClick={() => setShowVoucherModal(false)} className="text-slate-400 hover:text-white">
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleCreateVoucher} className="p-6 space-y-3.5 text-xs">
              <div>
                <label className="block font-mono uppercase text-slate-300 mb-1">Ledger *</label>
                <select
                  required
                  value={vchLedgerId}
                  onChange={(e) => setVchLedgerId(e.target.value)}
                  className="w-full px-3 py-2.5 rounded-xl bg-slate-950 border border-slate-800 text-white"
                >
                  <option value="">-- Select Ledger --</option>
                  {ledgers.map((l) => (
                    <option key={l._id} value={l._id}>
                      {l.ledgerName} ({l.ledgerCode}) — 📱 {l.mobileNo}
                    </option>
                  ))}
                </select>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block font-mono uppercase text-slate-300 mb-1">Voucher Type</label>
                  <select
                    value={vchType}
                    onChange={(e) => setVchType(e.target.value as any)}
                    className="w-full px-3 py-2.5 rounded-xl bg-slate-950 border border-slate-800 text-white"
                  >
                    <option value="PAYMENT_RECEIVED">Payment Received (Cr)</option>
                    <option value="JOURNAL_DEBIT">Debit Charge (Dr)</option>
                    <option value="JOURNAL_CREDIT">Discount / Credit Note (Cr)</option>
                    <option value="PAYMENT_PAID">Payment Paid / Refund (Dr)</option>
                  </select>
                </div>

                <div>
                  <label className="block font-mono uppercase text-slate-300 mb-1">Amount (₹) *</label>
                  <input
                    type="number"
                    required
                    min="1"
                    step="0.01"
                    value={vchAmount}
                    onChange={(e) => setVchAmount(e.target.value)}
                    placeholder="e.g. 50000"
                    className="w-full px-3 py-2.5 rounded-xl bg-slate-950 border border-slate-800 text-white font-mono"
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block font-mono uppercase text-slate-300 mb-1">Mode</label>
                  <select
                    value={vchMode}
                    onChange={(e) => setVchMode(e.target.value as any)}
                    className="w-full px-3 py-2.5 rounded-xl bg-slate-950 border border-slate-800 text-white"
                  >
                    <option value="UPI">UPI</option>
                    <option value="NEFT_RTGS">NEFT / RTGS</option>
                    <option value="BANK">Bank Transfer</option>
                    <option value="CASH">Cash</option>
                    <option value="CHEQUE">Cheque</option>
                    <option value="OTHER">Other</option>
                  </select>
                </div>
                <div>
                  <label className="block font-mono uppercase text-slate-300 mb-1">Date</label>
                  <input
                    type="date"
                    value={vchDate}
                    onChange={(e) => setVchDate(e.target.value)}
                    className="w-full px-3 py-2.5 rounded-xl bg-slate-950 border border-slate-800 text-white font-mono"
                  />
                </div>
              </div>

              <div>
                <label className="block font-mono uppercase text-slate-300 mb-1">UTR / Reference No.</label>
                <input
                  type="text"
                  value={vchRef}
                  onChange={(e) => setVchRef(e.target.value)}
                  placeholder="Optional UTR / Cheque / Ref"
                  className="w-full px-3 py-2.5 rounded-xl bg-slate-950 border border-slate-800 text-white font-mono"
                />
              </div>

              <div>
                <label className="block font-mono uppercase text-slate-300 mb-1">Narration / Remarks</label>
                <input
                  type="text"
                  value={vchNarration}
                  onChange={(e) => setVchNarration(e.target.value)}
                  placeholder="Optional remarks"
                  className="w-full px-3 py-2.5 rounded-xl bg-slate-950 border border-slate-800 text-white"
                />
              </div>

              <label className="flex items-center gap-2 text-slate-300 cursor-pointer">
                <input
                  type="checkbox"
                  checked={vchSendWa}
                  onChange={(e) => setVchSendWa(e.target.checked)}
                />
                <span>Send WhatsApp confirmation to Party&apos;s Primary Mobile No.</span>
              </label>

              <div className="pt-2 flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setShowVoucherModal(false)}
                  className="px-4 py-2 rounded-xl bg-slate-800 text-slate-300 cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={savingVoucher}
                  className="px-5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-bold cursor-pointer"
                >
                  {savingVoucher ? 'Saving...' : 'Save Voucher'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      <TallyVoucherModal
        isOpen={showTallyVoucherModal}
        initialType={tallyModalType}
        initialLedgerId={statementLedgerId}
        activeLedgers={activeLedgers}
        onClose={() => setShowTallyVoucherModal(false)}
        onSaved={async () => {
          await fetchLedgers();
          if (activeTab === 'statement') await fetchStatement();
        }}
        onBanner={(type, msg) => {
          if (type === 'success') setBannerSuccess(msg);
          else setBannerError(msg);
        }}
      />

      <ChangePasswordModal
        isOpen={showPasswordModal}
        onClose={() => setShowPasswordModal(false)}
        currentRole={currentUser?.role}
      />
    </div>
  );
}
