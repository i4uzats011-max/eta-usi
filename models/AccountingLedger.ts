import mongoose, { Schema, Document } from 'mongoose';
import { createPgAwareModel } from '@/lib/pgModelAdapter';
import { mongooseEncryptPlugin } from '@/lib/mongooseEncryptPlugin';
import { MODEL_ENCRYPTION_CONFIG } from '@/lib/encryptionConfig';
import { decryptValue, isEncryptedValue } from '@/lib/cryptoEngine';
import { computePartyGroupKeyFromMobile, normalizePartyMobile } from '@/lib/receiptUniqueKey';

export interface IAccountingLedger extends Document {
  ledgerCode: string;                  // Unique system code e.g. LDG-0001
  ledgerName: string;                  // Unique Ledger title (e.g. "1010 CARGO")
  partyName: string;                   // Master party name (shared across same-mobile ledgers)
  groupId?: string | null;             // Assigned AccountingGroup ID (Main or Nested Sub-Group)
  groupName: string;                   // Assigned Group / User Sub-Group name (e.g. "KANIKA-SALES", "SALARY")
  primaryGroup: string;                // Root Primary Group name (e.g. "Sundry Debtors", "Indirect Expenses")
  groupPath: string;                   // Full hierarchy path e.g. "Sundry Debtors > KANIKA-SALES"
  activationStatus: 'pending_mobile' | 'active'; // Active ONLY once Primary Mobile No. is entered
  tallyGuid?: string;                  // Original Tally GUID from master import
  openingType?: 'Dr' | 'Cr';           // Opening balance direction
  mobileNo: string;                    // Primary Mobile No. (mandatory to activate live accounting/WhatsApp)
  secondaryMobileNos: string[];        // Multiple Secondary Mobile Nos. (encrypted array)
  alternateMobileNo?: string;          // Legacy first secondary alias for backward compatibility
  partyGroupKey: string;               // Deterministic hash of normalized Primary Mobile No. ('' if pending)
  allMobileGroupKeys: string[];        // Deterministic hashes of Primary + ALL Secondary Mobile Nos. for O(1) lookup
  defaultMarkas: string[];             // Default shipping marks associated with this ledger
  gstin?: string;
  address?: string;
  notes?: string;
  openingBalance: number;              // Positive = Receivable (Debit / Lena), Negative = Payable/Advance (Credit / Dena)
  totalDebits: number;                 // Total freight/charges posted
  totalCredits: number;                // Total payments/credits received
  currentBalance: number;              // openingBalance + totalDebits - totalCredits
  whatsappAutoNotify: boolean;         // Auto-queue WhatsApp alerts on receipt mapping / voucher / payment
  preferredWhatsappChatKey?: string;   // Optional exact WhatsApp Web contact title
  duplicateMobileAcknowledged: boolean;// True when created/saved after same-mobile multi-ledger warning
  isActive: boolean;
  createdBy: string;
  lastModifiedBy: string;
  createdAt: Date;
  updatedAt: Date;
}

const AccountingLedgerSchema = new Schema<IAccountingLedger>(
  {
    ledgerCode: { type: String, required: true, unique: true, index: true, trim: true },
    ledgerName: { type: String, required: true, trim: true },
    partyName: { type: String, default: '', trim: true },
    groupId: { type: String, default: null, index: true },
    groupName: { type: String, default: 'Sundry Debtors', index: true, trim: true },
    primaryGroup: { type: String, default: 'Sundry Debtors', index: true, trim: true },
    groupPath: { type: String, default: 'Sundry Debtors', trim: true },
    activationStatus: { type: String, enum: ['pending_mobile', 'active'], default: 'pending_mobile', index: true },
    tallyGuid: { type: String, default: '', trim: true },
    openingType: { type: String, enum: ['Dr', 'Cr'], default: 'Dr' },
    mobileNo: { type: String, default: '', trim: true },
    secondaryMobileNos: { type: [String], default: [] },
    alternateMobileNo: { type: String, default: '', trim: true },
    partyGroupKey: { type: String, default: '', index: true, trim: true },
    allMobileGroupKeys: { type: [String], default: [], index: true },
    defaultMarkas: { type: [String], default: [] },
    gstin: { type: String, default: '', trim: true },
    address: { type: String, default: '', trim: true },
    notes: { type: String, default: '', trim: true },
    openingBalance: { type: Number, default: 0 },
    totalDebits: { type: Number, default: 0 },
    totalCredits: { type: Number, default: 0 },
    currentBalance: { type: Number, default: 0, index: true },
    whatsappAutoNotify: { type: Boolean, default: true },
    preferredWhatsappChatKey: { type: String, default: '', trim: true },
    duplicateMobileAcknowledged: { type: Boolean, default: false },
    isActive: { type: Boolean, default: true, index: true },
    createdBy: { type: String, default: 'system', trim: true },
    lastModifiedBy: { type: String, default: 'system', trim: true },
  },
  {
    timestamps: true,
  }
);

AccountingLedgerSchema.index({ partyGroupKey: 1, isActive: 1 });
AccountingLedgerSchema.index({ allMobileGroupKeys: 1, isActive: 1 });
AccountingLedgerSchema.index({ createdAt: -1 });

AccountingLedgerSchema.pre('validate', function (next) {
  const rawPrimary =
    typeof this.mobileNo === 'string' && isEncryptedValue(this.mobileNo)
      ? String(decryptValue(this.mobileNo) || '')
      : String(this.mobileNo || '');
  const cleanPrimary = normalizePartyMobile(rawPrimary);

  const rawSecondaries = Array.isArray(this.secondaryMobileNos) ? this.secondaryMobileNos : [];
  const plainSecondaries: string[] = [];
  const seenSec = new Set<string>();
  if (cleanPrimary) seenSec.add(cleanPrimary);

  for (const item of rawSecondaries) {
    const plain =
      typeof item === 'string' && isEncryptedValue(item)
        ? String(decryptValue(item) || '')
        : String(item || '');
    const norm = normalizePartyMobile(plain);
    if (norm && !seenSec.has(norm)) {
      seenSec.add(norm);
      plainSecondaries.push(norm);
    }
  }

  // Also migrate legacy single alternateMobileNo if present
  if (this.alternateMobileNo) {
    const rawAlt =
      typeof this.alternateMobileNo === 'string' && isEncryptedValue(this.alternateMobileNo)
        ? String(decryptValue(this.alternateMobileNo) || '')
        : String(this.alternateMobileNo || '');
    const normAlt = normalizePartyMobile(rawAlt);
    if (normAlt && !seenSec.has(normAlt)) {
      seenSec.add(normAlt);
      plainSecondaries.push(normAlt);
    }
  }

  if (cleanPrimary) {
    if (!isEncryptedValue(this.mobileNo)) {
      this.mobileNo = cleanPrimary;
    }
    this.partyGroupKey = computePartyGroupKeyFromMobile(cleanPrimary);
    this.activationStatus = 'active';
    this.isActive = true;
  } else {
    this.partyGroupKey = '';
    this.activationStatus = 'pending_mobile';
    this.isActive = false;
  }

  const anyEncryptedSec = rawSecondaries.some((x) => typeof x === 'string' && isEncryptedValue(x));
  if (!anyEncryptedSec) {
    this.secondaryMobileNos = plainSecondaries;
  }
  if (!isEncryptedValue(this.alternateMobileNo || '')) {
    this.alternateMobileNo = plainSecondaries[0] || '';
  }

  const allKeys = Array.from(
    new Set(
      [cleanPrimary, ...plainSecondaries]
        .filter(Boolean)
        .map((m) => computePartyGroupKeyFromMobile(m))
        .filter(Boolean)
    )
  );
  this.allMobileGroupKeys = allKeys;

  this.currentBalance =
    Math.round(((Number(this.openingBalance) || 0) + (Number(this.totalDebits) || 0) - (Number(this.totalCredits) || 0)) * 100) / 100;
  next();
});

if (MODEL_ENCRYPTION_CONFIG.AccountingLedger) {
  AccountingLedgerSchema.plugin(mongooseEncryptPlugin, MODEL_ENCRYPTION_CONFIG.AccountingLedger);
}

const AccountingLedger: mongoose.Model<IAccountingLedger> =
  mongoose.models.AccountingLedger ||
  mongoose.model<IAccountingLedger>('AccountingLedger', AccountingLedgerSchema);

export default createPgAwareModel(AccountingLedger);
