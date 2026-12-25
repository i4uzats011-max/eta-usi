import { NextRequest, NextResponse } from 'next/server';
import { connectToDatabase } from '@/lib/mongodb';
import {
  isAdminAuthenticated,
  isSalesHeadAuthenticated,
  isStaffOrAdminAuthenticated,
  isOperationsHeadAuthenticated,
} from '@/lib/auth';
import WarehouseReceipt from '@/models/WarehouseReceipt';
import ChinaSyncMismatch from '@/models/ChinaSyncMismatch';
import { runChinaWarehouseSync, fetchSingleReceiptFromChina, SyncMode } from '@/lib/chinaSyncEngine';
import { bumpAppCacheVersion } from '@/lib/redis';

export const dynamic = 'force-dynamic';
export const maxDuration = 300;

export async function GET(req: NextRequest) {
  if (
    !isStaffOrAdminAuthenticated(req) &&
    !isAdminAuthenticated(req) &&
    !isSalesHeadAuthenticated(req) &&
    !isOperationsHeadAuthenticated(req)
  ) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  try {
    await connectToDatabase();

    const [
      gzTotal,
      ywTotal,
      yw55Total,
      ks29Total,
      gzVerified,
      ywVerified,
      yw55Verified,
      ks29Verified,
      pendingMismatchesCount,
      recentMismatches,
      lastSyncedReceipt,
    ] = await Promise.all([
      WarehouseReceipt.countDocuments({ warehouse: { $in: ['RS-21', 'GZ'] } }),
      WarehouseReceipt.countDocuments({ warehouse: { $in: ['AS-14', 'YW'] } }),
      WarehouseReceipt.countDocuments({ warehouse: { $in: ['YW-55', 'YW55'] } }),
      WarehouseReceipt.countDocuments({ warehouse: { $in: ['KS-29', 'KS29', 'GZ-SEA'] } }),
      WarehouseReceipt.countDocuments({ warehouse: { $in: ['RS-21', 'GZ'] }, isVerified: true }),
      WarehouseReceipt.countDocuments({ warehouse: { $in: ['AS-14', 'YW'] }, isVerified: true }),
      WarehouseReceipt.countDocuments({ warehouse: { $in: ['YW-55', 'YW55'] }, isVerified: true }),
      WarehouseReceipt.countDocuments({ warehouse: { $in: ['KS-29', 'KS29', 'GZ-SEA'] }, isVerified: true }),
      ChinaSyncMismatch.countDocuments({ status: 'PENDING' }),
      ChinaSyncMismatch.find({ status: 'PENDING' })
        .sort({ detectedAt: -1 })
        .limit(10)
        .lean(),
      WarehouseReceipt.findOne({ lastChinaSyncAt: { $ne: null } })
        .sort({ lastChinaSyncAt: -1 })
        .select('lastChinaSyncAt receipt warehouse')
        .lean(),
    ]);

    return NextResponse.json({
      success: true,
      stats: {
        gz: {
          total: gzTotal,
          verified: gzVerified,
          unverified: gzTotal - gzVerified,
        },
        yw: {
          total: ywTotal,
          verified: ywVerified,
          unverified: ywTotal - ywVerified,
        },
        yw55: {
          total: yw55Total,
          verified: yw55Verified,
          unverified: yw55Total - yw55Verified,
        },
        ks29: {
          total: ks29Total,
          verified: ks29Verified,
          unverified: ks29Total - ks29Verified,
        },
        pendingMismatchesCount,
        lastChinaSyncAt: (lastSyncedReceipt as any)?.lastChinaSyncAt || null,
      },
      recentMismatches,
    });
  } catch (err: any) {
    console.error('[API China Sync GET] Error:', err);
    return NextResponse.json({ error: err.message || 'Internal server error' }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  if (
    !isStaffOrAdminAuthenticated(req) &&
    !isAdminAuthenticated(req) &&
    !isSalesHeadAuthenticated(req) &&
    !isOperationsHeadAuthenticated(req)
  ) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  try {
    const body = await req.json().catch(() => ({}));

    // Batch Receipt Stock Refresh from China Portal -> DB (supports array of receipts from Employee View)
    if (body.action === 'fetch_receipts_batch' && Array.isArray(body.receipts)) {
      const codes = Array.from(
        new Set(
          body.receipts
            .map((r: any) => String(r || '').trim())
            .filter(Boolean)
        )
      ).slice(0, 25) as string[];
      if (codes.length === 0) {
        return NextResponse.json({ success: false, error: 'At least one receipt number is required.' }, { status: 400 });
      }
      const warehouse = (body.warehouse as 'GZ' | 'YW' | 'YW-55' | 'KS-29' | 'ALL' | string) || 'ALL';
      const synced: string[] = [];
      const notFound: string[] = [];
      for (const code of codes) {
        const res = await fetchSingleReceiptFromChina(code, warehouse);
        if (res.success) synced.push(res.message);
        else notFound.push(code);
      }
      return NextResponse.json({
        success: true,
        syncedCount: synced.length,
        notFoundCount: notFound.length,
        synced,
        notFound,
        message:
          synced.length > 0
            ? `Refreshed ${synced.length}/${codes.length} receipt(s) from China Portal ➔ DB.`
            : `Checked ${codes.length} receipt(s) on China Portal; local DB stock status verified.`,
      });
    }

    // 1-Click Single Receipt Fetch from China Portal -> DB
    if (body.action === 'fetch_receipt' || (body.receipt && !body.mode)) {
      const receiptCode = String(body.receipt || '').trim();
      const warehouse = (body.warehouse as 'GZ' | 'YW' | 'YW-55' | 'KS-29' | 'ALL' | string) || 'ALL';
      const singleRes = await fetchSingleReceiptFromChina(receiptCode, warehouse);
      if (!singleRes.success) {
        return NextResponse.json({ success: false, error: singleRes.message }, { status: 404 });
      }
      return NextResponse.json(singleRes);
    }

    // Backfill KS-29 Air workflow (DEC 26 01 / JAN 27 01 loading lists, <Dec1 Delivered, >=Dec1 Pending Biller Delivery)
    if (body.action === 'ks29_backfill') {
      const { backfillKs29AirWorkflowAndContainers } = await import('@/lib/ks29AirWorkflow');
      const bfRes = await backfillKs29AirWorkflowAndContainers({
        decCutoffYmd: body.decCutoffYmd ? String(body.decCutoffYmd).trim() : undefined,
        changedBy: 'Admin KS-29 Backfill',
      });
      await bumpAppCacheVersion('warehouse', 'sales', 'containers', 'loading_plan', 'graphql');
      return NextResponse.json({
        success: true,
        message: `KS-29 Air workflow backfill completed across ${bfRes.totalKs29Receipts} receipts (${bfRes.containersAffected} monthly Air containers).`,
        result: bfRes,
      });
    }

    const mode = (body.mode as SyncMode) || 'sync';
    const warehouse = (body.warehouse as 'GZ' | 'YW' | 'YW-55' | 'KS-29' | 'ALL' | string) || 'ALL';
    const daysBack = body.daysBack !== undefined ? parseInt(String(body.daysBack), 10) : undefined;
    const startDate = body.startDate ? String(body.startDate).trim() : undefined;
    const endDate = body.endDate ? String(body.endDate).trim() : undefined;

    const result = await runChinaWarehouseSync({
      mode,
      warehouse,
      daysBack,
      startDate,
      endDate,
    });
    await bumpAppCacheVersion('warehouse', 'sales', 'containers', 'loading_plan', 'graphql');

    return NextResponse.json({
      success: true,
      message: `Sync execution completed (${mode})`,
      result,
    });
  } catch (err: any) {
    console.error('[API China Sync POST] Error:', err);
    return NextResponse.json(
      { success: false, error: err.message || 'Sync execution failed' },
      { status: 500 }
    );
  }
}
