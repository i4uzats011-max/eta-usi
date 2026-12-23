import { NextRequest, NextResponse } from 'next/server';
import { execFile } from 'child_process';
import { promisify } from 'util';
import path from 'path';
import { connectToDatabase } from '@/lib/mongodb';
import { isAdminAuthenticated } from '@/lib/auth';
import { detectFeatureDriftAndAutoRetrain, getOrInitModelState, runNightlyFullWarehouseOptimization } from '@/lib/loadingPlanMlEngine';
import { fetchAndStoreTradeNews } from '@/lib/tradeNewsService';
import { checkMlAutoTuneSchedule } from '@/lib/schedulePolicy';
import { evaluateCentralTrainingMonitor, runNightlyInterModelSynchronization } from '@/lib/mlMetaOrchestrator';
import LoadingPlanModelState from '@/models/LoadingPlanModelState';
import ApiUsageLog from '@/models/ApiUsageLog';
import EditLog from '@/models/EditLog';
import { processPendingCustomerQueriesIfDue } from '@/lib/queryAutoResponder';
import { executeNightlyMLAudit } from '@/lib/exceptionReportMl';

const execFileAsync = promisify(execFile);

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

export async function GET(req: NextRequest) {
  return handleMlDriftAndRetrain(req);
}

export async function POST(req: NextRequest) {
  return handleMlDriftAndRetrain(req);
}

async function handleMlDriftAndRetrain(req: NextRequest) {
  const authHeader = req.headers.get('authorization');
  const cronSecret = process.env.CRON_SECRET || 'cron_secret_bearer_token_998877';
  const querySecret = req.nextUrl?.searchParams?.get('secret');
  const isVercelCron = req.headers.get('x-vercel-cron') === '1';

  const isCronAuthorized =
    isVercelCron ||
    authHeader === `Bearer ${cronSecret}` ||
    querySecret === cronSecret;
  const isAdmin = isAdminAuthenticated(req);

  if (!isCronAuthorized && !isAdmin) {
    return NextResponse.json({ error: 'Unauthorized cron execution' }, { status: 401 });
  }

  const startedAt = Date.now();
  try {
    await connectToDatabase();
    const forceParam = req.nextUrl?.searchParams?.get('force') === '1';
    const isVercelEnv = process.env.VERCEL === '1';
    // Strict safety rule: 24/7 forced tuning runs ONLY on local 24x7 worker or explicit Admin click — NEVER runs unscheduled 24/7 on Vercel
    const allowBypass = (isAdmin && forceParam) || (!isVercelEnv && isCronAuthorized && forceParam);
    const schedule = await checkMlAutoTuneSchedule({ bypass: allowBypass });
    if (!schedule.allowed) {
      return NextResponse.json({
        success: true,
        skipped: true,
        reason: schedule.reason,
        istTime: schedule.clock.istHHMM,
        window: '12:00 AM – 08:00 AM IST (4x nightly inter-model sync)',
        durationMs: Date.now() - startedAt,
      });
    }

    const centralPolicy = await evaluateCentralTrainingMonitor().catch(() => null);
    if (centralPolicy?.globalTrainingPaused) {
      const queryAutoReplyRes = await Promise.race([
        processPendingCustomerQueriesIfDue({ minIntervalMs: 30_000 }).catch(() => null),
        new Promise<null>((resolve) => setTimeout(() => resolve(null), 6000)),
      ]);
      return NextResponse.json({
        success: true,
        pausedByDeveloperControl: true,
        reason: 'ML Training paused via Developer Control — skipped ML retraining while WhatsApp & Live Hosting stay active.',
        centralPolicy,
        queryAutoReplyRes,
        durationMs: Date.now() - startedAt,
      });
    }

    const exceptionReportAudit = await executeNightlyMLAudit(undefined, 20);

    const newsRes = await Promise.race([
      fetchAndStoreTradeNews().catch(() => null),
      new Promise<null>((resolve) => setTimeout(() => resolve(null), 4000)),
    ]);
    if (newsRes?.liveRegulationSummary && Object.keys(newsRes.liveRegulationSummary).length > 0) {
      await LoadingPlanModelState.updateOne(
        { modelKey: 'primary_loading_plan_model' },
        { $set: { liveRegulationSignals: newsRes.liveRegulationSummary } }
      ).catch(() => null);
    }
    const lpCanTrain = centralPolicy?.modelStates?.loading_plan_optimizer?.status !== 'AUTO_STOPPED_OVERFIT';
    const driftStatus: any = !lpCanTrain
      ? { skipped: true, status: 'AUTO_STOPPED_OVERFIT', reason: centralPolicy?.modelStates?.loading_plan_optimizer?.reason }
      : !isVercelEnv
      ? await detectFeatureDriftAndAutoRetrain({
          autoRetrainIfNeeded: true,
          forceRetrain: forceParam,
          triggerSource: forceParam ? 'local_24x7_all_models' : 'scheduled_cron',
        })
      : await Promise.race([
          detectFeatureDriftAndAutoRetrain({
            autoRetrainIfNeeded: true,
            forceRetrain: forceParam,
            triggerSource: forceParam ? 'scheduled_30m_night_cron' : 'scheduled_cron',
          }),
          new Promise((_, reject) =>
            setTimeout(() => reject(new Error('ML 30m night retrain exceeded 42s serverless time budget')), 42000)
          ),
        ]);

    let pythonTrained = false;
    let pythonTrainError = '';
    if (driftStatus.autoRetrainTriggered && process.env.VERCEL !== '1') {
      const scriptPath = path.join(process.cwd(), 'ml', 'train_loading_plan_model.py');
      const pyBins = ['/opt/wa-venv/bin/python', 'python3', 'python', 'py'];
      for (const pyBin of pyBins) {
        try {
          await execFileAsync(pyBin, [scriptPath], { timeout: 25000 });
          pythonTrained = true;
          pythonTrainError = '';
          break;
        } catch (pyErr: any) {
          pythonTrainError = String(pyErr?.message || 'Python trainer skipped/unavailable');
        }
      }
    }

    const state = await getOrInitModelState();
    const metaSyncRes = !isVercelEnv
      ? await runNightlyInterModelSynchronization('local_24x7_all_models').catch(() => null)
      : await Promise.race([
          runNightlyInterModelSynchronization('nightly_4x_inter_model_cron').catch(() => null),
          new Promise<null>((resolve) => setTimeout(() => resolve(null), 10000)),
        ]);
    const queryAutoReplyRes = await Promise.race([
      processPendingCustomerQueriesIfDue({ minIntervalMs: 30_000 }).catch(() => null),
      new Promise<null>((resolve) => setTimeout(() => resolve(null), 6000)),
    ]);
    const nightlyWarehousePlanRes = await Promise.race([
      runNightlyFullWarehouseOptimization({ force: false }).catch(() => null),
      new Promise<null>((resolve) => setTimeout(() => resolve(null), 8000)),
    ]);
    const durationMs = Date.now() - startedAt;
    const memoryMb = Number((process.memoryUsage().rss / (1024 * 1024)).toFixed(1));
    await Promise.all([
      ApiUsageLog.create({
        apiName: 'ml_cron_15m',
        action: forceParam ? 'ml_15m_forced_retrain' : 'ml_15m_drift_check',
        endpoint: '/api/cron/ml-retrain',
        model: String(state?.modelVersion || 'loading_plan_v1'),
        status: 'success',
        itemCount: Number(state?.historicalContainersAnalyzed || 0),
        latencyMs: durationMs,
        errorMessage: pythonTrainError ? `TS retrained OK; Python note: ${pythonTrainError.slice(0, 180)}` : '',
        metadata: {
          runtimeEnv: isVercelEnv ? 'vercel_serverless' : 'local_24x7_server',
          autoRetrainTriggered: Boolean(driftStatus?.autoRetrainTriggered),
          driftScore: Number((driftStatus as any)?.driftScore || 0),
          pythonTrained,
          memoryMb,
          selectionAccuracyPct: Math.round(Number(state?.metrics?.selectionAccuracy || 0) * 1000) / 10,
          selectionRocAucPct: Math.round(Number(state?.metrics?.selectionRocAuc || 0) * 1000) / 10,
          silhouettePct: Math.round(Number(state?.metrics?.clusteringSilhouette || 0) * 1000) / 10,
          exceptionAuditStatus: exceptionReportAudit.status,
          exceptionAuditPassesVerified: exceptionReportAudit.passesVerified,
          exceptionAuditRecords: exceptionReportAudit.recordsAudited,
          exceptionAuditExpectedCbm: exceptionReportAudit.expectedCbm,
          exceptionAuditActualCbm: exceptionReportAudit.actualCbm,
          exceptionAuditExpectedWeight: exceptionReportAudit.expectedWeight,
          exceptionAuditActualWeight: exceptionReportAudit.actualWeight,
        },
      }).catch(() => {}),
      EditLog.create({
        username: 'ML Master Hub Cron',
        role: 'ml_model',
        action: 'UPDATE',
        entityType: 'ML_Model',
        entityId: 'master_ml_orchestrator_v1',
        description: `Nightly ML Retrain & Inter-Model Hub Sync completed in ${durationMs}ms (${memoryMb}MB RAM, driftTriggered=${Boolean(driftStatus?.autoRetrainTriggered)})`,
        details: {
          durationMs,
          memoryMb,
          autoRetrainTriggered: Boolean(driftStatus?.autoRetrainTriggered),
          modelVersion: state?.modelVersion,
          modelsCoordinated: (metaSyncRes as any)?.metaRes?.modelsCoordinated || 0,
          exceptionReportAudit,
        },
        timestamp: new Date(),
      }).catch(() => {}),
    ]);

    return NextResponse.json({
      success: true,
      driftStatus,
      metaSyncRes,
      nightlyWarehousePlanRes,
      exceptionReportAudit,
      pythonTrained,
      modelVersion: state?.modelVersion,
      silhouette: state?.metrics?.clusteringSilhouette,
      durationMs,
      timestamp: new Date().toISOString(),
    });
  } catch (err: any) {
    console.error('[Cron ML Retrain Error]:', err);
    await ApiUsageLog.create({
      apiName: 'ml_cron_15m',
      action: 'ml_15m_retrain_failed',
      endpoint: '/api/cron/ml-retrain',
      status: 'error',
      itemCount: 0,
      latencyMs: Date.now() - startedAt,
      errorMessage: String(err?.message || '15-min ML cron drift/retrain failed').slice(0, 300),
    }).catch(() => {});
    return NextResponse.json({ error: err?.message || 'Cron drift check failed' }, { status: 500 });
  }
}
