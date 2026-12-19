import mongoose, { Schema, Document } from 'mongoose';
import { createPgAwareModel } from '@/lib/pgModelAdapter';
import { mongooseEncryptPlugin } from '@/lib/mongooseEncryptPlugin';
import { MODEL_ENCRYPTION_CONFIG } from '@/lib/encryptionConfig';

export interface IAiCommodityBisCache extends Document {
  commodityKey: string; // Uppercase normalized commodity/english name
  sampleName: string;
  bisRequired: boolean;
  bisStandard: string; // e.g. 'IS 9873', 'IS 17043', 'IS 62368', '' if none
  bisEffectiveYm: number; // YYYYMM when India BIS QCO/CRS started, 0 if not BIS
  legalRequirementCategory: string; // 'TOYS_BIS' | 'FOOTWEAR_BIS' | 'ELECTRONICS_BIS' | 'BATTERY_POWER' | 'CHEM_COSMETIC' | 'METAL_QCO' | 'BRAND_IPR' | 'NORMAL_GENERAL' | etc.
  movementRule: 'Movement Allowed' | 'Movement Restricted' | 'Movement Not Allowed';
  baseRiskPct: number; // 10..90
  reasonSimple: string;
  chinaRuleSimple: string;
  indiaRuleSimple: string;
  aiProvider: string;
  verifiedAt: Date;
}

const AiCommodityBisCacheSchema = new Schema<IAiCommodityBisCache>(
  {
    commodityKey: { type: String, required: true, unique: true, index: true },
    sampleName: { type: String, default: '' },
    bisRequired: { type: Boolean, default: false },
    bisStandard: { type: String, default: '' },
    bisEffectiveYm: { type: Number, default: 0 },
    legalRequirementCategory: { type: String, default: 'NORMAL_GENERAL' },
    movementRule: {
      type: String,
      enum: ['Movement Allowed', 'Movement Restricted', 'Movement Not Allowed'],
      default: 'Movement Allowed',
    },
    baseRiskPct: { type: Number, default: 16 },
    reasonSimple: { type: String, default: '' },
    chinaRuleSimple: { type: String, default: '' },
    indiaRuleSimple: { type: String, default: '' },
    aiProvider: { type: String, default: 'groq' },
    verifiedAt: { type: Date, default: Date.now },
  },
  { timestamps: true }
);

AiCommodityBisCacheSchema.index({ bisRequired: 1, bisEffectiveYm: 1 });
AiCommodityBisCacheSchema.index({ legalRequirementCategory: 1 });
AiCommodityBisCacheSchema.index({ verifiedAt: -1 });


// End-to-End Application-Layer Encryption (AES-256-GCM + Blind Indexes)
if (MODEL_ENCRYPTION_CONFIG.AiCommodityBisCache) { AiCommodityBisCacheSchema.plugin(mongooseEncryptPlugin, MODEL_ENCRYPTION_CONFIG.AiCommodityBisCache); }
export default createPgAwareModel(mongoose.models.AiCommodityBisCache ||
  mongoose.model<IAiCommodityBisCache>('AiCommodityBisCache', AiCommodityBisCacheSchema));
