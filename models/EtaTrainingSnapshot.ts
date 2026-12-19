import mongoose, { Schema, Document } from 'mongoose';
import { createPgAwareModel } from '@/lib/pgModelAdapter';
import { mongooseEncryptPlugin } from '@/lib/mongooseEncryptPlugin';
import { MODEL_ENCRYPTION_CONFIG } from '@/lib/encryptionConfig';

export interface INewsSnapshotItem {
  title: string;
  category: string;
  source: string;
  publishedAt?: Date | string;
}

export interface IEtaTrainingSnapshot extends Document {
  snapshotDate: string;          // YYYY-MM-DD (IST) e.g. '2026-11-30'
  container: string;             // Internal container alias e.g. 'USSI-355'
  containerNumber: string;       // ISO carrier box no.
  blNumber: string;

  // 1. Shipping Line parameters
  shippingLine: string;
  normalizedCarrier: string;

  // 2. Origin Warehouse, Destination & Transport Mode parameters
  warehouse: string;
  shippedFrom: string;
  shippedTo: string;
  destinationPort: string;
  transportMode: string;         // 'SEA_TO_RAIL_TO_ICD' | 'SEA_DIRECT_ROAD'
  currentTransportMode: string;  // Dynamic current leg: 'OCEAN_VESSEL' | 'SEA_PORT' | 'RAIL_RAKE' | 'ICD_CUSTOMS' | 'LOCAL_ROAD' | 'DELIVERED'
  transportModeTransitions: string[];
  isRailOut: boolean;
  seaPortKey: string;
  dryPortKey: string;
  railDistanceKm: number;

  // 3. Loading Time & Calendar parameters
  earliestReceiptDate?: string;
  loadingDate: string;
  loadingDayOfWeek: number | null; // 0 (Sun) - 6 (Sat)
  loadingMonth: number | null;     // 1 - 12
  daysSinceLoading: number | null;

  // 4. Port & ETA milestone parameters
  rawEta: string;
  portDate: string;
  railOutDate?: string;
  estimatedDestinationDate: string;
  predictedEta: string;
  previousEta: string;
  railTransitDays: number;
  clearanceDays: number;

  // 4b. Point-by-Point Next-Step Duration Predictions & Actuals (days)
  step1ReceiptToLoadDays?: number | null;
  step2LoadToPortDays?: number | null;
  step3PortToRailDays?: number | null;
  step4RailToDryPortDays?: number | null;
  step5DryPortToEtaDays?: number | null;
  step6EtaToDeliveryDays?: number | null;
  predictedRailOutDate?: string;
  predictedDeliveryDate?: string;
  actualPortToDryPortDays?: number | null;
  actualDryPortToDeliveryDays?: number | null;
  remarkTimelineOffsets?: Array<{
    date: string;
    remark: string;
    daysFromReceipt: number | null;
    daysFromLoading: number | null;
    daysFromPort: number | null;
    daysToDelivery: number | null;
  }>;
  pairwiseMilestoneIntervals?: Array<{
    fromKey: string;
    toKey: string;
    fromDate: string;
    toDate: string;
    days: number;
    learnedAvgDays: number | null;
    errorMarginDays: number | null;
  }>;

  // 5. Predictive Model Outputs & ML Error Audit
  oceanTransitDaysUsed: number;
  historicalSampleCount: number;
  modelPredictedEta: string;
  modelPredictedTotalDays: number | null;
  modelConfidence: number;         // 0.0 - 1.0
  modelFactors: string[];
  mlErrorsDetected?: boolean;
  mlErrorReasons?: string[];
  mlRecommendedMethod?: string;
  mlCorrectionApplied?: boolean;
  etaMethodUsed?: string;

  // 6. Trade & Shipping News Risk Parameters
  newsCount: number;
  hasCustomsNews: boolean;
  hasCongestionNews: boolean;
  hasRedSeaOrLineNews: boolean;
  hasWeatherOrRailNews: boolean;
  newsRiskScore: number;           // 0 - 100
  newsSnapshot: INewsSnapshotItem[];

  // 7. Ground-Truth Labels (populated on Dry Port arrival / Delivery for ML supervised training)
  containerStatus: string;
  isDelivered: boolean;
  actualDryPortDate: string;
  actualDeliveryDate: string;
  actualTotalTransitDays: number | null;
  etaErrorDays: number | null;     // actualDelivery - predictedEta (positive = late, negative = early)

  recordedSource: string;
  createdAt: Date;
  updatedAt: Date;
}

const NewsSnapshotItemSchema = new Schema<INewsSnapshotItem>(
  {
    title: { type: String, default: '' },
    category: { type: String, default: 'trade_policy' },
    source: { type: String, default: 'Maritime News' },
    publishedAt: { type: Schema.Types.Mixed, default: null },
  },
  { _id: false }
);

const EtaTrainingSnapshotSchema = new Schema<IEtaTrainingSnapshot>(
  {
    snapshotDate: { type: String, required: true, index: true },
    container: { type: String, required: true, index: true, trim: true },
    containerNumber: { type: String, default: '', index: true, trim: true },
    blNumber: { type: String, default: '', trim: true },

    shippingLine: { type: String, default: '', index: true, trim: true },
    normalizedCarrier: { type: String, default: '', trim: true },

    warehouse: { type: String, default: '', index: true, trim: true },
    shippedFrom: { type: String, default: '', trim: true },
    shippedTo: { type: String, default: '', trim: true },
    destinationPort: { type: String, default: '', index: true, trim: true },
    transportMode: { type: String, default: 'SEA_TO_RAIL_TO_ICD', index: true },
    currentTransportMode: { type: String, default: 'OCEAN_VESSEL', index: true },
    transportModeTransitions: { type: [String], default: [] },
    isRailOut: { type: Boolean, default: true },
    seaPortKey: { type: String, default: 'MUNDRA' },
    dryPortKey: { type: String, default: 'DEFAULT_NCR' },
    railDistanceKm: { type: Number, default: 0 },

    earliestReceiptDate: { type: String, default: '' },
    loadingDate: { type: String, default: '' },
    loadingDayOfWeek: { type: Number, default: null },
    loadingMonth: { type: Number, default: null },
    daysSinceLoading: { type: Number, default: null },

    rawEta: { type: String, default: '' },
    portDate: { type: String, default: '' },
    railOutDate: { type: String, default: '' },
    estimatedDestinationDate: { type: String, default: 'Pending' },
    predictedEta: { type: String, default: 'Pending' },
    previousEta: { type: String, default: '' },
    railTransitDays: { type: Number, default: 0 },
    clearanceDays: { type: Number, default: 10 },

    step1ReceiptToLoadDays: { type: Number, default: null },
    step2LoadToPortDays: { type: Number, default: null },
    step3PortToRailDays: { type: Number, default: null },
    step4RailToDryPortDays: { type: Number, default: null },
    step5DryPortToEtaDays: { type: Number, default: null },
    step6EtaToDeliveryDays: { type: Number, default: null },
    predictedRailOutDate: { type: String, default: '' },
    predictedDeliveryDate: { type: String, default: '' },
    actualPortToDryPortDays: { type: Number, default: null },
    actualDryPortToDeliveryDays: { type: Number, default: null },
    remarkTimelineOffsets: { type: [Schema.Types.Mixed], default: [] },
    pairwiseMilestoneIntervals: { type: [Schema.Types.Mixed], default: [] },

    oceanTransitDaysUsed: { type: Number, default: 22 },
    historicalSampleCount: { type: Number, default: 0 },
    modelPredictedEta: { type: String, default: 'Pending' },
    modelPredictedTotalDays: { type: Number, default: null },
    modelConfidence: { type: Number, default: 0.7 },
    modelFactors: { type: [String], default: [] },
    mlErrorsDetected: { type: Boolean, default: false },
    mlErrorReasons: { type: [String], default: [] },
    mlRecommendedMethod: { type: String, default: '' },
    mlCorrectionApplied: { type: Boolean, default: false },
    etaMethodUsed: { type: String, default: 'Empirical Bayesian + Distance Rail + News Risk' },

    newsCount: { type: Number, default: 0 },
    hasCustomsNews: { type: Boolean, default: false },
    hasCongestionNews: { type: Boolean, default: false },
    hasRedSeaOrLineNews: { type: Boolean, default: false },
    hasWeatherOrRailNews: { type: Boolean, default: false },
    newsRiskScore: { type: Number, default: 0 },
    newsSnapshot: { type: [NewsSnapshotItemSchema], default: [] },

    containerStatus: { type: String, default: 'In Transit', index: true },
    isDelivered: { type: Boolean, default: false, index: true },
    actualDryPortDate: { type: String, default: '' },
    actualDeliveryDate: { type: String, default: '' },
    actualTotalTransitDays: { type: Number, default: null },
    etaErrorDays: { type: Number, default: null },

    recordedSource: { type: String, default: 'system' },
  },
  {
    timestamps: true,
    collection: 'eta_training_snapshots',
  }
);

EtaTrainingSnapshotSchema.index({ container: 1, snapshotDate: 1 }, { unique: true });


// End-to-End Application-Layer Encryption (AES-256-GCM + Blind Indexes)
if (MODEL_ENCRYPTION_CONFIG.EtaTrainingSnapshot) { EtaTrainingSnapshotSchema.plugin(mongooseEncryptPlugin, MODEL_ENCRYPTION_CONFIG.EtaTrainingSnapshot); }
export default createPgAwareModel(mongoose.models.EtaTrainingSnapshot ||
  mongoose.model<IEtaTrainingSnapshot>('EtaTrainingSnapshot', EtaTrainingSnapshotSchema), 'eta_training_snapshots');
