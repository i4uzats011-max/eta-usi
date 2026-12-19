import { NextRequest, NextResponse } from 'next/server';
import mongoose from 'mongoose';
import { connectToDatabase } from '@/lib/mongodb';
import { isAccountantAuthenticated, getAuthenticatedUser } from '@/lib/auth';
import AccountingLedger from '@/models/AccountingLedger';
import AccountingVoucher, {
  AccountingPaymentMode,
  AccountingVoucherType,
} from '@/models/AccountingVoucher';
import {
  enqueueAccountingWhatsappNotification,
  formatINR,
  generateNextVoucherNo,
  getPartyConsolidatedSummary,
  recalculateLedgerBalance,
} from '@/lib/accountingService';

export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  if (!isAccountantAuthenticated(req)) {
    return NextResponse.json({ error: 'Unauthorized. Accounting Profile access required.' }, { status: 401 });
  }

  try {
    await connectToDatabase();
    const { searchParams } = new URL(req.url);
    const ledgerId = String(searchParams.get('ledgerId') || '').trim();
    const consolidatedSameMobile = searchParams.get('consolidated') === 'true';

    if (!ledgerId) {
      const recent = await AccountingVoucher.find({})
        .sort({ date: -1, createdAt: -1 })
        .limit(150)
        .lean();
      return NextResponse.json({ success: true, vouchers: recent });
    }

    if (!mongoose.Types.ObjectId.isValid(ledgerId)) {
      return NextResponse.json({ error: 'Invalid ledgerId' }, { status: 400 });
    }

    const ledger = await AccountingLedger.findById(ledgerId).lean();
    if (!ledger) {
      return NextResponse.json({ error: 'Ledger not found' }, { status: 404 });
    }

    const partySummary = await getPartyConsolidatedSummary(ledger.partyGroupKey);

    const voucherFilter = consolidatedSameMobile
      ? { partyGroupKey: ledger.partyGroupKey }
      : { ledgerId: new mongoose.Types.ObjectId(ledgerId) };

    const rawVouchers = await AccountingVoucher.find(voucherFilter)
      .sort({ date: 1, createdAt: 1 })
      .lean();

    let runningBalance = consolidatedSameMobile
      ? partySummary.combinedOpening
      : Number(ledger.openingBalance) || 0;

    const statementRows = (rawVouchers as any[]).map((v) => {
      runningBalance = Math.round((runningBalance + (Number(v.debit) || 0) - (Number(v.credit) || 0)) * 100) / 100;
      return {
        ...v,
        _id: String(v._id),
        ledgerId: String(v.ledgerId),
        runningBalance,
      };
    });

    return NextResponse.json({
      success: true,
      consolidatedSameMobile,
      ledger,
      samePartySummary: {
        ledgerCount: partySummary.ledgerCount,
        combinedOpening: partySummary.combinedOpening,
        combinedDebits: partySummary.combinedDebits,
        combinedCredits: partySummary.combinedCredits,
        combinedBalance: partySummary.combinedBalance,
        ledgers: (partySummary.ledgers as any[]).map((l) => ({
          _id: String(l._id),
          ledgerCode: l.ledgerCode,
          ledgerName: l.ledgerName,
          mobileNo: l.mobileNo,
          currentBalance: l.currentBalance,
        })),
      },
      vouchers: statementRows,
    });
  } catch (err: any) {
    console.error('[GET /api/accounting/vouchers] Error:', err);
    return NextResponse.json({ error: err?.message || 'Failed to load ledger statement' }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  if (!isAccountantAuthenticated(req)) {
    return NextResponse.json({ error: 'Unauthorized. Accounting Profile access required.' }, { status: 401 });
  }

  try {
    await connectToDatabase();
    const user = getAuthenticatedUser(req);
    const body = await req.json();

    const ledgerId = String(body.ledgerId || '').trim();
    if (!ledgerId || !mongoose.Types.ObjectId.isValid(ledgerId)) {
      return NextResponse.json({ error: 'Valid ledgerId is required.' }, { status: 400 });
    }

    const ledger = await AccountingLedger.findById(ledgerId);
    if (!ledger) {
      return NextResponse.json({ error: 'Ledger not found.' }, { status: 404 });
    }
    if (!ledger.mobileNo || ledger.activationStatus === 'pending_mobile' || !ledger.isActive) {
      return NextResponse.json(
        {
          error: `Ledger "${ledger.ledgerName}" is in Profiling Mode (Pending Mobile). Add its Primary Mobile No. in Account Master first to activate voucher posting.`,
          requiresMobileActivation: true,
        },
        { status: 400 }
      );
    }

    const VALID_TYPES: AccountingVoucherType[] = [
      'SALE',
      'PURCHASE',
      'RECEIPT',
      'PAYMENT',
      'CONTRA',
      'JOURNAL',
      'DEBIT_NOTE',
      'CREDIT_NOTE',
      'RECEIPT_BILL',
      'PAYMENT_RECEIVED',
      'PAYMENT_PAID',
      'JOURNAL_DEBIT',
      'JOURNAL_CREDIT',
    ];
    const entryType: AccountingVoucherType = VALID_TYPES.includes(body.entryType)
      ? body.entryType
      : 'PAYMENT_RECEIVED';

    const contraLedgerIdRaw = body.contraLedgerId ? String(body.contraLedgerId).trim() : '';
    let contraLedger: any = null;
    if (contraLedgerIdRaw) {
      if (!mongoose.Types.ObjectId.isValid(contraLedgerIdRaw)) {
        return NextResponse.json({ error: 'Invalid Contra Ledger ID.' }, { status: 400 });
      }
      contraLedger = await AccountingLedger.findById(contraLedgerIdRaw);
      if (!contraLedger) {
        return NextResponse.json({ error: 'Contra Ledger not found.' }, { status: 404 });
      }
      if (!contraLedger.mobileNo || contraLedger.activationStatus === 'pending_mobile' || !contraLedger.isActive) {
        return NextResponse.json(
          {
            error: `Contra Ledger "${contraLedger.ledgerName}" is pending activation. Add its Mobile No. first.`,
            requiresMobileActivation: true,
          },
          { status: 400 }
        );
      }
    }

    // Normalize Stock Items (CBM | KG | CTN single-unit tick billing)
    const normalizedStockItems = Array.isArray(body.stockItems)
      ? body.stockItems
          .filter((it: any) => it && (it.description || it.marksAndNos || Number(it.rate) > 0))
          .map((it: any) => {
            const unitRaw = String(it.unit || 'CBM').toUpperCase();
            const unit: 'CBM' | 'KG' | 'CTN' =
              unitRaw === 'KG' ? 'KG' : unitRaw === 'CTN' ? 'CTN' : 'CBM';
            const cbm = Number(it.cbm) || 0;
            const weightKg = Number(it.weightKg) || 0;
            const cartons = Number(it.cartons) || 0;
            const derivedQty = unit === 'KG' ? weightKg : unit === 'CTN' ? cartons : cbm;
            const selectedQty = Number(it.selectedQty) > 0 ? Number(it.selectedQty) : derivedQty;
            const rate = Number(it.rate) || 0;
            const computedAmount = Math.round(selectedQty * rate * 100) / 100;
            const amount = Number(it.amount) > 0 ? Math.round(Number(it.amount) * 100) / 100 : computedAmount;
            return {
              stockItemId: it.stockItemId ? String(it.stockItemId) : '',
              marksAndNos: String(it.marksAndNos || '').trim(),
              receiptNo: String(it.receiptNo || '').trim(),
              containerNo: String(it.containerNo || '').trim(),
              description: String(it.description || 'Cargo Freight').trim(),
              unit,
              cbm,
              weightKg,
              cartons,
              selectedQty,
              rate,
              amount,
            };
          })
      : [];

    const stockItemsTotal =
      Math.round(normalizedStockItems.reduce((sum: number, it: any) => sum + (Number(it.amount) || 0), 0) * 100) / 100;

    // Optional explicit multi-line Dr/Cr voucherLines
    const explicitLines = Array.isArray(body.voucherLines)
      ? body.voucherLines
          .filter((ln: any) => ln && ln.ledgerId && Number(ln.amount) > 0)
          .map((ln: any) => ({
            ledgerId: String(ln.ledgerId),
            ledgerCode: String(ln.ledgerCode || ''),
            ledgerName: String(ln.ledgerName || ''),
            drCr: (String(ln.drCr || 'Dr').toLowerCase() === 'cr' ? 'Cr' : 'Dr') as 'Dr' | 'Cr',
            amount: Math.round(Math.abs(Number(ln.amount)) * 100) / 100,
          }))
      : [];

    if (explicitLines.length > 0) {
      const drSum = explicitLines.filter((l: any) => l.drCr === 'Dr').reduce((s: number, l: any) => s + l.amount, 0);
      const crSum = explicitLines.filter((l: any) => l.drCr === 'Cr').reduce((s: number, l: any) => s + l.amount, 0);
      if (Math.abs(drSum - crSum) > 0.05) {
        return NextResponse.json(
          { error: `Double-entry mismatch: Total Dr (${drSum.toFixed(2)}) must equal Total Cr (${crSum.toFixed(2)}).` },
          { status: 400 }
        );
      }
    }

    const explicitTotal = explicitLines
      .filter((l: any) => l.drCr === 'Dr')
      .reduce((s: number, l: any) => s + l.amount, 0);

    const amount = Math.round(
      Math.abs(Number(body.amount) || stockItemsTotal || explicitTotal || 0) * 100
    ) / 100;
    if (amount <= 0) {
      return NextResponse.json({ error: 'Amount must be greater than 0.' }, { status: 400 });
    }

    // Tally Dr/Cr assignment for Primary Ledger
    const defaultPrimaryIsCredit =
      entryType === 'PAYMENT_RECEIVED' ||
      entryType === 'RECEIPT' ||
      entryType === 'PURCHASE' ||
      entryType === 'CREDIT_NOTE' ||
      entryType === 'JOURNAL_CREDIT';

    const requestedDrCr = String(body.primaryDrCr || '').toLowerCase();
    const isCredit =
      requestedDrCr === 'cr' ? true : requestedDrCr === 'dr' ? false : defaultPrimaryIsCredit;

    const debit = isCredit ? 0 : amount;
    const credit = isCredit ? amount : 0;

    let voucherLines = explicitLines;
    if (voucherLines.length === 0 && contraLedger) {
      voucherLines = [
        {
          ledgerId: String(ledger._id),
          ledgerCode: String(ledger.ledgerCode || ''),
          ledgerName: String(ledger.ledgerName || ''),
          drCr: isCredit ? 'Cr' : 'Dr',
          amount,
        },
        {
          ledgerId: String(contraLedger._id),
          ledgerCode: String(contraLedger.ledgerCode || ''),
          ledgerName: String(contraLedger.ledgerName || ''),
          drCr: isCredit ? 'Dr' : 'Cr',
          amount,
        },
      ];
    }

    const paymentMode: AccountingPaymentMode = ['CASH', 'UPI', 'BANK', 'NEFT_RTGS', 'CHEQUE', 'OTHER'].includes(
      String(body.paymentMode || '').toUpperCase()
    )
      ? (String(body.paymentMode).toUpperCase() as AccountingPaymentMode)
      : 'UPI';

    const date = String(body.date || new Date().toISOString().slice(0, 10)).slice(0, 10);
    const referenceNo = String(body.referenceNo || '').trim();
    const narration =
      String(body.narration || '').trim() ||
      (entryType === 'PAYMENT_RECEIVED' || entryType === 'RECEIPT'
        ? `Payment received via ${paymentMode}${referenceNo ? ` (Ref: ${referenceNo})` : ''}`
        : `${entryType.replace(/_/g, ' ')}${contraLedger ? ` with ${contraLedger.ledgerName}` : ''}${
            referenceNo ? ` (Ref: ${referenceNo})` : ''
          }`);

    const voucherNo = String(body.voucherNo || '').trim() || (await generateNextVoucherNo());
    const voucher = await AccountingVoucher.create({
      voucherNo,
      ledgerId: ledger._id,
      ledgerCode: ledger.ledgerCode,
      ledgerName: ledger.ledgerName,
      contraLedgerId: contraLedger?._id || null,
      contraLedgerName: contraLedger?.ledgerName || '',
      voucherLines,
      stockItems: normalizedStockItems,
      mobileNo: ledger.mobileNo,
      partyGroupKey: ledger.partyGroupKey,
      entryType,
      debit,
      credit,
      date,
      paymentMode,
      referenceNo,
      narration,
      consigneeName: String(body.consigneeName || ledger.ledgerName || '').trim(),
      buyerName: String(body.buyerName || ledger.ledgerName || '').trim(),
      deliveryNote: String(body.deliveryNote || '').trim(),
      buyerOrderNo: String(body.buyerOrderNo || '').trim(),
      dispatchDocNo: String(body.dispatchDocNo || '').trim(),
      dispatchedThrough: String(body.dispatchedThrough || '').trim(),
      destination: String(body.destination || '').trim(),
      termsOfDelivery: String(body.termsOfDelivery || '').trim(),
      createdBy: user.username,
    });

    // Recalculate balance across all ledgers touched by this voucher
    const touchedIds = new Set<string>([String(ledger._id)]);
    if (contraLedger?._id) touchedIds.add(String(contraLedger._id));
    for (const ln of voucherLines) {
      if (ln.ledgerId) touchedIds.add(String(ln.ledgerId));
    }

    let updatedLedger: any = null;
    for (const tid of touchedIds) {
      const recalc = await recalculateLedgerBalance(tid);
      if (tid === String(ledger._id)) updatedLedger = recalc;
    }
    const partySummary = ledger.partyGroupKey ? await getPartyConsolidatedSummary(ledger.partyGroupKey) : { ledgerCount: 1, combinedBalance: updatedLedger?.currentBalance || 0 };

    let whatsappResult = null;
    const sendWhatsapp =
      body.sendWhatsapp !== undefined ? Boolean(body.sendWhatsapp) : Boolean(ledger.whatsappAutoNotify);

    if (sendWhatsapp && updatedLedger && updatedLedger.mobileNo) {
      const actionLine =
        entryType === 'PAYMENT_RECEIVED' || entryType === 'RECEIPT'
          ? `Payment Received: *${formatINR(amount)}* (${paymentMode}${referenceNo ? ` · Ref: ${referenceNo}` : ''})`
          : `${entryType === 'SALE' ? 'Sales Invoice' : isCredit ? 'Credit Entry' : 'Debit Entry'} (${voucherNo}): *${formatINR(amount)}*`;

      const multiLedgerLine =
        partySummary.ledgerCount > 1
          ? `\nCombined Balance across all ${partySummary.ledgerCount} linked ledgers (${updatedLedger.mobileNo}): *${formatINR(
              partySummary.combinedBalance
            )}* (${partySummary.combinedBalance >= 0 ? 'Dr' : 'Cr'})`
          : '';

      const msg = [
        `Namaste *${updatedLedger.ledgerName}* (${updatedLedger.ledgerCode}),`,
        `${actionLine} on ${date}.`,
        `Note: ${narration}`,
        `Updated Ledger Balance: *${formatINR(updatedLedger.currentBalance)}* (${
          updatedLedger.currentBalance >= 0 ? 'Receivable / Dr' : 'Advance / Cr'
        })${multiLedgerLine}`,
        `— US International Accounting`,
      ].join('\n');

      whatsappResult = await enqueueAccountingWhatsappNotification({
        ledgerId: String(updatedLedger._id),
        mobileNo: updatedLedger.mobileNo,
        preferredWhatsappChatKey: updatedLedger.preferredWhatsappChatKey,
        kind: 'PAYMENT_CONFIRMATION',
        messageText: msg,
        queuedBy: user.username,
      });

      voucher.whatsappSent = true;
      voucher.whatsappSentAt = new Date();
      await voucher.save();
    }

    return NextResponse.json(
      {
        success: true,
        voucher,
        ledger: updatedLedger,
        whatsapp: whatsappResult,
      },
      { status: 201 }
    );
  } catch (err: any) {
    console.error('[POST /api/accounting/vouchers] Error:', err);
    return NextResponse.json({ error: err?.message || 'Failed to create voucher' }, { status: 500 });
  }
}

export async function DELETE(req: NextRequest) {
  if (!isAccountantAuthenticated(req)) {
    return NextResponse.json({ error: 'Unauthorized. Accounting Profile access required.' }, { status: 401 });
  }

  try {
    await connectToDatabase();
    const { searchParams } = new URL(req.url);
    const voucherId = String(searchParams.get('voucherId') || '').trim();
    if (!voucherId || !mongoose.Types.ObjectId.isValid(voucherId)) {
      return NextResponse.json({ error: 'Valid voucherId is required.' }, { status: 400 });
    }

    const voucher = await AccountingVoucher.findById(voucherId);
    if (!voucher) {
      return NextResponse.json({ error: 'Voucher not found.' }, { status: 404 });
    }
    if (voucher.mappingId) {
      return NextResponse.json(
        { error: 'This voucher is linked to a mapped receipt. Unmap or edit the receipt charge from Receipt Mapping.' },
        { status: 400 }
      );
    }

    const affectedIds = new Set<string>();
    if (voucher.ledgerId) affectedIds.add(String(voucher.ledgerId));
    if (voucher.contraLedgerId) affectedIds.add(String(voucher.contraLedgerId));
    if (Array.isArray(voucher.voucherLines)) {
      for (const ln of voucher.voucherLines) {
        if (ln?.ledgerId) affectedIds.add(String(ln.ledgerId));
      }
    }

    const ledgerId = voucher.ledgerId;
    await AccountingVoucher.findByIdAndDelete(voucher._id);
    let updatedLedger: any = null;
    for (const tid of affectedIds) {
      const recalc = await recalculateLedgerBalance(tid);
      if (tid === String(ledgerId)) updatedLedger = recalc;
    }
    return NextResponse.json({ success: true, ledger: updatedLedger });
  } catch (err: any) {
    return NextResponse.json({ error: err?.message || 'Failed to delete voucher' }, { status: 500 });
  }
}
