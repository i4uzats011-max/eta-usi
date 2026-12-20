'use client';

import React, { useState, useEffect, useMemo, useRef } from 'react';
import { buildTallySalesInvoicePdfDoc, formatTallyNumber } from '@/lib/tallyInvoicePdf';

export type TallyScreenVoucherType =
  | 'CONTRA'
  | 'PAYMENT'
  | 'RECEIPT'
  | 'JOURNAL'
  | 'SALE'
  | 'PURCHASE'
  | 'CREDIT_NOTE'
  | 'DEBIT_NOTE';

export interface TallyLedgerOption {
  _id: string;
  ledgerCode: string;
  ledgerName: string;
  mobileNo: string;
  secondaryMobileNos?: string[];
  activationStatus?: 'pending_mobile' | 'active';
  isActive?: boolean;
  groupId?: string;
  groupName?: string;
  primaryGroup?: string;
  currentBalance: number;
}

interface StockItemOption {
  _id: string;
  itemName: string;
  defaultUnit: 'CBM' | 'KG' | 'CTN';
  defaultRateCbm: number;
  defaultRateKg: number;
  defaultRateCtn: number;
}

interface EntryLine {
  drCr: 'Dr' | 'Cr';
  ledgerId: string;
  amount: string;
}

interface StockLine {
  stockItemId: string;
  marksAndNos: string;
  description: string;
  cbm: string;
  weightKg: string;
  cartons: string;
  unit: 'CBM' | 'KG' | 'CTN';
  rate: string;
}

interface Props {
  voucherType: TallyScreenVoucherType;
  voucherMode: 'ACCOUNTING' | 'ITEM_INVOICE';
  companyName?: string;
  date: string;
  onChangeDate: (next: string) => void;
  allLedgers: TallyLedgerOption[];
  onSwitchVoucherType: (t: TallyScreenVoucherType) => void;
  onToggleMode: () => void;
  onActivateLedgerInline: (ledger: TallyLedgerOption) => void;
  onSaved: () => Promise<void> | void;
  onClose: () => void;
  onBanner: (type: 'success' | 'error', msg: string) => void;
}

const VTYPE_LABEL: Record<TallyScreenVoucherType, string> = {
  CONTRA: 'Contra',
  PAYMENT: 'Payment',
  RECEIPT: 'Receipt',
  JOURNAL: 'Journal',
  SALE: 'Sales',
  PURCHASE: 'Purchase',
  CREDIT_NOTE: 'Credit Note',
  DEBIT_NOTE: 'Debit Note',
};

function fmtTallyDateWithDay(iso: string): { dateStr: string; dayStr: string } {
  const dt = new Date(`${iso}T00:00:00`);
  if (Number.isNaN(dt.getTime())) return { dateStr: iso, dayStr: '' };
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const days = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  const yy = String(dt.getFullYear()).slice(-2);
  return {
    dateStr: `${dt.getDate()}-${months[dt.getMonth()]}-${yy}`,
    dayStr: days[dt.getDay()],
  };
}

function fmtCurBal(val: number): string {
  const abs = Math.abs(Number(val) || 0);
  const formatted = formatTallyNumber(abs);
  return `${formatted} ${val < 0 ? 'Cr' : 'Dr'}`;
}

export default function TallyPrimeVoucherScreen({
  voucherType,
  voucherMode,
  companyName = 'U.S INTERNATIONAL',
  date,
  onChangeDate,
  allLedgers,
  onSwitchVoucherType,
  onToggleMode,
  onActivateLedgerInline,
  onSaved,
  onClose,
  onBanner,
}: Props) {
  const formRef = useRef<HTMLFormElement | null>(null);
  const [manualVoucherNo, setManualVoucherNo] = useState('');
  const [referenceNo, setReferenceNo] = useState('');
  const [paymentMode, setPaymentMode] = useState('BANK');
  const [narration, setNarration] = useState('');
  const [sendWhatsapp, setSendWhatsapp] = useState(true);
  const [saving, setSaving] = useState(false);

  // Active vs Pending ledgers
  const activeLedgers = useMemo(
    () => allLedgers.filter((l) => Boolean(l.mobileNo) && l.activationStatus !== 'pending_mobile' && l.isActive !== false),
    [allLedgers]
  );

  // Double-entry rows matching TallyPrime screenshot (first row Cr or Dr per voucher convention)
  const [lines, setLines] = useState<EntryLine[]>([
    { drCr: 'Cr', ledgerId: '', amount: '' },
    { drCr: 'Dr', ledgerId: '', amount: '' },
  ]);
  const [activeRowIdx, setActiveRowIdx] = useState(0);
  const [focusedField, setFocusedField] = useState<'drcr' | 'ledger' | 'debit' | 'credit' | 'narration'>('ledger');

  // Item Invoice stock rows (F8 Sales / F9 Purchase)
  const [catalogItems, setCatalogItems] = useState<StockItemOption[]>([]);
  const [partyLedgerId, setPartyLedgerId] = useState('');
  const [salesLedgerId, setSalesLedgerId] = useState('');
  const [dispatchedThrough, setDispatchedThrough] = useState('');
  const [destination, setDestination] = useState('');
  const [termsOfDelivery, setTermsOfDelivery] = useState('');
  const [stockRows, setStockRows] = useState<StockLine[]>([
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

  useEffect(() => {
    fetch('/api/accounting/stock-items')
      .then((r) => r.json())
      .then((d) => {
        if (Array.isArray(d.items)) setCatalogItems(d.items);
      })
      .catch(() => {});
  }, []);

  // Set Tally default first-row Dr/Cr polarity whenever voucher type switches
  useEffect(() => {
    const firstIsCr = voucherType === 'CONTRA' || voucherType === 'RECEIPT' || voucherType === 'PURCHASE' || voucherType === 'CREDIT_NOTE';
    setLines([
      { drCr: firstIsCr ? 'Cr' : 'Dr', ledgerId: '', amount: '' },
      { drCr: firstIsCr ? 'Dr' : 'Cr', ledgerId: '', amount: '' },
    ]);
    setActiveRowIdx(0);
  }, [voucherType]);

  // Pre-fill active ledgers cleanly when available
  useEffect(() => {
    if (!partyLedgerId && activeLedgers.length > 0) {
      setPartyLedgerId(activeLedgers[0]._id);
    }
  }, [activeLedgers, partyLedgerId]);

  const isItemInvoice = (voucherType === 'SALE' || voucherType === 'PURCHASE') && voucherMode === 'ITEM_INVOICE';

  const computedStock = useMemo(
    () =>
      stockRows.map((r) => {
        const cbm = Number(r.cbm) || 0;
        const weightKg = Number(r.weightKg) || 0;
        const cartons = Number(r.cartons) || 0;
        const qty = r.unit === 'KG' ? weightKg : r.unit === 'CTN' ? cartons : cbm;
        const rate = Number(r.rate) || 0;
        const amount = Math.round(qty * rate * 100) / 100;
        return { ...r, qty, rateNum: rate, amount };
      }),
    [stockRows]
  );

  const stockTotal = useMemo(
    () => Math.round(computedStock.reduce((s, r) => s + r.amount, 0) * 100) / 100,
    [computedStock]
  );

  const totals = useMemo(() => {
    let dr = 0;
    let cr = 0;
    for (const ln of lines) {
      const a = Math.abs(Number(ln.amount) || 0);
      if (ln.drCr === 'Dr') dr += a;
      else cr += a;
    }
    return {
      dr: Math.round(dr * 100) / 100,
      cr: Math.round(cr * 100) / 100,
      diff: Math.round((dr - cr) * 100) / 100,
    };
  }, [lines]);

  // Ctrl+A / Ctrl+Enter saves immediately like TallyPrime! Esc exits!
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      } else if (e.ctrlKey && (e.key === 'Enter' || e.key.toLowerCase() === 'a')) {
        e.preventDefault();
        if (!saving) formRef.current?.requestSubmit();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose, saving]);

  const handlePrintPdf = (savedVchNo?: string) => {
    const party = allLedgers.find((l) => l._id === (isItemInvoice ? partyLedgerId : lines[0]?.ledgerId));
    const items = computedStock
      .filter((r) => r.amount > 0 || r.description.trim())
      .map((r) => ({
        marksAndNos: r.marksAndNos,
        packages: `${r.cartons || 0} CTN / ${r.cbm || 0} CBM`,
        description: r.description || 'Cargo Freight',
        selectedQty: r.qty,
        rate: r.rateNum,
        unit: r.unit,
        amount: r.amount,
      }));
    const doc = buildTallySalesInvoicePdfDoc({
      companyName,
      invoiceNo: savedVchNo || manualVoucherNo.trim() || referenceNo || 'USI-INV',
      dated: date,
      consigneeName: party?.ledgerName || 'Cash / Party',
      buyerName: party?.ledgerName || 'Cash / Party',
      modeOfPayment: paymentMode,
      referenceNo,
      dispatchedThrough,
      destination,
      termsOfDelivery,
      items: items.length > 0 ? items : [{ marksAndNos: '', packages: '1', description: narration || 'Cargo Services', selectedQty: 1, rate: totals.dr || 0, unit: 'CBM', amount: totals.dr || 0 }],
    });
    doc.save(`${savedVchNo || 'Tally_Sales_Invoice'}_${(party?.ledgerName || 'Party').replace(/\s+/g, '_')}.pdf`);
  };

  const handleAccept = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      let payload: any;
      if (isItemInvoice) {
        if (!partyLedgerId) throw new Error('Select an Active Party Ledger.');
        if (stockTotal <= 0) throw new Error('Enter Qty (CBM/KG/CTN) and Rate to calculate bill amount.');
        payload = {
          entryType: voucherType,
          voucherNo: manualVoucherNo.trim() || undefined,
          ledgerId: partyLedgerId,
          contraLedgerId: salesLedgerId || null,
          amount: stockTotal,
          date,
          paymentMode,
          referenceNo: referenceNo.trim(),
          narration: narration.trim(),
          sendWhatsapp,
          dispatchedThrough,
          destination,
          termsOfDelivery,
          stockItems: computedStock.map((r) => ({
            stockItemId: r.stockItemId || undefined,
            marksAndNos: r.marksAndNos,
            description: r.description,
            unit: r.unit,
            cbm: Number(r.cbm) || 0,
            weightKg: Number(r.weightKg) || 0,
            cartons: Number(r.cartons) || 0,
            selectedQty: r.qty,
            rate: r.rateNum,
            amount: r.amount,
          })),
        };
      } else {
        const filled = lines.filter((l) => l.ledgerId && Number(l.amount) > 0);
        if (filled.length < 2) {
          throw new Error('Enter both Cr and Dr ledger rows with amounts (double-entry).');
        }
        if (Math.abs(totals.diff) > 0.05 || totals.dr <= 0) {
          throw new Error(`Debit (${formatTallyNumber(totals.dr)}) must equal Credit (${formatTallyNumber(totals.cr)}).`);
        }
        const vLines = filled.map((ln) => {
          const found = activeLedgers.find((x) => x._id === ln.ledgerId);
          if (!found) throw new Error('All voucher ledgers must be Active (have a Mobile No.).');
          return {
            ledgerId: found._id,
            ledgerCode: found.ledgerCode,
            ledgerName: found.ledgerName,
            drCr: ln.drCr,
            amount: Math.abs(Number(ln.amount)),
          };
        });

        // Pick primary party row as ledgerId & contra row as contraLedgerId
        const drRow = vLines.find((x) => x.drCr === 'Dr') || vLines[0];
        const crRow = vLines.find((x) => x.drCr === 'Cr') || vLines[1];
        const primaryRow = voucherType === 'CONTRA' || voucherType === 'PAYMENT' || voucherType === 'SALE' || voucherType === 'DEBIT_NOTE' ? drRow : crRow;
        const contraRow = primaryRow === drRow ? crRow : drRow;

        payload = {
          entryType: voucherType,
          voucherNo: manualVoucherNo.trim() || undefined,
          ledgerId: primaryRow.ledgerId,
          contraLedgerId: contraRow?.ledgerId || null,
          primaryDrCr: primaryRow.drCr,
          amount: totals.dr,
          voucherLines: vLines,
          date,
          paymentMode,
          referenceNo: referenceNo.trim(),
          narration: narration.trim(),
          sendWhatsapp,
        };
      }

      const res = await fetch('/api/accounting/vouchers', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const data = await res.json();
      if (!res.ok || !data.success) throw new Error(data.error || 'Voucher save failed');

      onBanner('success', `Accepted ${VTYPE_LABEL[voucherType]} Voucher (${data.voucher?.voucherNo || 'Saved'}) cleanly.`);
      await onSaved();
      onClose();
    } catch (err: any) {
      onBanner('error', err?.message || 'Error posting voucher');
    } finally {
      setSaving(false);
    }
  };

  const { dateStr, dayStr } = fmtTallyDateWithDay(date);

  return (
    <div className="flex-1 flex flex-col bg-white text-black border border-[#9EB6CE] shadow-inner min-h-[560px]">
      {/* Ice Blue Sub-Header Bar (exact TallyPrime #B8D4F0) */}
      <div className="bg-[#C4DCF4] border-b border-[#8FAFD1] px-3 py-1 flex items-center justify-between text-xs font-bold text-black">
        <span>Accounting Voucher Creation</span>
        <span className="tracking-wide uppercase">{companyName}</span>
        <button
          type="button"
          onClick={onClose}
          title="Esc: Back to Gateway"
          className="px-2 py-0.5 hover:bg-[#9DC2E8] rounded text-black font-black cursor-pointer"
        >
          ×
        </button>
      </div>

      {/* Tally Voucher Meta Row (Blue badge + No. + right Date/Day) */}
      <form ref={formRef} onSubmit={handleAccept} className="flex-1 flex flex-col justify-between p-0">
        <div>
          <div className="flex flex-wrap items-start justify-between px-3 py-2 border-b border-[#D0D7DE] bg-white text-xs">
            <div className="flex flex-wrap items-center gap-3">
              <div className="bg-[#1E5AA8] text-white font-bold px-6 py-1 text-xs min-w-[125px] text-center shadow-sm">
                {VTYPE_LABEL[voucherType]}
              </div>
              <div className="flex items-center gap-1.5">
                <span className="text-[#4A5568]">No.</span>
                <input
                  type="text"
                  value={manualVoucherNo}
                  onChange={(e) => setManualVoucherNo(e.target.value)}
                  placeholder="Auto"
                  className="w-24 px-1.5 py-0.5 border border-[#CBD5E1] focus:border-[#3B7DD8] focus:bg-[#FFE699] text-xs font-bold text-black outline-none"
                />
              </div>
              <div className="flex items-center gap-1.5">
                <span className="text-[#4A5568]">Ref:</span>
                <input
                  type="text"
                  value={referenceNo}
                  onChange={(e) => setReferenceNo(e.target.value)}
                  placeholder="Bill/UTR"
                  className="w-28 px-1.5 py-0.5 border border-[#CBD5E1] focus:border-[#3B7DD8] focus:bg-[#FFE699] text-xs text-black outline-none"
                />
              </div>
              {(voucherType === 'SALE' || voucherType === 'PURCHASE') && (
                <button
                  type="button"
                  onClick={onToggleMode}
                  className="px-2 py-0.5 border border-[#8FAFD1] bg-[#EBF3FB] hover:bg-[#D8E9FA] text-[#1E5AA8] text-[11px] font-semibold cursor-pointer"
                >
                  H: Mode ({isItemInvoice ? 'Item Invoice' : 'Double Entry'})
                </button>
              )}
            </div>

            <div className="text-right leading-tight">
              <div className="flex items-center justify-end gap-2">
                <span className="font-bold text-xs text-black">{dateStr}</span>
                <input
                  type="date"
                  value={date}
                  onChange={(e) => onChangeDate(e.target.value)}
                  className="text-[10px] border border-[#CBD5E1] px-1 py-0.5 text-black bg-[#F8FAFC]"
                />
              </div>
              <div className="text-[11px] text-[#334155] font-medium">{dayStr}</div>
            </div>
          </div>

          {activeLedgers.length === 0 && (
            <div className="mx-3 mt-2 px-3 py-2 bg-[#FFF3C4] border border-[#E2B93B] text-[11px] text-black flex items-center justify-between gap-2">
              <span>
                <b>Note:</b> No Active Ledgers found yet (1,105 Master Accounts are in Profiling Mode pending Mobile No.). Select a ledger below or open <b>Chart of Accounts</b> to add its Mobile No. and activate!
              </span>
              {allLedgers[0] && (
                <button
                  type="button"
                  onClick={() => onActivateLedgerInline(allLedgers[0])}
                  className="px-2.5 py-1 bg-[#1E5AA8] text-white font-bold text-[11px] shrink-0 cursor-pointer"
                >
                  Activate First Ledger
                </button>
              )}
            </div>
          )}

          {/* MODE A: Classic Double-Entry Grid matching exact TallyPrime screenshot */}
          {!isItemInvoice ? (
            <div>
              <div className="grid grid-cols-12 border-b border-[#BFBFBF] px-3 py-1 text-xs font-semibold text-[#334155] bg-[#FAFAFA]">
                <div className="col-span-8">Particulars</div>
                <div className="col-span-2 text-right pr-2">Debit</div>
                <div className="col-span-2 text-right pr-1">Credit</div>
              </div>

              <div className="divide-y divide-[#EFEFEF]">
                {lines.map((ln, idx) => {
                  const chosen = allLedgers.find((l) => l._id === ln.ledgerId);
                  const isActiveRow = activeRowIdx === idx;
                  const amtNum = Number(ln.amount) || 0;
                  const bal = chosen?.currentBalance || 0;

                  return (
                    <div
                      key={idx}
                      onClick={() => setActiveRowIdx(idx)}
                      className={`grid grid-cols-12 items-start px-3 py-1.5 text-xs transition-colors ${
                        isActiveRow ? 'bg-[#FFF3C4]' : 'bg-white hover:bg-[#F8FBFF]'
                      }`}
                    >
                      <div className="col-span-8 space-y-0.5 pr-3">
                        <div className="flex items-center gap-2">
                          <select
                            value={ln.drCr}
                            onFocus={() => {
                              setActiveRowIdx(idx);
                              setFocusedField('drcr');
                            }}
                            onChange={(e) => {
                              const nextVal = e.target.value as 'Dr' | 'Cr';
                              setLines((prev) => prev.map((r, i) => (i === idx ? { ...r, drCr: nextVal } : r)));
                            }}
                            className={`w-12 px-1 py-0.5 text-xs font-semibold bg-transparent outline-none ${
                              isActiveRow && focusedField === 'drcr'
                                ? 'bg-[#FFE699] border border-[#3B7DD8]'
                                : 'border border-transparent'
                            }`}
                          >
                            <option value="Dr">Dr</option>
                            <option value="Cr">Cr</option>
                          </select>

                          <select
                            value={ln.ledgerId}
                            onFocus={() => {
                              setActiveRowIdx(idx);
                              setFocusedField('ledger');
                            }}
                            onChange={(e) => {
                              const nextId = e.target.value;
                              const picked = allLedgers.find((x) => x._id === nextId);
                              if (picked && (!picked.mobileNo || picked.activationStatus === 'pending_mobile')) {
                                onActivateLedgerInline(picked);
                                return;
                              }
                              setLines((prev) =>
                                prev.map((r, i) => {
                                  if (i !== idx) return r;
                                  return { ...r, ledgerId: nextId };
                                })
                              );
                            }}
                            className={`flex-1 px-1.5 py-0.5 text-xs font-bold text-black outline-none ${
                              isActiveRow && focusedField === 'ledger'
                                ? 'bg-[#FFE699] border border-[#3B7DD8]'
                                : 'bg-transparent border border-transparent'
                            }`}
                          >
                            <option value="">-- Select Ledger (Active Mobile Required) --</option>
                            {activeLedgers.length > 0 && (
                              <optgroup label="✓ Active Ledgers (Ready for Voucher)">
                                {activeLedgers.map((l) => (
                                  <option key={l._id} value={l._id}>
                                    {l.ledgerName} ({l.primaryGroup || 'Ledger'}) — {l.mobileNo}
                                  </option>
                                ))}
                              </optgroup>
                            )}
                            <optgroup label="⏳ Pending Mobile (Click to Add Mobile & Activate)">
                              {allLedgers
                                .filter((l) => !l.mobileNo || l.activationStatus === 'pending_mobile')
                                .slice(0, 120)
                                .map((l) => (
                                  <option key={l._id} value={l._id}>
                                    [Pending Mobile] {l.ledgerName} ({l.groupName || l.primaryGroup})
                                  </option>
                                ))}
                            </optgroup>
                          </select>
                        </div>

                        {chosen && (
                          <div className="pl-14 text-[11px] italic text-[#475569]">
                            Cur Bal: <span className="font-semibold">{fmtCurBal(bal)}</span>
                          </div>
                        )}
                      </div>

                      {/* Debit Column */}
                      <div className="col-span-2 text-right pr-2">
                        {ln.drCr === 'Dr' ? (
                          <input
                            type="number"
                            step="0.01"
                            min="0"
                            value={ln.amount}
                            onFocus={() => {
                              setActiveRowIdx(idx);
                              setFocusedField('debit');
                            }}
                            onChange={(e) => {
                              const val = e.target.value;
                              setLines((prev) =>
                                prev.map((r, i) => {
                                  if (i === idx) return { ...r, amount: val };
                                  // Auto-balance 2nd row neatly when 2 lines exist and user hasn't manually diverged
                                  if (prev.length === 2 && i === 1 && idx === 0 && (!r.amount || Number(r.amount) === Number(prev[0].amount))) {
                                    return { ...r, amount: val };
                                  }
                                  return r;
                                })
                              );
                            }}
                            placeholder="0.00"
                            className={`w-full text-right px-1.5 py-0.5 text-xs font-bold text-black outline-none ${
                              isActiveRow && focusedField === 'debit'
                                ? 'bg-[#FFE699] border border-[#3B7DD8]'
                                : isActiveRow
                                ? 'bg-[#FFE699]/60 border border-[#CBD5E1]'
                                : 'bg-transparent border border-transparent'
                            }`}
                          />
                        ) : (
                          <span className="text-[#94A3B8]"></span>
                        )}
                      </div>

                      {/* Credit Column */}
                      <div className="col-span-2 text-right pr-1 flex items-center justify-end gap-1">
                        {ln.drCr === 'Cr' ? (
                          <input
                            type="number"
                            step="0.01"
                            min="0"
                            value={ln.amount}
                            onFocus={() => {
                              setActiveRowIdx(idx);
                              setFocusedField('credit');
                            }}
                            onChange={(e) => {
                              const val = e.target.value;
                              setLines((prev) =>
                                prev.map((r, i) => {
                                  if (i === idx) return { ...r, amount: val };
                                  if (prev.length === 2 && i === 1 && idx === 0 && (!r.amount || Number(r.amount) === Number(prev[0].amount))) {
                                    return { ...r, amount: val };
                                  }
                                  return r;
                                })
                              );
                            }}
                            placeholder="0.00"
                            className={`w-full text-right px-1.5 py-0.5 text-xs font-bold text-black outline-none ${
                              isActiveRow && focusedField === 'credit'
                                ? 'bg-[#FFE699] border border-[#3B7DD8]'
                                : isActiveRow
                                ? 'bg-[#FFE699]/60 border border-[#CBD5E1]'
                                : 'bg-transparent border border-transparent'
                            }`}
                          />
                        ) : (
                          <span className="text-[#94A3B8]"></span>
                        )}
                        {amtNum > 0 && idx > 1 && (
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              setLines((prev) => prev.filter((_, i) => i !== idx));
                            }}
                            className="text-rose-600 text-[10px] font-bold px-1"
                            title="Remove Line"
                          >
                            ×
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>

              <div className="px-3 py-2">
                <button
                  type="button"
                  onClick={() => {
                    const nextDrCr = totals.dr > totals.cr ? 'Cr' : 'Dr';
                    const diffVal = Math.abs(totals.diff) > 0 ? String(Math.abs(totals.diff)) : '';
                    setLines((prev) => [...prev, { drCr: nextDrCr, ledgerId: '', amount: diffVal }]);
                    setActiveRowIdx(lines.length);
                  }}
                  className="text-[11px] text-[#1E5AA8] hover:underline font-semibold cursor-pointer"
                >
                  + Add Voucher Line (Enter / Multi-Line)
                </button>
              </div>
            </div>
          ) : (
            /* MODE B: Authentic Tally Item Invoice with CBM / KG / CTN Radio Tick */
            <div className="p-3 space-y-2.5">
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs border-b border-[#D0D7DE] pb-2.5">
                <div>
                  <label className="text-[#4A5568] font-semibold block mb-0.5">
                    Party A/c name:
                  </label>
                  <select
                    value={partyLedgerId}
                    onChange={(e) => {
                      const picked = allLedgers.find((x) => x._id === e.target.value);
                      if (picked && (!picked.mobileNo || picked.activationStatus === 'pending_mobile')) {
                        onActivateLedgerInline(picked);
                        return;
                      }
                      setPartyLedgerId(e.target.value);
                    }}
                    className="w-full px-2 py-1 border border-[#3B7DD8] bg-[#FFE699] font-bold text-black outline-none"
                  >
                    <option value="">-- Select Active Party Ledger --</option>
                    {activeLedgers.map((l) => (
                      <option key={l._id} value={l._id}>
                        {l.ledgerName} — {l.mobileNo}
                      </option>
                    ))}
                    {allLedgers
                      .filter((l) => !l.mobileNo || l.activationStatus === 'pending_mobile')
                      .slice(0, 80)
                      .map((l) => (
                        <option key={l._id} value={l._id}>
                          [Pending Mobile] {l.ledgerName}
                        </option>
                      ))}
                  </select>
                  {(() => {
                    const p = allLedgers.find((l) => l._id === partyLedgerId);
                    return p ? (
                      <div className="text-[11px] italic text-[#475569] mt-0.5">
                        Current balance: <b>{fmtCurBal(p.currentBalance)}</b>
                      </div>
                    ) : null;
                  })()}
                </div>

                <div>
                  <label className="text-[#4A5568] font-semibold block mb-0.5">
                    {voucherType === 'SALE' ? 'Sales ledger:' : 'Purchase ledger:'}
                  </label>
                  <select
                    value={salesLedgerId}
                    onChange={(e) => setSalesLedgerId(e.target.value)}
                    className="w-full px-2 py-1 border border-[#CBD5E1] bg-white font-semibold text-black outline-none"
                  >
                    <option value="">-- Optional Sales / Purchase Account --</option>
                    {activeLedgers.map((l) => (
                      <option key={l._id} value={l._id}>
                        {l.ledgerName} ({l.primaryGroup})
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="overflow-x-auto border border-[#BFBFBF]">
                <table className="w-full text-left text-xs border-collapse">
                  <thead className="bg-[#EEF4FA] border-b border-[#BFBFBF] text-[#334155]">
                    <tr>
                      <th className="p-1.5 border-r border-[#D0D7DE]">Name of Item &amp; Marks</th>
                      <th className="p-1.5 border-r border-[#D0D7DE] text-center">CBM / KG / CTN Qty</th>
                      <th className="p-1.5 border-r border-[#D0D7DE] text-center">Tick Unit</th>
                      <th className="p-1.5 border-r border-[#D0D7DE] text-right">Rate</th>
                      <th className="p-1.5 border-r border-[#D0D7DE] text-center">per</th>
                      <th className="p-1.5 text-right">Amount</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#E2E8F0]">
                    {computedStock.map((row, idx) => (
                      <tr key={idx} className="hover:bg-[#FFFDF2]">
                        <td className="p-1.5 border-r border-[#E2E8F0] space-y-1 min-w-[200px]">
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
                            className="w-full px-1.5 py-0.5 border border-[#CBD5E1] bg-white text-black font-bold"
                          >
                            <option value="">-- Custom / Select Stock Item --</option>
                            {catalogItems.map((it) => (
                              <option key={it._id} value={it._id}>
                                {it.itemName} ({it.defaultUnit})
                              </option>
                            ))}
                          </select>
                          <div className="flex gap-1">
                            <input
                              type="text"
                              value={row.marksAndNos}
                              onChange={(e) =>
                                setStockRows((prev) =>
                                  prev.map((r, i) => (i === idx ? { ...r, marksAndNos: e.target.value } : r))
                                )
                              }
                              placeholder="Marks / Cont."
                              className="w-1/3 px-1.5 py-0.5 border border-[#CBD5E1] text-[11px]"
                            />
                            <input
                              type="text"
                              value={row.description}
                              onChange={(e) =>
                                setStockRows((prev) =>
                                  prev.map((r, i) => (i === idx ? { ...r, description: e.target.value } : r))
                                )
                              }
                              placeholder="Item Description"
                              className="w-2/3 px-1.5 py-0.5 border border-[#CBD5E1] text-[11px] font-semibold"
                            />
                          </div>
                        </td>

                        <td className="p-1.5 border-r border-[#E2E8F0]">
                          <div className="grid grid-cols-3 gap-1 w-40 mx-auto">
                            <input
                              type="number"
                              step="0.001"
                              value={row.cbm}
                              onChange={(e) =>
                                setStockRows((prev) => prev.map((r, i) => (i === idx ? { ...r, cbm: e.target.value } : r)))
                              }
                              title="CBM"
                              className="px-1 py-0.5 border border-[#CBD5E1] text-right font-semibold"
                            />
                            <input
                              type="number"
                              step="0.01"
                              value={row.weightKg}
                              onChange={(e) =>
                                setStockRows((prev) => prev.map((r, i) => (i === idx ? { ...r, weightKg: e.target.value } : r)))
                              }
                              title="KG"
                              className="px-1 py-0.5 border border-[#CBD5E1] text-right font-semibold"
                            />
                            <input
                              type="number"
                              step="1"
                              value={row.cartons}
                              onChange={(e) =>
                                setStockRows((prev) => prev.map((r, i) => (i === idx ? { ...r, cartons: e.target.value } : r)))
                              }
                              title="CTN"
                              className="px-1 py-0.5 border border-[#CBD5E1] text-right font-semibold"
                            />
                          </div>
                        </td>

                        <td className="p-1.5 border-r border-[#E2E8F0] text-center">
                          <div className="inline-flex gap-1">
                            {(['CBM', 'KG', 'CTN'] as const).map((u) => (
                              <label
                                key={u}
                                className={`px-1.5 py-0.5 border text-[10px] font-bold cursor-pointer ${
                                  row.unit === u ? 'bg-[#1E5AA8] text-white border-[#1E5AA8]' : 'bg-white text-black border-[#CBD5E1]'
                                }`}
                              >
                                <input
                                  type="radio"
                                  name={`tally-unit-${idx}`}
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

                        <td className="p-1.5 border-r border-[#E2E8F0] text-right">
                          <input
                            type="number"
                            step="0.01"
                            value={row.rate}
                            onChange={(e) =>
                              setStockRows((prev) => prev.map((r, i) => (i === idx ? { ...r, rate: e.target.value } : r)))
                            }
                            className="w-24 px-1.5 py-0.5 border border-[#3B7DD8] bg-[#FFE699] text-right font-bold"
                          />
                        </td>

                        <td className="p-1.5 border-r border-[#E2E8F0] text-center font-semibold text-[#334155]">
                          {row.unit}
                        </td>

                        <td className="p-1.5 text-right font-bold text-black whitespace-nowrap">
                          {formatTallyNumber(row.amount)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
                <button
                  type="button"
                  onClick={() =>
                    setStockRows((prev) => [
                      ...prev,
                      { stockItemId: '', marksAndNos: '', description: '', cbm: '1', weightKg: '100', cartons: '10', unit: 'CBM', rate: '0' },
                    ])
                  }
                  className="text-[#1E5AA8] font-bold hover:underline cursor-pointer"
                >
                  + Add Item Row
                </button>
                <div className="flex flex-wrap gap-2">
                  <input
                    type="text"
                    value={dispatchedThrough}
                    onChange={(e) => setDispatchedThrough(e.target.value)}
                    placeholder="Dispatch via (Sea/Air)"
                    className="px-2 py-0.5 border border-[#CBD5E1] text-[11px]"
                  />
                  <input
                    type="text"
                    value={destination}
                    onChange={(e) => setDestination(e.target.value)}
                    placeholder="Destination (Delhi)"
                    className="px-2 py-0.5 border border-[#CBD5E1] text-[11px]"
                  />
                  <input
                    type="text"
                    value={termsOfDelivery}
                    onChange={(e) => setTermsOfDelivery(e.target.value)}
                    placeholder="Terms"
                    className="px-2 py-0.5 border border-[#CBD5E1] text-[11px]"
                  />
                </div>
              </div>
            </div>
          )}
        </div>

        {/* Footer Narration & Bottom Dr/Cr Totals matching TallyPrime */}
        <div className="border-t border-[#CCCCCC] bg-white px-3 py-2 space-y-2 text-xs">
          <div className="grid grid-cols-12 items-end gap-2">
            <div className="col-span-8">
              <label className="text-[#4A5568] block text-[11px]">Narration:</label>
              <input
                type="text"
                value={narration}
                onFocus={() => setFocusedField('narration')}
                onChange={(e) => setNarration(e.target.value)}
                placeholder="Being transaction recorded..."
                className={`w-full px-2 py-1 border text-xs text-black outline-none ${
                  focusedField === 'narration' ? 'bg-[#FFE699] border-[#3B7DD8]' : 'bg-white border-[#CBD5E1]'
                }`}
              />
            </div>

            {!isItemInvoice ? (
              <div className="col-span-4 grid grid-cols-2 border-t border-b border-[#999999] py-1 font-bold text-right">
                <span className="pr-2">{formatTallyNumber(totals.dr)}</span>
                <span className="pr-1">{formatTallyNumber(totals.cr)}</span>
              </div>
            ) : (
              <div className="col-span-4 border-t border-b border-[#999999] py-1 font-bold text-right">
                Total: {formatTallyNumber(stockTotal)}
              </div>
            )}
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 pt-1 border-t border-[#EFEFEF]">
            <div className="flex items-center gap-3 text-[11px]">
              <label className="flex items-center gap-1.5 text-[#334155] cursor-pointer">
                <input
                  type="checkbox"
                  checked={sendWhatsapp}
                  onChange={(e) => setSendWhatsapp(e.target.checked)}
                />
                <span>WhatsApp Auto-Notify</span>
              </label>
              <span className="text-[#64748B]">Mode:</span>
              <select
                value={paymentMode}
                onChange={(e) => setPaymentMode(e.target.value)}
                className="px-1.5 py-0.5 border border-[#CBD5E1] text-[11px] bg-white"
              >
                <option value="BANK">Bank / NEFT</option>
                <option value="CASH">Cash</option>
                <option value="UPI">UPI</option>
                <option value="CHEQUE">Cheque</option>
                <option value="OTHER">Credit</option>
              </select>
            </div>

            <div className="flex items-center gap-2">
              {voucherType === 'SALE' && (
                <button
                  type="button"
                  onClick={() => handlePrintPdf()}
                  className="px-3 py-1 bg-[#EBF3FB] hover:bg-[#D5E6F7] border border-[#8FAFD1] text-[#1E5AA8] font-bold text-xs cursor-pointer"
                >
                  P: Print Sales Invoice PDF
                </button>
              )}
              <button
                type="button"
                onClick={onClose}
                className="px-3 py-1 bg-[#F1F5F9] hover:bg-[#E2E8F0] border border-[#CBD5E1] text-black font-semibold text-xs cursor-pointer"
              >
                Esc: Cancel
              </button>
              <button
                type="submit"
                disabled={saving}
                className="px-4 py-1 bg-[#1E5AA8] hover:bg-[#17488A] text-white font-bold text-xs shadow-sm cursor-pointer disabled:opacity-50"
              >
                {saving ? 'Saving...' : 'Accept (Ctrl+A / Ctrl+Enter)'}
              </button>
            </div>
          </div>
        </div>
      </form>
    </div>
  );
}
