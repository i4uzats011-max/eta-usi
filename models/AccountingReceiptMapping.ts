import mongoose, { Schema, Document } from 'mongoose';
import { createPgAwareModel } from '@/lib/pgModelAdapter';
import { mongooseEncryptPlugin } from '@/lib/mongooseEncryptPlugin';
import { MODEL_ENCRYPTION_CONFIG } from '@/lib/encryptionConfig';
import { decryptValue, isEncryptedValue } from '@/lib/cryptoEngine';
import { computeReceiptUniqueKey } from '@/lib/receiptUniqueKey';

export type AccountingRateUnit = 'CBM' | 'KG' | 'CTN' | 'FIXED';

export interface IAccountingReceiptMapping extends Document {
  receiptUniqueKey: string;            // Strictly unique: Warehouse Name + Receipt No. + Date + Marks
  warehouseReceiptId?: mongoose.Types.ObjectId | null;
  warehouse: string;                   // 1. Warehouse Name
  receiptNo: string;                   // 2. Receipt No.
  receiptDate: string;                 // 3. Date
  marks: string;                       // 4. Marks (encrypted)
  ledgerId: mongoose.Types.ObjectId;   // Mapped Ledger
  ledgerCode: string;
  ledgerName: string;                  // Encrypted snapshot
  mobileNo: string;                    // Encrypted Primary Mobile snapshot
  partyGroupKey: string;               // Same-party mobile group key
  container?: string;
  commodity?: string;
  quantity: number;                    // Cartons
  weight: number;                      // KG
  volume: number;                      // CBM
  rate: number;
  rateUnit: AccountingRateUnit;
  freightAmount: number;
  otherCharges: number;
  discount: number;
  totalChargeAmount: number;           // Net debit posted to ledger
  voucherId?: mongoose.Types.ObjectId | null;
  remarks?: string;
  whatsappNotified: boolean;
  whatsappNotifiedAt?: Date | null;
  mappedBy: string;
  createdAt: Date;
  updatedAt: Date;
}

const AccountingReceiptMappingSchema = new Schema<IAccountingReceiptMapping>(
  {
    receiptUniqueKey: { type: String, required: true, unique: true, index: true, trim: true },
    warehouseReceiptId: { type: Schema.Types.ObjectId, ref: 'WarehouseReceipt', default: null, index: true },
    warehouse: { type: String, required: true, index: true, trim: true },
    receiptNo: { type: String, required: true, index: true, trim: true },
    receiptDate: { type: String, required: true, index: true, trim: true },
    marks: { type: String, default: '', trim: true },
    ledgerId: { type: Schema.Types.ObjectId, ref: 'AccountingLedger', required: true, index: true },
    ledgerCode: { type: String, default: '', trim: true },
    ledgerName: { type: String, default: '', trim: true },
    mobileNo: { type: String, default: '', trim: true },
    partyGroupKey: { type: String, required: true, index: true, trim: true },
    container: { type: String, default: '', trim: true },
    commodity: { type: String, default: '', trim: true },
    quantity: { type: Number, default: 0 },
    weight: { type: Number, default: 0 },
    volume: { type: Number, default: 0 },
    rate: { type: Number, default: 0 },
    rateUnit: { type: String, enum: ['CBM', 'KG', 'CTN', 'FIXED'], default: 'CBM' },
    freightAmount: { type: Number, default: 0 },
    otherCharges: { type: Number, default: 0 },
    discount: { type: Number, default: 0 },
    totalChargeAmount: { type: Number, default: 0 },
    voucherId: { type: Schema.Types.ObjectId, ref: 'AccountingVoucher', default: null },
    remarks: { type: String, default: '', trim: true },
    whatsappNotified: { type: Boolean, default: false },
    whatsappNotifiedAt: { type: Date, default: null },
    mappedBy: { type: String, default: 'system', trim: true },
  },
  {
    timestamps: true,
  }
);

AccountingReceiptMappingSchema.index({ ledgerId: 1, receiptDate: -1 });
AccountingReceiptMappingSchema.index({ partyGroupKey: 1, receiptDate: -1 });

AccountingReceiptMappingSchema.pre('validate', function (next) {
  const plainMarks =
    typeof this.marks === 'string' && isEncryptedValue(this.marks)
      ? String(decryptValue(this.marks) || '')
      : String(this.marks || '');
  const computed = computeReceiptUniqueKey({
    warehouse: this.warehouse,
    receipt: this.receiptNo,
    date: this.receiptDate,
    marks: plainMarks,
  });
  if (computed) {
    this.receiptUniqueKey = computed;
  }
  next();
});

if (MODEL_ENCRYPTION_CONFIG.AccountingReceiptMapping) {
  AccountingReceiptMappingSchema.plugin(
    mongooseEncryptPlugin,
    MODEL_ENCRYPTION_CONFIG.AccountingReceiptMapping
  );
}

const AccountingReceiptMapping: mongoose.Model<IAccountingReceiptMapping> =
  mongoose.models.AccountingReceiptMapping ||
  mongoose.model<IAccountingReceiptMapping>('AccountingReceiptMapping', AccountingReceiptMappingSchema);

export default createPgAwareModel(AccountingReceiptMapping);
