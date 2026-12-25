import Container from '@/models/Container';
import Shipment from '@/models/Shipment';
import WarehouseReceipt from '@/models/WarehouseReceipt';
import Bill from '@/models/Bill';
import { getTodayIstYmd } from '@/lib/containerStatus';
import { buildStatusAuditRemark } from '@/lib/etaAuditAndLock';
import { parseMetricNumber } from '@/lib/metricUtils';
import { invalidateContainerCache } from '@/lib/redis';

export const KS29_DEC_DELIVERY_CUTOFF_YMD = '2026-12-01';

export const KS29_MONTH_ABBR = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'] as const;
const KS29_DAILY_SEQ_REGEX = /^(\d{2})(JAN|FEB|MAR|APR|MAY|JUN|JUL|AUG|SEP|OCT|NOV|DEC)(\d{2})-(\d{2,})$/i;
const KS29_MONTHLY_CONTAINER_REGEX = /^(JAN|FEB|MAR|APR|MAY|JUN|JUL|AUG|SEP|OCT|NOV|DEC)[\s\-_]*(\d{2})[\s\-_]*(\d{2,})$/i;

/**
 * Normalizes spacing/casing for KS-29 Air loading plan codes (`25dec26-1` -> `25DEC26-01`).
 */
export function normalizeKs29MonthlyContainerName(name?: string | null): string | null {
  const s = String(name || '').trim();
  const daily = s.match(KS29_DAILY_SEQ_REGEX);
  if (daily) {
    return `${daily[1]}${daily[2].toUpperCase()}${daily[3]}-${daily[4].padStart(2, '0')}`;
  }
  return null;
}

export function isKs29MonthlyContainerName(name?: string | null): boolean {
  const s = String(name || '').trim();
  return KS29_DAILY_SEQ_REGEX.test(s) || KS29_MONTHLY_CONTAINER_REGEX.test(s);
}

/**
 * Strictly returns true ONLY for the KS-29 warehouse (and its legacy GZ-SEA alias).
 * Other China warehouses (RS-21, AS-14, YW-55) must NEVER use this Air auto-loading workflow.
 */
export function isKs29Warehouse(warehouse?: string | null): boolean {
  const clean = String(warehouse || '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
  return clean === 'KS29' || clean === 'GZSEA';
}

/**
 * Identifies KS-29 / Air containers (`25DEC26-01`, legacy `DEC 26 01`, `<date>-AIR`, `warehouse: 'KS-29'`, or carrier `'AIR'`).
 */
export function isKs29AirContainerRecord(docOrName: any): boolean {
  if (!docOrName) return false;
  if (typeof docOrName === 'string') {
    const s = docOrName.trim();
    return /-AIR$/i.test(s) || isKs29MonthlyContainerName(s);
  }
  const contName = String(docOrName.container || docOrName.containerNumber || '').trim();
  const wh = String(docOrName.warehouse || '').trim();
  const line = String(docOrName.shippingLine || '').trim().toUpperCase();
  return /-AIR$/i.test(contName) || isKs29MonthlyContainerName(contName) || isKs29Warehouse(wh) || line === 'AIR';
}

/**
 * Normalize a receipt / loading date string into `YYYY-MM-DD`, falling back to today IST.
 */
export function normalizeKs29DateYmd(raw?: any, fallback?: string): string {
  const s = String(raw ?? '').trim();
  if (s) {
    const iso = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
    if (iso) return `${iso[1]}-${iso[2]}-${iso[3]}`;
    const dmy = s.match(/^(\d{1,2})[-\/](\d{1,2})[-\/](\d{2,4})/);
    if (dmy) {
      const day = dmy[1].padStart(2, '0');
      const month = dmy[2].padStart(2, '0');
      const yr = dmy[3].length === 2 ? `20${dmy[3]}` : dmy[3];
      return `${yr}-${month}-${day}`;
    }
  }
  return fallback || getTodayIstYmd();
}

/**
 * Returns KS-29 date prefix `DDMMMYY` (e.g. `2026-12-25` -> `25DEC26`, `2027-01-05` -> `05JAN27`).
 */
export function formatKs29MonthlyPrefix(rawDate?: any): string {
  const ymd = normalizeKs29DateYmd(rawDate);
  const m = ymd.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) {
    const fallback = getTodayIstYmd();
    const fm = fallback.match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (!fm) return '25DEC26';
    const mon = KS29_MONTH_ABBR[Math.max(0, Math.min(11, parseInt(fm[2], 10) - 1))];
    return `${fm[3]}${mon}${fm[1].slice(-2)}`;
  }
  const monIdx = Math.max(0, Math.min(11, parseInt(m[2], 10) - 1));
  return `${m[3]}${KS29_MONTH_ABBR[monIdx]}${m[1].slice(-2)}`;
}

/**
 * Formats a loading/dispatch date into KS-29 Air loading plan code: `25DEC26-01`, `01DEC26-01`, `05JAN27-01`.
 */
export function formatKs29AirContainerName(rawDate?: any, sequence = 1): string {
  const prefix = formatKs29MonthlyPrefix(rawDate);
  const seqStr = String(Math.max(1, Math.floor(sequence))).padStart(2, '0');
  return `${prefix}-${seqStr}`;
}

let ks29AllocLock: Promise<any> = Promise.resolve();

/**
 * Resolves the existing KS-29 `DDMMMYY-NN` loading plan for `loadingDateYmd`, or allocates the next sequence `-01`, `-02`.
 */
export async function resolveOrAllocateKs29ContainerName(
  loadingDateYmd: string,
  preferredMap?: Map<string, string>
): Promise<string> {
  const ymd = normalizeKs29DateYmd(loadingDateYmd);
  if (preferredMap?.has(ymd)) {
    return preferredMap.get(ymd)!;
  }

  const run = async (): Promise<string> => {
    if (preferredMap?.has(ymd)) {
      return preferredMap.get(ymd)!;
    }
    const prefix = formatKs29MonthlyPrefix(ymd);
    const prefixEsc = prefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

    const existingForDate: any = await Container.findOne({
      loadingDate: ymd,
      container: { $regex: new RegExp(`^${prefixEsc}-\\d+$`, 'i') },
      isDelivered: { $ne: true },
      $or: [{ warehouse: /KS-?29|GZ-?SEA/i }, { shippingLine: 'AIR' }],
    })
      .select('container')
      .sort({ container: -1 })
      .lean();

    const normExisting = normalizeKs29MonthlyContainerName(existingForDate?.container);
    if (normExisting) {
      preferredMap?.set(ymd, normExisting);
      return normExisting;
    }

    const dayRows: any[] = await Container.find({
      container: { $regex: new RegExp(`^${prefixEsc}-\\d+$`, 'i') },
    })
      .select('container')
      .lean();

    let maxSeq = 0;
    for (const row of dayRows) {
      const m = String(row?.container || '').trim().match(/-(\d+)\s*$/);
      if (m) {
        const n = parseInt(m[1], 10);
        if (Number.isFinite(n) && n > maxSeq) maxSeq = n;
      }
    }
    if (preferredMap) {
      for (const assigned of preferredMap.values()) {
        if (assigned.toUpperCase().startsWith(`${prefix}-`)) {
          const m = assigned.match(/-(\d+)\s*$/);
          if (m) {
            const n = parseInt(m[1], 10);
            if (Number.isFinite(n) && n > maxSeq) maxSeq = n;
          }
        }
      }
    }

    const nextName = formatKs29AirContainerName(ymd, maxSeq + 1);
    preferredMap?.set(ymd, nextName);
    return nextName;
  };

  const p = ks29AllocLock.then(run, run);
  ks29AllocLock = p.catch(() => {});
  return p;
}

/**
 * Recompute container aggregate metrics cleanly from its Shipment items.
 */
async function refreshContainerAggregates(containerName: string): Promise<void> {
  const items = await Shipment.find({ container: containerName })
    .select('quantity weight volume isDelivered status')
    .lean();
  let totalQuantity = 0;
  let totalWeight = 0;
  let totalVolume = 0;
  for (const it of items as any[]) {
    totalQuantity += Math.max(0, Math.round(parseMetricNumber(it.quantity)));
    totalWeight += Math.max(0, parseMetricNumber(it.weight));
    totalVolume += Math.max(0, parseMetricNumber(it.volume));
  }
  await Container.updateOne(
    { container: containerName },
    {
      $set: {
        shipmentCount: items.length,
        totalQuantity,
        totalWeight: String(Math.round(totalWeight * 100) / 100),
        totalVolume: String(Math.round(totalVolume * 1000) / 1000),
      },
    }
  ).catch(() => {});
}

/**
 * Stages 1 & 2 for KS-29 ONLY:
 * - Stage 1: Received in Warehouse (when remainingQuantity > 0 && loadedQty === 0)
 * - Stage 2: Loaded in Container (when China WH dispatches/delivers stockState=1 / shipQuantity>0):
 *     Automatically creates monthly date-wise KS-29 Air Container (`DEC 26 01`, `JAN 27 01`, ...) & Shipment loading list item.
 *     Keeps container `isDelivered: false` (`Loaded in Container`) so Biller marks it Delivered on billing,
 *     UNLESS `forceDeliverBeforeDec1` is enabled and `loadingDateYmd < '2026-12-01'`.
 */
export async function syncKs29AirReceiptToLoadingList(params: {
  receiptDoc: any;
  dispatchDateYmd: string;
  forceDeliverBeforeDec1?: boolean;
  decCutoffYmd?: string;
  changedBy?: string;
  through?: string;
  containerNameOverride?: string;
  dateContainerCache?: Map<string, string>;
}): Promise<{
  skipped: boolean;
  containerName: string;
  loadingDateYmd: string;
  delivered: boolean;
}> {
  const { receiptDoc } = params;
  if (!receiptDoc || !isKs29Warehouse(receiptDoc.warehouse)) {
    return { skipped: true, containerName: '', loadingDateYmd: '', delivered: false };
  }

  const loadingDateYmd = normalizeKs29DateYmd(params.dispatchDateYmd);
  const containerName =
    normalizeKs29MonthlyContainerName(params.containerNameOverride) ||
    params.containerNameOverride?.trim() ||
    (await resolveOrAllocateKs29ContainerName(loadingDateYmd, params.dateContainerCache));
  const cutoffYmd = params.decCutoffYmd || KS29_DEC_DELIVERY_CUTOFF_YMD;
  const changedBy = params.changedBy || 'KS-29 Air Automation';
  const through = params.through || 'KS-29 Auto Air Loading';
  const now = new Date();

  const totalQty = Math.max(
    0,
    Math.round(parseMetricNumber(receiptDoc.quantity) || parseMetricNumber(receiptDoc.chinaReceivedQty))
  );
  const chinaDispatched = Math.max(0, Math.round(parseMetricNumber(receiptDoc.chinaDeliveredQty)));
  const dbLoaded = Math.max(0, Math.round(parseMetricNumber(receiptDoc.loadedQuantity)));
  const loadedQty =
    chinaDispatched > 0
      ? chinaDispatched
      : dbLoaded > 0
      ? dbLoaded
      : Number(receiptDoc.chinaStockState) === 1
      ? totalQty
      : 0;

  if (loadedQty <= 0) {
    return { skipped: true, containerName: '', loadingDateYmd, delivered: false };
  }

  const recEsc = String(receiptDoc.receipt || '').trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const existingBill = recEsc
    ? await Bill.findOne({ receipt: new RegExp(`^${recEsc}$`, 'i') })
        .select('_id createdAt')
        .lean()
        .catch(() => null)
    : null;

  const existingCont: any = await Container.findOne({
    container: new RegExp(`^${containerName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i'),
  }).lean();

  const shouldAutoDeliverPast = Boolean(
    (params.forceDeliverBeforeDec1 && loadingDateYmd < cutoffYmd) || existingBill
  );

  // Respect existing manual/biller delivery if it occurred after cutoff, unless backfilling Dec 1+ unbilled rows
  const containerAlreadyDeliveredByHuman = Boolean(
    existingCont?.isDelivered &&
      (existingCont?.manualDeliveredBy ||
        (existingCont?.lastModifiedBy && !/automation|backfill|agent|china/i.test(String(existingCont.lastModifiedBy))) ||
        loadingDateYmd < cutoffYmd ||
        existingBill)
  );
  const finalDelivered = shouldAutoDeliverPast || containerAlreadyDeliveredByHuman;
  const finalDeliveryDate = finalDelivered
    ? String(existingCont?.deliveryDate || loadingDateYmd).trim() || loadingDateYmd
    : '';
  const finalContainerStatus = finalDelivered ? 'Delivered' : 'Loaded in Container';

  const contStatusRemark = buildStatusAuditRemark({
    prevStatus: existingCont?.status || '',
    newStatus: finalContainerStatus,
    changedBy,
    changedByRole: 'system',
    through,
    at: now,
    extraNote: `KS-29 Air Container ${containerName} (${loadingDateYmd})`,
  });

  const contUpdateOp: any = {
    $set: {
      container: containerName,
      planNumber: containerName,
      warehouse: 'KS-29',
      shippingLine: 'AIR',
      shippedFrom: 'KS-29 Warehouse (China Air)',
      shippedTo: 'India Air Cargo (Delhi)',
      loadingDate: loadingDateYmd,
      startDate: loadingDateYmd,
      eta: finalDeliveryDate || loadingDateYmd,
      destinationDate: finalDeliveryDate || loadingDateYmd,
      planStatus: finalContainerStatus,
      status: finalContainerStatus,
      isFinalized: true,
      finalizedAt: existingCont?.finalizedAt || now,
      isDelivered: finalDelivered,
      deliveryDate: finalDeliveryDate,
      lastModifiedBy: changedBy,
      lastModifiedByRole: 'system',
    },
    $setOnInsert: {
      containerNumber: '',
    },
  };
  if (contStatusRemark) {
    contUpdateOp.$push = { remarks: contStatusRemark };
  }

  await Container.findOneAndUpdate(
    { container: new RegExp(`^${containerName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i') },
    contUpdateOp,
    { upsert: true, new: true }
  );

  // Compute proportional weight/volume for loadedQty
  const ratio = totalQty > 0 ? Math.min(1, loadedQty / totalQty) : 1;
  const origWt = parseMetricNumber(receiptDoc.weight);
  const origVol = parseMetricNumber(receiptDoc.volume);
  const loadedWt =
    parseMetricNumber(receiptDoc.chinaDeliveredWeight) > 0
      ? Math.round(parseMetricNumber(receiptDoc.chinaDeliveredWeight) * 100) / 100
      : Math.round(origWt * ratio * 100) / 100;
  const loadedVol =
    parseMetricNumber(receiptDoc.chinaDeliveredVolume) > 0
      ? Math.round(parseMetricNumber(receiptDoc.chinaDeliveredVolume) * 1000) / 1000
      : Math.round(origVol * ratio * 1000) / 1000;

  const existingShipment: any = await Shipment.findOne({
    $or: [
      ...(receiptDoc._id ? [{ receiptId: receiptDoc._id, warehouse: /KS-?29/i }] : []),
      {
        receipt: new RegExp(`^${recEsc}$`, 'i'),
        warehouse: /KS-?29/i,
      },
    ],
  });

  const shipRemark = buildStatusAuditRemark({
    prevStatus: existingShipment?.status || 'Received in Warehouse',
    newStatus: finalContainerStatus,
    changedBy,
    changedByRole: 'system',
    through,
    at: now,
    extraNote: `Receipt #${receiptDoc.receipt} ➔ ${containerName}`,
  });

  if (existingShipment) {
    existingShipment.container = containerName;
    existingShipment.warehouse = 'KS-29';
    existingShipment.warehouseEntry = 'KS-29';
    existingShipment.shippingLine = 'AIR';
    existingShipment.shippedFrom = 'KS-29 Warehouse (China Air)';
    existingShipment.shippedTo = 'India Air Cargo (Delhi)';
    existingShipment.date = receiptDoc.date || loadingDateYmd;
    existingShipment.loadingDate = loadingDateYmd;
    existingShipment.startDate = loadingDateYmd;
    existingShipment.eta = finalDeliveryDate || loadingDateYmd;
    existingShipment.destinationDate = finalDeliveryDate || loadingDateYmd;
    existingShipment.quantity = String(loadedQty);
    existingShipment.originalTotalQuantity = String(totalQty || loadedQty);
    existingShipment.weight = String(loadedWt);
    existingShipment.volume = String(loadedVol);
    existingShipment.commodity = receiptDoc.commodity || receiptDoc.english || 'Air Cargo';
    existingShipment.chinese = receiptDoc.chinese || '';
    existingShipment.english = receiptDoc.english || receiptDoc.commodity || 'Air Cargo';
    existingShipment.packaging = receiptDoc.packaging || 'Carton';
    existingShipment.mainMarka = receiptDoc.mainMarka || '';
    existingShipment.subMarka = receiptDoc.subMarka || '';
    existingShipment.party = receiptDoc.party || 'General Party';
    existingShipment.phone = receiptDoc.phone || '';
    existingShipment.status = finalContainerStatus;
    existingShipment.stockstatus = finalDelivered ? 'Delivered' : 'Dispatched';
    existingShipment.isDelivered = finalDelivered;
    existingShipment.deliveryDate = finalDeliveryDate;
    existingShipment.lastModifiedBy = changedBy;
    if (shipRemark) {
      if (!Array.isArray(existingShipment.containerRemarks)) existingShipment.containerRemarks = [];
      existingShipment.containerRemarks.push(shipRemark);
    }
    await existingShipment.save();
  } else {
    const newShip = new Shipment({
      receipt: String(receiptDoc.receipt || '').trim(),
      receiptId: receiptDoc._id,
      party: receiptDoc.party || 'General Party',
      phone: receiptDoc.phone || '',
      container: containerName,
      containerNumber: '',
      shippingLine: 'AIR',
      warehouse: 'KS-29',
      warehouseEntry: 'KS-29',
      date: receiptDoc.date || loadingDateYmd,
      loadingDate: loadingDateYmd,
      startDate: loadingDateYmd,
      eta: finalDeliveryDate || loadingDateYmd,
      destinationDate: finalDeliveryDate || loadingDateYmd,
      quantity: String(loadedQty),
      originalTotalQuantity: String(totalQty || loadedQty),
      isSplit: totalQty > loadedQty,
      splitIndex: 1,
      weight: String(loadedWt),
      volume: String(loadedVol),
      commodity: receiptDoc.commodity || receiptDoc.english || 'Air Cargo',
      chinese: receiptDoc.chinese || '',
      english: receiptDoc.english || receiptDoc.commodity || 'Air Cargo',
      packaging: receiptDoc.packaging || 'Carton',
      mainMarka: receiptDoc.mainMarka || '',
      subMarka: receiptDoc.subMarka || '',
      shippedFrom: 'KS-29 Warehouse (China Air)',
      shippedTo: 'India Air Cargo (Delhi)',
      status: finalContainerStatus,
      stockstatus: finalDelivered ? 'Delivered' : 'Dispatched',
      isDelivered: finalDelivered,
      deliveryDate: finalDeliveryDate,
      rate: receiptDoc.rate || '',
      salesRate: receiptDoc.salesRate || '',
      lastModifiedBy: changedBy,
      containerRemarks: shipRemark ? [shipRemark] : [],
      uploadedAt: receiptDoc.uploadedAt || now,
    });
    await newShip.save();
  }

  // Update WarehouseReceipt stage cleanly
  const remQty = Math.max(0, totalQty - loadedQty);
  const whStatus =
    remQty > 0
      ? finalDelivered
        ? 'Partially Delivered'
        : 'Partially Loaded'
      : finalDelivered
      ? 'Delivered'
      : 'Loaded in Container';
  const whStockStatus =
    remQty > 0
      ? finalDelivered
        ? 'Partially Delivered'
        : 'Partially Dispatched'
      : finalDelivered
      ? 'Delivered'
      : 'Dispatched';

  await WarehouseReceipt.updateOne(
    { _id: receiptDoc._id },
    {
      $set: {
        loadedQuantity: loadedQty,
        remainingQuantity: remQty,
        loadedWeight: loadedWt,
        loadedVolume: loadedVol,
        status: whStatus,
        stockstatus: whStockStatus,
        isDelivered: remQty === 0 && finalDelivered,
        deliveryDate: remQty === 0 && finalDelivered ? finalDeliveryDate : '',
        chinaDispatchDate: loadingDateYmd,
        loadedContainer: containerName,
      },
    }
  );

  await refreshContainerAggregates(containerName);
  await invalidateContainerCache(containerName).catch(() => {});

  return {
    skipped: false,
    containerName,
    loadingDateYmd,
    delivered: finalDelivered,
  };
}

/**
 * Stage 3 for KS-29 ONLY:
 * When the Biller generates a bill for a KS-29 / `<date>-AIR` container that is still in `Loaded in Container`,
 * automatically mark the container, its shipments, and fully-delivered receipts as `Delivered` right away.
 */
export async function markKs29ContainerDeliveredOnBilling(params: {
  containerDoc: any;
  billerUsername: string;
  billerRole?: string;
  deliveryDateYmd?: string;
}): Promise<{ markedDelivered: boolean; container: string; deliveryDate: string }> {
  const c = params.containerDoc;
  if (!c || !isKs29AirContainerRecord(c)) {
    return { markedDelivered: false, container: c?.container || '', deliveryDate: '' };
  }
  const alreadyDelivered = Boolean(
    c.isDelivered || /^delivered$/i.test(String(c.status || '')) || (c.deliveryDate && String(c.deliveryDate).trim())
  );
  if (alreadyDelivered) {
    return {
      markedDelivered: false,
      container: c.container,
      deliveryDate: String(c.deliveryDate || '').trim(),
    };
  }

  const now = new Date();
  const cleanDeliveryDate = normalizeKs29DateYmd(params.deliveryDateYmd, getTodayIstYmd());
  const statusRemark = buildStatusAuditRemark({
    prevStatus: c.status || 'Loaded in Container',
    newStatus: 'Delivered',
    changedBy: params.billerUsername,
    changedByRole: params.billerRole || 'biller',
    through: 'Biller Portal (Auto on Bill Creation)',
    at: now,
    extraNote: `Delivery Date: ${cleanDeliveryDate}`,
  });

  const contOp: any = {
    $set: {
      status: 'Delivered',
      planStatus: 'Delivered',
      deliveryDate: cleanDeliveryDate,
      isDelivered: true,
      manualDeliveryConfirmed: true,
      manualDeliveredAt: now,
      manualDeliveredBy: params.billerUsername,
      lastModifiedBy: params.billerUsername,
      lastModifiedByRole: params.billerRole || 'biller',
    },
  };
  if (statusRemark) contOp.$push = { remarks: statusRemark };

  await Container.updateOne({ _id: c._id }, contOp);

  const shipOp: any = {
    $set: {
      status: 'Delivered',
      stockstatus: 'Delivered',
      deliveryDate: cleanDeliveryDate,
      isDelivered: true,
      lastModifiedBy: params.billerUsername,
      lastModifiedByRole: params.billerRole || 'biller',
    },
  };
  if (statusRemark) shipOp.$push = { containerRemarks: statusRemark };

  const affectedShipments = await Shipment.find({ container: c.container }).lean();
  await Shipment.updateMany({ container: c.container }, shipOp);

  for (const s of affectedShipments as any[]) {
    if (!s.receiptId && !s.receipt) continue;
    const whFilter: any = s.receiptId
      ? { _id: s.receiptId }
      : { receipt: new RegExp(`^${String(s.receipt).trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i'), warehouse: /KS-?29/i };
    const whDoc: any = await WarehouseReceipt.findOne(whFilter).lean();
    if (!whDoc) continue;
    const rem = Math.max(0, Number(whDoc.remainingQuantity ?? Number(whDoc.quantity || 0) - Number(whDoc.loadedQuantity || 0)));
    if (rem === 0) {
      await WarehouseReceipt.updateOne(
        { _id: whDoc._id },
        {
          $set: {
            isDelivered: true,
            deliveryDate: cleanDeliveryDate,
            status: 'Delivered',
            stockstatus: 'Delivered',
          },
        }
      );
    }
  }

  await invalidateContainerCache(c.container).catch(() => {});
  return {
    markedDelivered: true,
    container: c.container,
    deliveryDate: cleanDeliveryDate,
  };
}

/**
 * Past Backfill for KS-29 ONLY:
 * - Processes all existing KS-29 WarehouseReceipts in strict chronological dispatch-date order
 * - In-stock items remain in Stage 1 ('Received in Warehouse')
 * - Dispatched items get monthly sequential Containers (`SEP 26 01`, `DEC 26 01`, `JAN 27 01`, ...) & Shipment loading lists
 * - Items before Dec 1 (`date < '2026-12-01'`) are marked Delivered
 * - Unbilled items from Dec 1 onward (`date >= '2026-12-01'`) stay NOT Delivered ('Loaded in Container') until Biller makes bill
 */
export async function backfillKs29AirWorkflowAndContainers(options?: {
  decCutoffYmd?: string;
  changedBy?: string;
}): Promise<{
  totalKs29Receipts: number;
  inStockStage1: number;
  loadedStage2DecPlus: number;
  deliveredBeforeDec1: number;
  containersAffected: number;
}> {
  const cutoffYmd = options?.decCutoffYmd || KS29_DEC_DELIVERY_CUTOFF_YMD;
  const changedBy = options?.changedBy || 'KS-29 Past Backfill';

  const receipts: any[] = await WarehouseReceipt.find({
    warehouse: { $in: ['KS-29', 'KS29', 'GZ-SEA'] },
  }).lean();

  let inStockStage1 = 0;
  let loadedStage2DecPlus = 0;
  let deliveredBeforeDec1 = 0;
  const touchedContainers = new Set<string>();
  const dispatchedWork: Array<{ receiptDoc: any; dispatchDate: string }> = [];

  for (const r of receipts) {
    const qty = Math.max(0, Math.round(parseMetricNumber(r.quantity)));
    const loaded = Math.max(
      0,
      Math.round(parseMetricNumber(r.chinaDeliveredQty) || parseMetricNumber(r.loadedQuantity))
    );
    const rem = Math.max(0, qty - loaded);
    const isDispatched = Number(r.chinaStockState) === 1 || loaded > 0 || (qty > 0 && rem === 0);

    if (!isDispatched) {
      inStockStage1++;
      continue;
    }

    const dispatchDate = normalizeKs29DateYmd(
      r.chinaDispatchDate || r.loadingDate || r.deliveryDate || r.date || r.chinaRawDate
    );
    dispatchedWork.push({ receiptDoc: r, dispatchDate });
  }

  // Sort chronologically by dispatchDate then receipt number so monthly sequences (01, 02, ...) align with calendar dates
  dispatchedWork.sort((a, b) => {
    const dc = a.dispatchDate.localeCompare(b.dispatchDate);
    if (dc !== 0) return dc;
    return String(a.receiptDoc?.receipt || '').localeCompare(String(b.receiptDoc?.receipt || ''));
  });

  const dateContainerCache = new Map<string, string>();

  for (const item of dispatchedWork) {
    const res = await syncKs29AirReceiptToLoadingList({
      receiptDoc: item.receiptDoc,
      dispatchDateYmd: item.dispatchDate,
      forceDeliverBeforeDec1: true,
      decCutoffYmd: cutoffYmd,
      changedBy,
      through: 'KS-29 Past Backfill Migration',
      dateContainerCache,
    });

    if (!res.skipped) {
      touchedContainers.add(res.containerName);
      if (res.delivered) deliveredBeforeDec1++;
      else loadedStage2DecPlus++;
    }
  }

  return {
    totalKs29Receipts: receipts.length,
    inStockStage1,
    loadedStage2DecPlus,
    deliveredBeforeDec1,
    containersAffected: touchedContainers.size,
  };
}
