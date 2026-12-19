import mongoose, { Schema, Document } from 'mongoose';
import { createPgAwareModel } from '@/lib/pgModelAdapter';
import { mongooseEncryptPlugin } from '@/lib/mongooseEncryptPlugin';
import { MODEL_ENCRYPTION_CONFIG } from '@/lib/encryptionConfig';

export type AccountingVoucherType =
  | 'RECEIPT_BILL'
  | 'PAYMENT_RECEIVED'
  | 'PAYMENT_PAID'
  | 'JOURNAL_DEBIT'
  | 'JOURNAL_CREDIT';

export type AccountingPaymentMode = 'CASH' | 'UPI' | 'BANK' | 'NEFT_RTGS' | 'CHEQUE' | 'OTHER';

export interface IAccountingVoucher extends Document {
  voucherNo: string;
  ledgerId: mongoose.Types.ObjectId;
  ledgerCode: string;
  ledgerName: string;
  mobileNo: string;
  partyGroupKey: string;
  mappingId?: mongoose.Types.ObjectId | null;
  receiptUniqueKey?: string;
  receiptNo?: string;
  warehouse?: string;
  entryType: AccountingVoucherType;
  debit: number;                       // Adds to party receivable balance
  credit: number;                      // Subtracts from party receivable balance
  date: string;                        // YYYY-MM-DD
  paymentMode: AccountingPaymentMode;
  referenceNo?: string;                // UTR / Cheque / Receipt ref
  narration: string;
  whatsappSent: boolean;
  whatsappSentAt?: Date | null;
  createdBy: string;
  createdAt: Date;
  updatedAt: Date;
}

const AccountingVoucherSchema = new Schema<IAccountingVoucher>(
  {
    voucherNo: { type: String, required: true, unique: true, index: true, trim: true },
    ledgerId: { type: Schema.Types.ObjectId, ref: 'AccountingLedger', required: true, index: true },
    ledgerCode: { type: String, default: '', trim: true },
    ledgerName: { type: String, default: '', trim: true },
    mobileNo: { type: String, default: '', trim: true },
    partyGroupKey: { type: String, required: true, index: true, trim: true },
    mappingId: { type: Schema.Types.ObjectId, ref: 'AccountingReceiptMapping', default: null, index: true },
    receiptUniqueKey: { type: String, default: '', index: true, trim: true },
    receiptNo: { type: String, default: '', trim: true },
    warehouse: { type: String, default: '', trim: true },
    entryType: {
      type: String,
      enum: ['RECEIPT_BILL', 'PAYMENT_RECEIVED', 'PAYMENT_PAID', 'JOURNAL_DEBIT', 'JOURNAL_CREDIT'],
      required: true,
      index: true,
    },
    debit: { type: Number, default: 0, min: 0 },
    credit: { type: Number, default: 0, min: 0 },
    date: { type: String, required: true, index: true, trim: true },
    paymentMode: {
      type: String,
      enum: ['CASH', 'UPI', 'BANK', 'NEFT_RTGS', 'CHEQUE', 'OTHER'],
      default: 'OTHER',
    },
    referenceNo: { type: String, default: '', trim: true },
    narration: { type: String, default: '', trim: true },
    whatsappSent: { type: Boolean, default: false },
    whatsappSentAt: { type: Date, default: null },
    createdBy: { type: String, default: 'system', trim: true },
  },
  {
    timestamps: true,
  }
);

AccountingVoucherSchema.index({ ledgerId: 1, date: 1, createdAt: 1 });
AccountingVoucherSchema.index({ partyGroupKey: 1, date: 1, createdAt: 1 });

if (MODEL_ENCRYPTION_CONFIG.AccountingVoucher) {
  AccountingVoucherSchema.plugin(mongooseEncryptPlugin, MODEL_ENCRYPTION_CONFIG.AccountingVoucher);
}

const AccountingVoucher: mongoose.Model<IAccountingVoucher> =
  mongoose.models.AccountingVoucher ||
  mongoose.model<IAccountingVoucher>('AccountingVoucher', AccountingVoucherSchema);

export default createPgAwareModel(AccountingVoucher);
