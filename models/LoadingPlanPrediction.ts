import mongoose, { Schema, Document } from 'mongoose';
import { createPgAwareModel } from '@/lib/pgModelAdapter';
import { mongooseEncryptPlugin } from '@/lib/mongooseEncryptPlugin';
import { MODEL_ENCRYPTION_CONFIG } from '@/lib/encryptionConfig';

export interface IPredictedLoadingItem {
  receiptId: string;
  receipt: string;
  warehouse: string;
  date: string;
  dateAnomaly?: boolean;
  fifoAgeDays: number;
  fifoRank: number;
  party: string;
  mainMarka: string;
  subMarka: string;
  packaging: string;
  commodity: string;
  english: string;
  chinese: string;
  itemUse: string;
  hsnCode: string;
  notes: string;
  remarks: string;
  isLabblerGoods: boolean;
  cargoType: 'normal' | 'custom' | 'copy' | 'battery';
  riskLevel: 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL';
  riskScore: number;
  unitDriftScore?: number;
  packagingVarianceFlag?: boolean;
  indiaCustomsRule: string;
  chinaCustomsRule: string;
  availableQty: number;
  availableCbm: number;
  availableWeightKg: number;
  plannedQty: number;
  plannedCbm: number;
  plannedWeightKg: number;
  isPartialSplit: boolean;
  splitFraction: number;
  densityKgPerCbm: number;
  mlSelectionScore: number;
  mlPredictedLoadProb: number;
  mlPredictedSplitRatio: number;
  rlPolicyBonus?: number;
  anomalyDetected?: boolean;
  anomalyScore?: number;
  anomalyReasons?: string[];
  nlpPredictedRiskClass?: string;
  nlpRiskConfidence?: number;
  stackingClusterId?: number;
  stackingClusterLabel?: string;
  stackingZone?: string;
  gnnSpatialScore?: number;
  spatialPlacement?: {
    bay: number; // 1 (Nose) .. 4 (Door)
    layer: 'FLOOR' | 'MID' | 'TOP';
    side: 'LEFT' | 'CENTER' | 'RIGHT';
  };
  selectionReason: string;
}

export interface ILoadingPlanPrediction extends Document {
  predictionBatchId: string;
  warehouseGroup: string;
  warehouses: string[];
  suggestedPlanAlias: string;
  planSequence: number;
  containerSlot?: number;
  containerSlotLabel?: string;
  optionKey?: string;
  optionStrategyLabel?: string;
  status: 'Predicted' | 'Frozen' | 'Applied' | 'Matched' | 'Confirmed' | 'Archived';
  frozenAt?: Date | null;
  archivedAt?: Date | null;
  calibratedAt?: Date | null;
  optionComparisonSummary?: Array<{
    optionKey: string;
    suggestedPlanAlias: string;
    overallAccuracyPct: number;
    failureRatePct: number;
    receiptF1: number;
    quantityMatchPct: number;
    cbmDiff: number;
    isWinner: boolean;
  }>;
  appliedContainer?: string;
  appliedAt?: Date | null;
  createdBy?: string;
  modelVersion: string;
  targetSpecs: {
    targetCbm: number;
    maxCbm: number;
    tareWeightKg: number;
    targetMaxPayloadKg: number;
    hardMaxPayloadKg: number;
    maxGrossWeightKg: number;
    fifoWeight: number;
    riskSplitEnabled: boolean;
  };
  predictedTotals: {
    totalCbm: number;
    totalPayloadKg: number;
    tareWeightKg: number;
    totalGrossWeightKg: number;
    totalCartons: number;
    itemCount: number;
    normalCbm: number;
    riskyCbm: number;
    riskyCbmPct: number;
    riskyItemCount: number;
    riskyItemPct?: number;
    safeCbm?: number;
    safeCbmPct?: number;
    safeItemCount?: number;
    safeItemPct?: number;
    requiredSafeCbmPct?: number;
    safeVsRequiredDeltaPct?: number;
    moderateItemCount?: number;
    moderateCbm?: number;
    moderateCbmPct?: number;
    riskyTierItemCount?: number;
    riskyTierCbm?: number;
    riskyTierCbmPct?: number;
    veryRiskyItemCount?: number;
    veryRiskyCbm?: number;
    veryRiskyCbmPct?: number;
    customCount: number;
    copyCount: number;
    batteryCount: number;
    avgFifoAgeDays: number;
    cbmUtilizationPct: number;
    payloadUtilizationPct: number;
    densityKgPerCbm: number;
    complianceScore: number;
  };
  warehouseRiskAssessment?: {
    warehouseTotalCbm: number;
    warehouseTotalItems: number;
    warehouseSafeCbm: number;
    warehouseSafeCbmPct: number;
    warehouseSafeItemCount: number;
    warehouseSafeItemPct: number;
    warehouseModerateCbm: number;
    warehouseModerateCbmPct: number;
    warehouseModerateCount: number;
    warehouseRiskyCbm: number;
    warehouseRiskyCbmPct: number;
    warehouseRiskyCount: number;
    warehouseVeryRiskyCbm: number;
    warehouseVeryRiskyCbmPct: number;
    warehouseVeryRiskyCount: number;
    requiredSafeCbmPct: number;
    targetContainerRiskyCbmPct: number;
    evenSlotRiskyCbmBudget: number;
    monthlyClearanceRegime: 'SMOOTH' | 'MODERATE' | 'STRICT';
    monthNumber: number;
    monthLabel: string;
    avgTransitDays?: number;
    globalAvgTransitDays?: number;
    historicalMonthRiskyPct?: number;
    newsAlertActive: boolean;
    riskAdjustmentPct: number;
    rationale: string;
  };
  bisRequirementsSummary?: {
    bisItemCount: number;
    bisCbm: number;
    bisCbmPct: number;
    qcoCategories: Array<{
      ruleName: string;
      count: number;
      cbm: number;
      receipts: string[];
    }>;
    checklist: string[];
  };
  items: IPredictedLoadingItem[];
  deferredItemsSummary: Array<{
    receipt: string;
    warehouse: string;
    commodity: string;
    date: string;
    remainingQty: number;
    remainingCbm: number;
    remainingWeightKg: number;
    riskLevel: string;
    cargoType: string;
    reason: string;
  }>;
  customsComplianceReport: {
    passed: boolean;
    indiaRiskLevel: 'LOW' | 'MEDIUM' | 'HIGH';
    chinaRiskLevel: 'LOW' | 'MEDIUM' | 'HIGH';
    indiaRulesTriggered: string[];
    chinaRulesTriggered: string[];
    warnings: string[];
    recommendations: string[];
  };
  anomalyReport?: {
    flaggedCount: number;
    criticalCount: number;
    avgAnomalyScore: number;
    flaggedItems: Array<{
      receipt: string;
      warehouse: string;
      commodity: string;
      anomalyScore: number;
      reasons: string[];
    }>;
  };
  rlPolicySummary?: {
    rlAvgQBonus: number;
    partialSplitActionsChosen: number;
    estimatedEpisodeReward: number;
  };
  stackingSummary?: {
    floorHeavyCbm: number;
    lowerDenseCbm: number;
    midStandardCbm: number;
    upperLightCbm: number;
    topBulkyCbm: number;
    stackingEfficiencyScore: number;
    gnnSpatialCohesionScore?: number;
    axleBalanceScore?: number;
    bayBreakdown?: Array<{ bay: number; cbm: number; weightKg: number; items: number }>;
  };
  aiAgentReview?: string;
  feedbackMatch?: {
    matchedContainer: string;
    matchedAt: Date;
    matchMethod: 'applied_direct' | 'auto_matched' | 'manual_matched';
    receiptPrecision: number;
    receiptRecall: number;
    receiptF1: number;
    quantityMatchPct: number;
    cbmDiff: number;
    weightDiffKg: number;
    overallAccuracyPct: number;
    actualTotals?: {
      totalCbm: number;
      totalPayloadKg: number;
      totalCartons: number;
      itemCount: number;
    };
    missedReceipts: Array<{
      receipt: string;
      warehouse: string;
      commodity: string;
      actualQty: number;
      actualCbm: number;
      actualWeightKg: number;
      cargoType: string;
    }>;
    extraPredictedReceipts: Array<{
      receipt: string;
      warehouse: string;
      commodity: string;
      plannedQty: number;
      plannedCbm: number;
    }>;
    splitDiffs: Array<{
      receipt: string;
      commodity: string;
      predictedQty: number;
      actualQty: number;
      diffQty: number;
    }>;
    learnedAdjustments: string[];
  } | null;
  createdAt: Date;
  updatedAt: Date;
}

const LoadingPlanPredictionSchema = new Schema<ILoadingPlanPrediction>(
  {
    predictionBatchId: { type: String, required: true, index: true },
    warehouseGroup: { type: String, required: true, index: true },
    warehouses: { type: [String], default: [] },
    suggestedPlanAlias: { type: String, required: true, trim: true },
    planSequence: { type: Number, default: 1 },
    containerSlot: { type: Number, default: 1, index: true },
    containerSlotLabel: { type: String, default: 'C1', trim: true },
    optionKey: { type: String, default: 'P1', trim: true },
    optionStrategyLabel: { type: String, default: 'FIFO + Balanced ML', trim: true },
    status: {
      type: String,
      enum: ['Predicted', 'Frozen', 'Applied', 'Matched', 'Confirmed', 'Archived'],
      default: 'Predicted',
      index: true,
    },
    frozenAt: { type: Date, default: null },
    archivedAt: { type: Date, default: null },
    calibratedAt: { type: Date, default: null },
    optionComparisonSummary: { type: Schema.Types.Mixed, default: [] },
    appliedContainer: { type: String, default: '', index: true, trim: true },
    appliedAt: { type: Date, default: null },
    createdBy: { type: String, default: 'admin', trim: true },
    modelVersion: { type: String, default: 'lp-ml-v1' },
    targetSpecs: { type: Schema.Types.Mixed, default: {} },
    predictedTotals: { type: Schema.Types.Mixed, default: {} },
    items: { type: Schema.Types.Mixed, default: [] },
    deferredItemsSummary: { type: Schema.Types.Mixed, default: [] },
    customsComplianceReport: { type: Schema.Types.Mixed, default: {} },
    aiAgentReview: { type: String, default: '' },
    feedbackMatch: { type: Schema.Types.Mixed, default: null },
  },
  {
    timestamps: true,
    strict: false,
  }
);

LoadingPlanPredictionSchema.index({ warehouseGroup: 1, createdAt: -1 });
LoadingPlanPredictionSchema.index({ status: 1, createdAt: -1 });
LoadingPlanPredictionSchema.index({ appliedContainer: 1, status: 1 });


// End-to-End Application-Layer Encryption (AES-256-GCM + Blind Indexes)
if (MODEL_ENCRYPTION_CONFIG.LoadingPlanPrediction) { LoadingPlanPredictionSchema.plugin(mongooseEncryptPlugin, MODEL_ENCRYPTION_CONFIG.LoadingPlanPrediction); }
export default createPgAwareModel(mongoose.models.LoadingPlanPrediction ||
  mongoose.model<ILoadingPlanPrediction>('LoadingPlanPrediction', LoadingPlanPredictionSchema));
