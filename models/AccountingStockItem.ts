import mongoose, { Schema, Document } from 'mongoose';
import { createPgAwareModel } from '@/lib/pgModelAdapter';

export type StockBillingUnit = 'CBM' | 'KG' | 'CTN';

export interface IAccountingStockItem extends Document {
  itemName: string;
  itemNameLower: string;
  hsnCode: string;
  category: string;
  defaultUnit: StockBillingUnit;       // Default ticked unit on Sales billing (CBM | KG | CTN)
  defaultRateCbm: number;
  defaultRateKg: number;
  defaultRateCtn: number;
  openingCbm: number;
  openingWeightKg: number;
  openingCartons: number;
  isActive: boolean;
  createdBy: string;
  createdAt: Date;
  updatedAt: Date;
}

const AccountingStockItemSchema = new Schema<IAccountingStockItem>(
  {
    itemName: { type: String, required: true, trim: true },
    itemNameLower: { type: String, required: true, unique: true, index: true, trim: true },
    hsnCode: { type: String, default: '', trim: true },
    category: { type: String, default: 'General Cargo', trim: true },
    defaultUnit: { type: String, enum: ['CBM', 'KG', 'CTN'], default: 'CBM' },
    defaultRateCbm: { type: Number, default: 0 },
    defaultRateKg: { type: Number, default: 0 },
    defaultRateCtn: { type: Number, default: 0 },
    openingCbm: { type: Number, default: 0 },
    openingWeightKg: { type: Number, default: 0 },
    openingCartons: { type: Number, default: 0 },
    isActive: { type: Boolean, default: true, index: true },
    createdBy: { type: String, default: 'system', trim: true },
  },
  { timestamps: true }
);

const AccountingStockItem: mongoose.Model<IAccountingStockItem> =
  mongoose.models.AccountingStockItem ||
  mongoose.model<IAccountingStockItem>('AccountingStockItem', AccountingStockItemSchema);

export default createPgAwareModel(AccountingStockItem);
