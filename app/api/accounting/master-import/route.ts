import { NextRequest, NextResponse } from 'next/server';
import { connectToDatabase } from '@/lib/mongodb';
import { isAccountantAuthenticated, getAuthenticatedUser } from '@/lib/auth';
import AccountingGroup from '@/models/AccountingGroup';
import AccountingLedger from '@/models/AccountingLedger';
import AccountingStockItem from '@/models/AccountingStockItem';
import { importTallyMasterToDatabase } from '@/lib/accountingMasterImporter';

export const dynamic = 'force-dynamic';

/**
 * GET /api/accounting/master-import — Inspect current Master Import & Profiling counts.
 */
export async function GET(req: NextRequest) {
  try {
    if (!isAccountantAuthenticated(req)) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }
    await connectToDatabase();

    const [totalGroups, primaryGroups, totalLedgers, activeLedgers, stockItemsCount] = await Promise.all([
      AccountingGroup.countDocuments({}),
      AccountingGroup.countDocuments({ isPrimary: true }),
      AccountingLedger.countDocuments({}),
      AccountingLedger.countDocuments({ isActive: true }),
      AccountingStockItem.countDocuments({}),
    ]);

    return NextResponse.json({
      totalGroups,
      primaryGroups,
      subGroups: Math.max(0, totalGroups - primaryGroups),
      totalLedgers,
      activeLedgers,
      pendingMobileLedgers: Math.max(0, totalLedgers - activeLedgers),
      stockItemsCount,
    });
  } catch (err: any) {
    console.error('GET /api/accounting/master-import error:', err);
    return NextResponse.json({ error: err.message || 'Failed to read master import stats' }, { status: 500 });
  }
}

/**
 * POST /api/accounting/master-import — Idempotently imports Tally master files into pending_mobile profiling mode.
 */
export async function POST(req: NextRequest) {
  try {
    if (!isAccountantAuthenticated(req)) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }
    const user = getAuthenticatedUser(req);
    await connectToDatabase();

    const result = await importTallyMasterToDatabase(user?.username || 'master_import');
    return NextResponse.json({
      ok: true,
      ...result,
    });
  } catch (err: any) {
    console.error('POST /api/accounting/master-import error:', err);
    return NextResponse.json({ error: err.message || 'Master import failed' }, { status: 500 });
  }
}
