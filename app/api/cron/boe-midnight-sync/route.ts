import { NextRequest, NextResponse } from 'next/server';
import { CONFIG } from '@/lib/config';
import { connectToDatabase } from '@/lib/mongodb';
import { isAdminAuthenticated } from '@/lib/auth';
import { runContainerTrackingAgent } from '@/lib/containerTrackingAgent';
import { runBoeClearanceTrackingAgent } from '@/lib/boeClearanceAgent';
import { runNightlyCustomsMlTaggingAgent } from '@/lib/salesClearanceRemarkEngine';
import ApiUsageLog from '@/models/ApiUsageLog';

export const dynamic = 'force-dynamic';
export const maxDuration = 180;

export async function GET(req: NextRequest) {
  return handleMidnightSync(req);
}

export async function POST(req: NextRequest) {
  return handleMidnightSync(req);
}

async function handleMidnightSync(req: NextRequest) {
  const authHeader = req.headers.get('authorization');
  const cronSecret = CONFIG.CRON_SECRET;
  const querySecret = req.nextUrl?.searchParams?.get('secret');
  const isVercelCron = req.headers.get('x-vercel-cron') === '1';
  const isAdmin = isAdminAuthenticated(req);

  if (!isVercelCron && authHeader !== `Bearer ${cronSecret}` && querySecret !== cronSecret && !isAdmin) {
    return NextResponse.json({ error: 'Unauthorized midnight cron execution' }, { status: 401 });
  }

  const startedAt = Date.now();
  try {
    await connectToDatabase();
    // Run carrier/ML tracking sequentially before BOE clearance so BOE never races or overwrites fresh ETA updates
    const carrierSummary = await runContainerTrackingAgent({ forceRun: true, source: 'midnight_12am_ist_cron' });
    const [boeSummary, mlTagSummary] = await Promise.all([
      runBoeClearanceTrackingAgent({ updatedBy: 'Midnight-12AM-Agent' }),
      runNightlyCustomsMlTaggingAgent(),
    ]);

    await ApiUsageLog.create({
      apiName: 'boe_midnight_cron',
      action: 'nightly_12am_container_boe_and_customs_ml_tagging_sync',
      endpoint: '/api/cron/boe-midnight-sync',
      status: 'success',
      itemCount: boeSummary.trackedCount + (mlTagSummary.tagging?.totalProcessed || 0),
      latencyMs: Date.now() - startedAt,
      metadata: {
        carrierTracked: carrierSummary.totalTracked,
        boeTracked: boeSummary.trackedCount,
        boeUpdated: boeSummary.updatedCount,
        ulipConfigured: boeSummary.ulipConfigured,
        warehouseTaggedTodayRules: mlTagSummary.tagging?.warehouseUpdated || 0,
        shipmentsTaggedLoadingDate: mlTagSummary.tagging?.shipmentUpdated || 0,
        mlIterations: mlTagSummary.mlTune?.iterationsCompleted || 0,
      },
    }).catch(() => {});

    return NextResponse.json({
      success: true,
      schedule: 'Every night at 12:00 AM IST (18:30 UTC)',
      carrierTracked: carrierSummary.totalTracked,
      boeTracked: boeSummary.trackedCount,
      boeUpdated: boeSummary.updatedCount,
      ulipConfigured: boeSummary.ulipConfigured,
      customsMlTagging: mlTagSummary,
      durationMs: Date.now() - startedAt,
    });
  } catch (err: any) {
    console.error('[BOE Midnight Cron] Error:', err);
    return NextResponse.json({ success: false, error: err?.message || 'Midnight sync failed' }, { status: 500 });
  }
}
