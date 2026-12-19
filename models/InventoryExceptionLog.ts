import mongoose, { Schema, Document } from 'mongoose';
import { createPgAwareModel } from '@/lib/pgModelAdapter';
import { mongooseEncryptPlugin } from '@/lib/mongooseEncryptPlugin';
import { MODEL_ENCRYPTION_CONFIG } from '@/lib/encryptionConfig';

export interface IInventoryExceptionLog extends Document {
  recordKey: string;
  receipt: string;
  itemName?: string;
  sku?: string;
  warehouse: string;
  party?: string;
  exceptionType: string;
  received: Record<string, number>;
  loaded: Record<string, number>;
  availableToLoad: Record<string, number>;
  variance: Record<string, number>;
  containerBreakdown: any[];
  status: 'UNRESOLVED' | 'RESOLVED';
  firstDetectedAt: Date;
  lastDetectedAt: Date;
  resolvedAt?: Date;
  resolvedBy?: string;
  resolutionMethod?: string;
  resolutionNotes?: string;
}

const InventoryExceptionLogSchema = new Schema<IInventoryExceptionLog>(
  {
    recordKey: { type: String, required: true, unique: true, index: true },
    receipt: { type: String, required: true, index: true },
    itemName: { type: String, default: '' },
    sku: { type: String, default: '' },
    warehouse: { type: String, required: true, index: true },
    party: { type: String, default: '', index: true },
    exceptionType: { type: String, required: true },
    received: { type: Schema.Types.Mixed, default: {} },
    loaded: { type: Schema.Types.Mixed, default: {} },
    availableToLoad: { type: Schema.Types.Mixed, default: {} },
    variance: { type: Schema.Types.Mixed, default: {} },
    containerBreakdown: { type: Schema.Types.Mixed, default: [] },
    status: { type: String, enum: ['UNRESOLVED', 'RESOLVED'], default: 'UNRESOLVED', index: true },
    firstDetectedAt: { type: Date, default: Date.now },
    lastDetectedAt: { type: Date, default: Date.now },
    resolvedAt: { type: Date },
    resolvedBy: { type: String, default: '' },
    resolutionMethod: { type: String, default: '' },
    resolutionNotes: { type: String, default: '' },
  },
  { timestamps: true }
);


// End-to-End Application-Layer Encryption (AES-256-GCM + Blind Indexes)
if (MODEL_ENCRYPTION_CONFIG.InventoryExceptionLog) { InventoryExceptionLogSchema.plugin(mongooseEncryptPlugin, MODEL_ENCRYPTION_CONFIG.InventoryExceptionLog); }
export default createPgAwareModel((mongoose.models.InventoryExceptionLog as mongoose.Model<IInventoryExceptionLog>) ||
  mongoose.model<IInventoryExceptionLog>('InventoryExceptionLog', InventoryExceptionLogSchema));
