import mongoose, { Schema, Document } from 'mongoose';
import { createPgAwareModel } from '@/lib/pgModelAdapter';
import { mongooseEncryptPlugin } from '@/lib/mongooseEncryptPlugin';
import { MODEL_ENCRYPTION_CONFIG } from '@/lib/encryptionConfig';
import { computeContainerStatus, hasActualContainerNumber } from '@/lib/containerStatus';

export interface IContainerRemark {
  _id?: any;
  date: string;            // Record date (e.g. 'YYYY-MM-DD')
  remarks: string;         // Status of container in text / remarks
  createdAt?: Date;        // Timestamp when recorded
  createdBy?: string;      // Admin / User identifier
}

export interface IContainer extends Document {
  container: string;            // Public container alias (e.g. 'USI-01', 'USI-03') - User visible
  containerNumber: string;      // Actual carrier container number (e.g. 'MSCU1234567') - Admin-only/Masked
  blNumber?: string;            // Bill of Lading Number (B/L No.) - Common for one or more containers
  shippingLine: string;         // Carrier code (e.g. 'MSC', 'MAERSK', 'COSCO')
  shippedFrom?: string;         // Start port / location (e.g. 'Ningbo / Shanghai, China')
  shippedTo?: string;           // Destination port / location (e.g. 'Nhava Sheva / Mundra, India')
  currentLocation?: string;     // Current location (e.g. 'Singapore Strait / In Transit')
  startDate?: string;           // Departure / Start date (ATD/ETD)
  destinationDate?: string;     // Final arrival ETA date (with +7d filing buffer)
  eta?: string;                 // Customer-facing Stable Destination ETA
  internalEta?: string;         // Internal Operations Precision ML ETA (P50)
  previousEta?: string;         // Previous Destination ETA before last modification
  etaChangeMessage?: string;    // Human-readable change text e.g. "ETA Updated from 15 Nov to 22 Nov"
  status?: string;              // Cargo status from carrier API (e.g. 'In Transit', 'Arrived')
  vesselName?: string;          // Vessel name
  voyageNumber?: string;        // Voyage number
  lastApiSync?: Date | null;    // Timestamp of last JSONCargo API sync
  etaUpdatedAt?: Date | null;   // Timestamp of when ETA was last updated (manual or API)
  jsonCargoData?: Record<string, any>; // Full raw/structured payload from JSONCargo API
  deliveryDate?: string;        // Delivery date (when marked delivered by user/admin)
  daysToDeliver?: number | null; // Calculated turnaround days from loading/receipt to delivery
  isDelivered?: boolean;        // Whether container is delivered
  shipmentCount?: number;       // Number of shipments inside container
  // Container Remarks & Status History (Container-wise chronological records)
  remarks?: IContainerRemark[];
  // Loading Plan & Multi-Warehouse Workflow Fields
  planNumber?: string;          // Loading Plan identifier (defaults to container alias)
  warehouse?: string;           // China origin loading warehouse (e.g. 'Guangzhou', 'Yiwu')
  loadingDate?: string;         // Stage 1: Loading / dispatch date from warehouse / origin
  chinaClearanceDate?: string;  // Stage 2: China port customs clearance & vessel departure date (ATD/ETD)
  planStatus?: 'Draft' | 'Planning' | 'Loaded' | 'Loaded in Container' | 'Finalized' | 'In Transit' | 'Partially Delivered' | 'Delivered'; // Loading plan status
  isFinalized?: boolean;        // Whether the loading plan has been finalized by loader
  finalizedAt?: Date | null;    // Timestamp when plan was finalized
  allottedActualAt?: Date | null; // Timestamp when actual container number was allotted
  totalQuantity?: number;       // Total packages / cartons planned inside
  totalWeight?: string;         // Aggregated weight
  totalVolume?: string;         // Aggregated volume (CBM)
  apiCalled?: boolean;          // Flag indicating whether ETA API was called for this container
  apiCallCount?: number;        // Number of times API was called
  apiCallHistory?: Array<{ timestamp: Date; source?: string; eta?: string; status?: string; rawSummary?: any }>; // Full API call audit log
  rawEta?: string;              // Carrier raw ETA before filing buffer
  portDate?: string;            // Vessel arrival port date (alias for rawEta)
  etaBufferDays?: number;       // Clearance procedure buffer days added to raw ETA (default: 7)
  // BOE (Bill of Entry) & Customs Clearance Tracking Fields
  boeNumber?: string;           // 7-digit ICEGATE Bill of Entry number
  boeDate?: string;             // BOE filing date (YYYY-MM-DD)
  boeStatus?: string;           // Not Filed | Filed | Under Assessment | Examination | Duty Pending | Duty Paid | Out of Charge (OOC) | Cleared
  portCode?: string;            // Indian Customs Port / ICD Code (e.g. INMUN1, INTKD6, INNSA1, INPPG6, INDER6)
  igmNumber?: string;           // Import General Manifest (IGM) Number
  igmDate?: string;             // IGM Date (YYYY-MM-DD)
  invoiceAmountUsd?: number | null; // Commercial Invoice total amount (USD)
  assessableValueInr?: number | null; // Customs Assessable Value (INR)
  dutyAmountInr?: number | null; // Total Customs Duty (BCD + SWS + IGST) in INR
  dutyPaidStatus?: string;      // Pending | Paid | Challan Generated
  dutyPaidDate?: string;        // Duty payment date (YYYY-MM-DD)
  oocDate?: string;             // Out of Charge (OOC) date (YYYY-MM-DD)
  railOutDate?: string;         // Confirmed CONCOR / LDB Rail-Out date (YYYY-MM-DD)
  gateOutDate?: string;         // ICD / Port Final Gate-Out date (YYYY-MM-DD)
  chaName?: string;             // Customs House Agent (CHA) / Broker name
  examinationRemarks?: string;  // RMS / First Check / Second Check / BOE clearance notes
  boeSource?: string;           // Manual | Auto-Agent (Remarks/Docs) | ULIP-ICEGATE | LDB+Docs
  boeLastTrackedAt?: Date | null; // Timestamp when BOE Tracking Agent last synced this container
  stageTrackingMeta?: Record<string, any> | null; // Per-stage source, 3-website+LDB check, lastCheckedAt, lastUpdatedAt, lastChangedAt
  lastModifiedBy?: string;      // Username of the user who last changed/updated data
  lastModifiedByRole?: string;  // Role of the user who last changed/updated data
  humanEtaUpdatedAt?: Date | null;    // Last timestamp a human entered or edited ETA/Port/DryPort
  humanEtaLockedUntil?: Date | null;  // 7-day lock deadline during which agents cannot auto-overwrite ETA
  humanEtaEnteredBy?: string;         // Human user who last anchored/edited ETA
  humanEtaSource?: string;            // Route/source used by the human (Manual ETA, Excel, GraphQL, etc.)
  modifiedHistory?: Array<{ timestamp: Date; username: string; action: string; details?: any }>; // Change audit trail
  dailyChanges?: Array<{
    date: string;
    changedAt: Date;
    source: string;
    prevPortDate: string;
    newPortDate: string;
    prevDestDate: string;
    newDestDate: string;
    prevEta: string;
    newEta: string;
    note?: string;
  }>;
  createdAt: Date;
  updatedAt: Date;
}

const ContainerSchema = new Schema<IContainer>(
  {
    container: { type: String, required: true, unique: true, index: true, trim: true },
    containerNumber: { type: String, default: '', index: true, trim: true },
    blNumber: { type: String, default: '', index: true, trim: true },
    shippingLine: { type: String, default: 'Default', trim: true },
    shippedFrom: { type: String, default: 'China Port' },
    shippedTo: { type: String, default: 'India Port' },
    currentLocation: { type: String, default: 'In Transit' },
    startDate: { type: String, default: '' },
    destinationDate: { type: String, default: 'N/A' },
    eta: { type: String, default: 'N/A' },
    internalEta: { type: String, default: '' },
    previousEta: { type: String, default: '' },
    etaChangeMessage: { type: String, default: '' },
    rawEta: { type: String, default: '' },
    portDate: { type: String, default: '' },
    etaBufferDays: { type: Number, default: 7 },
    boeNumber: { type: String, default: '', index: true, trim: true },
    boeDate: { type: String, default: '', trim: true },
    boeStatus: { type: String, default: '', trim: true },
    portCode: { type: String, default: '', trim: true },
    igmNumber: { type: String, default: '', trim: true },
    igmDate: { type: String, default: '', trim: true },
    invoiceAmountUsd: { type: Number, default: null },
    assessableValueInr: { type: Number, default: null },
    dutyAmountInr: { type: Number, default: null },
    dutyPaidStatus: { type: String, default: '', trim: true },
    dutyPaidDate: { type: String, default: '', trim: true },
    oocDate: { type: String, default: '', trim: true },
    railOutDate: { type: String, default: '', trim: true },
    gateOutDate: { type: String, default: '', trim: true },
    chaName: { type: String, default: '', trim: true },
    examinationRemarks: { type: String, default: '', trim: true },
    boeSource: { type: String, default: '', trim: true },
    boeLastTrackedAt: { type: Date, default: null },
    stageTrackingMeta: { type: Schema.Types.Mixed, default: null },
    lastModifiedBy: { type: String, default: '', index: true, trim: true },
    lastModifiedByRole: { type: String, default: '', trim: true },
    humanEtaUpdatedAt: { type: Date, default: null },
    humanEtaLockedUntil: { type: Date, default: null },
    humanEtaEnteredBy: { type: String, default: '', trim: true },
    humanEtaSource: { type: String, default: '', trim: true },
    modifiedHistory: { type: [Schema.Types.Mixed], default: [] },
    dailyChanges: { type: [Schema.Types.Mixed], default: [] },
    status: { type: String, default: 'Pending' },
    deliveryDate: { type: String, default: '' },
    daysToDeliver: { type: Number, default: null },
    isDelivered: { type: Boolean, default: false, index: true },
    vesselName: { type: String, default: '' },
    voyageNumber: { type: String, default: '' },
    lastApiSync: { type: Date, default: null },
    etaUpdatedAt: { type: Date, default: null },
    jsonCargoData: { type: Schema.Types.Mixed, default: null },
    apiCalled: { type: Boolean, default: false, index: true },
    apiCallCount: { type: Number, default: 0 },
    apiCallHistory: { type: [Schema.Types.Mixed], default: [] },
    shipmentCount: { type: Number, default: 0 },
    planNumber: { type: String, default: '' },
    warehouse: { type: String, default: 'China Warehouse' },
    loadingDate: { type: String, default: '' },
    chinaClearanceDate: { type: String, default: '' },
    planStatus: {
      type: String,
      enum: ['Draft', 'Planning', 'Loaded', 'Loaded in Container', 'Finalized', 'In Transit', 'Partially Delivered', 'Delivered'],
      default: 'Planning',
      index: true,
    },
    isFinalized: { type: Boolean, default: false, index: true },
    finalizedAt: { type: Date, default: null },
    allottedActualAt: { type: Date, default: null },
    totalQuantity: { type: Number, default: 0 },
    totalWeight: { type: String, default: '' },
    totalVolume: { type: String, default: '' },
    remarks: {
      type: [
        {
          date: { type: String, required: true, trim: true },
          remarks: { type: String, required: true, trim: true },
          createdAt: { type: Date, default: Date.now },
          createdBy: { type: String, default: 'Admin' },
        },
      ],
      default: [],
    },
  },
  {
    timestamps: true,
    strict: false,
  }
);

ContainerSchema.index({ containerNumber: 1, container: 1 });
ContainerSchema.index({ warehouse: 1, planStatus: 1 });
ContainerSchema.index({ status: 1, lastApiSync: 1 });

ContainerSchema.pre('save', function (next) {
  const doc = this as any;
  const computed = computeContainerStatus({
    container: doc.container,
    containerNumber: doc.containerNumber,
    warehouse: doc.warehouse,
    shippingLine: doc.shippingLine,
    isDelivered: doc.isDelivered,
    deliveryDate: doc.deliveryDate,
    status: doc.status,
    destinationDate: doc.destinationDate,
    eta: doc.eta,
    rawEta: doc.rawEta,
    portDate: doc.portDate,
    shippedTo: doc.shippedTo,
    remarks: doc.remarks,
  });
  doc.status = computed.status;
  if (doc.planStatus && doc.planStatus !== 'Delivered') {
    if (computed.status === 'Delivered') {
      doc.planStatus = 'Delivered';
    } else if (computed.status === 'Loaded in Container') {
      doc.planStatus = 'Loaded in Container';
    } else if (hasActualContainerNumber(doc.containerNumber, doc.container)) {
      doc.planStatus = 'In Transit';
    } else {
      doc.planStatus = 'Planning';
    }
  }
  next();
});

ContainerSchema.pre(['findOneAndUpdate', 'updateOne'], function (next) {
  const update = this.getUpdate() as any;
  if (!update) return next();
  const setObj = update.$set || update;
  if (setObj.isDelivered || (setObj.status && String(setObj.status).toLowerCase() === 'delivered')) {
    return next();
  }
  const hasRelevantField =
    setObj.containerNumber !== undefined ||
    setObj.destinationDate !== undefined ||
    setObj.rawEta !== undefined ||
    setObj.portDate !== undefined;
  if (!hasRelevantField) return next();

  const computed = computeContainerStatus({
    container: setObj.container,
    containerNumber: setObj.containerNumber,
    warehouse: setObj.warehouse,
    shippingLine: setObj.shippingLine,
    isDelivered: setObj.isDelivered,
    deliveryDate: setObj.deliveryDate,
    status: setObj.status,
    destinationDate: setObj.destinationDate,
    eta: setObj.eta,
    rawEta: setObj.rawEta,
    portDate: setObj.portDate,
    shippedTo: setObj.shippedTo,
  });

  if (setObj.containerNumber !== undefined) {
    if (update.$set) {
      update.$set.status = computed.status;
      if (update.$set.planStatus && update.$set.planStatus !== 'Delivered') {
        update.$set.planStatus =
          computed.status === 'Loaded in Container'
            ? 'Loaded in Container'
            : hasActualContainerNumber(setObj.containerNumber, setObj.container)
            ? 'In Transit'
            : 'Planning';
      }
    } else {
      update.status = computed.status;
      if (update.planStatus && update.planStatus !== 'Delivered') {
        update.planStatus =
          computed.status === 'Loaded in Container'
            ? 'Loaded in Container'
            : hasActualContainerNumber(setObj.containerNumber, setObj.container)
            ? 'In Transit'
            : 'Planning';
      }
    }
  }
  next();
});

if (MODEL_ENCRYPTION_CONFIG.Container) {
  ContainerSchema.plugin(mongooseEncryptPlugin, MODEL_ENCRYPTION_CONFIG.Container);
}
export default createPgAwareModel(mongoose.models.Container || mongoose.model<IContainer>('Container', ContainerSchema));
