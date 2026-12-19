'use client';

import React, { useState, useEffect, useCallback } from 'react';
import {
  BookOpen,
  Scale,
  TrendingUp,
  Landmark,
  Wallet,
  Package,
  Download,
  RefreshCw,
  FileDown,
  Plus,
  Trash2,
} from 'lucide-react';
import { buildTallySalesInvoicePdfDoc } from '@/lib/tallyInvoicePdf';

interface Props {
  onBanner: (type: 'success' | 'error', msg: string) => void;
  onRefreshAll?: () => void;
}

type ReportSubTab = 'daybook' | 'trial_balance' | 'profit_loss' | 'balance_sheet' | 'cash_bank' | 'stock_items';

const fmtINR = (val: number) =>
  new Intl.NumberFormat('en-IN', {
    style: 'currency',
    currency: 'INR',
    maximumFractionDigits: 2,
  }).format(Math.abs(Number(val) || 0));

export default function TallyReportsPanel({ onBanner, onRefreshAll }: Props) {
  const [subTab, setSubTab] = useState<ReportSubTab>('daybook');
  const [fromDate, setFromDate] = useState('');
  const [toDate, setToDate] = useState('');
  const [loading, setLoading] = useState(true);
  const [reports, setReports] = useState<any>(null);

  // Stock Items management state
  const [stockItems, setStockItems] = useState<any[]>([]);
  const [newItemName, setNewItemName] = useState('');
  const [newItemUnit, setNewItemUnit] = useState<'CBM' | 'KG' | 'CTN'>('CBM');
  const [newRateCbm, setNewRateCbm] = useState('0');
  const [newRateKg, setNewRateKg] = useState('0');
  const [newRateCtn, setNewRateCtn] = useState('0');
  const [savingItem, setSavingItem] = useState(false);

  const fetchReports = useCallback(async () => {
    setLoading(true);
    try {
      const qs = new URLSearchParams();
      if (fromDate) qs.set('from', fromDate);
      if (toDate) qs.set('to', toDate);
      const [repRes, stkRes] = await Promise.all([
        fetch(`/api/accounting/reports?${qs.toString()}`, { cache: 'no-store' }),
        fetch('/api/accounting/stock-items', { cache: 'no-store' }),
      ]);
      const repData = await repRes.json();
      const stkData = await stkRes.json();
      if (repRes.ok) setReports(repData);
      if (stkRes.ok) setStockItems(stkData.items || []);
    } catch (err: any) {
      onBanner('error', err?.message || 'Failed to load Tally financial reports');
    } finally {
      setLoading(false);
    }
  }, [fromDate, toDate, onBanner]);

  useEffect(() => {
    fetchReports();
  }, [fetchReports]);

  const handleDownloadVoucherPdf = (v: any) => {
    const rawItems = Array.isArray(v.stockItems) && v.stockItems.length > 0
      ? v.stockItems.map((it: any) => ({
          marksAndNos: it.marksAndNos || '',
          packages: `${it.cartons || 0} CTN / ${it.cbm || 0} CBM`,
          description: it.description || 'Cargo Freight',
          selectedQty: Number(it.selectedQty) || 1,
          rate: Number(it.rate) || 0,
          unit: it.unit || 'CBM',
          amount: Number(it.amount) || 0,
        }))
      : [
          {
            marksAndNos: '',
            packages: '1',
            description: v.narration || 'Freight Charges',
            selectedQty: 1,
            rate: Math.max(Number(v.debit) || 0, Number(v.credit) || 0),
            unit: 'CBM' as const,
            amount: Math.max(Number(v.debit) || 0, Number(v.credit) || 0),
          },
        ];

    const doc = buildTallySalesInvoicePdfDoc({
      companyName: 'U.S INTERNATIONAL',
      invoiceNo: v.voucherNo || 'INV',
      dated: v.date || new Date().toISOString().slice(0, 10),
      consigneeName: v.consigneeName || v.ledgerName || 'Party',
      buyerName: v.buyerName || v.ledgerName || 'Party',
      deliveryNote: v.deliveryNote || '',
      modeOfPayment: v.paymentMode || '',
      referenceNo: v.referenceNo || '',
      buyerOrderNo: v.buyerOrderNo || '',
      dispatchDocNo: v.dispatchDocNo || '',
      dispatchedThrough: v.dispatchedThrough || '',
      destination: v.destination || '',
      termsOfDelivery: v.termsOfDelivery || '',
      items: rawItems,
    });
    doc.save(`${v.voucherNo || 'Sales_Invoice'}_${String(v.ledgerName || 'Party').replace(/\s+/g, '_')}.pdf`);
  };

  const handleDeleteVoucher = async (vId: string) => {
    if (!window.confirm('Delete this manual voucher entry and recalculate ledger balances?')) return;
    try {
      const res = await fetch(`/api/accounting/vouchers?voucherId=${encodeURIComponent(vId)}`, {
        method: 'DELETE',
      });
      const d = await res.json();
      if (!res.ok) throw new Error(d.error || 'Delete failed');
      onBanner('success', 'Voucher deleted and ledger balances recalculated.');
      await fetchReports();
      if (onRefreshAll) onRefreshAll();
    } catch (err: any) {
      onBanner('error', err?.message || 'Delete failed');
    }
  };

  const exportCsv = (filename: string, headers: string[], rows: (string | number)[][]) => {
    const escape = (v: string | number) => `"${String(v ?? '').replace(/"/g, '""')}"`;
    const csv = [headers.map(escape).join(','), ...rows.map((r) => r.map(escape).join(','))].join('\n');
    const blob = new Blob(['\uFEFF' + csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleAddStockItem = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newItemName.trim()) return;
    setSavingItem(true);
    try {
      const res = await fetch('/api/accounting/stock-items', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          itemName: newItemName.trim(),
          defaultUnit: newItemUnit,
          defaultRateCbm: Number(newRateCbm) || 0,
          defaultRateKg: Number(newRateKg) || 0,
          defaultRateCtn: Number(newRateCtn) || 0,
        }),
      });
      const d = await res.json();
      if (!res.ok) throw new Error(d.error || 'Failed to add stock item');
      setNewItemName('');
      onBanner('success', `Stock item "${d.item.itemName}" added.`);
      await fetchReports();
    } catch (err: any) {
      onBanner('error', err?.message || 'Failed to add stock item');
    } finally {
      setSavingItem(false);
    }
  };

  const handleDeleteStockItem = async (id: string) => {
    if (!window.confirm('Remove this Stock Item?')) return;
    try {
      const res = await fetch(`/api/accounting/stock-items?id=${encodeURIComponent(id)}`, { method: 'DELETE' });
      if (!res.ok) throw new Error('Delete failed');
      await fetchReports();
    } catch (err: any) {
      onBanner('error', err?.message || 'Failed to delete stock item');
    }
  };

  return (
    <div className="space-y-4">
      {/* Sub-navigation & Date Range Filter */}
      <div className="bg-slate-900/80 border border-slate-800 rounded-2xl p-3 flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-1.5">
          {[
            { id: 'daybook', label: 'Day Book', icon: <BookOpen className="w-3.5 h-3.5" /> },
            { id: 'trial_balance', label: 'Trial Balance', icon: <Scale className="w-3.5 h-3.5" /> },
            { id: 'profit_loss', label: 'Profit & Loss A/c', icon: <TrendingUp className="w-3.5 h-3.5" /> },
            { id: 'balance_sheet', label: 'Balance Sheet', icon: <Landmark className="w-3.5 h-3.5" /> },
            { id: 'cash_bank', label: 'Cash & Bank', icon: <Wallet className="w-3.5 h-3.5" /> },
            { id: 'stock_items', label: `Stock Items (${stockItems.length})`, icon: <Package className="w-3.5 h-3.5" /> },
          ].map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => setSubTab(t.id as ReportSubTab)}
              className={`px-3 py-2 rounded-xl text-xs font-bold flex items-center gap-1.5 cursor-pointer transition ${
                subTab === t.id
                  ? 'bg-indigo-600 text-white shadow'
                  : 'bg-slate-950 text-slate-300 border border-slate-800 hover:bg-slate-800'
              }`}
            >
              {t.icon}
              <span>{t.label}</span>
            </button>
          ))}
        </div>

        <div className="flex flex-wrap items-center gap-2 text-xs">
          <input
            type="date"
            value={fromDate}
            onChange={(e) => setFromDate(e.target.value)}
            className="px-2.5 py-1.5 rounded-xl bg-slate-950 border border-slate-800 text-slate-200 font-mono"
          />
          <span className="text-slate-500">to</span>
          <input
            type="date"
            value={toDate}
            onChange={(e) => setToDate(e.target.value)}
            className="px-2.5 py-1.5 rounded-xl bg-slate-950 border border-slate-800 text-slate-200 font-mono"
          />
          <button
            type="button"
            onClick={fetchReports}
            className="p-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 cursor-pointer"
            title="Refresh Reports"
          >
            <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
          </button>
        </div>
      </div>

      {/* 1. DAY BOOK */}
      {subTab === 'daybook' && reports && (
        <div className="bg-slate-900/80 border border-slate-800 rounded-2xl p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-black text-white">Tally Day Book ({reports.dayBook.count} Vouchers)</h3>
              <p className="text-[11px] text-slate-400">
                Chronological log of Sales, Purchases, Receipts, Payments, Contra, Journal &amp; Notes.
              </p>
            </div>
            <button
              type="button"
              onClick={() =>
                exportCsv(
                  'Tally_DayBook.csv',
                  ['Date', 'Voucher No', 'Type', 'Particulars (Ledger)', 'Contra Account', 'Debit', 'Credit', 'Mode', 'Narration'],
                  (reports.dayBook.vouchers || []).map((v: any) => [
                    v.date,
                    v.voucherNo,
                    v.entryType,
                    v.ledgerName,
                    v.contraLedgerName || '',
                    v.debit || 0,
                    v.credit || 0,
                    v.paymentMode || '',
                    v.narration || '',
                  ])
                )
              }
              className="px-3 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-xs font-bold text-emerald-300 flex items-center gap-1.5 cursor-pointer"
            >
              <Download className="w-3.5 h-3.5" /> Export Excel CSV
            </button>
          </div>

          <div className="overflow-x-auto rounded-xl border border-slate-800">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-950 text-[10px] font-mono uppercase text-slate-400">
                <tr>
                  <th className="px-3 py-2.5">Date</th>
                  <th className="px-3 py-2.5">Vch No &amp; Type</th>
                  <th className="px-3 py-2.5">Particulars (Ledger / Contra)</th>
                  <th className="px-3 py-2.5 text-right">Debit (₹)</th>
                  <th className="px-3 py-2.5 text-right">Credit (₹)</th>
                  <th className="px-3 py-2.5 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/60">
                {(reports.dayBook.vouchers || []).map((v: any) => (
                  <tr key={v._id} className="hover:bg-slate-800/40">
                    <td className="px-3 py-2 font-mono text-slate-300 whitespace-nowrap">{v.date}</td>
                    <td className="px-3 py-2">
                      <span className="font-mono font-bold text-white block">{v.voucherNo}</span>
                      <span className="text-[10px] px-1.5 py-0.5 rounded bg-indigo-950/70 text-indigo-300 font-bold">
                        {v.entryType}
                      </span>
                    </td>
                    <td className="px-3 py-2">
                      <div className="font-bold text-white">{v.ledgerName}</div>
                      {v.contraLedgerName && (
                        <div className="text-[10px] text-amber-300 font-mono">Contra: {v.contraLedgerName}</div>
                      )}
                      {v.narration && <div className="text-[10px] text-slate-400">{v.narration}</div>}
                    </td>
                    <td className="px-3 py-2 text-right font-mono text-rose-300">
                      {Number(v.debit) > 0 ? fmtINR(v.debit) : '—'}
                    </td>
                    <td className="px-3 py-2 text-right font-mono text-emerald-300">
                      {Number(v.credit) > 0 ? fmtINR(v.credit) : '—'}
                    </td>
                    <td className="px-3 py-2 text-right space-x-1 whitespace-nowrap">
                      {(v.entryType === 'SALE' || (Array.isArray(v.stockItems) && v.stockItems.length > 0)) && (
                        <button
                          type="button"
                          onClick={() => handleDownloadVoucherPdf(v)}
                          className="px-2 py-1 rounded bg-amber-600/25 hover:bg-amber-600/40 text-amber-200 text-[10px] font-bold inline-flex items-center gap-1 cursor-pointer"
                          title="Download Classic Tally PDF Invoice"
                        >
                          <FileDown className="w-3 h-3" /> PDF
                        </button>
                      )}
                      {!v.mappingId && (
                        <button
                          type="button"
                          onClick={() => handleDeleteVoucher(v._id)}
                          className="p-1 rounded bg-slate-800 hover:bg-rose-950 text-rose-400 cursor-pointer"
                          title="Delete Voucher"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
                {(reports.dayBook.vouchers || []).length === 0 && (
                  <tr>
                    <td colSpan={6} className="px-3 py-8 text-center text-slate-500">
                      No vouchers posted in this period.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* 2. TRIAL BALANCE */}
      {subTab === 'trial_balance' && reports && (
        <div className="bg-slate-900/80 border border-slate-800 rounded-2xl p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-black text-white">Trial Balance (Primary Group Summary &amp; Closing Dr/Cr)</h3>
              <p className="text-[11px] font-mono text-slate-400">
                Total Debit: <b className="text-rose-300">{fmtINR(reports.trialBalance.totalDebit)}</b> · Total Credit:{' '}
                <b className="text-emerald-300">{fmtINR(reports.trialBalance.totalCredit)}</b> · Difference:{' '}
                <b className={Math.abs(reports.trialBalance.difference) < 0.05 ? 'text-emerald-400' : 'text-amber-400'}>
                  {fmtINR(reports.trialBalance.difference)}
                </b>
              </p>
            </div>
            <button
              type="button"
              onClick={() =>
                exportCsv(
                  'Tally_TrialBalance.csv',
                  ['Ledger Name', 'Mobile', 'Primary Head', 'Sub-Group', 'Closing Debit', 'Closing Credit'],
                  (reports.trialBalance.rows || []).map((r: any) => [
                    r.ledgerName,
                    r.mobileNo,
                    r.primaryGroup,
                    r.groupName,
                    r.closingDebit,
                    r.closingCredit,
                  ])
                )
              }
              className="px-3 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-xs font-bold text-emerald-300 flex items-center gap-1.5 cursor-pointer"
            >
              <Download className="w-3.5 h-3.5" /> Export Excel CSV
            </button>
          </div>

          <div className="overflow-x-auto rounded-xl border border-slate-800">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-950 text-[10px] font-mono uppercase text-slate-400">
                <tr>
                  <th className="px-3 py-2.5">Primary Group Head</th>
                  <th className="px-3 py-2.5 text-center">Ledgers (Active)</th>
                  <th className="px-3 py-2.5 text-right">Closing Debit (Dr)</th>
                  <th className="px-3 py-2.5 text-right">Closing Credit (Cr)</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/60">
                {(reports.trialBalance.primarySummary || []).map((p: any) => (
                  <tr key={p.primaryGroup} className="hover:bg-slate-800/40">
                    <td className="px-3 py-2 font-bold text-amber-200">{p.primaryGroup}</td>
                    <td className="px-3 py-2 text-center font-mono text-slate-300">
                      {p.ledgerCount} ({p.activeCount} active)
                    </td>
                    <td className="px-3 py-2 text-right font-mono text-rose-300">
                      {p.closingDebit > 0 ? fmtINR(p.closingDebit) : '—'}
                    </td>
                    <td className="px-3 py-2 text-right font-mono text-emerald-300">
                      {p.closingCredit > 0 ? fmtINR(p.closingCredit) : '—'}
                    </td>
                  </tr>
                ))}
              </tbody>
              <tfoot className="bg-slate-950 font-mono font-black border-t border-slate-700">
                <tr>
                  <td colSpan={2} className="px-3 py-2.5 text-white">GRAND TOTAL</td>
                  <td className="px-3 py-2.5 text-right text-rose-300">{fmtINR(reports.trialBalance.totalDebit)}</td>
                  <td className="px-3 py-2.5 text-right text-emerald-300">{fmtINR(reports.trialBalance.totalCredit)}</td>
                </tr>
              </tfoot>
            </table>
          </div>
        </div>
      )}

      {/* 3. PROFIT & LOSS A/C */}
      {subTab === 'profit_loss' && reports && (
        <div className="bg-slate-900/80 border border-slate-800 rounded-2xl p-5 grid grid-cols-1 md:grid-cols-2 gap-4 text-xs">
          <div className="border border-slate-800 rounded-xl p-4 bg-slate-950/60 space-y-2.5">
            <h4 className="font-mono uppercase text-rose-300 font-black border-b border-slate-800 pb-2">
              Expenditure (Dr)
            </h4>
            <div className="flex justify-between">
              <span className="text-slate-300">Purchase Accounts</span>
              <span className="font-mono font-bold text-white">{fmtINR(reports.profitAndLoss.trading.purchaseAccounts)}</span>
            </div>
            <div className="flex justify-between">
              <span className="text-slate-300">Direct Expenses</span>
              <span className="font-mono font-bold text-white">{fmtINR(reports.profitAndLoss.trading.directExpenses)}</span>
            </div>
            <div className="flex justify-between">
              <span className="text-slate-300">Indirect Expenses</span>
              <span className="font-mono font-bold text-white">{fmtINR(reports.profitAndLoss.indirect.indirectExpenses)}</span>
            </div>
            {reports.profitAndLoss.indirect.netProfit >= 0 && (
              <div className="flex justify-between pt-2 border-t border-slate-800 text-emerald-300 font-black">
                <span>Nett Profit</span>
                <span className="font-mono">{fmtINR(reports.profitAndLoss.indirect.netProfit)}</span>
              </div>
            )}
          </div>

          <div className="border border-slate-800 rounded-xl p-4 bg-slate-950/60 space-y-2.5">
            <h4 className="font-mono uppercase text-emerald-300 font-black border-b border-slate-800 pb-2">
              Income (Cr)
            </h4>
            <div className="flex justify-between">
              <span className="text-slate-300">Sales Accounts</span>
              <span className="font-mono font-bold text-white">{fmtINR(reports.profitAndLoss.trading.salesAccounts)}</span>
            </div>
            <div className="flex justify-between">
              <span className="text-slate-300">Direct Incomes</span>
              <span className="font-mono font-bold text-white">{fmtINR(reports.profitAndLoss.trading.directIncomes)}</span>
            </div>
            <div className="flex justify-between">
              <span className="text-slate-300">Indirect Incomes</span>
              <span className="font-mono font-bold text-white">{fmtINR(reports.profitAndLoss.indirect.indirectIncomes)}</span>
            </div>
            <div className="flex justify-between text-amber-300">
              <span>Gross Profit</span>
              <span className="font-mono font-bold">{fmtINR(reports.profitAndLoss.trading.grossProfit)}</span>
            </div>
            {reports.profitAndLoss.indirect.netProfit < 0 && (
              <div className="flex justify-between pt-2 border-t border-slate-800 text-rose-300 font-black">
                <span>Nett Loss</span>
                <span className="font-mono">{fmtINR(reports.profitAndLoss.indirect.netProfit)}</span>
              </div>
            )}
          </div>
        </div>
      )}

      {/* 4. BALANCE SHEET */}
      {subTab === 'balance_sheet' && reports && (
        <div className="bg-slate-900/80 border border-slate-800 rounded-2xl p-5 grid grid-cols-1 md:grid-cols-2 gap-4 text-xs">
          <div className="border border-slate-800 rounded-xl p-4 bg-slate-950/60 space-y-2">
            <h4 className="font-mono uppercase text-amber-300 font-black border-b border-slate-800 pb-2">
              Liabilities &amp; Capital
            </h4>
            {(reports.balanceSheet.liabilities || []).map((row: any) => (
              <div key={row.head} className="flex justify-between">
                <span className="text-slate-300">{row.head}</span>
                <span className="font-mono text-white">{fmtINR(row.amount)}</span>
              </div>
            ))}
            <div className="flex justify-between text-emerald-300">
              <span>Profit &amp; Loss A/c</span>
              <span className="font-mono">{fmtINR(reports.balanceSheet.netProfitTransferred)}</span>
            </div>
            <div className="flex justify-between pt-2 border-t border-slate-800 font-black text-white">
              <span>Total Liabilities</span>
              <span className="font-mono">{fmtINR(reports.balanceSheet.liabilitiesTotal)}</span>
            </div>
          </div>

          <div className="border border-slate-800 rounded-xl p-4 bg-slate-950/60 space-y-2">
            <h4 className="font-mono uppercase text-cyan-300 font-black border-b border-slate-800 pb-2">
              Assets
            </h4>
            {(reports.balanceSheet.assets || []).map((row: any) => (
              <div key={row.head} className="flex justify-between">
                <span className="text-slate-300">{row.head}</span>
                <span className="font-mono text-white">{fmtINR(row.amount)}</span>
              </div>
            ))}
            <div className="flex justify-between pt-2 border-t border-slate-800 font-black text-white">
              <span>Total Assets</span>
              <span className="font-mono">{fmtINR(reports.balanceSheet.assetsTotal)}</span>
            </div>
          </div>
        </div>
      )}

      {/* 5. CASH & BANK BOOK */}
      {subTab === 'cash_bank' && reports && (
        <div className="bg-slate-900/80 border border-slate-800 rounded-2xl p-4 space-y-3">
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
            <div className="p-3 rounded-xl bg-slate-950 border border-slate-800">
              <span className="text-slate-400 font-mono uppercase text-[10px]">Cash-in-Hand</span>
              <div className="text-lg font-black font-mono text-emerald-300">{fmtINR(reports.cashBankSummary.cashTotal)}</div>
            </div>
            <div className="p-3 rounded-xl bg-slate-950 border border-slate-800">
              <span className="text-slate-400 font-mono uppercase text-[10px]">Bank Accounts</span>
              <div className="text-lg font-black font-mono text-cyan-300">{fmtINR(reports.cashBankSummary.bankTotal)}</div>
            </div>
            <div className="p-3 rounded-xl bg-slate-950 border border-slate-800">
              <span className="text-slate-400 font-mono uppercase text-[10px]">Total Liquid Cash + Bank</span>
              <div className="text-lg font-black font-mono text-white">{fmtINR(reports.cashBankSummary.combinedLiquid)}</div>
            </div>
          </div>

          <div className="overflow-x-auto rounded-xl border border-slate-800">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-950 text-[10px] font-mono uppercase text-slate-400">
                <tr>
                  <th className="px-3 py-2">Account Name</th>
                  <th className="px-3 py-2">Primary Group</th>
                  <th className="px-3 py-2 text-right">Debit</th>
                  <th className="px-3 py-2 text-right">Credit</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/60">
                {(reports.cashBankSummary.accounts || []).map((a: any) => (
                  <tr key={a.ledgerId}>
                    <td className="px-3 py-2 font-bold text-white">{a.ledgerName}</td>
                    <td className="px-3 py-2 text-amber-300">{a.primaryGroup}</td>
                    <td className="px-3 py-2 text-right font-mono text-emerald-300">
                      {a.closingDebit > 0 ? fmtINR(a.closingDebit) : '—'}
                    </td>
                    <td className="px-3 py-2 text-right font-mono text-rose-300">
                      {a.closingCredit > 0 ? fmtINR(a.closingCredit) : '—'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* 6. STOCK ITEMS (CBM / KG / CTN) */}
      {subTab === 'stock_items' && (
        <div className="bg-slate-900/80 border border-slate-800 rounded-2xl p-4 space-y-4">
          <form onSubmit={handleAddStockItem} className="grid grid-cols-1 sm:grid-cols-6 gap-2 items-end text-xs bg-slate-950/70 p-3 rounded-xl border border-slate-800">
            <div className="sm:col-span-2">
              <label className="block font-mono uppercase text-slate-400 text-[10px] mb-1">Stock Item Name *</label>
              <input
                type="text"
                required
                value={newItemName}
                onChange={(e) => setNewItemName(e.target.value)}
                placeholder="e.g. Air Cargo Freight / Sea LCL"
                className="w-full px-3 py-2 rounded-lg bg-slate-900 border border-slate-800 text-white"
              />
            </div>
            <div>
              <label className="block font-mono uppercase text-slate-400 text-[10px] mb-1">Default Unit</label>
              <select
                value={newItemUnit}
                onChange={(e) => setNewItemUnit(e.target.value as any)}
                className="w-full px-3 py-2 rounded-lg bg-slate-900 border border-slate-800 text-white"
              >
                <option value="CBM">CBM</option>
                <option value="KG">KG (Weight)</option>
                <option value="CTN">CTN (Carton)</option>
              </select>
            </div>
            <div>
              <label className="block font-mono uppercase text-slate-400 text-[10px] mb-1">CBM Rate ₹</label>
              <input
                type="number"
                value={newRateCbm}
                onChange={(e) => setNewRateCbm(e.target.value)}
                className="w-full px-2 py-2 rounded-lg bg-slate-900 border border-slate-800 text-white font-mono"
              />
            </div>
            <div>
              <label className="block font-mono uppercase text-slate-400 text-[10px] mb-1">KG / CTN Rate ₹</label>
              <div className="flex gap-1">
                <input
                  type="number"
                  value={newRateKg}
                  onChange={(e) => setNewRateKg(e.target.value)}
                  title="KG Rate"
                  className="w-1/2 px-2 py-2 rounded-lg bg-slate-900 border border-slate-800 text-white font-mono"
                />
                <input
                  type="number"
                  value={newRateCtn}
                  onChange={(e) => setNewRateCtn(e.target.value)}
                  title="Carton Rate"
                  className="w-1/2 px-2 py-2 rounded-lg bg-slate-900 border border-slate-800 text-white font-mono"
                />
              </div>
            </div>
            <button
              type="submit"
              disabled={savingItem}
              className="px-3 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white font-bold flex items-center justify-center gap-1 cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" /> Add Item
            </button>
          </form>

          <div className="overflow-x-auto rounded-xl border border-slate-800">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-950 text-[10px] font-mono uppercase text-slate-400">
                <tr>
                  <th className="px-3 py-2">Stock Item</th>
                  <th className="px-3 py-2">Default Unit</th>
                  <th className="px-3 py-2 text-right">Rate / CBM</th>
                  <th className="px-3 py-2 text-right">Rate / KG</th>
                  <th className="px-3 py-2 text-right">Rate / CTN</th>
                  <th className="px-3 py-2 text-right">Delete</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/60">
                {stockItems.map((it) => (
                  <tr key={it._id}>
                    <td className="px-3 py-2 font-bold text-white">{it.itemName}</td>
                    <td className="px-3 py-2">
                      <span className="px-2 py-0.5 rounded bg-indigo-950/70 text-indigo-300 font-mono text-[10px] font-bold">
                        {it.defaultUnit}
                      </span>
                    </td>
                    <td className="px-3 py-2 text-right font-mono text-slate-200">{fmtINR(it.defaultRateCbm)}</td>
                    <td className="px-3 py-2 text-right font-mono text-slate-200">{fmtINR(it.defaultRateKg)}</td>
                    <td className="px-3 py-2 text-right font-mono text-slate-200">{fmtINR(it.defaultRateCtn)}</td>
                    <td className="px-3 py-2 text-right">
                      <button
                        type="button"
                        onClick={() => handleDeleteStockItem(it._id)}
                        className="p-1 rounded bg-slate-800 hover:bg-rose-950 text-rose-400 cursor-pointer"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}
