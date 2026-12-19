import mongoose, { Schema, Document } from 'mongoose';
import { createPgAwareModel } from '@/lib/pgModelAdapter';
import { mongooseEncryptPlugin } from '@/lib/mongooseEncryptPlugin';
import { MODEL_ENCRYPTION_CONFIG } from '@/lib/encryptionConfig';

export type SalesHeadAlertRuleType = 'ITEM_CATEGORY' | 'MARKA_RISK';
export type SalesHeadAlertSeverity = 'RESTRICTED' | 'HIGH_RISK' | 'WATCH';

export interface ISalesHeadAlertRule extends Document {
  ruleKey?: string;
  ruleType: SalesHeadAlertRuleType;
  name: string;
  keywords: string[];
  severity: SalesHeadAlertSeverity;
  blockAutoLoading: boolean;
  lastPriorityLoading: boolean;
  active: boolean;
  notes?: string;
  createdBy?: string;
  createdAt: Date;
  updatedAt: Date;
}

const SalesHeadAlertRuleSchema = new Schema<ISalesHeadAlertRule>(
  {
    ruleKey: { type: String, index: true, trim: true, default: '' },
    ruleType: {
      type: String,
      required: true,
      enum: ['ITEM_CATEGORY', 'MARKA_RISK'],
      index: true,
    },
    name: { type: String, required: true, trim: true },
    keywords: { type: [String], default: [] },
    severity: {
      type: String,
      enum: ['RESTRICTED', 'HIGH_RISK', 'WATCH'],
      default: 'HIGH_RISK',
    },
    blockAutoLoading: { type: Boolean, default: false },
    lastPriorityLoading: { type: Boolean, default: true },
    active: { type: Boolean, default: true, index: true },
    notes: { type: String, default: '', trim: true },
    createdBy: { type: String, default: 'system', trim: true },
  },
  { timestamps: true }
);


// End-to-End Application-Layer Encryption (AES-256-GCM + Blind Indexes)
if (MODEL_ENCRYPTION_CONFIG.SalesHeadAlertRule) { SalesHeadAlertRuleSchema.plugin(mongooseEncryptPlugin, MODEL_ENCRYPTION_CONFIG.SalesHeadAlertRule); }
export default createPgAwareModel(mongoose.models.SalesHeadAlertRule ||
  mongoose.model<ISalesHeadAlertRule>('SalesHeadAlertRule', SalesHeadAlertRuleSchema));
