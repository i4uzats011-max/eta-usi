import mongoose, { Schema, Document } from 'mongoose';
import { createPgAwareModel } from '@/lib/pgModelAdapter';
import { mongooseEncryptPlugin } from '@/lib/mongooseEncryptPlugin';
import { MODEL_ENCRYPTION_CONFIG } from '@/lib/encryptionConfig';
import { ClearanceTemplateFormatId } from '@/models/ClearanceTemplate';

export interface IClearanceSourceDocRecord {
  fileName: string;
  docRole: 'chinese_excel' | 'india_clearance_pdf' | 'bis_doc' | 'supplemental';
  uploadedAt: Date;
  uploadedBy: string;
  itemCount: number;
  summary: string;
}

export interface IClearanceVectorDoc extends Document {
  containerNo: string;
  status: 'Draft' | 'Finalized';
  isDelivered: boolean;
  header: {
    formatId: ClearanceTemplateFormatId;
    templateKey: string;
    invoiceNo: string;
    invoiceDate: string;
    blNo: string;
    vessel: string;
    exporterText: string;
    consigneeText: string;
    portOfDischarge: string;
    finalDestination: string;
    paymentTerms: string;
    preCarriageBy: string;
    currencyLabel: string;
    exchangeRate: number;
    autoStamp: boolean;
    includeReceiptMappingSheet: boolean;
    stampTitle: string;
    stampSubtitle: string;
    stampColorHex: string;
  };
  bisNumbers: string[];
  supplementalNotes: string;
  sourceDocuments: IClearanceSourceDocRecord[];
  items: any[];
  vectorData: {
    semanticText: string;
    tokenWeights: Record<string, number>;
    featureVector: number[];
    totalCtn: number;
    totalQty: number;
    totalNetWtKg: number;
    totalGrossWtKg: number;
    totalCbm: number;
    totalUsd: number;
    uniqueHsnCount: number;
    updatedAt: Date;
  };
  aiSummary?: string;
  revisionCount: number;
  finalizedAt?: Date | null;
  finalizedBy?: string;
  updatedBy?: string;
}

const ClearanceVectorDocSchema = new Schema<IClearanceVectorDoc>(
  {
    containerNo: { type: String, required: true, unique: true, uppercase: true, trim: true },
    status: { type: String, enum: ['Draft', 'Finalized'], default: 'Draft' },
    isDelivered: { type: Boolean, default: false },
    header: { type: Schema.Types.Mixed, default: {} },
    bisNumbers: { type: [String], default: [] },
    supplementalNotes: { type: String, default: '' },
    sourceDocuments: { type: Schema.Types.Mixed, default: [] },
    items: { type: Schema.Types.Mixed, default: [] },
    vectorData: { type: Schema.Types.Mixed, default: {} },
    aiSummary: { type: String, default: '' },
    revisionCount: { type: Number, default: 1 },
    finalizedAt: { type: Date, default: null },
    finalizedBy: { type: String, default: '' },
    updatedBy: { type: String, default: '' },
  },
  { timestamps: true }
);


// End-to-End Application-Layer Encryption (AES-256-GCM + Blind Indexes)
if (MODEL_ENCRYPTION_CONFIG.ClearanceVectorDoc) { ClearanceVectorDocSchema.plugin(mongooseEncryptPlugin, MODEL_ENCRYPTION_CONFIG.ClearanceVectorDoc); }
export default createPgAwareModel(mongoose.models.ClearanceVectorDoc ||
  mongoose.model<IClearanceVectorDoc>('ClearanceVectorDoc', ClearanceVectorDocSchema));
