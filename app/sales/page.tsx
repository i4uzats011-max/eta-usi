'use client';

import React, { useState, useEffect, useMemo, useRef } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import * as XLSX from 'xlsx';
import {
  FileSpreadsheet,
  Users,
  Search,
  Filter,
  RefreshCw,
  LogOut,
  Download,
  AlertTriangle,
  MessageSquare,
  Truck,
  PauseCircle,
  RotateCcw,
  CheckCircle2,
  Calendar,
  Warehouse,
  Boxes,
  Lock,
  Save,
  Check,
  ChevronDown,
  Info,
  Clock,
  Sparkles,
  Bell,
  X,
  Tag,
  Copy,
  Bot,
  ExternalLink,
  Scale,
} from 'lucide-react';
import SalesWhatsAppChat from '@/components/SalesWhatsAppChat';
import SalesDiscrepancyModal from '@/components/SalesDiscrepancyModal';
import SalesHoldModal from '@/components/SalesHoldModal';
import SalesTeamMaster from '@/components/SalesTeamMaster';
import SalesDatePickerCalendar from '@/components/SalesDatePickerCalendar';
import SearchableContainerSelect from '@/components/SearchableContainerSelect';
import SalesExceptionReport from '@/components/SalesExceptionReport';
import SalesHeadAlertsAndHoldPanel from '@/components/SalesHeadAlertsAndHoldPanel';
import CustomerQueriesManager from '@/components/CustomerQueriesManager';
import PartyProfilePanel from '@/components/PartyProfilePanel';
import RemarkTagsStrip from '@/components/RemarkTagsStrip';
import SundayKiteCodeBadge from '@/components/SundayKiteCodeBadge';
import { decodeSundayKiteContainer, encodeSundayKiteContainer } from '@/lib/sundayKiteContainer';
import { parseMetricNumber } from '@/lib/metricUtils';
import { clearMobileSession, verifyOrRestoreAuthSession } from '@/lib/mobileBridge';

async function parseJsonResponseSafe(res: Response): Promise<any> {
  const text = await res.text();
  const trimmed = text.trim();
  if (!trimmed) return {};
  if (trimmed.startsWith('<')) {
    throw new Error(
      res.status === 504
        ? 'China Warehouse sync timed out waiting on gateway — check loaded records in 10s.'
        : `Server returned HTTP ${res.status} (non-JSON response).`
    );
  }
  try {
    return JSON.parse(trimmed);
  } catch {
    throw new Error(`Invalid JSON response (HTTP ${res.status})`);
  }
}

export default function SalesPortalPage() {
  const router = useRouter();

  // Current User Session State
  const [currentUser, setCurrentUser] = useState<{
    username: string;
    role: string;
    name?: string;
  } | null>(null);
  const [authChecking, setAuthChecking] = useState(true);
  const [accessDenied, setAccessDenied] = useState(false);

  // Active Tab: 'sheet' | 'team' | 'mismatch' | 'queries' | 'alerts_hold'
  const [activeTab, setActiveTab] = useState<'sheet' | 'team' | 'mismatch' | 'queries' | 'alerts_hold'>('sheet');
  const [mismatchBadgeCount, setMismatchBadgeCount] = useState<number>(0);
  const [pendingQueriesCount, setPendingQueriesCount] = useState<number>(0);
  const [showLogoutConfirm, setShowLogoutConfirm] = useState(false);

  // Filter & Selection Bar State (NO PRELOAD)
  const [mode, setMode] = useState<'warehouse_date' | 'container' | 'marka'>('warehouse_date');
  const [selectedWarehouses, setSelectedWarehouses] = useState<string[]>([]);
  const [selectedDates, setSelectedDates] = useState<string[]>([]);
  const [selectedContainers, setSelectedContainers] = useState<string[]>([]);
  const [markaQuery, setMarkaQuery] = useState('');
  const [salesPersonFilter, setSalesPersonFilter] = useState('ALL');

  // Options from backend
  const [warehouses, setWarehouses] = useState<string[]>([]);
  const [dates, setDates] = useState<string[]>([]);
  const [containers, setContainers] = useState<any[]>([]);
  const [salesTeam, setSalesTeam] = useState<any[]>([]);
  const [markas, setMarkas] = useState<string[]>([]);
  const [containerSearch, setContainerSearch] = useState('');
  const [containerViewMode, setContainerViewMode] = useState<'directory' | 'sheet'>('directory');
  const [loadingOptions, setLoadingOptions] = useState(true);

  // Grid Data (Loaded On Demand ONLY)
  const [receipts, setReceipts] = useState<any[]>([]);
  const [loadingData, setLoadingData] = useState(false);
  const [hasLoadedOnce, setHasLoadedOnce] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [mobileReceiptsView, setMobileReceiptsView] = useState<'cards' | 'table'>('cards');

  // Notifications State (Receipt-wise on login)
  const [notifications, setNotifications] = useState<any[]>([]);
  const [unreadCount, setUnreadCount] = useState(0);
  const [showNotifications, setShowNotifications] = useState(false);
  const notifRef = useRef<HTMLDivElement>(null);

  // Inline Edits Tracking
  const [savingCells, setSavingCells] = useState<Record<string, boolean>>({});
  const [savedSuccessCells, setSavedSuccessCells] = useState<Record<string, boolean>>({});
  const [sheetEdits, setSheetEdits] = useState<Record<string, { receipt: string; warehouse: string; rate?: string; salesPerson?: string; salesPersonUsername?: string; remarks?: string }>>({});
  const [isSavingAll, setIsSavingAll] = useState<boolean>(false);
  const [autoFillingRemarks, setAutoFillingRemarks] = useState<boolean>(false);
  const [saveAllStatusMsg, setSaveAllStatusMsg] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  // Modals State
  const [chatModalOpen, setChatModalOpen] = useState(false);
  const [chatReceiptNo, setChatReceiptNo] = useState<string | undefined>(undefined);
  const [chatContainerNo, setChatContainerNo] = useState<string | undefined>(undefined);
  const [chatPartnerName, setChatPartnerName] = useState<string | undefined>(undefined);

  const [discrepancyModalOpen, setDiscrepancyModalOpen] = useState(false);
  const [discrepancyTarget, setDiscrepancyTarget] = useState<any | null>(null);

  const [holdModalOpen, setHoldModalOpen] = useState(false);
  const [holdTarget, setHoldTarget] = useState<any | null>(null);
  const [togglingLoadingHold, setTogglingLoadingHold] = useState<Record<string, boolean>>({});

  const handleToggleLoadingHold = async (row: any) => {
    const rNo = String(row.receipt || '').trim();
    if (!rNo || togglingLoadingHold[rNo]) return;
    const currentlyHeld = Boolean(row.loadingHold);
    setTogglingLoadingHold((prev) => ({ ...prev, [rNo]: true }));
    try {
      const res = await fetch('/api/sales/alerts-and-hold', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: currentlyHeld ? 'release_receipt' : 'hold_receipt',
          receipt: rNo,
          reason: currentlyHeld ? 'Released from Sales Head sheet' : 'Loading Hold from Sales Head sheet',
        }),
      });
      const data = await parseJsonResponseSafe(res);
      if (!res.ok || !data?.success) {
        alert(data?.error || 'Could not toggle Loading Hold');
        return;
      }
      setReceipts((prev) =>
        prev.map((item) =>
          item.receipt === rNo
            ? {
                ...item,
                loadingHold: !currentlyHeld,
                loadingHoldBy: !currentlyHeld ? (currentUser?.username || 'Sales Head') : item.loadingHoldBy,
                loadingHoldByRole: !currentlyHeld ? (currentUser?.role || 'sales_head') : item.loadingHoldByRole,
              }
            : item
        )
      );
    } catch (e: any) {
      alert(e?.message || 'Network error while updating Loading Hold');
    } finally {
      setTogglingLoadingHold((prev) => ({ ...prev, [rNo]: false }));
    }
  };
  const [activeFlagInfo, setActiveFlagInfo] = useState<{
    row: any;
    tab: 'location' | 'risk' | 'bis' | 'movement' | 'all' | 'present' | 'history';
  } | null>(null);

  // Exclusive Sales Head Conversational AI Advisor (Rates, History Timeline, Receipt/Container, Packing Check & Online Search)
  const [aiAdvisorOpen, setAiAdvisorOpen] = useState(false);
  const [aiAdvisorQuery, setAiAdvisorQuery] = useState('');
  const [aiAdvisorHsn, setAiAdvisorHsn] = useState('');
  const [aiAdvisorDate, setAiAdvisorDate] = useState('');
  const [aiAdvisorLoading, setAiAdvisorLoading] = useState(false);
  const [aiAdvisorResult, setAiAdvisorResult] = useState<any | null>(null);
  const [aiAdvisorError, setAiAdvisorError] = useState<string | null>(null);
  const [aiAdvisorMessages, setAiAdvisorMessages] = useState<Array<{
    id: string;
    role: 'user' | 'assistant';
    text: string;
    result?: any;
  }>>([]);

  const handleAskCustomsAi = async (overrideQuery?: string, overrideHsn?: string) => {
    const q = (overrideQuery ?? aiAdvisorQuery).trim();
    const hsn = (overrideHsn ?? aiAdvisorHsn).trim();
    if (!q && !hsn) return;
    setAiAdvisorMessages((prev) => [
      ...prev.slice(-14),
      { id: `u_${Date.now()}`, role: 'user', text: q },
    ]);
    if (!overrideQuery) setAiAdvisorQuery('');
    setAiAdvisorLoading(true);
    setAiAdvisorError(null);
    try {
      const res = await fetch('/api/sales/customs-ai', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          query: q || `Check HSN ${hsn}`,
          hsnCode: hsn,
          referenceDate: aiAdvisorDate.trim() || undefined,
          history: aiAdvisorMessages.slice(-6).map((m) => ({ role: m.role, content: m.text })),
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to consult Sales Head AI');
      setAiAdvisorResult(data);
      setAiAdvisorMessages((prev) => [
        ...prev,
        { id: `a_${Date.now()}`, role: 'assistant', text: data.answer || 'Analysis ready.', result: data },
      ]);
    } catch (err: any) {
      setAiAdvisorError(err?.message || 'Error querying Sales Head AI');
    } finally {
      setAiAdvisorLoading(false);
    }
  };

  // Close notifications on outside click
  useEffect(() => {
    function handleClickOutside(event: MouseEvent) {
      if (notifRef.current && !notifRef.current.contains(event.target as Node)) {
        setShowNotifications(false);
      }
    }
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);

  // Check auth session
  useEffect(() => {
    async function checkAuth() {
      try {
        const data = await verifyOrRestoreAuthSession();
        if (data.authenticated) {
          // STRICT POLICY: Sales Head can ONLY be accessed by Developer Admin or Sales Head/Executive!
          // Super Admin ('admin') CANNOT access Sales Head!
          if (data.role === 'admin' || (!['developer', 'sales_head', 'sales_person'].includes(data.role || ''))) {
            setAccessDenied(true);
            setAuthChecking(false);
            return;
          }
          setCurrentUser({
            username: data.username || 'sales_user',
            role: data.role || 'sales_head',
            name: data.name || data.username || 'Sales Head',
          });
        } else {
          router.push('/sales/login');
          return;
        }
      } catch (e) {
        console.error('Auth check error:', e);
      } finally {
        setAuthChecking(false);
      }
    }
    checkAuth();
  }, [router]);

  // Fetch notifications on login (receipt-wise communications)
  const fetchNotifications = async () => {
    try {
      const res = await fetch('/api/sales/notifications');
      const data = await res.json();
      if (data.success && Array.isArray(data.notifications)) {
        setNotifications(data.notifications);
        setUnreadCount(data.totalUnread || 0);
      }
    } catch (e) {
      console.error('Failed to load notifications:', e);
    }
  };

  useEffect(() => {
    fetchNotifications();
    const interval = setInterval(() => {
      if (document.visibilityState === 'visible') fetchNotifications();
    }, 45000);
    return () => clearInterval(interval);
  }, []);

  // Fetch lightweight summary count of discrepancies for Sales Head Exception Report badge
  const fetchMismatchBadge = async () => {
    try {
      const res = await fetch('/api/sales/exception-report?summaryOnly=1');
      if (res.ok) {
        const data = await res.json();
        if (data.success && data.summary) {
          setMismatchBadgeCount(data.summary.totalMismatches || 0);
        }
      }
    } catch (e) {
      // non-blocking
    }
  };

  // Fetch lightweight count of customer queries for badge
  const fetchQueriesBadge = async () => {
    try {
      const res = await fetch('/api/admin/tracking-queries?badgeOnly=1');
      if (res.ok) {
        const data = await res.json();
        if (data.success && typeof data.pendingCount === 'number') {
          setPendingQueriesCount(data.pendingCount);
        } else if (data.success && Array.isArray(data.queries)) {
          const pending = data.queries.filter((q: any) => q.status === 'Pending').length;
          setPendingQueriesCount(pending);
        }
      }
    } catch (e) {
      // non-blocking
    }
  };

  useEffect(() => {
    fetchMismatchBadge();
    fetchQueriesBadge();
    const interval = setInterval(() => {
      if (document.visibilityState === 'visible') {
        fetchMismatchBadge();
        fetchQueriesBadge();
      }
    }, 90000);
    return () => clearInterval(interval);
  }, []);

  // Load lightweight dropdown options on mount
  const fetchOptions = async (whs?: string[]) => {
    try {
      setLoadingOptions(true);
      const whParam = whs && whs.length > 0 ? `?warehouse=${encodeURIComponent(whs.join(','))}` : '';
      const res = await fetch(`/api/sales/options${whParam}`);
      const data = await res.json();
      if (data.success) {
        if (!whs || whs.length === 0) {
          setWarehouses(data.warehouses || []);
          if (data.warehouses && data.warehouses.length > 0 && selectedWarehouses.length === 0) {
            setSelectedWarehouses([data.warehouses[0]]);
          }
        }
        setDates(data.dates || []);
        setContainers(data.containers || []);
        if (data.markas) setMarkas(data.markas || []);
        setSalesTeam(data.salesTeam || []);
      }
    } catch (e) {
      console.error('Failed to fetch options:', e);
    } finally {
      setLoadingOptions(false);
    }
  };

  useEffect(() => {
    fetchOptions();
  }, []);

  const handleWarehouseToggle = (wh: string) => {
    let next: string[];
    if (wh === 'ALL') {
      next = ['ALL'];
    } else {
      const cleaned = selectedWarehouses.filter((w) => w !== 'ALL');
      if (cleaned.includes(wh)) {
        next = cleaned.filter((w) => w !== wh);
      } else {
        next = [...cleaned, wh];
      }
    }
    setSelectedWarehouses(next);
    fetchOptions(next);
  };

  // LOAD DATA ON-DEMAND (Never preloaded)
  const executeLoadData = async (
    customMode?: 'warehouse_date' | 'container' | 'marka',
    customDates?: string[],
    customContainers?: string[],
    customMarka?: string
  ) => {
    const activeM = customMode || mode;
    const activeDates = customDates !== undefined ? customDates : selectedDates;
    const activeContainers = customContainers !== undefined ? customContainers : selectedContainers;
    const activeMarka = customMarka !== undefined ? customMarka : markaQuery;

    if (activeM === 'warehouse_date' && (selectedWarehouses.length === 0 || activeDates.length === 0)) {
      return;
    }
    if (activeM === 'container' && activeContainers.length === 0) {
      return;
    }
    if (activeM === 'marka' && !activeMarka.trim()) {
      return;
    }

    setLoadingData(true);
    try {
      let url = `/api/sales/receipts?mode=${activeM}`;
      if (activeM === 'warehouse_date') {
        url += `&warehouses=${encodeURIComponent(selectedWarehouses.join(','))}&dates=${encodeURIComponent(activeDates.join(','))}`;
      } else if (activeM === 'container') {
        url += `&containers=${encodeURIComponent(activeContainers.join(','))}`;
      } else if (activeM === 'marka') {
        url += `&marka=${encodeURIComponent(activeMarka.trim())}`;
      }

      if (salesPersonFilter && salesPersonFilter !== 'ALL') {
        url += `&salesPerson=${encodeURIComponent(salesPersonFilter)}`;
      }

      const res = await fetch(url);
      const data = await parseJsonResponseSafe(res);
      if (res.ok && data.success && Array.isArray(data.receipts)) {
        setReceipts(data.receipts);
        setHasLoadedOnce(true);
      }
    } catch (e) {
      console.error('Failed to load receipts:', e);
    } finally {
      setLoadingData(false);
    }
  };

  // Auto-load triggers when user selects dates or containers
  const handleDatesChange = (newDates: string[]) => {
    setSelectedDates(newDates);
    if (newDates.length > 0 && selectedWarehouses.length > 0) {
      executeLoadData('warehouse_date', newDates, undefined, undefined);
    }
  };

  const handleContainersChange = (newContainers: string[]) => {
    setSelectedContainers(newContainers);
    if (newContainers.length > 0) {
      setContainerViewMode('sheet');
      executeLoadData('container', undefined, newContainers, undefined);
    } else {
      setReceipts([]);
      setHasLoadedOnce(false);
      setContainerViewMode('directory');
    }
  };

  const handleSelectContainerRow = (cName: string) => {
    const isSelected = selectedContainers.includes(cName);
    let next: string[];
    if (isSelected) {
      next = selectedContainers.filter((c) => c !== cName);
    } else {
      next = [...selectedContainers, cName];
    }
    handleContainersChange(next);
  };

  const handleOpenSingleContainer = (cName: string) => {
    handleContainersChange([cName]);
  };

  const handleToggleMarka = (mName: string) => {
    const currentList = markaQuery.split(/[,+]/).map((m) => m.trim()).filter(Boolean);
    let nextList: string[];
    if (currentList.includes(mName)) {
      nextList = currentList.filter((m) => m !== mName);
    } else {
      nextList = [...currentList, mName];
    }
    const nextQuery = nextList.join(', ');
    setMarkaQuery(nextQuery);
    if (nextList.length > 0) {
      executeLoadData('marka', undefined, undefined, nextQuery);
    } else {
      setReceipts([]);
      setHasLoadedOnce(false);
    }
  };

  // Save Inline Field (Rate, SalesPerson, Remarks)
  const handleCellSave = async (receiptNo: string, warehouseName: string, field: string, value: any) => {
    const cellKey = `${receiptNo}_${field}`;
    setSavingCells((prev) => ({ ...prev, [cellKey]: true }));

    try {
      const payload: Record<string, any> = {
        receipt: receiptNo,
        warehouse: warehouseName,
      };

      if (field === 'rate') payload.rate = value;
      if (field === 'remarks') payload.remarks = value;
      if (field === 'salesPerson') {
        payload.salesPerson = value;
        const matched = salesTeam.find((m) => m.name === value || m.username === value);
        if (matched) {
          payload.salesPersonUsername = matched.username;
        }
      }

      const res = await fetch('/api/sales/receipts', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });

      const data = await parseJsonResponseSafe(res);
      if (data.success) {
        if (field === 'rate') {
          setSheetEdits((prev) => {
            if (!prev[receiptNo]) return prev;
            const copy = { ...prev };
            const rowCopy = { ...copy[receiptNo] };
            delete rowCopy.rate;
            if (rowCopy.salesPerson === undefined && rowCopy.remarks === undefined) {
              delete copy[receiptNo];
            } else {
              copy[receiptNo] = rowCopy;
            }
            return copy;
          });
        }
        setReceipts((prev) =>
          prev.map((r) => {
            if (r.receipt === receiptNo) {
              const updated = { ...r };
              if (field === 'rate') {
                updated.rate = value;
                if (data.updates) {
                  updated.rateCostColor = data.updates.rateCostColor || '';
                  updated.rateCostStatus = data.updates.rateCostStatus || '';
                  updated.rateCostUnit = data.updates.rateCostUnit || '';
                  updated.rateEnteredVal = data.updates.rateEnteredVal ?? 0;
                  updated.rateEstimatedCostVal = data.updates.rateEstimatedCostVal ?? 0;
                  updated.rateDiffPct = data.updates.rateDiffPct ?? 0;
                  updated.rateCostAsOfDate = data.updates.rateCostAsOfDate || '';
                  updated.rateCostTag = data.updates.rateCostTag || '';
                  updated.rateCostReason = data.updates.rateCostReason || '';
                }
              }
              if (field === 'remarks') {
                updated.salesRemarks = value;
                updated.salesRemarksLockedBySalesHead = true;
              }
              if (field === 'salesPerson') {
                updated.salesPerson = value;
                if (payload.salesPersonUsername) updated.salesPersonUsername = payload.salesPersonUsername;
              }
              return updated;
            }
            return r;
          })
        );
        setSavedSuccessCells((prev) => ({ ...prev, [cellKey]: true }));
        setTimeout(() => {
          setSavedSuccessCells((prev) => ({ ...prev, [cellKey]: false }));
        }, 2000);
      }
    } catch (e) {
      console.error('Failed to save cell:', e);
    } finally {
      setSavingCells((prev) => ({ ...prev, [cellKey]: false }));
    }
  };

  // Handle Instant Controlled Rate Change in Sheet
  const handleSheetRateChange = (receiptNo: string, warehouseName: string, val: string) => {
    setSheetEdits((prev) => ({
      ...prev,
      [receiptNo]: {
        ...(prev[receiptNo] || { receipt: receiptNo, warehouse: warehouseName }),
        rate: val,
      },
    }));
    setReceipts((prev) =>
      prev.map((r) => (r.receipt === receiptNo ? { ...r, rate: val } : r))
    );
  };

  // Handle Instant Controlled SalesPerson Change in Sheet
  const handleSheetPersonChange = (receiptNo: string, warehouseName: string, val: string) => {
    const matched = salesTeam.find((m) => m.name === val || m.username === val);
    setSheetEdits((prev) => ({
      ...prev,
      [receiptNo]: {
        ...(prev[receiptNo] || { receipt: receiptNo, warehouse: warehouseName }),
        salesPerson: val,
        salesPersonUsername: matched?.username || '',
      },
    }));
    setReceipts((prev) =>
      prev.map((r) =>
        r.receipt === receiptNo
          ? { ...r, salesPerson: val, salesPersonUsername: matched?.username || r.salesPersonUsername }
          : r
      )
    );
    // Instant auto-save to DB as well
    handleCellSave(receiptNo, warehouseName, 'salesPerson', val);
  };

  // Handle Instant Controlled Remarks Change in Sheet
  const handleSheetRemarksChange = (receiptNo: string, warehouseName: string, val: string) => {
    setSheetEdits((prev) => ({
      ...prev,
      [receiptNo]: {
        ...(prev[receiptNo] || { receipt: receiptNo, warehouse: warehouseName }),
        remarks: val,
      },
    }));
    setReceipts((prev) =>
      prev.map((r) => (r.receipt === receiptNo ? { ...r, salesRemarks: val } : r))
    );
  };

  // Save All Sheet Data to DB (Prominent top button requested by Sales Head)
  const handleSaveAllSheetData = async () => {
    setIsSavingAll(true);
    setSaveAllStatusMsg(null);

    try {
      let itemsToSave: any[] = Object.values(sheetEdits);
      if (itemsToSave.length === 0) {
        itemsToSave = receipts
          .filter((r) => r.rate || r.salesPerson || r.salesRemarks)
          .map((r) => ({
            receipt: r.receipt,
            warehouse: r.warehouse,
            rate: r.rate,
            salesPerson: r.salesPerson,
            salesPersonUsername: r.salesPersonUsername,
            remarks: r.salesRemarks,
          }));
      }

      if (itemsToSave.length === 0 && receipts.length > 0) {
        setSaveAllStatusMsg({
          type: 'success',
          text: `✓ Confirmed: All ${receipts.length} sheet records are fully synchronized and secured in DB.`,
        });
        setTimeout(() => setSaveAllStatusMsg(null), 5000);
        return;
      }

      if (itemsToSave.length === 0) {
        setSaveAllStatusMsg({ type: 'error', text: 'No rate, sales person, or remarks data to save.' });
        setTimeout(() => setSaveAllStatusMsg(null), 3000);
        return;
      }

      const res = await fetch('/api/sales/receipts', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ items: itemsToSave }),
      });

      const data = await parseJsonResponseSafe(res);
      if (!res.ok || !data.success) {
        throw new Error(data.error || 'Failed to save sheet data');
      }

      const contextLabel =
        mode === 'warehouse_date'
          ? `Warehouse Date-Wise (${selectedWarehouses.join(', ')})`
          : mode === 'container'
          ? `Container-Wise (${selectedContainers.join(', ')})`
          : 'Sheet';

      const updByReceipt = new Map<string, any>();
      for (const resItem of data.results || []) {
        if (resItem?.receipt && resItem?.updates) {
          updByReceipt.set(String(resItem.receipt).trim(), resItem.updates);
        }
      }
      if (updByReceipt.size > 0) {
        setReceipts((prev) =>
          prev.map((r) => {
            const u = updByReceipt.get(String(r.receipt || '').trim());
            if (!u) return r;
            return {
              ...r,
              ...(u.rate !== undefined ? { rate: u.rate } : {}),
              ...(u.salesPerson !== undefined ? { salesPerson: u.salesPerson } : {}),
              ...(u.salesRemarks !== undefined ? { salesRemarks: u.salesRemarks, salesRemarksLockedBySalesHead: true } : {}),
              ...(u.rateCostColor !== undefined
                ? {
                    rateCostColor: u.rateCostColor,
                    rateCostStatus: u.rateCostStatus,
                    rateCostUnit: u.rateCostUnit,
                    rateEnteredVal: u.rateEnteredVal,
                    rateEstimatedCostVal: u.rateEstimatedCostVal,
                    rateDiffPct: u.rateDiffPct,
                    rateCostAsOfDate: u.rateCostAsOfDate,
                    rateCostTag: u.rateCostTag,
                    rateCostReason: u.rateCostReason,
                  }
                : {}),
            };
          })
        );
      }
      setSheetEdits({});
      setSaveAllStatusMsg({
        type: 'success',
        text: `✓ Confirmed & Secured: All data saved to DB for ${contextLabel} (${data.updatedCount || itemsToSave.length} records updated).`,
      });
      setTimeout(() => setSaveAllStatusMsg(null), 6000);
    } catch (err: any) {
      setSaveAllStatusMsg({ type: 'error', text: err?.message || 'Failed to save all sheet data to DB' });
      setTimeout(() => setSaveAllStatusMsg(null), 5000);
    } finally {
      setIsSavingAll(false);
    }
  };

  // Confirmed Logout Handler
  const handleLogout = async () => {
    try {
      await fetch('/api/auth/logout', { method: 'POST' });
    } catch (e) {
      console.error('Logout error:', e);
    }
    try {
      await clearMobileSession();
    } catch (e) {
      console.error('Clear mobile session error:', e);
    }
    if (typeof window !== 'undefined') {
      try {
        sessionStorage.setItem('user_logged_out', 'true');
        const past = 'Thu, 01 Jan 1970 00:00:00 GMT';
        document.cookie = `admin_token=; path=/; expires=${past}; max-age=0; SameSite=Lax`;
        document.cookie = `admin_token=; path=/; expires=${past}; max-age=0`;
      } catch (err) {}
    }
    setShowLogoutConfirm(false);
    window.location.href = '/sales/login?logged_out=true';
  };

  // Bulk Auto-Fill Timeframe BIS/Customs Legal & Risk Remarks across ALL DB Warehouse & Loaded items
  const handleAutoFillAllClearanceRemarks = async () => {
    if (autoFillingRemarks) return;
    setAutoFillingRemarks(true);
    setSaveAllStatusMsg(null);
    try {
      const [whRes, shRes] = await Promise.all([
        fetch('/api/sales/receipts', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'auto-fill-all', refreshNews: true, forceAll: true, scope: 'warehouse' }),
        }),
        fetch('/api/sales/receipts', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'auto-fill-all', refreshNews: false, forceAll: true, scope: 'shipments' }),
        }),
      ]);
      const whData = await parseJsonResponseSafe(whRes);
      const shData = await parseJsonResponseSafe(shRes);
      if (!whRes.ok && !shRes.ok) {
        throw new Error(whData.error || shData.error || 'Auto-fill remarks failed');
      }
      setSaveAllStatusMsg({
        type: 'success',
        text: `✓ Auto-Filled Stage Status, Risk %, Reasons, BIS & Movement Tags across ${whData.warehouseUpdated || 0} Warehouse + ${shData.shipmentUpdated || 0} Loaded items (Sales Head edited remarks stayed locked!).`,
      });
      // Refresh currently open sheet rows cleanly
      if (mode === 'warehouse_date' && selectedWarehouses.length > 0 && selectedDates.length > 0) {
        await executeLoadData('warehouse_date', selectedDates, undefined, undefined);
      } else if (mode === 'container' && selectedContainers.length > 0) {
        await executeLoadData('container', undefined, selectedContainers, undefined);
      } else if (mode === 'marka' && markaQuery.trim()) {
        await executeLoadData('marka', undefined, undefined, markaQuery);
      }
      setTimeout(() => setSaveAllStatusMsg(null), 8000);
    } catch (err: any) {
      setSaveAllStatusMsg({ type: 'error', text: err?.message || 'Failed to auto-fill clearance remarks' });
    } finally {
      setAutoFillingRemarks(false);
    }
  };

  // Excel Export
  const handleExportExcel = () => {
    if (receipts.length === 0) return;

    const exportRows = receipts.map((r, i) => ({
      '#': i + 1,
      'Receipt No.': r.receipt,
      'Receipt Date': r.date,
      'Warehouse': r.warehouse,
      'Container No.': r.container || 'Not Loaded',
      'Container Carrier No.': r.containerNumber || '',
      'Date of Loading': r.loadingDate || '',
      'ETA': r.eta || 'Pending',
      'Main Marka': r.mainMarka || '',
      'Sub Marka': r.subMarka || '',
      'Item Name': r.commodity || '',
      'CBM': r.volume || '',
      'Weight (KG)': r.weight || '',
      'KGS/CBM': (() => {
        const w = parseMetricNumber(r.weight);
        const v = parseMetricNumber(r.volume);
        if (v <= 0 || w <= 0) return '—';
        const ratio = w / v;
        return ratio > 200 ? `${ratio.toFixed(2)} [HEAVY]` : ratio.toFixed(2);
      })(),
      'Heavy Item (>200)': (() => {
        const w = parseMetricNumber(r.weight);
        const v = parseMetricNumber(r.volume);
        return v > 0 && w / v > 200 ? 'YES (HEAVY)' : 'NO';
      })(),
      'CTN': r.quantity || 0,
      'Rate': r.rate || '',
      'Sales Person': r.salesPerson || '',
      'Goods Status (Stage)': r.cargoLocationStatus || (r.container ? 'In Container (Not Delivered)' : 'In Warehouse'),
      'Clearance Risk %': r.clearanceRiskPct !== undefined ? `${r.clearanceRiskPct}%` : '',
      'BIS Status': r.bisRequired ? 'BIS Required' : 'No BIS',
      'BIS Standard & Effective Dates': r.aiClearanceDetails ? `${r.aiClearanceDetails.bisStandard || ''} (${r.aiClearanceDetails.bisFrom || ''} -> ${r.aiClearanceDetails.bisUntil || ''})` : '',
      'Movement Status': r.clearanceMovementStatus || 'Movement Allowed',
      'Sales Head Remarks': r.salesRemarks || '',
      'AI Compliance Point-by-Point': r.aiClearanceSummary || '',
      'Remarks Lock': r.salesRemarksLockedBySalesHead ? 'Locked by Sales Head' : 'Sales Head Open',
      'Sales Status': r.salesStatus || 'Normal',
      'Hold Reason': r.holdReason || '',
      'Discrepancy': r.salesDiscrepancy?.hasDiscrepancy ? 'Yes' : 'No',
    }));

    const ws = XLSX.utils.json_to_sheet(exportRows);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'Sales Sheet');
    XLSX.writeFile(wb, `Sales_Cargo_Report_${new Date().toISOString().split('T')[0]}.xlsx`);
  };

  // Filtered rows by search query (supports Coding Container No, Internal Alias, & Carrier No)
  const filteredReceipts = useMemo(() => {
    if (!searchQuery.trim()) return receipts;
    const q = searchQuery.toLowerCase().trim();
    const sk = decodeSundayKiteContainer(searchQuery.trim());
    return receipts.filter((r) => {
      const coding = r.container ? encodeSundayKiteContainer(r.container).toLowerCase() : '';
      return (
        (r.receipt || '').toLowerCase().includes(q) ||
        (r.commodity || '').toLowerCase().includes(q) ||
        (r.mainMarka || '').toLowerCase().includes(q) ||
        (r.subMarka || '').toLowerCase().includes(q) ||
        coding.includes(q) ||
        Boolean(r.container && sk.valid && sk.matchRegex?.test(r.container)) ||
        (r.container || '').toLowerCase().includes(q) ||
        (r.containerNumber || '').toLowerCase().includes(q) ||
        (r.salesPerson || '').toLowerCase().includes(q) ||
        (r.salesRemarks || '').toLowerCase().includes(q) ||
        (r.rate || '').toLowerCase().includes(q)
      );
    });
  }, [receipts, searchQuery]);

  // Filtered containers for Directory Table (supports Coding Container No)
  const filteredContainers = useMemo(() => {
    if (!containerSearch.trim()) return containers;
    const q = containerSearch.toLowerCase().trim();
    const sk = decodeSundayKiteContainer(containerSearch.trim());
    return containers.filter((c) => {
      const coding = encodeSundayKiteContainer(c.container || '').toLowerCase();
      return (
        coding.includes(q) ||
        Boolean(sk.valid && sk.matchRegex?.test(c.container || '')) ||
        (c.container || '').toLowerCase().includes(q) ||
        (c.containerNumber || '').toLowerCase().includes(q) ||
        (c.eta || '').toLowerCase().includes(q) ||
        (c.loadingDate || '').toLowerCase().includes(q) ||
        (c.portName || '').toLowerCase().includes(q) ||
        (c.portDate || '').toLowerCase().includes(q) ||
        (c.lastUpdate || '').toLowerCase().includes(q) ||
        (c.warehouse || '').toLowerCase().includes(q) ||
        (c.planStatus || '').toLowerCase().includes(q)
      );
    });
  }, [containers, containerSearch]);

  // Aggregated Summary Counters
  const summary = useMemo(() => {
    let totalCtn = 0;
    let totalCbm = 0;
    let totalWeight = 0;
    let holdCount = 0;
    let availableCount = 0;
    let heavyCount = 0;

    receipts.forEach((r) => {
      totalCtn += Number(r.quantity) || 0;
      const cbmVal = parseMetricNumber(r.volume);
      const wtVal = parseMetricNumber(r.weight);
      totalCbm += cbmVal;
      totalWeight += wtVal;
      if (cbmVal > 0 && wtVal / cbmVal > 200) heavyCount++;
      if (r.salesStatus === 'Hold') holdCount++;
      if (r.salesStatus === 'Available to Deliver') availableCount++;
    });

    const avgKgsPerCbm = totalCbm > 0 && totalWeight > 0 ? (totalWeight / totalCbm).toFixed(1) : '0';

    return {
      totalReceipts: receipts.length,
      totalCtn,
      totalCbm: totalCbm.toFixed(3),
      totalWeight: totalWeight.toFixed(1),
      avgKgsPerCbm,
      heavyCount,
      holdCount,
      availableCount,
    };
  }, [receipts]);

  // STRICT POLICY: Only Sales Head and Developer Admin can perform administrative sales tasks.
  // Super Admin ('admin') CANNOT access Sales Head!
  const isSalesHeadOrDev =
    currentUser?.role === 'sales_head' ||
    currentUser?.role === 'developer';

  const [syncingAllChina, setSyncingAllChina] = useState(false);
  const [chinaSyncBanner, setChinaSyncBanner] = useState<{ type: 'success' | 'error'; message: string } | null>(null);

  const handleUpdateAllFromChinaToDb = async () => {
    if (!isSalesHeadOrDev || syncingAllChina) return;
    setSyncingAllChina(true);
    setChinaSyncBanner(null);
    try {
      const res = await fetch('/api/warehouse/china-sync', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          mode: 'sync',
          warehouse: 'ALL',
          daysBack: 21,
        }),
      });
      const data = await parseJsonResponseSafe(res);
      if (!res.ok || !data?.success) {
        throw new Error(data?.error || 'Failed to sync China warehouses');
      }
      const r = data.result || {};
      const whSummary = Object.entries(r.warehouses || {})
        .map(([wh, s]: [string, any]) => `${wh}: ${s?.checked ?? 0} checked (${s?.inserted ?? 0} new)`)
        .join(' • ');
      setChinaSyncBanner({
        type: 'success',
        message: `Updated all China Warehouses to DB (${r.totalChecked ?? 0} checked, ${r.insertedCount ?? 0} new, ${r.verifiedCount ?? 0} verified). ${whSummary}`,
      });
      // Refresh warehouse/date options and reload active records
      fetch('/api/sales/options?refresh=1')
        .then((optRes) => (optRes.ok ? optRes.json() : null))
        .then((optData) => {
          if (optData?.warehouses) setWarehouses(optData.warehouses);
          if (optData?.dates) setDates(optData.dates);
        })
        .catch(() => {});
      if (receipts.length > 0) {
        executeLoadData();
      }
    } catch (err: any) {
      setChinaSyncBanner({
        type: 'error',
        message: err?.message || 'China Warehouse sync failed',
      });
    } finally {
      setSyncingAllChina(false);
    }
  };

  if (accessDenied) {
    return (
      <div className="min-h-screen bg-slate-950 flex items-center justify-center p-4">
        <div className="bg-slate-900 border border-red-800/80 rounded-3xl p-8 max-w-md w-full text-center space-y-4 shadow-2xl">
          <div className="w-16 h-16 mx-auto bg-red-950/60 border border-red-700 text-red-400 rounded-2xl flex items-center justify-center">
            <AlertTriangle className="w-8 h-8 text-red-400" />
          </div>
          <h2 className="text-lg font-bold text-white">Access Restricted</h2>
          <p className="text-xs text-red-300 leading-relaxed">
            The Sales Head Portal is restricted to authorized <strong>Developer Admin</strong> or <strong>Sales Head</strong> accounts only.
          </p>
          <div className="p-3.5 bg-slate-950 rounded-xl border border-slate-800 text-[11px] text-slate-400 space-y-1">
            <p className="font-semibold text-slate-300">Access Policy:</p>
            <p>Super Admin accounts have access to <strong>Employee View</strong>, <strong>Dispatcher</strong>, and <strong>Biller</strong>.</p>
          </div>
          <div className="pt-2 flex flex-col sm:flex-row gap-2 justify-center">
            <button
              onClick={handleLogout}
              className="px-4 py-2.5 bg-rose-600 hover:bg-rose-500 text-white rounded-xl text-xs font-bold transition flex items-center justify-center space-x-1.5 shadow-md"
            >
              <LogOut className="w-4 h-4" />
              <span>Logout & Switch Account</span>
            </button>
            <Link
              href="/admin"
              className="px-4 py-2.5 bg-slate-800 hover:bg-slate-700 text-slate-200 rounded-xl text-xs font-semibold border border-slate-700 transition"
            >
              ← Back to Admin
            </Link>
            <Link
              href="/dispatcher"
              className="px-4 py-2.5 bg-emerald-600 hover:bg-emerald-500 text-slate-950 rounded-xl text-xs font-bold transition"
            >
              Dispatcher Portal
            </Link>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-[#f8fafc] flex flex-col text-slate-800 font-sans selection:bg-emerald-500 selection:text-white">
      {/* Top Application Bar */}
      <header className="bg-slate-900 text-white border-b border-slate-800 px-3 sm:px-4 py-2.5 shadow-md sticky top-0 z-40">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center space-x-3 shrink-0">
            <div className="w-8 h-8 rounded-lg bg-emerald-600 flex items-center justify-center font-bold text-white shadow-xs">
              <FileSpreadsheet className="w-5 h-5" />
            </div>
            <div>
              <div className="flex items-center space-x-2">
                <h1 className="font-bold text-sm tracking-wide text-white">
                  US International Logistics — Sales Portal
                </h1>
                <span className="text-[10px] bg-emerald-700 text-white font-mono uppercase px-2 py-0.5 rounded-full font-bold tracking-wider">
                  {currentUser?.role === 'sales_head'
                    ? 'Sales Head'
                    : currentUser?.role === 'sales_person'
                    ? 'Sales Executive'
                    : currentUser?.role || 'Admin'}
                </span>
              </div>
              <div className="text-[11px] text-slate-400 hidden sm:block">
                China Inward Cargo, Rate Sheet, Hold & Two-Way Live Communications
              </div>
            </div>
          </div>

          {/* Tab Switcher, Notification Bell, User Profile & Always-Visible Solid Logout */}
          <div className="flex items-center flex-wrap gap-2 sm:gap-3 ml-auto">
            <Link
              href="/whatsapp"
              className="px-2.5 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold transition flex items-center space-x-1.5"
              title="Private WhatsApp Web QR Loading & ML Auto-Reply System"
            >
              <MessageSquare className="w-3.5 h-3.5" />
              <span>WhatsApp QR &amp; ML</span>
            </Link>
            {/* Notification Bell */}
            <div className="relative" ref={notifRef}>
              <button
                onClick={() => setShowNotifications(!showNotifications)}
                className="p-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 hover:text-white transition relative"
                title="Recent Receipt Communications & Remarks"
              >
                <Bell className="w-4 h-4" />
                {unreadCount > 0 && (
                  <span className="absolute -top-1 -right-1 bg-rose-600 text-white text-[10px] font-black w-4 h-4 rounded-full flex items-center justify-center animate-pulse">
                    {unreadCount}
                  </span>
                )}
              </button>

              {/* Notification Dropdown */}
              {showNotifications && (
                <div className="absolute right-0 top-full mt-2 w-80 sm:w-96 bg-white rounded-xl shadow-2xl border border-slate-300 text-slate-800 z-50 overflow-hidden animate-in fade-in zoom-in-95">
                  <div className="bg-slate-900 text-white p-3 flex items-center justify-between">
                    <div className="flex items-center space-x-2">
                      <Bell className="w-4 h-4 text-emerald-400" />
                      <span className="font-bold text-xs">Recent Communications & Remarks</span>
                    </div>
                    <span className="text-[10px] bg-emerald-700 px-1.5 py-0.5 rounded font-mono">
                      Receipt-Wise
                    </span>
                  </div>

                  <div className="max-h-80 overflow-y-auto divide-y divide-slate-100 p-1 text-xs">
                    {notifications.length === 0 ? (
                      <div className="p-6 text-center text-slate-500 text-xs">
                        No communications yet. Start a chat on any receipt.
                      </div>
                    ) : (
                      notifications.map((n) => (
                        <div
                          key={n.receiptNo}
                          onClick={() => {
                            setChatReceiptNo(n.receiptNo);
                            setChatContainerNo(n.container);
                            setChatPartnerName(n.senderName);
                            setChatModalOpen(true);
                            setShowNotifications(false);
                          }}
                          className={`p-3 rounded-lg hover:bg-slate-50 cursor-pointer transition flex flex-col space-y-1 ${
                            n.unreadCount > 0 ? 'bg-emerald-50/60' : ''
                          }`}
                        >
                          <div className="flex items-center justify-between">
                            <span className="font-mono font-bold text-emerald-800">
                              Receipt #{n.receiptNo}
                            </span>
                            <span className="text-[10px] text-slate-400">
                              {new Date(n.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                            </span>
                          </div>
                          <p className="text-slate-700 text-xs truncate font-medium">
                            <strong className="text-slate-900">{n.senderName}:</strong> {n.latestMessage}
                          </p>
                          {n.container && (
                            <div className="text-[10px] text-slate-500">Container: {n.container}</div>
                          )}
                        </div>
                      ))
                    )}
                  </div>
                </div>
              )}
            </div>

            {isSalesHeadOrDev && (
              <div className="hidden sm:flex bg-slate-800 p-0.5 rounded-lg items-center border border-slate-700 text-xs shrink-0 overflow-x-auto">
                <button
                  onClick={() => setActiveTab('sheet')}
                  className={`px-3 py-1 rounded-md font-medium transition flex items-center space-x-1.5 shrink-0 ${
                    activeTab === 'sheet'
                      ? 'bg-emerald-600 text-white shadow-xs'
                      : 'text-slate-300 hover:text-white'
                  }`}
                >
                  <FileSpreadsheet className="w-3.5 h-3.5" />
                  <span>Working Sheet</span>
                </button>
                <button
                  onClick={() => setActiveTab('team')}
                  className={`px-3 py-1 rounded-md font-medium transition flex items-center space-x-1.5 shrink-0 ${
                    activeTab === 'team'
                      ? 'bg-emerald-600 text-white shadow-xs'
                      : 'text-slate-300 hover:text-white'
                  }`}
                >
                  <Users className="w-3.5 h-3.5" />
                  <span>Team Master</span>
                </button>
                <button
                  onClick={() => setActiveTab('mismatch')}
                  className={`px-3 py-1 rounded-md font-medium transition flex items-center space-x-1.5 shrink-0 ${
                    activeTab === 'mismatch'
                      ? 'bg-amber-600 text-white shadow-xs font-bold'
                      : 'text-amber-400 hover:text-amber-200'
                  }`}
                >
                  <AlertTriangle className="w-3.5 h-3.5 text-amber-300" />
                  <span>Exception Report</span>
                  {mismatchBadgeCount > 0 && (
                    <span className="ml-1 px-1.5 py-0.2 bg-rose-600 text-white text-[10px] rounded-full font-bold">
                      {mismatchBadgeCount}
                    </span>
                  )}
                </button>
                <button
                  onClick={() => setActiveTab('queries')}
                  className={`px-3 py-1 rounded-md font-medium transition flex items-center space-x-1.5 shrink-0 ${
                    activeTab === 'queries'
                      ? 'bg-indigo-600 text-white shadow-xs font-bold'
                      : 'text-indigo-300 hover:text-white'
                  }`}
                >
                  <MessageSquare className="w-3.5 h-3.5 text-indigo-300" />
                  <span>Customer Queries</span>
                  {pendingQueriesCount > 0 && (
                    <span className="ml-1 px-1.5 py-0.2 bg-amber-500 text-white text-[10px] rounded-full font-bold animate-pulse">
                      {pendingQueriesCount}
                    </span>
                  )}
                </button>
                <button
                  onClick={() => setActiveTab('alerts_hold')}
                  className={`px-3 py-1 rounded-md font-medium transition flex items-center space-x-1.5 shrink-0 ${
                    activeTab === 'alerts_hold'
                      ? 'bg-rose-600 text-white shadow-xs font-bold'
                      : 'text-rose-300 hover:text-white'
                  }`}
                >
                  <Bell className="w-3.5 h-3.5 text-rose-300" />
                  <span>Alerts &amp; Hold</span>
                </button>
              </div>
            )}

            {/* Employee View Quick Access Icon for Sales Head */}
            {isSalesHeadOrDev && (
              <Link
                href="/admin/view"
                className="inline-flex items-center space-x-1.5 px-2.5 py-1.5 bg-slate-800 hover:bg-slate-700 text-sky-300 hover:text-white font-semibold rounded-lg text-xs transition border border-slate-700 shrink-0"
                title="Open Employee View (Read-Only Shipment & Container Board)"
              >
                <ExternalLink className="w-3.5 h-3.5" />
                <span className="hidden md:inline">Employee View</span>
              </Link>
            )}

            {/* Exclusive Sales Head Customs, Export Tax & Rate/Buffer AI Chatbot Trigger */}
            {isSalesHeadOrDev && (
              <button
                type="button"
                onClick={() => setAiAdvisorOpen(true)}
                className="px-2.5 sm:px-3 py-1.5 bg-gradient-to-r from-indigo-600 to-purple-600 hover:from-indigo-500 hover:to-purple-500 text-white font-bold rounded-lg text-xs transition flex items-center space-x-1.5 shadow-md border border-indigo-400/50 shrink-0 cursor-pointer"
                title="Sales Head Exclusive AI: Indian & Chinese Customs Law, HS Code, China Export Tax & Risk-Buffer Rate Advisor"
              >
                <Bot className="w-3.5 h-3.5 text-amber-300" />
                <span className="hidden md:inline">Customs &amp; Rate AI</span>
                <span className="md:hidden">AI Rate</span>
              </button>
            )}

            {/* Quick link back to Clearance & Admin if Developer */}
            {currentUser?.role === 'developer' && (
              <>
                <Link
                  href="/clearance"
                  className="hidden md:inline-flex text-xs text-sky-300 hover:text-white px-2 py-1 bg-sky-950/70 hover:bg-sky-800 rounded border border-sky-700/60 transition shrink-0"
                >
                  Clearance Desk
                </Link>
                <Link
                  href="/customs-ml"
                  className="hidden md:inline-flex text-xs text-cyan-300 hover:text-white px-2 py-1 bg-cyan-950/70 hover:bg-cyan-800 rounded border border-cyan-700/60 transition shrink-0"
                >
                  Customs ML
                </Link>
                <Link
                  href="/admin"
                  className="hidden md:inline-flex text-xs text-slate-300 hover:text-white px-2 py-1 bg-slate-800 hover:bg-slate-700 rounded border border-slate-700 transition shrink-0"
                >
                  Admin Dashboard
                </Link>
              </>
            )}

            {/* User Profile Pill */}
            <div className="flex items-center space-x-2 bg-slate-800/80 px-2 py-1 rounded-lg border border-slate-700 text-xs shrink-0">
              <div className="w-6 h-6 rounded-full bg-emerald-600/30 text-emerald-400 flex items-center justify-center font-bold text-[11px]">
                {(currentUser?.name || currentUser?.username || 'U')[0].toUpperCase()}
              </div>
              <div className="hidden xs:flex flex-col text-left">
                <span className="text-slate-200 font-semibold leading-tight text-[11px] truncate max-w-[90px] sm:max-w-[110px]">
                  {currentUser?.name || currentUser?.username}
                </span>
                <span className="text-[9px] text-emerald-400 font-mono">
                  {currentUser?.role === 'sales_head'
                    ? 'Sales Head'
                    : currentUser?.role === 'developer'
                    ? 'Developer Admin'
                    : 'Sales Executive'}
                </span>
              </div>
            </div>

            {/* SOLID HIGH-PROMINENCE RED LOGOUT BUTTON */}
            <button
              onClick={() => setShowLogoutConfirm(true)}
              className="px-2.5 sm:px-3 py-1.5 bg-red-600 hover:bg-red-500 active:bg-red-700 text-white font-bold border border-red-500 rounded-lg text-xs transition flex items-center space-x-1 shadow-md shrink-0 cursor-pointer"
              title="Logout from Sales Portal"
            >
              <LogOut className="w-3.5 h-3.5 text-white" />
              <span className="hidden xs:inline">Logout</span>
            </button>
          </div>
        </div>

        {/* Mobile Sub-Navigation Bar (< sm screens) */}
        {isSalesHeadOrDev && (
          <div className="sm:hidden flex items-center space-x-1.5 overflow-x-auto scrollbar-none pt-2 mt-2 border-t border-slate-800">
            <button
              onClick={() => setActiveTab('sheet')}
              className={`px-3 py-1.5 rounded-lg font-bold text-xs whitespace-nowrap transition flex items-center space-x-1.5 shrink-0 ${
                activeTab === 'sheet'
                  ? 'bg-emerald-600 text-white shadow-xs'
                  : 'text-slate-300 bg-slate-800 hover:text-white'
              }`}
            >
              <FileSpreadsheet className="w-3.5 h-3.5" />
              <span>Working Sheet</span>
            </button>
            <button
              onClick={() => setActiveTab('team')}
              className={`px-3 py-1.5 rounded-lg font-bold text-xs whitespace-nowrap transition flex items-center space-x-1.5 shrink-0 ${
                activeTab === 'team'
                  ? 'bg-emerald-600 text-white shadow-xs'
                  : 'text-slate-300 bg-slate-800 hover:text-white'
              }`}
            >
              <Users className="w-3.5 h-3.5" />
              <span>Team</span>
            </button>
            <button
              onClick={() => setActiveTab('mismatch')}
              className={`px-3 py-1.5 rounded-lg font-bold text-xs whitespace-nowrap transition flex items-center space-x-1.5 shrink-0 ${
                activeTab === 'mismatch'
                  ? 'bg-amber-600 text-white shadow-xs font-bold'
                  : 'text-amber-400 bg-slate-800 hover:text-amber-200'
              }`}
            >
              <AlertTriangle className="w-3.5 h-3.5 text-amber-300" />
              <span>Exception</span>
              {mismatchBadgeCount > 0 && (
                <span className="ml-1 px-1.5 py-0.2 bg-rose-600 text-white text-[10px] rounded-full font-bold">
                  {mismatchBadgeCount}
                </span>
              )}
            </button>
            <button
              onClick={() => setActiveTab('queries')}
              className={`px-3 py-1.5 rounded-lg font-bold text-xs whitespace-nowrap transition flex items-center space-x-1.5 shrink-0 ${
                activeTab === 'queries'
                  ? 'bg-indigo-600 text-white shadow-xs font-bold'
                  : 'text-indigo-300 bg-slate-800 hover:text-white'
              }`}
            >
              <MessageSquare className="w-3.5 h-3.5 text-indigo-300" />
              <span>Queries</span>
              {pendingQueriesCount > 0 && (
                <span className="ml-1 px-1.5 py-0.2 bg-amber-500 text-white text-[10px] rounded-full font-bold animate-pulse">
                  {pendingQueriesCount}
                </span>
              )}
            </button>
            <button
              onClick={() => setActiveTab('alerts_hold')}
              className={`px-3 py-1.5 rounded-lg font-bold text-xs whitespace-nowrap transition flex items-center space-x-1.5 shrink-0 ${
                activeTab === 'alerts_hold'
                  ? 'bg-rose-600 text-white shadow-xs font-bold'
                  : 'text-rose-300 bg-slate-800 hover:text-white'
              }`}
            >
              <Bell className="w-3.5 h-3.5 text-rose-300" />
              <span>Alerts &amp; Hold</span>
            </button>
          </div>
        )}
      </header>

      {/* Main Content Area */}
      <main className="flex-1 p-3 sm:p-5 max-w-[1920px] w-full mx-auto">
        {activeTab === 'team' && isSalesHeadOrDev ? (
          <SalesTeamMaster />
        ) : activeTab === 'mismatch' && isSalesHeadOrDev ? (
          <SalesExceptionReport currentUser={currentUser} />
        ) : activeTab === 'queries' && isSalesHeadOrDev ? (
          <CustomerQueriesManager currentUser={currentUser} />
        ) : activeTab === 'alerts_hold' && isSalesHeadOrDev ? (
          <SalesHeadAlertsAndHoldPanel />
        ) : (
          <div className="space-y-4">
            {/* GOOGLE SHEET TOOLBAR & MULTI-SELECT ON-DEMAND BAR */}
            <div className="bg-white rounded-xl shadow-xs border border-slate-200 p-4 space-y-3">
              {/* Mode Toggle & Description */}
              <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3 pb-3 border-b border-slate-200">
                <div className="flex items-center space-x-2">
                  <span className="text-xs font-bold text-slate-700 uppercase tracking-wider">
                    Load Cargo By:
                  </span>
                  <div className="inline-flex rounded-lg border border-slate-300 p-0.5 bg-slate-100 text-xs">
                    <button
                      onClick={() => setMode('warehouse_date')}
                      className={`px-3 py-1.5 rounded-md font-semibold transition flex items-center space-x-1.5 ${
                        mode === 'warehouse_date'
                          ? 'bg-emerald-600 text-white shadow-xs'
                          : 'text-slate-700 hover:bg-slate-200'
                      }`}
                    >
                      <Warehouse className="w-3.5 h-3.5" />
                      <span>Warehouse & Date(s)</span>
                    </button>
                    <button
                      onClick={() => setMode('container')}
                      className={`px-3 py-1.5 rounded-md font-semibold transition flex items-center space-x-1.5 ${
                        mode === 'container'
                          ? 'bg-emerald-600 text-white shadow-xs'
                          : 'text-slate-700 hover:bg-slate-200'
                      }`}
                    >
                      <Boxes className="w-3.5 h-3.5" />
                      <span>Container(s) Multi-Select</span>
                    </button>
                    <button
                      onClick={() => setMode('marka')}
                      className={`px-3 py-1.5 rounded-md font-semibold transition flex items-center space-x-1.5 ${
                        mode === 'marka'
                          ? 'bg-emerald-600 text-white shadow-xs'
                          : 'text-slate-700 hover:bg-slate-200'
                      }`}
                    >
                      <Tag className="w-3.5 h-3.5" />
                      <span>Marka Search</span>
                    </button>
                  </div>
                </div>

                <div className="text-xs text-slate-500 flex items-center space-x-1">
                  <Info className="w-3.5 h-3.5 text-blue-600 shrink-0" />
                  <span>
                    Data is not preloaded. Records load automatically upon selection for fast performance.
                  </span>
                </div>
              </div>

              {/* Controls Row */}
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3 items-end">
                {mode === 'warehouse_date' ? (
                  <>
                    {/* Warehouse Selector (Multi-Select Chips) */}
                    <div>
                      <div className="flex items-center justify-between mb-1">
                        <label className="text-[11px] font-bold text-slate-700">
                          Select Warehouse(s) *
                        </label>
                        <span className="text-[10px] text-slate-400 font-mono">
                          {selectedWarehouses.length} Active
                        </span>
                      </div>
                      <div className="flex flex-wrap gap-1 p-1 bg-slate-50 border border-slate-300 rounded-lg min-h-[34px] items-center">
                        <button
                          type="button"
                          onClick={() => handleWarehouseToggle('ALL')}
                          className={`px-2 py-0.5 rounded text-[11px] font-bold transition ${
                            selectedWarehouses.includes('ALL')
                              ? 'bg-emerald-700 text-white shadow-2xs'
                              : 'bg-white text-slate-700 border border-slate-200 hover:bg-slate-100'
                          }`}
                        >
                          ALL
                        </button>
                        {warehouses.map((w) => {
                          const isSel = selectedWarehouses.includes(w);
                          return (
                            <button
                              key={w}
                              type="button"
                              onClick={() => handleWarehouseToggle(w)}
                              className={`px-2 py-0.5 rounded text-[11px] font-bold transition ${
                                isSel
                                  ? 'bg-emerald-600 text-white shadow-2xs'
                                  : 'bg-white text-slate-700 border border-slate-200 hover:bg-slate-100'
                              }`}
                            >
                              {w}
                            </button>
                          );
                        })}
                      </div>
                    </div>

                    {/* Interactive Calendar Date Picker (Green = Entry Available, Gray = No Entry) */}
                    <div className="lg:col-span-2">
                      <SalesDatePickerCalendar
                        selectedDates={selectedDates}
                        onChangeDates={handleDatesChange}
                        availableDates={dates}
                        warehouseName={selectedWarehouses.join(', ')}
                      />
                    </div>
                  </>
                ) : mode === 'container' ? (
                  <>
                    {/* Type-Searchable Multi-Container Selector */}
                    <div className="lg:col-span-3">
                      <SearchableContainerSelect
                        containers={containers}
                        selectedContainers={selectedContainers}
                        onChangeContainers={handleContainersChange}
                      />
                    </div>
                  </>
                ) : (
                  <>
                    {/* Marka Search Mode */}
                    <div className="lg:col-span-3 space-y-1.5">
                      <div className="flex items-center justify-between">
                        <label className="block text-[11px] font-bold text-slate-700">
                          Search by Marka (Main Marka / Sub Marka) *
                        </label>
                        {markaQuery && (
                          <button
                            type="button"
                            onClick={() => {
                              setMarkaQuery('');
                              setReceipts([]);
                              setHasLoadedOnce(false);
                            }}
                            className="text-[10px] text-rose-600 hover:underline font-semibold"
                          >
                            Clear Query
                          </button>
                        )}
                      </div>
                      <div className="relative">
                        <Tag className="w-3.5 h-3.5 absolute left-3 top-2.5 text-slate-400" />
                        <input
                          type="text"
                          value={markaQuery}
                          onChange={(e) => setMarkaQuery(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') {
                              executeLoadData('marka', undefined, undefined, markaQuery);
                            }
                          }}
                          placeholder="Type or click marks below (e.g. SMA, GTG26115, AS-14)..."
                          className="w-full pl-9 pr-3 py-1.5 bg-slate-50 border border-slate-300 rounded-lg text-xs font-semibold focus:ring-2 focus:ring-emerald-500 focus:outline-none"
                        />
                      </div>

                      {/* Interactive Marka List Suggestions (Multi-marka query) */}
                      {markas.length > 0 && (
                        <div className="pt-0.5">
                          <div className="text-[10px] text-slate-500 font-semibold mb-1 flex items-center justify-between">
                            <span>Available Marks ({markas.length}) — Click to add/remove multiple marks:</span>
                          </div>
                          <div className="flex flex-wrap gap-1 max-h-20 overflow-y-auto p-1 bg-slate-50 border border-slate-200 rounded-lg scrollbar-thin">
                            {markas
                              .filter(
                                (m) =>
                                  !markaQuery ||
                                  m.toLowerCase().includes(markaQuery.toLowerCase().trim().split(',').pop()?.trim() || '')
                              )
                              .slice(0, 30)
                              .map((m) => {
                                const isSel = markaQuery
                                  .split(/[,+]/)
                                  .map((s) => s.trim().toLowerCase())
                                  .includes(m.toLowerCase());
                                return (
                                  <button
                                    key={m}
                                    type="button"
                                    onClick={() => handleToggleMarka(m)}
                                    className={`px-2 py-0.5 rounded text-[10px] font-mono font-bold transition flex items-center space-x-1 ${
                                      isSel
                                        ? 'bg-emerald-600 text-white shadow-2xs'
                                        : 'bg-white hover:bg-slate-200 text-slate-700 border border-slate-300'
                                    }`}
                                  >
                                    <span>{m}</span>
                                    {isSel && <Check className="w-2.5 h-2.5" />}
                                  </button>
                                );
                              })}
                          </div>
                        </div>
                      )}
                    </div>
                  </>
                )}

                {/* Sales Person Filter (for Sales Head & Developer) */}
                {isSalesHeadOrDev && (
                  <div>
                    <label className="block text-[11px] font-bold text-slate-700 mb-1">
                      Filter by Sales Person
                    </label>
                    <select
                      value={salesPersonFilter}
                      onChange={(e) => {
                        setSalesPersonFilter(e.target.value);
                      }}
                      className="w-full px-3 py-1.5 bg-slate-50 border border-slate-300 rounded-lg text-xs focus:ring-2 focus:ring-emerald-500 focus:outline-none"
                    >
                      <option value="ALL">All Sales Persons</option>
                      {salesTeam.map((sp) => (
                        <option key={sp.username} value={sp.name || sp.username}>
                          {sp.name || sp.username}
                        </option>
                      ))}
                    </select>
                  </div>
                )}

                {/* LOAD DATA / REFRESH + UPDATE ALL CHINA WH BUTTONS */}
                <div className="flex flex-col sm:flex-row gap-2">
                  <button
                    onClick={() => executeLoadData()}
                    disabled={loadingData}
                    className="flex-1 px-4 py-2 bg-emerald-600 hover:bg-emerald-700 text-white rounded-lg text-xs font-bold shadow-xs flex items-center justify-center space-x-1.5 transition disabled:opacity-50"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${loadingData ? 'animate-spin' : ''}`} />
                    <span>{loadingData ? 'Loading...' : '⚡ Load Data'}</span>
                  </button>
                  {isSalesHeadOrDev && (
                    <button
                      type="button"
                      onClick={handleUpdateAllFromChinaToDb}
                      disabled={syncingAllChina}
                      title="Fetch all China Warehouses (RS-21, AS-14, YW-55, KS-29) and update DB Warehouse"
                      className="flex-1 px-3 py-2 bg-indigo-600 hover:bg-indigo-700 text-white rounded-lg text-xs font-bold shadow-xs flex items-center justify-center space-x-1.5 transition disabled:opacity-50"
                    >
                      <RefreshCw className={`w-3.5 h-3.5 ${syncingAllChina ? 'animate-spin' : ''}`} />
                      <span>{syncingAllChina ? 'Updating...' : 'Update All China WH → DB'}</span>
                    </button>
                  )}
                </div>
              </div>
              {chinaSyncBanner && (
                <div
                  className={`mt-2 rounded-lg border px-3 py-2 text-xs font-semibold flex items-center justify-between gap-2 ${
                    chinaSyncBanner.type === 'success'
                      ? 'bg-emerald-50 border-emerald-300 text-emerald-900'
                      : 'bg-rose-50 border-rose-300 text-rose-900'
                  }`}
                >
                  <span>{chinaSyncBanner.message}</span>
                  <button
                    type="button"
                    onClick={() => setChinaSyncBanner(null)}
                    className="text-[11px] font-bold opacity-70 hover:opacity-100"
                  >
                    ✕
                  </button>
                </div>
              )}

              {/* Quick Search & Summary Metrics Bar */}
              {hasLoadedOnce && receipts.length > 0 && (
                <div className="pt-2 border-t border-slate-200 space-y-2.5">
                  {/* MOBILE SUMMARY CARDS (< md screens) */}
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 md:hidden">
                    <div className="bg-emerald-50/80 border border-emerald-200/80 p-2 rounded-xl text-center">
                      <span className="text-[10px] text-emerald-800 font-bold uppercase block">Receipts</span>
                      <span className="text-sm font-mono font-black text-emerald-950">{summary.totalReceipts}</span>
                      <span className="text-[10px] text-slate-500 block font-mono">({summary.totalCtn} CTN)</span>
                    </div>

                    <div className="bg-slate-100/80 border border-slate-200 p-2 rounded-xl text-center">
                      <span className="text-[10px] text-slate-600 font-bold uppercase block">CBM & Weight</span>
                      <span className="text-xs font-mono font-bold text-slate-900 block">{summary.totalCbm} m³</span>
                      <span className="text-[10px] font-mono text-slate-600 block">{summary.totalWeight} KG</span>
                    </div>

                    <div className={`p-2 rounded-xl text-center border ${
                      summary.heavyCount > 0
                        ? 'bg-amber-50 border-amber-300'
                        : 'bg-slate-100/80 border-slate-200'
                    }`}>
                      <span className="text-[10px] text-amber-900 font-bold uppercase block">Avg KGS/CBM</span>
                      <span className="text-sm font-mono font-black text-amber-950">{summary.avgKgsPerCbm}</span>
                      {summary.heavyCount > 0 && (
                        <span className="text-[9px] text-rose-700 font-bold block">{summary.heavyCount} Heavy</span>
                      )}
                    </div>

                    <div className="bg-slate-100/80 border border-slate-200 p-2 rounded-xl text-center">
                      <span className="text-[10px] text-slate-600 font-bold uppercase block">Status</span>
                      <div className="text-[11px] font-bold">
                        <span className="text-emerald-700">{summary.availableCount} Avail</span>
                        <span className="mx-1 text-slate-300">/</span>
                        <span className="text-rose-700">{summary.holdCount} Hold</span>
                      </div>
                    </div>
                  </div>

                  {/* MOBILE CONTROLS ROW (< md screens) */}
                  <div className="flex flex-col gap-2 md:hidden">
                    <div className="relative w-full">
                      <Search className="w-3.5 h-3.5 absolute left-3 top-2.5 text-slate-400" />
                      <input
                        type="text"
                        value={searchQuery}
                        onChange={(e) => setSearchQuery(e.target.value)}
                        placeholder="Search receipt, marka, item, container..."
                        className="w-full pl-9 pr-3 py-1.5 bg-slate-50 border border-slate-300 rounded-lg text-xs font-medium focus:ring-2 focus:ring-emerald-500 focus:outline-none"
                      />
                    </div>

                    <div className="flex items-center justify-between gap-2">
                      <div className="inline-flex rounded-lg border border-slate-300 p-0.5 bg-slate-100 text-xs">
                        <button
                          type="button"
                          onClick={() => setMobileReceiptsView('cards')}
                          className={`px-3 py-1 rounded-md font-bold text-xs transition ${
                            mobileReceiptsView === 'cards'
                              ? 'bg-emerald-600 text-white shadow-2xs'
                              : 'text-slate-600 hover:text-slate-900'
                          }`}
                        >
                          📱 Cards
                        </button>
                        <button
                          type="button"
                          onClick={() => setMobileReceiptsView('table')}
                          className={`px-3 py-1 rounded-md font-bold text-xs transition ${
                            mobileReceiptsView === 'table'
                              ? 'bg-emerald-600 text-white shadow-2xs'
                              : 'text-slate-600 hover:text-slate-900'
                          }`}
                        >
                          📊 Table
                        </button>
                      </div>

                      {/* PROMINENT SAVE BUTTON FOR SALES HEAD ON TOP OF SHEET */}
                      {isSalesHeadOrDev && (
                        <button
                          type="button"
                          disabled={isSavingAll}
                          onClick={handleSaveAllSheetData}
                          className={`px-4 py-1.5 rounded-lg text-xs font-black flex items-center space-x-1.5 shadow-md transition active:scale-95 disabled:opacity-50 ${
                            Object.keys(sheetEdits).length > 0
                              ? 'bg-gradient-to-r from-emerald-600 via-teal-600 to-green-600 hover:from-emerald-500 hover:to-teal-500 text-white ring-2 ring-emerald-400 animate-pulse'
                              : 'bg-emerald-700 hover:bg-emerald-600 text-white'
                          }`}
                          title="Convert and save all entered rates, salesperson assignments, and remarks to DB"
                        >
                          <Save className="w-3.5 h-3.5" />
                          <span>{isSavingAll ? 'Saving to Database...' : '💾 Save All Sheet Data to DB'}</span>
                          {Object.keys(sheetEdits).length > 0 && (
                            <span className="px-1.5 py-0.5 bg-amber-400 text-slate-950 rounded-full text-[10px] font-black">
                              {Object.keys(sheetEdits).length} pending
                            </span>
                          )}
                        </button>
                      )}

                      {isSalesHeadOrDev && (
                        <button
                          type="button"
                          disabled={autoFillingRemarks}
                          onClick={handleAutoFillAllClearanceRemarks}
                          className="px-3 py-1.5 rounded-lg text-xs font-black bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 text-white flex items-center space-x-1 shadow-xs transition"
                          title="Calculate simple-English India-China clearance requirements, BIS rules, Risk % & reasons across all Warehouse & Loaded DB items"
                        >
                          <span>{autoFillingRemarks ? '⏳ Filling...' : '✨ Auto-Fill BIS & Risk Remarks'}</span>
                        </button>
                      )}

                      <button
                        type="button"
                        onClick={handleExportExcel}
                        className="px-3 py-1.5 bg-white hover:bg-slate-100 border border-slate-300 rounded-lg text-xs font-semibold text-slate-700 flex items-center space-x-1.5 shadow-2xs transition"
                        title="Download as Excel Sheet"
                      >
                        <Download className="w-3.5 h-3.5 text-emerald-600" />
                        <span>Export Excel</span>
                      </button>
                    </div>
                  </div>

                  {/* Status Banner for Bulk Save */}
                  {saveAllStatusMsg && (
                    <div
                      className={`p-2.5 rounded-xl text-xs font-bold flex items-center space-x-2 border shadow-sm ${
                        saveAllStatusMsg.type === 'success'
                          ? 'bg-emerald-50 text-emerald-900 border-emerald-400'
                          : 'bg-red-50 text-red-900 border-red-400'
                      }`}
                    >
                      <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
                      <span>{saveAllStatusMsg.text}</span>
                    </div>
                  )}

                  {/* DESKTOP SUMMARY & SEARCH BAR (>= md screens) */}
                  <div className="hidden md:flex flex-wrap items-center justify-between gap-3 text-xs text-slate-600">
                    <div className="flex flex-wrap items-center gap-3">
                      <span className="font-semibold text-slate-900">
                        Loaded Receipts: <strong className="text-emerald-700">{summary.totalReceipts}</strong>
                      </span>
                      <span>|</span>
                      <span>
                        Total CTN: <strong>{summary.totalCtn}</strong>
                      </span>
                      <span>|</span>
                      <span>
                        Total CBM: <strong>{summary.totalCbm} m³</strong>
                      </span>
                      <span>|</span>
                      <span>
                        Total Wt: <strong>{summary.totalWeight} KG</strong>
                      </span>
                      <span>|</span>
                      <span className="text-amber-800 font-semibold bg-amber-50 px-2 py-0.5 rounded border border-amber-200">
                        Avg KGS/CBM: <strong className="text-amber-900">{summary.avgKgsPerCbm}</strong>
                      </span>
                      <span>|</span>
                      <span className="text-emerald-700 font-semibold">
                        Available: {summary.availableCount}
                      </span>
                      <span>|</span>
                      <span className="text-rose-700 font-semibold">
                        On Hold: {summary.holdCount}
                      </span>
                    </div>

                    <div className="flex items-center space-x-2">
                      <div className="relative w-48 sm:w-64">
                        <Search className="w-3.5 h-3.5 absolute left-2.5 top-2.5 text-slate-400" />
                        <input
                          type="text"
                          value={searchQuery}
                          onChange={(e) => setSearchQuery(e.target.value)}
                          placeholder="Type-search in sheet..."
                          className="w-full pl-8 pr-3 py-1 bg-white border border-slate-300 rounded text-xs focus:ring-2 focus:ring-emerald-500 focus:outline-none"
                        />
                      </div>
                      {/* PROMINENT SAVE BUTTON ON DESKTOP TOOLBAR */}
                      {isSalesHeadOrDev && (
                        <button
                          type="button"
                          disabled={isSavingAll}
                          onClick={handleSaveAllSheetData}
                          className={`px-4 py-1.5 rounded-lg text-xs font-black flex items-center space-x-1.5 shadow-md transition active:scale-95 disabled:opacity-50 ${
                            Object.keys(sheetEdits).length > 0
                              ? 'bg-gradient-to-r from-emerald-600 via-teal-600 to-green-600 hover:from-emerald-500 hover:to-teal-500 text-white ring-2 ring-emerald-400 animate-pulse'
                              : 'bg-emerald-700 hover:bg-emerald-600 text-white'
                          }`}
                          title="Convert and save all entered rates, salesperson assignments, and remarks to DB"
                        >
                          <Save className="w-3.5 h-3.5" />
                          <span>{isSavingAll ? 'Saving to Database...' : '💾 Save All Sheet Data to DB'}</span>
                          {Object.keys(sheetEdits).length > 0 && (
                            <span className="px-1.5 py-0.5 bg-amber-400 text-slate-950 rounded-full text-[10px] font-black">
                              {Object.keys(sheetEdits).length} pending
                            </span>
                          )}
                        </button>
                      )}

                      <button
                        onClick={handleExportExcel}
                        className="px-3 py-1 bg-white hover:bg-slate-100 border border-slate-300 rounded text-xs font-semibold text-slate-700 flex items-center space-x-1 shadow-2xs transition"
                        title="Download as Excel Sheet"
                      >
                        <Download className="w-3.5 h-3.5 text-emerald-600" />
                        <span>Export</span>
                      </button>
                    </div>
                  </div>
                </div>
              )}
            </div>

            {/* CONTAINER DIRECTORY TABLE (Shown when in Container mode and either Directory view is chosen OR no container selected yet) */}
            {mode === 'container' && (containerViewMode === 'directory' || selectedContainers.length === 0) ? (
              <div className="bg-white rounded-xl shadow-xs border border-slate-300 overflow-hidden space-y-3 p-4 animate-in fade-in">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-3 border-b border-slate-200">
                  <div className="flex items-center space-x-2.5">
                    <div className="w-8 h-8 rounded-lg bg-emerald-100 text-emerald-800 flex items-center justify-center font-bold">
                      <Boxes className="w-5 h-5 text-emerald-700" />
                    </div>
                    <div>
                      <h3 className="font-bold text-sm text-slate-900 flex items-center space-x-2">
                        <span>Sales Head Container Directory</span>
                        <span className="text-[11px] bg-emerald-100 text-emerald-800 px-2 py-0.5 rounded-full font-mono font-bold">
                          {containers.length} Containers
                        </span>
                      </h3>
                      <p className="text-[11px] text-slate-500">
                        Click any container to open its cargo sheet. Check multiple boxes to open multiple containers.
                      </p>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <div className="relative w-64">
                      <Search className="w-3.5 h-3.5 absolute left-2.5 top-2.5 text-slate-400" />
                      <input
                        type="text"
                        value={containerSearch}
                        onChange={(e) => setContainerSearch(e.target.value)}
                        placeholder="Search Container, Carrier No, ETA, Port..."
                        className="w-full pl-8 pr-3 py-1.5 bg-slate-50 border border-slate-300 rounded-lg text-xs font-semibold focus:ring-2 focus:ring-emerald-500 focus:outline-none"
                      />
                    </div>

                    {selectedContainers.length > 0 && (
                      <button
                        onClick={() => {
                          setContainerViewMode('sheet');
                          executeLoadData('container', undefined, selectedContainers, undefined);
                        }}
                        className="px-3 py-1.5 bg-emerald-600 hover:bg-emerald-700 text-white rounded-lg text-xs font-bold shadow-xs transition flex items-center space-x-1.5 shrink-0"
                      >
                        <FileSpreadsheet className="w-3.5 h-3.5" />
                        <span>Open Selected Sheet ({selectedContainers.length})</span>
                      </button>
                    )}
                  </div>
                </div>

                {/* Mobile Container Directory Cards (< md screens) */}
                <div className="block md:hidden space-y-2.5 max-h-[66vh] overflow-y-auto p-1">
                  {filteredContainers.length === 0 ? (
                    <div className="py-8 text-center text-slate-500 text-xs bg-slate-50 rounded-xl border border-slate-200">
                      No containers found matching &quot;{containerSearch}&quot;.
                    </div>
                  ) : (
                    filteredContainers.map((c, idx) => {
                      const isSelected = selectedContainers.includes(c.container);
                      return (
                        <div
                          key={c.container}
                          onClick={() => handleOpenSingleContainer(c.container)}
                          className={`p-3 rounded-xl border transition shadow-2xs space-y-2 cursor-pointer ${
                            isSelected
                              ? 'bg-emerald-50/90 border-emerald-400 ring-2 ring-emerald-300'
                              : 'bg-white border-slate-200 hover:border-emerald-300'
                          }`}
                        >
                          <div className="flex items-start justify-between">
                            <div className="flex items-center space-x-2">
                              <input
                                type="checkbox"
                                checked={isSelected}
                                onChange={() => handleSelectContainerRow(c.container)}
                                onClick={(e) => e.stopPropagation()}
                                className="rounded text-emerald-600 focus:ring-emerald-500 h-4 w-4 cursor-pointer"
                              />
                              <div>
                                <span className="inline-flex items-center gap-1.5">
                                  <span className="font-mono font-black text-emerald-800 text-xs">{c.container}</span>
                                  <SundayKiteCodeBadge
                                    code={encodeSundayKiteContainer(c.container)}
                                    showPill
                                    className="text-[10.5px]"
                                  />
                                </span>
                                {c.containerNumber && c.containerNumber !== '—' && (
                                  <div className="text-[10px] text-slate-500 font-mono">
                                    Carrier: <span className="font-bold text-slate-700">{c.containerNumber}</span>
                                  </div>
                                )}
                              </div>
                            </div>
                            <span className="text-xs font-mono font-bold text-emerald-700 bg-emerald-100 px-2 py-0.5 rounded-full border border-emerald-200">
                              ETA: {c.eta || 'Pending'}
                            </span>
                          </div>

                          <div className="grid grid-cols-2 gap-2 text-[11px] bg-slate-50 p-2 rounded-lg text-slate-700">
                            <div>
                              <span className="text-slate-400 block text-[10px]">Loading Date</span>
                              <span className="font-mono font-semibold">{c.loadingDate || '—'}</span>
                            </div>
                            <div>
                              <span className="text-slate-400 block text-[10px]">Port</span>
                              <span className="font-semibold truncate block">{c.portName || '—'}</span>
                            </div>
                            <div>
                              <span className="text-slate-400 block text-[10px]">Total Cartons</span>
                              <span className="font-mono font-bold text-slate-900">{c.totalQuantity || 0} CTN</span>
                            </div>
                            <div>
                              <span className="text-slate-400 block text-[10px]">Last Update</span>
                              <span className="font-mono text-slate-600">{c.lastUpdate || '—'}</span>
                            </div>
                          </div>

                          <div className="flex items-center gap-2 pt-0.5">
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                handleOpenSingleContainer(c.container);
                              }}
                              className="w-full py-1.5 bg-emerald-600 hover:bg-emerald-700 text-white rounded-lg font-bold text-xs shadow-xs transition flex items-center justify-center space-x-1"
                            >
                              <FileSpreadsheet className="w-3.5 h-3.5" />
                              <span>Open Cargo Sheet</span>
                            </button>
                          </div>
                        </div>
                      );
                    })
                  )}
                </div>

                {/* Desktop Table (>= md screens) */}
                <div className="hidden md:block overflow-x-auto max-h-[66vh] scrollbar-thin border border-slate-200 rounded-lg">
                  <table className="w-full text-left border-collapse text-xs select-text">
                    <thead className="sticky top-0 z-10 bg-slate-900 text-white font-semibold text-[11px] uppercase tracking-wider">
                      <tr>
                        <th className="py-2.5 px-3 border-r border-slate-800 text-center w-12">Select</th>
                        <th className="py-2.5 px-3 border-r border-slate-800 whitespace-nowrap">CONTAINER NO.</th>
                        <th className="py-2.5 px-3 border-r border-slate-800 whitespace-nowrap">ACTUAL CONTAINER</th>
                        <th className="py-2.5 px-3 border-r border-slate-800 whitespace-nowrap">ETA</th>
                        <th className="py-2.5 px-3 border-r border-slate-800 whitespace-nowrap">LOADING DATE</th>
                        <th className="py-2.5 px-3 border-r border-slate-800 whitespace-nowrap">PORT NAME</th>
                        <th className="py-2.5 px-3 border-r border-slate-800 whitespace-nowrap">PORT DATE</th>
                        <th className="py-2.5 px-3 border-r border-slate-800 whitespace-nowrap">LAST UPDATE</th>
                        <th className="py-2.5 px-3 border-r border-slate-800 text-right whitespace-nowrap">TOTAL CTN</th>
                        <th className="py-2.5 px-3 text-center whitespace-nowrap">ACTION</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-200">
                      {filteredContainers.length === 0 ? (
                        <tr>
                          <td colSpan={10} className="py-8 text-center text-slate-500 text-xs">
                            No containers found matching &quot;{containerSearch}&quot;.
                          </td>
                        </tr>
                      ) : (
                        filteredContainers.map((c, idx) => {
                          const isSelected = selectedContainers.includes(c.container);
                          return (
                            <tr
                              key={c.container}
                              onClick={() => handleOpenSingleContainer(c.container)}
                              className={`cursor-pointer transition hover:bg-emerald-50/70 ${
                                isSelected
                                  ? 'bg-emerald-50/80 font-semibold'
                                  : idx % 2 === 0
                                  ? 'bg-white'
                                  : 'bg-slate-50/50'
                              }`}
                            >
                              <td
                                className="py-2 px-3 border-r border-slate-200 text-center"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  handleSelectContainerRow(c.container);
                                }}
                              >
                                <input
                                  type="checkbox"
                                  checked={isSelected}
                                  onChange={() => handleSelectContainerRow(c.container)}
                                  className="rounded text-emerald-600 focus:ring-emerald-500 h-4 w-4"
                                />
                              </td>
                              <td className="py-2 px-3 border-r border-slate-200 font-mono font-bold text-emerald-800 whitespace-nowrap">
                                <span className="inline-flex items-center gap-1.5">
                                  <span className="font-mono font-black text-emerald-800 text-xs">{c.container}</span>
                                  <SundayKiteCodeBadge
                                    code={encodeSundayKiteContainer(c.container)}
                                    showPill
                                    className="text-[10.5px]"
                                  />
                                </span>
                              </td>
                              <td className="py-2 px-3 border-r border-slate-200 font-mono text-slate-700 whitespace-nowrap">
                                {c.containerNumber || '—'}
                              </td>
                              <td className="py-2 px-3 border-r border-slate-200 font-mono text-emerald-700 whitespace-nowrap font-bold">
                                {c.eta || 'Pending'}
                              </td>
                              <td className="py-2 px-3 border-r border-slate-200 font-mono text-slate-600 whitespace-nowrap">
                                {c.loadingDate || '—'}
                              </td>
                              <td className="py-2 px-3 border-r border-slate-200 text-slate-800 whitespace-nowrap">
                                {c.portName || '—'}
                              </td>
                              <td className="py-2 px-3 border-r border-slate-200 font-mono text-slate-600 whitespace-nowrap">
                                {c.portDate || '—'}
                              </td>
                              <td className="py-2 px-3 border-r border-slate-200 font-mono text-slate-500 text-[11px] whitespace-nowrap">
                                {c.lastUpdate || '—'}
                              </td>
                              <td className="py-2 px-3 border-r border-slate-200 text-right font-mono font-bold text-slate-900 whitespace-nowrap">
                                {c.totalQuantity || 0}
                              </td>
                              <td className="py-2 px-3 text-center whitespace-nowrap">
                                <button
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    handleOpenSingleContainer(c.container);
                                  }}
                                  className="px-2.5 py-1 bg-emerald-600 hover:bg-emerald-700 text-white rounded font-bold text-[11px] shadow-2xs transition inline-flex items-center space-x-1"
                                >
                                  <FileSpreadsheet className="w-3 h-3" />
                                  <span>Open Sheet</span>
                                </button>
                              </td>
                            </tr>
                          );
                        })
                      )}
                    </tbody>
                  </table>
                </div>
              </div>
            ) : !hasLoadedOnce ? (
              /* EMPTY STATE BANNER (NO DATA PRELOADED) */
              <div className="bg-white rounded-xl shadow-xs border border-dashed border-slate-300 p-12 text-center">
                <div className="w-14 h-14 bg-emerald-50 text-emerald-700 rounded-2xl flex items-center justify-center mx-auto mb-3 shadow-2xs">
                  <FileSpreadsheet className="w-7 h-7" />
                </div>
                <h3 className="text-base font-bold text-slate-900">
                  No Data Preloaded
                </h3>
                <p className="text-xs text-slate-500 max-w-md mx-auto mt-1 leading-relaxed">
                  Please select Warehouse and Date(s) from the calendar, or search by Container / Marka above. Data loads automatically upon selection.
                </p>
              </div>
            ) : filteredReceipts.length === 0 ? (
              <div className="bg-white rounded-xl shadow-xs border border-slate-200 p-10 text-center text-slate-500 text-xs">
                No receipts found for the selected criteria.
              </div>
            ) : (
              /* GOOGLE SHEET TABLE */
              <div className="bg-white rounded-xl shadow-xs border border-slate-300 overflow-hidden space-y-2">
                {/* Top Toolbar for Warehouse Date-Wise Sheet */}
                {mode === 'warehouse_date' && selectedWarehouses.length > 0 && (
                  <div className="bg-emerald-50/90 border-b border-emerald-300 px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs">
                    <div className="flex items-center space-x-2 flex-wrap">
                      <span className="font-extrabold text-emerald-950 flex items-center gap-1.5">
                        <Warehouse className="w-4 h-4 text-emerald-700" />
                        Warehouse Date-Wise Sheet:
                      </span>
                      <span className="bg-white text-emerald-900 border border-emerald-300 px-2.5 py-0.5 rounded-md font-bold text-xs shadow-2xs">
                        {selectedWarehouses.join(', ')}
                      </span>
                      {selectedDates.length > 0 && (
                        <span className="text-slate-600 font-mono text-xs">
                          ({selectedDates.join(', ')})
                        </span>
                      )}
                      <span className="text-emerald-800 text-xs font-semibold">
                        • {filteredReceipts.length} items loaded
                      </span>
                    </div>

                    <div className="flex items-center space-x-2">
                      {isSalesHeadOrDev && (
                        <button
                          type="button"
                          disabled={isSavingAll}
                          onClick={handleSaveAllSheetData}
                          className={`px-4 py-1.5 rounded-lg text-xs font-black flex items-center space-x-1.5 shadow-md transition active:scale-95 disabled:opacity-50 ${
                            Object.keys(sheetEdits).length > 0
                              ? 'bg-gradient-to-r from-emerald-600 via-teal-600 to-green-600 hover:from-emerald-500 hover:to-teal-500 text-white ring-2 ring-emerald-400 animate-pulse'
                              : 'bg-emerald-700 hover:bg-emerald-600 text-white'
                          }`}
                          title="Confirm and save all warehouse rates, salesperson assignments, and remarks to DB"
                        >
                          <Save className="w-3.5 h-3.5" />
                          <span>{isSavingAll ? 'Saving to Database...' : '💾 Save Warehouse Sheet to DB'}</span>
                          {Object.keys(sheetEdits).length > 0 && (
                            <span className="px-1.5 py-0.5 bg-amber-400 text-slate-950 rounded-full text-[10px] font-black">
                              {Object.keys(sheetEdits).length} pending
                            </span>
                          )}
                        </button>
                      )}

                      {isSalesHeadOrDev && (
                        <button
                          type="button"
                          disabled={autoFillingRemarks}
                          onClick={handleAutoFillAllClearanceRemarks}
                          className="px-3 py-1.5 rounded-lg text-xs font-black bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 text-white flex items-center space-x-1 shadow-xs transition"
                          title="Calculate simple-English India-China clearance requirements, BIS rules, Risk % & reasons across all Warehouse & Loaded DB items"
                        >
                          <span>{autoFillingRemarks ? '⏳ Filling...' : '✨ Auto-Fill BIS & Risk Remarks'}</span>
                        </button>
                      )}

                      <button
                        type="button"
                        onClick={handleExportExcel}
                        className="px-3 py-1.5 bg-white hover:bg-slate-100 border border-slate-300 rounded-lg text-xs font-semibold text-slate-700 flex items-center space-x-1.5 shadow-2xs transition"
                        title="Download as Excel Sheet"
                      >
                        <Download className="w-3.5 h-3.5 text-emerald-600" />
                        <span>Export Excel</span>
                      </button>
                    </div>
                  </div>
                )}

                {/* Top Toolbar for Container-Wise Sheet */}
                {mode === 'container' && selectedContainers.length > 0 && (
                  <div className="bg-emerald-50/90 border-b border-emerald-300 px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs">
                    <div className="flex items-center space-x-2 flex-wrap">
                      <span className="font-extrabold text-emerald-950 flex items-center gap-1.5">
                        <Boxes className="w-4 h-4 text-emerald-700" />
                        Container-Wise Cargo Sheet:
                      </span>
                      <div className="flex flex-wrap gap-1">
                        {selectedContainers.map((cName) => (
                          <span
                            key={cName}
                            className="bg-white text-emerald-900 border border-emerald-300 px-2.5 py-0.5 rounded-md font-mono font-bold text-xs shadow-2xs"
                          >
                            {cName}
                          </span>
                        ))}
                      </div>
                      <span className="text-emerald-800 text-xs font-semibold">
                        • {filteredReceipts.length} items loaded
                      </span>
                    </div>

                    <div className="flex items-center space-x-2">
                      {isSalesHeadOrDev && (
                        <button
                          type="button"
                          disabled={isSavingAll}
                          onClick={handleSaveAllSheetData}
                          className={`px-4 py-1.5 rounded-lg text-xs font-black flex items-center space-x-1.5 shadow-md transition active:scale-95 disabled:opacity-50 ${
                            Object.keys(sheetEdits).length > 0
                              ? 'bg-gradient-to-r from-emerald-600 via-teal-600 to-green-600 hover:from-emerald-500 hover:to-teal-500 text-white ring-2 ring-emerald-400 animate-pulse'
                              : 'bg-emerald-700 hover:bg-emerald-600 text-white'
                          }`}
                          title="Confirm and save all container rates, salesperson assignments, and remarks to DB"
                        >
                          <Save className="w-3.5 h-3.5" />
                          <span>{isSavingAll ? 'Saving to Database...' : '💾 Save Container Sheet to DB'}</span>
                          {Object.keys(sheetEdits).length > 0 && (
                            <span className="px-1.5 py-0.5 bg-amber-400 text-slate-950 rounded-full text-[10px] font-black">
                              {Object.keys(sheetEdits).length} pending
                            </span>
                          )}
                        </button>
                      )}

                      <button
                        onClick={() => setContainerViewMode('directory')}
                        className="px-3 py-1.5 bg-white hover:bg-emerald-100 text-emerald-800 border border-emerald-300 rounded-lg font-bold text-xs transition flex items-center space-x-1.5 shadow-2xs cursor-pointer"
                      >
                        <Boxes className="w-3.5 h-3.5" />
                        <span>📋 View Container Directory</span>
                      </button>

                      {isSalesHeadOrDev && (
                        <button
                          type="button"
                          disabled={autoFillingRemarks}
                          onClick={handleAutoFillAllClearanceRemarks}
                          className="px-3 py-1.5 rounded-lg text-xs font-black bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 text-white flex items-center space-x-1 shadow-xs transition"
                          title="Calculate simple-English India-China clearance requirements, BIS rules, Risk % & reasons across all Warehouse & Loaded DB items"
                        >
                          <span>{autoFillingRemarks ? '⏳ Filling...' : '✨ Auto-Fill BIS & Risk Remarks'}</span>
                        </button>
                      )}

                      <button
                        type="button"
                        onClick={handleExportExcel}
                        className="px-3 py-1.5 bg-white hover:bg-slate-100 border border-slate-300 rounded-lg text-xs font-semibold text-slate-700 flex items-center space-x-1.5 shadow-2xs transition"
                        title="Download as Excel Sheet"
                      >
                        <Download className="w-3.5 h-3.5 text-emerald-600" />
                        <span>Export Excel</span>
                      </button>
                    </div>
                  </div>
                )}

                {/* Status Confirmation Banner directly on top of sheet */}
                {saveAllStatusMsg && (
                  <div
                    className={`mx-3 mt-2 p-2.5 rounded-xl text-xs font-bold flex items-center space-x-2 border shadow-sm animate-in fade-in ${
                      saveAllStatusMsg.type === 'success'
                        ? 'bg-emerald-50 text-emerald-900 border-emerald-400'
                        : 'bg-red-50 text-red-900 border-red-400'
                    }`}
                  >
                    <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
                    <span>{saveAllStatusMsg.text}</span>
                  </div>
                )}
                {/* MOBILE RECEIPTS CARD DECK (< md screens and when mobileReceiptsView === 'cards') */}
                <div
                  className={`space-y-3 p-3 max-h-[74vh] overflow-y-auto bg-slate-50/70 ${
                    mobileReceiptsView === 'cards' ? 'block md:hidden' : 'hidden'
                  }`}
                >
                  {filteredReceipts.map((row, idx) => {
                    const rowNum = idx + 1;
                    const isHold = row.salesStatus === 'Hold';
                    const isAvailable = row.salesStatus === 'Available to Deliver';
                    const hasDisc = row.salesDiscrepancy?.hasDiscrepancy;
                    const discStatus = row.salesDiscrepancy?.status || 'Pending';

                    const rateKey = `${row.receipt}_rate`;
                    const personKey = `${row.receipt}_salesPerson`;
                    const remarksKey = `${row.receipt}_remarks`;

                    const w = parseMetricNumber(row.weight);
                    const v = parseMetricNumber(row.volume);
                    const ratio = v > 0 && w > 0 ? (w / v).toFixed(1) : '—';
                    const isHeavy = v > 0 && w / v > 200;

                    return (
                      <div
                        key={row.receipt}
                        className={`p-3.5 rounded-2xl border transition shadow-2xs space-y-3 ${
                          isHold
                            ? 'bg-rose-50/80 border-rose-300 ring-1 ring-rose-200'
                            : isAvailable
                            ? 'bg-emerald-50/70 border-emerald-300 ring-1 ring-emerald-200'
                            : 'bg-white border-slate-200'
                        }`}
                      >
                        {/* Header: Row #, Receipt #, Date & Status Badge */}
                        <div className="flex items-start justify-between gap-2">
                          <div>
                            <div className="flex items-center space-x-1.5">
                              <span className="text-[10px] text-slate-400 font-mono bg-slate-100 px-1 rounded">
                                #{rowNum}
                              </span>
                              <span className="font-mono font-black text-slate-900 text-sm">
                                {row.receipt}
                              </span>
                              <button
                                type="button"
                                onClick={() => {
                                  navigator.clipboard.writeText(row.receipt);
                                }}
                                className="text-slate-400 hover:text-slate-700 p-0.5"
                                title="Copy Receipt Number"
                              >
                                <Copy className="w-3 h-3" />
                              </button>
                            </div>
                            <div className="text-[10px] text-slate-500 font-mono mt-0.5">
                              Date: <strong className="text-slate-700">{row.date || 'N/A'}</strong>
                              {row.warehouse && <span className="ml-1 text-slate-400">({row.warehouse})</span>}
                            </div>
                          </div>

                          <div>
                            {isSalesHeadOrDev ? (
                              <button
                                type="button"
                                onClick={() => {
                                  setHoldTarget({
                                    receipt: row.receipt,
                                    warehouse: row.warehouse,
                                    currentStatus: row.salesStatus,
                                    currentHoldReason: row.holdReason,
                                  });
                                  setHoldModalOpen(true);
                                }}
                                className={`px-2.5 py-1 rounded-lg text-[10px] font-black uppercase tracking-wider transition flex items-center space-x-1 shadow-2xs ${
                                  isHold
                                    ? 'bg-rose-100 text-rose-800 border border-rose-300 hover:bg-rose-200'
                                    : isAvailable
                                    ? 'bg-emerald-100 text-emerald-800 border border-emerald-300 hover:bg-emerald-200'
                                    : 'bg-blue-50 text-blue-800 border border-blue-200 hover:bg-blue-100'
                                }`}
                              >
                                {isHold ? (
                                  <>
                                    <PauseCircle className="w-3 h-3 text-rose-600" />
                                    <span>HOLD</span>
                                  </>
                                ) : isAvailable ? (
                                  <>
                                    <Truck className="w-3 h-3 text-emerald-600" />
                                    <span>AVAILABLE</span>
                                  </>
                                ) : (
                                  <>
                                    <RotateCcw className="w-3 h-3 text-blue-600" />
                                    <span>NORMAL</span>
                                  </>
                                )}
                              </button>
                            ) : (
                              <span
                                className={`px-2.5 py-0.5 rounded text-[10px] font-bold ${
                                  isHold
                                    ? 'bg-rose-100 text-rose-800 border border-rose-300'
                                    : isAvailable
                                    ? 'bg-emerald-100 text-emerald-800 border border-emerald-300'
                                    : 'bg-blue-50 text-blue-800 border border-blue-200'
                                }`}
                              >
                                {row.salesStatus || 'Normal'}
                              </span>
                            )}
                          </div>
                        </div>

                        {/* Marka & Commodity / Item Name */}
                        <div className="space-y-1">
                          <div className="flex items-center space-x-2">
                            <span className="text-[10px] text-slate-500 font-semibold uppercase">Marka:</span>
                            <span className="font-bold text-xs px-2 py-0.5 rounded bg-emerald-100 text-emerald-900 border border-emerald-300 font-mono">
                              {row.mainMarka || row.subMarka || '—'}
                            </span>
                          </div>
                          <p className="text-xs font-semibold text-slate-900 leading-snug">
                            {row.commodity || 'N/A'}
                          </p>
                          {row.chinese && (
                            <p className="text-[10px] text-slate-400 font-sans">{row.chinese}</p>
                          )}
                        </div>

                        {/* Logistics Details (Container, Loading Date, ETA) */}
                        <div className="flex flex-wrap items-center gap-2 text-[11px] bg-slate-100/70 p-2 rounded-xl text-slate-700">
                          {row.container ? (
                            <span className="inline-flex items-center gap-1 font-mono font-bold text-blue-800">
                              <span>📦 {row.container}</span>
                              <SundayKiteCodeBadge code={encodeSundayKiteContainer(row.container)} showPill className="text-[10px]" />
                              {row.containerNumber ? <span>({row.containerNumber})</span> : null}
                            </span>
                          ) : (
                            <span className="text-slate-400 italic">Not Loaded</span>
                          )}
                          <span>•</span>
                          <span>ETA: <strong className="text-emerald-800 font-mono">{row.eta || 'Pending'}</strong></span>
                          <span>•</span>
                          <span>Load: <strong className="text-slate-600 font-mono">{row.loadingDate || '—'}</strong></span>
                        </div>

                        {/* Cargo Metrics 4-Grid */}
                        <div className="grid grid-cols-4 gap-1 p-2 bg-white border border-slate-200 rounded-xl text-center text-xs">
                          <div>
                            <span className="text-[10px] text-slate-400 block font-medium">CTN</span>
                            <span className="font-mono font-black text-slate-900">{row.quantity || 0}</span>
                          </div>
                          <div className="border-x border-slate-100">
                            <span className="text-[10px] text-slate-400 block font-medium">CBM</span>
                            <span className="font-mono font-bold text-slate-800">{row.volume || '0'}</span>
                          </div>
                          <div className="border-r border-slate-100">
                            <span className="text-[10px] text-slate-400 block font-medium">WT (KG)</span>
                            <span className="font-mono font-bold text-slate-800">{row.weight || '0'}</span>
                          </div>
                          <div className={isHeavy ? 'bg-red-50 rounded' : ''}>
                            <span className="text-[10px] text-slate-400 block font-medium">KGS/CBM</span>
                            <span className={`font-mono font-bold ${isHeavy ? 'text-red-700 font-black' : 'text-slate-900'}`}>
                              {ratio}
                            </span>
                            {isHeavy && <span className="text-[8px] bg-red-600 text-white px-1 rounded block mt-0.5">HEAVY</span>}
                          </div>
                        </div>

                        {/* Inline Controls (Rate, Salesperson, Remarks) */}
                        <div className="space-y-2 bg-slate-50/80 p-2.5 rounded-xl border border-slate-200/80 text-xs">
                          {/* Rate input */}
                          <div className="flex items-center space-x-2">
                            <label className="text-[11px] font-bold text-slate-700 w-16 shrink-0">
                              Rate {isSalesHeadOrDev ? '✏️' : '🔒'}:
                            </label>
                            {isSalesHeadOrDev ? (
                              <div className="flex-1 flex flex-col space-y-1">
                                <input
                                  type="text"
                                  value={sheetEdits[row.receipt]?.rate !== undefined ? sheetEdits[row.receipt].rate : (row.rate || '')}
                                  onChange={(e) => handleSheetRateChange(row.receipt, row.warehouse, e.target.value)}
                                  onKeyDown={(e) => {
                                    if (e.key === 'Enter') {
                                      e.currentTarget.blur();
                                    }
                                  }}
                                  onBlur={(e) => {
                                    handleCellSave(row.receipt, row.warehouse, 'rate', e.target.value);
                                  }}
                                  placeholder="Enter rate..."
                                  className={`w-full px-2.5 py-1.5 bg-white border rounded-lg text-xs font-mono font-bold focus:ring-2 focus:outline-none ${
                                    sheetEdits[row.receipt]?.rate !== undefined
                                      ? 'border-amber-400 text-slate-800 focus:ring-amber-400'
                                      : row.rateCostColor === 'GREEN'
                                      ? 'border-emerald-500 bg-emerald-50/40 text-emerald-900 focus:ring-emerald-500'
                                      : row.rateCostColor === 'RED'
                                      ? 'border-rose-500 bg-rose-50/40 text-rose-900 focus:ring-rose-500'
                                      : row.rateCostColor === 'NORMAL'
                                      ? 'border-yellow-500 bg-yellow-50/60 text-yellow-900 focus:ring-yellow-500'
                                      : 'border-slate-300 text-emerald-800 focus:ring-emerald-500'
                                  }`}
                                />
                                <div className="flex items-center justify-between gap-1">
                                  {sheetEdits[row.receipt]?.rate !== undefined ? (
                                    <span className="inline-flex items-center space-x-1 text-[10px] font-bold text-amber-700">
                                      <span className="w-2 h-2 rounded-full bg-amber-500 animate-pulse shrink-0" />
                                      <span>Unsaved (Enter/Blur)</span>
                                    </span>
                                  ) : row.rateCostColor ? (
                                    <button
                                      type="button"
                                      onClick={() => setActiveFlagInfo({ row, tab: 'all' })}
                                      title={row.rateCostReason || row.rateCostTag}
                                      className={`inline-flex items-center space-x-1 px-1.5 py-0.5 rounded-full border text-[10px] font-black shrink-0 shadow-2xs ${
                                        row.rateCostColor === 'GREEN'
                                          ? 'bg-emerald-50 border-emerald-300'
                                          : row.rateCostColor === 'RED'
                                          ? 'bg-rose-50 border-rose-300'
                                          : 'bg-yellow-50 border-yellow-400'
                                      }`}
                                    >
                                      <span
                                        className={`w-2 h-2 rounded-full ${
                                          row.rateCostColor === 'GREEN'
                                            ? 'bg-emerald-500'
                                            : row.rateCostColor === 'RED'
                                            ? 'bg-rose-500'
                                            : 'bg-yellow-500'
                                        }`}
                                      />
                                      <span
                                        className={
                                          row.rateCostColor === 'GREEN'
                                            ? 'text-emerald-700'
                                            : row.rateCostColor === 'RED'
                                            ? 'text-rose-700'
                                            : 'text-yellow-800'
                                        }
                                      >
                                        {row.rateDiffPct > 0 ? `+${row.rateDiffPct}%` : `${row.rateDiffPct || 0}%`}
                                        {row.rateCostUnit ? ` · ${row.rateCostUnit}` : ''}
                                      </span>
                                    </button>
                                  ) : <span />}
                                  <div className="flex items-center space-x-1">
                                    {savingCells[rateKey] && <span className="text-amber-600 animate-pulse text-xs">💾</span>}
                                    {savedSuccessCells[rateKey] && <span className="text-emerald-600 font-bold text-xs">✓</span>}
                                  </div>
                                </div>
                              </div>
                            ) : (
                              <div className="flex items-center space-x-1.5">
                                <span className="font-bold text-emerald-800">{row.rate || 'Unassigned'}</span>
                                {row.rateCostColor && (
                                  <span
                                    title={row.rateCostReason || row.rateCostTag}
                                    className="inline-flex items-center space-x-1 px-1.5 py-0.5 rounded-full border bg-white text-[10px] font-black"
                                  >
                                    <span className={`w-2 h-2 rounded-full ${row.rateCostColor === 'GREEN' ? 'bg-emerald-500' : row.rateCostColor === 'RED' ? 'bg-rose-500' : 'bg-yellow-500'}`} />
                                    <span className={row.rateCostColor === 'GREEN' ? 'text-emerald-700' : row.rateCostColor === 'RED' ? 'text-rose-700' : 'text-yellow-800'}>
                                      {row.rateDiffPct > 0 ? `+${row.rateDiffPct}%` : `${row.rateDiffPct || 0}%`}
                                    </span>
                                  </span>
                                )}
                              </div>
                            )}
                          </div>

                          {/* Sales Person select */}
                          <div className="flex items-center space-x-2">
                            <label className="text-[11px] font-bold text-slate-700 w-16 shrink-0">
                              Person 👤:
                            </label>
                            {isSalesHeadOrDev ? (
                              <div className="flex-1 flex items-center space-x-1">
                                <select
                                  value={sheetEdits[row.receipt]?.salesPerson !== undefined ? sheetEdits[row.receipt].salesPerson : (row.salesPerson || '')}
                                  onChange={(e) => handleSheetPersonChange(row.receipt, row.warehouse, e.target.value)}
                                  className="w-full px-2.5 py-1.5 bg-white border border-slate-300 rounded-lg text-xs focus:ring-2 focus:ring-emerald-500 focus:outline-none"
                                >
                                  <option value="">-- Assign Person --</option>
                                  {salesTeam.map((sp) => (
                                    <option key={sp.username} value={sp.name || sp.username}>
                                      {sp.name || sp.username}
                                    </option>
                                  ))}
                                </select>
                                {savingCells[personKey] && <span className="text-amber-600 animate-pulse text-xs">💾</span>}
                                {savedSuccessCells[personKey] && <span className="text-emerald-600 font-bold text-xs">✓</span>}
                              </div>
                            ) : (
                              <span className="font-medium text-slate-800">{row.salesPerson || 'Unassigned'}</span>
                            )}
                          </div>

                          {/* Remarks input */}
                          <div className="space-y-1">
                            <div className="flex items-center justify-between gap-2">
                              <label className="text-[11px] font-bold text-slate-700 shrink-0">
                                Remarks 💬:
                              </label>
                              <div className="flex flex-wrap items-center gap-1 text-[10px]">
                                <button
                                  type="button"
                                  onClick={() => setActiveFlagInfo({ row, tab: 'location' })}
                                  title={row.aiClearanceDetails?.splitNote || row.cargoLocationStatus || 'Click for cargo split & date rule'}
                                  className={`px-1.5 py-0.5 rounded font-bold border cursor-pointer hover:opacity-90 ${
                                    row.cargoLocationStatus === 'Goods Delivered'
                                      ? 'bg-teal-600 text-white border-teal-700'
                                      : row.cargoLocationStatus === 'In Container (Not Delivered)'
                                      ? 'bg-blue-600 text-white border-blue-700'
                                      : 'bg-slate-600 text-white border-slate-700'
                                  }`}
                                >
                                  {row.cargoLocationStatus === 'Goods Delivered'
                                    ? '✓ Goods Delivered'
                                    : row.cargoLocationStatus === 'In Container (Not Delivered)'
                                    ? '🚢 In Container (Not Delivered)'
                                    : row.loadedQuantity > 0 && row.remainingQuantity > 0
                                    ? `🏭 In WH (${row.remainingQuantity}/${row.quantity})`
                                    : '🏭 In Warehouse'}
                                </button>
                                {row.clearanceRiskPct !== undefined && (
                                  <button
                                    type="button"
                                    onClick={() => setActiveFlagInfo({ row, tab: 'risk' })}
                                    title={(row.aiClearanceDetails?.riskReasons || []).join(' | ') || 'Click for Risk reasons'}
                                    className={`px-1.5 py-0.5 rounded font-mono font-black cursor-pointer hover:opacity-90 ${
                                      Number(row.clearanceRiskPct ?? 0) >= 70
                                        ? 'bg-rose-100 text-rose-800 border border-rose-200'
                                        : Number(row.clearanceRiskPct ?? 0) >= 35
                                        ? 'bg-amber-100 text-amber-800 border border-amber-200'
                                        : 'bg-emerald-100 text-emerald-800 border border-emerald-200'
                                    }`}
                                  >
                                    Risk {row.clearanceRiskPct}%
                                  </button>
                                )}
                                <button
                                  type="button"
                                  onClick={() => setActiveFlagInfo({ row, tab: 'bis' })}
                                  title={
                                    row.aiClearanceDetails
                                      ? `${row.aiClearanceDetails.bisStandard || ''} • From: ${row.aiClearanceDetails.bisFrom || ''} • Until: ${row.aiClearanceDetails.bisUntil || ''}`
                                      : 'Click for BIS effective start & end dates'
                                  }
                                  className={`px-1.5 py-0.5 rounded font-bold border cursor-pointer hover:opacity-90 ${
                                    row.bisRequired
                                      ? 'bg-amber-100 text-amber-900 border-amber-300'
                                      : 'bg-emerald-100 text-emerald-900 border-emerald-300'
                                  }`}
                                >
                                  {row.bisRequired
                                    ? `BIS Req${row.aiClearanceDetails?.bisFrom && /^\d{4}/.test(row.aiClearanceDetails.bisFrom) ? ` (${row.aiClearanceDetails.bisFrom.slice(0, 7)})` : ''}`
                                    : 'No BIS'}
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setActiveFlagInfo({ row, tab: 'movement' })}
                                  title={row.aiClearanceDetails?.movementReason || row.clearanceMovementStatus || 'Click for movement restriction reason'}
                                  className={`px-1.5 py-0.5 rounded font-bold border cursor-pointer hover:opacity-90 ${
                                    row.clearanceMovementStatus === 'Movement Not Allowed'
                                      ? 'bg-rose-600 text-white border-rose-700'
                                      : row.clearanceMovementStatus === 'Movement Restricted'
                                      ? 'bg-orange-100 text-orange-900 border-orange-300'
                                      : 'bg-emerald-600 text-white border-emerald-700'
                                  }`}
                                >
                                  {row.clearanceMovementStatus || 'Movement Allowed'}
                                </button>
                                {(row.aiClearanceDetails?.chinaExportTaxFlag || /CN\s*EXPORT\s*TAX|EXPORT\s*TAX/i.test(row.aiClearanceSummary || '')) && (
                                  <button
                                    type="button"
                                    onClick={() => setActiveFlagInfo({ row, tab: 'risk' })}
                                    title={row.aiClearanceDetails?.chinaExportTaxReason || 'China Export Tax / VAT Rebate Alert'}
                                    className="px-1.5 py-0.5 rounded font-black border bg-rose-100 text-rose-800 border-rose-300 cursor-pointer hover:bg-rose-200"
                                  >
                                    CN Export Tax{row.aiClearanceDetails?.chinaExportTaxSince ? ` (${row.aiClearanceDetails.chinaExportTaxSince.slice(0, 7)})` : ''}
                                  </button>
                                )}
                                <RemarkTagsStrip row={row} onOpenModal={(tab) => setActiveFlagInfo({ row, tab })} />
                                <button
                                  type="button"
                                  onClick={() => setActiveFlagInfo({ row, tab: 'all' })}
                                  title={row.aiClearanceSummary || 'View Estimated Price, PL Anomaly, HSN, History & AI Clearance Remarks'}
                                  className="w-5 h-5 inline-flex items-center justify-center rounded-full bg-indigo-600 text-white font-black text-[11px] hover:bg-indigo-700 shadow-xs cursor-pointer"
                                >
                                  ?
                                </button>
                                {row.salesRemarksLockedBySalesHead && (
                                  <span className="px-1.5 py-0.5 rounded font-bold bg-slate-800 text-white">
                                    🔒 Sales Head
                                  </span>
                                )}
                              </div>
                            </div>
                            {isSalesHeadOrDev ? (
                              <div className="flex items-start space-x-1">
                                <textarea
                                  rows={2}
                                  value={sheetEdits[row.receipt]?.remarks !== undefined ? sheetEdits[row.receipt].remarks : (row.salesRemarks || '')}
                                  onChange={(e) => handleSheetRemarksChange(row.receipt, row.warehouse, e.target.value)}
                                  onBlur={(e) => {
                                    if (sheetEdits[row.receipt]?.remarks !== undefined) {
                                      handleCellSave(row.receipt, row.warehouse, 'remarks', e.target.value);
                                    }
                                  }}
                                  placeholder="Sales Head remarks (weighted in ML loading plans)..."
                                  className="w-full px-2.5 py-1.5 bg-white border border-slate-300 rounded-lg text-[11px] leading-snug focus:ring-2 focus:ring-emerald-500 focus:outline-none resize-y"
                                />
                                {savingCells[remarksKey] && <span className="text-amber-600 animate-pulse text-xs mt-1">💾</span>}
                                {savedSuccessCells[remarksKey] && <span className="text-emerald-600 font-bold text-xs mt-1">✓</span>}
                              </div>
                            ) : (
                              <p className="text-slate-700 text-[11px] leading-snug">{row.salesRemarks || '—'}</p>
                            )}
                          </div>
                        </div>

                        {/* Hold reason notice if any */}
                        {row.holdReason && isHold && (
                          <div className="text-[11px] text-rose-800 bg-rose-100/80 border border-rose-200 p-2 rounded-lg">
                            <strong>Hold Reason:</strong> {row.holdReason}
                          </div>
                        )}

                        {/* Bottom Actions: Discrepancy & WhatsApp Chat */}
                        <div className="flex items-center justify-between gap-2 pt-1 border-t border-slate-200">
                          <div>
                            {hasDisc ? (
                              <button
                                type="button"
                                onClick={() => {
                                  setDiscrepancyTarget({
                                    receipt: row.receipt,
                                    warehouse: row.warehouse,
                                    volume: row.volume,
                                    weight: row.weight,
                                    quantity: row.quantity,
                                    commodity: row.commodity,
                                    mainMarka: row.mainMarka,
                                    existingDiscrepancy: row.salesDiscrepancy,
                                  });
                                  setDiscrepancyModalOpen(true);
                                }}
                                className={`px-2.5 py-1.5 rounded-lg text-[11px] font-bold flex items-center space-x-1 transition shadow-2xs ${
                                  discStatus === 'Approved'
                                    ? 'bg-emerald-100 text-emerald-800'
                                    : discStatus === 'Rejected'
                                    ? 'bg-slate-200 text-slate-700'
                                    : 'bg-amber-100 text-amber-800 border border-amber-300'
                                }`}
                              >
                                <AlertTriangle className="w-3.5 h-3.5 text-amber-600" />
                                <span>{discStatus === 'Approved' ? 'Resolved' : `Act ${row.salesDiscrepancy.actualCbm || ''} CBM`}</span>
                              </button>
                            ) : (
                              <button
                                type="button"
                                onClick={() => {
                                  setDiscrepancyTarget({
                                    receipt: row.receipt,
                                    warehouse: row.warehouse,
                                    volume: row.volume,
                                    weight: row.weight,
                                    quantity: row.quantity,
                                    commodity: row.commodity,
                                    mainMarka: row.mainMarka,
                                  });
                                  setDiscrepancyModalOpen(true);
                                }}
                                className="px-2.5 py-1.5 bg-slate-100 hover:bg-amber-50 text-slate-700 border border-slate-300 rounded-lg text-[11px] font-semibold transition flex items-center space-x-1"
                              >
                                <AlertTriangle className="w-3.5 h-3.5 text-amber-500" />
                                <span>Report Wrong</span>
                              </button>
                            )}
                          </div>

                          <button
                            type="button"
                            onClick={() => {
                              setChatReceiptNo(row.receipt);
                              setChatContainerNo(row.container);
                              setChatPartnerName(row.salesPerson || 'Sales Team');
                              setChatModalOpen(true);
                            }}
                            className="px-3.5 py-1.5 bg-[#075E54] hover:bg-[#128C7E] text-white rounded-lg shadow-xs transition flex items-center space-x-1.5 text-xs font-bold cursor-pointer"
                          >
                            <MessageSquare className="w-3.5 h-3.5" />
                            <span>WhatsApp</span>
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>

                {/* DESKTOP TABLE (>= md screens or when mobileReceiptsView === 'table') */}
                <div className={`overflow-x-auto max-h-[74vh] scrollbar-thin ${
                  mobileReceiptsView === 'cards' ? 'hidden md:block' : 'block'
                }`}>
                  <table className="w-full text-left border-collapse text-xs select-text">
                    {/* Sticky Table Header (Google Sheet Green Styling) */}
                    <thead className="sticky top-0 z-20 bg-[#0f5132] text-white font-semibold text-[11px] tracking-wide uppercase shadow-sm">
                      <tr>
                        <th className="py-2.5 px-2 border-r border-emerald-800 text-center w-10">#</th>
                        <th className="py-2.5 px-3 border-r border-emerald-800">Receipt No.</th>
                        <th className="py-2.5 px-3 border-r border-emerald-800">Receipt Date</th>
                        <th className="py-2.5 px-3 border-r border-emerald-800">Warehouse</th>
                        <th className="py-2.5 px-3 border-r border-emerald-800">Container No.</th>
                        <th className="py-2.5 px-3 border-r border-emerald-800">Loading Date</th>
                        <th className="py-2.5 px-3 border-r border-emerald-800 whitespace-nowrap bg-[#0d452b] text-emerald-200">
                          ETA
                        </th>
                        <th className="py-2.5 px-3 border-r border-emerald-800">Marks (Marka)</th>
                        <th className="py-2.5 px-3 border-r border-emerald-800 min-w-[160px]">Item Name</th>
                        <th className="py-2.5 px-3 border-r border-emerald-800 text-right">CBM</th>
                        <th className="py-2.5 px-3 border-r border-emerald-800 text-right">Weight (KG)</th>
                        <th className="py-2.5 px-3 border-r border-emerald-800 text-right bg-[#0d452b] text-amber-300 font-bold whitespace-nowrap">
                          KGS/CBM
                        </th>
                        <th className="py-2.5 px-3 border-r border-emerald-800 text-right">CTN</th>
                        <th className="py-2.5 px-3 border-r border-emerald-800 bg-[#0d452b] min-w-[140px]">
                          Rate {isSalesHeadOrDev ? '✏️' : '🔒'}
                        </th>
                        <th className="py-2.5 px-3 border-r border-emerald-800 bg-[#0d452b] min-w-[135px]">
                          Sales Person 👤
                        </th>
                        <th className="py-2.5 px-3 border-r border-emerald-800 bg-[#0d452b] min-w-[340px]">
                          Remarks (Sales Head • BIS &amp; Risk %) 💬
                        </th>
                        <th className="py-2.5 px-3 border-r border-emerald-800 text-center">Status</th>
                        <th className="py-2.5 px-3 border-r border-emerald-800 text-center">Discrepancy</th>
                        <th className="py-2.5 px-3 text-center">Chat</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-200 font-sans">
                      {filteredReceipts.map((row, idx) => {
                        const rowNum = idx + 1;
                        const isHold = row.salesStatus === 'Hold';
                        const isAvailable = row.salesStatus === 'Available to Deliver';
                        const hasDisc = row.salesDiscrepancy?.hasDiscrepancy;
                        const discStatus = row.salesDiscrepancy?.status || 'Pending';

                        const rateKey = `${row.receipt}_rate`;
                        const personKey = `${row.receipt}_salesPerson`;
                        const remarksKey = `${row.receipt}_remarks`;

                        return (
                          <tr
                            key={row.receipt}
                            className={`transition hover:bg-emerald-50/40 ${
                              isHold
                                ? 'bg-rose-50/50'
                                : isAvailable
                                ? 'bg-emerald-50/30'
                                : idx % 2 === 0
                                ? 'bg-white'
                                : 'bg-slate-50/50'
                            }`}
                          >
                            {/* Row Index */}
                            <td className="py-2 px-2 border-r border-slate-200 text-center text-slate-400 font-mono text-[11px] bg-slate-100/50">
                              {rowNum}
                            </td>

                            {/* Receipt No */}
                            <td className="py-2 px-3 border-r border-slate-200 font-mono font-bold text-slate-900 whitespace-nowrap">
                              {row.receipt}
                            </td>

                            {/* Receipt Date */}
                            <td className="py-2 px-3 border-r border-slate-200 text-slate-700 whitespace-nowrap">
                              {row.date || 'N/A'}
                            </td>

                            {/* Warehouse */}
                            <td className="py-2 px-3 border-r border-slate-200 text-slate-800 font-medium whitespace-nowrap">
                              {row.warehouse}
                            </td>

                            {/* Container No */}
                            <td className="py-2 px-3 border-r border-slate-200 whitespace-nowrap">
                              {row.container ? (
                                <span className="inline-flex items-center space-x-1 font-mono font-bold text-blue-700">
                                  <span>{row.container}</span>
                                  <SundayKiteCodeBadge
                                    code={encodeSundayKiteContainer(row.container)}
                                    showPill
                                    className="text-[10px]"
                                  />
                                  {row.containerNumber && (
                                    <span className="text-[10px] text-slate-400 font-normal">
                                      ({row.containerNumber})
                                    </span>
                                  )}
                                </span>
                              ) : (
                                <span className="text-slate-400 italic">Not Loaded</span>
                              )}
                            </td>

                            {/* Date of Loading */}
                            <td className="py-2 px-3 border-r border-slate-200 text-slate-600 whitespace-nowrap font-mono text-[11px]">
                              {row.loadingDate || '-'}
                            </td>

                            {/* ETA (Estimated Time of Arrival) */}
                            <td className="py-2 px-3 border-r border-slate-200 text-emerald-800 font-mono font-semibold whitespace-nowrap text-[11px] bg-emerald-50/20">
                              {row.eta && row.eta !== 'N/A' && row.eta !== 'Pending' ? (
                                <span>{row.eta}</span>
                              ) : (
                                <span className="text-slate-400 italic text-[10px]">Pending</span>
                              )}
                            </td>

                            {/* Marks */}
                            <td className="py-2 px-3 border-r border-slate-200 text-slate-900 font-semibold whitespace-nowrap">
                              {row.mainMarka || row.subMarka || '-'}
                            </td>

                            {/* Item Name */}
                            <td className="py-2 px-3 border-r border-slate-200 text-slate-800">
                              <span className="font-medium">{row.commodity || 'N/A'}</span>
                              {row.chinese && (
                                <span className="block text-[10px] text-slate-400">{row.chinese}</span>
                              )}
                            </td>

                            {/* CBM */}
                            <td className="py-2 px-3 border-r border-slate-200 text-right font-mono font-medium text-slate-900">
                              {row.volume || '0'}
                            </td>

                            {/* Weight */}
                            <td className="py-2 px-3 border-r border-slate-200 text-right font-mono font-medium text-slate-900">
                              {row.weight || '0'}
                            </td>

                            {/* KGS/CBM (Marked in RED if > 200 KGS/CBM Heavy Item) */}
                            <td className={`py-2 px-3 border-r border-slate-200 text-right font-mono font-bold whitespace-nowrap ${
                              (() => {
                                const w = parseMetricNumber(row.weight);
                                const v = parseMetricNumber(row.volume);
                                return v > 0 && w / v > 200 ? 'bg-red-50 text-red-700' : 'bg-amber-50/20 text-slate-900';
                              })()
                            }`}>
                              {(() => {
                                const w = parseMetricNumber(row.weight);
                                const v = parseMetricNumber(row.volume);
                                if (v <= 0 || w <= 0) return <span className="text-slate-400 font-normal">—</span>;
                                const ratio = w / v;
                                const isHeavy = ratio > 200;

                                if (isHeavy) {
                                  return (
                                    <span
                                      className="inline-flex items-center space-x-1 px-1.5 py-0.5 rounded bg-red-100 text-red-700 border border-red-300 font-black shadow-2xs"
                                      title={`Heavy Cargo (>200 KG/CBM): ${w} kg ÷ ${v} m³ = ${ratio.toFixed(1)} KGS/CBM`}
                                    >
                                      <span className="text-red-700 font-extrabold">{ratio.toFixed(1)}</span>
                                      <span className="text-[9px] bg-red-600 text-white font-black px-1 py-0.2 rounded uppercase tracking-wider">
                                        HEAVY
                                      </span>
                                    </span>
                                  );
                                }

                                return (
                                  <span className="text-slate-900 font-semibold" title={`${w} kg ÷ ${v} m³`}>
                                    {ratio.toFixed(1)}
                                  </span>
                                );
                              })()}
                            </td>

                            {/* CTN */}
                            <td className="py-2 px-3 border-r border-slate-200 text-right font-mono font-bold text-slate-900">
                              {row.quantity || 0}
                            </td>

                            {/* RATE (Direct Inline Editable Cell — Wide Input Above + Green/Yellow/Red Dot & Margin % Below) */}
                            <td className="py-1.5 px-2 border-r border-slate-200 bg-amber-50/20 relative align-top min-w-[140px]">
                              {isSalesHeadOrDev ? (
                                <div className="flex flex-col space-y-1">
                                  <input
                                    type="text"
                                    value={sheetEdits[row.receipt]?.rate !== undefined ? sheetEdits[row.receipt].rate : (row.rate || '')}
                                    onChange={(e) => handleSheetRateChange(row.receipt, row.warehouse, e.target.value)}
                                    onKeyDown={(e) => {
                                      if (e.key === 'Enter') {
                                        e.currentTarget.blur();
                                      }
                                    }}
                                    onBlur={(e) => {
                                      handleCellSave(row.receipt, row.warehouse, 'rate', e.target.value);
                                    }}
                                    placeholder="Enter rate..."
                                    className={`w-full min-w-[110px] px-2.5 py-1 border rounded text-xs font-mono font-bold focus:ring-2 focus:outline-none ${
                                      sheetEdits[row.receipt]?.rate !== undefined
                                        ? 'bg-amber-50 border-amber-400 text-slate-900 focus:ring-amber-400'
                                        : row.rateCostColor === 'GREEN'
                                        ? 'bg-emerald-50/70 border-emerald-500 text-emerald-900 focus:ring-emerald-500'
                                        : row.rateCostColor === 'RED'
                                        ? 'bg-rose-50/70 border-rose-500 text-rose-900 focus:ring-rose-500'
                                        : row.rateCostColor === 'NORMAL'
                                        ? 'bg-yellow-50/90 border-yellow-500 text-yellow-900 focus:ring-yellow-500'
                                        : 'bg-white border-slate-300 text-emerald-800 focus:ring-emerald-500'
                                    }`}
                                  />
                                  <div className="flex items-center justify-between gap-1 min-h-[18px]">
                                    {sheetEdits[row.receipt]?.rate !== undefined ? (
                                      <span className="inline-flex items-center space-x-1 text-[9.5px] font-bold text-amber-700">
                                        <span className="w-2 h-2 rounded-full bg-amber-500 animate-pulse shrink-0" />
                                        <span>Unsaved (Enter/Blur)</span>
                                      </span>
                                    ) : row.rateCostColor ? (
                                      <button
                                        type="button"
                                        onClick={() => setActiveFlagInfo({ row, tab: 'all' })}
                                        title={row.rateCostReason || row.rateCostTag}
                                        className={`inline-flex items-center space-x-1 px-1.5 py-0.5 rounded-full border text-[10px] font-black shrink-0 hover:shadow-xs cursor-pointer ${
                                          row.rateCostColor === 'GREEN'
                                            ? 'bg-emerald-50 border-emerald-300'
                                            : row.rateCostColor === 'RED'
                                            ? 'bg-rose-50 border-rose-300'
                                            : 'bg-yellow-50 border-yellow-400'
                                        }`}
                                      >
                                        <span
                                          className={`w-2 h-2 rounded-full ${
                                            row.rateCostColor === 'GREEN'
                                              ? 'bg-emerald-500'
                                              : row.rateCostColor === 'RED'
                                              ? 'bg-rose-500'
                                              : 'bg-yellow-500'
                                          }`}
                                        />
                                        <span
                                          className={
                                            row.rateCostColor === 'GREEN'
                                              ? 'text-emerald-700'
                                              : row.rateCostColor === 'RED'
                                              ? 'text-rose-700'
                                              : 'text-yellow-800'
                                          }
                                        >
                                          {row.rateDiffPct > 0 ? `+${row.rateDiffPct}%` : `${row.rateDiffPct || 0}%`}
                                          {row.rateCostUnit ? ` · ${row.rateCostUnit}` : ''}
                                        </span>
                                      </button>
                                    ) : (
                                      <span />
                                    )}
                                    <div className="flex items-center space-x-1 shrink-0">
                                      {savingCells[rateKey] && (
                                        <span className="text-[10px] text-amber-600 animate-pulse">💾</span>
                                      )}
                                      {savedSuccessCells[rateKey] && (
                                        <span className="text-[10px] text-emerald-600 font-bold" title="Saved & validated in DB">✓</span>
                                      )}
                                    </div>
                                  </div>
                                </div>
                              ) : (
                                <div className="flex items-center justify-between px-1 space-x-1">
                                  <span className="font-bold text-emerald-800">
                                    {row.rate || <span className="text-slate-400 italic font-normal">Unassigned</span>}
                                  </span>
                                  <div className="flex items-center space-x-1 shrink-0">
                                    {row.rateCostColor && (
                                      <span
                                        title={row.rateCostReason || row.rateCostTag}
                                        className="inline-flex items-center space-x-1 px-1.5 py-0.5 rounded-full border bg-white text-[9.5px] font-black"
                                      >
                                        <span className={`w-2 h-2 rounded-full ${row.rateCostColor === 'GREEN' ? 'bg-emerald-500' : row.rateCostColor === 'RED' ? 'bg-rose-500' : 'bg-yellow-500'}`} />
                                        <span className={row.rateCostColor === 'GREEN' ? 'text-emerald-700' : row.rateCostColor === 'RED' ? 'text-rose-700' : 'text-yellow-800'}>
                                          {row.rateDiffPct > 0 ? `+${row.rateDiffPct}%` : `${row.rateDiffPct || 0}%`}
                                        </span>
                                      </span>
                                    )}
                                    <span title="Only Sales Head has permission to set or change rate" className="inline-flex">
                                      <Lock className="w-3 h-3 text-slate-400" />
                                    </span>
                                  </div>
                                </div>
                              )}
                            </td>

                            {/* SALES PERSON (Dropdown Select by Sales Head & Developer) */}
                            <td className="py-1 px-2 border-r border-slate-200 relative">
                              {isSalesHeadOrDev ? (
                                <div className="flex items-center space-x-1">
                                  <select
                                    value={sheetEdits[row.receipt]?.salesPerson !== undefined ? sheetEdits[row.receipt].salesPerson : (row.salesPerson || '')}
                                    onChange={(e) => {
                                      handleSheetPersonChange(row.receipt, row.warehouse, e.target.value);
                                    }}
                                    className="w-full px-2 py-1 bg-white border border-slate-300 rounded text-xs focus:ring-2 focus:ring-emerald-500 focus:outline-none"
                                  >
                                    <option value="">-- Assign Person --</option>
                                    {salesTeam.map((sp) => (
                                      <option key={sp.username} value={sp.name || sp.username}>
                                        {sp.name || sp.username}
                                      </option>
                                    ))}
                                  </select>
                                  {savingCells[personKey] && (
                                    <span className="text-[10px] text-amber-600 animate-pulse">💾</span>
                                  )}
                                  {savedSuccessCells[personKey] && (
                                    <span className="text-[10px] text-emerald-600 font-bold" title="Saved & secured in DB">✓</span>
                                  )}
                                </div>
                              ) : (
                                <span className="font-medium text-slate-800">
                                  {row.salesPerson || 'Unassigned'}
                                </span>
                              )}
                            </td>

                            {/* REMARKS (Auto-filled Point-by-Point Weighted Clearance Risk % + Reasons + India-China BIS rules; Locked once edited by Sales Head) */}
                            <td className="py-1.5 px-2 border-r border-slate-200 relative align-top min-w-[340px] max-w-[400px] whitespace-normal">
                              {isSalesHeadOrDev ? (
                                <div className="space-y-1">
                                  <div className="flex items-center justify-between flex-wrap gap-1 text-[10px]">
                                    <div className="flex items-center flex-wrap gap-1">
                                      <button
                                        type="button"
                                        onClick={() => setActiveFlagInfo({ row, tab: 'location' })}
                                        title={row.aiClearanceDetails?.splitNote || row.cargoLocationStatus || 'Click for cargo stage & loading split'}
                                        className={`px-1.5 py-0.5 rounded font-bold border cursor-pointer hover:opacity-90 ${
                                          row.cargoLocationStatus === 'Goods Delivered'
                                            ? 'bg-teal-600 text-white border-teal-700'
                                            : row.cargoLocationStatus === 'In Container (Not Delivered)'
                                            ? 'bg-blue-600 text-white border-blue-700'
                                            : 'bg-slate-600 text-white border-slate-700'
                                        }`}
                                      >
                                        {row.cargoLocationStatus === 'Goods Delivered'
                                          ? '✓ Goods Delivered'
                                          : row.cargoLocationStatus === 'In Container (Not Delivered)'
                                          ? '🚢 In Container (Not Delivered)'
                                          : row.loadedQuantity > 0 && row.remainingQuantity > 0
                                          ? `🏭 In WH (${row.remainingQuantity}/${row.quantity} CTN)`
                                          : '🏭 In Warehouse'}
                                      </button>
                                      <button
                                        type="button"
                                        onClick={() => setActiveFlagInfo({ row, tab: 'risk' })}
                                        title={(row.aiClearanceDetails?.riskReasons || []).join('\n') || 'Click for exact Risk % reasons'}
                                        className={`px-1.5 py-0.5 rounded font-mono font-black border cursor-pointer hover:opacity-90 ${
                                          Number(row.clearanceRiskPct ?? 0) >= 70
                                            ? 'bg-rose-100 text-rose-800 border-rose-300'
                                            : Number(row.clearanceRiskPct ?? 0) >= 35
                                            ? 'bg-amber-100 text-amber-800 border-amber-300'
                                            : 'bg-emerald-100 text-emerald-800 border-emerald-300'
                                        }`}
                                      >
                                        {row.clearanceRiskPct !== undefined ? `Risk ${row.clearanceRiskPct}%` : 'Auto Risk'}
                                      </button>
                                      <button
                                        type="button"
                                        onClick={() => setActiveFlagInfo({ row, tab: 'bis' })}
                                        title={
                                          row.aiClearanceDetails
                                            ? `${row.aiClearanceDetails.bisStandard || ''}\nBIS Effective From: ${row.aiClearanceDetails.bisFrom || 'N/A'}\nUntil/Status: ${row.aiClearanceDetails.bisUntil || 'N/A'}`
                                            : 'Click for BIS effective start & end dates'
                                        }
                                        className={`px-1.5 py-0.5 rounded font-bold border cursor-pointer hover:opacity-90 ${
                                          row.bisRequired
                                            ? 'bg-amber-100 text-amber-900 border-amber-300'
                                            : 'bg-emerald-100 text-emerald-900 border-emerald-300'
                                        }`}
                                      >
                                        {row.bisRequired
                                          ? `BIS Req${row.aiClearanceDetails?.bisFrom && /^\d{4}/.test(row.aiClearanceDetails.bisFrom) ? ` (${row.aiClearanceDetails.bisFrom.slice(0, 7)})` : ''}`
                                          : 'No BIS'}
                                      </button>
                                      <button
                                        type="button"
                                        onClick={() => setActiveFlagInfo({ row, tab: 'movement' })}
                                        title={row.aiClearanceDetails?.movementReason || row.clearanceMovementStatus || 'Click for movement restriction reason'}
                                        className={`px-1.5 py-0.5 rounded font-bold border cursor-pointer hover:opacity-90 ${
                                          row.clearanceMovementStatus === 'Movement Not Allowed'
                                            ? 'bg-rose-600 text-white border-rose-700'
                                            : row.clearanceMovementStatus === 'Movement Restricted'
                                            ? 'bg-orange-100 text-orange-900 border-orange-300'
                                            : 'bg-emerald-600 text-white border-emerald-700'
                                        }`}
                                      >
                                        {row.clearanceMovementStatus || 'Movement Allowed'}
                                      </button>
                                      {(row.aiClearanceDetails?.chinaExportTaxFlag || /CN\s*EXPORT\s*TAX|EXPORT\s*TAX/i.test(row.aiClearanceSummary || '')) && (
                                        <button
                                          type="button"
                                          onClick={() => setActiveFlagInfo({ row, tab: 'risk' })}
                                          title={row.aiClearanceDetails?.chinaExportTaxReason || 'China Export Tax / VAT Rebate Alert'}
                                          className="px-1.5 py-0.5 rounded font-black border bg-rose-100 text-rose-800 border-rose-300 cursor-pointer hover:bg-rose-200"
                                        >
                                          CN Export Tax{row.aiClearanceDetails?.chinaExportTaxSince ? ` (${row.aiClearanceDetails.chinaExportTaxSince.slice(0, 7)})` : ''}
                                        </button>
                                      )}
                                      <RemarkTagsStrip row={row} onOpenModal={(tab) => setActiveFlagInfo({ row, tab })} />
                                      <button
                                        type="button"
                                        onClick={() => setActiveFlagInfo({ row, tab: 'all' })}
                                        title={row.aiClearanceSummary || 'Click (?) for Estimated Price, PL Anomaly, HSN, History & AI Remarks'}
                                        className="w-5 h-5 inline-flex items-center justify-center rounded-full bg-indigo-600 text-white font-black text-[11px] hover:bg-indigo-700 shadow-xs cursor-pointer"
                                      >
                                        ?
                                      </button>
                                    </div>
                                    {row.salesRemarksLockedBySalesHead && (
                                      <span
                                        className="px-1.5 py-0.5 rounded font-bold bg-slate-800 text-white"
                                        title="Manual note entered by Sales Head — weighted into ML Loading Plans"
                                      >
                                        🔒 Sales Head Edited
                                      </span>
                                    )}
                                  </div>
                                  <div className="flex items-start space-x-1">
                                    <textarea
                                      rows={2}
                                      value={sheetEdits[row.receipt]?.remarks !== undefined ? sheetEdits[row.receipt].remarks : (row.salesRemarks || '')}
                                      onChange={(e) => handleSheetRemarksChange(row.receipt, row.warehouse, e.target.value)}
                                      onBlur={(e) => {
                                        if (sheetEdits[row.receipt]?.remarks !== undefined) {
                                          handleCellSave(row.receipt, row.warehouse, 'remarks', e.target.value);
                                        }
                                      }}
                                      title={sheetEdits[row.receipt]?.remarks !== undefined ? sheetEdits[row.receipt].remarks : (row.salesRemarks || '')}
                                      placeholder="Sales Head remarks (weighted in ML loading plans)..."
                                      className="w-full px-2 py-1 bg-white border border-slate-300 rounded text-[11px] leading-snug focus:ring-2 focus:ring-emerald-500 focus:outline-none resize-y"
                                    />
                                    {sheetEdits[row.receipt]?.remarks !== undefined && (
                                      <span className="w-1.5 h-1.5 rounded-full bg-amber-500 animate-pulse shrink-0 mt-1" title="Unsaved remark" />
                                    )}
                                    {savingCells[remarksKey] && (
                                      <span className="text-[10px] text-amber-600 animate-pulse mt-1">💾</span>
                                    )}
                                    {savedSuccessCells[remarksKey] && (
                                      <span className="text-[10px] text-emerald-600 font-bold mt-1" title="Saved, Locked & fed to ML">✓</span>
                                    )}
                                  </div>
                                </div>
                              ) : (
                                <div className="space-y-1">
                                  <RemarkTagsStrip row={row} onOpenModal={(tab) => setActiveFlagInfo({ row, tab })} />
                                  {row.salesRemarksLockedBySalesHead && (
                                    <span className="inline-block px-1.5 py-0.5 rounded bg-slate-800 text-white text-[9px] font-bold">
                                      🔒 Sales Head Note
                                    </span>
                                  )}
                                  <p className="text-slate-700 text-[11px] leading-snug whitespace-normal">
                                    {row.salesRemarks || '-'}
                                  </p>
                                </div>
                              )}
                            </td>

                            {/* STATUS CONTROL (Normal, Available to Deliver, Hold) */}
                            <td className="py-2 px-2 border-r border-slate-200 text-center whitespace-nowrap">
                              {isSalesHeadOrDev ? (
                                <button
                                  onClick={() => {
                                    setHoldTarget({
                                      receipt: row.receipt,
                                      warehouse: row.warehouse,
                                      currentStatus: row.salesStatus,
                                      currentHoldReason: row.holdReason,
                                    });
                                    setHoldModalOpen(true);
                                  }}
                                  className={`px-2 py-1 rounded-md text-[10px] font-bold shadow-2xs transition inline-flex items-center space-x-1 ${
                                    isHold
                                      ? 'bg-rose-100 text-rose-800 border border-rose-300 hover:bg-rose-200'
                                      : isAvailable
                                      ? 'bg-emerald-100 text-emerald-800 border border-emerald-300 hover:bg-emerald-200'
                                      : 'bg-blue-50 text-blue-800 border border-blue-200 hover:bg-blue-100'
                                  }`}
                                  title="Click to toggle status (Normal, Hold, Available to Deliver)"
                                >
                                  {isHold ? (
                                    <>
                                      <PauseCircle className="w-3 h-3 text-rose-600" />
                                      <span>HOLD</span>
                                    </>
                                  ) : isAvailable ? (
                                    <>
                                      <Truck className="w-3 h-3 text-emerald-600" />
                                      <span>AVAILABLE</span>
                                    </>
                                  ) : (
                                    <>
                                      <RotateCcw className="w-3 h-3 text-blue-600" />
                                      <span>NORMAL</span>
                                    </>
                                  )}
                                </button>
                              ) : (
                                <span
                                  className={`px-2 py-0.5 rounded text-[10px] font-bold ${
                                    isHold
                                      ? 'bg-rose-100 text-rose-800'
                                      : isAvailable
                                      ? 'bg-emerald-100 text-emerald-800'
                                      : 'bg-blue-50 text-blue-800'
                                  }`}
                                >
                                  {row.salesStatus || 'Normal'}
                                </span>
                              )}
                              {row.holdReason && isHold && (
                                <div className="text-[9px] text-rose-700 truncate max-w-[120px] mx-auto mt-0.5">
                                  {row.holdReason}
                                </div>
                              )}
                              {isSalesHeadOrDev && (
                                <div className="mt-1">
                                  <button
                                    type="button"
                                    disabled={Boolean(togglingLoadingHold[row.receipt])}
                                    onClick={() => handleToggleLoadingHold(row)}
                                    title={
                                      row.loadingHold
                                        ? `HELD for Loading by ${row.loadingHoldBy || 'Sales Head'} — Click to Unhold (Allow Loading)`
                                        : 'Loading Allowed — Click to put on Loading Hold (Blocks from Loading Plan)'
                                    }
                                    className={`px-2 py-0.5 rounded-md text-[10px] font-bold shadow-2xs transition inline-flex items-center space-x-1 cursor-pointer disabled:opacity-50 ${
                                      row.loadingHold
                                        ? 'bg-rose-600 text-white hover:bg-rose-700'
                                        : 'bg-emerald-600 text-white hover:bg-emerald-700'
                                    }`}
                                  >
                                    {row.loadingHold ? (
                                      <>
                                        <Lock className="w-2.5 h-2.5" />
                                        <span>Loading Hold</span>
                                      </>
                                    ) : (
                                      <>
                                        <Check className="w-2.5 h-2.5" />
                                        <span>Load OK</span>
                                      </>
                                    )}
                                  </button>
                                </div>
                              )}
                            </td>

                            {/* DISCREPANCY (Data Entry Wrong Button / Status) */}
                            <td className="py-2 px-2 border-r border-slate-200 text-center whitespace-nowrap">
                              {hasDisc ? (
                                <button
                                  onClick={() => {
                                    setDiscrepancyTarget({
                                      receipt: row.receipt,
                                      warehouse: row.warehouse,
                                      volume: row.volume,
                                      weight: row.weight,
                                      quantity: row.quantity,
                                      commodity: row.commodity,
                                      mainMarka: row.mainMarka,
                                      existingDiscrepancy: row.salesDiscrepancy,
                                    });
                                    setDiscrepancyModalOpen(true);
                                  }}
                                  className={`px-2 py-1 rounded text-[10px] font-bold flex items-center space-x-1 mx-auto transition ${
                                    discStatus === 'Approved'
                                      ? 'bg-emerald-100 text-emerald-800'
                                      : discStatus === 'Rejected'
                                      ? 'bg-slate-200 text-slate-700'
                                      : 'bg-amber-100 text-amber-800 hover:bg-amber-200 border border-amber-300'
                                  }`}
                                  title="View discrepancy request details"
                                >
                                  <AlertTriangle className="w-3 h-3 text-amber-600" />
                                  <span>
                                    {discStatus === 'Approved'
                                      ? 'Resolved'
                                      : `Act ${row.salesDiscrepancy.actualCbm || ''} CBM`}
                                  </span>
                                </button>
                              ) : (
                                <button
                                  onClick={() => {
                                    setDiscrepancyTarget({
                                      receipt: row.receipt,
                                      warehouse: row.warehouse,
                                      volume: row.volume,
                                      weight: row.weight,
                                      quantity: row.quantity,
                                      commodity: row.commodity,
                                      mainMarka: row.mainMarka,
                                    });
                                    setDiscrepancyModalOpen(true);
                                  }}
                                  className="px-2 py-1 bg-slate-100 hover:bg-amber-50 text-slate-600 hover:text-amber-800 border border-slate-300 rounded text-[10px] font-semibold transition inline-flex items-center space-x-1"
                                  title="Report incorrect CBM / Weight / CTN to Admin & Warehouse"
                                >
                                  <AlertTriangle className="w-3 h-3 text-amber-500" />
                                  <span>Entry Wrong</span>
                                </button>
                              )}
                            </td>

                            {/* CHAT (Two-Way WhatsApp Style Chat) */}
                            <td className="py-2 px-2 text-center whitespace-nowrap">
                              <button
                                onClick={() => {
                                  setChatReceiptNo(row.receipt);
                                  setChatContainerNo(row.container);
                                  setChatPartnerName(row.salesPerson || 'Sales Team');
                                  setChatModalOpen(true);
                                }}
                                className="p-1.5 bg-[#075E54] hover:bg-[#128C7E] text-white rounded-full shadow-xs transition inline-flex items-center justify-center"
                                title={`Open WhatsApp chat for Receipt #${row.receipt}`}
                              >
                                <MessageSquare className="w-3.5 h-3.5" />
                              </button>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </div>
            )}
          </div>
        )}
      </main>

      {/* WHATSAPP TWO-WAY CHAT DRAWER */}
      <SalesWhatsAppChat
        isOpen={chatModalOpen}
        onClose={() => setChatModalOpen(false)}
        receiptNo={chatReceiptNo}
        containerNo={chatContainerNo}
        partnerName={chatPartnerName}
        currentUser={
          currentUser || {
            username: 'sales_user',
            role: 'sales_head',
            name: 'Sales Head',
          }
        }
      />

      {/* DATA ENTRY WRONG DISCREPANCY MODAL */}
      <SalesDiscrepancyModal
        isOpen={discrepancyModalOpen}
        onClose={() => setDiscrepancyModalOpen(false)}
        onSuccess={() => {
          executeLoadData();
        }}
        receiptData={discrepancyTarget}
      />

      {/* HOLD & DELIVERY CONTROL MODAL */}
      <SalesHoldModal
        isOpen={holdModalOpen}
        onClose={() => setHoldModalOpen(false)}
        onSuccess={() => {
          executeLoadData();
        }}
        receiptData={holdTarget}
      />

      {/* INTERACTIVE FLAG & ? QUESTION MARK COMPLIANCE MODAL */}
      {activeFlagInfo && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm p-4"
          onClick={() => setActiveFlagInfo(null)}
        >
          <div
            className="w-full max-w-2xl bg-white rounded-2xl shadow-2xl border border-slate-200 overflow-hidden flex flex-col max-h-[88vh]"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="px-5 py-3.5 bg-slate-900 text-white flex items-center justify-between gap-2">
              <div>
                <h3 className="text-sm font-black">
                  Receipt {activeFlagInfo.row.receipt} • {activeFlagInfo.row.commodity || 'General Cargo'}
                </h3>
                <p className="text-[11px] text-slate-300 mt-0.5">
                  {activeFlagInfo.row.aiClearanceDetails?.ruleBasis === 'loading_date'
                    ? `Evaluated One-Time on Container Loading Date: ${activeFlagInfo.row.aiClearanceDetails?.referenceDate || activeFlagInfo.row.loadingDate || 'N/A'}`
                    : `Evaluated Daily at 12 AM using Today's Rules: ${activeFlagInfo.row.aiClearanceDetails?.referenceDate || new Date().toISOString().slice(0, 10)}`}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setActiveFlagInfo(null)}
                className="p-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* Flag Selector Tabs */}
            <div className="px-4 py-2 bg-slate-50 border-b border-slate-200 flex flex-wrap gap-1.5 text-[11px] font-bold">
              {(
                [
                  { id: 'all', label: '? All Remarks & Rules' },
                  { id: 'bis', label: activeFlagInfo.row.bisRequired ? 'BIS Required (Dates)' : 'No BIS (Dates)' },
                  { id: 'risk', label: `Risk ${activeFlagInfo.row.clearanceRiskPct ?? '--'}% Reason` },
                  { id: 'movement', label: activeFlagInfo.row.clearanceMovementStatus || 'Movement Status' },
                  { id: 'location', label: activeFlagInfo.row.cargoLocationStatus || 'Split & Stage' },
                ] as const
              ).map((t) => (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => setActiveFlagInfo({ ...activeFlagInfo, tab: t.id })}
                  className={`px-2.5 py-1 rounded-lg border transition ${
                    activeFlagInfo.tab === t.id
                      ? 'bg-indigo-600 text-white border-indigo-600'
                      : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-100'
                  }`}
                >
                  {t.label}
                </button>
              ))}
            </div>

            <div className="p-4 space-y-3 text-xs text-slate-800 max-h-[65vh] overflow-y-auto">
              {(activeFlagInfo.tab === 'bis' || activeFlagInfo.tab === 'all') && (
                <div className={`p-3 rounded-xl border ${activeFlagInfo.row.bisRequired ? 'bg-amber-50 border-amber-200' : 'bg-emerald-50 border-emerald-200'}`}>
                  <div className="font-black text-slate-900 mb-1">
                    {activeFlagInfo.row.bisRequired ? '⚠️ BIS Certification Status: REQUIRED' : '✅ BIS Certification Status: NO BIS MANDATORY'}
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5 text-[11px]">
                    <div><span className="font-bold">Standard:</span> {activeFlagInfo.row.aiClearanceDetails?.bisStandard || (activeFlagInfo.row.bisRequired ? 'India BIS QCO' : 'Non-BIS General')}</div>
                    <div><span className="font-bold">Effective From Date:</span> {activeFlagInfo.row.aiClearanceDetails?.bisFrom || 'N/A'}</div>
                    <div className="sm:col-span-2"><span className="font-bold">Active / End / Exemption Status:</span> {activeFlagInfo.row.aiClearanceDetails?.bisUntil || 'N/A'}</div>
                  </div>
                </div>
              )}

              {(activeFlagInfo.tab === 'movement' || activeFlagInfo.tab === 'all') && (
                <div className="p-3 rounded-xl border bg-orange-50 border-orange-200">
                  <div className="font-black text-slate-900 mb-1">
                    Movement Tag: {activeFlagInfo.row.clearanceMovementStatus || 'Movement Allowed'}
                  </div>
                  <p className="text-[11px] text-slate-700">
                    {activeFlagInfo.row.aiClearanceDetails?.movementReason || 'Standard movement clearance applies.'}
                  </p>
                </div>
              )}

              {(activeFlagInfo.row.aiClearanceDetails?.chinaExportTaxFlag || /CN\s*EXPORT\s*TAX/i.test(activeFlagInfo.row.aiClearanceSummary || '')) && (
                <div className="p-3 rounded-xl border bg-rose-50 border-rose-300 space-y-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-black text-rose-900">
                      🏷️ CN EXPORT TAX / VAT Rebate Alert
                      {activeFlagInfo.row.aiClearanceDetails?.chinaExportTaxSince ? ` (Since ${activeFlagInfo.row.aiClearanceDetails.chinaExportTaxSince})` : ''}
                    </span>
                    {activeFlagInfo.row.aiClearanceDetails?.chinaExportTaxSearchUrl && (
                      <a
                        href={activeFlagInfo.row.aiClearanceDetails.chinaExportTaxSearchUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center space-x-1 px-2 py-0.5 rounded bg-rose-700 hover:bg-rose-800 text-white text-[10px] font-bold"
                      >
                        <span>Verify Online</span>
                        <ExternalLink className="w-3 h-3" />
                      </a>
                    )}
                  </div>
                  <p className="text-[11px] text-rose-800">
                    {activeFlagInfo.row.aiClearanceDetails?.chinaExportTaxReason || 'China export tax or VAT rebate cut applies to this commodity category.'}
                  </p>
                  {activeFlagInfo.row.aiClearanceDetails?.chinaExportTaxNotice && (
                    <div className="text-[10px] font-mono text-rose-700">
                      Source Ref: {activeFlagInfo.row.aiClearanceDetails.chinaExportTaxNotice}
                    </div>
                  )}
                </div>
              )}

              {/* Legal Compliance Tags + Risk Math Breakdown */}
              {(activeFlagInfo.row.aiClearanceDetails?.hsnCode || activeFlagInfo.row.aiClearanceDetails?.riskBreakdown) && (
                <div className="p-3 rounded-xl border bg-indigo-50/70 border-indigo-200 space-y-1.5">
                  <div className="font-black text-indigo-950 flex items-center justify-between">
                    <span>HS Code, Legal Tags &amp; Risk Calculation Math</span>
                    {activeFlagInfo.row.aiClearanceDetails?.hsnCode && (
                      <span className="font-mono text-[11px] bg-white px-2 py-0.5 rounded border border-indigo-200">
                        HSN {activeFlagInfo.row.aiClearanceDetails.hsnCode} • {activeFlagInfo.row.aiClearanceDetails.gstRate || 18}% GST
                      </span>
                    )}
                  </div>
                  {activeFlagInfo.row.aiClearanceDetails?.riskBreakdown && (
                    <div className="text-[11px] font-mono text-indigo-900 bg-white px-2.5 py-1.5 rounded border border-indigo-100">
                      {activeFlagInfo.row.aiClearanceDetails.riskBreakdown}
                    </div>
                  )}
                  {(activeFlagInfo.row.aiClearanceDetails?.indiaImportTaxSummary || activeFlagInfo.row.aiClearanceDetails?.chinaExportTaxSummary) && (
                    <div className="text-[11px] text-slate-800 bg-white px-2.5 py-1.5 rounded border border-indigo-100 space-y-1">
                      {activeFlagInfo.row.aiClearanceDetails?.indiaImportTaxSummary && (
                        <div><span className="font-bold text-emerald-800">India Import Duties:</span> {activeFlagInfo.row.aiClearanceDetails.indiaImportTaxSummary}</div>
                      )}
                      {activeFlagInfo.row.aiClearanceDetails?.chinaExportTaxSummary && (
                        <div><span className="font-bold text-rose-800">China Export Tax / VAT:</span> {activeFlagInfo.row.aiClearanceDetails.chinaExportTaxSummary}</div>
                      )}
                    </div>
                  )}
                  {Array.isArray(activeFlagInfo.row.aiClearanceDetails?.complianceTags) && activeFlagInfo.row.aiClearanceDetails.complianceTags.length > 0 && (
                    <div className="flex flex-wrap gap-1 pt-0.5">
                      {activeFlagInfo.row.aiClearanceDetails.complianceTags.map((tg: string, idx: number) => (
                        <span key={idx} className="px-1.5 py-0.5 rounded bg-white border border-indigo-200 text-indigo-900 text-[10px] font-bold">
                          {tg}
                        </span>
                      ))}
                    </div>
                  )}
                </div>
              )}

              {activeFlagInfo.row.rateCostColor && (
                <div
                  className={`p-3 rounded-xl border space-y-1 ${
                    activeFlagInfo.row.rateCostColor === 'GREEN'
                      ? 'bg-emerald-50 border-emerald-300 text-emerald-950'
                      : activeFlagInfo.row.rateCostColor === 'RED'
                      ? 'bg-rose-50 border-rose-300 text-rose-950'
                      : 'bg-yellow-50 border-yellow-400 text-yellow-950'
                  }`}
                >
                  <div className="flex flex-wrap items-center justify-between gap-2 font-black text-xs">
                    <span className="flex items-center space-x-1.5">
                      <span className={`w-2.5 h-2.5 rounded-full ${activeFlagInfo.row.rateCostColor === 'GREEN' ? 'bg-emerald-600' : activeFlagInfo.row.rateCostColor === 'RED' ? 'bg-rose-600' : 'bg-yellow-500'}`} />
                      <span>
                        DB-Saved Rate vs As-On-Today Est. Cost ({activeFlagInfo.row.rateCostColor === 'NORMAL' ? 'YELLOW / MATCH' : activeFlagInfo.row.rateCostColor})
                      </span>
                    </span>
                    <span className="px-2 py-0.5 rounded bg-white border text-[11px] font-mono font-black">
                      Margin: {activeFlagInfo.row.rateDiffPct > 0 ? `+${activeFlagInfo.row.rateDiffPct}%` : `${activeFlagInfo.row.rateDiffPct || 0}%`}
                    </span>
                  </div>
                  <div className="text-[11px] leading-snug">{activeFlagInfo.row.rateCostReason}</div>
                </div>
              )}

              {activeFlagInfo.row.warehouseEntryAnomaly && activeFlagInfo.row.warehouseEntryAnomaly.entryStatus !== 'INSUFFICIENT_DATA' && (
                <div
                  className={`p-3 rounded-xl border space-y-1 ${
                    activeFlagInfo.row.warehouseEntryAnomaly.isPackingAnomaly
                      ? 'bg-amber-50 border-amber-400 text-amber-950'
                      : 'bg-emerald-50/70 border-emerald-200 text-emerald-950'
                  }`}
                >
                  <div className="flex flex-wrap items-center justify-between gap-2 font-black text-xs">
                    <span>
                      {activeFlagInfo.row.warehouseEntryAnomaly.isPackingAnomaly
                        ? '⚠️ Wrong Warehouse Entry / Packing List गड़बड़ी Alert'
                        : '✓ Warehouse Weight & CBM Verified by ML'}
                    </span>
                    <span className="px-2 py-0.5 rounded bg-white border text-[10px] font-mono font-black">
                      Expected: ~{activeFlagInfo.row.warehouseEntryAnomaly.expectedWeightKg} kg · {activeFlagInfo.row.warehouseEntryAnomaly.expectedCbm} CBM
                    </span>
                  </div>
                  <div className="text-[11px] font-semibold">{activeFlagInfo.row.warehouseEntryAnomaly.hindiAlertLabel}</div>
                  <div className="text-[10.5px] opacity-90">{activeFlagInfo.row.warehouseEntryAnomaly.reasonSummary}</div>
                </div>
              )}

              {activeFlagInfo.row.costTagDetails && (
                <div className="p-3 rounded-xl border bg-cyan-50/70 border-cyan-200 space-y-2">
                  <div className="font-black text-cyan-950 flex flex-wrap items-center justify-between gap-2">
                    <span>
                      ML Costing Summary ({activeFlagInfo.row.costTagDetails.deliveryStatus === 'DELIVERED' ? 'Delivered · Estimated Range' : 'Active · Estimated Range'})
                    </span>
                    <span className={`px-2 py-0.5 rounded text-[10px] font-black ${activeFlagInfo.row.costTagDetails.aboveStd15kCbm ? 'bg-rose-100 text-rose-800' : 'bg-emerald-100 text-emerald-800'}`}>
                      {activeFlagInfo.row.costTagDetails.aboveStd15kCbm ? 'Above ₹12k–₹15k/CBM Standard' : 'Within ₹12k–₹15k/CBM Standard'}
                    </span>
                  </div>

                  {/* Ordered Matrix: Estimated Range -> Actual Average -> Actual Max -> Actual Min */}
                  <div className="bg-white p-2.5 rounded-lg border border-cyan-100 overflow-x-auto">
                    <table className="w-full text-[10.5px] font-mono text-left">
                      <thead>
                        <tr className="border-b border-slate-200 text-slate-500">
                          <th className="py-1 pr-2 font-sans">Tier / Basis</th>
                          <th className="py-1 pr-2">Customs Duty</th>
                          <th className="py-1 pr-2">CHA + Line (×1.2)</th>
                          <th className="py-1 pr-2">Risk &amp; BIS Policy</th>
                          <th className="py-1 pr-2 font-bold text-slate-900">Total / CBM</th>
                          <th className="py-1 font-bold text-slate-900">Total / KG</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        <tr className="bg-cyan-50/60 font-bold text-cyan-950">
                          <td className="py-1.5 pr-2 font-sans">1. Estimated Range (±σ)</td>
                          <td className="py-1.5 pr-2">₹{Math.round(activeFlagInfo.row.costTagDetails.dutyPerCbm || 0).toLocaleString()} <span className="text-[9px] text-slate-500">(₹{activeFlagInfo.row.costTagDetails.dutyPerKg}/kg)</span></td>
                          <td className="py-1.5 pr-2">₹{Math.round(activeFlagInfo.row.costTagDetails.otherPerCbm || 0).toLocaleString()} <span className="text-[9px] text-slate-500">(CHA ₹{Math.round(activeFlagInfo.row.costTagDetails.chaPerCbm || 0)} + Line ₹{Math.round(activeFlagInfo.row.costTagDetails.linePerCbm || 0)})</span></td>
                          <td className="py-1.5 pr-2">₹{Math.round(activeFlagInfo.row.costTagDetails.riskPerCbm || 0).toLocaleString()} <span className="text-[9px] text-slate-500">({activeFlagInfo.row.costTagDetails.riskPolicyReservePct || 4.5}%)</span></td>
                          <td className="py-1.5 pr-2 text-indigo-800">₹{Math.round(activeFlagInfo.row.costTagDetails.estRangeLowCbm || activeFlagInfo.row.costTagDetails.totalEstPerCbm || 0).toLocaleString()} – ₹{Math.round(activeFlagInfo.row.costTagDetails.estRangeHighCbm || activeFlagInfo.row.costTagDetails.totalEstPerCbm || 0).toLocaleString()}</td>
                          <td className="py-1.5 text-indigo-800">₹{activeFlagInfo.row.costTagDetails.estRangeLowKg || activeFlagInfo.row.costTagDetails.totalEstPerKg} – ₹{activeFlagInfo.row.costTagDetails.estRangeHighKg || activeFlagInfo.row.costTagDetails.totalEstPerKg}</td>
                        </tr>
                        <tr>
                          <td className="py-1 pr-2 font-sans font-semibold text-slate-700">2. Actual Average ({activeFlagInfo.row.costTagDetails.avgSampleCount || 1}x)</td>
                          <td className="py-1 pr-2">₹{Math.round(activeFlagInfo.row.costTagDetails.dutyAvgPerCbm || 0).toLocaleString()}</td>
                          <td className="py-1 pr-2">₹{Math.round(activeFlagInfo.row.costTagDetails.otherAvgPerCbm || 0).toLocaleString()}</td>
                          <td className="py-1 pr-2">₹{Math.round(activeFlagInfo.row.costTagDetails.riskAvgPerCbm || 0).toLocaleString()}</td>
                          <td className="py-1 pr-2 font-bold">₹{Math.round(activeFlagInfo.row.costTagDetails.totalAvgPerCbm || activeFlagInfo.row.costTagDetails.pastAvgPerCbm || 0).toLocaleString()}</td>
                          <td className="py-1 font-bold">₹{activeFlagInfo.row.costTagDetails.totalAvgPerKg || activeFlagInfo.row.costTagDetails.pastAvgPerKg}</td>
                        </tr>
                        <tr className="text-rose-800">
                          <td className="py-1 pr-2 font-sans font-semibold">3. Actual Max ({activeFlagInfo.row.costTagDetails.maxTouchCount || 1}x)</td>
                          <td className="py-1 pr-2">₹{Math.round(activeFlagInfo.row.costTagDetails.dutyMaxPerCbm || 0).toLocaleString()}</td>
                          <td className="py-1 pr-2">₹{Math.round(activeFlagInfo.row.costTagDetails.otherMaxPerCbm || 0).toLocaleString()}</td>
                          <td className="py-1 pr-2">₹{Math.round(activeFlagInfo.row.costTagDetails.riskMaxPerCbm || 0).toLocaleString()}</td>
                          <td className="py-1 pr-2 font-bold">₹{Math.round(activeFlagInfo.row.costTagDetails.totalMaxPerCbm || activeFlagInfo.row.costTagDetails.pastMaxPerCbm || 0).toLocaleString()}</td>
                          <td className="py-1 font-bold">₹{activeFlagInfo.row.costTagDetails.totalMaxPerKg || activeFlagInfo.row.costTagDetails.pastMaxPerKg}</td>
                        </tr>
                        <tr className="text-emerald-800">
                          <td className="py-1 pr-2 font-sans font-semibold">4. Actual Min ({activeFlagInfo.row.costTagDetails.minTouchCount || 1}x)</td>
                          <td className="py-1 pr-2">₹{Math.round(activeFlagInfo.row.costTagDetails.dutyMinPerCbm || 0).toLocaleString()}</td>
                          <td className="py-1 pr-2">₹{Math.round(activeFlagInfo.row.costTagDetails.otherMinPerCbm || 0).toLocaleString()}</td>
                          <td className="py-1 pr-2">₹{Math.round(activeFlagInfo.row.costTagDetails.riskMinPerCbm || 0).toLocaleString()}</td>
                          <td className="py-1 pr-2 font-bold">₹{Math.round(activeFlagInfo.row.costTagDetails.totalMinPerCbm || activeFlagInfo.row.costTagDetails.pastMinPerCbm || 0).toLocaleString()}</td>
                          <td className="py-1 font-bold">₹{activeFlagInfo.row.costTagDetails.totalMinPerKg || activeFlagInfo.row.costTagDetails.pastMinPerKg}</td>
                        </tr>
                      </tbody>
                    </table>
                  </div>
                  {Array.isArray(activeFlagInfo.row.costTagDetails.whyChangedReasons) && activeFlagInfo.row.costTagDetails.whyChangedReasons.length > 0 && (
                    <div className="text-[11px] text-slate-800 bg-white px-2.5 py-1.5 rounded border border-cyan-100 space-y-0.5">
                      <strong>Why This Costing (Plain Summary):</strong>
                      {activeFlagInfo.row.costTagDetails.whyChangedReasons.map((r: string, ri: number) => (
                        <div key={ri}>• {r}</div>
                      ))}
                    </div>
                  )}
                </div>
              )}

              {activeFlagInfo.row.partyProfileDetails && (
                <PartyProfilePanel
                  profile={activeFlagInfo.row.partyProfileDetails}
                  currentReceipt={activeFlagInfo.row.receipt}
                  initialMode={activeFlagInfo.tab === 'history' ? 'history' : 'present'}
                />
              )}

              {(activeFlagInfo.tab === 'location' || activeFlagInfo.tab === 'all') && (
                <div className="p-3 rounded-xl border bg-blue-50 border-blue-200">
                  <div className="font-black text-slate-900 mb-1">
                    Stage & Split Rule: {activeFlagInfo.row.cargoLocationStatus || 'In Warehouse'}
                  </div>
                  <p className="text-[11px] text-slate-700">
                    {activeFlagInfo.row.aiClearanceDetails?.splitNote ||
                      `Container: ${activeFlagInfo.row.container ? encodeSundayKiteContainer(activeFlagInfo.row.container) : 'Not Loaded yet'} • Receipt Date: ${activeFlagInfo.row.date || 'N/A'} • Loading Date: ${activeFlagInfo.row.loadingDate || 'Pending'}`}
                  </p>
                </div>
              )}

              {(activeFlagInfo.tab === 'risk' || activeFlagInfo.tab === 'all') && (
                <div className="p-3 rounded-xl border bg-slate-50 border-slate-200 space-y-1.5">
                  <div className="flex items-center justify-between">
                    <span className="font-black text-slate-900">
                      Point-by-Point Weighted Risk & Customs Reasons ({activeFlagInfo.row.clearanceRiskPct ?? '--'}%)
                    </span>
                    <span className="text-[10px] font-mono text-slate-500">
                      AI: {activeFlagInfo.row.aiClearanceDetails?.aiProvider || 'ML+Customs'}
                    </span>
                  </div>
                  <ul className="space-y-1 text-[11px] text-slate-700">
                    {(activeFlagInfo.row.aiClearanceDetails?.riskReasons || String(activeFlagInfo.row.aiClearanceSummary || '').split('\n').slice(1)).map((pt: string, i: number) => (
                      <li key={i} className="bg-white border border-slate-200 rounded-md px-2.5 py-1.5">
                        {pt}
                      </li>
                    ))}
                  </ul>
                  {activeFlagInfo.row.aiClearanceDetails?.chinaRule && (
                    <p className="text-[11px] pt-1"><span className="font-bold">China Export Rule:</span> {activeFlagInfo.row.aiClearanceDetails.chinaRule}</p>
                  )}
                  {activeFlagInfo.row.aiClearanceDetails?.indiaRule && (
                    <p className="text-[11px]"><span className="font-bold">India Import Rule:</span> {activeFlagInfo.row.aiClearanceDetails.indiaRule}</p>
                  )}
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* EXCLUSIVE SALES HEAD CUSTOMS LAW, CHINA EXPORT TAX & RATE/BUFFER AI ADVISOR */}
      {aiAdvisorOpen && isSalesHeadOrDev && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 backdrop-blur-xs p-2.5 sm:p-4 overflow-y-auto">
          <div className="w-full max-w-3xl bg-white rounded-2xl shadow-2xl border border-indigo-300 overflow-hidden my-auto flex flex-col max-h-[92dvh]">
            <div className="px-5 py-3.5 bg-gradient-to-r from-slate-900 via-indigo-950 to-purple-950 text-white flex items-center justify-between shrink-0">
              <div className="flex items-center space-x-2.5">
                <div className="p-2 bg-indigo-500/20 rounded-xl border border-indigo-400/40">
                  <Bot className="w-5 h-5 text-amber-300" />
                </div>
                <div>
                  <h3 className="text-sm font-black tracking-wide">
                    Sales Head Exclusive AI — Customs Laws, Export Tax &amp; Rate Buffer Advisor
                  </h3>
                  <p className="text-[11px] text-slate-300">
                    Query any Item or HS Code for India/China Laws, Export Tax Dates, Legal Risk &amp; Your Historical Rates
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setAiAdvisorOpen(false)}
                className="p-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-4 space-y-3 overflow-y-auto text-xs text-slate-800">
              {/* Multi-Turn Conversational Sales Head AI Thread */}
              {aiAdvisorMessages.length > 0 && (
                <div className="bg-slate-950 text-slate-100 rounded-xl p-3 space-y-2 max-h-56 overflow-y-auto border border-slate-800">
                  {aiAdvisorMessages.map((msg) => (
                    <div
                      key={msg.id}
                      className={`flex ${msg.role === 'user' ? 'justify-end' : 'justify-start'}`}
                    >
                      <div
                        className={`max-w-[88%] rounded-xl px-3 py-2 text-[11px] whitespace-pre-wrap leading-relaxed ${
                          msg.role === 'user'
                            ? 'bg-indigo-600 text-white font-semibold'
                            : 'bg-slate-900 border border-slate-700 text-slate-100'
                        }`}
                      >
                        {msg.text}
                      </div>
                    </div>
                  ))}
                  {aiAdvisorLoading && (
                    <div className="text-[11px] text-amber-300 font-mono animate-pulse">
                      Searching ML models, DB history, receipts &amp; live web...
                    </div>
                  )}
                </div>
              )}

              {/* Query Form — Open Multi-Query Sales Head Chatbot (Items, Receipts, Containers, Parties, Packing Weight/CBM & Customs) */}
              <div className="bg-slate-50 border border-slate-200 rounded-xl p-3 space-y-2.5">
                <div className="flex flex-col sm:flex-row gap-2">
                  <div className="flex-1">
                    <label className="block text-[10px] font-bold uppercase text-slate-600 mb-1">
                      Ask Anything (Item Name, Receipt No, Container USSI-..., Party/Marka, Customs Rule or Packing Check)
                    </label>
                    <input
                      type="text"
                      value={aiAdvisorQuery}
                      onChange={(e) => setAiAdvisorQuery(e.target.value)}
                      onKeyDown={(e) => { if (e.key === 'Enter') handleAskCustomsAi(); }}
                      placeholder="Ask: 'Solar panel rate', 'USSI-317 status', 'RS-21-1045 margin', or 'Toys BIS risk'..."
                      className="w-full px-3 py-2 bg-white border border-slate-300 rounded-lg text-xs text-slate-900 focus:outline-none focus:ring-2 focus:ring-indigo-500"
                    />
                  </div>
                  <div className="flex items-end space-x-1.5">
                    <button
                      type="button"
                      disabled={aiAdvisorLoading || !aiAdvisorQuery.trim()}
                      onClick={() => handleAskCustomsAi(aiAdvisorQuery, '')}
                      className="w-full sm:w-auto px-4 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 text-white font-bold text-xs flex items-center justify-center space-x-1.5 cursor-pointer"
                    >
                      {aiAdvisorLoading ? <RefreshCw className="w-3.5 h-3.5 animate-spin" /> : <Sparkles className="w-3.5 h-3.5" />}
                      <span>{aiAdvisorLoading ? 'Thinking...' : 'Ask AI'}</span>
                    </button>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-1">
                  <span className="text-[10px] font-bold text-slate-500 uppercase mr-1">Quick Ask:</span>
                  {['Solar Panel', 'Lithium Power Bank', 'Kids Plastic Toys', 'LED Adapter Charger', 'Show high margin items', 'Any BIS update today?'].map((itemLabel) => (
                    <button
                      key={itemLabel}
                      type="button"
                      onClick={() => {
                        setAiAdvisorQuery(itemLabel);
                        setAiAdvisorHsn('');
                        handleAskCustomsAi(itemLabel, '');
                      }}
                      className="px-2.5 py-1 rounded-md bg-white hover:bg-indigo-50 border border-slate-300 text-[10px] font-bold text-indigo-800 cursor-pointer"
                    >
                      {itemLabel}
                    </button>
                  ))}
                </div>
              </div>

              {aiAdvisorError && (
                <div className="p-3 rounded-xl bg-rose-50 border border-rose-300 text-rose-800 font-semibold">
                  {aiAdvisorError}
                </div>
              )}

              {aiAdvisorResult?.structured && (
                <div className="space-y-3">
                  {/* Quick KPI & ML Cost + Recommended Rate Strip */}
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
                    <div className="p-2.5 rounded-xl bg-slate-50 border border-slate-200">
                      <div className="text-[10px] font-bold text-slate-500 uppercase">Auto HS &amp; GST</div>
                      <div className="text-sm font-black font-mono text-slate-900">
                        {aiAdvisorResult.structured.hsnCode}
                      </div>
                      <div className="text-[10px] text-slate-600">India GST: {aiAdvisorResult.structured.gstRate}%</div>
                    </div>

                    <div className="p-2.5 rounded-xl bg-amber-50 border border-amber-200">
                      <div className="text-[10px] font-bold text-amber-700 uppercase">Risk &amp; BIS Date</div>
                      <div className="text-sm font-black text-amber-900">
                        {aiAdvisorResult.structured.riskPct}% ({aiAdvisorResult.structured.riskLabel})
                      </div>
                      <div className="text-[10px] text-amber-800">
                        {aiAdvisorResult.structured.bisRequired
                          ? `BIS From ${aiAdvisorResult.structured.bisFrom}`
                          : 'No BIS Mandatory'}
                      </div>
                    </div>

                    <div className="p-2.5 rounded-xl bg-cyan-50 border border-cyan-200">
                      <div className="text-[10px] font-bold text-cyan-800 uppercase">ML Est. Cost Today</div>
                      <div className="text-xs font-black font-mono text-cyan-950">
                        {aiAdvisorResult.structured.mlCostingAsOfToday?.estCostKgRange || '—'}
                      </div>
                      <div className="text-[10px] font-mono font-bold text-cyan-800">
                        {aiAdvisorResult.structured.mlCostingAsOfToday?.estCostCbmRange || ''}
                      </div>
                    </div>

                    <div className="p-2.5 rounded-xl bg-indigo-50 border border-indigo-200">
                      <div className="text-[10px] font-bold text-indigo-700 uppercase">ML Recommended Rate</div>
                      <div className="text-xs font-black font-mono text-indigo-950">
                        {aiAdvisorResult.structured.pricingAdvisor?.mlRecommendedKgRange || '—'}
                      </div>
                      <div className="text-[10px] font-mono font-bold text-indigo-800">
                        {aiAdvisorResult.structured.pricingAdvisor?.mlRecommendedCbmRange || ''}
                      </div>
                    </div>
                  </div>

                  {/* Live Online Search Sources */}
                  {aiAdvisorResult.structured.onlineSearch?.searchedOnline && (
                    <div className="p-3 rounded-xl bg-sky-50/70 border border-sky-200 space-y-1.5">
                      <div className="flex items-center justify-between text-[11px] font-black text-sky-900">
                        <span>🌐 Live Online Customs &amp; Market Search Intelligence</span>
                        <span className="font-mono text-[10px] text-sky-700">{aiAdvisorResult.aiProvider}</span>
                      </div>
                      {aiAdvisorResult.structured.onlineSearch.summary && (
                        <div className="text-[11px] text-slate-800 whitespace-pre-wrap leading-relaxed">
                          {aiAdvisorResult.structured.onlineSearch.summary}
                        </div>
                      )}
                      {Array.isArray(aiAdvisorResult.structured.onlineSearch.sources) && aiAdvisorResult.structured.onlineSearch.sources.length > 0 && (
                        <div className="flex flex-wrap gap-1.5 pt-1">
                          {aiAdvisorResult.structured.onlineSearch.sources.map((src: any, si: number) => (
                            <a
                              key={si}
                              href={src.uri}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="inline-flex items-center space-x-1 px-2 py-0.5 rounded-md bg-white border border-sky-200 text-[10px] font-semibold text-sky-800 hover:bg-sky-100"
                            >
                              <span className="truncate max-w-[180px]">{src.title}</span>
                              <ExternalLink className="w-2.5 h-2.5 shrink-0" />
                            </a>
                          ))}
                        </div>
                      )}
                    </div>
                  )}

                  {/* Risk Calculation + Laws Summary */}
                  <div className="p-3 rounded-xl bg-white border border-slate-200 space-y-1.5">
                    <div className="font-bold text-slate-900">Full ML Decision Brief (Costing, Customs Rules &amp; Pricing)</div>
                    <div className="text-[11px] font-mono bg-slate-50 px-2.5 py-1.5 rounded border border-slate-200 text-slate-800">
                      {aiAdvisorResult.structured.riskBreakdown}
                    </div>
                    <div className="whitespace-pre-wrap text-xs text-slate-800 leading-relaxed pt-1">
                      {aiAdvisorResult.answer}
                    </div>
                  </div>

                  {/* Full Historical Timeline Quotes Table (Separated KG vs CBM) */}
                  {Array.isArray(aiAdvisorResult.structured.pricingAdvisor?.recentQuotes) &&
                    aiAdvisorResult.structured.pricingAdvisor.recentQuotes.length > 0 && (
                    <div className="border border-slate-200 rounded-xl overflow-hidden">
                      <div className="px-3 py-2 bg-slate-900 text-white text-[11px] font-bold flex flex-wrap items-center justify-between gap-2">
                        <span>Past Quote Timeline for Similar Items ({aiAdvisorResult.structured.pricingAdvisor.matchedQuotesCount} matched)</span>
                        <span className="font-mono text-amber-300 text-[10px]">
                          {aiAdvisorResult.structured.pricingAdvisor.kgStats?.count > 0
                            ? `KG (${aiAdvisorResult.structured.pricingAdvisor.kgStats.count}x): ₹${aiAdvisorResult.structured.pricingAdvisor.kgStats.min}–₹${aiAdvisorResult.structured.pricingAdvisor.kgStats.max}/kg`
                            : ''}
                          {aiAdvisorResult.structured.pricingAdvisor.kgStats?.count > 0 && aiAdvisorResult.structured.pricingAdvisor.cbmStats?.count > 0 ? ' | ' : ''}
                          {aiAdvisorResult.structured.pricingAdvisor.cbmStats?.count > 0
                            ? `CBM (${aiAdvisorResult.structured.pricingAdvisor.cbmStats.count}x): ₹${Number(aiAdvisorResult.structured.pricingAdvisor.cbmStats.min).toLocaleString()}–₹${Number(aiAdvisorResult.structured.pricingAdvisor.cbmStats.max).toLocaleString()}/CBM`
                            : ''}
                        </span>
                      </div>
                      <div className="overflow-x-auto max-h-60">
                        <table className="w-full text-left border-collapse text-[11px]">
                          <thead className="bg-slate-100 text-slate-700 uppercase text-[10px] sticky top-0">
                            <tr>
                              <th className="py-1.5 px-2.5">Date</th>
                              <th className="py-1.5 px-2.5">Container / Receipt</th>
                              <th className="py-1.5 px-2.5">Party &amp; Marka</th>
                              <th className="py-1.5 px-2.5">Commodity</th>
                              <th className="py-1.5 px-2.5">Quoted Rate</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-slate-200">
                            {aiAdvisorResult.structured.pricingAdvisor.recentQuotes.map((q: any, i: number) => (
                              <tr key={i} className="hover:bg-slate-50">
                                <td className="py-1.5 px-2.5 font-mono text-slate-600 whitespace-nowrap">{q.date || '—'}</td>
                                <td className="py-1.5 px-2.5 font-mono text-slate-700 whitespace-nowrap">
                                  {q.container ? <span className="font-bold text-slate-900 mr-1">{q.container}</span> : null}
                                  <SundayKiteCodeBadge
                                    code={encodeSundayKiteContainer(q.container || '')}
                                    showPill
                                    className="text-[10px]"
                                  />
                                  <span className="text-slate-400 ml-1">#{q.receipt}</span>
                                </td>
                                <td className="py-1.5 px-2.5 font-semibold">
                                  {q.party} <span className="font-mono text-indigo-700 text-[10px]">({q.marka})</span>
                                </td>
                                <td className="py-1.5 px-2.5 truncate max-w-[160px]">{q.commodity}</td>
                                <td className="py-1.5 px-2.5 font-mono font-bold text-emerald-700 whitespace-nowrap">
                                  {q.rateRaw} <span className="text-[9px] text-slate-500">({q.unit})</span>
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* LOGOUT CONFIRMATION MODAL */}
      {showLogoutConfirm && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-xs p-4 animate-in fade-in">
          <div className="w-full max-w-sm bg-white rounded-2xl shadow-2xl border border-slate-200 overflow-hidden animate-in zoom-in-95 duration-150">
            <div className="p-5 text-center space-y-3">
              <div className="w-12 h-12 rounded-full bg-rose-100 text-rose-600 flex items-center justify-center mx-auto shadow-inner">
                <LogOut className="w-6 h-6" />
              </div>
              <div>
                <h3 className="text-base font-bold text-slate-900">Confirm Logout</h3>
                <p className="text-xs text-slate-500 mt-1">
                  Are you sure you want to log out, <strong>{currentUser?.name || currentUser?.username}</strong>?
                </p>
              </div>
              <div className="grid grid-cols-2 gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setShowLogoutConfirm(false)}
                  className="w-full py-2 bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-semibold rounded-xl transition"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={handleLogout}
                  className="w-full py-2 bg-rose-600 hover:bg-rose-700 text-white text-xs font-bold rounded-xl shadow-md transition flex items-center justify-center space-x-1"
                >
                  <LogOut className="w-3.5 h-3.5" />
                  <span>Yes, Logout</span>
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
