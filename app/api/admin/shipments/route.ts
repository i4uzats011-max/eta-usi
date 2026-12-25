import { NextRequest, NextResponse } from 'next/server';
import { connectToDatabase } from '@/lib/mongodb';
import { isPostgresEnabled, pgQuery } from '@/lib/postgres';
import Shipment from '@/models/Shipment';
import Container from '@/models/Container';
import WarehouseReceipt from '@/models/WarehouseReceipt';
import { isStaffOrAdminAuthenticated, isSuperAdminAuthenticated, getAuthenticatedUser } from '@/lib/auth';
import { recordEditLog } from '@/lib/auditLog';
import { translateToEnglish, hasChineseCharacters } from '@/lib/translate';
import { computeContainerStatus } from '@/lib/containerStatus';
import { computeBlindIndex } from '@/lib/cryptoEngine';
import { buildEtaAuditRemark, buildHumanEtaLockFields, buildStatusAuditRemark, hasActualEtaChange } from '@/lib/etaAuditAndLock';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;
export const preferredRegion = 'bom1';

// Lean field projection for fast admin/staff list views (excludes large nested payloads like jsonCargoData)
const SHIPMENT_LIST_PROJECTION = {
  receipt: 1,
  container: 1,
  containerNumber: 1,
  blNumber: 1,
  shippingLine: 1,
  stockstatus: 1,
  warehouse: 1,
  date: 1,
  warehouseEntry: 1,
  quantity: 1,
  weight: 1,
  volume: 1,
  commodity: 1,
  chinese: 1,
  english: 1,
  packaging: 1,
  subMarka: 1,
  mainMarka: 1,
  eta: 1,
  previousEta: 1,
  etaChangeMessage: 1,
  status: 1,
  shippedFrom: 1,
  shippedTo: 1,
  currentLocation: 1,
  startDate: 1,
  destinationDate: 1,
  vesselName: 1,
  voyageNumber: 1,
  lastApiSync: 1,
  etaUpdatedAt: 1,
  deliveryDate: 1,
  daysToDeliver: 1,
  isDelivered: 1,
  party: 1,
  loadingDate: 1,
  receiptId: 1,
  originalTotalQuantity: 1,
  isSplit: 1,
  splitIndex: 1,
  rawEta: 1,
  portDate: 1,
  etaBufferDays: 1,
  lastModifiedBy: 1,
  lastModifiedByRole: 1,
  rate: 1,
  'Overall / Receipt Freight Rate': 1,
  rateFixed: 1,
  remarks: 1,
  messageSent: 1,
  messageSentAt: 1,
  messageSentDate: 1,
  uploadBatchId: 1,
  uploadedAt: 1,
  createdAt: 1,
  updatedAt: 1,
};

const WH_UNIFIED_PROJECTION = {
  receipt: 1,
  party: 1,
  phone: 1,
  warehouse: 1,
  warehouseEntry: 1,
  date: 1,
  quantity: 1,
  loadedQuantity: 1,
  remainingQuantity: 1,
  weight: 1,
  loadedWeight: 1,
  remainingWeight: 1,
  volume: 1,
  loadedVolume: 1,
  remainingVolume: 1,
  commodity: 1,
  chinese: 1,
  english: 1,
  packaging: 1,
  mainMarka: 1,
  subMarka: 1,
  items: 1,
  status: 1,
  stockstatus: 1,
  deliveryDate: 1,
  isDelivered: 1,
  notes: 1,
  remarks: 1,
  salesPerson: 1,
  salesRemarks: 1,
  clearanceRiskPct: 1,
  bisRequired: 1,
  clearanceMovementStatus: 1,
  cargoLocationStatus: 1,
  aiClearanceSummary: 1,
  aiClearanceDetails: 1,
  lastChinaSyncAt: 1,
  chinaId: 1,
  chinaStockState: 1,
  uploadedAt: 1,
  createdAt: 1,
  updatedAt: 1,
};

const SHIPMENT_COMPACT_PROJECTION = {
  receipt: 1,
  container: 1,
  containerNumber: 1,
  blNumber: 1,
  shippingLine: 1,
  stockstatus: 1,
  warehouse: 1,
  warehouseEntry: 1,
  date: 1,
  quantity: 1,
  weight: 1,
  volume: 1,
  commodity: 1,
  chinese: 1,
  english: 1,
  packaging: 1,
  mainMarka: 1,
  subMarka: 1,
  party: 1,
  eta: 1,
  status: 1,
  deliveryDate: 1,
  daysToDeliver: 1,
  isDelivered: 1,
  loadingDate: 1,
  receiptId: 1,
  originalTotalQuantity: 1,
  isSplit: 1,
  splitIndex: 1,
  shippedFrom: 1,
  shippedTo: 1,
  currentLocation: 1,
  startDate: 1,
  destinationDate: 1,
  portDate: 1,
  rawEta: 1,
  etaBufferDays: 1,
  rate: 1,
  rateFixed: 1,
  uploadedAt: 1,
  createdAt: 1,
  updatedAt: 1,
};

const WH_COMPACT_PROJECTION = {
  receipt: 1,
  party: 1,
  warehouse: 1,
  warehouseEntry: 1,
  date: 1,
  quantity: 1,
  loadedQuantity: 1,
  remainingQuantity: 1,
  weight: 1,
  loadedWeight: 1,
  remainingWeight: 1,
  volume: 1,
  loadedVolume: 1,
  remainingVolume: 1,
  commodity: 1,
  chinese: 1,
  english: 1,
  packaging: 1,
  mainMarka: 1,
  subMarka: 1,
  status: 1,
  stockstatus: 1,
  deliveryDate: 1,
  isDelivered: 1,
  chinaStockState: 1,
  uploadedAt: 1,
  createdAt: 1,
  updatedAt: 1,
};

// Strip large AI clearance & item blobs in compact mode (Employee View list never renders them)
function toCompactEmployeeRow(row: any) {
  if (!row || (row.aiClearanceDetails === undefined && row.aiClearanceSummary === undefined && row.items === undefined)) {
    return row;
  }
  const { aiClearanceDetails: _acd, aiClearanceSummary: _acs, items: _items, ...rest } = row;
  return rest;
}

// Short-TTL in-memory cache for Container lookup
let cachedContainers: { data: any[]; expiresAt: number } | null = null;
const CONTAINER_CACHE_TTL_MS = 30_000;

// Short-TTL in-memory cache for lightweight filter metadata (?meta=true)
let cachedMeta: { data: any; watermark: string; expiresAt: number } | null = null;
const META_CACHE_TTL_MS = 60_000;

// Watermark-Validated Unified Decrypted Master Index (Shipments + ALL WarehouseReceipts)
// Ensures <10ms fast response while reflecting any DB insert/update IMMEDIATELY!
let unifiedCargoCache: {
  watermark: string;
  builtAt: number;
  records: any[];
} | null = null;

function invalidateEmployeeCargoCache() {
  unifiedCargoCache = null;
  cachedMeta = null;
  suggestMarkaCache = null;
}

async function getContainersForEnrichment(bypassCache = false): Promise<any[]> {
  const now = Date.now();
  if (!bypassCache && cachedContainers && cachedContainers.expiresAt > now) {
    return cachedContainers.data;
  }
  const data = isPostgresEnabled()
    ? await pgQuery<{ raw_doc: any }>(`SELECT raw_doc FROM containers`).then((r) => r.rows.map((x) => x.raw_doc))
    : await Container.find({})
        .select('container containerNumber shippingLine isDelivered deliveryDate status destinationDate eta rawEta portDate railOutDate loadingDate shippedFrom shippedTo currentLocation remarks')
        .lean();
  cachedContainers = { data, expiresAt: now + CONTAINER_CACHE_TTL_MS };
  return data;
}

function buildContainerMap(containers: any[]) {
  const cMap = new Map<string, any>();
  for (const c of containers as any[]) {
    cMap.set(String(c.container || '').toUpperCase().trim(), c);
  }
  return cMap;
}

async function getDbCargoWatermark(): Promise<{ watermark: string; shCount: number; whCount: number }> {
  if (isPostgresEnabled()) {
    const { rows } = await pgQuery<{
      sh_count: number;
      wh_count: number;
      sh_ts: string | null;
      wh_ts: string | null;
      c_ts: string | null;
    }>(`SELECT
      (SELECT COUNT(*)::int FROM shipments) AS sh_count,
      (SELECT COUNT(*)::int FROM warehouse_receipts) AS wh_count,
      (SELECT MAX(updated_at) FROM shipments) AS sh_ts,
      (SELECT MAX(updated_at) FROM warehouse_receipts) AS wh_ts,
      (SELECT MAX(updated_at) FROM containers) AS c_ts`);
    const row = rows[0];
    const shCount = row?.sh_count ?? 0;
    const whCount = row?.wh_count ?? 0;
    const shTs = row?.sh_ts ? new Date(row.sh_ts).getTime() : 0;
    const whTs = row?.wh_ts ? new Date(row.wh_ts).getTime() : 0;
    const cTs = row?.c_ts ? new Date(row.c_ts).getTime() : 0;
    const watermark = `${shCount}:${whCount}:${shTs}:${whTs}:${cTs}:pg`;
    return { watermark, shCount, whCount };
  }
  const [shCount, whCount, latestSh, latestWh, latestCont]: [number, number, any, any, any] = await Promise.all([
    Shipment.countDocuments({}),
    WarehouseReceipt.countDocuments({}),
    Shipment.findOne({}).sort({ updatedAt: -1 }).select('_id updatedAt').lean(),
    WarehouseReceipt.findOne({}).sort({ updatedAt: -1 }).select('_id updatedAt').lean(),
    Container.findOne({}).sort({ updatedAt: -1 }).select('_id updatedAt').lean(),
  ]);
  const shTs = latestSh?.updatedAt ? new Date(latestSh.updatedAt).getTime() : 0;
  const whTs = latestWh?.updatedAt ? new Date(latestWh.updatedAt).getTime() : 0;
  const cTs = latestCont?.updatedAt ? new Date(latestCont.updatedAt).getTime() : 0;
  const watermark = `${shCount}:${whCount}:${shTs}:${whTs}:${cTs}:${latestWh?._id || ''}:${latestSh?._id || ''}`;
  return { watermark, shCount, whCount };
}

function escapeRegex(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function buildUnifiedCargoRows(rawShipments: any[], rawWhReceipts: any[], allContainers: any[]): any[] {
  const cMap = buildContainerMap(allContainers);

  const whById = new Map<string, any>();
  const whByReceiptLower = new Map<string, any[]>();
  for (const w of rawWhReceipts) {
    whById.set(String(w._id), w);
    const rKey = String(w.receipt || '').trim().toLowerCase();
    if (rKey) {
      if (!whByReceiptLower.has(rKey)) whByReceiptLower.set(rKey, []);
      whByReceiptLower.get(rKey)!.push(w);
    }
  }

  const loadedCtnByWhId = new Map<string, number>();
  const shipmentsByReceiptLower = new Map<string, any[]>();

  const enrichedShipments = rawShipments.map((s: any) => {
    const rKey = String(s.receipt || '').trim().toLowerCase();
    if (rKey) {
      if (!shipmentsByReceiptLower.has(rKey)) shipmentsByReceiptLower.set(rKey, []);
      shipmentsByReceiptLower.get(rKey)!.push(s);
    }

    let matchedWh: any = s.receiptId ? whById.get(String(s.receiptId)) : null;
    if (!matchedWh && rKey) {
      const candidates = whByReceiptLower.get(rKey) || [];
      const sWh = String(s.warehouse || s.warehouseEntry || '').trim().toUpperCase();
      const sMark = String(s.mainMarka || s.subMarka || '').trim().toUpperCase();
      matchedWh =
        candidates.find(
          (w) =>
            String(w.warehouse || '').trim().toUpperCase() === sWh &&
            (!sMark || String(w.mainMarka || w.subMarka || '').trim().toUpperCase() === sMark)
        ) ||
        candidates.find((w) => String(w.warehouse || '').trim().toUpperCase() === sWh) ||
        (candidates.length === 1 ? candidates[0] : null);
    }

    if (matchedWh) {
      const whIdStr = String(matchedWh._id);
      const sQty = parseFloat(String(s.quantity || '0')) || 0;
      loadedCtnByWhId.set(whIdStr, (loadedCtnByWhId.get(whIdStr) || 0) + sQty);
    }

    const cDoc = cMap.get(String(s.container || '').toUpperCase().trim());
    const obj: any = { ...s };
    if (cDoc) {
      if (cDoc.isDelivered && !obj.isDelivered) obj.isDelivered = true;
      if (!obj.deliveryDate && cDoc.deliveryDate) obj.deliveryDate = cDoc.deliveryDate;
      if (cDoc.eta && cDoc.eta !== 'N/A' && cDoc.eta !== 'Pending') obj.eta = cDoc.eta;
      if (cDoc.destinationDate && cDoc.destinationDate !== 'Pending') obj.destinationDate = cDoc.destinationDate;
      if (cDoc.portDate) obj.portDate = cDoc.portDate;
      if (cDoc.railOutDate) obj.railOutDate = cDoc.railOutDate;
      if (cDoc.loadingDate) obj.loadingDate = cDoc.loadingDate;
      if (cDoc.currentLocation) obj.currentLocation = cDoc.currentLocation;
      if (!obj.shippingLine && cDoc.shippingLine) obj.shippingLine = cDoc.shippingLine;
      if (!obj.containerNumber && cDoc.containerNumber) obj.containerNumber = cDoc.containerNumber;
    }

    const computed = computeContainerStatus({
      container: obj.container || cDoc?.container,
      containerNumber: obj.containerNumber || cDoc?.containerNumber,
      isDelivered: Boolean(obj.isDelivered || cDoc?.isDelivered),
      deliveryDate: obj.deliveryDate || cDoc?.deliveryDate,
      status: obj.status || cDoc?.status,
      destinationDate: obj.destinationDate || cDoc?.destinationDate,
      eta: obj.eta || cDoc?.eta,
      rawEta: obj.rawEta || cDoc?.rawEta,
      portDate: obj.portDate || cDoc?.portDate,
      shippedTo: obj.shippedTo || cDoc?.shippedTo,
      remarks: cDoc?.remarks || obj.containerRemarks,
    });
    obj.status = computed.status;

    if (matchedWh) {
      obj.receiptId = obj.receiptId || String(matchedWh._id);
      obj.warehouse = obj.warehouse || matchedWh.warehouse || '';
      obj.warehouseEntry = obj.warehouseEntry || matchedWh.warehouseEntry || matchedWh.warehouse || '';
      obj.stockstatus = matchedWh.stockstatus || obj.stockstatus || 'Dispatched';
      obj.totalReceiptQuantity = matchedWh.quantity ?? obj.quantity;
      obj.loadedQuantity = matchedWh.loadedQuantity ?? obj.quantity;
      obj.remainingQuantity = matchedWh.remainingQuantity ?? 0;
      obj.remainingWeight = matchedWh.remainingWeight ?? 0;
      obj.remainingVolume = matchedWh.remainingVolume ?? 0;
      obj.chinese = obj.chinese || matchedWh.chinese || '';
      obj.english = obj.english || matchedWh.english || matchedWh.commodity || '';
      obj.commodity = obj.commodity || matchedWh.commodity || matchedWh.english || '';
      obj.packaging = obj.packaging || matchedWh.packaging || '';
      obj.mainMarka = obj.mainMarka || matchedWh.mainMarka || '';
      obj.subMarka = obj.subMarka || matchedWh.subMarka || '';
      obj.party = obj.party || matchedWh.party || '';
      obj.phone = matchedWh.phone || '';
      obj.notes = matchedWh.notes || matchedWh.remarks || obj.remarks || '';
      obj.salesPerson = matchedWh.salesPerson || '';
      obj.salesRemarks = matchedWh.salesRemarks || '';
      obj.clearanceRiskPct = matchedWh.clearanceRiskPct;
      obj.bisRequired = matchedWh.bisRequired;
      obj.clearanceMovementStatus = matchedWh.clearanceMovementStatus || '';
      obj.cargoLocationStatus = matchedWh.cargoLocationStatus || '';
      obj.aiClearanceSummary = matchedWh.aiClearanceSummary || '';
      obj.aiClearanceDetails = matchedWh.aiClearanceDetails || null;
      obj.items = matchedWh.items || [];
      obj.lastChinaSyncAt = matchedWh.lastChinaSyncAt || null;
      obj.chinaId = matchedWh.chinaId || '';
      obj.chinaStockState = matchedWh.chinaStockState;
    }
    obj.isWarehouseOnly = false;
    return obj;
  });

  // Append ALL unloaded WarehouseReceipts (e.g. 261212010 in AS-14 & KS-29!) + remaining warehouse stock on split loads
  const warehouseRows: any[] = [];
  for (const w of rawWhReceipts) {
    const whIdStr = String(w._id);
    const rKey = String(w.receipt || '').trim().toLowerCase();
    const wWh = String(w.warehouse || '').trim().toUpperCase();
    const wMark = String(w.mainMarka || w.subMarka || w.party || '').trim().toUpperCase();

    let matchedShipmentLoad = loadedCtnByWhId.get(whIdStr) || 0;
    let hasMatchingShipment = matchedShipmentLoad > 0;

    if (!hasMatchingShipment && rKey) {
      const rShips = (shipmentsByReceiptLower.get(rKey) || []).filter((s: any) => {
        const sWh = String(s.warehouse || s.warehouseEntry || '').trim().toUpperCase();
        if (sWh && wWh && sWh !== wWh) return false;
        const sMark = String(s.mainMarka || s.subMarka || s.party || '').trim().toUpperCase();
        if (sMark && wMark && sMark !== wMark) return false;
        return true;
      });
      if (rShips.length > 0) {
        hasMatchingShipment = true;
        matchedShipmentLoad = rShips.reduce((acc, s) => acc + (parseFloat(String(s.quantity || '0')) || 0), 0);
      }
    }

    const totalQty = typeof w.quantity === 'number' ? w.quantity : parseFloat(String(w.quantity || '0')) || 0;
    const recLoaded = typeof w.loadedQuantity === 'number' ? w.loadedQuantity : parseFloat(String(w.loadedQuantity || '0')) || 0;
    const effectiveLoaded = hasMatchingShipment ? matchedShipmentLoad : recLoaded;
    const remQty =
      typeof w.remainingQuantity === 'number' && !hasMatchingShipment
        ? w.remainingQuantity
        : Math.max(0, totalQty - effectiveLoaded);

    if (!hasMatchingShipment || remQty > 0) {
      const isRemainderRow = hasMatchingShipment && remQty > 0;
      const whCode = w.warehouse || w.warehouseEntry || 'China WH';
      const isDelivWh = Boolean(w.isDelivered || /^delivered$/i.test(String(w.status || '').trim()));
      const containerLabel = isDelivWh
        ? `Direct WH (${whCode})`
        : isRemainderRow
        ? `In Warehouse (${whCode} Bal)`
        : `In Warehouse (${whCode})`;
      const statusLabel = isDelivWh
        ? 'Delivered'
        : w.status || (w.stockstatus === 'In Stock' ? 'Received in Warehouse' : 'In Warehouse');

      warehouseRows.push({
        _id: isRemainderRow ? `${whIdStr}_wh_bal` : whIdStr,
        receiptId: whIdStr,
        isWarehouseOnly: true,
        isWarehouseRemainder: isRemainderRow,
        receipt: w.receipt || '',
        container: containerLabel,
        containerNumber: '',
        blNumber: '',
        shippingLine: '',
        stockstatus: w.stockstatus || (isDelivWh ? 'Delivered' : remQty > 0 ? 'In Stock' : 'Dispatched'),
        warehouse: w.warehouse || '',
        warehouseEntry: w.warehouseEntry || w.warehouse || '',
        date: w.date || '',
        quantity: isRemainderRow ? remQty : totalQty,
        totalReceiptQuantity: totalQty,
        loadedQuantity: effectiveLoaded,
        remainingQuantity: remQty,
        weight: isRemainderRow ? String(w.remainingWeight || w.weight || '0') : String(w.weight || '0'),
        remainingWeight: w.remainingWeight ?? w.weight ?? '0',
        volume: isRemainderRow ? String(w.remainingVolume || w.volume || '0') : String(w.volume || '0'),
        remainingVolume: w.remainingVolume ?? w.volume ?? '0',
        commodity: w.commodity || w.english || w.chinese || (w.items && w.items[0]?.itemName) || 'General Merchandise',
        chinese: w.chinese || (w.items && w.items[0]?.chinese) || '',
        english: w.english || w.commodity || (w.items && w.items[0]?.english) || '',
        packaging: w.packaging || (w.items && w.items[0]?.packaging) || '',
        mainMarka: w.mainMarka || (w.items && w.items[0]?.mainMarka) || '',
        subMarka: w.subMarka || (w.items && w.items[0]?.subMarka) || '',
        party: w.party || '',
        phone: w.phone || '',
        eta: isDelivWh ? 'Delivered' : 'In Warehouse',
        status: statusLabel,
        shippedFrom: `${whCode}, China`,
        shippedTo: 'Pending Container Loading',
        startDate: w.date || '',
        destinationDate: '',
        deliveryDate: w.deliveryDate || '',
        isDelivered: isDelivWh,
        notes: w.notes || w.remarks || '',
        remarks: w.remarks || w.notes || '',
        salesPerson: w.salesPerson || '',
        salesRemarks: w.salesRemarks || '',
        clearanceRiskPct: w.clearanceRiskPct,
        bisRequired: w.bisRequired,
        clearanceMovementStatus: w.clearanceMovementStatus || '',
        cargoLocationStatus: w.cargoLocationStatus || 'In Warehouse',
        aiClearanceSummary: w.aiClearanceSummary || '',
        aiClearanceDetails: w.aiClearanceDetails || null,
        items: w.items || [],
        lastChinaSyncAt: w.lastChinaSyncAt || null,
        chinaId: w.chinaId || '',
        chinaStockState: w.chinaStockState,
        uploadedAt: w.uploadedAt || w.createdAt || null,
        createdAt: w.createdAt || null,
        updatedAt: w.updatedAt || null,
      });
    }
  }

  // Sort newest first by date / updatedAt so newly added/synced DB receipts appear RIGHT ON TOP!
  return [...warehouseRows, ...enrichedShipments].sort((a, b) => {
    const da = String(a.date || '').slice(0, 10);
    const db = String(b.date || '').slice(0, 10);
    if (da && db && da !== db) return db.localeCompare(da);
    const ua = a.updatedAt ? new Date(a.updatedAt).getTime() : a.uploadedAt ? new Date(a.uploadedAt).getTime() : 0;
    const ub = b.updatedAt ? new Date(b.updatedAt).getTime() : b.uploadedAt ? new Date(b.uploadedAt).getTime() : 0;
    return ub - ua;
  });
}

async function getUnifiedEmployeeCargoRecords(forceFresh = false): Promise<{ records: any[]; watermark: string }> {
  const { watermark } = await getDbCargoWatermark();
  if (!forceFresh && unifiedCargoCache && unifiedCargoCache.watermark === watermark) {
    return { records: unifiedCargoCache.records, watermark };
  }

  const [rawShipments, rawWhReceipts, allContainers]: [any[], any[], any[]] = isPostgresEnabled()
    ? await Promise.all([
        pgQuery<{ raw_doc: any }>(`SELECT raw_doc FROM shipments ORDER BY created_at DESC`).then((r) =>
          r.rows.map((x) => x.raw_doc)
        ),
        pgQuery<{ raw_doc: any }>(`SELECT raw_doc FROM warehouse_receipts ORDER BY created_at DESC`).then((r) =>
          r.rows.map((x) => x.raw_doc)
        ),
        getContainersForEnrichment(true),
      ])
    : await Promise.all([
        Shipment.find({}, SHIPMENT_LIST_PROJECTION).sort({ _id: -1 }).lean(),
        WarehouseReceipt.find({}, WH_UNIFIED_PROJECTION).sort({ _id: -1 }).lean(),
        getContainersForEnrichment(true),
      ]);

  const combined = buildUnifiedCargoRows(rawShipments, rawWhReceipts, allContainers);

  unifiedCargoCache = {
    watermark,
    builtAt: Date.now(),
    records: combined,
  };
  return { records: combined, watermark };
}

function buildReceiptSuggestItems(records: any[], qLower: string, maxResults = 100) {
  const recMap = new Map<string, { value: string; count: number; hint?: string }>();
  for (const rec of records) {
    const val = String(rec.receipt || '').trim();
    if (!val) continue;
    if (qLower && !val.toLowerCase().includes(qLower)) continue;
    const ex = recMap.get(val);
    const whHint = rec.warehouse || rec.warehouseEntry || '';
    const mkHint = rec.mainMarka || rec.subMarka || '';
    const hintPiece = [whHint, mkHint, rec.stockstatus].filter(Boolean).join(' • ');
    if (ex) {
      ex.count += 1;
    } else {
      recMap.set(val, { value: val, count: 1, hint: hintPiece || undefined });
    }
  }
  return Array.from(recMap.values())
    .sort((a, b) => {
      if (qLower) {
        const aStarts = a.value.toLowerCase().startsWith(qLower) ? 0 : 1;
        const bStarts = b.value.toLowerCase().startsWith(qLower) ? 0 : 1;
        if (aStarts !== bStarts) return aStarts - bStarts;
      }
      return b.value.localeCompare(a.value, undefined, { numeric: true });
    })
    .slice(0, maxResults);
}

function buildContainerSuggestItems(records: any[], qLower: string, maxResults = 100) {
  const merged = new Map<string, { value: string; count: number; hint?: string }>();
  for (const rec of records) {
    const alias = String(rec.container || '').trim();
    const actual = String(rec.containerNumber || '').trim();
    if (alias && (!qLower || alias.toLowerCase().includes(qLower))) {
      const ex = merged.get(alias);
      if (ex) ex.count += 1;
      else merged.set(alias, { value: alias, count: 1, hint: actual || undefined });
    }
    if (actual && qLower && actual.toLowerCase().includes(qLower) && !merged.has(actual)) {
      merged.set(actual, { value: actual, count: 1, hint: alias ? `Alias: ${alias}` : undefined });
    }
  }
  return Array.from(merged.values())
    .sort((a, b) => a.value.localeCompare(b.value, undefined, { numeric: true }))
    .slice(0, maxResults);
}

function buildMarkaSuggestItems(records: any[], qLower: string, maxResults = 100) {
  const merged = new Map<string, { value: string; count: number; isMain: boolean; isSub: boolean }>();
  for (const rec of records) {
    const mm = String(rec.mainMarka || '').trim();
    const sm = String(rec.subMarka || '').trim();
    if (mm && (!qLower || mm.toLowerCase().includes(qLower))) {
      const ex = merged.get(mm);
      if (ex) {
        ex.count += 1;
        ex.isMain = true;
      } else {
        merged.set(mm, { value: mm, count: 1, isMain: true, isSub: false });
      }
    }
    if (sm && (!qLower || sm.toLowerCase().includes(qLower))) {
      const ex = merged.get(sm);
      if (ex) {
        ex.count += 1;
        ex.isSub = true;
      } else {
        merged.set(sm, { value: sm, count: 1, isMain: false, isSub: true });
      }
    }
  }
  return Array.from(merged.values())
    .sort((a, b) => {
      if (qLower) {
        const aStarts = a.value.toLowerCase().startsWith(qLower) ? 0 : 1;
        const bStarts = b.value.toLowerCase().startsWith(qLower) ? 0 : 1;
        if (aStarts !== bStarts) return aStarts - bStarts;
      }
      return a.value.localeCompare(b.value);
    })
    .slice(0, maxResults);
}

let suggestMarkaCache: { watermark: string; records: any[] } | null = null;

function buildExactRegexes(values: string[]): RegExp[] {
  return values.map((v) => new RegExp(`^${escapeRegex(v)}$`, 'i'));
}

function buildBlindHashes(values: string[]): string[] {
  return values.map((v) => computeBlindIndex(v)).filter(Boolean);
}

// GET: Returns unified data (Shipments + ALL WarehouseReceipts) for Admin & Employee View
export async function GET(req: NextRequest) {
  if (!isStaffOrAdminAuthenticated(req)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const { searchParams } = new URL(req.url);
  const metaOnly = searchParams.get('meta') === 'true';
  const summaryOnly = searchParams.get('summary') === 'true';
  const suggestType = searchParams.get('suggest')?.trim();
  const suggestQ = searchParams.get('q')?.trim() || '';
  const searchQuery = searchParams.get('search')?.trim();
  const fetchAll = searchParams.get('all') === 'true';
  const limitParam = searchParams.get('limit');
  const pageParam = searchParams.get('page');
  const skipParam = searchParams.get('skip');
  const beforeIdParam = searchParams.get('beforeId')?.trim();
  const fresh = searchParams.get('fresh') === '1';
  const isCompact = searchParams.get('compact') === 'true';
  const shProj = isCompact ? SHIPMENT_COMPACT_PROJECTION : SHIPMENT_LIST_PROJECTION;
  const whProj = isCompact ? WH_COMPACT_PROJECTION : WH_UNIFIED_PROJECTION;

  const markas = searchParams.getAll('marka').map((v) => v.trim()).filter(Boolean);
  const mainMarkas = searchParams.getAll('mainMarka').map((v) => v.trim()).filter(Boolean);
  const subMarkas = searchParams.getAll('subMarka').map((v) => v.trim()).filter(Boolean);
  const receipts = searchParams.getAll('receipt').map((v) => v.trim()).filter(Boolean);
  const containersFilter = searchParams.getAll('container').map((v) => v.trim()).filter(Boolean);
  const actualContainersFilter = searchParams.getAll('actualContainer').map((v) => v.trim()).filter(Boolean);
  const carriersFilter = searchParams.getAll('carrier').map((v) => v.trim()).filter(Boolean);
  const statusesFilter = searchParams.getAll('status').map((v) => v.trim()).filter(Boolean);
  const warehouseEntriesFilter = searchParams.getAll('warehouseEntry').map((v) => v.trim()).filter(Boolean);

  const hasStructuredFilters = Boolean(
    markas.length ||
      mainMarkas.length ||
      subMarkas.length ||
      receipts.length ||
      containersFilter.length ||
      actualContainersFilter.length ||
      carriersFilter.length ||
      statusesFilter.length ||
      warehouseEntriesFilter.length
  );

  try {
    if (!isPostgresEnabled()) {
      await connectToDatabase();
    }

    // ULTRA-FAST SUMMARY MODE (<10ms): Returns unified count + DB watermark for instant auto-sync on DB updates
    if (summaryOnly) {
      const wm = await getDbCargoWatermark();
      const total =
        unifiedCargoCache && unifiedCargoCache.watermark === wm.watermark
          ? unifiedCargoCache.records.length
          : wm.shCount + wm.whCount;
      return NextResponse.json({
        success: true,
        total,
        shipmentCount: wm.shCount,
        warehouseReceiptCount: wm.whCount,
        watermark: wm.watermark,
      });
    }

    // FAST DIRECT SUGGESTIONS PATH (<300ms even when full cache is cold)
    if (suggestType === 'receipt' || suggestType === 'container' || suggestType === 'marka') {
      const qLower = suggestQ.toLowerCase();
      if (!fresh && unifiedCargoCache) {
        const wm = await getDbCargoWatermark();
        if (unifiedCargoCache.watermark === wm.watermark) {
          const items =
            suggestType === 'receipt'
              ? buildReceiptSuggestItems(unifiedCargoCache.records, qLower, 100)
              : suggestType === 'container'
              ? buildContainerSuggestItems(unifiedCargoCache.records, qLower, 100)
              : buildMarkaSuggestItems(unifiedCargoCache.records, qLower, 100);
          return NextResponse.json({ success: true, type: suggestType, items, watermark: wm.watermark });
        }
      }

      if (suggestType === 'receipt') {
        const receiptFilter = suggestQ
          ? { receipt: { $regex: escapeRegex(suggestQ), $options: 'i' } }
          : { receipt: { $exists: true, $ne: '' } };
        const suggestProj = { receipt: 1, warehouse: 1, warehouseEntry: 1, mainMarka: 1, subMarka: 1, stockstatus: 1 };
        const [shDocs, whDocs]: [any[], any[]] = await Promise.all([
          Shipment.find(receiptFilter, suggestProj).sort({ _id: -1 }).limit(300).lean(),
          WarehouseReceipt.find(receiptFilter, suggestProj).sort({ _id: -1 }).limit(300).lean(),
        ]);
        const items = buildReceiptSuggestItems([...whDocs, ...shDocs], qLower, 100);
        return NextResponse.json({ success: true, type: 'receipt', items });
      }

      if (suggestType === 'container') {
        const bidx = suggestQ ? computeBlindIndex(suggestQ) : '';
        const cFilter = suggestQ
          ? {
              $or: [
                { container: { $regex: escapeRegex(suggestQ), $options: 'i' } },
                { containerNumber: { $regex: escapeRegex(suggestQ), $options: 'i' } },
                ...(bidx ? [{ containerNumber_bidx: bidx }] : []),
              ],
            }
          : { container: { $exists: true, $ne: '' } };
        const [shDocs, contDocs]: [any[], any[]] = await Promise.all([
          Shipment.find(cFilter, { container: 1, containerNumber: 1 }).sort({ _id: -1 }).limit(400).lean(),
          Container.find(
            suggestQ
              ? {
                  $or: [
                    { container: { $regex: escapeRegex(suggestQ), $options: 'i' } },
                    { containerNumber: { $regex: escapeRegex(suggestQ), $options: 'i' } },
                    ...(bidx ? [{ containerNumber_bidx: bidx }] : []),
                  ],
                }
              : {},
            { container: 1, containerNumber: 1 }
          )
            .limit(200)
            .lean(),
        ]);
        const items = buildContainerSuggestItems([...shDocs, ...contDocs], qLower, 100);
        return NextResponse.json({ success: true, type: 'container', items });
      }

      if (suggestType === 'marka') {
        if (!fresh && suggestMarkaCache) {
          const wm = await getDbCargoWatermark();
          if (suggestMarkaCache.watermark === wm.watermark) {
            const items = buildMarkaSuggestItems(suggestMarkaCache.records, qLower, 100);
            return NextResponse.json({ success: true, type: 'marka', items, watermark: wm.watermark });
          }
        }
        const markaFilter = suggestQ
          ? {
              $or: [
                { mainMarka: { $regex: escapeRegex(suggestQ), $options: 'i' } },
                { subMarka: { $regex: escapeRegex(suggestQ), $options: 'i' } },
              ],
            }
          : { $or: [{ mainMarka: { $exists: true, $ne: '' } }, { subMarka: { $exists: true, $ne: '' } }] };
        const [shMarkas, whMarkas]: [any[], any[]] = await Promise.all([
          Shipment.find(markaFilter, { mainMarka: 1, subMarka: 1 }).sort({ _id: -1 }).limit(300).lean(),
          WarehouseReceipt.find(markaFilter, { mainMarka: 1, subMarka: 1 }).sort({ _id: -1 }).limit(300).lean(),
        ]);
        const combinedMarkas = [...whMarkas, ...shMarkas];
        const items = buildMarkaSuggestItems(combinedMarkas, qLower, 100);
        return NextResponse.json({ success: true, type: 'marka', items });
      }
    }

    // FAST DIRECT FILTERED / SEARCH PATH (<500ms when full cache is cold)
    let allUnifiedRecords: any[] | null = null;
    let watermark = '';
    const hasIndexableStructuredFilter = Boolean(
      receipts.length ||
        containersFilter.length ||
        actualContainersFilter.length ||
        carriersFilter.length ||
        warehouseEntriesFilter.length ||
        markas.length ||
        mainMarkas.length ||
        subMarkas.length
    );
    const canFastGlobalSearch = Boolean(searchQuery && !hasStructuredFilters);

    if (!suggestType && !metaOnly && !fetchAll && (hasIndexableStructuredFilter || canFastGlobalSearch)) {
      if (!fresh && unifiedCargoCache) {
        const wm = await getDbCargoWatermark();
        watermark = wm.watermark;
        if (unifiedCargoCache.watermark === wm.watermark) {
          allUnifiedRecords = unifiedCargoCache.records;
        }
      }
      if (!allUnifiedRecords && hasIndexableStructuredFilter) {
        const shConds: any[] = [];
        const whConds: any[] = [];

        if (receipts.length > 0) {
          const rx = buildExactRegexes(receipts);
          shConds.push({ receipt: { $in: rx } });
          whConds.push({ receipt: { $in: rx } });
        }
        if (containersFilter.length > 0) {
          const rx = buildExactRegexes(containersFilter);
          const bidx = buildBlindHashes(containersFilter);
          shConds.push({
            $or: [
              { container: { $in: rx } },
              { containerNumber: { $in: rx } },
              ...(bidx.length ? [{ containerNumber_bidx: { $in: bidx } }] : []),
            ],
          });
        }
        if (actualContainersFilter.length > 0) {
          const rx = buildExactRegexes(actualContainersFilter);
          const bidx = buildBlindHashes(actualContainersFilter);
          shConds.push({
            $or: [
              { containerNumber: { $in: rx } },
              ...(bidx.length ? [{ containerNumber_bidx: { $in: bidx } }] : []),
            ],
          });
        }
        if (carriersFilter.length > 0) {
          shConds.push({ shippingLine: { $in: buildExactRegexes(carriersFilter) } });
        }
        if (warehouseEntriesFilter.length > 0) {
          const rx = buildExactRegexes(warehouseEntriesFilter);
          shConds.push({ $or: [{ warehouseEntry: { $in: rx } }, { warehouse: { $in: rx } }] });
          whConds.push({ $or: [{ warehouseEntry: { $in: rx } }, { warehouse: { $in: rx } }] });
        }
        if (markas.length > 0) {
          const rx = buildExactRegexes(markas);
          const bidx = buildBlindHashes(markas);
          const mkOr = [
            { mainMarka: { $in: rx } },
            { subMarka: { $in: rx } },
            { party: { $in: rx } },
            ...(bidx.length
              ? [{ mainMarka_bidx: { $in: bidx } }, { subMarka_bidx: { $in: bidx } }, { party_bidx: { $in: bidx } }]
              : []),
          ];
          shConds.push({ $or: mkOr });
          whConds.push({ $or: mkOr });
        }
        if (mainMarkas.length > 0) {
          const rx = buildExactRegexes(mainMarkas);
          const bidx = buildBlindHashes(mainMarkas);
          const mmOr = [{ mainMarka: { $in: rx } }, ...(bidx.length ? [{ mainMarka_bidx: { $in: bidx } }] : [])];
          shConds.push({ $or: mmOr });
          whConds.push({ $or: mmOr });
        }
        if (subMarkas.length > 0) {
          const rx = buildExactRegexes(subMarkas);
          const bidx = buildBlindHashes(subMarkas);
          const smOr = [{ subMarka: { $in: rx } }, ...(bidx.length ? [{ subMarka_bidx: { $in: bidx } }] : [])];
          shConds.push({ $or: smOr });
          whConds.push({ $or: smOr });
        }

        const shipmentOnlyFilter = Boolean(containersFilter.length || actualContainersFilter.length || carriersFilter.length);
        const shFilter = shConds.length > 1 ? { $and: shConds } : shConds[0];
        const whFilter = shipmentOnlyFilter ? null : whConds.length > 1 ? { $and: whConds } : whConds[0];

        const [rawSh, rawWh, conts]: [any[], any[], any[]] = await Promise.all([
          Shipment.find(shFilter, shProj).sort({ _id: -1 }).lean(),
          whFilter ? WarehouseReceipt.find(whFilter, whProj).sort({ _id: -1 }).lean() : Promise.resolve([]),
          getContainersForEnrichment(),
        ]);
        allUnifiedRecords = buildUnifiedCargoRows(rawSh, rawWh, conts);
      } else if (canFastGlobalSearch && searchQuery) {
        const qTrim = searchQuery.trim();
        const qRx = new RegExp(escapeRegex(qTrim), 'i');
        const qBidx = computeBlindIndex(qTrim);
        const shOr: any[] = [
          { receipt: qRx },
          { container: qRx },
          { shippingLine: qRx },
          { warehouse: qRx },
          { warehouseEntry: qRx },
        ];
        const whOr: any[] = [{ receipt: qRx }, { warehouse: qRx }, { warehouseEntry: qRx }];
        if (qBidx) {
          shOr.push(
            { mainMarka_bidx: qBidx },
            { subMarka_bidx: qBidx },
            { party_bidx: qBidx },
            { containerNumber_bidx: qBidx },
            { blNumber_bidx: qBidx }
          );
          whOr.push({ mainMarka_bidx: qBidx }, { subMarka_bidx: qBidx }, { party_bidx: qBidx });
        }
        const [rawSh, rawWh, conts]: [any[], any[], any[]] = await Promise.all([
          Shipment.find({ $or: shOr }, shProj).sort({ _id: -1 }).lean(),
          WarehouseReceipt.find({ $or: whOr }, whProj).sort({ _id: -1 }).lean(),
          getContainersForEnrichment(),
        ]);
        if (rawSh.length > 0 || rawWh.length > 0) {
          allUnifiedRecords = buildUnifiedCargoRows(rawSh, rawWh, conts);
        } else if (isCompact) {
          // Compact fallback for partial text/commodity search: scan newest 1500 compact docs (<2.5s, never 504)
          const [recentSh, recentWh]: [any[], any[]] = await Promise.all([
            Shipment.find({}, shProj).sort({ _id: -1 }).limit(1500).lean(),
            WarehouseReceipt.find({}, whProj).sort({ _id: -1 }).limit(1500).lean(),
          ]);
          allUnifiedRecords = buildUnifiedCargoRows(recentSh, recentWh, conts);
        }
      }
    }

    // FAST INITIAL PREVIEW PATH (<500ms when full cache is cold — avoids 504 on Employee View open)
    if (!suggestType && !metaOnly && !fetchAll && !searchQuery && !hasStructuredFilters) {
      const wm = await getDbCargoWatermark();
      if (!fresh && unifiedCargoCache && unifiedCargoCache.watermark === wm.watermark) {
        const preview = unifiedCargoCache.records.slice(0, 200);
        return NextResponse.json({
          shipments: preview,
          count: preview.length,
          total: unifiedCargoCache.records.length,
          watermark: wm.watermark,
        });
      }
      const [rawSh, rawWh, conts]: [any[], any[], any[]] = await Promise.all([
        Shipment.find({}, shProj).sort({ _id: -1 }).limit(100).lean(),
        WarehouseReceipt.find({}, whProj).sort({ _id: -1 }).limit(100).lean(),
        getContainersForEnrichment(),
      ]);
      const preview = buildUnifiedCargoRows(rawSh, rawWh, conts).slice(0, 150);
      return NextResponse.json({
        shipments: preview,
        count: preview.length,
        total: wm.shCount + wm.whCount,
        watermark: wm.watermark,
      });
    }

    // FAST PAGINATED FETCH-ALL PATH (<1.5s per chunk when full cache is cold — avoids 504 on background streaming)
    if (fetchAll && !beforeIdParam) {
      const wm = await getDbCargoWatermark();
      if (!fresh && unifiedCargoCache && unifiedCargoCache.watermark === wm.watermark) {
        allUnifiedRecords = unifiedCargoCache.records;
        watermark = wm.watermark;
      } else {
        const parsedLimit = limitParam ? parseInt(limitParam, 10) : 250;
        const limit = Math.max(1, Math.min(Number.isFinite(parsedLimit) ? parsedLimit : 250, 600));
        const parsedPage = pageParam ? parseInt(pageParam, 10) : 1;
        const parsedSkip = skipParam ? parseInt(skipParam, 10) : null;
        const skip =
          parsedSkip !== null && Number.isFinite(parsedSkip) && parsedSkip >= 0
            ? parsedSkip
            : Math.max(0, (Math.max(1, parsedPage) - 1) * limit);
        const page = Math.floor(skip / limit) + 1;

        const [rawSh, rawWh, conts]: [any[], any[], any[]] = await Promise.all([
          Shipment.find({}, shProj).sort({ _id: -1 }).skip(skip).limit(limit).lean(),
          WarehouseReceipt.find({}, whProj).sort({ _id: -1 }).skip(skip).limit(limit).lean(),
          getContainersForEnrichment(),
        ]);
        const shipments = buildUnifiedCargoRows(rawSh, rawWh, conts);
        const total = wm.shCount + wm.whCount;
        const hasMore = skip + limit < Math.max(wm.shCount, wm.whCount);
        return NextResponse.json({
          shipments,
          count: shipments.length,
          total,
          watermark: wm.watermark,
          page,
          skip,
          limit,
          nextBeforeId: null,
          totalPages: Math.max(1, Math.ceil(Math.max(wm.shCount, wm.whCount) / limit)),
          hasMore,
        });
      }
    }

    if (!allUnifiedRecords) {
      const loaded = await getUnifiedEmployeeCargoRecords(fresh);
      allUnifiedRecords = loaded.records;
      watermark = loaded.watermark;
    }

    // LIVE AUTOCOMPLETE SUGGESTIONS MODE: Search decrypted Marka, Receipt No, or Container No across ALL records
    if (suggestType) {
      const qLower = suggestQ.toLowerCase();
      const maxResults = 100;

      if (suggestType === 'marka') {
        const merged = new Map<string, { value: string; count: number; isMain: boolean; isSub: boolean }>();
        for (const rec of allUnifiedRecords) {
          const mm = String(rec.mainMarka || '').trim();
          const sm = String(rec.subMarka || '').trim();
          if (mm && (!qLower || mm.toLowerCase().includes(qLower))) {
            const ex = merged.get(mm);
            if (ex) {
              ex.count += 1;
              ex.isMain = true;
            } else {
              merged.set(mm, { value: mm, count: 1, isMain: true, isSub: false });
            }
          }
          if (sm && (!qLower || sm.toLowerCase().includes(qLower))) {
            const ex = merged.get(sm);
            if (ex) {
              ex.count += 1;
              ex.isSub = true;
            } else {
              merged.set(sm, { value: sm, count: 1, isMain: false, isSub: true });
            }
          }
        }
        const items = Array.from(merged.values())
          .sort((a, b) => {
            if (qLower) {
              const aStarts = a.value.toLowerCase().startsWith(qLower) ? 0 : 1;
              const bStarts = b.value.toLowerCase().startsWith(qLower) ? 0 : 1;
              if (aStarts !== bStarts) return aStarts - bStarts;
            }
            return a.value.localeCompare(b.value);
          })
          .slice(0, maxResults);
        return NextResponse.json({ success: true, type: 'marka', items, watermark });
      }

      if (suggestType === 'receipt') {
        const items = buildReceiptSuggestItems(allUnifiedRecords, qLower, maxResults);
        return NextResponse.json({ success: true, type: 'receipt', items, watermark });
      }

      if (suggestType === 'container') {
        const merged = new Map<string, { value: string; count: number; hint?: string }>();
        for (const rec of allUnifiedRecords) {
          const alias = String(rec.container || '').trim();
          const actual = String(rec.containerNumber || '').trim();
          if (alias && (!qLower || alias.toLowerCase().includes(qLower))) {
            const ex = merged.get(alias);
            if (ex) ex.count += 1;
            else merged.set(alias, { value: alias, count: 1, hint: actual || undefined });
          }
          if (actual && qLower && actual.toLowerCase().includes(qLower) && !merged.has(actual)) {
            merged.set(actual, { value: actual, count: 1, hint: alias ? `Alias: ${alias}` : undefined });
          }
        }
        const items = Array.from(merged.values())
          .sort((a, b) => a.value.localeCompare(b.value, undefined, { numeric: true }))
          .slice(0, maxResults);
        return NextResponse.json({ success: true, type: 'container', items, watermark });
      }

      return NextResponse.json({ success: true, items: [], watermark });
    }

    // FAST METADATA MODE
    if (metaOnly) {
      const now = Date.now();
      if (!fresh && cachedMeta && cachedMeta.watermark === watermark && cachedMeta.expiresAt > now) {
        return NextResponse.json(cachedMeta.data);
      }

      const markaCountMap = new Map<string, number>();
      const mainMarkCounts: Record<string, number> = {};
      const subMarkCounts: Record<string, number> = {};
      const receiptCounts: Record<string, number> = {};
      const carrierCounts: Record<string, number> = {};
      const containersSet = new Set<string>();
      const actualContainersSet = new Set<string>();
      const whEntriesSet = new Set<string>();

      for (const rec of allUnifiedRecords) {
        const mm = String(rec.mainMarka || '').trim();
        const sm = String(rec.subMarka || '').trim();
        const rNo = String(rec.receipt || '').trim();
        const cont = String(rec.container || '').trim();
        const actCont = String(rec.containerNumber || '').trim();
        const line = String(rec.shippingLine || '').trim();
        const whEnt = String(rec.warehouseEntry || rec.warehouse || '').trim();

        if (mm) {
          mainMarkCounts[mm] = (mainMarkCounts[mm] || 0) + 1;
          markaCountMap.set(mm, (markaCountMap.get(mm) || 0) + 1);
        }
        if (sm) {
          subMarkCounts[sm] = (subMarkCounts[sm] || 0) + 1;
          markaCountMap.set(sm, (markaCountMap.get(sm) || 0) + 1);
        }
        if (rNo) receiptCounts[rNo] = (receiptCounts[rNo] || 0) + 1;
        if (cont) containersSet.add(cont);
        if (actCont) actualContainersSet.add(actCont);
        if (line) carrierCounts[line] = (carrierCounts[line] || 0) + 1;
        if (whEnt) whEntriesSet.add(whEnt);
      }

      const markasList = Array.from(markaCountMap.keys()).sort((a, b) => a.localeCompare(b));
      const markaCounts: Record<string, number> = {};
      for (const k of markasList) markaCounts[k] = markaCountMap.get(k) || 0;

      const metaPayload = {
        success: true,
        watermark,
        total: allUnifiedRecords.length,
        markas: markasList,
        markaCounts,
        mainMarks: Object.keys(mainMarkCounts).sort(),
        mainMarkCounts,
        subMarks: Object.keys(subMarkCounts).sort(),
        subMarkCounts,
        receipts: Object.keys(receiptCounts).sort((a, b) => b.localeCompare(a, undefined, { numeric: true })),
        receiptCounts,
        containers: Array.from(containersSet).sort((a, b) => a.localeCompare(b, undefined, { numeric: true })),
        actualContainers: Array.from(actualContainersSet).sort(),
        carriers: Object.keys(carrierCounts).sort(),
        carrierCounts,
        warehouseEntries: Array.from(whEntriesSet).sort(),
        statuses: ['Received in Warehouse', 'Partially Loaded', 'Pending', 'In Transit', 'Arrived', 'Processing for Clearance', 'Delivered'],
      };

      cachedMeta = { data: metaPayload, watermark, expiresAt: now + META_CACHE_TTL_MS };
      return NextResponse.json(metaPayload);
    }

    if (fetchAll) {
      const parsedLimit = limitParam ? parseInt(limitParam, 10) : 25000;
      const limit = Math.max(1, Math.min(Number.isFinite(parsedLimit) ? parsedLimit : 25000, 100000));
      const parsedPage = pageParam ? parseInt(pageParam, 10) : null;
      const parsedSkip = skipParam ? parseInt(skipParam, 10) : null;

      const skip =
        parsedSkip !== null && Number.isFinite(parsedSkip) && parsedSkip >= 0
          ? parsedSkip
          : parsedPage && Number.isFinite(parsedPage) && parsedPage >= 1
          ? (parsedPage - 1) * limit
          : beforeIdParam
          ? Math.max(0, allUnifiedRecords.findIndex((r) => String(r._id) === beforeIdParam) + 1)
          : 0;
      const page = parsedPage && Number.isFinite(parsedPage) && parsedPage >= 1 ? parsedPage : Math.floor(skip / limit) + 1;

      const total = allUnifiedRecords.length;
      const rawSlice = allUnifiedRecords.slice(skip, skip + limit);
      const shipments = isCompact ? rawSlice.map(toCompactEmployeeRow) : rawSlice;
      const hasMore = skip + shipments.length < total;
      const nextBeforeId = hasMore && shipments.length > 0 ? String(shipments[shipments.length - 1]._id) : null;

      return NextResponse.json({
        shipments,
        count: shipments.length,
        total,
        watermark,
        page,
        skip,
        limit,
        nextBeforeId,
        totalPages: Math.max(1, Math.ceil(total / limit)),
        hasMore,
      });
    }

    // Default fast initial preview: return newest 250 unified records (<15ms) so Employee View opens instantly populated!
    if (!searchQuery && !hasStructuredFilters) {
      const rawPreview = allUnifiedRecords.slice(0, 250);
      const preview = isCompact ? rawPreview.map(toCompactEmployeeRow) : rawPreview;
      return NextResponse.json({
        shipments: preview,
        count: preview.length,
        total: allUnifiedRecords.length,
        watermark,
      });
    }

    const markasSet = new Set(markas.map((m) => m.toLowerCase()));
    const mainMarkasSet = new Set(mainMarkas.map((m) => m.toLowerCase()));
    const subMarkasSet = new Set(subMarkas.map((m) => m.toLowerCase()));
    const receiptsSet = new Set(receipts.map((r) => r.toLowerCase()));
    const containersSet = new Set(containersFilter.map((c) => c.toLowerCase()));
    const actualContSet = new Set(actualContainersFilter.map((c) => c.toLowerCase()));
    const carriersSet = new Set(carriersFilter.map((c) => c.toLowerCase()));
    const whEntSet = new Set(warehouseEntriesFilter.map((w) => w.toLowerCase()));
    const statusSet = new Set(statusesFilter.map((s) => s.toLowerCase()));
    const qLower = (searchQuery || '').toLowerCase();
    const searchLimit = limitParam ? Math.min(parseInt(limitParam, 10), 100000) : 5000;

    const matched: any[] = [];
    for (const rec of allUnifiedRecords) {
      const mm = String(rec.mainMarka || '').trim().toLowerCase();
      const sm = String(rec.subMarka || '').trim().toLowerCase();
      const pt = String(rec.party || '').trim().toLowerCase();
      const rNo = String(rec.receipt || '').trim().toLowerCase();
      const cont = String(rec.container || '').trim().toLowerCase();
      const actCont = String(rec.containerNumber || '').trim().toLowerCase();
      const line = String(rec.shippingLine || '').trim().toLowerCase();
      const whEnt = String(rec.warehouseEntry || rec.warehouse || '').trim().toLowerCase();
      const wh = String(rec.warehouse || '').trim().toLowerCase();
      const st = String(rec.status || '').trim().toLowerCase();

      if (markasSet.size > 0 && !markasSet.has(mm) && !markasSet.has(sm) && !markasSet.has(pt)) continue;
      if (mainMarkasSet.size > 0 && !mainMarkasSet.has(mm)) continue;
      if (subMarkasSet.size > 0 && !subMarkasSet.has(sm)) continue;
      if (receiptsSet.size > 0 && !receiptsSet.has(rNo)) continue;
      if (containersSet.size > 0 && !containersSet.has(cont) && !containersSet.has(actCont)) continue;
      if (actualContSet.size > 0 && !actualContSet.has(actCont)) continue;
      if (carriersSet.size > 0 && !carriersSet.has(line)) continue;
      if (whEntSet.size > 0 && !whEntSet.has(whEnt) && !whEntSet.has(wh)) continue;
      if (statusSet.size > 0 && !statusSet.has(st)) continue;

      if (qLower) {
        const hay = [
          rNo,
          cont,
          actCont,
          String(rec.blNumber || '').toLowerCase(),
          line,
          String(rec.commodity || '').toLowerCase(),
          String(rec.english || '').toLowerCase(),
          String(rec.chinese || '').toLowerCase(),
          st,
          whEnt,
          wh,
          String(rec.stockstatus || '').toLowerCase(),
          mm,
          sm,
          pt,
          String(rec.date || '').toLowerCase(),
        ];
        if (!hay.some((f) => f && f.includes(qLower))) continue;
      }

      matched.push(rec);
      if (matched.length >= searchLimit) break;
    }

    const finalMatched = isCompact ? matched.map(toCompactEmployeeRow) : matched;
    return NextResponse.json({ shipments: finalMatched, count: finalMatched.length, watermark });
  } catch (error: any) {
    return NextResponse.json({ error: error?.message || 'Failed to fetch shipments' }, { status: 500 });
  }
}

// Single-row edit (PUT) - SUPER ADMIN ONLY (Direct DB update, Zero API calls)
export async function PUT(req: NextRequest) {
  if (!isSuperAdminAuthenticated(req)) {
    return NextResponse.json({ error: 'Forbidden: Read-only employee accounts cannot modify data' }, { status: 403 });
  }

  try {
    const body = await req.json();
    const { id, ...updateFields } = body;

    if (!id) {
      return NextResponse.json({ error: 'Shipment ID is required for editing' }, { status: 400 });
    }

    await connectToDatabase();

    const existing = await Shipment.findById(id);
    if (!existing) {
      return NextResponse.json({ error: 'Shipment not found' }, { status: 404 });
    }

    const authUser = getAuthenticatedUser(req);
    const now = new Date();
    updateFields.lastModifiedBy = authUser.username;
    updateFields.lastModifiedByRole = authUser.role;

    const etaAuditRemark =
      updateFields.eta !== undefined && hasActualEtaChange(existing.eta, updateFields.eta)
        ? buildEtaAuditRemark({
            prevEta: existing.eta || 'Pending',
            newEta: updateFields.eta,
            changedBy: authUser.username,
            changedByRole: authUser.role,
            through: 'Shipment Edit Modal',
            at: now,
            extraNote: existing.receipt ? `Receipt #${existing.receipt}` : undefined,
          })
        : null;

    if (updateFields.eta !== undefined && hasActualEtaChange(existing.eta, updateFields.eta)) {
      updateFields.etaUpdatedAt = now;
      updateFields.previousEta = existing.eta || 'Pending';
      Object.assign(
        updateFields,
        buildHumanEtaLockFields({
          username: authUser.username,
          role: authUser.role,
          source: 'Shipment Edit Modal',
          now,
        })
      );
    }

    const rawCn = updateFields.chinese || (hasChineseCharacters(updateFields.commodity) ? updateFields.commodity : '');
    if (rawCn && hasChineseCharacters(rawCn)) {
      if (!updateFields.english || updateFields.english === 'General Merchandise' || hasChineseCharacters(updateFields.english)) {
        updateFields.english = translateToEnglish(rawCn);
      }
      if (!updateFields.chinese) {
        updateFields.chinese = rawCn;
      }
    }

    if (updateFields.rate !== undefined) {
      updateFields['Overall / Receipt Freight Rate'] = String(updateFields.rate).trim();
    }

    const prevShipmentStatus = existing.status || '';
    const nextShipmentStatus = updateFields.status !== undefined ? updateFields.status : prevShipmentStatus;
    const statusAuditRemark = buildStatusAuditRemark({
      prevStatus: prevShipmentStatus,
      newStatus: nextShipmentStatus,
      changedBy: authUser.username,
      changedByRole: authUser.role,
      through: 'Shipment Edit Modal',
      at: now,
      extraNote: existing.receipt ? `Receipt #${existing.receipt}` : undefined,
    });

    const shipmentRemarksToPush: any[] = [];
    if (etaAuditRemark) shipmentRemarksToPush.push(etaAuditRemark);
    if (statusAuditRemark) shipmentRemarksToPush.push(statusAuditRemark);

    const shipmentUpdateOp: Record<string, any> = { $set: updateFields };
    if (shipmentRemarksToPush.length > 0) {
      shipmentUpdateOp.$push = { containerRemarks: { $each: shipmentRemarksToPush } };
    }

    const updated = await Shipment.findByIdAndUpdate(id, shipmentUpdateOp, { new: true });

    if (shipmentRemarksToPush.length > 0 && (updated?.container || existing.container)) {
      await Container.updateOne(
        { container: updated?.container || existing.container },
        { $push: { remarks: { $each: shipmentRemarksToPush } } }
      ).catch(() => {});
    }

    if (updateFields.blNumber !== undefined && updated?.container) {
      await Container.findOneAndUpdate(
        { container: updated.container },
        { $set: { blNumber: updateFields.blNumber } }
      ).catch(() => {});
    }

    if (updateFields.rate !== undefined && updated?.receipt) {
      const cleanRate = String(updateFields.rate).trim();
      await WarehouseReceipt.updateMany(
        { $or: [{ receipt: String(updated.receipt).trim() }, { receiptNumber: String(updated.receipt).trim() }] },
        { $set: { rate: cleanRate, 'Overall / Receipt Freight Rate': cleanRate } }
      );
    }

    invalidateEmployeeCargoCache();

    await recordEditLog(req, {
      action: 'UPDATE',
      entityType: 'Shipment',
      entityId: String(id),
      description: `Updated cargo shipment ${updated?.receipt || id} (Container: ${updated?.container || 'N/A'})`,
      details: { id, receipt: updated?.receipt, container: updated?.container, updatedFields: Object.keys(updateFields) },
    });

    return NextResponse.json({ success: true, shipment: updated });
  } catch (error: any) {
    return NextResponse.json({ error: error?.message || 'Failed to update shipment' }, { status: 500 });
  }
}

// Single-row or batch delete (DELETE) - SUPER ADMIN ONLY
export async function DELETE(req: NextRequest) {
  if (!isSuperAdminAuthenticated(req)) {
    return NextResponse.json({ error: 'Forbidden: Read-only employee accounts cannot modify data' }, { status: 403 });
  }

  try {
    const { searchParams } = new URL(req.url);
    const idFromQuery = searchParams.get('id');

    let idToDelete = idFromQuery;

    if (!idToDelete) {
      try {
        const body = await req.json();
        idToDelete = body.id;
      } catch {
        // Body reading optional
      }
    }

    if (!idToDelete) {
      return NextResponse.json({ error: 'Shipment ID is required' }, { status: 400 });
    }

    await connectToDatabase();

    const existingShipment = await Shipment.findById(idToDelete);
    if (!existingShipment) {
      return NextResponse.json({ error: 'Shipment record not found' }, { status: 404 });
    }

    const qtyToRestore = parseInt(String(existingShipment.quantity || 0), 10) || 0;
    if (existingShipment.receipt) {
      let whReceipt: any = null;
      if (existingShipment.receiptId) {
        whReceipt = await WarehouseReceipt.findById(existingShipment.receiptId);
      }
      if (!whReceipt) {
        const whFilter: any = {
          receipt: new RegExp(`^${existingShipment.receipt.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i'),
        };
        if (existingShipment.warehouse) {
          whFilter.warehouse = new RegExp(`^${existingShipment.warehouse.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i');
        }
        whReceipt = await WarehouseReceipt.findOne(whFilter);
      }
      if (!whReceipt) {
        whReceipt = await WarehouseReceipt.findOne({
          receipt: new RegExp(`^${existingShipment.receipt.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i'),
        });
      }
      if (whReceipt) {
        whReceipt.loadedQuantity = Math.max(0, (whReceipt.loadedQuantity || 0) - qtyToRestore);
        whReceipt.remainingQuantity = Math.max(0, whReceipt.quantity - whReceipt.loadedQuantity);
        if (whReceipt.loadedQuantity <= 0) {
          whReceipt.status = 'Received in Warehouse';
          whReceipt.stockstatus = 'In Stock';
        } else {
          whReceipt.status = 'Partially Loaded';
          whReceipt.stockstatus = 'Partially Dispatched';
        }
        await whReceipt.save();
      }
    }

    if (existingShipment.container) {
      await Container.findOneAndUpdate(
        { container: existingShipment.container },
        {
          $inc: {
            shipmentCount: -1,
            totalQuantity: -qtyToRestore,
          },
        }
      );
    }

    await Shipment.findByIdAndDelete(idToDelete);
    invalidateEmployeeCargoCache();

    await recordEditLog(req, {
      action: 'DELETE',
      entityType: 'Shipment',
      entityId: String(idToDelete),
      description: `Deleted cargo shipment ${existingShipment.receipt} from container ${existingShipment.container || 'N/A'} (Restored ${qtyToRestore} ctns to warehouse)`,
      details: { id: idToDelete, receipt: existingShipment.receipt, container: existingShipment.container, quantity: qtyToRestore },
    });

    return NextResponse.json({ success: true, message: 'Shipment deleted successfully and warehouse stock restored.' });
  } catch (error: any) {
    return NextResponse.json({ error: error?.message || 'Failed to delete shipment' }, { status: 500 });
  }
}

// Bulk Actions (POST) - SUPER ADMIN ONLY
export async function POST(req: NextRequest) {
  if (!isSuperAdminAuthenticated(req)) {
    return NextResponse.json({ error: 'Forbidden: Read-only employee accounts cannot modify data' }, { status: 403 });
  }

  try {
    const body = await req.json();
    const { action, ids, updateData } = body;

    if (action === 'create') {
      const createData = body.shipment || body.data;
      if (!createData || !createData.container || !createData.receipt) {
        return NextResponse.json({ error: 'Receipt and Container are required for creating a shipment' }, { status: 400 });
      }

      const authUser = getAuthenticatedUser(req);
      const hasValidEta = createData.eta && createData.eta !== 'N/A' && createData.eta !== 'Pending';
      const created = await Shipment.create({
        ...createData,
        uploadedAt: new Date(),
        lastModifiedBy: authUser.username,
        lastModifiedByRole: authUser.role,
        eta: createData.eta || 'N/A',
        ...(hasValidEta ? { etaUpdatedAt: new Date() } : {}),
        status: createData.status || 'Pending',
      });

      if (createData.rate && created.receipt) {
        const cleanRate = String(createData.rate).trim();
        await WarehouseReceipt.updateMany(
          { $or: [{ receipt: String(created.receipt).trim() }, { receiptNumber: String(created.receipt).trim() }] },
          { $set: { rate: cleanRate, 'Overall / Receipt Freight Rate': cleanRate } }
        );
        await Shipment.findByIdAndUpdate(created._id, {
          $set: { 'Overall / Receipt Freight Rate': cleanRate },
        });
      }

      if (createData.blNumber && created.container) {
        await Container.findOneAndUpdate(
          { container: String(created.container).trim() },
          { $set: { blNumber: String(createData.blNumber).trim() } }
        ).catch(() => {});
      }

      invalidateEmployeeCargoCache();

      await recordEditLog(req, {
        action: 'CREATE',
        entityType: 'Shipment',
        entityId: String(created._id),
        description: `Created shipment for receipt ${created.receipt} in container ${created.container}`,
        details: { receipt: created.receipt, container: created.container, quantity: created.quantity },
      });

      return NextResponse.json({
        success: true,
        message: 'Shipment created successfully',
        shipment: created,
      });
    }

    if (!Array.isArray(ids) || ids.length === 0) {
      return NextResponse.json({ error: 'No item IDs provided for bulk action' }, { status: 400 });
    }

    await connectToDatabase();

    if (action === 'bulk-delete') {
      const matchingShipments = await Shipment.find({ _id: { $in: ids } });

      for (const s of matchingShipments) {
        const qtyToRestore = parseInt(String(s.quantity || 0), 10) || 0;
        if (s.receipt) {
          let whReceipt: any = null;
          if (s.receiptId) {
            whReceipt = await WarehouseReceipt.findById(s.receiptId);
          }
          if (!whReceipt) {
            const whFilter: any = {
              receipt: new RegExp(`^${s.receipt.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i'),
            };
            if (s.warehouse) {
              whFilter.warehouse = new RegExp(`^${s.warehouse.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i');
            }
            whReceipt = await WarehouseReceipt.findOne(whFilter);
          }
          if (!whReceipt) {
            whReceipt = await WarehouseReceipt.findOne({
              receipt: new RegExp(`^${s.receipt.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i'),
            });
          }
          if (whReceipt) {
            whReceipt.loadedQuantity = Math.max(0, (whReceipt.loadedQuantity || 0) - qtyToRestore);
            whReceipt.remainingQuantity = Math.max(0, whReceipt.quantity - whReceipt.loadedQuantity);
            if (whReceipt.loadedQuantity <= 0) {
              whReceipt.status = 'Received in Warehouse';
              whReceipt.stockstatus = 'In Stock';
            } else {
              whReceipt.status = 'Partially Loaded';
              whReceipt.stockstatus = 'Partially Dispatched';
            }
            await whReceipt.save();
          }
        }

        if (s.container) {
          await Container.findOneAndUpdate(
            { container: s.container },
            {
              $inc: {
                shipmentCount: -1,
                totalQuantity: -qtyToRestore,
              },
            }
          );
        }
      }

      const result = await Shipment.deleteMany({ _id: { $in: ids } });
      invalidateEmployeeCargoCache();

      await recordEditLog(req, {
        action: 'DELETE',
        entityType: 'Shipment',
        entityId: ids.slice(0, 10).join(', '),
        description: `Bulk deleted ${result.deletedCount} cargo shipment records and restored warehouse inventory`,
        details: { count: result.deletedCount, ids: ids.slice(0, 50) },
      });

      return NextResponse.json({
        success: true,
        message: `Successfully deleted ${result.deletedCount} record(s) and restored warehouse inventory stock`,
        count: result.deletedCount,
      });
    } else if (action === 'bulk-edit') {
      if (!updateData || typeof updateData !== 'object') {
        return NextResponse.json({ error: 'Missing updateData object for bulk edit' }, { status: 400 });
      }

      const cleanedUpdateData: Record<string, any> = {};
      Object.keys(updateData).forEach((key) => {
        if (updateData[key] !== undefined && updateData[key] !== null && updateData[key] !== '') {
          cleanedUpdateData[key] = updateData[key];
        }
      });

      if (cleanedUpdateData.eta !== undefined) {
        cleanedUpdateData.etaUpdatedAt = new Date();
      }

      const authUser = getAuthenticatedUser(req);
      cleanedUpdateData.lastModifiedBy = authUser.username;
      cleanedUpdateData.lastModifiedByRole = authUser.role;

      const result = await Shipment.updateMany(
        { _id: { $in: ids } },
        { $set: cleanedUpdateData }
      );

      if (cleanedUpdateData.blNumber) {
        const matchingForContainers = await Shipment.find({ _id: { $in: ids } }).select({ container: 1 }).lean();
        const containersToUpdate = Array.from(new Set(matchingForContainers.map((s: any) => s.container).filter(Boolean)));
        if (containersToUpdate.length > 0) {
          await Container.updateMany(
            { container: { $in: containersToUpdate } },
            { $set: { blNumber: cleanedUpdateData.blNumber } }
          ).catch(() => {});
        }
      }

      invalidateEmployeeCargoCache();

      await recordEditLog(req, {
        action: 'UPDATE',
        entityType: 'Shipment',
        entityId: ids.slice(0, 10).join(', '),
        description: `Bulk updated ${result.modifiedCount} cargo shipments (${Object.keys(cleanedUpdateData).filter(k => !k.startsWith('lastModified')).join(', ')})`,
        details: { count: result.modifiedCount, updatedFields: Object.keys(cleanedUpdateData) },
      });

      return NextResponse.json({
        success: true,
        message: `Successfully updated ${result.modifiedCount} record(s)`,
        count: result.modifiedCount,
      });
    } else {
      return NextResponse.json({ error: "Invalid action. Expected 'create', 'bulk-delete', or 'bulk-edit'" }, { status: 400 });
    }
  } catch (error: any) {
    return NextResponse.json({ error: error?.message || 'Bulk operation failed' }, { status: 500 });
  }
}
