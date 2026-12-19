import mongoose, { Schema, Document } from 'mongoose';
import { createPgAwareModel } from '@/lib/pgModelAdapter';
import { mongooseEncryptPlugin } from '@/lib/mongooseEncryptPlugin';
import { MODEL_ENCRYPTION_CONFIG } from '@/lib/encryptionConfig';

export interface IEwayCredential extends Document {
  label: string;                // Profile identifier e.g. "Primary Seller", "Afsana Logistics"
  gstin: string;                // 15-character GSTIN
  gstin_username: string;       // E-Way Bill Portal API username
  password?: string;            // E-Way Bill Portal API password (encrypted/masked)
  fromPlace: string;            // Dispatch City/Place (e.g. 'Delhi')
  fromPincode: string;          // Dispatch Pincode (e.g. '110006')
  fromStateCode: number;        // State Code (e.g. 7 for Delhi)
  fromAddress?: string;         // Dispatch address
  isDefault: boolean;           // Default credential profile
  createdAt: Date;
  updatedAt: Date;
}

const EwayCredentialSchema = new Schema<IEwayCredential>(
  {
    label: { type: String, required: true, trim: true },
    gstin: { type: String, required: true, trim: true, uppercase: true },
    gstin_username: { type: String, required: true, trim: true },
    password: { type: String, default: '', trim: true },
    fromPlace: { type: String, default: 'Delhi', trim: true },
    fromPincode: { type: String, default: '110006', trim: true },
    fromStateCode: { type: Number, default: 7 },
    fromAddress: { type: String, default: '', trim: true },
    isDefault: { type: Boolean, default: false },
  },
  {
    timestamps: true,
  }
);


// End-to-End Application-Layer Encryption (AES-256-GCM + Blind Indexes)
if (MODEL_ENCRYPTION_CONFIG.EwayCredential) { EwayCredentialSchema.plugin(mongooseEncryptPlugin, MODEL_ENCRYPTION_CONFIG.EwayCredential); }
const EwayCredential: mongoose.Model<IEwayCredential> =
  (mongoose.models && mongoose.models.EwayCredential) ||
  mongoose.model<IEwayCredential>('EwayCredential', EwayCredentialSchema);

export default createPgAwareModel(EwayCredential);
