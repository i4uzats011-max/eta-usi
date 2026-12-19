import mongoose, { Schema, Document } from 'mongoose';
import { createPgAwareModel } from '@/lib/pgModelAdapter';
import { mongooseEncryptPlugin } from '@/lib/mongooseEncryptPlugin';
import { MODEL_ENCRYPTION_CONFIG } from '@/lib/encryptionConfig';

export interface IWhatsappQaVector extends Document {
  chatKey: string;
  accountOwnerPhone?: string;
  accountOwnerLast10?: string;
  senderName?: string;
  phoneNumber?: string;
  messageType?: 'text' | 'image' | 'document' | 'voice' | 'chat_history_sync' | 'notification';
  questionText: string;
  imageSummary?: string;
  normalizedTokens: string[];
  vectorWeights: Record<string, number>;
  replyText: string;
  replySource: 'HUMAN_OPERATOR' | 'ML_DB_MATCH' | 'ML_RATE_ESTIMATOR' | 'ML_VECTOR_MEMORY';
  confidenceScore: number;
  wasRepliedByBot: boolean;
  learnedFromHuman: boolean;
  matchedReceipt?: string;
  extractedMarkas?: string[];
  extractedContainers?: string[];
  extractedReceipts?: string[];
  partyProfileId?: string;
  partyVerifiedMatch?: boolean;
  createdAt: Date;
  updatedAt: Date;
}

const WhatsappQaVectorSchema = new Schema<IWhatsappQaVector>(
  {
    chatKey: { type: String, required: true, index: true },
    accountOwnerPhone: { type: String, default: '', index: true },
    accountOwnerLast10: { type: String, default: '', index: true },
    senderName: { type: String, default: '' },
    phoneNumber: { type: String, default: '', index: true },
    messageType: {
      type: String,
      enum: ['text', 'image', 'document', 'voice', 'chat_history_sync', 'notification'],
      default: 'text',
    },
    questionText: { type: String, required: true },
    imageSummary: { type: String, default: '' },
    normalizedTokens: { type: [String], default: [], index: true },
    vectorWeights: { type: Schema.Types.Mixed, default: {} },
    replyText: { type: String, default: '' },
    replySource: {
      type: String,
      enum: ['HUMAN_OPERATOR', 'ML_DB_MATCH', 'ML_RATE_ESTIMATOR', 'ML_VECTOR_MEMORY'],
      default: 'ML_DB_MATCH',
    },
    confidenceScore: { type: Number, default: 0 },
    wasRepliedByBot: { type: Boolean, default: false, index: true },
    learnedFromHuman: { type: Boolean, default: false, index: true },
    matchedReceipt: { type: String, default: '' },
    extractedMarkas: { type: [String], default: [] },
    extractedContainers: { type: [String], default: [] },
    extractedReceipts: { type: [String], default: [] },
    partyProfileId: { type: String, default: '', index: true },
    partyVerifiedMatch: { type: Boolean, default: false },
  },
  { timestamps: true }
);

WhatsappQaVectorSchema.index({ createdAt: -1 });


// End-to-End Application-Layer Encryption (AES-256-GCM + Blind Indexes)
if (MODEL_ENCRYPTION_CONFIG.WhatsappQaVector) { WhatsappQaVectorSchema.plugin(mongooseEncryptPlugin, MODEL_ENCRYPTION_CONFIG.WhatsappQaVector); }
export default createPgAwareModel((mongoose.models.WhatsappQaVector as mongoose.Model<IWhatsappQaVector>) ||
  mongoose.model<IWhatsappQaVector>('WhatsappQaVector', WhatsappQaVectorSchema));
