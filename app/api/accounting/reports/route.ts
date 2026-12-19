import { NextRequest, NextResponse } from 'next/server';
import { connectToDatabase } from '@/lib/mongodb';
import { isAccountantAuthenticated } from '@/lib/auth';
import AccountingGroup from '@/models/AccountingGroup';
import AccountingLedger from '@/models/AccountingLedger';
import AccountingVoucher from '@/models/AccountingVoucher';
import { inferPrimaryGroupNature } from '@/lib/accountingService';

export const dynamic = 'force-dynamic';

function round2(n: number): number {
  return Math.round((Number(n) || 0) * 100) / 100;
}

function inDateRange(d: unknown, from: Date | null, to: Date | null): boolean {
  if (!from && !to) return true;
  if (!d) return false;
  const dt = new Date(d as string | number | Date);
  if (Number.isNaN(dt.getTime())) return false;
  if (from && dt < from) return false;
  if (to && dt > to) return false;
  return true;
}

/**
 * GET /api/accounting/reports — Generates Tally Gateway Reports:
 * Day Book, Trial Balance, Profit & Loss A/c, Balance Sheet, Cash & Bank Summary.
 */
export async function GET(req: NextRequest) {
  try {
    if (!isAccountantAuthenticated(req)) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }
    await connectToDatabase();

    const { searchParams } = new URL(req.url);
    const fromRaw = String(searchParams.get('from') || '').trim();
    const toRaw = String(searchParams.get('to') || '').trim();
    const groupFilter = String(searchParams.get('groupId') || '').trim();

    const fromDate = fromRaw ? new Date(`${fromRaw}T00:00:00.000Z`) : null;
    const toDate = toRaw ? new Date(`${toRaw}T23:59:59.999Z`) : null;

    const [groups, ledgers, allVouchers] = await Promise.all([
      AccountingGroup.find({}).sort({ level: 1, groupName: 1 }).lean(),
      AccountingLedger.find({}).sort({ ledgerName: 1 }).lean(),
      AccountingVoucher.find({}).sort({ date: -1, createdAt: -1 }).lean(),
    ]);

    const dayBookVouchers = (allVouchers as any[]).filter((v) =>
      inDateRange(v.date || v.createdAt, fromDate, toDate)
    );

    const groupById = new Map<string, any>();
    for (const g of groups as any[]) {
      groupById.set(String(g._id), g);
    }

    // Trial Balance (Tally convention: +balance = Debit, -balance = Credit)
    const trialBalanceRows: Array<{
      ledgerId: string;
      ledgerName: string;
      mobileNo: string;
      activationStatus: string;
      groupId: string;
      groupName: string;
      primaryGroup: string;
      nature: string;
      openingBalance: number;
      debitTotal: number;
      creditTotal: number;
      closingDebit: number;
      closingCredit: number;
    }> = [];

    const primaryTotalsMap = new Map<
      string,
      {
        primaryGroup: string;
        nature: string;
        ledgerCount: number;
        activeCount: number;
        closingDebit: number;
        closingCredit: number;
        netBalance: number;
      }
    >();

    let tbTotalDebit = 0;
    let tbTotalCredit = 0;

    for (const l of ledgers as any[]) {
      if (groupFilter && String(l.groupId || '') !== groupFilter) continue;

      const primaryGroup =
        String(l.primaryGroup || '').trim() ||
        (l.groupId && groupById.get(String(l.groupId))?.primaryGroupName) ||
        'Sundry Debtors';
      const groupName = String(l.groupName || primaryGroup).trim();
      const nature = inferPrimaryGroupNature(primaryGroup);

      const bal = round2(Number(l.currentBalance) || 0);
      const closingDebit = bal > 0 ? bal : 0;
      const closingCredit = bal < 0 ? Math.abs(bal) : 0;

      if (bal !== 0 || (Number(l.totalDebits) || 0) > 0 || (Number(l.totalCredits) || 0) > 0 || l.isActive) {
        trialBalanceRows.push({
          ledgerId: String(l._id),
          ledgerName: String(l.ledgerName || ''),
          mobileNo: String(l.mobileNo || ''),
          activationStatus: String(l.activationStatus || (l.mobileNo ? 'active' : 'pending_mobile')),
          groupId: String(l.groupId || ''),
          groupName,
          primaryGroup,
          nature,
          openingBalance: round2(Number(l.openingBalance) || 0),
          debitTotal: round2(Number(l.totalDebits) || 0),
          creditTotal: round2(Number(l.totalCredits) || 0),
          closingDebit,
          closingCredit,
        });
      }

      tbTotalDebit = round2(tbTotalDebit + closingDebit);
      tbTotalCredit = round2(tbTotalCredit + closingCredit);

      if (!primaryTotalsMap.has(primaryGroup)) {
        primaryTotalsMap.set(primaryGroup, {
          primaryGroup,
          nature,
          ledgerCount: 0,
          activeCount: 0,
          closingDebit: 0,
          closingCredit: 0,
          netBalance: 0,
        });
      }
      const pEntry = primaryTotalsMap.get(primaryGroup)!;
      pEntry.ledgerCount += 1;
      if (l.isActive && l.mobileNo) pEntry.activeCount += 1;
      pEntry.closingDebit = round2(pEntry.closingDebit + closingDebit);
      pEntry.closingCredit = round2(pEntry.closingCredit + closingCredit);
      pEntry.netBalance = round2(pEntry.netBalance + bal);
    }

    // Profit & Loss A/c (Direct/Trading vs Indirect)
    const pSummary = Array.from(primaryTotalsMap.values());
    const sumHeadAmount = (headLower: string, side: 'EXPENSE' | 'INCOME'): number => {
      const match = pSummary.find((p) => p.primaryGroup.toLowerCase() === headLower);
      if (!match) return 0;
      // In signed Dr-Cr notation: Expenses are +Dr, Income is -Cr
      return side === 'EXPENSE' ? round2(match.netBalance) : round2(-match.netBalance);
    };

    const purchaseTotal = sumHeadAmount('purchase accounts', 'EXPENSE');
    const directExpTotal = sumHeadAmount('direct expenses', 'EXPENSE');
    const salesTotal = sumHeadAmount('sales accounts', 'INCOME');
    const directIncomeTotal = sumHeadAmount('direct incomes', 'INCOME');
    const indirectExpTotal = sumHeadAmount('indirect expenses', 'EXPENSE');
    const indirectIncomeTotal = sumHeadAmount('indirect incomes', 'INCOME');

    const grossProfit = round2(salesTotal + directIncomeTotal - (purchaseTotal + directExpTotal));
    const netProfit = round2(grossProfit + indirectIncomeTotal - indirectExpTotal);

    // Balance Sheet
    const bsHead = (heads: string[], side: 'ASSET' | 'LIABILITY') =>
      heads.map((h) => {
        const match = pSummary.find((p) => p.primaryGroup.toLowerCase() === h.toLowerCase());
        const rawNet = match ? match.netBalance : 0;
        const amount = side === 'ASSET' ? round2(rawNet) : round2(-rawNet);
        return { head: h, amount, ledgerCount: match?.ledgerCount ?? 0 };
      });

    const assetHeads = bsHead(
      [
        'Fixed Assets',
        'Investments',
        'Deposits (Asset)',
        'Loans & Advances (Asset)',
        'Current Assets',
        'Sundry Debtors',
        'Bank Accounts',
        'Cash-in-Hand',
      ],
      'ASSET'
    );
    const liabilityHeads = bsHead(
      [
        'Capital Account',
        'Reserves & Surplus',
        'Loans (Liability)',
        'Bank OD A/c',
        'Current Liabilities',
        'Sundry Creditors',
        'Duties & Taxes',
        'Provisions',
        'Suspense A/c',
      ],
      'LIABILITY'
    );

    const assetsTotal = round2(assetHeads.reduce((s, r) => s + r.amount, 0));
    const liabilitiesTotal = round2(liabilityHeads.reduce((s, r) => s + r.amount, 0) + netProfit);

    // Cash & Bank Summary
    const cashAndBankLedgers = trialBalanceRows.filter((r) => {
      const pg = r.primaryGroup.toLowerCase();
      return pg === 'cash-in-hand' || pg === 'bank accounts' || pg === 'bank od a/c';
    });
    const cashTotal = round2(
      cashAndBankLedgers
        .filter((r) => r.primaryGroup.toLowerCase() === 'cash-in-hand')
        .reduce((s, r) => s + r.closingDebit - r.closingCredit, 0)
    );
    const bankTotal = round2(
      cashAndBankLedgers
        .filter((r) => r.primaryGroup.toLowerCase() !== 'cash-in-hand')
        .reduce((s, r) => s + r.closingDebit - r.closingCredit, 0)
    );

    return NextResponse.json({
      dayBook: {
        vouchers: dayBookVouchers,
        count: dayBookVouchers.length,
        totalVolume: round2(
          dayBookVouchers.reduce(
            (s, v) => s + Math.max(Number(v.debit) || 0, Number(v.credit) || 0, 0),
            0
          )
        ),
      },
      trialBalance: {
        rows: trialBalanceRows,
        primarySummary: pSummary,
        totalDebit: tbTotalDebit,
        totalCredit: tbTotalCredit,
        difference: round2(tbTotalDebit - tbTotalCredit),
      },
      profitAndLoss: {
        trading: {
          purchaseAccounts: purchaseTotal,
          directExpenses: directExpTotal,
          salesAccounts: salesTotal,
          directIncomes: directIncomeTotal,
          grossProfit,
        },
        indirect: {
          indirectExpenses: indirectExpTotal,
          indirectIncomes: indirectIncomeTotal,
          netProfit,
        },
      },
      balanceSheet: {
        assets: assetHeads,
        liabilities: liabilityHeads,
        netProfitTransferred: netProfit,
        assetsTotal,
        liabilitiesTotal,
        difference: round2(liabilitiesTotal - assetsTotal),
      },
      cashBankSummary: {
        accounts: cashAndBankLedgers,
        cashTotal,
        bankTotal,
        combinedLiquid: round2(cashTotal + bankTotal),
      },
    });
  } catch (err: any) {
    console.error('GET /api/accounting/reports error:', err);
    return NextResponse.json({ error: err.message || 'Failed to generate accounting reports' }, { status: 500 });
  }
}
