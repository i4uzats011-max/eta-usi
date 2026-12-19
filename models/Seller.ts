import mongoose, { Schema, Document } from 'mongoose';
import { createPgAwareModel } from '@/lib/pgModelAdapter';
import { mongooseEncryptPlugin } from '@/lib/mongooseEncryptPlugin';
import { MODEL_ENCRYPTION_CONFIG } from '@/lib/encryptionConfig';

export interface ISeller extends Document {
  name: string;              // Legal / Trade Company Name
  gstin?: string;            // 15-digit GSTIN (e.g. 07AAAAA0000A1Z5)
  pan?: string;              // PAN number
  address: string;           // Street / building address
  city?: string;             // City
  state: string;             // State (e.g. Delhi, Maharashtra, Gujarat)
  stateCode?: string;        // 2-digit GST state code (e.g. '07', '27')
  pincode?: string;          // Pincode
  phone?: string;            // Contact phone
  email?: string;            // Contact email
  isDefault: boolean;        // Whether this is the default billing entity

  // Government E-Way Bill Portal API Credentials & Dispatch Configuration
  ewayApiUsername?: string;  // API User ID created under Registration > For GSP (e.g. Himanshuu__API_ch)
  ewayApiPassword?: string;  // API Password for GSP
  ewayGspName?: string;      // Selected GSP (Default: Chartered Information Systems Private Limited)
  dispatchAddress?: string;  // Custom Dispatch Warehouse Address (if different from registered address)
  dispatchCity?: string;     // Dispatch Place (e.g. 'Delhi')
  dispatchPincode?: string;  // Dispatch Pincode (e.g. '110042')
  dispatchStateCode?: string;// Dispatch State Code (e.g. '07')

  createdAt: Date;
  updatedAt: Date;
}

const SellerSchema = new Schema<ISeller>(
  {
    name: { type: String, required: true, trim: true, index: true },
    gstin: { type: String, default: '', trim: true, uppercase: true },
    pan: { type: String, default: '', trim: true, uppercase: true },
    address: { type: String, required: true, trim: true },
    city: { type: String, default: '', trim: true },
    state: { type: String, default: 'Delhi', trim: true },
    stateCode: { type: String, default: '07', trim: true },
    pincode: { type: String, default: '', trim: true },
    phone: { type: String, default: '', trim: true },
    email: { type: String, default: '', trim: true },
    isDefault: { type: Boolean, default: false },

    // Government E-Way Bill Portal API Credentials
    ewayApiUsername: { type: String, default: '', trim: true },
    ewayApiPassword: { type: String, default: '', trim: true },
    ewayGspName: { type: String, default: 'Chartered Information Systems Private Limited', trim: true },
    dispatchAddress: { type: String, default: '', trim: true },
    dispatchCity: { type: String, default: '', trim: true },
    dispatchPincode: { type: String, default: '', trim: true },
    dispatchStateCode: { type: String, default: '07', trim: true },
  },
  {
    timestamps: true,
  }
);


// End-to-End Application-Layer Encryption (AES-256-GCM + Blind Indexes)
if (MODEL_ENCRYPTION_CONFIG.Seller) { SellerSchema.plugin(mongooseEncryptPlugin, MODEL_ENCRYPTION_CONFIG.Seller); }
const Seller: mongoose.Model<ISeller> =
  (mongoose.models && mongoose.models.Seller) ||
  mongoose.model<ISeller>('Seller', SellerSchema);

export default createPgAwareModel(Seller);
