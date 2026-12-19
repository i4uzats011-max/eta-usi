import mongoose, { Schema, Document } from 'mongoose';
import { createPgAwareModel } from '@/lib/pgModelAdapter';
import { mongooseEncryptPlugin } from '@/lib/mongooseEncryptPlugin';
import { MODEL_ENCRYPTION_CONFIG } from '@/lib/encryptionConfig';
import { LoadingRiskTier, LoadingZone } from '@/models/DraftLoadingPlan';

export type FrozenPlanSource = 'DIRECT_FREEZE' | 'UPLOADED_EXCEL';
export type FrozenPlanStatus = 'IN_PROCESS_CHINA' | 'ACTUAL_LOADED' | 'RELEASED';

export interface IFrozenPlanItem {
  receipt_id?: string;
  receipt: string;
  warehouse: string;
  main_marka: string;
  sub_marka?: string;
  party?: string;
  commodity: string;
  english?: string;
  date?: string;
  loaded_cartons: number;
  loaded_cbm: number;
  loaded_weight_kg: number;
  zone?: LoadingZone;
  risk_tier?: LoadingRiskTier;
  notes?: string;
}

export interface IFrozenLoadingPlan extends Document {
  freeze_id: string;
  plan_name: string;
  warehouse: string;
  source: FrozenPlanSource;
  source_filename: string;
  status: FrozenPlanStatus;
  notes: string;
  total_cartons: number;
  total_cbm: number;
  total_weight_kg: number;
  item_count: number;
  items: IFrozenPlanItem[];
  frozen_at: Date;
  loaded_at?: Date | null;
  released_at?: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

const FrozenLoadingPlanSchema = new Schema<IFrozenLoadingPlan>(
  {
    freeze_id: { type: String, required: true, unique: true, index: true },
    plan_name: { type: String, required: true },
    warehouse: { type: String, default: 'CHINA', index: true },
    source: {
      type: String,
      enum: ['DIRECT_FREEZE', 'UPLOADED_EXCEL'],
      default: 'DIRECT_FREEZE',
    },
    source_filename: { type: String, default: '' },
    status: {
      type: String,
      enum: ['IN_PROCESS_CHINA', 'ACTUAL_LOADED', 'RELEASED'],
      default: 'IN_PROCESS_CHINA',
      index: true,
    },
    notes: { type: String, default: '' },
    total_cartons: { type: Number, default: 0 },
    total_cbm: { type: Number, default: 0 },
    total_weight_kg: { type: Number, default: 0 },
    item_count: { type: Number, default: 0 },
    items: { type: Schema.Types.Mixed, default: [] },
    frozen_at: { type: Date, default: Date.now },
    loaded_at: { type: Date, default: null },
    released_at: { type: Date, default: null },
  },
  { timestamps: true, strict: false }
);

FrozenLoadingPlanSchema.index({ status: 1, frozen_at: -1 });


// End-to-End Application-Layer Encryption (AES-256-GCM + Blind Indexes)
if (MODEL_ENCRYPTION_CONFIG.FrozenLoadingPlan) { FrozenLoadingPlanSchema.plugin(mongooseEncryptPlugin, MODEL_ENCRYPTION_CONFIG.FrozenLoadingPlan); }
export default createPgAwareModel(mongoose.models.FrozenLoadingPlan ||
  mongoose.model<IFrozenLoadingPlan>('FrozenLoadingPlan', FrozenLoadingPlanSchema));
