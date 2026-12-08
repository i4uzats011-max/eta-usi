import mongoose, { Schema, Document } from 'mongoose';

export interface IWhatsappQaVector extends Document {
  chatKey: string;
  senderName?: string;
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
  createdAt: Date;
  updatedAt: Date;
}

const WhatsappQaVectorSchema = new Schema<IWhatsappQaVector>(
  {
    chatKey: { type: String, required: true, index: true },
    senderName: { type: String, default: '' },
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
  },
  { timestamps: true }
);

WhatsappQaVectorSchema.index({ createdAt: -1 });

export default (mongoose.models.WhatsappQaVector as mongoose.Model<IWhatsappQaVector>) ||
  mongoose.model<IWhatsappQaVector>('WhatsappQaVector', WhatsappQaVectorSchema);
