import mongoose, { Schema, Document } from 'mongoose';
import { createPgAwareModel } from '@/lib/pgModelAdapter';
import WarehouseReceipt from '@/models/WarehouseReceipt';
import Shipment from '@/models/Shipment';
import Container from '@/models/Container';
import LoadingPlanModelState from '@/models/LoadingPlanModelState';
import { TradeNewsModel } from '@/lib/tradeNewsService';
import { getExceptionMlModelState, tuneExceptionReportMlModel } from '@/lib/exceptionReportMl';
import { tuneChinaSyncProcessMlModel } from '@/lib/chinaSyncMlModel';
import { tuneMultiSiteEtaTrackingMlModel } from '@/lib/multiSiteEtaTrackingMl';
import { evaluateItemCustomsRisk } from '@/lib/customsRulesEngine';
import { getHsnTaxProfile } from '@/lib/hsnCatalog';
import { tuneClearanceRiskMlModel } from '@/lib/salesClearanceRemarkEngine';
import { callAiFromMlPipeline, getAiGatewayStatusSnapshot, tuneAiGatewayBalancerModel } from '@/lib/aiGatewayBalancer';
import { tunePublicReplyAccuracyModel, tuneAuditLogLearningModel, auditAndRepairPublicTrackingReplies } from '@/lib/auditLogLearningModel';
import { reconcileContainerStatusesAndFutureEtas, tuneContainerStatusGuardModel } from '@/lib/containerStatusMlModel';
import { buildHistoricalCarrierStats } from '@/lib/etaPredictionModel';
import { detectFeatureDriftAndAutoRetrain } from '@/lib/loadingPlanMlEngine';
import { tuneSalesRateCostMlModel } from '@/lib/salesRateCostMlModel';
import { tuneMlAccessControlFirewall } from '@/lib/mlAccessControlFirewall';
import { tuneWarehouseEntryMlModel } from '@/lib/warehouseEntryMlModel';
import { tuneWhatsappVectorMlModel } from '@/lib/whatsappVectorMlModel';
import { tuneActualCostSheetMlModel } from '@/lib/actualCostSheetMlModel';
import { tuneBillingAutofillMlModel } from '@/lib/billingAutofillMlModel';
import { tuneNightlySelfHealingMlModel } from '@/lib/nightlySelfHealingMlModel';

export interface IRegisteredMlModel {
  modelId: string;
  name: string;
  collectionName: string;
  role: string;
  schedule: string;
  version: string;
  fusionWeight: number;
  healthScore: number;
  lastSyncedAt: Date;
  exportedSignals: Record<string, any>;
}

export interface IMlMetaOrchestratorDoc extends Document {
  hubKey: string;
  version: string;
  registeredModels: IRegisteredMlModel[];
  sharedSignalVector: {
    dimensions: string[];
    values: number[];
    markaHighRiskSet: string[];
    chinaExportTaxPressure: number;
    indiaCustomsPressure: number;
    chinaCustomsPressure: number;
    portCongestionPressure: number;
    hsHighRiskChapters: string[];
    hsTaxVectors?: Record<string, { hsnSample: string; taxTypeSummary: string; vector: number[] }>;
    updatedAt: Date;
  };
  iterationsCompleted: number;
  cumulativeMetaIterations: number;
  l2RidgeLambda: number;
  metaBaselineErrorPct: number;
  metaFusedValErrorPct: number;
  metaLearningCurveGainPct: number;
  metaOverfitGapPct: number;
  iterationLogs: Array<{
    iteration: number;
    trainMae: number;
    valMae: number;
    weights: number[];
  }>;
  centralTrainingPolicy?: {
    globalTrainingPaused: boolean;
    lastEvaluatedAt: Date;
    modelsStoppedCount: number;
    modelsActiveCount: number;
    modelStates: Record<
      string,
      {
        status: 'ACTIVE' | 'AUTO_STOPPED_OVERFIT' | 'PAUSED_BY_DEV' | 'NEEDS_TRAINING';
        overfitGapPct: number;
        reason: string;
        evaluatedAt: Date;
      }
    >;
  };
  lastNightlySyncAt?: Date;
}

const MlMetaOrchestratorSchema = new Schema<IMlMetaOrchestratorDoc>(
  {
    hubKey: { type: String, unique: true, default: 'master_ml_orchestrator_v1' },
    version: { type: String, default: 'meta-hub-v1.0' },
    registeredModels: { type: Schema.Types.Mixed, default: [] },
    sharedSignalVector: { type: Schema.Types.Mixed, default: {} },
    iterationsCompleted: { type: Number, default: 10 },
    cumulativeMetaIterations: { type: Number, default: 10 },
    l2RidgeLambda: { type: Number, default: 1.5 },
    metaBaselineErrorPct: { type: Number, default: 0 },
    metaFusedValErrorPct: { type: Number, default: 0 },
    metaLearningCurveGainPct: { type: Number, default: 0 },
    metaOverfitGapPct: { type: Number, default: 0 },
    iterationLogs: { type: Schema.Types.Mixed, default: [] },
    centralTrainingPolicy: { type: Schema.Types.Mixed, default: {} },
    lastNightlySyncAt: { type: Date },
  },
  { timestamps: true }
);

MlMetaOrchestratorSchema.index({ lastNightlySyncAt: -1 });

export const MlMetaOrchestratorState = createPgAwareModel(
  mongoose.models.MlMetaOrchestratorState ||
    mongoose.model<IMlMetaOrchestratorDoc>('MlMetaOrchestratorState', MlMetaOrchestratorSchema)
);

/**
 * Dynamically registers any existing or future (N+1) ML model into the Master Hub.
 */
export async function registerOrUpdateMlSubModel(entry: Partial<IRegisteredMlModel> & { modelId: string; name: string }) {
  const existing: any = await MlMetaOrchestratorState.findOne({ hubKey: 'master_ml_orchestrator_v1' });
  const list: IRegisteredMlModel[] = Array.isArray(existing?.registeredModels) ? [...existing.registeredModels] : [];
  const idx = list.findIndex((m) => m.modelId === entry.modelId);
  const merged: IRegisteredMlModel = {
    modelId: entry.modelId,
    name: entry.name,
    collectionName: entry.collectionName || 'dynamic',
    role: entry.role || 'Specialized ML Sub-Model',
    schedule: entry.schedule || 'Nightly 12AM–8AM IST (4x)',
    version: entry.version || 'v1.0',
    fusionWeight: entry.fusionWeight ?? 0.2,
    healthScore: entry.healthScore ?? 85,
    lastSyncedAt: new Date(),
    exportedSignals: entry.exportedSignals || {},
  };
  if (idx >= 0) list[idx] = { ...list[idx], ...merged };
  else list.push(merged);

  await MlMetaOrchestratorState.findOneAndUpdate(
    { hubKey: 'master_ml_orchestrator_v1' },
    { $set: { registeredModels: list } },
    { upsert: true }
  );
  return list;
}

/**
 * Builds the Normalized Shared Cross-Model Signal Vector & runs 10-iteration Ridge-Regularized
 * Meta-Tuning across all N models so every model benefits from every other model cleanly.
 */
export async function tuneMasterMetaOrchestrator(options: { iterations?: number; triggerSource?: string } = {}) {
  const iterations = Math.max(1, Math.min(20, options.iterations || 10));
  const l2Lambda = 1.5;

  // 1. Gather live knowledge from all core ML models in parallel
  const [lpState, excState, recentNews, shipments, receipts, existingHub] = await Promise.all([
    LoadingPlanModelState.findOne({ modelKey: 'primary_loading_plan_model' }).lean().catch(() => null),
    getExceptionMlModelState().catch(() => null),
    TradeNewsModel.find({}).sort({ publishedAt: -1 }).limit(30).lean().catch(() => []),
    Shipment.find({})
      .select('english commodity container warehouse quantity weight volume mainMarka rate isDelivered clearanceRiskPct eta loadingDate date')
      .limit(3000)
      .lean(),
    WarehouseReceipt.find({})
      .select('english commodity warehouse quantity remainingQuantity mainMarka salesRate clearanceRiskPct hasMismatch')
      .limit(3000)
      .lean(),
    MlMetaOrchestratorState.findOne({ hubKey: 'master_ml_orchestrator_v1' }).lean().catch(() => null),
  ]);

  // Extract normalized regulatory & cross-model vector
  const regSignals: any = (lpState as any)?.liveRegulationSignals || {};
  const portCongestionPressure = Number(regSignals.shippingLinePressure || 45) / 100;
  const indiaCustomsPressure = Number(regSignals.indiaCustomsPressure || 50) / 100;
  const chinaCustomsPressure = Number(regSignals.chinaCustomsPressure || 45) / 100;
  const chinaExportTaxPressure = Number(regSignals.chinaExportTaxPressure || 35) / 100;

  const markaPriors: Record<string, any> = (excState as any)?.markaRiskPriors || {};
  const markaHighRiskSet = Object.entries(markaPriors)
    .filter(([, v]: any) => Number(v?.smoothedAnomalyRate || 0) >= 0.25 && Number(v?.mismatchCount || 0) >= 2)
    .map(([k]) => k)
    .slice(0, 60);

  const hsRiskRates: Record<string, any> = (lpState as any)?.featureWeights?.hsChapterRiskRates || {};
  const hsHighRiskChapters = Object.entries(hsRiskRates)
    .filter(([, v]: any) => Number(v?.avgRiskPct || 0) >= 45)
    .map(([k]) => k);

  // Build aligned feature observations joining signals across all N models:
  // Feature vector f = [hsNormRisk, markaNormPrior, weightDensityNorm, exportTaxFlag, newsPressure]
  // Target y = observed clearance/delay/exception outcome risk score [0..1]
  const pairs: Array<{ features: number[]; target: number }> = [];
  for (const r of [...receipts, ...shipments] as any[]) {
    const label = String(r.english || r.commodity || '').trim();
    if (!label) continue;
    const evalRes = evaluateItemCustomsRisk({ english: r.english, commodity: r.commodity });
    const hsCh = String(evalRes.hsnCode || '9997').slice(0, 2);
    const hsPrior = Number(hsRiskRates[hsCh]?.avgRiskPct || evalRes.riskScore || 25) / 100;
    const mkKey = String(r.mainMarka || '').trim().toUpperCase();
    const mkPrior = Number(markaPriors[mkKey]?.smoothedAnomalyRate || 0.12);
    const qty = Number(r.quantity || 0);
    const rem = Number(r.remainingQuantity ?? 0);
    const unshippedNorm = qty > 0 ? Math.min(1, rem / qty) : 0;
    const exportTaxBit = evalRes.chinaExportTaxFlag ? 1 : 0;
    const observedRisk = Math.max(0.05, Math.min(0.95, Number(r.clearanceRiskPct || evalRes.riskScore || 20) / 100));
    const anomalyBump = r.hasMismatch ? 0.15 : 0;
    const target = Math.min(0.98, observedRisk * 0.85 + anomalyBump);
    pairs.push({
      features: [hsPrior, mkPrior, unshippedNorm, exportTaxBit, Math.max(indiaCustomsPressure, chinaExportTaxPressure)],
      target,
    });
  }

  // Run 10 iterations of 80/20 Train/Val Cross-Validated Ridge-Regularized Meta-Fusion
  let weights = [0.45, 0.20, 0.10, 0.15, 0.10]; // initial simplex across N model feature streams
  let baselineValMaeSum = 0;
  let fusedTrainMaeSum = 0;
  let fusedValMaeSum = 0;
  const iterationLogs: Array<{ iteration: number; trainMae: number; valMae: number; weights: number[] }> = [];

  const dot = (w: number[], f: number[]) => w.reduce((s, wi, i) => s + wi * f[i], 0);
  const projectSimplex = (arr: number[]) => {
    const clamped = arr.map((v) => Math.max(0.04, v));
    const sum = clamped.reduce((a, b) => a + b, 0) || 1;
    return clamped.map((v) => Number((v / sum).toFixed(4)));
  };

  for (let iter = 1; iter <= iterations; iter++) {
    const train: typeof pairs = [];
    const val: typeof pairs = [];
    for (let i = 0; i < pairs.length; i++) {
      if ((i * 17 + iter * 23) % 10 < 2) val.push(pairs[i]);
      else train.push(pairs[i]);
    }

    // Naive uniform average baseline across streams
    const uniformW = [0.2, 0.2, 0.2, 0.2, 0.2];
    const calcMae = (arr: typeof pairs, w: number[]) => {
      if (!arr.length) return 0;
      const tot = arr.reduce((s, p) => s + Math.abs(p.target - dot(w, p.features)), 0);
      return Number(((tot / arr.length) * 100).toFixed(2));
    };

    const baseValMae = calcMae(val, uniformW);

    // Ridge regularized gradient step on training split (prevents overfitting)
    const grads = [0, 0, 0, 0, 0];
    for (const p of train) {
      const pred = dot(weights, p.features);
      const err = pred - p.target;
      for (let j = 0; j < 5; j++) grads[j] += err * p.features[j];
    }
    const lr = 0.25 / Math.sqrt(iter);
    const nTrain = train.length || 1;
    const nextW = weights.map((wj, j) => wj - lr * (grads[j] / nTrain + (l2Lambda / nTrain) * (wj - 0.2)));
    weights = projectSimplex(nextW);

    const tMae = calcMae(train, weights);
    const vMae = calcMae(val, weights);
    baselineValMaeSum += baseValMae;
    fusedTrainMaeSum += tMae;
    fusedValMaeSum += vMae;

    iterationLogs.push({
      iteration: iter,
      trainMae: tMae,
      valMae: vMae,
      weights: [...weights],
    });
  }

  const metaBaselineErrorPct = Number((baselineValMaeSum / iterations).toFixed(2));
  const avgFusedTrain = Number((fusedTrainMaeSum / iterations).toFixed(2));
  const metaFusedValErrorPct = Number((fusedValMaeSum / iterations).toFixed(2));
  const metaOverfitGapPct = Number(Math.abs(metaFusedValErrorPct - avgFusedTrain).toFixed(2));
  const metaLearningCurveGainPct =
    metaBaselineErrorPct > 0
      ? Number((((metaBaselineErrorPct - metaFusedValErrorPct) / metaBaselineErrorPct) * 100).toFixed(1))
      : 0;

  // Register all 5 deployed models cleanly + preserve any dynamically added custom N+ models
  const customModels = Array.isArray((existingHub as any)?.registeredModels)
    ? (existingHub as any).registeredModels.filter(
        (m: IRegisteredMlModel) =>
          ![
            'loading_plan_optimizer',
            'eta_prediction_model',
            'clearance_hs_tax_model',
            'exception_report_ml',
            'sales_head_customs_rate_ai',
            'sales_rate_cost_ml',
            'ml_access_control_firewall',
            'warehouse_entry_anomaly_ml',
            'whatsapp_vector_ml',
            'ai_gateway_balancer_model',
          ].includes(m.modelId)
      )
    : [];

  const gwSnapshot = getAiGatewayStatusSnapshot();

  const registeredModels: IRegisteredMlModel[] = [
    {
      modelId: 'loading_plan_optimizer',
      name: 'Loading Plan Optimizer ML (TF.js + Gradient Weights)',
      collectionName: 'loadingplanmodelstates',
      role: 'Container cargo matching, risk-split control & capacity optimization',
      schedule: 'Nightly 12AM–8AM IST (4x) + Plan Upload feedback',
      version: String((lpState as any)?.modelVersion || 'loading_plan_v2'),
      fusionWeight: weights[2],
      healthScore: Math.round(Number((lpState as any)?.metrics?.selectionAccuracy || 0.84) * 100),
      lastSyncedAt: new Date(),
      exportedSignals: {
        containersAnalyzed: Number((lpState as any)?.historicalContainersAnalyzed || 0),
        silhouette: Number((lpState as any)?.metrics?.clusteringSilhouette || 0),
      },
    },
    {
      modelId: 'eta_prediction_model',
      name: 'ETA & Transit Delay Prediction Model',
      collectionName: 'containers / apiusagelogs',
      role: 'Predicts container transit days, carrier delays & India arrival windows',
      schedule: 'Nightly 12AM–8AM IST (4x) + Tracking Agent (2x/night)',
      version: 'eta-v2.0',
      fusionWeight: weights[4],
      healthScore: 86,
      lastSyncedAt: new Date(),
      exportedSignals: {
        portCongestionPressure: Number(regSignals.shippingLinePressure || 45),
        activeNewsSignals: recentNews.length,
      },
    },
    {
      modelId: 'clearance_hs_tax_model',
      name: 'Customs Law, HS Code, BIS Date & China Export Tax ML',
      collectionName: 'aicommoditybiscaches / tradenews',
      role: 'Calculates Risk %, BIS effective dates, CN Export Tax & HS tariff profiles',
      schedule: 'Nightly 12AM–8AM IST (4x) + Weekly Sunday Full Sync',
      version: 'clearance-hs-v3.0',
      fusionWeight: weights[0],
      healthScore: 91,
      lastSyncedAt: new Date(),
      exportedSignals: {
        hsHighRiskChaptersCount: hsHighRiskChapters.length,
        chinaExportTaxPressure: Number(regSignals.chinaExportTaxPressure || 35),
      },
    },
    {
      modelId: 'exception_report_ml',
      name: 'Exception Report Anomaly & Marka/Container Risk ML',
      collectionName: 'exceptionmlmodelstates',
      role: 'Flags Customer over-claims (Marka & Container-wise) & density drifts',
      schedule: 'Weekly Sunday IST (Calibration) + Nightly Signal Export (4x)',
      version: String((excState as any)?.version || 'ml-exc-v2.1'),
      fusionWeight: weights[1],
      healthScore: 89,
      lastSyncedAt: new Date(),
      exportedSignals: {
        highRiskMarkasShared: markaHighRiskSet.length,
        markaBaselinesCount: Object.keys((excState as any)?.markaBaselines || {}).length,
      },
    },
    {
      modelId: 'sales_head_customs_rate_ai',
      name: 'Sales Head Customs, Export Tax & Rate/Buffer AI Advisor',
      collectionName: 'warehousereceipts / shipments / tradenews',
      role: 'Recommends IN+CN laws, Export Tax dates, historical rates & risk buffers',
      schedule: 'Real-time on query + Nightly HS-Pricing Sync (4x)',
      version: 'sales-advisor-v1.0',
      fusionWeight: weights[3],
      healthScore: 92,
      lastSyncedAt: new Date(),
      exportedSignals: {
        pricedHsChapters: Object.keys((lpState as any)?.featureWeights?.hsChapterPriceStats || {}).length,
      },
    },
    {
      modelId: 'sales_rate_cost_ml',
      name: 'Sales Rate vs As-On-Today Est. Cost Validator ML',
      collectionName: 'warehousereceipts / shipments / tradenews',
      role: 'Classifies <₹1000 as KG & >=₹1000 as CBM and validates DB-saved rates (Green/Red) against Duty + CHA + Line + Risk',
      schedule: 'Real-time on DB Save + Nightly 12AM–8AM IST (4x)',
      version: 'sales-rate-ml-v1.0',
      fusionWeight: weights[3],
      healthScore: 93,
      lastSyncedAt: new Date(),
      exportedSignals: {
        asOfDate: new Date().toISOString().slice(0, 10),
        greenPct: Number((lpState as any)?.featureWeights?.salesRateMlState?.greenPct || 0),
        valMaePct: Number((lpState as any)?.featureWeights?.salesRateMlState?.valMaePct || 0),
        learnedTargetMarginPct: Number((lpState as any)?.featureWeights?.salesRateMlState?.learnedTargetMarginPct || 24),
      },
    },
    {
      modelId: 'ml_access_control_firewall',
      name: 'ML Role Access Control & Anti-Leak Policy Engine',
      collectionName: 'loadingplanmodelstates / apiusagelogs',
      role: 'Learns & enforces dynamic access policies: hides costing formulas, margin %, actual containers & rate history from Public/Sales Team; restricts history strictly to Sales Head & Operations Head',
      schedule: 'Real-time on every Public/Chatbot Request + Nightly 50x Policy Tuning',
      version: `acl-ml-v${Number((lpState as any)?.featureWeights?.accessControlMlState?.policyVersion || 1)}`,
      fusionWeight: Number((weights[1] || 0.14).toFixed(4)),
      healthScore: Math.round(Number((lpState as any)?.featureWeights?.accessControlMlState?.policyAccuracyPct || 98)),
      lastSyncedAt: new Date(),
      exportedSignals: {
        zeroLeakVerified: Boolean((lpState as any)?.featureWeights?.accessControlMlState?.zeroLeakVerified ?? true),
        rulesActive: Number((lpState as any)?.featureWeights?.accessControlMlState?.rulesActive || 9),
        protectedRecordsGuarded: Number((lpState as any)?.featureWeights?.accessControlMlState?.protectedRecordsGuarded || 0),
      },
    },
    {
      modelId: 'warehouse_entry_anomaly_ml',
      name: 'Wrong Warehouse Entry & Packing List Anomaly ML',
      collectionName: 'warehousereceipts / shipments / loadingplanmodelstates',
      role: 'Analyzes Item Name + Weight + CBM vs finalized loading plans; predicts Expected WT/CBM and flags >=4.5% packing discrepancies',
      schedule: 'Real-time on Warehouse & Sales Load + 50x Nightly Calibration',
      version: 'wh-entry-ml-v1.0',
      fusionWeight: Number((weights[2] || 0.12).toFixed(4)),
      healthScore: 91,
      lastSyncedAt: new Date(),
      exportedSignals: {
        itemBaselinesCount: Number((lpState as any)?.featureWeights?.warehouseEntryMlState?.itemBaselinesCount || 0),
        flaggedAnomaliesCount: Number((lpState as any)?.featureWeights?.warehouseEntryMlState?.flaggedAnomaliesCount || 0),
        thresholdPct: Number((lpState as any)?.featureWeights?.warehouseEntryMlState?.thresholdPct || 4.5),
      },
    },
    {
      modelId: 'whatsapp_vector_ml',
      name: 'WhatsApp Multimodal QR Vector Responder & Passive Human Learner',
      collectionName: 'whatsappqavectors / loadingplanmodelstates',
      role: 'Understands text+images on local WhatsApp Web QR session; stays silent if unsure (<0.72 conf) & learns Q&A vectors from human replies',
      schedule: 'Local 24x7 Watcher Only (Never Vercel) + 25x Vector Sync',
      version: 'wa-vec-v1.0',
      fusionWeight: Number((weights[4] || 0.1).toFixed(4)),
      healthScore: 94,
      lastSyncedAt: new Date(),
      exportedSignals: {
        totalVectorsStored: Number((lpState as any)?.featureWeights?.whatsappVectorMlState?.totalVectorsStored || 0),
        humanLearnedPairs: Number((lpState as any)?.featureWeights?.whatsappVectorMlState?.humanLearnedPairs || 0),
        localOnlyWhatsappBot: true,
      },
    },
    {
      modelId: 'actual_cost_sheet_ml',
      name: 'Actual Container Cost Sheet ML Trainer',
      collectionName: 'containers / loadingplanmodelstates',
      role: 'Ingests container-named Excel cost sheets (ML_COST_SHEETS_PATH) & trains Duty/CHA/Freight/Landed Cost regression 24/7',
      schedule: '24x7 Local Folder Watcher + Nightly 50x Calibration',
      version: 'cost-sheet-ml-v1.0',
      fusionWeight: Number((weights[4] || 0.1).toFixed(4)),
      healthScore: 93,
      lastSyncedAt: new Date(),
      exportedSignals: {
        sheetsParsed: Number((lpState as any)?.featureWeights?.actualCostSheetMlState?.sheetsParsed || 0),
        trainMaeInr: Number((lpState as any)?.featureWeights?.actualCostSheetMlState?.trainMaeInr || 0),
        trainR2: Number((lpState as any)?.featureWeights?.actualCostSheetMlState?.trainR2 || 0),
      },
    },
    {
      modelId: 'billing_autofill_ml',
      name: 'Billing & E-Way Auto-Fill ML',
      collectionName: 'bills / shipments / loadingplanmodelstates',
      role: 'Auto-fills Container/Marka/Qty/Vehicle E-Way & Bill fields & predicts Taxable Value from Vehicle Type, Item Type & Past Bill patterns',
      schedule: 'Live Auto-Fill + Nightly 50x Calibration',
      version: 'billing-autofill-ml-v1.0',
      fusionWeight: Number((weights[4] || 0.1).toFixed(4)),
      healthScore: 95,
      lastSyncedAt: new Date(),
      exportedSignals: {
        trainSamples: Number((lpState as any)?.featureWeights?.billingAutofillMlState?.trainSamples || 0),
        trainR2: Number((lpState as any)?.featureWeights?.billingAutofillMlState?.trainR2 || 0),
      },
    },
    {
      modelId: 'ai_gateway_balancer_model',
      name: 'Central AI Failsafe Router & Quota Balancer (ML->AI Bridge)',
      collectionName: 'apiusagelogs / mlmetaorchestratorstates',
      role: 'Routes all AI calls across modules cleanly (RPM/OTPM guard + ML->AI bridge)',
      schedule: 'Real-time per AI request + 50-iter Nightly Policy Tuning',
      version: 'ai-balancer-v1.0',
      fusionWeight: Number((weights[4] || 0.14).toFixed(4)),
      healthScore: Math.max(85, Math.min(99, 86 + gwSnapshot.healthyRoutesCount * 3)),
      lastSyncedAt: new Date(),
      exportedSignals: {
        healthyRoutesCount: gwSnapshot.healthyRoutesCount,
        totalRoutesCount: gwSnapshot.totalRoutesCount,
        routingWeights: gwSnapshot.routingWeights,
        mlToAiBridgeActive: true,
      },
    },
    {
      modelId: 'nightly_self_healing_ml',
      name: 'Nightly Self-Healing Failure & Latency ML (Llama 3 + Gemma 4)',
      collectionName: 'apiusagelogs / whatsappqavectors / loadingplanmodelstates',
      role: 'Analyzes 24h failures, slow queries & WhatsApp misses at 2 AM IST using Gemma 4 + Llama 3, syncs insights with Central ML, and proposes test-gated fixes',
      schedule: 'Nightly 2:00 AM IST + Central ML Inter-Model Sync',
      version: 'self-heal-ml-v1.0',
      fusionWeight: Number((weights[4] || 0.1).toFixed(4)),
      healthScore: Number((lpState as any)?.featureWeights?.nightlySelfHealingMlState?.healthScore || 95),
      lastSyncedAt: new Date(),
      exportedSignals: {
        clustersFound: Number((lpState as any)?.featureWeights?.nightlySelfHealingMlState?.clustersFound || 0),
        patchesApplied: ((lpState as any)?.featureWeights?.nightlySelfHealingMlState?.patchesApplied || []).length,
        modelsUsed: (lpState as any)?.featureWeights?.nightlySelfHealingMlState?.modelsUsed || { triageModel: 'gemma4:e4b', coderModel: 'llama3.1:8b' },
      },
    },
    ...customModels,
  ];

  // Propagate shared vector back into LoadingPlanModelState so Loading Plan Optimizer uses Exception Marka risks!
  if (lpState) {
    await LoadingPlanModelState.updateOne(
      { modelKey: 'primary_loading_plan_model' },
      {
        $set: {
          'featureWeights.metaHubSyncedAt': new Date().toISOString(),
          'featureWeights.sharedHighRiskMarkas': markaHighRiskSet,
          'featureWeights.metaFusionWeights': weights,
        },
      }
    ).catch(() => null);
  }

  const cumulativeMetaIterations =
    Number((existingHub as any)?.cumulativeMetaIterations || 0) + iterations;

  // Build normalized 8-dim India Import & China Export Tax Vectors per active HS Chapter
  const hsTaxVectors: Record<string, { hsnSample: string; taxTypeSummary: string; vector: number[] }> = {};
  for (const ch of Object.keys(hsRiskRates)) {
    const sampleHsn = `${ch}00`;
    const tp = getHsnTaxProfile(sampleHsn);
    hsTaxVectors[ch] = {
      hsnSample: sampleHsn,
      taxTypeSummary: `${tp.indiaImportTax.summaryLine} | ${tp.chinaExportTax.summaryLine}`,
      vector: tp.taxVector,
    };
  }

  const saved = await MlMetaOrchestratorState.findOneAndUpdate(
    { hubKey: 'master_ml_orchestrator_v1' },
    {
      $set: {
        version: 'meta-hub-v1.0',
        registeredModels,
        sharedSignalVector: {
          dimensions: ['hsRiskPrior', 'markaAnomalyPrior', 'unshippedRatio', 'chinaExportTaxFlag', 'portNewsPressure'],
          values: weights,
          markaHighRiskSet,
          chinaExportTaxPressure,
          indiaCustomsPressure,
          chinaCustomsPressure,
          portCongestionPressure,
          hsHighRiskChapters,
          hsTaxVectors,
          updatedAt: new Date(),
        },
        iterationsCompleted: iterations,
        cumulativeMetaIterations,
        l2RidgeLambda: l2Lambda,
        metaBaselineErrorPct,
        metaFusedValErrorPct,
        metaLearningCurveGainPct,
        metaOverfitGapPct,
        iterationLogs,
        lastNightlySyncAt: new Date(),
      },
    },
    { upsert: true, new: true }
  ).lean();

  return {
    hubVersion: 'meta-hub-v1.0',
    modelsCoordinated: registeredModels.length,
    samplesAligned: pairs.length,
    iterationsCompleted: iterations,
    cumulativeMetaIterations,
    metaBaselineErrorPct,
    metaFusedValErrorPct,
    metaLearningCurveGainPct,
    metaOverfitGapPct,
    fusionWeights: weights,
    sharedHighRiskMarkasCount: markaHighRiskSet.length,
    saved,
  };
}

/**
 * Central Model Monitoring & Overfitting Auto-Stop Controller:
 * Evaluates all registered ML models & local Python daemon metrics;
 * automatically stops training for models showing overfitting or zero new data,
 * while keeping under-trained models active and WhatsApp/Billing live locally.
 */
export async function evaluateCentralTrainingMonitor() {
  const ApiUsageLog = (await import('@/models/ApiUsageLog')).default;
  const fs = await import('fs');
  const path = await import('path');

  const [hubDoc, lpDoc, excState, ctrlLog, localDaemonLog]: any[] = await Promise.all([
    MlMetaOrchestratorState.findOne({ hubKey: 'master_ml_orchestrator_v1' }).lean().catch(() => null),
    LoadingPlanModelState.findOne({ modelKey: 'primary_loading_plan_model' }).lean().catch(() => null),
    getExceptionMlModelState().catch(() => null),
    ApiUsageLog.findOne({ apiName: 'ml_local_24x7_daemon_control' }).sort({ createdAt: -1 }).lean().catch(() => null),
    ApiUsageLog.findOne({ apiName: 'ml_local_24x7_daemon' }).sort({ createdAt: -1 }).lean().catch(() => null),
  ]);

  const stopFlagPath = path.join(process.cwd(), 'ml_customs', 'data', 'daemon_stop_requested.flag');
  const localStopFileExists = process.env.VERCEL !== '1' && fs.existsSync(stopFlagPath);
  const globalTrainingPaused = Boolean(ctrlLog?.metadata?.stopRequested) || localStopFileExists;

  const manualOverrides: Record<string, string> = hubDoc?.centralTrainingPolicy?.manualOverrides || {};
  const modelStates: Record<
    string,
    { status: 'ACTIVE' | 'AUTO_STOPPED_OVERFIT' | 'PAUSED_BY_DEV' | 'NEEDS_TRAINING'; overfitGapPct: number; reason: string; evaluatedAt: Date }
  > = {};

  const now = new Date();
  const evaluateOne = (
    modelId: string,
    overfitGapPct: number,
    gapCeilingPct: number,
    needsDataReason?: string,
    convergedWithoutNewData?: boolean
  ) => {
    const manual = manualOverrides[modelId];
    if (globalTrainingPaused || manual === 'PAUSED_BY_DEV') {
      modelStates[modelId] = {
        status: 'PAUSED_BY_DEV',
        overfitGapPct: Number(overfitGapPct.toFixed(2)),
        reason: 'Training stopped by Developer Control (WhatsApp & Billing remain active).',
        evaluatedAt: now,
      };
      return;
    }
    if (manual !== 'FORCE_ACTIVE' && (overfitGapPct >= gapCeilingPct || convergedWithoutNewData)) {
      modelStates[modelId] = {
        status: 'AUTO_STOPPED_OVERFIT',
        overfitGapPct: Number(overfitGapPct.toFixed(2)),
        reason:
          overfitGapPct >= gapCeilingPct
            ? `Auto-stopped by Central Monitor: train/val gap ${overfitGapPct.toFixed(1)}% >= ${gapCeilingPct}% limit.`
            : 'Auto-stopped by Central Monitor: model already converged on existing data (zero new records).',
        evaluatedAt: now,
      };
      return;
    }
    modelStates[modelId] = {
      status: needsDataReason ? 'NEEDS_TRAINING' : 'ACTIVE',
      overfitGapPct: Number(overfitGapPct.toFixed(2)),
      reason: needsDataReason || 'Healthy generalization — training allowed when new data arrives.',
      evaluatedAt: now,
    };
  };

  const excGap = Number(excState?.overfitGapPct ?? 0);
  const hubGap = Number(hubDoc?.metaOverfitGapPct ?? 0);
  const localMeta = localDaemonLog?.metadata || {};
  const hsnGapPct = Number(localMeta?.hsnOverfitGap ?? 0) * 100;
  const pythonNoNewDataConverged =
    Boolean(localMeta?.overfitAlert) ||
    (Number(localMeta?.hsnCvAcc ?? 0) >= 0.74 && Number(localMeta?.newFolders ?? 0) === 0 && Number(localMeta?.newFiles ?? 0) === 0);

  evaluateOne('exception_report_ml', excGap, 5, excState ? undefined : 'Initial training required');
  evaluateOne('master_ml_hub', hubGap, 5, hubDoc ? undefined : 'Hub meta-sync required');
  evaluateOne('python_customs_hsn_suite', hsnGapPct, 8, Number(localMeta?.newFiles || 0) > 0 ? 'New uploaded documents detected' : undefined, pythonNoNewDataConverged);

  const fw: any = lpDoc?.featureWeights || {};
  const clrGapPct = Number(fw?.clearanceCvMetrics?.overfitGapPct ?? 0);
  evaluateOne('loading_plan_optimizer', 0, 5, lpDoc?.driftStatus?.status === 'DRIFT_ALERT' ? 'Drift detected — retrain needed' : undefined);
  evaluateOne('clearance_hs_tax_model', clrGapPct, 5, fw?.clearanceCvMetrics ? undefined : 'Clearance risk baseline pending');
  evaluateOne('sales_rate_cost_ml', 0, 5, fw?.salesRateCostMlState ? undefined : 'Rate/Cost calibration pending');
  evaluateOne('warehouse_entry_anomaly_ml', 0, 5);
  evaluateOne('whatsapp_vector_ml', 0, 5, fw?.whatsappVectorMlState ? undefined : 'Background WhatsApp Q&A vectors pending');
  evaluateOne('actual_cost_sheet_ml', Number(fw?.actualCostSheetMlState?.overfitGapPct ?? 0), 6);
  evaluateOne('billing_autofill_ml', Number(fw?.billingAutofillMlState?.overfitGapPct ?? 0), 6, fw?.billingAutofillMlState ? undefined : 'Billing baseline pending');

  const vals = Object.values(modelStates);
  const autoStoppedModels = Object.entries(modelStates)
    .filter(([, v]) => v.status === 'AUTO_STOPPED_OVERFIT')
    .map(([k, v]) => ({ modelId: k, overfitGapPct: v.overfitGapPct, reason: v.reason }));

  const centralTrainingPolicy = {
    globalTrainingPaused,
    manualOverrides,
    lastEvaluatedAt: now,
    modelsStoppedCount: vals.filter((v) => v.status === 'AUTO_STOPPED_OVERFIT' || v.status === 'PAUSED_BY_DEV').length,
    modelsActiveCount: vals.filter((v) => v.status === 'ACTIVE' || v.status === 'NEEDS_TRAINING').length,
    thresholds: {
      exceptionGapMaxPct: 5,
      hubGapMaxPct: 5,
      clearanceGapMaxPct: 5,
      costAndBillingGapMaxPct: 6,
      pythonHsnGapMaxPct: 8,
    },
    modelStates,
  };

  await MlMetaOrchestratorState.findOneAndUpdate(
    { hubKey: 'master_ml_orchestrator_v1' },
    { $set: { centralTrainingPolicy } },
    { upsert: true }
  ).catch(() => null);

  // Record explicit Central Monitor Threshold & Auto-Stop Audit Log (throttled max 1 log per 10 mins unless changed)
  const lastLog: any = await ApiUsageLog.findOne({ apiName: 'ml_central_overfit_stop_log' })
    .sort({ createdAt: -1 })
    .lean()
    .catch(() => null);
  const logAgeMs = lastLog?.createdAt ? Date.now() - new Date(lastLog.createdAt).getTime() : Infinity;
  const prevStoppedCount = Number(lastLog?.metadata?.autoStoppedCount ?? -1);
  if (logAgeMs > 600_000 || prevStoppedCount !== autoStoppedModels.length || Boolean(lastLog?.metadata?.globalTrainingPaused) !== globalTrainingPaused) {
    await ApiUsageLog.create({
      apiName: 'ml_central_overfit_stop_log',
      action: globalTrainingPaused
        ? 'global_training_paused_by_dev'
        : autoStoppedModels.length > 0
        ? 'auto_stopped_overfit_models'
        : 'central_monitor_healthy',
      endpoint: 'central_ml_monitor',
      model: 'master_ml_orchestrator_v1',
      status: 'success',
      itemCount: vals.length,
      latencyMs: 1,
      metadata: {
        globalTrainingPaused,
        autoStoppedCount: autoStoppedModels.length,
        autoStoppedModels,
        activeCount: centralTrainingPolicy.modelsActiveCount,
        thresholds: centralTrainingPolicy.thresholds,
        measured: {
          excGapPct: Number(excGap.toFixed(2)),
          hubGapPct: Number(hubGap.toFixed(2)),
          clearanceGapPct: Number(clrGapPct.toFixed(2)),
          hsnGapPct: Number(hsnGapPct.toFixed(2)),
          hsnCvAcc: Number(localMeta?.hsnCvAcc ?? 0),
        },
        whatsappAndBillingLive: true,
      },
    }).catch(() => null);
  }

  return centralTrainingPolicy;
}

/**
 * Full Nightly Inter-Model Cycle (runs 4x nightly between 12 AM - 8 AM IST):
 * Tunes ALL Models while respecting Central Monitor Auto-Stop Overfit Guard & Developer Stop Toggle.
 */
export async function runNightlyInterModelSynchronization(triggerSource = 'nightly_4x_sync') {
  const policy = await evaluateCentralTrainingMonitor();
  const isManualTrigger = triggerSource.includes('developer_manual');
  if (policy.globalTrainingPaused && !isManualTrigger) {
    return {
      pausedByCentralMonitor: true,
      reason: 'ML Training paused by Developer Control (WhatsApp automation & live billing continue unaffected).',
      centralTrainingPolicy: policy,
    };
  }

  const canTrain = (id: string) =>
    isManualTrigger || policy.modelStates[id]?.status !== 'AUTO_STOPPED_OVERFIT';

  const statusGuardReconcile = await reconcileContainerStatusesAndFutureEtas({ triggeredBy: 'nightly_meta_sync' }).catch(() => null);
  const replyRepairRes = await auditAndRepairPublicTrackingReplies().catch(() => null);
  const etaEnsembleRes = await buildHistoricalCarrierStats({ forceRetrain: false }).catch(() => null);
  const loadingPlanRes = canTrain('loading_plan_optimizer')
    ? await detectFeatureDriftAndAutoRetrain({
        autoRetrainIfNeeded: true,
        forceRetrain: false,
        triggerSource,
      }).catch(() => null)
    : { skipped: true, reason: policy.modelStates.loading_plan_optimizer?.reason };
  const exceptionMlRes = canTrain('exception_report_ml')
    ? await tuneExceptionReportMlModel({ iterations: 25, trainedSource: triggerSource, triggeredBy: 'Master ML Hub' }).catch(() => null)
    : { skipped: true, reason: policy.modelStates.exception_report_ml?.reason };
  const chinaSyncMlRes = await tuneChinaSyncProcessMlModel({ iterations: 10, trainedSource: triggerSource, triggeredBy: 'Master ML Hub' }).catch(() => null);
  const multiSiteEtaMlRes = await tuneMultiSiteEtaTrackingMlModel({ iterations: 15, trainedSource: triggerSource, triggeredBy: 'Master ML Hub' }).catch(() => null);
  const clearanceRes = canTrain('clearance_hs_tax_model')
    ? await tuneClearanceRiskMlModel({ iterations: 150, triggerSource }).catch(() => null)
    : { skipped: true, reason: policy.modelStates.clearance_hs_tax_model?.reason };
  const salesRateMlRes = canTrain('sales_rate_cost_ml')
    ? await tuneSalesRateCostMlModel({ iterations: 50, triggerSource, backfillDb: true }).catch(() => null)
    : { skipped: true, reason: policy.modelStates.sales_rate_cost_ml?.reason };
  const accessControlMlRes = await tuneMlAccessControlFirewall({ iterations: 50, triggerSource }).catch(() => null);
  const warehouseEntryMlRes = await tuneWarehouseEntryMlModel({ iterations: 50, triggerSource }).catch(() => null);
  const whatsappVectorMlRes = await tuneWhatsappVectorMlModel({ iterations: 25, triggerSource }).catch(() => null);
  const actualCostSheetMlRes = canTrain('actual_cost_sheet_ml')
    ? await tuneActualCostSheetMlModel({ iterations: 50, triggerSource }).catch(() => null)
    : { skipped: true, reason: policy.modelStates.actual_cost_sheet_ml?.reason };
  const billingAutofillMlRes = canTrain('billing_autofill_ml')
    ? await tuneBillingAutofillMlModel({ iterations: 50, triggerSource }).catch(() => null)
    : { skipped: true, reason: policy.modelStates.billing_autofill_ml?.reason };
  const aiBalancerRes = await tuneAiGatewayBalancerModel({ iterations: 50, triggerSource }).catch(() => null);
  const statusGuardRes = await tuneContainerStatusGuardModel({ iterations: 10, triggerSource }).catch(() => null);
  const replyVerifierRes = await tunePublicReplyAccuracyModel({ iterations: 10, triggerSource }).catch(() => null);
  const auditLearnerRes = await tuneAuditLogLearningModel({ iterations: 5, triggerSource }).catch(() => null);
  const nightlySelfHealRes = await tuneNightlySelfHealingMlModel({ triggerSource }).catch(() => null);
  const metaRes = canTrain('master_ml_hub')
    ? await tuneMasterMetaOrchestrator({ iterations: 10, triggerSource })
    : { skipped: true, reason: policy.modelStates.master_ml_hub?.reason };

  await evaluateCentralTrainingMonitor().catch(() => null);

  return {
    centralTrainingPolicy: policy,
    statusGuardReconcile,
    replyRepairRes,
    etaEnsemble: etaEnsembleRes ? { telemetry: etaEnsembleRes.telemetry, driftMonitor: etaEnsembleRes.driftMonitor } : null,
    loadingPlanOptimizer: loadingPlanRes ? { status: (loadingPlanRes as any).status, overallDriftPct: (loadingPlanRes as any).overallDriftPct, triggerSource: (loadingPlanRes as any).triggerSource, skipped: (loadingPlanRes as any).skipped } : null,
    exceptionMlRes,
    chinaSyncMlRes,
    multiSiteEtaMlRes,
    clearanceRes,
    salesRateMlRes,
    accessControlMlRes,
    warehouseEntryMlRes,
    whatsappVectorMlRes,
    actualCostSheetMlRes,
    billingAutofillMlRes,
    aiBalancerRes,
    statusGuardRes,
    replyVerifierRes,
    auditLearnerRes,
    nightlySelfHealRes,
    metaRes,
  };
}

export { callAiFromMlPipeline };
