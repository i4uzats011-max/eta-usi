'use client';

import React, { useState, useEffect, useMemo, useRef } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import * as XLSX from 'xlsx';
import {
  Ship,
  Boxes,
  Warehouse,
  Calendar,
  FileSpreadsheet,
  Search,
  RefreshCw,
  LogOut,
  Download,
  AlertTriangle,
  MessageSquare,
  Truck,
  CheckCircle2,
  Lock,
  ExternalLink,
  Copy,
  Check,
  ChevronDown,
  Info,
  Clock,
  Sparkles,
  Bell,
  X,
  Tag,
  Eye,
  Send,
  Navigation,
  Anchor,
  HelpCircle,
  FileText,
  Filter,
  CheckSquare,
  Square,
  ArrowLeft,
} from 'lucide-react';
import SalesDatePickerCalendar from '@/components/SalesDatePickerCalendar';
import SearchableContainerSelect from '@/components/SearchableContainerSelect';
import CustomerQueriesManager from '@/components/CustomerQueriesManager';
import OperationsEtaChatBot from '@/components/OperationsEtaChatBot';
import PartyProfilePanel from '@/components/PartyProfilePanel';
import RemarkTagsStrip from '@/components/RemarkTagsStrip';
import SundayKiteCodeBadge from '@/components/SundayKiteCodeBadge';
import BoeHoverQuestionBadge from '@/components/BoeHoverQuestionBadge';
import { decodeSundayKiteContainer, encodeSundayKiteContainer } from '@/lib/sundayKiteContainer';
import { parseMetricNumber } from '@/lib/metricUtils';
import { clearMobileSession, verifyOrRestoreAuthSession } from '@/lib/mobileBridge';

export default function OperationsPortalPage() {
  const router = useRouter();

  // Session State
  const [currentUser, setCurrentUser] = useState<{
    username: string;
    role: string;
    name?: string;
  } | null>(null);
  const [authChecking, setAuthChecking] = useState(true);
  const [accessDenied, setAccessDenied] = useState(false);
  const [showLogoutConfirm, setShowLogoutConfirm] = useState(false);

  // Active Main Navigation Tab:
  // 'containers' (Fleet & Status) | 'warehouse_date' (Wh Date View) | 'container_wise' (Container Sheet) | 'marka_wise' (Marka View) | 'public_queries' (Public Links & Queries)
  const [activeTab, setActiveTab] = useState<
    'containers' | 'warehouse_date' | 'container_wise' | 'marka_wise' | 'public_queries'
  >('containers');

  // Badge Counters
  const [pendingQueriesCount, setPendingQueriesCount] = useState<number>(0);

  // ----------------------------------------------------
  // TAB 1: CONTAINER FLEET & LIVE STATUS DATA
  // ----------------------------------------------------
  const [fleetContainers, setFleetContainers] = useState<any[]>([]);
  const [loadingFleet, setLoadingFleet] = useState(false);
  const [containerSearch, setContainerSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('In Transit');
  const [selectedStatuses, setSelectedStatuses] = useState<string[]>(['In Transit']);
  const [portFilter, setPortFilter] = useState('ALL');
  // Tab 1 Multi-Container Selection State
  const [selectedFleetContainers, setSelectedFleetContainers] = useState<string[]>([]);
  // Remarks Modal State
  const [remarksModalContainer, setRemarksModalContainer] = useState<any | null>(null);
  const [expandedAgentRemarks, setExpandedAgentRemarks] = useState<Record<number, boolean>>({});

  // ----------------------------------------------------
  // TAB 2, 3, 4: WAREHOUSE DATE, CONTAINER & MARKA (LIKE SALES HEAD - VIEW ONLY)
  // ----------------------------------------------------
  const [selectedWarehouses, setSelectedWarehouses] = useState<string[]>(['Guangzhou']);
  const [selectedDates, setSelectedDates] = useState<string[]>([]);
  const [selectedContainers, setSelectedContainers] = useState<string[]>([]);
  const [markaQuery, setMarkaQuery] = useState('');

  // Tab 3 View Mode: 'directory' (Container List with Checkboxes) | 'sheet' (Loaded Shipments Spreadsheet)
  const [containerViewMode, setContainerViewMode] = useState<'directory' | 'sheet'>('directory');
  const [containerDirectorySearch, setContainerDirectorySearch] = useState('');

  // Options from backend
  const [warehouses, setWarehouses] = useState<string[]>([]);
  const [dates, setDates] = useState<string[]>([]);
  const [containersOptions, setContainersOptions] = useState<any[]>([]);
  const [markas, setMarkas] = useState<string[]>([]);
  const [loadingOptions, setLoadingOptions] = useState(true);

  // Receipts sheet data (Loaded strictly on-demand)
  const [receipts, setReceipts] = useState<any[]>([]);
  const [loadingReceipts, setLoadingReceipts] = useState(false);
  const [hasLoadedReceiptsOnce, setHasLoadedReceiptsOnce] = useState(false);
  const [sheetSearchQuery, setSheetSearchQuery] = useState('');

  // ----------------------------------------------------
  // TAB 5: PUBLIC LINK & RECEIPT QUERY LOOKUP
  // ----------------------------------------------------
  const [receiptLookupQuery, setReceiptLookupQuery] = useState('');
  const [lookupLoading, setLookupLoading] = useState(false);
  const [lookupResult, setLookupResult] = useState<any | null>(null);
  const [lookupError, setLookupError] = useState<string | null>(null);
  const [copiedLink, setCopiedLink] = useState(false);
  const [publicQuerySubTab, setPublicQuerySubTab] = useState<'lookup' | 'manager'>('lookup');

  // Single Container Cargo Sheet Drilldown Modal
  const [drilldownContainer, setDrilldownContainer] = useState<string | null>(null);
  const [drilldownLoading, setDrilldownLoading] = useState(false);
  const [drilldownData, setDrilldownData] = useState<any | null>(null);

  // Read-only Sales Head Flag & AI Clearance Compliance Inspection Modal
  const [activeFlagInfo, setActiveFlagInfo] = useState<{ row: any; tab: string } | null>(null);

  // Stage Date Source, Last Checked, Last Updated & Last Changed Inspector Modal
  const [activeStageSourceModal, setActiveStageSourceModal] = useState<{
    container: any;
    stageKey: string;
    stageLabel: string;
    dateText: string;
    done: boolean;
    sourceInfo: any;
  } | null>(null);

  const formatAuditTimestampIst = (rawIso?: string | null) => {
    if (!rawIso) return '—';
    const d = new Date(rawIso);
    if (isNaN(d.getTime())) return String(rawIso);
    return d.toLocaleString('en-IN', {
      timeZone: 'Asia/Kolkata',
      day: '2-digit',
      month: 'short',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      hour12: true,
    }) + ' IST';
  };

  const openStageDateInspector = (
    e: React.MouseEvent,
    containerObj: any,
    stageKey: string,
    stageLabel: string,
    dateText: string,
    done: boolean
  ) => {
    e.stopPropagation();
    const boe = containerObj?.boeDetails || {};
    const stageSources = boe?.stageSources || {};
    const info = stageSources[stageKey] || {
      stageKey,
      stageTitle: stageLabel,
      dateYmd: dateText,
      isConfirmedActual: done,
      primarySource: boe?.boeSource || '3 External Websites ➔ LDB Gatishakti ➔ ML Ensemble',
      calculationMethod: 'Multi-website ocean consensus + Indian Railway LDB + ML ETA verification',
      pipelineOrder: 'Step 1–3: 3 External Ocean Websites ➔ Step 4: Indian Govt LDB Gatishakti ➔ Step 5: ML Ensemble Update',
      websitesChecked: [],
      lastCheckedAt: boe?.lastCheckedAt || boe?.boeLastTrackedAt || null,
      lastUpdatedAt: boe?.lastUpdatedAt || boe?.boeLastTrackedAt || null,
      lastChangedAt: boe?.lastUpdatedAt || boe?.boeLastTrackedAt || null,
      previousDate: '',
      changeNote: dateText,
    };
    setActiveStageSourceModal({
      container: containerObj,
      stageKey,
      stageLabel,
      dateText,
      done,
      sourceInfo: info,
    });
  };

  const renderReadOnlySalesTags = (row: any) => {
    const hasRisk = row.clearanceRiskPct !== undefined && row.clearanceRiskPct !== null;
    const hasHsn = Boolean(row.aiClearanceDetails?.hsnCode);
    const hasCnExportTax = Boolean(
      row.aiClearanceDetails?.chinaExportTaxFlag ||
        /CN\s*EXPORT\s*TAX|EXPORT\s*TAX/i.test(row.aiClearanceSummary || '')
    );

    return (
      <div className="space-y-1">
        <div className="flex flex-wrap items-center gap-1 text-[10px]">
          {hasRisk && (
            <button
              type="button"
              onClick={() => setActiveFlagInfo({ row, tab: 'risk' })}
              title={(row.aiClearanceDetails?.riskReasons || []).join(' | ') || 'Click for Risk reasons (View-Only)'}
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
          {hasHsn && (
            <button
              type="button"
              onClick={() => setActiveFlagInfo({ row, tab: 'all' })}
              title={`HSN ${row.aiClearanceDetails.hsnCode} (${row.aiClearanceDetails.gstRate || 18}% GST)`}
              className="px-1.5 py-0.5 rounded font-mono font-bold border bg-slate-100 text-slate-800 border-slate-300 cursor-pointer hover:bg-slate-200"
            >
              HSN {row.aiClearanceDetails.hsnCode}
            </button>
          )}
          {(row.bisRequired !== undefined || row.aiClearanceDetails?.bisStandard) && (
            <button
              type="button"
              onClick={() => setActiveFlagInfo({ row, tab: 'bis' })}
              title={
                row.aiClearanceDetails
                  ? `${row.aiClearanceDetails.bisStandard || ''} • From: ${row.aiClearanceDetails.bisFrom || ''} • Until: ${row.aiClearanceDetails.bisUntil || ''}`
                  : 'BIS Requirement Status (View-Only)'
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
          )}
          {hasCnExportTax && (
            <button
              type="button"
              onClick={() => setActiveFlagInfo({ row, tab: 'risk' })}
              title={row.aiClearanceDetails?.chinaExportTaxReason || 'China Export Tax / VAT Rebate Alert'}
              className="px-1.5 py-0.5 rounded font-black border bg-rose-100 text-rose-800 border-rose-300 cursor-pointer hover:bg-rose-200"
            >
              CN Export Tax{row.aiClearanceDetails?.chinaExportTaxSince ? ` (${row.aiClearanceDetails.chinaExportTaxSince.slice(0, 7)})` : ''}
            </button>
          )}
          {row.clearanceMovementStatus && (
            <button
              type="button"
              onClick={() => setActiveFlagInfo({ row, tab: 'movement' })}
              className={`px-1.5 py-0.5 rounded font-bold border cursor-pointer hover:opacity-90 ${
                row.clearanceMovementStatus === 'Movement Not Allowed'
                  ? 'bg-rose-600 text-white border-rose-700'
                  : row.clearanceMovementStatus === 'Movement Restricted'
                  ? 'bg-orange-100 text-orange-900 border-orange-300'
                  : 'bg-emerald-600 text-white border-emerald-700'
              }`}
            >
              {row.clearanceMovementStatus}
            </button>
          )}
          {row.salesRemarksLockedBySalesHead && (
            <span className="px-1.5 py-0.5 rounded font-bold bg-slate-800 text-white">
              🔒 Sales Head
            </span>
          )}
          {(row.aiClearanceSummary || row.aiClearanceDetails) && (
            <button
              type="button"
              onClick={() => setActiveFlagInfo({ row, tab: 'all' })}
              title={row.aiClearanceSummary || 'View Sales Head Compliance Details (Read-Only)'}
              className="w-4 h-4 inline-flex items-center justify-center rounded-full bg-indigo-600 text-white font-black text-[10px] hover:bg-indigo-700 cursor-pointer"
            >
              ?
            </button>
          )}
        </div>
        <RemarkTagsStrip row={row} onOpenModal={(tab) => setActiveFlagInfo({ row, tab })} />
        <div className="text-[11px] text-slate-700 leading-snug">
          {row.salesRemarks || row.remarks || '—'}
        </div>
      </div>
    );
  };

  // Copy toast feedback
  const [copiedToast, setCopiedToast] = useState<string | null>(null);
  const showToast = (text: string) => {
    setCopiedToast(text);
    setTimeout(() => setCopiedToast(null), 3000);
  };

  // ----------------------------------------------------
  // 1. AUTHENTICATION CHECK
  // ----------------------------------------------------
  useEffect(() => {
    async function checkAuth() {
      try {
        const data = await verifyOrRestoreAuthSession();
        if (data.authenticated) {
          // Accessible by operations_head, developer, admin, or staff
          const allowed = ['operations_head', 'developer', 'admin', 'staff'];
          if (!allowed.includes(data.role || '')) {
            setAccessDenied(true);
            setAuthChecking(false);
            return;
          }
          setCurrentUser({
            username: data.username || 'operations_user',
            role: data.role || 'operations_head',
            name: data.name || data.username || 'Operations Head',
          });
        } else {
          router.push('/operations/login');
          return;
        }
      } catch (e) {
        console.error('Operations auth check error:', e);
      } finally {
        setAuthChecking(false);
      }
    }
    checkAuth();
  }, [router]);

  // Fetch pending queries count via lightweight badge-only query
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
    } catch {
      // non-blocking
    }
  };

  useEffect(() => {
    fetchQueriesBadge();
    const interval = setInterval(() => {
      if (document.visibilityState === 'visible') fetchQueriesBadge();
    }, 90000);
    return () => clearInterval(interval);
  }, []);

  // ----------------------------------------------------
  // 2. FETCH FLEET CONTAINERS + 30-MIN LIVE AGENT REFRESH
  // ----------------------------------------------------
  const [agentRefreshing, setAgentRefreshing] = useState(false);
  const [agentCooldownUntilMs, setAgentCooldownUntilMs] = useState<number>(0);
  const [agentRemainingSec, setAgentRemainingSec] = useState<number>(0);

  useEffect(() => {
    try {
      const saved = Number(localStorage.getItem('ops_agent_cooldown_until_ms') || 0);
      if (saved > Date.now()) {
        setAgentCooldownUntilMs(saved);
      }
    } catch {
      // ignore
    }
  }, []);

  useEffect(() => {
    const updateRem = () => {
      const rem = Math.max(0, Math.ceil((agentCooldownUntilMs - Date.now()) / 1000));
      setAgentRemainingSec(rem);
    };
    updateRem();
    if (agentCooldownUntilMs <= Date.now()) return;
    const t = setInterval(updateRem, 1000);
    return () => clearInterval(t);
  }, [agentCooldownUntilMs]);

  const formatCooldownClock = (sec: number) => {
    const m = Math.floor(sec / 60);
    const s = sec % 60;
    return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  };

  const fetchFleetContainers = async (forceRefresh = false) => {
    setLoadingFleet(true);
    try {
      const res = await fetch(`/api/operations/containers${forceRefresh ? '?refresh=1' : ''}`);
      const data = await res.json();
      if (data.success && Array.isArray(data.containers)) {
        setFleetContainers(data.containers);
        if (typeof data.agentCooldownUntilMs === 'number' && data.agentCooldownUntilMs > Date.now()) {
          setAgentCooldownUntilMs((prev) => Math.max(prev, data.agentCooldownUntilMs));
        }
      }
    } catch (e) {
      console.error('Failed to fetch fleet containers:', e);
    } finally {
      setLoadingFleet(false);
    }
  };

  const handleRunLiveOperationsAgent = async () => {
    if (agentRefreshing || agentRemainingSec > 0) return;
    setAgentRefreshing(true);
    try {
      const res = await fetch('/api/operations/containers', { method: 'POST' });
      const data = await res.json();
      if (data.cooldownUntilMs) {
        setAgentCooldownUntilMs(data.cooldownUntilMs);
        try {
          localStorage.setItem('ops_agent_cooldown_until_ms', String(data.cooldownUntilMs));
        } catch {
          // ignore
        }
      }
      if (res.ok && data.success) {
        await fetchFleetContainers(true);
        showToast(
          `Agent Updated ${data.trackedContainers || 0} containers & ${data.boeUpdated || 0} BOE/Clearance records!`
        );
      } else if (data.error) {
        showToast(data.error);
      }
    } catch {
      showToast('Failed to run live status & BOE agent');
    } finally {
      setAgentRefreshing(false);
    }
  };

  useEffect(() => {
    fetchFleetContainers();
  }, []);

  // ----------------------------------------------------
  // 3. FETCH WAREHOUSE & DATE DROPDOWN OPTIONS
  // ----------------------------------------------------
  const fetchOptions = async (whs?: string[]) => {
    try {
      setLoadingOptions(true);
      const whParam = whs && whs.length > 0 ? `?warehouse=${encodeURIComponent(whs.join(','))}` : '';
      const res = await fetch(`/api/sales/options${whParam}`);
      const data = await res.json();
      if (data.success) {
        if (!whs || whs.length === 0) {
          setWarehouses(data.warehouses || ['Guangzhou', 'Yiwu', 'Ningbo', 'Shenzhen', 'Foshan']);
          if (data.warehouses && data.warehouses.length > 0 && selectedWarehouses.length === 0) {
            setSelectedWarehouses([data.warehouses[0]]);
          }
        }
        setDates(data.dates || []);
        setContainersOptions(data.containers || []);
        if (data.markas) setMarkas(data.markas || []);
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

  // ----------------------------------------------------
  // 4. LOAD ON-DEMAND RECEIPTS DATA (STRICTLY READ-ONLY)
  // ----------------------------------------------------
  const executeLoadReceipts = async (
    targetMode: 'warehouse_date' | 'container' | 'marka',
    customDates?: string[],
    customContainers?: string[],
    customMarka?: string
  ) => {
    const activeDates = customDates !== undefined ? customDates : selectedDates;
    const activeContainers = customContainers !== undefined ? customContainers : selectedContainers;
    const activeMarka = customMarka !== undefined ? customMarka : markaQuery;

    if (targetMode === 'warehouse_date' && (selectedWarehouses.length === 0 || activeDates.length === 0)) {
      return;
    }
    if (targetMode === 'container' && activeContainers.length === 0) {
      return;
    }
    if (targetMode === 'marka' && !activeMarka.trim()) {
      return;
    }

    setLoadingReceipts(true);
    try {
      let url = `/api/sales/receipts?mode=${targetMode}`;
      if (targetMode === 'warehouse_date') {
        url += `&warehouses=${encodeURIComponent(selectedWarehouses.join(','))}&dates=${encodeURIComponent(activeDates.join(','))}`;
      } else if (targetMode === 'container') {
        url += `&containers=${encodeURIComponent(activeContainers.join(','))}`;
      } else if (targetMode === 'marka') {
        url += `&marka=${encodeURIComponent(activeMarka.trim())}`;
      }

      const res = await fetch(url);
      const data = await res.json();
      if (data.success && Array.isArray(data.receipts)) {
        setReceipts(data.receipts);
        setHasLoadedReceiptsOnce(true);
      } else {
        setReceipts([]);
      }
    } catch (e) {
      console.error('Failed to load receipts:', e);
    } finally {
      setLoadingReceipts(false);
    }
  };

  const handleDatesChange = (newDates: string[]) => {
    setSelectedDates(newDates);
    if (newDates.length > 0 && selectedWarehouses.length > 0) {
      executeLoadReceipts('warehouse_date', newDates, undefined, undefined);
    }
  };

  const handleContainersChange = (newContainers: string[]) => {
    setSelectedContainers(newContainers);
    if (newContainers.length > 0) {
      executeLoadReceipts('container', undefined, newContainers, undefined);
    } else {
      setReceipts([]);
      setHasLoadedReceiptsOnce(false);
    }
  };

  // Tab 3: Container Directory Selection Handlers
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
    setContainerViewMode('sheet');
  };

  // Tab 1: Multi-Select Status Filter Handler
  const handleToggleStatus = (st: string) => {
    if (st === 'ALL') {
      setSelectedStatuses(['ALL']);
      return;
    }
    const cleaned = selectedStatuses.filter((s) => s !== 'ALL');
    let next: string[];
    if (cleaned.includes(st)) {
      next = cleaned.filter((s) => s !== st);
    } else {
      next = [...cleaned, st];
    }
    if (next.length === 0) next = ['ALL'];
    setSelectedStatuses(next);
  };

  // Tab 1: Fleet Multi-Select Container Handlers
  const handleToggleFleetContainer = (cName: string) => {
    setSelectedFleetContainers((prev) =>
      prev.includes(cName) ? prev.filter((c) => c !== cName) : [...prev, cName]
    );
  };

  const handleSelectAllFleet = () => {
    if (
      selectedFleetContainers.length === filteredFleetContainers.length &&
      filteredFleetContainers.length > 0
    ) {
      setSelectedFleetContainers([]);
    } else {
      setSelectedFleetContainers(filteredFleetContainers.map((c) => c.container));
    }
  };

  const handleOpenSelectedInTab3 = () => {
    if (selectedFleetContainers.length === 0) return;
    setSelectedContainers(selectedFleetContainers);
    setActiveTab('container_wise');
    setContainerViewMode('sheet');
    executeLoadReceipts('container', undefined, selectedFleetContainers, undefined);
  };

  const handleOpenSelectedModal = () => {
    if (selectedFleetContainers.length === 0) return;
    handleOpenDrilldown(selectedFleetContainers.join(','));
  };

  const handleExportSelectedFleetExcel = () => {
    const toExport = fleetContainers.filter((c) => selectedFleetContainers.includes(c.container));
    if (toExport.length === 0) return;
    const exportRows = toExport.map((c, i) => ({
      '#': i + 1,
      'Container No.': c.container,
      'Carrier No.': c.containerNumber || '—',
      Status: c.status,
      'Port Name': c.portName,
      'Last Status / Remark': c.latestRemark?.remarks || '—',
      'Remark Date': c.latestRemark?.date || '—',
      'Remark By': c.latestRemark?.createdBy || '—',
      ETA: c.eta,
      'Port Date': c.portDate,
      Destination: c.destination,
      'Total CTN': c.totalCartons,
      'Total CBM': c.totalVolume,
      'Total Weight (KG)': c.totalWeight,
      'Shipping Line': c.shippingLine,
      'Loading Date': c.loadingDate,
      'Total Taking Time (Days)': c.totalTakingDays !== null && c.totalTakingDays !== undefined ? `${c.totalTakingDays} Days` : '—',
    }));
    const ws = XLSX.utils.json_to_sheet(exportRows);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'Selected_Containers');
    XLSX.writeFile(
      wb,
      `Operations_Selected_Containers_${new Date().toISOString().slice(0, 10)}.xlsx`
    );
    showToast(`Exported ${toExport.length} containers to Excel!`);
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
      executeLoadReceipts('marka', undefined, undefined, nextQuery);
    } else {
      setReceipts([]);
      setHasLoadedReceiptsOnce(false);
    }
  };

  // ----------------------------------------------------
  // 5. PUBLIC LINK LOOKUP (ASKING PUBLIC LINK QUERY)
  // ----------------------------------------------------
  const handleLookupReceipt = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    const query = receiptLookupQuery.trim();
    if (!query) return;

    setLookupLoading(true);
    setLookupError(null);
    setLookupResult(null);

    try {
      // 1. Check tracking link lookup endpoint
      const res = await fetch(`/api/admin/tracking-links/lookup?receipt=${encodeURIComponent(query)}`);
      const data = await res.json();

      // 2. Fetch queries specifically for this receipt
      const queryRes = await fetch('/api/admin/tracking-queries');
      const queryData = await queryRes.json();
      let receiptQueries: any[] = [];
      if (queryData.success && Array.isArray(queryData.queries)) {
        receiptQueries = queryData.queries.filter(
          (q: any) => String(q.receiptNo || '').toLowerCase().trim() === query.toLowerCase()
        );
      }

      if (data.success && data.found) {
        setLookupResult({
          ...data,
          customerQueries: receiptQueries,
        });
      } else {
        // Fallback: Check if there are customer queries recorded even if not linked
        setLookupResult({
          found: false,
          receiptNo: query,
          customerQueries: receiptQueries,
          message: data.message || `No active public tracking link found for receipt "${query}".`,
        });
      }
    } catch (err: any) {
      console.error('Error looking up receipt tracking link:', err);
      setLookupError(err?.message || 'Server error looking up receipt.');
    } finally {
      setLookupLoading(false);
    }
  };

  // ----------------------------------------------------
  // 6. DRILLDOWN CONTAINER CARGO SHEET (SINGLE OR MULTI)
  // ----------------------------------------------------
  const handleOpenDrilldown = async (cName: string) => {
    setDrilldownContainer(cName);
    setDrilldownLoading(true);
    setDrilldownData(null);
    try {
      const res = await fetch(`/api/operations/containers?containers=${encodeURIComponent(cName)}`);
      const data = await res.json();
      if (data.success) {
        setDrilldownData(data);
      }
    } catch (e) {
      console.error('Drilldown container fetch error:', e);
    } finally {
      setDrilldownLoading(false);
    }
  };

  const handleExportDrilldownExcel = () => {
    if (!drilldownData || !drilldownData.items || drilldownData.items.length === 0) return;
    const ws = XLSX.utils.json_to_sheet(drilldownData.items);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'Shipments');
    XLSX.writeFile(
      wb,
      `Operations_Cargo_${(drilldownContainer || 'Container').replace(/[^a-zA-Z0-9_-]/g, '_')}_${new Date().toISOString().slice(0, 10)}.xlsx`
    );
    showToast('Drilldown cargo exported to Excel!');
  };

  // ----------------------------------------------------
  // 7. EXPORT TO EXCEL
  // ----------------------------------------------------
  const handleExportContainersExcel = () => {
    if (filteredFleetContainers.length === 0) return;
    const exportRows = filteredFleetContainers.map((c, i) => {
      const ru = c.itemRiskAndUtil || {};
      return {
        '#': i + 1,
        'Container No.': c.container,
        'Actual Carrier No.': c.containerNumber || '—',
        'Container Status': c.status,
        'Port Name': c.portName,
        'Last Status / Remark': c.latestRemark?.remarks || '—',
        'Remark Date': c.latestRemark?.date || '—',
        'Remark By': c.latestRemark?.createdBy || '—',
        ETA: c.eta,
        'Port Date': c.portDate,
        Destination: c.destination,
        'Total CTN': c.totalCartons,
        'Total CBM': c.totalVolume,
        'Total Weight (KG)': c.totalWeight,
        'Safe Items % (Count)': `${ru.safePct ?? 0}% (${ru.safeCount ?? 0}/${ru.totalItems ?? 0})`,
        'Non-Safe / Unsafe Total % (Count)': `${ru.unsafePct ?? 0}% (${ru.unsafeCount ?? 0}/${ru.totalItems ?? 0})`,
        'Moderate Risk % (Count)': `${ru.moderatePct ?? 0}% (${ru.moderateCount ?? 0})`,
        'Risky Items % (Count)': `${ru.riskyPct ?? 0}% (${ru.riskyCount ?? 0})`,
        'Very Risky Items % (Count)': `${ru.veryRiskyPct ?? 0}% (${ru.veryRiskyCount ?? 0})`,
        'BIS Required Items (Count / %)': `${ru.bisRequiredCount ?? 0} (${ru.bisRequiredPct ?? 0}%)`,
        'CBM Utilized % / Less %': `${ru.cbmUsedPct ?? 0}% used / ${ru.cbmUnderutilizedPct ?? 0}% less`,
        'Weight Utilized % / Less %': `${ru.weightUsedPct ?? 0}% used / ${ru.weightUnderutilizedPct ?? 0}% less`,
        'Overall Efficiency (Utilization %)': `${ru.overallUtilizationPct ?? 0}% (${ru.overallUnderutilizedPct ?? 0}% less)`,
        'Shipping Line': c.shippingLine,
        'Loading Date': c.loadingDate,
        'Total Taking Time (Days)': c.totalTakingDays !== null && c.totalTakingDays !== undefined ? `${c.totalTakingDays} Days` : '—',
      };
    });

    const ws = XLSX.utils.json_to_sheet(exportRows);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'Container_Fleet');
    XLSX.writeFile(wb, `Operations_Containers_${new Date().toISOString().slice(0, 10)}.xlsx`);
    showToast('Containers exported to Excel!');
  };

  const handleExportSheetExcel = () => {
    if (filteredReceipts.length === 0) return;
    const exportRows = filteredReceipts.map((r, i) => ({
      '#': i + 1,
      'Receipt No.': r.receipt,
      'Receipt Date': r.date || '—',
      Warehouse: r.warehouse,
      'Container No.': r.container || '—',
      'Loading Date': r.loadingDate || '—',
      ETA: r.eta || '—',
      'Marks (Marka)': r.mainMarka || r.subMarka || '—',
      'Item Name': r.commodity || '—',
      CBM: r.volume || '0',
      'Weight (KG)': r.weight || '0',
      CTN: r.quantity || 0,
      Rate: r.rate || '—',
      'Sales Person': r.salesPerson || '—',
      Status: r.salesStatus || r.status || '—',
      'Clearance Risk %': r.clearanceRiskPct !== undefined ? `${r.clearanceRiskPct}%` : '—',
      'BIS Status': r.bisRequired ? 'BIS Required' : 'No BIS',
      'HSN Code': r.aiClearanceDetails?.hsnCode || '—',
      'CN Export Tax': r.aiClearanceDetails?.chinaExportTaxFlag ? 'Yes' : 'No',
      Remarks: r.salesRemarks || r.remarks || '—',
    }));

    const ws = XLSX.utils.json_to_sheet(exportRows);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'Cargo_Sheet');
    XLSX.writeFile(wb, `Operations_Cargo_${activeTab}_${new Date().toISOString().slice(0, 10)}.xlsx`);
    showToast('Cargo sheet exported to Excel!');
  };

  // ----------------------------------------------------
  // LOGOUT
  // ----------------------------------------------------
  const handleLogout = async () => {
    try {
      await fetch('/api/auth/logout', { method: 'POST' });
      clearMobileSession();
      router.push('/admin/login?logged_out=true');
    } catch {
      router.push('/admin/login');
    }
  };

  // ----------------------------------------------------
  // HELPER: Compact Port & Destination (Sea Port + Unloading ICD)
  // ----------------------------------------------------
  const getCompactPortDisplay = (portName?: string, destination?: string, shippedTo?: string, boeDetails?: any) => {
    const stripMultiPortPlaceholder = (v?: string) =>
      String(v || '')
        .replace(/Gateway\s+Sea\s+Port\s*\(?\s*Nhava\s*Sheva\s*\/\s*Mundra\s*\)?/gi, '')
        .replace(/Nhava\s*Sheva\s*\/\s*Mundra(?:\s*,\s*India)?/gi, '')
        .trim();

    const raw = stripMultiPortPlaceholder(shippedTo) || stripMultiPortPlaceholder(destination) || stripMultiPortPlaceholder(portName);
    const parts = raw.split(/➔|->/).map((s) => s.trim()).filter(Boolean);
    const seaCodeHint = String(boeDetails?.seaPortCode || boeDetails?.portCode || '').toUpperCase();
    const dryLabelHint = String(boeDetails?.dryPortLabel || '').trim();
    const seaLabelHint = String(boeDetails?.seaPortLabel || '').trim();

    let seaPort = '';
    let finalDest = '';

    if (parts.length >= 2) {
      seaPort = parts[0];
      finalDest = parts[parts.length - 1];
    } else if (raw) {
      if (/kathuwas|khatuwas|garhi|neemrana|tughlakabad|dadri|patparganj|moradabad|loni|faridabad|palwal|sonipat|sanand|ludhiana/i.test(raw)) {
        finalDest = raw;
        seaPort = seaLabelHint || '';
      } else {
        seaPort = raw;
        finalDest = dryLabelHint || 'ICD Kathuwas';
      }
    } else {
      seaPort = seaLabelHint || '';
      finalDest = dryLabelHint || 'ICD Kathuwas';
    }

    // Clean Sea Port (prioritize verified seaLabelHint / seaCodeHint when raw string had no explicit single port)
    const combinedSea = `${seaPort} ${seaLabelHint} ${seaCodeHint}`;
    if (/nhava|jnpt|\bINNSA1?\b|\bBMCT\b|\bNSICT\b|\bGTI\b/i.test(combinedSea) && !/\bmundra\b/i.test(seaPort)) {
      seaPort = 'Nhava Sheva';
    } else if (/pipavav|\bINPAV1?\b/i.test(combinedSea) && !/\bmundra\b/i.test(seaPort)) {
      seaPort = 'Pipavav';
    } else if (/hazira|\bINHZA1?\b/i.test(combinedSea) && !/\bmundra\b/i.test(seaPort)) {
      seaPort = 'Hazira';
    } else if (/chennai|\bINMAA1?\b/i.test(combinedSea) && !/\bmundra\b/i.test(seaPort)) {
      seaPort = 'Chennai';
    } else if (/kolkata|haldia|\bINCCU1?\b/i.test(combinedSea) && !/\bmundra\b/i.test(seaPort)) {
      seaPort = 'Kolkata';
    } else if (/mundra|\bINMUN1?\b/i.test(combinedSea)) {
      seaPort = 'Mundra';
    } else {
      seaPort =
        seaPort
          .replace(/, India/gi, '')
          .replace(/\(Gujarat\)/gi, '')
          .replace(/\(JNPT,?\s*Mumbai\)/gi, '')
          .replace(/Gateway Sea Port/gi, '')
          .replace(/\s*Port\s*$/i, '')
          .trim() || 'Mundra';
    }

    // Clean Final Destination (Dry Port / ICD)
    finalDest = finalDest
      .replace(/^Dry\s*Port\s*\((.*)\)$/i, '$1')
      .replace(/Gateway Sea Port/gi, '')
      .replace(/\(PFT CONCOR,?\s*RJ\)/gi, '')
      .replace(/\(CONCOR PFT,?\s*RJ\)/gi, '')
      .replace(/\(Neemrana(?:\s*\/\s*RJ)?\)/gi, '')
      .replace(/\/\s*Neemrana/gi, '')
      .replace(/, RJ/gi, '')
      .replace(/\s+/g, ' ')
      .trim();

    if (/kathuwas|khatuwas|neemrana/i.test(finalDest)) {
      finalDest = 'ICD Kathuwas';
    } else if (/tughlakabad|\bTKD\b/i.test(finalDest)) {
      finalDest = 'ICD Tughlakabad';
    } else if (/dadri/i.test(finalDest)) {
      finalDest = 'ICD Dadri';
    } else if (/patparganj|\bPPG\b/i.test(finalDest)) {
      finalDest = 'ICD Patparganj';
    } else if (/garhi|harsaru/i.test(finalDest)) {
      finalDest = 'ICD Garhi Harsaru';
    } else if (/loni|ghaziabad/i.test(finalDest)) {
      finalDest = 'ICD Loni';
    } else if (/actl|faridabad|palwal/i.test(finalDest)) {
      finalDest = 'ICD Faridabad';
    } else if (/pending|delhi\s*\/\s*ncr/i.test(finalDest) || !finalDest || finalDest === seaPort) {
      finalDest = 'ICD Kathuwas';
    }

    return {
      seaPort,
      finalDest,
      fullRoute: `${seaPort} ➔ ${finalDest}`,
    };
  };

  // ----------------------------------------------------
  // HELPER: Universal 6-Stage Container Timeline (For ALL Containers)
  // 1. Loading Date -> 2. China Clearance -> 3. Sea Port Arrival -> 4. Rail Out Date -> 5. Dry Port Reach Date -> 6. Clearance & Duty Date
  // ----------------------------------------------------
  const getRouteFiveStages = (c: any, portInfo: { seaPort: string; finalDest: string }) => {
    const todayYmd = new Date(Date.now() + 5.5 * 3600 * 1000).toISOString().slice(0, 10);
    const boe = (c as any).boeDetails || {};
    const isDeliv = Boolean(c.isDelivered || (c.status || '').toLowerCase() === 'delivered' || boe.gateOutDate);
    const toCleanYmd = (raw?: string) => {
      const s = String(raw || '').trim();
      if (!s || /^(—|-|pending|n\/a)$/i.test(s)) return '';
      if (/^\d{4}-\d{2}-\d{2}/.test(s)) return s.slice(0, 10);
      return '';
    };
    const addDaysIso = (ymd: string, days: number) => {
      const d = new Date(`${ymd}T00:00:00Z`);
      if (isNaN(d.getTime())) return '';
      return new Date(d.getTime() + days * 86400000).toISOString().slice(0, 10);
    };

    const loadYmd = toCleanYmd(boe.loadingDate || c.loadingDate);
    const chinaClearYmd = toCleanYmd(boe.chinaClearanceDate || (c as any).chinaClearanceDate) || loadYmd;
    const rawPortYmd = toCleanYmd((c as any).rawPortDate || boe.portDate || c.rawEta);
    const rawRailOutYmd = toCleanYmd(boe.railOutDate);
    const estRailOutFromBoe = toCleanYmd(boe.estimatedRailOutDate);
    const rawDestYmd = toCleanYmd(boe.destinationDate || c.rawDestinationDate || c.destinationDate);
    const dutyPaidYmd = toCleanYmd(boe.dutyPaidDate);
    const clearedOocYmd = toCleanYmd(boe.oocDate) || toCleanYmd(c.deliveryDate) || toCleanYmd(boe.gateOutDate);

    const shipUnloadDays = Math.max(1, Math.min(4, Number(boe.shipUnloadToRailDays) || 3));
    const railTransitDays = Math.max(2, Number(boe.railTransitDays) || 5);

    const confirmedRailOutYmd =
      rawRailOutYmd && (!rawPortYmd || rawRailOutYmd >= rawPortYmd) ? rawRailOutYmd : '';
    const effectiveRailOutYmd =
      confirmedRailOutYmd ||
      (estRailOutFromBoe && (!rawPortYmd || estRailOutFromBoe >= rawPortYmd)
        ? estRailOutFromBoe
        : rawPortYmd
        ? addDaysIso(rawPortYmd, shipUnloadDays)
        : '');

    const fallbackDryYmd = effectiveRailOutYmd
      ? addDaysIso(effectiveRailOutYmd, railTransitDays)
      : rawPortYmd
      ? addDaysIso(rawPortYmd, shipUnloadDays + railTransitDays)
      : '';

    const validDestYmd =
      rawDestYmd && (!rawPortYmd || rawDestYmd >= (effectiveRailOutYmd || rawPortYmd))
        ? rawDestYmd
        : rawDestYmd && (!rawPortYmd || rawDestYmd >= rawPortYmd)
        ? rawDestYmd
        : fallbackDryYmd;

    const hasIso = Boolean(c.containerNumber && c.containerNumber !== '—');
    // 1. Loading Date: ticked once container is loaded/dispatched at warehouse or origin (<= todayYmd)
    const stage1LoadingDone = Boolean((loadYmd && loadYmd <= todayYmd) || (hasIso && !loadYmd) || isDeliv);
    // 2. China Clearance: ticked ONLY once China port clearance / vessel departure is actual & <= todayYmd
    const stage2ChinaDone = Boolean(
      isDeliv ||
        (boe.chinaClearanceActual !== undefined
          ? boe.chinaClearanceActual && chinaClearYmd && chinaClearYmd <= todayYmd
          : chinaClearYmd && chinaClearYmd <= todayYmd)
    );
    // 3. Sea Port Arrival: ticked ONLY once Sea Port arrival <= todayYmd
    const stage3SeaDone = Boolean(isDeliv || (rawPortYmd && rawPortYmd <= todayYmd));
    // 5. Dry Port Reach Date: ticked once container reached Dry Port / ICD <= todayYmd (and after Sea Port arrived)
    const stage5DryDone = Boolean(
      isDeliv ||
        (clearedOocYmd && clearedOocYmd <= todayYmd) ||
        (stage3SeaDone && validDestYmd && validDestYmd <= todayYmd)
    );
    // 4. Rail Out Date: ticked once confirmed Rail-Out <= todayYmd or Dry Port reached
    const stage4RailDone = Boolean(
      isDeliv ||
        stage5DryDone ||
        (stage3SeaDone && confirmedRailOutYmd && confirmedRailOutYmd <= todayYmd) ||
        (stage3SeaDone && effectiveRailOutYmd && effectiveRailOutYmd <= todayYmd)
    );
    // 6. Clearance Time & Duty Date
    const dutyPaidDone = Boolean(
      (boe.dutyPaidStatus && /paid|cleared/i.test(boe.dutyPaidStatus)) ||
        (dutyPaidYmd && dutyPaidYmd <= todayYmd) ||
        (clearedOocYmd && clearedOocYmd <= todayYmd) ||
        isDeliv
    );
    const stage6ClearedDone = Boolean(
      (clearedOocYmd && clearedOocYmd <= todayYmd) ||
        isDeliv ||
        (boe.boeStatus && /\booc\b|cleared/i.test(boe.boeStatus) && !/awaiting|pending/i.test(boe.boeStatus))
    );

    const seaShort = portInfo.seaPort.replace(/\s*Port\s*/i, '').trim() || 'Sea Port';
    const dryShort = portInfo.finalDest.trim() || 'Dry Port';

    const seaCode =
      boe.seaPortCode ||
      (typeof boe.portCode === 'string' && /1$/.test(boe.portCode) ? boe.portCode : '');
    const dryCode =
      boe.dryPortCode ||
      (typeof boe.portCode === 'string' && /6$/.test(boe.portCode) ? boe.portCode : '');

    const fmtDmy = (raw?: string) => {
      const s = String(raw || '').trim();
      if (!s) return '';
      const iso = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
      if (iso) return `${iso[3]}/${iso[2]}/${iso[1]}`;
      return s;
    };

    const stage1LoadingText = loadYmd
      ? stage1LoadingDone
        ? fmtDmy(loadYmd)
        : `Est. ${fmtDmy(loadYmd)}`
      : stage1LoadingDone
      ? 'Loaded'
      : 'Pending';

    const stage2ChinaText = chinaClearYmd
      ? stage2ChinaDone
        ? fmtDmy(chinaClearYmd)
        : `Est. ${fmtDmy(chinaClearYmd)}`
      : stage2ChinaDone
      ? 'Cleared'
      : 'Pending';

    const stage3SeaDateText = rawPortYmd
      ? stage3SeaDone
        ? fmtDmy(rawPortYmd)
        : `Est. ${fmtDmy(rawPortYmd)}`
      : c.portDate && c.portDate !== '—'
      ? fmtDmy(c.portDate)
      : 'Pending';

    const stage4RailDateText = confirmedRailOutYmd
      ? fmtDmy(confirmedRailOutYmd)
      : effectiveRailOutYmd
      ? stage4RailDone
        ? fmtDmy(effectiveRailOutYmd)
        : `Est. ${fmtDmy(effectiveRailOutYmd)}`
      : 'Pending';

    const stage5DryDateText = validDestYmd
      ? stage5DryDone
        ? fmtDmy(validDestYmd)
        : `Est. ${fmtDmy(validDestYmd)}`
      : 'Pending';

    const finalEtaYmd = toCleanYmd(boe.mlPostRailEta) || toCleanYmd(c.eta);
    const etaPart = clearedOocYmd
      ? fmtDmy(clearedOocYmd)
      : finalEtaYmd
      ? `ETA ${fmtDmy(finalEtaYmd)}`
      : c.eta && c.eta !== 'Pending'
      ? `ETA ${fmtDmy(c.eta)}`
      : 'Pending';
    const dutyPart = dutyPaidYmd
      ? `Duty ${fmtDmy(dutyPaidYmd)}`
      : dutyPaidDone
      ? 'Duty✓'
      : boe.boeNumber
      ? `BOE#${boe.boeNumber}`
      : 'Duty Pend';
    const stage6Text = stage6ClearedDone
      ? dutyPaidYmd && dutyPaidYmd !== clearedOocYmd
        ? `${dutyPart} · ${etaPart}`
        : `${etaPart} (Duty✓)`
      : `${dutyPart} · ${etaPart}`;

    return [
      {
        key: 'loading',
        label: '1. Loading Date',
        done: stage1LoadingDone,
        dateText: stage1LoadingText,
      },
      {
        key: 'china_clearance',
        label: '2. China Clearance',
        done: stage2ChinaDone,
        dateText: stage2ChinaText,
      },
      {
        key: 'sea_port',
        label: `3. ${seaShort}${seaCode ? ` (${seaCode})` : ''}`,
        done: stage3SeaDone,
        dateText: stage3SeaDateText,
      },
      {
        key: 'rail_out',
        label: '4. Rail Out Date',
        done: stage4RailDone,
        dateText: stage4RailDateText,
      },
      {
        key: 'dry_port',
        label: `5. ${dryShort}${dryCode && !dryShort.includes(dryCode) ? ` (${dryCode})` : ''}`,
        done: stage5DryDone,
        dateText: stage5DryDateText,
      },
      {
        key: 'cleared',
        label: isDeliv ? '6. Cleared & Duty' : '6. Clearance & Duty',
        done: stage6ClearedDone,
        dateText: stage6Text,
      },
    ];
  };

  // ----------------------------------------------------
  // HELPER: Container Actual (Green) vs Predicted (Yellow) Milestones
  // ----------------------------------------------------
  const getContainerMilestones = (c: any) => {
    const actual = c?.latestActualRemark || c?.latestRemark;
    const predicted = c?.nextPredictedRemark;
    const isDelivered = c?.isDelivered || c?.status === 'Delivered';

    const simplifyText = (text: string) => {
      const t = String(text || '').trim();
      if (!t) return 'In Transit';
      // Strip bracketed carrier tag like [CONCOR Rail Rake], [FLORENS], [CMA CGM], [🚆 Indian Railway LDB Track]
      const clean = t.replace(/^\[[^\]]+\]\s*/, '').trim();

      if (clean.includes('railed out') || clean.includes('Rail Out') || clean.includes('en route to') || clean.includes('RAILED OUT')) {
        const port = clean.includes('Mundra') ? 'Mundra' : clean.includes('Nhava') ? 'Nhava Sheva' : '';
        const isNeemranaOrKathuwas = /kathuwas|khatuwas|neemrana|greenfield/i.test(clean);
        const dest = isNeemranaOrKathuwas ? 'ICD Kathuwas (Neemrana)' : 'Final ICD Hub';
        if (port) return `🚆 Railed Out: ${port} ➔ ${dest}`;
        return `🚆 Railed Out: Moving to ${dest}`;
      }
      if (clean.includes('discharged at') || clean.includes('Vessel arrival') || clean.includes('arrived at')) {
        const port = clean.includes('Mundra') ? 'Mundra Port' : clean.includes('Nhava') ? 'Nhava Sheva' : 'Sea Port';
        return `⚓ Vessel Discharged (${port})`;
      }
      if (clean.includes('Maal loaded') || clean.includes('departed origin') || clean.includes('Departed')) {
        return `🚢 Departed Origin (In Transit)`;
      }
      if (clean.includes('Transshipment') || clean.includes('restacking')) {
        return '🔄 Transshipment at Sea Hub';
      }
      if (clean.includes('Customs') || clean.includes('OOC')) {
        return '📑 Customs Cleared (OOC)';
      }
      if (clean.includes('Delivered') || clean.includes('Gate Out')) {
        return '✅ Delivered to Warehouse';
      }
      return clean.length > 50 ? `${clean.slice(0, 48)}...` : clean;
    };

    const actualSummary = actual?.remarks ? simplifyText(actual.remarks) : (c?.status || 'In Transit');
    const actualDate = actual?.date || '';

    let predictedSummary = '';
    let predictedDate = '';
    let isFinalDestinationEta = false;

    if (isDelivered) {
      predictedSummary = '';
      predictedDate = '';
    } else if (predicted?.remarks) {
      predictedSummary = simplifyText(predicted.remarks);
      predictedDate = predicted?.date || '';
    } else if (c?.eta && c?.eta !== actualDate) {
      isFinalDestinationEta = true;
      predictedSummary = `Final Clearance & Delivery ETA: ${c.eta}.`;
      predictedDate = c.eta;
    } else if (c?.destinationDate && c?.destinationDate !== 'Pending' && c?.destinationDate !== '—' && c?.destinationDate !== actualDate) {
      isFinalDestinationEta = true;
      predictedSummary = `Reaching Final ICD by ${c.destinationDate}.`;
      predictedDate = c.destinationDate;
    }

    return {
      actualSummary,
      actualDate,
      hasActual: Boolean(actualSummary),
      predictedSummary,
      predictedDate,
      hasPredicted: Boolean(predictedSummary),
      isFinalDestinationEta,
    };
  };

  const getSimplifiedRemark = (latestRemark?: any) => {
    if (!latestRemark || !latestRemark.remarks) {
      return { summary: 'En Route / In Transit', isAutomated: false, full: '' };
    }
    const text = String(latestRemark.remarks || '').trim();
    if (text.includes('railed out') || text.includes('Rail Out') || text.includes('en route to')) {
      const match = text.match(/en route to ([^.]+)/i);
      const hub = match ? match[1].replace(/Trackable.*/i, '').trim() : 'ICD Hub';
      return { summary: `🚆 Rail Out (${hub})`, isAutomated: true, full: text };
    }
    if (text.includes('discharged at') || text.includes('Vessel arrival')) {
      const match = text.match(/gateway sea port:\s*([^.]+)/i);
      const port = match ? match[1].trim() : 'Sea Port';
      return { summary: `⚓ At Port (${port})`, isAutomated: true, full: text };
    }
    if (text.includes('Maal loaded') || text.includes('departed origin')) {
      return { summary: '🚢 Departed China Port', isAutomated: true, full: text };
    }
    if (text.includes('Customs') || text.includes('OOC')) {
      return { summary: '📑 Customs Clearance', isAutomated: true, full: text };
    }
    if (text.includes('Delivered') || text.includes('Gate Out')) {
      return { summary: '✅ Delivered / Gate Out', isAutomated: true, full: text };
    }
    const shortText = text.length > 50 ? `${text.slice(0, 48)}...` : text;
    return { summary: shortText, isAutomated: false, full: text };
  };

  // ----------------------------------------------------
  // FILTERED DATA COMPUTATION & UPCOMING ETA SORTING
  // ----------------------------------------------------
  // Filtered fleet containers sorted with upcoming arrivals on TOP
  const filteredFleetContainers = useMemo(() => {
    const list = fleetContainers.filter((c) => {
      // Status Multi-Select Filter (Default: In Transit)
      if (!selectedStatuses.includes('ALL')) {
        const cStatus = (c.status || '').toLowerCase();
        const matchesAny = selectedStatuses.some((st) => {
          if (st === 'Pending') return cStatus === 'pending' || cStatus.includes('pending') || cStatus.includes('planning');
          if (st === 'In Transit') return cStatus.includes('transit');
          if (st === 'Arrived') return cStatus === 'arrived' || cStatus.includes('arrived');
          if (st === 'Processing for Clearance') return cStatus.includes('processing for clearance') || cStatus.includes('clearance') || cStatus.includes('custom');
          if (st === 'Delivered') return c.isDelivered || cStatus.includes('deliver');
          return cStatus.includes(st.toLowerCase());
        });
        if (!matchesAny) return false;
      }

      // Port Filter
      if (portFilter !== 'ALL') {
        const p = (c.portName || c.destination || '').toLowerCase();
        if (!p.includes(portFilter.toLowerCase())) return false;
      }

      // Search Filter (supports Coding Container No, Internal Alias, & Actual Carrier No)
      if (containerSearch.trim()) {
        const q = containerSearch.toLowerCase().trim();
        const sk = decodeSundayKiteContainer(containerSearch.trim());
        const codingCode = encodeSundayKiteContainer(c.container || '').toLowerCase();
        const inCoding = codingCode.includes(q) || Boolean(sk.valid && sk.matchRegex?.test(c.container || ''));
        const inContainer = (c.container || '').toLowerCase().includes(q);
        const inActual = (c.containerNumber || '').toLowerCase().includes(q);
        const inBoe = (c.boeDetails?.boeNumber || '').toLowerCase().includes(q);
        const inBl = (c.blNumber || '').toLowerCase().includes(q);
        const inStatus = (c.status || '').toLowerCase().includes(q);
        const inPort = (c.portName || '').toLowerCase().includes(q);
        const inDest = (c.destination || '').toLowerCase().includes(q);
        const inEta = (c.eta || '').toLowerCase().includes(q);
        const inPortDate = (c.portDate || '').toLowerCase().includes(q);
        const inRemark = (c.latestRemark?.remarks || '').toLowerCase().includes(q);
        if (!inCoding && !inContainer && !inActual && !inBoe && !inBl && !inStatus && !inPort && !inDest && !inEta && !inPortDate && !inRemark) {
          return false;
        }
      }

      return true;
    });

    // ETA SORTING: Upcoming container arriving soonest (least days remaining) on TOP!
    // Example: 5 days left (304) is ABOVE 7 days left (285)
    return list.sort((a, b) => {
      // Delivered containers always to the very bottom
      const aDelivered = Boolean(a.isDelivered || (a.status || '').toLowerCase() === 'delivered');
      const bDelivered = Boolean(b.isDelivered || (b.status || '').toLowerCase() === 'delivered');
      if (aDelivered && !bDelivered) return 1;
      if (!aDelivered && bDelivered) return -1;

      const aDays = typeof a.daysRemaining === 'number' ? a.daysRemaining : null;
      const bDays = typeof b.daysRemaining === 'number' ? b.daysRemaining : null;

      if (aDays !== null && bDays !== null) {
        // Both have daysRemaining
        if (aDays >= 0 && bDays >= 0) {
          if (aDays !== bDays) return aDays - bDays; // 1d, 2d, 5d (304), 7d (285)
        } else if (aDays >= 0 && bDays < 0) {
          return -1; // upcoming (e.g. 5d left) comes before overdue/arrived
        } else if (aDays < 0 && bDays >= 0) {
          return 1;
        } else {
          // both overdue (negative), closest to 0 first
          if (aDays !== bDays) return bDays - aDays;
        }
      } else if (aDays !== null && bDays === null) {
        return -1;
      } else if (aDays === null && bDays !== null) {
        return 1;
      }

      // Fallback: compare raw ETA date timestamps
      const parseDateSafe = (dStr?: string) => {
        if (!dStr || dStr === 'Pending' || dStr === '—' || dStr === 'N/A') return 0;
        const d = new Date(dStr);
        return isNaN(d.getTime()) ? 0 : d.getTime();
      };
      const dateA = parseDateSafe(a.eta || a.destinationDate || a.rawEta);
      const dateB = parseDateSafe(b.eta || b.destinationDate || b.rawEta);
      if (dateA && dateB) return dateA - dateB;
      if (dateA && !dateB) return -1;
      if (!dateA && dateB) return 1;

      return (a.container || '').localeCompare(b.container || '', undefined, { numeric: true });
    });
  }, [fleetContainers, selectedStatuses, portFilter, containerSearch]);

  // Distinct Ports for filter dropdown
  const distinctPorts = useMemo(() => {
    const set = new Set<string>();
    fleetContainers.forEach((c) => {
      if (c.portName && c.portName !== '—') set.add(c.portName);
    });
    return Array.from(set).sort();
  }, [fleetContainers]);

  // Filtered Container Options for Tab 3 Directory
  const filteredContainersOptions = useMemo(() => {
    if (!containerDirectorySearch.trim()) return containersOptions;
    const q = containerDirectorySearch.toLowerCase().trim();
    const sk = decodeSundayKiteContainer(containerDirectorySearch.trim());
    return containersOptions.filter((c) => {
      const coding = encodeSundayKiteContainer(c.container || '').toLowerCase();
      return (
        coding.includes(q) ||
        Boolean(sk.valid && sk.matchRegex?.test(c.container || '')) ||
        (c.container || '').toLowerCase().includes(q) ||
        (c.containerNumber || '').toLowerCase().includes(q) ||
        (c.warehouse || '').toLowerCase().includes(q) ||
        (c.portName || '').toLowerCase().includes(q) ||
        (c.eta || '').toLowerCase().includes(q) ||
        (c.loadingDate || '').toLowerCase().includes(q) ||
        (c.planStatus || '').toLowerCase().includes(q)
      );
    });
  }, [containersOptions, containerDirectorySearch]);

  // Filtered Sheet Receipts
  const filteredReceipts = useMemo(() => {
    if (!sheetSearchQuery.trim()) return receipts;
    const q = sheetSearchQuery.toLowerCase().trim();
    const sk = decodeSundayKiteContainer(sheetSearchQuery.trim());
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
        (r.salesPerson || '').toLowerCase().includes(q) ||
        (r.rate || '').toLowerCase().includes(q) ||
        (r.salesStatus || '').toLowerCase().includes(q)
      );
    });
  }, [receipts, sheetSearchQuery]);

  // Summary Metrics for Sheet
  const sheetSummary = useMemo(() => {
    let totalCtn = 0;
    let totalCbm = 0;
    let totalWeight = 0;

    receipts.forEach((r) => {
      totalCtn += Number(r.quantity) || 0;
      const cbmVal = parseMetricNumber(r.volume);
      const wtVal = parseMetricNumber(r.weight);
      totalCbm += cbmVal;
      totalWeight += wtVal;
    });

    const avgKgsPerCbm = totalCbm > 0 && totalWeight > 0 ? (totalWeight / totalCbm).toFixed(1) : '0';

    return {
      totalReceipts: receipts.length,
      totalCtn,
      totalCbm: totalCbm.toFixed(3),
      totalWeight: totalWeight.toFixed(1),
      avgKgsPerCbm,
    };
  }, [receipts]);

  // ----------------------------------------------------
  // AUTH CHECK LOADING & DENIED STATES
  // ----------------------------------------------------
  if (authChecking) {
    return (
      <div className="min-h-screen bg-slate-950 flex items-center justify-center text-white">
        <div className="flex flex-col items-center space-y-3">
          <RefreshCw className="w-8 h-8 text-orange-500 animate-spin" />
          <p className="text-sm font-semibold tracking-wide text-slate-300">
            Verifying Operations Head Access...
          </p>
        </div>
      </div>
    );
  }

  if (accessDenied) {
    return (
      <div className="min-h-screen bg-slate-950 flex items-center justify-center p-4">
        <div className="bg-slate-900 border border-red-800/80 rounded-3xl p-8 max-w-md w-full text-center space-y-4 shadow-2xl">
          <div className="w-16 h-16 mx-auto bg-red-950/60 border border-red-700 text-red-400 rounded-2xl flex items-center justify-center">
            <AlertTriangle className="w-8 h-8 text-red-400" />
          </div>
          <h2 className="text-lg font-bold text-white">Access Restricted</h2>
          <p className="text-xs text-red-300 leading-relaxed">
            The Operations Head Portal is restricted to authorized <strong>Operations Head</strong> or <strong>Developer Admin</strong> accounts.
          </p>
          <div className="pt-2 flex flex-col sm:flex-row gap-2 justify-center">
            <button
              onClick={handleLogout}
              className="px-4 py-2.5 bg-rose-600 hover:bg-rose-500 text-white rounded-xl text-xs font-bold transition flex items-center justify-center space-x-1.5 shadow-md"
            >
              <LogOut className="w-4 h-4" />
              <span>Logout & Switch Account</span>
            </button>
            <Link
              href="/admin/login"
              className="px-4 py-2.5 bg-slate-800 hover:bg-slate-700 text-slate-200 rounded-xl text-xs font-semibold border border-slate-700 transition"
            >
              ← Back to Login
            </Link>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen w-full overflow-x-hidden bg-[#f8fafc] flex flex-col text-slate-800 font-sans selection:bg-orange-500 selection:text-white">
      {/* Toast Notification */}
      {copiedToast && (
        <div className="fixed bottom-5 right-5 z-50 bg-slate-900 text-white px-4 py-2.5 rounded-xl shadow-2xl border border-orange-500 flex items-center space-x-2 text-xs font-semibold animate-in fade-in slide-in-from-bottom-2">
          <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
          <span>{copiedToast}</span>
        </div>
      )}

      {/* Top Application Header */}
      <header className="bg-slate-900 text-white border-b border-slate-800 px-3 sm:px-5 py-2.5 shadow-md sticky top-0 z-40">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-2.5">
          {/* Logo & Portal Title */}
          <div className="flex items-center space-x-2.5 min-w-0">
            <div className="w-8 h-8 sm:w-9 sm:h-9 rounded-xl bg-gradient-to-br from-orange-500 to-amber-600 flex items-center justify-center font-bold text-white shadow-md shadow-orange-950/40 shrink-0">
              <Boxes className="w-4 h-4 sm:w-5 sm:h-5" />
            </div>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-1.5 sm:gap-2">
                <h1 className="font-bold text-xs sm:text-sm tracking-wide text-white truncate">
                  US International Logistics — Operations
                </h1>
                <span className="text-[9px] sm:text-[10px] bg-orange-600 text-white font-mono uppercase px-1.5 sm:px-2 py-0.5 rounded-full font-black tracking-wider shadow-xs shrink-0">
                  Operations Head
                </span>
                <span className="text-[9px] sm:text-[10px] bg-slate-800 text-slate-400 border border-slate-700 px-1.5 sm:px-2 py-0.5 rounded-full font-mono hidden sm:inline-flex items-center gap-1 shrink-0">
                  <Lock className="w-2.5 h-2.5 text-amber-400" />
                  View-Only
                </span>
              </div>
              <div className="text-[11px] text-slate-400 hidden sm:block">
                Container Status, Port Dates, ETA, Destination, Warehouse Inward &amp; Public Tracking Inquiries
              </div>
            </div>
          </div>

          {/* Navigation Tabs Bar */}
          <div className="flex items-center flex-wrap gap-2 sm:gap-3 w-full lg:w-auto lg:ml-auto">
            <div className="bg-slate-800/90 p-0.5 rounded-xl flex items-center border border-slate-700 text-xs w-full sm:w-auto max-w-full overflow-x-auto scrollbar-none shadow-inner">
              {/* Tab 1: Container Fleet Status */}
              <button
                onClick={() => setActiveTab('containers')}
                className={`px-3 py-1.5 rounded-lg font-bold transition flex items-center space-x-1.5 shrink-0 ${
                  activeTab === 'containers'
                    ? 'bg-orange-600 text-white shadow-md'
                    : 'text-slate-300 hover:text-white'
                }`}
                title="Container Status, No., Port, Last Remark Status, ETA, Port Date & Destination"
              >
                <Ship className="w-3.5 h-3.5 text-orange-300" />
                <span>Container Fleet Status</span>
              </button>

              {/* Tab 2: Warehouse Date Wise View (Like Sales Head, View Only) */}
              <button
                onClick={() => {
                  setActiveTab('warehouse_date');
                  if (selectedWarehouses.length > 0 && selectedDates.length > 0 && receipts.length === 0) {
                    executeLoadReceipts('warehouse_date');
                  }
                }}
                className={`px-3 py-1.5 rounded-lg font-bold transition flex items-center space-x-1.5 shrink-0 ${
                  activeTab === 'warehouse_date'
                    ? 'bg-orange-600 text-white shadow-md'
                    : 'text-slate-300 hover:text-white'
                }`}
                title="Warehouse & Date-Wise Cargo Sheet (View Only)"
              >
                <Warehouse className="w-3.5 h-3.5 text-amber-300" />
                <span>Warehouse Date Wise</span>
              </button>

              {/* Tab 3: Container Wise Data (Like Sales Head, View Only) */}
              <button
                onClick={() => {
                  setActiveTab('container_wise');
                  if (selectedContainers.length > 0 && receipts.length === 0) {
                    executeLoadReceipts('container');
                  }
                }}
                className={`px-3 py-1.5 rounded-lg font-bold transition flex items-center space-x-1.5 shrink-0 ${
                  activeTab === 'container_wise'
                    ? 'bg-orange-600 text-white shadow-md'
                    : 'text-slate-300 hover:text-white'
                }`}
                title="Container Cargo Sheet (View Only)"
              >
                <Boxes className="w-3.5 h-3.5 text-blue-300" />
                <span>Container Wise Data</span>
              </button>

              {/* Tab 4: Marka Wise View (Like Sales Head, View Only) */}
              <button
                onClick={() => {
                  setActiveTab('marka_wise');
                  if (markaQuery.trim() && receipts.length === 0) {
                    executeLoadReceipts('marka');
                  }
                }}
                className={`px-3 py-1.5 rounded-lg font-bold transition flex items-center space-x-1.5 shrink-0 ${
                  activeTab === 'marka_wise'
                    ? 'bg-orange-600 text-white shadow-md'
                    : 'text-slate-300 hover:text-white'
                }`}
                title="Marka-Wise Cargo Sheet (View Only)"
              >
                <Tag className="w-3.5 h-3.5 text-purple-300" />
                <span>Marka Wise Data</span>
              </button>

              {/* Tab 5: Receipt Public Link & Queries */}
              <button
                onClick={() => setActiveTab('public_queries')}
                className={`px-3 py-1.5 rounded-lg font-bold transition flex items-center space-x-1.5 shrink-0 ${
                  activeTab === 'public_queries'
                    ? 'bg-orange-600 text-white shadow-md'
                    : 'text-slate-300 hover:text-white'
                }`}
                title="Query About Receipt by Asking Public Link"
              >
                <MessageSquare className="w-3.5 h-3.5 text-cyan-300" />
                <span>Public Link Queries</span>
                {pendingQueriesCount > 0 && (
                  <span className="ml-1 px-1.5 py-0.2 bg-rose-600 text-white text-[10px] rounded-full font-bold animate-pulse">
                    {pendingQueriesCount}
                  </span>
                )}
              </button>
            </div>

            <Link href="/exception-report" className="text-xs text-rose-100 hover:text-white px-2.5 py-1.5 bg-rose-900/70 hover:bg-rose-800 rounded-lg border border-rose-700 transition shrink-0">
              <span>Exception Report</span>
            </Link>

            {/* Developer links back to Clearance, ML & Admin if applicable */}
            {currentUser?.role === 'developer' && (
              <>
                <Link
                  href="/clearance"
                  className="text-xs text-sky-300 hover:text-white px-2.5 py-1.5 bg-sky-950/70 hover:bg-sky-800 rounded-lg border border-sky-700/60 transition shrink-0"
                >
                  Clearance Desk
                </Link>
                <Link
                  href="/customs-ml"
                  className="text-xs text-cyan-300 hover:text-white px-2.5 py-1.5 bg-cyan-950/70 hover:bg-cyan-800 rounded-lg border border-cyan-700/60 transition shrink-0"
                >
                  Customs ML
                </Link>
                <Link
                  href="/admin"
                  className="text-xs text-slate-300 hover:text-white px-2.5 py-1.5 bg-slate-800 hover:bg-slate-700 rounded-lg border border-slate-700 transition shrink-0"
                >
                  Admin Panel
                </Link>
              </>
            )}

            {/* User Profile Pill */}
            <div className="flex items-center space-x-2 bg-slate-800/80 px-2.5 py-1.5 rounded-lg border border-slate-700 text-xs shrink-0">
              <div className="w-6 h-6 rounded-full bg-orange-600/30 text-orange-400 flex items-center justify-center font-bold text-[11px]">
                {(currentUser?.name || currentUser?.username || 'O')[0].toUpperCase()}
              </div>
              <div className="flex flex-col text-left">
                <span className="text-slate-200 font-semibold leading-tight text-[11px] truncate max-w-[110px]">
                  {currentUser?.name || currentUser?.username}
                </span>
                <span className="text-[9px] text-orange-400 font-mono">Operations Head</span>
              </div>
            </div>

            {/* Logout Button */}
            <button
              onClick={() => setShowLogoutConfirm(true)}
              className="px-3 py-1.5 bg-red-600 hover:bg-red-500 active:bg-red-700 text-white font-bold border border-red-500 rounded-lg text-xs transition flex items-center space-x-1.5 shadow-md shrink-0 cursor-pointer"
              title="Logout from Operations Portal"
            >
              <LogOut className="w-3.5 h-3.5 text-white" />
              <span>Logout</span>
            </button>
          </div>
        </div>
      </header>

      {/* Main Content Area */}
      <main className="flex-1 p-3 sm:p-5 max-w-[1920px] w-full mx-auto space-y-4">
        {/* ========================================================================= */}
        {/* TAB 1: CONTAINER FLEET STATUS (PRIMARY USER REQUEST)                     */}
        {/* ========================================================================= */}
        {activeTab === 'containers' && (
          <div className="space-y-4 animate-in fade-in">
            {/* Top Toolbar: Search, Filters, Stats & Export */}
            <div className="bg-white rounded-2xl shadow-xs border border-slate-200 p-4 space-y-3">
              <div className="flex flex-col md:flex-row md:items-center justify-between gap-3 pb-3 border-b border-slate-200">
                <div className="flex items-center space-x-2.5 min-w-0">
                  <div className="w-9 h-9 sm:w-10 sm:h-10 rounded-xl bg-orange-100 text-orange-700 flex items-center justify-center font-bold shrink-0">
                    <Ship className="w-5 h-5 text-orange-600" />
                  </div>
                  <div className="min-w-0">
                    <h2 className="text-sm sm:text-base font-black text-slate-900 flex flex-wrap items-center gap-1.5 sm:gap-2">
                      <span>Operations Container Tracking Fleet</span>
                      <span className="text-[11px] sm:text-xs bg-orange-100 text-orange-800 font-mono font-bold px-2 py-0.5 rounded-full">
                        {filteredFleetContainers.length} of {fleetContainers.length} Containers
                      </span>
                    </h2>
                    <p className="text-[11px] sm:text-xs text-slate-500">
                      Live Container Status, Risk %, BIS Count, CBM/Weight Underutilization &amp; Efficiency.
                    </p>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={handleRunLiveOperationsAgent}
                    disabled={agentRefreshing || agentRemainingSec > 0}
                    title={
                      agentRemainingSec > 0
                        ? `30-minute cooldown active — available again in ${formatCooldownClock(agentRemainingSec)}`
                        : 'Run Live Tracking + BOE & Customs Clearance Agent across all containers'
                    }
                    className={`px-3 py-1.5 rounded-lg text-xs font-bold flex items-center space-x-1.5 shadow-xs transition border ${
                      agentRemainingSec > 0
                        ? 'bg-amber-50 text-amber-800 border-amber-300 cursor-not-allowed'
                        : 'bg-indigo-600 hover:bg-indigo-700 text-white border-indigo-700 cursor-pointer'
                    }`}
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${agentRefreshing ? 'animate-spin' : ''}`} />
                    <span>
                      {agentRefreshing
                        ? 'Agent Syncing...'
                        : agentRemainingSec > 0
                        ? `Agent Cooldown (${formatCooldownClock(agentRemainingSec)})`
                        : 'Sync Status, ETA & Clearance'}
                    </span>
                  </button>
                  <button
                    onClick={() => fetchFleetContainers(true)}
                    disabled={loadingFleet}
                    className="px-3 py-1.5 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-lg text-xs font-semibold flex items-center space-x-1.5 transition border border-slate-300 cursor-pointer"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${loadingFleet ? 'animate-spin' : ''}`} />
                    <span>Reload View</span>
                  </button>
                  <button
                    onClick={handleExportContainersExcel}
                    className="px-3 py-1.5 bg-emerald-600 hover:bg-emerald-700 text-white rounded-lg text-xs font-bold flex items-center space-x-1.5 shadow-xs transition cursor-pointer"
                  >
                    <Download className="w-3.5 h-3.5" />
                    <span>Export Excel</span>
                  </button>
                </div>
              </div>

              {/* Filters & Search Row */}
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3 items-center">
                {/* Search */}
                <div className="relative lg:col-span-2">
                  <Search className="w-4 h-4 absolute left-3 top-2.5 text-slate-400" />
                  <input
                    type="text"
                    value={containerSearch}
                    onChange={(e) => setContainerSearch(e.target.value)}
                    placeholder="Search Container, Carrier No, Port, Remark..."
                    className="w-full pl-9 pr-3 py-1.5 bg-slate-50 border border-slate-300 rounded-xl text-xs font-medium focus:ring-2 focus:ring-orange-500 focus:outline-none"
                  />
                  {containerSearch && (
                    <button
                      onClick={() => setContainerSearch('')}
                      className="absolute right-2.5 top-2.5 text-slate-400 hover:text-slate-600"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>

                {/* Status Multi-Select Filter Buttons */}
                <div className="sm:col-span-2 lg:col-span-2">
                  <div className="flex items-center justify-between mb-0.5">
                    <span className="text-[10px] font-bold text-slate-600">
                      Status Filter (Select 1 or more):
                    </span>
                    {!selectedStatuses.includes('ALL') && (
                      <button
                        onClick={() => setSelectedStatuses(['ALL'])}
                        className="text-[10px] text-orange-600 hover:underline font-bold"
                      >
                        Reset ALL
                      </button>
                    )}
                  </div>
                  <div className="flex flex-wrap gap-1 items-center">
                    {['ALL', 'Pending', 'In Transit', 'Arrived', 'Processing for Clearance', 'Delivered'].map((st) => {
                      const isSel = selectedStatuses.includes(st);
                      return (
                        <button
                          key={st}
                          type="button"
                          onClick={() => handleToggleStatus(st)}
                          className={`px-2 py-0.5 rounded-lg text-[10px] font-bold transition cursor-pointer border ${
                            isSel
                              ? 'bg-orange-600 text-white border-orange-600 shadow-2xs'
                              : 'bg-white text-slate-700 border-slate-300 hover:bg-orange-50'
                          }`}
                        >
                          {st === 'ALL' ? 'ALL' : st}
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* Port Filter */}
                <div>
                  <select
                    value={portFilter}
                    onChange={(e) => setPortFilter(e.target.value)}
                    className="w-full px-3 py-1.5 bg-slate-50 border border-slate-300 rounded-xl text-xs font-semibold text-slate-700 focus:ring-2 focus:ring-orange-500 focus:outline-none"
                  >
                    <option value="ALL">All Ports / Locations</option>
                    {distinctPorts.map((p) => (
                      <option key={p} value={p}>
                        {p}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
            </div>

            {/* Multi-Select Floating / Sticky Action Bar (When 1 or more selected) */}
            {selectedFleetContainers.length > 0 && (
              <div className="bg-gradient-to-r from-orange-600 via-amber-600 to-orange-700 text-white rounded-2xl p-3.5 flex flex-wrap items-center justify-between gap-3 shadow-lg border border-orange-500/30 animate-in slide-in-from-top-2">
                <div className="flex items-center space-x-3">
                  <div className="w-8 h-8 rounded-xl bg-white/20 flex items-center justify-center font-bold text-white shadow-inner">
                    <CheckCircle2 className="w-5 h-5 text-white" />
                  </div>
                  <div>
                    <div className="font-black text-sm flex items-center space-x-2">
                      <span>
                        {selectedFleetContainers.length} Container
                        {selectedFleetContainers.length > 1 ? 's' : ''} Selected
                      </span>
                      <span className="text-[11px] bg-white/20 px-2 py-0.2 rounded-full font-mono">
                        Multi-Select Active
                      </span>
                    </div>
                    <div className="text-[11px] text-orange-100 max-w-xl truncate font-mono">
                      {selectedFleetContainers.join(', ')}
                    </div>
                  </div>
                </div>

                <div className="flex items-center flex-wrap gap-2">
                  <button
                    onClick={handleOpenSelectedInTab3}
                    className="px-3.5 py-1.5 bg-white hover:bg-orange-50 text-orange-950 rounded-xl text-xs font-bold flex items-center space-x-1.5 shadow-md transition cursor-pointer"
                    title="Open all selected containers in Container Wise Cargo Sheet"
                  >
                    <FileSpreadsheet className="w-3.5 h-3.5 text-orange-600" />
                    <span>Open Cargo Sheet ({selectedFleetContainers.length})</span>
                  </button>

                  <button
                    onClick={handleOpenSelectedModal}
                    className="px-3 py-1.5 bg-slate-900/80 hover:bg-slate-900 text-white rounded-xl text-xs font-bold flex items-center space-x-1.5 shadow-md transition cursor-pointer"
                    title="Quick modal view of all shipments for selected containers"
                  >
                    <Eye className="w-3.5 h-3.5 text-orange-300" />
                    <span>Quick Modal ({selectedFleetContainers.length})</span>
                  </button>

                  <button
                    onClick={handleExportSelectedFleetExcel}
                    className="px-3 py-1.5 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl text-xs font-bold flex items-center space-x-1.5 shadow-md transition cursor-pointer"
                  >
                    <Download className="w-3.5 h-3.5" />
                    <span>Export Selected ({selectedFleetContainers.length})</span>
                  </button>

                  <button
                    onClick={() => setSelectedFleetContainers([])}
                    className="px-2.5 py-1.5 bg-black/20 hover:bg-black/30 text-orange-100 hover:text-white rounded-xl text-xs font-semibold transition cursor-pointer"
                  >
                    Clear Selection
                  </button>
                </div>
              </div>
            )}

            {/* Container Fleet Table & Mobile Cards */}
            <div className="bg-white rounded-2xl shadow-xs border border-slate-300 overflow-hidden">
              
              {/* MOBILE CARDS VIEW (< md screens) */}
              <div className="block md:hidden p-2.5 space-y-3 bg-slate-50/70">
                {loadingFleet ? (
                  <div className="py-12 text-center text-slate-500 bg-white rounded-xl border border-slate-200">
                    <div className="flex flex-col items-center justify-center space-y-2">
                      <RefreshCw className="w-6 h-6 text-orange-500 animate-spin" />
                      <span className="text-xs font-semibold">Loading Container Fleet...</span>
                    </div>
                  </div>
                ) : filteredFleetContainers.length === 0 ? (
                  <div className="py-12 text-center text-slate-500 bg-white rounded-xl border border-slate-200 text-xs">
                    No containers found matching the filter criteria.
                  </div>
                ) : (
                  filteredFleetContainers.map((c, idx) => {
                    const isDelivered = c.isDelivered;
                    const isSelected = selectedFleetContainers.includes(c.container);
                    const remarksCount = Array.isArray(c.remarks) ? c.remarks.length : 0;
                    const milestones = getContainerMilestones(c);
                    const simplified = getSimplifiedRemark(c.latestRemark);
                    const portInfo = getCompactPortDisplay(c.portName, c.destination, c.shippedTo, (c as any).boeDetails);

                    return (
                      <div
                        key={c.container}
                        onClick={() => handleToggleFleetContainer(c.container)}
                        className={`p-3.5 rounded-2xl border transition shadow-2xs space-y-2.5 cursor-pointer ${
                          isSelected
                            ? 'bg-orange-50/90 border-orange-400 ring-2 ring-orange-300'
                            : isDelivered
                            ? 'bg-emerald-50/40 border-emerald-200'
                            : 'bg-white border-slate-200 hover:border-orange-300'
                        }`}
                      >
                        {/* Top Row: Checkbox, Container Alias, Carrier & Status */}
                        <div className="flex items-start justify-between gap-2">
                          <div className="flex items-center space-x-2">
                            <input
                              type="checkbox"
                              checked={isSelected}
                              onChange={() => handleToggleFleetContainer(c.container)}
                              onClick={(e) => e.stopPropagation()}
                              className="rounded text-orange-600 focus:ring-orange-500 h-4 w-4 cursor-pointer"
                            />
                            <div>
                              <div className="flex items-center space-x-1.5">
                                <BoeHoverQuestionBadge
                                  container={c.container}
                                  containerNumber={c.containerNumber}
                                  initialBoeDetails={(c as any).boeDetails}
                                >
                                  <span className="inline-flex items-center gap-1.5">
                                    <span className="font-mono font-black text-slate-900 text-xs">{c.container}</span>
                                    <SundayKiteCodeBadge
                                      code={encodeSundayKiteContainer(c.container)}
                                      showPill
                                      className="text-[10.5px]"
                                    />
                                  </span>
                                </BoeHoverQuestionBadge>
                                <button
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    const coded = encodeSundayKiteContainer(c.container);
                                    navigator.clipboard.writeText(coded);
                                    showToast(`Copied ${coded}!`);
                                  }}
                                  className="text-slate-400 hover:text-slate-700 p-0.5"
                                  title="Copy Coding Container Number"
                                >
                                  <Copy className="w-3 h-3" />
                                </button>
                              </div>
                              {c.containerNumber && c.containerNumber !== '—' && (
                                <div className="text-[10px] text-slate-500 font-mono">
                                  Carrier: <span className="font-bold text-slate-700">{c.containerNumber}</span>
                                </div>
                              )}
                            </div>
                          </div>

                          <div className="flex flex-col items-end space-y-1">
                            <span
                              className={`inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-black uppercase tracking-wider ${
                                isDelivered
                                  ? 'bg-emerald-100 text-emerald-800 border border-emerald-300'
                                  : c.status?.toLowerCase().includes('arrived')
                                  ? 'bg-blue-100 text-blue-800 border border-blue-300'
                                  : c.status?.toLowerCase().includes('clearance') || c.status?.toLowerCase().includes('custom')
                                  ? 'bg-purple-100 text-purple-800 border border-purple-300'
                                  : c.status?.toLowerCase().includes('pending')
                                  ? 'bg-slate-200 text-slate-800 border border-slate-300'
                                  : 'bg-amber-100 text-amber-800 border border-amber-300'
                              }`}
                            >
                              {c.status}
                            </span>
                            <span className="text-[10px] font-mono text-slate-400">
                              {c.shippingLine || 'MSC'}
                            </span>
                          </div>
                        </div>

                        {/* Location & Container Milestones (Green Actual vs Yellow Predicted) */}
                        <div className="space-y-1.5">
                          {/* 1. ACTUAL CURRENT STATUS (GREEN) */}
                          <div className="bg-emerald-50/90 border border-emerald-300 rounded-xl p-2.5 text-xs space-y-1.5 shadow-2xs">
                            <div className="flex items-center justify-between text-[10px]">
                              <span className="font-black text-emerald-900 uppercase tracking-wide flex items-center gap-1.5">
                                <span className="w-2 h-2 rounded-full bg-emerald-500 animate-pulse"></span>
                                ✓ Actual Current Status
                              </span>
                              {milestones.actualDate && (
                                <span className="bg-emerald-200 text-emerald-950 px-2 py-0.5 rounded font-mono font-bold text-[10px] border border-emerald-400">
                                  📅 {milestones.actualDate}
                                </span>
                              )}
                            </div>
                            <p className="font-black text-emerald-950 text-xs leading-snug">
                              {milestones.actualSummary}
                            </p>
                            {remarksCount > 0 && (
                              <div className="pt-1 border-t border-emerald-200/60 flex justify-end">
                                <button
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    setRemarksModalContainer(c);
                                  }}
                                  className="text-emerald-800 hover:text-emerald-950 font-black text-[11px] underline cursor-pointer"
                                >
                                  View Full History ({remarksCount}) ➔
                                </button>
                              </div>
                            )}
                          </div>

                          {/* 2. NEXT PREDICTED STEP (YELLOW) OR FINAL DESTINATION (BLUE) */}
                          {milestones.hasPredicted && (
                            milestones.isFinalDestinationEta ? (
                              <div className="bg-blue-50/90 border border-blue-300 rounded-xl p-2.5 text-xs space-y-1 shadow-2xs">
                                <div className="flex items-center justify-between text-[10px]">
                                  <span className="font-black text-blue-900 uppercase tracking-wide flex items-center gap-1.5">
                                    <span>🏁</span>
                                    Final Destination Arrival
                                  </span>
                                  {milestones.predictedDate && (
                                    <span className="bg-blue-200 text-blue-950 px-2 py-0.5 rounded font-mono font-bold text-[10px] border border-blue-400">
                                      📅 {milestones.predictedDate}
                                    </span>
                                  )}
                                </div>
                                <p className="font-bold text-blue-950 text-xs leading-snug">
                                  This is the final destination ({portInfo.finalDest}). Reaching by {milestones.predictedDate}.
                                </p>
                              </div>
                            ) : (
                              <div className="bg-amber-50/90 border border-amber-300 rounded-xl p-2.5 text-xs space-y-1.5 shadow-2xs">
                                <div className="flex items-center justify-between text-[10px]">
                                  <span className="font-black text-amber-900 uppercase tracking-wide flex items-center gap-1.5">
                                    <span>⏳</span>
                                    Next Predicted Step
                                  </span>
                                  {milestones.predictedDate && (
                                    <span className="bg-amber-200 text-amber-950 px-2 py-0.5 rounded font-mono font-bold text-[10px] border border-amber-400">
                                      📅 {milestones.predictedDate}
                                    </span>
                                  )}
                                </div>
                                <p className="font-bold text-amber-950 text-xs leading-snug">
                                  {milestones.predictedSummary}
                                </p>
                              </div>
                            )
                          )}
                        </div>

                        {/* 6-Stage Route & Customs Clearance Checklist (Mobile — Click any date for Source & Audit Timestamps) */}
                        <div className="space-y-1 text-[11px] bg-slate-50 p-2.5 rounded-xl border border-slate-200">
                          {getRouteFiveStages(c, portInfo).map((st) => (
                            <div
                              key={st.key}
                              className={`flex items-center justify-between gap-2 px-2 py-1 rounded-lg border ${
                                st.done
                                  ? 'bg-emerald-50 border-emerald-300 text-emerald-950'
                                  : 'bg-white border-slate-200 text-slate-600'
                              }`}
                            >
                              <span className="inline-flex items-center gap-1.5 font-bold truncate">
                                <span
                                  className={`inline-flex items-center justify-center w-3.5 h-3.5 rounded-full text-[9px] font-black shrink-0 ${
                                    st.done ? 'bg-emerald-600 text-white' : 'bg-slate-200 text-slate-500'
                                  }`}
                                >
                                  {st.done ? '✓' : '○'}
                                </span>
                                <span className="truncate">{st.label}</span>
                              </span>
                              <button
                                type="button"
                                onClick={(e) => openStageDateInspector(e, c, st.key, st.label, st.dateText, st.done)}
                                title="Click to view Full Source, Last Checked, Last Updated & Last Changed Date"
                                className={`font-mono text-[10px] font-bold shrink-0 underline decoration-dotted underline-offset-2 cursor-pointer px-1 py-0.5 rounded hover:bg-orange-100/80 transition ${
                                  st.done ? 'text-emerald-800 hover:text-emerald-950' : 'text-slate-600 hover:text-orange-900'
                                }`}
                              >
                                {st.dateText}
                              </button>
                            </div>
                          ))}
                        </div>

                        {/* Dates Group: ETA, Port Date, Loading Date, Total Taking Time */}
                        <div className="space-y-1.5">
                          <div className="grid grid-cols-3 gap-1.5 p-2 bg-orange-50/40 border border-orange-200/60 rounded-xl text-center">
                            <div>
                              <span className="text-[10px] text-orange-900 font-bold block">ETA</span>
                              <button
                                type="button"
                                onClick={(e) => openStageDateInspector(e, c, 'cleared', '6. Clearance Time & Duty Date', c.eta, Boolean(c.isDelivered))}
                                title="Click to view ETA Source, Last Checked, Last Updated & Last Changed Date"
                                className="text-xs font-mono font-black text-orange-800 hover:text-orange-950 underline decoration-dotted underline-offset-2 cursor-pointer block mx-auto"
                              >
                                {c.eta}
                              </button>
                              {c.daysRemaining !== null && !isDelivered && (
                                <span
                                  className={`text-[9px] font-bold px-1 rounded ${
                                    c.daysRemaining <= 0
                                      ? 'bg-rose-100 text-rose-700'
                                      : c.daysRemaining <= 3
                                      ? 'bg-amber-100 text-amber-800'
                                      : 'bg-emerald-100 text-emerald-800'
                                  }`}
                                >
                                  {c.daysRemaining <= 0 ? 'Arrived' : `${c.daysRemaining}d left`}
                                </span>
                              )}
                            </div>
                            <div className="border-x border-orange-200/80 px-1">
                              <span className="text-[10px] text-slate-500 block font-medium">Port Date</span>
                              <button
                                type="button"
                                onClick={(e) => openStageDateInspector(e, c, 'sea_port', `3. ${portInfo.seaPort}`, c.portDate || '—', true)}
                                title="Click to view Port Date Source, Last Checked, Last Updated & Last Changed Date"
                                className="text-xs font-mono text-slate-800 hover:text-orange-900 underline decoration-dotted underline-offset-2 cursor-pointer block mx-auto font-semibold"
                              >
                                {c.portDate || '—'}
                              </button>
                            </div>
                            <div>
                              <span className="text-[10px] text-slate-500 block font-medium">Loading Date</span>
                              <button
                                type="button"
                                onClick={(e) => openStageDateInspector(e, c, 'loading', '1. Loading Date (Warehouse / Origin)', c.loadingDate || '—', true)}
                                title="Click to view Loading Date Source, Last Checked, Last Updated & Last Changed Date"
                                className="text-xs font-mono text-slate-800 hover:text-orange-900 underline decoration-dotted underline-offset-2 cursor-pointer block mx-auto font-semibold"
                              >
                                {c.loadingDate || '—'}
                              </button>
                            </div>
                          </div>
                          {((c.elapsedDays !== null && c.elapsedDays !== undefined) ||
                            (c.daysRemaining !== null && c.daysRemaining !== undefined) ||
                            (c.totalTakingDays !== null && c.totalTakingDays !== undefined)) && (
                            <div className="grid grid-cols-3 gap-1.5 text-[10px]">
                              <div className="px-2 py-1 bg-slate-100 border border-slate-200 rounded-lg text-center">
                                <span className="text-[9px] font-bold text-slate-500 block uppercase">Days Spent</span>
                                <span className="font-mono font-black text-slate-800">{c.elapsedDays ?? '—'}d</span>
                              </div>
                              <div className="px-2 py-1 bg-emerald-50 border border-emerald-200 rounded-lg text-center">
                                <span className="text-[9px] font-bold text-emerald-700 block uppercase">Remaining</span>
                                <span className="font-mono font-black text-emerald-800">
                                  {isDelivered ? '0d' : c.daysRemaining !== null && c.daysRemaining !== undefined ? (c.daysRemaining <= 0 ? 'Due' : `${c.daysRemaining}d`) : '—'}
                                </span>
                              </div>
                              <div className="px-2 py-1 bg-indigo-50 border border-indigo-200 rounded-lg text-center">
                                <span className="text-[9px] font-bold text-indigo-800 block uppercase">Total Time</span>
                                <span className="font-mono font-black text-indigo-700">{c.totalTakingDays ?? '—'}d</span>
                              </div>
                            </div>
                          )}
                        </div>

                        {/* Cargo Metrics Group: Total CTN, Total CBM, Total WT */}
                        <div className="grid grid-cols-3 gap-1.5 p-2 bg-slate-100/60 rounded-xl text-center text-xs">
                          <div>
                            <span className="text-[10px] text-slate-500 block">Total CTN</span>
                            <span className="font-mono font-bold text-slate-900">
                              {c.totalCartons}
                            </span>
                          </div>
                          <div className="border-x border-slate-200 px-1">
                            <span className="text-[10px] text-slate-500 block">Volume (CBM)</span>
                            <span className="font-mono font-bold text-slate-900">
                              {c.totalVolume}
                            </span>
                          </div>
                          <div>
                            <span className="text-[10px] text-slate-500 block">Weight (KG)</span>
                            <span className="font-mono font-bold text-slate-900">
                              {c.totalWeight || '—'}
                            </span>
                          </div>
                        </div>

                        {/* Item Risk Breakdown, BIS Compliance & Utilization Efficiency (Mobile Card Panel) */}
                        {(() => {
                          const ru = c.itemRiskAndUtil || {};
                          const tot = ru.totalItems || 0;
                          return (
                            <div className="bg-slate-900 text-slate-100 rounded-xl p-2.5 space-y-2 border border-slate-800 text-[10px]">
                              <div className="flex items-center justify-between gap-1.5 border-b border-slate-800 pb-1.5">
                                <span className="font-black uppercase tracking-wide text-amber-300 text-[9.5px]">
                                  Item Risk, BIS &amp; Efficiency ({tot} Items)
                                </span>
                                <span
                                  className={`px-2 py-0.5 rounded-full font-mono font-black text-[9.5px] ${
                                    (ru.bisRequiredCount || 0) > 0
                                      ? 'bg-purple-500/25 text-purple-200 border border-purple-400/50'
                                      : 'bg-slate-800 text-slate-300 border border-slate-700'
                                  }`}
                                >
                                  BIS Req: {ru.bisRequiredCount ?? 0} ({ru.bisRequiredPct ?? 0}%)
                                </span>
                              </div>

                              <div className="grid grid-cols-2 gap-1.5 font-mono">
                                <div className="bg-emerald-950/70 border border-emerald-700/60 rounded-lg px-2 py-1 flex items-center justify-between">
                                  <span className="text-emerald-300 font-bold">Safe</span>
                                  <span className="font-black text-emerald-200">
                                    {ru.safePct ?? 0}% ({ru.safeCount ?? 0})
                                  </span>
                                </div>
                                <div
                                  className="bg-rose-950/70 border border-rose-700/60 rounded-lg px-2 py-1 flex items-center justify-between"
                                  title="Non-Safe / Unsafe Total = Moderate + Risky + Very Risky"
                                >
                                  <span className="text-rose-300 font-bold">Unsafe Total</span>
                                  <span className="font-black text-rose-200">
                                    {ru.unsafePct ?? 0}% ({ru.unsafeCount ?? 0})
                                  </span>
                                </div>
                              </div>

                              <div className="text-[8.5px] font-sans uppercase tracking-wider text-slate-400">
                                Unsafe Breakdown (Moderate + Risky + Very Risky = {ru.unsafePct ?? 0}%):
                              </div>
                              <div className="grid grid-cols-3 gap-1 font-mono text-[9.5px] text-center">
                                <div className="bg-amber-950/60 border border-amber-700/50 rounded px-1.5 py-1">
                                  <div className="text-amber-300 text-[8.5px] uppercase">Moderate</div>
                                  <div className="font-black text-amber-100">
                                    {ru.moderatePct ?? 0}% ({ru.moderateCount ?? 0})
                                  </div>
                                </div>
                                <div className="bg-orange-950/60 border border-orange-700/50 rounded px-1.5 py-1">
                                  <div className="text-orange-300 text-[8.5px] uppercase">Risky</div>
                                  <div className="font-black text-orange-100">
                                    {ru.riskyPct ?? 0}% ({ru.riskyCount ?? 0})
                                  </div>
                                </div>
                                <div className="bg-red-950/70 border border-red-700/60 rounded px-1.5 py-1">
                                  <div className="text-red-300 text-[8.5px] uppercase">Very Risky</div>
                                  <div className="font-black text-red-100">
                                    {ru.veryRiskyPct ?? 0}% ({ru.veryRiskyCount ?? 0})
                                  </div>
                                </div>
                              </div>

                              <div className="grid grid-cols-2 gap-1.5 font-mono text-[9.5px]">
                                <div className="bg-slate-800/80 border border-slate-700 rounded-lg px-2 py-1">
                                  <div className="text-slate-400 text-[8.5px] uppercase">CBM Less Used</div>
                                  <div className="font-black text-cyan-300">
                                    {ru.cbmUnderutilizedPct ?? 0}% less{' '}
                                    <span className="text-slate-400 font-normal">
                                      ({ru.cbmUsedPct ?? 0}% used)
                                    </span>
                                  </div>
                                </div>
                                <div className="bg-slate-800/80 border border-slate-700 rounded-lg px-2 py-1">
                                  <div className="text-slate-400 text-[8.5px] uppercase">WT Less Used</div>
                                  <div className="font-black text-amber-300">
                                    {ru.weightUnderutilizedPct ?? 0}% less{' '}
                                    <span className="text-slate-400 font-normal">
                                      ({ru.weightUsedPct ?? 0}% used)
                                    </span>
                                  </div>
                                </div>
                              </div>

                              <div className="bg-slate-800/90 border border-slate-700 rounded-lg px-2 py-1.5">
                                <div className="flex items-center justify-between font-mono text-[9.5px] mb-1">
                                  <span className="text-slate-300 font-bold uppercase">
                                    Overall Efficiency (कार्यक्षमता)
                                  </span>
                                  <span
                                    className={`font-black ${
                                      (ru.overallUtilizationPct ?? 0) >= 75
                                        ? 'text-emerald-400'
                                        : (ru.overallUtilizationPct ?? 0) >= 50
                                        ? 'text-amber-300'
                                        : 'text-rose-400'
                                    }`}
                                  >
                                    {ru.overallUtilizationPct ?? 0}% Used ({ru.overallUnderutilizedPct ?? 0}% Gap)
                                  </span>
                                </div>
                                <div className="w-full h-1.5 bg-slate-950 rounded-full overflow-hidden">
                                  <div
                                    className={`h-full rounded-full ${
                                      (ru.overallUtilizationPct ?? 0) >= 75
                                        ? 'bg-emerald-500'
                                        : (ru.overallUtilizationPct ?? 0) >= 50
                                        ? 'bg-amber-400'
                                        : 'bg-rose-500'
                                    }`}
                                    style={{ width: `${Math.min(100, Math.max(0, ru.overallUtilizationPct ?? 0))}%` }}
                                  />
                                </div>
                              </div>
                            </div>
                          );
                        })()}

                        {/* Mobile Actions */}
                        <div className="flex items-center gap-2 pt-1">
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              handleOpenDrilldown(c.container);
                            }}
                            className="flex-1 py-2.5 bg-orange-600 hover:bg-orange-700 text-white rounded-lg font-bold text-xs shadow-xs transition flex items-center justify-center space-x-1.5 cursor-pointer"
                          >
                            <Eye className="w-3.5 h-3.5" />
                            <span>Quick Cargo Sheet</span>
                          </button>
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              setSelectedContainers([c.container]);
                              setActiveTab('container_wise');
                              setContainerViewMode('sheet');
                              executeLoadReceipts('container', undefined, [c.container], undefined);
                            }}
                            className="px-4 py-2.5 bg-blue-600 hover:bg-blue-700 text-white rounded-lg font-bold text-xs shadow-xs transition flex items-center space-x-1 cursor-pointer"
                          >
                            <FileSpreadsheet className="w-3.5 h-3.5" />
                            <span>Sheet</span>
                          </button>
                        </div>
                      </div>
                    );
                  })
                )}
              </div>

              {/* DESKTOP TABLE VIEW (>= md screens) */}
              <div className="hidden md:block overflow-x-auto max-h-[75vh] scrollbar-thin">
                <table className="w-full text-left border-collapse text-xs select-text">
                  <thead className="sticky top-0 z-20 bg-slate-900 text-white font-semibold text-[11px] tracking-wide uppercase shadow-md">
                    <tr>
                      <th className="py-3 px-2 border-r border-slate-800 text-center w-12">
                        <div className="flex items-center justify-center space-x-1">
                          <input
                            type="checkbox"
                            checked={
                              filteredFleetContainers.length > 0 &&
                              selectedFleetContainers.length === filteredFleetContainers.length
                            }
                            onChange={handleSelectAllFleet}
                            className="rounded text-orange-600 focus:ring-orange-500 h-3.5 w-3.5 cursor-pointer"
                            title="Select All Visible Containers"
                          />
                        </div>
                      </th>
                      <th className="py-3 px-3 border-r border-slate-800 whitespace-nowrap bg-slate-950 font-bold text-orange-300">
                        CONTAINER NO.
                      </th>
                      <th className="py-2.5 px-2.5 border-r border-slate-800 whitespace-nowrap text-slate-200 text-[11px] font-bold min-w-[250px]">
                        ROUTE &amp; 6-STAGE STATUS ⚓
                      </th>
                      <th className="py-2 px-2.5 border-r border-slate-800 bg-orange-950/90 text-orange-200 font-black tracking-wide min-w-[185px] max-w-[205px] align-middle">
                        <div className="leading-tight text-[11px] uppercase">DATES &amp; TIME 📅</div>
                        <div className="text-[9.5px] font-bold text-orange-300/85 mt-0.5 tracking-normal">
                          (ETA • PORT • LOAD • DAYS)
                        </div>
                      </th>
                      <th className="py-2 px-2.5 border-r border-slate-800 text-right bg-slate-950 text-slate-200 font-bold max-w-[120px] align-middle">
                        <div className="leading-tight text-[11px] uppercase">CARGO 📦</div>
                        <div className="text-[9.5px] font-semibold text-slate-400 mt-0.5">
                          (CTN • CBM • WT)
                        </div>
                      </th>
                      <th className="py-2 px-2.5 border-r border-slate-800 bg-slate-950 text-amber-200 font-bold min-w-[235px] max-w-[265px] align-middle">
                        <div className="leading-tight text-[11px] uppercase">RISK %, BIS &amp; UTILIZATION 📊</div>
                        <div className="text-[9px] font-semibold text-slate-400 mt-0.5">
                          (SAFE • UNSAFE • BIS • LESS CBM/WT • EFF %)
                        </div>
                      </th>
                      <th className="py-3 px-3 text-center whitespace-nowrap bg-slate-950">
                        ACTION
                      </th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200">
                    {loadingFleet ? (
                      <tr>
                        <td colSpan={7} className="py-12 text-center text-slate-500">
                          <div className="flex flex-col items-center justify-center space-y-2">
                            <RefreshCw className="w-6 h-6 text-orange-500 animate-spin" />
                            <span className="text-xs font-semibold">Loading Container Fleet...</span>
                          </div>
                        </td>
                      </tr>
                    ) : filteredFleetContainers.length === 0 ? (
                      <tr>
                        <td colSpan={7} className="py-12 text-center text-slate-500">
                          No containers found matching the filter criteria.
                        </td>
                      </tr>
                    ) : (
                      filteredFleetContainers.map((c, idx) => {
                        const isDelivered = c.isDelivered;
                        const isSelected = selectedFleetContainers.includes(c.container);
                        const remarksCount = Array.isArray(c.remarks) ? c.remarks.length : 0;
                        const milestones = getContainerMilestones(c);
                        const simplified = getSimplifiedRemark(c.latestRemark);
                        const portInfo = getCompactPortDisplay(c.portName, c.destination, c.shippedTo, (c as any).boeDetails);

                        return (
                          <tr
                            key={c.container}
                            onClick={() => handleToggleFleetContainer(c.container)}
                            className={`transition cursor-pointer ${
                              isSelected
                                ? 'bg-orange-100/70 font-semibold'
                                : isDelivered
                                ? 'bg-emerald-50/20 hover:bg-orange-50/50'
                                : idx % 2 === 0
                                ? 'bg-white hover:bg-orange-50/50'
                                : 'bg-slate-50/40 hover:bg-orange-50/50'
                            }`}
                          >
                            {/* Row Checkbox & Index */}
                            <td
                              className="py-2.5 px-2 border-r border-slate-200 text-center text-slate-400 font-mono text-[11px] bg-slate-50/80"
                              onClick={(e) => e.stopPropagation()}
                            >
                              <div className="flex items-center justify-center space-x-1">
                                <input
                                  type="checkbox"
                                  checked={isSelected}
                                  onChange={() => handleToggleFleetContainer(c.container)}
                                  className="rounded text-orange-600 focus:ring-orange-500 h-3.5 w-3.5 cursor-pointer"
                                />
                                <span className="text-[10px] text-slate-400">{idx + 1}</span>
                              </div>
                            </td>

                            {/* 1. CONTAINER NO. (Coding Container Number, BOE ? Inspector & Actual Carrier Number) */}
                            <td className="py-2.5 px-3 border-r border-slate-200 whitespace-nowrap font-mono">
                              <div className="flex items-center space-x-1.5">
                                <BoeHoverQuestionBadge
                                  container={c.container}
                                  containerNumber={c.containerNumber}
                                  initialBoeDetails={(c as any).boeDetails}
                                >
                                  <span className="inline-flex items-center gap-1.5">
                                    <span className="font-mono font-black text-slate-900 text-xs">{c.container}</span>
                                    <SundayKiteCodeBadge
                                      code={encodeSundayKiteContainer(c.container)}
                                      showPill
                                      className="text-[10.5px]"
                                    />
                                  </span>
                                </BoeHoverQuestionBadge>
                                <button
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    const coded = encodeSundayKiteContainer(c.container);
                                    navigator.clipboard.writeText(coded);
                                    showToast(`Copied ${coded}!`);
                                  }}
                                  className="text-slate-400 hover:text-slate-700 p-0.5"
                                  title="Copy Coding Container Number"
                                >
                                  <Copy className="w-3 h-3" />
                                </button>
                              </div>
                              {c.containerNumber && c.containerNumber !== '—' && (
                                <div className="text-[10px] text-slate-500 font-medium tracking-tight">
                                  Carrier: <span className="text-slate-700 font-bold">{c.containerNumber}</span>
                                </div>
                              )}
                              <div className="text-[9px] text-slate-400 font-sans">
                                Line: {c.shippingLine || 'MSC'}
                              </div>
                            </td>

                            {/* 2. ROUTE & 5-STAGE GREEN-TICK TIMELINE + STATUS & HISTORY TAGS */}
                            <td className="py-2 px-2.5 border-r border-slate-200 min-w-[250px] max-w-[285px]">
                              <div className="space-y-1.5">
                                <div className="flex items-center justify-between gap-1.5 pb-1 border-b border-slate-200/80">
                                  <span
                                    className={`inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-black uppercase tracking-wider ${
                                      isDelivered
                                        ? 'bg-emerald-100 text-emerald-800 border border-emerald-300'
                                        : c.status?.toLowerCase().includes('arrived')
                                        ? 'bg-blue-100 text-blue-800 border border-blue-300'
                                        : c.status?.toLowerCase().includes('clearance') || c.status?.toLowerCase().includes('custom')
                                        ? 'bg-purple-100 text-purple-800 border border-purple-300'
                                        : c.status?.toLowerCase().includes('pending')
                                        ? 'bg-slate-200 text-slate-800 border border-slate-300'
                                        : 'bg-amber-100 text-amber-800 border border-amber-300'
                                    }`}
                                  >
                                    {c.status}
                                  </span>

                                  {remarksCount > 0 && (
                                    <button
                                      type="button"
                                      onClick={(e) => {
                                        e.stopPropagation();
                                        setRemarksModalContainer(c);
                                      }}
                                      className="text-[10px] px-2 py-0.5 rounded-full bg-slate-100 hover:bg-emerald-100 text-emerald-800 hover:text-emerald-950 border border-slate-300 font-black cursor-pointer transition"
                                      title="View Timestamped History (Green=Done, Yellow=Estimated, Red=ML ETA Log)"
                                    >
                                      History ({remarksCount})
                                    </button>
                                  )}
                                </div>

                                <div className="space-y-1">
                                  {getRouteFiveStages(c, portInfo).map((st) => (
                                    <div
                                      key={st.key}
                                      className={`flex items-center justify-between gap-1.5 px-1.5 py-0.5 rounded border text-[10px] ${
                                        st.done
                                          ? 'bg-emerald-50/90 border-emerald-300 text-emerald-950'
                                          : 'bg-slate-50 border-slate-200 text-slate-600'
                                      }`}
                                      title={`${st.label}: ${st.dateText} (Click date for Source & Audit Timestamps)`}
                                    >
                                      <span className="inline-flex items-center gap-1 font-bold truncate">
                                        <span
                                          className={`inline-flex items-center justify-center w-3.5 h-3.5 rounded-full text-[8.5px] font-black shrink-0 ${
                                            st.done ? 'bg-emerald-600 text-white' : 'bg-slate-200 text-slate-500'
                                          }`}
                                        >
                                          {st.done ? '✓' : '○'}
                                        </span>
                                        <span className="truncate">{st.label}</span>
                                      </span>
                                      <button
                                        type="button"
                                        onClick={(e) => openStageDateInspector(e, c, st.key, st.label, st.dateText, st.done)}
                                        title="Click to inspect Source of Information, Last Checked, Last Updated & Last Changed Date"
                                        className={`font-mono text-[9.5px] font-bold shrink-0 underline decoration-dotted underline-offset-2 cursor-pointer px-1 rounded hover:bg-orange-100 transition ${
                                          st.done ? 'text-emerald-800 hover:text-emerald-950' : 'text-slate-600 hover:text-orange-900'
                                        }`}
                                      >
                                        {st.dateText}
                                      </button>
                                    </div>
                                  ))}
                                </div>
                              </div>
                            </td>

                            {/* 4. DATES & TIME (ETA • PORT • LOAD • ELAPSED / LEFT / TOTAL DAYS) */}
                            <td className="py-2 px-2.5 border-r border-slate-200 font-mono bg-orange-50/20 min-w-[185px] max-w-[205px]">
                              <div className="space-y-1">
                                {/* ETA Date (Top) */}
                                <div className="flex items-center justify-between gap-1">
                                  <div className="flex items-center space-x-1 truncate">
                                    <span className="text-[10px] font-black uppercase text-orange-800 bg-orange-100/90 px-1 py-0.2 rounded shrink-0">ETA:</span>
                                    <button
                                      type="button"
                                      onClick={(e) => openStageDateInspector(e, c, 'cleared', '6. Clearance Time & Duty Date', c.eta, Boolean(c.isDelivered))}
                                      className="text-orange-950 hover:text-orange-700 underline decoration-dotted underline-offset-2 cursor-pointer font-black text-xs truncate"
                                      title="Click to inspect ETA Source, Last Checked, Last Updated & Last Changed Date"
                                    >
                                      {c.eta}
                                    </button>
                                  </div>
                                </div>
                                {/* Port Date (Middle) */}
                                <div className="flex items-center space-x-1 text-[10px] text-slate-600 truncate">
                                  <span className="text-[9.5px] font-bold text-slate-500 uppercase shrink-0">Port:</span>
                                  <button
                                    type="button"
                                    onClick={(e) => openStageDateInspector(e, c, 'sea_port', `3. ${portInfo.seaPort}`, c.portDate || '—', true)}
                                    className="font-semibold text-slate-800 hover:text-orange-900 underline decoration-dotted underline-offset-2 cursor-pointer truncate"
                                    title="Click to inspect Port Date Source, Last Checked, Last Updated & Last Changed Date"
                                  >
                                    {c.portDate || '—'}
                                  </button>
                                </div>
                                {/* Loading Date */}
                                <div className="flex items-center space-x-1 text-[10px] text-slate-500 truncate">
                                  <span className="text-[9.5px] font-bold text-slate-500 uppercase shrink-0">Load:</span>
                                  <button
                                    type="button"
                                    onClick={(e) => openStageDateInspector(e, c, 'loading', '1. Loading Date (Warehouse / Origin)', c.loadingDate || '—', true)}
                                    className="font-medium text-slate-700 hover:text-orange-900 underline decoration-dotted underline-offset-2 cursor-pointer truncate"
                                    title="Click to inspect Loading Date Source, Last Checked, Last Updated & Last Changed Date"
                                  >
                                    {c.loadingDate || '—'}
                                  </button>
                                </div>
                                {/* All 3 Day Metrics: Elapsed | Left | Total */}
                                {(c.elapsedDays !== null && c.elapsedDays !== undefined) ||
                                (c.daysRemaining !== null && c.daysRemaining !== undefined) ||
                                (c.totalTakingDays !== null && c.totalTakingDays !== undefined) ? (
                                  <div className="grid grid-cols-3 gap-1 pt-0.5 text-[9.5px] font-sans">
                                    <div
                                      className="bg-slate-100 border border-slate-200 rounded px-1 py-0.5 text-center"
                                      title="Days already spent since loading"
                                    >
                                      <div className="text-[8.5px] font-bold text-slate-500 uppercase leading-none">Spent</div>
                                      <div className="font-mono font-black text-slate-800 leading-tight mt-0.5">
                                        {c.elapsedDays !== null && c.elapsedDays !== undefined ? `${c.elapsedDays}d` : '—'}
                                      </div>
                                    </div>
                                    <div
                                      className={`border rounded px-1 py-0.5 text-center ${
                                        isDelivered
                                          ? 'bg-emerald-50 border-emerald-200'
                                          : c.daysRemaining !== null && c.daysRemaining <= 0
                                          ? 'bg-rose-50 border-rose-200'
                                          : c.daysRemaining !== null && c.daysRemaining <= 3
                                          ? 'bg-amber-50 border-amber-200'
                                          : 'bg-emerald-50 border-emerald-200'
                                      }`}
                                      title="Days remaining to reach ETA"
                                    >
                                      <div className="text-[8.5px] font-bold text-slate-500 uppercase leading-none">Left</div>
                                      <div
                                        className={`font-mono font-black leading-tight mt-0.5 ${
                                          isDelivered
                                            ? 'text-emerald-700'
                                            : c.daysRemaining !== null && c.daysRemaining <= 0
                                            ? 'text-rose-700'
                                            : c.daysRemaining !== null && c.daysRemaining <= 3
                                            ? 'text-amber-700'
                                            : 'text-emerald-700'
                                        }`}
                                      >
                                        {isDelivered
                                          ? '0d'
                                          : c.daysRemaining === null || c.daysRemaining === undefined
                                          ? '—'
                                          : c.daysRemaining <= 0
                                          ? 'Due'
                                          : `${c.daysRemaining}d`}
                                      </div>
                                    </div>
                                    <div
                                      className="bg-indigo-50 border border-indigo-200 rounded px-1 py-0.5 text-center"
                                      title="Total taking time (Load Date -> ETA)"
                                    >
                                      <div className="text-[8.5px] font-bold text-indigo-700 uppercase leading-none">Total</div>
                                      <div className="font-mono font-black text-indigo-800 leading-tight mt-0.5">
                                        {c.totalTakingDays !== null && c.totalTakingDays !== undefined ? `${c.totalTakingDays}d` : '—'}
                                      </div>
                                    </div>
                                  </div>
                                ) : null}
                              </div>
                            </td>

                            {/* 5. CARGO METRICS TRIO (Total CTN • CBM • WT) */}
                            <td className="py-2 px-2.5 border-r border-slate-200 text-right font-mono max-w-[115px]">
                              <div className="space-y-0.5">
                                <div className="text-[11px] font-black text-slate-900">
                                  {c.totalCartons} <span className="text-[9.5px] font-semibold text-slate-500">CTN</span>
                                </div>
                                <div className="text-[10px] font-semibold text-slate-700">
                                  {c.totalVolume} <span className="text-[9px] text-slate-400">CBM</span>
                                </div>
                                <div className="text-[10px] font-medium text-slate-500">
                                  {c.totalWeight || '—'} <span className="text-[9px] text-slate-400">KG</span>
                                </div>
                              </div>
                            </td>

                            {/* 6. COMPREHENSIVE ITEM RISK %, BIS & UTILIZATION ANALYSIS */}
                            <td className="py-2 px-2.5 border-r border-slate-200 min-w-[235px] max-w-[270px]">
                              {(() => {
                                const ru = c.itemRiskAndUtil || {};
                                const tot = ru.totalItems || 0;
                                return (
                                  <div className="space-y-1 text-[10px] font-mono">
                                    {/* Row 1: Safe vs Unsafe Total (Sum of Tiers Below) + BIS Req */}
                                    <div className="flex flex-wrap items-center justify-between gap-1">
                                      <span className="px-1.5 py-0.5 rounded bg-emerald-100 text-emerald-900 font-black border border-emerald-300">
                                        Safe: {ru.safePct ?? 0}% ({ru.safeCount ?? 0}/{tot})
                                      </span>
                                      <span
                                        className="px-1.5 py-0.5 rounded bg-rose-100 text-rose-900 font-black border border-rose-300"
                                        title="Unsafe Total = Moderate Risk + Risky + Very Risky"
                                      >
                                        Unsafe Total: {ru.unsafePct ?? 0}% ({ru.unsafeCount ?? 0})
                                      </span>
                                      <span
                                        className={`px-1.5 py-0.5 rounded font-black border ${
                                          (ru.bisRequiredCount ?? 0) > 0
                                            ? 'bg-purple-100 text-purple-900 border-purple-300'
                                            : 'bg-slate-100 text-slate-600 border-slate-200'
                                        }`}
                                        title="Items requiring India BIS / QCO compliance"
                                      >
                                        BIS: {ru.bisRequiredCount ?? 0} ({ru.bisRequiredPct ?? 0}%)
                                      </span>
                                    </div>

                                    {/* Row 2: Tiered Unsafe Breakdown (Moderate Risk / Risky / Very Risky) */}
                                    <div className="grid grid-cols-3 gap-1 text-[9px] text-center">
                                      <div
                                        className="px-1 py-0.5 rounded bg-amber-50 border border-amber-200 text-amber-900"
                                        title="Moderate Risk items (subset of Unsafe Total)"
                                      >
                                        Moderate: <span className="font-black">{ru.moderatePct ?? 0}%</span> ({ru.moderateCount ?? 0})
                                      </div>
                                      <div
                                        className="px-1 py-0.5 rounded bg-orange-50 border border-orange-200 text-orange-900"
                                        title="Risky items (subset of Unsafe Total)"
                                      >
                                        Risky: <span className="font-black">{ru.riskyPct ?? 0}%</span> ({ru.riskyCount ?? 0})
                                      </div>
                                      <div
                                        className="px-1 py-0.5 rounded bg-red-50 border border-red-200 text-red-900"
                                        title="Very Risky Critical items (subset of Unsafe Total)"
                                      >
                                        V.Risky: <span className="font-black">{ru.veryRiskyPct ?? 0}%</span> ({ru.veryRiskyCount ?? 0})
                                      </div>
                                    </div>

                                    {/* Row 3: Underutilized CBM % & Weight % */}
                                    <div className="flex items-center justify-between gap-1.5 bg-slate-100 rounded px-1.5 py-0.5 border border-slate-200 text-[9.5px]">
                                      <span className="text-slate-700" title={`${ru.cbmUsedPct ?? 0}% used of 68 CBM`}>
                                        Less CBM: <strong className="text-cyan-700">{ru.cbmUnderutilizedPct ?? 0}%</strong>
                                      </span>
                                      <span className="text-slate-300">|</span>
                                      <span className="text-slate-700" title={`${ru.weightUsedPct ?? 0}% used of 28,000 KG`}>
                                        Less WT: <strong className="text-amber-700">{ru.weightUnderutilizedPct ?? 0}%</strong>
                                      </span>
                                    </div>

                                    {/* Row 4: Overall Efficiency / Capacity Used % */}
                                    <div className="flex items-center justify-between gap-1 text-[9.5px] pt-0.5">
                                      <span className="font-sans font-bold text-slate-600 uppercase text-[9px]">
                                        Efficiency (Util):
                                      </span>
                                      <span
                                        className={`font-black ${
                                          (ru.overallUtilizationPct ?? 0) >= 75
                                            ? 'text-emerald-700'
                                            : (ru.overallUtilizationPct ?? 0) >= 50
                                            ? 'text-amber-700'
                                            : 'text-rose-700'
                                        }`}
                                      >
                                        {ru.overallUtilizationPct ?? 0}% Used ({ru.overallUnderutilizedPct ?? 0}% Gap)
                                      </span>
                                    </div>
                                    <div className="w-full h-1.5 bg-slate-200 rounded-full overflow-hidden">
                                      <div
                                        className={`h-full rounded-full ${
                                          (ru.overallUtilizationPct ?? 0) >= 75
                                            ? 'bg-emerald-500'
                                            : (ru.overallUtilizationPct ?? 0) >= 50
                                            ? 'bg-amber-500'
                                            : 'bg-rose-500'
                                        }`}
                                        style={{ width: `${Math.min(100, Math.max(0, ru.overallUtilizationPct ?? 0))}%` }}
                                      />
                                    </div>
                                  </div>
                                );
                              })()}
                            </td>

                            {/* 7. ACTION (Quick Modal & Full Sheet) */}
                            <td
                              className="py-2.5 px-3 text-center whitespace-nowrap"
                              onClick={(e) => e.stopPropagation()}
                            >
                              <div className="flex items-center justify-center space-x-1">
                                <button
                                  type="button"
                                  onClick={() => handleOpenDrilldown(c.container)}
                                  className="px-2 py-1 bg-orange-600 hover:bg-orange-700 text-white rounded font-bold text-[11px] shadow-xs transition inline-flex items-center space-x-1 cursor-pointer"
                                  title="View Quick Modal Cargo Sheet"
                                >
                                  <Eye className="w-3 h-3" />
                                  <span>Modal</span>
                                </button>
                                <button
                                  type="button"
                                  onClick={() => {
                                    setSelectedContainers([c.container]);
                                    setActiveTab('container_wise');
                                    setContainerViewMode('sheet');
                                    executeLoadReceipts('container', undefined, [c.container], undefined);
                                  }}
                                  className="px-2 py-1 bg-blue-600 hover:bg-blue-700 text-white rounded font-bold text-[11px] shadow-xs transition inline-flex items-center space-x-1 cursor-pointer"
                                  title="Open Full Container Sheet"
                                >
                                  <FileSpreadsheet className="w-3 h-3" />
                                  <span>Sheet</span>
                                </button>
                              </div>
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

        {/* ========================================================================= */}
        {/* TAB 2: WAREHOUSE DATE WISE VIEW (LIKE SALES HEAD - READ ONLY)            */}
        {/* ========================================================================= */}
        {activeTab === 'warehouse_date' && (
          <div className="space-y-4 animate-in fade-in">
            {/* Top Toolbar */}
            <div className="bg-white rounded-2xl shadow-xs border border-slate-200 p-4 space-y-3">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-3 border-b border-slate-200">
                <div className="flex items-center space-x-2.5">
                  <div className="w-9 h-9 rounded-xl bg-amber-100 text-amber-800 flex items-center justify-center font-bold">
                    <Warehouse className="w-5 h-5 text-amber-700" />
                  </div>
                  <div>
                    <h2 className="text-sm font-black text-slate-900 flex items-center space-x-2">
                      <span>Warehouse & Loading Date Wise View</span>
                      <span className="text-[10px] bg-slate-800 text-amber-400 font-mono px-2 py-0.5 rounded-full font-bold flex items-center gap-1">
                        <Lock className="w-2.5 h-2.5" />
                        Sales Head Mirror (View-Only)
                      </span>
                    </h2>
                    <p className="text-xs text-slate-500">
                      Operations Head can view full warehouse receipts by date exactly like Sales Head, strictly read-only.
                    </p>
                  </div>
                </div>

                <div className="flex items-center space-x-2">
                  <button
                    onClick={handleExportSheetExcel}
                    disabled={filteredReceipts.length === 0}
                    className="px-3 py-1.5 bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white rounded-lg text-xs font-bold flex items-center space-x-1.5 shadow-xs transition"
                  >
                    <Download className="w-3.5 h-3.5" />
                    <span>Export Excel</span>
                  </button>
                </div>
              </div>

              {/* Warehouse & Date Picker Controls */}
              <div className="grid grid-cols-1 lg:grid-cols-3 gap-3 items-end">
                {/* Warehouse Selector */}
                <div>
                  <label className="block text-[11px] font-bold text-slate-700 mb-1">
                    Select Warehouse(s) *
                  </label>
                  <div className="flex flex-wrap gap-1 p-1 bg-slate-50 border border-slate-300 rounded-xl min-h-[36px] items-center">
                    <button
                      type="button"
                      onClick={() => handleWarehouseToggle('ALL')}
                      className={`px-2 py-1 rounded-lg text-[11px] font-bold transition ${
                        selectedWarehouses.includes('ALL')
                          ? 'bg-amber-600 text-white shadow-xs'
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
                          className={`px-2.5 py-1 rounded-lg text-[11px] font-bold transition ${
                            isSel
                              ? 'bg-amber-600 text-white shadow-xs'
                              : 'bg-white text-slate-700 border border-slate-200 hover:bg-slate-100'
                          }`}
                        >
                          {w}
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* Calendar Date Picker */}
                <div className="lg:col-span-2">
                  <SalesDatePickerCalendar
                    selectedDates={selectedDates}
                    onChangeDates={handleDatesChange}
                    availableDates={dates}
                    warehouseName={selectedWarehouses.join(', ')}
                  />
                </div>
              </div>

              {/* Search in loaded sheet */}
              {receipts.length > 0 && (
                <div className="pt-2 flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 text-xs">
                  <div className="relative w-64">
                    <Search className="w-3.5 h-3.5 absolute left-2.5 top-2.5 text-slate-400" />
                    <input
                      type="text"
                      value={sheetSearchQuery}
                      onChange={(e) => setSheetSearchQuery(e.target.value)}
                      placeholder="Type-search in sheet..."
                      className="w-full pl-8 pr-3 py-1.5 bg-slate-50 border border-slate-300 rounded-lg text-xs font-semibold focus:ring-2 focus:ring-orange-500 focus:outline-none"
                    />
                  </div>
                  <div className="flex items-center space-x-3 text-slate-600">
                    <span>
                      Total Receipts: <strong>{sheetSummary.totalReceipts}</strong>
                    </span>
                    <span>
                      Cartons: <strong>{sheetSummary.totalCtn}</strong>
                    </span>
                    <span>
                      Volume: <strong>{sheetSummary.totalCbm} CBM</strong>
                    </span>
                    <span>
                      Weight: <strong>{sheetSummary.totalWeight} KG</strong>
                    </span>
                  </div>
                </div>
              )}
            </div>

            {/* Receipts Spreadsheet Table */}
            {loadingReceipts ? (
              <div className="bg-white rounded-2xl shadow-xs border border-slate-300 p-12 text-center text-slate-500">
                <RefreshCw className="w-8 h-8 text-orange-500 animate-spin mx-auto mb-3" />
                <p className="text-xs font-semibold">Loading Warehouse Date Cargo Records...</p>
              </div>
            ) : !hasLoadedReceiptsOnce || selectedDates.length === 0 ? (
              <div className="bg-white rounded-2xl shadow-xs border border-dashed border-slate-300 p-12 text-center">
                <div className="w-12 h-12 bg-amber-50 text-amber-700 rounded-2xl flex items-center justify-center mx-auto mb-2">
                  <Calendar className="w-6 h-6" />
                </div>
                <h3 className="text-sm font-bold text-slate-900">Select Warehouse & Date(s) to View Cargo</h3>
                <p className="text-xs text-slate-500 max-w-sm mx-auto mt-1">
                  Click on any available green date in the calendar above. Records will load instantly in view-only mode.
                </p>
              </div>
            ) : filteredReceipts.length === 0 ? (
              <div className="bg-white rounded-2xl shadow-xs border border-slate-200 p-10 text-center text-slate-500 text-xs">
                No receipts found for the selected dates and warehouse.
              </div>
            ) : (
              <div className="bg-white rounded-2xl shadow-xs border border-slate-300 overflow-hidden">
                <div className="overflow-x-auto max-h-[75vh] scrollbar-thin">
                  <table className="w-full text-left border-collapse text-xs select-text">
                    <thead className="sticky top-0 z-20 bg-[#0f5132] text-white font-semibold text-[11px] tracking-wide uppercase shadow-sm">
                      <tr>
                        <th className="py-2.5 px-2 border-r border-emerald-800 text-center w-10">#</th>
                        <th className="py-2.5 px-3 border-r border-emerald-800 whitespace-nowrap">Receipt No.</th>
                        <th className="py-2.5 px-3 border-r border-emerald-800 whitespace-nowrap">Receipt Date</th>
                        <th className="py-2.5 px-3 border-r border-emerald-800 whitespace-nowrap">Warehouse</th>
                        <th className="py-2.5 px-3 border-r border-emerald-800 whitespace-nowrap">Container No.</th>
                        <th className="py-2.5 px-3 border-r border-emerald-800 whitespace-nowrap">Loading Date</th>
                        <th className="py-2.5 px-3 border-r border-emerald-800 whitespace-nowrap bg-[#0d452b] text-emerald-200">
                          ETA
                        </th>
                        <th className="py-2.5 px-3 border-r border-emerald-800 whitespace-nowrap">Marks (Marka)</th>
                        <th className="py-2.5 px-3 border-r border-emerald-800 min-w-[160px]">Item Name</th>
                        <th className="py-2.5 px-3 border-r border-emerald-800 text-right whitespace-nowrap">CBM</th>
                        <th className="py-2.5 px-3 border-r border-emerald-800 text-right whitespace-nowrap">Weight (KG)</th>
                        <th className="py-2.5 px-3 border-r border-emerald-800 text-right whitespace-nowrap bg-[#0d452b] text-amber-300 font-bold">
                          KGS/CBM
                        </th>
                        <th className="py-2.5 px-3 border-r border-emerald-800 text-right whitespace-nowrap font-bold">CTN</th>
                        <th className="py-2.5 px-3 border-r border-emerald-800 bg-[#0d452b] text-slate-300 whitespace-nowrap">
                          Rate (View Only 🔒)
                        </th>
                        <th className="py-2.5 px-3 border-r border-emerald-800 bg-[#0d452b] text-slate-300 whitespace-nowrap">
                          Sales Person (🔒)
                        </th>
                        <th className="py-2.5 px-3 border-r border-emerald-800 whitespace-nowrap text-center">Status</th>
                        <th className="py-2.5 px-3 whitespace-nowrap text-slate-300 bg-[#0d452b]">Remarks (🔒)</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-200">
                      {filteredReceipts.map((row, idx) => {
                        const cbmVal = parseMetricNumber(row.volume);
                        const wtVal = parseMetricNumber(row.weight);
                        const kgsPerCbm = cbmVal > 0 ? (wtVal / cbmVal).toFixed(1) : '—';

                        return (
                          <tr
                            key={row.receipt}
                            className={`transition hover:bg-emerald-50/40 ${
                              idx % 2 === 0 ? 'bg-white' : 'bg-slate-50/50'
                            }`}
                          >
                            <td className="py-2 px-2 border-r border-slate-200 text-center text-slate-400 font-mono text-[11px] bg-slate-100/50">
                              {idx + 1}
                            </td>
                            <td className="py-2 px-3 border-r border-slate-200 font-mono font-bold text-slate-900 whitespace-nowrap">
                              {row.receipt}
                            </td>
                            <td className="py-2 px-3 border-r border-slate-200 text-slate-700 whitespace-nowrap">
                              {row.date || 'N/A'}
                            </td>
                            <td className="py-2 px-3 border-r border-slate-200 text-slate-800 font-medium whitespace-nowrap">
                              {row.warehouse}
                            </td>
                            <td className="py-2 px-3 border-r border-slate-200 font-mono font-bold text-blue-700 whitespace-nowrap">
                              {row.container ? (
                                <BoeHoverQuestionBadge container={row.container} containerNumber={row.containerNumber}>
                                  <span className="inline-flex items-center gap-1">
                                    <span>{row.container}</span>
                                    <SundayKiteCodeBadge code={encodeSundayKiteContainer(row.container)} showPill className="text-[10.5px]" />
                                  </span>
                                </BoeHoverQuestionBadge>
                              ) : (
                                '—'
                              )}
                            </td>
                            <td className="py-2 px-3 border-r border-slate-200 font-mono text-slate-600 whitespace-nowrap">
                              {row.loadingDate || '—'}
                            </td>
                            <td className="py-2 px-3 border-r border-slate-200 font-mono text-emerald-700 font-bold whitespace-nowrap">
                              {row.eta || 'Pending'}
                            </td>
                            <td className="py-2 px-3 border-r border-slate-200 font-bold text-slate-900 whitespace-nowrap">
                              {row.mainMarka || row.subMarka || '—'}
                            </td>
                            <td className="py-2 px-3 border-r border-slate-200 text-slate-800 min-w-[160px]">
                              {row.commodity || '—'}
                            </td>
                            <td className="py-2 px-3 border-r border-slate-200 text-right font-mono font-bold text-slate-900 whitespace-nowrap">
                              {row.volume || '0'}
                            </td>
                            <td className="py-2 px-3 border-r border-slate-200 text-right font-mono text-slate-800 whitespace-nowrap">
                              {row.weight || '0'}
                            </td>
                            <td className="py-2 px-3 border-r border-slate-200 text-right font-mono font-bold text-amber-700 whitespace-nowrap">
                              {kgsPerCbm}
                            </td>
                            <td className="py-2 px-3 border-r border-slate-200 text-right font-mono font-black text-slate-900 whitespace-nowrap">
                              {row.quantity || 0}
                            </td>
                            {/* Rate (View Only) */}
                            <td className="py-2 px-3 border-r border-slate-200 font-mono font-bold text-slate-700 whitespace-nowrap bg-slate-50/50">
                              {row.rate ? `₹${row.rate}` : '—'}
                            </td>
                            {/* Sales Person (View Only) */}
                            <td className="py-2 px-3 border-r border-slate-200 text-slate-700 whitespace-nowrap bg-slate-50/50">
                              {row.salesPerson || '—'}
                            </td>
                            {/* Status */}
                            <td className="py-2 px-3 border-r border-slate-200 text-center whitespace-nowrap">
                              <span className="inline-flex px-2 py-0.5 rounded text-[10px] font-bold bg-slate-100 text-slate-800 border border-slate-200">
                                {row.salesStatus || row.status || 'Pending'}
                              </span>
                            </td>
                            {/* Remarks & Sales Head Compliance Tags (View-Only) */}
                            <td className="py-2 px-3 text-slate-600 text-xs min-w-[240px] bg-slate-50/50">
                              {renderReadOnlySalesTags(row)}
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

        {/* ========================================================================= */}
        {/* TAB 3: CONTAINER WISE DATA (LIKE SALES HEAD - READ ONLY)                 */}
        {/* ========================================================================= */}
        {activeTab === 'container_wise' && (
          <div className="space-y-4 animate-in fade-in">
            {/* Top Container Selector Bar */}
            <div className="bg-white rounded-2xl shadow-xs border border-slate-200 p-4 space-y-3">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-3 border-b border-slate-200">
                <div className="flex items-center space-x-2.5">
                  <div className="w-9 h-9 rounded-xl bg-blue-100 text-blue-800 flex items-center justify-center font-bold">
                    <Boxes className="w-5 h-5 text-blue-700" />
                  </div>
                  <div>
                    <h2 className="text-sm font-black text-slate-900 flex items-center space-x-2">
                      <span>Container Wise Cargo Sheet</span>
                      <span className="text-[10px] bg-slate-800 text-blue-300 font-mono px-2 py-0.5 rounded-full font-bold flex items-center gap-1">
                        <Lock className="w-2.5 h-2.5" />
                        Sales Head Mirror (View-Only)
                      </span>
                    </h2>
                    <p className="text-xs text-slate-500">
                      Search and select any container to inspect all shipments packed inside, strictly view-only.
                    </p>
                  </div>
                </div>

                <div className="flex items-center space-x-2">
                  <button
                    onClick={handleExportSheetExcel}
                    disabled={filteredReceipts.length === 0}
                    className="px-3 py-1.5 bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white rounded-lg text-xs font-bold flex items-center space-x-1.5 shadow-xs transition"
                  >
                    <Download className="w-3.5 h-3.5" />
                    <span>Export Excel</span>
                  </button>
                </div>
              </div>

              {/* Type-Searchable Multi-Container Selector */}
              <div>
                <SearchableContainerSelect
                  containers={containersOptions}
                  selectedContainers={selectedContainers}
                  onChangeContainers={handleContainersChange}
                />
              </div>

              {/* Search in loaded container sheet */}
              {receipts.length > 0 && (
                <div className="pt-2 flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 text-xs">
                  <div className="relative w-64">
                    <Search className="w-3.5 h-3.5 absolute left-2.5 top-2.5 text-slate-400" />
                    <input
                      type="text"
                      value={sheetSearchQuery}
                      onChange={(e) => setSheetSearchQuery(e.target.value)}
                      placeholder="Type-search in sheet..."
                      className="w-full pl-8 pr-3 py-1.5 bg-slate-50 border border-slate-300 rounded-lg text-xs font-semibold focus:ring-2 focus:ring-orange-500 focus:outline-none"
                    />
                  </div>
                  <div className="flex items-center space-x-3 text-slate-600">
                    <span>
                      Total Receipts: <strong>{sheetSummary.totalReceipts}</strong>
                    </span>
                    <span>
                      Cartons: <strong>{sheetSummary.totalCtn}</strong>
                    </span>
                    <span>
                      Volume: <strong>{sheetSummary.totalCbm} CBM</strong>
                    </span>
                    <span>
                      Weight: <strong>{sheetSummary.totalWeight} KG</strong>
                    </span>
                  </div>
                </div>
              )}
            </div>

            {/* Container Directory vs Loaded Sheet View */}
            {containerViewMode === 'directory' || selectedContainers.length === 0 ? (
              <div className="bg-white rounded-2xl shadow-xs border border-slate-300 overflow-hidden space-y-3 p-4 animate-in fade-in">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-3 border-b border-slate-200">
                  <div className="flex items-center space-x-2.5">
                    <div className="w-9 h-9 rounded-xl bg-blue-100 text-blue-800 flex items-center justify-center font-bold">
                      <Boxes className="w-5 h-5 text-blue-700" />
                    </div>
                    <div>
                      <h3 className="font-bold text-sm text-slate-900 flex items-center space-x-2">
                        <span>Operations Container Directory</span>
                        <span className="text-[11px] bg-blue-100 text-blue-800 px-2 py-0.5 rounded-full font-mono font-bold">
                          {containersOptions.length} Containers Available
                        </span>
                      </h3>
                      <p className="text-[11px] text-slate-500">
                        Check multiple boxes to select one or more containers at one time, then click &quot;Open Selected Sheet&quot;.
                      </p>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <div className="relative w-64">
                      <Search className="w-3.5 h-3.5 absolute left-2.5 top-2.5 text-slate-400" />
                      <input
                        type="text"
                        value={containerDirectorySearch}
                        onChange={(e) => setContainerDirectorySearch(e.target.value)}
                        placeholder="Search Container, Carrier No, Port, ETA..."
                        className="w-full pl-8 pr-3 py-1.5 bg-slate-50 border border-slate-300 rounded-lg text-xs font-semibold focus:ring-2 focus:ring-blue-500 focus:outline-none"
                      />
                      {containerDirectorySearch && (
                        <button
                          onClick={() => setContainerDirectorySearch('')}
                          className="absolute right-2.5 top-2.5 text-slate-400 hover:text-slate-600"
                        >
                          <X className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </div>

                    {selectedContainers.length > 0 && (
                      <button
                        onClick={() => {
                          setContainerViewMode('sheet');
                          executeLoadReceipts('container', undefined, selectedContainers, undefined);
                        }}
                        className="px-3.5 py-1.5 bg-blue-600 hover:bg-blue-700 text-white rounded-lg text-xs font-bold shadow-xs transition flex items-center space-x-1.5 shrink-0 cursor-pointer"
                      >
                        <FileSpreadsheet className="w-3.5 h-3.5" />
                        <span>Open Selected Sheet ({selectedContainers.length})</span>
                      </button>
                    )}
                  </div>
                </div>

                {/* Directory Table */}
                <div className="overflow-x-auto max-h-[66vh] scrollbar-thin border border-slate-200 rounded-xl">
                  <table className="w-full text-left border-collapse text-xs select-text">
                    <thead className="sticky top-0 z-10 bg-slate-900 text-white font-semibold text-[11px] uppercase tracking-wider">
                      <tr>
                        <th className="py-2.5 px-3 border-r border-slate-800 text-center w-12">
                          <input
                            type="checkbox"
                            checked={
                              filteredContainersOptions.length > 0 &&
                              selectedContainers.length === filteredContainersOptions.length
                            }
                            onChange={() => {
                              if (
                                selectedContainers.length === filteredContainersOptions.length &&
                                filteredContainersOptions.length > 0
                              ) {
                                handleContainersChange([]);
                              } else {
                                handleContainersChange(filteredContainersOptions.map((c) => c.container));
                              }
                            }}
                            className="rounded text-blue-600 focus:ring-blue-500 h-3.5 w-3.5 cursor-pointer"
                            title="Select / Deselect All Filtered Containers"
                          />
                        </th>
                        <th className="py-2.5 px-3 border-r border-slate-800 whitespace-nowrap bg-slate-950 font-bold text-blue-300">
                          CONTAINER NO.
                        </th>
                        <th className="py-2.5 px-3 border-r border-slate-800 whitespace-nowrap">CARRIER CONTAINER NO.</th>
                        <th className="py-2.5 px-3 border-r border-slate-800 whitespace-nowrap">ETA</th>
                        <th className="py-2.5 px-3 border-r border-slate-800 whitespace-nowrap">LOADING DATE</th>
                        <th className="py-2.5 px-3 border-r border-slate-800 whitespace-nowrap">WAREHOUSE / PORT</th>
                        <th className="py-2.5 px-3 border-r border-slate-800 whitespace-nowrap">PORT DATE</th>
                        <th className="py-2.5 px-3 border-r border-slate-800 whitespace-nowrap">STATUS</th>
                        <th className="py-2.5 px-3 border-r border-slate-800 text-right whitespace-nowrap">TOTAL CTN</th>
                        <th className="py-2.5 px-3 text-center whitespace-nowrap bg-slate-950">ACTION</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-200">
                      {filteredContainersOptions.length === 0 ? (
                        <tr>
                          <td colSpan={10} className="py-8 text-center text-slate-500 text-xs">
                            No containers found matching &quot;{containerDirectorySearch}&quot;.
                          </td>
                        </tr>
                      ) : (
                        filteredContainersOptions.map((c, idx) => {
                          const isSelected = selectedContainers.includes(c.container);
                          return (
                            <tr
                              key={c.container}
                              onClick={() => handleSelectContainerRow(c.container)}
                              className={`cursor-pointer transition hover:bg-blue-50/70 ${
                                isSelected
                                  ? 'bg-blue-50/90 font-semibold'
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
                                  className="rounded text-blue-600 focus:ring-blue-500 h-4 w-4 cursor-pointer"
                                />
                              </td>
                              <td className="py-2 px-3 border-r border-slate-200 font-mono font-bold text-blue-800 whitespace-nowrap">
                                <BoeHoverQuestionBadge container={c.container} containerNumber={c.containerNumber}>
                                  <span className="inline-flex items-center gap-1.5">
                                    <span>{c.container}</span>
                                    <SundayKiteCodeBadge code={encodeSundayKiteContainer(c.container)} showPill className="text-[11px]" />
                                  </span>
                                </BoeHoverQuestionBadge>
                              </td>
                              <td className="py-2 px-3 border-r border-slate-200 font-mono text-slate-700 whitespace-nowrap">
                                {c.containerNumber || '—'}
                              </td>
                              <td className="py-2 px-3 border-r border-slate-200 font-mono text-orange-700 whitespace-nowrap font-bold">
                                {c.eta || 'Pending'}
                              </td>
                              <td className="py-2 px-3 border-r border-slate-200 font-mono text-slate-600 whitespace-nowrap">
                                {c.loadingDate || '—'}
                              </td>
                              <td className="py-2 px-3 border-r border-slate-200 text-slate-800 whitespace-nowrap">
                                {c.portName || c.warehouse || '—'}
                              </td>
                              <td className="py-2 px-3 border-r border-slate-200 font-mono text-slate-600 whitespace-nowrap">
                                {c.portDate || '—'}
                              </td>
                              <td className="py-2 px-3 border-r border-slate-200 whitespace-nowrap">
                                <span className="text-[10px] px-2 py-0.5 rounded font-bold bg-slate-100 text-slate-700 border border-slate-200">
                                  {c.planStatus || 'Active'}
                                </span>
                              </td>
                              <td className="py-2 px-3 border-r border-slate-200 text-right font-mono font-bold text-slate-900 whitespace-nowrap">
                                {c.totalQuantity || 0}
                              </td>
                              <td
                                className="py-2 px-3 text-center whitespace-nowrap"
                                onClick={(e) => e.stopPropagation()}
                              >
                                <button
                                  type="button"
                                  onClick={() => handleOpenSingleContainer(c.container)}
                                  className="px-2.5 py-1 bg-blue-600 hover:bg-blue-700 text-white rounded font-bold text-[11px] shadow-2xs transition inline-flex items-center space-x-1 cursor-pointer"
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
            ) : loadingReceipts ? (
              <div className="bg-white rounded-2xl shadow-xs border border-slate-300 p-12 text-center text-slate-500">
                <RefreshCw className="w-8 h-8 text-orange-500 animate-spin mx-auto mb-3" />
                <p className="text-xs font-semibold">Loading Container Cargo Sheet...</p>
              </div>
            ) : filteredReceipts.length === 0 ? (
              <div className="bg-white rounded-2xl shadow-xs border border-slate-200 p-10 text-center text-slate-500 text-xs">
                No items found inside the selected container(s).
                <div className="mt-3">
                  <button
                    onClick={() => setContainerViewMode('directory')}
                    className="px-3 py-1.5 bg-blue-600 text-white text-xs font-bold rounded-lg shadow-sm"
                  >
                    ← Back to Container Directory
                  </button>
                </div>
              </div>
            ) : (
              <div className="bg-white rounded-2xl shadow-xs border border-slate-300 overflow-hidden space-y-2">
                {/* Active Container Sheet Toolbar */}
                <div className="bg-blue-50/80 border-b border-blue-200 px-4 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs">
                  <div className="flex items-center space-x-2">
                    <span className="font-bold text-blue-950">Active Container(s):</span>
                    <div className="flex flex-wrap gap-1">
                      {selectedContainers.map((cName) => (
                        <span
                          key={cName}
                          className="bg-white text-blue-900 border border-blue-300 px-2 py-0.5 rounded font-mono font-bold text-[11px] shadow-2xs flex items-center space-x-1"
                        >
                          <span>{cName}</span>
                          <SundayKiteCodeBadge code={encodeSundayKiteContainer(cName)} showPill className="text-[10px]" />
                          <button
                            type="button"
                            onClick={() => handleSelectContainerRow(cName)}
                            className="hover:text-rose-600 text-slate-400"
                            title={`Remove ${cName}`}
                          >
                            <X className="w-3 h-3" />
                          </button>
                        </span>
                      ))}
                    </div>
                    <span className="text-slate-500 text-[11px]">
                      ({receipts.length} items loaded across {selectedContainers.length} container{selectedContainers.length > 1 ? 's' : ''})
                    </span>
                  </div>

                  <button
                    onClick={() => setContainerViewMode('directory')}
                    className="px-3 py-1 bg-white hover:bg-blue-100 text-blue-800 border border-blue-300 rounded-lg font-semibold text-xs transition flex items-center space-x-1.5 shadow-2xs cursor-pointer"
                  >
                    <Boxes className="w-3.5 h-3.5 text-blue-600" />
                    <span>📋 View Container Directory Table</span>
                  </button>
                </div>
                <div className="overflow-x-auto max-h-[75vh] scrollbar-thin">
                  <table className="w-full text-left border-collapse text-xs select-text">
                    <thead className="sticky top-0 z-20 bg-[#0f5132] text-white font-semibold text-[11px] tracking-wide uppercase shadow-sm">
                      <tr>
                        <th className="py-2.5 px-2 border-r border-emerald-800 text-center w-10">#</th>
                        <th className="py-2.5 px-3 border-r border-emerald-800 whitespace-nowrap">Receipt No.</th>
                        <th className="py-2.5 px-3 border-r border-emerald-800 whitespace-nowrap">Warehouse</th>
                        <th className="py-2.5 px-3 border-r border-emerald-800 whitespace-nowrap">Container No.</th>
                        <th className="py-2.5 px-3 border-r border-emerald-800 whitespace-nowrap">Loading Date</th>
                        <th className="py-2.5 px-3 border-r border-emerald-800 whitespace-nowrap bg-[#0d452b] text-emerald-200">
                          ETA
                        </th>
                        <th className="py-2.5 px-3 border-r border-emerald-800 whitespace-nowrap">Marks (Marka)</th>
                        <th className="py-2.5 px-3 border-r border-emerald-800 min-w-[160px]">Item Name</th>
                        <th className="py-2.5 px-3 border-r border-emerald-800 text-right whitespace-nowrap">CBM</th>
                        <th className="py-2.5 px-3 border-r border-emerald-800 text-right whitespace-nowrap">Weight (KG)</th>
                        <th className="py-2.5 px-3 border-r border-emerald-800 text-right whitespace-nowrap font-bold">CTN</th>
                        <th className="py-2.5 px-3 border-r border-emerald-800 bg-[#0d452b] text-slate-300 whitespace-nowrap">
                          Rate (🔒)
                        </th>
                        <th className="py-2.5 px-3 border-r border-emerald-800 bg-[#0d452b] text-slate-300 whitespace-nowrap">
                          Sales Person (🔒)
                        </th>
                        <th className="py-2.5 px-3 border-r border-emerald-800 whitespace-nowrap text-center">Status</th>
                        <th className="py-2.5 px-3 whitespace-nowrap text-slate-300 bg-[#0d452b]">Remarks (🔒)</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-200">
                      {filteredReceipts.map((row, idx) => (
                        <tr
                          key={row.receipt}
                          className={`transition hover:bg-emerald-50/40 ${
                            idx % 2 === 0 ? 'bg-white' : 'bg-slate-50/50'
                          }`}
                        >
                          <td className="py-2 px-2 border-r border-slate-200 text-center text-slate-400 font-mono text-[11px] bg-slate-100/50">
                            {idx + 1}
                          </td>
                          <td className="py-2 px-3 border-r border-slate-200 font-mono font-bold text-slate-900 whitespace-nowrap">
                            {row.receipt}
                          </td>
                          <td className="py-2 px-3 border-r border-slate-200 text-slate-800 font-medium whitespace-nowrap">
                            {row.warehouse}
                          </td>
                          <td className="py-2 px-3 border-r border-slate-200 font-mono font-bold text-blue-700 whitespace-nowrap">
                            {row.container || '—'}
                          </td>
                          <td className="py-2 px-3 border-r border-slate-200 font-mono text-slate-600 whitespace-nowrap">
                            {row.loadingDate || '—'}
                          </td>
                          <td className="py-2 px-3 border-r border-slate-200 font-mono text-emerald-700 font-bold whitespace-nowrap">
                            {row.eta || 'Pending'}
                          </td>
                          <td className="py-2 px-3 border-r border-slate-200 font-bold text-slate-900 whitespace-nowrap">
                            {row.mainMarka || row.subMarka || '—'}
                          </td>
                          <td className="py-2 px-3 border-r border-slate-200 text-slate-800 min-w-[160px]">
                            {row.commodity || '—'}
                          </td>
                          <td className="py-2 px-3 border-r border-slate-200 text-right font-mono font-bold text-slate-900 whitespace-nowrap">
                            {row.volume || '0'}
                          </td>
                          <td className="py-2 px-3 border-r border-slate-200 text-right font-mono text-slate-800 whitespace-nowrap">
                            {row.weight || '0'}
                          </td>
                          <td className="py-2 px-3 border-r border-slate-200 text-right font-mono font-black text-slate-900 whitespace-nowrap">
                            {row.quantity || 0}
                          </td>
                          <td className="py-2 px-3 border-r border-slate-200 font-mono font-bold text-slate-700 whitespace-nowrap bg-slate-50/50">
                            {row.rate ? `₹${row.rate}` : '—'}
                          </td>
                          <td className="py-2 px-3 border-r border-slate-200 text-slate-700 whitespace-nowrap bg-slate-50/50">
                            {row.salesPerson || '—'}
                          </td>
                          <td className="py-2 px-3 border-r border-slate-200 text-center whitespace-nowrap">
                            <span className="inline-flex px-2 py-0.5 rounded text-[10px] font-bold bg-slate-100 text-slate-800 border border-slate-200">
                              {row.salesStatus || row.status || 'Pending'}
                            </span>
                          </td>
                          <td className="py-2 px-3 text-slate-600 text-xs min-w-[240px] bg-slate-50/50">
                            {renderReadOnlySalesTags(row)}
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

        {/* ========================================================================= */}
        {/* TAB 4: MARKA WISE VIEW (LIKE SALES HEAD - READ ONLY)                     */}
        {/* ========================================================================= */}
        {activeTab === 'marka_wise' && (
          <div className="space-y-4 animate-in fade-in">
            {/* Top Toolbar */}
            <div className="bg-white rounded-2xl shadow-xs border border-slate-200 p-4 space-y-3">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-3 border-b border-slate-200">
                <div className="flex items-center space-x-2.5">
                  <div className="w-9 h-9 rounded-xl bg-purple-100 text-purple-800 flex items-center justify-center font-bold">
                    <Tag className="w-5 h-5 text-purple-700" />
                  </div>
                  <div>
                    <h2 className="text-sm font-black text-slate-900 flex items-center space-x-2">
                      <span>Marka Wise Cargo Sheet</span>
                      <span className="text-[10px] bg-slate-800 text-purple-300 font-mono px-2 py-0.5 rounded-full font-bold flex items-center gap-1">
                        <Lock className="w-2.5 h-2.5" />
                        Sales Head Mirror (View-Only)
                      </span>
                    </h2>
                    <p className="text-xs text-slate-500">
                      Search any Shipping Mark (Marka) across all containers and warehouses, strictly view-only.
                    </p>
                  </div>
                </div>

                <div className="flex items-center space-x-2">
                  <button
                    onClick={handleExportSheetExcel}
                    disabled={filteredReceipts.length === 0}
                    className="px-3 py-1.5 bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white rounded-lg text-xs font-bold flex items-center space-x-1.5 shadow-xs transition"
                  >
                    <Download className="w-3.5 h-3.5" />
                    <span>Export Excel</span>
                  </button>
                </div>
              </div>

              {/* Marka Input & Quick Suggestion Chips */}
              <div className="space-y-2">
                <div className="flex items-center space-x-2">
                  <div className="relative flex-1">
                    <Tag className="w-4 h-4 absolute left-3 top-2.5 text-slate-400" />
                    <input
                      type="text"
                      value={markaQuery}
                      onChange={(e) => setMarkaQuery(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          executeLoadReceipts('marka');
                        }
                      }}
                      placeholder="Type Shipping Mark (e.g. VIP, SHANTI, RK, GUANGZHOU)..."
                      className="w-full pl-9 pr-3 py-1.5 bg-slate-50 border border-slate-300 rounded-xl text-xs font-bold text-purple-900 focus:ring-2 focus:ring-purple-500 focus:outline-none"
                    />
                  </div>
                  <button
                    onClick={() => executeLoadReceipts('marka')}
                    className="px-4 py-1.5 bg-purple-600 hover:bg-purple-700 text-white rounded-xl text-xs font-bold shadow-xs transition shrink-0 cursor-pointer"
                  >
                    Load Marka Cargo
                  </button>
                </div>

                {/* Popular Marka Suggestion Chips */}
                {markas.length > 0 && (
                  <div className="flex flex-wrap items-center gap-1">
                    <span className="text-[10px] font-bold text-slate-500 mr-1">Quick Select:</span>
                    {markas.slice(0, 15).map((m) => {
                      const isSel = markaQuery.split(',').map((s) => s.trim()).includes(m);
                      return (
                        <button
                          key={m}
                          type="button"
                          onClick={() => handleToggleMarka(m)}
                          className={`px-2 py-0.5 rounded text-[11px] font-bold transition ${
                            isSel
                              ? 'bg-purple-600 text-white shadow-2xs'
                              : 'bg-slate-100 text-slate-700 border border-slate-200 hover:bg-purple-50'
                          }`}
                        >
                          {m}
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>

              {/* Search in loaded marka sheet */}
              {receipts.length > 0 && (
                <div className="pt-2 flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 text-xs">
                  <div className="relative w-64">
                    <Search className="w-3.5 h-3.5 absolute left-2.5 top-2.5 text-slate-400" />
                    <input
                      type="text"
                      value={sheetSearchQuery}
                      onChange={(e) => setSheetSearchQuery(e.target.value)}
                      placeholder="Type-search in sheet..."
                      className="w-full pl-8 pr-3 py-1.5 bg-slate-50 border border-slate-300 rounded-lg text-xs font-semibold focus:ring-2 focus:ring-orange-500 focus:outline-none"
                    />
                  </div>
                  <div className="flex items-center space-x-3 text-slate-600">
                    <span>
                      Total Receipts: <strong>{sheetSummary.totalReceipts}</strong>
                    </span>
                    <span>
                      Cartons: <strong>{sheetSummary.totalCtn}</strong>
                    </span>
                    <span>
                      Volume: <strong>{sheetSummary.totalCbm} CBM</strong>
                    </span>
                    <span>
                      Weight: <strong>{sheetSummary.totalWeight} KG</strong>
                    </span>
                  </div>
                </div>
              )}
            </div>

            {/* Marka Sheet Display */}
            {loadingReceipts ? (
              <div className="bg-white rounded-2xl shadow-xs border border-slate-300 p-12 text-center text-slate-500">
                <RefreshCw className="w-8 h-8 text-orange-500 animate-spin mx-auto mb-3" />
                <p className="text-xs font-semibold">Loading Marka Cargo Records...</p>
              </div>
            ) : !markaQuery.trim() ? (
              <div className="bg-white rounded-2xl shadow-xs border border-dashed border-slate-300 p-12 text-center">
                <div className="w-12 h-12 bg-purple-50 text-purple-700 rounded-2xl flex items-center justify-center mx-auto mb-2">
                  <Tag className="w-6 h-6" />
                </div>
                <h3 className="text-sm font-bold text-slate-900">Enter a Shipping Mark (Marka) Above</h3>
                <p className="text-xs text-slate-500 max-w-sm mx-auto mt-1">
                  Type a marka or click any suggested chip to retrieve all shipments for that marka across containers and warehouses.
                </p>
              </div>
            ) : filteredReceipts.length === 0 ? (
              <div className="bg-white rounded-2xl shadow-xs border border-slate-200 p-10 text-center text-slate-500 text-xs">
                No shipments found matching Marka &quot;{markaQuery}&quot;.
              </div>
            ) : (
              <div className="bg-white rounded-2xl shadow-xs border border-slate-300 overflow-hidden">
                <div className="overflow-x-auto max-h-[75vh] scrollbar-thin">
                  <table className="w-full text-left border-collapse text-xs select-text">
                    <thead className="sticky top-0 z-20 bg-[#0f5132] text-white font-semibold text-[11px] tracking-wide uppercase shadow-sm">
                      <tr>
                        <th className="py-2.5 px-2 border-r border-emerald-800 text-center w-10">#</th>
                        <th className="py-2.5 px-3 border-r border-emerald-800 whitespace-nowrap">Receipt No.</th>
                        <th className="py-2.5 px-3 border-r border-emerald-800 whitespace-nowrap">Warehouse</th>
                        <th className="py-2.5 px-3 border-r border-emerald-800 whitespace-nowrap">Container No.</th>
                        <th className="py-2.5 px-3 border-r border-emerald-800 whitespace-nowrap">Loading Date</th>
                        <th className="py-2.5 px-3 border-r border-emerald-800 whitespace-nowrap bg-[#0d452b] text-emerald-200">
                          ETA
                        </th>
                        <th className="py-2.5 px-3 border-r border-emerald-800 whitespace-nowrap bg-purple-950 text-purple-200 font-bold">
                          Marks (Marka)
                        </th>
                        <th className="py-2.5 px-3 border-r border-emerald-800 min-w-[160px]">Item Name</th>
                        <th className="py-2.5 px-3 border-r border-emerald-800 text-right whitespace-nowrap">CBM</th>
                        <th className="py-2.5 px-3 border-r border-emerald-800 text-right whitespace-nowrap">Weight (KG)</th>
                        <th className="py-2.5 px-3 border-r border-emerald-800 text-right whitespace-nowrap font-bold">CTN</th>
                        <th className="py-2.5 px-3 border-r border-emerald-800 bg-[#0d452b] text-slate-300 whitespace-nowrap">
                          Rate (🔒)
                        </th>
                        <th className="py-2.5 px-3 border-r border-emerald-800 bg-[#0d452b] text-slate-300 whitespace-nowrap">
                          Sales Person (🔒)
                        </th>
                        <th className="py-2.5 px-3 border-r border-emerald-800 whitespace-nowrap text-center">Status</th>
                        <th className="py-2.5 px-3 whitespace-nowrap text-slate-300 bg-[#0d452b]">Remarks (🔒)</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-200">
                      {filteredReceipts.map((row, idx) => (
                        <tr
                          key={row.receipt}
                          className={`transition hover:bg-emerald-50/40 ${
                            idx % 2 === 0 ? 'bg-white' : 'bg-slate-50/50'
                          }`}
                        >
                          <td className="py-2 px-2 border-r border-slate-200 text-center text-slate-400 font-mono text-[11px] bg-slate-100/50">
                            {idx + 1}
                          </td>
                          <td className="py-2 px-3 border-r border-slate-200 font-mono font-bold text-slate-900 whitespace-nowrap">
                            {row.receipt}
                          </td>
                          <td className="py-2 px-3 border-r border-slate-200 text-slate-800 font-medium whitespace-nowrap">
                            {row.warehouse}
                          </td>
                          <td className="py-2 px-3 border-r border-slate-200 font-mono font-bold text-blue-700 whitespace-nowrap">
                            {row.container || '—'}
                          </td>
                          <td className="py-2 px-3 border-r border-slate-200 font-mono text-slate-600 whitespace-nowrap">
                            {row.loadingDate || '—'}
                          </td>
                          <td className="py-2 px-3 border-r border-slate-200 font-mono text-emerald-700 font-bold whitespace-nowrap">
                            {row.eta || 'Pending'}
                          </td>
                          <td className="py-2 px-3 border-r border-slate-200 font-black text-purple-900 whitespace-nowrap bg-purple-50/40">
                            {row.mainMarka || row.subMarka || '—'}
                          </td>
                          <td className="py-2 px-3 border-r border-slate-200 text-slate-800 min-w-[160px]">
                            {row.commodity || '—'}
                          </td>
                          <td className="py-2 px-3 border-r border-slate-200 text-right font-mono font-bold text-slate-900 whitespace-nowrap">
                            {row.volume || '0'}
                          </td>
                          <td className="py-2 px-3 border-r border-slate-200 text-right font-mono text-slate-800 whitespace-nowrap">
                            {row.weight || '0'}
                          </td>
                          <td className="py-2 px-3 border-r border-slate-200 text-right font-mono font-black text-slate-900 whitespace-nowrap">
                            {row.quantity || 0}
                          </td>
                          <td className="py-2 px-3 border-r border-slate-200 font-mono font-bold text-slate-700 whitespace-nowrap bg-slate-50/50">
                            {row.rate ? `₹${row.rate}` : '—'}
                          </td>
                          <td className="py-2 px-3 border-r border-slate-200 text-slate-700 whitespace-nowrap bg-slate-50/50">
                            {row.salesPerson || '—'}
                          </td>
                          <td className="py-2 px-3 border-r border-slate-200 text-center whitespace-nowrap">
                            <span className="inline-flex px-2 py-0.5 rounded text-[10px] font-bold bg-slate-100 text-slate-800 border border-slate-200">
                              {row.salesStatus || row.status || 'Pending'}
                            </span>
                          </td>
                          <td className="py-2 px-3 text-slate-600 text-xs min-w-[240px] bg-slate-50/50">
                            {renderReadOnlySalesTags(row)}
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

        {/* ========================================================================= */}
        {/* TAB 5: PUBLIC LINK RECEIPT LOOKUP & CUSTOMER QUERIES                     */}
        {/* ========================================================================= */}
        {activeTab === 'public_queries' && (
          <div className="space-y-4 animate-in fade-in">
            {/* Sub-navigation bar */}
            <div className="bg-white rounded-2xl shadow-xs border border-slate-200 p-3 flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center space-x-2">
                <button
                  onClick={() => setPublicQuerySubTab('lookup')}
                  className={`px-3.5 py-1.5 rounded-xl text-xs font-bold transition flex items-center space-x-1.5 ${
                    publicQuerySubTab === 'lookup'
                      ? 'bg-orange-600 text-white shadow-xs'
                      : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
                  }`}
                >
                  <Search className="w-3.5 h-3.5" />
                  <span>Query Receipt by Public Link</span>
                </button>
                <button
                  onClick={() => setPublicQuerySubTab('manager')}
                  className={`px-3.5 py-1.5 rounded-xl text-xs font-bold transition flex items-center space-x-1.5 ${
                    publicQuerySubTab === 'manager'
                      ? 'bg-orange-600 text-white shadow-xs'
                      : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
                  }`}
                >
                  <MessageSquare className="w-3.5 h-3.5" />
                  <span>Customer Questions Feed ({pendingQueriesCount} Pending)</span>
                </button>
              </div>

              <div className="text-xs text-slate-500 flex items-center space-x-1">
                <Info className="w-3.5 h-3.5 text-blue-500 shrink-0" />
                <span>
                  Query any receipt to get its customer public link, live status, and party inquiries.
                </span>
              </div>
            </div>

            {publicQuerySubTab === 'manager' ? (
              <CustomerQueriesManager currentUser={currentUser} standalone={true} />
            ) : (
              <div className="space-y-4">
                {/* Search Bar Card */}
                <div className="bg-white rounded-2xl shadow-xs border border-slate-200 p-5 space-y-4">
                  <div className="flex items-center space-x-3">
                    <div className="w-10 h-10 rounded-xl bg-cyan-100 text-cyan-800 flex items-center justify-center font-bold">
                      <ExternalLink className="w-5 h-5 text-cyan-700" />
                    </div>
                    <div>
                      <h2 className="text-sm font-black text-slate-900">
                        Query Receipt Public Tracking Link
                      </h2>
                      <p className="text-xs text-slate-500">
                        Enter any receipt number to check its public tracking link, customer-visible details, and messages.
                      </p>
                    </div>
                  </div>

                  <form onSubmit={handleLookupReceipt} className="flex items-center space-x-2">
                    <div className="relative flex-1">
                      <Search className="w-4 h-4 absolute left-3 top-3 text-slate-400" />
                      <input
                        type="text"
                        value={receiptLookupQuery}
                        onChange={(e) => setReceiptLookupQuery(e.target.value)}
                        placeholder="Enter Receipt No. (e.g. 1001, 2045, or exact receipt code)..."
                        className="w-full pl-9 pr-4 py-2.5 bg-slate-50 border border-slate-300 rounded-xl text-xs font-mono font-bold text-slate-900 focus:ring-2 focus:ring-orange-500 focus:outline-none"
                      />
                    </div>
                    <button
                      type="submit"
                      disabled={lookupLoading || !receiptLookupQuery.trim()}
                      className="px-5 py-2.5 bg-orange-600 hover:bg-orange-700 disabled:opacity-50 text-white font-bold text-xs rounded-xl shadow-xs transition flex items-center space-x-1.5 shrink-0 cursor-pointer"
                    >
                      <Search className={`w-3.5 h-3.5 ${lookupLoading ? 'animate-spin' : ''}`} />
                      <span>{lookupLoading ? 'Querying...' : 'Ask Public Link'}</span>
                    </button>
                  </form>

                  {lookupError && (
                    <div className="p-3 bg-red-50 border border-red-200 rounded-xl text-xs text-red-700 flex items-center space-x-2">
                      <AlertTriangle className="w-4 h-4 text-red-500 shrink-0" />
                      <span>{lookupError}</span>
                    </div>
                  )}
                </div>

                {/* Lookup Result Display */}
                {lookupResult && (
                  <div className="bg-white rounded-2xl shadow-xs border border-slate-200 p-5 space-y-4 animate-in fade-in">
                    {lookupResult.found ? (
                      <div className="space-y-4">
                        {/* Status Header */}
                        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 p-4 bg-emerald-50/80 border border-emerald-200 rounded-xl">
                          <div className="flex items-center space-x-3">
                            <div className="w-8 h-8 rounded-lg bg-emerald-600 text-white flex items-center justify-center font-bold">
                              <CheckCircle2 className="w-5 h-5" />
                            </div>
                            <div>
                              <div className="text-xs font-bold text-emerald-950 flex items-center space-x-2">
                                <span>Public Tracking Link Active</span>
                                <span className="bg-emerald-200 text-emerald-900 px-2 py-0.5 rounded font-mono text-[10px]">
                                  Token: {lookupResult.token}
                                </span>
                              </div>
                              <div className="text-[11px] text-emerald-800">
                                Allocated Party / Link Name: <strong>{lookupResult.name || 'Universal Link'}</strong>
                              </div>
                            </div>
                          </div>

                          {/* Link Actions */}
                          <div className="flex items-center space-x-2 shrink-0">
                            <button
                              onClick={() => {
                                const fullUrl = `${window.location.origin}/track/${lookupResult.token}`;
                                navigator.clipboard.writeText(fullUrl);
                                setCopiedLink(true);
                                showToast('Public link copied to clipboard!');
                                setTimeout(() => setCopiedLink(false), 2500);
                              }}
                              className="px-3 py-1.5 bg-white hover:bg-emerald-100 text-emerald-800 border border-emerald-300 rounded-lg text-xs font-bold flex items-center space-x-1.5 shadow-2xs transition"
                            >
                              {copiedLink ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5" />}
                              <span>{copiedLink ? 'Copied Link' : 'Copy Public Link'}</span>
                            </button>

                            <Link
                              href={`/track/${lookupResult.token}`}
                              target="_blank"
                              className="px-3 py-1.5 bg-emerald-600 hover:bg-emerald-700 text-white rounded-lg text-xs font-bold flex items-center space-x-1.5 shadow-xs transition"
                            >
                              <ExternalLink className="w-3.5 h-3.5" />
                              <span>Open Live Public View</span>
                            </Link>
                          </div>
                        </div>

                        {/* Public Link Cargo Card Details */}
                        <div>
                          <h3 className="text-xs font-bold text-slate-800 uppercase tracking-wider mb-2">
                            What the Customer Sees on the Public Link:
                          </h3>
                          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 bg-slate-50 p-4 rounded-xl border border-slate-200 text-xs">
                            <div>
                              <span className="text-[10px] text-slate-400 block font-semibold">Receipt Number</span>
                              <span className="font-mono font-black text-slate-900 text-sm">
                                {lookupResult.matchedReceipt?.receiptNo || receiptLookupQuery}
                              </span>
                            </div>
                            <div>
                              <span className="text-[10px] text-slate-400 block font-semibold">Public Status</span>
                              <span className="inline-flex px-2 py-0.5 rounded text-[10px] font-bold bg-emerald-100 text-emerald-800">
                                {lookupResult.matchedReceipt?.status || 'In Transit'}
                              </span>
                            </div>
                            <div>
                              <span className="text-[10px] text-slate-400 block font-semibold">Container No.</span>
                              <span className="font-mono font-bold text-blue-700">
                                {lookupResult.matchedReceipt?.containerNo || 'USI-Pending'}
                              </span>
                            </div>
                            <div>
                              <span className="text-[10px] text-slate-400 block font-semibold">Estimated Arrival (ETA)</span>
                              <span className="font-mono font-bold text-orange-700">
                                {lookupResult.matchedReceipt?.eta || 'Pending'}
                              </span>
                            </div>
                            <div>
                              <span className="text-[10px] text-slate-400 block font-semibold">Marka (Mark)</span>
                              <span className="font-bold text-slate-800">
                                {lookupResult.matchedReceipt?.marka || '—'}
                              </span>
                            </div>
                            <div>
                              <span className="text-[10px] text-slate-400 block font-semibold">Cartons (CTN)</span>
                              <span className="font-mono font-bold text-slate-900">
                                {lookupResult.matchedReceipt?.ctn || '0'}
                              </span>
                            </div>
                            <div>
                              <span className="text-[10px] text-slate-400 block font-semibold">Volume (CBM)</span>
                              <span className="font-mono font-bold text-slate-900">
                                {lookupResult.matchedReceipt?.cbm || '0'}
                              </span>
                            </div>
                            <div>
                              <span className="text-[10px] text-slate-400 block font-semibold">Weight (KG)</span>
                              <span className="font-mono font-bold text-slate-900">
                                {lookupResult.matchedReceipt?.weight || '0'}
                              </span>
                            </div>
                          </div>
                        </div>

                        {/* Customer Questions specifically for this receipt */}
                        <div className="pt-2">
                          <h3 className="text-xs font-bold text-slate-800 uppercase tracking-wider mb-2 flex items-center justify-between">
                            <span>Questions / Inquiries Asked for this Receipt:</span>
                            <span className="text-[10px] bg-slate-100 px-2 py-0.5 rounded font-mono text-slate-600">
                              {lookupResult.customerQueries?.length || 0} Inquiries
                            </span>
                          </h3>

                          {lookupResult.customerQueries?.length === 0 ? (
                            <div className="p-4 bg-slate-50 border border-slate-200 rounded-xl text-center text-xs text-slate-500">
                              No customer queries or questions asked for this receipt yet.
                            </div>
                          ) : (
                            <div className="space-y-2">
                              {lookupResult.customerQueries.map((q: any) => (
                                <div
                                  key={q._id || q.id}
                                  className="p-3.5 bg-slate-50 border border-slate-200 rounded-xl space-y-2 text-xs"
                                >
                                  <div className="flex items-center justify-between">
                                    <div className="flex items-center space-x-2">
                                      <span className="font-bold text-slate-900">
                                        {q.senderName || 'Customer'}
                                      </span>
                                      {q.senderPhone && (
                                        <span className="text-[11px] text-slate-500 font-mono">
                                          ({q.senderPhone})
                                        </span>
                                      )}
                                    </div>
                                    <span
                                      className={`px-2 py-0.5 rounded text-[10px] font-bold ${
                                        q.status === 'Answered'
                                          ? 'bg-emerald-100 text-emerald-800'
                                          : 'bg-amber-100 text-amber-800'
                                      }`}
                                    >
                                      {q.status}
                                    </span>
                                  </div>
                                  <p className="text-slate-800 font-medium bg-white p-2.5 rounded-lg border border-slate-200">
                                    &ldquo;{q.message}&rdquo;
                                  </p>
                                  {q.reply && (
                                    <div className="text-[11px] text-emerald-900 bg-emerald-50 p-2 rounded-lg border border-emerald-200">
                                      <strong>Reply:</strong> {q.reply}
                                    </div>
                                  )}
                                </div>
                              ))}
                            </div>
                          )}
                        </div>
                      </div>
                    ) : (
                      <div className="space-y-3 text-center py-6">
                        <div className="w-12 h-12 bg-amber-50 text-amber-600 rounded-2xl flex items-center justify-center mx-auto">
                          <HelpCircle className="w-6 h-6" />
                        </div>
                        <h3 className="text-sm font-bold text-slate-900">
                          No Public Link Found for Receipt #{receiptLookupQuery}
                        </h3>
                        <p className="text-xs text-slate-500 max-w-md mx-auto">
                          {lookupResult.message || 'This receipt has not been added to any customer public tracking link yet.'}
                        </p>
                        <div className="pt-2">
                          <Link
                            href="/admin/tracking-links"
                            className="px-4 py-2 bg-slate-900 hover:bg-slate-800 text-white rounded-xl text-xs font-semibold inline-flex items-center space-x-1.5 transition"
                          >
                            <span>Manage Public Tracking Links</span>
                            <ExternalLink className="w-3.5 h-3.5" />
                          </Link>
                        </div>
                      </div>
                    )}
                  </div>
                )}
              </div>
            )}
          </div>
        )}
      </main>

      {/* ========================================================================= */}
      {/* MODAL 1: CONTAINER REMARKS HISTORY MODAL                                  */}
      {/* ========================================================================= */}
      {remarksModalContainer && (
        <div className="fixed inset-0 z-50 bg-black/60 backdrop-blur-xs flex items-center justify-center p-4 animate-in fade-in">
          <div className="bg-white rounded-2xl shadow-2xl border border-slate-300 max-w-xl w-full overflow-hidden text-xs">
            {/* Modal Header */}
            <div className="bg-slate-900 text-white p-4 flex items-center justify-between">
              <div className="flex items-center space-x-2">
                <Ship className="w-5 h-5 text-orange-400" />
                <div>
                  <h3 className="font-bold text-sm flex items-center gap-2">
                    <span>Container Status &amp; Remarks History:</span>
                    <span className="font-mono font-black text-amber-300">{remarksModalContainer.container}</span>
                    <SundayKiteCodeBadge
                      code={encodeSundayKiteContainer(remarksModalContainer.container)}
                      showPill
                      className="text-xs"
                    />
                  </h3>
                  <div className="text-[10px] text-slate-400">
                    Carrier No: {remarksModalContainer.containerNumber || '—'} | Status: {remarksModalContainer.status}
                  </div>
                </div>
              </div>
              <button
                onClick={() => setRemarksModalContainer(null)}
                className="text-slate-400 hover:text-white p-1 rounded-lg"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* Modal Content: Chronological Remarks List (NEWEST ON TOP, AUTHENTIC MILESTONES ONLY) */}
            <div className="p-4 max-h-[60vh] overflow-y-auto space-y-3">
              {remarksModalContainer.remarks && remarksModalContainer.remarks.length > 0 ? (
                [...remarksModalContainer.remarks]
                  .filter((r: any) => {
                    const text = typeof r === 'string' ? r : (r?.remarks || '');
                    const createdBy = typeof r === 'object' ? (r?.createdBy || '') : '';
                    return !/parul|bill\s*number|bl\s*number|eta\s*update\s*by/i.test(text) && !/parul/i.test(createdBy);
                  })
                  .sort((a: any, b: any) => {
                    const dateA = new Date(a.date || a.createdAt || 0).getTime();
                    const dateB = new Date(b.date || b.createdAt || 0).getTime();
                    if (dateA && dateB && dateA !== dateB) return dateB - dateA;
                    return 0;
                  })
                  .map((r: any, idx: number) => {
                    const now = new Date();
                    now.setHours(23, 59, 59, 999);
                    const rTime = new Date(r.date || r.createdAt || 0).getTime();
                    const remarkText = String(r?.remarks || '');
                    const createdByStr = String(r?.createdBy || '');
                    const isAgentUpdate =
                      createdByStr.includes('Tracking Agent (Auto-Update)') ||
                      remarkText.startsWith('[Tracking Agent Auto-Update]') ||
                      remarkText.includes('Multi-Site ETA ML') ||
                      /ML\s+Audit|ML\s+Post-Rail-Out|ML_PRECISION_ENSEMBLE|STABILITY_LOCKED_ETA/i.test(remarkText);
                    const isFuture =
                      !isAgentUpdate &&
                      (rTime > now.getTime() || /\b(?:EXPECTED|ESTIMATED|PREDICTED|AWAITING\s+TRAIN)\b/i.test(remarkText));
                    const isCollapsed = Boolean(expandedAgentRemarks[idx]);
                    const tsDisplay = r.createdAt
                      ? new Date(r.createdAt).toLocaleString('en-IN', {
                          timeZone: 'Asia/Kolkata',
                          day: '2-digit',
                          month: 'short',
                          year: 'numeric',
                          hour: '2-digit',
                          minute: '2-digit',
                          hour12: true,
                        })
                      : r.date;

                    // Build simple plain-English explanation for why ML calculated/changed this ETA
                    const buildSimpleEnglishSummary = (raw: string): string => {
                      if (raw.includes('Multi-Site ETA ML')) {
                        const mCarrier = raw.match(/Carrier=([A-Z0-9_]+)/i);
                        const mConf = raw.match(/(\d+%\s*conf)/i);
                        return `Machine Learning verified live carrier (${mCarrier?.[1] || 'Carrier'}) & Indian Railway LDB tracking (${mConf?.[1] || 'high confidence'}) to keep ETA accurate.`;
                      }
                      const parts: string[] = [];
                      const etaMove = raw.match(/ETA:\s*([^|]+➔[^|]+)/i);
                      if (etaMove) parts.push(`ETA updated: ${etaMove[1].trim()}.`);
                      const railM = raw.match(/Rail-Out\s+(\d{4}-\d{2}-\d{2})/i);
                      if (railM) parts.push(`Container railed out on ${railM[1]}.`);
                      const bufM = raw.match(/ML\s+Post-Rail-Out\s+\+(\d+)d/i);
                      if (bufM) parts.push(`Added +${bufM[1]} days clearance buffer after Rail-Out.`);
                      const holM = raw.match(/Holidays:\s*([^|\]]+)/i);
                      if (holM) parts.push(`Adjusted for holidays (${holM[1].trim()}).`);
                      if (raw.includes('PROACTIVE_2D_BUFFER')) {
                        parts.push('Added +2 extra safety days because arrival is within 2 days and not yet delivered.');
                      }
                      return parts.join(' ') || raw.replace(/^\[Tracking Agent Auto-Update\]\s*/i, '');
                    };

                    if (isAgentUpdate) {
                      return (
                        <div
                          key={idx}
                          className="p-3 rounded-xl space-y-1.5 border border-red-300 bg-red-50/90 transition shadow-2xs"
                        >
                          <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] font-mono">
                            <div className="flex items-center space-x-1.5 flex-wrap">
                              <span className="font-black text-red-700 bg-red-100 border border-red-300 px-2 py-0.5 rounded">
                                🕒 {tsDisplay}
                              </span>
                              <span className="px-1.5 py-0.5 rounded text-[9px] font-black uppercase border bg-red-200 text-red-950 border-red-400">
                                🤖 ML ETA Activity
                              </span>
                            </div>
                            <button
                              type="button"
                              onClick={() =>
                                setExpandedAgentRemarks((prev) => ({ ...prev, [idx]: !prev[idx] }))
                              }
                              className="px-2.5 py-0.5 rounded bg-red-600 hover:bg-red-700 text-white text-[10px] font-bold cursor-pointer transition"
                            >
                              {isCollapsed ? 'Show Details' : 'Hide Details'}
                            </button>
                          </div>
                          {!isCollapsed && (
                            <div className="space-y-1.5">
                              <p className="text-xs font-bold p-2.5 rounded-lg border border-red-200 bg-white text-red-950 leading-relaxed">
                                {buildSimpleEnglishSummary(remarkText)}
                              </p>
                              <p className="text-[10.5px] font-mono px-2.5 py-1.5 rounded-lg border border-red-200/70 bg-red-100/50 text-red-900 leading-relaxed break-words">
                                {remarkText}
                              </p>
                            </div>
                          )}
                        </div>
                      );
                    }

                    return (
                      <div
                        key={idx}
                        className={`p-3 rounded-xl space-y-1.5 border transition shadow-2xs ${
                          isFuture
                            ? 'bg-amber-50/90 border-amber-300'
                            : 'bg-emerald-50/90 border-emerald-300'
                        }`}
                      >
                        <div className="flex items-center justify-between text-[11px] font-mono">
                          <div className="flex items-center space-x-1.5">
                            <span className="font-bold text-slate-900">Date: {r.date}</span>
                            <span
                              className={`px-1.5 py-0.5 rounded text-[9px] font-black uppercase border ${
                                isFuture
                                  ? 'bg-amber-200 text-amber-950 border-amber-400'
                                  : 'bg-emerald-200 text-emerald-950 border-emerald-400'
                              }`}
                            >
                              {isFuture ? '⏳ Predicted / Estimated Step' : '✓ Actual Verified Milestone'}
                            </span>
                          </div>
                          <span className="bg-slate-200 text-slate-700 px-2 py-0.5 rounded text-[10px]">
                            {r.createdBy || 'Operations / Agent'}
                          </span>
                        </div>
                        <p className={`text-xs font-bold p-2.5 rounded-lg border bg-white leading-relaxed ${
                          isFuture ? 'text-amber-950 border-amber-200' : 'text-emerald-950 border-emerald-200'
                        }`}>
                          {r.remarks}
                        </p>
                      </div>
                    );
                  })
              ) : (
                <div className="text-center text-slate-500 py-6">
                  No previous remarks found for this container.
                </div>
              )}
            </div>

            {/* Modal Footer */}
            <div className="bg-slate-100 p-3 flex justify-end border-t border-slate-200">
              <button
                onClick={() => setRemarksModalContainer(null)}
                className="px-4 py-1.5 bg-slate-900 hover:bg-slate-800 text-white rounded-lg text-xs font-bold transition"
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ========================================================================= */}
      {/* MODAL 2: SINGLE CONTAINER DRILLDOWN CARGO SHEET                           */}
      {/* ========================================================================= */}
      {drilldownContainer && (
        <div className="fixed inset-0 z-50 bg-black/60 backdrop-blur-xs flex items-center justify-center p-3 sm:p-6 animate-in fade-in">
          <div className="bg-white rounded-2xl shadow-2xl border border-slate-300 max-w-5xl w-full max-h-[90vh] flex flex-col overflow-hidden text-xs">
            {/* Modal Header */}
            <div className="bg-slate-900 text-white p-4 flex items-center justify-between shrink-0">
              <div className="flex items-center space-x-3">
                <div className="w-8 h-8 rounded-lg bg-orange-600 flex items-center justify-center font-bold">
                  <Boxes className="w-5 h-5 text-white" />
                </div>
                <div>
                  <h3 className="font-bold text-sm flex items-center space-x-2">
                    <span>
                      {drilldownContainer.split(',').length > 1
                        ? `Cargo Sheet: ${drilldownContainer.split(',').length} Containers Selected`
                        : `Container Cargo Sheet: ${drilldownContainer} (${encodeSundayKiteContainer(drilldownContainer)})`}
                    </span>
                    <span className="text-[10px] bg-slate-800 text-orange-400 font-mono px-2 py-0.5 rounded">
                      View-Only 🔒
                    </span>
                  </h3>
                  <div className="text-[10px] text-slate-400 max-w-xl truncate">
                    {drilldownContainer.split(',').length > 1
                      ? `Containers: ${drilldownContainer}`
                      : `Inspecting all inward shipments packed inside container ${drilldownContainer}`}
                  </div>
                </div>
              </div>

              <div className="flex items-center space-x-2">
                {drilldownData && drilldownData.items && drilldownData.items.length > 0 && (
                  <>
                    <button
                      onClick={handleExportDrilldownExcel}
                      className="px-2.5 py-1 bg-emerald-600 hover:bg-emerald-700 text-white rounded font-bold text-[11px] shadow-xs transition flex items-center space-x-1"
                      title="Download Excel for this cargo"
                    >
                      <Download className="w-3 h-3" />
                      <span>Export</span>
                    </button>
                    <button
                      onClick={() => {
                        const cList = drilldownContainer
                          .split(',')
                          .map((c) => c.trim())
                          .filter(Boolean);
                        setSelectedContainers(cList);
                        setActiveTab('container_wise');
                        setContainerViewMode('sheet');
                        executeLoadReceipts('container', undefined, cList, undefined);
                        setDrilldownContainer(null);
                      }}
                      className="px-2.5 py-1 bg-blue-600 hover:bg-blue-700 text-white rounded font-bold text-[11px] shadow-xs transition flex items-center space-x-1"
                      title="Open full sheet in Container Wise Tab"
                    >
                      <FileSpreadsheet className="w-3 h-3" />
                      <span>Open in Tab</span>
                    </button>
                  </>
                )}
                <button
                  onClick={() => setDrilldownContainer(null)}
                  className="text-slate-400 hover:text-white p-1 rounded-lg"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>
            </div>

            {/* Modal Body */}
            <div className="flex-1 overflow-y-auto p-4 space-y-3">
              {drilldownLoading ? (
                <div className="py-12 text-center text-slate-500">
                  <RefreshCw className="w-7 h-7 text-orange-500 animate-spin mx-auto mb-2" />
                  <span>Loading Container Shipments...</span>
                </div>
              ) : !drilldownData || drilldownData.items.length === 0 ? (
                <div className="py-12 text-center text-slate-500">
                  No shipments found packed in container(s) {drilldownContainer}.
                </div>
              ) : (
                <div className="space-y-3">
                  <div className="flex items-center justify-between text-xs text-slate-600 bg-slate-50 p-2.5 rounded-xl border border-slate-200">
                    <span className="font-semibold">
                      Total Packed Items: <strong>{drilldownData.totalItems}</strong> across{' '}
                      <strong>{drilldownContainer.split(',').length}</strong> container(s)
                    </span>
                    <span className="text-[11px] text-slate-500 font-mono">
                      Operations Head Access — Data strictly read-only
                    </span>
                  </div>

                  <div className="overflow-x-auto border border-slate-200 rounded-xl">
                    <table className="w-full text-left border-collapse text-xs">
                      <thead className="bg-[#0f5132] text-white font-semibold text-[11px] uppercase tracking-wide">
                        <tr>
                          <th className="py-2.5 px-2 border-r border-emerald-800 text-center w-8">#</th>
                          {drilldownContainer.split(',').length > 1 && (
                            <th className="py-2.5 px-3 border-r border-emerald-800 whitespace-nowrap bg-[#0b3d26] text-blue-200">
                              Container
                            </th>
                          )}
                          <th className="py-2.5 px-3 border-r border-emerald-800 whitespace-nowrap">Receipt No.</th>
                          <th className="py-2.5 px-3 border-r border-emerald-800 whitespace-nowrap">Date</th>
                          <th className="py-2.5 px-3 border-r border-emerald-800 whitespace-nowrap">Warehouse</th>
                          <th className="py-2.5 px-3 border-r border-emerald-800 whitespace-nowrap">Marks (Marka)</th>
                          <th className="py-2.5 px-3 border-r border-emerald-800 min-w-[140px]">Item Name</th>
                          <th className="py-2.5 px-3 border-r border-emerald-800 text-right whitespace-nowrap">CTN</th>
                          <th className="py-2.5 px-3 border-r border-emerald-800 text-right whitespace-nowrap">Weight (KG)</th>
                          <th className="py-2.5 px-3 border-r border-emerald-800 text-right whitespace-nowrap">CBM</th>
                          <th className="py-2.5 px-3 border-r border-emerald-800 bg-[#0d452b] text-slate-300 whitespace-nowrap">
                            Rate (🔒)
                          </th>
                          <th className="py-2.5 px-3 border-r border-emerald-800 text-center whitespace-nowrap">Status</th>
                          <th className="py-2.5 px-3 bg-[#0d452b] text-slate-300 whitespace-nowrap min-w-[230px]">
                            Sales Head Tags &amp; Remarks (🔒)
                          </th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-200">
                        {drilldownData.items.map((it: any) => (
                          <tr key={it.receipt + it.idx} className="hover:bg-slate-50">
                            <td className="py-2 px-2 border-r border-slate-200 text-center font-mono text-[10px] text-slate-400">
                              {it.idx}
                            </td>
                            {drilldownContainer.split(',').length > 1 && (
                              <td className="py-2 px-3 border-r border-slate-200 font-mono font-bold text-blue-700 whitespace-nowrap bg-blue-50/40">
                                {it.container ? (
                                  <span className="inline-flex items-center gap-1">
                                    <span>{it.container}</span>
                                    <SundayKiteCodeBadge code={encodeSundayKiteContainer(it.container)} showPill className="text-[11px]" />
                                  </span>
                                ) : (
                                  it.containerNumber || '—'
                                )}
                              </td>
                            )}
                            <td className="py-2 px-3 border-r border-slate-200 font-mono font-bold text-slate-900 whitespace-nowrap">
                              {it.receipt}
                            </td>
                            <td className="py-2 px-3 border-r border-slate-200 text-slate-600 whitespace-nowrap font-mono">
                              {it.date}
                            </td>
                            <td className="py-2 px-3 border-r border-slate-200 text-slate-800 whitespace-nowrap">
                              {it.warehouse}
                            </td>
                            <td className="py-2 px-3 border-r border-slate-200 font-bold text-slate-900 whitespace-nowrap">
                              {it.mainMarka || it.subMarka || it.party || '—'}
                            </td>
                            <td className="py-2 px-3 border-r border-slate-200 text-slate-800 min-w-[140px]">
                              {it.commodity}
                            </td>
                            <td className="py-2 px-3 border-r border-slate-200 text-right font-mono font-bold text-slate-900 whitespace-nowrap">
                              {it.quantity}
                            </td>
                            <td className="py-2 px-3 border-r border-slate-200 text-right font-mono text-slate-700 whitespace-nowrap">
                              {it.weight}
                            </td>
                            <td className="py-2 px-3 border-r border-slate-200 text-right font-mono font-bold text-slate-900 whitespace-nowrap">
                              {it.volume}
                            </td>
                            <td className="py-2 px-3 border-r border-slate-200 font-mono font-bold text-slate-600 whitespace-nowrap bg-slate-50/50">
                              {it.rate ? `₹${it.rate}` : '—'}
                            </td>
                            <td className="py-2 px-3 border-r border-slate-200 text-center whitespace-nowrap">
                              <span className="inline-flex px-2 py-0.5 rounded text-[10px] font-bold bg-slate-100 text-slate-800">
                                {it.status}
                              </span>
                            </td>
                            <td className="py-2 px-3 text-xs min-w-[230px] bg-slate-50/50">
                              {renderReadOnlySalesTags(it)}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}
            </div>

            {/* Modal Footer */}
            <div className="bg-slate-100 p-3 flex justify-end border-t border-slate-200 shrink-0">
              <button
                onClick={() => setDrilldownContainer(null)}
                className="px-4 py-1.5 bg-slate-900 hover:bg-slate-800 text-white rounded-lg text-xs font-bold transition"
              >
                Close Sheet
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ========================================================================= */}
      {/* MODAL 3: LOGOUT CONFIRMATION                                              */}
      {/* ========================================================================= */}
      {showLogoutConfirm && (
        <div className="fixed inset-0 z-50 bg-black/60 backdrop-blur-xs flex items-center justify-center p-4 animate-in fade-in">
          <div className="bg-slate-900 border border-slate-800 rounded-2xl p-6 max-w-sm w-full space-y-4 shadow-2xl text-center">
            <div className="w-12 h-12 mx-auto bg-red-950/60 border border-red-700 text-red-400 rounded-xl flex items-center justify-center">
              <LogOut className="w-6 h-6 text-red-400" />
            </div>
            <h3 className="text-base font-bold text-white">Confirm Logout</h3>
            <p className="text-xs text-slate-400">
              Are you sure you want to log out from the Operations Head Portal?
            </p>
            <div className="flex items-center justify-center space-x-2 pt-2">
              <button
                onClick={() => setShowLogoutConfirm(false)}
                className="px-4 py-2 bg-slate-800 hover:bg-slate-700 text-slate-300 rounded-xl text-xs font-semibold transition"
              >
                Cancel
              </button>
              <button
                onClick={handleLogout}
                className="px-4 py-2 bg-red-600 hover:bg-red-500 text-white rounded-xl text-xs font-bold transition shadow-md"
              >
                Logout Now
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ========================================================================= */}
      {/* MODAL 4: READ-ONLY SALES HEAD COMPLIANCE & REMARK TAG DETAILS             */}
      {/* ========================================================================= */}
      {activeFlagInfo && (
        <div className="fixed inset-0 z-50 bg-black/60 backdrop-blur-xs flex items-center justify-center p-4 animate-in fade-in">
          <div className="bg-white rounded-2xl border border-slate-300 shadow-2xl max-w-lg w-full overflow-hidden text-xs">
            <div className="bg-slate-900 text-white px-4 py-3 flex items-center justify-between">
              <div>
                <h3 className="font-bold text-sm flex items-center gap-2">
                  <span>Sales Head Compliance &amp; Remark Tags</span>
                  <span className="text-[10px] bg-slate-800 text-amber-300 font-mono px-2 py-0.5 rounded">View-Only 🔒</span>
                </h3>
                <p className="text-[11px] text-slate-400">
                  Receipt #{activeFlagInfo.row.receipt} • {activeFlagInfo.row.commodity || 'General Goods'}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setActiveFlagInfo(null)}
                className="text-slate-400 hover:text-white p-1"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-4 space-y-3 max-h-[70vh] overflow-y-auto">
              <div className="flex flex-wrap gap-1.5">
                {activeFlagInfo.row.clearanceRiskPct !== undefined && (
                  <span className="px-2 py-1 rounded font-mono font-bold bg-rose-50 text-rose-800 border border-rose-200">
                    Risk: {activeFlagInfo.row.clearanceRiskPct}%
                  </span>
                )}
                {activeFlagInfo.row.aiClearanceDetails?.hsnCode && (
                  <span className="px-2 py-1 rounded font-mono font-bold bg-slate-100 text-slate-800 border border-slate-300">
                    HSN: {activeFlagInfo.row.aiClearanceDetails.hsnCode} ({activeFlagInfo.row.aiClearanceDetails.gstRate || 18}% GST)
                  </span>
                )}
                <span className={`px-2 py-1 rounded font-bold border ${activeFlagInfo.row.bisRequired ? 'bg-amber-50 text-amber-900 border-amber-300' : 'bg-emerald-50 text-emerald-900 border-emerald-300'}`}>
                  {activeFlagInfo.row.bisRequired ? 'BIS Required' : 'No BIS'}
                </span>
                {(activeFlagInfo.row.aiClearanceDetails?.chinaExportTaxFlag || /EXPORT\s*TAX/i.test(activeFlagInfo.row.aiClearanceSummary || '')) && (
                  <span className="px-2 py-1 rounded font-bold bg-rose-100 text-rose-800 border border-rose-300">
                    CN Export Tax Alert
                  </span>
                )}
              </div>

              {activeFlagInfo.row.salesRemarks && (
                <div className="p-3 rounded-xl bg-amber-50 border border-amber-200">
                  <div className="font-bold text-amber-900 mb-1">Sales Head Manual Remark (Read-Only):</div>
                  <p className="text-slate-800 leading-relaxed">{activeFlagInfo.row.salesRemarks}</p>
                </div>
              )}

              {activeFlagInfo.row.aiClearanceDetails && (
                <div className="p-3 rounded-xl bg-slate-50 border border-slate-200 space-y-1.5">
                  {activeFlagInfo.row.aiClearanceDetails.bisStandard && (
                    <div><strong>BIS Standard:</strong> {activeFlagInfo.row.aiClearanceDetails.bisStandard}</div>
                  )}
                  {(activeFlagInfo.row.aiClearanceDetails.bisFrom || activeFlagInfo.row.aiClearanceDetails.bisUntil) && (
                    <div><strong>BIS Dates:</strong> {activeFlagInfo.row.aiClearanceDetails.bisFrom || '—'} to {activeFlagInfo.row.aiClearanceDetails.bisUntil || '—'}</div>
                  )}
                  {activeFlagInfo.row.aiClearanceDetails.indiaRule && (
                    <div><strong>India Rule:</strong> {activeFlagInfo.row.aiClearanceDetails.indiaRule}</div>
                  )}
                  {activeFlagInfo.row.aiClearanceDetails.chinaRule && (
                    <div><strong>China Rule:</strong> {activeFlagInfo.row.aiClearanceDetails.chinaRule}</div>
                  )}
                  {Array.isArray(activeFlagInfo.row.aiClearanceDetails.riskReasons) && activeFlagInfo.row.aiClearanceDetails.riskReasons.length > 0 && (
                    <div><strong>Risk Reasons:</strong> {activeFlagInfo.row.aiClearanceDetails.riskReasons.join(' | ')}</div>
                  )}
                </div>
              )}

              {activeFlagInfo.row.costTagDetails && (
                <div className="p-3 rounded-xl bg-cyan-50/70 border border-cyan-200 space-y-2">
                  <div className="font-black text-cyan-950 flex flex-wrap items-center justify-between gap-2">
                    <span>
                      Est. Cost Today (Duty + Other CHA/Line + Risk/BIS) &amp; Historical Stats
                    </span>
                    <span className="font-mono text-[11px] bg-white px-2 py-0.5 rounded border border-cyan-200">
                      Est: ₹{Math.round(activeFlagInfo.row.costTagDetails.estRangeLowCbm ?? activeFlagInfo.row.costTagDetails.totalEstPerCbm ?? activeFlagInfo.row.costTagDetails.displayCostPerCbm ?? 0).toLocaleString()}–₹{Math.round(activeFlagInfo.row.costTagDetails.estRangeHighCbm ?? activeFlagInfo.row.costTagDetails.totalEstPerCbm ?? activeFlagInfo.row.costTagDetails.displayCostPerCbm ?? 0).toLocaleString()}/CBM
                      {' · '}₹{activeFlagInfo.row.costTagDetails.estRangeLowKg ?? activeFlagInfo.row.costTagDetails.displayCostPerKg}–₹{activeFlagInfo.row.costTagDetails.estRangeHighKg ?? activeFlagInfo.row.costTagDetails.displayCostPerKg}/kg
                    </span>
                  </div>
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-[11px] bg-white p-2 rounded border border-cyan-100">
                    <div className="bg-cyan-50/70 p-1.5 rounded border border-cyan-200">
                      <strong className="text-cyan-900">1. Est. Range (Today):</strong>
                      <div className="font-mono font-black text-cyan-950">
                        ₹{Math.round(activeFlagInfo.row.costTagDetails.estRangeLowCbm ?? activeFlagInfo.row.costTagDetails.displayCostPerCbm ?? 0).toLocaleString()}–₹{Math.round(activeFlagInfo.row.costTagDetails.estRangeHighCbm ?? activeFlagInfo.row.costTagDetails.displayCostPerCbm ?? 0).toLocaleString()}/CBM
                      </div>
                      <div className="text-[10px] font-bold text-cyan-800">
                        ₹{activeFlagInfo.row.costTagDetails.estRangeLowKg ?? activeFlagInfo.row.costTagDetails.displayCostPerKg}–₹{activeFlagInfo.row.costTagDetails.estRangeHighKg ?? activeFlagInfo.row.costTagDetails.displayCostPerKg}/kg (±σ ₹{Math.round(activeFlagInfo.row.costTagDetails.stdDevPerCbm || 0).toLocaleString()})
                      </div>
                    </div>
                    <div className="p-1.5">
                      <strong>2. Actual Avg:</strong>
                      <div className="font-mono font-bold text-slate-900">
                        ₹{Number(activeFlagInfo.row.costTagDetails.pastAvgPerCbm || 0).toLocaleString()}/CBM
                      </div>
                      <div className="text-[10px] font-bold text-slate-600">
                        ₹{activeFlagInfo.row.costTagDetails.pastAvgPerKg}/kg ({activeFlagInfo.row.costTagDetails.avgSampleCount}x)
                      </div>
                    </div>
                    <div className="p-1.5">
                      <strong className="text-rose-700">3. Actual Max:</strong>
                      <div className="font-mono font-bold text-rose-700">
                        ₹{Number(activeFlagInfo.row.costTagDetails.pastMaxPerCbm || 0).toLocaleString()}/CBM
                      </div>
                      <div className="text-[10px] font-bold text-rose-700">
                        ₹{activeFlagInfo.row.costTagDetails.pastMaxPerKg}/kg ({activeFlagInfo.row.costTagDetails.maxTouchCount}x)
                      </div>
                    </div>
                    <div className="p-1.5">
                      <strong className="text-emerald-700">4. Actual Min:</strong>
                      <div className="font-mono font-bold text-emerald-700">
                        ₹{Number(activeFlagInfo.row.costTagDetails.pastMinPerCbm || 0).toLocaleString()}/CBM
                      </div>
                      <div className="text-[10px] font-bold text-emerald-700">
                        ₹{activeFlagInfo.row.costTagDetails.pastMinPerKg}/kg ({activeFlagInfo.row.costTagDetails.minTouchCount}x)
                      </div>
                    </div>
                  </div>
                  {activeFlagInfo.row.costTagDetails.dutyPerCbm !== undefined && (
                    <div className="bg-white p-2 rounded border border-cyan-100 text-[11px] space-y-1">
                      <div className="flex flex-wrap items-center justify-between gap-2 font-bold text-slate-800">
                        <span>Estimated Cost Components (Duty + Other CHA/Line×1.2 + Risk/BIS/Policy)</span>
                        <span className={`px-2 py-0.5 rounded text-[10px] font-black ${activeFlagInfo.row.costTagDetails.aboveStd15kCbm ? 'bg-rose-100 text-rose-800' : 'bg-emerald-100 text-emerald-800'}`}>
                          {activeFlagInfo.row.costTagDetails.aboveStd15kCbm ? '⚠️ Above ₹12k–₹15k/CBM Std' : '✓ Within ₹12k–₹15k/CBM Std'}
                        </span>
                      </div>
                      <div className="grid grid-cols-5 gap-1.5 text-[10px] font-mono border-t border-slate-100 pt-1">
                        <div className="font-bold text-slate-500">Unit</div>
                        <div className="font-bold text-indigo-700">1. Customs Duty</div>
                        <div className="font-bold text-amber-700">2. CHA + Line×1.2</div>
                        <div className="font-bold text-rose-700">3. Risk &amp; Policy</div>
                        <div className="font-bold text-slate-900">Est. Total Range</div>
                        <div className="font-bold">Per CBM</div>
                        <div><strong>₹{Math.round(activeFlagInfo.row.costTagDetails.dutyPerCbm || 0).toLocaleString()}</strong></div>
                        <div><strong>₹{Math.round(activeFlagInfo.row.costTagDetails.otherPerCbm || 0).toLocaleString()}</strong></div>
                        <div><strong>₹{Math.round(activeFlagInfo.row.costTagDetails.riskPerCbm || 0).toLocaleString()}</strong> <span className="text-slate-400">({activeFlagInfo.row.costTagDetails.riskPolicyReservePct || 0}%)</span></div>
                        <div><strong>₹{Math.round(activeFlagInfo.row.costTagDetails.estRangeLowCbm ?? activeFlagInfo.row.costTagDetails.totalEstPerCbm ?? 0).toLocaleString()}–₹{Math.round(activeFlagInfo.row.costTagDetails.estRangeHighCbm ?? activeFlagInfo.row.costTagDetails.totalEstPerCbm ?? 0).toLocaleString()}</strong></div>
                        <div className="font-bold">Per KG</div>
                        <div><strong>₹{activeFlagInfo.row.costTagDetails.dutyPerKg}</strong></div>
                        <div><strong>₹{activeFlagInfo.row.costTagDetails.otherPerKg}</strong></div>
                        <div><strong>₹{activeFlagInfo.row.costTagDetails.riskPerKg ?? 0}</strong></div>
                        <div><strong>₹{activeFlagInfo.row.costTagDetails.estRangeLowKg ?? activeFlagInfo.row.costTagDetails.totalEstPerKg}–₹{activeFlagInfo.row.costTagDetails.estRangeHighKg ?? activeFlagInfo.row.costTagDetails.totalEstPerKg}</strong></div>
                      </div>
                    </div>
                  )}
                  {Array.isArray(activeFlagInfo.row.costTagDetails.whyChangedReasons) && activeFlagInfo.row.costTagDetails.whyChangedReasons.length > 0 && (
                    <div className="text-[11px] text-slate-800 bg-white px-2.5 py-1.5 rounded border border-cyan-100 space-y-0.5">
                      <strong>Plain Summary &amp; Drivers:</strong>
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

              {activeFlagInfo.row.aiClearanceSummary && (
                <div className="p-3 rounded-xl bg-indigo-50/60 border border-indigo-200 whitespace-pre-wrap text-slate-800 leading-relaxed">
                  {activeFlagInfo.row.aiClearanceSummary}
                </div>
              )}
            </div>
            <div className="bg-slate-100 px-4 py-2.5 border-t border-slate-200 flex justify-between items-center">
              <span className="text-[10px] text-slate-500">Only Sales Head / Developer can edit remarks.</span>
              <button
                type="button"
                onClick={() => setActiveFlagInfo(null)}
                className="px-4 py-1.5 bg-slate-900 text-white rounded-lg font-bold"
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Stage Date Source of Information, Last Checked, Last Updated & Last Changed Inspector Modal */}
      {activeStageSourceModal && (
        <div
          className="fixed inset-0 z-50 bg-slate-950/70 backdrop-blur-xs flex items-center justify-center p-4"
          onClick={() => setActiveStageSourceModal(null)}
        >
          <div
            className="bg-white rounded-2xl shadow-2xl border border-slate-200 max-w-xl w-full overflow-hidden text-xs animate-in fade-in zoom-in-95"
            onClick={(e) => e.stopPropagation()}
          >
            {/* Header */}
            <div className="bg-slate-900 text-white px-4 py-3 flex items-center justify-between gap-2 border-b border-slate-800">
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-mono font-black text-orange-400 text-sm">
                    {activeStageSourceModal.container.container}
                  </span>
                  {activeStageSourceModal.container.containerNumber &&
                    activeStageSourceModal.container.containerNumber !== '—' && (
                      <span className="font-mono text-[11px] bg-slate-800 text-slate-200 px-2 py-0.5 rounded border border-slate-700">
                        {activeStageSourceModal.container.containerNumber}
                      </span>
                    )}
                  <span className="text-[10px] bg-orange-600/20 text-orange-300 border border-orange-500/40 px-2 py-0.5 rounded-full font-bold">
                    {activeStageSourceModal.container.shippingLine || 'Carrier'}
                  </span>
                </div>
                <div className="text-[11px] text-slate-300 font-bold mt-0.5 truncate">
                  {activeStageSourceModal.sourceInfo?.stageTitle || activeStageSourceModal.stageLabel}
                </div>
              </div>
              <button
                type="button"
                onClick={() => setActiveStageSourceModal(null)}
                className="px-2.5 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 hover:text-white font-bold cursor-pointer"
              >
                ✕
              </button>
            </div>

            {/* Body */}
            <div className="p-4 space-y-3 max-h-[78vh] overflow-y-auto">
              {/* Stage Date Banner */}
              <div className="flex flex-wrap items-center justify-between gap-2 p-3 rounded-xl bg-slate-50 border border-slate-200">
                <div>
                  <div className="text-[10px] uppercase font-bold text-slate-500">Stage Milestone Date</div>
                  <div className="font-mono font-black text-base text-slate-900">
                    {activeStageSourceModal.dateText}
                  </div>
                </div>
                <span
                  className={`px-2.5 py-1 rounded-full text-[10.5px] font-black uppercase tracking-wide border ${
                    activeStageSourceModal.sourceInfo?.isConfirmedActual
                      ? 'bg-emerald-100 text-emerald-900 border-emerald-300'
                      : 'bg-amber-100 text-amber-900 border-amber-300'
                  }`}
                >
                  {activeStageSourceModal.sourceInfo?.isConfirmedActual
                    ? '✓ Verified Actual Event'
                    : '🤖 ML + Formula Predicted'}
                </span>
              </div>

              {/* 3 Requested Timestamps: Last Checked | Last Updated | Last Changed */}
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                <div className="p-2.5 rounded-xl bg-blue-50/80 border border-blue-200">
                  <div className="text-[9.5px] font-black uppercase text-blue-800 tracking-wide">
                    1. Last Date of Checking
                  </div>
                  <div className="font-mono font-bold text-[11px] text-slate-900 mt-1">
                    {formatAuditTimestampIst(activeStageSourceModal.sourceInfo?.lastCheckedAt)}
                  </div>
                  <div className="text-[9.5px] text-blue-700 mt-0.5">
                    3 External Sites ➔ LDB Check
                  </div>
                </div>

                <div className="p-2.5 rounded-xl bg-emerald-50/80 border border-emerald-200">
                  <div className="text-[9.5px] font-black uppercase text-emerald-800 tracking-wide">
                    2. Last Date of Update
                  </div>
                  <div className="font-mono font-bold text-[11px] text-slate-900 mt-1">
                    {formatAuditTimestampIst(activeStageSourceModal.sourceInfo?.lastUpdatedAt)}
                  </div>
                  <div className="text-[9.5px] text-emerald-700 mt-0.5">
                    Database &amp; ML Sync Timestamp
                  </div>
                </div>

                <div className="p-2.5 rounded-xl bg-orange-50/80 border border-orange-200">
                  <div className="text-[9.5px] font-black uppercase text-orange-800 tracking-wide">
                    3. Last Date of Change
                  </div>
                  <div className="font-mono font-bold text-[11px] text-slate-900 mt-1">
                    {formatAuditTimestampIst(activeStageSourceModal.sourceInfo?.lastChangedAt)}
                  </div>
                  <div className="text-[9.5px] font-mono font-bold text-orange-900 mt-0.5 truncate" title={activeStageSourceModal.sourceInfo?.changeNote || ''}>
                    {activeStageSourceModal.sourceInfo?.changeNote || 'Initial recorded date'}
                  </div>
                </div>
              </div>

              {/* Primary Source of Information & Calculation Method */}
              <div className="p-3 rounded-xl bg-indigo-50/60 border border-indigo-200 space-y-1.5">
                <div className="text-[10px] font-black uppercase text-indigo-900 tracking-wide">
                  Authoritative Source of Information
                </div>
                <div className="font-bold text-slate-900 text-xs">
                  {activeStageSourceModal.sourceInfo?.primarySource}
                </div>
                {activeStageSourceModal.sourceInfo?.calculationMethod && (
                  <div className="text-[11px] text-slate-700 bg-white/90 p-2 rounded-lg border border-indigo-100 leading-relaxed">
                    <span className="font-bold text-indigo-950">Method / Rule: </span>
                    {activeStageSourceModal.sourceInfo.calculationMethod}
                  </div>
                )}
              </div>

              {/* 4-Website Sequential Verification Pipeline (3 External Websites First -> Then LDB) */}
              {Array.isArray(activeStageSourceModal.sourceInfo?.websitesChecked) &&
                activeStageSourceModal.sourceInfo.websitesChecked.length > 0 && (
                  <div className="p-3 rounded-xl bg-slate-900 text-slate-100 border border-slate-800 space-y-2">
                    <div className="flex items-center justify-between gap-2 border-b border-slate-800 pb-1.5">
                      <span className="text-[10px] font-black uppercase tracking-wider text-amber-300">
                        Verification Pipeline: 3 Websites First ➔ Then LDB
                      </span>
                      <span className="text-[9.5px] font-mono bg-emerald-500/20 text-emerald-300 border border-emerald-500/40 px-2 py-0.5 rounded-full font-bold">
                        4 Portals Linked
                      </span>
                    </div>
                    <div className="space-y-1.5">
                      {activeStageSourceModal.sourceInfo.websitesChecked.map((w: any) => (
                        <div
                          key={`${w.order}-${w.host}`}
                          className={`flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg border ${
                            w.phase === 'INDIAN_LDB_AUTHORITY'
                              ? 'bg-emerald-950/70 border-emerald-700/70'
                              : 'bg-slate-800/80 border-slate-700'
                          }`}
                        >
                          <div className="min-w-0">
                            <div className="font-bold text-[11px] text-white flex items-center gap-1.5">
                              <span
                                className={`inline-flex items-center justify-center w-4 h-4 rounded-full text-[9.5px] font-black shrink-0 ${
                                  w.phase === 'INDIAN_LDB_AUTHORITY'
                                    ? 'bg-emerald-500 text-slate-950'
                                    : 'bg-orange-500 text-white'
                                }`}
                              >
                                {w.order}
                              </span>
                              <span className="truncate">{w.name}</span>
                            </div>
                            <div className="text-[10px] text-slate-300 truncate pl-5">{w.statusNote}</div>
                          </div>
                          {w.url && (
                            <a
                              href={w.url}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="px-2 py-1 rounded bg-slate-700 hover:bg-orange-600 text-white font-mono font-bold text-[10px] shrink-0 transition"
                            >
                              Open ↗
                            </a>
                          )}
                        </div>
                      ))}
                    </div>
                  </div>
                )}
            </div>

            {/* Footer */}
            <div className="bg-slate-100 px-4 py-2.5 border-t border-slate-200 flex items-center justify-between">
              <span className="text-[10px] text-slate-500">
                Click any stage date across the table to inspect its live source &amp; change history.
              </span>
              <button
                type="button"
                onClick={() => setActiveStageSourceModal(null)}
                className="px-4 py-1.5 bg-slate-900 hover:bg-slate-800 text-white rounded-lg font-bold cursor-pointer"
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}

      {/* AI ETA Assistant Chatbot (Marka, Receipt, Container + Public Link Format JPG/PDF) */}
      <OperationsEtaChatBot />
    </div>
  );
}
