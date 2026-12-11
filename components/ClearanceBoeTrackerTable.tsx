'use client';

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Search,
  RefreshCw,
  CheckCircle2,
  AlertCircle,
  Edit3,
  Save,
  X,
  FileText,
  Sparkles,
  Filter,
  ShieldCheck,
  Bot,
} from 'lucide-react';
import SundayKiteCodeBadge from '@/components/SundayKiteCodeBadge';
import { decodeSundayKiteContainer } from '@/lib/sundayKiteContainer';
import type { IBoeClearanceRecord } from '@/lib/boeClearanceAgent';

interface ClearanceBoeTrackerTableProps {
  selectedContainerNo?: string;
  onSelectContainer?: (containerNo: string) => void;
}

type BoeFilterMode =
  | 'ALL'
  | 'BOE_FILED'
  | 'BOE_PENDING'
  | 'DUTY_PAID'
  | 'DUTY_PENDING'
  | 'OOC_DONE'
  | 'RAIL_OUT';

export default function ClearanceBoeTrackerTable({
  selectedContainerNo,
  onSelectContainer,
}: ClearanceBoeTrackerTableProps) {
  const [records, setRecords] = useState<IBoeClearanceRecord[]>([]);
  const [ulipConfigured, setUlipConfigured] = useState(false);
  const [loading, setLoading] = useState(true);
  const [runningAgent, setRunningAgent] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [filterMode, setFilterMode] = useState<BoeFilterMode>('ALL');
  const [warehouseFilter, setWarehouseFilter] = useState<string>('ALL');
  const [editingContainer, setEditingContainer] = useState<string | null>(null);
  const [editDraft, setEditDraft] = useState<Record<string, any>>({});
  const [pasteText, setPasteText] = useState('');
  const [savingRow, setSavingRow] = useState(false);
  const [toastMsg, setToastMsg] = useState<string>('');

  const loadRecords = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch('/api/clearance/boe-tracker');
      const data = await res.json();
      if (res.ok && data.success) {
        setRecords(Array.isArray(data.records) ? data.records : []);
        setUlipConfigured(Boolean(data.ulipConfigured));
      }
    } catch (err) {
      console.error('Failed to load BOE tracker records:', err);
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
          `BOE Agent synced ${data.trackedCount || 0} container(s) (${data.updatedCount || 0} updated via LDB / Docs${data.ulipConfigured ? ' / ULIP ICEGATE' : ''}).`
        );
      }
    } catch (err) {
      console.error('BOE Agent error:', err);
    } finally {
      setRunningAgent(false);
    }
  };

  const startEditing = (rec: IBoeClearanceRecord) => {
    setEditingContainer(rec.container);
    setPasteText('');
    setEditDraft({
      containerNumber: rec.containerNumber || '',
      blNumber: rec.blNumber || '',
      portCode: rec.portCode || '',
      railOutDate: rec.railOutDate || '',
      boeNumber: rec.boeNumber || '',
      boeDate: rec.boeDate || '',
      boeStatus: rec.boeStatus || '',
      igmNumber: rec.igmNumber || '',
      invoiceAmountUsd: rec.invoiceAmountUsd ?? '',
      assessableValueInr: rec.assessableValueInr ?? '',
      dutyAmountInr: rec.dutyAmountInr ?? '',
      dutyPaidStatus: rec.dutyPaidStatus || '',
      oocDate: rec.oocDate || '',
      chaName: rec.chaName || '',
      importerParty: rec.importerParty || '',
      exporterParty: rec.exporterParty || '',
      examinationRemarks: rec.examinationRemarks || '',
    });
  };

  const handleAutoParseSnippet = async () => {
    if (!pasteText.trim()) return;
    try {
      const res = await fetch('/api/clearance/boe-tracker', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'parse_text', rawBoeText: pasteText }),
      });
      const data = await res.json();
      if (res.ok && data.parsed) {
        setEditDraft((prev) => ({
          ...prev,
          ...Object.fromEntries(
            Object.entries(data.parsed).filter(([, v]) => v !== undefined && v !== null && v !== '')
          ),
        }));
        setToastMsg('BOE / ICEGATE text fields extracted into row!');
      }
    } catch {
      // ignore
    }
  };

  const handleSaveRow = async (containerKey: string) => {
    setSavingRow(true);
    try {
      const res = await fetch('/api/clearance/boe-tracker', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'save',
          container: containerKey,
          rawBoeText: pasteText || undefined,
          ...editDraft,
        }),
      });
      const data = await res.json();
      if (res.ok && data.record) {
        setRecords((prev) =>
          prev.map((r) => (r.container === containerKey ? data.record : r))
        );
        setEditingContainer(null);
        setPasteText('');
        setToastMsg(`Saved BOE & Clearance details for ${containerKey}.`);
      }
    } catch (err) {
      console.error('Save BOE row error:', err);
    } finally {
      setSavingRow(false);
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
      if (filterMode === 'BOE_FILED' && !r.boeNumber) return false;
      if (filterMode === 'BOE_PENDING' && Boolean(r.boeNumber)) return false;
      if (filterMode === 'DUTY_PAID' && !/paid/i.test(r.dutyPaidStatus || '')) return false;
      if (filterMode === 'DUTY_PENDING' && /paid/i.test(r.dutyPaidStatus || '')) return false;
      if (filterMode === 'OOC_DONE' && !r.oocDate) return false;
      if (filterMode === 'RAIL_OUT' && !r.railOutDate) return false;

      if (!q) return true;
      const matchDecoded = Boolean(skDecoded.valid && skDecoded.matchRegex?.test(r.container));
      const blob = [
        r.container,
        r.codingContainer,
        r.containerNumber,
        r.blNumber,
        r.boeNumber,
        r.boeDate,
        r.boeStatus,
        r.portCode,
        r.vesselName,
        r.voyageNumber,
        r.currentLocation,
        r.shippedFrom,
        r.shippedTo,
        r.igmNumber,
        r.chaName,
        r.importerParty,
        r.exporterParty,
        ...(r.customerParties || []),
        r.warehouse,
        r.examinationRemarks,
      ]
        .join(' ')
        .toLowerCase();
      return matchDecoded || blob.includes(q);
    });
  }, [records, searchQuery, filterMode, warehouseFilter]);

  const kpis = useMemo(() => {
    const total = records.length;
    const boeFiled = records.filter((r) => Boolean(r.boeNumber)).length;
    const dutyPaid = records.filter((r) => /paid/i.test(r.dutyPaidStatus || '')).length;
    const oocDone = records.filter((r) => Boolean(r.oocDate)).length;
    const totalDutyInr = records.reduce((s, r) => s + (Number(r.dutyAmountInr) || 0), 0);
    return { total, boeFiled, boePending: total - boeFiled, dutyPaid, oocDone, totalDutyInr };
  }, [records]);

  const statusCellClass = (filled: boolean) =>
    filled
      ? 'bg-emerald-500/12 text-emerald-800 border border-emerald-500/35'
      : 'bg-rose-500/12 text-rose-800 border border-rose-500/35';

  return (
    <div className="space-y-4">
      {/* Top KPI + Agent Control Strip */}
      <div className="bg-white rounded-2xl border border-slate-200 shadow-xs p-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <div className="flex items-center gap-2">
              <ShieldCheck className="w-5 h-5 text-emerald-600" />
              <h2 className="text-base font-extrabold text-slate-900">
                Container BOE &amp; Customs Clearance Master Tracker
              </h2>
              <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-100 text-emerald-800 border border-emerald-300">
                Updated = GREEN • Pending = RED
              </span>
              <span
                className={`px-2 py-0.5 rounded-full text-[10px] font-bold border ${
                  ulipConfigured
                    ? 'bg-indigo-100 text-indigo-800 border-indigo-300'
                    : 'bg-amber-50 text-amber-800 border-amber-300'
                }`}
              >
                {ulipConfigured ? 'ULIP ICEGATE + LDB Live' : 'LDB Rail Live + Docs/BOE Auto-Parser'}
              </span>
            </div>
            <p className="text-xs text-slate-500 mt-0.5">
              Tracks all 3 Container Numbers (Coding + Internal + Actual ISO), B/L No, Port Code, Rail-Out + 4–7d ML Holiday ETA, BOE No &amp; Date, Invoice USD, Customs Duty INR, and OOC Status.
            </p>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => handleRunAgent()}
              disabled={runningAgent}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-bold bg-indigo-600 hover:bg-indigo-500 text-white shadow-xs disabled:opacity-50 cursor-pointer"
            >
              <Bot className={`w-4 h-4 ${runningAgent ? 'animate-spin' : ''}`} />
              <span>{runningAgent ? 'Agent Syncing...' : 'Run BOE Tracking Agent'}</span>
            </button>
            <button
              type="button"
              onClick={loadRecords}
              disabled={loading}
              className="inline-flex items-center gap-1 px-3 py-2 rounded-xl text-xs font-bold bg-slate-100 hover:bg-slate-200 text-slate-700 border border-slate-300 cursor-pointer"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
              <span>Refresh</span>
            </button>
          </div>
        </div>

        {/* Summary Pills */}
        <div className="grid grid-cols-2 sm:grid-cols-5 gap-2.5 mt-3">
          <div className="rounded-xl border border-slate-200 bg-slate-50 px-3 py-2">
            <div className="text-[10px] font-bold uppercase text-slate-500">Total Containers</div>
            <div className="text-lg font-black text-slate-900">{kpis.total}</div>
          </div>
          <div className="rounded-xl border border-emerald-300 bg-emerald-50 px-3 py-2">
            <div className="text-[10px] font-bold uppercase text-emerald-700">BOE Filed (Green)</div>
            <div className="text-lg font-black text-emerald-800">{kpis.boeFiled}</div>
          </div>
          <div className="rounded-xl border border-rose-300 bg-rose-50 px-3 py-2">
            <div className="text-[10px] font-bold uppercase text-rose-700">BOE Pending (Red)</div>
            <div className="text-lg font-black text-rose-800">{kpis.boePending}</div>
          </div>
          <div className="rounded-xl border border-emerald-300 bg-emerald-50/70 px-3 py-2">
            <div className="text-[10px] font-bold uppercase text-emerald-700">Duty Paid / OOC</div>
            <div className="text-lg font-black text-emerald-800">
              {kpis.dutyPaid} <span className="text-xs font-bold text-slate-500">/ {kpis.oocDone} OOC</span>
            </div>
          </div>
          <div className="rounded-xl border border-indigo-200 bg-indigo-50/70 px-3 py-2">
            <div className="text-[10px] font-bold uppercase text-indigo-700">Tracked Duty (INR)</div>
            <div className="text-base font-black text-indigo-900">
              ₹{kpis.totalDutyInr.toLocaleString('en-IN')}
            </div>
          </div>
        </div>

        {toastMsg && (
          <div className="mt-3 px-3 py-2 rounded-xl bg-emerald-50 border border-emerald-300 text-xs font-bold text-emerald-900 flex items-center justify-between">
            <span>{toastMsg}</span>
            <button type="button" onClick={() => setToastMsg('')} className="text-emerald-700 hover:text-emerald-950">
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        )}

        {/* Search & Filter Bar */}
        <div className="mt-3 pt-3 border-t border-slate-100 flex flex-wrap items-center gap-2">
          <div className="relative flex-1 min-w-[240px]">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search Coding No, Internal (USSI), Carrier Container (CMAU...), BOE No, B/L No, Port Code, CHA..."
              className="w-full pl-9 pr-8 py-2 rounded-xl border border-slate-300 text-xs font-semibold text-slate-900 focus:outline-none focus:ring-2 focus:ring-indigo-500/30"
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => setSearchQuery('')}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>

          <div className="flex items-center gap-1 flex-wrap">
            <Filter className="w-3.5 h-3.5 text-slate-500 mr-0.5" />
            {(
              [
                ['ALL', 'All'],
                ['BOE_FILED', 'BOE Filed (Green)'],
                ['BOE_PENDING', 'BOE Pending (Red)'],
                ['DUTY_PAID', 'Duty Paid'],
                ['DUTY_PENDING', 'Duty Pending'],
                ['RAIL_OUT', 'Railed Out'],
                ['OOC_DONE', 'OOC Cleared'],
              ] as Array<[BoeFilterMode, string]>
            ).map(([mode, label]) => (
              <button
                key={mode}
                type="button"
                onClick={() => setFilterMode(mode)}
                className={`px-2.5 py-1.5 rounded-lg text-[11px] font-bold border transition cursor-pointer ${
                  filterMode === mode
                    ? 'bg-slate-900 text-white border-slate-900'
                    : 'bg-slate-50 text-slate-700 border-slate-200 hover:bg-slate-100'
                }`}
              >
                {label}
              </button>
            ))}
          </div>

          <select
            value={warehouseFilter}
            onChange={(e) => setWarehouseFilter(e.target.value)}
            className="px-2.5 py-1.5 rounded-lg border border-slate-300 text-xs font-bold text-slate-800 bg-white"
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

      {/* Quick Paste Auto-Extractor when editing a row */}
      {editingContainer && (
        <div className="bg-indigo-50 border border-indigo-300 rounded-2xl p-3.5 space-y-2">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2 text-xs font-extrabold text-indigo-950">
              <Sparkles className="w-4 h-4 text-indigo-600" />
              <span>
                Quick BOE / ICEGATE Copy-Paste Auto-Extractor for {editingContainer}
              </span>
            </div>
            <button
              type="button"
              onClick={() => setEditingContainer(null)}
              className="text-xs font-bold text-slate-600 hover:text-slate-900"
            >
              Cancel Edit
            </button>
          </div>
          <div className="flex flex-wrap gap-2">
            <input
              type="text"
              value={pasteText}
              onChange={(e) => setPasteText(e.target.value)}
              placeholder="Paste ICEGATE / CHA message or BOE PDF line (e.g. 'BOE No: 6845123 dt 12/12/2026 Port INTKD6 IGM 2398142 Duty Paid Rs 4,85,200 OOC 14/12/2026')..."
              className="flex-1 min-w-[260px] px-3 py-1.5 rounded-xl bg-white border border-indigo-300 text-xs font-medium text-slate-900"
            />
            <button
              type="button"
              onClick={handleAutoParseSnippet}
              className="px-3 py-1.5 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-bold cursor-pointer"
            >
              Auto-Fill Fields
            </button>
          </div>
        </div>
      )}

      {/* Color-Coded Green/Red Clearance Table */}
      <div className="bg-white rounded-2xl border border-slate-200 shadow-xs overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="bg-slate-900 text-white text-[10px] uppercase tracking-wider">
                <th className="py-2.5 px-3 font-bold">3 Container Nos (Coding / Internal / Actual)</th>
                <th className="py-2.5 px-2.5 font-bold">Carrier / Vessel / Live Location</th>
                <th className="py-2.5 px-2.5 font-bold">B/L No &amp; Port</th>
                <th className="py-2.5 px-2.5 font-bold">Rail-Out &amp; ML 4–7d ETA</th>
                <th className="py-2.5 px-2.5 font-bold">BOE Number</th>
                <th className="py-2.5 px-2.5 font-bold">BOE Date</th>
                <th className="py-2.5 px-2.5 font-bold">BOE Status / IGM</th>
                <th className="py-2.5 px-2.5 font-bold">Invoice (USD) &amp; Party</th>
                <th className="py-2.5 px-2.5 font-bold">Customs Duty (INR)</th>
                <th className="py-2.5 px-2.5 font-bold">Duty Paid &amp; OOC</th>
                <th className="py-2.5 px-2.5 font-bold">CHA &amp; Verification</th>
                <th className="py-2.5 px-2.5 font-bold text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200">
              {loading ? (
                <tr>
                  <td colSpan={12} className="py-10 text-center text-slate-500 font-semibold">
                    Loading Container BOE &amp; Clearance Master Table...
                  </td>
                </tr>
              ) : filteredRecords.length === 0 ? (
                <tr>
                  <td colSpan={12} className="py-10 text-center text-slate-500 font-semibold">
                    No containers match the current search/filter ({records.length} total).
                  </td>
                </tr>
              ) : (
                filteredRecords.map((rec) => {
                  const isEditing = editingContainer === rec.container;
                  const isSelected =
                    selectedContainerNo &&
                    selectedContainerNo.toUpperCase() === rec.container.toUpperCase();
                  const hasActualIso = Boolean(rec.containerNumber && rec.containerNumber !== '—');
                  const hasBlAndPort = Boolean(rec.blNumber || rec.portCode);
                  const hasRailOut = Boolean(rec.railOutDate);
                  const hasBoeNo = Boolean(rec.boeNumber);
                  const hasBoeDate = Boolean(rec.boeDate);
                  const hasBoeFiledStatus = Boolean(
                    rec.boeNumber || (rec.boeStatus && !/pending/i.test(rec.boeStatus))
                  );
                  const hasUsd = Boolean(rec.invoiceAmountUsd && rec.invoiceAmountUsd > 0);
                  const hasDuty = Boolean(rec.dutyAmountInr && rec.dutyAmountInr > 0);
                  const hasDutyPaid = Boolean(
                    /paid/i.test(rec.dutyPaidStatus || '') || rec.oocDate
                  );
                  const hasChaOrNotes = Boolean(rec.chaName || rec.examinationRemarks);

                  return (
                    <tr
                      key={rec.container}
                      className={`transition ${
                        isSelected ? 'bg-indigo-50/60' : 'hover:bg-slate-50/80'
                      }`}
                    >
                      {/* 1. All 3 Container Numbers */}
                      <td className="py-2.5 px-3 align-top">
                        <div className="flex flex-col gap-1">
                          <div className="flex items-center gap-1.5 flex-wrap">
                            <SundayKiteCodeBadge
                              code={rec.codingContainer}
                              showPill
                              className="text-[11px]"
                            />
                            <button
                              type="button"
                              onClick={() => onSelectContainer?.(rec.container)}
                              className="font-mono font-extrabold text-slate-900 hover:text-indigo-700 underline decoration-dotted cursor-pointer"
                              title="Open in Packing List / CI tabs"
                            >
                              {rec.container}
                            </button>
                          </div>
                          {isEditing ? (
                            <input
                              type="text"
                              value={editDraft.containerNumber}
                              onChange={(e) =>
                                setEditDraft({ ...editDraft, containerNumber: e.target.value })
                              }
                              placeholder="Actual ISO (CMAU...)"
                              className="px-2 py-1 rounded border border-slate-300 font-mono text-[11px]"
                            />
                          ) : (
                            <span
                              className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md font-mono text-[10px] font-bold w-fit ${statusCellClass(
                                hasActualIso
                              )}`}
                            >
                              {hasActualIso ? (
                                <CheckCircle2 className="w-3 h-3 shrink-0" />
                              ) : (
                                <AlertCircle className="w-3 h-3 shrink-0" />
                              )}
                              <span>{hasActualIso ? rec.containerNumber : 'Actual ISO Pending'}</span>
                            </span>
                          )}
                          <div className="text-[10px] text-slate-500 font-semibold">
                            {rec.warehouse || 'China'} • {rec.completionPct}% Green
                          </div>
                        </div>
                      </td>

                      {/* 1B. Carrier, Vessel, Voyage, Port Date & Live Location */}
                      <td className="py-2.5 px-2.5 align-top max-w-[175px]">
                        <div
                          className={`p-1.5 rounded-lg ${statusCellClass(
                            Boolean(rec.vesselName || rec.portDate || (rec.currentLocation && rec.currentLocation !== 'Pending'))
                          )}`}
                        >
                          <div className="font-bold text-[11px] truncate" title={`${rec.shippingLine} ${rec.vesselName} ${rec.voyageNumber}`}>
                            {rec.shippingLine || 'Carrier'}
                            {rec.vesselName ? ` · ${rec.vesselName}` : ''}
                            {rec.voyageNumber ? ` (${rec.voyageNumber})` : ''}
                          </div>
                          <div className="text-[10px] truncate mt-0.5" title={`${rec.shippedFrom} -> ${rec.shippedTo} | ${rec.currentLocation}`}>
                            Loc: {rec.currentLocation || rec.shippedTo || 'Pending'}
                          </div>
                          <div className="text-[10px] font-mono mt-0.5">
                            Sea ATA: {rec.portDate || 'Pending'}
                          </div>
                        </div>
                      </td>

                      {/* 2. B/L Number & Port Code */}
                      <td className="py-2.5 px-2.5 align-top">
                        {isEditing ? (
                          <div className="space-y-1">
                            <input
                              type="text"
                              value={editDraft.blNumber}
                              onChange={(e) =>
                                setEditDraft({ ...editDraft, blNumber: e.target.value })
                              }
                              placeholder="B/L Number"
                              className="w-28 px-2 py-1 rounded border border-slate-300 font-mono text-[11px]"
                            />
                            <input
                              type="text"
                              value={editDraft.portCode}
                              onChange={(e) =>
                                setEditDraft({ ...editDraft, portCode: e.target.value.toUpperCase() })
                              }
                              placeholder="Port (INTKD6)"
                              className="w-28 px-2 py-1 rounded border border-slate-300 font-mono text-[11px]"
                            />
                          </div>
                        ) : (
                          <div className={`p-1.5 rounded-lg ${statusCellClass(hasBlAndPort)}`}>
                            <div className="font-mono font-bold text-[11px]">
                              {rec.blNumber || 'B/L Pending'}
                            </div>
                            <div className="text-[10px] font-bold mt-0.5">
                              Port: {rec.portCode || 'Pending'}
                            </div>
                          </div>
                        )}
                      </td>

                      {/* 3. Rail-Out Date & ML Post-Rail-Out 4-7d Holiday ETA */}
                      <td className="py-2.5 px-2.5 align-top">
                        {isEditing ? (
                          <input
                            type="date"
                            value={editDraft.railOutDate}
                            onChange={(e) =>
                              setEditDraft({ ...editDraft, railOutDate: e.target.value })
                            }
                            className="px-2 py-1 rounded border border-slate-300 font-mono text-[11px]"
                          />
                        ) : (
                          <div className={`p-1.5 rounded-lg ${statusCellClass(hasRailOut)}`}>
                            <div className="font-mono font-bold text-[11px]">
                              Rail: {rec.railOutDate || 'Pending'}
                            </div>
                            <div className="text-[10px] font-semibold mt-0.5" title={rec.mlPostRailReason}>
                              ETA (+{rec.mlPostRailBufferDays}d): {rec.mlPostRailEta || 'Pending'}
                            </div>
                          </div>
                        )}
                      </td>

                      {/* 4. BOE Number */}
                      <td className="py-2.5 px-2.5 align-top">
                        {isEditing ? (
                          <input
                            type="text"
                            value={editDraft.boeNumber}
                            onChange={(e) =>
                              setEditDraft({ ...editDraft, boeNumber: e.target.value })
                            }
                            placeholder="7-digit BOE No"
                            className="w-28 px-2 py-1 rounded border border-slate-300 font-mono text-[11px]"
                          />
                        ) : (
                          <div className={`px-2 py-1.5 rounded-lg font-mono font-extrabold ${statusCellClass(hasBoeNo)}`}>
                            {rec.boeNumber || 'Not Filed'}
                          </div>
                        )}
                      </td>

                      {/* 5. BOE Date */}
                      <td className="py-2.5 px-2.5 align-top">
                        {isEditing ? (
                          <input
                            type="date"
                            value={editDraft.boeDate}
                            onChange={(e) =>
                              setEditDraft({ ...editDraft, boeDate: e.target.value })
                            }
                            className="px-2 py-1 rounded border border-slate-300 font-mono text-[11px]"
                          />
                        ) : (
                          <div className={`px-2 py-1.5 rounded-lg font-mono font-bold ${statusCellClass(hasBoeDate)}`}>
                            {rec.boeDate || 'Pending'}
                          </div>
                        )}
                      </td>

                      {/* 6. BOE Status & IGM */}
                      <td className="py-2.5 px-2.5 align-top">
                        {isEditing ? (
                          <div className="space-y-1">
                            <select
                              value={editDraft.boeStatus}
                              onChange={(e) =>
                                setEditDraft({ ...editDraft, boeStatus: e.target.value })
                              }
                              className="w-32 px-1.5 py-1 rounded border border-slate-300 text-[11px] font-bold"
                            >
                              <option value="Pending Filing">Pending Filing</option>
                              <option value="Filed">Filed</option>
                              <option value="Under Assessment">Under Assessment</option>
                              <option value="Examination">Examination</option>
                              <option value="Duty Paid">Duty Paid</option>
                              <option value="Out of Charge (OOC)">Out of Charge (OOC)</option>
                              <option value="Cleared & Delivered">Cleared &amp; Delivered</option>
                            </select>
                            <input
                              type="text"
                              value={editDraft.igmNumber}
                              onChange={(e) =>
                                setEditDraft({ ...editDraft, igmNumber: e.target.value })
                              }
                              placeholder="IGM No"
                              className="w-32 px-2 py-1 rounded border border-slate-300 font-mono text-[11px]"
                            />
                          </div>
                        ) : (
                          <div className={`p-1.5 rounded-lg ${statusCellClass(hasBoeFiledStatus)}`}>
                            <div className="font-bold text-[11px]">{rec.boeStatus || 'Pending Filing'}</div>
                            <div className="text-[10px] font-mono mt-0.5">
                              IGM: {rec.igmNumber || '—'}
                            </div>
                          </div>
                        )}
                      </td>

                      {/* 7. Invoice USD & Importer / Customer Parties */}
                      <td className="py-2.5 px-2.5 align-top max-w-[170px]">
                        {isEditing ? (
                          <div className="space-y-1">
                            <input
                              type="number"
                              step="0.01"
                              value={editDraft.invoiceAmountUsd}
                              onChange={(e) =>
                                setEditDraft({ ...editDraft, invoiceAmountUsd: e.target.value })
                              }
                              placeholder="USD Value"
                              className="w-28 px-2 py-1 rounded border border-slate-300 font-mono text-[11px]"
                            />
                            <input
                              type="text"
                              value={editDraft.exporterParty}
                              onChange={(e) =>
                                setEditDraft({ ...editDraft, exporterParty: e.target.value })
                              }
                              placeholder="Seller (Exporter)"
                              className="w-28 px-2 py-1 rounded border border-slate-300 text-[11px]"
                            />
                            <input
                              type="text"
                              value={editDraft.importerParty}
                              onChange={(e) =>
                                setEditDraft({ ...editDraft, importerParty: e.target.value })
                              }
                              placeholder="Buyer (Importer)"
                              className="w-28 px-2 py-1 rounded border border-slate-300 text-[11px]"
                            />
                          </div>
                        ) : (
                          <div className={`p-1.5 rounded-lg ${statusCellClass(hasUsd || Boolean(rec.importerParty || rec.exporterParty))}`}>
                            <div className="font-mono font-extrabold text-[11px]">
                              {hasUsd
                                ? `$${Number(rec.invoiceAmountUsd).toLocaleString('en-US', {
                                    minimumFractionDigits: 2,
                                    maximumFractionDigits: 2,
                                  })}`
                                : 'USD Pending'}
                            </div>
                            <div
                              className="text-[10px] font-semibold truncate mt-0.5"
                              title={
                                [
                                  rec.exporterParty ? `Seller: ${rec.exporterParty}` : '',
                                  rec.importerParty ? `Buyer: ${rec.importerParty}` : '',
                                  ...(rec.customerParties || []),
                                ]
                                  .filter(Boolean)
                                  .join(' ➔ ')
                              }
                            >
                              {rec.exporterParty && rec.importerParty
                                ? `${rec.exporterParty.split(/\s+/).slice(0, 2).join(' ')} ➔ ${rec.importerParty.split(/\s+/).slice(0, 2).join(' ')}`
                                : rec.importerParty ||
                                  (rec.customerParties && rec.customerParties.length > 0
                                    ? `${rec.customerParties.slice(0, 2).join(', ')}${rec.customerParties.length > 2 ? ` +${rec.customerParties.length - 2}` : ''}`
                                    : 'Seller➔Buyer Pending')}
                            </div>
                          </div>
                        )}
                      </td>

                      {/* 8. Customs Duty & Assessable INR */}
                      <td className="py-2.5 px-2.5 align-top">
                        {isEditing ? (
                          <div className="space-y-1">
                            <input
                              type="number"
                              step="1"
                              value={editDraft.dutyAmountInr}
                              onChange={(e) =>
                                setEditDraft({ ...editDraft, dutyAmountInr: e.target.value })
                              }
                              placeholder="Duty INR"
                              className="w-28 px-2 py-1 rounded border border-slate-300 font-mono text-[11px]"
                            />
                            <input
                              type="number"
                              step="1"
                              value={editDraft.assessableValueInr}
                              onChange={(e) =>
                                setEditDraft({ ...editDraft, assessableValueInr: e.target.value })
                              }
                              placeholder="Assessable INR"
                              className="w-28 px-2 py-1 rounded border border-slate-300 font-mono text-[11px]"
                            />
                          </div>
                        ) : (
                          <div className={`p-1.5 rounded-lg font-mono ${statusCellClass(hasDuty)}`}>
                            <div className="font-extrabold text-[11px]">
                              {hasDuty
                                ? `₹${Number(rec.dutyAmountInr).toLocaleString('en-IN')}`
                                : 'Duty Pending'}
                            </div>
                            {rec.assessableValueInr ? (
                              <div className="text-[10px] mt-0.5">
                                Ass: ₹{Number(rec.assessableValueInr).toLocaleString('en-IN')}
                              </div>
                            ) : null}
                          </div>
                        )}
                      </td>

                      {/* 9. Duty Paid Status & OOC Date */}
                      <td className="py-2.5 px-2.5 align-top">
                        {isEditing ? (
                          <div className="space-y-1">
                            <select
                              value={editDraft.dutyPaidStatus}
                              onChange={(e) =>
                                setEditDraft({ ...editDraft, dutyPaidStatus: e.target.value })
                              }
                              className="w-28 px-1.5 py-1 rounded border border-slate-300 text-[11px] font-bold"
                            >
                              <option value="">Pending</option>
                              <option value="Challan Generated">Challan Generated</option>
                              <option value="Paid">Paid</option>
                            </select>
                            <input
                              type="date"
                              value={editDraft.oocDate}
                              onChange={(e) =>
                                setEditDraft({ ...editDraft, oocDate: e.target.value })
                              }
                              className="w-28 px-1.5 py-1 rounded border border-slate-300 font-mono text-[11px]"
                            />
                          </div>
                        ) : (
                          <div className={`p-1.5 rounded-lg ${statusCellClass(hasDutyPaid)}`}>
                            <div className="font-bold text-[11px]">
                              {rec.dutyPaidStatus || 'Duty Pending'}
                            </div>
                            <div className="text-[10px] font-mono mt-0.5">
                              OOC: {rec.oocDate || 'Pending'}
                            </div>
                          </div>
                        )}
                      </td>

                      {/* 10. CHA & Examination Remarks */}
                      <td className="py-2.5 px-2.5 align-top max-w-[180px]">
                        {isEditing ? (
                          <div className="space-y-1">
                            <input
                              type="text"
                              value={editDraft.chaName}
                              onChange={(e) =>
                                setEditDraft({ ...editDraft, chaName: e.target.value })
                              }
                              placeholder="CHA Name"
                              className="w-36 px-2 py-1 rounded border border-slate-300 text-[11px]"
                            />
                            <input
                              type="text"
                              value={editDraft.examinationRemarks}
                              onChange={(e) =>
                                setEditDraft({ ...editDraft, examinationRemarks: e.target.value })
                              }
                              placeholder="RMS / Exam notes"
                              className="w-36 px-2 py-1 rounded border border-slate-300 text-[11px]"
                            />
                          </div>
                        ) : (
                          <div className={`p-1.5 rounded-lg ${statusCellClass(hasChaOrNotes)}`}>
                            <div className="font-bold text-[11px] truncate">
                              {rec.chaName || 'CHA Pending'}
                            </div>
                            <div className="text-[10px] truncate mt-0.5 font-mono" title={rec.examinationRemarks || rec.verificationStatus}>
                              {rec.verificationStatus || rec.examinationRemarks || 'Awaiting Verify'}
                            </div>
                          </div>
                        )}
                      </td>

                      {/* 11. Actions */}
                      <td className="py-2.5 px-2.5 align-top text-right">
                        {isEditing ? (
                          <div className="flex items-center justify-end gap-1">
                            <button
                              type="button"
                              onClick={() => handleSaveRow(rec.container)}
                              disabled={savingRow}
                              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-[11px] font-bold cursor-pointer"
                            >
                              <Save className="w-3.5 h-3.5" />
                              <span>Save</span>
                            </button>
                            <button
                              type="button"
                              onClick={() => setEditingContainer(null)}
                              className="p-1.5 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-600 cursor-pointer"
                            >
                              <X className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        ) : (
                          <div className="flex items-center justify-end gap-1">
                            <button
                              type="button"
                              onClick={() => startEditing(rec)}
                              className="inline-flex items-center gap-1 px-2 py-1.5 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-800 text-[11px] font-bold cursor-pointer"
                              title="Edit BOE & Duty details"
                            >
                              <Edit3 className="w-3.5 h-3.5" />
                              <span>Edit</span>
                            </button>
                            <button
                              type="button"
                              onClick={() => handleRunAgent(rec.container)}
                              disabled={runningAgent}
                              className="p-1.5 rounded-lg bg-indigo-50 hover:bg-indigo-100 text-indigo-700 border border-indigo-200 cursor-pointer"
                              title="Sync LDB / Docs / ULIP for this container"
                            >
                              <RefreshCw className={`w-3.5 h-3.5 ${runningAgent ? 'animate-spin' : ''}`} />
                            </button>
                            {onSelectContainer && (
                              <button
                                type="button"
                                onClick={() => onSelectContainer(rec.container)}
                                className="p-1.5 rounded-lg bg-emerald-50 hover:bg-emerald-100 text-emerald-700 border border-emerald-200 cursor-pointer"
                                title="Open PL/CI Documents"
                              >
                                <FileText className="w-3.5 h-3.5" />
                              </button>
                            )}
                          </div>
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
  );
}
