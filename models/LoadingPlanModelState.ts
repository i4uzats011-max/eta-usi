import mongoose, { Schema, Document } from 'mongoose';
import { createPgAwareModel } from '@/lib/pgModelAdapter';
import { mongooseEncryptPlugin } from '@/lib/mongooseEncryptPlugin';
import { MODEL_ENCRYPTION_CONFIG } from '@/lib/encryptionConfig';

export interface ILoadingPlanModelState extends Document {
  modelKey: string;
  modelVersion: string;
  trainedAt: Date;
  source: 'python_sklearn' | 'ts_ensemble' | 'closed_loop_feedback';
  historicalContainersAnalyzed: number;
  historicalShipmentsAnalyzed: number;
  historicalReceiptsAnalyzed: number;
  trainingPairCount: number;
  confirmedFeedbackCount: number;
  metrics: {
    selectionRocAuc: number;
    selectionAccuracy: number;
    splitRatioMae: number;
    containerCbmAvg: number;
    containerCbmStd: number;
    containerPayloadKgAvg: number;
    avgMatchedF1Pct: number | null;
    avgMatchedAccuracyPct: number | null;
    anomalyFlaggedInStock?: number;
    rlAvgEpisodeReward?: number;
    rlStatesLearned?: number;
    nlpAccuracy?: number;
    clusteringSilhouette?: number;
    clusteringAlgorithm?: string;
    clusteringCoreSilhouette?: number;
    dbscanOutlierPct?: number;
    oofErrorMae?: number;
    gnnEdgeDensity?: number;
    gnnNodesCount?: number;
  };
  driftStatus?: {
    checkedAt?: Date | string;
    status: 'HEALTHY' | 'MODERATE_DRIFT' | 'DRIFT_ALERT';
    overallDriftPct: number;
    densityDriftPct: number;
    cbmDriftPct: number;
    riskMixDriftPct: number;
    newRecordsSinceTrain: number;
    hoursSinceTrain: number;
    autoRetrainTriggered: boolean;
    lastTriggerReason?: string;
  };
  gnnModel?: {
    nodes: string[];
    nodeEmbeddings: Record<string, number[]>;
    coLoadingAffinity: Record<string, number>;
    spatialCompatibilityRules: Record<string, number>;
  };
  nlpModel?: {
    vocabularySize: number;
    classes: string[];
    accuracy: number;
    idfWeights: Record<string, number>;
    classCoefficients: Record<string, Record<string, number>>;
    classIntercepts: Record<string, number>;
  };
  clusteringModel?: {
    algorithm?: string;
    eps?: number;
    minSamples?: number;
    nClusters: number;
    outlierCount?: number;
    outlierPct?: number;
    silhouetteScore: number;
    coreSilhouetteScore?: number;
    featureMeans: number[];
    featureStds: number[];
    clusters: Array<{
      clusterId: number;
      label: string;
      stackingZone: 'FLOOR_HEAVY' | 'LOWER_DENSE' | 'MID_STANDARD' | 'UPPER_LIGHT' | 'TOP_BULKY' | 'DBSCAN_OUTLIER';
      radiusScaled?: number;
      isOutlierCluster?: boolean;
      centroidRaw: { cbmPerCtn: number; wtPerCtn: number; density: number };
      sampleCount: number;
      avgLoadRate: number;
    }>;
  };
  anomalyDetection?: {
    trainedAt?: Date | string;
    contaminationRate: number;
    globalDensityBounds: { min: number; max: number; median: number; iqr: number };
    globalWtPerCtnBounds: { min: number; max: number; median: number };
    globalCbmPerCtnBounds: { min: number; max: number; median: number };
    categoryStats: Record<
      string,
      {
        densityMean: number;
        densityStd: number;
        wtPerCtnMedian: number;
        cbmPerCtnMedian: number;
        sampleCount: number;
      }
    >;
  };
  rlPolicy?: {
    algorithm: string;
    alpha: number;
    gamma: number;
    epsilon: number;
    episodesTrained: number;
    avgReward: number;
    qTable: Record<string, number>;
    stateActionCounts: Record<string, number>;
  };
  tfModelWeights?: any;
  learnedConstraints: {
    targetCbm: number;
    maxCbm: number;
    tareWeightKg: number;
    targetMaxPayloadKg: number;
    hardMaxPayloadKg: number;
    maxGrossWeightKg: number;
    maxCustomPerContainer: number;
    maxCopyPerContainer: number;
    maxBatteryPerContainer: number;
    maxRiskyCbmRatio: number;
    groupProfiles: Record<
      string,
      {
        warehouses: string[];
        cityLabel: string;
        canCombineWarehouses: boolean;
        avgCbm: number;
        avgPayloadKg: number;
        avgItems: number;
        avgSplitCount: number;
      }
    >;
  };
  featureWeights: {
    classifierFeatureImportances: Record<string, number>;
    splitRegressorImportances: Record<string, number>;
    logisticCoefficients: Record<string, number>;
    logisticIntercept: number;
    typeLoadRates: Record<string, { loadRate: number; splitRate: number; avgSplitFraction: number; sampleCount: number }>;
    categoryLoadRates: Record<string, { loadRate: number; splitRate: number; avgSplitFraction: number; sampleCount: number }>;
    warehouseLoadRates: Record<string, { loadRate: number; avgAgeDays: number; sampleCount: number }>;
    markaLoadRates: Record<string, { loadRate: number; avgSplitFraction: number; sampleCount: number }>;
  };
  feedbackCalibration: {
    itemLoadBias: Record<string, number>;
    itemSplitRatioOverride: Record<string, number>;
    markaLoadBias: Record<string, number>;
    categorySplitBias: Record<string, number>;
    fifoWeightMultiplier: number;
    cbmTargetAdjustment: number;
    riskyShareAdjustment: number;
    recentMatchLogs: Array<{
      matchedAt: Date;
      predictedAlias: string;
      actualContainer: string;
      warehouseGroup: string;
      f1Pct: number;
      overallAccuracyPct: number;
      notes: string;
    }>;
  };
  updatedAt: Date;
  createdAt: Date;
}

const LoadingPlanModelStateSchema = new Schema<ILoadingPlanModelState>(
  {
    modelKey: { type: String, required: true, unique: true, default: 'primary_loading_plan_model' },
    modelVersion: { type: String, default: 'lp-ml-v1' },
    trainedAt: { type: Date, default: Date.now },
    source: {
      type: String,
      enum: ['python_sklearn', 'ts_ensemble', 'closed_loop_feedback'],
      default: 'ts_ensemble',
    },
    historicalContainersAnalyzed: { type: Number, default: 0 },
    historicalShipmentsAnalyzed: { type: Number, default: 0 },
    historicalReceiptsAnalyzed: { type: Number, default: 0 },
    trainingPairCount: { type: Number, default: 0 },
    confirmedFeedbackCount: { type: Number, default: 0 },
    metrics: { type: Schema.Types.Mixed, default: {} },
    anomalyDetection: { type: Schema.Types.Mixed, default: {} },
    rlPolicy: { type: Schema.Types.Mixed, default: {} },
    nlpModel: { type: Schema.Types.Mixed, default: {} },
    clusteringModel: { type: Schema.Types.Mixed, default: {} },
    gnnModel: { type: Schema.Types.Mixed, default: {} },
    driftStatus: { type: Schema.Types.Mixed, default: {} },
    tfModelWeights: { type: Schema.Types.Mixed, default: null },
    learnedConstraints: { type: Schema.Types.Mixed, default: {} },
    featureWeights: { type: Schema.Types.Mixed, default: {} },
    feedbackCalibration: { type: Schema.Types.Mixed, default: {} },
  },
  {
    timestamps: true,
    strict: false,
  }
);


// End-to-End Application-Layer Encryption (AES-256-GCM + Blind Indexes)
if (MODEL_ENCRYPTION_CONFIG.LoadingPlanModelState) { LoadingPlanModelStateSchema.plugin(mongooseEncryptPlugin, MODEL_ENCRYPTION_CONFIG.LoadingPlanModelState); }
export default createPgAwareModel(mongoose.models.LoadingPlanModelState ||
  mongoose.model<ILoadingPlanModelState>('LoadingPlanModelState', LoadingPlanModelStateSchema));
