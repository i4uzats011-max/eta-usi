import mongoose, { Schema, Document } from 'mongoose';
import { createPgAwareModel } from '@/lib/pgModelAdapter';

export type AccountingGroupNature = 'ASSETS' | 'LIABILITIES' | 'INCOME' | 'EXPENSES';

export interface IAccountingGroup extends Document {
  groupName: string;                   // Unique display name e.g. 'Sundry Debtors', 'KANIKA-SALES', 'NORTH-DELHI'
  groupNameLower: string;              // Case-insensitive unique lookup key
  parentGroupId?: string | null;       // Null = Root Primary Head; else nested Sub-Group of parent
  parentGroupName: string;             // Parent group name (e.g. 'Sundry Debtors' or 'KANIKA-SALES')
  primaryGroupName: string;            // Root Primary Head resolved up the chain
  groupNature: AccountingGroupNature;  // ASSETS | LIABILITIES | INCOME | EXPENSES
  level: number;                       // 0 = Primary, 1 = Secondary, 2+ = Sub-Secondary nested
  pathNames: string[];                 // Full hierarchy breadcrumb e.g. ['Sundry Debtors', 'KANIKA-SALES']
  isPrimary: boolean;
  affectsGrossProfit: boolean;
  createdBy: string;
  createdAt: Date;
  updatedAt: Date;
}

const AccountingGroupSchema = new Schema<IAccountingGroup>(
  {
    groupName: { type: String, required: true, trim: true },
    groupNameLower: { type: String, required: true, unique: true, index: true, trim: true },
    parentGroupId: { type: String, default: null, index: true },
    parentGroupName: { type: String, default: '', trim: true },
    primaryGroupName: { type: String, required: true, index: true, trim: true },
    groupNature: {
      type: String,
      enum: ['ASSETS', 'LIABILITIES', 'INCOME', 'EXPENSES'],
      default: 'ASSETS',
      index: true,
    },
    level: { type: Number, default: 0, index: true },
    pathNames: { type: [String], default: [] },
    isPrimary: { type: Boolean, default: false, index: true },
    affectsGrossProfit: { type: Boolean, default: false },
    createdBy: { type: String, default: 'system', trim: true },
  },
  { timestamps: true }
);

AccountingGroupSchema.index({ primaryGroupName: 1, level: 1 });

const AccountingGroup: mongoose.Model<IAccountingGroup> =
  mongoose.models.AccountingGroup ||
  mongoose.model<IAccountingGroup>('AccountingGroup', AccountingGroupSchema);

export default createPgAwareModel(AccountingGroup);
