'use client';

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Search,
  RefreshCw,
  CheckCircle2,
  AlertCircle,
  Filter,
  ShieldCheck,
  Bot,
  Ship,
  Train,
  MapPin,
} from 'lucide-react';
import SundayKiteCodeBadge from '@/components/SundayKiteCodeBadge';
import { decodeSundayKiteContainer } from '@/lib/sundayKiteContainer';
import type { IBoeClearanceRecord } from '@/lib/boeClearanceAgent';

interface ClearanceBoeTrackerTableProps {
  selectedContainerNo?: string;
  onSelectContainer?: (containerNo: string) => void;
}

type OnlineFilterMode =
  | 'ALL'
  | 'IN_TRANSIT'
  | 'SEA_ARRIVED'
  | 'LDB_RAIL_OUT'
  | 'CLEARED_DELIVERED';

export default function ClearanceBoeTrackerTable({
  selectedContainerNo,
  onSelectContainer,
}: ClearanceBoeTrackerTableProps) {
  const [records, setRecords] = useState<IBoeClearanceRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [runningAgent, setRunningAgent] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [filterMode, setFilterMode] = useState<OnlineFilterMode>('ALL');
  const [warehouseFilter, setWarehouseFilter] = useState<string>('ALL');
  const [toastMsg, setToastMsg] = useState<string>('');

  const todayYmd = useMemo(
    () => new Date(Date.now() + 5.5 * 3600 * 1000).toISOString().slice(0, 10),
    []
  );

  const loadRecords = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch('/api/clearance/boe-tracker');
      const data = await res.json();
      if (res.ok && data.success) {
        setRecords(Array.isArray(data.records) ? data.records : []);
      }
    } catch (err) {
      console.error('Failed to load live online container tracker records:', err);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadRecords();
  }, [loadRecords]);

  const handleRunAgent = async (singleContainer?: string) => {
    setRunningAgent(true);
    setToastMsg('');
    try {
      const res = await fetch('/api/clearance/boe-tracker', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'run_agent',
          container: singleContainer,
        }),
      });
      const data = await res.json();
      if (res.ok && data.success) {
        if (singleContainer && Array.isArray(data.records) && data.records[0]) {
          const updated = data.records[0];
          setRecords((prev) =>
            prev.map((r) => (r.container === updated.container ? updated : r))
          );
        } else if (Array.isArray(data.records)) {
          setRecords(data.records);
        }
        setToastMsg(
          `Online Agent synced ${data.trackedCount || 0} container(s) (${data.updatedCount || 0} updated live from Carrier + LDB Gatishakti).`
        );
      }
    } catch (err) {
      console.error('Online Container Agent error:', err);
    } finally {
      setRunningAgent(false);
    }
  };

  const warehouses = useMemo(() => {
    const set = new Set<string>();
    records.forEach((r) => {
      if (r.warehouse) set.add(r.warehouse);
    });
    return Array.from(set).sort();
  }, [records]);

  const filteredRecords = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const skDecoded = q ? decodeSundayKiteContainer(searchQuery.trim()) : { valid: false };

    return records.filter((r) => {
      if (warehouseFilter !== 'ALL' && r.warehouse !== warehouseFilter) return false;
      const seaArrived = Boolean(r.portDate && r.portDate <= todayYmd);
      const hasRail = Boolean(r.railOutDate && r.railOutDate <= todayYmd);
      const isCleared = Boolean(r.isDelivered || r.gateOutDate);

      if (filterMode === 'IN_TRANSIT' && isCleared) return false;
      if (filterMode === 'SEA_ARRIVED' && (!seaArrived || isCleared)) return false;
      if (filterMode === 'LDB_RAIL_OUT' && !hasRail) return false;
      if (filterMode === 'CLEARED_DELIVERED' && !isCleared) return false;

      if (!q) return true;
      const matchDecoded = Boolean(skDecoded.valid && skDecoded.matchRegex?.test(r.container));
      const blob = [
        r.container,
        r.codingContainer,
        r.containerNumber,
        r.blNumber,
        r.shippingLine,
        r.vesselName,
        r.voyageNumber,
        r.portCode,
        r.currentLocation,
        r.shippedFrom,
        r.shippedTo,
        r.ldbStatusLabel,
        r.warehouse,
      ]
        .join(' ')
        .toLowerCase();
      return matchDecoded || blob.includes(q);
    });
  }, [records, searchQuery, filterMode, warehouseFilter, todayYmd]);

  const kpis = useMemo(() => {
    const total = records.length;
    const inTransit = records.filter((r) => !r.isDelivered && !r.gateOutDate).length;
    const seaArrived = records.filter(
      (r) => Boolean(r.portDate && r.portDate <= todayYmd) && !r.isDelivered
    ).length;
    const railedOut = records.filter((r) => Boolean(r.railOutDate && r.railOutDate <= todayYmd)).length;
    const clearedDelivered = records.filter((r) => Boolean(r.isDelivered || r.gateOutDate)).length;
    return { total, inTransit, seaArrived, railedOut, clearedDelivered };
  }, [records, todayYmd]);

  const statusCellClass = (filled: boolean) =>
    filled
      ? 'bg-emerald-500/12 text-emerald-800 border border-emerald-500/35'
      : 'bg-rose-500/12 text-rose-800 border border-rose-500/35';

  return (
    <div className="space-y-4">
      {/* Top KPI + Online Agent Control Strip */}
      <div className="bg-white rounded-2xl border border-slate-200 shadow-xs p-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <div className="flex items-center gap-2 flex-wrap">
              <ShieldCheck className="w-5 h-5 text-emerald-600" />
              <h2 className="text-base font-extrabold text-slate-900">
                Live Online Container &amp; Port / ICD Clearance Tracker
              </h2>
              <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-100 text-emerald-800 border border-emerald-300">
                100% Live Online (Carrier + LDB Gatishakti) • Completed = GREEN • Pending = RED
              </span>
              <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-indigo-100 text-indigo-800 border border-indigo-300">
                Auto-Sync: Nightly 12:00 AM IST
              </span>
            </div>
            <p className="text-xs text-slate-500 mt-0.5">
              Displays all 3 Container Numbers (<strong>USSI Internal</strong>, <strong>Coding</strong> &amp; <strong>Actual ISO</strong>) with live online Vessel, Sea Port Arrival, LDB Railway/ICD Status, ML 4–7d Holiday ETA &amp; Gate-Out Clearance Date.
            </p>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => handleRunAgent()}
              disabled={runningAgent}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 text-white text-xs font-bold shadow-xs transition cursor-pointer"
            >
              <Bot className={`w-4 h-4 ${runningAgent ? 'animate-spin' : ''}`} />
              <span>{runningAgent ? 'Syncing Online...' : 'Sync Live Online Now'}</span>
            </button>
            <button
              type="button"
              onClick={loadRecords}
              disabled={loading}
              className="inline-flex items-center gap-1 px-3 py-2 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-bold transition cursor-pointer"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
              <span>Refresh</span>
            </button>
          </div>
        </div>

        {/* KPI Cards */}
        <div className="grid grid-cols-2 sm:grid-cols-5 gap-2.5 mt-3">
          <div className="p-2.5 rounded-xl bg-slate-50 border border-slate-200">
            <div className="text-[10px] font-bold uppercase text-slate-500">Total Containers</div>
            <div className="text-lg font-extrabold text-slate-900">{kpis.total}</div>
          </div>
          <div className="p-2.5 rounded-xl bg-rose-50 border border-rose-200">
            <div className="text-[10px] font-bold uppercase text-rose-700">Active In Transit</div>
            <div className="text-lg font-extrabold text-rose-800">{kpis.inTransit}</div>
          </div>
          <div className="p-2.5 rounded-xl bg-amber-50 border border-amber-200">
            <div className="text-[10px] font-bold uppercase text-amber-700">At Sea Port / ICD</div>
            <div className="text-lg font-extrabold text-amber-800">{kpis.seaArrived}</div>
          </div>
          <div className="p-2.5 rounded-xl bg-blue-50 border border-blue-200">
            <div className="text-[10px] font-bold uppercase text-blue-700">LDB Rail-Out Confirmed</div>
            <div className="text-lg font-extrabold text-blue-800">{kpis.railedOut}</div>
          </div>
          <div className="p-2.5 rounded-xl bg-emerald-50 border border-emerald-200">
            <div className="text-[10px] font-bold uppercase text-emerald-700">Cleared &amp; Delivered</div>
            <div className="text-lg font-extrabold text-emerald-800">{kpis.clearedDelivered}</div>
          </div>
        </div>

        {toastMsg && (
          <div className="mt-3 px-3 py-2 rounded-xl bg-emerald-50 border border-emerald-300 text-emerald-900 text-xs font-semibold flex items-center justify-between">
            <span>{toastMsg}</span>
            <button type="button" onClick={() => setToastMsg('')} className="text-emerald-700 font-bold">
              ✕
            </button>
          </div>
        )}

        {/* Search & Filter Controls */}
        <div className="flex flex-wrap items-center gap-2.5 mt-3 pt-3 border-t border-slate-200">
          <div className="relative flex-1 min-w-[240px]">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search USSI-123, Coding No, Actual ISO (CMAU...), Vessel, Port ID (INMUN1/INTKD6)..."
              className="w-full pl-9 pr-3 py-2 rounded-xl border border-slate-300 bg-white text-slate-900 text-xs font-medium focus:outline-none focus:ring-2 focus:ring-indigo-500"
            />
          </div>

          <div className="flex items-center gap-1.5 flex-wrap">
            <Filter className="w-3.5 h-3.5 text-slate-500" />
            {(
              [
                ['ALL', 'All'],
                ['IN_TRANSIT', 'In Transit (Red)'],
                ['SEA_ARRIVED', 'Sea Port Arrived'],
                ['LDB_RAIL_OUT', 'LDB Rail-Out'],
                ['CLEARED_DELIVERED', 'Cleared & Delivered (Green)'],
              ] as [OnlineFilterMode, string][]
            ).map(([mode, label]) => (
              <button
                key={mode}
                type="button"
                onClick={() => setFilterMode(mode)}
                className={`px-2.5 py-1.5 rounded-lg text-[11px] font-bold transition cursor-pointer ${
                  filterMode === mode
                    ? 'bg-slate-900 text-white'
                    : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
                }`}
              >
                {label}
              </button>
            ))}

            <select
              value={warehouseFilter}
              onChange={(e) => setWarehouseFilter(e.target.value)}
              className="px-2.5 py-1.5 rounded-lg border border-slate-300 bg-white text-slate-800 text-[11px] font-bold"
            >
              <option value="ALL">All Warehouses</option>
              {warehouses.map((w) => (
                <option key={w} value={w}>
                  {w}
                </option>
              ))}
            </select>
          </div>
        </div>
      </div>

      {/* Clean Online-Only Green/Red Container & Clearance Stage Table */}
      <div className="bg-white rounded-2xl border border-slate-200 shadow-xs overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="bg-slate-900 text-white text-[10px] uppercase tracking-wider">
                <th className="py-2.5 px-3 font-bold">3 Container Nos (Internal USSI / Coding / Actual ISO)</th>
                <th className="py-2.5 px-2.5 font-bold">Carrier, Vessel &amp; Online B/L</th>
                <th className="py-2.5 px-2.5 font-bold">1. China Departure (Online)</th>
                <th className="py-2.5 px-2.5 font-bold">2. Sea Port &amp; Port ID (Online)</th>
                <th className="py-2.5 px-2.5 font-bold">3. LDB Railway / Dry Port ICD</th>
                <th className="py-2.5 px-2.5 font-bold">4. ML Post-Rail ETA (4–7d)</th>
                <th className="py-2.5 px-2.5 font-bold">5. Clearance / Gate-Out Date</th>
                <th className="py-2.5 px-2.5 font-bold text-right">Sync</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200">
              {loading ? (
                <tr>
                  <td colSpan={8} className="py-10 text-center text-slate-500 font-semibold">
                    Loading Live Online Container Tracker...
                  </td>
                </tr>
              ) : filteredRecords.length === 0 ? (
                <tr>
                  <td colSpan={8} className="py-10 text-center text-slate-500 font-semibold">
                    No containers match the current search/filter ({records.length} total).
                  </td>
                </tr>
              ) : (
                filteredRecords.map((rec) => {
                  const isSelected =
                    selectedContainerNo &&
                    selectedContainerNo.toUpperCase() === rec.container.toUpperCase();
                  const hasActualIso = Boolean(rec.containerNumber && rec.containerNumber !== '—');
                  const chinaDeparted = Boolean(rec.loadingDate && rec.loadingDate <= todayYmd);
                  const seaArrived = Boolean(rec.portDate && rec.portDate <= todayYmd);
                  const hasRailOrIcd = Boolean(
                    (rec.railOutDate && rec.railOutDate <= todayYmd) ||
                      (rec.destinationDate && rec.destinationDate <= todayYmd) ||
                      rec.isDelivered
                  );
                  const isCleared = Boolean(rec.isDelivered || rec.gateOutDate);

                  return (
                    <tr
                      key={rec.container}
                      className={`transition ${
                        isSelected ? 'bg-indigo-50/60' : 'hover:bg-slate-50/80'
                      }`}
                    >
                      {/* 1. ALL 3 CONTAINER NUMBERS: USSI-123 + CODING + ACTUAL ISO */}
                      <td className="py-2.5 px-3 align-top">
                        <div className="flex flex-col gap-1">
                          <div className="flex items-center gap-1.5 flex-wrap">
                            <button
                              type="button"
                              onClick={() => onSelectContainer?.(rec.container)}
                              className="px-2 py-0.5 rounded-md bg-slate-900 text-white font-mono font-black text-[11px] hover:bg-indigo-700 transition cursor-pointer shadow-2xs"
                              title="Internal Container Number (Click to open in Packing List / CI)"
                            >
                              {rec.container}
                            </button>
                            <SundayKiteCodeBadge
                              code={rec.codingContainer}
                              showPill
                              className="text-[11px]"
                            />
                          </div>
                          <span
                            className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md font-mono text-[10.5px] font-bold w-fit ${statusCellClass(
                              hasActualIso
                            )}`}
                          >
                            {hasActualIso ? (
                              <CheckCircle2 className="w-3 h-3 shrink-0" />
                            ) : (
                              <AlertCircle className="w-3 h-3 shrink-0" />
                            )}
                            <span>{hasActualIso ? `Actual: ${rec.containerNumber}` : 'Actual ISO Pending'}</span>
                          </span>
                          <div className="text-[10px] text-slate-500 font-semibold">
                            {rec.warehouse || 'China'} • {rec.completionPct}% Online Verified
                          </div>
                        </div>
                      </td>

                      {/* 2. Carrier, Vessel, Voyage & Online B/L */}
                      <td className="py-2.5 px-2.5 align-top max-w-[190px]">
                        <div className={`p-1.5 rounded-lg ${statusCellClass(Boolean(rec.shippingLine))}`}>
                          <div className="font-bold text-[11px] flex items-center gap-1 truncate">
                            <Ship className="w-3 h-3 shrink-0" />
                            <span className="truncate">{rec.shippingLine || 'Carrier Pending'}</span>
                          </div>
                          <div className="text-[10px] truncate mt-0.5" title={`${rec.vesselName} ${rec.voyageNumber}`}>
                            {rec.vesselName
                              ? `${rec.vesselName}${rec.voyageNumber ? ` (${rec.voyageNumber})` : ''}`
                              : 'Vessel: In Schedule'}
                          </div>
                          {rec.blNumber && (
                            <div className="text-[10px] font-mono font-bold mt-0.5 truncate">
                              B/L: {rec.blNumber}
                            </div>
                          )}
                        </div>
                      </td>

                      {/* 3. Stage 1: China Origin & Departure */}
                      <td className="py-2.5 px-2.5 align-top">
                        <div className={`p-1.5 rounded-lg ${statusCellClass(chinaDeparted)}`}>
                          <div className="font-bold text-[11px] flex items-center gap-1">
                            {chinaDeparted ? (
                              <CheckCircle2 className="w-3 h-3 shrink-0" />
                            ) : (
                              <AlertCircle className="w-3 h-3 shrink-0" />
                            )}
                            <span>{chinaDeparted ? 'China Departed' : 'Awaiting ATD'}</span>
                          </div>
                          <div className="text-[10px] font-mono font-bold mt-0.5">
                            {rec.loadingDate || 'Pending'}
                          </div>
                          <div className="text-[10px] truncate opacity-85">
                            {rec.shippedFrom || rec.warehouse || 'China Port'}
                          </div>
                        </div>
                      </td>

                      {/* 4. Stage 2: Sea Port, Port ID & Arrival */}
                      <td className="py-2.5 px-2.5 align-top">
                        <div className={`p-1.5 rounded-lg ${statusCellClass(seaArrived)}`}>
                          <div className="font-bold text-[11px] flex items-center gap-1">
                            {seaArrived ? (
                              <CheckCircle2 className="w-3 h-3 shrink-0" />
                            ) : (
                              <AlertCircle className="w-3 h-3 shrink-0" />
                            )}
                            <span>Port: {rec.portCode || 'Pending'}</span>
                          </div>
                          <div className="text-[10px] font-mono font-bold mt-0.5">
                            {seaArrived
                              ? `ATA: ${rec.portDate}`
                              : `ETA: ${rec.portDate || 'Pending'}`}
                          </div>
                          <div className="text-[10px] truncate opacity-85" title={rec.shippedTo}>
                            {rec.shippedTo || 'Indian Port'}
                          </div>
                        </div>
                      </td>

                      {/* 5. Stage 3: Live LDB Gatishakti Railway / ICD Dry Port */}
                      <td className="py-2.5 px-2.5 align-top max-w-[195px]">
                        <div className={`p-1.5 rounded-lg ${statusCellClass(hasRailOrIcd)}`}>
                          <div className="font-bold text-[11px] flex items-center gap-1 truncate">
                            <Train className="w-3 h-3 shrink-0" />
                            <span className="truncate">{rec.ldbStatusLabel}</span>
                          </div>
                          <div className="text-[10px] font-mono font-bold mt-0.5">
                            {rec.railOutDate
                              ? `Rail-Out: ${rec.railOutDate}`
                              : rec.destinationDate && rec.destinationDate <= todayYmd
                              ? `ICD ATA: ${rec.destinationDate}`
                              : rec.destinationDate
                              ? `ICD Est: ${rec.destinationDate}`
                              : 'Rail Pending'}
                          </div>
                          <div className="text-[10px] truncate mt-0.5 flex items-center gap-0.5" title={rec.currentLocation}>
                            <MapPin className="w-2.5 h-2.5 shrink-0" />
                            <span className="truncate">{rec.currentLocation || 'In Transit'}</span>
                          </div>
                        </div>
                      </td>

                      {/* 6. Stage 4: ML Post-Rail-Out 4-7d Holiday ETA */}
                      <td className="py-2.5 px-2.5 align-top">
                        <div
                          className={`p-1.5 rounded-lg ${statusCellClass(
                            Boolean(rec.mlPostRailEta && rec.mlPostRailEta !== 'Pending')
                          )}`}
                        >
                          <div className="font-mono font-extrabold text-[11px]">
                            {rec.mlPostRailEta || 'Pending'}
                          </div>
                          <div className="text-[10px] font-semibold mt-0.5" title={rec.mlPostRailReason}>
                            {rec.mlPostRailBufferDays > 0
                              ? `+${rec.mlPostRailBufferDays}d Post-Rail ML`
                              : 'Direct Sea Port'}
                          </div>
                          <div className="text-[9.5px] opacity-80 truncate max-w-[140px]">
                            {rec.verificationStatus}
                          </div>
                        </div>
                      </td>

                      {/* 7. Stage 5: Online Gate-Out / Clearance & Delivery Date */}
                      <td className="py-2.5 px-2.5 align-top">
                        <div className={`p-1.5 rounded-lg ${statusCellClass(isCleared)}`}>
                          <div className="font-bold text-[11px] flex items-center gap-1">
                            {isCleared ? (
                              <CheckCircle2 className="w-3 h-3 shrink-0" />
                            ) : (
                              <AlertCircle className="w-3 h-3 shrink-0" />
                            )}
                            <span>{isCleared ? 'Cleared & Delivered' : 'Awaiting Gate-Out'}</span>
                          </div>
                          <div className="text-[10px] font-mono font-bold mt-0.5">
                            {rec.gateOutDate ? `Date: ${rec.gateOutDate}` : 'In Transit / Port'}
                          </div>
                        </div>
                      </td>

                      {/* 8. Per-Row Live Online Refresh */}
                      <td className="py-2.5 px-2.5 align-top text-right">
                        <button
                          type="button"
                          onClick={() => handleRunAgent(rec.container)}
                          disabled={runningAgent}
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-indigo-50 hover:bg-indigo-100 text-indigo-700 border border-indigo-200 text-[11px] font-bold cursor-pointer"
                          title="Fetch latest live online status from Carrier & LDB Gatishakti"
                        >
                          <RefreshCw className={`w-3 h-3 ${runningAgent ? 'animate-spin' : ''}`} />
                          <span>Sync</span>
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
    </div>
  );
}
