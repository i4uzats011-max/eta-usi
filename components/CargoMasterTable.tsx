'use client';

import React, { useMemo, useState, useEffect } from 'react';
import {
  useReactTable,
  getCoreRowModel,
  getSortedRowModel,
  getFilteredRowModel,
  getPaginationRowModel,
  ColumnDef,
  flexRender,
  SortingState,
  VisibilityState,
} from '@tanstack/react-table';
import { useAppDispatch, useAppSelector } from '@/store/hooks';
import {
  fetchCargoFleet,
  openDeliveryModal,
  markContainerDelivered,
  ContainerMasterItem,
  setSearchTerm,
  setStatusFilter,
  setCarrierFilter,
} from '@/store/cargoMasterSlice';
import { formatGlobalDate, parseReceiptDate } from '@/lib/dateUtils';
import CargoMasterChart from './CargoMasterChart';
import MarkDeliveredModal from './MarkDeliveredModal';
import ContainerRateDownloadModal from './ContainerRateDownloadModal';
import BulkContainerUpdateModal from './BulkContainerUpdateModal';
import ContainerCodeConverterBar, { ContainerDisplayMode } from './ContainerCodeConverterBar';
import SundayKiteCodeBadge from './SundayKiteCodeBadge';
import { encodeSundayKiteContainer } from '@/lib/sundayKiteContainer';
import { getCarrierTrackingUrl, getLdbRailwayTrackingUrl } from '@/lib/trackingUrls';
import { downloadContainerWiseRateExcel, downloadReceiptWiseRateExcel } from '@/lib/containerRateExport';
import * as XLSX from 'xlsx';
import {
  Search,
  Truck,
  CheckCircle2,
  Clock,
  AlertTriangle,
  Calendar,
  Download,
  RefreshCw,
  ArrowUpDown,
  ArrowUp,
  ArrowDown,
  FileSpreadsheet,
  BarChart3,
  Copy,
  Check,
  Zap,
  Eye,
  EyeOff,
  Lock,
  Unlock,
  Trash2,
  Unlink,
  RotateCcw,
  SlidersHorizontal,
  ChevronDown,
  ChevronUp,
  ExternalLink,
} from 'lucide-react';

export const ALL_CARGO_COLUMNS: { key: string; label: string }[] = [
  { key: 'container', label: 'Container Alias' },
  { key: 'containerNumber', label: 'Carrier Container' },
  { key: 'blNumber', label: 'BL No. (B/L)' },
  { key: 'shippingLine', label: 'Shipping Line' },
  { key: 'warehouse', label: 'Warehouse (Origin)' },
  { key: 'startDate', label: 'Loading / Receipt Date' },
  { key: 'rawEta', label: 'Vessel ETA (Carrier)' },
  { key: 'eta', label: 'Destination ETA' },
  { key: 'etaUpdatedAt', label: 'ETA Last Updated' },
  { key: 'deliveryDate', label: 'Delivery Date' },
  { key: 'daysToDeliver', label: 'Days to Deliver' },
  { key: 'status', label: 'Current Status' },
  { key: 'shippedFrom', label: 'Source (Origin Port)' },
  { key: 'shippedTo', label: 'Destination Port' },
  { key: 'currentLocation', label: 'Current Location' },
  { key: 'vesselVoyage', label: 'Vessel / Voyage' },
  { key: 'cargoMetrics', label: 'Cargo (CTN/KGS/CBM)' },
  { key: 'actions', label: 'Quick Actions' },
];

export const isContainerDelivered = (c?: { isDelivered?: boolean; deliveryDate?: string; status?: string } | null): boolean => {
  if (!c) return false;
  if (c.isDelivered === true) return true;
  if (c.deliveryDate && c.deliveryDate.trim() && c.deliveryDate !== '—' && c.deliveryDate !== 'N/A' && c.deliveryDate !== 'In Transit') {
    return true;
  }
  if (c.status && c.status.toLowerCase().trim() === 'delivered') {
    return true;
  }
  return false;
};

interface CargoMasterTableProps {
  onEditDates?: (containerAlias: string) => void;
  isStaffOnly?: boolean;
}

export default function CargoMasterTable({
  onEditDates,
  isStaffOnly = false,
}: CargoMasterTableProps) {
  const dispatch = useAppDispatch();
  const { items, loading, error, searchTerm, statusFilter, carrierFilter, actionMessage } =
    useAppSelector((state) => state.cargoMaster);

  const [sorting, setSorting] = useState<SortingState>([]);
  const [containerDisplayMode, setContainerDisplayMode] = useState<ContainerDisplayMode>('both');
  const [showCharts, setShowCharts] = useState(true);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [userRole, setUserRole] = useState<'admin' | 'staff' | null>(null);
  const [isDownloadingRates, setIsDownloadingRates] = useState(false);
  const [isDownloadingReceiptRates, setIsDownloadingReceiptRates] = useState(false);
  const [isRateModalOpen, setIsRateModalOpen] = useState(false);
  const [selectedContainerForModal, setSelectedContainerForModal] = useState<string>('ALL');
  const [isBulkExcelModalOpen, setIsBulkExcelModalOpen] = useState(false);

  useEffect(() => {
    fetch('/api/auth/me')
      .then((res) => res.json())
      .then((data) => {
        if (data?.role) setUserRole(data.role);
      })
      .catch(() => {});
  }, []);

  const isSuperAdmin = !isStaffOnly && userRole === 'admin';

  // Show ALL information columns in table format by default per user requirement
  const [columnVisibility, setColumnVisibility] = useState<VisibilityState>({
    container: true,
    containerNumber: true,
    shippingLine: true,
    warehouse: true,
    startDate: true,
    rawEta: true,
    eta: true,
    etaUpdatedAt: !isStaffOnly,
    deliveryDate: true,
    daysToDeliver: true,
    status: true,
    shippedFrom: true,
    shippedTo: true,
    currentLocation: true,
    vesselVoyage: true,
    cargoMetrics: true,
    shipmentCount: true,
    lastApiSync: !isStaffOnly,
    actions: true,
  });

  const visibleColumnsCount = ALL_CARGO_COLUMNS.filter((c) => Boolean(columnVisibility[c.key])).length;

  const handleShowAllColumns = () => {
    const allVis: Record<string, boolean> = {};
    ALL_CARGO_COLUMNS.forEach((col) => {
      allVis[col.key] = true;
    });
    allVis.lastApiSync = true;
    allVis.shipmentCount = true;
    setColumnVisibility(allVis);
  };

  const handleResetDefaultColumns = () => {
    setColumnVisibility({
      container: true,
      containerNumber: true,
      shippingLine: true,
      warehouse: true,
      startDate: true,
      rawEta: true,
      eta: true,
      etaUpdatedAt: !isStaffOnly,
      deliveryDate: true,
      daysToDeliver: true,
      status: true,
      shippedFrom: true,
      shippedTo: true,
      currentLocation: true,
      vesselVoyage: true,
      cargoMetrics: true,
      shipmentCount: true,
      lastApiSync: !isStaffOnly,
      actions: true,
    });
  };

  const [apiStats, setApiStats] = useState<any | null>(null);

  const fetchTableApiStats = async () => {
    try {
      const res = await fetch('/api/admin/jsoncargo-stats');
      if (res.ok) {
        const d = await res.json();
        if (!d.error) setApiStats(d);
      }
    } catch {}
  };

  useEffect(() => {
    dispatch(fetchCargoFleet());
    fetchTableApiStats();
  }, [dispatch]);

  const copyToClipboard = (text: string, id: string) => {
    navigator.clipboard.writeText(text);
    setCopiedId(id);
    setTimeout(() => setCopiedId(null), 1500);
  };

  // Distinct carrier lines for filter dropdown
  const carrierOptions = useMemo(() => {
    const lines = new Set<string>();
    items.forEach((c) => {
      if (c.shippingLine) lines.add(c.shippingLine.toUpperCase());
    });
    return Array.from(lines).sort();
  }, [items]);

  // ETA Buckets dynamic counts
  const bucketCounts = useMemo(() => {
    let late = 0;
    let within2Days = 0;
    let twoToSeven = 0;
    let sevenToFifteen = 0;
    let moreThanFifteen = 0;
    let delivered = 0;
    const all = items.length;

    items.forEach((c) => {
      const isDelivered = isContainerDelivered(c);
      if (isDelivered) {
        delivered++;
      } else if (c.daysRemaining !== null && c.daysRemaining !== undefined) {
        if (c.daysRemaining < 0) late++;
        else if (c.daysRemaining <= 2) within2Days++;
        else if (c.daysRemaining <= 7) twoToSeven++;
        else if (c.daysRemaining <= 15) sevenToFifteen++;
        else moreThanFifteen++;
      }
    });

    return { late, within2Days, twoToSeven, sevenToFifteen, moreThanFifteen, delivered, all };
  }, [items]);

  // Filtered dataset
  const filteredData = useMemo(() => {
    const list = items.filter((c) => {
      // 1. Status Tab / ETA Bucket filter
      const isDelivered = isContainerDelivered(c);
      const days = c.daysRemaining;

      if (statusFilter === 'within-2-days') {
        if (isDelivered || days === null || days === undefined || days < 0 || days > 2) return false;
      } else if (statusFilter === '2-to-7-days') {
        if (isDelivered || days === null || days === undefined || days <= 2 || days > 7) return false;
      } else if (statusFilter === '7-to-15-days') {
        if (isDelivered || days === null || days === undefined || days <= 7 || days > 15) return false;
      } else if (statusFilter === 'more-than-15-days') {
        if (isDelivered || days === null || days === undefined || days <= 15) return false;
      } else if (statusFilter === 'late') {
        if (isDelivered || days === null || days === undefined || days >= 0) return false;
      } else if (statusFilter === 'delivered') {
        if (!isDelivered) return false;
      } else if (statusFilter === 'in-transit') {
        if (isDelivered || (days !== null && days !== undefined && days < 0)) return false;
      }

      // 2. Carrier filter
      if (carrierFilter !== 'ALL' && c.shippingLine?.toUpperCase() !== carrierFilter) {
        return false;
      }

      // 3. Search query
      if (searchTerm.trim()) {
        const q = searchTerm.toLowerCase();
        const matchAlias = c.container.toLowerCase().includes(q);
        const matchNo = (c.containerNumber || '').toLowerCase().includes(q);
        const matchBl = (c.blNumber || '').toLowerCase().includes(q);
        const matchLine = (c.shippingLine || '').toLowerCase().includes(q);
        const matchStatus = (c.status || '').toLowerCase().includes(q);
        const matchPort = (c.shippedTo || '').toLowerCase().includes(q);
        return matchAlias || matchNo || matchBl || matchLine || matchStatus || matchPort;
      }

      return true;
    });

    // Date-wise sorting for delivered / reached destination containers (newest first)
    if (statusFilter === 'delivered') {
      return [...list].sort((a, b) => {
        const dateA = new Date(a.deliveryDate || a.destinationDate || a.eta || a.startDate || 0).getTime();
        const dateB = new Date(b.deliveryDate || b.destinationDate || b.eta || b.startDate || 0).getTime();
        return dateB - dateA;
      });
    }

    return list;
  }, [items, statusFilter, carrierFilter, searchTerm]);

  // Handle De-mapping Actual Carrier Container from internal container
  const handleDemapActual = async (containerAlias: string) => {
    if (!confirm(`Are you sure you want to de-map the actual carrier container from '${containerAlias}'? This will unassign the carrier container and reset the plan status to Planning.`)) {
      return;
    }
    try {
      const res = await fetch('/api/loading-plan', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'demap-actual', container: containerAlias }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to de-map actual container');
      alert(data.message || `Successfully de-mapped actual container from '${containerAlias}'.`);
      dispatch(fetchCargoFleet());
    } catch (err: any) {
      alert(err.message || 'De-map error');
    }
  };

  // Handle Deleting Container Plan (with automatic carton restore to warehouse stock)
  const handleDeleteContainer = async (c: ContainerMasterItem) => {
    const hasItems = Boolean(c.shipmentCount && c.shipmentCount > 0);
    const confirmMsg = hasItems
      ? `Container '${c.container}' contains ${c.shipmentCount} loaded cargo item(s).\n\nDeleting this wrong loading plan will automatically UNLOAD all items and return their cartons back to China Warehouse Stock (In Stock).\n\nAre you sure you want to proceed and delete this plan?`
      : `Are you sure you want to delete container plan '${c.container}'? This action cannot be undone.`;

    if (!confirm(confirmMsg)) {
      return;
    }

    try {
      const res = await fetch(`/api/loading-plan?container=${encodeURIComponent(c.container)}&unloadFirst=${hasItems}`, {
        method: 'DELETE',
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to delete container');
      alert(data.message || `Successfully deleted container '${c.container}'.`);
      dispatch(fetchCargoFleet());
    } catch (err: any) {
      alert(err.message || 'Delete error');
    }
  };

  // Handle Reverting Delivered Container back to Undelivered (In Transit)
  const handleUnmarkDeliverRow = async (c: ContainerMasterItem) => {
    const entered = window.prompt(
      `To revert delivered container '${c.container}' back to Undelivered (In Transit), type UNDELIVERED below:\n\nThis will clear the delivery date and restore In Transit status.`
    );
    if (!entered || !/^undeliver(?:ed)?$/i.test(entered.trim())) {
      if (entered !== null) {
        alert('Confirmation failed: you must type "UNDELIVERED" to mark a delivered container as undelivered.');
      }
      return;
    }
    try {
      await dispatch(
        markContainerDelivered({
          container: c.container,
          isDelivered: false,
          confirmUndeliverText: entered.trim(),
        })
      ).unwrap();
      dispatch(setStatusFilter('in-transit'));
      alert(`Container '${c.container}' has been reverted to Undelivered (In Transit).`);
      dispatch(fetchCargoFleet());
    } catch (err: any) {
      alert(err || 'Failed to revert delivery status');
    }
  };




  // Define Columns using TanStack React Table
  const columns = useMemo<ColumnDef<ContainerMasterItem>[]>(() => {
    return [
      {
        accessorKey: 'container',
        header: ({ column }) => (
          <button
            onClick={() => column.toggleSorting(column.getIsSorted() === 'asc')}
            className="flex items-center space-x-1 font-bold text-slate-700 hover:text-blue-600"
          >
            <span>Container Alias</span>
            <ArrowUpDown className="w-3 h-3 text-slate-400" />
          </button>
        ),
        cell: ({ row }) => {
          const rawC = String(row.original.container || '').trim();
          const coded = rawC ? encodeSundayKiteContainer(rawC) : '';
          const hasCode = Boolean(coded && coded !== rawC);
          return (
            <div className="flex items-center space-x-2">
              <div
                className={`w-2.5 h-2.5 rounded-full shrink-0 ${
                  row.original.isDelivered ? 'bg-emerald-500' : 'bg-blue-600'
                }`}
              ></div>
              {(containerDisplayMode === 'actual' || containerDisplayMode === 'both' || !hasCode) && (
                <strong className="font-mono font-bold text-sm text-slate-900">
                  {row.original.container}
                </strong>
              )}
              {hasCode && (containerDisplayMode === 'coding' || containerDisplayMode === 'both') && (
                <SundayKiteCodeBadge code={coded} showPill className="text-[11px]" />
              )}
            </div>
          );
        },
      },
      {
        accessorKey: 'containerNumber',
        header: 'Actual Container No',
        cell: ({ row }) => {
          const num = row.original.containerNumber;
          if (!num) return <span className="text-slate-400 text-xs italic">Unmapped</span>;
          const isCopied = copiedId === `cn-${row.original.container}`;
          return (
            <div className="flex items-center space-x-1.5 font-mono text-xs">
              <span className="font-bold text-indigo-950 bg-indigo-50 border border-indigo-200 px-2 py-0.5 rounded-md">
                {num}
              </span>
              <button
                type="button"
                onClick={() => copyToClipboard(num, `cn-${row.original.container}`)}
                className="text-slate-400 hover:text-indigo-600 p-0.5 transition"
                title="Copy container number"
              >
                {isCopied ? <Check className="w-3 h-3 text-emerald-600" /> : <Copy className="w-3 h-3" />}
              </button>
              <a
                href={getLdbRailwayTrackingUrl(num)}
                target="_blank"
                rel="noopener noreferrer"
                onClick={() => {
                  if (navigator.clipboard) navigator.clipboard.writeText(num);
                }}
                className="inline-flex items-center space-x-0.5 px-1.5 py-0.5 rounded bg-emerald-50 hover:bg-emerald-100 text-emerald-800 border border-emerald-200 text-[10px] font-sans font-bold transition"
                title="Track on Indian Railway LDB (ldb.co.in) - Copies container no & opens LDB"
              >
                <span>Rail LDB</span>
                <ExternalLink className="w-2.5 h-2.5 text-emerald-600" />
              </a>
            </div>
          );
        },
      },
      {
        accessorKey: 'blNumber',
        header: 'BL No. (B/L)',
        cell: ({ row }) => {
          const bl = row.original.blNumber;
          if (!bl) return <span className="text-slate-400 text-xs italic">—</span>;
          const isCopied = copiedId === `bl-${row.original.container}`;
          return (
            <div className="flex items-center space-x-1.5 font-mono text-xs">
              <span className="font-bold text-slate-800 bg-slate-100 border border-slate-200 px-2 py-0.5 rounded-md">
                {bl}
              </span>
              <button
                type="button"
                onClick={() => copyToClipboard(bl, `bl-${row.original.container}`)}
                className="text-slate-400 hover:text-slate-700 p-0.5 transition"
                title="Copy BL number"
              >
                {isCopied ? <Check className="w-3 h-3 text-emerald-600" /> : <Copy className="w-3 h-3" />}
              </button>
            </div>
          );
        },
      },
      {
        accessorKey: 'shippingLine',
        header: 'Shipping Line',
        cell: ({ row }) => {
          const line = row.original.shippingLine || 'MSC';
          const containerNo = row.original.containerNumber;
          const trackingUrl = getCarrierTrackingUrl(line, containerNo);
          return (
            <a
              href={trackingUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center space-x-1.5 px-2.5 py-0.5 rounded-full text-xs font-bold bg-blue-50 hover:bg-blue-100 text-blue-700 hover:text-blue-900 border border-blue-200 transition group cursor-pointer shadow-2xs"
              title={`Click to open official ${line} tracking website`}
            >
              <span>{line}</span>
              <ExternalLink className="w-3 h-3 text-blue-500 group-hover:text-blue-700 group-hover:translate-x-0.5 transition-transform" />
            </a>
          );
        },
      },
      {
        accessorKey: 'warehouse',
        header: 'Warehouse (Origin)',
        cell: ({ row }) => (
          <span className="font-semibold text-xs text-slate-800 bg-slate-100 px-2 py-0.5 rounded border border-slate-200 whitespace-nowrap">
            {row.original.warehouse || 'China Warehouse'}
          </span>
        ),
      },
      {
        accessorKey: 'startDate',
        header: 'Loading Date (China)',
        cell: ({ row }) => {
          const date = row.original.startDate;
          if (!date) return <span className="text-slate-400 text-xs italic">—</span>;
          return (
            <span className="font-semibold text-emerald-800 bg-emerald-50 border border-emerald-200 px-2 py-0.5 rounded text-xs">
              {formatGlobalDate(date)}
            </span>
          );
        },
      },
      {
        accessorKey: 'rawEta',
        header: 'Actual Vessel ETA (Carrier)',
        cell: ({ row }) => {
          const rawEta = row.original.rawEta;
          const updatedAt = row.original.etaUpdatedAt || row.original.lastApiSync;
          if (!rawEta || rawEta === 'N/A' || rawEta === 'Pending') {
            return (
              <span className="text-slate-400 text-xs italic">
                Pending API
              </span>
            );
          }
          return (
            <div className="space-y-1">
              <span className="font-bold font-mono text-xs text-sky-900 bg-sky-50 border border-sky-200 px-2 py-0.5 rounded inline-block">
                {formatGlobalDate(rawEta)}
              </span>
              {!isStaffOnly && updatedAt && (
                <div className="text-[10px] font-semibold text-slate-500 flex items-center gap-1 whitespace-nowrap">
                  <Clock className="w-2.5 h-2.5 text-sky-600 shrink-0" />
                  <span>Updated: {formatGlobalDate(updatedAt)}</span>
                </div>
              )}
            </div>
          );
        },
      },
      {
        accessorKey: 'eta',
        header: 'Clearance ETA (+10d)',
        cell: ({ row }) => {
          const eta = row.original.eta;
          const updatedAt = row.original.etaUpdatedAt || row.original.lastApiSync;
          if (!eta || eta === 'N/A' || eta === 'Pending') {
            return (
              <span className="text-amber-700 bg-amber-50 px-2 py-0.5 rounded text-xs font-medium border border-amber-200">
                Pending Actual Mapping
              </span>
            );
          }
          return (
            <div className="space-y-1">
              <span className="font-bold font-mono text-xs text-slate-950 bg-slate-100 border border-slate-200 px-2 py-0.5 rounded inline-block">
                {formatGlobalDate(eta)}
              </span>
              {!isStaffOnly && updatedAt && (
                <div className="text-[10px] font-semibold text-emerald-700 flex items-center gap-1 whitespace-nowrap">
                  <Clock className="w-2.5 h-2.5 text-emerald-600 shrink-0" />
                  <span>Updated: {formatGlobalDate(updatedAt)}</span>
                </div>
              )}
            </div>
          );
        },
      },
      {
        accessorKey: 'etaUpdatedAt',
        header: 'ETA Last Updated Date',
        cell: ({ row }) => {
          const updatedTime = row.original.etaUpdatedAt || row.original.lastApiSync;
          if (!updatedTime) {
            return <span className="text-slate-400 text-xs italic">Not Updated</span>;
          }
          const isApi = Boolean(row.original.lastApiSync);
          return (
            <div className="space-y-0.5 whitespace-nowrap">
              <span className="inline-flex items-center space-x-1 font-mono font-bold text-xs text-emerald-900 bg-emerald-50 border border-emerald-200 px-2.5 py-0.5 rounded-md">
                <Calendar className="w-3 h-3 text-emerald-600 shrink-0" />
                <span>{formatGlobalDate(updatedTime)}</span>
              </span>
              <div className="text-[10px] text-slate-500 font-mono flex items-center gap-1 pl-0.5">
                <span>{new Date(updatedTime).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' })}</span>
                <span className={`px-1 py-0.2 rounded text-[9px] font-bold ${isApi ? 'bg-indigo-50 text-indigo-700 border border-indigo-200' : 'bg-amber-50 text-amber-800 border border-amber-200'}`}>
                  {isApi ? 'API' : 'Manual'}
                </span>
              </div>
            </div>
          );
        },
      },
      {
        accessorKey: 'deliveryDate',
        header: 'Delivery Date',
        cell: ({ row }) => {
          const dDate = row.original.deliveryDate;
          const isDelivered = isContainerDelivered(row.original);

          if (isDelivered && dDate) {
            return (
              <span className="inline-flex items-center space-x-1 font-mono font-bold text-xs text-emerald-900 bg-emerald-100/80 border border-emerald-300 px-2 py-0.5 rounded-md">
                <CheckCircle2 className="w-3 h-3 text-emerald-600" />
                <span>{formatGlobalDate(dDate)}</span>
              </span>
            );
          }
          return <span className="text-slate-400 text-xs font-medium">In Transit</span>;
        },
      },
      {
        accessorKey: 'daysToDeliver',
        header: ({ column }) => (
          <button
            onClick={() => column.toggleSorting(column.getIsSorted() === 'asc')}
            className="flex items-center space-x-1 font-bold text-slate-700 hover:text-blue-600"
          >
            <span>Days to Deliver</span>
            <ArrowUpDown className="w-3 h-3 text-slate-400" />
          </button>
        ),
        cell: ({ row }) => {
          const isDelivered = isContainerDelivered(row.original);

          if (isDelivered) {
            return (
              <div className="flex flex-col items-start gap-0.5 whitespace-nowrap">
                <span className="inline-flex items-center px-2 py-0.5 rounded-full text-xs font-black bg-emerald-100 text-emerald-800 border border-emerald-300">
                  ✓ Delivered
                </span>
                {row.original.deliveryDate && (
                  <span className="text-[10px] text-emerald-700 font-mono font-bold pl-0.5">
                    {formatGlobalDate(row.original.deliveryDate)}
                  </span>
                )}
              </div>
            );
          }

          // Calculate days remaining directly as (ETA - TODAY)
          const targetDateStr = (row.original.eta && row.original.eta !== 'N/A' && row.original.eta !== 'Pending') ? row.original.eta : (row.original.destinationDate || row.original.rawEta);
          let days = row.original.daysRemaining;
          if (targetDateStr && targetDateStr !== 'N/A' && targetDateStr !== 'Pending' && targetDateStr !== '—') {
            const parsedTarget = parseReceiptDate(targetDateStr) || new Date(targetDateStr);
            if (parsedTarget && !isNaN(parsedTarget.getTime())) {
              const today = new Date();
              today.setHours(0, 0, 0, 0);
              parsedTarget.setHours(0, 0, 0, 0);
              days = Math.ceil((parsedTarget.getTime() - today.getTime()) / (1000 * 60 * 60 * 24));
            }
          }

          if (days !== null && days !== undefined) {
            if (days < 0) {
              return (
                <div className="flex flex-col items-start gap-0.5 whitespace-nowrap">
                  <span className="inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-bold bg-amber-100 text-amber-900 border border-amber-300">
                    ⚡ Arriving Soon
                  </span>
                  {targetDateStr && (
                    <span className="text-[10px] text-slate-500 font-mono">
                      ETA: {formatGlobalDate(targetDateStr)}
                    </span>
                  )}
                </div>
              );
            }
            if (days === 0) {
              return (
                <div className="flex flex-col items-start gap-0.5 whitespace-nowrap">
                  <span className="inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-black bg-amber-100 text-amber-900 border border-amber-300">
                    ⚡ Today (0 Days)
                  </span>
                  {targetDateStr && (
                    <span className="text-[10px] text-slate-500 font-mono">
                      ETA: {formatGlobalDate(targetDateStr)}
                    </span>
                  )}
                </div>
              );
            }
            if (days === 1) {
              return (
                <div className="flex flex-col items-start gap-0.5 whitespace-nowrap">
                  <span className="inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-black bg-amber-100 text-amber-900 border border-amber-300">
                    ⚡ 1 Day (Tomorrow)
                  </span>
                  {targetDateStr && (
                    <span className="text-[10px] text-slate-500 font-mono">
                      ETA: {formatGlobalDate(targetDateStr)}
                    </span>
                  )}
                </div>
              );
            }
            return (
              <div className="flex flex-col items-start gap-0.5 whitespace-nowrap">
                <span className="inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-bold bg-blue-100 text-blue-900 border border-blue-300">
                  🚢 {days} Days
                </span>
                {targetDateStr && (
                  <span className="text-[10px] text-slate-500 font-mono">
                    ETA: {formatGlobalDate(targetDateStr)}
                  </span>
                )}
              </div>
            );
          }

          return (
            <span className="inline-flex items-center px-2 py-0.5 rounded-full text-xs font-medium bg-slate-100 text-slate-600 border border-slate-200">
              ⏳ In Transit
            </span>
          );
        },
      },
      {
        accessorKey: 'status',
        header: 'Status',
        cell: ({ row }) => {
          const status = row.original.status || 'Pending';
          const lower = status.toLowerCase();
          const isDelivered = isContainerDelivered(row.original);

          if (isDelivered) {
            return (
              <span className="inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-bold bg-emerald-100 text-emerald-800 border border-emerald-300">
                Delivered
              </span>
            );
          }

          if (lower.includes('clearance') || lower.includes('custom')) {
            return (
              <span className="inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-bold bg-purple-100 text-purple-900 border border-purple-300">
                Processing for Clearance
              </span>
            );
          }

          if (lower.includes('arrived') || lower.includes('destination') || lower.includes('reached')) {
            return (
              <span className="inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-bold bg-teal-100 text-teal-900 border border-teal-300">
                Arrived
              </span>
            );
          }

          if (lower.includes('pending') || lower.includes('planning')) {
            return (
              <span className="inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-bold bg-slate-100 text-slate-700 border border-slate-300">
                Pending
              </span>
            );
          }

          return (
            <span className="inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-bold bg-blue-100 text-blue-800 border border-blue-200">
              {status}
            </span>
          );
        },
      },
      {
        accessorKey: 'shippedFrom',
        header: 'Shipped From',
        cell: ({ row }) => (
          <span className="font-semibold text-xs text-slate-700 truncate max-w-[150px]" title={row.original.shippedFrom || 'China'}>
            {row.original.shippedFrom || 'China Port / WH'}
          </span>
        ),
      },
      {
        accessorKey: 'shippedTo',
        header: 'Destination Port',
        cell: ({ row }) => (
          <span className="font-bold text-xs text-blue-900 bg-blue-50 border border-blue-200 px-2.5 py-0.5 rounded-md truncate max-w-[170px] inline-block" title={row.original.shippedTo || 'India Port'}>
            {row.original.shippedTo || 'India Port'}
          </span>
        ),
      },
      {
        accessorKey: 'currentLocation',
        header: 'Current Location',
        cell: ({ row }) => (
          <span className="text-xs text-slate-700 truncate max-w-[150px] inline-block font-medium" title={row.original.currentLocation || 'In Transit'}>
            {row.original.currentLocation || 'In Transit'}
          </span>
        ),
      },
      {
        id: 'vesselVoyage',
        header: 'Vessel / Voyage',
        cell: ({ row }) => {
          const vessel = row.original.vesselName;
          const voyage = row.original.voyageNumber;
          if (!vessel && !voyage) return <span className="text-slate-400 text-xs italic">—</span>;
          return (
            <div className="text-xs space-y-0.5 whitespace-nowrap">
              <div className="font-bold text-slate-800">{vessel || 'Vessel TBA'}</div>
              {voyage && <div className="text-[10px] font-mono text-slate-500">Voy: {voyage}</div>}
            </div>
          );
        },
      },
      {
        id: 'cargoMetrics',
        accessorKey: 'shipmentCount',
        header: 'Cargo (CTN / KGS / CBM)',
        cell: ({ row }) => {
          const c = row.original;
          const cartons = c.totalCartons ?? 0;
          const weight = c.totalWeight ?? 0;
          const volume = c.totalVolume ?? 0;
          const count = c.shipmentCount ?? 0;
          return (
            <div className="space-y-0.5 text-xs whitespace-nowrap">
              <div className="font-bold text-slate-900 flex items-center gap-1">
                <span className="text-blue-700 font-extrabold">{cartons.toLocaleString()}</span>
                <span className="text-[10px] uppercase font-bold text-slate-500">CTN</span>
                <span className="text-slate-300">|</span>
                <span className="text-slate-600 font-medium text-[11px]">{count} pkgs</span>
              </div>
              <div className="text-[10px] text-slate-500 font-mono flex items-center gap-1.5">
                <span>{weight.toLocaleString(undefined, { maximumFractionDigits: 2 })} KGS</span>
                <span>•</span>
                <span>{volume.toLocaleString(undefined, { maximumFractionDigits: 3 })} CBM</span>
              </div>
            </div>
          );
        },
      },
      {
        accessorKey: 'lastApiSync',
        header: 'ETA Last Updated',
        cell: ({ row }) => {
          const updatedTime = row.original.etaUpdatedAt || row.original.lastApiSync;
          if (!updatedTime) return <span className="text-slate-400 text-xs italic">Not Updated</span>;
          const isApi = Boolean(row.original.lastApiSync);
          return (
            <div className="space-y-0.5 whitespace-nowrap">
              <div className="text-xs font-bold text-slate-800 font-mono">
                {formatGlobalDate(updatedTime)}
              </div>
              <div className="text-[10px] text-slate-500 font-mono flex items-center gap-1">
                <span>{new Date(updatedTime).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' })}</span>
                <span className={`px-1 py-0.2 rounded text-[9px] font-bold ${isApi ? 'bg-indigo-50 text-indigo-700 border border-indigo-200' : 'bg-amber-50 text-amber-800 border border-amber-200'}`}>
                  {isApi ? 'API' : 'Manual'}
                </span>
              </div>
            </div>
          );
        },
      },
      {
        id: 'actions',
        header: 'Quick Actions',
        cell: ({ row }) => {
          const c = row.original;
          const isDelivered = isContainerDelivered(c);
          const hasActualContainer = Boolean(c.containerNumber && c.containerNumber.trim().length > 0 && c.containerNumber.trim().toLowerCase() !== c.container.trim().toLowerCase());

          return (
            <div className="inline-flex items-center space-x-1.5 whitespace-nowrap">
              {/* Deliver / Undeliver Actions: User can mark any container delivered or undelivered */}
              <button
                type="button"
                onClick={() => dispatch(openDeliveryModal(c))}
                className={`px-2.5 py-1 rounded-lg text-xs font-bold transition flex items-center space-x-1 shadow-xs ${
                  isDelivered
                    ? 'bg-emerald-50 hover:bg-emerald-100 text-emerald-800 border border-emerald-300'
                    : 'bg-emerald-600 hover:bg-emerald-700 text-white'
                }`}
                title={isDelivered ? 'Edit Delivery Date' : 'Mark Container Delivered'}
              >
                <Truck className="w-3.5 h-3.5" />
                <span>{isDelivered ? 'Edit Date' : 'Deliver'}</span>
              </button>

              {isDelivered && (
                <button
                  type="button"
                  onClick={() => handleUnmarkDeliverRow(c)}
                  className="px-2 py-1 bg-amber-50 hover:bg-amber-100 text-amber-800 border border-amber-300 rounded-lg text-xs font-semibold transition flex items-center space-x-1"
                  title="Revert container back to Undelivered (In Transit)"
                >
                  <RotateCcw className="w-3.5 h-3.5 text-amber-600" />
                  <span>Undeliver</span>
                </button>
              )}

              {/* Edit Dates (Super Admin Only) */}
              {isSuperAdmin && onEditDates && (
                <button
                  type="button"
                  onClick={() => onEditDates(c.container)}
                  className="px-2.5 py-1 bg-amber-50 hover:bg-amber-100 text-amber-900 border border-amber-300 rounded-lg text-xs font-bold transition flex items-center space-x-1 shadow-2xs"
                  title="Manual Date Entry & Container Correction"
                >
                  <Calendar className="w-3.5 h-3.5 text-amber-600" />
                  <span>Edit Dates</span>
                </button>
              )}

              {/* Download Rates for this specific Container (Receipt-Wise) */}
              <button
                type="button"
                onClick={() => {
                  setSelectedContainerForModal(c.container);
                  setIsRateModalOpen(true);
                }}
                className="px-2 py-1 bg-indigo-50 hover:bg-indigo-100 text-indigo-900 border border-indigo-300 rounded-lg text-xs font-bold transition flex items-center space-x-1 shadow-2xs"
                title={`Select & download receipt-wise rates for container ${c.container}`}
              >
                <FileSpreadsheet className="w-3.5 h-3.5 text-indigo-600" />
                <span>Rates</span>
              </button>

              {/* Click to view full logistics details for this container (Available for everyone) */}
              <button
                type="button"
                onClick={() => {
                  const etaLastUpdated = c.etaUpdatedAt || c.lastApiSync;
                  alert(
                    `Logistics Details for Container: ${c.container}\n\n` +
                    `• Actual Carrier Container No: ${c.containerNumber || 'Unmapped'}\n` +
                    `• Shipping Line: ${c.shippingLine || 'MSC'}\n` +
                    `• Warehouse: ${c.warehouse || 'China Warehouse'}\n` +
                    `• Source (Origin Port): ${c.shippedFrom || 'China Port'}\n` +
                    `• Destination Port: ${c.shippedTo || 'India Port'}\n` +
                    `• Current Status: ${c.status || 'In Transit'}\n` +
                    `• Current Location: ${c.currentLocation || 'In Transit'}\n` +
                    `• Vessel: ${c.vesselName || 'TBA'} | Voyage: ${c.voyageNumber || 'TBA'}\n` +
                    `• Cartons (CTN): ${c.totalCartons ?? 0} CTN\n` +
                    `• Weight: ${c.totalWeight ?? 0} KGS | Volume: ${c.totalVolume ?? 0} CBM\n` +
                    `• Packages Count: ${c.shipmentCount ?? 0} item(s)\n` +
                    `• Loading Date: ${c.startDate ? formatGlobalDate(c.startDate) : 'Pending'}\n` +
                    `• Actual Vessel ETA (Carrier): ${c.rawEta ? formatGlobalDate(c.rawEta) : 'Pending API'}\n` +
                    `• Clearance ETA (+10d): ${c.eta ? formatGlobalDate(c.eta) : 'Pending'}\n` +
                    `• ETA Last Updated Date: ${etaLastUpdated ? formatGlobalDate(etaLastUpdated) : 'Not Updated'}\n` +
                    `• Final Delivery Date: ${c.deliveryDate ? formatGlobalDate(c.deliveryDate) : 'In Transit'}` +
                    (c.remarks && c.remarks.length > 0
                      ? `\n\n• Container Status Remarks (${c.remarks.length} logs):\n` +
                        c.remarks.slice(-3).map((r: any) => `   - [${formatGlobalDate(r.date) || r.date}]: ${r.remarks}`).join('\n')
                      : '')
                  );
                }}
                className="px-2 py-1 bg-slate-100 hover:bg-slate-200 text-slate-700 border border-slate-300 rounded-lg text-xs font-semibold transition flex items-center space-x-1"
                title="Click to view full logistics details"
              >
                <Eye className="w-3.5 h-3.5 text-slate-600" />
                <span>Logistics</span>
              </button>

              {/* Super Admin Mutations: Track on Carrier / De-map / Delete */}
              {isSuperAdmin && (
                <>
                  {hasActualContainer && (
                    <>
                      <a
                        href={getCarrierTrackingUrl(c.shippingLine, c.containerNumber)}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="px-2 py-1 bg-blue-50 hover:bg-blue-100 text-blue-800 border border-blue-300 rounded-lg text-xs font-semibold transition flex items-center space-x-1"
                        title={`Open official ${c.shippingLine || 'carrier'} tracking website`}
                      >
                        <ExternalLink className="w-3.5 h-3.5 text-blue-600" />
                        <span>Track</span>
                      </a>
                      <a
                        href={getLdbRailwayTrackingUrl(c.containerNumber)}
                        target="_blank"
                        rel="noopener noreferrer"
                        onClick={() => {
                          if (c.containerNumber && navigator.clipboard) {
                            navigator.clipboard.writeText(c.containerNumber);
                          }
                        }}
                        className="px-2 py-1 bg-emerald-50 hover:bg-emerald-100 text-emerald-800 border border-emerald-300 rounded-lg text-xs font-semibold transition flex items-center space-x-1"
                        title="Track on Indian Railway LDB (ldb.co.in) - Copies container no & opens LDB"
                      >
                        <ExternalLink className="w-3.5 h-3.5 text-emerald-600" />
                        <span>Rail LDB</span>
                      </a>
                    </>
                  )}

                  {/* De-map Actual Container Button */}
                  {hasActualContainer && !isDelivered && (
                    <button
                      type="button"
                      onClick={() => handleDemapActual(c.container)}
                      className="px-2 py-1 bg-orange-50 hover:bg-orange-100 text-orange-800 border border-orange-300 rounded-lg text-xs font-semibold transition flex items-center space-x-1"
                      title="De-map actual carrier container from this internal container"
                    >
                      <Unlink className="w-3.5 h-3.5 text-orange-600" />
                      <span>De-map</span>
                    </button>
                  )}

                  {/* Delete Container Plan */}
                  <button
                    type="button"
                    onClick={() => handleDeleteContainer(c)}
                    className={`p-1 rounded-lg border text-xs transition ${
                      c.shipmentCount && c.shipmentCount > 0
                        ? 'bg-amber-50 text-amber-700 border-amber-300 hover:bg-amber-100'
                        : 'bg-rose-50 text-rose-600 border-rose-200 hover:bg-rose-100'
                    }`}
                    title={
                      c.shipmentCount && c.shipmentCount > 0
                        ? `Delete wrong loading plan (${c.shipmentCount} items will be safely returned to China warehouse stock)`
                        : 'Delete Container Plan'
                    }
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </>
              )}
            </div>
          );
        },
      },
    ];
  }, [copiedId, dispatch, onEditDates, isStaffOnly, isSuperAdmin, containerDisplayMode]);

  // Master Logistics Columns Reveal State
  const isLogisticsRevealed = Boolean(
    columnVisibility.containerNumber ||
    columnVisibility.shippingLine ||
    columnVisibility.shippedFrom ||
    columnVisibility.shippedTo ||
    columnVisibility.status
  );

  const handleToggleAllLogistics = () => {
    const nextVal = !isLogisticsRevealed;
    setColumnVisibility((prev) => ({
      ...prev,
      containerNumber: nextVal,
      shippingLine: nextVal,
      shippedFrom: nextVal,
      shippedTo: nextVal,
      status: nextVal,
    }));
  };

  // TanStack React Table Instance
  const table = useReactTable({
    data: filteredData,
    columns,
    state: {
      sorting,
      columnVisibility,
    },
    onSortingChange: setSorting,
    onColumnVisibilityChange: setColumnVisibility,
    getCoreRowModel: getCoreRowModel(),
    getSortedRowModel: getSortedRowModel(),
    getFilteredRowModel: getFilteredRowModel(),
    getPaginationRowModel: getPaginationRowModel(),
    initialState: {
      pagination: {
        pageSize: 15,
      },
    },
  });

  // Export Table Data to Excel (.xlsx) - Supports active bucket or all buckets
  const exportToExcel = (exportAllBuckets: boolean = false) => {
    const today = new Date().toISOString().slice(0, 10);
    const wb = XLSX.utils.book_new();

    const formatRow = (c: ContainerMasterItem) => {
      const isDelivered = isContainerDelivered(c);
      let bucketLabel = 'Pending';
      if (isDelivered) bucketLabel = 'Delivered';
      else if (c.daysRemaining !== null && c.daysRemaining !== undefined) {
        if (c.daysRemaining < 0) bucketLabel = 'Arriving Soon';
        else if (c.daysRemaining <= 2) bucketLabel = `Within 2 Days (${c.daysRemaining}d)`;
        else if (c.daysRemaining <= 7) bucketLabel = `2 to 7 Days (${c.daysRemaining}d)`;
        else if (c.daysRemaining <= 15) bucketLabel = `7 to 15 Days (${c.daysRemaining}d)`;
        else bucketLabel = `> 15 Days (${c.daysRemaining}d)`;
      }

      const etaLastUpdated = c.etaUpdatedAt || c.lastApiSync;

      return {
        'Container Alias': c.container,
        'Actual Container No': c.containerNumber || 'Unmapped',
        'BL No': c.blNumber || '—',
        'Shipping Line': c.shippingLine || 'MSC',
        'Destination Port': c.shippedTo || 'India Port',
        'Origin Port': c.shippedFrom || 'China Port',
        'Loading Date (China)': c.startDate || c.loadingDate ? formatGlobalDate(c.startDate || c.loadingDate) : '—',
        'Actual Port Arrival Date (Actual ETA)': c.rawEta ? formatGlobalDate(c.rawEta) : 'Pending',
        'Grace / Clearance Delivery Date': (c.eta && c.eta !== 'N/A' && c.eta !== 'Pending') ? formatGlobalDate(c.eta) : (c.destinationDate ? formatGlobalDate(c.destinationDate) : 'Pending'),
        'ETA Last Updated Date': etaLastUpdated ? formatGlobalDate(etaLastUpdated) : '—',
        'Days Remaining (Countdown)': c.daysRemaining !== null && c.daysRemaining !== undefined ? (c.daysRemaining < 0 ? 'Arriving Soon' : `${c.daysRemaining} days`) : '—',
        'ETA Bucket Category': bucketLabel,
        'Delivery Date': c.deliveryDate ? formatGlobalDate(c.deliveryDate) : (isDelivered ? 'Delivered' : 'In Transit'),
        'Cargo Status': c.status || 'In Transit',
        'Cartons (CTN)': c.totalCartons || 0,
        'Weight (KGS)': c.totalWeight || 0,
        'Volume (CBM)': c.totalVolume || 0,
        'Packages Count': c.shipmentCount || 0,
      };
    };

    if (exportAllBuckets) {
      // Create separate sheet for each bucket
      const bucketDefinitions = [
        { name: '1-2 Days (Today)', filter: (c: ContainerMasterItem) => !isContainerDelivered(c) && c.daysRemaining !== null && c.daysRemaining !== undefined && c.daysRemaining >= 0 && c.daysRemaining <= 2 },
        { name: '2 to 7 Days', filter: (c: ContainerMasterItem) => !isContainerDelivered(c) && c.daysRemaining !== null && c.daysRemaining !== undefined && c.daysRemaining > 2 && c.daysRemaining <= 7 },
        { name: '7 to 15 Days', filter: (c: ContainerMasterItem) => !isContainerDelivered(c) && c.daysRemaining !== null && c.daysRemaining !== undefined && c.daysRemaining > 7 && c.daysRemaining <= 15 },
        { name: 'More Than 15 Days', filter: (c: ContainerMasterItem) => !isContainerDelivered(c) && c.daysRemaining !== null && c.daysRemaining !== undefined && c.daysRemaining > 15 },
        { name: 'Arriving Soon', filter: (c: ContainerMasterItem) => !isContainerDelivered(c) && c.daysRemaining !== null && c.daysRemaining !== undefined && c.daysRemaining < 0 },
        { name: 'Delivered', filter: (c: ContainerMasterItem) => isContainerDelivered(c) },
        { name: 'All Containers', filter: () => true },
      ];

      bucketDefinitions.forEach((b) => {
        const rows = items.filter(b.filter).map(formatRow);
        const ws = XLSX.utils.json_to_sheet(rows.length > 0 ? rows : [{ 'No Containers': 'No containers in this category' }]);
        XLSX.utils.book_append_sheet(wb, ws, b.name);
      });

      XLSX.writeFile(wb, `All_ETA_Buckets_Fleet_${today}.xlsx`);
    } else {
      const rows = filteredData.map(formatRow);
      const ws = XLSX.utils.json_to_sheet(rows.length > 0 ? rows : [{ 'No Containers': 'No containers found matching active filter' }]);
      const sheetName = String(statusFilter).replace(/[^a-zA-Z0-9]/g, '_').slice(0, 31) || 'Filtered_Fleet';
      XLSX.utils.book_append_sheet(wb, ws, sheetName);
      XLSX.writeFile(wb, `ETA_${sheetName}_${today}.xlsx`);
    }
  };

  return (
    <div className="space-y-6">
      <MarkDeliveredModal />
      <ContainerRateDownloadModal
        isOpen={isRateModalOpen}
        onClose={() => setIsRateModalOpen(false)}
        initialContainer={selectedContainerForModal}
      />
      <BulkContainerUpdateModal
        isOpen={isBulkExcelModalOpen}
        onClose={() => setIsBulkExcelModalOpen(false)}
        onSuccess={() => {
          dispatch(fetchCargoFleet());
        }}
      />

      {/* Action Notification Banner */}
      {actionMessage && (
        <div
          className={`p-4 rounded-2xl text-xs font-bold flex items-center justify-between animate-fadeIn ${
            actionMessage.type === 'success'
              ? 'bg-emerald-50 text-emerald-900 border border-emerald-300'
              : 'bg-rose-50 text-rose-900 border border-rose-300'
          }`}
        >
          <div className="flex items-center space-x-2">
            {actionMessage.type === 'success' ? (
              <CheckCircle2 className="w-4 h-4 text-emerald-600" />
            ) : (
              <AlertTriangle className="w-4 h-4 text-rose-600" />
            )}
            <span>{actionMessage.text}</span>
          </div>
        </div>
      )}

      {/* Analytics Chart Toggle & Chart Display */}
      <div>
        <div className="flex items-center justify-between mb-3">
          <div className="flex items-center space-x-2">
            <BarChart3 className="w-4 h-4 text-indigo-600" />
            <h3 className="text-xs font-black uppercase text-slate-800 tracking-wider">
              Fleet Delivery Analytics &amp; JS Charts
            </h3>
          </div>
          <button
            type="button"
            onClick={() => setShowCharts((v) => !v)}
            className="text-xs font-bold text-indigo-600 hover:text-indigo-800 transition"
          >
            {showCharts ? 'Hide Charts ▲' : 'Show Charts ▼'}
          </button>
        </div>

        {showCharts && <CargoMasterChart containers={items} />}
      </div>

      {/* Master Table Container */}
      <div className="bg-white rounded-3xl shadow-sm border border-slate-200 overflow-hidden space-y-4">
        {/* Table Toolbar */}
        <div className="p-6 border-b border-slate-200 bg-slate-50/50 space-y-4">
          <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4">
            <div>
              <div className="flex items-center space-x-2">
                <Truck className="w-5 h-5 text-blue-600" />
                <h3 className="text-base font-black text-slate-900">Cargo Master Fleet Table</h3>
                <span className="px-2 py-0.5 bg-blue-100 text-blue-800 rounded-full font-bold text-[11px]">
                  {filteredData.length} records
                </span>
              </div>
              <p className="text-xs text-slate-500 mt-0.5">
                Manage carrier actual container numbers, shipping lines, China departure, and delivery turnaround dates.
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2 self-start sm:self-center">
              {/* Master Logistics Toggle (Carrier No, Line, Source, Dest, Status) */}
              <button
                type="button"
                onClick={handleToggleAllLogistics}
                className={`px-3 py-1.5 sm:px-3.5 sm:py-2 rounded-xl text-xs font-bold transition flex items-center space-x-1.5 shadow-sm border ${
                  isLogisticsRevealed
                    ? 'bg-amber-100 text-amber-950 border-amber-300 hover:bg-amber-200'
                    : 'bg-slate-900 hover:bg-slate-800 text-white border-slate-950'
                }`}
                title="Carrier container number, shipping line, source, destination, and current status are hidden by default. Click to toggle."
              >
                {isLogisticsRevealed ? (
                  <>
                    <EyeOff className="w-3.5 h-3.5 sm:w-4 sm:h-4 text-amber-700" />
                    <span className="hidden sm:inline">Hide Logistics (5 Columns)</span>
                    <span className="sm:hidden">Hide Logistics</span>
                  </>
                ) : (
                  <>
                    <Eye className="w-3.5 h-3.5 sm:w-4 sm:h-4 text-amber-400" />
                    <span className="hidden sm:inline">Click to Reveal Logistics (Carrier, Line, Source, Dest, Status)</span>
                    <span className="sm:hidden">Reveal Logistics</span>
                  </>
                )}
              </button>

              {/* Dual Download Buttons + Container Rates */}
              <div className="flex flex-wrap items-center gap-1.5">
                {!isStaffOnly && (
                  <button
                    type="button"
                    onClick={() => setIsBulkExcelModalOpen(true)}
                    className="px-2.5 sm:px-3 py-1.5 sm:py-2 bg-gradient-to-r from-amber-500 to-amber-600 hover:from-amber-600 hover:to-amber-700 text-white rounded-xl font-black text-xs transition flex items-center space-x-1.5 shadow-xs"
                    title="Bulk update container ETA date, port date, port name & remarks via Excel, and auto-generate date change .txt audit file"
                  >
                    <FileSpreadsheet className="w-3.5 h-3.5 text-white" />
                    <span className="hidden sm:inline">Bulk Excel Update (ETA/Port/Remarks)</span>
                    <span className="sm:hidden">Excel Update</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => exportToExcel(false)}
                  className="px-2.5 sm:px-3 py-1.5 sm:py-2 bg-emerald-50 hover:bg-emerald-100 text-emerald-800 border border-emerald-300 rounded-xl font-bold text-xs transition flex items-center space-x-1 shadow-xs"
                  title="Download active container list matching current filter"
                >
                  <Download className="w-3.5 h-3.5 text-emerald-600" />
                  <span className="hidden sm:inline">Download Active List</span>
                  <span className="sm:hidden">Active (.xlsx)</span>
                </button>
                <button
                  type="button"
                  onClick={() => exportToExcel(true)}
                  className="px-2.5 sm:px-3 py-1.5 sm:py-2 bg-blue-50 hover:bg-blue-100 text-blue-800 border border-blue-300 rounded-xl font-bold text-xs transition flex items-center space-x-1 shadow-xs"
                  title="Download all ETA bucket lists in separate Excel sheets (Within 2 Days, 2-7d, 7-15d, >15d, Late, Delivered)"
                >
                  <FileSpreadsheet className="w-3.5 h-3.5 text-blue-600" />
                  <span className="hidden sm:inline">Download All Buckets (.xlsx)</span>
                  <span className="sm:hidden">All Buckets</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setSelectedContainerForModal('ALL');
                    setIsRateModalOpen(true);
                  }}
                  className="px-2.5 sm:px-3 py-1.5 sm:py-2 bg-indigo-50 hover:bg-indigo-100 text-indigo-800 border border-indigo-300 rounded-xl font-bold text-xs transition flex items-center space-x-1 shadow-xs"
                  title="Select a container and download its receipt-wise freight rate list in Excel (.xlsx)"
                >
                  <FileSpreadsheet className="w-3.5 h-3.5 text-indigo-600" />
                  <span className="hidden sm:inline">Select Container &amp; Download Rates</span>
                  <span className="sm:hidden">Rates (.xlsx)</span>
                </button>
                <button
                  type="button"
                  onClick={async () => {
                    setIsDownloadingRates(true);
                    try {
                      await downloadContainerWiseRateExcel();
                    } catch (e: any) {
                      alert(e?.message || 'Failed to download container rates');
                    } finally {
                      setIsDownloadingRates(false);
                    }
                  }}
                  disabled={isDownloadingRates}
                  className="px-2.5 sm:px-3 py-1.5 sm:py-2 bg-purple-50 hover:bg-purple-100 text-purple-800 border border-purple-300 rounded-xl font-bold text-xs transition flex items-center space-x-1 shadow-xs disabled:opacity-50"
                  title="Download container-wise rate manifest with Overall / Receipt Freight Rates in Excel (.xlsx)"
                >
                  <FileSpreadsheet className="w-3.5 h-3.5 text-purple-600" />
                  <span className="hidden sm:inline">
                    {isDownloadingRates ? 'Generating...' : 'Container Rates (.xlsx)'}
                  </span>
                  <span className="sm:hidden">Rates (.xlsx)</span>
                </button>
              </div>

              <button
                type="button"
                onClick={() => dispatch(fetchCargoFleet())}
                disabled={loading}
                className="p-1.5 sm:p-2 bg-white hover:bg-slate-100 text-slate-700 border border-slate-200 rounded-xl transition"
                title="Refresh fleet"
              >
                <RefreshCw className={`w-3.5 h-3.5 sm:w-4 sm:h-4 ${loading ? 'animate-spin text-blue-600' : ''}`} />
              </button>
            </div>
          </div>

          {/* Filter Bar: 5 ETA Tracking Buckets + Carrier Dropdown + Search */}
          <div className="flex flex-col gap-3 pt-2">
            {/* ETA Tracking Buckets Console */}
            <div className="flex items-center gap-1.5 p-1.5 bg-slate-100 rounded-2xl text-xs font-bold text-slate-600 overflow-x-auto no-scrollbar border border-slate-200 shadow-2xs">
              {[
                { id: 'all', label: 'All Containers', count: bucketCounts.all, badgeClass: 'bg-slate-200 text-slate-800' },
                { id: 'within-2-days', label: '⚡ 1 to 2 Days (Today)', count: bucketCounts.within2Days, badgeClass: 'bg-amber-200 text-amber-900' },
                { id: '2-to-7-days', label: '🚢 2 to 7 Days', count: bucketCounts.twoToSeven, badgeClass: 'bg-blue-200 text-blue-900' },
                { id: '7-to-15-days', label: '🌊 7 to 15 Days', count: bucketCounts.sevenToFifteen, badgeClass: 'bg-indigo-200 text-indigo-900' },
                { id: 'more-than-15-days', label: '🌐 > 15 Days', count: bucketCounts.moreThanFifteen, badgeClass: 'bg-purple-200 text-purple-900' },
                {
                  id: 'late',
                  label: '⚡ Arriving Soon',
                  count: bucketCounts.late,
                  badgeClass: 'bg-amber-200 text-amber-900',
                },
                { id: 'delivered', label: '✓ Delivered', count: bucketCounts.delivered, badgeClass: 'bg-emerald-200 text-emerald-900' },
              ].map((tab) => (
                <button
                  key={tab.id}
                  onClick={() => dispatch(setStatusFilter(tab.id as any))}
                  className={`px-3 py-1.5 rounded-xl whitespace-nowrap transition flex items-center space-x-1.5 ${
                    statusFilter === tab.id
                      ? 'bg-white text-slate-900 shadow-sm font-black ring-2 ring-blue-500'
                      : 'hover:text-slate-900 hover:bg-slate-200/70'
                  }`}
                >
                  <span>{tab.label}</span>
                  <span className={`px-1.5 py-0.2 rounded-full text-[10px] font-black ${tab.badgeClass}`}>
                    {tab.count}
                  </span>
                </button>
              ))}
            </div>

            <div className="flex items-center space-x-2">
              {/* Shipping Line Dropdown Filter */}
              <select
                value={carrierFilter}
                onChange={(e) => dispatch(setCarrierFilter(e.target.value))}
                className="px-3 py-2 rounded-xl border border-slate-200 bg-white text-xs font-semibold text-slate-800 focus:outline-none focus:ring-2 focus:ring-blue-500 shadow-xs"
              >
                <option value="ALL">All Shipping Lines</option>
                {carrierOptions.map((line) => (
                  <option key={line} value={line}>
                    {line}
                  </option>
                ))}
              </select>

              {/* Instant Search Bar */}
              <div className="relative flex-1 sm:w-64">
                <Search className="w-4 h-4 absolute left-3 top-2.5 text-slate-400" />
                <input
                  type="text"
                  value={searchTerm}
                  onChange={(e) => dispatch(setSearchTerm(e.target.value))}
                  placeholder="Search container / carrier / line..."
                  className="w-full pl-9 pr-4 py-2 bg-white border border-slate-200 rounded-xl text-xs font-medium text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-500 shadow-xs"
                />
              </div>
            </div>
          </div>

          {/* Complete Column Visibility Control: User can hide ANY column */}
          <div className="pt-3 border-t border-slate-200 text-xs space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center space-x-2">
                <span className="inline-flex items-center space-x-1.5 px-2.5 py-1 rounded-lg bg-slate-100 text-slate-800 font-bold text-xs border border-slate-200">
                  <SlidersHorizontal className="w-3.5 h-3.5 text-blue-600" />
                  <span>Columns ({visibleColumnsCount}/{ALL_CARGO_COLUMNS.length} visible)</span>
                </span>

                <button
                  type="button"
                  onClick={handleShowAllColumns}
                  className="px-2.5 py-1 bg-white hover:bg-slate-50 text-blue-600 border border-blue-200 rounded-lg text-xs font-bold transition shadow-2xs"
                >
                  Show All
                </button>

                <button
                  type="button"
                  onClick={handleResetDefaultColumns}
                  className="px-2.5 py-1 bg-white hover:bg-slate-50 text-slate-600 border border-slate-200 rounded-lg text-xs font-bold transition shadow-2xs"
                >
                  Reset Defaults
                </button>
              </div>

              <ContainerCodeConverterBar
                mode={containerDisplayMode}
                onModeChange={setContainerDisplayMode}
                compact
              />
            </div>

            {/* Checkbox pills for EVERY column */}
            <div className="flex flex-wrap items-center gap-1.5 pt-1">
              {ALL_CARGO_COLUMNS.map((col) => {
                const isVisible = Boolean(columnVisibility[col.key]);
                return (
                  <label
                    key={col.key}
                    className={`inline-flex items-center space-x-1.5 cursor-pointer px-2.5 py-1 rounded-lg border text-[11px] font-semibold transition select-none ${
                      isVisible
                        ? 'bg-blue-50 text-blue-900 border-blue-200 hover:bg-blue-100'
                        : 'bg-slate-50 text-slate-400 border-slate-200 opacity-60 hover:opacity-100 line-through'
                    }`}
                  >
                    <input
                      type="checkbox"
                      checked={isVisible}
                      onChange={(e) =>
                        setColumnVisibility((prev) => ({
                          ...prev,
                          [col.key]: e.target.checked,
                          ...(col.key === 'etaUpdatedAt' ? { lastApiSync: e.target.checked } : {}),
                        }))
                      }
                      className="w-3.5 h-3.5 rounded text-blue-600 accent-blue-600"
                    />
                    <span>{col.label}</span>
                  </label>
                );
              })}
            </div>
          </div>
        </div>

        {/* TanStack Table Element */}
        <div className="overflow-x-auto scrollbar-thin" style={{ WebkitOverflowScrolling: 'touch' }}>
          {loading && items.length === 0 ? (
            <div className="p-12 text-center text-slate-400 space-y-2">
              <div className="w-6 h-6 border-2 border-blue-600 border-t-transparent rounded-full animate-spin mx-auto"></div>
              <p className="text-xs font-semibold">Loading Cargo Master Table...</p>
            </div>
          ) : filteredData.length === 0 ? (
            <div className="p-12 text-center text-slate-400 space-y-2">
              <Truck className="w-8 h-8 mx-auto text-slate-300" />
              <p className="text-sm font-bold text-slate-600">No matching containers found</p>
              <p className="text-xs">Try adjusting your filters or search keywords</p>
            </div>
          ) : (
            <table className="w-full text-left text-xs border-collapse">
              <thead>
                {table.getHeaderGroups().map((headerGroup) => (
                  <tr
                    key={headerGroup.id}
                    className="bg-slate-100/90 text-slate-700 text-[11px] uppercase tracking-wider font-bold border-b border-slate-200"
                  >
                    {headerGroup.headers.map((header) => (
                      <th key={header.id} className="py-3 px-4">
                        {header.isPlaceholder
                          ? null
                          : flexRender(header.column.columnDef.header, header.getContext())}
                      </th>
                    ))}
                  </tr>
                ))}
              </thead>
              <tbody className="divide-y divide-slate-100">
                {table.getRowModel().rows.map((row) => (
                  <tr key={row.id} className="hover:bg-blue-50/40 transition">
                    {row.getVisibleCells().map((cell) => (
                      <td key={cell.id} className="py-3 px-4">
                        {flexRender(cell.column.columnDef.cell, cell.getContext())}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>

        {/* Pagination Bar */}
        <div className="p-4 border-t border-slate-200 bg-slate-50/50 flex flex-col sm:flex-row items-center justify-between gap-3 text-xs text-slate-600">
          <div className="flex items-center space-x-2">
            <span>
              Showing Page <strong>{table.getState().pagination.pageIndex + 1}</strong> of{' '}
              <strong>{table.getPageCount() || 1}</strong>
            </span>
            <span className="text-slate-300">|</span>
            <span>Total {filteredData.length} records</span>
          </div>

          <div className="flex items-center space-x-2">
            <select
              value={table.getState().pagination.pageSize}
              onChange={(e) => table.setPageSize(Number(e.target.value))}
              className="px-2 py-1 border border-slate-200 rounded-lg bg-white font-medium text-xs text-slate-800"
            >
              {[10, 15, 25, 50].map((pageSize) => (
                <option key={pageSize} value={pageSize}>
                  Show {pageSize} rows
                </option>
              ))}
            </select>

            <button
              onClick={() => table.previousPage()}
              disabled={!table.getCanPreviousPage()}
              className="px-3 py-1 bg-white border border-slate-200 rounded-lg text-xs font-bold text-slate-700 disabled:opacity-40 hover:bg-slate-50 transition"
            >
              Previous
            </button>
            <button
              onClick={() => table.nextPage()}
              disabled={!table.getCanNextPage()}
              className="px-3 py-1 bg-white border border-slate-200 rounded-lg text-xs font-bold text-slate-700 disabled:opacity-40 hover:bg-slate-50 transition"
            >
              Next
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
