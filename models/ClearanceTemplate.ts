import mongoose, { Schema, Document } from 'mongoose';
import { createPgAwareModel } from '@/lib/pgModelAdapter';
import { mongooseEncryptPlugin } from '@/lib/mongooseEncryptPlugin';
import { MODEL_ENCRYPTION_CONFIG } from '@/lib/encryptionConfig';

export type ClearanceTemplateFormatId =
  | 'STANDARD_3SHEET_PL_CI'
  | 'COMPACT_SINGLE_SHEET'
  | 'MULTI_MARKA_CUSTOMS_SPLIT';

export interface IClearancePartyPreset {
  name: string;
  exporterText: string;
  consigneeText: string;
  portOfDischarge: string;
  finalDestination: string;
  paymentTerms: string;
  preCarriageBy: string;
  currencyLabel: string;
  stampTitle: string;
  stampSubtitle: string;
  stampColorHex?: string;
}

export interface IClearanceTemplate extends Document {
  templateKey: string;
  label: string;
  formatId: ClearanceTemplateFormatId;
  exporterText: string;
  consigneeText: string;
  portOfDischarge: string;
  finalDestination: string;
  paymentTerms: string;
  preCarriageBy: string;
  currencyLabel: string;
  stampTitle: string;
  stampSubtitle: string;
  stampColorHex: string;
  isDefault: boolean;
  createdBy?: string;
  updatedAt?: Date;
}

const ClearanceTemplateSchema = new Schema<IClearanceTemplate>(
  {
    templateKey: { type: String, required: true, unique: true, trim: true, index: true },
    label: { type: String, required: true, trim: true },
    formatId: {
      type: String,
      enum: ['STANDARD_3SHEET_PL_CI', 'COMPACT_SINGLE_SHEET', 'MULTI_MARKA_CUSTOMS_SPLIT'],
      default: 'STANDARD_3SHEET_PL_CI',
    },
    exporterText: { type: String, required: true },
    consigneeText: { type: String, required: true },
    portOfDischarge: { type: String, default: 'MUNDRA, INDIA' },
    finalDestination: { type: String, default: 'KATHUWAS, RJ (CIF)' },
    paymentTerms: { type: String, default: 'AT SIGHT' },
    preCarriageBy: { type: String, default: 'BY SEA' },
    currencyLabel: { type: String, default: 'IN $ (USD)' },
    stampTitle: { type: String, default: 'AUTHORIZED EXPORT STAMP' },
    stampSubtitle: { type: String, default: 'PRECISE SOLUTIONS (HK) LIMITED' },
    stampColorHex: { type: String, default: '#C81E1E' },
    isDefault: { type: Boolean, default: false },
    createdBy: { type: String, default: 'system' },
  },
  { timestamps: true }
);


// End-to-End Application-Layer Encryption (AES-256-GCM + Blind Indexes)
if (MODEL_ENCRYPTION_CONFIG.ClearanceTemplate) { ClearanceTemplateSchema.plugin(mongooseEncryptPlugin, MODEL_ENCRYPTION_CONFIG.ClearanceTemplate); }
export default createPgAwareModel(mongoose.models.ClearanceTemplate ||
  mongoose.model<IClearanceTemplate>('ClearanceTemplate', ClearanceTemplateSchema));
