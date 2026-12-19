'use client';

import { useState, useEffect, useMemo, useRef, useCallback } from 'react';
import { useRouter } from 'next/navigation';
import { clearMobileSession, verifyOrRestoreAuthSession } from '@/lib/mobileBridge';
import Link from 'next/link';
import * as XLSX from 'xlsx';
import { toJpeg } from 'html-to-image';
import jsPDF from 'jspdf';
import autoTable from 'jspdf-autotable';
import {
  ShieldCheck, Search, LogOut, Box, Calendar, RefreshCcw,
  AlertTriangle, FileSpreadsheet, Image as ImageIcon, FileText,
  X, SlidersHorizontal, FileType, Star, Bookmark, ChevronDown,
  LayoutGrid, Filter, Check, CheckCircle2, Clock, TrendingUp, ArrowUpDown,
  CheckSquare, Square, Eye, EyeOff, Lock, Key, Languages, ExternalLink, Copy,
  Link2, Plus, Anchor, MessageSquare, Warehouse, Tag, Truck
} from 'lucide-react';
import { getCarrierTrackingUrl, getLdbRailwayTrackingUrl } from '@/lib/trackingUrls';
import {
  calculateDaysToDeliver,
  parseReceiptDate,
  formatReceiptDate,
  formatGlobalDate,
  isContainerLate,
  getDeliveryTurnaroundStatus
} from '@/lib/dateUtils';
import { translateToEnglish } from '@/lib/translate';
import CargoMasterTable from '@/components/CargoMasterTable';
import LoaderHub from '@/components/LoaderHub';
import ContainerCodeConverterBar, { ContainerDisplayMode } from '@/components/ContainerCodeConverterBar';
import SundayKiteCodeBadge from '@/components/SundayKiteCodeBadge';
import { encodeSundayKiteContainer } from '@/lib/sundayKiteContainer';
import ShippingLineManager from '@/components/ShippingLineManager';
import PartyArrivalNotifications from '@/components/PartyArrivalNotifications';
import ChangePasswordModal from '@/components/ChangePasswordModal';
import LiveTranslatorModal from '@/components/LiveTranslatorModal';
import SearchableTrackingLinkSelect from '@/components/SearchableTrackingLinkSelect';
import { ReduxProvider } from '@/store/ReduxProvider';

// Mark types for row marking
type MarkType = 'none' | 'bold' | 'sub';

// Memoized translation & date-diff caches to avoid repeating 1600+ dict checks / date parses across 2,700+ rows
const translationMemo = new Map<string, string>();
function translateCached(text?: string | null): string {
  const key = text || '';
  if (!key) return '';
  const hit = translationMemo.get(key);
  if (hit !== undefined) return hit;
  const val = translateToEnglish(key);
  if (translationMemo.size < 10000) translationMemo.set(key, val);
  return val;
}

const daysRemainingMemo = new Map<string, number | null>();
let daysRemainingMemoDay = '';
function getDaysRemainingCached(targetDateStr?: string | null): number | null {
  if (!targetDateStr || targetDateStr === 'N/A' || targetDateStr === 'Pending' || targetDateStr === '—') {
    return null;
  }
  const todayKey = new Date().toISOString().slice(0, 10);
  if (daysRemainingMemoDay !== todayKey) {
    daysRemainingMemo.clear();
    daysRemainingMemoDay = todayKey;
  }
  const hit = daysRemainingMemo.get(targetDateStr);
  if (hit !== undefined) return hit;
  let daysRemaining: number | null = null;
  const targetDate = parseReceiptDate(targetDateStr) || new Date(targetDateStr);
  if (targetDate && !isNaN(targetDate.getTime())) {
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    targetDate.setHours(0, 0, 0, 0);
    daysRemaining = Math.ceil((targetDate.getTime() - today.getTime()) / (1000 * 60 * 60 * 24));
  }
  if (daysRemainingMemo.size < 2000) daysRemainingMemo.set(targetDateStr, daysRemaining);
  return daysRemaining;
}

// Lightweight IndexedDB stale-while-revalidate cache for instant repeat loads of all shipments
const VIEW_CACHE_DB = 'usi_admin_view_cache_v1';
const VIEW_CACHE_STORE = 'snapshots';
const VIEW_CACHE_KEY = 'shipments_compact';

function openViewCacheDb(): Promise<IDBDatabase | null> {
  if (typeof window === 'undefined' || !('indexedDB' in window)) return Promise.resolve(null);
  return new Promise((resolve) => {
    try {
      const req = window.indexedDB.open(VIEW_CACHE_DB, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(VIEW_CACHE_STORE)) {
          db.createObjectStore(VIEW_CACHE_STORE);
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

async function readShipmentsIdbCache(): Promise<{ shipments: any[]; total: number; savedAt: number } | null> {
  try {
    const db = await openViewCacheDb();
    if (!db) return null;
    return await new Promise((resolve) => {
      try {
        const tx = db.transaction(VIEW_CACHE_STORE, 'readonly');
        const req = tx.objectStore(VIEW_CACHE_STORE).get(VIEW_CACHE_KEY);
        req.onsuccess = () => resolve(req.result || null);
        req.onerror = () => resolve(null);
      } catch {
        resolve(null);
      }
    });
  } catch {
    return null;
  }
}

async function writeShipmentsIdbCache(shipments: any[], total: number): Promise<void> {
  try {
    const db = await openViewCacheDb();
    if (!db) return;
    await new Promise<void>((resolve) => {
      try {
        const tx = db.transaction(VIEW_CACHE_STORE, 'readwrite');
        tx.objectStore(VIEW_CACHE_STORE).put({ shipments, total, savedAt: Date.now() }, VIEW_CACHE_KEY);
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
      } catch {
        resolve();
      }
    });
  } catch {
    // ignore quota/private-mode errors
  }
}

// Generic Excel-style multi-select column dropdown
interface MultiSelectProps {
  label: string;
  options: string[];
  selected: Set<string>;
  onChange: (next: Set<string>) => void;
  counts?: Record<string, number>;
  compact?: boolean;
}

function MultiSelectDropdown({
  label,
  options,
  selected,
  onChange,
  counts,
  compact = false,
}: MultiSelectProps) {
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

  if (compact) {
    // Column Header Excel Icon Mode
    return (
      <div className="relative inline-block ml-1" ref={ref}>
        <button
          onClick={(e) => {
            e.stopPropagation();
            setOpen((v) => !v);
          }}
          title={`Filter ${label}`}
          className={`p-1 rounded hover:bg-slate-700 transition inline-flex items-center ${
            isActive ? 'text-cyan-400 bg-slate-800' : 'text-slate-400 hover:text-white'
          }`}
        >
          <Filter className={`w-3 h-3 ${isActive ? 'fill-cyan-400' : ''}`} />
          {isActive && (
            <span className="ml-0.5 text-[9px] font-black bg-cyan-500 text-slate-950 px-1 rounded-full">
              {selected.size}
            </span>
          )}
        </button>

        {open && (
          <div
            onClick={(e) => e.stopPropagation()}
            className="absolute top-full left-0 mt-1 z-50 bg-white text-slate-800 border border-slate-200 rounded-xl shadow-2xl min-w-[200px] max-w-[calc(100vw-2rem)] max-h-72 flex flex-col font-normal text-xs"
          >
            <div className="p-2.5 border-b border-slate-100 bg-slate-50 rounded-t-xl space-y-1.5">
              <div className="flex items-center justify-between">
                <span className="text-[10px] font-black uppercase tracking-wider text-slate-600">
                  {label} Filter
                </span>
                <div className="flex items-center space-x-1.5 text-[10px] font-bold">
                  <button onClick={selectAll} className="text-blue-600 hover:underline">All</button>
                  <span className="text-slate-300">|</span>
                  <button onClick={clearAll} className="text-red-500 hover:underline">Clear</button>
                </div>
              </div>
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search..."
                className="w-full px-2 py-1 text-xs border border-slate-200 rounded-md focus:outline-none focus:border-blue-500 bg-white"
                autoFocus
              />
            </div>

            <div className="overflow-y-auto flex-1 p-1 max-h-48">
              {filteredOptions.length === 0 ? (
                <div className="p-3 text-center text-slate-400 text-xs italic">No values match</div>
              ) : (
                filteredOptions.map((opt) => (
                  <label
                    key={opt}
                    className="flex items-center justify-between px-2.5 py-1.5 hover:bg-slate-100 rounded-md cursor-pointer text-xs select-none"
                  >
                    <div className="flex items-center space-x-2 truncate">
                      <input
                        type="checkbox"
                        checked={selected.has(opt)}
                        onChange={() => toggle(opt)}
                        className="w-3.5 h-3.5 rounded text-blue-600 focus:ring-0"
                      />
                      <span className="truncate">{opt || '(Blank)'}</span>
                    </div>
                    {counts && counts[opt] !== undefined && (
                      <span className="text-[10px] text-slate-400 ml-2 font-mono">
                        {counts[opt]}
                      </span>
                    )}
                  </label>
                ))
              )}
            </div>

            {selected.size > 0 && (
              <div className="p-1.5 bg-slate-50 border-t border-slate-100 text-[10px] text-slate-500 flex justify-between items-center rounded-b-xl px-2.5">
                <span>{selected.size} selected</span>
                <button
                  onClick={() => setOpen(false)}
                  className="px-2 py-0.5 bg-blue-600 text-white rounded font-bold hover:bg-blue-700 text-[10px]"
                >
                  Done
                </button>
              </div>
            )}
          </div>
        )}
      </div>
    );
  }

  // Standard Toolbar Dropdown Mode
  return (
    <div className="relative" ref={ref}>
      <button
        onClick={() => setOpen((v) => !v)}
        className={`w-full flex items-center justify-between px-3 py-2 rounded-xl border text-xs font-semibold transition shadow-sm ${
          isActive
            ? 'border-blue-400 bg-blue-50 text-blue-800 ring-2 ring-blue-100'
            : 'border-slate-200 bg-white text-slate-700 hover:border-slate-300'
        }`}
      >
        <span className="truncate">
          {selected.size === 0
            ? `All ${label}`
            : selected.size === options.length
            ? `All ${label} (${options.length})`
            : `${label}: ${selected.size} selected`}
        </span>
        <ChevronDown className={`w-3.5 h-3.5 ml-1 shrink-0 transition-transform text-slate-400 ${open ? 'rotate-180' : ''}`} />
      </button>

      {open && (
        <div className="absolute top-full left-0 mt-1 z-50 bg-white border border-slate-200 rounded-xl shadow-xl min-w-[220px] max-w-[calc(100vw-2rem)] max-h-72 flex flex-col">
          <div className="p-2.5 border-b border-slate-100 bg-slate-50 rounded-t-xl space-y-1.5">
            <div className="flex items-center justify-between">
              <span className="text-[10px] font-black uppercase tracking-wider text-slate-500">
                {label} Filter ({options.length})
              </span>
              <div className="flex items-center space-x-2 text-[10px] font-bold">
                <button onClick={selectAll} className="text-blue-600 hover:underline">Select All</button>
                <span className="text-slate-300">|</span>
                <button onClick={clearAll} className="text-red-500 hover:underline">Clear</button>
              </div>
            </div>
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder={`Search ${label}...`}
              className="w-full px-2.5 py-1 text-xs border border-slate-200 rounded-lg focus:outline-none focus:border-blue-500 bg-white"
              autoFocus
            />
          </div>

          <div className="overflow-y-auto flex-1 p-1 max-h-48">
            {filteredOptions.length === 0 ? (
              <div className="p-3 text-center text-slate-400 text-xs italic">No matching values</div>
            ) : (
              filteredOptions.map((opt) => (
                <label
                  key={opt}
                  className="flex items-center justify-between px-2.5 py-1.5 hover:bg-slate-50 rounded-md cursor-pointer text-xs font-medium text-slate-800"
                >
                  <div className="flex items-center space-x-2.5 truncate">
                    <input
                      type="checkbox"
                      checked={selected.has(opt)}
                      onChange={() => toggle(opt)}
                      className="w-3.5 h-3.5 rounded text-blue-600 focus:ring-0 focus:ring-offset-0"
                    />
                    <span className="truncate">{opt || '(Blank)'}</span>
                  </div>
                  {counts && counts[opt] !== undefined && (
                    <span className="text-[10px] text-slate-400 ml-2 font-mono">
                      {counts[opt]}
                    </span>
                  )}
                </label>
              ))
            )}
          </div>

          <div className="p-2 bg-slate-50 border-t border-slate-100 flex items-center justify-between text-[11px] text-slate-500 rounded-b-xl px-3">
            <span>{selected.size === 0 ? 'Showing all' : `${selected.size} of ${options.length} selected`}</span>
            <button
              onClick={() => setOpen(false)}
              className="px-3 py-1 bg-slate-900 text-white rounded-lg font-bold hover:bg-slate-800 text-xs"
            >
              Apply
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

interface SuggestItem {
  value: string;
  count: number;
  isMain?: boolean;
  isSub?: boolean;
  hint?: string;
}

interface AsyncSearchSelectProps {
  label: string;
  placeholder: string;
  suggestType: 'marka' | 'receipt' | 'container';
  selected: Set<string>;
  onChange: (next: Set<string>) => void;
  accent?: 'amber' | 'blue' | 'emerald';
}

function AsyncSearchSelectFilter({
  label,
  placeholder,
  suggestType,
  selected,
  onChange,
  accent = 'blue',
}: AsyncSearchSelectProps) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [items, setItems] = useState<SuggestItem[]>([]);
  const [loading, setLoading] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const cacheRef = useRef<Map<string, SuggestItem[]>>(new Map());

  useEffect(() => {
    const handler = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    document.addEventListener('mousedown', handler);
    return () => document.removeEventListener('mousedown', handler);
  }, []);

  useEffect(() => {
    if (!open) return;
    const trimmed = query.trim();
    const cacheKey = `${suggestType}:${trimmed.toLowerCase()}`;
    const cached = cacheRef.current.get(cacheKey);
    if (cached) {
      setItems(cached);
      return;
    }

    const controller = new AbortController();
    const timer = setTimeout(async () => {
      setLoading(true);
      try {
        const res = await fetch(
          `/api/admin/shipments?suggest=${suggestType}&q=${encodeURIComponent(trimmed)}`,
          { signal: controller.signal }
        );
        const data = await res.json();
        if (res.ok && Array.isArray(data.items)) {
          cacheRef.current.set(cacheKey, data.items);
          setItems(data.items);
        }
      } catch (err: any) {
        if (err?.name !== 'AbortError') {
          console.error(`Failed to fetch ${suggestType} suggestions:`, err);
        }
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    }, trimmed ? 180 : 0);

    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [open, query, suggestType]);

  const toggle = (val: string) => {
    const next = new Set(selected);
    if (next.has(val)) next.delete(val);
    else next.add(val);
    onChange(next);
  };

  const selectAllVisible = () => {
    const next = new Set(selected);
    items.forEach((i) => next.add(i.value));
    onChange(next);
  };

  const clearAll = () => onChange(new Set());

  const accentBorder =
    selected.size > 0
      ? accent === 'amber'
        ? 'border-amber-400 ring-2 ring-amber-100 bg-amber-50/40'
        : accent === 'emerald'
        ? 'border-emerald-400 ring-2 ring-emerald-100 bg-emerald-50/40'
        : 'border-blue-400 ring-2 ring-blue-100 bg-blue-50/40'
      : 'border-slate-200 bg-white';

  const chipStyle =
    accent === 'amber'
      ? 'bg-amber-100 text-amber-900 border-amber-300'
      : accent === 'emerald'
      ? 'bg-emerald-100 text-emerald-900 border-emerald-300'
      : 'bg-blue-100 text-blue-900 border-blue-300';

  return (
    <div className="relative space-y-1.5" ref={ref}>
      <div className={`relative flex items-center rounded-xl border transition shadow-sm ${accentBorder}`}>
        <Search className="w-3.5 h-3.5 text-slate-400 ml-3 shrink-0" />
        <input
          type="text"
          value={query}
          onFocus={() => setOpen(true)}
          onChange={(e) => {
            setQuery(e.target.value);
            if (!open) setOpen(true);
          }}
          placeholder={placeholder}
          className="w-full px-2.5 py-2 text-xs font-semibold text-slate-800 bg-transparent focus:outline-none placeholder:text-slate-400 placeholder:font-normal"
        />
        {loading && (
          <div className="w-3.5 h-3.5 border-2 border-blue-600 border-t-transparent rounded-full animate-spin mr-2 shrink-0" />
        )}
        {selected.size > 0 && (
          <span className="mr-1.5 px-1.5 py-0.5 rounded-full text-[10px] font-black bg-slate-900 text-white shrink-0">
            {selected.size}
          </span>
        )}
        {query && (
          <button
            type="button"
            onClick={() => setQuery('')}
            className="p-1 mr-1 text-slate-400 hover:text-slate-600 shrink-0"
            title="Clear search text"
          >
            <X className="w-3 h-3" />
          </button>
        )}
        <button
          type="button"
          onClick={() => setOpen((v) => !v)}
          className="p-2 text-slate-400 hover:text-slate-700 shrink-0"
          title={`Browse ${label}`}
        >
          <ChevronDown className={`w-3.5 h-3.5 transition-transform ${open ? 'rotate-180' : ''}`} />
        </button>
      </div>

      {/* Selected Chips */}
      {selected.size > 0 && (
        <div className="flex flex-wrap items-center gap-1">
          {Array.from(selected).map((val) => (
            <span
              key={val}
              className={`inline-flex items-center space-x-1 px-2 py-0.5 rounded-md text-[10px] font-bold border ${chipStyle}`}
            >
              <span className="truncate max-w-[140px]">{val}</span>
              <button
                type="button"
                onClick={() => toggle(val)}
                className="hover:opacity-70"
                title={`Remove ${val}`}
              >
                <X className="w-2.5 h-2.5" />
              </button>
            </span>
          ))}
          <button
            type="button"
            onClick={clearAll}
            className="text-[10px] font-bold text-red-600 hover:underline px-1"
          >
            Clear
          </button>
        </div>
      )}

      {/* Autocomplete Dropdown */}
      {open && (
        <div className="absolute top-full left-0 right-0 mt-1 z-50 bg-white border border-slate-200 rounded-xl shadow-2xl max-h-72 flex flex-col">
          <div className="px-3 py-2 border-b border-slate-100 bg-slate-50 rounded-t-xl flex items-center justify-between text-[10px]">
            <span className="font-black uppercase tracking-wider text-slate-500">
              {loading ? 'Searching DB...' : `${items.length} ${label} Match${items.length === 1 ? '' : 'es'}`}
            </span>
            <div className="flex items-center space-x-2 font-bold">
              {items.length > 0 && (
                <button type="button" onClick={selectAllVisible} className="text-blue-600 hover:underline">
                  Select Shown
                </button>
              )}
              {selected.size > 0 && (
                <>
                  <span className="text-slate-300">|</span>
                  <button type="button" onClick={clearAll} className="text-red-500 hover:underline">
                    Clear ({selected.size})
                  </button>
                </>
              )}
            </div>
          </div>

          <div className="overflow-y-auto flex-1 p-1 max-h-52">
            {loading && items.length === 0 ? (
              <div className="p-4 text-center text-xs text-slate-400">Searching database...</div>
            ) : items.length === 0 ? (
              <div className="p-4 text-center text-xs text-slate-400 italic">
                No matching {label.toLowerCase()} found{query ? ` for "${query}"` : ''}
              </div>
            ) : (
              items.map((it) => {
                const checked = selected.has(it.value);
                return (
                  <label
                    key={it.value}
                    className={`flex items-center justify-between px-2.5 py-1.5 rounded-lg cursor-pointer text-xs select-none transition ${
                      checked ? 'bg-blue-50 text-blue-900 font-bold' : 'hover:bg-slate-50 text-slate-800 font-medium'
                    }`}
                  >
                    <div className="flex items-center space-x-2 truncate">
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() => toggle(it.value)}
                        className="w-3.5 h-3.5 rounded text-blue-600 focus:ring-0 shrink-0"
                      />
                      <span className="truncate">{it.value}</span>
                      {it.isMain && (
                        <span className="px-1 py-0.2 rounded text-[9px] font-black bg-amber-100 text-amber-800 border border-amber-200 shrink-0">
                          Main
                        </span>
                      )}
                      {it.isSub && (
                        <span className="px-1 py-0.2 rounded text-[9px] font-black bg-blue-100 text-blue-800 border border-blue-200 shrink-0">
                          Sub
                        </span>
                      )}
                      {it.hint && (
                        <span className="text-[10px] text-slate-400 font-mono truncate shrink-0">
                          ({it.hint})
                        </span>
                      )}
                    </div>
                    <span className="text-[10px] text-slate-400 ml-2 font-mono shrink-0">
                      {it.count}
                    </span>
                  </label>
                );
              })
            )}
          </div>

          <div className="p-2 bg-slate-50 border-t border-slate-100 flex items-center justify-between text-[11px] text-slate-500 rounded-b-xl px-3">
            <span>{selected.size === 0 ? 'Tick 1 or more to load' : `${selected.size} selected`}</span>
            <button
              type="button"
              onClick={() => setOpen(false)}
              className="px-3 py-1 bg-slate-900 text-white rounded-lg font-bold hover:bg-slate-800 text-xs"
            >
              Done
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

export default function InternalEmployeeViewPage() {
  const router = useRouter();
  const tableRef = useRef<HTMLDivElement>(null);

  const [isAuthenticated, setIsAuthenticated] = useState<boolean | null>(null);
  const [userRole, setUserRole] = useState<'admin' | 'staff' | 'developer'>('staff');
  const [showPasswordModal, setShowPasswordModal] = useState(false);
  const [showTranslatorModal, setShowTranslatorModal] = useState(false);

  const [shipments, setShipments] = useState<any[]>([]);
  const [isLoading, setIsLoading] = useState(false);
  const [isLoadingMore, setIsLoadingMore] = useState(false);
  const [loadingProgress, setLoadingProgress] = useState<{ loaded: number; total: number } | null>(null);
  const [dbTotalCount, setDbTotalCount] = useState<number | null>(null);
  const [hasLoadedAll, setHasLoadedAll] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [isExportingJpg, setIsExportingJpg] = useState(false);
  const [currentPage, setCurrentPage] = useState(1);
  const [pageSize, setPageSize] = useState<number>(100);
  const fetchAbortRef = useRef<AbortController | null>(null);

  // Column Visibility: User can hide ANY column per requirement
  const [showMarks, setShowMarks] = useState(true);
  const [showUnifiedMarka, setShowUnifiedMarka] = useState(true);
  const [showMainMark, setShowMainMark] = useState(false);
  const [showSubMark, setShowSubMark] = useState(false);
  const [showReceiptNo, setShowReceiptNo] = useState(true);
  const [showContainer, setShowContainer] = useState(true);
  const [containerDisplayMode, setContainerDisplayMode] = useState<ContainerDisplayMode>('both');
  const [showActualContainer, setShowActualContainer] = useState(false);
  const [showShippingLine, setShowShippingLine] = useState(false);
  const [showCommodity, setShowCommodity] = useState(true);
  const [showCargoMetrics, setShowCargoMetrics] = useState(true);
  const [showReceiptDate, setShowReceiptDate] = useState(true);
  const [showEtaDate, setShowEtaDate] = useState(true);
  const [showDaysToDeliver, setShowDaysToDeliver] = useState(true);
  const [showStatus, setShowStatus] = useState(false);
  const [showDestination, setShowDestination] = useState(false);
  const [showSource, setShowSource] = useState(false);
  const [showTrackingLink, setShowTrackingLink] = useState(true);

  // Row Marking: 'bold' = primary mark (gold star), 'sub' = sub-mark (blue bookmark)
  const [rowMarks, setRowMarks] = useState<Record<string, MarkType>>({});

  // View Mode: Customer-friendly ETA buckets and delivery status filter
  type ViewFilter =
    | 'all'
    | 'within-2-days'
    | '2-to-7-days'
    | '7-to-15-days'
    | 'more-than-15-days'
    | 'arriving-soon'
    | 'delivered';
  const [viewMode, setViewMode] = useState<ViewFilter>('all');

  // Excel-Like Multi-Select Filters across all columns
  const [globalSearch, setGlobalSearch] = useState('');
  const [selectedMarkas, setSelectedMarkas] = useState<Set<string>>(new Set());
  const [selectedReceipts, setSelectedReceipts] = useState<Set<string>>(new Set());
  const [selectedContainers, setSelectedContainers] = useState<Set<string>>(new Set());
  const [selectedActualContainers, setSelectedActualContainers] = useState<Set<string>>(new Set());
  const [selectedCarriers, setSelectedCarriers] = useState<Set<string>>(new Set());
  const [selectedCommodities, setSelectedCommodities] = useState<Set<string>>(new Set());
  const [selectedMainMarks, setSelectedMainMarks] = useState<Set<string>>(new Set());
  const [selectedSubMarks, setSelectedSubMarks] = useState<Set<string>>(new Set());
  const [selectedStatuses, setSelectedStatuses] = useState<Set<string>>(new Set());
  const [selectedWarehouseEntries, setSelectedWarehouseEntries] = useState<Set<string>>(new Set());
  const [selectedTrackingFilters, setSelectedTrackingFilters] = useState<Set<string>>(new Set());
  const [selectedRowMarks, setSelectedRowMarks] = useState<Set<string>>(new Set());
  const [selectedTurnaroundStatuses, setSelectedTurnaroundStatuses] = useState<Set<string>>(new Set());

  // Date Range Filters (Receipt Date & ETA Date)
  const [receiptDateFrom, setReceiptDateFrom] = useState('');
  const [receiptDateTo, setReceiptDateTo] = useState('');
  const [etaFrom, setEtaFrom] = useState('');
  const [etaTo, setEtaTo] = useState('');

  // Toolbar Filter Panel Visibility
  const [activeFilterPanel, setActiveFilterPanel] = useState(true);

  // Public Restricted Tracking Link Generator States
  const [selectedReceiptIds, setSelectedReceiptIds] = useState<Set<string>>(new Set());
  const [trackingModalData, setTrackingModalData] = useState<{
    open: boolean;
    token: string;
    count: number;
    receipts: string[];
    customerMessage?: string;
  } | null>(null);
  const [trackingToast, setTrackingToast] = useState<string | null>(null);
  const [isGeneratingLink, setIsGeneratingLink] = useState(false);

  // Tracking Links & Mappings State (Live resolved from DB)
  const [trackingTokensList, setTrackingTokensList] = useState<Array<{ token: string; name?: string; receipts: string[] }>>([]);
  const [linkedReceiptsMap, setLinkedReceiptsMap] = useState<Map<string, Array<{ token: string; name: string }>>>(new Map());
  const [isLoadingTrackingLinks, setIsLoadingTrackingLinks] = useState(false);

  // Dedicated Generate / Add-to Link Modal State
  const [linkModalData, setLinkModalData] = useState<{
    open: boolean;
    items: any[];
    mode: 'new' | 'existing';
    newName: string;
    selectedToken: string;
  } | null>(null);

  const showTrackingToast = (msg: string) => {
    setTrackingToast(msg);
    setTimeout(() => setTrackingToast(null), 3000);
  };

  const fetchTrackingLinks = useCallback(async () => {
    setIsLoadingTrackingLinks(true);
    try {
      const res = await fetch('/api/admin/tracking-links');
      const data = await res.json();
      if (res.ok && data.success) {
        setTrackingTokensList(data.tokens || []);
        const map = new Map<string, Array<{ token: string; name: string }>>();
        (data.tokens || []).forEach((t: any) => {
          (t.receipts || []).forEach((rNo: string) => {
            const rKey = (rNo || '').toLowerCase().trim();
            if (!rKey) return;
            if (!map.has(rKey)) map.set(rKey, []);
            map.get(rKey)!.push({
              token: t.token,
              name: t.name || t.token
            });
          });
        });
        setLinkedReceiptsMap(map);
      }
    } catch (err) {
      console.error('Failed to load tracking links in employee view:', err);
    } finally {
      setIsLoadingTrackingLinks(false);
    }
  }, []);

  const openGenerateLinkModal = (targetItems?: any[]) => {
    const items = targetItems || (selectedReceiptIds.size > 0 
      ? filteredShipments.filter(s => selectedReceiptIds.has(s._id))
      : filteredShipments);

    if (!items || items.length === 0) {
      alert('No cargo records available to link.');
      return;
    }

    const defaultName = items[0]?.mainMarka || items[0]?.subMarka || items[0]?.party || `Shipment (${items.length} receipts)`;
    const defaultToken = trackingTokensList.length > 0 ? trackingTokensList[0].token : '';

    setLinkModalData({
      open: true,
      items,
      mode: 'new',
      newName: defaultName,
      selectedToken: defaultToken
    });
  };

  const handleConfirmLink = async () => {
    if (!linkModalData) return;
    const { items, mode, newName, selectedToken } = linkModalData;

    if (mode === 'new') {
      const cleanName = newName.trim();
      if (!cleanName) {
        alert('Please enter a name for the new tracking link.');
        return;
      }
      const duplicate = trackingTokensList.find(
        (t) => (t.name || '').trim().toLowerCase() === cleanName.toLowerCase()
      );
      if (duplicate) {
        alert(
          `An Allocated Link with the name "${cleanName}" already exists. Allocated Link Name cannot be duplicate. Please switch to "Add to Existing Link" to append receipts to it, or choose a unique name.`
        );
        return;
      }
    }
    if (mode === 'existing' && !selectedToken) {
      alert('Please select an existing tracking link.');
      return;
    }

    const existingObj = trackingTokensList.find(t => t.token === selectedToken);
    const targetName = mode === 'new' ? newName.trim() : (existingObj?.name || newName.trim() || 'Tracking Link');

    setIsGeneratingLink(true);
    try {
      const payload = {
        trackingTokenOption: mode,
        existingToken: mode === 'existing' ? selectedToken : undefined,
        trackingName: targetName,
        items: items.map(item => ({
          receiptNo: item.receipt,
          warehouse: item.warehouse || '',
          warehouseReceiptId: item.receiptId ? String(item.receiptId) : '',
          marka: item.mainMarka || item.subMarka || item.party || targetName,
          itemName: translateToEnglish(item.english || item.commodity || item.chinese),
          cbm: item.volume,
          ctn: item.quantity,
          weight: item.weight,
          containerNo: item.container,
          actualContainerNo: item.containerNumber,
          eta: (item.eta && item.eta !== 'N/A' && item.eta !== 'Pending') ? item.eta : (item.destinationDate || ''),
          status: item.status || 'In Transit',
          adminNotes: `Mapped in Employee View on ${new Date().toLocaleDateString()}`
        }))
      };

      const res = await fetch('/api/admin/tracking-links', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
      const data = await res.json();

      if (res.ok && data.success) {
        const finalToken = data.trackingToken || (mode === 'existing' ? selectedToken : '');
        const fullUrl = `${window.location.origin}/track/${finalToken}`;
        const customerMessage = `US INTERNATIONAL LOGISTICS 📦\nShipment Tracking Update\nMarka / Party: ${targetName}\nReceipt No.: ${items.map(i => i.receipt).join(', ')}\n\nLive Tracking Link:\n${fullUrl}\n\nyou can track this via link 24 hrs`;

        if (navigator.clipboard && navigator.clipboard.writeText) {
          navigator.clipboard.writeText(customerMessage);
        }

        setLinkModalData(null);
        setSelectedReceiptIds(new Set());
        fetchTrackingLinks();

        setTrackingModalData({
          open: true,
          token: finalToken,
          count: data.count || items.length,
          receipts: items.map(i => i.receipt).slice(0, 10),
          customerMessage
        });

        showTrackingToast(
          mode === 'new'
            ? `✅ New link "${targetName}" generated & copied!`
            : `✅ Added ${items.length} receipt(s) to existing link "${targetName}"!`
        );
      } else {
        alert(data.message || 'Failed to save tracking link.');
      }
    } catch (err) {
      console.error(err);
      alert('Error processing tracking link request.');
    } finally {
      setIsGeneratingLink(false);
    }
  };

  // ── MODULAR EMPLOYEE MENU TABS (Read-Only) ──
  type EmployeeTab = 'shipments' | 'loader-hub' | 'containers' | 'shipping-lines' | 'notifications';
  const [activeEmployeeTab, setActiveEmployeeTab] = useState<EmployeeTab>('shipments');

  // ── CONTAINER FLEET TABLE STATE ──
  const [containerFleet, setContainerFleet] = useState<any[]>([]);
  const [isContainerFleetLoading, setIsContainerFleetLoading] = useState(false);
  const [containerFleetSearch, setContainerFleetSearch] = useState('');

  // ── SET CHINA LOADING DATE & ETA FORM STATE ──
  const [setDatesContainer, setSetDatesContainer] = useState('');
  const [setDatesLoadingDate, setSetDatesLoadingDate] = useState('');
  const [setDatesEta, setSetDatesEta] = useState('');
  const [setDatesStatus, setSetDatesStatus] = useState('In Transit');
  const [setDatesShippedFrom, setSetDatesShippedFrom] = useState('Ningbo / Shanghai, China');
  const [setDatesShippedTo, setSetDatesShippedTo] = useState('India Port');
  const [setDatesShippingLine, setSetDatesShippingLine] = useState('MSC');
  const [setDatesBuffer, setSetDatesBuffer] = useState(true);
  const [isSavingDates, setIsSavingDates] = useState(false);
  const [setDatesFeedback, setSetDatesFeedback] = useState<{ type: 'success' | 'error'; message: string } | null>(null);

  const [shippingLinesList, setShippingLinesList] = useState<string[]>([
    'MSC', 'MAERSK', 'CMA_CGM', 'HAPAG_LLOYD', 'COSCO', 'ONE', 'EVERGREEN', 'YANG_MING', 'HMM', 'ZIM', 'PIL', 'WAN_HAI', 'OOCL'
  ]);

  useEffect(() => {
    fetch('/api/admin/shipping-lines')
      .then((r) => r.json())
      .then((d) => {
        if (d && d.success && Array.isArray(d.shippingLines)) {
          const names = d.shippingLines.filter((l: any) => l.active !== false).map((l: any) => l.name);
          if (names.length > 0) setShippingLinesList(names);
        }
      })
      .catch(() => {});
  }, []);

  // Fetch Container Fleet
  const fetchContainerFleet = useCallback(async () => {
    setIsContainerFleetLoading(true);
    try {
      const res = await fetch('/api/containers/list');
      const data = await res.json();
      if (res.ok && data.containers) {
        setContainerFleet(data.containers);
      }
    } catch {
      // silent
    } finally {
      setIsContainerFleetLoading(false);
    }
  }, []);

  // Distinct containers for dropdown
  const distinctContainers = useMemo(() => {
    const set = new Set<string>();
    shipments.forEach((s) => {
      if (s.container) set.add(s.container);
    });
    containerFleet.forEach((c) => {
      if (c.container) set.add(c.container);
    });
    return Array.from(set).sort();
  }, [shipments, containerFleet]);

  // Filtered Container Fleet for Table View
  const filteredContainerFleet = useMemo(() => {
    if (!containerFleetSearch.trim()) return containerFleet;
    const q = containerFleetSearch.toLowerCase().trim();
    return containerFleet.filter((c) => {
      const alias = (c.container || '').toLowerCase();
      const num = (c.containerNumber || '').toLowerCase();
      const line = (c.shippingLine || '').toLowerCase();
      const dest = (c.destination || c.shippedTo || '').toLowerCase();
      const origin = (c.shippedFrom || '').toLowerCase();
      const status = (c.status || '').toLowerCase();
      return alias.includes(q) || num.includes(q) || line.includes(q) || dest.includes(q) || origin.includes(q) || status.includes(q);
    });
  }, [containerFleet, containerFleetSearch]);

  // Auto-fill form when employee selects container
  const handleEmployeeContainerSelect = (alias: string) => {
    setSetDatesContainer(alias);
    if (!alias) return;
    const found = containerFleet.find((c) => c.container === alias);
    if (found) {
      if (found.startDate) setSetDatesLoadingDate(found.startDate);
      if (found.eta && found.eta !== 'N/A') setSetDatesEta(found.eta);
      if (found.status) setSetDatesStatus(found.status);
      if (found.shippedFrom) setSetDatesShippedFrom(found.shippedFrom);
      if (found.shippedTo) setSetDatesShippedTo(found.shippedTo);
      if (found.shippingLine) setSetDatesShippingLine(found.shippingLine);
    } else {
      const s = shipments.find((item) => item.container === alias);
      if (s) {
        if (s.startDate) setSetDatesLoadingDate(s.startDate);
        if (s.eta && s.eta !== 'N/A') setSetDatesEta(s.eta);
        if (s.status) setSetDatesStatus(s.status);
        if (s.shippedFrom) setSetDatesShippedFrom(s.shippedFrom);
        if (s.shippedTo) setSetDatesShippedTo(s.shippedTo);
        if (s.shippingLine) setSetDatesShippingLine(s.shippingLine);
      }
    }
  };

  // Submit China Loading Date & ETA Override
  const handleEmployeeSaveDates = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!setDatesContainer) {
      setSetDatesFeedback({ type: 'error', message: 'Please select a container identifier' });
      return;
    }
    if (!setDatesLoadingDate && !setDatesEta && !setDatesStatus) {
      setSetDatesFeedback({ type: 'error', message: 'Please provide at least a Loading Date from China, ETA Date, or Status' });
      return;
    }

    let deliveryDateToSend = '';
    if (setDatesStatus && setDatesStatus.toLowerCase().includes('deliver')) {
      const entered = prompt('Container is marked as Delivered. Please enter the Delivery Date (YYYY-MM-DD):', new Date().toISOString().slice(0, 10));
      if (!entered || !entered.trim()) {
        setSetDatesFeedback({ type: 'error', message: 'Delivery Date is mandatory when marking status as Delivered.' });
        return;
      }
      deliveryDateToSend = entered.trim();
    }

    setIsSavingDates(true);
    setSetDatesFeedback(null);

    try {
      const res = await fetch('/api/containers/manual-eta', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          container: setDatesContainer,
          loadingDate: setDatesLoadingDate,
          startDate: setDatesLoadingDate,
          manualEta: setDatesEta,
          destinationDate: setDatesEta,
          status: setDatesStatus,
          deliveryDate: deliveryDateToSend,
          isDelivered: Boolean(deliveryDateToSend || setDatesStatus.toLowerCase().includes('deliver')),
          shippedFrom: setDatesShippedFrom,
          shippedTo: setDatesShippedTo,
          shippingLine: setDatesShippingLine,
          applyFilingBuffer: setDatesBuffer,
        }),
      });

      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to update container dates');

      setSetDatesFeedback({
        type: 'success',
        message: data.message || `Successfully updated dates for container '${setDatesContainer}'!`,
      });

      fetchContainerFleet();
      fetchAllShipments(false, true);
    } catch (err: any) {
      setSetDatesFeedback({ type: 'error', message: err.message || 'Date update failed' });
    } finally {
      setIsSavingDates(false);
    }
  };

  const safeReadJson = async (res: Response) => {
    const rawText = await res.text();
    try {
      return JSON.parse(rawText);
    } catch {
      throw new Error(
        res.ok
          ? 'Invalid server response format'
          : `Server timeout or error (HTTP ${res.status}). Please click Refresh.`
      );
    }
  };

  const fetchInitialSummary = useCallback(async () => {
    try {
      const res = await fetch('/api/admin/shipments?summary=true');
      const data = await safeReadJson(res);
      if (res.ok && typeof data.total === 'number') {
        setDbTotalCount(data.total);
        if (data.watermark) {
          lastWatermarkRef.current = String(data.watermark);
        }
      }
    } catch {
      // silent
    }
  }, []);

  const lastWatermarkRef = useRef<string>('');
  const previewShipmentsRef = useRef<any[]>([]);
  const previewTotalRef = useRef<number>(0);
  const didHaveServerFilterRef = useRef<boolean>(false);
  const bgAbortRef = useRef<AbortController | null>(null);
  const hasActiveFilterRef = useRef<boolean>(false);
  const isSearchingRef = useRef<boolean>(false);
  const [isSyncingChinaStock, setIsSyncingChinaStock] = useState(false);
  const [receiptDetailModalItem, setReceiptDetailModalItem] = useState<any | null>(null);

  const hasActiveServerFilter = useMemo(() => {
    return Boolean(
      selectedMarkas.size > 0 ||
        selectedReceipts.size > 0 ||
        selectedContainers.size > 0 ||
        selectedMainMarks.size > 0 ||
        selectedSubMarks.size > 0 ||
        selectedActualContainers.size > 0 ||
        selectedCarriers.size > 0 ||
        selectedWarehouseEntries.size > 0 ||
        globalSearch.trim().length > 0
    );
  }, [
    selectedMarkas,
    selectedReceipts,
    selectedContainers,
    selectedMainMarks,
    selectedSubMarks,
    selectedActualContainers,
    selectedCarriers,
    selectedWarehouseEntries,
    globalSearch,
  ]);

  useEffect(() => {
    hasActiveFilterRef.current = hasActiveServerFilter;
  }, [hasActiveServerFilter]);

  const startBackgroundLoad = useCallback(async () => {
    bgAbortRef.current?.abort();
    const controller = new AbortController();
    bgAbortRef.current = controller;

    try {
      // Let initial preview or an immediate user search run first
      await new Promise((r) => setTimeout(r, 600));
      if (controller.signal.aborted) return;

      const accumulator: any[] = [];
      const seen = new Set<string>();
      const chunkLimit = 150;
      let page = 1;
      let hasMore = true;
      let totalCount = 0;

      setIsLoadingMore(true);

      while (hasMore && !controller.signal.aborted) {
        // Yield to active user search so search always has 100% priority
        while (isSearchingRef.current && !controller.signal.aborted) {
          await new Promise((r) => setTimeout(r, 250));
        }
        if (controller.signal.aborted) break;

        const res = await fetch(
          `/api/admin/shipments?all=true&compact=true&page=${page}&limit=${chunkLimit}`,
          { signal: controller.signal }
        );
        const data = await safeReadJson(res);
        if (!res.ok) break;

        const batch: any[] = data.shipments || [];
        totalCount = data.total ?? totalCount;
        if (data.watermark) lastWatermarkRef.current = String(data.watermark);

        for (const item of batch) {
          if (item?._id && !seen.has(item._id)) {
            seen.add(item._id);
            accumulator.push(item);
          }
        }

        if (!hasActiveFilterRef.current && accumulator.length > 0) {
          setShipments([...accumulator]);
          setDbTotalCount(Math.max(totalCount, accumulator.length));
          setLoadingProgress({ loaded: accumulator.length, total: Math.max(totalCount, accumulator.length) });
        }

        hasMore = Boolean(data.hasMore) && (batch.length > 0);
        page += 1;
      }

      if (!controller.signal.aborted && accumulator.length > 0) {
        setHasLoadedAll(true);
        writeShipmentsIdbCache(accumulator, Math.max(totalCount, accumulator.length));
        if (!hasActiveFilterRef.current) {
          setShipments(accumulator);
          setLoadingProgress({ loaded: accumulator.length, total: Math.max(totalCount, accumulator.length) });
        }
      }
    } catch {
      // Silent background failure — never disturb active user search or UI
    } finally {
      if (!controller.signal.aborted) {
        setIsLoadingMore(false);
      }
    }
  }, []);

  const fetchInitialPreview = useCallback(async (alsoLoadAuxiliary = false) => {
    fetchAbortRef.current?.abort();
    const controller = new AbortController();
    fetchAbortRef.current = controller;

    setHasLoadedAll(false);
    setError(null);
    setIsLoading(true);
    setIsLoadingMore(false);

    if (alsoLoadAuxiliary) {
      fetchTrackingLinks();
      fetchContainerFleet();
    }

    try {
      const res = await fetch('/api/admin/shipments?compact=true', { signal: controller.signal });
      const data = await safeReadJson(res);
      if (!res.ok) throw new Error(data.error || 'Failed to load shipments preview');
      const rows: any[] = data.shipments || [];
      const totalCount: number = data.total ?? rows.length;
      if (data.watermark) {
        lastWatermarkRef.current = String(data.watermark);
      }
      previewShipmentsRef.current = rows;
      previewTotalRef.current = totalCount;
      setShipments(rows);
      setDbTotalCount(totalCount);
      setLoadingProgress({ loaded: rows.length, total: totalCount });
    } catch (err: any) {
      if (err?.name === 'AbortError') return;
      setError(err.message || 'Error connecting to database');
    } finally {
      isSearchingRef.current = false;
      if (fetchAbortRef.current === controller) {
        setIsLoading(false);
      }
    }
  }, [fetchTrackingLinks, fetchContainerFleet]);

  const fetchFilteredShipments = useCallback(async () => {
    if (hasLoadedAll) return; // All records already in memory; filter locally
    if (!hasActiveServerFilter) {
      fetchAbortRef.current?.abort();
      isSearchingRef.current = false;
      setIsLoading(false);
      setIsLoadingMore(false);
      if (previewShipmentsRef.current.length > 0) {
        setShipments(previewShipmentsRef.current);
        setLoadingProgress({
          loaded: previewShipmentsRef.current.length,
          total: previewTotalRef.current || previewShipmentsRef.current.length,
        });
      } else {
        setShipments([]);
        setLoadingProgress(null);
      }
      return;
    }

    fetchAbortRef.current?.abort();
    const controller = new AbortController();
    fetchAbortRef.current = controller;

    setIsLoading(true);
    setIsLoadingMore(false);
    setError(null);
    isSearchingRef.current = true;

    try {
      const params = new URLSearchParams();
      params.set('compact', 'true');
      params.set('limit', '5000');
      selectedMarkas.forEach((v) => params.append('marka', v));
      selectedMainMarks.forEach((v) => params.append('mainMarka', v));
      selectedSubMarks.forEach((v) => params.append('subMarka', v));
      selectedReceipts.forEach((v) => params.append('receipt', v));
      selectedContainers.forEach((v) => params.append('container', v));
      selectedActualContainers.forEach((v) => params.append('actualContainer', v));
      selectedCarriers.forEach((v) => params.append('carrier', v));
      selectedWarehouseEntries.forEach((v) => params.append('warehouseEntry', v));
      if (globalSearch.trim()) params.set('search', globalSearch.trim());

      const res = await fetch(`/api/admin/shipments?${params.toString()}`, {
        signal: controller.signal,
      });
      const data = await safeReadJson(res);
      if (!res.ok) throw new Error(data.error || 'Failed to load matching shipments');

      const matched: any[] = data.shipments || [];
      setShipments(matched);
      setLoadingProgress({ loaded: matched.length, total: matched.length });
    } catch (err: any) {
      if (err?.name === 'AbortError') return;
      setError(err.message || 'Error fetching filtered shipments');
    } finally {
      isSearchingRef.current = false;
      if (fetchAbortRef.current === controller) {
        setIsLoading(false);
      }
    }
  }, [
    hasLoadedAll,
    hasActiveServerFilter,
    selectedMarkas,
    selectedMainMarks,
    selectedSubMarks,
    selectedReceipts,
    selectedContainers,
    selectedActualContainers,
    selectedCarriers,
    selectedWarehouseEntries,
    globalSearch,
  ]);

  const fetchAllShipments = useCallback(async (alsoLoadAuxiliary = false, forceFresh = false) => {
    fetchAbortRef.current?.abort();
    const controller = new AbortController();
    fetchAbortRef.current = controller;

    setHasLoadedAll(true);
    setError(null);

    // 1. Instant Stale-While-Revalidate from IndexedDB (<50ms) unless user explicitly clicked Refresh
    let hadCachedSnapshot = false;
    if (!forceFresh) {
      const cached = await readShipmentsIdbCache();
      if (!controller.signal.aborted && cached && Array.isArray(cached.shipments) && cached.shipments.length > 0) {
        hadCachedSnapshot = true;
        setShipments(cached.shipments);
        setDbTotalCount(cached.total || cached.shipments.length);
        setLoadingProgress({ loaded: cached.shipments.length, total: cached.total || cached.shipments.length });
        setIsLoading(false);
        setIsLoadingMore(true);
        if (alsoLoadAuxiliary) {
          fetchTrackingLinks();
          fetchContainerFleet();
        }
      }
    }

    if (!hadCachedSnapshot) {
      setIsLoading(true);
      setIsLoadingMore(false);
      setLoadingProgress(null);
    }

    try {
      const freshParam = forceFresh ? '&fresh=1' : '';
      // Chunk 1: small fast compact page (250 rows) so first-visit table renders immediately
      const firstLimit = hadCachedSnapshot ? 2000 : 250;
      const firstRes = await fetch(
        `/api/admin/shipments?all=true&compact=true&page=1&limit=${firstLimit}${freshParam}`,
        { signal: controller.signal }
      );
      const firstData = await safeReadJson(firstRes);
      if (!firstRes.ok) throw new Error(firstData.error || 'Failed to load shipments data');

      const firstBatch: any[] = firstData.shipments || [];
      const totalCount: number = firstData.total ?? firstBatch.length;
      if (firstData.watermark) {
        lastWatermarkRef.current = String(firstData.watermark);
      }
      setDbTotalCount(totalCount);
      const accumulator: any[] = [...firstBatch];

      if (!hadCachedSnapshot) {
        setShipments(firstBatch);
        setLoadingProgress({ loaded: firstBatch.length, total: totalCount });
        setIsLoading(false);
        if (alsoLoadAuxiliary) {
          fetchTrackingLinks();
          fetchContainerFleet();
        }
      }

      // Stream remaining records using keyset cursor (beforeId) or page fallback + compact=true
      let nextBeforeId: string | null = firstData.nextBeforeId || null;
      let nextPage = Number(firstData.page || 1) + 1;
      let hasMore = Boolean(firstData.hasMore && (nextBeforeId || firstBatch.length > 0));
      const chunkLimit = 2000;

      if (hasMore) {
        setIsLoadingMore(true);
      }

      while (hasMore && !controller.signal.aborted) {
        const cursorQuery = nextBeforeId
          ? `skipCount=1&beforeId=${encodeURIComponent(nextBeforeId)}&limit=${chunkLimit}`
          : `skipCount=1&page=${nextPage}&limit=${chunkLimit}`;
        const res = await fetch(
          `/api/admin/shipments?all=true&compact=true&${cursorQuery}`,
          { signal: controller.signal }
        );
        const data = await safeReadJson(res);
        if (!res.ok) throw new Error(data.error || 'Failed while loading remaining shipments');

        const batch: any[] = data.shipments || [];
        if (batch.length === 0) break;

        const seen = new Set(accumulator.map((item) => item._id));
        let addedCount = 0;
        for (const item of batch) {
          if (!seen.has(item._id)) {
            seen.add(item._id);
            accumulator.push(item);
            addedCount++;
          }
        }

        if (!hadCachedSnapshot) {
          setShipments([...accumulator]);
          setLoadingProgress({ loaded: Math.min(accumulator.length, totalCount), total: totalCount });
        }

        nextBeforeId = data.nextBeforeId || null;
        nextPage += 1;
        hasMore = Boolean(data.hasMore && addedCount > 0);
      }

      if (!controller.signal.aborted) {
        if (hadCachedSnapshot) {
          setShipments(accumulator);
        }
        setLoadingProgress({ loaded: accumulator.length, total: Math.max(totalCount, accumulator.length) });
        writeShipmentsIdbCache(accumulator, Math.max(totalCount, accumulator.length));
      }
    } catch (err: any) {
      if (err?.name === 'AbortError') return;
      if (!hadCachedSnapshot) {
        setHasLoadedAll(false);
        setError(err.message || 'Error connecting to database');
      }
    } finally {
      if (fetchAbortRef.current === controller) {
        setIsLoading(false);
        setIsLoadingMore(false);
      }
    }
  }, [fetchTrackingLinks, fetchContainerFleet]);

  const handleRefreshChinaStock = useCallback(
    async (explicitReceipts?: string[]) => {
      if (isSyncingChinaStock) return;
      setIsSyncingChinaStock(true);
      try {
        let targetReceipts: string[] = [];
        if (Array.isArray(explicitReceipts) && explicitReceipts.length > 0) {
          targetReceipts = explicitReceipts;
        } else if (selectedReceiptIds.size > 0) {
          targetReceipts = shipments
            .filter((s) => selectedReceiptIds.has(s._id) && s.receipt)
            .map((s) => String(s.receipt).trim());
        } else if (selectedReceipts.size > 0) {
          targetReceipts = Array.from(selectedReceipts);
        } else if (globalSearch.trim() && /^[A-Za-z0-9_-]{4,24}$/.test(globalSearch.trim())) {
          const qLower = globalSearch.trim().toLowerCase();
          const matchedFromLoaded = shipments
            .filter(
              (s) =>
                String(s.receipt || '').toLowerCase().includes(qLower) ||
                String(s.mainMarka || '').toLowerCase().includes(qLower) ||
                String(s.subMarka || '').toLowerCase().includes(qLower)
            )
            .map((s) => String(s.receipt || '').trim())
            .filter(Boolean);
          targetReceipts =
            matchedFromLoaded.length > 0 && matchedFromLoaded.length <= 25
              ? matchedFromLoaded
              : [globalSearch.trim()];
        }

        const uniqueTargetReceipts = Array.from(new Set(targetReceipts.filter(Boolean))).slice(0, 25);
        const bodyPayload =
          uniqueTargetReceipts.length > 0
            ? { action: 'fetch_receipts_batch', receipts: uniqueTargetReceipts, warehouse: 'ALL' }
            : { mode: 'sync', warehouse: 'ALL', daysBack: 3 };

        const res = await fetch('/api/warehouse/china-sync', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(bodyPayload),
        });
        const data = await safeReadJson(res);
        if (!res.ok) {
          throw new Error(data.error || 'Failed to sync stock from China Warehouse portal');
        }

        await fetchAllShipments(false, true);
        if (uniqueTargetReceipts.length > 0) {
          showTrackingToast(
            `✅ Synced ${data.totalFetched ?? uniqueTargetReceipts.length} warehouse record(s) from China Portal ➔ DB!`
          );
        } else {
          showTrackingToast(
            `✅ China Stock refreshed to DB (${data.totalInserted || 0} new, ${data.totalUpdated || 0} updated across RS-21/AS-14/YW-55/KS-29)!`
          );
        }
      } catch (err: any) {
        showTrackingToast(`⚠️ China Stock Sync: ${err?.message || 'Unable to reach portal'}`);
      } finally {
        setIsSyncingChinaStock(false);
      }
    },
    [
      isSyncingChinaStock,
      selectedReceiptIds,
      shipments,
      selectedReceipts,
      globalSearch,
      fetchAllShipments,
    ]
  );

  const isLoadingRef = useRef(false);
  const isLoadingMoreRef = useRef(false);
  const hasLoadedAllRef = useRef(false);
  useEffect(() => { isLoadingRef.current = isLoading; }, [isLoading]);
  useEffect(() => { isLoadingMoreRef.current = isLoadingMore; }, [isLoadingMore]);
  useEffect(() => { hasLoadedAllRef.current = hasLoadedAll; }, [hasLoadedAll]);

  // Auth verification: fast immediate boot loading unified Shipment + WarehouseReceipt records (<150ms first page + background stream)
  useEffect(() => {
    let active = true;
    verifyOrRestoreAuthSession()
      .then((data) => {
        if (data?.authenticated && active) {
          setIsAuthenticated(true);
          setUserRole((data.role as 'admin' | 'staff' | 'developer') || 'staff');
          fetchInitialPreview(false);
          fetchTrackingLinks();
          fetchContainerFleet();
        } else if (active) {
          router.push('/admin/login');
        }
      })
      .catch(() => router.push('/admin/login'));

    return () => {
      active = false;
    };
  }, [router, fetchInitialPreview, fetchTrackingLinks, fetchContainerFleet]);

  useEffect(() => {
    return () => {
      fetchAbortRef.current?.abort();
      bgAbortRef.current?.abort();
    };
  }, []);

  // Live PostgreSQL Watermark Auto-Sync: immediately reflects any new/updated WarehouseReceipt or Shipment in Employee View
  useEffect(() => {
    if (!isAuthenticated) return;
    let checking = false;
    const checkDbWatermark = async () => {
      if (checking || isLoadingRef.current || isLoadingMoreRef.current) return;
      checking = true;
      try {
        const res = await fetch('/api/admin/shipments?summary=true');
        if (!res.ok) return;
        const data = await res.json();
        if (typeof data?.total === 'number') {
          setDbTotalCount(data.total);
        }
        if (data?.watermark && lastWatermarkRef.current && String(data.watermark) !== lastWatermarkRef.current) {
          lastWatermarkRef.current = String(data.watermark);
          if (hasLoadedAllRef.current) {
            fetchAllShipments(false, true);
          }
        } else if (data?.watermark && !lastWatermarkRef.current) {
          lastWatermarkRef.current = String(data.watermark);
        }
      } catch {
        // silent background check
      } finally {
        checking = false;
      }
    };
    const interval = setInterval(checkDbWatermark, 15000);
    const onFocus = () => {
      checkDbWatermark();
    };
    window.addEventListener('focus', onFocus);
    return () => {
      clearInterval(interval);
      window.removeEventListener('focus', onFocus);
    };
  }, [isAuthenticated, fetchAllShipments]);

  const hasActiveLocalOnlyFilter = useMemo(() => {
    return Boolean(
      viewMode !== 'all' ||
        selectedStatuses.size > 0 ||
        selectedTurnaroundStatuses.size > 0 ||
        selectedCommodities.size > 0 ||
        selectedTrackingFilters.size > 0 ||
        selectedRowMarks.size > 0 ||
        receiptDateFrom ||
        receiptDateTo ||
        etaFrom ||
        etaTo
    );
  }, [
    viewMode,
    selectedStatuses,
    selectedTurnaroundStatuses,
    selectedCommodities,
    selectedTrackingFilters,
    selectedRowMarks,
    receiptDateFrom,
    receiptDateTo,
    etaFrom,
    etaTo,
  ]);

  // Trigger on-demand server query whenever user selects Marka, Receipt, Container, or types in Search
  useEffect(() => {
    if (!isAuthenticated || hasLoadedAll) return;
    if (!hasActiveServerFilter && !didHaveServerFilterRef.current) return;
    didHaveServerFilterRef.current = hasActiveServerFilter;
    const delay = globalSearch.trim() ? 250 : 80;
    const timer = setTimeout(() => {
      fetchFilteredShipments();
    }, delay);
    return () => clearTimeout(timer);
  }, [isAuthenticated, hasLoadedAll, hasActiveServerFilter, fetchFilteredShipments, globalSearch]);

  // If user activates a stage tab or local filter while only preview rows are loaded, load full fleet smoothly
  useEffect(() => {
    if (isAuthenticated && !hasLoadedAll && !hasActiveServerFilter && hasActiveLocalOnlyFilter) {
      fetchAllShipments(false, false);
    }
  }, [isAuthenticated, hasLoadedAll, hasActiveServerFilter, hasActiveLocalOnlyFilter, fetchAllShipments]);

  // Derive counts & unique values for Excel dropdowns
  const uniqueReceipts = useMemo(() => [...new Set(shipments.map((s) => s.receipt).filter(Boolean))].sort(), [shipments]);
  const uniqueContainers = useMemo(() => [...new Set(shipments.map((s) => s.container).filter(Boolean))].sort(), [shipments]);
  const uniqueActualContainers = useMemo(() => [...new Set(shipments.map((s) => s.containerNumber).filter(Boolean))].sort(), [shipments]);
  const uniqueCarriers = useMemo(() => [...new Set(shipments.map((s) => s.shippingLine).filter(Boolean))].sort(), [shipments]);
  const uniqueCommodities = useMemo(() => [...new Set(shipments.map((s) => translateCached(s.english || s.commodity)).filter(Boolean))].sort(), [shipments]);
  const uniqueMainMarks = useMemo(() => [...new Set(shipments.map((s) => s.mainMarka).filter(Boolean))].sort(), [shipments]);
  const uniqueSubMarks = useMemo(() => [...new Set(shipments.map((s) => s.subMarka).filter(Boolean))].sort(), [shipments]);
  const uniqueStatuses = useMemo(() => [...new Set(shipments.map((s) => s.status).filter(Boolean))].sort(), [shipments]);
  const uniqueWarehouseEntries = useMemo(() => [...new Set(shipments.map((s) => s.warehouseEntry).filter(Boolean))].sort(), [shipments]);
  const uniqueTrackingFilterOptions = useMemo(() => {
    const set = new Set<string>();
    set.add('Already Linked');
    set.add('Not Linked');
    trackingTokensList.forEach((t) => {
      if (t.name && t.name.trim()) set.add(t.name.trim());
      else if (t.token) set.add(t.token);
    });
    return Array.from(set);
  }, [trackingTokensList]);

  // Container lookup map for synchronizing delivery & ETA status across shipments
  const containerFleetMap = useMemo(() => {
    const map = new Map<string, any>();
    for (const c of containerFleet) {
      if (c.container) {
        map.set(String(c.container).toUpperCase().trim(), c);
      }
    }
    return map;
  }, [containerFleet]);

  // Customer-friendly delivery calculation (NO "Late" text shown to customers!)
  const getDeliveryInfo = useCallback(
    (item: any) => {
      const containerKey = String(item.container || '').toUpperCase().trim();
      const cFleet = containerFleetMap.get(containerKey);

      const isDelivered = Boolean(
        item.isDelivered ||
          cFleet?.isDelivered ||
          (item.deliveryDate && item.deliveryDate.trim() && item.deliveryDate !== '—' && item.deliveryDate !== 'N/A' && item.deliveryDate !== 'In Transit') ||
          (cFleet?.deliveryDate && cFleet?.deliveryDate.trim() && cFleet?.deliveryDate !== '—' && cFleet?.deliveryDate !== 'N/A' && cFleet?.deliveryDate !== 'In Transit') ||
          (item.status && item.status.toLowerCase().trim() === 'delivered') ||
          (cFleet?.status && cFleet?.status.toLowerCase().trim() === 'delivered')
      );

      const targetDateStr = item.eta || cFleet?.eta || item.destinationDate || cFleet?.destinationDate;
      const daysRemaining = getDaysRemainingCached(targetDateStr);

      if (isDelivered) {
        return {
          daysRemaining,
          isDelivered: true,
          category: 'delivered',
          label: '✓ Delivered',
          badgeClass: 'bg-emerald-100 text-emerald-800 border-emerald-300 font-bold',
        };
      }

      if (daysRemaining === null || daysRemaining === undefined) {
        return {
          daysRemaining: null,
          isDelivered: false,
          category: 'pending',
          label: '⏳ In Transit',
          badgeClass: 'bg-slate-100 text-slate-700 border-slate-200 font-medium',
        };
      }

      // Customer-friendly calculation: Direct ETA - TODAY countdown! (NO "container late" shown)
      if (daysRemaining < 0) {
        return {
          daysRemaining,
          isDelivered: false,
          category: 'arriving-soon',
          label: '⚡ Arriving Soon',
          badgeClass: 'bg-amber-100 text-amber-900 border-amber-300 font-bold',
        };
      }

      if (daysRemaining === 0) {
        return {
          daysRemaining: 0,
          isDelivered: false,
          category: 'within-2-days',
          label: '⚡ Today (0 Days)',
          badgeClass: 'bg-amber-100 text-amber-900 border-amber-300 font-bold',
        };
      }

      if (daysRemaining === 1) {
        return {
          daysRemaining: 1,
          isDelivered: false,
          category: 'within-2-days',
          label: '⚡ 1 Day (Tomorrow)',
          badgeClass: 'bg-amber-100 text-amber-900 border-amber-300 font-bold',
        };
      }

      return {
        daysRemaining,
        isDelivered: false,
        category: daysRemaining <= 7 ? '2-to-7-days' : daysRemaining <= 15 ? '7-to-15-days' : 'more-than-15-days',
        label: `🚢 ${daysRemaining} Days`,
        badgeClass: daysRemaining <= 7 ? 'bg-blue-100 text-blue-900 border-blue-300 font-bold' : daysRemaining <= 15 ? 'bg-indigo-100 text-indigo-900 border-indigo-300 font-bold' : 'bg-purple-100 text-purple-900 border-purple-300 font-bold',
      };
    },
    [containerFleetMap]
  );

  // Dynamic Fleet Delivery Counts for List-by-List View Tabs
  const deliveryCounts = useMemo(() => {
    let within2Days = 0;
    let twoToSeven = 0;
    let sevenToFifteen = 0;
    let moreThanFifteen = 0;
    let arrivingSoon = 0;
    let delivered = 0;
    const all = shipments.length;

    shipments.forEach((s) => {
      const info = getDeliveryInfo(s);
      if (info.isDelivered) delivered++;
      else if (info.category === 'within-2-days') within2Days++;
      else if (info.category === '2-to-7-days') twoToSeven++;
      else if (info.category === '7-to-15-days') sevenToFifteen++;
      else if (info.category === 'more-than-15-days') moreThanFifteen++;
      else if (info.category === 'arriving-soon') arrivingSoon++;
    });

    return { all, within2Days, twoToSeven, sevenToFifteen, moreThanFifteen, arrivingSoon, delivered };
  }, [shipments, getDeliveryInfo]);

  // Turnaround categories (customer-friendly, zero late text)
  const turnaroundOptions = [
    'Container Delivered',
    'In 1 to 2 Days',
    'In 2 to 7 Days',
    'In 7 to 15 Days',
    'More Than 15 Days',
    'Arriving Soon',
    'In Transit',
  ];
  const rowMarkOptions = ['★ Primary Mark', '◆ Sub-Mark', 'Unmarked'];

  // Counts for each column
  const mainMarkCounts = useMemo(() => {
    const c: Record<string, number> = {};
    shipments.forEach((s) => {
      const k = s.mainMarka || '';
      if (k) c[k] = (c[k] || 0) + 1;
    });
    return c;
  }, [shipments]);

  const subMarkCounts = useMemo(() => {
    const c: Record<string, number> = {};
    shipments.forEach((s) => {
      const k = s.subMarka || '';
      if (k) c[k] = (c[k] || 0) + 1;
    });
    return c;
  }, [shipments]);

  const carrierCounts = useMemo(() => {
    const c: Record<string, number> = {};
    shipments.forEach((s) => {
      const k = s.shippingLine || '';
      if (k) c[k] = (c[k] || 0) + 1;
    });
    return c;
  }, [shipments]);

  const statusCounts = useMemo(() => {
    const c: Record<string, number> = {};
    shipments.forEach((s) => {
      const k = s.status || '';
      if (k) c[k] = (c[k] || 0) + 1;
    });
    return c;
  }, [shipments]);

  // Counts and multi-container detection for duplicate receipts
  const receiptCounts = useMemo(() => {
    const c: Record<string, number> = {};
    shipments.forEach((s) => {
      const k = s.receipt || '';
      if (k) c[k] = (c[k] || 0) + 1;
    });
    return c;
  }, [shipments]);

  const receiptContainers = useMemo(() => {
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

  // Master Filter Engine
  const filteredShipments = useMemo(() => {
    const q = globalSearch.trim().toLowerCase();

    return shipments.filter((item) => {
      const deliveryInfo = getDeliveryInfo(item);

      // 1. Customer-Friendly View Mode (ETA Buckets & Delivered)
      if (viewMode !== 'all') {
        if (viewMode === 'delivered' && !deliveryInfo.isDelivered) return false;
        if (viewMode === 'within-2-days' && deliveryInfo.category !== 'within-2-days') return false;
        if (viewMode === '2-to-7-days' && deliveryInfo.category !== '2-to-7-days') return false;
        if (viewMode === '7-to-15-days' && deliveryInfo.category !== '7-to-15-days') return false;
        if (viewMode === 'more-than-15-days' && deliveryInfo.category !== 'more-than-15-days') return false;
        if (viewMode === 'arriving-soon' && deliveryInfo.category !== 'arriving-soon') return false;
      }

      // 2. Receipt No Filter
      if (selectedReceipts.size > 0 && !selectedReceipts.has(item.receipt)) return false;

      // 3. Container Alias / Carrier Container Filter
      if (
        selectedContainers.size > 0 &&
        !selectedContainers.has(item.container) &&
        !selectedContainers.has(item.containerNumber)
      ) {
        return false;
      }

      // 4. Actual Container Filter
      if (selectedActualContainers.size > 0 && !selectedActualContainers.has(item.containerNumber)) return false;

      // 5. Shipping Line Filter
      if (selectedCarriers.size > 0 && !selectedCarriers.has(item.shippingLine)) return false;

      // 6. Commodity Filter
      const commodityName = translateCached(item.english || item.commodity || '');
      if (selectedCommodities.size > 0 && !selectedCommodities.has(commodityName)) return false;

      // 7. Unified Marka Filter (matches Main Marka OR Sub Marka)
      if (selectedMarkas.size > 0) {
        const mHit = Boolean(item.mainMarka && selectedMarkas.has(item.mainMarka));
        const sHit = Boolean(item.subMarka && selectedMarkas.has(item.subMarka));
        if (!mHit && !sHit) return false;
      }

      // 7b. Main Mark Filter (dedicated selectable list)
      if (selectedMainMarks.size > 0 && (!item.mainMarka || !selectedMainMarks.has(item.mainMarka))) return false;

      // 8. Sub Mark Filter (dedicated selectable list)
      if (selectedSubMarks.size > 0 && (!item.subMarka || !selectedSubMarks.has(item.subMarka))) return false;

      // 9. Status Filter
      if (selectedStatuses.size > 0 && !selectedStatuses.has(item.status)) return false;

      // 10. Warehouse Entry Filter
      if (selectedWarehouseEntries.size > 0 && !selectedWarehouseEntries.has(item.warehouseEntry)) return false;

      // 10b. Public Tracking Link Filter (Already Linked / Not Linked / Specific Link Name)
      if (selectedTrackingFilters.size > 0) {
        const links = linkedReceiptsMap.get((item.receipt || '').toLowerCase().trim()) || [];
        const isLinked = links.length > 0;
        const linkNames = links.map(l => l.name || l.token);
        const matchesAny =
          (selectedTrackingFilters.has('Already Linked') && isLinked) ||
          (selectedTrackingFilters.has('Not Linked') && !isLinked) ||
          linkNames.some(name => selectedTrackingFilters.has(name));
        if (!matchesAny) return false;
      }

      // 11. Row Mark Filter
      const curRowMark = rowMarks[item._id] || 'none';
      if (selectedRowMarks.size > 0) {
        let label = 'Unmarked';
        if (curRowMark === 'bold') label = '★ Primary Mark';
        else if (curRowMark === 'sub') label = '◆ Sub-Mark';
        if (!selectedRowMarks.has(label)) return false;
      }

      // 12. Turnaround / Delivery Status Dropdown Filter
      if (selectedTurnaroundStatuses.size > 0) {
        let catName = 'In Transit';
        if (deliveryInfo.isDelivered) catName = 'Container Delivered';
        else if (deliveryInfo.category === 'within-2-days') catName = 'In 1 to 2 Days';
        else if (deliveryInfo.category === '2-to-7-days') catName = 'In 2 to 7 Days';
        else if (deliveryInfo.category === '7-to-15-days') catName = 'In 7 to 15 Days';
        else if (deliveryInfo.category === 'more-than-15-days') catName = 'More Than 15 Days';
        else if (deliveryInfo.category === 'arriving-soon') catName = 'Arriving Soon';
        if (!selectedTurnaroundStatuses.has(catName)) return false;
      }

      // 13. Receipt Date Range Filter
      if (receiptDateFrom || receiptDateTo) {
        const rDate = parseReceiptDate(item.date) || (item.uploadedAt ? new Date(item.uploadedAt) : null);
        if (!rDate) return false;
        if (receiptDateFrom && rDate < new Date(receiptDateFrom)) return false;
        if (receiptDateTo && rDate > new Date(receiptDateTo + 'T23:59:59')) return false;
      }

      // 14. ETA Date Range Filter
      if (etaFrom || etaTo) {
        const etaDate = item.eta && item.eta !== 'N/A' ? new Date(item.eta) : null;
        if (!etaDate || isNaN(etaDate.getTime())) return false;
        if (etaFrom && etaDate < new Date(etaFrom)) return false;
        if (etaTo && etaDate > new Date(etaTo + 'T23:59:59')) return false;
      }

      // 15. Global Search across all fields
      if (q) {
        const fields = [
          item.receipt,
          item.container,
          item.containerNumber,
          item.shippingLine,
          item.commodity,
          item.english,
          item.status,
          item.eta,
          item.date,
          item.warehouseEntry,
          item.stockstatus,
          item.mainMarka,
          item.subMarka,
        ].map((f) => (f || '').toLowerCase());
        if (!fields.some((f) => f.includes(q))) return false;
      }

      return true;
    });
  }, [
    shipments,
    viewMode,
    globalSearch,
    selectedReceipts,
    selectedContainers,
    selectedActualContainers,
    selectedCarriers,
    selectedCommodities,
    selectedMarkas,
    selectedMainMarks,
    selectedSubMarks,
    selectedStatuses,
    selectedWarehouseEntries,
    selectedTrackingFilters,
    linkedReceiptsMap,
    selectedRowMarks,
    selectedTurnaroundStatuses,
    receiptDateFrom,
    receiptDateTo,
    etaFrom,
    etaTo,
    rowMarks,
    getDeliveryInfo,
  ]);

  const totalTablePages = useMemo(() => {
    if (pageSize <= 0) return 1;
    return Math.max(1, Math.ceil(filteredShipments.length / pageSize));
  }, [filteredShipments.length, pageSize]);

  const paginatedShipments = useMemo(() => {
    if (pageSize <= 0) return filteredShipments;
    const safePage = Math.min(currentPage, totalTablePages);
    const start = (safePage - 1) * pageSize;
    return filteredShipments.slice(start, start + pageSize);
  }, [filteredShipments, currentPage, pageSize, totalTablePages]);

  useEffect(() => {
    setCurrentPage(1);
  }, [
    viewMode,
    globalSearch,
    selectedReceipts,
    selectedContainers,
    selectedActualContainers,
    selectedCarriers,
    selectedCommodities,
    selectedMarkas,
    selectedMainMarks,
    selectedSubMarks,
    selectedStatuses,
    selectedWarehouseEntries,
    selectedTrackingFilters,
    selectedRowMarks,
    selectedTurnaroundStatuses,
    receiptDateFrom,
    receiptDateTo,
    etaFrom,
    etaTo,
    pageSize,
  ]);

  // Mark row helper
  const cycleRowMark = useCallback((id: string) => {
    setRowMarks((prev) => {
      const cur = prev[id] || 'none';
      const next: MarkType = cur === 'none' ? 'bold' : cur === 'bold' ? 'sub' : 'none';
      return { ...prev, [id]: next };
    });
  }, []);

  // Active filter count
  const activeFilterCount = useMemo(() => {
    let c = 0;
    if (globalSearch) c++;
    if (selectedMarkas.size > 0) c++;
    if (selectedReceipts.size > 0) c++;
    if (selectedContainers.size > 0) c++;
    if (selectedActualContainers.size > 0) c++;
    if (selectedCarriers.size > 0) c++;
    if (selectedCommodities.size > 0) c++;
    if (selectedMainMarks.size > 0) c++;
    if (selectedSubMarks.size > 0) c++;
    if (selectedStatuses.size > 0) c++;
    if (selectedWarehouseEntries.size > 0) c++;
    if (selectedTrackingFilters.size > 0) c++;
    if (selectedRowMarks.size > 0) c++;
    if (selectedTurnaroundStatuses.size > 0) c++;
    if (receiptDateFrom || receiptDateTo) c++;
    if (etaFrom || etaTo) c++;
    if (viewMode !== 'all') c++;
    return c;
  }, [
    globalSearch,
    selectedMarkas,
    selectedReceipts,
    selectedContainers,
    selectedActualContainers,
    selectedCarriers,
    selectedCommodities,
    selectedMainMarks,
    selectedSubMarks,
    selectedStatuses,
    selectedWarehouseEntries,
    selectedTrackingFilters,
    selectedRowMarks,
    selectedTurnaroundStatuses,
    receiptDateFrom,
    receiptDateTo,
    etaFrom,
    etaTo,
    viewMode,
  ]);

  const resetFilters = () => {
    setGlobalSearch('');
    setSelectedMarkas(new Set());
    setSelectedReceipts(new Set());
    setSelectedContainers(new Set());
    setSelectedActualContainers(new Set());
    setSelectedCarriers(new Set());
    setSelectedCommodities(new Set());
    setSelectedMainMarks(new Set());
    setSelectedSubMarks(new Set());
    setSelectedStatuses(new Set());
    setSelectedWarehouseEntries(new Set());
    setSelectedTrackingFilters(new Set());
    setSelectedRowMarks(new Set());
    setSelectedTurnaroundStatuses(new Set());
    setReceiptDateFrom('');
    setReceiptDateTo('');
    setEtaFrom('');
    setEtaTo('');
    setViewMode('all');
    if (!hasLoadedAll) {
      didHaveServerFilterRef.current = false;
      setShipments(previewShipmentsRef.current);
    }
  };

  // Mark stats
  const boldCount = useMemo(() => Object.values(rowMarks).filter((m) => m === 'bold').length, [rowMarks]);
  const subCount = useMemo(() => Object.values(rowMarks).filter((m) => m === 'sub').length, [rowMarks]);

  // --- EXPORTS WITH NEW FIELDS (Receipt Date, Days to Deliver, Marks) ---
  const getExportRows = () =>
    filteredShipments.map((s) => {
      const deliveryInfo = getDeliveryInfo(s);
      const row: Record<string, any> = {};
      if (showMarks) row['Mark'] = rowMarks[s._id] === 'bold' ? '★ Primary' : rowMarks[s._id] === 'sub' ? '◆ Sub-Mark' : '';
      if (showUnifiedMarka) {
        row['Marka'] = [s.mainMarka, s.subMarka].filter(Boolean).join(' / ');
      }
      if (showMainMark) row['Main Mark'] = s.mainMarka || '';
      if (showSubMark) row['Sub Mark'] = s.subMarka || '';
      if (showReceiptNo) row['Receipt No'] = s.receipt || '';
      if (showTrackingLink) {
        const links = linkedReceiptsMap.get((s.receipt || '').toLowerCase().trim()) || [];
        row['Public Tracking Link'] = links.length > 0 ? `Already Linked: ${links.map(l => l.name || l.token).join(', ')}` : 'Not Linked';
      }
      if (showContainer) row['Container Alias'] = s.container || '';
      if (showActualContainer) {
        row['Actual Container No'] = s.containerNumber || '';
        row['BL No'] = s.blNumber || '';
      }
      if (showShippingLine) row['Shipping Line'] = s.shippingLine || '';
      if (showCommodity) {
        row['Commodity (English)'] = translateCached(s.english || s.commodity || '');
        row['Commodity (Chinese)'] = s.commodity || '';
      }
      if (showCargoMetrics) {
        row['Cartons (CTN)'] = s.quantity ?? '';
        row['Weight (KGS)'] = s.weight ?? '';
        row['Volume (CBM)'] = s.volume ?? '';
      }
      if (showReceiptDate) row['Receipt Date'] = s.date || 'N/A';
      if (showEtaDate) row['ETA Date'] = s.eta || '';
      if (showDaysToDeliver) row['Days to Deliver'] = deliveryInfo.label;
      if (showStatus) row['Status'] = s.status || '';
      if (showDestination) row['Destination'] = s.shippedTo || 'India Port';
      if (showSource) row['Warehouse Entry (Source)'] = s.warehouseEntry || '';
      return row;
    });

  const exportToCSV = () => {
    if (!filteredShipments.length) return;
    const rows = getExportRows();
    const headers = Object.keys(rows[0]);
    const csvContent =
      '\uFEFF' +
      [
        headers.join(','),
        ...rows.map((row) =>
          headers
            .map((field) => {
              const val = row[field] ?? '';
              const escaped = String(val).replace(/"/g, '""');
              return `"${escaped}"`;
            })
            .join(',')
        ),
      ].join('\r\n');

    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    const link = document.createElement('a');
    link.href = URL.createObjectURL(blob);
    link.download = `USI_Cargo_Master_${new Date().toISOString().slice(0, 10)}.csv`;
    link.click();
  };

  const exportToExcel = () => {
    if (!filteredShipments.length) return;
    const rows = getExportRows();
    const ws = XLSX.utils.json_to_sheet(rows);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'Cargo Data');
    const colWidths = Object.keys(rows[0]).map((k) => ({ wch: Math.max(k.length + 4, 16) }));
    ws['!cols'] = colWidths;
    XLSX.writeFile(wb, `USI_Cargo_${new Date().toISOString().slice(0, 10)}.xlsx`);
  };

  const exportToJPG = async () => {
    if (!tableRef.current || !filteredShipments.length) return;
    setIsExportingJpg(true);
    try {
      const url = await toJpeg(tableRef.current, { quality: 0.95, backgroundColor: '#ffffff', cacheBust: true });
      const a = document.createElement('a');
      a.download = `USI_Cargo_${new Date().toISOString().slice(0, 10)}.jpg`;
      a.href = url;
      a.click();
    } catch (err: any) {
      alert(`JPG Export Failed: ${err.message}`);
    } finally {
      setIsExportingJpg(false);
    }
  };

  const exportToPDF = () => {
    if (!filteredShipments.length) return;
    try {
      const doc = new jsPDF({ orientation: 'landscape', unit: 'mm', format: 'a4' });
      doc.setFontSize(14);
      doc.text('US INTERNATIONAL LOGISTICS - Cargo Master Table', 14, 15);
      doc.setFontSize(8);
      doc.setTextColor(100);
      doc.text(
        `Date: ${new Date().toLocaleDateString()}   |   Records: ${filteredShipments.length}`,
        190,
        14
      );

      const headers: string[] = [];
      if (showMarks) headers.push('Mark');
      if (showUnifiedMarka) headers.push('Marka');
      if (showMainMark) headers.push('Main Mark');
      if (showSubMark) headers.push('Sub Mark');
      if (showReceiptNo) headers.push('Receipt No');
      if (showTrackingLink) headers.push('Public Link');
      if (showContainer) headers.push('Container');
      if (showActualContainer) headers.push('Actual Container');
      if (showShippingLine) headers.push('Line');
      if (showCommodity) headers.push('Commodity');
      if (showCargoMetrics) headers.push('CTN', 'Weight (KGS)', 'CBM');
      if (showReceiptDate) headers.push('Receipt Date');
      if (showEtaDate) headers.push('ETA Date');
      if (showDaysToDeliver) headers.push('Days to Deliver');
      if (showStatus) headers.push('Status');
      if (showDestination) headers.push('Destination');
      if (showSource) headers.push('Source');

      const body = filteredShipments.map((s) => {
        const mark = rowMarks[s._id] === 'bold' ? '★' : rowMarks[s._id] === 'sub' ? '◆' : '';
        const deliveryInfo = getDeliveryInfo(s);
        const row: string[] = [];
        if (showMarks) row.push(mark);
        if (showUnifiedMarka) row.push([s.mainMarka, s.subMarka].filter(Boolean).join(' / ') || '-');
        if (showMainMark) row.push(s.mainMarka || '-');
        if (showSubMark) row.push(s.subMarka || '-');
        if (showReceiptNo) row.push(s.receipt || '');
        if (showTrackingLink) {
          const links = linkedReceiptsMap.get((s.receipt || '').toLowerCase().trim()) || [];
          row.push(links.length > 0 ? `Linked: ${links[0].name}` : 'Not Linked');
        }
        if (showContainer) row.push(s.container || '');
        if (showActualContainer) row.push(s.containerNumber || '-');
        if (showShippingLine) row.push(s.shippingLine || '-');
        if (showCommodity) row.push(translateCached(s.english || s.commodity || ''));
        if (showCargoMetrics) {
          row.push(
            s.quantity ? `${s.quantity} CTN` : '-',
            s.weight ? `${s.weight} KGS` : '-',
            s.volume ? `${s.volume} CBM` : '-'
          );
        }
        if (showReceiptDate) row.push(s.date || '-');
        if (showEtaDate) row.push(s.eta || 'Pending');
        if (showDaysToDeliver) row.push(deliveryInfo.label);
        if (showStatus) row.push(s.status || 'In Transit');
        if (showDestination) row.push(s.shippedTo || 'India Port');
        if (showSource) row.push(s.warehouseEntry || '-');
        return row;
      });

      autoTable(doc, {
        head: [headers],
        body,
        startY: 26,
        theme: 'grid',
        headStyles: { fillColor: [11, 25, 44], textColor: [255, 255, 255], fontStyle: 'bold', fontSize: 8 },
        styles: { fontSize: 7, cellPadding: 2 },
        alternateRowStyles: { fillColor: [248, 250, 252] },
        didParseCell: (data) => {
          if (data.section === 'body') {
            const rowIdx = data.row.index;
            const s = filteredShipments[rowIdx];
            if (s && rowMarks[s._id] === 'bold') {
              data.cell.styles.fillColor = [255, 251, 235]; // amber-50
              data.cell.styles.fontStyle = 'bold';
            } else if (s && rowMarks[s._id] === 'sub') {
              data.cell.styles.fillColor = [239, 246, 255]; // blue-50
            }
          }
        },
      });

      doc.save(`USI_Cargo_Report_${new Date().toISOString().slice(0, 10)}.pdf`);
    } catch (err: any) {
      alert(`PDF Error: ${err.message}`);
    }
  };

  const handleLogout = async () => {
    try {
      await fetch('/api/auth/logout', { method: 'POST' });
    } catch {}
    try {
      await clearMobileSession();
    } catch {}
    window.location.href = '/admin/login?logged_out=true';
  };

  if (isAuthenticated === null) {
    return (
      <div className="min-h-screen bg-slate-50 flex items-center justify-center">
        <div className="flex items-center space-x-3">
          <div className="w-5 h-5 border-2 border-red-600 border-t-transparent rounded-full animate-spin"></div>
          <span className="text-sm font-semibold text-slate-700">Verifying Employee Session...</span>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-slate-100 font-sans text-slate-900">
      {/* ── NAVBAR ── */}
      <header className="bg-white border-b border-slate-200 sticky top-0 z-40 shadow-sm">
        <div className="max-w-screen-2xl mx-auto px-3 sm:px-6 lg:px-8 py-2.5 sm:py-0 min-h-16 flex flex-wrap items-center justify-between gap-2.5">
          <div className="flex items-center space-x-2.5 sm:space-x-3">
            <div className="w-8 h-8 sm:w-9 sm:h-9 bg-blue-600 rounded-xl flex items-center justify-center text-white shadow-md shrink-0">
              <LayoutGrid className="w-4 h-4 sm:w-5 sm:h-5 text-white" />
            </div>
            <div>
              <div className="flex items-center space-x-1.5 sm:space-x-2">
                <span className="font-black text-sm sm:text-base text-slate-950 tracking-tight">US INTERNATIONAL</span>
                <span className="font-black text-sm sm:text-base text-blue-600 tracking-tight">LOGISTICS</span>
                <span className="text-[9px] sm:text-[10px] font-extrabold text-blue-700 bg-blue-50 px-2 py-0.5 rounded-full border border-blue-200 uppercase">
                  Staff
                </span>
              </div>
              <p className="text-[10px] sm:text-[11px] text-slate-500 font-semibold hidden sm:block">
                Cargo Manifest Database &amp; Container Directory (Read-Only)
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-1.5 sm:gap-2">
            {(boldCount > 0 || subCount > 0) && (
              <div className="hidden md:flex items-center space-x-2 text-xs font-bold">
                {boldCount > 0 && (
                  <span className="flex items-center space-x-1 px-2.5 py-1 bg-amber-50 border border-amber-300 text-amber-900 rounded-lg">
                    <Star className="w-3.5 h-3.5 fill-amber-500 text-amber-500" />
                    <span>{boldCount} primary</span>
                  </span>
                )}
                {subCount > 0 && (
                  <span className="flex items-center space-x-1 px-2.5 py-1 bg-blue-50 border border-blue-300 text-blue-900 rounded-lg">
                    <Bookmark className="w-3.5 h-3.5 fill-blue-500 text-blue-500" />
                    <span>{subCount} sub-mark</span>
                  </span>
                )}
              </div>
            )}

            <Link
              href="/biller"
              className="px-2.5 sm:px-3.5 py-1.5 sm:py-2 rounded-xl bg-amber-50 hover:bg-amber-100 text-amber-900 border border-amber-300 text-xs font-bold transition flex items-center space-x-1"
            >
              <span>Biller</span>
            </Link>

            <Link
              href="/dispatcher"
              className="px-2.5 sm:px-3.5 py-1.5 sm:py-2 rounded-xl bg-emerald-50 hover:bg-emerald-100 text-emerald-900 border border-emerald-300 text-xs font-bold transition flex items-center space-x-1"
            >
              <span>Dispatcher</span>
            </Link>

            <Link
              href="/operations"
              className="px-2.5 sm:px-3.5 py-1.5 sm:py-2 rounded-xl bg-orange-50 hover:bg-orange-100 text-orange-900 border border-orange-300 text-xs font-bold transition flex items-center space-x-1"
            >
              <span>Operations</span>
            </Link>

            <Link href="/exception-report" className="px-2.5 sm:px-3.5 py-1.5 sm:py-2 rounded-xl bg-rose-50 hover:bg-rose-100 text-rose-900 border border-rose-300 text-xs font-bold transition flex items-center space-x-1">
              <AlertTriangle className="w-3.5 h-3.5 text-rose-600" />
              <span>Exception Report</span>
            </Link>

            {userRole === 'admin' && (
              <Link
                href="/admin"
                className="px-2.5 sm:px-3.5 py-1.5 sm:py-2 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold transition shadow-sm"
              >
                Super Admin
              </Link>
            )}
            {userRole === 'developer' && (
              <Link
                href="/admin/visitors"
                className="px-2.5 sm:px-3.5 py-1.5 sm:py-2 rounded-xl bg-cyan-50 hover:bg-cyan-100 text-cyan-900 border border-cyan-300 text-xs font-bold transition flex items-center space-x-1"
              >
                <span>Visitor Logs</span>
              </Link>
            )}
            <button
              onClick={() => setShowTranslatorModal(true)}
              className="px-2.5 sm:px-3.5 py-1.5 sm:py-2 rounded-xl bg-indigo-50 hover:bg-indigo-100 text-indigo-900 border border-indigo-200 text-xs font-bold transition flex items-center space-x-1.5 shadow-sm"
              title="Live Google Translate"
            >
              <Languages className="w-3.5 h-3.5 text-indigo-600" />
              <span>Google Translate</span>
            </button>
            <Link
              href="/"
              className="px-2.5 sm:px-3.5 py-1.5 sm:py-2 rounded-xl border border-slate-200 hover:bg-slate-50 text-slate-700 text-xs font-bold transition hidden xs:inline-flex"
            >
              Public Tracker
            </Link>
            <Link
              href="/whatsapp"
              className="px-2.5 sm:px-3.5 py-1.5 sm:py-2 rounded-xl border border-emerald-300 bg-emerald-50 hover:bg-emerald-100 text-emerald-800 text-xs font-bold transition flex items-center space-x-1"
              title="Private Employee WhatsApp QR Loading & Auto-Reply ML Portal"
            >
              <MessageSquare className="w-3.5 h-3.5 text-emerald-600" />
              <span>WhatsApp QR</span>
            </Link>
            <Link
              href="/eway"
              className="px-2.5 sm:px-3.5 py-1.5 sm:py-2 rounded-xl border border-amber-300 bg-amber-50 hover:bg-amber-100 text-amber-800 text-xs font-bold transition flex items-center space-x-1"
              title="Mobile E-Way Bill Portal (JSON Upload, Test, Extend, Cancel)"
            >
              <Truck className="w-3.5 h-3.5 text-amber-600" />
              <span>E-Way</span>
            </Link>
            <button
              onClick={() => setShowPasswordModal(true)}
              className="px-2.5 sm:px-3.5 py-1.5 sm:py-2 rounded-xl border border-amber-200 hover:bg-amber-50 text-amber-700 text-xs font-bold transition flex items-center space-x-1"
              title="Change Password"
            >
              <Key className="w-3.5 h-3.5 text-amber-600" />
              <span>Password</span>
            </button>
            <button
              onClick={handleLogout}
              className="p-1.5 sm:p-2 rounded-xl border border-slate-200 hover:bg-red-50 text-slate-500 hover:text-red-600 transition"
              title="Sign Out"
            >
              <LogOut className="w-4 h-4" />
            </button>
          </div>
        </div>
      </header>

      <div className="max-w-screen-2xl mx-auto px-4 sm:px-6 lg:px-8 py-6 space-y-4">
        {/* ── EMPLOYEE NAVIGATION MENU BAR (Responsive Grid) ── */}
        <div className="bg-white p-2.5 rounded-2xl border border-slate-200 shadow-sm flex flex-col lg:flex-row lg:items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-1.5 sm:gap-2">
            <button
              type="button"
              onClick={() => setActiveEmployeeTab('shipments')}
              className={`px-3.5 py-2 rounded-xl text-xs font-bold transition flex items-center space-x-2 ${
                activeEmployeeTab === 'shipments'
                  ? 'bg-blue-600 text-white shadow-sm'
                  : 'bg-slate-50 hover:bg-slate-100 text-slate-700 border border-slate-200'
              }`}
            >
              <FileSpreadsheet className="w-4 h-4 shrink-0" />
              <span>Cargo Shipments</span>
              <span className={`px-1.5 py-0.5 rounded-full text-[10px] font-black ${
                activeEmployeeTab === 'shipments' ? 'bg-blue-700 text-white' : 'bg-slate-200 text-slate-700'
              }`}>
                {filteredShipments.length}
              </span>
            </button>

            <button
              type="button"
              onClick={() => setActiveEmployeeTab('loader-hub')}
              className={`px-3.5 py-2 rounded-xl text-xs font-bold transition flex items-center space-x-2 ${
                activeEmployeeTab === 'loader-hub'
                  ? 'bg-blue-600 text-white shadow-sm'
                  : 'bg-slate-50 hover:bg-slate-100 text-slate-700 border border-slate-200'
              }`}
            >
              <Warehouse className="w-4 h-4 shrink-0 text-amber-500" />
              <span>China WH &amp; Plans</span>
              <span className="px-1.5 py-0.5 rounded-full text-[10px] font-black bg-amber-100 text-amber-900 border border-amber-300">
                Excel Downloads
              </span>
            </button>

            <button
              type="button"
              onClick={() => {
                setActiveEmployeeTab('containers');
                fetchContainerFleet();
              }}
              className={`px-3.5 py-2 rounded-xl text-xs font-bold transition flex items-center space-x-2 ${
                activeEmployeeTab === 'containers'
                  ? 'bg-blue-600 text-white shadow-sm'
                  : 'bg-slate-50 hover:bg-slate-100 text-slate-700 border border-slate-200'
              }`}
            >
              <Box className="w-4 h-4 shrink-0 text-blue-500" />
              <span>Container Fleet</span>
              {containerFleet.length > 0 && (
                <span className={`px-1.5 py-0.5 rounded-full text-[10px] font-black ${
                  activeEmployeeTab === 'containers' ? 'bg-blue-700 text-white' : 'bg-slate-200 text-slate-700'
                }`}>
                  {containerFleet.length}
                </span>
              )}
            </button>

            <button
              type="button"
              onClick={() => setActiveEmployeeTab('shipping-lines')}
              className={`px-3.5 py-2 rounded-xl text-xs font-bold transition flex items-center space-x-2 ${
                activeEmployeeTab === 'shipping-lines'
                  ? 'bg-blue-600 text-white shadow-sm'
                  : 'bg-slate-50 hover:bg-slate-100 text-slate-700 border border-slate-200'
              }`}
            >
              <Anchor className="w-4 h-4 shrink-0 text-indigo-500" />
              <span>Shipping Lines</span>
            </button>

            <button
              type="button"
              onClick={() => setActiveEmployeeTab('notifications')}
              className={`px-3.5 py-2 rounded-xl text-xs font-bold transition flex items-center space-x-2 ${
                activeEmployeeTab === 'notifications'
                  ? 'bg-blue-600 text-white shadow-sm'
                  : 'bg-slate-50 hover:bg-slate-100 text-slate-700 border border-slate-200'
              }`}
            >
              <MessageSquare className="w-4 h-4 shrink-0 text-emerald-500" />
              <span>Party Messages</span>
            </button>

            <Link
              href="/admin/tracking-links"
              className="px-3.5 py-2 rounded-xl text-xs font-bold transition flex items-center space-x-2 bg-purple-50 hover:bg-purple-100 text-purple-900 border border-purple-200"
              title="View and Manage Public Tracking Links"
            >
              <Link2 className="w-4 h-4 shrink-0 text-purple-600" />
              <span>Tracking Links Hub</span>
              {trackingTokensList.length > 0 && (
                <span className="px-1.5 py-0.5 rounded-full text-[10px] font-black bg-purple-200 text-purple-800">
                  {trackingTokensList.length}
                </span>
              )}
            </Link>
          </div>

          <div className="flex items-center space-x-2 text-xs text-slate-500 font-medium px-2 shrink-0">
            <ShieldCheck className="w-4 h-4 text-emerald-600 shrink-0" />
            <span>Staff Portal (Read-Only) &bull; Downloads Enabled</span>
          </div>
        </div>

        {/* ── TAB 1: CARGO SHIPMENTS TABLE & FILTERS ── */}
        {activeEmployeeTab === 'shipments' && (
          <div className="space-y-4 animate-fadeIn">
            {/* ── PRIMARY VIEW MODE TABS: CUSTOMER-FRIENDLY DELIVERY STAGES (List-by-List View) ── */}
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 bg-white p-2.5 rounded-2xl border border-slate-200 shadow-sm">
              <div className="flex items-center gap-1.5 overflow-x-auto pb-1 sm:pb-0 no-scrollbar w-full sm:w-auto">
                <button
                  type="button"
                  onClick={() => setViewMode('all')}
                  className={`px-3 py-1.5 rounded-xl text-xs font-bold transition flex items-center space-x-1.5 ${
                    viewMode === 'all'
                      ? 'bg-slate-900 text-white shadow-sm'
                      : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
                  }`}
                >
                  <Box className="w-3.5 h-3.5" />
                  <span>All Shipments</span>
                  <span className={`px-1.5 py-0.5 rounded-full text-[10px] font-black ${
                    viewMode === 'all' ? 'bg-white text-slate-900' : 'bg-slate-200 text-slate-700'
                  }`}>
                    {deliveryCounts.all}
                  </span>
                </button>

                <button
                  type="button"
                  onClick={() => setViewMode('within-2-days')}
                  className={`px-3 py-1.5 rounded-xl text-xs font-bold transition flex items-center space-x-1.5 ${
                    viewMode === 'within-2-days'
                      ? 'bg-amber-600 text-white shadow-sm'
                      : 'bg-amber-50 text-amber-900 border border-amber-200 hover:bg-amber-100'
                  }`}
                >
                  <span>⚡ 1 to 2 Days</span>
                  <span className={`px-1.5 py-0.5 rounded-full text-[10px] font-black ${
                    viewMode === 'within-2-days' ? 'bg-white text-amber-800' : 'bg-amber-200 text-amber-900'
                  }`}>
                    {deliveryCounts.within2Days}
                  </span>
                </button>

                <button
                  type="button"
                  onClick={() => setViewMode('2-to-7-days')}
                  className={`px-3 py-1.5 rounded-xl text-xs font-bold transition flex items-center space-x-1.5 ${
                    viewMode === '2-to-7-days'
                      ? 'bg-blue-600 text-white shadow-sm'
                      : 'bg-blue-50 text-blue-900 border border-blue-200 hover:bg-blue-100'
                  }`}
                >
                  <span>🚢 2 to 7 Days</span>
                  <span className={`px-1.5 py-0.5 rounded-full text-[10px] font-black ${
                    viewMode === '2-to-7-days' ? 'bg-white text-blue-800' : 'bg-blue-200 text-blue-900'
                  }`}>
                    {deliveryCounts.twoToSeven}
                  </span>
                </button>

                <button
                  type="button"
                  onClick={() => setViewMode('7-to-15-days')}
                  className={`px-3 py-1.5 rounded-xl text-xs font-bold transition flex items-center space-x-1.5 ${
                    viewMode === '7-to-15-days'
                      ? 'bg-indigo-600 text-white shadow-sm'
                      : 'bg-indigo-50 text-indigo-900 border border-indigo-200 hover:bg-indigo-100'
                  }`}
                >
                  <span>🌊 7 to 15 Days</span>
                  <span className={`px-1.5 py-0.5 rounded-full text-[10px] font-black ${
                    viewMode === '7-to-15-days' ? 'bg-white text-indigo-800' : 'bg-indigo-200 text-indigo-900'
                  }`}>
                    {deliveryCounts.sevenToFifteen}
                  </span>
                </button>

                <button
                  type="button"
                  onClick={() => setViewMode('more-than-15-days')}
                  className={`px-3 py-1.5 rounded-xl text-xs font-bold transition flex items-center space-x-1.5 ${
                    viewMode === 'more-than-15-days'
                      ? 'bg-purple-600 text-white shadow-sm'
                      : 'bg-purple-50 text-purple-900 border border-purple-200 hover:bg-purple-100'
                  }`}
                >
                  <span>🌐 &gt; 15 Days</span>
                  <span className={`px-1.5 py-0.5 rounded-full text-[10px] font-black ${
                    viewMode === 'more-than-15-days' ? 'bg-white text-purple-800' : 'bg-purple-200 text-purple-900'
                  }`}>
                    {deliveryCounts.moreThanFifteen}
                  </span>
                </button>

                <button
                  type="button"
                  onClick={() => setViewMode('arriving-soon')}
                  className={`px-3 py-1.5 rounded-xl text-xs font-bold transition flex items-center space-x-1.5 ${
                    viewMode === 'arriving-soon'
                      ? 'bg-orange-600 text-white shadow-sm'
                      : 'bg-orange-50 text-orange-900 border border-orange-200 hover:bg-orange-100'
                  }`}
                >
                  <span>⚡ Arriving Soon</span>
                  <span className={`px-1.5 py-0.5 rounded-full text-[10px] font-black ${
                    viewMode === 'arriving-soon' ? 'bg-white text-orange-800' : 'bg-orange-200 text-orange-900'
                  }`}>
                    {deliveryCounts.arrivingSoon}
                  </span>
                </button>

                <button
                  type="button"
                  onClick={() => setViewMode('delivered')}
                  className={`px-3 py-1.5 rounded-xl text-xs font-bold transition flex items-center space-x-1.5 ${
                    viewMode === 'delivered'
                      ? 'bg-emerald-600 text-white shadow-sm'
                      : 'bg-emerald-50 text-emerald-900 border border-emerald-200 hover:bg-emerald-100'
                  }`}
                >
                  <span>✓ Delivered</span>
                  <span className={`px-1.5 py-0.5 rounded-full text-[10px] font-black ${
                    viewMode === 'delivered' ? 'bg-white text-emerald-800' : 'bg-emerald-200 text-emerald-900'
                  }`}>
                    {deliveryCounts.delivered}
                  </span>
                </button>
              </div>

          <div className="flex items-center space-x-2 text-xs">
            <span className="text-slate-500 font-semibold">
              Showing <strong className="text-slate-900 font-bold">{filteredShipments.length}</strong> of {shipments.length} records
            </span>
            {activeFilterCount > 0 && (
              <button
                onClick={resetFilters}
                className="text-xs font-bold text-red-600 hover:underline flex items-center space-x-1"
              >
                <X className="w-3.5 h-3.5" />
                <span>Reset All ({activeFilterCount})</span>
              </button>
            )}
          </div>
        </div>

        {/* ── TOOLBAR & DEDICATED SELECTABLE LISTS CARD ── */}
        <div className="bg-white border border-slate-200 rounded-2xl shadow-sm">
          {/* Top Actions Row */}
          <div className="flex flex-wrap items-center justify-between gap-3 p-4 border-b border-slate-100">
            {/* Global Search */}
            <div className="flex-1 min-w-[280px] max-w-md relative">
              <Search className="absolute left-3.5 top-1/2 -translate-y-1/2 w-4 h-4 text-slate-400" />
              <input
                type="text"
                value={globalSearch}
                onChange={(e) => setGlobalSearch(e.target.value)}
                placeholder="Global search — Receipt, Container, Carrier, Commodity..."
                className="w-full pl-10 pr-9 py-2 rounded-xl border border-slate-200 text-xs font-medium text-slate-800 bg-slate-50 focus:bg-white focus:outline-none focus:border-red-500 focus:ring-2 focus:ring-red-100"
              />
              {globalSearch && (
                <button
                  onClick={() => setGlobalSearch('')}
                  className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>

            {/* Export & Utility Buttons */}
            <div className="flex flex-wrap items-center gap-2">
              <button
                onClick={exportToCSV}
                className="inline-flex items-center space-x-1.5 px-3 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-xs transition shadow-sm"
              >
                <FileText className="w-3.5 h-3.5" />
                <span>CSV</span>
              </button>
              <button
                onClick={exportToExcel}
                className="inline-flex items-center space-x-1.5 px-3 py-2 rounded-xl bg-green-700 hover:bg-green-800 text-white font-bold text-xs transition shadow-sm"
              >
                <FileSpreadsheet className="w-3.5 h-3.5" />
                <span>Excel</span>
              </button>
              <button
                onClick={exportToPDF}
                className="inline-flex items-center space-x-1.5 px-3 py-2 rounded-xl bg-red-600 hover:bg-red-700 text-white font-bold text-xs transition shadow-sm"
              >
                <FileType className="w-3.5 h-3.5" />
                <span>PDF</span>
              </button>
              <button
                onClick={exportToJPG}
                disabled={isExportingJpg}
                className="inline-flex items-center space-x-1.5 px-3 py-2 rounded-xl bg-violet-600 hover:bg-violet-700 text-white font-bold text-xs transition shadow-sm disabled:opacity-50"
              >
                {isExportingJpg ? (
                  <div className="w-3.5 h-3.5 border-2 border-white border-t-transparent rounded-full animate-spin" />
                ) : (
                  <ImageIcon className="w-3.5 h-3.5" />
                )}
                <span>JPG</span>
              </button>

              <div className="h-5 border-l border-slate-200" />

              <button
                onClick={() => setActiveFilterPanel((v) => !v)}
                className={`inline-flex items-center space-x-1.5 px-3 py-2 rounded-xl font-bold text-xs transition border ${
                  activeFilterPanel
                    ? 'bg-blue-50 border-blue-300 text-blue-700'
                    : 'bg-white border-slate-200 text-slate-600 hover:bg-slate-50'
                }`}
              >
                <SlidersHorizontal className="w-3.5 h-3.5" />
                <span>Filter Panel</span>
                {activeFilterCount > 0 && (
                  <span className="w-4 h-4 rounded-full bg-blue-600 text-white text-[9px] flex items-center justify-center font-black">
                    {activeFilterCount}
                  </span>
                )}
              </button>

              <button
                type="button"
                onClick={() => handleRefreshChinaStock()}
                disabled={isSyncingChinaStock}
                className="inline-flex items-center space-x-1.5 px-3 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-xs transition shadow-sm disabled:opacity-60 cursor-pointer"
                title="Manually sync live Stock Status from Chinese Warehouse System (RS-21, AS-14, YW-55, KS-29) directly into MongoDB"
              >
                <RefreshCcw className={`w-3.5 h-3.5 ${isSyncingChinaStock ? 'animate-spin' : ''}`} />
                <span>{isSyncingChinaStock ? 'Syncing China ➔ DB...' : 'Refresh Stock (China ➔ DB)'}</span>
              </button>

              {!hasLoadedAll && (
                <button
                  type="button"
                  onClick={() => fetchAllShipments(false, false)}
                  disabled={isLoading}
                  className="inline-flex items-center space-x-1.5 px-3 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 text-white font-bold text-xs transition shadow-sm disabled:opacity-50"
                  title="Load all cargo records into memory"
                >
                  <Box className="w-3.5 h-3.5 text-amber-400" />
                  <span>Load All{dbTotalCount ? ` (${dbTotalCount})` : ''}</span>
                </button>
              )}

              <button
                onClick={() => (hasLoadedAll ? fetchAllShipments(false, true) : hasActiveServerFilter ? fetchFilteredShipments() : fetchInitialSummary())}
                disabled={isLoading}
                className="p-2 rounded-xl border border-slate-200 hover:bg-slate-100 text-slate-600 transition"
                title="Refresh Records"
              >
                <RefreshCcw className={`w-4 h-4 ${isLoading || isLoadingMore ? 'animate-spin' : ''}`} />
              </button>
            </div>
          </div>

          {/* DEDICATED ON-DEMAND SEARCH & MULTI-SELECT FILTER FIELDS (MARKA, RECEIPT NO, CONTAINER NO) */}
          {activeFilterPanel && (
            <div className="p-4 space-y-4 bg-slate-50/50 rounded-b-2xl border-t border-slate-100">
              <div className="text-[11px] font-black uppercase tracking-wider text-slate-500 flex flex-wrap items-center justify-between gap-2">
                <span>Smart On-Demand Search Filters (Marka, Receipt No, Container No)</span>
                <span className="text-[10px] text-slate-400 font-normal">
                  Type to get live suggestions — tick 1 or more values to load matching data &amp; ETA plans instantly
                </span>
              </div>

              {/* Primary 3 Live Search-Select Fields */}
              <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                {/* 1. Unified Marka (Main + Sub) Live Search & Multi-Select */}
                <div>
                  <label className="block text-[10px] font-black uppercase tracking-wider text-amber-700 mb-1">
                    ★ Marka (Main / Sub Marka)
                  </label>
                  <AsyncSearchSelectFilter
                    label="Marka"
                    placeholder="Type Marka e.g. ECG..."
                    suggestType="marka"
                    selected={selectedMarkas}
                    onChange={setSelectedMarkas}
                    accent="amber"
                  />
                </div>

                {/* 2. Receipt No Live Search & Multi-Select */}
                <div>
                  <label className="block text-[10px] font-black uppercase tracking-wider text-blue-700 mb-1">
                    Receipt No
                  </label>
                  <AsyncSearchSelectFilter
                    label="Receipt No"
                    placeholder="Type Receipt No..."
                    suggestType="receipt"
                    selected={selectedReceipts}
                    onChange={setSelectedReceipts}
                    accent="blue"
                  />
                </div>

                {/* 3. Container No Live Search & Multi-Select */}
                <div>
                  <label className="block text-[10px] font-black uppercase tracking-wider text-emerald-700 mb-1">
                    Container No (Alias / Carrier)
                  </label>
                  <AsyncSearchSelectFilter
                    label="Container"
                    placeholder="Type Container No e.g. USI / MSCU..."
                    suggestType="container"
                    selected={selectedContainers}
                    onChange={setSelectedContainers}
                    accent="emerald"
                  />
                </div>
              </div>

              {/* Secondary Filter Dropdowns (for loaded records or combined filtering) */}
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 pt-2 border-t border-slate-200/70">
                <div>
                  <label className="block text-[10px] font-black uppercase tracking-wider text-amber-700 mb-1">
                    Main Mark (Loaded)
                  </label>
                  <MultiSelectDropdown
                    label="Main Marks"
                    options={uniqueMainMarks}
                    selected={selectedMainMarks}
                    onChange={setSelectedMainMarks}
                    counts={mainMarkCounts}
                  />
                </div>

                <div>
                  <label className="block text-[10px] font-black uppercase tracking-wider text-blue-700 mb-1">
                    Sub Mark (Loaded)
                  </label>
                  <MultiSelectDropdown
                    label="Sub Marks"
                    options={uniqueSubMarks}
                    selected={selectedSubMarks}
                    onChange={setSelectedSubMarks}
                    counts={subMarkCounts}
                  />
                </div>

                {showShippingLine && (
                  <div>
                    <label className="block text-[10px] font-black uppercase tracking-wider text-slate-600 mb-1">
                      Shipping Line List
                    </label>
                    <MultiSelectDropdown
                      label="Lines"
                      options={uniqueCarriers}
                      selected={selectedCarriers}
                      onChange={setSelectedCarriers}
                      counts={carrierCounts}
                    />
                  </div>
                )}

                <div>
                  <label className="block text-[10px] font-black uppercase tracking-wider text-slate-600 mb-1">
                    Status List
                  </label>
                  <MultiSelectDropdown
                    label="Statuses"
                    options={uniqueStatuses}
                    selected={selectedStatuses}
                    onChange={setSelectedStatuses}
                    counts={statusCounts}
                  />
                </div>
              </div>

              {/* Date Ranges & Turnaround Filter Row */}
              <div className="grid grid-cols-1 md:grid-cols-3 gap-4 pt-2 border-t border-slate-200">
                {/* Receipt Date Range Filter (Date of Receipt in DB) */}
                <div className="space-y-1">
                  <div className="flex items-center justify-between">
                    <label className="text-[10px] font-black uppercase tracking-wider text-slate-600">
                      Receipt Date Range (Date in DB)
                    </label>
                    {(receiptDateFrom || receiptDateTo) && (
                      <button
                        onClick={() => { setReceiptDateFrom(''); setReceiptDateTo(''); }}
                        className="text-[10px] text-red-500 font-bold hover:underline"
                      >
                        Clear
                      </button>
                    )}
                  </div>
                  <div className="flex items-center space-x-1.5">
                    <input
                      type="date"
                      value={receiptDateFrom}
                      onChange={(e) => setReceiptDateFrom(e.target.value)}
                      className="px-2.5 py-1.5 rounded-lg border border-slate-200 text-xs bg-white text-slate-800 focus:outline-none focus:border-red-500 w-full"
                      title="Receipt Date From"
                    />
                    <span className="text-slate-400 text-xs">→</span>
                    <input
                      type="date"
                      value={receiptDateTo}
                      onChange={(e) => setReceiptDateTo(e.target.value)}
                      className="px-2.5 py-1.5 rounded-lg border border-slate-200 text-xs bg-white text-slate-800 focus:outline-none focus:border-red-500 w-full"
                      title="Receipt Date To"
                    />
                  </div>
                </div>

                {/* ETA Date Range Filter */}
                <div className="space-y-1">
                  <div className="flex items-center justify-between">
                    <label className="text-[10px] font-black uppercase tracking-wider text-slate-600">
                      ETA Arrival Date Range
                    </label>
                    {(etaFrom || etaTo) && (
                      <button
                        onClick={() => { setEtaFrom(''); setEtaTo(''); }}
                        className="text-[10px] text-red-500 font-bold hover:underline"
                      >
                        Clear
                      </button>
                    )}
                  </div>
                  <div className="flex items-center space-x-1.5">
                    <input
                      type="date"
                      value={etaFrom}
                      onChange={(e) => setEtaFrom(e.target.value)}
                      className="px-2.5 py-1.5 rounded-lg border border-slate-200 text-xs bg-white text-slate-800 focus:outline-none focus:border-red-500 w-full"
                      title="ETA From"
                    />
                    <span className="text-slate-400 text-xs">→</span>
                    <input
                      type="date"
                      value={etaTo}
                      onChange={(e) => setEtaTo(e.target.value)}
                      className="px-2.5 py-1.5 rounded-lg border border-slate-200 text-xs bg-white text-slate-800 focus:outline-none focus:border-red-500 w-full"
                      title="ETA To"
                    />
                  </div>
                </div>

                {/* Turnaround / Delivery Status */}
                <div className="space-y-1">
                  <label className="block text-[10px] font-black uppercase tracking-wider text-slate-600">
                    Turnaround Status (Delivery Days)
                  </label>
                  <MultiSelectDropdown
                    label="Turnaround"
                    options={turnaroundOptions}
                    selected={selectedTurnaroundStatuses}
                    onChange={setSelectedTurnaroundStatuses}
                  />
                </div>
              </div>

              {/* Column Visibility & Row Mark Toggles */}
              <div className="flex flex-wrap items-center justify-between gap-4 pt-2 border-t border-slate-200 text-xs">
                <div className="flex flex-wrap items-center gap-3">
                  <div className="w-full flex flex-wrap items-center justify-between gap-2 pb-1 border-b border-slate-200">
                    <div className="flex items-center space-x-2">
                      <span className="font-bold text-slate-700 text-xs flex items-center space-x-1">
                        <SlidersHorizontal className="w-3.5 h-3.5 text-blue-600" />
                        <span>Column Visibility: Show/Hide Any Column</span>
                      </span>
                      <button
                        type="button"
                        onClick={() => {
                          setShowMarks(true);
                          setShowUnifiedMarka(true);
                          setShowMainMark(true);
                          setShowSubMark(true);
                          setShowReceiptNo(true);
                          setShowTrackingLink(true);
                          setShowContainer(true);
                          setShowActualContainer(true);
                          setShowShippingLine(true);
                          setShowCommodity(true);
                          setShowCargoMetrics(true);
                          setShowReceiptDate(true);
                          setShowEtaDate(true);
                          setShowDaysToDeliver(true);
                          setShowStatus(true);
                          setShowDestination(true);
                          setShowSource(true);
                        }}
                        className="px-2.5 py-1 bg-white hover:bg-slate-50 text-blue-600 border border-blue-200 rounded-lg text-xs font-bold transition"
                      >
                        Show All
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setShowMarks(true);
                          setShowUnifiedMarka(true);
                          setShowMainMark(false);
                          setShowSubMark(false);
                          setShowReceiptNo(true);
                          setShowTrackingLink(true);
                          setShowContainer(true);
                          setShowActualContainer(false);
                          setShowShippingLine(false);
                          setShowCommodity(true);
                          setShowCargoMetrics(true);
                          setShowReceiptDate(true);
                          setShowEtaDate(true);
                          setShowDaysToDeliver(true);
                          setShowStatus(false);
                          setShowDestination(false);
                          setShowSource(false);
                        }}
                        className="px-2.5 py-1 bg-white hover:bg-slate-50 text-slate-600 border border-slate-200 rounded-lg text-xs font-bold transition"
                      >
                        Reset Defaults
                      </button>
                    </div>

                    <button
                      type="button"
                      onClick={() => {
                        const isAnyRevealed =
                          showActualContainer ||
                          showShippingLine ||
                          showDestination ||
                          showSource ||
                          showStatus;
                        const next = !isAnyRevealed;
                        setShowActualContainer(next);
                        setShowShippingLine(next);
                        setShowDestination(next);
                        setShowSource(next);
                        setShowStatus(next);
                      }}
                      className={`px-3 py-1 rounded-xl text-xs font-bold transition flex items-center space-x-1.5 border shadow-2xs ${
                        showActualContainer || showShippingLine || showDestination || showSource || showStatus
                          ? 'bg-amber-100 text-amber-950 border-amber-300'
                          : 'bg-slate-900 hover:bg-slate-800 text-white border-slate-950'
                      }`}
                      title="Carrier container, shipping line, destination, source, and current status"
                    >
                      {showActualContainer || showShippingLine || showDestination || showSource || showStatus ? (
                        <>
                          <EyeOff className="w-3.5 h-3.5 text-amber-700" />
                          <span>Hide Logistics (5 Columns)</span>
                        </>
                      ) : (
                        <>
                          <Eye className="w-3.5 h-3.5 text-amber-400" />
                          <span>Quick Reveal Logistics</span>
                        </>
                      )}
                    </button>
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5 pt-1">
                    <label className={`inline-flex items-center space-x-1.5 cursor-pointer px-2.5 py-1 rounded-lg border text-[11px] font-semibold transition select-none ${showMarks ? 'bg-blue-50 text-blue-900 border-blue-200' : 'bg-slate-50 text-slate-400 border-slate-200 line-through opacity-60'}`}>
                      <input type="checkbox" checked={showMarks} onChange={(e) => setShowMarks(e.target.checked)} className="w-3.5 h-3.5 rounded text-blue-600" />
                      <span>Mark (★/◆)</span>
                    </label>
                    <label className={`inline-flex items-center space-x-1.5 cursor-pointer px-2.5 py-1 rounded-lg border text-[11px] font-semibold transition select-none ${showUnifiedMarka ? 'bg-amber-50 text-amber-900 border-amber-300' : 'bg-slate-50 text-slate-400 border-slate-200 line-through opacity-60'}`}>
                      <input type="checkbox" checked={showUnifiedMarka} onChange={(e) => setShowUnifiedMarka(e.target.checked)} className="w-3.5 h-3.5 rounded text-amber-600" />
                      <span>Marka (Main/Sub)</span>
                    </label>
                    <label className={`inline-flex items-center space-x-1.5 cursor-pointer px-2.5 py-1 rounded-lg border text-[11px] font-semibold transition select-none ${showMainMark ? 'bg-blue-50 text-blue-900 border-blue-200' : 'bg-slate-50 text-slate-400 border-slate-200 line-through opacity-60'}`}>
                      <input type="checkbox" checked={showMainMark} onChange={(e) => setShowMainMark(e.target.checked)} className="w-3.5 h-3.5 rounded text-blue-600" />
                      <span>Main Mark</span>
                    </label>
                    <label className={`inline-flex items-center space-x-1.5 cursor-pointer px-2.5 py-1 rounded-lg border text-[11px] font-semibold transition select-none ${showSubMark ? 'bg-blue-50 text-blue-900 border-blue-200' : 'bg-slate-50 text-slate-400 border-slate-200 line-through opacity-60'}`}>
                      <input type="checkbox" checked={showSubMark} onChange={(e) => setShowSubMark(e.target.checked)} className="w-3.5 h-3.5 rounded text-blue-600" />
                      <span>Sub Mark</span>
                    </label>
                    <label className={`inline-flex items-center space-x-1.5 cursor-pointer px-2.5 py-1 rounded-lg border text-[11px] font-semibold transition select-none ${showReceiptNo ? 'bg-blue-50 text-blue-900 border-blue-200' : 'bg-slate-50 text-slate-400 border-slate-200 line-through opacity-60'}`}>
                      <input type="checkbox" checked={showReceiptNo} onChange={(e) => setShowReceiptNo(e.target.checked)} className="w-3.5 h-3.5 rounded text-blue-600" />
                      <span>Receipt No</span>
                    </label>
                    <label className={`inline-flex items-center space-x-1.5 cursor-pointer px-2.5 py-1 rounded-lg border text-[11px] font-semibold transition select-none ${showTrackingLink ? 'bg-blue-50 text-blue-900 border-blue-200' : 'bg-slate-50 text-slate-400 border-slate-200 line-through opacity-60'}`}>
                      <input type="checkbox" checked={showTrackingLink} onChange={(e) => setShowTrackingLink(e.target.checked)} className="w-3.5 h-3.5 rounded text-blue-600" />
                      <span>Public Link</span>
                    </label>
                    <label className={`inline-flex items-center space-x-1.5 cursor-pointer px-2.5 py-1 rounded-lg border text-[11px] font-semibold transition select-none ${showContainer ? 'bg-blue-50 text-blue-900 border-blue-200' : 'bg-slate-50 text-slate-400 border-slate-200 line-through opacity-60'}`}>
                      <input type="checkbox" checked={showContainer} onChange={(e) => setShowContainer(e.target.checked)} className="w-3.5 h-3.5 rounded text-blue-600" />
                      <span>Container Alias</span>
                    </label>
                    <label className={`inline-flex items-center space-x-1.5 cursor-pointer px-2.5 py-1 rounded-lg border text-[11px] font-semibold transition select-none ${showActualContainer ? 'bg-blue-50 text-blue-900 border-blue-200' : 'bg-slate-50 text-slate-400 border-slate-200 line-through opacity-60'}`}>
                      <input type="checkbox" checked={showActualContainer} onChange={(e) => setShowActualContainer(e.target.checked)} className="w-3.5 h-3.5 rounded text-blue-600" />
                      <span>Carrier Container</span>
                    </label>
                    <label className={`inline-flex items-center space-x-1.5 cursor-pointer px-2.5 py-1 rounded-lg border text-[11px] font-semibold transition select-none ${showShippingLine ? 'bg-blue-50 text-blue-900 border-blue-200' : 'bg-slate-50 text-slate-400 border-slate-200 line-through opacity-60'}`}>
                      <input type="checkbox" checked={showShippingLine} onChange={(e) => setShowShippingLine(e.target.checked)} className="w-3.5 h-3.5 rounded text-blue-600" />
                      <span>Shipping Line</span>
                    </label>
                    <label className={`inline-flex items-center space-x-1.5 cursor-pointer px-2.5 py-1 rounded-lg border text-[11px] font-semibold transition select-none ${showCommodity ? 'bg-blue-50 text-blue-900 border-blue-200' : 'bg-slate-50 text-slate-400 border-slate-200 line-through opacity-60'}`}>
                      <input type="checkbox" checked={showCommodity} onChange={(e) => setShowCommodity(e.target.checked)} className="w-3.5 h-3.5 rounded text-blue-600" />
                      <span>Commodity</span>
                    </label>
                    <label className={`inline-flex items-center space-x-1.5 cursor-pointer px-2.5 py-1 rounded-lg border text-[11px] font-semibold transition select-none ${showCargoMetrics ? 'bg-blue-50 text-blue-900 border-blue-200' : 'bg-slate-50 text-slate-400 border-slate-200 line-through opacity-60'}`}>
                      <input type="checkbox" checked={showCargoMetrics} onChange={(e) => setShowCargoMetrics(e.target.checked)} className="w-3.5 h-3.5 rounded text-blue-600" />
                      <span>Cargo (CTN/KGS/CBM)</span>
                    </label>
                    <label className={`inline-flex items-center space-x-1.5 cursor-pointer px-2.5 py-1 rounded-lg border text-[11px] font-semibold transition select-none ${showReceiptDate ? 'bg-blue-50 text-blue-900 border-blue-200' : 'bg-slate-50 text-slate-400 border-slate-200 line-through opacity-60'}`}>
                      <input type="checkbox" checked={showReceiptDate} onChange={(e) => setShowReceiptDate(e.target.checked)} className="w-3.5 h-3.5 rounded text-blue-600" />
                      <span>Receipt Date</span>
                    </label>
                    <label className={`inline-flex items-center space-x-1.5 cursor-pointer px-2.5 py-1 rounded-lg border text-[11px] font-semibold transition select-none ${showEtaDate ? 'bg-blue-50 text-blue-900 border-blue-200' : 'bg-slate-50 text-slate-400 border-slate-200 line-through opacity-60'}`}>
                      <input type="checkbox" checked={showEtaDate} onChange={(e) => setShowEtaDate(e.target.checked)} className="w-3.5 h-3.5 rounded text-blue-600" />
                      <span>ETA Date</span>
                    </label>
                    <label className={`inline-flex items-center space-x-1.5 cursor-pointer px-2.5 py-1 rounded-lg border text-[11px] font-semibold transition select-none ${showDaysToDeliver ? 'bg-blue-50 text-blue-900 border-blue-200' : 'bg-slate-50 text-slate-400 border-slate-200 line-through opacity-60'}`}>
                      <input type="checkbox" checked={showDaysToDeliver} onChange={(e) => setShowDaysToDeliver(e.target.checked)} className="w-3.5 h-3.5 rounded text-blue-600" />
                      <span>Days to Deliver</span>
                    </label>
                    <label className={`inline-flex items-center space-x-1.5 cursor-pointer px-2.5 py-1 rounded-lg border text-[11px] font-semibold transition select-none ${showStatus ? 'bg-blue-50 text-blue-900 border-blue-200' : 'bg-slate-50 text-slate-400 border-slate-200 line-through opacity-60'}`}>
                      <input type="checkbox" checked={showStatus} onChange={(e) => setShowStatus(e.target.checked)} className="w-3.5 h-3.5 rounded text-blue-600" />
                      <span>Status</span>
                    </label>
                    <label className={`inline-flex items-center space-x-1.5 cursor-pointer px-2.5 py-1 rounded-lg border text-[11px] font-semibold transition select-none ${showDestination ? 'bg-blue-50 text-blue-900 border-blue-200' : 'bg-slate-50 text-slate-400 border-slate-200 line-through opacity-60'}`}>
                      <input type="checkbox" checked={showDestination} onChange={(e) => setShowDestination(e.target.checked)} className="w-3.5 h-3.5 rounded text-blue-600" />
                      <span>Destination</span>
                    </label>
                    <label className={`inline-flex items-center space-x-1.5 cursor-pointer px-2.5 py-1 rounded-lg border text-[11px] font-semibold transition select-none ${showSource ? 'bg-blue-50 text-blue-900 border-blue-200' : 'bg-slate-50 text-slate-400 border-slate-200 line-through opacity-60'}`}>
                      <input type="checkbox" checked={showSource} onChange={(e) => setShowSource(e.target.checked)} className="w-3.5 h-3.5 rounded text-blue-600" />
                      <span>Source (Warehouse)</span>
                    </label>
                  </div>
                </div>

                <div className="flex items-center space-x-3">
                  <span className="text-[10px] font-black uppercase tracking-wider text-slate-500">
                    Row Marks:
                  </span>
                  <MultiSelectDropdown
                    label="Row Marks"
                    options={rowMarkOptions}
                    selected={selectedRowMarks}
                    onChange={setSelectedRowMarks}
                  />
                </div>
              </div>
            </div>
          )}
        </div>

        {/* ── ERROR STATE ── */}
        {error && (
          <div className="p-4 rounded-2xl bg-red-50 border border-red-200 text-red-800 text-xs flex items-start space-x-3">
            <AlertTriangle className="w-4 h-4 text-red-500 flex-shrink-0 mt-0.5" />
            <span>{error}</span>
          </div>
        )}

        {/* ── DATA TABLE (WITH EXCEL MULTI-SELECT HEADERS ON ALL COLUMNS) ── */}
        <div ref={tableRef} className="bg-white border border-slate-200 rounded-2xl shadow-sm overflow-hidden">
          {/* Table Header Banner */}
          <div className="px-5 py-3.5 border-b border-slate-200 flex items-center justify-between bg-slate-50 flex-wrap gap-2">
            <div className="flex items-center space-x-2 text-xs font-semibold text-slate-600 flex-wrap gap-1">
              <span className="font-black text-slate-900">US INTERNATIONAL LOGISTICS</span>
              <span className="text-slate-300">|</span>
              <span>Cargo Master Table</span>
              <span className="bg-red-50 text-red-700 px-2.5 py-0.5 rounded-full font-black border border-red-200">
                {filteredShipments.length} records displayed
              </span>
              {isLoadingMore && loadingProgress && (
                <span className="inline-flex items-center space-x-1.5 bg-blue-50 text-blue-700 px-2.5 py-0.5 rounded-full font-bold border border-blue-200 text-[11px]">
                  <span className="w-2.5 h-2.5 border-2 border-blue-600 border-t-transparent rounded-full animate-spin inline-block" />
                  <span>
                    Syncing {loadingProgress.loaded} / {loadingProgress.total}
                  </span>
                </span>
              )}
            </div>

            <div className="flex items-center space-x-2 flex-wrap gap-1.5">
              <ContainerCodeConverterBar
                mode={containerDisplayMode}
                onModeChange={setContainerDisplayMode}
                compact
              />
              <button
                type="button"
                onClick={() => openGenerateLinkModal()}
                disabled={isGeneratingLink || filteredShipments.length === 0}
                className="inline-flex items-center space-x-1.5 px-3 py-1.5 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold shadow-sm transition disabled:opacity-50 cursor-pointer"
                title="Generate new tracking link or add filtered cargo records to an existing link"
              >
                <Link2 className="w-3.5 h-3.5" />
                <span>
                  {selectedReceiptIds.size > 0
                    ? `Generate / Add Link (${selectedReceiptIds.size} Selected)`
                    : `Generate / Add Link (${filteredShipments.length})`}
                </span>
              </button>
              <span className="text-[11px] text-slate-400 font-mono hidden sm:inline">{new Date().toLocaleDateString()}</span>
            </div>
          </div>

          {isLoading ? (
            <div className="p-16 text-center space-y-3">
              <div className="w-8 h-8 border-3 border-red-600 border-t-transparent rounded-full animate-spin mx-auto"></div>
              <p className="text-xs font-bold text-slate-600">Loading matching cargo shipments &amp; ETA plans...</p>
            </div>
          ) : !hasLoadedAll && !hasActiveServerFilter && shipments.length === 0 ? (
            <div className="p-14 text-center space-y-3">
              <div className="w-12 h-12 rounded-2xl bg-blue-50 border border-blue-200 flex items-center justify-center mx-auto text-blue-600">
                <Search className="w-6 h-6" />
              </div>
              <p className="text-sm font-black text-slate-900">
                Fast Search-First Mode Ready{dbTotalCount ? ` (${dbTotalCount.toLocaleString()} Records in DB)` : ''}
              </p>
              <p className="text-xs text-slate-500 max-w-lg mx-auto">
                Type in <strong>Marka</strong> (e.g. ECG), <strong>Receipt No</strong>, or <strong>Container No</strong> above and select one or more items to load matching cargo &amp; ETA plans immediately without loading the entire database.
              </p>
              <div className="pt-1 flex items-center justify-center gap-2">
                <button
                  type="button"
                  onClick={() => fetchAllShipments(false, false)}
                  className="px-4 py-2 bg-slate-900 hover:bg-slate-800 text-white rounded-xl text-xs font-bold transition shadow-sm inline-flex items-center space-x-1.5"
                >
                  <Box className="w-3.5 h-3.5 text-amber-400" />
                  <span>Load All Records{dbTotalCount ? ` (${dbTotalCount})` : ''}</span>
                </button>
              </div>
            </div>
          ) : filteredShipments.length === 0 ? (
            <div className="p-16 text-center space-y-3">
              <Box className="w-10 h-10 text-slate-300 mx-auto" />
              <p className="text-sm font-bold text-slate-800">No matching cargo records</p>
              <p className="text-xs text-slate-400">
                Adjust your search parameters or select a different filter tab above.
              </p>
              <button
                onClick={resetFilters}
                className="px-4 py-2 bg-red-600 text-white rounded-xl text-xs font-bold hover:bg-red-700 transition shadow-sm"
              >
                Reset All Filters
              </button>
            </div>
          ) : (
            <div className="overflow-x-auto scrollbar-thin" style={{ WebkitOverflowScrolling: 'touch' }}>
              <table className="w-full text-xs border-collapse">
                <thead>
                  <tr className="bg-slate-100 text-slate-700 text-[10px] font-bold uppercase tracking-wider border-b border-slate-200 select-none">
                    {/* 0. Row Selection for Batch Link Generation */}
                    <th className="py-3 px-2 text-center w-8">
                      <input
                        type="checkbox"
                        checked={filteredShipments.length > 0 && filteredShipments.every(s => selectedReceiptIds.has(s._id))}
                        onChange={(e) => {
                          if (e.target.checked) {
                            setSelectedReceiptIds(new Set(filteredShipments.map(s => s._id)));
                          } else {
                            setSelectedReceiptIds(new Set());
                          }
                        }}
                        className="w-3.5 h-3.5 rounded text-blue-600 cursor-pointer"
                        title="Select/Deselect all filtered records"
                      />
                    </th>

                    {/* 1. Mark */}
                    {showMarks && (
                      <th className="py-3 px-3 text-center w-12">
                        <div className="flex items-center justify-center">
                          <span>Mark</span>
                          <MultiSelectDropdown
                            label="Mark"
                            options={rowMarkOptions}
                            selected={selectedRowMarks}
                            onChange={setSelectedRowMarks}
                            compact
                          />
                        </div>
                      </th>
                    )}

                    {/* 1b. Unified Marka (Main + Sub) */}
                    {showUnifiedMarka && (
                      <th className="py-3 px-3 text-left">
                        <div className="flex items-center space-x-1">
                          <span>★ Marka</span>
                        </div>
                      </th>
                    )}

                    {/* 2. Main Mark */}
                    {showMainMark && (
                      <th className="py-3 px-3 text-left">
                        <div className="flex items-center">
                          <span>★ Main Mark</span>
                          <MultiSelectDropdown
                            label="Main Mark"
                            options={uniqueMainMarks}
                            selected={selectedMainMarks}
                            onChange={setSelectedMainMarks}
                            counts={mainMarkCounts}
                            compact
                          />
                        </div>
                      </th>
                    )}

                    {/* 3. Sub Mark */}
                    {showSubMark && (
                      <th className="py-3 px-3 text-left">
                        <div className="flex items-center">
                          <span>◆ Sub Mark</span>
                          <MultiSelectDropdown
                            label="Sub Mark"
                            options={uniqueSubMarks}
                            selected={selectedSubMarks}
                            onChange={setSelectedSubMarks}
                            counts={subMarkCounts}
                            compact
                          />
                        </div>
                      </th>
                    )}

                    {/* 4. Receipt No */}
                    {showReceiptNo && (
                      <th className="py-3 px-4 text-left">
                        <div className="flex items-center">
                          <span>Receipt No</span>
                          <MultiSelectDropdown
                            label="Receipt"
                            options={uniqueReceipts}
                            selected={selectedReceipts}
                            onChange={setSelectedReceipts}
                            compact
                          />
                        </div>
                      </th>
                    )}

                    {/* 4b. Public Tracking Link */}
                    {showTrackingLink && (
                      <th className="py-3 px-4 text-left">
                        <div className="flex items-center">
                          <span>Public Tracking Link</span>
                          <MultiSelectDropdown
                            label="Tracking Link"
                            options={uniqueTrackingFilterOptions}
                            selected={selectedTrackingFilters}
                            onChange={setSelectedTrackingFilters}
                            compact
                          />
                        </div>
                      </th>
                    )}

                    {/* 5. Container Alias */}
                    {showContainer && (
                      <th className="py-3 px-4 text-left">
                        <div className="flex items-center">
                          <span>Container Alias</span>
                          <MultiSelectDropdown
                            label="Container"
                            options={uniqueContainers}
                            selected={selectedContainers}
                            onChange={setSelectedContainers}
                            compact
                          />
                        </div>
                      </th>
                    )}

                    {/* 6. Actual Carrier Container (Optional) */}
                    {showActualContainer && (
                      <th className="py-3 px-4 text-left">
                        <div className="flex items-center">
                          <span>Actual Container</span>
                          <MultiSelectDropdown
                            label="Actual Container"
                            options={uniqueActualContainers}
                            selected={selectedActualContainers}
                            onChange={setSelectedActualContainers}
                            compact
                          />
                        </div>
                      </th>
                    )}

                    {/* 7. Shipping Line (Optional) */}
                    {showShippingLine && (
                      <th className="py-3 px-4 text-left">
                        <div className="flex items-center">
                          <span>Line</span>
                          <MultiSelectDropdown
                            label="Line"
                            options={uniqueCarriers}
                            selected={selectedCarriers}
                            onChange={setSelectedCarriers}
                            counts={carrierCounts}
                            compact
                          />
                        </div>
                      </th>
                    )}

                    {/* 8. Commodity Description */}
                    {showCommodity && (
                      <th className="py-3 px-4 text-left">
                        <div className="flex items-center">
                          <span>Commodity</span>
                          <MultiSelectDropdown
                            label="Commodity"
                            options={uniqueCommodities}
                            selected={selectedCommodities}
                            onChange={setSelectedCommodities}
                            compact
                          />
                        </div>
                      </th>
                    )}

                    {/* 9. Cartons (CTN) / Weight / Volume */}
                    {showCargoMetrics && <th className="py-3 px-4 text-left">Cartons (CTN) / KGS / CBM</th>}

                    {/* 10. Receipt Date (Date of Receipt in DB) */}
                    {showReceiptDate && (
                      <th className="py-3 px-4 text-left">
                        <div className="flex items-center">
                          <span>Receipt Date</span>
                        </div>
                      </th>
                    )}

                    {/* 11. ETA Arrival Date */}
                    {showEtaDate && (
                      <th className="py-3 px-4 text-left">
                        <div className="flex items-center">
                          <span>ETA Date</span>
                        </div>
                      </th>
                    )}

                    {/* 12. Days to Deliver / Turnaround */}
                    {showDaysToDeliver && (
                      <th className="py-3 px-4 text-left">
                        <div className="flex items-center">
                          <span>Days to Deliver</span>
                          <MultiSelectDropdown
                            label="Turnaround"
                            options={turnaroundOptions}
                            selected={selectedTurnaroundStatuses}
                            onChange={setSelectedTurnaroundStatuses}
                            compact
                          />
                        </div>
                      </th>
                    )}

                    {/* 13. Status */}
                    {showStatus && (
                      <th className="py-3 px-4 text-left">
                        <div className="flex items-center">
                          <span>Status</span>
                          <MultiSelectDropdown
                            label="Status"
                            options={uniqueStatuses}
                            selected={selectedStatuses}
                            onChange={setSelectedStatuses}
                            counts={statusCounts}
                            compact
                          />
                        </div>
                      </th>
                    )}

                    {/* 14. Destination */}
                    {showDestination && (
                      <th className="py-3 px-4 text-left">
                        <div className="flex items-center">
                          <span>Destination</span>
                        </div>
                      </th>
                    )}

                    {/* 15. Warehouse Entry */}
                    {showSource && (
                      <th className="py-3 px-4 text-left">
                        <div className="flex items-center">
                          <span>Warehouse Entry</span>
                          <MultiSelectDropdown
                            label="Warehouse"
                            options={uniqueWarehouseEntries}
                            selected={selectedWarehouseEntries}
                            onChange={setSelectedWarehouseEntries}
                            compact
                          />
                        </div>
                      </th>
                    )}
                  </tr>
                </thead>
                <tbody>
                  {paginatedShipments.map((item, idx) => {
                    const mark = rowMarks[item._id] || 'none';
                    const deliveryInfo = getDeliveryInfo(item);
                    const isArrived =
                      (item.status || '').toLowerCase().includes('arrived') ||
                      (item.status || '').toLowerCase().includes('custom') ||
                      deliveryInfo.isDelivered;
                    const linkedList = linkedReceiptsMap.get((item.receipt || '').toLowerCase().trim()) || [];
                    const isLinked = linkedList.length > 0;

                    return (
                      <tr
                        key={item._id}
                        className={`border-b border-slate-100 transition-colors ${
                          mark === 'bold'
                            ? 'bg-amber-50 hover:bg-amber-100/70 font-semibold'
                            : mark === 'sub'
                            ? 'bg-blue-50 hover:bg-blue-100/70 font-semibold'
                            : idx % 2 === 0
                            ? 'bg-white hover:bg-slate-50'
                            : 'bg-slate-50/50 hover:bg-slate-100/70'
                        }`}
                      >
                        {/* 0. Row Checkbox */}
                        <td className="py-2.5 px-2 text-center" onClick={(e) => e.stopPropagation()}>
                          <input
                            type="checkbox"
                            checked={selectedReceiptIds.has(item._id)}
                            onChange={(e) => {
                              const next = new Set(selectedReceiptIds);
                              if (e.target.checked) next.add(item._id);
                              else next.delete(item._id);
                              setSelectedReceiptIds(next);
                            }}
                            className="w-3.5 h-3.5 rounded text-blue-600 cursor-pointer"
                          />
                        </td>

                        {/* 1. Mark Toggle */}
                        {showMarks && (
                          <td className="py-2.5 px-3 text-center">
                            <button
                              onClick={() => cycleRowMark(item._id)}
                              title={
                                mark === 'none'
                                  ? 'Click to Primary Mark (★)'
                                  : mark === 'bold'
                                  ? 'Click to Sub-Mark (◆)'
                                  : 'Click to Unmark'
                              }
                              className="w-7 h-7 rounded-lg flex items-center justify-center transition hover:scale-110 mx-auto"
                            >
                              {mark === 'bold' ? (
                                <Star className="w-4 h-4 fill-amber-500 text-amber-500" />
                              ) : mark === 'sub' ? (
                                <Bookmark className="w-4 h-4 fill-blue-500 text-blue-500" />
                              ) : (
                                <Star className="w-4 h-4 text-slate-200 hover:text-slate-400" />
                              )}
                            </button>
                          </td>
                        )}

                        {/* 1b. Unified Marka (Main / Sub) */}
                        {showUnifiedMarka && (
                          <td className="py-2.5 px-3 whitespace-nowrap">
                            {item.mainMarka || item.subMarka ? (
                              <div className="flex flex-wrap items-center gap-1">
                                {item.mainMarka && (
                                  <span
                                    className="inline-flex items-center px-2 py-0.5 rounded-md text-[10px] font-black bg-amber-100 text-amber-900 border border-amber-300 max-w-[110px] truncate"
                                    title={`Main Marka: ${item.mainMarka}`}
                                  >
                                    ★ {item.mainMarka}
                                  </span>
                                )}
                                {item.subMarka && (
                                  <span
                                    className="inline-flex items-center px-2 py-0.5 rounded-md text-[10px] font-black bg-blue-100 text-blue-900 border border-blue-300 max-w-[110px] truncate"
                                    title={`Sub Marka: ${item.subMarka}`}
                                  >
                                    ◆ {item.subMarka}
                                  </span>
                                )}
                              </div>
                            ) : (
                              <span className="text-slate-300 text-[10px]">—</span>
                            )}
                          </td>
                        )}

                        {/* 2. Main Mark */}
                        {showMainMark && (
                          <td className="py-2.5 px-3 whitespace-nowrap">
                            {item.mainMarka ? (
                              <span
                                className="inline-flex items-center px-2 py-0.5 rounded-md text-[10px] font-black bg-amber-100 text-amber-900 border border-amber-300 max-w-[100px] truncate"
                                title={item.mainMarka}
                              >
                                ★ {item.mainMarka}
                              </span>
                            ) : (
                              <span className="text-slate-300 text-[10px]">—</span>
                            )}
                          </td>
                        )}

                        {/* 3. Sub Mark */}
                        {showSubMark && (
                          <td className="py-2.5 px-3 whitespace-nowrap">
                            {item.subMarka ? (
                              <span
                                className="inline-flex items-center px-2 py-0.5 rounded-md text-[10px] font-black bg-blue-100 text-blue-900 border border-blue-300 max-w-[100px] truncate"
                                title={item.subMarka}
                              >
                                ◆ {item.subMarka}
                              </span>
                            ) : (
                              <span className="text-slate-300 text-[10px]">—</span>
                            )}
                          </td>
                        )}

                        {/* 4. Receipt No */}
                        {showReceiptNo && (
                          <td className="py-2.5 px-4 font-mono font-black text-slate-950 whitespace-nowrap">
                            <div className="flex items-center space-x-1.5">
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  setReceiptDetailModalItem(item);
                                }}
                                title={`Click to view complete receipt & stock details for #${item.receipt}`}
                                className="hover:text-blue-700 hover:underline cursor-pointer text-left"
                              >
                                {item.receipt}
                              </button>
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  setReceiptDetailModalItem(item);
                                }}
                                title={`Complete receipt info & stock status for #${item.receipt}`}
                                className="px-1.5 py-0.5 rounded text-[10px] font-bold bg-slate-100 hover:bg-slate-200 text-slate-700 border border-slate-300 transition cursor-pointer font-sans"
                              >
                                Info
                              </button>
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  openGenerateLinkModal([item]);
                                }}
                                title={`Create new tracking link or add receipt #${item.receipt} to existing link`}
                                className="px-1.5 py-0.5 rounded text-[10px] font-bold bg-blue-50 hover:bg-blue-100 text-blue-700 border border-blue-200 inline-flex items-center gap-1 transition cursor-pointer font-sans"
                              >
                                <Link2 className="w-2.5 h-2.5" />
                                <span>Link</span>
                              </button>
                            </div>
                            <div className="flex flex-wrap items-center gap-1 mt-0.5 font-sans">
                              {item.warehouse && (
                                <span className="px-1.5 py-0.2 rounded text-[9px] font-black bg-indigo-50 text-indigo-700 border border-indigo-200">
                                  {item.warehouse}
                                </span>
                              )}
                              {item.warehouseStockStatus && (
                                <span
                                  className={`px-1.5 py-0.2 rounded text-[9px] font-bold border ${
                                    /in\s*stock/i.test(item.warehouseStockStatus)
                                      ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                                      : /partial/i.test(item.warehouseStockStatus)
                                      ? 'bg-amber-50 text-amber-800 border-amber-200'
                                      : 'bg-slate-100 text-slate-700 border-slate-200'
                                  }`}
                                >
                                  {item.warehouseStockStatus}
                                </span>
                              )}
                            </div>
                            {item.party && (
                              <div className="font-sans font-medium text-[10px] text-slate-500 truncate max-w-[130px]" title={item.party}>
                                {item.party}
                              </div>
                            )}
                            {receiptContainers.get(item.receipt) && receiptContainers.get(item.receipt)!.size > 1 ? (
                              <span
                                className="ml-1.5 px-1.5 py-0.5 rounded text-[10px] font-bold bg-amber-100 text-amber-800 border border-amber-300 inline-flex items-center"
                                title={`Split Cargo: Loaded in ${receiptContainers.get(item.receipt)!.size} containers: ${Array.from(receiptContainers.get(item.receipt)!).join(', ')}`}
                              >
                                Split ({receiptContainers.get(item.receipt)!.size} Ctr)
                              </span>
                            ) : (receiptCounts[item.receipt] || 0) > 1 ? (
                              <span
                                className="ml-1.5 px-1.5 py-0.5 rounded text-[10px] font-bold bg-slate-100 text-slate-600 border border-slate-300 inline-flex items-center"
                                title={`${receiptCounts[item.receipt]} items under this receipt`}
                              >
                                Multi ({receiptCounts[item.receipt]})
                              </span>
                            ) : null}
                          </td>
                        )}

                        {/* 4b. Public Tracking Link Cell */}
                        {showTrackingLink && (
                          <td className="py-2.5 px-4 whitespace-nowrap">
                            {isLinked ? (
                              <div className="flex flex-col gap-1">
                                {linkedList.map((l, lIdx) => (
                                  <div key={`${l.token}-${lIdx}`} className="flex items-center space-x-1.5">
                                    <span
                                      className="inline-flex items-center px-2 py-0.5 rounded-md text-[10px] font-black bg-emerald-100 text-emerald-900 border border-emerald-300 max-w-[150px] truncate"
                                      title={`Already Linked to: "${l.name}" (Token: ${l.token})`}
                                    >
                                      <Link2 className="w-2.5 h-2.5 mr-1 text-emerald-700 shrink-0" />
                                      <span className="truncate">{l.name}</span>
                                    </span>
                                    <button
                                      type="button"
                                      onClick={() => {
                                        const url = `${window.location.origin}/track/${l.token}`;
                                        const msg = `US INTERNATIONAL LOGISTICS 📦\nShipment Tracking Update\nMarka / Link: ${l.name}\nReceipt No: ${item.receipt}\n\nLive Tracking Link:\n${url}\n\nyou can track this via link 24 hrs`;
                                        if (navigator.clipboard) navigator.clipboard.writeText(msg);
                                        showTrackingToast(`📋 Copied link message for "${l.name}"!`);
                                      }}
                                      title="Copy customer WhatsApp tracking message"
                                      className="p-1 rounded bg-slate-100 hover:bg-emerald-100 text-slate-600 hover:text-emerald-800 border border-slate-200 transition cursor-pointer"
                                    >
                                      <Copy className="w-3 h-3" />
                                    </button>
                                    <a
                                      href={`/track/${l.token}`}
                                      target="_blank"
                                      rel="noreferrer"
                                      title="Open public tracking page"
                                      className="p-1 rounded bg-slate-100 hover:bg-blue-100 text-slate-600 hover:text-blue-800 border border-slate-200 transition"
                                    >
                                      <ExternalLink className="w-3 h-3" />
                                    </a>
                                  </div>
                                ))}
                                <button
                                  type="button"
                                  onClick={() => openGenerateLinkModal([item])}
                                  className="text-[10px] font-bold text-blue-600 hover:underline flex items-center space-x-0.5 mt-0.5"
                                >
                                  <Plus className="w-2.5 h-2.5" />
                                  <span>Add to Another Link</span>
                                </button>
                              </div>
                            ) : (
                              <div className="flex items-center space-x-1.5">
                                <span className="inline-flex items-center px-2 py-0.5 rounded-md text-[10px] font-semibold bg-slate-100 text-slate-500 border border-slate-200">
                                  Not Linked
                                </span>
                                <button
                                  type="button"
                                  onClick={() => openGenerateLinkModal([item])}
                                  className="px-2 py-0.5 rounded text-[10px] font-bold bg-blue-50 hover:bg-blue-100 text-blue-700 border border-blue-200 inline-flex items-center gap-1 transition cursor-pointer"
                                  title={`Create new link or add receipt #${item.receipt} to existing link`}
                                >
                                  <Plus className="w-2.5 h-2.5" />
                                  <span>Link</span>
                                </button>
                              </div>
                            )}
                          </td>
                        )}

                        {/* 5. Container Alias (Actual | Coding | Both) */}
                        {showContainer && (
                          <td className="py-2.5 px-4 whitespace-nowrap">
                            {(() => {
                              const rawC = String(item.container || '').trim();
                              const coded = rawC ? encodeSundayKiteContainer(rawC) : '';
                              const hasCode = Boolean(coded && coded !== rawC);
                              return (
                                <div className="inline-flex items-center gap-1.5">
                                  {(containerDisplayMode === 'actual' || containerDisplayMode === 'both' || !hasCode) && (
                                    <span className="inline-flex items-center px-2 py-0.5 rounded-md text-[11px] font-bold bg-slate-100 text-slate-800 border border-slate-200">
                                      {item.container}
                                    </span>
                                  )}
                                  {hasCode && (containerDisplayMode === 'coding' || containerDisplayMode === 'both') && (
                                    <SundayKiteCodeBadge code={coded} showPill className="text-[11px]" />
                                  )}
                                </div>
                              );
                            })()}
                          </td>
                        )}

                        {/* 6. Actual Carrier Container */}
                        {showActualContainer && (
                          <td className="py-2.5 px-4 font-mono font-bold text-blue-700 whitespace-nowrap text-[11px]">
                            {item.containerNumber ? (
                              <div className="flex items-center space-x-1.5">
                                <span>{item.containerNumber}</span>
                                {item.blNumber && (
                                  <span className="text-[10px] bg-slate-100 text-slate-700 px-1.5 py-0.5 rounded font-normal" title={`BL: ${item.blNumber}`}>
                                    BL: {item.blNumber}
                                  </span>
                                )}
                                <a
                                  href={getLdbRailwayTrackingUrl(item.containerNumber)}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  onClick={() => {
                                    if (navigator.clipboard) navigator.clipboard.writeText(item.containerNumber);
                                  }}
                                  className="text-[10px] px-1.5 py-0.5 rounded bg-emerald-50 hover:bg-emerald-100 text-emerald-800 border border-emerald-200 font-sans font-bold inline-flex items-center space-x-0.5 transition"
                                  title="Track on Indian Railway LDB (ldb.co.in) - Copies container no to clipboard & opens LDB"
                                >
                                  <span>Rail LDB</span>
                                  <ExternalLink className="w-2.5 h-2.5 text-emerald-600" />
                                </a>
                              </div>
                            ) : (
                              <span className="text-slate-400 font-normal italic">Unassigned</span>
                            )}
                          </td>
                        )}

                        {/* 7. Shipping Line */}
                        {showShippingLine && (
                          <td className="py-2.5 px-4 whitespace-nowrap font-semibold text-slate-700">
                            {item.shippingLine ? (
                              <a
                                href={getCarrierTrackingUrl(item.shippingLine, item.containerNumber || item.container)}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="inline-flex items-center space-x-1 font-bold text-xs text-blue-700 hover:text-blue-900 bg-blue-50 hover:bg-blue-100 px-2 py-0.5 rounded border border-blue-200 transition"
                                title={`Click to open official ${item.shippingLine} tracking website`}
                              >
                                <span>{item.shippingLine}</span>
                                <ExternalLink className="w-2.5 h-2.5 text-blue-500" />
                              </a>
                            ) : (
                              <span className="text-slate-400">—</span>
                            )}
                          </td>
                        )}

                        {/* 8. Commodity Description */}
                        {showCommodity && (
                          <td className="py-2.5 px-4 max-w-[220px]">
                            <div className="font-bold text-slate-900 truncate">
                              {translateCached(item.english || item.commodity)}
                            </div>
                            {item.commodity && item.commodity !== item.english && (
                              <div className="text-[10px] text-slate-400 truncate">{item.commodity}</div>
                            )}
                          </td>
                        )}

                        {/* 9. Cartons (CTN) / KGS / CBM */}
                        {showCargoMetrics && (
                          <td className="py-2.5 px-4 whitespace-nowrap text-[11px] text-slate-600">
                            <div>
                              <strong className="text-slate-900 font-bold">{item.quantity ?? '-'}</strong> CTN
                            </div>
                            <div className="text-slate-500 font-mono text-[10px]">
                              {item.weight ?? '-'} KGS | {item.volume ?? '-'} CBM
                            </div>
                          </td>
                        )}

                        {/* 10. Receipt Date */}
                        {showReceiptDate && (
                          <td className="py-2.5 px-4 whitespace-nowrap">
                            <div className="flex items-center space-x-1 font-semibold text-slate-800">
                              <Calendar className="w-3 h-3 text-slate-400" />
                              <span>{formatGlobalDate(item.date)}</span>
                            </div>
                          </td>
                        )}

                        {/* 11. ETA Date */}
                        {showEtaDate && (
                          <td className="py-2.5 px-4 whitespace-nowrap">
                            <div className="flex items-center space-x-1 font-bold text-slate-950">
                              <Clock className="w-3 h-3 text-blue-500" />
                              <span>{formatGlobalDate(item.eta)}</span>
                            </div>
                          </td>
                        )}

                        {/* 12. Days to Deliver (Turnaround) */}
                        {showDaysToDeliver && (
                          <td className="py-2.5 px-4 whitespace-nowrap">
                            <span
                              className={`inline-flex items-center px-2.5 py-1 rounded-full text-[11px] border ${deliveryInfo.badgeClass}`}
                            >
                              <TrendingUp className="w-3 h-3 mr-1 shrink-0" />
                              {deliveryInfo.label}
                            </span>
                          </td>
                        )}

                        {/* 13. Status */}
                        {showStatus && (
                          <td className="py-2.5 px-4 whitespace-nowrap">
                            <span
                              className={`inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-bold border ${
                                isArrived
                                  ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                                  : 'bg-amber-50 text-amber-700 border-amber-200'
                              }`}
                            >
                              {item.status || 'In Transit'}
                            </span>
                          </td>
                        )}

                        {/* 14. Destination */}
                        {showDestination && (
                          <td className="py-2.5 px-4 whitespace-nowrap font-medium text-slate-700 text-[11px]">
                            {item.shippedTo || 'India Port'}
                          </td>
                        )}

                        {/* 15. Warehouse Entry */}
                        {showSource && (
                          <td className="py-2.5 px-4 whitespace-nowrap text-[11px] text-slate-600">
                            {item.warehouseEntry || '—'}
                          </td>
                        )}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}

          {/* Table Pagination Controls */}
          {!isLoading && filteredShipments.length > 0 && (
            <div className="px-5 py-3 border-t border-slate-200 bg-slate-50 flex flex-wrap items-center justify-between gap-3 text-xs text-slate-600">
              <div className="flex items-center space-x-2 font-medium">
                <span>
                  Showing{' '}
                  <strong className="text-slate-900">
                    {pageSize === 0 ? 1 : (Math.min(currentPage, totalTablePages) - 1) * pageSize + 1}
                  </strong>
                  –
                  <strong className="text-slate-900">
                    {pageSize === 0
                      ? filteredShipments.length
                      : Math.min(Math.min(currentPage, totalTablePages) * pageSize, filteredShipments.length)}
                  </strong>{' '}
                  of <strong className="text-slate-900">{filteredShipments.length}</strong> records
                </span>
                <span className="text-slate-300">|</span>
                <label className="inline-flex items-center space-x-1.5">
                  <span className="text-slate-500">Rows:</span>
                  <select
                    value={pageSize}
                    onChange={(e) => setPageSize(Number(e.target.value))}
                    className="px-2 py-1 rounded-lg border border-slate-200 bg-white text-xs font-bold text-slate-800 focus:outline-none focus:border-blue-500"
                  >
                    <option value={50}>50</option>
                    <option value={100}>100</option>
                    <option value={250}>250</option>
                    <option value={500}>500</option>
                    <option value={0}>All</option>
                  </select>
                </label>
              </div>

              {pageSize > 0 && totalTablePages > 1 && (
                <div className="flex items-center space-x-1.5">
                  <button
                    type="button"
                    onClick={() => setCurrentPage(1)}
                    disabled={currentPage <= 1}
                    className="px-2.5 py-1 rounded-lg border border-slate-200 bg-white hover:bg-slate-100 font-bold disabled:opacity-40 cursor-pointer"
                  >
                    First
                  </button>
                  <button
                    type="button"
                    onClick={() => setCurrentPage((p) => Math.max(1, p - 1))}
                    disabled={currentPage <= 1}
                    className="px-3 py-1 rounded-lg border border-slate-200 bg-white hover:bg-slate-100 font-bold disabled:opacity-40 cursor-pointer"
                  >
                    Prev
                  </button>
                  <span className="px-2.5 py-1 font-bold text-slate-800">
                    Page {Math.min(currentPage, totalTablePages)} of {totalTablePages}
                  </span>
                  <button
                    type="button"
                    onClick={() => setCurrentPage((p) => Math.min(totalTablePages, p + 1))}
                    disabled={currentPage >= totalTablePages}
                    className="px-3 py-1 rounded-lg border border-slate-200 bg-white hover:bg-slate-100 font-bold disabled:opacity-40 cursor-pointer"
                  >
                    Next
                  </button>
                  <button
                    type="button"
                    onClick={() => setCurrentPage(totalTablePages)}
                    disabled={currentPage >= totalTablePages}
                    className="px-2.5 py-1 rounded-lg border border-slate-200 bg-white hover:bg-slate-100 font-bold disabled:opacity-40 cursor-pointer"
                  >
                    Last
                  </button>
                </div>
              )}
            </div>
          )}
        </div>
          </div>
        )}

        {/* ── TAB 2: CHINA WAREHOUSE STOCK & CONTAINER LOADING PLANS (STRICTLY READ-ONLY + EXCEL DOWNLOAD ONLY) ── */}
        {activeEmployeeTab === 'loader-hub' && (
          <div className="animate-fadeIn">
            <ReduxProvider>
              <LoaderHub readOnly={true} />
            </ReduxProvider>
          </div>
        )}

        {/* ── TAB 3: CONTAINER FLEET (CARGO MASTER TABLE) ── */}
        {activeEmployeeTab === 'containers' && (
          <div className="animate-fadeIn">
            <ReduxProvider>
              <CargoMasterTable isStaffOnly={true} />
            </ReduxProvider>
          </div>
        )}

        {/* ── TAB 4: SHIPPING LINES (STRICTLY READ-ONLY) ── */}
        {activeEmployeeTab === 'shipping-lines' && (
          <div className="animate-fadeIn">
            <ShippingLineManager readOnly={true} />
          </div>
        )}

        {/* ── TAB 5: PARTY ARRIVAL NOTIFICATIONS (STRICTLY READ-ONLY) ── */}
        {activeEmployeeTab === 'notifications' && (
          <div className="animate-fadeIn">
            <PartyArrivalNotifications readOnly={true} />
          </div>
        )}

        {/* Footer info bar */}
        <div className="flex items-center justify-between py-3 px-4 bg-white border border-slate-200 rounded-2xl shadow-sm text-xs text-slate-500 font-medium">
          <div className="flex items-center space-x-2">
            <ShieldCheck className="w-4 h-4 text-emerald-600" />
            <span>
              <strong className="text-slate-800">Staff Portal (Read-Only)</strong> — Filter by Main Mark, Sub Mark, Receipt No, Container Alias, Turnaround days, or use the Excel column filter icon on any column.
            </span>
          </div>
          <span className="font-mono text-slate-400 hidden md:inline">USI LOGISTICS V2.0</span>
        </div>
      </div>

      {/* Change Password Modal */}
      <ChangePasswordModal
        isOpen={showPasswordModal}
        onClose={() => setShowPasswordModal(false)}
        currentRole={userRole}
      />

      {/* Live Google Translator Modal */}
      <LiveTranslatorModal
        isOpen={showTranslatorModal}
        onClose={() => setShowTranslatorModal(false)}
      />

      {/* ── DEDICATED GENERATE OR ADD TO PUBLIC TRACKING LINK MODAL ── */}
      {linkModalData && linkModalData.open && (
        <div className="fixed inset-0 bg-slate-900/60 backdrop-blur-sm z-50 flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl max-w-lg w-full p-6 shadow-2xl space-y-4 max-h-[90vh] flex flex-col">
            <div className="flex items-center justify-between pb-3 border-b border-slate-200">
              <div className="flex items-center space-x-2">
                <div className="w-9 h-9 rounded-xl bg-blue-100 text-blue-700 flex items-center justify-center">
                  <Link2 className="w-5 h-5" />
                </div>
                <div>
                  <h3 className="text-sm font-black text-slate-900">
                    {linkModalData.mode === 'new' ? 'Generate New Tracking Link' : 'Add Receipts to Existing Link'}
                  </h3>
                  <p className="text-[11px] text-slate-500">
                    {linkModalData.items.length} cargo record(s) selected
                  </p>
                </div>
              </div>
              <button
                onClick={() => setLinkModalData(null)}
                className="text-slate-400 hover:text-slate-600 p-1 rounded-lg"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* Mode Selector Tabs */}
            <div className="grid grid-cols-2 gap-2 p-1 bg-slate-100 rounded-xl text-xs font-bold">
              <button
                type="button"
                onClick={() => setLinkModalData({ ...linkModalData, mode: 'new' })}
                className={`py-2 rounded-lg transition flex items-center justify-center space-x-1.5 ${
                  linkModalData.mode === 'new'
                    ? 'bg-white text-blue-700 shadow-sm'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <Plus className="w-3.5 h-3.5" />
                <span>Create New Link</span>
              </button>
              <button
                type="button"
                onClick={() => setLinkModalData({ ...linkModalData, mode: 'existing' })}
                className={`py-2 rounded-lg transition flex items-center justify-center space-x-1.5 ${
                  linkModalData.mode === 'existing'
                    ? 'bg-white text-blue-700 shadow-sm'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <Link2 className="w-3.5 h-3.5" />
                <span>Add to Existing Link</span>
              </button>
            </div>

            {/* Form Fields */}
            {linkModalData.mode === 'new' ? (
              <div className="space-y-1.5">
                <label className="block text-xs font-bold text-slate-700">
                  New Tracking Link Name / Customer / Marka:
                </label>
                {(() => {
                  const isDuplicate = Boolean(
                    linkModalData.newName.trim() &&
                    trackingTokensList.some(
                      (t) => (t.name || '').trim().toLowerCase() === linkModalData.newName.trim().toLowerCase()
                    )
                  );
                  return (
                    <>
                      <input
                        type="text"
                        value={linkModalData.newName}
                        onChange={(e) => setLinkModalData({ ...linkModalData, newName: e.target.value })}
                        placeholder="e.g. VIP TRADERS / MARKA-786"
                        className={`w-full px-3 py-2 border rounded-xl text-xs font-semibold focus:outline-none transition ${
                          isDuplicate
                            ? 'border-red-400 focus:border-red-500 focus:ring-1 focus:ring-red-500 bg-red-50/40 text-slate-900'
                            : 'border-slate-300 focus:border-blue-500 focus:ring-1 focus:ring-blue-500 bg-white'
                        }`}
                        autoFocus
                      />
                      {isDuplicate ? (
                        <div className="p-2.5 bg-red-50 border border-red-200 rounded-xl text-[11px] text-red-700 flex items-start gap-1.5">
                          <AlertTriangle className="w-3.5 h-3.5 text-red-600 shrink-0 mt-0.5" />
                          <div>
                            <span className="font-bold">Allocated Link Name cannot be duplicate.</span>
                            <p className="text-[10px] text-red-600 mt-0.5">
                              A tracking link named &quot;{linkModalData.newName.trim()}&quot; already exists. Please choose a different name, or select <strong>&quot;Add to Existing Link&quot;</strong> above to append to it.
                            </p>
                          </div>
                        </div>
                      ) : (
                        <p className="text-[10px] text-slate-400">
                          A unique public token will be generated automatically for 24-hr tracking.
                        </p>
                      )}
                    </>
                  );
                })()}
              </div>
            ) : (
              <div className="space-y-1.5">
                <label className="block text-xs font-bold text-slate-700">
                  Choose Existing Tracking Link:
                </label>
                {trackingTokensList.length === 0 ? (
                  <div className="p-3 bg-amber-50 border border-amber-200 rounded-xl text-xs text-amber-800">
                    No existing tracking links found. Please select &quot;Create New Link&quot; above.
                  </div>
                ) : (
                  <SearchableTrackingLinkSelect
                    tokens={trackingTokensList}
                    selectedToken={linkModalData.selectedToken}
                    onSelect={(token) => setLinkModalData({ ...linkModalData, selectedToken: token })}
                    placeholder="Type name, marka, receipt #, or token to search..."
                  />
                )}
                <p className="text-[10px] text-slate-400">
                  Receipts will be appended to this existing link without resetting existing data.
                </p>
              </div>
            )}

            {/* Receipts Summary & Already Linked Check */}
            <div className="border border-slate-200 rounded-xl p-3 bg-slate-50 space-y-2 overflow-y-auto max-h-48">
              <span className="text-[10px] font-black uppercase text-slate-500">
                Receipts to be Linked ({linkModalData.items.length}):
              </span>
              <div className="space-y-1">
                {linkModalData.items.map((item, idx) => {
                  const already = linkedReceiptsMap.get((item.receipt || '').toLowerCase().trim()) || [];
                  return (
                    <div
                      key={`${item._id || item.receipt}-${idx}`}
                      className="flex items-center justify-between text-xs py-1 px-2 rounded-lg bg-white border border-slate-100"
                    >
                      <div className="flex items-center space-x-2 font-mono">
                        <span className="font-bold text-slate-900">#{item.receipt}</span>
                        <span className="text-[10px] font-sans text-slate-500">
                          {item.mainMarka || item.commodity || 'Goods'}
                        </span>
                      </div>
                      {already.length > 0 ? (
                        <span
                          className="text-[10px] font-bold text-amber-700 bg-amber-50 px-2 py-0.5 rounded border border-amber-200"
                          title={`Already in link(s): ${already.map(a => a.name).join(', ')}`}
                        >
                          Already Linked: {already[0].name}
                        </span>
                      ) : (
                        <span className="text-[10px] font-semibold text-slate-400">
                          Not Linked Yet
                        </span>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>

            {/* Modal Actions */}
            <div className="flex items-center justify-end space-x-2 pt-2 border-t border-slate-200">
              <button
                type="button"
                onClick={() => setLinkModalData(null)}
                className="px-4 py-2 border border-slate-300 rounded-xl text-xs font-semibold text-slate-700 hover:bg-slate-50"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleConfirmLink}
                disabled={
                  isGeneratingLink ||
                  (linkModalData.mode === 'existing' && !linkModalData.selectedToken) ||
                  (linkModalData.mode === 'new' && (
                    !linkModalData.newName.trim() ||
                    trackingTokensList.some(
                      (t) => (t.name || '').trim().toLowerCase() === linkModalData.newName.trim().toLowerCase()
                    )
                  ))
                }
                className="px-5 py-2 bg-blue-600 hover:bg-blue-700 text-white rounded-xl text-xs font-bold transition flex items-center space-x-1.5 shadow-sm disabled:opacity-50"
              >
                {isGeneratingLink ? (
                  <div className="w-3.5 h-3.5 border-2 border-white border-t-transparent rounded-full animate-spin" />
                ) : (
                  <Check className="w-3.5 h-3.5" />
                )}
                <span>
                  {linkModalData.mode === 'new' ? 'Generate & Copy Link' : 'Add to Existing Link'}
                </span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Public Tracking Link Result Modal */}
      {trackingModalData && trackingModalData.open && (
        <div className="fixed inset-0 bg-slate-900/50 backdrop-blur-sm z-50 flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl max-w-md w-full p-6 shadow-2xl space-y-4">
            <div className="flex items-center justify-between pb-3 border-b border-slate-200">
              <div className="flex items-center space-x-2">
                <div className="w-8 h-8 rounded-lg bg-blue-50 text-blue-600 flex items-center justify-center">
                  <ExternalLink className="w-4 h-4" />
                </div>
                <div>
                  <h3 className="text-sm font-black text-slate-900">Public Tracking Link Generated</h3>
                  <p className="text-[11px] text-slate-500">{trackingModalData.count} receipt(s) included</p>
                </div>
              </div>
              <button
                onClick={() => setTrackingModalData(null)}
                className="text-slate-400 hover:text-slate-600 p-1"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="bg-slate-50 border border-slate-200 p-3 rounded-xl">
              <label className="block text-[10px] font-bold uppercase text-slate-500 mb-1">Shareable Public URL:</label>
              <div className="flex items-center gap-2">
                <input
                  type="text"
                  readOnly
                  value={`${typeof window !== 'undefined' ? window.location.origin : ''}/track/${trackingModalData.token}`}
                  className="w-full text-xs font-mono bg-white p-2 border border-slate-300 rounded-lg select-all"
                />
                <button
                  type="button"
                  onClick={() => {
                    const url = `${window.location.origin}/track/${trackingModalData.token}`;
                    if (navigator.clipboard) navigator.clipboard.writeText(url);
                    showTrackingToast('Link copied to clipboard!');
                  }}
                  className="px-3 py-2 bg-slate-800 hover:bg-slate-900 text-white rounded-lg text-xs font-bold shrink-0 transition cursor-pointer"
                >
                  Copy Link
                </button>
              </div>
            </div>

            {/* Customer Message Box with "you can track this via link 24 hrs" */}
            <div className="bg-emerald-50/60 border border-emerald-200 p-3 rounded-xl space-y-2">
              <div className="flex items-center justify-between">
                <span className="text-[10px] font-bold uppercase tracking-wider text-emerald-800">
                  Ready-to-Send Message:
                </span>
                <span className="text-[10px] text-emerald-600 font-bold">
                  Includes 24hr tracking notice
                </span>
              </div>
              <div className="p-2.5 bg-white border border-emerald-200 rounded-lg text-xs font-mono text-slate-800 whitespace-pre-wrap select-all max-h-28 overflow-y-auto">
                {trackingModalData.customerMessage || `US INTERNATIONAL LOGISTICS 📦\nShipment Tracking Link:\n${typeof window !== 'undefined' ? window.location.origin : ''}/track/${trackingModalData.token}\n\nyou can track this via link 24 hrs`}
              </div>
              <div className="flex items-center gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => {
                    const msg = trackingModalData.customerMessage || `${window.location.origin}/track/${trackingModalData.token}\n\nyou can track this via link 24 hrs`;
                    if (navigator.clipboard) navigator.clipboard.writeText(msg);
                    showTrackingToast('📋 Message copied! "you can track this via link 24 hrs"');
                  }}
                  className="w-full py-2 bg-emerald-600 hover:bg-emerald-700 text-white rounded-lg text-xs font-bold transition flex items-center justify-center gap-1.5 cursor-pointer"
                >
                  <Copy className="w-3.5 h-3.5" />
                  <span>Copy Message for Customer</span>
                </button>
                <a
                  href={`https://api.whatsapp.com/send?text=${encodeURIComponent(trackingModalData.customerMessage || `${typeof window !== 'undefined' ? window.location.origin : ''}/track/${trackingModalData.token}\n\nyou can track this via link 24 hrs`)}`}
                  target="_blank"
                  rel="noreferrer"
                  className="px-3 py-2 bg-emerald-700 hover:bg-emerald-800 text-white rounded-lg text-xs font-bold transition flex items-center justify-center gap-1 shrink-0"
                  title="Share directly via WhatsApp"
                >
                  <span>WhatsApp</span>
                  <ExternalLink className="w-3 h-3 text-emerald-200" />
                </a>
              </div>
            </div>

            <div className="text-[11px] text-slate-600 space-y-1">
              <p className="font-semibold text-slate-800">Included Receipts:</p>
              <p className="font-mono text-slate-500 truncate">{trackingModalData.receipts.join(', ')}</p>
            </div>

            <div className="bg-amber-50 border border-amber-200 rounded-xl p-3 text-[11px] text-amber-900 flex items-start gap-2">
              <ShieldCheck className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" />
              <span>
                <strong>Restricted & Sanitized:</strong> Public view displays ONLY Marka, Receipt No, Item Name, Container No. (not actual), CBM, Weight, CTN, ETA, and Remain Days. Customer can download table as JPG directly!
              </span>
            </div>

            <div className="flex justify-end gap-2 pt-2">
              <button
                onClick={() => setTrackingModalData(null)}
                className="px-4 py-2 border border-slate-300 text-slate-700 rounded-xl text-xs font-semibold hover:bg-slate-50 cursor-pointer"
              >
                Close
              </button>
              <a
                href={`/track/${trackingModalData.token}`}
                target="_blank"
                rel="noreferrer"
                className="px-4 py-2 bg-slate-900 hover:bg-slate-800 text-white rounded-xl text-xs font-bold inline-flex items-center gap-1.5"
              >
                <Eye className="w-3.5 h-3.5" />
                <span>Open & Download JPG Table</span>
              </a>
            </div>
          </div>
        </div>
      )}

      {/* Complete Receipt & Stock Information Modal */}
      {receiptDetailModalItem && (
        <div
          className="fixed inset-0 bg-slate-950/60 backdrop-blur-xs z-50 flex items-center justify-center p-4"
          onClick={() => setReceiptDetailModalItem(null)}
        >
          <div
            className="bg-white rounded-2xl shadow-2xl border border-slate-200 max-w-2xl w-full p-5 space-y-4 max-h-[90vh] overflow-y-auto"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-3 border-b border-slate-100 pb-3">
              <div>
                <div className="flex items-center gap-2 flex-wrap">
                  <span className="text-base font-black font-mono text-slate-950">
                    Receipt #{receiptDetailModalItem.receipt}
                  </span>
                  {receiptDetailModalItem.warehouse && (
                    <span className="px-2 py-0.5 rounded-md text-xs font-black bg-indigo-100 text-indigo-800 border border-indigo-200">
                      Warehouse: {receiptDetailModalItem.warehouse}
                    </span>
                  )}
                  <span className="px-2 py-0.5 rounded-md text-xs font-bold bg-emerald-100 text-emerald-800 border border-emerald-200">
                    {receiptDetailModalItem.warehouseStockStatus || receiptDetailModalItem.status || 'Active'}
                  </span>
                </div>
                <p className="text-[11px] text-slate-500 mt-1">
                  Unique Identity: {[
                    receiptDetailModalItem.warehouse || 'WH',
                    receiptDetailModalItem.receipt,
                    formatGlobalDate(receiptDetailModalItem.date || receiptDetailModalItem.warehouseEntryDate) || '—',
                    receiptDetailModalItem.mainMarka || receiptDetailModalItem.subMarka || receiptDetailModalItem.party || '—',
                  ].join(' + ')}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setReceiptDetailModalItem(null)}
                className="px-2.5 py-1 rounded-lg border border-slate-200 text-xs font-bold text-slate-600 hover:bg-slate-100 cursor-pointer"
              >
                ✕
              </button>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-3 gap-3 text-xs">
              <div className="p-2.5 rounded-xl bg-slate-50 border border-slate-200">
                <div className="text-[10px] font-bold uppercase text-slate-400">Main / Sub Marka</div>
                <div className="font-black text-slate-900 mt-0.5">
                  {[receiptDetailModalItem.mainMarka, receiptDetailModalItem.subMarka].filter(Boolean).join(' / ') ||
                    receiptDetailModalItem.party ||
                    '—'}
                </div>
              </div>
              <div className="p-2.5 rounded-xl bg-slate-50 border border-slate-200">
                <div className="text-[10px] font-bold uppercase text-slate-400">Entry / Receipt Date</div>
                <div className="font-bold text-slate-900 mt-0.5">
                  {formatGlobalDate(receiptDetailModalItem.warehouseEntryDate || receiptDetailModalItem.date) || '—'}
                </div>
              </div>
              <div className="p-2.5 rounded-xl bg-slate-50 border border-slate-200">
                <div className="text-[10px] font-bold uppercase text-slate-400">Container &amp; Status</div>
                <div className="font-bold text-slate-900 mt-0.5">
                  {receiptDetailModalItem.container && receiptDetailModalItem.container !== '—'
                    ? `${receiptDetailModalItem.container}${receiptDetailModalItem.containerNumber ? ` (${receiptDetailModalItem.containerNumber})` : ''}`
                    : 'In China Warehouse (Unloaded)'}
                </div>
              </div>
              <div className="p-2.5 rounded-xl bg-slate-50 border border-slate-200">
                <div className="text-[10px] font-bold uppercase text-slate-400">Cartons (Total / Rem)</div>
                <div className="font-black text-slate-900 mt-0.5">
                  {receiptDetailModalItem.totalCtn ?? receiptDetailModalItem.quantity ?? 0} CTN
                  {typeof receiptDetailModalItem.remainingCtn === 'number'
                    ? ` (Loaded: ${receiptDetailModalItem.loadedCtn ?? 0}, Rem: ${receiptDetailModalItem.remainingCtn})`
                    : ''}
                </div>
              </div>
              <div className="p-2.5 rounded-xl bg-slate-50 border border-slate-200">
                <div className="text-[10px] font-bold uppercase text-slate-400">Weight &amp; Volume</div>
                <div className="font-bold text-slate-900 mt-0.5">
                  {Number(receiptDetailModalItem.weight || 0).toFixed(1)} KG •{' '}
                  {Number(receiptDetailModalItem.volume || 0).toFixed(3)} CBM
                </div>
              </div>
              <div className="p-2.5 rounded-xl bg-slate-50 border border-slate-200">
                <div className="text-[10px] font-bold uppercase text-slate-400">Port Date &amp; Final ETA</div>
                <div className="font-bold text-slate-900 mt-0.5">
                  Port: {formatGlobalDate(receiptDetailModalItem.portDate) || 'Pending'} • ETA:{' '}
                  {formatGlobalDate(receiptDetailModalItem.eta) || 'Pending'}
                </div>
              </div>
            </div>

            <div className="p-3 rounded-xl bg-blue-50/60 border border-blue-200 text-xs space-y-1">
              <div className="font-bold text-slate-800">
                Item (English):{' '}
                <span className="font-semibold text-blue-950">
                  {translateToEnglish(
                    receiptDetailModalItem.english || receiptDetailModalItem.commodity || receiptDetailModalItem.chinese
                  ) || '—'}
                </span>
              </div>
              {receiptDetailModalItem.chinese && (
                <div className="text-slate-600">
                  Chinese Description: <span className="font-mono">{receiptDetailModalItem.chinese}</span>
                </div>
              )}
              {(receiptDetailModalItem.shippingMethod || receiptDetailModalItem.deliveryLocation) && (
                <div className="text-slate-600">
                  Route / Method:{' '}
                  {[receiptDetailModalItem.shippingMethod, receiptDetailModalItem.deliveryLocation]
                    .filter(Boolean)
                    .join(' • ')}
                </div>
              )}
              {(receiptDetailModalItem.hsnCode || receiptDetailModalItem.complianceStatus) && (
                <div className="text-slate-600">
                  HSN: {receiptDetailModalItem.hsnCode || '—'} • Compliance:{' '}
                  {receiptDetailModalItem.complianceStatus || '—'}{' '}
                  {receiptDetailModalItem.bisRequired ? '• BIS Required' : ''}
                </div>
              )}
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-100">
              <button
                type="button"
                onClick={async () => {
                  const rCode = String(receiptDetailModalItem.receipt || '').trim();
                  if (!rCode) return;
                  await handleRefreshChinaStock([rCode]);
                  setReceiptDetailModalItem(null);
                }}
                disabled={isSyncingChinaStock}
                className="px-3.5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-60"
              >
                <RefreshCcw className={`w-3.5 h-3.5 ${isSyncingChinaStock ? 'animate-spin' : ''}`} />
                <span>Refresh This Receipt (China ➔ DB)</span>
              </button>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => {
                    const target = receiptDetailModalItem;
                    setReceiptDetailModalItem(null);
                    openGenerateLinkModal([target]);
                  }}
                  className="px-3.5 py-2 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <Link2 className="w-3.5 h-3.5" />
                  <span>Create / Add Public Link</span>
                </button>
                <button
                  type="button"
                  onClick={() => setReceiptDetailModalItem(null)}
                  className="px-3.5 py-2 rounded-xl border border-slate-300 text-slate-700 text-xs font-semibold hover:bg-slate-50 cursor-pointer"
                >
                  Close
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Quick Toast Notification */}
      {trackingToast && (
        <div className="fixed bottom-6 right-6 bg-slate-900 text-white text-xs font-semibold px-4 py-3 rounded-xl shadow-xl flex items-center gap-2 z-50 animate-bounce">
          <Check className="w-4 h-4 text-emerald-400" />
          <span>{trackingToast}</span>
        </div>
      )}
    </div>
  );
}
