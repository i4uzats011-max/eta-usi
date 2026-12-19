import mongoose, { Schema, Document, Model } from 'mongoose';
import { createPgAwareModel } from '@/lib/pgModelAdapter';
import { mongooseEncryptPlugin } from '@/lib/mongooseEncryptPlugin';
import { MODEL_ENCRYPTION_CONFIG } from '@/lib/encryptionConfig';

export interface ITrackingQuery extends Document {
  token: string;
  receiptNo: string;
  marka?: string;
  senderName?: string;
  senderPhone?: string;
  message: string;
  reply?: string;
  replyAt?: Date | null;
  repliedBy?: string;
  status: 'Pending' | 'Answered' | 'Closed';
  createdAt: Date;
  updatedAt: Date;
}

const TrackingQuerySchema = new Schema<ITrackingQuery>(
  {
    token: { type: String, required: true, index: true, trim: true },
    receiptNo: { type: String, required: true, index: true, trim: true },
    marka: { type: String, default: '', trim: true },
    senderName: { type: String, default: '', trim: true },
    senderPhone: { type: String, default: '', trim: true },
    message: { type: String, required: true, trim: true },
    reply: { type: String, default: '', trim: true },
    replyAt: { type: Date, default: null },
    repliedBy: { type: String, default: '', trim: true },
    status: { type: String, enum: ['Pending', 'Answered', 'Closed'], default: 'Pending' }
  },
  {
    timestamps: true
  }
);


// End-to-End Application-Layer Encryption (AES-256-GCM + Blind Indexes)
if (MODEL_ENCRYPTION_CONFIG.TrackingQuery) { TrackingQuerySchema.plugin(mongooseEncryptPlugin, MODEL_ENCRYPTION_CONFIG.TrackingQuery); }
const TrackingQuery: Model<ITrackingQuery> =
  mongoose.models.TrackingQuery ||
  mongoose.model<ITrackingQuery>('TrackingQuery', TrackingQuerySchema);

export default createPgAwareModel(TrackingQuery);
