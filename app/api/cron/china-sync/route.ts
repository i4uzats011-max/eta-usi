import { NextRequest, NextResponse } from 'next/server';
import { CONFIG } from '@/lib/config';
import { connectToDatabase } from '@/lib/mongodb';
import { isAdminAuthenticated } from '@/lib/auth';
import { runChinaWarehouseSync } from '@/lib/chinaSyncEngine';
import { checkChinaSyncSchedule } from '@/lib/schedulePolicy';
import { buildChinaVsDbExceptions, generateLiveContainerLoadingPlan } from '@/lib/loadingOptimizer';
import DraftLoadingPlan from '@/models/DraftLoadingPlan';
import ApiUsageLog from '@/models/ApiUsageLog';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

export async function GET(req: NextRequest) {
  return handleChinaSync(req);
}

export async function POST(req: NextRequest) {
  return handleChinaSync(req);
}

async function handleChinaSync(req: NextRequest) {
  const authHeader = req.headers.get('authorization');
  const cronSecret = CONFIG.CRON_SECRET;
  const querySecret = req.nextUrl?.searchParams?.get('secret');
  const isVercelCron = req.headers.get('x-vercel-cron') === '1';
  const isAdmin = isAdminAuthenticated(req);

  const isAuthorized =
    isVercelCron ||
    authHeader === `Bearer ${cronSecret}` ||
    querySecret === cronSecret ||
    isAdmin;

  if (!isAuthorized) {
    return NextResponse.json({ error: 'Unauthorized cron execution' }, { status: 401 });
  }

  const startedAt = Date.now();
  try {
    await connectToDatabase();
    const forceParam = req.nextUrl?.searchParams?.get('force') === '1';
    const schedule = await checkChinaSyncSchedule({ bypass: isAdmin && forceParam });
    if (!schedule.allowed) {
      return NextResponse.json({
        success: true,
        skipped: true,
        reason: schedule.reason,
        istTime: schedule.clock.istHHMM,
        operatingWindow: `${schedule.windowInfo.startLabel} – ${schedule.windowInfo.stopLabel}`,
        interval: 'Once every 1 hour',
        durationMs: Date.now() - startedAt,
      });
    }

    const daysBackParam = req.nextUrl?.searchParams?.get('days');
    const daysBack = daysBackParam ? parseInt(daysBackParam, 10) : 21;

    const result = await runChinaWarehouseSync({
      mode: 'sync',
      warehouse: 'ALL',
      daysBack,
    });

    // Always pre-compute fresh Loading Plan + China-vs-DB Exception Report in background so UI opens 100% ready!
    let precomputedAudit: any = null;
    try {
      const existing: any = await DraftLoadingPlan.findOne({ plan_key: 'draft_loading_plan' }).lean().catch(() => null);
      await generateLiveContainerLoadingPlan({
        include_receipts: Array.isArray(existing?.include_receipts) ? existing.include_receipts : [],
        exclude_receipts: Array.isArray(existing?.exclude_receipts) ? existing.exclude_receipts : [],
        include_markas: Array.isArray(existing?.include_markas) ? existing.include_markas : [],
        exclude_markas: Array.isArray(existing?.exclude_markas) ? existing.exclude_markas : [],
        warehouse_filter: Array.isArray(existing?.warehouse_filter) ? existing.warehouse_filter : [],
        mix_warehouses: Boolean(existing?.mix_warehouses),
        split_mode: existing?.split_mode || 'EXCEPTION_ONLY',
        target_cbm: Number(existing?.target_cbm) > 0 ? Number(existing.target_cbm) : undefined,
        max_weight_kg: Number(existing?.max_weight_kg) > 0 ? Number(existing.max_weight_kg) : undefined,
        strict_target_cbm: existing?.strict_target_cbm !== false,
        goods_order_mode: existing?.goods_order_mode || 'LIFO_RECENT',
        recent_days_only: Number(existing?.recent_days_only || 0),
        china_synced_only: existing?.china_synced_only !== false,
        include_rnf_receipts: Boolean(existing?.include_rnf_receipts),
        trigger_source: 'cron_china_sync_auto_audit',
        persist_draft: true,
      });
      precomputedAudit = await buildChinaVsDbExceptions().catch(() => null);
      if (precomputedAudit) {
        await DraftLoadingPlan.updateOne(
          { plan_key: 'draft_loading_plan' },
          { $set: { china_sync_audit: precomputedAudit, last_background_audit_at: new Date() } }
        ).catch(() => null);
      }
    } catch {
      // non-fatal
    }

    // Lightweight customer query auto-reply pass (ML auto-tune stays strictly in 10 PM – 8 AM IST window)
    try {
      const { processPendingCustomerQueriesIfDue } = await import('@/lib/queryAutoResponder');
      await Promise.race([
        processPendingCustomerQueriesIfDue({ minIntervalMs: 60_000 }).catch(() => null),
        new Promise<null>((resolve) => setTimeout(() => resolve(null), 6000)),
      ]);
    } catch {
      // non-fatal
    }

    await ApiUsageLog.create({
      apiName: 'china_cron_1h',
      action: forceParam ? 'china_sync_forced' : 'china_hourly_sync',
      endpoint: '/api/cron/china-sync',
      status: 'success',
      itemCount: Number((result as any)?.totalChecked || 0),
      latencyMs: Date.now() - startedAt,
      metadata: {
        operatingWindow: `${schedule.windowInfo.startLabel} – ${schedule.windowInfo.stopLabel}`,
        istTime: schedule.clock.istHHMM,
      },
    }).catch(() => {});

    return NextResponse.json({
      success: true,
      message: 'China Warehouse Hourly Auto-Sync Completed',
      operatingWindow: `${schedule.windowInfo.startLabel} – ${schedule.windowInfo.stopLabel}`,
      data: result,
    });
  } catch (err: any) {
    console.error('[Cron China Sync] Error:', err);
    return NextResponse.json(
      {
        success: false,
        error: err.message || 'China Warehouse sync failed',
      },
      { status: 500 }
    );
  }
}
