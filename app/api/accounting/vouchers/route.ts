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

    const entryType: AccountingVoucherType = [
      'RECEIPT_BILL',
      'PAYMENT_RECEIVED',
      'PAYMENT_PAID',
      'JOURNAL_DEBIT',
      'JOURNAL_CREDIT',
    ].includes(body.entryType)
      ? body.entryType
      : 'PAYMENT_RECEIVED';

    const amount = Math.abs(Number(body.amount) || 0);
    if (amount <= 0) {
      return NextResponse.json({ error: 'Amount must be greater than 0.' }, { status: 400 });
    }

    const isCredit = entryType === 'PAYMENT_RECEIVED' || entryType === 'JOURNAL_CREDIT';
    const debit = isCredit ? 0 : amount;
    const credit = isCredit ? amount : 0;

    const paymentMode: AccountingPaymentMode = ['CASH', 'UPI', 'BANK', 'NEFT_RTGS', 'CHEQUE', 'OTHER'].includes(
      String(body.paymentMode || '').toUpperCase()
    )
      ? (String(body.paymentMode).toUpperCase() as AccountingPaymentMode)
      : 'UPI';

    const date = String(body.date || new Date().toISOString().slice(0, 10)).slice(0, 10);
    const referenceNo = String(body.referenceNo || '').trim();
    const narration =
      String(body.narration || '').trim() ||
      (entryType === 'PAYMENT_RECEIVED'
        ? `Payment received via ${paymentMode}${referenceNo ? ` (Ref: ${referenceNo})` : ''}`
        : `${entryType.replace('_', ' ')}${referenceNo ? ` (Ref: ${referenceNo})` : ''}`);

    const voucherNo = await generateNextVoucherNo();
    const voucher = await AccountingVoucher.create({
      voucherNo,
      ledgerId: ledger._id,
      ledgerCode: ledger.ledgerCode,
      ledgerName: ledger.ledgerName,
      mobileNo: ledger.mobileNo,
      partyGroupKey: ledger.partyGroupKey,
      entryType,
      debit,
      credit,
      date,
      paymentMode,
      referenceNo,
      narration,
      createdBy: user.username,
    });

    const updatedLedger = await recalculateLedgerBalance(ledger._id);
    const partySummary = await getPartyConsolidatedSummary(ledger.partyGroupKey);

    let whatsappResult = null;
    const sendWhatsapp =
      body.sendWhatsapp !== undefined ? Boolean(body.sendWhatsapp) : Boolean(ledger.whatsappAutoNotify);

    if (sendWhatsapp && updatedLedger) {
      const actionLine =
        entryType === 'PAYMENT_RECEIVED'
          ? `Payment Received: *${formatINR(amount)}* (${paymentMode}${referenceNo ? ` · Ref: ${referenceNo}` : ''})`
          : `${isCredit ? 'Credit' : 'Debit'} Entry (${voucherNo}): *${formatINR(amount)}*`;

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

    const ledgerId = voucher.ledgerId;
    await AccountingVoucher.findByIdAndDelete(voucher._id);
    const updatedLedger = await recalculateLedgerBalance(ledgerId);
    return NextResponse.json({ success: true, ledger: updatedLedger });
  } catch (err: any) {
    return NextResponse.json({ error: err?.message || 'Failed to delete voucher' }, { status: 500 });
  }
}
