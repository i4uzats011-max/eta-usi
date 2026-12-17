import { NextRequest, NextResponse } from 'next/server';
import mongoose from 'mongoose';
import fs from 'fs';
import path from 'path';
import { connectToDatabase } from '@/lib/mongodb';
import { isAccountantAuthenticated, getAuthenticatedUser } from '@/lib/auth';
import AccountingLedger from '@/models/AccountingLedger';
import AccountingReceiptMapping from '@/models/AccountingReceiptMapping';
import AccountingVoucher from '@/models/AccountingVoucher';
import {
  buildWaMeLink,
  enqueueAccountingWhatsappNotification,
  formatINR,
  getPartyConsolidatedSummary,
} from '@/lib/accountingService';
import { normalizePartyMobile } from '@/lib/receiptUniqueKey';

export const dynamic = 'force-dynamic';

const DATA_DIR = path.join(process.cwd(), 'ml_customs', 'data');
const QR_STATUS_PATH = path.join(DATA_DIR, 'whatsapp_qr_status.json');
const BOT_PID_PATH = path.join(DATA_DIR, 'whatsapp_bot.pid');
const NOTIFICATION_QUEUE_PATH = path.join(DATA_DIR, 'whatsapp_notification_queue.json');

function readJsonSafe<T>(filePath: string, fallback: T): T {
  try {
    if (fs.existsSync(filePath)) {
      return JSON.parse(fs.readFileSync(filePath, 'utf-8')) as T;
    }
  } catch {
    // ignore transient file lock
  }
  return fallback;
}

function isPidRunning(pid: number): boolean {
  if (!pid || !Number.isFinite(pid)) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

export async function GET(req: NextRequest) {
  if (!isAccountantAuthenticated(req)) {
    return NextResponse.json({ error: 'Unauthorized. Accounting Profile access required.' }, { status: 401 });
  }

  const isVercel = process.env.VERCEL === '1';
  if (isVercel) {
    return NextResponse.json({
      success: true,
      isVercel: true,
      botRunning: false,
      botStatus: 'cloud_wa_me_mode',
      pendingAccountingQueue: [],
      recentAccountingEvents: [],
    });
  }

  const qrStatus = readJsonSafe<any>(QR_STATUS_PATH, { status: 'stopped', events: [], pid: 0 });
  let pid = Number(qrStatus.pid || 0);
  if (!pid && fs.existsSync(BOT_PID_PATH)) {
    pid = Number(fs.readFileSync(BOT_PID_PATH, 'utf-8').trim()) || 0;
  }
  const botRunning = isPidRunning(pid);
  const queue = readJsonSafe<any[]>(NOTIFICATION_QUEUE_PATH, []);
  const pendingAccountingQueue = Array.isArray(queue)
    ? queue.filter((j) => j?.source === 'ACCOUNTING_AUTOMATION')
    : [];
  const recentAccountingEvents = Array.isArray(qrStatus.events)
    ? qrStatus.events.filter((ev: any) => String(ev?.kind || '').includes('ACCOUNTING')).slice(-25).reverse()
    : [];

  return NextResponse.json({
    success: true,
    isVercel: false,
    botRunning,
    botStatus: botRunning ? qrStatus.status || 'connected' : 'stopped',
    pendingAccountingQueue,
    recentAccountingEvents,
  });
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

    const ledger = await AccountingLedger.findById(ledgerId).lean();
    if (!ledger) {
      return NextResponse.json({ error: 'Ledger not found.' }, { status: 404 });
    }

    const mode: 'SINGLE_LEDGER' | 'CONSOLIDATED_PARTY' | 'CUSTOM' =
      body.mode === 'CONSOLIDATED_PARTY'
        ? 'CONSOLIDATED_PARTY'
        : body.mode === 'CUSTOM'
        ? 'CUSTOM'
        : 'SINGLE_LEDGER';

    let messageText = String(body.customMessage || '').trim();

    if (mode === 'SINGLE_LEDGER' && !messageText) {
      const [mappings, recentVouchers, partySummary] = await Promise.all([
        AccountingReceiptMapping.find({ ledgerId: ledger._id }).sort({ receiptDate: -1 }).limit(8).lean(),
        AccountingVoucher.find({ ledgerId: ledger._id }).sort({ date: -1, createdAt: -1 }).limit(5).lean(),
        getPartyConsolidatedSummary(ledger.partyGroupKey),
      ]);

      const recLines = (mappings as any[]).map(
        (m) =>
          `  • ${m.warehouse} | #${m.receiptNo} | ${m.receiptDate} | ${m.marks || 'N/A'} (${m.quantity} CTN)${
            m.totalChargeAmount > 0 ? ` = ${formatINR(m.totalChargeAmount)}` : ''
          }`
      );
      const payLines = (recentVouchers as any[])
        .filter((v) => v.credit > 0)
        .slice(0, 3)
        .map((v) => `  • ${v.date}: Received ${formatINR(v.credit)} (${v.paymentMode})`);

      const secMobiles = Array.isArray((ledger as any).secondaryMobileNos)
        ? (ledger as any).secondaryMobileNos.filter(Boolean)
        : [];
      messageText = [
        `*US INTERNATIONAL — ACCOUNT STATEMENT*`,
        `Ledger: *${ledger.ledgerName}* (${ledger.ledgerCode})`,
        `Primary Mobile: +91-${ledger.mobileNo}${secMobiles.length > 0 ? ` | Secondary: ${secMobiles.map((m: string) => `+91-${m}`).join(', ')}` : ''}`,
        `────────────────────`,
        `Opening Balance: ${formatINR(ledger.openingBalance)} (${ledger.openingBalance >= 0 ? 'Dr' : 'Cr'})`,
        `Total Bill / Charges: ${formatINR(ledger.totalDebits)}`,
        `Total Received: ${formatINR(ledger.totalCredits)}`,
        `*Net Balance: ${formatINR(ledger.currentBalance)} (${
          ledger.currentBalance > 0 ? 'Receivable / Lena' : ledger.currentBalance < 0 ? 'Advance / Dena' : 'Settled'
        })*`,
        ...(recLines.length > 0 ? [`\n*Recent Mapped Receipts (${mappings.length}):*`, ...recLines] : []),
        ...(payLines.length > 0 ? [`\n*Recent Payments:*`, ...payLines] : []),
        ...(partySummary.ledgerCount > 1
          ? [
              `\n_Note: ${partySummary.ledgerCount} ledgers are linked to your Mobile No. Combined Party Balance: *${formatINR(
                partySummary.combinedBalance
              )}* (${partySummary.combinedBalance >= 0 ? 'Dr' : 'Cr'})_`,
            ]
          : []),
      ].join('\n');
    } else if (mode === 'CONSOLIDATED_PARTY' && !messageText) {
      const partySummary = await getPartyConsolidatedSummary(ledger.partyGroupKey);
      const ledgerBreakdown = (partySummary.ledgers as any[]).map(
        (l, idx) =>
          `${idx + 1}. *${l.ledgerName}* (${l.ledgerCode}): *${formatINR(l.currentBalance)}* (${
            l.currentBalance >= 0 ? 'Dr' : 'Cr'
          })`
      );

      messageText = [
        `*US INTERNATIONAL — CONSOLIDATED PARTY STATEMENT*`,
        `Party: *${ledger.partyName || ledger.ledgerName}*`,
        `Primary Mobile: +91-${ledger.mobileNo} (${partySummary.ledgerCount} Linked Ledgers)`,
        `────────────────────`,
        ...ledgerBreakdown,
        `────────────────────`,
        `Total Mapped Receipts: ${partySummary.mappingsCount}`,
        `Combined Charges (Dr): ${formatINR(partySummary.combinedDebits)}`,
        `Combined Received (Cr): ${formatINR(partySummary.combinedCredits)}`,
        `*Combined Net Balance: ${formatINR(partySummary.combinedBalance)} (${
          partySummary.combinedBalance > 0
            ? 'Receivable / Lena'
            : partySummary.combinedBalance < 0
            ? 'Advance / Dena'
            : 'Settled'
        })*`,
      ].join('\n');
    }

    if (!messageText) {
      return NextResponse.json({ error: 'Message text cannot be empty.' }, { status: 400 });
    }

    const cleanPrimary = normalizePartyMobile(ledger.mobileNo);
    const availableSecondaries: string[] = Array.from(
      new Set(
        (Array.isArray((ledger as any).secondaryMobileNos) ? (ledger as any).secondaryMobileNos : [])
          .map((m: string) => normalizePartyMobile(m))
          .filter((m: string) => Boolean(m) && m !== cleanPrimary)
      )
    );

    const requestedTargets: string[] = Array.isArray(body.targetMobiles) && body.targetMobiles.length > 0
      ? Array.from(new Set(body.targetMobiles.map((m: string) => normalizePartyMobile(m)).filter(Boolean)))
      : [cleanPrimary];

    const waMeLinks = [
      { mobile: cleanPrimary, label: `Primary (+91-${cleanPrimary})`, url: buildWaMeLink(cleanPrimary, messageText) },
      ...availableSecondaries.map((sm, ix) => ({
        mobile: sm,
        label: `Secondary #${ix + 1} (+91-${sm})`,
        url: buildWaMeLink(sm, messageText),
      })),
    ];

    if (body.previewOnly === true) {
      return NextResponse.json({
        success: true,
        messageText,
        waMeUrl: buildWaMeLink(requestedTargets[0] || cleanPrimary, messageText),
        waMeLinks,
      });
    }

    const results = [];
    for (const targetMob of requestedTargets) {
      const r = await enqueueAccountingWhatsappNotification({
        ledgerId: String(ledger._id),
        mobileNo: targetMob,
        preferredWhatsappChatKey: targetMob === cleanPrimary ? ledger.preferredWhatsappChatKey : '',
        kind: mode === 'CONSOLIDATED_PARTY' ? 'CONSOLIDATED_PARTY_STATEMENT' : 'LEDGER_STATEMENT',
        messageText,
        queuedBy: user.username,
      });
      results.push({ mobileNo: targetMob, ...r });
    }

    return NextResponse.json({
      success: true,
      messageText,
      queuedToLocalBot: results.some((r) => r.queuedToLocalBot),
      waMeUrl: results[0]?.waMeUrl || buildWaMeLink(cleanPrimary, messageText),
      waMeLinks,
      note: `Queued WhatsApp statement for ${results.length} mobile number(s): ${requestedTargets.join(', ')}.`,
      results,
    });
  } catch (err: any) {
    console.error('[POST /api/accounting/whatsapp] Error:', err);
    return NextResponse.json({ error: err?.message || 'Failed to send/queue WhatsApp statement' }, { status: 500 });
  }
}
