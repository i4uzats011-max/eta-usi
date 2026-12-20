'use client';

import React, { useState, useEffect, useMemo, useRef } from 'react';
import { X, Plus, Trash2, FileDown, CheckCircle2, Calculator } from 'lucide-react';
import { buildTallySalesInvoicePdfDoc } from '@/lib/tallyInvoicePdf';

export type TallyModalVoucherType =
  | 'CONTRA'
  | 'PAYMENT'
  | 'RECEIPT'
  | 'JOURNAL'
  | 'SALE'
  | 'PURCHASE'
  | 'DEBIT_NOTE'
  | 'CREDIT_NOTE';

interface LedgerOption {
  _id: string;
  ledgerCode: string;
  ledgerName: string;
  mobileNo: string;
  groupName?: string;
  primaryGroup?: string;
  currentBalance: number;
  activationStatus?: string;
  isActive?: boolean;
}

interface StockItemOption {
  _id: string;
  itemName: string;
  defaultUnit: 'CBM' | 'KG' | 'CTN';
  defaultRateCbm: number;
  defaultRateKg: number;
  defaultRateCtn: number;
}

interface StockRowState {
  stockItemId: string;
  marksAndNos: string;
  description: string;
  cbm: string;
  weightKg: string;
  cartons: string;
  unit: 'CBM' | 'KG' | 'CTN';
  rate: string;
}

interface JournalRowState {
  ledgerId: string;
  drCr: 'Dr' | 'Cr';
  amount: string;
}

interface Props {
  isOpen: boolean;
  initialType: TallyModalVoucherType;
  initialLedgerId?: string;
  activeLedgers: LedgerOption[];
  onClose: () => void;
  onSaved: () => Promise<void> | void;
  onBanner: (type: 'success' | 'error', msg: string) => void;
}

const VOUCHER_META: Record<
  TallyModalVoucherType,
  { key: string; title: string; primaryLabel: string; contraLabel: string; color: string }
> = {
  CONTRA: {
    key: 'F4',
    title: 'Contra Voucher (Cash ↔ Bank Transfer)',
    primaryLabel: 'To Account Debited (e.g. ICICI Bank Current A/c)',
    contraLabel: 'By Account Credited (e.g. Cash)',
    color: 'from-cyan-600 to-blue-600',
  },
  PAYMENT: {
    key: 'F5',
    title: 'Payment Voucher (Paid to Party / Expense)',
    primaryLabel: 'To Party / Expense Account (Dr)',
    contraLabel: 'By Cash / Bank Account (Cr)',
    color: 'from-rose-600 to-orange-600',
  },
  RECEIPT: {
    key: 'F6',
    title: 'Receipt Voucher (Received from Party)',
    primaryLabel: 'By Party Account Credited (Cr)',
    contraLabel: 'To Cash / Bank Account Debited (Dr)',
    color: 'from-emerald-600 to-teal-600',
  },
  JOURNAL: {
    key: 'F7',
    title: 'Journal Voucher (Multi-Line Double Entry)',
    primaryLabel: 'Dr Account',
    contraLabel: 'Cr Account',
    color: 'from-violet-600 to-indigo-600',
  },
  SALE: {
    key: 'F8',
    title: 'Sales Voucher (CBM / KG / CTN Billing + Tally PDF)',
    primaryLabel: 'Party A/c Name (Dr Buyer)',
    contraLabel: 'Sales Ledger (Cr e.g. Sales A/c)',
    color: 'from-indigo-600 to-blue-600',
  },
  PURCHASE: {
    key: 'F9',
    title: 'Purchase Voucher (Supplier Bill)',
    primaryLabel: 'Supplier Party A/c (Cr)',
    contraLabel: 'Purchase Ledger (Dr e.g. Purchase A/c)',
    color: 'from-amber-600 to-yellow-600',
  },
  DEBIT_NOTE: {
    key: 'Ctrl+F9',
    title: 'Debit Note (Dr Party / Purchase Return)',
    primaryLabel: 'Party A/c (Dr)',
    contraLabel: 'Adjustment Ledger (Cr)',
    color: 'from-pink-600 to-rose-600',
  },
  CREDIT_NOTE: {
    key: 'Ctrl+F8',
    title: 'Credit Note (Cr Party / Sales Return)',
    primaryLabel: 'Party A/c (Cr)',
    contraLabel: 'Adjustment Ledger (Dr)',
    color: 'from-teal-600 to-emerald-600',
  },
};

export default function TallyVoucherModal({
  isOpen,
  initialType,
  initialLedgerId,
  activeLedgers,
  onClose,
  onSaved,
  onBanner,
}: Props) {
  const formRef = useRef<HTMLFormElement | null>(null);
  const [vType, setVType] = useState<TallyModalVoucherType>(initialType);
  const [primaryLedgerId, setPrimaryLedgerId] = useState(initialLedgerId || '');
  const [contraLedgerId, setContraLedgerId] = useState('');
  const [date, setDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [manualVoucherNo, setManualVoucherNo] = useState('');
  const [amount, setAmount] = useState('');
  const [paymentMode, setPaymentMode] = useState('BANK');
  const [referenceNo, setReferenceNo] = useState('');
  const [narration, setNarration] = useState('');
  const [sendWhatsapp, setSendWhatsapp] = useState(true);
  const [saving, setSaving] = useState(false);

  // Invoice header metadata for F8 Sales Tally PDF
  const [deliveryNote, setDeliveryNote] = useState('');
  const [buyerOrderNo, setBuyerOrderNo] = useState('');
  const [dispatchDocNo, setDispatchDocNo] = useState('');
  const [dispatchedThrough, setDispatchedThrough] = useState('');
  const [destination, setDestination] = useState('');
  const [termsOfDelivery, setTermsOfDelivery] = useState('');

  // Stock items catalog & billing rows (F8 Sales / F9 Purchase)
  const [catalogItems, setCatalogItems] = useState<StockItemOption[]>([]);
  const [stockRows, setStockRows] = useState<StockRowState[]>([
    {
      stockItemId: '',
      marksAndNos: '',
      description: 'Cargo Freight & Clearance',
      cbm: '1',
      weightKg: '100',
      cartons: '10',
      unit: 'CBM',
      rate: '0',
    },
  ]);

  // Multi-line Journal state (F7)
  const [journalRows, setJournalRows] = useState<JournalRowState[]>([
    { ledgerId: '', drCr: 'Dr', amount: '' },
    { ledgerId: '', drCr: 'Cr', amount: '' },
  ]);

  useEffect(() => {
    setVType(initialType);
    setManualVoucherNo('');
  }, [initialType, isOpen]);

  // Tally Prime modal shortcuts: Ctrl+Enter / Ctrl+A to save voucher, Esc to close
  useEffect(() => {
    if (!isOpen) return;
    const onModalKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      } else if (e.ctrlKey && (e.key === 'Enter' || e.key.toLowerCase() === 'a')) {
        e.preventDefault();
        if (!saving) formRef.current?.requestSubmit();
      } else if (e.ctrlKey && e.key === 'F8') {
        e.preventDefault();
        setVType('CREDIT_NOTE');
      } else if (e.ctrlKey && e.key === 'F9') {
        e.preventDefault();
        setVType('DEBIT_NOTE');
      }
    };
    window.addEventListener('keydown', onModalKey);
    return () => window.removeEventListener('keydown', onModalKey);
  }, [isOpen, onClose, saving]);

  useEffect(() => {
    if (initialLedgerId) setPrimaryLedgerId(initialLedgerId);
    else if (!primaryLedgerId && activeLedgers.length > 0) {
      setPrimaryLedgerId(activeLedgers[0]._id);
    }
  }, [initialLedgerId, activeLedgers, primaryLedgerId]);

  useEffect(() => {
    if (!isOpen) return;
    fetch('/api/accounting/stock-items')
      .then((r) => r.json())
      .then((d) => {
        if (Array.isArray(d.items)) setCatalogItems(d.items);
      })
      .catch(() => {});
  }, [isOpen]);

  const supportsStockBilling = vType === 'SALE' || vType === 'PURCHASE';

  const computedStockLines = useMemo(() => {
    return stockRows.map((r) => {
      const cbm = Number(r.cbm) || 0;
      const weightKg = Number(r.weightKg) || 0;
      const cartons = Number(r.cartons) || 0;
      const qty = r.unit === 'KG' ? weightKg : r.unit === 'CTN' ? cartons : cbm;
      const rate = Number(r.rate) || 0;
      const rowAmount = Math.round(qty * rate * 100) / 100;
      return { ...r, qty, rateNum: rate, rowAmount };
    });
  }, [stockRows]);

  const stockGrandTotal = useMemo(
    () => Math.round(computedStockLines.reduce((s, r) => s + r.rowAmount, 0) * 100) / 100,
    [computedStockLines]
  );

  const journalSummary = useMemo(() => {
    let dr = 0;
    let cr = 0;
    for (const r of journalRows) {
      const a = Math.abs(Number(r.amount) || 0);
      if (r.drCr === 'Dr') dr += a;
      else cr += a;
    }
    return { dr: Math.round(dr * 100) / 100, cr: Math.round(cr * 100) / 100, diff: Math.round((dr - cr) * 100) / 100 };
  }, [journalRows]);

  const handleDownloadTallyInvoicePdf = (customVoucherNo?: string) => {
    const party = activeLedgers.find((l) => l._id === primaryLedgerId);
    const items = computedStockLines
      .filter((r) => r.rowAmount > 0 || r.description.trim())
      .map((r) => ({
        marksAndNos: r.marksAndNos,
        packages: `${r.cartons || 0} CTN / ${r.cbm || 0} CBM`,
        description: r.description || 'Cargo Freight',
        selectedQty: r.qty,
        rate: r.rateNum,
        unit: r.unit,
        amount: r.rowAmount > 0 ? r.rowAmount : Number(amount) || 0,
      }));

    if (items.length === 0 && Number(amount) > 0) {
      items.push({
        marksAndNos: '',
        packages: '1',
        description: narration || 'Freight / Service Charges',
        selectedQty: 1,
        rate: Number(amount),
        unit: 'CBM',
        amount: Number(amount),
      });
    }

    const doc = buildTallySalesInvoicePdfDoc({
      companyName: 'U.S INTERNATIONAL',
      invoiceNo: customVoucherNo || manualVoucherNo.trim() || referenceNo || 'DRAFT-INV',
      dated: date,
      consigneeName: party?.ledgerName || 'Cash Customer',
      buyerName: party?.ledgerName || 'Cash Customer',
      deliveryNote,
      modeOfPayment: paymentMode,
      referenceNo,
      buyerOrderNo,
      dispatchDocNo,
      dispatchedThrough,
      destination,
      termsOfDelivery,
      items,
    });
    doc.save(`${customVoucherNo || 'Tally_Sales_Invoice'}_${(party?.ledgerName || 'Party').replace(/\s+/g, '_')}.pdf`);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      let payload: any = {
        entryType: vType,
        voucherNo: manualVoucherNo.trim() || undefined,
        date,
        paymentMode,
        referenceNo: referenceNo.trim(),
        narration: narration.trim(),
        sendWhatsapp,
        deliveryNote,
        buyerOrderNo,
        dispatchDocNo,
        dispatchedThrough,
        destination,
        termsOfDelivery,
      };

      if (vType === 'JOURNAL') {
        if (Math.abs(journalSummary.diff) > 0.05 || journalSummary.dr <= 0) {
          throw new Error(`Journal Dr (${journalSummary.dr}) must equal Cr (${journalSummary.cr}) and be > 0.`);
        }
        const enrichedLines = journalRows.map((jr) => {
          const found = activeLedgers.find((l) => l._id === jr.ledgerId);
          if (!found) throw new Error('Please select a valid Active Ledger for every Journal line.');
          return {
            ledgerId: found._id,
            ledgerCode: found.ledgerCode,
            ledgerName: found.ledgerName,
            drCr: jr.drCr,
            amount: Math.abs(Number(jr.amount) || 0),
          };
        });
        payload = {
          ...payload,
          ledgerId: enrichedLines[0].ledgerId,
          primaryDrCr: enrichedLines[0].drCr,
          amount: journalSummary.dr,
          voucherLines: enrichedLines,
        };
      } else {
        if (!primaryLedgerId) throw new Error('Please select an Active Primary Ledger.');
        const effectiveAmount =
          Math.abs(Number(amount) || 0) || (supportsStockBilling ? stockGrandTotal : 0);
        if (effectiveAmount <= 0) {
          throw new Error('Amount must be greater than 0 (enter Rate × Unit Qty or direct Amount).');
        }
        payload = {
          ...payload,
          ledgerId: primaryLedgerId,
          contraLedgerId: contraLedgerId || null,
          amount: effectiveAmount,
          stockItems: supportsStockBilling
            ? computedStockLines.map((r) => ({
                stockItemId: r.stockItemId || undefined,
                marksAndNos: r.marksAndNos,
                description: r.description,
                unit: r.unit,
                cbm: Number(r.cbm) || 0,
                weightKg: Number(r.weightKg) || 0,
                cartons: Number(r.cartons) || 0,
                selectedQty: r.qty,
                rate: r.rateNum,
                amount: r.rowAmount,
              }))
            : [],
        };
      }

      const res = await fetch('/api/accounting/vouchers', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const data = await res.json();
      if (!res.ok || !data.success) throw new Error(data.error || 'Failed to save voucher');

      onBanner(
        'success',
        `Saved ${vType} Voucher (${data.voucher?.voucherNo || 'OK'}) cleanly.${
          vType === 'SALE' ? ' Tally Invoice PDF ready.' : ''
        }`
      );
      await onSaved();
      onClose();
    } catch (err: any) {
      onBanner('error', err?.message || 'Voucher entry error');
    } finally {
      setSaving(false);
    }
  };

  if (!isOpen) return null;
  const meta = VOUCHER_META[vType];

  return (
    <div className="fixed inset-0 z-50 bg-slate-950/85 backdrop-blur-sm flex items-center justify-center p-4">
      <div className="w-full max-w-4xl bg-slate-900 border border-slate-800 rounded-3xl shadow-2xl overflow-hidden max-h-[94vh] flex flex-col">
        {/* Tally Top Type Bar */}
        <div className={`p-4 bg-gradient-to-r ${meta.color} text-white flex flex-wrap items-center justify-between gap-3`}>
          <div>
            <span className="text-[10px] font-mono uppercase tracking-wider bg-black/25 px-2 py-0.5 rounded">
              Tally Prime Gateway · {meta.key}
            </span>
            <h3 className="text-base font-black mt-0.5">{meta.title}</h3>
          </div>
          <div className="flex items-center gap-1.5 flex-wrap">
            {(['CONTRA', 'PAYMENT', 'RECEIPT', 'JOURNAL', 'SALE', 'PURCHASE', 'CREDIT_NOTE', 'DEBIT_NOTE'] as TallyModalVoucherType[]).map(
              (vt) => (
                <button
                  key={vt}
                  type="button"
                  onClick={() => setVType(vt)}
                  className={`px-2.5 py-1 rounded-lg text-[10px] font-mono font-bold cursor-pointer transition ${
                    vType === vt ? 'bg-white text-slate-900 shadow' : 'bg-black/25 text-white hover:bg-black/40'
                  }`}
                >
                  {VOUCHER_META[vt].key} {vt.replace('_', ' ')}
                </button>
              )
            )}
            <button type="button" onClick={onClose} className="ml-2 p-1 rounded-lg bg-black/25 hover:bg-black/50 text-white">
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        <form ref={formRef} onSubmit={handleSubmit} className="p-5 overflow-y-auto space-y-4 text-xs flex-1">
          {activeLedgers.length === 0 && (
            <div className="p-3 rounded-xl bg-amber-950/60 border border-amber-700/50 text-amber-200">
              No <b>Active Ledgers</b> found! Pending-Mobile ledgers from Master Import must first have a Primary Mobile No. added in <b>Chart of Accounts</b> before voucher posting.
            </div>
          )}

          {/* Header Date / Manual Voucher No / Payment Mode / Ref */}
          <div className="grid grid-cols-1 sm:grid-cols-4 gap-3">
            <div>
              <label className="block font-mono uppercase text-slate-400 mb-1">Voucher Date *</label>
              <input
                type="date"
                value={date}
                onChange={(e) => setDate(e.target.value)}
                className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-slate-800 text-white font-mono"
              />
            </div>
            <div>
              <label className="block font-mono uppercase text-slate-400 mb-1">Voucher No. (Auto / Manual)</label>
              <input
                type="text"
                value={manualVoucherNo}
                onChange={(e) => setManualVoucherNo(e.target.value)}
                placeholder="Auto VCH-xxxx or manual no."
                className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-slate-800 text-white font-mono"
              />
            </div>
            <div>
              <label className="block font-mono uppercase text-slate-400 mb-1">Payment / Settlement Mode</label>
              <select
                value={paymentMode}
                onChange={(e) => setPaymentMode(e.target.value)}
                className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-slate-800 text-white"
              >
                <option value="BANK">Bank Transfer / NEFT</option>
                <option value="CASH">Cash</option>
                <option value="UPI">UPI</option>
                <option value="CHEQUE">Cheque</option>
                <option value="OTHER">Credit / On Account</option>
              </select>
            </div>
            <div>
              <label className="block font-mono uppercase text-slate-400 mb-1">
                Reference / Bill No. / UTR
              </label>
              <input
                type="text"
                value={referenceNo}
                onChange={(e) => setReferenceNo(e.target.value)}
                placeholder="e.g. USI-344 / UTR-994821"
                className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-slate-800 text-white font-mono"
              />
            </div>
          </div>

          {/* Standard 2-Leg Double Entry OR Multi-Line Journal */}
          {vType === 'JOURNAL' ? (
            <div className="p-3.5 rounded-2xl bg-slate-950/70 border border-slate-800 space-y-2.5">
              <div className="flex items-center justify-between">
                <span className="font-mono uppercase text-violet-300 font-bold">
                  Double-Entry Lines (Dr must equal Cr)
                </span>
                <button
                  type="button"
                  onClick={() => setJournalRows((prev) => [...prev, { ledgerId: '', drCr: 'Dr', amount: '' }])}
                  className="px-2.5 py-1 rounded-lg bg-indigo-600 text-white text-[11px] font-bold flex items-center gap-1 cursor-pointer"
                >
                  <Plus className="w-3.5 h-3.5" /> Add Line
                </button>
              </div>
              {journalRows.map((jr, idx) => (
                <div key={idx} className="grid grid-cols-12 gap-2 items-center">
                  <select
                    value={jr.drCr}
                    onChange={(e) =>
                      setJournalRows((prev) => prev.map((r, i) => (i === idx ? { ...r, drCr: e.target.value as 'Dr' | 'Cr' } : r)))
                    }
                    className="col-span-2 px-2 py-2 rounded-xl bg-slate-900 border border-slate-700 text-amber-300 font-bold"
                  >
                    <option value="Dr">Dr</option>
                    <option value="Cr">Cr</option>
                  </select>
                  <select
                    value={jr.ledgerId}
                    onChange={(e) =>
                      setJournalRows((prev) => prev.map((r, i) => (i === idx ? { ...r, ledgerId: e.target.value } : r)))
                    }
                    className="col-span-6 px-3 py-2 rounded-xl bg-slate-900 border border-slate-700 text-white"
                  >
                    <option value="">-- Select Active Ledger --</option>
                    {activeLedgers.map((l) => (
                      <option key={l._id} value={l._id}>
                        {l.ledgerName} ({l.primaryGroup || 'Ledger'}) — {l.mobileNo}
                      </option>
                    ))}
                  </select>
                  <input
                    type="number"
                    step="0.01"
                    min="0"
                    value={jr.amount}
                    onChange={(e) =>
                      setJournalRows((prev) => prev.map((r, i) => (i === idx ? { ...r, amount: e.target.value } : r)))
                    }
                    placeholder="Amount ₹"
                    className="col-span-3 px-3 py-2 rounded-xl bg-slate-900 border border-slate-700 text-white font-mono text-right"
                  />
                  {journalRows.length > 2 && (
                    <button
                      type="button"
                      onClick={() => setJournalRows((prev) => prev.filter((_, i) => i !== idx))}
                      className="col-span-1 text-rose-400 hover:text-rose-300 flex justify-center"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  )}
                </div>
              ))}
              <div className="flex justify-end gap-4 pt-2 border-t border-slate-800 font-mono text-[11px]">
                <span className="text-rose-300">Total Dr: ₹{journalSummary.dr.toFixed(2)}</span>
                <span className="text-emerald-300">Total Cr: ₹{journalSummary.cr.toFixed(2)}</span>
                <span className={Math.abs(journalSummary.diff) < 0.05 ? 'text-emerald-400 font-bold' : 'text-amber-400 font-bold'}>
                  {Math.abs(journalSummary.diff) < 0.05 ? '✓ Balanced' : `Diff: ₹${journalSummary.diff.toFixed(2)}`}
                </span>
              </div>
            </div>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block font-mono uppercase text-emerald-300 mb-1 font-bold">
                  {meta.primaryLabel} *
                </label>
                <select
                  required
                  value={primaryLedgerId}
                  onChange={(e) => setPrimaryLedgerId(e.target.value)}
                  className="w-full px-3 py-2.5 rounded-xl bg-slate-950 border border-emerald-700/50 text-white"
                >
                  <option value="">-- Select Active Ledger --</option>
                  {activeLedgers.map((l) => (
                    <option key={l._id} value={l._id}>
                      {l.ledgerName} · {l.primaryGroup || 'Ledger'} ({l.mobileNo})
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block font-mono uppercase text-indigo-300 mb-1 font-bold">
                  {meta.contraLabel} (Optional 2nd Leg)
                </label>
                <select
                  value={contraLedgerId}
                  onChange={(e) => setContraLedgerId(e.target.value)}
                  className="w-full px-3 py-2.5 rounded-xl bg-slate-950 border border-slate-800 text-white"
                >
                  <option value="">-- None (Single-Ledger Posting) --</option>
                  {activeLedgers
                    .filter((l) => l._id !== primaryLedgerId)
                    .map((l) => (
                      <option key={l._id} value={l._id}>
                        {l.ledgerName} · {l.primaryGroup || 'Ledger'} ({l.mobileNo})
                      </option>
                    ))}
                </select>
              </div>
            </div>
          )}

          {/* Sales / Purchase Stock Billing with CBM / KG / CTN Radio Tick */}
          {supportsStockBilling && (
            <div className="p-4 rounded-2xl bg-slate-950/75 border border-indigo-700/40 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <span className="font-mono uppercase text-indigo-300 font-bold flex items-center gap-1.5">
                    <Calculator className="w-4 h-4" />
                    Stock Items Billing (Tick ONE Unit: CBM, KG, or Carton → Enter Rate → Auto Amount)
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() =>
                    setStockRows((prev) => [
                      ...prev,
                      {
                        stockItemId: '',
                        marksAndNos: '',
                        description: 'Cargo Freight',
                        cbm: '1',
                        weightKg: '100',
                        cartons: '10',
                        unit: 'CBM',
                        rate: '0',
                      },
                    ])
                  }
                  className="px-3 py-1.5 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white font-bold flex items-center gap-1 cursor-pointer"
                >
                  <Plus className="w-3.5 h-3.5" /> Add Item Row
                </button>
              </div>

              <div className="overflow-x-auto">
                <table className="w-full text-left text-[11px]">
                  <thead className="text-[10px] font-mono uppercase text-slate-400 border-b border-slate-800">
                    <tr>
                      <th className="py-2 pr-2">Marks / Stock Item / Description</th>
                      <th className="py-2 px-1.5 text-center">CBM / KG / CTN Values</th>
                      <th className="py-2 px-2 text-center">Tick Unit *</th>
                      <th className="py-2 px-1.5 text-right">Rate (₹)</th>
                      <th className="py-2 pl-2 text-right">Amount (₹)</th>
                      <th className="py-2"></th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/60">
                    {computedStockLines.map((row, idx) => (
                      <tr key={idx}>
                        <td className="py-2 pr-2 space-y-1 min-w-[190px]">
                          <select
                            value={row.stockItemId}
                            onChange={(e) => {
                              const found = catalogItems.find((c) => c._id === e.target.value);
                              setStockRows((prev) =>
                                prev.map((r, i) =>
                                  i === idx
                                    ? {
                                        ...r,
                                        stockItemId: e.target.value,
                                        description: found ? found.itemName : r.description,
                                        unit: found ? found.defaultUnit : r.unit,
                                        rate: found
                                          ? String(
                                              found.defaultUnit === 'KG'
                                                ? found.defaultRateKg
                                                : found.defaultUnit === 'CTN'
                                                ? found.defaultRateCtn
                                                : found.defaultRateCbm
                                            )
                                          : r.rate,
                                      }
                                    : r
                                )
                              );
                            }}
                            className="w-full px-2 py-1 rounded bg-slate-900 border border-slate-800 text-slate-200"
                          >
                            <option value="">-- Custom / Select Stock Item --</option>
                            {catalogItems.map((it) => (
                              <option key={it._id} value={it._id}>
                                {it.itemName} (Default: {it.defaultUnit})
                              </option>
                            ))}
                          </select>
                          <div className="grid grid-cols-2 gap-1">
                            <input
                              type="text"
                              value={row.marksAndNos}
                              onChange={(e) =>
                                setStockRows((prev) =>
                                  prev.map((r, i) => (i === idx ? { ...r, marksAndNos: e.target.value } : r))
                                )
                              }
                              placeholder="Marks / Cont."
                              className="px-2 py-1 rounded bg-slate-900 border border-slate-800 text-white"
                            />
                            <input
                              type="text"
                              value={row.description}
                              onChange={(e) =>
                                setStockRows((prev) =>
                                  prev.map((r, i) => (i === idx ? { ...r, description: e.target.value } : r))
                                )
                              }
                              placeholder="Goods Description"
                              className="px-2 py-1 rounded bg-slate-900 border border-slate-800 text-white"
                            />
                          </div>
                        </td>

                        <td className="py-2 px-1.5">
                          <div className="grid grid-cols-3 gap-1 w-44">
                            <input
                              type="number"
                              step="0.001"
                              value={row.cbm}
                              onChange={(e) =>
                                setStockRows((prev) => prev.map((r, i) => (i === idx ? { ...r, cbm: e.target.value } : r)))
                              }
                              title="CBM Volume"
                              placeholder="CBM"
                              className="px-1.5 py-1 rounded bg-slate-900 border border-slate-800 text-white font-mono text-right"
                            />
                            <input
                              type="number"
                              step="0.01"
                              value={row.weightKg}
                              onChange={(e) =>
                                setStockRows((prev) =>
                                  prev.map((r, i) => (i === idx ? { ...r, weightKg: e.target.value } : r))
                                )
                              }
                              title="Weight KG"
                              placeholder="KG"
                              className="px-1.5 py-1 rounded bg-slate-900 border border-slate-800 text-white font-mono text-right"
                            />
                            <input
                              type="number"
                              step="1"
                              value={row.cartons}
                              onChange={(e) =>
                                setStockRows((prev) =>
                                  prev.map((r, i) => (i === idx ? { ...r, cartons: e.target.value } : r))
                                )
                              }
                              title="Cartons CTN"
                              placeholder="CTN"
                              className="px-1.5 py-1 rounded bg-slate-900 border border-slate-800 text-white font-mono text-right"
                            />
                          </div>
                        </td>

                        {/* Radio tick: select ONE unit */}
                        <td className="py-2 px-2">
                          <div className="flex items-center justify-center gap-1.5">
                            {(['CBM', 'KG', 'CTN'] as const).map((u) => (
                              <label
                                key={u}
                                className={`px-2 py-1 rounded cursor-pointer font-mono font-bold border ${
                                  row.unit === u
                                    ? 'bg-emerald-600/30 border-emerald-400 text-emerald-200'
                                    : 'bg-slate-900 border-slate-700 text-slate-400'
                                }`}
                              >
                                <input
                                  type="radio"
                                  name={`unit-row-${idx}`}
                                  checked={row.unit === u}
                                  onChange={() =>
                                    setStockRows((prev) => prev.map((r, i) => (i === idx ? { ...r, unit: u } : r)))
                                  }
                                  className="sr-only"
                                />
                                {u}
                              </label>
                            ))}
                          </div>
                        </td>

                        <td className="py-2 px-1.5 text-right">
                          <input
                            type="number"
                            step="0.01"
                            value={row.rate}
                            onChange={(e) =>
                              setStockRows((prev) => prev.map((r, i) => (i === idx ? { ...r, rate: e.target.value } : r)))
                            }
                            className="w-24 px-2 py-1 rounded bg-slate-900 border border-slate-800 text-white font-mono text-right"
                          />
                        </td>

                        <td className="py-2 pl-2 text-right font-mono font-bold text-emerald-300 whitespace-nowrap">
                          {row.qty} × ₹{row.rateNum} = ₹{row.rowAmount.toLocaleString('en-IN')}
                        </td>

                        <td className="py-2 pl-1">
                          {stockRows.length > 1 && (
                            <button
                              type="button"
                              onClick={() => setStockRows((prev) => prev.filter((_, i) => i !== idx))}
                              className="text-rose-400 hover:text-rose-300"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-800">
                <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 flex-1">
                  <input
                    type="text"
                    value={dispatchedThrough}
                    onChange={(e) => setDispatchedThrough(e.target.value)}
                    placeholder="Dispatched through (e.g. By Sea / USI-344)"
                    className="px-2.5 py-1.5 rounded-lg bg-slate-900 border border-slate-800 text-white"
                  />
                  <input
                    type="text"
                    value={destination}
                    onChange={(e) => setDestination(e.target.value)}
                    placeholder="Destination (e.g. Delhi ICD)"
                    className="px-2.5 py-1.5 rounded-lg bg-slate-900 border border-slate-800 text-white"
                  />
                  <input
                    type="text"
                    value={termsOfDelivery}
                    onChange={(e) => setTermsOfDelivery(e.target.value)}
                    placeholder="Terms of Delivery"
                    className="px-2.5 py-1.5 rounded-lg bg-slate-900 border border-slate-800 text-white"
                  />
                </div>
                <div className="text-right font-mono">
                  <span className="text-slate-400 mr-2">Calculated Bill Total:</span>
                  <span className="text-base font-black text-emerald-300">
                    ₹{stockGrandTotal.toLocaleString('en-IN', { minimumFractionDigits: 2 })}
                  </span>
                </div>
              </div>
            </div>
          )}

          {/* Direct Amount & Narration */}
          {vType !== 'JOURNAL' && (
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div>
                <label className="block font-mono uppercase text-slate-300 mb-1">
                  {supportsStockBilling && stockGrandTotal > 0 ? 'Override Bill Amount (Optional)' : 'Voucher Amount (₹) *'}
                </label>
                <input
                  type="number"
                  step="0.01"
                  value={supportsStockBilling && stockGrandTotal > 0 && !amount ? String(stockGrandTotal) : amount}
                  onChange={(e) => setAmount(e.target.value)}
                  placeholder="0.00"
                  className="w-full px-3 py-2.5 rounded-xl bg-slate-950 border border-slate-800 text-white font-mono text-sm font-bold"
                />
              </div>
              <div className="sm:col-span-2">
                <label className="block font-mono uppercase text-slate-300 mb-1">Narration</label>
                <input
                  type="text"
                  value={narration}
                  onChange={(e) => setNarration(e.target.value)}
                  placeholder="Being entry passed for..."
                  className="w-full px-3 py-2.5 rounded-xl bg-slate-950 border border-slate-800 text-white"
                />
              </div>
            </div>
          )}

          <label className="flex items-center gap-2 text-slate-300 cursor-pointer pt-1">
            <input type="checkbox" checked={sendWhatsapp} onChange={(e) => setSendWhatsapp(e.target.checked)} />
            <span>Send WhatsApp update to party&apos;s Primary Mobile No.</span>
          </label>

          <div className="pt-3 border-t border-slate-800 flex flex-wrap items-center justify-between gap-2">
            <div>
              {vType === 'SALE' && (
                <button
                  type="button"
                  onClick={() => handleDownloadTallyInvoicePdf()}
                  className="px-4 py-2 rounded-xl bg-amber-600/20 hover:bg-amber-600/30 border border-amber-500/40 text-amber-200 font-bold flex items-center gap-1.5 cursor-pointer"
                >
                  <FileDown className="w-4 h-4" />
                  <span>Download Classic Tally Invoice PDF</span>
                </button>
              )}
            </div>

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={onClose}
                className="px-4 py-2 rounded-xl bg-slate-800 text-slate-300 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={saving || activeLedgers.length === 0}
                className="px-5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-bold flex items-center gap-1.5 disabled:opacity-50 cursor-pointer"
              >
                <CheckCircle2 className="w-4 h-4" />
                <span>{saving ? 'Posting Entry...' : `Post ${meta.key} ${vType.replace('_', ' ')}`}</span>
              </button>
            </div>
          </div>
        </form>
      </div>
    </div>
  );
}
