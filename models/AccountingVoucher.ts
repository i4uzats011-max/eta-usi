import mongoose, { Schema, Document } from 'mongoose';
import { createPgAwareModel } from '@/lib/pgModelAdapter';
import { mongooseEncryptPlugin } from '@/lib/mongooseEncryptPlugin';
import { MODEL_ENCRYPTION_CONFIG } from '@/lib/encryptionConfig';

export type AccountingVoucherType =
  | 'SALE'
  | 'PURCHASE'
  | 'RECEIPT'
  | 'PAYMENT'
  | 'CONTRA'
  | 'JOURNAL'
  | 'DEBIT_NOTE'
  | 'CREDIT_NOTE'
  | 'RECEIPT_BILL'
  | 'PAYMENT_RECEIVED'
  | 'PAYMENT_PAID'
  | 'JOURNAL_DEBIT'
  | 'JOURNAL_CREDIT';

export type AccountingPaymentMode = 'CASH' | 'UPI' | 'BANK' | 'NEFT_RTGS' | 'CHEQUE' | 'OTHER';

export interface ITallyVoucherLine {
  ledgerId: string;
  ledgerCode: string;
  ledgerName: string;
  drCr: 'Dr' | 'Cr';
  amount: number;
}

export interface ITallyStockLineItem {
  stockItemId?: string;
  marksAndNos: string;
  receiptNo?: string;
  containerNo?: string;
  description: string;
  unit: 'CBM' | 'KG' | 'CTN';
  cbm: number;
  weightKg: number;
  cartons: number;
  selectedQty: number;
  rate: number;
  amount: number;
}

export interface IAccountingVoucher extends Document {
  voucherNo: string;
  ledgerId: mongoose.Types.ObjectId;
  ledgerCode: string;
  ledgerName: string;
  contraLedgerId?: mongoose.Types.ObjectId | null;
  contraLedgerName?: string;
  voucherLines?: ITallyVoucherLine[];
  stockItems?: ITallyStockLineItem[];
  mobileNo: string;
  partyGroupKey: string;
  mappingId?: mongoose.Types.ObjectId | null;
  receiptUniqueKey?: string;
  receiptNo?: string;
  warehouse?: string;
  entryType: AccountingVoucherType;
  debit: number;                       // Adds to primary ledger balance
  credit: number;                      // Subtracts from primary ledger balance
  date: string;                        // YYYY-MM-DD
  paymentMode: AccountingPaymentMode;
  referenceNo?: string;                // UTR / Cheque / Receipt ref
  narration: string;
  // Tally Invoice Header metadata (for F8 Sales / F9 Purchase PDF clone)
  consigneeName?: string;
  buyerName?: string;
  deliveryNote?: string;
  buyerOrderNo?: string;
  dispatchDocNo?: string;
  dispatchedThrough?: string;
  destination?: string;
  termsOfDelivery?: string;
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
    contraLedgerId: { type: Schema.Types.ObjectId, ref: 'AccountingLedger', default: null, index: true },
    contraLedgerName: { type: String, default: '', trim: true },
    voucherLines: { type: Schema.Types.Mixed, default: [] },
    stockItems: { type: Schema.Types.Mixed, default: [] },
    mobileNo: { type: String, default: '', trim: true },
    partyGroupKey: { type: String, default: '', index: true, trim: true },
    mappingId: { type: Schema.Types.ObjectId, ref: 'AccountingReceiptMapping', default: null, index: true },
    receiptUniqueKey: { type: String, default: '', index: true, trim: true },
    receiptNo: { type: String, default: '', trim: true },
    warehouse: { type: String, default: '', trim: true },
    entryType: {
      type: String,
      enum: [
        'SALE',
        'PURCHASE',
        'RECEIPT',
        'PAYMENT',
        'CONTRA',
        'JOURNAL',
        'DEBIT_NOTE',
        'CREDIT_NOTE',
        'RECEIPT_BILL',
        'PAYMENT_RECEIVED',
        'PAYMENT_PAID',
        'JOURNAL_DEBIT',
        'JOURNAL_CREDIT',
      ],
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
    consigneeName: { type: String, default: '', trim: true },
    buyerName: { type: String, default: '', trim: true },
    deliveryNote: { type: String, default: '', trim: true },
    buyerOrderNo: { type: String, default: '', trim: true },
    dispatchDocNo: { type: String, default: '', trim: true },
    dispatchedThrough: { type: String, default: '', trim: true },
    destination: { type: String, default: '', trim: true },
    termsOfDelivery: { type: String, default: '', trim: true },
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
