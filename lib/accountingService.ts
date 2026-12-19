import mongoose from 'mongoose';
import AccountingLedger from '@/models/AccountingLedger';
import AccountingVoucher from '@/models/AccountingVoucher';
import AccountingReceiptMapping from '@/models/AccountingReceiptMapping';
import WhatsappQaVector from '@/models/WhatsappQaVector';
import {
  computePartyGroupKeyFromMobile,
  isValidPartyMobile,
  normalizePartyMobile,
} from '@/lib/receiptUniqueKey';

export function formatINR(amount: number): string {
  const num = Number(amount) || 0;
  const abs = Math.abs(num);
  return `₹${abs.toLocaleString('en-IN', { minimumFractionDigits: 0, maximumFractionDigits: 2 })}`;
}

export async function generateNextLedgerCode(): Promise<string> {
  const latest: any = await AccountingLedger.findOne({})
    .sort({ createdAt: -1 })
    .select('ledgerCode')
    .lean();
  if (latest?.ledgerCode) {
    const m = String(latest.ledgerCode).match(/(\d+)$/);
    if (m) {
      const nextNum = parseInt(m[1], 10) + 1;
      return `LDG-${String(nextNum).padStart(4, '0')}`;
    }
  }
  const total = await AccountingLedger.countDocuments({});
  return `LDG-${String(total + 1).padStart(4, '0')}`;
}

export async function generateNextVoucherNo(): Promise<string> {
  const ymd = new Date().toISOString().slice(0, 10).replace(/-/g, '');
  const prefix = `VCH-${ymd}-`;
  const countToday = await AccountingVoucher.countDocuments({
    voucherNo: new RegExp(`^${prefix}`),
  });
  return `${prefix}${String(countToday + 1).padStart(3, '0')}`;
}

export type AccountingGroupNatureResolved = 'ASSETS' | 'LIABILITIES' | 'INCOME' | 'EXPENSES';

export function inferPrimaryGroupNature(primaryGroupName: string): AccountingGroupNatureResolved {
  const low = String(primaryGroupName || '').trim().toLowerCase();
  if (/income|sales/.test(low)) return 'INCOME';
  if (/expense|purchase|salary|charges|commission|logistics/.test(low)) return 'EXPENSES';
  if (/creditor|liabilit|capital|loan\s*\(liabil|duties|provisions|suspense/.test(low)) return 'LIABILITIES';
  return 'ASSETS';
}

export async function recalculateLedgerBalance(ledgerId: string | mongoose.Types.ObjectId) {
  const oid = typeof ledgerId === 'string' ? new mongoose.Types.ObjectId(ledgerId) : ledgerId;
  const oidStr = String(oid);

  const relatedVouchers = await AccountingVoucher.find({
    $or: [{ ledgerId: oid }, { contraLedgerId: oid }],
  }).lean();

  let totalDebits = 0;
  let totalCredits = 0;
  for (const v of relatedVouchers as any[]) {
    const lines = Array.isArray(v.voucherLines) ? v.voucherLines : [];
    if (lines.length >= 2) {
      for (const ln of lines) {
        if (String(ln.ledgerId) === oidStr) {
          const amt = Math.max(0, Number(ln.amount) || 0);
          if (ln.drCr === 'Cr') totalCredits += amt;
          else totalDebits += amt;
        }
      }
    } else if (String(v.ledgerId) === oidStr) {
      totalDebits += Math.max(0, Number(v.debit) || 0);
      totalCredits += Math.max(0, Number(v.credit) || 0);
    } else if (String(v.contraLedgerId || '') === oidStr) {
      // Opposite side of legacy/2-leg voucher
      totalDebits += Math.max(0, Number(v.credit) || 0);
      totalCredits += Math.max(0, Number(v.debit) || 0);
    }
  }

  totalDebits = Math.round(totalDebits * 100) / 100;
  totalCredits = Math.round(totalCredits * 100) / 100;

  const ledger = await AccountingLedger.findById(oid);
  if (!ledger) return null;

  ledger.totalDebits = totalDebits;
  ledger.totalCredits = totalCredits;
  ledger.currentBalance =
    Math.round(((Number(ledger.openingBalance) || 0) + totalDebits - totalCredits) * 100) / 100;
  await ledger.save();
  return ledger;
}

export interface RelatedPartyLedgerSummary {
  _id: string;
  ledgerCode: string;
  ledgerName: string;
  partyName: string;
  mobileNo: string;
  secondaryMobileNos: string[];
  matchedMobiles: string[];
  defaultMarkas: string[];
  currentBalance: number;
}

export function parseAndValidateSecondaryMobiles(
  rawInput: unknown,
  cleanPrimaryMobile: string
): { valid: boolean; error?: string; cleanSecondaries: string[] } {
  let candidates: string[] = [];
  if (Array.isArray(rawInput)) {
    candidates = rawInput.flatMap((x) => String(x ?? '').split(/[,;\n]+/));
  } else if (typeof rawInput === 'string' && rawInput.trim()) {
    candidates = rawInput.split(/[,;\n]+/);
  }

  const seen = new Set<string>();
  const cleanSecondaries: string[] = [];

  for (const raw of candidates) {
    const trimmed = raw.trim();
    if (!trimmed) continue;
    const norm = normalizePartyMobile(trimmed);
    if (!norm || !isValidPartyMobile(norm)) {
      return {
        valid: false,
        error: `Invalid Secondary Mobile No. "${trimmed}". Every secondary mobile number must have 10–15 digits.`,
        cleanSecondaries: [],
      };
    }
    if (norm === cleanPrimaryMobile) {
      // Skip if identical to Primary Mobile No. on the same ledger
      continue;
    }
    if (!seen.has(norm)) {
      seen.add(norm);
      cleanSecondaries.push(norm);
    }
  }

  return { valid: true, cleanSecondaries };
}

export async function findSamePartyLedgersByMobile(
  rawPrimaryMobile: string,
  excludeLedgerId?: string | null,
  rawSecondaryMobiles?: unknown
): Promise<{
  cleanMobile: string;
  cleanSecondaries: string[];
  partyGroupKey: string;
  hasSameMobile: boolean;
  relatedLedgers: RelatedPartyLedgerSummary[];
  combinedBalance: number;
  warningMessage: string;
}> {
  const cleanMobile = normalizePartyMobile(rawPrimaryMobile);
  const partyGroupKey = computePartyGroupKeyFromMobile(cleanMobile);
  const parsedSec = parseAndValidateSecondaryMobiles(rawSecondaryMobiles, cleanMobile);
  const cleanSecondaries = parsedSec.cleanSecondaries;

  const allInputMobiles = Array.from(new Set([cleanMobile, ...cleanSecondaries].filter(Boolean)));
  const allInputKeys = allInputMobiles.map((m) => computePartyGroupKeyFromMobile(m)).filter(Boolean);

  if (allInputKeys.length === 0) {
    return {
      cleanMobile: '',
      cleanSecondaries: [],
      partyGroupKey: '',
      hasSameMobile: false,
      relatedLedgers: [],
      combinedBalance: 0,
      warningMessage: '',
    };
  }

  const filter: Record<string, any> = {
    isActive: true,
    $or: [
      { partyGroupKey: { $in: allInputKeys } },
      { allMobileGroupKeys: { $in: allInputKeys } },
    ],
  };
  if (excludeLedgerId && mongoose.Types.ObjectId.isValid(excludeLedgerId)) {
    filter._id = { $ne: new mongoose.Types.ObjectId(excludeLedgerId) };
  }

  const docs = await AccountingLedger.find(filter)
    .select('ledgerCode ledgerName partyName mobileNo secondaryMobileNos alternateMobileNo defaultMarkas currentBalance')
    .sort({ createdAt: 1 })
    .lean();

  const inputSet = new Set(allInputMobiles);

  const relatedLedgers: RelatedPartyLedgerSummary[] = (docs as any[]).map((d) => {
    const docPrimary = normalizePartyMobile(d.mobileNo);
    const docSec: string[] = Array.from(
      new Set(
        [
          ...(Array.isArray(d.secondaryMobileNos) ? d.secondaryMobileNos : []),
          ...(d.alternateMobileNo ? [d.alternateMobileNo] : []),
        ]
          .map((s) => normalizePartyMobile(s))
          .filter((s) => Boolean(s) && s !== docPrimary)
      )
    );
    const docAll = [docPrimary, ...docSec].filter(Boolean);
    const matchedMobiles = docAll.filter((m) => inputSet.has(m));

    return {
      _id: String(d._id),
      ledgerCode: String(d.ledgerCode || ''),
      ledgerName: String(d.ledgerName || ''),
      partyName: String(d.partyName || ''),
      mobileNo: docPrimary || String(d.mobileNo || ''),
      secondaryMobileNos: docSec,
      matchedMobiles: matchedMobiles.length > 0 ? matchedMobiles : [docPrimary],
      defaultMarkas: Array.isArray(d.defaultMarkas) ? d.defaultMarkas : [],
      currentBalance: Number(d.currentBalance) || 0,
    };
  });

  const combinedBalance =
    Math.round(relatedLedgers.reduce((sum, l) => sum + l.currentBalance, 0) * 100) / 100;

  const hasSameMobile = relatedLedgers.length > 0;
  const matchedNums = Array.from(new Set(relatedLedgers.flatMap((l) => l.matchedMobiles))).join(', ');
  const warningMessage = hasSameMobile
    ? `Warning: Mobile No. (${matchedNums || cleanMobile}) is already used in ${relatedLedgers.length} other ledger(s) [${relatedLedgers
        .map((l) => `${l.ledgerName} (${l.ledgerCode})`)
        .join(', ')}]. All ledgers sharing a mobile number are linked to the SAME PARTY.`
    : '';

  return {
    cleanMobile,
    cleanSecondaries,
    partyGroupKey,
    hasSameMobile,
    relatedLedgers,
    combinedBalance,
    warningMessage,
  };
}

export function buildWaMeLink(rawMobile: string, messageText: string): string {
  const clean = normalizePartyMobile(rawMobile);
  if (!clean) return '';
  const e164Digits = clean.length === 10 ? `91${clean}` : clean;
  return `https://wa.me/${e164Digits}?text=${encodeURIComponent(messageText)}`;
}

export async function enqueueAccountingWhatsappNotification(params: {
  ledgerId: string;
  mobileNo: string;
  preferredWhatsappChatKey?: string;
  kind: 'RECEIPT_MAPPED' | 'PAYMENT_CONFIRMATION' | 'LEDGER_STATEMENT' | 'CONSOLIDATED_PARTY_STATEMENT';
  receipt?: string;
  messageText: string;
  queuedBy: string;
}): Promise<{
  queuedToLocalBot: boolean;
  resolvedChatKey: string;
  waMeUrl: string;
  note: string;
}> {
  const cleanMobile = normalizePartyMobile(params.mobileNo);
  const waMeUrl = buildWaMeLink(cleanMobile, params.messageText);

  let resolvedChatKey = String(params.preferredWhatsappChatKey || '').trim();
  if (!resolvedChatKey && cleanMobile) {
    const vec: any = await WhatsappQaVector.findOne({
      $or: [{ phoneNumber: cleanMobile }, { chatKey: new RegExp(`${cleanMobile}$`) }],
    })
      .sort({ createdAt: -1 })
      .select('chatKey')
      .lean()
      .catch(() => null);
    if (vec?.chatKey) {
      resolvedChatKey = String(vec.chatKey).trim();
    }
  }
  // Fallback to mobile digits so WhatsApp Web search bar can locate by phone number directly!
  if (!resolvedChatKey) {
    resolvedChatKey = cleanMobile;
  }

  if (process.env.VERCEL === '1') {
    return {
      queuedToLocalBot: false,
      resolvedChatKey,
      waMeUrl,
      note: 'Running on cloud/Vercel: use instant 1-click WhatsApp link or run Local 24/7 Bot.',
    };
  }

  try {
    const fs = await import('fs');
    const path = await import('path');
    const queuePath = path.join(process.cwd(), 'ml_customs', 'data', 'whatsapp_notification_queue.json');
    fs.mkdirSync(path.dirname(queuePath), { recursive: true });

    let queue: any[] = [];
    if (fs.existsSync(queuePath)) {
      try {
        const parsed = JSON.parse(fs.readFileSync(queuePath, 'utf-8'));
        if (Array.isArray(parsed)) queue = parsed;
      } catch {
        queue = [];
      }
    }

    const jitterSec = 10 + Math.floor(Math.random() * 20);
    queue.push({
      id: `acc_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
      source: 'ACCOUNTING_AUTOMATION',
      kind: params.kind,
      ledgerId: params.ledgerId,
      receipt: params.receipt || '',
      phone: cleanMobile,
      chatKey: resolvedChatKey,
      messageText: params.messageText,
      partyVerified100Pct: true,
      queuedBy: params.queuedBy,
      queuedAt: new Date().toISOString(),
      notBeforeTs: Math.floor(Date.now() / 1000) + jitterSec,
    });

    fs.writeFileSync(queuePath, JSON.stringify(queue, null, 2), 'utf-8');
    return {
      queuedToLocalBot: true,
      resolvedChatKey,
      waMeUrl,
      note: `Queued for Local WhatsApp Bot delivery to ${resolvedChatKey} (${cleanMobile}).`,
    };
  } catch (err: any) {
    return {
      queuedToLocalBot: false,
      resolvedChatKey,
      waMeUrl,
      note: err?.message || 'Queue write skipped; use direct wa.me link.',
    };
  }
}

export async function getPartyConsolidatedSummary(partyGroupKey: string) {
  const ledgers = await AccountingLedger.find({ partyGroupKey, isActive: true })
    .sort({ createdAt: 1 })
    .lean();
  const mappingsCount = await AccountingReceiptMapping.countDocuments({ partyGroupKey });
  const combinedOpening = ledgers.reduce((s, l: any) => s + (Number(l.openingBalance) || 0), 0);
  const combinedDebits = ledgers.reduce((s, l: any) => s + (Number(l.totalDebits) || 0), 0);
  const combinedCredits = ledgers.reduce((s, l: any) => s + (Number(l.totalCredits) || 0), 0);
  const combinedBalance = ledgers.reduce((s, l: any) => s + (Number(l.currentBalance) || 0), 0);

  return {
    ledgerCount: ledgers.length,
    ledgers,
    mappingsCount,
    combinedOpening: Math.round(combinedOpening * 100) / 100,
    combinedDebits: Math.round(combinedDebits * 100) / 100,
    combinedCredits: Math.round(combinedCredits * 100) / 100,
    combinedBalance: Math.round(combinedBalance * 100) / 100,
  };
}
