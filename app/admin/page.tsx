'use client';

import ContainerTrackingAgentComparison from '@/components/ContainerTrackingAgentComparison';

import { useState, useEffect, useMemo, useRef } from 'react';
import * as XLSX from 'xlsx';
import {
  calculateDaysToDeliver,
  parseReceiptDate,
  formatReceiptDate,
  formatGlobalDate,
  parseFlexibleDate,
  FlexibleDateResult,
  isContainerLate,
  getDeliveryTurnaroundStatus,
  isRailOutDestination,
  calculateContainerEtaDates,
  calculateRailTransitInfo,
  addFilingBufferDays,
} from '@/lib/dateUtils';
import { translateToEnglish } from '@/lib/translate';
import { decodeSundayKiteContainer, encodeSundayKiteContainer } from '@/lib/sundayKiteContainer';
import SundayKiteCodeBadge from '@/components/SundayKiteCodeBadge';
import CargoMasterTable from '@/components/CargoMasterTable';
import LoaderHub from '@/components/LoaderHub';
import ChinaWarehouseSyncManager from '@/components/ChinaWarehouseSyncManager';
import PartyArrivalNotifications from '@/components/PartyArrivalNotifications';
import ShippingLineManager from '@/components/ShippingLineManager';
import ChangePasswordModal from '@/components/ChangePasswordModal';
import UserManager from '@/components/UserManager';
import EditLogViewer from '@/components/EditLogViewer';
import ContainerRateDownloadModal from '@/components/ContainerRateDownloadModal';
import BulkContainerUpdateModal from '@/components/BulkContainerUpdateModal';
import CustomerQueriesManager from '@/components/CustomerQueriesManager';
import ApiTelemetryManager from '@/components/ApiTelemetryManager';
import {
  StatusConfirmPopup,
  StatusSuccessAnimatedPopup,
  type StatusConfirmPayload,
  type StatusSuccessPayload,
} from '@/components/StatusUpdateAnimatedPopup';
import { getCarrierTrackingUrl, getLdbRailwayTrackingUrl } from '@/lib/trackingUrls';
import { downloadContainerWiseRateExcel, downloadReceiptWiseRateExcel } from '@/lib/containerRateExport';
import { ReduxProvider } from '@/store/ReduxProvider';
import { clearMobileSession, verifyOrRestoreAuthSession } from '@/lib/mobileBridge';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import {
  Warehouse,
  ShieldCheck,
  Upload,
  RefreshCw,
  Search,
  Edit,
  Trash2,
  CheckSquare,
  Square,
  LogOut,
  AlertTriangle,
  CheckCircle2,
  X,
  Truck,
  Train,
  Box,
  Layers,
  History,
  ArrowRight,
  Globe,
  Anchor,
  Ship,
  Navigation,
  Activity,
  Zap,
  Calendar,
  Clock,
  ChevronDown,
  ChevronUp,
  SlidersHorizontal,
  FileSpreadsheet,
  Check,
  Settings2,
  Table,
  Plus,
  Lock,
  Key,
  Copy,
  Boxes,
  MessageSquare,
  Smartphone,
  Users,
  FileText,
  ExternalLink,
  HelpCircle,
  Cpu,
} from 'lucide-react';

const SHIPPING_LINES = [
  'MSC',
  'MAERSK',
  'CMA_CGM',
  'HAPAG_LLOYD',
  'COSCO',
  'ONE',
  'EVERGREEN',
  'YANG_MING',
  'HMM',
  'ZIM',
  'PIL',
];


// Reusable MultiSelect Dropdown for Admin Filter Lists
function AdminMultiSelectDropdown({
  label,
  options,
  selected,
  onChange,
  counts,
}: {
  label: string;
  options: string[];
  selected: Set<string>;
  onChange: (next: Set<string>) => void;
  counts?: Record<string, number>;
}) {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState('');
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const handler = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) {
        setOpen(false);
        setSearch('');
      }
    };
    document.addEventListener('mousedown', handler);
    return () => document.removeEventListener('mousedown', handler);
  }, []);

  const filteredOptions = useMemo(() => {
    if (!search.trim()) return options;
    const s = search.toLowerCase();
    return options.filter((opt) => opt.toLowerCase().includes(s));
  }, [options, search]);

  const toggle = (val: string) => {
    const next = new Set(selected);
    if (next.has(val)) next.delete(val);
    else next.add(val);
    onChange(next);
  };

  const selectAll = () => onChange(new Set(options));
  const clearAll = () => onChange(new Set());
  const isActive = selected.size > 0 && selected.size < options.length;

  return (
    <div className="relative" ref={ref}>
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className={`w-full flex items-center justify-between px-3 py-2 rounded-xl border text-xs font-semibold transition ${
          isActive
            ? 'border-red-400 bg-red-50 text-red-900 ring-2 ring-red-100'
            : 'border-slate-200 bg-white text-slate-700 hover:border-slate-300'
        }`}
      >
        <span className="truncate">
          {selected.size === 0
            ? `All ${label}`
            : selected.size === options.length
            ? `All ${label} (${options.length})`
            : `${label}: ${selected.size} sel.`}
        </span>
        <ChevronDown className={`w-3.5 h-3.5 ml-1 shrink-0 transition-transform text-slate-400 ${open ? 'rotate-180' : ''}`} />
      </button>

      {open && (
        <div className="absolute top-full left-0 mt-1 z-50 bg-white border border-slate-200 rounded-xl shadow-2xl min-w-[220px] max-w-[300px] max-h-72 flex flex-col font-normal text-xs">
          <div className="p-2.5 border-b border-slate-100 bg-slate-50 rounded-t-xl space-y-1.5">
            <div className="flex items-center justify-between">
              <span className="text-[10px] font-black uppercase tracking-wider text-slate-600">
                {label} Filter ({options.length})
              </span>
              <div className="flex items-center space-x-1.5 text-[10px] font-bold">
                <button type="button" onClick={selectAll} className="text-blue-600 hover:underline">Select All</button>
                <span className="text-slate-300">|</span>
                <button type="button" onClick={clearAll} className="text-red-500 hover:underline">Clear</button>
              </div>
            </div>
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder={`Search ${label}...`}
              className="w-full px-2.5 py-1 text-xs border border-slate-200 rounded-lg focus:outline-none focus:border-red-500 bg-white"
              autoFocus
            />
          </div>

          <div className="overflow-y-auto flex-1 p-1 max-h-48">
            {filteredOptions.length === 0 ? (
              <div className="p-3 text-center text-slate-400 text-xs italic">No matches</div>
            ) : (
              filteredOptions.map((opt) => (
                <label
                  key={opt}
                  className="flex items-center justify-between px-2.5 py-1.5 hover:bg-slate-50 rounded-md cursor-pointer text-xs font-medium text-slate-800"
                >
                  <div className="flex items-center space-x-2 truncate">
                    <input
                      type="checkbox"
                      checked={selected.has(opt)}
                      onChange={() => toggle(opt)}
                      className="w-3.5 h-3.5 rounded text-red-600 focus:ring-0 focus:ring-offset-0"
                    />
                    <span className="truncate">{opt || '(Blank)'}</span>
                  </div>
                  {counts && counts[opt] !== undefined && (
                    <span className="text-[10px] text-slate-400 ml-2 font-mono">{counts[opt]}</span>
                  )}
                </label>
              ))
            )}
          </div>

          <div className="p-2 bg-slate-50 border-t border-slate-100 flex items-center justify-between text-[11px] text-slate-500 rounded-b-xl px-3">
            <span>{selected.size === 0 ? 'All' : `${selected.size} selected`}</span>
            <button
              type="button"
              onClick={() => setOpen(false)}
              className="px-2.5 py-0.5 bg-slate-900 text-white rounded-lg font-bold hover:bg-slate-800 text-[11px]"
            >
              Done
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

export default function AdminDashboardPage() {
  const router = useRouter();
  const [isAuthenticated, setIsAuthenticated] = useState<boolean | null>(null);
  const [currentUserRole, setCurrentUserRole] = useState<string | null>(null);
  const [adminAccessDenied, setAdminAccessDenied] = useState(false);
  const [authUserData, setAuthUserData] = useState<any>(null);
  const [showPasswordModal, setShowPasswordModal] = useState(false);

  // 3-Column Container Update state
  const [distinctContainers, setDistinctContainers] = useState<string[]>([]);
  const [selectedContainer, setSelectedContainer] = useState('');
  const [actualContainerNo, setActualContainerNo] = useState('');
  const [blNumber, setBlNumber] = useState('');
  const [shippingLine, setShippingLine] = useState('MSC');
  const [isUpdatingContainer, setIsUpdatingContainer] = useState(false);
  const [containerUpdateStatus, setContainerUpdateStatus] = useState<{ type: 'success' | 'error' | 'warning'; message: string } | null>(null);



  // Dynamic Shipping Lines State
  const [dynamicShippingLines, setDynamicShippingLines] = useState<string[]>(SHIPPING_LINES);
  const fetchDynamicShippingLines = async () => {
    try {
      const res = await fetch('/api/admin/shipping-lines');
      const data = await res.json();
      if (res.ok && data.success && Array.isArray(data.shippingLines)) {
        const names = data.shippingLines
          .filter((l: any) => l.active !== false)
          .map((l: any) => l.name);
        if (names.length > 0) {
          setDynamicShippingLines(names);
        }
      }
    } catch (err) {
      console.error('Failed to load dynamic shipping lines:', err);
    }
  };

  // Modern Modular Menu Bar Tabs state
  type AdminTab = 'tracking-agent' | 'loader-hub' | 'china-sync' | 'shipping-lines' | 'notifications' | 'customer-queries' | 'shipments' | 'containers' | 'manual-eta' | 'api-sync' | 'alerts' | 'users' | 'edit-logs' | 'api-telemetry';
  const [pendingCustomerQueriesCount, setPendingCustomerQueriesCount] = useState<number>(0);

  const fetchAdminQueriesBadge = async () => {
    try {
      const res = await fetch('/api/admin/tracking-queries');
      if (res.ok) {
        const data = await res.json();
        if (data.success && Array.isArray(data.queries)) {
          const pending = data.queries.filter((q: any) => q.status === 'Pending').length;
          setPendingCustomerQueriesCount(pending);
        }
      }
    } catch (e) {
      // non-blocking
    }
  };
  const [activeAdminTab, setActiveAdminTab] = useState<AdminTab>('loader-hub');

  // Container Fleet Directory state (Table view)
  const [containerFleet, setContainerFleet] = useState<any[]>([]);
  const [isContainerFleetLoading, setIsContainerFleetLoading] = useState(false);
  const [containerFleetSearch, setContainerFleetSearch] = useState('');

  // Manual ETA & Container Control Tool state (Zero API Dependency)
  const [manualEtaContainer, setManualEtaContainer] = useState('');
  const [containerSearchInput, setContainerSearchInput] = useState('');
  const [isContainerDropdownOpen, setIsContainerDropdownOpen] = useState(false);
  const containerSearchRef = useRef<HTMLDivElement>(null);
  const [manualActualContainerNo, setManualActualContainerNo] = useState('');
  const [manualBlNumber, setManualBlNumber] = useState('');
  const [manualLoadingDate, setManualLoadingDate] = useState('');
  const [manualActualEtaDate, setManualActualEtaDate] = useState('');
  const [manualGraceEtaDate, setManualGraceEtaDate] = useState('');
  const [manualEtaDateInput, setManualEtaDateInput] = useState('');
  const [mlPredictedPortDate, setMlPredictedPortDate] = useState('');
  const [mlPredictedEta, setMlPredictedEta] = useState('');
  const [mlConfidence, setMlConfidence] = useState<number | null>(null);
  const [mlNewsRiskScore, setMlNewsRiskScore] = useState<number | null>(null);
  const [manualBufferDays, setManualBufferDays] = useState(7);
  const [manualStatusInput, setManualStatusInput] = useState('In Transit');
  const [originalStatusInput, setOriginalStatusInput] = useState('In Transit');
  const [statusConfirmModal, setStatusConfirmModal] = useState<StatusConfirmPayload | null>(null);
  const [statusSuccessModal, setStatusSuccessModal] = useState<StatusSuccessPayload | null>(null);
  const [manualDeliveryDate, setManualDeliveryDate] = useState('');
  const [originalDeliveryDate, setOriginalDeliveryDate] = useState('');
  const [manualShippedFrom, setManualShippedFrom] = useState('Ningbo / Shanghai, China');
  const [manualShippedTo, setManualShippedTo] = useState('India Port');
  const [manualShippingCompany, setManualShippingCompany] = useState('MSC');
  const [applyFilingBuffer, setApplyFilingBuffer] = useState(true);
  const [isSettingManualEta, setIsSettingManualEta] = useState(false);
  const [manualEtaStatus, setManualEtaStatus] = useState<{ type: 'success' | 'error'; message: string } | null>(null);
  const [manualEtaLastUpdated, setManualEtaLastUpdated] = useState<string | null>(null);
  const [isBulkExcelModalOpen, setIsBulkExcelModalOpen] = useState(false);

  // Container Remarks & Status Timeline state (Container-wise chronological records)
  const [containerRemarks, setContainerRemarks] = useState<Array<{ _id?: string; date: string; remarks: string; createdAt?: string; createdBy?: string }>>([]);
  const [containerEtaHistory, setContainerEtaHistory] = useState<Array<{ timestamp: string; actor: string; role: string; source: string; prevPortDate?: string; newPortDate?: string; prevEta?: string; newEta?: string; reason?: string; summary: string }>>([]);
  const [expandedAdminAgentRemarks, setExpandedAdminAgentRemarks] = useState<Record<string, boolean>>({});
  const [remarkDateInput, setRemarkDateInput] = useState<string>(() => new Date().toISOString().slice(0, 10));
  const [remarkTextInput, setRemarkTextInput] = useState<string>('');
  const [isSavingRemark, setIsSavingRemark] = useState<boolean>(false);
  const [remarkFeedback, setRemarkFeedback] = useState<{ type: 'success' | 'error'; message: string } | null>(null);

  // Correction & New Container Creation state
  const [isNewContainerMode, setIsNewContainerMode] = useState(false);
  const [newContainerInput, setNewContainerInput] = useState('');
  const [isEditingContainerNumber, setIsEditingContainerNumber] = useState(false);
  const [editedAliasInput, setEditedAliasInput] = useState('');
  const [datePasteInput, setDatePasteInput] = useState('');
  const [detectedPasteDate, setDetectedPasteDate] = useState<FlexibleDateResult | null>(null);
  const [copiedActualNo, setCopiedActualNo] = useState(false);

  // JSONCargo API Key Stats state
  const [apiStats, setApiStats] = useState<any | null>(null);
  const [newApiKeyInput, setNewApiKeyInput] = useState('');
  const [isUpdatingApiKey, setIsUpdatingApiKey] = useState(false);
  const [apiKeyUpdateStatus, setApiKeyUpdateStatus] = useState<{ type: 'success' | 'error'; message: string } | null>(null);

  const handleUpdateApiKey = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newApiKeyInput.trim()) {
      setApiKeyUpdateStatus({ type: 'error', message: 'Please enter a JSONCargo API key' });
      return;
    }
    setIsUpdatingApiKey(true);
    setApiKeyUpdateStatus(null);
    try {
      const res = await fetch('/api/admin/jsoncargo-stats', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ apiKey: newApiKeyInput.trim() }),
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        throw new Error(data.error || 'Failed to verify API key with JSONCargo');
      }
      setApiKeyUpdateStatus({
        type: 'success',
        message: data.message || 'JSONCargo API key verified and updated successfully!',
      });
      setNewApiKeyInput('');
      fetchApiStats();
    } catch (err: any) {
      setApiKeyUpdateStatus({ type: 'error', message: err.message || 'API key update failed' });
    } finally {
      setIsUpdatingApiKey(false);
    }
  };




  // Search-First Table state
  const [searchQuery, setSearchQuery] = useState('');
  // Filter States for Dedicated Selectable Lists (Main Mark, Sub Mark, Receipt, etc.)
  const [selectedMainMarks, setSelectedMainMarks] = useState<Set<string>>(new Set());
  const [selectedSubMarks, setSelectedSubMarks] = useState<Set<string>>(new Set());
  const [selectedReceipts, setSelectedReceipts] = useState<Set<string>>(new Set());
  const [selectedContainersFilter, setSelectedContainersFilter] = useState<Set<string>>(new Set());
  const [selectedCarriersFilter, setSelectedCarriersFilter] = useState<Set<string>>(new Set());
  const [selectedStatusesFilter, setSelectedStatusesFilter] = useState<Set<string>>(new Set());
  const [receiptDateFrom, setReceiptDateFrom] = useState('');
  const [receiptDateTo, setReceiptDateTo] = useState('');
  const [showLateOnly, setShowLateOnly] = useState(false);
  const [activeAdminFilterPanel, setActiveAdminFilterPanel] = useState(true);

  const [shipments, setShipments] = useState<any[]>([]);
  const [isSearching, setIsSearching] = useState(false);
  const [hasSearched, setHasSearched] = useState(false);
  const [tableStatus, setTableStatus] = useState<{ type: 'success' | 'error'; message: string } | null>(null);

  // Multi-select & Bulk actions state
  const [selectedIds, setSelectedIds] = useState<string[]>([]);

  // Modals state
  const [editingShipment, setEditingShipment] = useState<any | null>(null);
  const [isBulkEditOpen, setIsBulkEditOpen] = useState(false);
  const [isDownloadingRates, setIsDownloadingRates] = useState(false);
  const [isDownloadingReceiptRates, setIsDownloadingReceiptRates] = useState(false);
  const [isRateModalOpen, setIsRateModalOpen] = useState(false);
  const [selectedContainerForModal, setSelectedContainerForModal] = useState<string>('ALL');
  const [bulkEditData, setBulkEditData] = useState({
    container: '',
    containerNumber: '',
    blNumber: '',
    shippingLine: '',
    warehouse: '',
    stockstatus: '',
  });
  const [isAddEntryOpen, setIsAddEntryOpen] = useState(false);
  const [newEntryData, setNewEntryData] = useState({
    receipt: '',
    container: '',
    containerNumber: '',
    blNumber: '',
    shippingLine: 'MSC',
    mainMarka: '',
    subMarka: '',
    date: '',
    english: '',
    commodity: '',
    quantity: '',
    weight: '',
    volume: '',
    rate: '',
    warehouse: '',
    warehouseEntry: '',
    stockstatus: 'In stock',
    packaging: '',
    eta: 'N/A',
    status: 'Pending',
  });

  // Late Containers State
  const [lateContainers, setLateContainers] = useState<any[]>([]);
  const [lateContainersLoading, setLateContainersLoading] = useState(false);
  const [showLatePanel, setShowLatePanel] = useState(true);

  // 1. Check Authentication on Mount (auto-restores persistent session across browser/tab closes)
  useEffect(() => {
    verifyOrRestoreAuthSession()
      .then((data) => {
        if (data && data.authenticated) {
          setAuthUserData(data);
          if (data.role === 'staff') {
            router.push('/admin/view');
          } else if (data.role === 'biller') {
            router.push('/biller');
          } else if (data.role === 'dispatcher') {
            router.push('/dispatcher');
          } else if (data.role === 'admin' && !data.adminAccessGranted) {
            setAdminAccessDenied(true);
            setIsAuthenticated(false);
          } else {
            setIsAuthenticated(true);
            setCurrentUserRole(data.role || null);
            fetchDistinctContainers();
            fetchContainerFleet();
            fetchApiStats();
            fetchLateContainers();
            fetchDynamicShippingLines();
            fetchAdminQueriesBadge();
          }
        } else {
          router.push('/admin/login');
        }
      })
      .catch(() => {
        router.push('/admin/login');
      });
  }, [router]);

  const fetchDistinctContainers = async () => {
    try {
      const res = await fetch('/api/admin/containers');
      const data = await res.json();
      if (res.ok && data.containers && data.containers.length > 0) {
        setDistinctContainers(data.containers);
        if (!selectedContainer) {
          setSelectedContainer(data.containers[0]);
          setManualEtaContainer(data.containers[0]);
          handleContainerSelectionChange(data.containers[0]);
        }
      }
    } catch {
      // Ignore initial container list errors
    }
  };

  const fetchContainerFleet = async () => {
    setIsContainerFleetLoading(true);
    try {
      const res = await fetch('/api/containers/list');
      const data = await res.json();
      if (res.ok && data.containers) {
        setContainerFleet(data.containers);
      }
    } catch {
      // Ignore fleet error
    } finally {
      setIsContainerFleetLoading(false);
    }
  };



  const handleJumpToManualEta = (containerAlias: string, company?: string) => {
    setActiveAdminTab('manual-eta');
    if (containerAlias) {
      setManualEtaContainer(containerAlias);
      setContainerSearchInput(containerAlias);
      setSelectedContainer(containerAlias);
      handleContainerSelectionChange(containerAlias);
    }
    if (company) {
      setManualShippingCompany(company);
    }
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const fetchLateContainers = async () => {
    setLateContainersLoading(true);
    try {
      const res = await fetch('/api/admin/late-containers');
      const data = await res.json();
      if (res.ok) {
        setLateContainers(data.lateContainers || []);
      }
    } catch {
      // Non-critical, silent fail
    } finally {
      setLateContainersLoading(false);
    }
  };

  // Auto Lookup actual container & company when user selects from dropdown
  const handleContainerSelectionChange = async (alias: string) => {
    setManualEtaContainer(alias);
    setContainerSearchInput(alias);
    setEditedAliasInput(alias);
    setIsEditingContainerNumber(false);
    setDatePasteInput('');
    setDetectedPasteDate(null);
    setContainerRemarks([]);
    setRemarkTextInput('');
    setRemarkFeedback(null);
    setMlPredictedPortDate('');
    setMlPredictedEta('');
    setMlConfidence(null);
    setMlNewsRiskScore(null);
    if (!alias) return;

    try {
      const res = await fetch(`/api/admin/container-details?container=${encodeURIComponent(alias)}`);
      const data = await res.json();
      if (res.ok) {
        setManualActualContainerNo(data.containerNumber || '');
        setActualContainerNo(data.containerNumber || '');
        setBlNumber(data.blNumber || '');
        setManualBlNumber(data.blNumber || '');
        if (data.shippingLine) {
          setShippingLine(data.shippingLine);
          setManualShippingCompany(data.shippingLine);
        }
        if (data.startDate || data.loadingDate) setManualLoadingDate(data.startDate || data.loadingDate);
        if (data.rawEta || data.portDate) setManualActualEtaDate(data.rawEta || data.portDate);

        // Priority for Manual Grace Date (Customer Delivery ETA):
        // 1. data.eta (Customs clearance customer delivery ETA)
        // 2. data.destinationDate (if eta not present)
        // 3. Auto-calculated based on user rules (Rail-out: Port + 20d; Sea Port: Port + 15d)
        let resolvedGraceDate = '';
        if (data.eta && data.eta !== 'Pending' && data.eta !== 'N/A' && data.eta !== '—') {
          resolvedGraceDate = data.eta;
        } else if (data.destinationDate && data.destinationDate !== 'Pending' && data.destinationDate !== 'N/A' && data.destinationDate !== '—') {
          resolvedGraceDate = data.isRailOut ? addFilingBufferDays(data.destinationDate, 10) : data.destinationDate;
        } else if (data.rawEta || data.portDate) {
          const auto = calculateContainerEtaDates(data.rawEta || data.portDate, Boolean(data.isRailOut), undefined, data.shippedTo, data.remarks);
          resolvedGraceDate = auto.eta;
        }

        if (resolvedGraceDate) {
          setManualGraceEtaDate(resolvedGraceDate);
          setManualEtaDateInput(resolvedGraceDate);
        }
        if (data.shippedFrom) setManualShippedFrom(data.shippedFrom);
        if (data.shippedTo) setManualShippedTo(data.shippedTo);
        if (data.shippingLine) setManualShippingCompany(data.shippingLine);
        if (data.isDelivered) {
          setManualStatusInput('Delivered');
          setOriginalStatusInput('Delivered');
        } else if (data.status) {
          setManualStatusInput(data.status);
          setOriginalStatusInput(data.status);
        }
        if (data.deliveryDate) {
          setManualDeliveryDate(data.deliveryDate);
          setOriginalDeliveryDate(data.deliveryDate);
        } else {
          setManualDeliveryDate('');
          setOriginalDeliveryDate('');
        }
        if (data.etaBufferDays !== undefined) setManualBufferDays(data.etaBufferDays);
        setManualEtaLastUpdated(data.etaUpdatedAt || data.lastApiSync || null);
        setContainerRemarks(data.remarks || []);
        setContainerEtaHistory(Array.isArray(data.etaHistory) ? data.etaHistory : []);
        setMlPredictedPortDate(data.mlPredictedPortDate || '');
        setMlPredictedEta(data.mlPredictedEta || '');
        setMlConfidence(typeof data.mlConfidence === 'number' ? data.mlConfidence : null);
        setMlNewsRiskScore(typeof data.mlNewsRiskScore === 'number' ? data.mlNewsRiskScore : null);
      }
    } catch {
      // Fallback
    }
  };

  const handleSelectSearchContainer = (alias: string) => {
    setManualEtaContainer(alias);
    setContainerSearchInput(alias);
    setSelectedContainer(alias);
    setIsContainerDropdownOpen(false);
    handleContainerSelectionChange(alias);
  };

  const fetchApiStats = async () => {
    try {
      const res = await fetch('/api/admin/jsoncargo-stats');
      const data = await res.json();
      if (res.ok && !data.error) {
        setApiStats(data);
      }
    } catch {
      // Ignore stats fetch error
    }
  };

  // 2. Handle 3-Column Container Update
  const handleUpdateContainer = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedContainer || !actualContainerNo || !shippingLine) {
      setContainerUpdateStatus({ type: 'error', message: 'All 3 fields are required' });
      return;
    }

    setIsUpdatingContainer(true);
    setContainerUpdateStatus(null);

    try {
      const res = await fetch('/api/containers/update', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          container: selectedContainer,
          actualContainerNo,
          blNumber,
          shippingLine,
        }),
      });

      const data = await res.json();

      if (!res.ok) {
        throw new Error(data.error || 'Failed to update container mapping');
      }

      setContainerUpdateStatus({
        type: 'success',
        message: `Mapped alias '${selectedContainer}' to actual container '${actualContainerNo}' (${shippingLine}) and updated tracking records successfully!` + (data.syncedTracking?.eta ? ` (ETA: ${data.syncedTracking.eta})` : ''),
      });

      setActualContainerNo('');
      setBlNumber('');
      fetchDistinctContainers();
      fetchApiStats();

      if (searchQuery) {
        handleSearch();
      }
    } catch (err: any) {
      setContainerUpdateStatus({ type: 'error', message: err.message || 'Container mapping failed' });
    } finally {
      setIsUpdatingContainer(false);
    }
  };



  // Smart Date Copy-Paste Engine helpers
  const handleDatePaste = (val: string) => {
    setDatePasteInput(val);
    const parsed = parseFlexibleDate(val);
    setDetectedPasteDate(parsed);
  };

  const applyDetectedDate = (target: 'actual' | 'grace' | 'loading') => {
    if (!detectedPasteDate) return;
    if (target === 'actual') {
      setManualActualEtaDate(detectedPasteDate.iso);
      if (applyFilingBuffer && (!manualGraceEtaDate || manualGraceEtaDate === manualActualEtaDate)) {
        setManualGraceEtaDate(addFilingBufferDays(detectedPasteDate.iso, manualBufferDays));
      }
    } else if (target === 'grace') {
      setManualGraceEtaDate(detectedPasteDate.iso);
      setManualEtaDateInput(detectedPasteDate.iso);
    } else if (target === 'loading') {
      setManualLoadingDate(detectedPasteDate.iso);
    }
  };

  // 3.5 Handle Adding Container-Wise Status Remark ("Done" / "Add Remark")
  const handleAddContainerRemark = async () => {
    let targetContainer = manualEtaContainer.trim();
    if (!targetContainer && containerSearchInput.trim()) {
      targetContainer = containerSearchInput.trim();
    }
    const effectiveContainer = isNewContainerMode ? newContainerInput.trim() : targetContainer;

    if (!effectiveContainer) {
      setRemarkFeedback({ type: 'error', message: 'Please select or enter a container identifier above first.' });
      return;
    }

    if (!remarkDateInput.trim()) {
      setRemarkFeedback({ type: 'error', message: 'Please enter a valid status date.' });
      return;
    }

    if (!remarkTextInput.trim()) {
      setRemarkFeedback({ type: 'error', message: 'Please enter container status / remarks text.' });
      return;
    }

    setIsSavingRemark(true);
    setRemarkFeedback(null);

    try {
      const res = await fetch('/api/containers/remarks', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          container: effectiveContainer,
          date: remarkDateInput.trim(),
          remarks: remarkTextInput.trim(),
          createdBy: 'Admin',
        }),
      });

      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to save container remark');

      setContainerRemarks(data.remarks || []);
      setRemarkTextInput('');
      setRemarkFeedback({
        type: 'success',
        message: data.message || `Status remark recorded for container '${effectiveContainer}'!`,
      });
      setTimeout(() => setRemarkFeedback(null), 4000);
    } catch (err: any) {
      setRemarkFeedback({ type: 'error', message: err.message || 'Failed to record remark' });
    } finally {
      setIsSavingRemark(false);
    }
  };

  // Handle Deleting a Container Remark
  const handleDeleteContainerRemark = async (remarkId: string) => {
    let targetContainer = manualEtaContainer.trim() || (isNewContainerMode ? newContainerInput.trim() : containerSearchInput.trim());
    if (!targetContainer || !remarkId) return;

    if (!confirm('Are you sure you want to delete this container remark record?')) return;

    try {
      const res = await fetch('/api/containers/remarks', {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          container: targetContainer,
          remarkId,
        }),
      });

      const data = await res.json();
      if (res.ok) {
        setContainerRemarks(data.remarks || []);
        setRemarkFeedback({ type: 'success', message: 'Container remark deleted successfully.' });
        setTimeout(() => setRemarkFeedback(null), 3000);
      } else {
        throw new Error(data.error || 'Failed to delete remark');
      }
    } catch (err: any) {
      setRemarkFeedback({ type: 'error', message: err.message || 'Delete remark failed' });
    }
  };

  // 4. Handle Manual ETA Date & Container Update/Create Override (Zero API Dependency)
  const handleManualEtaOverrideSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    let targetContainer = manualEtaContainer.trim();
    if (!targetContainer && containerSearchInput.trim()) {
      const match = allSearchableContainers.find(
        (c) =>
          c.alias.toLowerCase() === containerSearchInput.trim().toLowerCase() ||
          (c.containerNumber && c.containerNumber.toLowerCase() === containerSearchInput.trim().toLowerCase())
      );
      targetContainer = match ? match.alias : containerSearchInput.trim();
      setManualEtaContainer(targetContainer);
    }
    const effectiveContainer = isNewContainerMode ? newContainerInput.trim() : targetContainer;

    if (!effectiveContainer) {
      setManualEtaStatus({ type: 'error', message: 'Please select or enter a container identifier' });
      return;
    }

    if (!manualActualEtaDate && !manualGraceEtaDate && !manualLoadingDate && !manualStatusInput && !manualDeliveryDate.trim()) {
      setManualEtaStatus({ type: 'error', message: 'Please enter at least an Arrival ETA Date, Loading Date, Delivery Date, or Status' });
      return;
    }

    let effectiveDeliveryDate = manualDeliveryDate.trim();
    const origDelivered = Boolean(originalStatusInput && /deliver/i.test(originalStatusInput));
    const nextDelivered = Boolean(manualStatusInput && /deliver/i.test(manualStatusInput));
    let confirmUndeliverText = '';
    if (origDelivered && !nextDelivered) {
      const typedUndo = window.prompt(
        `Container '${effectiveContainer}' is currently Delivered. To revert it back to '${manualStatusInput || 'In Transit'}', type the word UNDELIVERED below:`
      );
      if (!typedUndo || !/^undeliver(?:ed)?$/i.test(typedUndo.trim())) {
        setManualStatusInput(originalStatusInput);
        setManualEtaStatus({
          type: 'error',
          message: 'Confirmation required: type "UNDELIVERED" in the prompt to revert a Delivered container.',
        });
        return;
      }
      confirmUndeliverText = typedUndo.trim();
    }

    if ((manualStatusInput.toLowerCase().includes('deliver') || nextDelivered) && !effectiveDeliveryDate) {
      const entered = prompt('Container is marked as Delivered. Please enter the Delivery Date (YYYY-MM-DD):', originalDeliveryDate || new Date().toISOString().slice(0, 10));
      if (!entered || !entered.trim()) {
        setManualEtaStatus({ type: 'error', message: 'Delivery Date is mandatory when marking container as Delivered.' });
        return;
      }
      effectiveDeliveryDate = entered.trim();
      setManualDeliveryDate(effectiveDeliveryDate);
    }

    let confirmDeliveryDateChange1 = false;
    let confirmDeliveryDateChange2 = '';
    if (
      origDelivered &&
      nextDelivered &&
      originalDeliveryDate &&
      effectiveDeliveryDate &&
      effectiveDeliveryDate !== originalDeliveryDate
    ) {
      const ok1 = window.confirm(
        `Confirmation 1/2: Container '${effectiveContainer}' is already Delivered and its Delivery Date is set to ${originalDeliveryDate}.\n\nAre you sure you want to change the Delivery Date to ${effectiveDeliveryDate}?`
      );
      if (!ok1) {
        setManualDeliveryDate(originalDeliveryDate);
        return;
      }
      const typedNewDate = window.prompt(
        `Confirmation 2/2: To confirm changing Delivery Date from ${originalDeliveryDate} to ${effectiveDeliveryDate}, type the new Delivery Date (${effectiveDeliveryDate}) below:`
      );
      if (!typedNewDate || typedNewDate.trim() !== effectiveDeliveryDate) {
        setManualDeliveryDate(originalDeliveryDate);
        setManualEtaStatus({
          type: 'error',
          message: `Delivery date change cancelled: must confirm twice and re-enter "${effectiveDeliveryDate}".`,
        });
        return;
      }
      confirmDeliveryDateChange1 = true;
      confirmDeliveryDateChange2 = typedNewDate.trim();
    }

    setIsSettingManualEta(true);
    setManualEtaStatus(null);

    try {
      const isRail = isRailOutDestination(manualShippedTo, containerRemarks);
      const railInfo = calculateRailTransitInfo(manualShippedTo, containerRemarks);
      const calculatedDestDate = isRail && manualActualEtaDate
        ? addFilingBufferDays(manualActualEtaDate, railInfo.railTransitDays)
        : (isRail && manualGraceEtaDate ? addFilingBufferDays(manualGraceEtaDate, -10) : (manualActualEtaDate || manualGraceEtaDate));
      const res = await fetch('/api/containers/manual-eta', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          container: effectiveContainer,
          newContainerAlias: isEditingContainerNumber && editedAliasInput.trim() && editedAliasInput.trim() !== effectiveContainer ? editedAliasInput.trim() : undefined,
          containerNumber: manualActualContainerNo.trim(),
          blNumber: manualBlNumber.trim(),
          loadingDate: manualLoadingDate,
          startDate: manualLoadingDate,
          rawEta: manualActualEtaDate,
          portDate: manualActualEtaDate,
          manualEta: manualGraceEtaDate,
          eta: manualGraceEtaDate,
          destinationDate: calculatedDestDate,
          etaBufferDays: manualBufferDays,
          status: manualStatusInput,
          deliveryDate: effectiveDeliveryDate,
          isDelivered: manualStatusInput.toLowerCase().includes('deliver') || Boolean(effectiveDeliveryDate),
          confirmUndeliverText: confirmUndeliverText || undefined,
          confirmDeliveryDateChange1: confirmDeliveryDateChange1 || undefined,
          confirmDeliveryDateChange2: confirmDeliveryDateChange2 || undefined,
          shippedFrom: manualShippedFrom,
          shippedTo: manualShippedTo,
          shippingLine: manualShippingCompany,
          applyFilingBuffer,
          isNewContainer: isNewContainerMode,
          newRemark: remarkTextInput.trim() ? {
            date: remarkDateInput.trim(),
            remarks: remarkTextInput.trim(),
          } : undefined,
        }),
      });

      const data = await res.json();

      if (!res.ok) throw new Error(data.error || 'Failed to update container dates');

      const savedAlias = data.container || effectiveContainer;

      if (data.remarks) {
        setContainerRemarks(data.remarks);
        setRemarkTextInput('');
      }

      setManualEtaStatus({
        type: 'success',
        message: data.message || `Successfully updated dates & details for container '${savedAlias}'!`,
      });
      setOriginalStatusInput(data.status || manualStatusInput);
      const savedDelivDate = data.deliveryDate !== undefined ? String(data.deliveryDate || '') : effectiveDeliveryDate;
      setManualDeliveryDate(savedDelivDate);
      setOriginalDeliveryDate(savedDelivDate);
      setStatusSuccessModal({
        targetLabel: `Container ${savedAlias}`,
        status: manualStatusInput || 'Updated',
        dateLabel: manualStatusInput.toLowerCase().includes('deliver')
          ? 'Delivery Date'
          : manualStatusInput.toLowerCase().includes('arriv') || manualStatusInput.toLowerCase().includes('clearance')
          ? 'Port Arrival Date'
          : manualLoadingDate
          ? 'Departure Date'
          : undefined,
        dateValue: manualStatusInput.toLowerCase().includes('deliver')
          ? effectiveDeliveryDate
          : manualStatusInput.toLowerCase().includes('arriv') || manualStatusInput.toLowerCase().includes('clearance')
          ? manualActualEtaDate
          : manualLoadingDate || undefined,
        message: data.message || `Container '${savedAlias}' status updated to ${manualStatusInput}.`,
      });

      if (isNewContainerMode) {
        setIsNewContainerMode(false);
        setNewContainerInput('');
      }

      setManualEtaContainer(savedAlias);
      setContainerSearchInput(savedAlias);
      setSelectedContainer(savedAlias);
      setIsEditingContainerNumber(false);

      fetchContainerFleet();
      fetchDistinctContainers();
      if (searchQuery) handleSearch();
    } catch (err: any) {
      setManualEtaStatus({ type: 'error', message: err.message || 'Container date update failed' });
    } finally {
      setIsSettingManualEta(false);
    }
  };






  // Fetch All Shipments for Full Filter Experience
  const handleFetchAllShipments = async () => {
    setIsSearching(true);
    setTableStatus(null);
    setSelectedIds([]);
    try {
      const res = await fetch('/api/admin/shipments?all=true&limit=25000');
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to load all shipments');
      setShipments(data.shipments || []);
      setHasSearched(true);
    } catch (err: any) {
      setTableStatus({ type: 'error', message: err.message || 'Error loading shipments' });
    } finally {
      setIsSearching(false);
    }
  };

  // 7. Handle Search-First Data Table
  const handleSearch = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    if (!searchQuery.trim()) {
      setShipments([]);
      setHasSearched(false);
      return;
    }

    setIsSearching(true);
    setTableStatus(null);
    setSelectedIds([]);

    try {
      const res = await fetch(`/api/admin/shipments?search=${encodeURIComponent(searchQuery.trim())}&limit=5000`);
      const data = await res.json();

      if (!res.ok) {
        throw new Error(data.error || 'Search query failed');
      }

      setShipments(data.shipments || []);
      setHasSearched(true);
    } catch (err: any) {
      setTableStatus({ type: 'error', message: err.message || 'Failed to fetch search results' });
    } finally {
      setIsSearching(false);
    }
  };


  // Derived Options for Filter Dropdowns
  const adminUniqueMainMarks = useMemo(() => [...new Set(shipments.map((s) => s.mainMarka).filter(Boolean))].sort(), [shipments]);
  const adminUniqueSubMarks = useMemo(() => [...new Set(shipments.map((s) => s.subMarka).filter(Boolean))].sort(), [shipments]);
  const adminUniqueReceipts = useMemo(() => [...new Set(shipments.map((s) => s.receipt).filter(Boolean))].sort(), [shipments]);
  const adminUniqueContainers = useMemo(() => [...new Set(shipments.map((s) => s.container).filter(Boolean))].sort(), [shipments]);
  const adminUniqueCarriers = useMemo(() => [...new Set(shipments.map((s) => s.shippingLine).filter(Boolean))].sort(), [shipments]);
  const adminUniqueStatuses = useMemo(() => [...new Set(shipments.map((s) => s.status).filter(Boolean))].sort(), [shipments]);

  // Counts and multi-container detection for duplicate receipts
  const adminReceiptCounts = useMemo(() => {
    const c: Record<string, number> = {};
    shipments.forEach((s) => {
      const k = s.receipt || '';
      if (k) c[k] = (c[k] || 0) + 1;
    });
    return c;
  }, [shipments]);

  const adminReceiptContainers = useMemo(() => {
    const map = new Map<string, Set<string>>();
    shipments.forEach((s) => {
      const r = s.receipt || '';
      if (r) {
        if (!map.has(r)) map.set(r, new Set());
        if (s.container) map.get(r)!.add(s.container);
      }
    });
    return map;
  }, [shipments]);

  // Filtered shipments based on selectable lists
  const filteredAdminShipments = useMemo(() => {
    return shipments.filter((item) => {
      const turnaround = getDeliveryTurnaroundStatus(item.date, item.eta, item.uploadedAt);

      if (showLateOnly && !turnaround.isLate) return false;
      if (selectedMainMarks.size > 0 && (!item.mainMarka || !selectedMainMarks.has(item.mainMarka))) return false;
      if (selectedSubMarks.size > 0 && (!item.subMarka || !selectedSubMarks.has(item.subMarka))) return false;
      if (selectedReceipts.size > 0 && !selectedReceipts.has(item.receipt)) return false;
      if (selectedContainersFilter.size > 0 && !selectedContainersFilter.has(item.container)) return false;
      if (selectedCarriersFilter.size > 0 && !selectedCarriersFilter.has(item.shippingLine)) return false;
      if (selectedStatusesFilter.size > 0 && !selectedStatusesFilter.has(item.status)) return false;

      // Receipt Date Range Filter
      if (receiptDateFrom || receiptDateTo) {
        const rDate = parseReceiptDate(item.date) || (item.uploadedAt ? new Date(item.uploadedAt) : null);
        if (!rDate) return false;
        if (receiptDateFrom && rDate < new Date(receiptDateFrom)) return false;
        if (receiptDateTo && rDate > new Date(receiptDateTo + 'T23:59:59')) return false;
      }

      return true;
    });
  }, [
    shipments,
    showLateOnly,
    selectedMainMarks,
    selectedSubMarks,
    selectedReceipts,
    selectedContainersFilter,
    selectedCarriersFilter,
    selectedStatusesFilter,
    receiptDateFrom,
    receiptDateTo,
  ]);

  const activeAdminFiltersCount = useMemo(() => {
    let c = 0;
    if (selectedMainMarks.size > 0) c++;
    if (selectedSubMarks.size > 0) c++;
    if (selectedReceipts.size > 0) c++;
    if (selectedContainersFilter.size > 0) c++;
    if (selectedCarriersFilter.size > 0) c++;
    if (selectedStatusesFilter.size > 0) c++;
    if (receiptDateFrom || receiptDateTo) c++;
    if (showLateOnly) c++;
    return c;
  }, [
    selectedMainMarks,
    selectedSubMarks,
    selectedReceipts,
    selectedContainersFilter,
    selectedCarriersFilter,
    selectedStatusesFilter,
    receiptDateFrom,
    receiptDateTo,
    showLateOnly,
  ]);

  const resetAdminFilters = () => {
    setSelectedMainMarks(new Set());
    setSelectedSubMarks(new Set());
    setSelectedReceipts(new Set());
    setSelectedContainersFilter(new Set());
    setSelectedCarriersFilter(new Set());
    setSelectedStatusesFilter(new Set());
    setReceiptDateFrom('');
    setReceiptDateTo('');
    setShowLateOnly(false);
  };

  // Checkbox Helpers
  const toggleSelectAll = () => {
    if (selectedIds.length === filteredAdminShipments.length && filteredAdminShipments.length > 0) {
      setSelectedIds([]);
    } else {
      setSelectedIds(filteredAdminShipments.map((s) => s._id));
    }
  };

  const toggleSelectRow = (id: string) => {
    if (selectedIds.includes(id)) {
      setSelectedIds(selectedIds.filter((i) => i !== id));
    } else {
      setSelectedIds([...selectedIds, id]);
    }
  };

  // Single Row Operations
  const handleDeleteShipment = async (id: string) => {
    if (!confirm('Are you sure you want to delete this shipment record?')) return;

    try {
      const res = await fetch(`/api/admin/shipments?id=${id}`, { method: 'DELETE' });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to delete');

      setShipments(shipments.filter((s) => s._id !== id));
      setSelectedIds(selectedIds.filter((i) => i !== id));
      setTableStatus({ type: 'success', message: 'Shipment deleted successfully' });
    } catch (err: any) {
      setTableStatus({ type: 'error', message: err.message || 'Delete failed' });
    }
  };

  const handleSaveSingleEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingShipment) return;

    try {
      const res = await fetch('/api/admin/shipments', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          id: editingShipment._id,
          receipt: editingShipment.receipt,
          container: editingShipment.container,
          containerNumber: editingShipment.containerNumber,
          blNumber: editingShipment.blNumber || '',
          shippingLine: editingShipment.shippingLine,
          english: editingShipment.english,
          commodity: editingShipment.commodity,
          quantity: editingShipment.quantity,
          weight: editingShipment.weight,
          volume: editingShipment.volume,
          warehouse: editingShipment.warehouse,
          stockstatus: editingShipment.stockstatus,
          date: editingShipment.date,
          rate: editingShipment.rate,
          mainMarka: editingShipment.mainMarka,
          subMarka: editingShipment.subMarka,
          warehouseEntry: editingShipment.warehouseEntry,
          eta: editingShipment.eta,
          status: editingShipment.status,
        }),
      });

      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Update failed');

      setShipments(shipments.map((s) => (s._id === editingShipment._id ? data.shipment : s)));
      setEditingShipment(null);
      setTableStatus({ type: 'success', message: 'Shipment updated successfully' });
    } catch (err: any) {
      setTableStatus({ type: 'error', message: err.message || 'Update failed' });
    }
  };

  const handleCreateNewEntry = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newEntryData.receipt || !newEntryData.container) {
      alert('Receipt No and Container are required');
      return;
    }

    try {
      const res = await fetch('/api/admin/shipments', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'create',
          shipment: newEntryData,
        }),
      });

      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to create shipment');

      setShipments([data.shipment, ...shipments]);
      setIsAddEntryOpen(false);
      setNewEntryData({
        receipt: '',
        container: '',
        containerNumber: '',
        blNumber: '',
        shippingLine: 'MSC',
        mainMarka: '',
        subMarka: '',
        date: '',
        english: '',
        commodity: '',
        quantity: '',
        weight: '',
        volume: '',
        rate: '',
        warehouse: '',
        warehouseEntry: '',
        stockstatus: 'In stock',
        packaging: '',
        eta: 'N/A',
        status: 'Pending',
      });
      setTableStatus({ type: 'success', message: 'New shipment added directly to database (Zero API calls)' });
      fetchDistinctContainers();
    } catch (err: any) {
      setTableStatus({ type: 'error', message: err.message || 'Failed to create shipment' });
    }
  };

  // Bulk Actions
  const handleBulkDelete = async () => {
    if (selectedIds.length === 0) return;
    if (!confirm(`Are you sure you want to delete ${selectedIds.length} selected shipment(s)?`)) return;

    try {
      const res = await fetch('/api/admin/shipments', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'bulk-delete', ids: selectedIds }),
      });

      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Bulk delete failed');

      setShipments(shipments.filter((s) => !selectedIds.includes(s._id)));
      setSelectedIds([]);
      setTableStatus({ type: 'success', message: `Bulk deleted ${data.count} shipments` });
    } catch (err: any) {
      setTableStatus({ type: 'error', message: err.message || 'Bulk delete failed' });
    }
  };

  const handleBulkEditSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (selectedIds.length === 0) return;

    try {
      const res = await fetch('/api/admin/shipments', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'bulk-edit',
          ids: selectedIds,
          updateData: bulkEditData,
        }),
      });

      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Bulk edit failed');

      setIsBulkEditOpen(false);
      setSelectedIds([]);
      handleSearch();
      setTableStatus({ type: 'success', message: `Bulk updated ${data.count} shipments` });
    } catch (err: any) {
      setTableStatus({ type: 'error', message: err.message || 'Bulk edit failed' });
    }
  };



  // Logout
  const handleLogout = async () => {
    await fetch('/api/auth/logout', { method: 'POST' });
    try {
      await clearMobileSession();
    } catch {}
    window.location.href = '/admin/login?logged_out=true';
  };

  const filteredContainerFleet = useMemo(() => {
    if (!containerFleetSearch.trim()) return containerFleet;
    const q = containerFleetSearch.toLowerCase();
    return containerFleet.filter((c) =>
      c.container?.toLowerCase().includes(q) ||
      c.containerNumber?.toLowerCase().includes(q) ||
      c.shippingLine?.toLowerCase().includes(q) ||
      c.shippedFrom?.toLowerCase().includes(q) ||
      c.shippedTo?.toLowerCase().includes(q) ||
      c.status?.toLowerCase().includes(q)
    );
  }, [containerFleet, containerFleetSearch]);

  useEffect(() => {
    const handleClickOutside = (e: MouseEvent) => {
      if (containerSearchRef.current && !containerSearchRef.current.contains(e.target as Node)) {
        setIsContainerDropdownOpen(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);

  useEffect(() => {
    if (manualEtaContainer) {
      setContainerSearchInput(manualEtaContainer);
    }
  }, [manualEtaContainer]);

  const allSearchableContainers = useMemo(() => {
    const map = new Map<string, { alias: string; containerNumber?: string; shippingLine?: string; eta?: string; status?: string }>();

    if (Array.isArray(containerFleet)) {
      containerFleet.forEach((c) => {
        const alias = c?.container || c?.alias;
        if (alias && typeof alias === 'string') {
          map.set(alias.toUpperCase(), {
            alias,
            containerNumber: c.containerNumber || '',
            shippingLine: c.shippingLine || '',
            eta: (c.eta && c.eta !== 'N/A' && c.eta !== 'Pending') ? c.eta : (c.destinationDate || ''),
            status: c.status || '',
          });
        }
      });
    }

    if (Array.isArray(distinctContainers)) {
      distinctContainers.forEach((alias) => {
        if (alias && typeof alias === 'string') {
          const upper = alias.toUpperCase();
          if (!map.has(upper)) {
            map.set(upper, {
              alias,
              containerNumber: '',
              shippingLine: '',
              eta: '',
              status: '',
            });
          }
        }
      });
    }

    return Array.from(map.values()).sort((a, b) =>
      a.alias.localeCompare(b.alias, undefined, { numeric: true, sensitivity: 'base' })
    );
  }, [containerFleet, distinctContainers]);

  const filteredSearchContainers = useMemo(() => {
    const q = containerSearchInput.trim().toLowerCase();
    if (!q) return allSearchableContainers;
    const skDecoded = decodeSundayKiteContainer(containerSearchInput);
    return allSearchableContainers.filter((item) => {
      const pubCode = encodeSundayKiteContainer(item.alias).toLowerCase();
      const matchAlias = item.alias.toLowerCase().includes(q);
      const matchPublicCode = pubCode.includes(q) || Boolean(skDecoded.valid && skDecoded.matchRegex?.test(item.alias));
      const matchNumber = item.containerNumber ? item.containerNumber.toLowerCase().includes(q) : false;
      const matchLine = item.shippingLine ? item.shippingLine.toLowerCase().includes(q) : false;
      return matchAlias || matchPublicCode || matchNumber || matchLine;
    });
  }, [allSearchableContainers, containerSearchInput]);

  if (adminAccessDenied) {
    return (
      <div className="min-h-screen bg-slate-950 text-white flex flex-col items-center justify-center p-4">
        <div className="max-w-md w-full bg-slate-900 border border-amber-500/30 rounded-3xl p-8 shadow-2xl text-center space-y-5">
          <div className="inline-flex p-4 rounded-2xl bg-amber-500/10 border border-amber-500/30 text-amber-400">
            <Lock className="w-8 h-8" />
          </div>
          <div>
            <h2 className="text-xl font-black text-white">Admin Access Restricted</h2>
            <p className="text-xs text-amber-400 font-bold uppercase tracking-wider mt-1">
              Developer Grant Required
            </p>
          </div>
          <div className="p-4 rounded-2xl bg-slate-950 border border-slate-800 text-left text-xs space-y-2 text-slate-300">
            <p className="leading-relaxed">
              Your credentials are valid, but Admin Access has not yet been granted to this account by the Developer.
            </p>
            <p className="leading-relaxed text-slate-400">
              <strong className="text-white">Rule:</strong> Admin access is strictly provided by Developer Login. Please request the Developer to grant Admin Access for username{' '}
              <span className="font-mono text-cyan-300 font-bold">@{authUserData?.username || 'admin'}</span> from the Developer Console.
            </p>
          </div>
          <div className="flex items-center justify-center space-x-3 pt-2">
            <button
              onClick={() => window.location.reload()}
              className="px-4 py-2.5 rounded-xl bg-cyan-600 hover:bg-cyan-500 text-white text-xs font-bold transition flex items-center space-x-1.5 shadow-md shadow-cyan-600/20"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              <span>Check Status (Refresh)</span>
            </button>
            <button
              onClick={handleLogout}
              className="px-4 py-2.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-300 text-xs font-bold transition flex items-center space-x-1.5"
            >
              <LogOut className="w-3.5 h-3.5" />
              <span>Logout</span>
            </button>
          </div>
        </div>
      </div>
    );
  }

  if (isAuthenticated === null) {
    return (
      <div className="min-h-screen bg-slate-900 text-white flex items-center justify-center">
        <div className="flex items-center space-x-3">
          <div className="w-6 h-6 border-2 border-blue-400 border-t-transparent rounded-full animate-spin"></div>
          <span>Verifying Admin Authorization...</span>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-slate-100 text-slate-800 flex flex-col font-sans">
      {/* Admin Navbar */}
      <header className="bg-white text-slate-800 shadow-sm sticky top-0 z-30 border-b border-slate-200">
        <div className="max-w-7xl mx-auto px-3 sm:px-6 lg:px-8 py-2 sm:py-0 min-h-16 flex flex-wrap items-center justify-between gap-2.5">
          <div className="flex items-center space-x-2.5 sm:space-x-3">
            <div className="p-1.5 sm:p-2 bg-blue-600 rounded-xl text-white shadow-md shadow-blue-600/20 shrink-0">
              <ShieldCheck className="w-4 h-4 sm:w-5 sm:h-5" />
            </div>
            <div>
              <div className="flex items-center space-x-1.5">
                <span className="font-black text-xs sm:text-sm tracking-tight text-slate-900">US INTERNATIONAL</span>
                <span className="font-black text-xs sm:text-sm tracking-tight text-blue-600">LOGISTICS</span>
              </div>
              <p className="text-[10px] sm:text-[11px] text-slate-500 font-medium hidden sm:block">China to India Super Admin Dashboard</p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-1.5 sm:gap-2">
            {/* Direct Engine Badge */}
            <div
              className="flex items-center space-x-1.5 bg-emerald-50 border border-emerald-200 px-2.5 py-1.5 rounded-xl text-xs shadow-xs"
              title="System container tracking active (Zero external API dependency)"
            >
              <Activity className="w-3.5 h-3.5 text-emerald-600" />
              <span className="text-emerald-800 font-bold">
                Tracking: <strong className="text-emerald-700 font-black">Direct</strong>
              </span>
            </div>

            <Link
              href="/biller"
              className="px-2.5 sm:px-3 py-1.5 rounded-xl bg-amber-50 hover:bg-amber-100 text-amber-800 text-xs font-bold border border-amber-300 transition flex items-center space-x-1"
            >
              <span>Biller</span>
            </Link>

            <Link
              href="/dispatcher"
              className="px-2.5 sm:px-3 py-1.5 rounded-xl bg-emerald-50 hover:bg-emerald-100 text-emerald-800 text-xs font-bold border border-emerald-300 transition flex items-center space-x-1"
            >
              <span>Dispatcher</span>
            </Link>

            {/* Sales Head Portal is restricted: ONLY Developer Admin can access */}
            {currentUserRole === 'developer' && (
              <Link
                href="/sales"
                className="px-2.5 sm:px-3 py-1.5 rounded-xl bg-purple-50 hover:bg-purple-100 text-purple-800 text-xs font-bold border border-purple-300 transition flex items-center space-x-1"
                title="Sales Head and Sales Team Portal (Developer Admin Only)"
              >
                <FileSpreadsheet className="w-3.5 h-3.5 text-purple-600" />
                <span>Sales Portal</span>
              </Link>
            )}

            <Link
              href="/operations"
              className="px-2.5 sm:px-3 py-1.5 rounded-xl bg-orange-50 hover:bg-orange-100 text-orange-800 text-xs font-bold border border-orange-300 transition flex items-center space-x-1"
              title="Operations Head Portal: Container Fleet Status, Port Dates, ETA & Public Links"
            >
              <Boxes className="w-3.5 h-3.5 text-orange-600" />
              <span>Operations Portal</span>
            </Link>

            {(currentUserRole === 'developer' || currentUserRole === 'admin') && (
              <Link
                href="/clearance"
                className="px-2.5 sm:px-3 py-1.5 rounded-xl bg-sky-50 hover:bg-sky-100 text-sky-800 text-xs font-bold border border-sky-300 transition flex items-center space-x-1"
                title="Clearance Desk: Automated Packing List, Commercial Invoice, Stamping & Loading Plans"
              >
                <FileSpreadsheet className="w-3.5 h-3.5 text-sky-600" />
                <span>Clearance Desk</span>
              </Link>
            )}

            <Link
              href="/admin/tracking-links"
              className="px-2.5 sm:px-3 py-1.5 rounded-xl bg-blue-50 hover:bg-blue-100 text-blue-800 text-xs font-bold border border-blue-300 transition flex items-center space-x-1"
              title="Public Receipt ETA Tracking Links"
            >
              <Truck className="w-3.5 h-3.5 text-blue-600" />
              <span>Receipt ETA Links</span>
            </Link>

            <Link href="/exception-report" className="px-2.5 sm:px-3 py-1.5 rounded-xl bg-rose-50 hover:bg-rose-100 text-rose-800 text-xs font-bold border border-rose-300 transition flex items-center space-x-1" title="View Exception Report">
              <AlertTriangle className="w-3.5 h-3.5 text-rose-600" />
              <span>Exception Report</span>
            </Link>

            {currentUserRole === 'developer' && (
              <Link
                href="/admin/visitors"
                className="px-2.5 sm:px-3 py-1.5 rounded-xl bg-cyan-50 hover:bg-cyan-100 text-cyan-800 text-xs font-bold border border-cyan-300 transition flex items-center space-x-1"
                title="Developer Console: User Management, Roles & Visitor Logs"
              >
                <Smartphone className="w-3.5 h-3.5 text-cyan-600" />
                <span>Developer Console</span>
              </Link>
            )}

            <Link
              href="/whatsapp"
              className="px-2.5 sm:px-3 py-1.5 rounded-xl bg-emerald-50 hover:bg-emerald-100 text-emerald-800 text-xs font-bold border border-emerald-300 transition flex items-center space-x-1"
              title="Private Employee WhatsApp QR Loading & ML Auto-Reply Portal"
            >
              <Smartphone className="w-3.5 h-3.5 text-emerald-600" />
              <span>WhatsApp QR &amp; ML</span>
            </Link>

            <Link
              href="/eway"
              className="px-2.5 sm:px-3 py-1.5 rounded-xl bg-amber-50 hover:bg-amber-100 text-amber-800 text-xs font-bold border border-amber-300 transition flex items-center space-x-1"
              title="Mobile-First E-Way Bill Portal: JSON Upload, Test, Extend & Cancel"
            >
              <Truck className="w-3.5 h-3.5 text-amber-600" />
              <span>E-Way Mobile</span>
            </Link>

            <Link
              href="/admin/view"
              className="px-2.5 sm:px-3 py-1.5 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-semibold border border-slate-200 transition"
            >
              Employee View
            </Link>

            <Link
              href="/"
              className="px-2.5 sm:px-3 py-1.5 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-semibold border border-slate-200 transition hidden xs:inline-flex"
            >
              Public Site
            </Link>

            <button
              type="button"
              onClick={() => {
                setSelectedContainerForModal('ALL');
                setIsRateModalOpen(true);
              }}
              className="px-2.5 sm:px-3 py-1.5 rounded-xl bg-indigo-50 hover:bg-indigo-100 text-indigo-800 text-xs font-bold border border-indigo-300 transition flex items-center space-x-1 shadow-2xs"
              title="Select container and download receipt-wise freight rate list in Excel format"
            >
              <FileSpreadsheet className="w-3.5 h-3.5 text-indigo-600" />
              <span className="hidden sm:inline">Download Rate List</span>
              <span className="sm:hidden">Rates</span>
            </button>

            <button
              type="button"
              onClick={() => setShowPasswordModal(true)}
              className="px-2.5 sm:px-3 py-1.5 rounded-xl bg-amber-50 hover:bg-amber-100 text-amber-800 text-xs font-bold border border-amber-300 transition flex items-center space-x-1"
              title="Change Password & Manage User Role Credentials"
            >
              <Key className="w-3.5 h-3.5 text-amber-600" />
              <span className="hidden sm:inline">Passwords</span>
            </button>

            <button
              onClick={handleLogout}
              className="p-1.5 sm:p-2 rounded-xl bg-red-50 hover:bg-red-100 text-red-600 border border-red-200 transition"
              title="Logout"
            >
              <LogOut className="w-4 h-4" />
            </button>
          </div>
        </div>
      </header>

      {/* Main Content Layout */}
      <main className="flex-1 max-w-7xl w-full mx-auto px-4 sm:px-6 lg:px-8 py-6 space-y-5">

        {/* ── EXECUTIVE KPI SUMMARY BAR ── */}
        <div className="grid grid-cols-2 lg:grid-cols-5 gap-3">
          <div
            onClick={() => {
              setActiveAdminTab('containers');
              fetchContainerFleet();
            }}
            className="bg-white border border-slate-200 hover:border-blue-400 rounded-2xl p-4 shadow-2xs transition cursor-pointer"
          >
            <div className="flex items-center justify-between text-[11px] font-bold uppercase tracking-wider text-slate-500">
              <span>Fleet Containers</span>
              <Box className="w-4 h-4 text-blue-600" />
            </div>
            <div className="mt-1.5 text-2xl font-black text-slate-900">{containerFleet.length}</div>
            <div className="text-[11px] text-slate-500 mt-0.5">
              {containerFleet.filter((c) => !c.isDelivered).length} active in transit/port
            </div>
          </div>

          <div
            onClick={() => setActiveAdminTab('shipments')}
            className="bg-white border border-slate-200 hover:border-indigo-400 rounded-2xl p-4 shadow-2xs transition cursor-pointer"
          >
            <div className="flex items-center justify-between text-[11px] font-bold uppercase tracking-wider text-slate-500">
              <span>Cargo Manifest</span>
              <Table className="w-4 h-4 text-indigo-600" />
            </div>
            <div className="mt-1.5 text-2xl font-black text-slate-900">{shipments.length}</div>
            <div className="text-[11px] text-slate-500 mt-0.5">Loaded receipt records</div>
          </div>

          <div
            onClick={() => {
              setActiveAdminTab('alerts');
              fetchLateContainers();
            }}
            className={`border rounded-2xl p-4 shadow-2xs transition cursor-pointer ${
              lateContainers.length > 0
                ? 'bg-red-50/70 border-red-200 hover:border-red-400'
                : 'bg-white border-slate-200 hover:border-emerald-400'
            }`}
          >
            <div className="flex items-center justify-between text-[11px] font-bold uppercase tracking-wider text-slate-600">
              <span>Late Alerts (&gt;45d)</span>
              <AlertTriangle className={`w-4 h-4 ${lateContainers.length > 0 ? 'text-red-600' : 'text-emerald-600'}`} />
            </div>
            <div className={`mt-1.5 text-2xl font-black ${lateContainers.length > 0 ? 'text-red-700' : 'text-emerald-700'}`}>
              {lateContainers.length}
            </div>
            <div className="text-[11px] text-slate-500 mt-0.5">Undelivered overdue cargo</div>
          </div>

          <div
            onClick={() => setActiveAdminTab('customer-queries')}
            className="bg-white border border-slate-200 hover:border-amber-400 rounded-2xl p-4 shadow-2xs transition cursor-pointer"
          >
            <div className="flex items-center justify-between text-[11px] font-bold uppercase tracking-wider text-slate-500">
              <span>Pending Queries</span>
              <HelpCircle className="w-4 h-4 text-amber-600" />
            </div>
            <div className="mt-1.5 text-2xl font-black text-amber-700">{pendingCustomerQueriesCount}</div>
            <div className="text-[11px] text-slate-500 mt-0.5">Customer tracking questions</div>
          </div>

          <div className="bg-gradient-to-br from-slate-900 to-slate-800 text-white rounded-2xl p-4 shadow-2xs flex flex-col justify-between col-span-2 lg:col-span-1">
            <div className="flex items-center justify-between text-[11px] font-bold uppercase tracking-wider text-slate-300">
              <span>Quick Actions</span>
              <Activity className="w-4 h-4 text-emerald-400" />
            </div>
            <div className="flex items-center gap-2 mt-2">
              <button
                type="button"
                onClick={() => {
                  fetchContainerFleet();
                  fetchLateContainers();
                  fetchAdminQueriesBadge();
                }}
                className="flex-1 py-1.5 px-2.5 rounded-lg bg-white/10 hover:bg-white/20 text-xs font-bold flex items-center justify-center gap-1 transition cursor-pointer"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                <span>Refresh</span>
              </button>
              <button
                type="button"
                onClick={() => setActiveAdminTab('edit-logs')}
                className="flex-1 py-1.5 px-2.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-xs font-bold flex items-center justify-center gap-1 transition cursor-pointer"
              >
                <FileText className="w-3.5 h-3.5" />
                <span>Logs</span>
              </button>
            </div>
          </div>
        </div>

        {/* ── MODERN ADMIN MENU BAR (Zero Scrollbars - Responsive Grid) ── */}
        <div className="bg-white border border-slate-200 rounded-2xl p-2 shadow-sm">
          <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-6 xl:grid-cols-11 gap-2 w-full">
            <button
              type="button"
              onClick={() => setActiveAdminTab('loader-hub')}
              className={`px-3 py-2.5 rounded-xl text-xs font-bold transition flex items-center justify-center space-x-1.5 w-full ${
                activeAdminTab === 'loader-hub'
                  ? 'bg-red-600 text-white shadow-sm'
                  : 'bg-slate-50 hover:bg-slate-100 text-slate-700 border border-slate-200'
              }`}
            >
              <Warehouse className="w-4 h-4 shrink-0" />
              <span className="truncate">Loader Hub</span>
            </button>

            <button
              type="button"
              onClick={() => setActiveAdminTab('china-sync')}
              className={`px-3 py-2.5 rounded-xl text-xs font-bold transition flex items-center justify-center space-x-1.5 w-full ${
                activeAdminTab === 'china-sync'
                  ? 'bg-indigo-600 text-white shadow-sm'
                  : 'bg-indigo-50/70 hover:bg-indigo-100 text-indigo-900 border border-indigo-200'
              }`}
            >
              <RefreshCw className="w-4 h-4 shrink-0" />
              <span className="truncate">China Sync</span>
              <span className="px-1 py-0.2 rounded-full text-[9px] font-black bg-emerald-500 text-white">AI</span>
            </button>

            <button
              type="button"
              onClick={() => setActiveAdminTab('shipping-lines')}
              className={`px-3 py-2.5 rounded-xl text-xs font-bold transition flex items-center justify-center space-x-1.5 w-full ${
                activeAdminTab === 'shipping-lines'
                  ? 'bg-indigo-600 text-white shadow-sm'
                  : 'bg-slate-50 hover:bg-slate-100 text-slate-700 border border-slate-200'
              }`}
            >
              <Anchor className="w-4 h-4 shrink-0" />
              <span className="truncate">Shipping Lines</span>
              {dynamicShippingLines.length > 0 && (
                <span className={`px-1.5 py-0.5 rounded-full text-[10px] font-black ${
                  activeAdminTab === 'shipping-lines' ? 'bg-indigo-700 text-white' : 'bg-slate-200 text-slate-700'
                }`}>
                  {dynamicShippingLines.length}
                </span>
              )}
            </button>

            <button
              type="button"
              onClick={() => setActiveAdminTab('customer-queries')}
              className={`px-3 py-2.5 rounded-xl text-xs font-bold transition flex items-center justify-center space-x-1.5 w-full ${
                activeAdminTab === 'customer-queries'
                  ? 'bg-indigo-600 text-white shadow-sm'
                  : 'bg-indigo-50/70 hover:bg-indigo-100 text-indigo-900 border border-indigo-200'
              }`}
            >
              <HelpCircle className="w-4 h-4 shrink-0" />
              <span className="truncate">Customer Queries</span>
              {pendingCustomerQueriesCount > 0 && (
                <span className="px-1.5 py-0.5 rounded-full text-[10px] font-black bg-amber-500 text-white animate-pulse">
                  {pendingCustomerQueriesCount}
                </span>
              )}
            </button>

            <button
              type="button"
              onClick={() => setActiveAdminTab('shipments')}
              className={`px-3 py-2.5 rounded-xl text-xs font-bold transition flex items-center justify-center space-x-1.5 w-full ${
                activeAdminTab === 'shipments'
                  ? 'bg-blue-600 text-white shadow-sm'
                  : 'bg-slate-50 hover:bg-slate-100 text-slate-700 border border-slate-200'
              }`}
            >
              <Table className="w-4 h-4 shrink-0" />
              <span className="truncate">Cargo Manifest</span>
              {shipments.length > 0 && (
                <span className={`px-1.5 py-0.5 rounded-full text-[10px] font-black ${
                  activeAdminTab === 'shipments' ? 'bg-blue-700 text-white' : 'bg-slate-200 text-slate-700'
                }`}>
                  {shipments.length}
                </span>
              )}
            </button>

            <button
              type="button"
              onClick={() => {
                setActiveAdminTab('containers');
                fetchContainerFleet();
              }}
              className={`px-3 py-2.5 rounded-xl text-xs font-bold transition flex items-center justify-center space-x-1.5 w-full ${
                activeAdminTab === 'containers'
                  ? 'bg-blue-600 text-white shadow-sm'
                  : 'bg-slate-50 hover:bg-slate-100 text-slate-700 border border-slate-200'
              }`}
            >
              <Box className="w-4 h-4 shrink-0" />
              <span className="truncate">Container List</span>
              {containerFleet.length > 0 && (
                <span className={`px-1.5 py-0.5 rounded-full text-[10px] font-black ${
                  activeAdminTab === 'containers' ? 'bg-blue-700 text-white' : 'bg-slate-200 text-slate-700'
                }`}>
                  {containerFleet.length}
                </span>
              )}
            </button>

            <button
              type="button"
              onClick={() => setActiveAdminTab('manual-eta')}
              className={`px-3 py-2.5 rounded-xl text-xs font-bold transition flex items-center justify-center space-x-1.5 w-full ${
                activeAdminTab === 'manual-eta'
                  ? 'bg-amber-600 text-white shadow-sm'
                  : 'bg-slate-50 hover:bg-slate-100 text-slate-700 border border-slate-200'
              }`}
            >
              <Calendar className="w-4 h-4 shrink-0" />
              <span className="truncate">Manual ETA Entry</span>
            </button>

            <button
              type="button"
              onClick={() => setActiveAdminTab('api-sync')}
              className={`px-3 py-2.5 rounded-xl text-xs font-bold transition flex items-center justify-center space-x-1.5 w-full ${
                activeAdminTab === 'api-sync'
                  ? 'bg-blue-600 text-white shadow-sm'
                  : 'bg-slate-50 hover:bg-slate-100 text-slate-700 border border-slate-200'
              }`}
            >
              <Zap className="w-4 h-4 shrink-0" />
              <span className="truncate">Container Mapping</span>
            </button>

            <button
              type="button"
              onClick={() => {
                setActiveAdminTab('alerts');
                fetchLateContainers();
              }}
              className={`px-3 py-2.5 rounded-xl text-xs font-bold transition flex items-center justify-center space-x-1.5 w-full ${
                activeAdminTab === 'alerts'
                  ? 'bg-blue-600 text-white shadow-sm'
                  : 'bg-slate-50 hover:bg-slate-100 text-slate-700 border border-slate-200'
              }`}
            >
              <AlertTriangle className="w-4 h-4 shrink-0" />
              <span className="truncate">Late Containers</span>
              {lateContainers.length > 0 && (
                <span className="px-1.5 py-0.5 rounded-full text-[10px] font-black bg-red-600 text-white">
                  {lateContainers.length}
                </span>
              )}
            </button>

            {currentUserRole === 'developer' && (
              <button
                type="button"
                onClick={() => setActiveAdminTab('users')}
                className={`px-3 py-2.5 rounded-xl text-xs font-bold transition flex items-center justify-center space-x-1.5 w-full ${
                  activeAdminTab === 'users'
                    ? 'bg-purple-600 text-white shadow-sm'
                    : 'bg-slate-50 hover:bg-slate-100 text-slate-700 border border-slate-200'
                }`}
              >
                <Users className="w-4 h-4 shrink-0" />
                <span className="truncate">Users & Roles</span>
              </button>
            )}

            <button
              type="button"
              onClick={() => setActiveAdminTab('edit-logs')}
              className={`px-3 py-2.5 rounded-xl text-xs font-bold transition flex items-center justify-center space-x-1.5 w-full ${
                activeAdminTab === 'edit-logs'
                  ? 'bg-indigo-600 text-white shadow-sm'
                  : 'bg-slate-50 hover:bg-slate-100 text-slate-700 border border-slate-200'
              }`}
            >
              <FileText className="w-4 h-4 shrink-0" />
              <span className="truncate">Edit Logs</span>
            </button>
          </div>
        </div>

        {/* ── COMPACT LATE ALERT STRIP ON OTHER TABS, FULL PANEL ON ALERTS TAB ── */}
        {activeAdminTab !== 'alerts' && lateContainers.length > 0 && (
          <div className="bg-red-50 border border-red-200 rounded-xl px-4 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs">
            <div className="flex items-center gap-2 text-red-800 font-bold">
              <AlertTriangle className="w-4 h-4 text-red-600 shrink-0" />
              <span>{lateContainers.length} Undelivered Container Item(s) Overdue &gt; 45 Days</span>
            </div>
            <button
              type="button"
              onClick={() => setActiveAdminTab('alerts')}
              className="px-3 py-1 rounded-lg bg-red-600 hover:bg-red-700 text-white font-bold text-[11px] transition cursor-pointer"
            >
              Inspect Late Containers →
            </button>
          </div>
        )}

        {/* ── LATE CONTAINERS PANEL (UNDELIVERED CARGO ONLY) ── */}
        {activeAdminTab === 'alerts' && (
          <div className="max-w-5xl mx-auto animate-fadeIn mb-6">
            <div className="bg-white border border-red-200 rounded-2xl shadow-sm overflow-hidden">
              <div
                className="flex items-center justify-between px-5 py-3.5 bg-red-50 border-b border-red-200 cursor-pointer"
                onClick={() => setShowLatePanel((v) => !v)}
              >
                <div className="flex items-center space-x-2">
                  <AlertTriangle className="w-4 h-4 text-red-600" />
                  <span className="font-black text-sm text-red-800">Late Containers (Undelivered Cargo Overdue &gt; 45 Days)</span>
                  {lateContainersLoading ? (
                    <span className="text-[11px] text-red-400">Loading...</span>
                  ) : (
                    <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-bold bg-red-600 text-white">
                      {lateContainers.length}
                    </span>
                  )}
                </div>
                <div className="flex items-center space-x-2 text-xs text-red-600 font-semibold">
                  <span>ETA &gt; 45 days from receipt</span>
                  <span>{showLatePanel ? '▲' : '▼'}</span>
                </div>
              </div>

              {showLatePanel && (
                <div className="overflow-auto max-h-80">
                  {lateContainers.length === 0 ? (
                    <div className="px-5 py-8 text-center text-sm text-gray-400 font-medium">
                      ✓ No late containers — all active undelivered cargo is within turnaround limit
                    </div>
                  ) : (
                    <table className="w-full text-xs">
                      <thead className="bg-red-50 border-b border-red-200 text-[10px] uppercase tracking-wide text-red-700">
                        <tr>
                          <th className="py-2.5 px-3 text-left font-bold">Receipt</th>
                          <th className="py-2.5 px-3 text-left font-bold">Container</th>
                          <th className="py-2.5 px-3 text-left font-bold">Carrier</th>
                          <th className="py-2.5 px-3 text-left font-bold">Commodity</th>
                          <th className="py-2.5 px-3 text-left font-bold">ETA</th>
                          <th className="py-2.5 px-3 text-left font-bold">Days Over</th>
                          <th className="py-2.5 px-3 text-left font-bold">Status</th>
                        </tr>
                      </thead>
                      <tbody>
                        {lateContainers.map((lc, i) => (
                          <tr key={lc._id} className={`border-b border-red-50 hover:bg-red-50/50 transition ${i % 2 === 0 ? 'bg-white' : 'bg-red-50/30'}`}>
                            <td className="py-2.5 px-3 font-mono font-bold text-slate-900">{lc.receipt}</td>
                            <td className="py-2.5 px-3">
                              <div className="flex items-center space-x-1">
                                <span className="inline-flex px-1.5 py-0.5 rounded text-[10px] font-bold bg-slate-100 text-slate-700">{lc.container}</span>
                                {lc.containerNumber && (
                                  <a
                                    href={getLdbRailwayTrackingUrl(lc.containerNumber)}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    onClick={() => {
                                      if (navigator.clipboard) navigator.clipboard.writeText(lc.containerNumber);
                                    }}
                                    className="px-1 py-0.5 rounded bg-emerald-50 hover:bg-emerald-100 text-emerald-800 border border-emerald-200 text-[9px] font-bold inline-flex items-center space-x-0.5 transition"
                                    title="Track on Indian Railway LDB (ldb.co.in) - Copies container no to clipboard & opens LDB"
                                  >
                                    <span>Rail LDB</span>
                                    <ExternalLink className="w-2 h-2 text-emerald-600" />
                                  </a>
                                )}
                              </div>
                            </td>
                            <td className="py-2.5 px-3">
                              {lc.shippingLine ? (
                                <a
                                  href={getCarrierTrackingUrl(lc.shippingLine, lc.containerNumber || lc.container)}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  className="inline-flex items-center space-x-1 font-bold text-[11px] text-blue-700 hover:text-blue-900 bg-blue-50 hover:bg-blue-100 px-2 py-0.5 rounded border border-blue-200 transition"
                                  title={`Click to open official ${lc.shippingLine} tracking website`}
                                >
                                  <span>{lc.shippingLine}</span>
                                  <ExternalLink className="w-2.5 h-2.5 text-blue-500" />
                                </a>
                              ) : (
                                <span className="text-slate-400">—</span>
                              )}
                            </td>
                            <td className="py-2.5 px-3 text-gray-700 max-w-[140px] truncate">{lc.commodity || '—'}</td>
                            <td className="py-2.5 px-3 font-bold text-red-700 whitespace-nowrap">{formatGlobalDate(lc.eta)}</td>
                            <td className="py-2.5 px-3">
                              <span className="inline-flex px-2 py-0.5 rounded-full text-[10px] font-black bg-red-600 text-white">+{lc.daysOverLimit}d</span>
                            </td>
                            <td className="py-2.5 px-3 text-gray-600 font-medium">{lc.status}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  )}
                </div>
              )}
            </div>
          </div>
        )}

        {/* ── TAB 2: CARGO MASTER TABLE & FLEET ANALYTICS (REDUX + TANSTACK TABLE + JS CHARTS) ── */}
        {activeAdminTab === 'containers' && (
          <div className="animate-fadeIn">
            <ReduxProvider>
              <CargoMasterTable
                onEditDates={(alias) => {
                  setManualEtaContainer(alias);
                  setContainerSearchInput(alias);
                  setSelectedContainer(alias);
                  handleContainerSelectionChange(alias);
                  setActiveAdminTab('manual-eta');
                }}
              />
            </ReduxProvider>
          </div>
        )}

        {/* ── TAB 3: MANUAL ETA & CONTAINER CONTROL (ZERO API DEPENDENCY) ── */}
        {activeAdminTab === 'manual-eta' && (
          <div className="max-w-4xl mx-auto bg-white rounded-2xl shadow-md border border-slate-200 p-6 sm:p-8 space-y-6 animate-fadeIn">
            {/* Header Banner */}
            <div className="flex flex-col sm:flex-row sm:items-center justify-between border-b border-slate-100 pb-4 gap-3">
              <div className="flex items-center space-x-3">
                <div className="w-11 h-11 rounded-xl bg-amber-500 text-white flex items-center justify-center shadow-md shrink-0">
                  <Calendar className="w-6 h-6" />
                </div>
                <div>
                  <h2 className="font-black text-slate-900 text-lg sm:text-xl">
                    Manual ETA &amp; Container Control
                  </h2>
                  <p className="text-xs text-slate-500">
                    Set destination port, actual vessel ETA, and manual grace delivery date. Zero API calls consumed.
                  </p>
                </div>
              </div>
              <div className="flex items-center space-x-2 shrink-0">
                <span className="text-[11px] font-black text-amber-800 bg-amber-100 px-3 py-1 rounded-full border border-amber-300">
                  Zero API Calls Active
                </span>
                <span className="text-[11px] font-bold text-emerald-800 bg-emerald-100 px-3 py-1 rounded-full border border-emerald-300">
                  Direct DB Sync
                </span>
              </div>
            </div>

            {/* Zero API Notice */}
            <div className="bg-amber-50 border border-amber-200 rounded-xl p-3.5 text-xs text-amber-950 flex items-start space-x-2.5">
              <Clock className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
              <div>
                <strong>Zero JSONCargo API Calls:</strong> API quota is exhausted. Updating dates, destination ports, and container numbers here directly modifies MongoDB across all receipts under this container without consuming any carrier API credits.
              </div>
            </div>

            {/* Bulk Excel Update Launcher Banner */}
            <div className="bg-gradient-to-r from-emerald-50 via-teal-50 to-blue-50 border-2 border-emerald-400 rounded-2xl p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 shadow-xs">
              <div className="flex items-center space-x-3">
                <div className="w-10 h-10 rounded-xl bg-emerald-600 text-white flex items-center justify-center shrink-0 shadow-xs">
                  <FileSpreadsheet className="w-5 h-5" />
                </div>
                <div>
                  <h3 className="text-xs sm:text-sm font-black text-slate-900">
                    Pre-Filled Bulk Excel Update (Shipping Line, Port Date, ETA &amp; ML Learning)
                  </h3>
                  <p className="text-[11px] text-slate-600">
                    Step 1: Download pre-filled Excel (with Shipping Line Name &amp; all dates) • Step 2: Edit dates &amp; re-upload • 🤖 Auto-detects changes &amp; trains ML
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setIsBulkExcelModalOpen(true)}
                className="px-4 py-2 bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-black rounded-xl transition flex items-center justify-center space-x-2 shrink-0 shadow-xs"
              >
                <FileSpreadsheet className="w-4 h-4" />
                <span>Open Bulk Excel Updater</span>
              </button>
            </div>

            {/* Success / Error Notification */}
            {manualEtaStatus && (
              <div
                className={`p-4 rounded-xl text-xs font-bold flex items-start space-x-2.5 ${
                  manualEtaStatus.type === 'success'
                    ? 'bg-emerald-50 text-emerald-900 border border-emerald-300'
                    : 'bg-red-50 text-red-900 border border-red-300'
                }`}
              >
                {manualEtaStatus.type === 'success' ? (
                  <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" />
                ) : (
                  <AlertTriangle className="w-4 h-4 text-red-600 shrink-0 mt-0.5" />
                )}
                <span>{manualEtaStatus.message}</span>
              </div>
            )}

            <form onSubmit={handleManualEtaOverrideSubmit} className="space-y-6">
              {/* ── SECTION 1: CONTAINER SELECTION & CORRECTION / NEW ENTRY ── */}
              <div className="bg-slate-50 p-5 rounded-2xl border border-slate-200 space-y-4">
                {/* Mode Selector: Existing Container vs New Container */}
                <div className="flex items-center space-x-2 p-1 bg-white rounded-xl border border-slate-200 w-fit">
                  <button
                    type="button"
                    onClick={() => {
                      setIsNewContainerMode(false);
                      if (manualEtaContainer) {
                        setContainerSearchInput(manualEtaContainer);
                        handleContainerSelectionChange(manualEtaContainer);
                      }
                    }}
                    className={`px-3.5 py-1.5 rounded-lg text-xs font-bold transition flex items-center space-x-1.5 ${
                      !isNewContainerMode
                        ? 'bg-amber-500 text-white shadow-xs font-black'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    <Search className="w-3.5 h-3.5" />
                    <span>Select Existing Container</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setIsNewContainerMode(true);
                      setNewContainerInput('');
                      setContainerSearchInput('');
                      setManualActualContainerNo('');
                      setManualBlNumber('');
                      setManualLoadingDate('');
                      setManualActualEtaDate('');
                      setManualGraceEtaDate('');
                    }}
                    className={`px-3.5 py-1.5 rounded-lg text-xs font-bold transition flex items-center space-x-1.5 ${
                      isNewContainerMode
                        ? 'bg-blue-600 text-white shadow-xs font-black'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    <Plus className="w-3.5 h-3.5" />
                    <span>+ Enter New Container</span>
                  </button>
                </div>

                {!isNewContainerMode ? (
                  /* Existing Container Picker with Search Autocomplete Combobox */
                  <div className="space-y-3">
                    <div ref={containerSearchRef} className="relative">
                      <div className="flex items-center justify-between mb-1.5">
                        <label className="block text-xs font-bold text-slate-700 uppercase tracking-wider">
                          Select Container Alias *
                        </label>
                        <span className="text-[11px] font-medium text-slate-500">
                          {allSearchableContainers.length} containers in list
                        </span>
                      </div>

                      <div className="relative">
                        <div className="absolute inset-y-0 left-0 pl-3.5 flex items-center pointer-events-none text-slate-400">
                          <Search className="w-4 h-4" />
                        </div>
                        <input
                          type="text"
                          value={containerSearchInput}
                          onChange={(e) => {
                            const val = e.target.value;
                            setContainerSearchInput(val);
                            setIsContainerDropdownOpen(true);
                            // Auto-match if exact alias, carrier number, or 6-letter SUNDAYKITE public code typed
                            const skExact = decodeSundayKiteContainer(val);
                            const exact = allSearchableContainers.find(
                              (c) =>
                                c.alias.toLowerCase() === val.trim().toLowerCase() ||
                                encodeSundayKiteContainer(c.alias).toLowerCase() === val.trim().toLowerCase() ||
                                Boolean(skExact.valid && skExact.matchRegex?.test(c.alias)) ||
                                (c.containerNumber && c.containerNumber.toLowerCase() === val.trim().toLowerCase())
                            );
                            if (exact) {
                              setManualEtaContainer(exact.alias);
                              setSelectedContainer(exact.alias);
                              handleContainerSelectionChange(exact.alias);
                            }
                          }}
                          onFocus={() => setIsContainerDropdownOpen(true)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') {
                              e.preventDefault();
                              if (filteredSearchContainers.length > 0) {
                                handleSelectSearchContainer(filteredSearchContainers[0].alias);
                              }
                            } else if (e.key === 'Escape') {
                              setIsContainerDropdownOpen(false);
                            }
                          }}
                          placeholder="Type container alias, carrier no., or 6-letter public code (e.g. USSI-333, ENNJNW...)"
                          className={`w-full pl-10 pr-20 py-3 rounded-xl border text-sm font-bold bg-white focus:outline-none focus:ring-2 shadow-xs transition ${
                            manualEtaContainer
                              ? 'border-amber-400 focus:ring-amber-500 text-slate-900 bg-amber-50/20'
                              : 'border-slate-300 focus:ring-blue-500 text-slate-900'
                          }`}
                          required={!isNewContainerMode && !manualEtaContainer}
                        />

                        {/* Action buttons on the right of input */}
                        <div className="absolute inset-y-0 right-0 pr-2 flex items-center space-x-1">
                          {containerSearchInput && (
                            <button
                              type="button"
                              onClick={() => {
                                setContainerSearchInput('');
                                setManualEtaContainer('');
                                setIsContainerDropdownOpen(true);
                              }}
                              className="p-1.5 text-slate-400 hover:text-slate-600 rounded-lg hover:bg-slate-100 transition"
                              title="Clear search"
                            >
                              <X className="w-4 h-4" />
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => setIsContainerDropdownOpen((prev) => !prev)}
                            className="p-1.5 text-slate-400 hover:text-slate-700 rounded-lg hover:bg-slate-100 transition"
                            title="Toggle suggestions list"
                          >
                            {isContainerDropdownOpen ? (
                              <ChevronUp className="w-4 h-4 text-amber-600" />
                            ) : (
                              <ChevronDown className="w-4 h-4" />
                            )}
                          </button>
                        </div>
                      </div>

                      {/* Dropdown Suggestions List */}
                      {isContainerDropdownOpen && (
                        <div className="absolute z-50 left-0 right-0 mt-1.5 bg-white border border-slate-200 rounded-xl shadow-2xl max-h-80 overflow-y-auto divide-y divide-slate-100 animate-in fade-in zoom-in-95 duration-100">
                          <div className="sticky top-0 bg-slate-50 px-3 py-2 text-[11px] font-bold text-slate-600 flex items-center justify-between border-b border-slate-200 z-10">
                            <span>
                              {containerSearchInput ? (
                                <>
                                  Matches for &ldquo;<span className="text-amber-700">{containerSearchInput}</span>&rdquo; ({filteredSearchContainers.length})
                                </>
                              ) : (
                                <>All Available Containers ({filteredSearchContainers.length})</>
                              )}
                            </span>
                            <span className="text-[10px] text-slate-400 font-normal">Click or press Enter to select</span>
                          </div>

                          {filteredSearchContainers.length === 0 ? (
                            <div className="p-4 text-center text-xs text-slate-500">
                              <p className="font-semibold text-slate-700">No container matched &ldquo;{containerSearchInput}&rdquo;</p>
                              <p className="mt-1 text-[11px]">
                                Try typing another alias/carrier number, or click &ldquo;+ Enter New Container&rdquo; above.
                              </p>
                            </div>
                          ) : (
                            filteredSearchContainers.map((item) => {
                              const isSelected = manualEtaContainer === item.alias;
                              return (
                                <button
                                  key={item.alias}
                                  type="button"
                                  onClick={() => handleSelectSearchContainer(item.alias)}
                                  className={`w-full text-left px-3.5 py-2.5 transition flex items-center justify-between gap-3 text-xs ${
                                    isSelected
                                      ? 'bg-amber-100/70 border-l-4 border-amber-500 font-bold'
                                      : 'hover:bg-slate-50 font-medium'
                                  }`}
                                >
                                  <div className="min-w-0 flex-1">
                                    <div className="flex items-center space-x-2">
                                      <span className="font-mono text-sm font-black text-slate-900">
                                        {item.alias}
                                      </span>
                                      {encodeSundayKiteContainer(item.alias) !== item.alias && (
                                        <SundayKiteCodeBadge
                                          code={encodeSundayKiteContainer(item.alias)}
                                          prefix="Public:"
                                          showPill
                                          className="text-[10px]"
                                        />
                                      )}
                                      {item.containerNumber && (
                                        <span className="font-mono text-[11px] px-1.5 py-0.5 rounded bg-slate-100 text-slate-700 border border-slate-200 truncate">
                                          {item.containerNumber}
                                        </span>
                                      )}
                                      {item.shippingLine && (
                                        <span className="text-[10px] px-1.5 py-0.5 rounded bg-blue-50 text-blue-700 border border-blue-200 font-bold uppercase">
                                          {item.shippingLine}
                                        </span>
                                      )}
                                    </div>
                                    <div className="flex items-center space-x-2 mt-1 text-[11px] text-slate-500">
                                      {item.status && (
                                        <span
                                          className={`px-1.5 py-0.5 rounded text-[10px] font-semibold ${
                                            item.status.toLowerCase().includes('deliver')
                                              ? 'bg-emerald-100 text-emerald-800'
                                              : 'bg-amber-100 text-amber-800'
                                          }`}
                                        >
                                          {item.status}
                                        </span>
                                      )}
                                      {item.eta ? (
                                        <span>ETA: {formatGlobalDate(item.eta)}</span>
                                      ) : (
                                        <span className="text-slate-400">ETA: Pending</span>
                                      )}
                                    </div>
                                  </div>

                                  <div className="shrink-0 flex items-center">
                                    {isSelected ? (
                                      <span className="inline-flex items-center text-amber-700 font-bold text-xs bg-amber-200/80 px-2 py-0.5 rounded-full">
                                        <Check className="w-3.5 h-3.5 mr-1" />
                                        Selected
                                      </span>
                                    ) : (
                                      <span className="text-slate-400 text-[11px]">
                                        Select →
                                      </span>
                                    )}
                                  </div>
                                </button>
                              );
                            })
                          )}
                        </div>
                      )}
                    </div>

                    {/* Selected Container Live Info & Correction Panel */}
                    {manualEtaContainer && (
                      <div className="p-4 bg-white rounded-xl border border-slate-200 shadow-xs space-y-3">
                        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                          <div>
                            <span className="text-[10px] font-bold text-slate-400 uppercase tracking-wider">
                              Selected Container:
                            </span>
                            <div className="flex flex-wrap items-center gap-2 mt-0.5">
                              <span className="text-sm font-black text-slate-900 font-mono">
                                {manualEtaContainer}
                              </span>
                              {manualShippingCompany && (
                                <a
                                  href={getCarrierTrackingUrl(manualShippingCompany, manualActualContainerNo)}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  className="text-[10px] font-bold px-2 py-0.5 bg-blue-50 hover:bg-blue-100 text-blue-800 hover:text-blue-950 border border-blue-200 rounded inline-flex items-center space-x-1 transition shadow-2xs"
                                  title={`Click to open official ${manualShippingCompany} tracking website`}
                                >
                                  <span>{manualShippingCompany} Website</span>
                                  <ExternalLink className="w-2.5 h-2.5 text-blue-600" />
                                </a>
                              )}
                              <a
                                href={getLdbRailwayTrackingUrl(manualActualContainerNo)}
                                target="_blank"
                                rel="noopener noreferrer"
                                onClick={() => {
                                  if (manualActualContainerNo && navigator.clipboard) {
                                    navigator.clipboard.writeText(manualActualContainerNo);
                                  }
                                }}
                                className="text-[10px] font-bold px-2.5 py-0.5 bg-emerald-50 hover:bg-emerald-100 text-emerald-800 hover:text-emerald-950 border border-emerald-300 rounded inline-flex items-center space-x-1 transition shadow-2xs"
                                title="Track on Indian Railway Logistics Data Bank (ldb.co.in) - Copies container no to clipboard & opens LDB"
                              >
                                <span>🚆 Railway Tracking (LDB)</span>
                                <ExternalLink className="w-2.5 h-2.5 text-emerald-600" />
                              </a>
                              {manualEtaLastUpdated && (
                                <span className="text-[10px] font-bold px-2 py-0.5 bg-emerald-50 text-emerald-800 border border-emerald-200 rounded inline-flex items-center space-x-1">
                                  <Clock className="w-3 h-3 text-emerald-600" />
                                  <span>Last Updated: {formatGlobalDate(manualEtaLastUpdated)}</span>
                                </span>
                              )}
                            </div>
                          </div>

                          {/* Actual Carrier Container Display */}
                          <div className="bg-slate-50 p-2.5 rounded-xl border border-slate-200 flex items-center space-x-3">
                            <div>
                              <span className="text-[10px] font-bold text-slate-500 uppercase">
                                Actual Container No:
                              </span>
                              <div className="font-mono text-xs font-bold text-indigo-950">
                                {manualActualContainerNo || (
                                  <span className="text-slate-400 italic">Unallotted / Unmapped</span>
                                )}
                              </div>
                            </div>
                            {manualActualContainerNo && (
                              <div className="flex items-center space-x-1.5">
                                <button
                                  type="button"
                                  onClick={() => {
                                    navigator.clipboard.writeText(manualActualContainerNo);
                                    setCopiedActualNo(true);
                                    setTimeout(() => setCopiedActualNo(false), 1500);
                                  }}
                                  className="p-1 text-slate-400 hover:text-indigo-600 transition"
                                  title="Copy actual container number"
                                >
                                  {copiedActualNo ? (
                                    <Check className="w-3.5 h-3.5 text-emerald-600" />
                                  ) : (
                                    <Copy className="w-3.5 h-3.5" />
                                  )}
                                </button>
                                <a
                                  href={getLdbRailwayTrackingUrl(manualActualContainerNo)}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  onClick={() => {
                                    if (manualActualContainerNo && navigator.clipboard) {
                                      navigator.clipboard.writeText(manualActualContainerNo);
                                    }
                                  }}
                                  className="px-2 py-0.5 rounded bg-emerald-50 hover:bg-emerald-100 text-emerald-800 border border-emerald-300 text-[10px] font-bold inline-flex items-center space-x-1 transition shadow-2xs"
                                  title="Track on Indian Railway LDB (ldb.co.in) - Copies container no to clipboard & opens LDB"
                                >
                                  <span>Rail (LDB)</span>
                                  <ExternalLink className="w-2.5 h-2.5 text-emerald-600" />
                                </a>
                              </div>
                            )}
                          </div>

                          {/* BL No Display */}
                          <div className="bg-slate-50 p-2.5 rounded-xl border border-slate-200 flex items-center space-x-3">
                            <div>
                              <span className="text-[10px] font-bold text-slate-500 uppercase">
                                BL No (Bill of Lading):
                              </span>
                              <div className="font-mono text-xs font-bold text-indigo-950">
                                {manualBlNumber || (
                                  <span className="text-slate-400 italic">Not Set / Blank</span>
                                )}
                              </div>
                            </div>
                            {manualBlNumber && (
                              <button
                                type="button"
                                onClick={() => {
                                  if (navigator.clipboard) navigator.clipboard.writeText(manualBlNumber);
                                }}
                                className="p-1 text-slate-400 hover:text-indigo-600 transition"
                                title="Copy BL number"
                              >
                                <Copy className="w-3.5 h-3.5" />
                              </button>
                            )}
                          </div>

                          {/* Toggle Edit / Correct Button */}
                          <button
                            type="button"
                            onClick={() => setIsEditingContainerNumber(!isEditingContainerNumber)}
                            className="px-3 py-1.5 bg-amber-50 hover:bg-amber-100 text-amber-900 border border-amber-300 rounded-lg text-xs font-bold transition flex items-center space-x-1.5 self-start sm:self-center"
                            title="Correct wrong container number or fix alias spelling"
                          >
                            <Edit className="w-3.5 h-3.5 text-amber-600" />
                            <span>{isEditingContainerNumber ? 'Cancel Edit' : '✏️ Correct Container No.'}</span>
                          </button>
                        </div>

                        {/* Inline Correction Form if editing */}
                        {isEditingContainerNumber && (
                          <div className="p-3.5 bg-amber-50/70 border border-amber-300 rounded-xl space-y-2.5 animate-fadeIn">
                            <div className="text-xs font-bold text-amber-950 flex items-center space-x-1.5">
                              <Edit className="w-3.5 h-3.5 text-amber-700" />
                              <span>Correct Container Details</span>
                            </div>
                            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                              <div>
                                <label className="block text-[11px] font-bold text-slate-700 mb-1">
                                  Container Alias (e.g. USI-01)
                                </label>
                                <input
                                  type="text"
                                  value={editedAliasInput}
                                  onChange={(e) => setEditedAliasInput(e.target.value)}
                                  className="w-full px-3 py-2 rounded-lg border border-amber-300 text-xs font-bold bg-white focus:outline-none focus:ring-2 focus:ring-amber-500 font-mono"
                                  placeholder="Container Alias"
                                />
                              </div>
                              <div>
                                <label className="block text-[11px] font-bold text-slate-700 mb-1">
                                  Actual Carrier Container No (e.g. MSCU1234567)
                                </label>
                                <input
                                  type="text"
                                  value={manualActualContainerNo}
                                  onChange={(e) => setManualActualContainerNo(e.target.value.toUpperCase())}
                                  className="w-full px-3 py-2 rounded-lg border border-amber-300 text-xs font-bold bg-white focus:outline-none focus:ring-2 focus:ring-amber-500 font-mono"
                                  placeholder="Actual Container No (MSCU1234567)"
                                />
                              </div>
                              <div>
                                <label className="block text-[11px] font-bold text-slate-700 mb-1">
                                  BL No. (Bill of Lading)
                                </label>
                                <input
                                  type="text"
                                  value={manualBlNumber}
                                  onChange={(e) => setManualBlNumber(e.target.value.toUpperCase())}
                                  className="w-full px-3 py-2 rounded-lg border border-amber-300 text-xs font-bold bg-white focus:outline-none focus:ring-2 focus:ring-amber-500 font-mono"
                                  placeholder="e.g. MEDU12345678"
                                />
                              </div>
                            </div>
                            <p className="text-[10px] text-amber-800">
                              * Saving updates both the Container fleet directory and all loaded shipment receipts with this corrected container number.
                            </p>
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                ) : (
                  /* New Container Entry Inputs */
                  <div className="p-4 bg-blue-50/60 rounded-xl border border-blue-200 space-y-3 animate-fadeIn">
                    <div className="text-xs font-bold text-blue-950 flex items-center space-x-1.5">
                      <Boxes className="w-4 h-4 text-blue-700" />
                      <span>Register New Container into Fleet</span>
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                      <div>
                        <label className="block text-[11px] font-bold text-slate-700 mb-1">
                          New Container Alias * (e.g. USI-12)
                        </label>
                        <input
                          type="text"
                          value={newContainerInput}
                          onChange={(e) => setNewContainerInput(e.target.value)}
                          placeholder="e.g. USI-12, CONT-05"
                          className="w-full px-3 py-2.5 rounded-lg border border-blue-300 text-xs font-bold bg-white focus:outline-none focus:ring-2 focus:ring-blue-500 font-mono"
                          required={isNewContainerMode}
                        />
                      </div>
                      <div>
                        <label className="block text-[11px] font-bold text-slate-700 mb-1">
                          Actual Carrier Container No (e.g. MSCU1234567)
                        </label>
                        <input
                          type="text"
                          value={manualActualContainerNo}
                          onChange={(e) => setManualActualContainerNo(e.target.value.toUpperCase())}
                          placeholder="e.g. MSCU1234567, MEDU9876543"
                        />
                      </div>
                      <div>
                        <label className="block text-[11px] font-bold text-slate-700 mb-1">
                          BL No. (Bill of Lading)
                        </label>
                        <input
                          type="text"
                          value={manualBlNumber}
                          onChange={(e) => setManualBlNumber(e.target.value.toUpperCase())}
                          placeholder="e.g. MEDU12345678"
                          className="w-full px-3 py-2.5 rounded-lg border border-blue-300 text-xs font-bold bg-white focus:outline-none focus:ring-2 focus:ring-blue-500 font-mono"
                        />
                      </div>
                    </div>
                  </div>
                )}
              </div>

              {/* ── SECTION 2: SMART DATE COPY-PASTE ENGINE ── */}
              <div className="bg-gradient-to-r from-amber-50 to-orange-50 p-5 rounded-2xl border-2 border-amber-200 shadow-xs space-y-3">
                <div className="flex items-center justify-between">
                  <label className="text-xs font-black text-amber-950 uppercase tracking-wider flex items-center space-x-2">
                    <Copy className="w-4 h-4 text-amber-600" />
                    <span>Smart Date Copy-Paste (Just Copy Then Paste — Any Format!)</span>
                  </label>
                  <span className="text-[10px] font-bold text-amber-800 bg-amber-200/80 px-2.5 py-0.5 rounded-full border border-amber-300">
                    Auto-Sync Enabled
                  </span>
                </div>
                <p className="text-[11px] text-amber-900">
                  Just copy and paste date from email, WhatsApp, tracking website, or Excel (e.g. <code>12-10-2026</code>, <code>12/10/2026</code>, <code>12 Oct 2026</code>, <code>2026-10-12</code>, <code>Wed, 12-Oct-26</code>, or <code>ETA Nhava Sheva 24/11/2026</code>). System will instantly detect &amp; sync it!
                </p>

                <div className="relative">
                  <input
                    type="text"
                    value={datePasteInput}
                    onChange={(e) => handleDatePaste(e.target.value)}
                    placeholder="👉 Paste any date here... (e.g. 12-10-2026, 12 Oct 2026, 2026-10-12)"
                    className="w-full px-4 py-2.5 rounded-xl border border-amber-300 text-xs font-bold text-slate-900 bg-white focus:outline-none focus:ring-2 focus:ring-amber-500 shadow-xs"
                  />
                  {datePasteInput && (
                    <button
                      type="button"
                      onClick={() => {
                        setDatePasteInput('');
                        setDetectedPasteDate(null);
                      }}
                      className="absolute right-3 top-2.5 text-slate-400 hover:text-slate-600 font-bold text-xs"
                    >
                      ✕
                    </button>
                  )}
                </div>

                {/* Real-time detection confirmation banner */}
                {detectedPasteDate ? (
                  <div className="p-3 bg-emerald-100 border border-emerald-300 rounded-xl flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 animate-fadeIn">
                    <div className="flex items-center space-x-2">
                      <CheckCircle2 className="w-4 h-4 text-emerald-700 shrink-0" />
                      <div className="text-xs font-black text-emerald-950">
                        ✓ Detected Date: <span className="underline decoration-emerald-500">{detectedPasteDate.fullDisplay}</span>
                        <span className="ml-2 font-mono text-[11px] text-emerald-800 bg-emerald-200 px-2 py-0.5 rounded">
                          {detectedPasteDate.iso}
                        </span>
                      </div>
                    </div>
                    <div className="flex flex-wrap items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => applyDetectedDate('actual')}
                        className="px-2.5 py-1 bg-blue-600 hover:bg-blue-700 text-white rounded-lg text-[11px] font-bold shadow-xs transition"
                        title="Set as Actual Port Arrival Date"
                      >
                        👉 Set as Actual Port ETA
                      </button>
                      <button
                        type="button"
                        onClick={() => applyDetectedDate('grace')}
                        className="px-2.5 py-1 bg-amber-600 hover:bg-amber-700 text-white rounded-lg text-[11px] font-bold shadow-xs transition"
                        title="Set as Grace Delivery Date"
                      >
                        👉 Set as Grace Delivery Date
                      </button>
                      <button
                        type="button"
                        onClick={() => applyDetectedDate('loading')}
                        className="px-2.5 py-1 bg-emerald-700 hover:bg-emerald-800 text-white rounded-lg text-[11px] font-bold shadow-xs transition"
                        title="Set as Departure Date from China"
                      >
                        👉 Set as Loading Date
                      </button>
                    </div>
                  </div>
                ) : datePasteInput.trim().length > 0 ? (
                  <div className="p-2.5 bg-rose-50 border border-rose-200 rounded-xl text-xs text-rose-700 flex items-center space-x-2">
                    <AlertTriangle className="w-4 h-4 text-rose-500 shrink-0" />
                    <span>Could not recognize a valid date from pasted text. Try entering DD-MM-YYYY or YYYY-MM-DD.</span>
                  </div>
                ) : null}
              </div>

              {/* ── SECTION 3: DESTINATION PORT (WHERE CONTAINER WILL ARRIVE) ── */}
              <div className="p-5 bg-slate-50 rounded-2xl border border-slate-200 space-y-3">
                <div className="flex items-center justify-between">
                  <label className="block text-xs font-bold text-slate-800 uppercase tracking-wider">
                    Destination Port in India *
                  </label>
                  <span className="text-[10px] text-slate-500">Port of Discharge / Arrival</span>
                </div>

                {/* Quick Indian Port Preset Buttons */}
                <div className="flex flex-wrap gap-1.5">
                  {[
                    'India Port',
                    'Nhava Sheva / JNPT, Mumbai',
                    'Mundra Port, Gujarat',
                    'Hazira Port, Surat',
                    'Chennai Port',
                    'Kolkata Port',
                    'Pipavav Port, Gujarat',
                    'ICD Tughlakabad / Delhi',
                    'KATHUWAS, RJ',
                  ].map((port) => (
                    <button
                      key={port}
                      type="button"
                      onClick={() => setManualShippedTo(port)}
                      className={`px-2.5 py-1 rounded-lg text-[11px] font-bold transition border ${
                        manualShippedTo === port
                          ? 'bg-blue-600 text-white border-blue-600 shadow-xs'
                          : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-100'
                      }`}
                    >
                      {port}
                    </button>
                  ))}
                </div>

                <input
                  type="text"
                  value={manualShippedTo}
                  onChange={(e) => setManualShippedTo(e.target.value)}
                  placeholder="e.g. India Port, Nhava Sheva, Mundra"
                  className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 text-xs font-bold text-slate-900 bg-white focus:outline-none focus:ring-2 focus:ring-amber-500 shadow-xs"
                  required
                />
              </div>

              {/* ── SECTION 4: ARRIVAL DATES (ACTUAL PORT ARRIVAL vs MANUAL GRACE DATE) ── */}
              <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
                {/* 1. ACTUAL DESTINATION PORT ARRIVAL DATE */}
                <div className="bg-blue-50/70 p-5 rounded-2xl border-2 border-blue-200 space-y-2">
                  <div className="flex items-center justify-between">
                    <label className="block text-xs font-black text-blue-950 uppercase tracking-wider flex items-center space-x-1.5">
                      <Calendar className="w-4 h-4 text-blue-600" />
                      <span>Actual Port Arrival Date</span>
                    </label>
                    <span className="text-[10px] font-bold text-blue-800 bg-blue-100 px-2 py-0.5 rounded">
                      Carrier Raw ETA
                    </span>
                  </div>
                  <input
                    type="date"
                    value={manualActualEtaDate}
                    onChange={(e) => {
                      const val = e.target.value;
                      setManualActualEtaDate(val);
                      if (applyFilingBuffer && val) {
                        const isRail = isRailOutDestination(manualShippedTo, containerRemarks);
                        const railInfo = calculateRailTransitInfo(manualShippedTo, containerRemarks);
                        const autoDays = isRail ? (railInfo.railTransitDays + 10) : 15;
                        setManualBufferDays(autoDays);
                        const calcEta = addFilingBufferDays(val, autoDays);
                        setManualGraceEtaDate(calcEta);
                        setManualEtaDateInput(calcEta);
                      }
                    }}
                    className="w-full px-3.5 py-2.5 rounded-xl border border-blue-300 text-xs font-bold text-slate-900 bg-white focus:outline-none focus:ring-2 focus:ring-blue-500 shadow-xs"
                  />
                  <p className="text-[11px] text-blue-800">
                    Physical arrival date of the carrier vessel at destination port in India.
                  </p>
                  {mlPredictedPortDate && mlPredictedPortDate !== 'Pending' && (
                    <div className="mt-2 px-3 py-1.5 rounded-xl bg-red-50 border border-red-300 flex items-center justify-between gap-2">
                      <span className="text-[11px] font-black text-red-600">
                        🤖 ML Estimated Port Date: <span className="font-mono">{formatGlobalDate(mlPredictedPortDate)}</span> ({mlPredictedPortDate})
                      </span>
                      {mlConfidence !== null && (
                        <span className="text-[10px] font-bold text-red-600 bg-white px-1.5 py-0.5 rounded border border-red-200">
                          {Math.round(mlConfidence * 100)}% conf
                        </span>
                      )}
                    </div>
                  )}
                </div>

                {/* 2. MANUAL GRACE DATE / FINAL CUSTOMER ETA */}
                <div className="bg-amber-50/70 p-5 rounded-2xl border-2 border-amber-200 space-y-2">
                  <div className="flex items-center justify-between">
                    <label className="block text-xs font-black text-amber-950 uppercase tracking-wider flex items-center space-x-1.5">
                      <Calendar className="w-4 h-4 text-amber-600" />
                      <span>Manual Grace Date</span>
                    </label>
                    <span className="text-[10px] font-bold text-amber-800 bg-amber-100 px-2 py-0.5 rounded">
                      Customer Delivery ETA
                    </span>
                  </div>
                  <input
                    type="date"
                    value={manualGraceEtaDate}
                    onChange={(e) => {
                      setManualGraceEtaDate(e.target.value);
                      setManualEtaDateInput(e.target.value);
                    }}
                    className="w-full px-3.5 py-2.5 rounded-xl border border-amber-300 text-xs font-bold text-slate-900 bg-white focus:outline-none focus:ring-2 focus:ring-amber-500 shadow-xs"
                  />

                  {/* Quick Buffer Helper Buttons */}
                  {(() => {
                    const isRail = isRailOutDestination(manualShippedTo, containerRemarks);
                    const railInfo = calculateRailTransitInfo(manualShippedTo, containerRemarks);
                    const railTotalBuffer = railInfo.railTransitDays + 10;
                    return (
                      <>
                        <div className="flex flex-wrap items-center gap-1.5 pt-1">
                          <span className="text-[10px] font-bold text-slate-500">Quick Buffer:</span>
                          <button
                            type="button"
                            onClick={() => {
                              if (manualActualEtaDate) {
                                setManualBufferDays(railTotalBuffer);
                                const dateWithRail = addFilingBufferDays(manualActualEtaDate, railTotalBuffer);
                                setManualGraceEtaDate(dateWithRail);
                                setManualEtaDateInput(dateWithRail);
                              }
                            }}
                            className="px-2 py-0.5 rounded bg-indigo-50 hover:bg-indigo-100 text-indigo-900 border border-indigo-300 text-[10px] font-bold transition shadow-2xs"
                            title={`Rail Out Route (${railInfo.distanceKm} km @ ${railInfo.avgKmPerDay} km/d): +${railInfo.railTransitDays}d rail + 10d ICD Clearance = +${railTotalBuffer} Days`}
                          >
                            +{railTotalBuffer}d (Rail Out: {railInfo.railTransitDays}d ICD + 10d Clearance)
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              if (manualActualEtaDate) {
                                setManualBufferDays(15);
                                const dateWith15 = addFilingBufferDays(manualActualEtaDate, 15);
                                setManualGraceEtaDate(dateWith15);
                                setManualEtaDateInput(dateWith15);
                              }
                            }}
                            className="px-2 py-0.5 rounded bg-sky-50 hover:bg-sky-100 text-sky-900 border border-sky-300 text-[10px] font-bold transition shadow-2xs"
                            title="Direct Sea Port Route: Sea Port Date + 15 Days"
                          >
                            +15d (Sea Port: +15d ETA)
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              if (manualActualEtaDate) {
                                setManualBufferDays(10);
                                const dateWith10 = addFilingBufferDays(manualActualEtaDate, 10);
                                setManualGraceEtaDate(dateWith10);
                                setManualEtaDateInput(dateWith10);
                              }
                            }}
                            className="px-2 py-0.5 rounded bg-amber-50 hover:bg-amber-100 text-amber-900 border border-amber-300 text-[10px] font-bold transition shadow-2xs"
                            title="ICD Clearance: +10 Days"
                          >
                            +10d (ICD Buffer)
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              if (manualActualEtaDate) {
                                setManualBufferDays(7);
                                const dateWith7 = addFilingBufferDays(manualActualEtaDate, 7);
                                setManualGraceEtaDate(dateWith7);
                                setManualEtaDateInput(dateWith7);
                              }
                            }}
                            className="px-2 py-0.5 rounded bg-white hover:bg-slate-100 text-slate-700 border border-slate-300 text-[10px] font-bold transition shadow-2xs"
                          >
                            +7d Buffer
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              if (manualActualEtaDate) {
                                setManualBufferDays(0);
                                setManualGraceEtaDate(manualActualEtaDate);
                                setManualEtaDateInput(manualActualEtaDate);
                              }
                            }}
                            className="px-2 py-0.5 rounded bg-white hover:bg-slate-100 text-slate-700 border border-slate-300 text-[10px] font-bold transition shadow-2xs"
                          >
                            Same (0d)
                          </button>
                        </div>

                        {isRail ? (
                          <div className="p-2.5 bg-indigo-50 border border-indigo-200 rounded-xl text-[11px] text-indigo-950 flex items-start sm:items-center gap-2 mt-2 shadow-2xs">
                            <Train className="w-4 h-4 text-indigo-600 shrink-0 mt-0.5 sm:mt-0" />
                            <div>
                              <span className="font-bold text-indigo-900">Rail-Out Route ({railInfo.distanceKm} km @ {railInfo.avgKmPerDay} km/d):</span> Carrier Port ({manualActualEtaDate ? formatGlobalDate(manualActualEtaDate) : 'Port Date'}) ➔ <strong>Dry Port in +{railInfo.railTransitDays}d</strong> ({manualActualEtaDate ? formatGlobalDate(addFilingBufferDays(manualActualEtaDate, railInfo.railTransitDays)) : 'ICD Arrival'}) ➔ <strong>Clearance ETA in +10d</strong> ({manualActualEtaDate ? formatGlobalDate(addFilingBufferDays(manualActualEtaDate, railTotalBuffer)) : `+${railTotalBuffer}d ETA`}).
                            </div>
                          </div>
                        ) : (
                          <div className="p-2.5 bg-sky-50 border border-sky-200 rounded-xl text-[11px] text-sky-950 flex items-start sm:items-center gap-2 mt-2 shadow-2xs">
                            <Anchor className="w-4 h-4 text-sky-600 shrink-0 mt-0.5 sm:mt-0" />
                            <div>
                              <span className="font-bold text-sky-900">Direct Sea Port Route:</span> Carrier Port ({manualActualEtaDate ? formatGlobalDate(manualActualEtaDate) : 'Port Date'}) + <strong>15 Days</strong> ({manualActualEtaDate ? formatGlobalDate(addFilingBufferDays(manualActualEtaDate, 15)) : '+15d ETA'}).
                            </div>
                          </div>
                        )}
                        {mlPredictedEta && mlPredictedEta !== 'Pending' && (
                          <div className="mt-2 px-3 py-1.5 rounded-xl bg-red-50 border border-red-300 flex flex-wrap items-center justify-between gap-2">
                            <span className="text-[11px] font-black text-red-600">
                              🤖 ML Estimated ETA: <span className="font-mono">{formatGlobalDate(mlPredictedEta)}</span> ({mlPredictedEta})
                            </span>
                            {mlNewsRiskScore !== null && (
                              <span className="text-[10px] font-bold text-red-600 bg-white px-1.5 py-0.5 rounded border border-red-200">
                                News Risk: {mlNewsRiskScore}/100
                              </span>
                            )}
                          </div>
                        )}
                      </>
                    );
                  })()}
                </div>
              </div>

              {/* Live Date Calculation Summary Banner */}
              {(manualActualEtaDate || manualGraceEtaDate || (mlPredictedPortDate && mlPredictedPortDate !== 'Pending') || (mlPredictedEta && mlPredictedEta !== 'Pending')) && (
                <div className="p-3.5 bg-slate-900 text-white rounded-xl text-xs flex flex-col gap-2 shadow-xs">
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                    <div className="flex items-center space-x-2">
                      <span className="text-amber-400 font-bold">🚢 Vessel Port Arrival:</span>
                      <span className="font-mono font-bold">
                        {manualActualEtaDate ? formatGlobalDate(manualActualEtaDate) : 'Not Set'}
                      </span>
                    </div>
                    <div className="text-slate-400 hidden sm:inline">➔</div>
                    <div className="flex items-center space-x-2">
                      <span className="text-emerald-400 font-bold">📦 Customer Grace Delivery:</span>
                      <span className="font-mono font-bold">
                        {manualGraceEtaDate ? formatGlobalDate(manualGraceEtaDate) : 'Not Set'}
                      </span>
                    </div>
                  </div>
                  {(mlPredictedPortDate && mlPredictedPortDate !== 'Pending') || (mlPredictedEta && mlPredictedEta !== 'Pending') ? (
                    <div className="pt-2 border-t border-slate-700 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-red-400">
                      <div className="flex items-center space-x-2">
                        <span className="font-black text-red-400">🤖 ML Port Date (Model):</span>
                        <span className="font-mono font-black text-red-400">
                          {mlPredictedPortDate && mlPredictedPortDate !== 'Pending' ? formatGlobalDate(mlPredictedPortDate) : 'Pending'}
                        </span>
                      </div>
                      <div className="flex items-center space-x-2">
                        <span className="font-black text-red-400">🤖 ML ETA (Model):</span>
                        <span className="font-mono font-black text-red-400">
                          {mlPredictedEta && mlPredictedEta !== 'Pending' ? formatGlobalDate(mlPredictedEta) : 'Pending'}
                        </span>
                      </div>
                    </div>
                  ) : null}
                </div>
              )}

              {/* ── SECTION 5: DEPARTURE & CARRIER LINE & STATUS ── */}
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                {/* Loading Date from China */}
                <div className="bg-emerald-50/50 p-4 rounded-xl border border-emerald-200 space-y-1.5">
                  <label className="block text-xs font-bold text-emerald-900 uppercase tracking-wider flex items-center space-x-1">
                    <Calendar className="w-3.5 h-3.5 text-emerald-600" />
                    <span>Departure from China</span>
                  </label>
                  <input
                    type="date"
                    value={manualLoadingDate}
                    onChange={(e) => setManualLoadingDate(e.target.value)}
                    className="w-full px-3 py-2 rounded-lg border border-emerald-300 text-xs font-bold bg-white focus:outline-none focus:ring-2 focus:ring-emerald-500 shadow-xs"
                  />
                  <p className="text-[10px] text-emerald-700">Loading date from China warehouse</p>
                </div>

                {/* Shipping Line */}
                <div className="space-y-1.5 p-4 bg-slate-50 rounded-xl border border-slate-200">
                  <div className="flex items-center justify-between">
                    <label className="block text-xs font-bold text-slate-700 uppercase tracking-wider">
                      Shipping Carrier Line
                    </label>
                    {manualShippingCompany && (
                      <a
                        href={getCarrierTrackingUrl(manualShippingCompany, manualActualContainerNo)}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="text-[11px] font-bold text-blue-600 hover:text-blue-800 hover:underline flex items-center space-x-0.5"
                        title={`Open official ${manualShippingCompany} tracking website`}
                      >
                        <span>Open {manualShippingCompany} Site</span>
                        <ExternalLink className="w-2.5 h-2.5" />
                      </a>
                    )}
                  </div>
                  <select
                    value={manualShippingCompany}
                    onChange={(e) => setManualShippingCompany(e.target.value)}
                    className="w-full px-3 py-2 rounded-lg border border-slate-300 text-xs font-bold bg-white focus:outline-none focus:ring-2 focus:ring-amber-500 shadow-xs"
                  >
                    {dynamicShippingLines.map((line) => (
                      <option key={line} value={line}>{line}</option>
                    ))}
                  </select>
                </div>

                {/* Cargo Status */}
                <div className="space-y-1.5 p-4 bg-slate-50 rounded-xl border border-slate-200">
                  <label className="block text-xs font-bold text-slate-700 uppercase tracking-wider">
                    Cargo Status
                  </label>
                  <input
                    type="text"
                    value={manualStatusInput}
                    onChange={(e) => {
                      const val = e.target.value;
                      setManualStatusInput(val);
                      if (val.toLowerCase().includes('deliver') && !manualDeliveryDate) {
                        setManualDeliveryDate(new Date().toISOString().slice(0, 10));
                      }
                    }}
                    placeholder="e.g. In Transit, Customs, Arrived, Delivered"
                    className="w-full px-3 py-2 rounded-lg border border-slate-300 text-xs font-bold bg-white focus:outline-none focus:ring-2 focus:ring-amber-500 shadow-xs"
                  />
                  {/* Quick status chips */}
                  <div className="flex flex-wrap items-center gap-1.5 pt-1">
                    {['Pending', 'In Transit', 'Arrived', 'Processing for Clearance', 'Delivered'].map((st) => (
                      <button
                        key={st}
                        type="button"
                        onClick={() => {
                          const todayStr = new Date().toISOString().slice(0, 10);
                          const isDeliv = st === 'Delivered';
                          const curDelivered = Boolean(
                            (originalStatusInput && /deliver/i.test(originalStatusInput)) ||
                            (manualStatusInput && /deliver/i.test(manualStatusInput))
                          );
                          let chipConfirmWord = '';
                          if (curDelivered && !isDeliv) {
                            const typedUndo = window.prompt(
                              `This container is currently Delivered. To mark it as '${st}' (Undelivered), type the word UNDELIVERED below:`
                            );
                            if (!typedUndo || !/^undeliver(?:ed)?$/i.test(typedUndo.trim())) {
                              if (typedUndo !== null) {
                                alert('Confirmation failed: you must type "UNDELIVERED" to mark a delivered container as undelivered.');
                              }
                              return;
                            }
                            chipConfirmWord = typedUndo.trim();
                          }
                          const isArrivOrClear = st === 'Arrived' || st === 'Processing for Clearance';
                          const isTransit = st === 'In Transit';
                          const requiresDate = isDeliv || isArrivOrClear || isTransit;
                          const dateLabel = isDeliv
                            ? 'Actual Delivery Date *'
                            : isArrivOrClear
                            ? 'Port Arrival / Clearance Date *'
                            : isTransit
                            ? 'Departure from China Date *'
                            : '';
                          const initialDate = isDeliv
                            ? (manualDeliveryDate || todayStr)
                            : isArrivOrClear
                            ? (manualActualEtaDate || todayStr)
                            : isTransit
                            ? (manualLoadingDate || todayStr)
                            : '';

                          const openConfirm = (chosenDate: string) => {
                            const effContainer = isNewContainerMode
                              ? newContainerInput.trim()
                              : (manualEtaContainer || selectedContainer || containerSearchInput.trim());
                            setStatusConfirmModal({
                              title: 'Confirm Container Status Update',
                              targetLabel: effContainer ? `Container ${effContainer}` : 'Selected Container',
                              oldStatus: originalStatusInput || manualStatusInput || 'Pending',
                              newStatus: st,
                              dateLabel,
                              dateValue: chosenDate,
                              requiresDate,
                              onDateChange: (val) => {
                                openConfirm(val);
                              },
                              onCancel: () => setStatusConfirmModal(null),
                              onConfirm: async () => {
                                let chipDate1Confirm = false;
                                let chipDate2Confirm = '';
                                if (
                                  isDeliv &&
                                  curDelivered &&
                                  originalDeliveryDate &&
                                  chosenDate &&
                                  chosenDate !== originalDeliveryDate
                                ) {
                                  const ok1 = window.confirm(
                                    `Confirmation 1/2: Container '${effContainer || 'Selected'}' is already Delivered on ${originalDeliveryDate}.\n\nChange Delivery Date to ${chosenDate}?`
                                  );
                                  if (!ok1) return;
                                  const typed2 = window.prompt(
                                    `Confirmation 2/2: Re-type the new Delivery Date (${chosenDate}) below to unlock saving:`
                                  );
                                  if (!typed2 || typed2.trim() !== chosenDate) {
                                    setManualEtaStatus({
                                      type: 'error',
                                      message: `Delivery date change cancelled: must re-enter "${chosenDate}" to confirm twice.`,
                                    });
                                    return;
                                  }
                                  chipDate1Confirm = true;
                                  chipDate2Confirm = typed2.trim();
                                }

                                setManualStatusInput(st);
                                if (isDeliv) setManualDeliveryDate(chosenDate);
                                if (isArrivOrClear && chosenDate) setManualActualEtaDate(chosenDate);
                                if (isTransit && chosenDate) setManualLoadingDate(chosenDate);

                                if (!effContainer) {
                                  setStatusConfirmModal(null);
                                  return;
                                }
                                setStatusConfirmModal((prev) => (prev ? { ...prev, isSubmitting: true } : null));
                                try {
                                  const res = await fetch('/api/containers/manual-eta', {
                                    method: 'POST',
                                    headers: { 'Content-Type': 'application/json' },
                                    body: JSON.stringify({
                                      container: effContainer,
                                      containerNumber: manualActualContainerNo.trim(),
                                      blNumber: manualBlNumber.trim(),
                                      loadingDate: isTransit ? chosenDate : manualLoadingDate,
                                      startDate: isTransit ? chosenDate : manualLoadingDate,
                                      rawEta: isArrivOrClear ? chosenDate : manualActualEtaDate,
                                      portDate: isArrivOrClear ? chosenDate : manualActualEtaDate,
                                      manualEta: manualGraceEtaDate,
                                      eta: manualGraceEtaDate,
                                      etaBufferDays: manualBufferDays,
                                      status: st,
                                      deliveryDate: isDeliv ? chosenDate : (chipConfirmWord ? '' : manualDeliveryDate),
                                      isDelivered: isDeliv,
                                      confirmUndeliverText: chipConfirmWord || undefined,
                                      confirmDeliveryDateChange1: chipDate1Confirm || undefined,
                                      confirmDeliveryDateChange2: chipDate2Confirm || undefined,
                                      shippedFrom: manualShippedFrom,
                                      shippedTo: manualShippedTo,
                                      shippingLine: manualShippingCompany,
                                      applyFilingBuffer,
                                    }),
                                  });
                                  const d = await res.json();
                                  if (!res.ok) throw new Error(d.error || 'Failed to update status');
                                  setOriginalStatusInput(d.status || st);
                                  if (d.deliveryDate !== undefined) {
                                    setManualDeliveryDate(d.deliveryDate || '');
                                    setOriginalDeliveryDate(d.deliveryDate || '');
                                  }
                                  if (d.remarks) setContainerRemarks(d.remarks);
                                  setStatusConfirmModal(null);
                                  setStatusSuccessModal({
                                    targetLabel: `Container ${d.container || effContainer}`,
                                    status: st,
                                    dateLabel: dateLabel.replace(/\s*\*$/, ''),
                                    dateValue: requiresDate ? chosenDate : undefined,
                                    message: d.message || `Container '${d.container || effContainer}' updated to ${st}.`,
                                  });
                                  fetchContainerFleet();
                                  fetchDistinctContainers();
                                } catch (err: any) {
                                  setStatusConfirmModal(null);
                                  setManualEtaStatus({ type: 'error', message: err?.message || 'Status update failed' });
                                }
                              },
                            });
                          };
                          openConfirm(initialDate);
                        }}
                        className={`px-2 py-0.5 rounded text-[10px] font-bold border transition ${
                          manualStatusInput.toLowerCase() === st.toLowerCase()
                            ? (st === 'Delivered' ? 'bg-emerald-600 text-white border-emerald-600' : 'bg-amber-500 text-white border-amber-500')
                            : 'bg-white text-slate-600 border-slate-300 hover:bg-slate-100'
                        }`}
                      >
                        {st === 'Delivered' ? '✓ Delivered' : st}
                      </button>
                    ))}
                  </div>
                </div>

                {/* Delivery Date Picker (Prompted when status is Delivered) */}
                {manualStatusInput.toLowerCase().includes('deliver') && (
                  <div className="col-span-full bg-emerald-50 border-2 border-emerald-400 p-4 rounded-xl space-y-1.5 animate-fadeIn">
                    <label className="block text-xs font-black text-emerald-950 uppercase tracking-wider flex items-center space-x-1.5">
                      <Calendar className="w-4 h-4 text-emerald-600" />
                      <span>Actual Delivery Date *</span>
                    </label>
                    <input
                      type="date"
                      value={manualDeliveryDate}
                      onChange={(e) => setManualDeliveryDate(e.target.value)}
                      className="w-full px-3.5 py-2.5 rounded-lg border border-emerald-400 text-xs font-bold text-slate-900 bg-white focus:outline-none focus:ring-2 focus:ring-emerald-500 font-mono shadow-xs"
                      required
                    />
                    <p className="text-[10px] text-emerald-800 font-medium">
                      Mandatory: When ETA/container is marked as Delivered, this delivery date will be shown on public view along with ETA.
                    </p>
                  </div>
                )}
              </div>

              {/* ── SECTION 6: CONTAINER REMARKS & STATUS LOG (CONTAINER-WISE) ── */}
              <div className="bg-gradient-to-br from-slate-50 via-white to-amber-50/30 p-5 sm:p-6 rounded-2xl border-2 border-slate-200 shadow-sm space-y-4">
                {/* Header */}
                <div className="flex flex-col sm:flex-row sm:items-center justify-between pb-3 border-b border-slate-200 gap-2">
                  <div className="flex items-center space-x-2.5">
                    <div className="w-8 h-8 rounded-lg bg-amber-500/10 text-amber-700 flex items-center justify-center font-bold">
                      <MessageSquare className="w-4 h-4 text-amber-600" />
                    </div>
                    <div>
                      <h3 className="text-sm font-black text-slate-900 tracking-tight">
                        Container Remarks &amp; Status Log
                      </h3>
                      <p className="text-[11px] text-slate-500">
                        Record chronological status updates &amp; remarks over time for this container. Saved container-wise.
                      </p>
                    </div>
                  </div>

                  <div className="flex items-center space-x-2">
                    <span className="text-[11px] font-bold px-2.5 py-0.5 rounded-full bg-slate-100 text-slate-700 border border-slate-200">
                      Container:{' '}
                      <strong className="font-mono text-slate-900">
                        {isNewContainerMode
                          ? newContainerInput.trim() || 'New Container'
                          : manualEtaContainer || containerSearchInput.trim() || 'None Selected'}
                      </strong>
                    </span>
                    <span className="text-[11px] font-bold px-2 py-0.5 rounded-full bg-amber-100 text-amber-800 border border-amber-300">
                      {containerRemarks.length} {containerRemarks.length === 1 ? 'Record' : 'Records'}
                    </span>
                  </div>
                </div>

                {/* Feedback Notification if any */}
                {remarkFeedback && (
                  <div
                    className={`p-3 rounded-xl text-xs font-bold flex items-center space-x-2 animate-fadeIn ${
                      remarkFeedback.type === 'success'
                        ? 'bg-emerald-50 text-emerald-900 border border-emerald-300'
                        : 'bg-red-50 text-red-900 border border-red-300'
                    }`}
                  >
                    {remarkFeedback.type === 'success' ? (
                      <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
                    ) : (
                      <AlertTriangle className="w-4 h-4 text-red-600 shrink-0" />
                    )}
                    <span>{remarkFeedback.message}</span>
                  </div>
                )}

                {/* Input Fields Area */}
                {!(manualEtaContainer || newContainerInput || containerSearchInput.trim()) ? (
                  <div className="p-4 bg-amber-50/60 border border-amber-200 rounded-xl text-xs text-amber-900 flex items-center space-x-2">
                    <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0" />
                    <span>Please select or enter a container identifier in Section 1 above to record and view container-wise remarks.</span>
                  </div>
                ) : (
                  <div className="space-y-3">
                    <div className="grid grid-cols-1 md:grid-cols-12 gap-3 items-end">
                      {/* Field 1: Date */}
                      <div className="md:col-span-4 space-y-1">
                        <div className="flex items-center justify-between">
                          <label className="block text-[11px] font-bold text-slate-700 uppercase tracking-wider flex items-center space-x-1">
                            <Calendar className="w-3.5 h-3.5 text-slate-500" />
                            <span>Record Date *</span>
                          </label>
                          <button
                            type="button"
                            onClick={() => setRemarkDateInput(new Date().toISOString().slice(0, 10))}
                            className="text-[10px] font-bold text-amber-700 hover:text-amber-900 underline"
                          >
                            Today
                          </button>
                        </div>
                        <input
                          type="date"
                          value={remarkDateInput}
                          onChange={(e) => setRemarkDateInput(e.target.value)}
                          className="w-full px-3 py-2.5 rounded-xl border border-slate-300 text-xs font-bold text-slate-900 bg-white focus:outline-none focus:ring-2 focus:ring-amber-500 shadow-2xs"
                        />
                      </div>

                      {/* Field 2: Remarks / Status text */}
                      <div className="md:col-span-6 space-y-1">
                        <label className="block text-[11px] font-bold text-slate-700 uppercase tracking-wider flex items-center space-x-1">
                          <MessageSquare className="w-3.5 h-3.5 text-slate-500" />
                          <span>Container Status / Remarks *</span>
                        </label>
                        <input
                          type="text"
                          value={remarkTextInput}
                          onChange={(e) => setRemarkTextInput(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') {
                              e.preventDefault();
                              handleAddContainerRemark();
                            }
                          }}
                          placeholder="e.g. Vessel departed Shanghai, Customs hold, Cleared JNPT, Out for delivery..."
                          className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 text-xs font-medium text-slate-900 bg-white focus:outline-none focus:ring-2 focus:ring-amber-500 shadow-2xs"
                        />
                      </div>

                      {/* Action Button: Make Done / Add Remark */}
                      <div className="md:col-span-2">
                        <button
                          type="button"
                          onClick={handleAddContainerRemark}
                          disabled={isSavingRemark || !remarkTextInput.trim()}
                          className="w-full py-2.5 px-4 bg-emerald-600 hover:bg-emerald-700 text-white font-black text-xs rounded-xl shadow-xs transition flex items-center justify-center space-x-1.5 disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer"
                          title="Record status remark for this container"
                        >
                          {isSavingRemark ? (
                            <>
                              <div className="w-3.5 h-3.5 border-2 border-white border-t-transparent rounded-full animate-spin"></div>
                              <span>Saving...</span>
                            </>
                          ) : (
                            <>
                              <Check className="w-3.5 h-3.5" />
                              <span>Done</span>
                            </>
                          )}
                        </button>
                      </div>
                    </div>

                    {/* Quick Preset Status Chips for Rapid Entry */}
                    <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                      <span className="text-[10px] font-bold text-slate-400">Quick Status:</span>
                      {[
                        '🚢 Vessel Departed Port',
                        '🌊 In Transit (Mid-Sea)',
                        '⚓ Arrived at Destination Port',
                        '🔍 Customs Clearance Underway',
                        '✅ Customs Out of Charge (OOC)',
                        '🚚 Dispatched to Warehouse',
                      ].map((chip) => (
                        <button
                          key={chip}
                          type="button"
                          onClick={() => setRemarkTextInput(chip)}
                          className="px-2 py-0.5 rounded-md text-[10px] font-medium bg-slate-100 hover:bg-amber-100 text-slate-700 hover:text-amber-900 border border-slate-200 transition"
                        >
                          {chip}
                        </button>
                      ))}
                    </div>

                    {/* ETA & Status Audit History (Who Changed ETA & Why) */}
                    {containerEtaHistory.length > 0 && (
                      <div className="mt-4 pt-4 border-t border-slate-200 space-y-2">
                        <div className="flex items-center justify-between text-xs font-bold text-indigo-900">
                          <span className="flex items-center space-x-1.5">
                            <History className="w-3.5 h-3.5 text-indigo-600" />
                            <span>ETA &amp; Status Audit History (Who &amp; Why)</span>
                          </span>
                          <span className="text-[11px] font-normal text-slate-500">
                            {containerEtaHistory.length} recorded change(s)
                          </span>
                        </div>
                        <div className="space-y-1.5 max-h-56 overflow-y-auto pr-1">
                          {containerEtaHistory.map((h, hIdx) => {
                            const istTs = h.timestamp
                              ? new Date(h.timestamp).toLocaleString('en-IN', {
                                  timeZone: 'Asia/Kolkata',
                                  day: '2-digit',
                                  month: 'short',
                                  year: 'numeric',
                                  hour: '2-digit',
                                  minute: '2-digit',
                                  hour12: true,
                                })
                              : '—';
                            const isUser = h.role !== 'agent' && h.source !== 'Tracking Agent' && !/agent/i.test(h.actor || '');
                            return (
                              <div
                                key={`${h.timestamp}-${hIdx}`}
                                className={`p-2.5 rounded-xl border text-[11px] space-y-1 ${
                                  isUser
                                    ? 'bg-indigo-50/70 border-indigo-200 text-indigo-950'
                                    : 'bg-amber-50/60 border-amber-200 text-slate-800'
                                }`}
                              >
                                <div className="flex flex-wrap items-center justify-between gap-1.5">
                                  <div className="flex items-center gap-1.5 flex-wrap">
                                    <span className="font-mono text-[10px] font-bold px-1.5 py-0.5 rounded bg-white border border-slate-200 text-slate-700">
                                      {istTs}
                                    </span>
                                    <span className={`font-black text-[10px] px-1.5 py-0.5 rounded ${isUser ? 'bg-indigo-600 text-white' : 'bg-amber-200 text-amber-950'}`}>
                                      {h.actor} ({h.role})
                                    </span>
                                    {h.source && (
                                      <span className="text-[10px] font-semibold text-slate-500">[{h.source}]</span>
                                    )}
                                  </div>
                                  {(h.prevEta || h.newEta) && (
                                    <span className="font-mono font-bold text-[10px] text-rose-700">
                                      ETA: {h.prevEta || 'Pending'} ➔ {h.newEta || 'Pending'}
                                    </span>
                                  )}
                                </div>
                                <div className="text-[11px] leading-snug break-words">
                                  {h.summary || h.reason}
                                </div>
                              </div>
                            );
                          })}
                        </div>
                      </div>
                    )}

                    {/* Container-wise Remarks History / Timeline Display */}
                    <div className="mt-4 pt-4 border-t border-slate-200 space-y-2">
                      <div className="flex items-center justify-between text-xs font-bold text-slate-700">
                        <span className="flex items-center space-x-1.5">
                          <Clock className="w-3.5 h-3.5 text-slate-500" />
                          <span>Container Remarks History</span>
                        </span>
                        <span className="text-[11px] font-normal text-slate-500">
                          {containerRemarks.length === 0 ? 'No entries' : `${containerRemarks.length} entries recorded`}
                        </span>
                      </div>

                      {containerRemarks.length === 0 ? (
                        <div className="p-4 rounded-xl border border-dashed border-slate-200 text-center text-xs text-slate-400 bg-slate-50/50">
                          No status remarks entered yet for container{' '}
                          <span className="font-mono font-bold text-slate-600">
                            {manualEtaContainer || newContainerInput || 'this container'}
                          </span>
                          . Enter a date and status text above and click &ldquo;Done&rdquo; to add.
                        </div>
                      ) : (
                        <div className="space-y-2 max-h-64 overflow-y-auto pr-1">
                          {[...containerRemarks]
                            .sort((a, b) => (b.date || '').localeCompare(a.date || ''))
                            .map((rem, idx) => {
                              const now = new Date();
                              now.setHours(23, 59, 59, 999);
                              const rTime = new Date(rem.date || rem.createdAt || 0).getTime();
                              const isFuture = rTime > now.getTime();
                              const isAgentUpdate =
                                String(rem.createdBy || '').includes('Tracking Agent (Auto-Update)') ||
                                String(rem.remarks || '').startsWith('[Tracking Agent Auto-Update]');
                              const remKey = String(rem._id || idx);
                              const isUnhidden = Boolean(expandedAdminAgentRemarks[remKey]);
                              const tsDisplay = rem.createdAt
                                ? new Date(rem.createdAt).toLocaleString('en-IN', {
                                    timeZone: 'Asia/Kolkata',
                                    day: '2-digit',
                                    month: 'short',
                                    year: 'numeric',
                                    hour: '2-digit',
                                    minute: '2-digit',
                                    hour12: true,
                                  })
                                : (formatGlobalDate(rem.date) || rem.date);

                              if (isAgentUpdate) {
                                return (
                                  <div
                                    key={remKey}
                                    className="p-3 rounded-xl border border-red-300 bg-red-50/90 shadow-2xs space-y-2 transition"
                                  >
                                    <div className="flex items-center justify-between gap-2">
                                      <div className="flex items-center space-x-2 flex-wrap">
                                        <span className="px-2 py-1 rounded-md text-[10px] font-black font-mono border bg-red-100 text-red-700 border-red-300 inline-flex items-center space-x-1">
                                          <Clock className="w-3 h-3 text-red-600" />
                                          <span>{tsDisplay}</span>
                                        </span>
                                        <span className="px-2 py-0.5 rounded text-[10px] font-black bg-red-200 text-red-950 border border-red-400">
                                          Agent Auto-Update
                                        </span>
                                      </div>
                                      <div className="flex items-center space-x-1.5">
                                        <button
                                          type="button"
                                          onClick={() =>
                                            setExpandedAdminAgentRemarks((prev) => ({
                                              ...prev,
                                              [remKey]: !prev[remKey],
                                            }))
                                          }
                                          className="px-2.5 py-1 rounded-lg bg-red-600 hover:bg-red-700 text-white text-[10px] font-bold transition cursor-pointer"
                                        >
                                          {isUnhidden ? 'Hide Remark' : 'View Agent Remark'}
                                        </button>
                                        {rem._id && (
                                          <button
                                            type="button"
                                            onClick={() => handleDeleteContainerRemark(rem._id!)}
                                            className="p-1 text-red-400 hover:text-red-700 hover:bg-red-100 rounded-lg transition shrink-0"
                                            title="Delete this remark record"
                                          >
                                            <Trash2 className="w-3.5 h-3.5" />
                                          </button>
                                        )}
                                      </div>
                                    </div>
                                    {isUnhidden && (
                                      <p className="text-xs font-bold break-words leading-relaxed text-red-900 bg-white border border-red-200 rounded-lg p-2.5">
                                        {rem.remarks}
                                      </p>
                                    )}
                                  </div>
                                );
                              }

                              return (
                                <div
                                  key={remKey}
                                  className={`p-3 rounded-xl border shadow-2xs flex items-start justify-between gap-3 transition ${
                                    isFuture
                                      ? 'bg-amber-50/70 border-amber-300 hover:border-amber-500'
                                      : 'bg-emerald-50/70 border-emerald-300 hover:border-emerald-500'
                                  }`}
                                >
                                  <div className="flex items-start space-x-3 min-w-0">
                                    <div className="shrink-0 mt-0.5">
                                      <span
                                        className={`px-2 py-1 rounded-md text-[10px] font-black font-mono border inline-flex items-center space-x-1 ${
                                          isFuture
                                            ? 'bg-amber-200/90 text-amber-950 border-amber-400'
                                            : 'bg-emerald-200/90 text-emerald-950 border-emerald-400'
                                        }`}
                                      >
                                        <Calendar className="w-3 h-3" />
                                        <span>
                                          {isFuture ? '⏳ Predicted: ' : '✓ Actual: '}
                                          {formatGlobalDate(rem.date) || rem.date}
                                        </span>
                                      </span>
                                    </div>
                                    <div className="min-w-0">
                                      <p className={`text-xs font-bold break-words leading-relaxed ${
                                        isFuture ? 'text-amber-950' : 'text-emerald-950'
                                      }`}>
                                        {rem.remarks}
                                      </p>
                                      {rem.createdAt && (
                                        <span className="text-[10px] text-slate-400 block mt-0.5">
                                          Recorded on {new Date(rem.createdAt).toLocaleDateString()} at{' '}
                                          {new Date(rem.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                                        </span>
                                      )}
                                    </div>
                                  </div>

                                  {rem._id && (
                                    <button
                                      type="button"
                                      onClick={() => handleDeleteContainerRemark(rem._id!)}
                                      className="p-1 text-slate-400 hover:text-red-600 hover:bg-red-50 rounded-lg transition shrink-0"
                                      title="Delete this remark record"
                                    >
                                      <Trash2 className="w-3.5 h-3.5" />
                                    </button>
                                  )}
                                </div>
                              );
                            })}
                        </div>
                      )}
                    </div>
                  </div>
                )}
              </div>

              {/* Submit Button */}
              <button
                type="submit"
                disabled={isSettingManualEta || (!manualEtaContainer && !newContainerInput && !containerSearchInput.trim())}
                className="w-full py-4 bg-amber-600 hover:bg-amber-700 text-white font-black text-xs uppercase tracking-wider rounded-xl shadow-md transition flex items-center justify-center space-x-2 disabled:opacity-50"
              >
                {isSettingManualEta ? (
                  <>
                    <div className="w-4 h-4 border-2 border-white border-t-transparent rounded-full animate-spin"></div>
                    <span>Saving to Database Across All Receipts &amp; Fleet...</span>
                  </>
                ) : (
                  <>
                    <Check className="w-4 h-4" />
                    <span>
                      {isNewContainerMode
                        ? 'Register & Save New Container in Fleet'
                        : 'Save Loading Date, Actual ETA & Grace Date (Direct DB Sync)'}
                    </span>
                  </>
                )}
              </button>
            </form>
          </div>
        )}


        {/* ── TAB 5: CONTAINER MAPPING (AGENT VS ACTUAL PORT DATE & DESTINATION COMPARISON) ── */}
        {activeAdminTab === 'api-sync' && (
          <ContainerTrackingAgentComparison />
        )}

        {/* ── TAB 0: LOADER HUB (CHINA WAREHOUSE INWARD STOCK & LOADING PLANS) ── */}
        {activeAdminTab === 'loader-hub' && (
          <div className="animate-fadeIn">
            <ReduxProvider>
              <LoaderHub />
            </ReduxProvider>
          </div>
        )}

        {/* ── TAB: CHINA WAREHOUSE AUTO-SYNC & MISMATCHES ── */}
        {activeAdminTab === 'china-sync' && (
          <div className="animate-fadeIn">
            <ChinaWarehouseSyncManager />
          </div>
        )}

        {/* ── TAB: SHIPPING LINE COMPANIES MANAGEMENT ── */}
        {activeAdminTab === 'shipping-lines' && (
          <div className="animate-fadeIn">
            <ShippingLineManager onLinesUpdated={fetchDynamicShippingLines} />
          </div>
        )}

        {/* ── TAB: CUSTOMER TRACKING QUERIES ── */}
        {activeAdminTab === 'customer-queries' && (
          <div className="animate-fadeIn">
            <CustomerQueriesManager currentUser={currentUserRole ? { role: currentUserRole } : null} />
          </div>
        )}

        {/* ── TAB: USERS & ROLES (DEVELOPER ONLY) ── */}
        {activeAdminTab === 'users' && currentUserRole === 'developer' && (
          <div className="animate-fadeIn">
            <UserManager />
          </div>
        )}

        {/* ── TAB: EDIT LOGS & AUDIT TRAIL ── */}
        {activeAdminTab === 'edit-logs' && (
          <div className="animate-fadeIn">
            <EditLogViewer />
          </div>
        )}

        {/* ── TAB 1: SEARCH-FIRST CARGO SHIPMENTS TABLE ── */}
        {activeAdminTab === 'shipments' && (
          <div className="animate-fadeIn">
{/* SECTION 3: SEARCH-FIRST DATA TABLE */}
        <div className="bg-white rounded-2xl shadow-md border border-slate-200 overflow-hidden space-y-4">
          
          {/* Table Toolbar */}
          <div className="p-6 border-b border-slate-200 bg-slate-50/50 space-y-4">
            <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4">
              <div>
                <h3 className="text-lg font-bold text-slate-900 flex items-center space-x-2">
                  <Layers className="w-5 h-5 text-blue-600" />
                  <span>Shipment Records</span>
                </h3>
                <p className="text-xs text-slate-500">
                  Search-First Table: Query by Receipt, Public Container Alias, or Actual Container Number.
                </p>
              </div>

              {/* Bulk Actions Controls */}
              {selectedIds.length > 0 && (
                <div className="flex items-center space-x-2 bg-blue-50 border border-blue-200 p-2 rounded-xl text-xs">
                  <span className="font-bold text-blue-900 px-2">{selectedIds.length} Selected</span>
                  <button
                    onClick={() => setIsBulkEditOpen(true)}
                    className="px-3 py-1.5 bg-blue-600 hover:bg-blue-700 text-white rounded-lg font-semibold flex items-center space-x-1"
                  >
                    <Edit className="w-3.5 h-3.5" />
                    <span>Bulk Edit</span>
                  </button>
                  <button
                    onClick={handleBulkDelete}
                    className="px-3 py-1.5 bg-red-600 hover:bg-red-700 text-white rounded-lg font-semibold flex items-center space-x-1"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    <span>Bulk Delete</span>
                  </button>
                </div>
              )}
            </div>

            {/* Search Input Bar */}
            <div className="space-y-4">
              <div className="flex flex-wrap items-center gap-2">
                <form onSubmit={handleSearch} className="flex-1 min-w-[280px] flex gap-2">
                  <div className="relative flex-1">
                    <input
                      type="text"
                      value={searchQuery}
                      onChange={(e) => setSearchQuery(e.target.value)}
                      placeholder="Search shipments by Receipt, Container, Marks, etc..."
                      className="w-full pl-10 pr-4 py-2.5 rounded-xl border border-slate-300 text-xs font-medium focus:outline-none focus:ring-2 focus:ring-red-500 bg-white"
                    />
                    <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-3" />
                  </div>
                  <button
                    type="submit"
                    disabled={isSearching}
                    className="px-5 py-2.5 bg-slate-900 hover:bg-slate-800 text-white font-bold text-xs rounded-xl transition flex items-center space-x-1.5"
                  >
                    {isSearching ? (
                      <div className="w-3.5 h-3.5 border-2 border-white border-t-transparent rounded-full animate-spin"></div>
                    ) : (
                      <span>Search</span>
                    )}
                  </button>
                </form>

                <button
                  type="button"
                  onClick={() => setIsAddEntryOpen(true)}
                  className="px-4 py-2.5 bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-xs rounded-xl transition shadow-sm flex items-center space-x-1.5"
                  title="Add new shipment record directly to database"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>+ New Entry</span>
                </button>

                <button
                  type="button"
                  onClick={handleFetchAllShipments}
                  disabled={isSearching}
                  className="px-4 py-2.5 bg-red-600 hover:bg-red-700 text-white font-bold text-xs rounded-xl transition shadow-sm flex items-center space-x-1.5"
                  title="Load all shipments into table for dropdown filtering"
                >
                  <Box className="w-3.5 h-3.5" />
                  <span>Load All Records</span>
                </button>

                <button
                  type="button"
                  onClick={() => setShowLateOnly((v) => !v)}
                  className={`px-3.5 py-2.5 rounded-xl font-bold text-xs transition border flex items-center space-x-1.5 ${
                    showLateOnly
                      ? 'bg-red-50 border-red-300 text-red-700'
                      : 'bg-white border-slate-200 text-slate-700 hover:bg-slate-50'
                  }`}
                >
                  <AlertTriangle className="w-3.5 h-3.5 text-amber-500" />
                  <span>Late Only (&gt;45d)</span>
                </button>

                <button
                  type="button"
                  onClick={() => setActiveAdminFilterPanel((v) => !v)}
                  className={`px-3.5 py-2.5 rounded-xl font-bold text-xs transition border flex items-center space-x-1.5 ${
                    activeAdminFilterPanel
                      ? 'bg-blue-50 border-blue-300 text-blue-700'
                      : 'bg-white border-slate-200 text-slate-700 hover:bg-slate-50'
                  }`}
                >
                  <SlidersHorizontal className="w-3.5 h-3.5" />
                  <span>Filter Lists</span>
                  {activeAdminFiltersCount > 0 && (
                    <span className="w-4 h-4 rounded-full bg-blue-600 text-white text-[9px] flex items-center justify-center font-black">
                      {activeAdminFiltersCount}
                    </span>
                  )}
                </button>
              </div>

              {/* DEDICATED SELECTABLE FILTER LISTS FOR ADMIN PANEL */}
              {activeAdminFilterPanel && shipments.length > 0 && (
                <div className="p-4 bg-slate-50 rounded-xl border border-slate-200 space-y-3">
                  <div className="flex items-center justify-between text-[11px] font-black uppercase text-slate-500">
                    <span>Dedicated Selectable Filter Lists (Admin)</span>
                    {activeAdminFiltersCount > 0 && (
                      <button
                        type="button"
                        onClick={resetAdminFilters}
                        className="text-red-600 hover:underline font-bold text-[11px]"
                      >
                        Reset Filters ({activeAdminFiltersCount})
                      </button>
                    )}
                  </div>

                  <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2.5">
                    {/* Main Mark Filter List */}
                    <div>
                      <label className="block text-[10px] font-black uppercase text-amber-700 mb-1">
                        ★ Main Mark
                      </label>
                      <AdminMultiSelectDropdown
                        label="Main Mark"
                        options={adminUniqueMainMarks}
                        selected={selectedMainMarks}
                        onChange={setSelectedMainMarks}
                      />
                    </div>

                    {/* Sub Mark Filter List */}
                    <div>
                      <label className="block text-[10px] font-black uppercase text-blue-700 mb-1">
                        ◆ Sub Mark
                      </label>
                      <AdminMultiSelectDropdown
                        label="Sub Mark"
                        options={adminUniqueSubMarks}
                        selected={selectedSubMarks}
                        onChange={setSelectedSubMarks}
                      />
                    </div>

                    {/* Receipt No Filter List */}
                    <div>
                      <label className="block text-[10px] font-black uppercase text-slate-600 mb-1">
                        Receipt No
                      </label>
                      <AdminMultiSelectDropdown
                        label="Receipts"
                        options={adminUniqueReceipts}
                        selected={selectedReceipts}
                        onChange={setSelectedReceipts}
                        counts={adminReceiptCounts}
                      />
                    </div>

                    {/* Container Alias Filter List */}
                    <div>
                      <label className="block text-[10px] font-black uppercase text-slate-600 mb-1">
                        Container
                      </label>
                      <AdminMultiSelectDropdown
                        label="Containers"
                        options={adminUniqueContainers}
                        selected={selectedContainersFilter}
                        onChange={setSelectedContainersFilter}
                      />
                    </div>

                    {/* Shipping Line Filter List */}
                    <div>
                      <label className="block text-[10px] font-black uppercase text-slate-600 mb-1">
                        Shipping Line
                      </label>
                      <AdminMultiSelectDropdown
                        label="Lines"
                        options={adminUniqueCarriers}
                        selected={selectedCarriersFilter}
                        onChange={setSelectedCarriersFilter}
                      />
                    </div>

                    {/* Status Filter List */}
                    <div>
                      <label className="block text-[10px] font-black uppercase text-slate-600 mb-1">
                        Status
                      </label>
                      <AdminMultiSelectDropdown
                        label="Statuses"
                        options={adminUniqueStatuses}
                        selected={selectedStatusesFilter}
                        onChange={setSelectedStatusesFilter}
                      />
                    </div>
                  </div>

                  {/* Receipt Date Range Filter */}
                  <div className="pt-2 border-t border-slate-200 flex flex-wrap items-center gap-3 text-xs">
                    <span className="text-[10px] font-black uppercase text-slate-500">
                      Receipt Date Range:
                    </span>
                    <input
                      type="date"
                      value={receiptDateFrom}
                      onChange={(e) => setReceiptDateFrom(e.target.value)}
                      className="px-2 py-1 border border-slate-200 rounded-lg text-xs bg-white"
                      title="From Date"
                    />
                    <span className="text-slate-400">→</span>
                    <input
                      type="date"
                      value={receiptDateTo}
                      onChange={(e) => setReceiptDateTo(e.target.value)}
                      className="px-2 py-1 border border-slate-200 rounded-lg text-xs bg-white"
                      title="To Date"
                    />
                    {(receiptDateFrom || receiptDateTo) && (
                      <button
                        type="button"
                        onClick={() => { setReceiptDateFrom(''); setReceiptDateTo(''); }}
                        className="text-[10px] text-red-500 font-bold hover:underline"
                      >
                        Clear Dates
                      </button>
                    )}

                    <div className="ml-auto text-[11px] text-slate-500 font-semibold">
                      Showing <strong className="text-slate-900">{filteredAdminShipments.length}</strong> of {shipments.length} loaded records
                    </div>
                  </div>
                </div>
              )}
            </div>

            {tableStatus && (
              <div
                className={`p-3 rounded-xl text-xs font-medium ${
                  tableStatus.type === 'success' ? 'bg-emerald-50 text-emerald-800' : 'bg-red-50 text-red-800'
                }`}
              >
                {tableStatus.message}
              </div>
            )}
          </div>

          {/* Table Container */}
          <div className="overflow-x-auto min-h-[300px]">
            {!hasSearched && shipments.length === 0 ? (
              // Initial Empty Search State per Prompt Requirement
              <div className="p-16 text-center text-slate-400 space-y-3">
                <Search className="w-12 h-12 text-slate-300 mx-auto" />
                <h4 className="font-bold text-slate-700 text-base">Search-First Data Table</h4>
                <p className="text-xs text-slate-500 max-w-md mx-auto">
                  No records are displayed on initial load. Please enter a receipt or container identifier in the search box above to fetch cargo records.
                </p>
              </div>
            ) : shipments.length === 0 ? (
              <div className="p-16 text-center text-slate-400 space-y-2">
                <AlertTriangle className="w-10 h-10 text-amber-400 mx-auto" />
                <p className="font-semibold text-slate-700">No shipments found matching '{searchQuery}'</p>
              </div>
            ) : (
              <table className="w-full text-left text-xs text-slate-700 border-collapse">
                <thead className="bg-slate-100 text-slate-600 font-bold uppercase tracking-wider border-b border-slate-200 text-[10px]">
                  <tr>
                    <th className="p-3 w-10">
                      <button type="button" onClick={toggleSelectAll} className="text-slate-600 hover:text-slate-900">
                        {selectedIds.length === filteredAdminShipments.length && filteredAdminShipments.length > 0 ? (
                          <CheckSquare className="w-4 h-4 text-blue-600" />
                        ) : (
                          <Square className="w-4 h-4" />
                        )}
                      </button>
                    </th>
                    <th className="p-3">★ Main Mark</th>
                    <th className="p-3">◆ Sub Mark</th>
                    <th className="p-3">Receipt</th>
                    <th className="p-3">Container (Public)</th>
                    <th className="p-3">Container No (Actual)</th>
                    <th className="p-3">Carrier</th>
                    <th className="p-3">Description</th>
                    <th className="p-3">Qty</th>
                    <th className="p-3">Weight/Vol</th>
                    <th className="p-3">Receipt Date</th>
                    <th className="p-3">ETA</th>
                    <th className="p-3">Turnaround</th>
                    <th className="p-3">Status</th>
                    <th className="p-3">Destination</th>
                    <th className="p-3">Warehouse Entry</th>
                    <th className="p-3 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200">
                  {filteredAdminShipments.map((shipment) => {
                    const turnaround = getDeliveryTurnaroundStatus(shipment.date, shipment.eta, shipment.uploadedAt);
                    const isSelected = selectedIds.includes(shipment._id);
                    return (
                      <tr
                        key={shipment._id}
                        className={`hover:bg-slate-50 transition ${isSelected ? 'bg-blue-50/50' : ''}`}
                      >
                        <td className="p-3">
                          <button type="button" onClick={() => toggleSelectRow(shipment._id)}>
                            {isSelected ? (
                              <CheckSquare className="w-4 h-4 text-blue-600" />
                            ) : (
                              <Square className="w-4 h-4 text-slate-400" />
                            )}
                          </button>
                        </td>
                        <td className="p-3 whitespace-nowrap">
                          {shipment.mainMarka ? (
                            <span className="text-[10px] font-bold bg-amber-100 text-amber-900 px-2 py-0.5 rounded border border-amber-300">
                              ★ {shipment.mainMarka}
                            </span>
                          ) : (
                            <span className="text-slate-300">—</span>
                          )}
                        </td>
                        <td className="p-3 whitespace-nowrap">
                          {shipment.subMarka ? (
                            <span className="text-[10px] font-bold bg-blue-100 text-blue-900 px-2 py-0.5 rounded border border-blue-300">
                              ◆ {shipment.subMarka}
                            </span>
                          ) : (
                            <span className="text-slate-300">—</span>
                          )}
                        </td>
                        <td className="p-3 font-mono font-bold text-slate-900 whitespace-nowrap">
                          <span>{shipment.receipt}</span>
                          {adminReceiptContainers.get(shipment.receipt) && adminReceiptContainers.get(shipment.receipt)!.size > 1 ? (
                            <span
                              className="ml-1.5 px-1.5 py-0.5 rounded text-[10px] font-bold bg-amber-100 text-amber-800 border border-amber-300 inline-flex items-center"
                              title={`Split Cargo: Appears in ${adminReceiptContainers.get(shipment.receipt)!.size} containers: ${Array.from(adminReceiptContainers.get(shipment.receipt)!).join(', ')}`}
                            >
                              Split ({adminReceiptContainers.get(shipment.receipt)!.size} Ctr)
                            </span>
                          ) : (adminReceiptCounts[shipment.receipt] || 0) > 1 ? (
                            <span
                              className="ml-1.5 px-1.5 py-0.5 rounded text-[10px] font-bold bg-slate-100 text-slate-600 border border-slate-300 inline-flex items-center"
                              title={`${adminReceiptCounts[shipment.receipt]} cargo items under this receipt`}
                            >
                              Multi ({adminReceiptCounts[shipment.receipt]})
                            </span>
                          ) : null}
                        </td>
                        <td className="p-4 font-semibold text-blue-700">{shipment.container}</td>
                        <td className="p-4 font-mono text-slate-800 bg-slate-100/80 px-2 py-1 rounded w-fit">
                          {shipment.containerNumber}
                        </td>
                        <td className="p-4 font-medium text-slate-600">
                          {shipment.shippingLine ? (
                            <a
                              href={getCarrierTrackingUrl(shipment.shippingLine, shipment.containerNumber || shipment.container)}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="inline-flex items-center space-x-1 font-bold text-xs text-blue-700 hover:text-blue-900 bg-blue-50 hover:bg-blue-100 px-2 py-0.5 rounded border border-blue-200 transition"
                              title={`Click to open official ${shipment.shippingLine} tracking website`}
                            >
                              <span>{shipment.shippingLine}</span>
                              <ExternalLink className="w-2.5 h-2.5 text-blue-500" />
                            </a>
                          ) : (
                            <span className="text-slate-400">—</span>
                          )}
                        </td>
                        <td className="p-4 max-w-xs truncate" title={translateToEnglish(shipment.english || shipment.commodity)}>
                          {translateToEnglish(shipment.english || shipment.commodity) || '-'}
                        </td>
                        <td className="p-4 font-medium">{shipment.quantity || '0'}</td>
                        <td className="p-4 text-slate-500">
                          {shipment.weight || '-'} / {shipment.volume || '-'}
                        </td>
                        <td className="p-3 font-medium text-slate-700 whitespace-nowrap">{formatGlobalDate(shipment.date)}</td>
                        <td className="p-3 whitespace-nowrap">
                          <div className="font-semibold text-slate-900">{formatGlobalDate(shipment.eta)}</div>
                          {(shipment.etaUpdatedAt || shipment.lastApiSync) && shipment.eta && shipment.eta !== 'N/A' && shipment.eta !== 'Pending' && (
                            <div className="text-[10px] font-medium text-slate-500 mt-0.5">
                              Upd: {formatGlobalDate(shipment.etaUpdatedAt || shipment.lastApiSync)}
                            </div>
                          )}
                        </td>
                        <td className="p-3 whitespace-nowrap">
                          <span className={`inline-flex items-center px-2 py-0.5 rounded-full text-[10px] border ${turnaround.badgeClass}`}>
                            {turnaround.label}
                          </span>
                        </td>
                        <td className="p-3">
                          <span className="px-2 py-0.5 rounded-full text-[10px] font-bold uppercase tracking-wider bg-emerald-100 text-emerald-800">
                            {shipment.status || 'Pending'}
                          </span>
                        </td>
                        <td className="p-3">{shipment.warehouseEntry || '-'}</td>
                        <td className="p-4 text-right space-x-1">
                          {shipment.shippingLine && (
                            <a
                              href={getCarrierTrackingUrl(shipment.shippingLine, shipment.containerNumber || shipment.container)}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="p-1.5 rounded-lg text-blue-600 hover:bg-blue-50 transition inline-block align-middle"
                              title={`Track on official ${shipment.shippingLine} website`}
                            >
                              <ExternalLink className="w-4 h-4" />
                            </a>
                          )}
                          {shipment.containerNumber && (
                            <a
                              href={getLdbRailwayTrackingUrl(shipment.containerNumber)}
                              target="_blank"
                              rel="noopener noreferrer"
                              onClick={() => {
                                if (navigator.clipboard) navigator.clipboard.writeText(shipment.containerNumber);
                              }}
                              className="p-1.5 rounded-lg text-emerald-700 hover:bg-emerald-50 transition inline-block align-middle"
                              title="Track on Indian Railway LDB (ldb.co.in) - Copies container no & opens LDB"
                            >
                              <ExternalLink className="w-4 h-4 text-emerald-600" />
                            </a>
                          )}
                          <button
                            onClick={() => setEditingShipment({ ...shipment })}
                            className="p-1.5 rounded-lg text-slate-600 hover:text-blue-600 hover:bg-slate-200 transition"
                            title="Edit"
                          >
                            <Edit className="w-4 h-4" />
                          </button>
                          <button
                            onClick={() => handleDeleteShipment(shipment._id)}
                            className="p-1.5 rounded-lg text-slate-600 hover:text-red-600 hover:bg-slate-200 transition"
                            title="Delete"
                          >
                            <Trash2 className="w-4 h-4" />
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            )}
          </div>
        </div>
          </div>
        )}

        </main>

      {/* SINGLE ROW EDIT MODAL */}
      {editingShipment && (
        <div className="fixed inset-0 bg-slate-900/60 backdrop-blur-sm z-50 flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl shadow-2xl max-w-2xl w-full p-6 space-y-4 max-h-[90vh] overflow-y-auto">
            <div className="flex items-center justify-between border-b pb-3">
              <h3 className="font-bold text-lg text-slate-900">Edit Shipment ({editingShipment.receipt})</h3>
              <button onClick={() => setEditingShipment(null)} className="p-1 rounded-lg hover:bg-slate-100">
                <X className="w-5 h-5 text-slate-500" />
              </button>
            </div>

            <form onSubmit={handleSaveSingleEdit} className="grid grid-cols-2 gap-4 text-xs font-semibold">
              <div>
                <label className="text-slate-600">Receipt No</label>
                <input
                  type="text"
                  value={editingShipment.receipt}
                  onChange={(e) => setEditingShipment({ ...editingShipment, receipt: e.target.value })}
                  className="w-full p-2.5 border rounded-lg mt-1 text-sm font-mono"
                  required
                />
              </div>

              <div>
                <label className="text-slate-600">★ Main Mark</label>
                <input
                  type="text"
                  value={editingShipment.mainMarka || ''}
                  onChange={(e) => setEditingShipment({ ...editingShipment, mainMarka: e.target.value })}
                  className="w-full p-2.5 border rounded-lg mt-1 text-sm bg-amber-50/50 border-amber-200"
                  placeholder="e.g. MARK-A"
                />
              </div>

              <div>
                <label className="text-slate-600">◆ Sub Mark</label>
                <input
                  type="text"
                  value={editingShipment.subMarka || ''}
                  onChange={(e) => setEditingShipment({ ...editingShipment, subMarka: e.target.value })}
                  className="w-full p-2.5 border rounded-lg mt-1 text-sm bg-blue-50/50 border-blue-200"
                  placeholder="e.g. SUB-01"
                />
              </div>

              <div>
                <label className="text-slate-600">Receipt Date (Date in DB)</label>
                <input
                  type="text"
                  value={editingShipment.date || ''}
                  onChange={(e) => setEditingShipment({ ...editingShipment, date: e.target.value })}
                  className="w-full p-2.5 border rounded-lg mt-1 text-sm font-mono"
                  placeholder="DD-MM-YY or YYYY-MM-DD"
                />
              </div>

              <div>
                <label className="text-slate-600">Public Container Alias</label>
                <input
                  type="text"
                  value={editingShipment.container}
                  onChange={(e) => setEditingShipment({ ...editingShipment, container: e.target.value })}
                  className="w-full p-2.5 border rounded-lg mt-1 text-sm"
                  required
                />
              </div>

              <div>
                <label className="text-slate-600">Actual Container Number (Confidential)</label>
                <input
                  type="text"
                  value={editingShipment.containerNumber}
                  onChange={(e) => setEditingShipment({ ...editingShipment, containerNumber: e.target.value })}
                  className="w-full p-2.5 border rounded-lg mt-1 text-sm font-mono uppercase"
                  required
                />
              </div>

              <div>
                <label className="text-slate-600">BL No. (B/L Number)</label>
                <input
                  type="text"
                  value={editingShipment.blNumber || ''}
                  onChange={(e) => setEditingShipment({ ...editingShipment, blNumber: e.target.value })}
                  placeholder="e.g. MEDU123456"
                  className="w-full p-2.5 border rounded-lg mt-1 text-sm font-mono uppercase"
                />
              </div>

              <div>
                <label className="text-slate-600">Shipping Line</label>
                <select
                  value={editingShipment.shippingLine}
                  onChange={(e) => setEditingShipment({ ...editingShipment, shippingLine: e.target.value })}
                  className="w-full p-2.5 border rounded-lg mt-1 text-sm font-medium"
                >
                  {dynamicShippingLines.map((line) => (
                    <option key={line} value={line}>{line}</option>
                  ))}
                </select>
              </div>

              <div>
                <label className="text-slate-600">Description (English)</label>
                <input
                  type="text"
                  value={editingShipment.english || ''}
                  onChange={(e) => setEditingShipment({ ...editingShipment, english: e.target.value })}
                  className="w-full p-2.5 border rounded-lg mt-1"
                />
              </div>

              <div>
                <label className="text-slate-600">Quantity</label>
                <input
                  type="text"
                  value={editingShipment.quantity || ''}
                  onChange={(e) => setEditingShipment({ ...editingShipment, quantity: e.target.value })}
                  className="w-full p-2.5 border rounded-lg mt-1"
                />
              </div>

              <div>
                <label className="text-slate-600">Weight</label>
                <input
                  type="text"
                  value={editingShipment.weight || ''}
                  onChange={(e) => setEditingShipment({ ...editingShipment, weight: e.target.value })}
                  className="w-full p-2.5 border rounded-lg mt-1"
                />
              </div>

              <div>
                <label className="text-slate-600">Volume (CBM)</label>
                <input
                  type="text"
                  value={editingShipment.volume || ''}
                  onChange={(e) => setEditingShipment({ ...editingShipment, volume: e.target.value })}
                  className="w-full p-2.5 border rounded-lg mt-1"
                />
              </div>

              <div>
                <label className="text-slate-600">ETA</label>
                <input
                  type="text"
                  value={editingShipment.eta || ''}
                  onChange={(e) => setEditingShipment({ ...editingShipment, eta: e.target.value })}
                  className="w-full p-2.5 border rounded-lg mt-1 font-semibold"
                />
              </div>

              <div>
                <label className="text-slate-600">Status</label>
                <input
                  type="text"
                  value={editingShipment.status || ''}
                  onChange={(e) => setEditingShipment({ ...editingShipment, status: e.target.value })}
                  className="w-full p-2.5 border rounded-lg mt-1"
                />
              </div>

              <div>
                <label className="text-slate-600 font-bold text-emerald-800">Overall / Receipt Freight Rate</label>
                <input
                  type="text"
                  value={editingShipment.rate || ''}
                  onChange={(e) => setEditingShipment({ ...editingShipment, rate: e.target.value })}
                  placeholder="e.g. 23k or 25,000"
                  className="w-full p-2.5 border rounded-lg mt-1 font-semibold text-emerald-900 bg-emerald-50/50 border-emerald-300"
                />
              </div>

              <div className="col-span-2 flex justify-end space-x-2 pt-4 border-t">
                <button
                  type="button"
                  onClick={() => setEditingShipment(null)}
                  className="px-4 py-2 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-700"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="px-5 py-2 rounded-lg bg-blue-600 hover:bg-blue-700 text-white font-bold"
                >
                  Save Changes
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* BULK EDIT MODAL */}
      {isBulkEditOpen && (
        <div className="fixed inset-0 bg-slate-900/60 backdrop-blur-sm z-50 flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl shadow-2xl max-w-lg w-full p-6 space-y-4">
            <div className="flex items-center justify-between border-b pb-3">
              <h3 className="font-bold text-lg text-slate-900">Bulk Edit ({selectedIds.length} records)</h3>
              <button onClick={() => setIsBulkEditOpen(false)} className="p-1 rounded-lg hover:bg-slate-100">
                <X className="w-5 h-5 text-slate-500" />
              </button>
            </div>

            <p className="text-xs text-slate-500">
              Only filled fields will be applied to all selected {selectedIds.length} records.
            </p>

            <form onSubmit={handleBulkEditSubmit} className="space-y-3 text-xs font-semibold">
              <div>
                <label className="text-slate-600">Public Container Alias</label>
                <input
                  type="text"
                  value={bulkEditData.container}
                  onChange={(e) => setBulkEditData({ ...bulkEditData, container: e.target.value })}
                  placeholder="Leave empty to keep existing"
                  className="w-full p-2.5 border rounded-lg mt-1"
                />
              </div>

              <div>
                <label className="text-slate-600">Actual Container Number</label>
                <input
                  type="text"
                  value={bulkEditData.containerNumber}
                  onChange={(e) => setBulkEditData({ ...bulkEditData, containerNumber: e.target.value })}
                  placeholder="Leave empty to keep existing"
                  className="w-full p-2.5 border rounded-lg mt-1 font-mono uppercase"
                />
              </div>

              <div>
                <label className="text-slate-600">BL No. (B/L Number)</label>
                <input
                  type="text"
                  value={bulkEditData.blNumber}
                  onChange={(e) => setBulkEditData({ ...bulkEditData, blNumber: e.target.value })}
                  placeholder="Leave empty to keep existing"
                  className="w-full p-2.5 border rounded-lg mt-1 font-mono uppercase"
                />
              </div>

              <div>
                <label className="text-slate-600">Shipping Line</label>
                <select
                  value={bulkEditData.shippingLine}
                  onChange={(e) => setBulkEditData({ ...bulkEditData, shippingLine: e.target.value })}
                  className="w-full p-2.5 border rounded-lg mt-1"
                >
                  <option value="">-- Keep Existing Shipping Line --</option>
                  {dynamicShippingLines.map((line) => (
                    <option key={line} value={line}>{line}</option>
                  ))}
                </select>
              </div>

              <div>
                <label className="text-slate-600">Warehouse Location</label>
                <input
                  type="text"
                  value={bulkEditData.warehouse}
                  onChange={(e) => setBulkEditData({ ...bulkEditData, warehouse: e.target.value })}
                  placeholder="Leave empty to keep existing"
                  className="w-full p-2.5 border rounded-lg mt-1"
                />
              </div>

              <div className="flex justify-end space-x-2 pt-4 border-t">
                <button
                  type="button"
                  onClick={() => setIsBulkEditOpen(false)}
                  className="px-4 py-2 rounded-lg bg-slate-100 text-slate-700"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="px-5 py-2 rounded-lg bg-blue-600 hover:bg-blue-700 text-white font-bold"
                >
                  Apply Bulk Changes
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ADD NEW SHIPMENT MODAL (Direct DB Entry - Zero API Calls) */}
      {isAddEntryOpen && (
        <div className="fixed inset-0 bg-slate-900/60 backdrop-blur-sm z-50 flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl shadow-2xl max-w-2xl w-full p-6 space-y-4 max-h-[90vh] overflow-y-auto">
            <div className="flex items-center justify-between border-b pb-3">
              <div>
                <h3 className="font-bold text-lg text-slate-900">+ Add New Shipment Entry</h3>
                <p className="text-[11px] text-emerald-600 font-semibold">Direct MongoDB insertion • Zero JSONCargo API calls</p>
              </div>
              <button onClick={() => setIsAddEntryOpen(false)} className="p-1 rounded-lg hover:bg-slate-100">
                <X className="w-5 h-5 text-slate-500" />
              </button>
            </div>

            <form onSubmit={handleCreateNewEntry} className="grid grid-cols-2 gap-4 text-xs font-semibold">
              <div className="col-span-2 bg-blue-50 border border-blue-200 text-blue-900 px-3 py-2 rounded-xl text-[11px] font-medium">
                ℹ️ <strong>Duplicate Receipts Accepted:</strong> The same receipt number can be entered for multiple containers or distinct cargo items (split shipments).
              </div>

              <div>
                <label className="text-slate-600">Receipt No *</label>
                <input
                  type="text"
                  value={newEntryData.receipt}
                  onChange={(e) => setNewEntryData({ ...newEntryData, receipt: e.target.value })}
                  placeholder="e.g. 2506068"
                  className="w-full p-2.5 border rounded-lg mt-1 text-sm font-mono"
                  required
                />
              </div>

              <div>
                <label className="text-slate-600">Public Container Alias *</label>
                <input
                  type="text"
                  value={newEntryData.container}
                  onChange={(e) => setNewEntryData({ ...newEntryData, container: e.target.value })}
                  placeholder="e.g. USI-01"
                  className="w-full p-2.5 border rounded-lg mt-1 text-sm font-bold"
                  required
                />
              </div>

              <div>
                <label className="text-slate-600">★ Main Mark</label>
                <input
                  type="text"
                  value={newEntryData.mainMarka}
                  onChange={(e) => setNewEntryData({ ...newEntryData, mainMarka: e.target.value })}
                  placeholder="e.g. ADISON"
                  className="w-full p-2.5 border rounded-lg mt-1 text-sm bg-amber-50/40 border-amber-200"
                />
              </div>

              <div>
                <label className="text-slate-600">◆ Sub Mark</label>
                <input
                  type="text"
                  value={newEntryData.subMarka}
                  onChange={(e) => setNewEntryData({ ...newEntryData, subMarka: e.target.value })}
                  placeholder="e.g. ADISON-SUB"
                  className="w-full p-2.5 border rounded-lg mt-1 text-sm bg-blue-50/40 border-blue-200"
                />
              </div>

              <div>
                <label className="text-slate-600">Receipt Date (Date in DB)</label>
                <input
                  type="text"
                  value={newEntryData.date}
                  onChange={(e) => setNewEntryData({ ...newEntryData, date: e.target.value })}
                  placeholder="e.g. DD-MM-YY or YYYY-MM-DD"
                  className="w-full p-2.5 border rounded-lg mt-1 text-sm font-mono"
                />
              </div>

              <div>
                <label className="text-slate-600">Carrier Container No (Optional)</label>
                <input
                  type="text"
                  value={newEntryData.containerNumber}
                  onChange={(e) => setNewEntryData({ ...newEntryData, containerNumber: e.target.value })}
                  placeholder="e.g. MSCU1234567"
                  className="w-full p-2.5 border rounded-lg mt-1 text-sm font-mono uppercase"
                />
              </div>

              <div>
                <label className="text-slate-600">BL No. (Optional)</label>
                <input
                  type="text"
                  value={newEntryData.blNumber}
                  onChange={(e) => setNewEntryData({ ...newEntryData, blNumber: e.target.value })}
                  placeholder="e.g. MEDU123456"
                  className="w-full p-2.5 border rounded-lg mt-1 text-sm font-mono uppercase"
                />
              </div>

              <div>
                <label className="text-slate-600">Shipping Line</label>
                <select
                  value={newEntryData.shippingLine}
                  onChange={(e) => setNewEntryData({ ...newEntryData, shippingLine: e.target.value })}
                  className="w-full p-2.5 border rounded-lg mt-1 text-sm font-medium"
                >
                  {dynamicShippingLines.map((line) => (
                    <option key={line} value={line}>{line}</option>
                  ))}
                </select>
              </div>

              <div>
                <label className="text-slate-600">Commodity (Chinese/Original)</label>
                <input
                  type="text"
                  value={newEntryData.commodity}
                  onChange={(e) => setNewEntryData({ ...newEntryData, commodity: e.target.value })}
                  placeholder="e.g. 电源"
                  className="w-full p-2.5 border rounded-lg mt-1 text-sm"
                />
              </div>

              <div>
                <label className="text-slate-600">English Description</label>
                <input
                  type="text"
                  value={newEntryData.english}
                  onChange={(e) => setNewEntryData({ ...newEntryData, english: e.target.value })}
                  placeholder="e.g. Power Supply"
                  className="w-full p-2.5 border rounded-lg mt-1 text-sm"
                />
              </div>

              <div>
                <label className="text-slate-600">Quantity / Packages</label>
                <input
                  type="text"
                  value={newEntryData.quantity}
                  onChange={(e) => setNewEntryData({ ...newEntryData, quantity: e.target.value })}
                  placeholder="e.g. 4"
                  className="w-full p-2.5 border rounded-lg mt-1 text-sm"
                />
              </div>

              <div>
                <label className="text-slate-600">Weight (KG)</label>
                <input
                  type="text"
                  value={newEntryData.weight}
                  onChange={(e) => setNewEntryData({ ...newEntryData, weight: e.target.value })}
                  placeholder="e.g. 42"
                  className="w-full p-2.5 border rounded-lg mt-1 text-sm"
                />
              </div>

              <div>
                <label className="text-slate-600">Volume (CBM / M³)</label>
                <input
                  type="text"
                  value={newEntryData.volume}
                  onChange={(e) => setNewEntryData({ ...newEntryData, volume: e.target.value })}
                  placeholder="e.g. 0.15"
                  className="w-full p-2.5 border rounded-lg mt-1 text-sm"
                />
              </div>

              <div>
                <label className="text-slate-600">Warehouse</label>
                <input
                  type="text"
                  value={newEntryData.warehouse}
                  onChange={(e) => setNewEntryData({ ...newEntryData, warehouse: e.target.value })}
                  placeholder="e.g. Main Warehouse"
                  className="w-full p-2.5 border rounded-lg mt-1 text-sm"
                />
              </div>

              <div>
                <label className="text-slate-600">Warehouse Entry No</label>
                <input
                  type="text"
                  value={newEntryData.warehouseEntry}
                  onChange={(e) => setNewEntryData({ ...newEntryData, warehouseEntry: e.target.value })}
                  placeholder="e.g. SH-55"
                  className="w-full p-2.5 border rounded-lg mt-1 text-sm"
                />
              </div>

              <div>
                <label className="text-slate-600">ETA Date</label>
                <input
                  type="text"
                  value={newEntryData.eta}
                  onChange={(e) => setNewEntryData({ ...newEntryData, eta: e.target.value })}
                  placeholder="YYYY-MM-DD or N/A"
                  className="w-full p-2.5 border rounded-lg mt-1 text-sm font-mono"
                />
              </div>

              <div>
                <label className="text-slate-600">Status</label>
                <input
                  type="text"
                  value={newEntryData.status}
                  onChange={(e) => setNewEntryData({ ...newEntryData, status: e.target.value })}
                  placeholder="e.g. In Transit / Pending"
                  className="w-full p-2.5 border rounded-lg mt-1 text-sm"
                />
              </div>

              <div>
                <label className="text-slate-600 font-bold text-emerald-800">Overall / Receipt Freight Rate</label>
                <input
                  type="text"
                  value={newEntryData.rate}
                  onChange={(e) => setNewEntryData({ ...newEntryData, rate: e.target.value })}
                  placeholder="e.g. 23k or 25,000"
                  className="w-full p-2.5 border rounded-lg mt-1 text-sm font-semibold text-emerald-900 bg-emerald-50/50 border-emerald-300"
                />
              </div>

              <div className="col-span-2 flex justify-end space-x-2 pt-4 border-t">
                <button
                  type="button"
                  onClick={() => setIsAddEntryOpen(false)}
                  className="px-4 py-2 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-700 font-semibold"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="px-6 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white font-bold"
                >
                  Add Shipment to Database
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Change Password Modal */}
      <ChangePasswordModal
        isOpen={showPasswordModal}
        onClose={() => setShowPasswordModal(false)}
        currentRole="admin"
      />

      {/* Select Container & Download Rate List Modal */}
      <ContainerRateDownloadModal
        isOpen={isRateModalOpen}
        onClose={() => setIsRateModalOpen(false)}
        initialContainer={selectedContainerForModal}
      />

      {/* Bulk Excel Update Modal */}
      <BulkContainerUpdateModal
        isOpen={isBulkExcelModalOpen}
        onClose={() => setIsBulkExcelModalOpen(false)}
        onSuccess={() => {
          fetchContainerFleet();
        }}
      />

      {/* Container Status Confirmation & Animated Success Popups */}
      <StatusConfirmPopup payload={statusConfirmModal} />
      <StatusSuccessAnimatedPopup
        payload={statusSuccessModal}
        onClose={() => setStatusSuccessModal(null)}
      />
    </div>
  );
}
