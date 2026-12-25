import mongoose, { Schema, Document } from 'mongoose';
import { createPgAwareModel } from '@/lib/pgModelAdapter';
import { mongooseEncryptPlugin } from '@/lib/mongooseEncryptPlugin';
import { MODEL_ENCRYPTION_CONFIG } from '@/lib/encryptionConfig';
import { decryptValue, isEncryptedValue } from '@/lib/cryptoEngine';
import { computeReceiptUniqueKey } from '@/lib/receiptUniqueKey';

export interface IReceiptItem {
  _id?: any;
  itemName: string;            // Commodity / Item Name / Description
  chinese?: string;            // Chinese Commodity Name (中文品名)
  english?: string;            // Detailed item description in English
  quantity: number;            // Quantity / Cartons for this item
  packaging?: string;          // Packaging type (Carton, Box, etc.)
  weight?: string;             // Weight for this item
  volume?: string;             // Volume (CBM) for this item
  rate?: number | string;      // Rate of item
  rateUnit?: string;           // Rate calculation basis ('CTN' | 'CBM' | 'KG' | 'Fixed')
  cost?: number | string;      // Cost of each item
  remarks?: string;            // Remarks for this item
  mainMarka?: string;          // Shipping mark
  subMarka?: string;
}

export interface IWarehouseReceipt extends Document {
  receiptUniqueKey?: string;    // Strictly unique 4-part identity: Warehouse Name + Receipt No. + Date + Marks
  receipt: string;              // Bill / Receipt number
  party?: string;               // Shipper / Party / Client name
  warehouse: string;            // Origin China warehouse (e.g. 'Guangzhou', 'Yiwu', 'Ningbo', 'Shenzhen')
  warehouseEntry?: string;      // Entry record number
  date?: string;                // Date goods received from party
  quantity: number;             // Total received packages / cartons
  loadedQuantity: number;       // Cumulative quantity loaded across loading plans / containers
  remainingQuantity: number;    // Remaining stock in warehouse (quantity - loadedQuantity)
  weight?: string;              // Total weight
  loadedWeight?: number | string; // Cumulative weight loaded into containers
  remainingWeight?: number | string; // Remaining weight in warehouse
  volume?: string;              // Total volume (CBM)
  loadedVolume?: number | string; // Cumulative CBM loaded into containers
  remainingVolume?: number | string; // Remaining CBM in warehouse
  balanceItem?: any;            // Internal balance item details ({ name, ctn, cbm, weight })
  loadedItems?: any[];          // Breakdown of loaded items ({ name, ctn, cbm, weight, container })
  commodity?: string;           // Commodity type
  chinese?: string;             // Chinese Commodity Name (中文品名)
  english?: string;             // Detailed item description in English
  packaging?: string;           // Packaging type (Carton, Box, Pallet, etc.)
  mainMarka?: string;           // Main shipping mark
  subMarka?: string;            // Sub mark
  items?: IReceiptItem[];       // Multiple line items / commodities with individual quantities
  status: 'Received in Warehouse' | 'Received' | 'Partially Loaded' | 'Loaded in Container' | 'Fully Loaded' | 'Partially Delivered' | 'Delivered'; // Loading status: Received in Warehouse, Partially Loaded, Loaded in Container, Fully Loaded, Partially Delivered, Delivered
  stockstatus?: string;         // 'In Stock' | 'Partially Dispatched' | 'Dispatched' | 'Partially Delivered' | 'Delivered'
  deliveryDate?: string;        // Final delivery date
  isDelivered?: boolean;        // Delivery status
  notes?: string;               // Optional notes or remarks from warehouse
  remarks?: string;             // Remarks / Labeller goods notes
  isLabblerGoods?: boolean;     // Flag indicating labbler goods
  phone?: string;               // Party contact / WhatsApp mobile
  partyPhone?: string;          // Party phone
  rate?: string;                // Party shipping/freight rate (e.g. '23k', '25,000')
  'Overall / Receipt Freight Rate'?: string; // Exact DB field head for Overall / Receipt Freight Rate
  rateFixed?: boolean;          // Whether rate is fixed
  totalCost?: number | string;  // Total cost of cargo
  cost?: number | string;       // Cost alias
  goodsItems?: any[];           // Goods rate items breakdown
  // Sales Head & Sales Team Workflow Fields
  salesPerson?: string;         // Assigned sales executive name
  salesPersonUsername?: string; // Assigned sales executive username
  salesPersonUpdatedAt?: Date;  // Timestamp when salesperson assigned
  salesPersonUpdatedBy?: string;// User who assigned salesperson
  salesRate?: string;           // Rate entered/proposed by Sales Head
  salesRateUpdatedAt?: Date;    // Timestamp when rate updated
  salesRateUpdatedBy?: string;  // User who updated rate
  rateCostColor?: 'GREEN' | 'RED' | ''; // Set ONLY after DB save & ML validation against As-On-Today cost
  rateCostStatus?: string;
  rateCostUnit?: 'KG' | 'CBM' | '';
  rateEnteredVal?: number;
  rateEstimatedCostVal?: number;
  rateDiffPct?: number;
  rateCostAsOfDate?: string;
  rateCostTag?: string;
  rateCostReason?: string;
  rateMinHistVal?: number;
  rateAvgHistVal?: number;
  rateMaxHistVal?: number;
  rateValidatedAt?: Date;
  salesRemarks?: string;        // Remarks entered manually by Sales Head ONLY
  salesRemarksUpdatedAt?: Date; // Timestamp when remarks updated
  salesRemarksUpdatedBy?: string; // User who updated remarks
  salesRemarksLockedBySalesHead?: boolean; // Manual lock flag
  clearanceRiskPct?: number;
  bisRequired?: boolean;
  clearanceMovementStatus?: string;
  cargoLocationStatus?: string;
  aiClearanceSummary?: string;  // AI/ML point-by-point Customs/BIS remarks (shown via ? and flag popovers)
  aiClearanceDetails?: {
    bisStandard?: string;
    bisFrom?: string;
    bisUntil?: string;
    riskReasons?: string[];
    movementReason?: string;
    chinaRule?: string;
    indiaRule?: string;
    ruleBasis?: 'loading_date' | 'today_rules';
    referenceDate?: string;
    splitNote?: string;
    aiProvider?: string;
  };
  aiRemarksEvaluatedAt?: Date;
  aiRemarksEvaluatedOnce?: boolean;
  costTag?: string;
  costTagDetails?: Record<string, any> | null;
  partyProfileTag?: string;
  partyProfileDetails?: Record<string, any> | null;
  salesStatus?: 'Normal' | 'Available to Deliver' | 'Hold'; // Three statuses: Normal, Available to Deliver, Hold
  holdReason?: string;          // Reason if put on Hold
  holdUpdatedAt?: Date;         // Timestamp when hold status changed
  holdUpdatedBy?: string;       // User who updated hold status
  loadingHold?: boolean;        // Sales Head or Clearance User: blocks receipt from Loading Plans until released by owner
  loadingHoldReason?: string;
  loadingHoldBy?: string;
  loadingHoldByRole?: string;   // 'sales_head' | 'clearance_user' | 'admin' | 'developer' | 'operations_head'
  loadingHoldAt?: Date;
  loadingHoldPermissionReleased?: boolean;
  loadingHoldReleasedBy?: string;
  loadingHoldReleasedAt?: Date;
  loadingHoldReleaseNote?: string;
  restrictedApprovedBySalesHead?: boolean; // Sales Head explicit approval for restricted items (lighter parts, sex toys)
  restrictedApprovedBy?: string;
  restrictedApprovedAt?: Date;
  salesAlertAcknowledged?: boolean;
  salesAlertAcknowledgedBy?: string;
  salesAlertAcknowledgedAt?: Date;
  goodsReceivedStatus?: 'full' | 'partial' | 'not_received'; // Full, Partial, Not Received by Party
  receivedQuantity?: number;    // Cartons received by party if partial
  goodsReceivedRemarks?: string;// Remarks on delivery/receipt
  goodsReceivedAt?: Date;       // Timestamp when goods receipt was marked
  goodsReceivedBy?: string;     // Dispatcher username who marked goods receipt
  unloadStatus?: 'fully_sent' | 'partly_sent' | 'not_in_container' | 'stored_in_warehouse'; // 4 Unload Statuses: Not In Container, Partly Sent, Fully Sent, Stored in Warehouse
  sentQuantity?: number;        // Cartons sent to party
  warehouseQuantity?: number;   // Cartons remaining stored in Indian warehouse
  unloadRemarks?: string;       // Unloading notes
  unloadedAt?: Date;            // Timestamp when container unload status was verified
  unloadedBy?: string;          // Dispatcher username
  salesDiscrepancy?: {          // "Data Entry Wrong" discrepancy flagged by Sales Head/Person
    hasDiscrepancy: boolean;
    actualCbm?: string | number;
    actualWeight?: string | number;
    actualCtn?: number;
    remarks?: string;
    reportedBy?: string;
    reportedAt?: Date;
    status?: 'Pending' | 'Approved' | 'Rejected';
    adminNotes?: string;
    resolvedAt?: Date;
    resolvedBy?: string;
  };
  messageSent?: boolean;        // Arrival notification sent status
  messageSentAt?: Date | null;  // Timestamp of message sent
  messageSentDate?: string;     // Formatted message sent date/time
  uploadBatchId?: string;       // ID of upload batch for tracking & rollback
  uploadedAt: Date;             // Entry creation timestamp
  lastModifiedBy?: string;
  lastModifiedByRole?: string;
  isVerified?: boolean;         // Verified in 10 AM / Sunday audit sync
  verifiedAt?: Date;            // Verification timestamp
  lastChinaSyncAt?: Date;       // Timestamp when last checked with China portal
  chinaRawDate?: string;        // Exact full date+time string from China portal (CST)
  chinaId?: string;             // Internal ID from China warehouse portal
  chinaStockState?: number; chinaDispatchDate?: string; loadedContainer?: string;     // 0 = In Stock, 1 = Out of Stock / Dispatched
  chinaReceivedQty?: number;    // China Total Stock = Delivered + Balance (CTN)
  chinaDeliveredQty?: number;   // China Delivered / Dispatched from China WH (CTN)
  chinaBalanceQty?: number;     // China Balance Available in China WH (CTN)
  chinaReceivedVolume?: number; // China Total Stock Volume (CBM)
  chinaDeliveredVolume?: number;// China Delivered Volume (CBM)
  chinaBalanceVolume?: number;  // China Balance Available Volume (CBM)
  chinaReceivedWeight?: number; // China Total Stock Weight (KG)
  chinaDeliveredWeight?: number;// China Delivered Weight (KG)
  chinaBalanceWeight?: number;  // China Balance Available Weight (KG)
  hasMismatch?: boolean;        // Whether receipt has an unresolved discrepancy with China portal
  createdAt: Date;
  updatedAt: Date;
}

const ReceiptItemSchema = new Schema(
  {
    itemName: { type: String, default: '', trim: true },
    chinese: { type: String, default: '', trim: true },
    english: { type: String, default: '', trim: true },
    quantity: { type: Number, default: 0 },
    packaging: { type: String, default: 'Carton', trim: true },
    weight: { type: String, default: '', trim: true },
    volume: { type: String, default: '', trim: true },
    rate: { type: Schema.Types.Mixed, default: '' },
    rateUnit: { type: String, default: 'CTN', trim: true },
    cost: { type: Schema.Types.Mixed, default: '' },
    remarks: { type: String, default: '', trim: true },
    mainMarka: { type: String, default: '', trim: true },
    subMarka: { type: String, default: '', trim: true },
  },
  { _id: true }
);

const WarehouseReceiptSchema = new Schema<IWarehouseReceipt>(
  {
    receiptUniqueKey: { type: String, trim: true },
    receipt: { type: String, required: true, index: true, trim: true },
    party: { type: String, default: '', index: true, trim: true },
    warehouse: { type: String, default: 'China Warehouse', index: true, trim: true },
    warehouseEntry: { type: String, default: '', trim: true },
    date: { type: String, default: '', required: true, index: true },
    quantity: { type: Number, default: 0 },
    loadedQuantity: { type: Number, default: 0 },
    remainingQuantity: { type: Number, default: 0 },
    weight: { type: String, default: '' },
    loadedWeight: { type: Schema.Types.Mixed, default: 0 },
    remainingWeight: { type: Schema.Types.Mixed, default: '' },
    volume: { type: String, default: '' },
    loadedVolume: { type: Schema.Types.Mixed, default: 0 },
    remainingVolume: { type: Schema.Types.Mixed, default: '' },
    balanceItem: { type: Schema.Types.Mixed, default: null },
    loadedItems: { type: [Schema.Types.Mixed], default: [] },
    commodity: { type: String, default: '' },
    chinese: { type: String, default: '' },
    english: { type: String, default: '' },
    packaging: { type: String, default: '' },
    mainMarka: { type: String, default: '' },
    subMarka: { type: String, default: '' },
    items: { type: [ReceiptItemSchema], default: [] },
    status: {
      type: String,
      enum: ['Received in Warehouse', 'Received', 'Partially Loaded', 'Loaded in Container', 'Fully Loaded', 'Partially Delivered', 'Delivered'],
      default: 'Received in Warehouse',
      index: true,
    },
    stockstatus: { type: String, default: 'In Stock' },
    deliveryDate: { type: String, default: '' },
    isDelivered: { type: Boolean, default: false },
    notes: { type: String, default: '' },
    remarks: { type: String, default: '', trim: true },
    isLabblerGoods: { type: Boolean, default: false },
    phone: { type: String, default: '', trim: true },
    partyPhone: { type: String, default: '', trim: true },
    rate: { type: String, default: '', trim: true },
    'Overall / Receipt Freight Rate': { type: String, default: '', trim: true },
    rateFixed: { type: Boolean, default: false },
    totalCost: { type: Schema.Types.Mixed, default: '' },
    cost: { type: Schema.Types.Mixed, default: '' },
    goodsItems: { type: [Schema.Types.Mixed], default: [] },
    messageSent: { type: Boolean, default: false, index: true },
    messageSentAt: { type: Date, default: null },
    messageSentDate: { type: String, default: '' },
    uploadBatchId: { type: String, default: '', index: true },
    uploadedAt: { type: Date, default: Date.now },
    lastModifiedBy: { type: String, default: '', trim: true },
    lastModifiedByRole: { type: String, default: '', trim: true },
    isVerified: { type: Boolean, default: false, index: true },
    verifiedAt: { type: Date, default: null },
    lastChinaSyncAt: { type: Date, default: null },
    chinaId: { type: String, default: '', trim: true },
    chinaStockState: { type: Number, default: 0 }, chinaDispatchDate: { type: String, default: '', trim: true }, loadedContainer: { type: String, default: '', trim: true },
    hasMismatch: { type: Boolean, default: false, index: true },
    salesPerson: { type: String, default: '', index: true, trim: true },
    salesPersonUsername: { type: String, default: '', index: true, trim: true },
    salesPersonUpdatedAt: { type: Date, default: null },
    salesPersonUpdatedBy: { type: String, default: '', trim: true },
    salesRate: { type: String, default: '', trim: true },
    salesRateUpdatedAt: { type: Date, default: null },
    salesRateUpdatedBy: { type: String, default: '', trim: true },
    rateCostColor: { type: String, default: '' },
    rateCostStatus: { type: String, default: '' },
    rateCostUnit: { type: String, default: '' },
    rateEnteredVal: { type: Number, default: 0 },
    rateEstimatedCostVal: { type: Number, default: 0 },
    rateDiffPct: { type: Number, default: 0 },
    rateCostAsOfDate: { type: String, default: '' },
    rateCostTag: { type: String, default: '' },
    rateCostReason: { type: String, default: '' },
    rateMinHistVal: { type: Number, default: 0 },
    rateAvgHistVal: { type: Number, default: 0 },
    rateMaxHistVal: { type: Number, default: 0 },
    rateValidatedAt: { type: Date, default: null },
    salesRemarks: { type: String, default: '', trim: true },
    salesRemarksUpdatedAt: { type: Date, default: null },
    salesRemarksUpdatedBy: { type: String, default: '', trim: true },
    salesRemarksLockedBySalesHead: { type: Boolean, default: false },
    clearanceRiskPct: { type: Number, default: null },
    bisRequired: { type: Boolean, default: null },
    clearanceMovementStatus: { type: String, default: '' },
    cargoLocationStatus: { type: String, default: '' },
    aiClearanceSummary: { type: String, default: '', trim: true },
    aiClearanceDetails: { type: Schema.Types.Mixed, default: null },
    aiRemarksEvaluatedAt: { type: Date, default: null },
    aiRemarksEvaluatedOnce: { type: Boolean, default: false },
    costTag: { type: String, default: '', trim: true },
    costTagDetails: { type: Schema.Types.Mixed, default: null },
    partyProfileTag: { type: String, default: '', trim: true },
    partyProfileDetails: { type: Schema.Types.Mixed, default: null },
    salesStatus: {
      type: String,
      enum: ['Normal', 'Available to Deliver', 'Hold'],
      default: 'Normal',
      index: true,
    },
    holdReason: { type: String, default: '', trim: true },
    holdUpdatedAt: { type: Date, default: null },
    holdUpdatedBy: { type: String, default: '', trim: true },
    loadingHold: { type: Boolean, default: false, index: true },
    loadingHoldReason: { type: String, default: '', trim: true },
    loadingHoldBy: { type: String, default: '', trim: true },
    loadingHoldByRole: { type: String, default: '', trim: true },
    loadingHoldAt: { type: Date, default: null },
    loadingHoldPermissionReleased: { type: Boolean, default: false },
    loadingHoldReleasedBy: { type: String, default: '', trim: true },
    loadingHoldReleasedAt: { type: Date, default: null },
    loadingHoldReleaseNote: { type: String, default: '', trim: true },
    restrictedApprovedBySalesHead: { type: Boolean, default: false },
    restrictedApprovedBy: { type: String, default: '', trim: true },
    restrictedApprovedAt: { type: Date, default: null },
    salesAlertAcknowledged: { type: Boolean, default: false, index: true },
    salesAlertAcknowledgedBy: { type: String, default: '', trim: true },
    salesAlertAcknowledgedAt: { type: Date, default: null },
    salesDiscrepancy: { type: Schema.Types.Mixed, default: null },
    unloadStatus: {
      type: String,
      enum: ['fully_sent', 'partly_sent', 'not_in_container', 'stored_in_warehouse'],
      default: undefined,
      index: true,
    },
    sentQuantity: { type: Number, default: 0 },
    warehouseQuantity: { type: Number, default: 0 },
    unloadRemarks: { type: String, default: '', trim: true },
    unloadedAt: { type: Date, default: null },
    unloadedBy: { type: String, default: '', trim: true },
    chinaRawDate: { type: String, default: '', trim: true },
    chinaReceivedQty: { type: Number, default: null },
    chinaDeliveredQty: { type: Number, default: null },
    chinaBalanceQty: { type: Number, default: null },
    chinaReceivedVolume: { type: Number, default: null },
    chinaDeliveredVolume: { type: Number, default: null },
    chinaBalanceVolume: { type: Number, default: null },
    chinaReceivedWeight: { type: Number, default: null },
    chinaDeliveredWeight: { type: Number, default: null },
    chinaBalanceWeight: { type: Number, default: null },
  },
  {
    timestamps: true,
    strict: false,
  }
);

// Enforce strict 4-part Receipt Uniqueness: Warehouse Name + Receipt No. + Date + Marks = ALWAYS UNIQUE
WarehouseReceiptSchema.index({ receiptUniqueKey: 1 }, { unique: true, sparse: true });
// Keep fast non-unique compound lookup index on receipt + warehouse
WarehouseReceiptSchema.index({ receipt: 1, warehouse: 1 });

// Fast search indexes for warehouse stock filtering, FIFO unloaded queries, date-wise notifications, and party lookups
WarehouseReceiptSchema.index({ date: -1, createdAt: -1 });
WarehouseReceiptSchema.index({ uploadedAt: -1 });
WarehouseReceiptSchema.index({ quantity: 1, uploadedAt: -1 });
WarehouseReceiptSchema.index({ mainMarka: 1 });
WarehouseReceiptSchema.index({ chinaId: 1, createdAt: -1 });
WarehouseReceiptSchema.index({ warehouse: 1, status: 1 });
WarehouseReceiptSchema.index({ warehouse: 1, remainingQuantity: 1, date: 1 });
WarehouseReceiptSchema.index({ party: 1, warehouse: 1 });
WarehouseReceiptSchema.index({ updatedAt: -1 });
WarehouseReceiptSchema.index({ warehouseEntry: 1 });
WarehouseReceiptSchema.index({ stockstatus: 1 });
WarehouseReceiptSchema.index({ subMarka: 1 });

// Auto-calculate receiptUniqueKey (Warehouse Name + Receipt No. + Date + Marks), remainingQuantity, item totals, and status before save
WarehouseReceiptSchema.pre('save', function (next) {
  const plainMainMarka =
    typeof this.mainMarka === 'string' && isEncryptedValue(this.mainMarka)
      ? String(decryptValue(this.mainMarka) || '')
      : String(this.mainMarka || '');
  const plainSubMarka =
    typeof this.subMarka === 'string' && isEncryptedValue(this.subMarka)
      ? String(decryptValue(this.subMarka) || '')
      : String(this.subMarka || '');
  const computedUniqueKey = computeReceiptUniqueKey({
    warehouse: this.warehouse,
    receipt: this.receipt,
    date: this.date,
    mainMarka: plainMainMarka,
    subMarka: plainSubMarka,
  });
  if (computedUniqueKey) {
    this.receiptUniqueKey = computedUniqueKey;
  }

  // If multiple items exist and have quantities, auto-calculate total quantity
  if (this.items && Array.isArray(this.items) && this.items.length > 0) {
    const calculatedQty = this.items.reduce((sum, it) => sum + (Number(it.quantity) || 0), 0);
    if (calculatedQty > 0) {
      this.quantity = calculatedQty;
    }
    // If commodity/english is empty, compose from items
    if (!this.commodity && !this.english) {
      const names = this.items.map((it) => it.itemName || it.english).filter(Boolean);
      this.commodity = names.join(', ');
      this.english = names.join(', ');
    }
  }

  if (this.quantity !== undefined && this.loadedQuantity !== undefined) {
    this.remainingQuantity = Math.max(0, this.quantity - this.loadedQuantity);

    // If remaining goods exist in warehouse stock, receipt CANNOT be fully delivered
    if (this.remainingQuantity > 0) {
      this.isDelivered = false;
      if (this.loadedQuantity <= 0) {
        this.status = 'Received in Warehouse';
        this.stockstatus = 'In Stock';
      } else if (this.status === 'Partially Delivered' || this.stockstatus === 'Partially Delivered') {
        this.status = 'Partially Delivered';
        this.stockstatus = 'Partially Delivered';
      } else {
        this.status = 'Partially Loaded';
        this.stockstatus = 'Partially Dispatched';
      }
    } else {
      // remainingQuantity === 0 (all received goods have been loaded)
      if (this.isDelivered) {
        this.status = 'Delivered';
        this.stockstatus = 'Delivered';
      } else if (this.status === 'Partially Delivered' || this.stockstatus === 'Partially Delivered') {
        this.status = 'Partially Delivered';
        this.stockstatus = 'Partially Delivered';
      } else if (this.loadedQuantity <= 0) {
        this.status = 'Received in Warehouse';
        this.stockstatus = 'In Stock';
      } else {
        const whNorm = String(this.warehouse || '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
        this.status = whNorm === 'KS29' || whNorm === 'GZSEA' ? 'Loaded in Container' : 'Fully Loaded';
        this.stockstatus = 'Dispatched';
      }
    }
  }
  next();
});


// End-to-End Application-Layer Encryption (AES-256-GCM + Blind Indexes)
if (MODEL_ENCRYPTION_CONFIG.WarehouseReceipt) { WarehouseReceiptSchema.plugin(mongooseEncryptPlugin, MODEL_ENCRYPTION_CONFIG.WarehouseReceipt); }
export default createPgAwareModel(mongoose.models.WarehouseReceipt || mongoose.model<IWarehouseReceipt>('WarehouseReceipt', WarehouseReceiptSchema));
