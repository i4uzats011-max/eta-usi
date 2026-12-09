import { NextRequest, NextResponse } from 'next/server';
import fs from 'fs';
import path from 'path';
import { connectToDatabase } from '@/lib/mongodb';
import { isDeveloperAuthenticated, isSuperAdminAuthenticated, getAuthenticatedUser } from '@/lib/auth';
import LoadingPlanModelState from '@/models/LoadingPlanModelState';
import TrackingAgentSnapshot from '@/models/TrackingAgentSnapshot';
import ApiUsageLog from '@/models/ApiUsageLog';
import EditLog from '@/models/EditLog';
import { getExceptionMlModelState, tuneExceptionReportMlModel } from '@/lib/exceptionReportMl';
import { getChinaSyncMlState, tuneChinaSyncProcessMlModel } from '@/lib/chinaSyncMlModel';
import { getMultiSiteEtaTrackingMlState, tuneMultiSiteEtaTrackingMlModel } from '@/lib/multiSiteEtaTrackingMl';
import {
  MlMetaOrchestratorState,
  tuneMasterMetaOrchestrator,
  runNightlyInterModelSynchronization,
  evaluateCentralTrainingMonitor,
} from '@/lib/mlMetaOrchestrator';
import { detectFeatureDriftAndAutoRetrain } from '@/lib/loadingPlanMlEngine';
import { tuneClearanceRiskMlModel } from '@/lib/salesClearanceRemarkEngine';
import { tuneSalesRateCostMlModel } from '@/lib/salesRateCostMlModel';
import { tuneMlAccessControlFirewall, registerDynamicAccessControlRule } from '@/lib/mlAccessControlFirewall';
import { tuneWarehouseEntryMlModel } from '@/lib/warehouseEntryMlModel';
import { tuneWhatsappVectorMlModel } from '@/lib/whatsappVectorMlModel';
import { tuneActualCostSheetMlModel } from '@/lib/actualCostSheetMlModel';
import { tuneBillingAutofillMlModel } from '@/lib/billingAutofillMlModel';
import { tuneAiGatewayBalancerModel } from '@/lib/aiGatewayBalancer';
import { tuneContainerStatusGuardModel } from '@/lib/containerStatusMlModel';
import { tunePublicReplyAccuracyModel, tuneAuditLogLearningModel } from '@/lib/auditLogLearningModel';
import { runContainerTrackingAgent } from '@/lib/containerTrackingAgent';
import { runChinaWarehouseSync } from '@/lib/chinaSyncEngine';
import { checkVercelFree40PctQuota, getIstClock } from '@/lib/schedulePolicy';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

export async function GET(req: NextRequest) {
  if (!isDeveloperAuthenticated(req) && !isSuperAdminAuthenticated(req)) {
    return NextResponse.json(
      { error: 'Forbidden: ML Model Performance & Re-Tuning requires Admin or Developer access.' },
      { status: 403 }
    );
  }

  try {
    await connectToDatabase();
    const clock = getIstClock();

    const [
      excState,
      chinaMlState,
      multiSiteEtaState,
      lpState,
      hubState,
      trackingSnap,
      recentMlLogs,
      recentAgentLogs,
      recentEditTraces,
      quota,
      daemonControlDoc,
      centralMonitor,
      waConfDoc,
    ] = await Promise.all([
      getExceptionMlModelState().catch(() => null),
      getChinaSyncMlState().catch(() => null),
      getMultiSiteEtaTrackingMlState().catch(() => null),
      LoadingPlanModelState.findOne({ modelKey: 'primary_loading_plan_model' }).lean().catch(() => null),
      MlMetaOrchestratorState.findOne({ hubKey: 'master_ml_orchestrator_v1' }).lean().catch(() => null),
      TrackingAgentSnapshot.findOne({ snapshotKey: 'latest_tracking_agent_snapshot' })
        .select('-results -failureList')
        .lean()
        .catch(() => null),
      ApiUsageLog.find({
        apiName: {
          $in: [
            'ml_cron_15m',
            'ml_exception_report',
            'ml_china_sync_process',
            'ml_multisite_eta_tracker',
            'cron_12am_routine',
            'ml_local_24x7_daemon',
            'ml_central_overfit_stop_log',
          ],
        },
      })
        .sort({ createdAt: -1 })
        .limit(50)
        .lean()
        .catch(() => []),
      ApiUsageLog.find({
        apiName: { $in: ['tracking_agent_cron', 'tracking_agent_run', 'china_warehouse', 'china_cron_1h'] },
      })
        .sort({ createdAt: -1 })
        .limit(40)
        .lean()
        .catch(() => []),
      EditLog.find({
        $or: [
          { role: { $in: ['ml_model', 'agent'] } },
          { entityType: { $in: ['ML_Model', 'Tracking_Agent', 'Warehouse_Sync_Agent'] } },
        ],
      })
        .sort({ timestamp: -1 })
        .limit(50)
        .lean()
        .catch(() => []),
      checkVercelFree40PctQuota(clock).catch(() => null),
      ApiUsageLog.findOne({ apiName: 'ml_local_24x7_daemon_control' }).sort({ createdAt: -1 }).lean().catch(() => null),
      evaluateCentralTrainingMonitor().catch(() => null),
      ApiUsageLog.findOne({ apiName: 'ml_whatsapp_confidence_config' }).sort({ createdAt: -1 }).lean().catch(() => null),
    ]);

    const localLogs = (recentMlLogs as any[]).filter(
      (l) => l.apiName === 'ml_local_24x7_daemon' || l?.metadata?.runtimeEnv === 'local_24x7_server'
    );
    const vercelLogs = (recentMlLogs as any[]).filter(
      (l) => l.apiName !== 'ml_local_24x7_daemon' && l?.metadata?.runtimeEnv !== 'local_24x7_server'
    );

    const stopFlagPath = path.join(process.cwd(), 'ml_customs', 'data', 'daemon_stop_requested.flag');
    const localStopFileExists = process.env.VERCEL !== '1' && fs.existsSync(stopFlagPath);
    const daemonStopRequested = Boolean((daemonControlDoc as any)?.metadata?.stopRequested) || localStopFileExists;

    const latestLocalMeta = localLogs[0]?.metadata || {};
    const hsnOverfitGap = Number(latestLocalMeta?.hsnOverfitGap ?? 0);
    const excGap = Number((excState as any)?.overfitGapPct ?? 0);
    const hubGap = Number((hubState as any)?.metaOverfitGapPct ?? 0);
    const overfitAlertTriggered =
      Boolean(latestLocalMeta?.overfitAlert) ||
      hsnOverfitGap >= 0.08 ||
      excGap >= 5 ||
      hubGap >= 5;

    const envTelemetry = {
      isRunningOnVercel: process.env.VERCEL === '1',
      vercelRunsCount: vercelLogs.length,
      local24x7RunsCount: localLogs.length,
      lastVercelRunAt: vercelLogs[0]?.createdAt || null,
      lastLocalRunAt: localLogs[0]?.createdAt || null,
      latestLocalMetrics: localLogs[0]?.metadata || null,
      daemonStopRequested,
      overfitAlertTriggered,
      recommendedStopMessage: overfitAlertTriggered
        ? 'अब मशीन लर्निंग रोक दो — इतनी लर्निंग पर्याप्त है (Overfitting Alert / Learning Sufficient)'
        : 'मॉडल अभी सुरक्षित सीमा में सीख रहा है; नया डेटा न होने पर अनावश्यक Retraining से बचें।',
      quotaProtectedOnVercel: true,
    };

    const whatsappThresholds = {
      autoBillConfidence: Number((waConfDoc as any)?.metadata?.autoBillConfidence ?? 0.90),
      etaQueryConfidence: Number((waConfDoc as any)?.metadata?.etaQueryConfidence ?? 0.70),
      generalInfoConfidence: Number((waConfDoc as any)?.metadata?.generalInfoConfidence ?? 0.80),
      backgroundTrainOnLowConfidence: (waConfDoc as any)?.metadata?.backgroundTrainOnLowConfidence !== false,
      updatedAt: (waConfDoc as any)?.createdAt || null,
    };

    return NextResponse.json({
      success: true,
      istClock: {
        istYmd: clock.istYmd,
        istHHMM: clock.istHHMM,
        inNightlyMlWindow: clock.istHour >= 0 && clock.istHour < 8,
        inChinaApiWindow: clock.istHour >= 10 || clock.istHour < 8,
      },
      schedules: {
        mlModels: '12:00 AM – 08:00 AM IST (All ML Models & Inter-Model Hub)',
        etaTrackingAgent: '12:00 AM – 08:00 AM IST (Permanent DB Snapshot + ETA Training)',
        chinaWarehouseApi: '10:00 AM – 08:00 AM IST (Hourly Sync + Fetch Process ML Verification)',
      },
      quota,
      envTelemetry,
      centralMonitor,
      whatsappThresholds,
      models: {
        exceptionReportMl: excState,
        chinaSyncMl: chinaMlState,
        multiSiteEtaMl: multiSiteEtaState,
        loadingPlanOptimizer: lpState,
        masterHub: hubState,
        trackingAgent: trackingSnap,
      },
      recentMlLogs,
      recentAgentLogs,
      recentEditTraces,
    });
  } catch (err: any) {
    console.error('[ML Models GET Error]:', err);
    return NextResponse.json({ error: err?.message || 'Failed to load ML model performance' }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  if (!isDeveloperAuthenticated(req) && !isSuperAdminAuthenticated(req)) {
    return NextResponse.json(
      { error: 'Forbidden: Only Admin or Developer accounts can manually re-tune ML models or agents.' },
      { status: 403 }
    );
  }

  const user = getAuthenticatedUser(req);
  const startedAt = Date.now();

  try {
    await connectToDatabase();
    const body = await req.json().catch(() => ({}));
    const target = String(body?.target || 'ALL');
    const customIters = body?.iterations ? Number(body.iterations) : undefined;
    const triggeredBy = `Developer (${user.username})`;

    let result: any = null;

    if (target === 'exception_report_ml') {
      const iters = Math.max(1, Math.min(200, customIters || 100));
      result = await tuneExceptionReportMlModel({
        iterations: iters,
        trainedSource: `developer_manual_${iters}x`,
        triggeredBy,
      });
    } else if (target === 'china_sync_process_ml') {
      const iters = Math.max(1, Math.min(150, customIters || 10));
      result = await tuneChinaSyncProcessMlModel({
        iterations: iters,
        trainedSource: `developer_manual_${iters}x`,
        triggeredBy,
      });
    } else if (target === 'multi_site_eta_tracking_ml') {
      const iters = Math.max(1, Math.min(100, customIters || 15));
      result = await tuneMultiSiteEtaTrackingMlModel({
        iterations: iters,
        trainedSource: `developer_manual_${iters}x`,
        triggeredBy,
      });
    } else if (target === 'loading_plan_optimizer') {
      result = await detectFeatureDriftAndAutoRetrain({
        autoRetrainIfNeeded: true,
        forceRetrain: true,
        triggerSource: 'developer_manual_retune',
      });
    } else if (target === 'clearance_hs_tax_model') {
      result = await tuneClearanceRiskMlModel({
        iterations: Math.max(1, Math.min(250, customIters || 150)),
        triggerSource: 'developer_manual_retune_150x',
      });
    } else if (target === 'sales_rate_cost_ml') {
      result = await tuneSalesRateCostMlModel({
        iterations: Math.max(1, Math.min(200, customIters || 50)),
        triggerSource: 'developer_manual_retune',
        backfillDb: true,
      });
    } else if (target === 'ml_access_control_firewall') {
      result = await tuneMlAccessControlFirewall({
        iterations: Math.max(1, Math.min(200, customIters || 50)),
        triggerSource: 'developer_manual_retune',
      });
    } else if (target === 'warehouse_entry_anomaly_ml') {
      result = await tuneWarehouseEntryMlModel({
        iterations: Math.max(1, Math.min(200, customIters || 50)),
        triggerSource: 'developer_manual_retune',
      });
    } else if (target === 'whatsapp_vector_ml') {
      result = await tuneWhatsappVectorMlModel({
        iterations: Math.max(1, Math.min(100, customIters || 25)),
        triggerSource: 'developer_manual_retune',
      });
    } else if (target === 'actual_cost_sheet_ml') {
      result = await tuneActualCostSheetMlModel({
        iterations: Math.max(1, Math.min(200, customIters || 50)),
        triggerSource: 'developer_manual_retune',
      });
    } else if (target === 'billing_autofill_ml') {
      result = await tuneBillingAutofillMlModel({
        iterations: Math.max(1, Math.min(200, customIters || 50)),
        triggerSource: 'developer_manual_retune',
      });
    } else if (target === 'add_access_control_rule' && body?.ruleText) {
      result = await registerDynamicAccessControlRule({
        ruleText: String(body.ruleText),
        targetRoles: Array.isArray(body?.targetRoles) ? body.targetRoles : undefined,
        category: body?.category || 'CUSTOM',
        keywords: Array.isArray(body?.keywords) ? body.keywords : undefined,
        action: body?.action || 'REDACT_AND_DENY',
      });
    } else if (target === 'ai_gateway_balancer_model') {
      result = await tuneAiGatewayBalancerModel({
        iterations: Math.max(1, Math.min(100, customIters || 50)),
        triggerSource: 'developer_manual_retune',
      });
    } else if (target === 'container_status_guard') {
      result = await tuneContainerStatusGuardModel({
        iterations: Math.max(1, Math.min(50, customIters || 10)),
        triggerSource: 'developer_manual_retune',
      });
    } else if (target === 'public_reply_verifier') {
      result = await tunePublicReplyAccuracyModel({
        iterations: Math.max(1, Math.min(50, customIters || 10)),
        triggerSource: 'developer_manual_retune',
      });
    } else if (target === 'audit_log_learner') {
      result = await tuneAuditLogLearningModel({
        iterations: Math.max(1, Math.min(50, customIters || 5)),
        triggerSource: 'developer_manual_retune',
      });
    } else if (target === 'eta_tracking_agent') {
      result = await runContainerTrackingAgent({
        forceRun: true,
        source: 'developer_manual_run',
      });
    } else if (target === 'china_warehouse_sync') {
      result = await runChinaWarehouseSync({
        mode: 'sync',
        warehouse: 'ALL',
        daysBack: 3,
      });
    } else if (target === 'master_ml_hub') {
      result = await tuneMasterMetaOrchestrator({
        iterations: Math.max(1, Math.min(50, customIters || 10)),
        triggerSource: 'developer_manual_hub_sync',
      });
    } else if (target === 'local_daemon_control') {
      const pause = body?.action !== 'resume';
      const stopFlagPath = path.join(process.cwd(), 'ml_customs', 'data', 'daemon_stop_requested.flag');
      if (process.env.VERCEL !== '1') {
        fs.mkdirSync(path.dirname(stopFlagPath), { recursive: true });
        if (pause) {
          fs.writeFileSync(stopFlagPath, JSON.stringify({ pausedBy: user.username, at: new Date().toISOString() }), 'utf-8');
        } else if (fs.existsSync(stopFlagPath)) {
          fs.unlinkSync(stopFlagPath);
        }
      }
      await ApiUsageLog.create({
        apiName: 'ml_local_24x7_daemon_control',
        action: pause ? 'pause_24x7_ml' : 'resume_24x7_ml',
        endpoint: '/api/admin/ml-models',
        model: 'customs_24x7_ensemble',
        status: 'success',
        itemCount: 0,
        latencyMs: 1,
        metadata: { stopRequested: pause, updatedBy: user.username },
      });
      result = {
        stopRequested: pause,
        whatsappActive: true,
        billingActive: true,
        message: pause
          ? 'ML Model Training PAUSED cleanly (अब ट्रेनिंग रुक गई है, लेकिन WhatsApp बॉट, बिलिंग और E-Way 100% चालू हैं).'
          : 'ML Model Training RESUMED.',
      };
    } else if (target === 'central_model_control') {
      if (body?.modelId && body?.overrideStatus) {
        await MlMetaOrchestratorState.findOneAndUpdate(
          { hubKey: 'master_ml_orchestrator_v1' },
          { $set: { [`centralTrainingPolicy.manualOverrides.${String(body.modelId)}`]: String(body.overrideStatus) } },
          { upsert: true }
        );
      }
      result = await evaluateCentralTrainingMonitor();
    } else if (target === 'whatsapp_confidence_config') {
      const clampPct = (v: any, def: number) => Math.max(0.5, Math.min(0.99, Number(v ?? def)));
      const autoBillConfidence = clampPct(body?.autoBillConfidence, 0.90);
      const etaQueryConfidence = clampPct(body?.etaQueryConfidence, 0.70);
      const generalInfoConfidence = clampPct(body?.generalInfoConfidence, 0.80);
      await ApiUsageLog.create({
        apiName: 'ml_whatsapp_confidence_config',
        action: 'update_confidence_thresholds',
        endpoint: '/api/admin/ml-models',
        model: 'whatsapp_vector_ml',
        status: 'success',
        itemCount: 3,
        latencyMs: 1,
        metadata: {
          autoBillConfidence,
          etaQueryConfidence,
          generalInfoConfidence,
          backgroundTrainOnLowConfidence: body?.backgroundTrainOnLowConfidence !== false,
          updatedBy: user.username,
        },
      });
      result = {
        autoBillConfidence,
        etaQueryConfidence,
        generalInfoConfidence,
        message: `Thresholds saved: Auto-Bill ${Math.round(autoBillConfidence * 100)}% · ETA ${Math.round(etaQueryConfidence * 100)}% · Info ${Math.round(generalInfoConfidence * 100)}%`,
      };
    } else if (target === 'ALL') {
      result = await runNightlyInterModelSynchronization('developer_manual_full_retune');
    } else {
      return NextResponse.json({ error: `Unknown target model/agent: ${target}` }, { status: 400 });
    }

    const durationMs = Math.max(1, Date.now() - startedAt);
    const memoryMb = Number((process.memoryUsage().rss / (1024 * 1024)).toFixed(1));

    await EditLog.create({
      username: triggeredBy,
      role: 'ml_model',
      action: 'UPDATE',
      entityType: target.includes('agent') || target.includes('sync') ? 'Tracking_Agent' : 'ML_Model',
      entityId: target,
      description: `Developer manually triggered & re-tuned [${target}] in ${durationMs}ms (${memoryMb}MB RAM)`,
      details: {
        target,
        iterations: customIters,
        durationMs,
        memoryMb,
        triggeredBy,
      },
      timestamp: new Date(),
    }).catch(() => {});

    return NextResponse.json({
      success: true,
      target,
      durationMs,
      memoryMb,
      message: `${target} re-tuned successfully in ${durationMs}ms`,
      result,
    });
  } catch (err: any) {
    console.error('[ML Models POST Re-Tune Error]:', err);
    return NextResponse.json(
      { error: err?.message || 'Failed to re-tune model/agent' },
      { status: 500 }
    );
  }
}
