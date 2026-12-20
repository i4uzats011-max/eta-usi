'use client';

import React, { useState, useEffect, useCallback, useMemo } from 'react';
import Link from 'next/link';
import TallyPrimeVoucherScreen, { TallyScreenVoucherType, TallyLedgerOption } from '@/components/TallyPrimeVoucherScreen';
import { buildTallySalesInvoicePdfDoc, formatTallyNumber } from '@/lib/tallyInvoicePdf';

export type TallyGatewayScreen =
  | 'gateway'
  | 'voucher'
  | 'master_menu'
  | 'create_ledger'
  | 'create_group'
  | 'create_stock'
  | 'chart'
  | 'daybook'
  | 'trial_balance'
  | 'profit_loss'
  | 'balance_sheet'
  | 'stock_summary'
  | 'cash_bank';

interface Props {
  username: string;
  userRole: string;
  ledgers: TallyLedgerOption[];
  groups: Array<{
    _id: string;
    groupName: string;
    parentGroupId?: string | null;
    primaryGroupName: string;
    groupNature: 'ASSETS' | 'LIABILITIES' | 'INCOME' | 'EXPENSES';
    level: number;
    pathNames?: string[];
    isPrimary?: boolean;
    totalLedgerCount?: number;
    totalActiveCount?: number;
    totalPendingCount?: number;
    netBalance?: number;
  }>;
  receiptCounts: { totalUniqueReceipts: number; mappedCount: number; unmappedCount: number };
  onRefreshAll: () => Promise<void>;
  onOpenLedgerModal: (ledger?: TallyLedgerOption | null, presetGroupId?: string) => void;
  onJumpToTab: (tab: 'ledgers' | 'mapping' | 'statement' | 'whatsapp') => void;
  onLogout: () => void;
  onOpenChangePassword: () => void;
  onBanner: (type: 'success' | 'error', msg: string) => void;
}

interface MenuItem {
  id: string;
  section: string;
  label: string;
  hotkey: string;
  action: () => void;
}

export default function TallyPrimeWorkspace({
  username,
  userRole,
  ledgers,
  groups,
  receiptCounts,
  onRefreshAll,
  onOpenLedgerModal,
  onJumpToTab,
  onLogout,
  onOpenChangePassword,
  onBanner,
}: Props) {
  const [screen, setScreen] = useState<TallyGatewayScreen>('gateway');
  const [voucherType, setVoucherType] = useState<TallyScreenVoucherType>('CONTRA');
  const [voucherMode, setVoucherMode] = useState<'ACCOUNTING' | 'ITEM_INVOICE'>('ACCOUNTING');
  const [tallyDate, setTallyDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [selectedIdx, setSelectedIdx] = useState(0);

  // Go To (Alt+G) Palette
  const [showGoTo, setShowGoTo] = useState(false);
  const [goToQuery, setGoToQuery] = useState('');

  // Help / Other Vouchers menu
  const [showOtherVouchers, setShowOtherVouchers] = useState(false);
  const [syncingMaster, setSyncingMaster] = useState(false);

  // Reports & Stock cache
  const [reports, setReports] = useState<any>(null);
  const [stockItems, setStockItems] = useState<any[]>([]);
  const [loadingReports, setLoadingReports] = useState(false);

  // Chart search / filter
  const [chartSearch, setChartSearch] = useState('');
  const [chartFilter, setChartFilter] = useState<'all' | 'pending_mobile' | 'active'>('all');
  const [selectedGroupFilter, setSelectedGroupFilter] = useState<string>('ALL');

  // Create Group Form (Tally screen)
  const [grpName, setGrpName] = useState('');
  const [grpParentId, setGrpParentId] = useState('');
  const [grpNature, setGrpNature] = useState<'ASSETS' | 'LIABILITIES' | 'INCOME' | 'EXPENSES'>('ASSETS');
  const [savingMaster, setSavingMaster] = useState(false);

  // Create Stock Item Form (Tally screen)
  const [stkName, setStkName] = useState('');
  const [stkUnit, setStkUnit] = useState<'CBM' | 'KG' | 'CTN'>('CBM');
  const [stkRateCbm, setStkRateCbm] = useState('0');
  const [stkRateKg, setStkRateKg] = useState('0');
  const [stkRateCtn, setStkRateCtn] = useState('0');

  const activeLedgers = useMemo(
    () => ledgers.filter((l) => Boolean(l.mobileNo) && l.activationStatus !== 'pending_mobile' && l.isActive !== false),
    [ledgers]
  );
  const pendingCount = ledgers.length - activeLedgers.length;

  const fetchReportsAndStock = useCallback(async () => {
    setLoadingReports(true);
    try {
      const [repRes, stkRes] = await Promise.all([
        fetch('/api/accounting/reports', { cache: 'no-store' }),
        fetch('/api/accounting/stock-items', { cache: 'no-store' }),
      ]);
      const [repData, stkData] = await Promise.all([repRes.json(), stkRes.json()]);
      if (repRes.ok) setReports(repData);
      if (stkRes.ok) setStockItems(stkData.items || []);
    } catch {
      // non-fatal
    } finally {
      setLoadingReports(false);
    }
  }, []);

  useEffect(() => {
    fetchReportsAndStock();
  }, [fetchReportsAndStock, ledgers.length]);

  const handleSyncMaster = async () => {
    setSyncingMaster(true);
    try {
      const res = await fetch('/api/accounting/master-import', { method: 'POST' });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Sync failed');
      onBanner(
        'success',
        `Master Imported: ${data.primaryGroupsCount} Primary Heads, ${data.subGroupsCreated} Sub-Groups, ${data.ledgersImported} Ledgers (${data.ledgersSkippedExisting} existing).`
      );
      await onRefreshAll();
      await fetchReportsAndStock();
    } catch (err: any) {
      onBanner('error', err?.message || 'Failed to sync master data');
    } finally {
      setSyncingMaster(false);
    }
  };

  const openVoucher = useCallback((vt: TallyScreenVoucherType) => {
    setVoucherType(vt);
    setVoucherMode(vt === 'SALE' || vt === 'PURCHASE' ? 'ITEM_INVOICE' : 'ACCOUNTING');
    setShowOtherVouchers(false);
    setScreen('voucher');
  }, []);

  const gatewayItems: MenuItem[] = useMemo(
    () => [
      { id: 'create', section: 'MASTERS', label: 'Create', hotkey: 'C', action: () => setScreen('master_menu') },
      { id: 'alter', section: 'MASTERS', label: 'Alter (Add Mobile / Edit)', hotkey: 'A', action: () => setScreen('chart') },
      { id: 'chart', section: 'MASTERS', label: `Chart of Accounts (${ledgers.length})`, hotkey: 'H', action: () => setScreen('chart') },
      { id: 'vouchers', section: 'TRANSACTIONS', label: 'Vouchers', hotkey: 'V', action: () => openVoucher('CONTRA') },
      { id: 'daybook', section: 'TRANSACTIONS', label: 'Day Book', hotkey: 'K', action: () => setScreen('daybook') },
      { id: 'mapping', section: 'UTILITIES', label: `Map Receipts (${receiptCounts.unmappedCount} Unmapped)`, hotkey: 'M', action: () => onJumpToTab('mapping') },
      { id: 'whatsapp', section: 'UTILITIES', label: 'WhatsApp Automation', hotkey: 'W', action: () => onJumpToTab('whatsapp') },
      { id: 'bs', section: 'REPORTS', label: 'Balance Sheet', hotkey: 'B', action: () => setScreen('balance_sheet') },
      { id: 'pl', section: 'REPORTS', label: 'Profit & Loss A/c', hotkey: 'P', action: () => setScreen('profit_loss') },
      { id: 'stock', section: 'REPORTS', label: `Stock Summary (${stockItems.length})`, hotkey: 'S', action: () => setScreen('stock_summary') },
      { id: 'tb', section: 'REPORTS', label: 'Trial Balance (Display Reports)', hotkey: 'D', action: () => setScreen('trial_balance') },
      { id: 'cash', section: 'REPORTS', label: 'Cash / Bank Summary', hotkey: 'N', action: () => setScreen('cash_bank') },
      { id: 'statement', section: 'REPORTS', label: 'Ledger Khata & Same-Mobile Profile', hotkey: 'L', action: () => onJumpToTab('statement') },
      { id: 'quit', section: 'SYSTEM', label: 'Switch to Dark EasyAccount View', hotkey: 'Q', action: () => onJumpToTab('ledgers') },
    ],
    [ledgers.length, openVoucher, onJumpToTab, receiptCounts.unmappedCount, stockItems.length]
  );

  // Authentic TallyPrime keyboard shortcuts (F4..F10, Alt+G Go To, Gateway arrows + hotkeys, Esc back)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const inInput = target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT');

      if (e.altKey && e.key.toLowerCase() === 'g') {
        e.preventDefault();
        setShowGoTo((prev) => !prev);
        setGoToQuery('');
        return;
      }

      if (e.key === 'F4') {
        e.preventDefault();
        openVoucher('CONTRA');
      } else if (e.altKey && e.key === '5') {
        e.preventDefault();
        openVoucher('PAYMENT');
      } else if (e.key === 'F6') {
        e.preventDefault();
        openVoucher('RECEIPT');
      } else if (e.key === 'F7') {
        e.preventDefault();
        openVoucher('JOURNAL');
      } else if (e.ctrlKey && e.key === 'F8') {
        e.preventDefault();
        openVoucher('CREDIT_NOTE');
      } else if (e.key === 'F8') {
        e.preventDefault();
        openVoucher('SALE');
      } else if (e.ctrlKey && e.key === 'F9') {
        e.preventDefault();
        openVoucher('DEBIT_NOTE');
      } else if (e.key === 'F9') {
        e.preventDefault();
        openVoucher('PURCHASE');
      } else if (e.key === 'F10') {
        e.preventDefault();
        setShowOtherVouchers((p) => !p);
      } else if (showGoTo && e.key === 'Escape') {
        e.preventDefault();
        setShowGoTo(false);
      } else if (!inInput && screen === 'gateway' && !showGoTo) {
        if (e.key === 'ArrowDown') {
          e.preventDefault();
          setSelectedIdx((i) => (i + 1) % gatewayItems.length);
        } else if (e.key === 'ArrowUp') {
          e.preventDefault();
          setSelectedIdx((i) => (i - 1 + gatewayItems.length) % gatewayItems.length);
        } else if (e.key === 'Enter') {
          e.preventDefault();
          gatewayItems[selectedIdx]?.action();
        } else if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) {
          const match = gatewayItems.find((it) => it.hotkey.toLowerCase() === e.key.toLowerCase());
          if (match) {
            e.preventDefault();
            match.action();
          }
        }
      } else if (!inInput && e.key === 'Escape' && screen !== 'gateway') {
        e.preventDefault();
        setScreen('gateway');
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [gatewayItems, openVoucher, screen, selectedIdx, showGoTo]);

  const handleCreateGroup = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingMaster(true);
    try {
      const res = await fetch('/api/accounting/groups', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          groupName: grpName.trim(),
          parentGroupId: grpParentId || null,
          groupNature: grpNature,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to create group');
      onBanner('success', `Created Tally Group "${data.group.groupName}".`);
      setGrpName('');
      await onRefreshAll();
      setScreen('chart');
    } catch (err: any) {
      onBanner('error', err?.message || 'Group creation error');
    } finally {
      setSavingMaster(false);
    }
  };

  const handleCreateStockItem = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingMaster(true);
    try {
      const res = await fetch('/api/accounting/stock-items', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          itemName: stkName.trim(),
          defaultUnit: stkUnit,
          defaultRateCbm: Number(stkRateCbm) || 0,
          defaultRateKg: Number(stkRateKg) || 0,
          defaultRateCtn: Number(stkRateCtn) || 0,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to create stock item');
      onBanner('success', `Created Stock Item "${data.item.itemName}" (${stkUnit}).`);
      setStkName('');
      await fetchReportsAndStock();
      setScreen('stock_summary');
    } catch (err: any) {
      onBanner('error', err?.message || 'Stock item creation error');
    } finally {
      setSavingMaster(false);
    }
  };

  const filteredChartLedgers = useMemo(() => {
    const q = chartSearch.trim().toLowerCase();
    return ledgers.filter((l) => {
      const isAct = Boolean(l.mobileNo) && l.activationStatus !== 'pending_mobile' && l.isActive !== false;
      if (chartFilter === 'active' && !isAct) return false;
      if (chartFilter === 'pending_mobile' && isAct) return false;
      if (selectedGroupFilter !== 'ALL') {
        const gMatch = String(l.groupId || '') === selectedGroupFilter || String(l.groupName || '') === selectedGroupFilter;
        if (!gMatch) return false;
      }
      if (q) {
        return `${l.ledgerName} ${l.ledgerCode} ${l.mobileNo} ${l.groupName || ''} ${l.primaryGroup || ''}`
          .toLowerCase()
          .includes(q);
      }
      return true;
    });
  }, [ledgers, chartSearch, chartFilter, selectedGroupFilter]);

  const exportCsv = (filename: string, headers: string[], rows: (string | number)[][]) => {
    const esc = (v: string | number) => `"${String(v ?? '').replace(/"/g, '""')}"`;
    const csv = [headers.map(esc).join(','), ...rows.map((r) => r.map(esc).join(','))].join('\n');
    const blob = new Blob(['\uFEFF' + csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.click();
    URL.revokeObjectURL(url);
  };

  const goToOptions = useMemo(() => {
    const base = gatewayItems.map((g) => ({ title: g.label, category: g.section, run: g.action }));
    const voucherOpts: Array<{ title: string; category: string; run: () => void }> = [
      { title: 'F4: Contra Voucher', category: 'VOUCHERS', run: () => openVoucher('CONTRA') },
      { title: 'F5: Payment Voucher', category: 'VOUCHERS', run: () => openVoucher('PAYMENT') },
      { title: 'F6: Receipt Voucher', category: 'VOUCHERS', run: () => openVoucher('RECEIPT') },
      { title: 'F7: Journal Voucher', category: 'VOUCHERS', run: () => openVoucher('JOURNAL') },
      { title: 'F8: Sales Invoice (CBM/KG/CTN + PDF)', category: 'VOUCHERS', run: () => openVoucher('SALE') },
      { title: 'F9: Purchase Voucher', category: 'VOUCHERS', run: () => openVoucher('PURCHASE') },
      { title: 'Ctrl+F8: Credit Note', category: 'VOUCHERS', run: () => openVoucher('CREDIT_NOTE') },
      { title: 'Ctrl+F9: Debit Note', category: 'VOUCHERS', run: () => openVoucher('DEBIT_NOTE') },
      { title: 'Create Ledger (Profiling / Mobile Active)', category: 'MASTERS', run: () => onOpenLedgerModal(null) },
      { title: 'Create Group / Nested Sub-Group', category: 'MASTERS', run: () => setScreen('create_group') },
      { title: 'Create Stock Item (CBM/KG/CTN)', category: 'MASTERS', run: () => setScreen('create_stock') },
    ];
    const all = [...voucherOpts, ...base];
    const q = goToQuery.trim().toLowerCase();
    return q ? all.filter((x) => `${x.title} ${x.category}`.toLowerCase().includes(q)) : all;
  }, [gatewayItems, goToQuery, onOpenLedgerModal, openVoucher]);

  const screenTitle =
    screen === 'gateway'
      ? 'Gateway of Tally'
      : screen === 'master_menu'
      ? 'Master Creation'
      : screen === 'create_group'
      ? 'Group Creation'
      : screen === 'create_stock'
      ? 'Stock Item Creation'
      : screen === 'chart'
      ? 'List of Accounts (Chart of Accounts)'
      : screen === 'daybook'
      ? 'Day Book'
      : screen === 'trial_balance'
      ? 'Trial Balance'
      : screen === 'profit_loss'
      ? 'Profit & Loss A/c'
      : screen === 'balance_sheet'
      ? 'Balance Sheet'
      : screen === 'stock_summary'
      ? 'Stock Summary (CBM / KG / CTN)'
      : 'Cash / Bank Book(s)';

  return (
    <div className="min-h-screen bg-[#EBF2F7] text-black flex flex-col font-sans select-none">
      {/* ─── TOP TALLYPRIME ROYAL BLUE BAR (#2B62A3) ─── */}
      <header className="bg-gradient-to-b from-[#2F66AD] to-[#265797] text-white px-3 py-1.5 flex flex-wrap items-center justify-between gap-2 border-b border-[#1A3F73] shadow-sm">
        <div className="flex items-center gap-4 text-xs">
          <div className="leading-none pr-2 border-r border-white/20">
            <span className="font-black text-sm tracking-tight block">
              Tally<span className="text-[#FFE699]">Prime</span>
            </span>
            <span className="text-[9px] tracking-widest uppercase text-[#B8D4F0]">SILVER · USI CLONE</span>
          </div>

          <div className="hidden md:flex items-center gap-3">
            <button type="button" onClick={() => setScreen('gateway')} className="hover:underline cursor-pointer">
              <span className="text-[#99C7FF] font-bold underline">K</span>: Company
            </button>
            <button type="button" onClick={onRefreshAll} className="hover:underline cursor-pointer">
              <span className="text-[#99C7FF] font-bold underline">Y</span>: Refresh
            </button>
            <button type="button" onClick={() => onJumpToTab('mapping')} className="hover:underline cursor-pointer">
              <span className="text-[#99C7FF] font-bold underline">Z</span>: Receipts ({receiptCounts.unmappedCount})
            </button>
          </div>
        </div>

        {/* Center Crisp G: Go To Button */}
        <button
          type="button"
          onClick={() => {
            setShowGoTo(true);
            setGoToQuery('');
          }}
          className="px-6 py-1 bg-[#F2F4F7] hover:bg-white text-black font-bold text-xs rounded-[2px] border border-[#1A3F73] shadow cursor-pointer flex items-center gap-1"
        >
          <span className="text-[#1E5AA8] underline font-black">G</span>
          <span>: Go To</span>
          <span className="text-[10px] text-[#64748B] ml-1">(Alt+G)</span>
        </button>

        {/* Right Top Utilities matching TallyPrime screenshot */}
        <div className="flex flex-wrap items-center gap-2.5 text-xs">
          <button
            type="button"
            disabled={syncingMaster}
            onClick={handleSyncMaster}
            className="hover:underline cursor-pointer disabled:opacity-60"
            title="Sync 1,105 Master Accounts from ACCOUTS DATA/MASTOR/"
          >
            <span className="text-[#99C7FF] font-bold underline">O</span>: {syncingMaster ? 'Syncing...' : 'Import'}
          </button>

          <button
            type="button"
            onClick={() =>
              exportCsv(
                'Tally_Ledgers_Master.csv',
                ['Code', 'Ledger Name', 'Primary Group', 'Sub Group', 'Status', 'Mobile', 'Balance'],
                ledgers.map((l) => [
                  l.ledgerCode,
                  l.ledgerName,
                  l.primaryGroup || '',
                  l.groupName || '',
                  l.mobileNo ? 'ACTIVE' : 'PENDING_MOBILE',
                  l.mobileNo || '',
                  l.currentBalance || 0,
                ])
              )
            }
            className="hover:underline cursor-pointer"
          >
            <span className="text-[#99C7FF] font-bold underline">E</span>: Export
          </button>

          <button type="button" onClick={() => onJumpToTab('whatsapp')} className="hover:underline cursor-pointer">
            <span className="text-[#99C7FF] font-bold underline">M</span>: WhatsApp
          </button>

          <button type="button" onClick={() => onJumpToTab('ledgers')} className="px-2 py-0.5 bg-[#1B3F72] hover:bg-[#143058] rounded text-[11px] font-bold border border-white/25 cursor-pointer">
            EasyAccount Dark View
          </button>

          <Link href="/whatsapp" className="text-[11px] text-[#B8D4F0] hover:text-white">
            QR Bot
          </Link>
          <button type="button" onClick={onOpenChangePassword} className="text-[11px] text-[#B8D4F0] hover:text-white cursor-pointer">
            @{username} ({userRole})
          </button>
          <button type="button" onClick={onLogout} className="text-[11px] text-[#FFD1D1] hover:text-white cursor-pointer font-bold">
            Logout
          </button>
        </div>
      </header>

      {/* ─── MAIN WORKSPACE + RIGHT TALLY FUNCTION BUTTON SIDEBAR ─── */}
      <div className="flex-1 flex overflow-hidden">
        {/* LEFT/CENTER WORKSPACE AREA */}
        <div className="flex-1 flex flex-col overflow-auto">
          {screen === 'voucher' ? (
            <TallyPrimeVoucherScreen
              voucherType={voucherType}
              voucherMode={voucherMode}
              date={tallyDate}
              onChangeDate={setTallyDate}
              allLedgers={ledgers}
              onSwitchVoucherType={setVoucherType}
              onToggleMode={() => setVoucherMode((m) => (m === 'ITEM_INVOICE' ? 'ACCOUNTING' : 'ITEM_INVOICE'))}
              onActivateLedgerInline={(l) => onOpenLedgerModal(l)}
              onSaved={async () => {
                await onRefreshAll();
                await fetchReportsAndStock();
              }}
              onClose={() => setScreen('gateway')}
              onBanner={onBanner}
            />
          ) : (
            <div className="flex-1 flex flex-col bg-white border-r border-[#8FAFD1]">
              {/* Pale Ice-Blue Sub-Header Bar */}
              <div className="bg-[#C4DCF4] border-b border-[#8FAFD1] px-3 py-1 flex items-center justify-between text-xs font-bold text-black">
                <span>{screenTitle}</span>
                <span className="uppercase">U.S INTERNATIONAL</span>
                {screen !== 'gateway' ? (
                  <button
                    type="button"
                    onClick={() => setScreen('gateway')}
                    className="px-2 py-0.5 hover:bg-[#9DC2E8] rounded font-black cursor-pointer"
                    title="Esc: Back to Gateway"
                  >
                    ×
                  </button>
                ) : (
                  <span className="text-[11px] text-[#1E5AA8]">FY 2026-27</span>
                )}
              </div>

              {/* ═══ SCREEN 1: GATEWAY OF TALLY (AUTHENTIC SPLIT PANE) ═══ */}
              {screen === 'gateway' && (
                <div className="flex-1 grid grid-cols-1 lg:grid-cols-12 bg-[#F7FAFC]">
                  {/* Left Pane: Company Info & Live Master Metrics */}
                  <div className="lg:col-span-6 border-r border-[#CBD5E1] p-6 flex flex-col justify-between bg-white">
                    <div className="space-y-6">
                      <div className="grid grid-cols-2 gap-4 pb-4 border-b border-[#E2E8F0] text-xs">
                        <div>
                          <div className="text-[10px] font-bold uppercase text-[#64748B]">CURRENT PERIOD</div>
                          <div className="font-bold text-black mt-0.5">1-Apr-2026 to 31-Mar-2027</div>
                        </div>
                        <div className="text-right">
                          <div className="text-[10px] font-bold uppercase text-[#64748B]">CURRENT DATE</div>
                          <div className="font-bold text-black mt-0.5">{tallyDate}</div>
                        </div>
                      </div>

                      <div>
                        <div className="grid grid-cols-12 text-[10px] font-bold uppercase text-[#64748B] border-b border-[#CBD5E1] pb-1 mb-2">
                          <span className="col-span-8">NAME OF COMPANY</span>
                          <span className="col-span-4 text-right">DATE OF LAST ENTRY</span>
                        </div>
                        <div className="grid grid-cols-12 text-xs font-bold text-black bg-[#EBF3FB] px-2 py-1.5 border border-[#B8D4F0]">
                          <span className="col-span-8">U.S INTERNATIONAL</span>
                          <span className="col-span-4 text-right font-normal">
                            {reports?.dayBook?.vouchers?.[0]?.date || '20-Dec-2026'}
                          </span>
                        </div>
                      </div>

                      {/* Account Master & Mobile Activation Gate Summary */}
                      <div className="p-4 bg-[#F8FAFC] border border-[#CBD5E1] space-y-2.5 text-xs">
                        <div className="font-bold text-[#1E5AA8] flex items-center justify-between">
                          <span>Account Master &amp; Profiling Summary</span>
                          <span className="font-mono text-[11px] bg-[#E2E8F0] px-2 py-0.5 text-black">
                            {groups.length} Groups · {ledgers.length} Ledgers
                          </span>
                        </div>
                        <div className="grid grid-cols-3 gap-2 text-center">
                          <div className="bg-white border border-[#CBD5E1] p-2">
                            <div className="text-[10px] text-[#64748B] uppercase">Active (Mobile Linked)</div>
                            <div className="text-base font-black text-emerald-700">{activeLedgers.length}</div>
                          </div>
                          <div className="bg-[#FFF9E6] border border-[#E2B93B] p-2">
                            <div className="text-[10px] text-[#8A6D1B] uppercase">Pending Mobile</div>
                            <div className="text-base font-black text-[#8A6D1B]">{pendingCount}</div>
                          </div>
                          <div className="bg-white border border-[#CBD5E1] p-2">
                            <div className="text-[10px] text-[#64748B] uppercase">Unmapped Receipts</div>
                            <div className="text-base font-black text-[#1E5AA8]">{receiptCounts.unmappedCount}</div>
                          </div>
                        </div>
                        <div className="flex flex-wrap gap-2 pt-1">
                          <button
                            type="button"
                            onClick={() => {
                              setChartFilter('pending_mobile');
                              setScreen('chart');
                            }}
                            className="px-3 py-1 bg-[#1E5AA8] hover:bg-[#17488A] text-white font-bold text-[11px] cursor-pointer"
                          >
                            Add Mobile to Activate Ledgers ({pendingCount})
                          </button>
                          <button
                            type="button"
                            onClick={() => onOpenLedgerModal(null)}
                            className="px-3 py-1 bg-white hover:bg-[#EBF3FB] border border-[#8FAFD1] text-[#1E5AA8] font-bold text-[11px] cursor-pointer"
                          >
                            + Create New Ledger
                          </button>
                        </div>
                      </div>
                    </div>

                    <div className="text-[11px] text-[#64748B] pt-4 border-t border-[#E2E8F0]">
                      Tip: Use <b>↑ / ↓</b> + <b>Enter</b>, underlined keys (<b>V</b>, <b>K</b>, <b>H</b>, <b>B</b>, <b>P</b>), or right-side <b>F4–F10</b> buttons. Press <b>Ctrl+A</b> to accept entries.
                    </div>
                  </div>

                  {/* Right Pane: Centered Classic Gateway of Tally Box */}
                  <div className="lg:col-span-6 p-6 flex items-center justify-center bg-[#EEF4FA]">
                    <div className="w-full max-w-sm bg-white border border-[#6E97C5] shadow-md">
                      <div className="bg-[#2B62A3] text-white text-center font-bold text-xs py-1.5 border-b border-[#1A3F73]">
                        Gateway of Tally
                      </div>
                      <div className="py-2 text-xs">
                        {gatewayItems.map((item, i) => {
                          const prevSec = i > 0 ? gatewayItems[i - 1].section : null;
                          const showHeader = item.section !== prevSec;
                          const selected = selectedIdx === i;
                          const hiIdx = item.label.toLowerCase().indexOf(item.hotkey.toLowerCase());
                          return (
                            <React.Fragment key={item.id}>
                              {showHeader && (
                                <div className="px-5 pt-2 pb-0.5 text-[10px] font-bold uppercase tracking-wider text-[#64748B]">
                                  {item.section}
                                </div>
                              )}
                              <button
                                type="button"
                                onMouseEnter={() => setSelectedIdx(i)}
                                onClick={item.action}
                                className={`w-full text-left px-7 py-1 flex items-center justify-between cursor-pointer ${
                                  selected ? 'bg-[#FFE699] font-bold text-black' : 'hover:bg-[#FFF8DC] text-black'
                                }`}
                              >
                                <span>
                                  {hiIdx >= 0 ? (
                                    <>
                                      {item.label.slice(0, hiIdx)}
                                      <span className="text-[#1E5AA8] font-black underline">{item.label[hiIdx]}</span>
                                      {item.label.slice(hiIdx + 1)}
                                    </>
                                  ) : (
                                    <>
                                      <span className="text-[#1E5AA8] font-black underline mr-1.5">{item.hotkey}:</span>
                                      {item.label}
                                    </>
                                  )}
                                </span>
                                <span className="text-[10px] font-mono text-[#64748B]">{item.hotkey}</span>
                              </button>
                            </React.Fragment>
                          );
                        })}
                      </div>
                    </div>
                  </div>
                </div>
              )}

              {/* ═══ SCREEN 2: MASTER CREATION MENU ═══ */}
              {screen === 'master_menu' && (
                <div className="flex-1 p-8 flex items-center justify-center bg-[#EEF4FA]">
                  <div className="w-full max-w-sm bg-white border border-[#6E97C5] shadow-md">
                    <div className="bg-[#2B62A3] text-white text-center font-bold text-xs py-1.5">Master Creation</div>
                    <div className="p-2 space-y-1 text-xs">
                      <div className="px-3 pt-1 text-[10px] font-bold text-[#64748B] uppercase">Accounting Masters</div>
                      <button
                        type="button"
                        onClick={() => setScreen('create_group')}
                        className="w-full text-left px-5 py-1.5 hover:bg-[#FFE699] font-bold cursor-pointer"
                      >
                        Group (Primary / Nested Sub-Group)
                      </button>
                      <button
                        type="button"
                        onClick={() => onOpenLedgerModal(null)}
                        className="w-full text-left px-5 py-1.5 hover:bg-[#FFE699] font-bold cursor-pointer"
                      >
                        Ledger (Profiling or Mobile Active)
                      </button>
                      <div className="px-3 pt-2 text-[10px] font-bold text-[#64748B] uppercase">Inventory Masters</div>
                      <button
                        type="button"
                        onClick={() => setScreen('create_stock')}
                        className="w-full text-left px-5 py-1.5 hover:bg-[#FFE699] font-bold cursor-pointer"
                      >
                        Stock Item (CBM / KG / CTN)
                      </button>
                    </div>
                  </div>
                </div>
              )}

              {/* ═══ SCREEN 3: GROUP CREATION ═══ */}
              {screen === 'create_group' && (
                <div className="flex-1 p-6 flex items-start justify-center bg-[#EEF4FA]">
                  <form onSubmit={handleCreateGroup} className="w-full max-w-lg bg-white border border-[#6E97C5] p-5 space-y-3 text-xs shadow">
                    <div className="font-bold text-sm text-[#1E5AA8] border-b border-[#CBD5E1] pb-1.5">
                      Accounting Group Creation (Supports Unlimited Sub-Groups)
                    </div>
                    <div>
                      <label className="font-bold block mb-1">Name:</label>
                      <input
                        type="text"
                        required
                        value={grpName}
                        onChange={(e) => setGrpName(e.target.value)}
                        placeholder="e.g. KANIKA-SALES or North Delhi Debtors"
                        className="w-full px-2.5 py-1.5 border border-[#3B7DD8] bg-[#FFE699] font-bold outline-none"
                      />
                    </div>
                    <div>
                      <label className="font-bold block mb-1">Under Group (Blank = New Primary Head):</label>
                      <select
                        value={grpParentId}
                        onChange={(e) => setGrpParentId(e.target.value)}
                        className="w-full px-2.5 py-1.5 border border-[#CBD5E1] bg-white"
                      >
                        <option value="">♦ Primary Head</option>
                        {groups.map((g) => (
                          <option key={g._id} value={g._id}>
                            {(g.pathNames && g.pathNames.length ? g.pathNames.join(' → ') : g.groupName)}
                          </option>
                        ))}
                      </select>
                    </div>
                    {!grpParentId && (
                      <div>
                        <label className="font-bold block mb-1">Nature of Group:</label>
                        <select
                          value={grpNature}
                          onChange={(e) => setGrpNature(e.target.value as any)}
                          className="w-full px-2.5 py-1.5 border border-[#CBD5E1] bg-white"
                        >
                          <option value="ASSETS">Assets</option>
                          <option value="LIABILITIES">Liabilities</option>
                          <option value="INCOME">Income</option>
                          <option value="EXPENSES">Expenses</option>
                        </select>
                      </div>
                    )}
                    <div className="flex justify-end gap-2 pt-2 border-t border-[#E2E8F0]">
                      <button type="button" onClick={() => setScreen('gateway')} className="px-3 py-1 bg-[#E2E8F0] font-bold cursor-pointer">
                        Cancel
                      </button>
                      <button type="submit" disabled={savingMaster} className="px-4 py-1 bg-[#1E5AA8] text-white font-bold cursor-pointer">
                        {savingMaster ? 'Saving...' : 'Accept (Save Group)'}
                      </button>
                    </div>
                  </form>
                </div>
              )}

              {/* ═══ SCREEN 4: STOCK ITEM CREATION ═══ */}
              {screen === 'create_stock' && (
                <div className="flex-1 p-6 flex items-start justify-center bg-[#EEF4FA]">
                  <form onSubmit={handleCreateStockItem} className="w-full max-w-lg bg-white border border-[#6E97C5] p-5 space-y-3 text-xs shadow">
                    <div className="font-bold text-sm text-[#1E5AA8] border-b border-[#CBD5E1] pb-1.5">
                      Stock Item Creation (CBM / KG / CTN Billing Units)
                    </div>
                    <div>
                      <label className="font-bold block mb-1">Name:</label>
                      <input
                        type="text"
                        required
                        value={stkName}
                        onChange={(e) => setStkName(e.target.value)}
                        placeholder="e.g. CUTTING MACHINE / LED TUBELIGHT"
                        className="w-full px-2.5 py-1.5 border border-[#3B7DD8] bg-[#FFE699] font-bold outline-none"
                      />
                    </div>
                    <div>
                      <label className="font-bold block mb-1">Default Unit:</label>
                      <select value={stkUnit} onChange={(e) => setStkUnit(e.target.value as any)} className="w-full px-2.5 py-1.5 border border-[#CBD5E1]">
                        <option value="CBM">CBM</option>
                        <option value="KG">KG (Weight)</option>
                        <option value="CTN">CTN (Carton)</option>
                      </select>
                    </div>
                    <div className="grid grid-cols-3 gap-2">
                      <div>
                        <label className="block mb-1 font-bold">Rate / CBM (₹)</label>
                        <input type="number" value={stkRateCbm} onChange={(e) => setStkRateCbm(e.target.value)} className="w-full px-2 py-1 border border-[#CBD5E1] text-right" />
                      </div>
                      <div>
                        <label className="block mb-1 font-bold">Rate / KG (₹)</label>
                        <input type="number" value={stkRateKg} onChange={(e) => setStkRateKg(e.target.value)} className="w-full px-2 py-1 border border-[#CBD5E1] text-right" />
                      </div>
                      <div>
                        <label className="block mb-1 font-bold">Rate / CTN (₹)</label>
                        <input type="number" value={stkRateCtn} onChange={(e) => setStkRateCtn(e.target.value)} className="w-full px-2 py-1 border border-[#CBD5E1] text-right" />
                      </div>
                    </div>
                    <div className="flex justify-end gap-2 pt-2 border-t border-[#E2E8F0]">
                      <button type="button" onClick={() => setScreen('gateway')} className="px-3 py-1 bg-[#E2E8F0] font-bold cursor-pointer">
                        Cancel
                      </button>
                      <button type="submit" disabled={savingMaster} className="px-4 py-1 bg-[#1E5AA8] text-white font-bold cursor-pointer">
                        {savingMaster ? 'Saving...' : 'Accept (Save Item)'}
                      </button>
                    </div>
                  </form>
                </div>
              )}

              {/* ═══ SCREEN 5: CHART OF ACCOUNTS & PROFILING ACTIVATION ═══ */}
              {screen === 'chart' && (
                <div className="flex-1 grid grid-cols-1 lg:grid-cols-12 min-h-[540px] text-xs">
                  <div className="lg:col-span-4 border-r border-[#CBD5E1] p-3 bg-[#F8FAFC] overflow-y-auto max-h-[620px] space-y-1">
                    <div className="flex items-center justify-between pb-2 mb-2 border-b border-[#CBD5E1]">
                      <span className="font-bold text-[#1E5AA8]">Groups ({groups.length})</span>
                      <button
                        type="button"
                        onClick={() => setScreen('create_group')}
                        className="px-2 py-0.5 bg-[#1E5AA8] text-white text-[10px] font-bold cursor-pointer"
                      >
                        + Sub-Group
                      </button>
                    </div>
                    <button
                      type="button"
                      onClick={() => setSelectedGroupFilter('ALL')}
                      className={`w-full text-left px-2 py-1 font-bold cursor-pointer ${
                        selectedGroupFilter === 'ALL' ? 'bg-[#FFE699]' : 'hover:bg-[#EBF3FB]'
                      }`}
                    >
                      All Groups ({ledgers.length})
                    </button>
                    {groups.map((g) => (
                      <button
                        key={g._id}
                        type="button"
                        onClick={() => setSelectedGroupFilter(g._id)}
                        style={{ paddingLeft: `${8 + (g.level || 0) * 14}px` }}
                        className={`w-full text-left py-1 pr-2 flex justify-between cursor-pointer ${
                          selectedGroupFilter === g._id ? 'bg-[#FFE699] font-bold' : 'hover:bg-[#EBF3FB]'
                        }`}
                      >
                        <span className={g.isPrimary ? 'font-bold text-[#1E5AA8]' : ''}>{g.groupName}</span>
                        <span className="font-mono text-[10px] text-[#64748B]">{g.totalLedgerCount ?? ''}</span>
                      </button>
                    ))}
                  </div>

                  <div className="lg:col-span-8 p-3 flex flex-col max-h-[620px]">
                    <div className="flex flex-wrap items-center justify-between gap-2 pb-2 mb-2 border-b border-[#CBD5E1]">
                      <input
                        type="text"
                        value={chartSearch}
                        onChange={(e) => setChartSearch(e.target.value)}
                        placeholder="Search Ledger Name / Mobile / Group..."
                        className="flex-1 min-w-[200px] px-2.5 py-1 border border-[#3B7DD8] bg-[#FFFDF2] outline-none"
                      />
                      <div className="flex gap-1">
                        {(['all', 'pending_mobile', 'active'] as const).map((f) => (
                          <button
                            key={f}
                            type="button"
                            onClick={() => setChartFilter(f)}
                            className={`px-2.5 py-1 font-bold border cursor-pointer ${
                              chartFilter === f ? 'bg-[#1E5AA8] text-white border-[#1E5AA8]' : 'bg-white border-[#CBD5E1]'
                            }`}
                          >
                            {f === 'all' ? `All (${ledgers.length})` : f === 'pending_mobile' ? `Pending (${pendingCount})` : `Active (${activeLedgers.length})`}
                          </button>
                        ))}
                      </div>
                    </div>

                    <div className="overflow-auto flex-1 border border-[#CBD5E1]">
                      <table className="w-full text-left border-collapse">
                        <thead className="bg-[#EEF4FA] border-b border-[#BFBFBF] sticky top-0 text-[11px]">
                          <tr>
                            <th className="p-2">Particulars (Ledger Name)</th>
                            <th className="p-2">Under Group</th>
                            <th className="p-2">Mobile Status</th>
                            <th className="p-2 text-right">Closing Balance</th>
                            <th className="p-2 text-right">Action</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-[#E2E8F0]">
                          {filteredChartLedgers.slice(0, 250).map((l) => {
                            const isAct = Boolean(l.mobileNo) && l.activationStatus !== 'pending_mobile';
                            return (
                              <tr key={l._id} className="hover:bg-[#FFF8DC]">
                                <td className="p-1.5 font-bold">{l.ledgerName}</td>
                                <td className="p-1.5 text-[#475569]">{l.groupName || l.primaryGroup}</td>
                                <td className="p-1.5">
                                  {isAct ? (
                                    <span className="text-emerald-700 font-bold">✓ {l.mobileNo}</span>
                                  ) : (
                                    <span className="text-[#8A6D1B] bg-[#FFF3C4] px-1.5 py-0.5 font-semibold">Pending Mobile</span>
                                  )}
                                </td>
                                <td className="p-1.5 text-right font-mono">{formatTallyNumber(Math.abs(l.currentBalance))} {l.currentBalance < 0 ? 'Cr' : 'Dr'}</td>
                                <td className="p-1.5 text-right">
                                  <button
                                    type="button"
                                    onClick={() => onOpenLedgerModal(l)}
                                    className={`px-2 py-0.5 text-[11px] font-bold cursor-pointer ${
                                      isAct ? 'bg-[#E2E8F0] text-black' : 'bg-[#1E5AA8] text-white'
                                    }`}
                                  >
                                    {isAct ? 'Alter' : '+ Add Mobile & Activate'}
                                  </button>
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                  </div>
                </div>
              )}

              {/* ═══ SCREEN 6: DAY BOOK ═══ */}
              {screen === 'daybook' && (
                <div className="flex-1 p-4 overflow-auto text-xs space-y-3">
                  <div className="flex items-center justify-between">
                    <span className="font-bold">Day Book ({reports?.dayBook?.count || 0} Vouchers)</span>
                    <button
                      type="button"
                      onClick={() => openVoucher('CONTRA')}
                      className="px-3 py-1 bg-[#1E5AA8] text-white font-bold cursor-pointer"
                    >
                      + New Voucher
                    </button>
                  </div>
                  <div className="border border-[#CBD5E1] overflow-x-auto">
                    <table className="w-full text-left border-collapse">
                      <thead className="bg-[#EEF4FA] border-b border-[#BFBFBF]">
                        <tr>
                          <th className="p-2">Date</th>
                          <th className="p-2">Particulars</th>
                          <th className="p-2">Vch Type</th>
                          <th className="p-2">Vch No.</th>
                          <th className="p-2 text-right">Debit</th>
                          <th className="p-2 text-right">Credit</th>
                          <th className="p-2 text-right">PDF</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[#E2E8F0]">
                        {(reports?.dayBook?.vouchers || []).map((v: any) => (
                          <tr key={v._id} className="hover:bg-[#FFF8DC]">
                            <td className="p-2 font-mono">{v.date}</td>
                            <td className="p-2 font-bold">
                              {v.ledgerName}
                              {v.contraLedgerName ? ` ↔ ${v.contraLedgerName}` : ''}
                            </td>
                            <td className="p-2">{v.entryType}</td>
                            <td className="p-2 font-mono">{v.voucherNo}</td>
                            <td className="p-2 text-right font-mono">{Number(v.debit) > 0 ? formatTallyNumber(v.debit) : ''}</td>
                            <td className="p-2 text-right font-mono">{Number(v.credit) > 0 ? formatTallyNumber(v.credit) : ''}</td>
                            <td className="p-2 text-right">
                              {v.entryType === 'SALE' && (
                                <button
                                  type="button"
                                  onClick={() => {
                                    const doc = buildTallySalesInvoicePdfDoc({
                                      companyName: 'U.S INTERNATIONAL',
                                      invoiceNo: v.voucherNo,
                                      dated: v.date,
                                      consigneeName: v.consigneeName || v.ledgerName,
                                      buyerName: v.buyerName || v.ledgerName,
                                      items: Array.isArray(v.stockItems) && v.stockItems.length
                                        ? v.stockItems
                                        : [{ marksAndNos: '', packages: '1', description: v.narration || 'Cargo Charges', selectedQty: 1, rate: Number(v.debit || v.credit || 0), unit: 'CBM', amount: Number(v.debit || v.credit || 0) }],
                                    });
                                    doc.save(`${v.voucherNo}.pdf`);
                                  }}
                                  className="px-2 py-0.5 bg-[#1E5AA8] text-white font-bold text-[10px] cursor-pointer"
                                >
                                  Print PDF
                                </button>
                              )}
                            </td>
                          </tr>
                        ))}
                        {(reports?.dayBook?.vouchers || []).length === 0 && (
                          <tr>
                            <td colSpan={7} className="p-6 text-center text-[#64748B]">
                              No vouchers entered yet. Press F4..F9 or click &ldquo;+ New Voucher&rdquo;.
                            </td>
                          </tr>
                        )}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}

              {/* ═══ SCREEN 7: TRIAL BALANCE ═══ */}
              {screen === 'trial_balance' && reports && (
                <div className="flex-1 p-4 overflow-auto text-xs space-y-2">
                  <div className="font-bold text-[#1E5AA8]">Trial Balance — Closing Balances</div>
                  <div className="border border-[#CBD5E1]">
                    <table className="w-full text-left border-collapse">
                      <thead className="bg-[#EEF4FA] border-b border-[#BFBFBF]">
                        <tr>
                          <th className="p-2">Particulars (Primary Group)</th>
                          <th className="p-2 text-center">Ledgers</th>
                          <th className="p-2 text-right">Debit</th>
                          <th className="p-2 text-right">Credit</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[#E2E8F0]">
                        {(reports.trialBalance?.primarySummary || []).map((p: any) => (
                          <tr key={p.primaryGroup} className="hover:bg-[#FFF8DC]">
                            <td className="p-2 font-bold">{p.primaryGroup}</td>
                            <td className="p-2 text-center font-mono">{p.ledgerCount} ({p.activeCount} active)</td>
                            <td className="p-2 text-right font-mono">{p.closingDebit > 0 ? formatTallyNumber(p.closingDebit) : ''}</td>
                            <td className="p-2 text-right font-mono">{p.closingCredit > 0 ? formatTallyNumber(p.closingCredit) : ''}</td>
                          </tr>
                        ))}
                      </tbody>
                      <tfoot className="bg-[#EEF4FA] border-t-2 border-[#64748B] font-bold">
                        <tr>
                          <td colSpan={2} className="p-2">Grand Total</td>
                          <td className="p-2 text-right font-mono">{formatTallyNumber(reports.trialBalance?.totalDebit || 0)}</td>
                          <td className="p-2 text-right font-mono">{formatTallyNumber(reports.trialBalance?.totalCredit || 0)}</td>
                        </tr>
                      </tfoot>
                    </table>
                  </div>
                </div>
              )}

              {/* ═══ SCREEN 8: PROFIT & LOSS A/c (CLASSIC 2-COL) ═══ */}
              {screen === 'profit_loss' && reports && (
                <div className="flex-1 p-4 grid grid-cols-1 md:grid-cols-2 border-t border-[#CBD5E1] text-xs">
                  <div className="border border-[#CBD5E1] bg-white">
                    <div className="bg-[#EEF4FA] p-2 font-bold border-b border-[#BFBFBF] flex justify-between">
                      <span>Particulars (Dr Expenses)</span>
                      <span>Amount</span>
                    </div>
                    <div className="p-3 space-y-2">
                      <div className="flex justify-between"><span>Purchase Accounts</span><span className="font-mono font-bold">{formatTallyNumber(reports.profitAndLoss.trading.purchaseAccounts)}</span></div>
                      <div className="flex justify-between"><span>Direct Expenses</span><span className="font-mono font-bold">{formatTallyNumber(reports.profitAndLoss.trading.directExpenses)}</span></div>
                      <div className="flex justify-between"><span>Indirect Expenses</span><span className="font-mono font-bold">{formatTallyNumber(reports.profitAndLoss.indirect.indirectExpenses)}</span></div>
                      {reports.profitAndLoss.indirect.netProfit >= 0 && (
                        <div className="flex justify-between pt-2 border-t border-[#CBD5E1] font-bold text-emerald-800">
                          <span>Nett Profit</span>
                          <span className="font-mono">{formatTallyNumber(reports.profitAndLoss.indirect.netProfit)}</span>
                        </div>
                      )}
                    </div>
                  </div>
                  <div className="border border-[#CBD5E1] border-l-0 bg-white">
                    <div className="bg-[#EEF4FA] p-2 font-bold border-b border-[#BFBFBF] flex justify-between">
                      <span>Particulars (Cr Incomes)</span>
                      <span>Amount</span>
                    </div>
                    <div className="p-3 space-y-2">
                      <div className="flex justify-between"><span>Sales Accounts</span><span className="font-mono font-bold">{formatTallyNumber(reports.profitAndLoss.trading.salesAccounts)}</span></div>
                      <div className="flex justify-between"><span>Direct Incomes</span><span className="font-mono font-bold">{formatTallyNumber(reports.profitAndLoss.trading.directIncomes)}</span></div>
                      <div className="flex justify-between"><span>Indirect Incomes</span><span className="font-mono font-bold">{formatTallyNumber(reports.profitAndLoss.indirect.indirectIncomes)}</span></div>
                      <div className="flex justify-between pt-2 border-t border-[#CBD5E1] font-bold text-[#1E5AA8]">
                        <span>Gross Profit</span>
                        <span className="font-mono">{formatTallyNumber(reports.profitAndLoss.trading.grossProfit)}</span>
                      </div>
                    </div>
                  </div>
                </div>
              )}

              {/* ═══ SCREEN 9: BALANCE SHEET (CLASSIC 2-COL) ═══ */}
              {screen === 'balance_sheet' && reports && (
                <div className="flex-1 p-4 grid grid-cols-1 md:grid-cols-2 text-xs">
                  <div className="border border-[#CBD5E1]">
                    <div className="bg-[#EEF4FA] p-2 font-bold border-b border-[#BFBFBF] flex justify-between">
                      <span>Liabilities</span>
                      <span>Amount</span>
                    </div>
                    <div className="p-3 space-y-1.5">
                      {(reports.balanceSheet.liabilities || []).map((r: any) => (
                        <div key={r.head} className="flex justify-between hover:bg-[#FFF8DC] px-1">
                          <span className="font-semibold">{r.head}</span>
                          <span className="font-mono">{formatTallyNumber(r.amount)}</span>
                        </div>
                      ))}
                      <div className="flex justify-between px-1 font-semibold text-emerald-800">
                        <span>Profit &amp; Loss A/c</span>
                        <span className="font-mono">{formatTallyNumber(reports.balanceSheet.netProfitTransferred)}</span>
                      </div>
                      <div className="flex justify-between pt-2 border-t border-[#64748B] font-bold px-1">
                        <span>Total</span>
                        <span className="font-mono">{formatTallyNumber(reports.balanceSheet.liabilitiesTotal)}</span>
                      </div>
                    </div>
                  </div>
                  <div className="border border-[#CBD5E1] border-l-0">
                    <div className="bg-[#EEF4FA] p-2 font-bold border-b border-[#BFBFBF] flex justify-between">
                      <span>Assets</span>
                      <span>Amount</span>
                    </div>
                    <div className="p-3 space-y-1.5">
                      {(reports.balanceSheet.assets || []).map((r: any) => (
                        <div key={r.head} className="flex justify-between hover:bg-[#FFF8DC] px-1">
                          <span className="font-semibold">{r.head}</span>
                          <span className="font-mono">{formatTallyNumber(r.amount)}</span>
                        </div>
                      ))}
                      <div className="flex justify-between pt-2 border-t border-[#64748B] font-bold px-1">
                        <span>Total</span>
                        <span className="font-mono">{formatTallyNumber(reports.balanceSheet.assetsTotal)}</span>
                      </div>
                    </div>
                  </div>
                </div>
              )}

              {/* ═══ SCREEN 10: STOCK SUMMARY & CASH/BANK ═══ */}
              {(screen === 'stock_summary' || screen === 'cash_bank') && (
                <div className="flex-1 p-4 overflow-auto text-xs space-y-3">
                  {screen === 'stock_summary' ? (
                    <>
                      <div className="flex justify-between items-center">
                        <span className="font-bold">Stock Items ({stockItems.length}) — Multi-Unit Billing (CBM / KG / CTN)</span>
                        <button type="button" onClick={() => setScreen('create_stock')} className="px-3 py-1 bg-[#1E5AA8] text-white font-bold cursor-pointer">
                          + Create Stock Item
                        </button>
                      </div>
                      <table className="w-full text-left border border-[#CBD5E1] border-collapse">
                        <thead className="bg-[#EEF4FA] border-b border-[#BFBFBF]">
                          <tr>
                            <th className="p-2">Particulars</th>
                            <th className="p-2">Default Unit</th>
                            <th className="p-2 text-right">CBM Rate</th>
                            <th className="p-2 text-right">KG Rate</th>
                            <th className="p-2 text-right">CTN Rate</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-[#E2E8F0]">
                          {stockItems.map((it) => (
                            <tr key={it._id} className="hover:bg-[#FFF8DC]">
                              <td className="p-2 font-bold">{it.itemName}</td>
                              <td className="p-2 font-mono">{it.defaultUnit}</td>
                              <td className="p-2 text-right font-mono">{formatTallyNumber(it.defaultRateCbm)}</td>
                              <td className="p-2 text-right font-mono">{formatTallyNumber(it.defaultRateKg)}</td>
                              <td className="p-2 text-right font-mono">{formatTallyNumber(it.defaultRateCtn)}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </>
                  ) : (
                    <table className="w-full text-left border border-[#CBD5E1] border-collapse">
                      <thead className="bg-[#EEF4FA] border-b border-[#BFBFBF]">
                        <tr>
                          <th className="p-2">Account Name</th>
                          <th className="p-2">Group</th>
                          <th className="p-2 text-right">Debit</th>
                          <th className="p-2 text-right">Credit</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[#E2E8F0]">
                        {(reports?.cashBankSummary?.accounts || []).map((a: any) => (
                          <tr key={a.ledgerId} className="hover:bg-[#FFF8DC]">
                            <td className="p-2 font-bold">{a.ledgerName}</td>
                            <td className="p-2">{a.primaryGroup}</td>
                            <td className="p-2 text-right font-mono">{a.closingDebit > 0 ? formatTallyNumber(a.closingDebit) : ''}</td>
                            <td className="p-2 text-right font-mono">{a.closingCredit > 0 ? formatTallyNumber(a.closingCredit) : ''}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  )}
                </div>
              )}

              {loadingReports && screen !== 'gateway' && !reports && (
                <div className="p-4 text-center text-xs text-[#64748B]">Loading Tally data...</div>
              )}
            </div>
          )}
        </div>

        {/* ─── RIGHT-SIDE FUNCTION BUTTON BAR (#DDEBF7 — EXACT TALLYPRIME PANEL) ─── */}
        <aside className="w-[152px] shrink-0 bg-[#DDEBF7] border-l border-[#9EB6CE] p-1.5 flex flex-col gap-1 text-[11px] hidden sm:flex">
          <button
            type="button"
            onClick={() => setScreen('gateway')}
            className="bg-white hover:bg-[#FFF8DC] border border-[#9EB6CE] px-2 py-1 text-left cursor-pointer"
          >
            <span className="text-[#1E5AA8] underline font-bold mr-1">F2:</span> Date ({tallyDate.slice(5)})
          </button>
          <button
            type="button"
            onClick={() => setScreen('gateway')}
            className="bg-white hover:bg-[#FFF8DC] border border-[#9EB6CE] px-2 py-1 text-left cursor-pointer"
          >
            <span className="text-[#1E5AA8] underline font-bold mr-1">F3:</span> Company
          </button>

          <div className="h-2" />

          {[
            { type: 'CONTRA' as TallyScreenVoucherType, key: 'F4', label: 'Contra' },
            { type: 'PAYMENT' as TallyScreenVoucherType, key: 'F5', label: 'Payment' },
            { type: 'RECEIPT' as TallyScreenVoucherType, key: 'F6', label: 'Receipt' },
            { type: 'JOURNAL' as TallyScreenVoucherType, key: 'F7', label: 'Journal' },
            { type: 'SALE' as TallyScreenVoucherType, key: 'F8', label: 'Sales' },
            { type: 'PURCHASE' as TallyScreenVoucherType, key: 'F9', label: 'Purchase' },
          ].map((btn) => {
            const isCurr = screen === 'voucher' && voucherType === btn.type;
            return (
              <button
                key={btn.type}
                type="button"
                onClick={() => openVoucher(btn.type)}
                className={`border px-2 py-1 text-left cursor-pointer ${
                  isCurr
                    ? 'bg-[#FFE699] border-[#3B7DD8] font-bold text-[#64748B]'
                    : 'bg-white hover:bg-[#FFF8DC] border-[#9EB6CE] text-black'
                }`}
              >
                <span className="text-[#1E5AA8] underline font-bold mr-1">{btn.key}:</span> {btn.label}
              </button>
            );
          })}

          <div className="relative">
            <button
              type="button"
              onClick={() => setShowOtherVouchers((p) => !p)}
              className="w-full bg-white hover:bg-[#FFF8DC] border border-[#9EB6CE] px-2 py-1 text-left cursor-pointer"
            >
              <span className="text-[#1E5AA8] underline font-bold mr-1">F10:</span> Other Vouchers
            </button>
            {showOtherVouchers && (
              <div className="mt-1 bg-white border border-[#1E5AA8] shadow-md p-1 space-y-1">
                <button
                  type="button"
                  onClick={() => openVoucher('CREDIT_NOTE')}
                  className="w-full text-left px-2 py-1 hover:bg-[#FFE699] cursor-pointer"
                >
                  Ctrl+F8: Credit Note
                </button>
                <button
                  type="button"
                  onClick={() => openVoucher('DEBIT_NOTE')}
                  className="w-full text-left px-2 py-1 hover:bg-[#FFE699] cursor-pointer"
                >
                  Ctrl+F9: Debit Note
                </button>
              </div>
            )}
          </div>

          <div className="h-2" />

          <button
            type="button"
            disabled={screen !== 'voucher' || (voucherType !== 'SALE' && voucherType !== 'PURCHASE')}
            onClick={() => setVoucherMode((m) => (m === 'ITEM_INVOICE' ? 'ACCOUNTING' : 'ITEM_INVOICE'))}
            className="bg-white hover:bg-[#FFF8DC] disabled:opacity-45 border border-[#9EB6CE] px-2 py-1 text-left cursor-pointer"
          >
            <span className="text-[#1E5AA8] underline font-bold mr-1">H:</span> Change Mode
          </button>
          <button
            type="button"
            onClick={() => setScreen('chart')}
            className="bg-white hover:bg-[#FFF8DC] border border-[#9EB6CE] px-2 py-1 text-left cursor-pointer"
          >
            <span className="text-[#1E5AA8] underline font-bold mr-1">I:</span> Master Chart
          </button>
          <button
            type="button"
            onClick={() => onJumpToTab('mapping')}
            className="bg-white hover:bg-[#FFF8DC] border border-[#9EB6CE] px-2 py-1 text-left cursor-pointer"
          >
            <span className="text-[#1E5AA8] underline font-bold mr-1">M:</span> Map Receipts
          </button>
          <button
            type="button"
            onClick={() => onJumpToTab('statement')}
            className="bg-white hover:bg-[#FFF8DC] border border-[#9EB6CE] px-2 py-1 text-left cursor-pointer"
          >
            <span className="text-[#1E5AA8] underline font-bold mr-1">L:</span> Khata Stmt
          </button>
        </aside>
      </div>

      {/* ─── ALT+G: TALLY GO TO OVERLAY PALETTE ─── */}
      {showGoTo && (
        <div className="fixed inset-0 z-50 bg-black/40 flex items-start justify-center pt-16 p-4">
          <div className="w-full max-w-lg bg-white border-2 border-[#2B62A3] shadow-2xl text-xs">
            <div className="bg-[#2B62A3] text-white px-3 py-1.5 font-bold flex justify-between">
              <span>Go To (Switch Report, Voucher, or Master)</span>
              <button type="button" onClick={() => setShowGoTo(false)} className="cursor-pointer">×</button>
            </div>
            <div className="p-2 bg-[#EEF4FA] border-b border-[#CBD5E1]">
              <input
                autoFocus
                type="text"
                value={goToQuery}
                onChange={(e) => setGoToQuery(e.target.value)}
                placeholder="Type Contra, Sales, Balance Sheet, Trial Balance, Chart..."
                className="w-full px-3 py-1.5 bg-[#FFE699] border border-[#3B7DD8] font-bold text-black outline-none"
              />
            </div>
            <div className="max-h-80 overflow-y-auto divide-y divide-[#E2E8F0]">
              {goToOptions.map((opt, idx) => (
                <button
                  key={idx}
                  type="button"
                  onClick={() => {
                    setShowGoTo(false);
                    opt.run();
                  }}
                  className="w-full text-left px-4 py-2 hover:bg-[#FFE699] flex justify-between cursor-pointer"
                >
                  <span className="font-bold">{opt.title}</span>
                  <span className="text-[10px] font-mono text-[#64748B]">{opt.category}</span>
                </button>
              ))}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
