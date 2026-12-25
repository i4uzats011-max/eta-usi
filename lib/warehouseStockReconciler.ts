import WarehouseReceipt from '@/models/WarehouseReceipt';
import Shipment from '@/models/Shipment';
import { calculateReceiptBalance, parseMetricNumber } from '@/lib/metricUtils';
import { isKs29Warehouse } from '@/lib/ks29AirWorkflow';

/**
 * Canonical warehouse group normalization so RS-21 / GZ / Guangzhou and AS-14 / YW / Yiwu
 * match identically when computing Loaded in Container and Available to Load.
 */
export function canonicalWarehouseGroup(raw?: string | null): string {
  const clean = String(raw || '').toUpperCase().trim();
  const compact = clean.replace(/[^A-Z0-9]/g, '');
  if (!clean) return '';
  if (compact === 'KS29' || compact === 'GZSEA' || clean.includes('KS-29')) return 'KS-29';
  if (compact === 'YW55' || clean.includes('YW-55')) return 'YW-55';
  if (
    compact === 'RS21' ||
    clean === 'GZ' ||
    clean.includes('GUANGZHOU') ||
    clean.includes('NANSHA')
  ) {
    return 'RS-21';
  }
  if (compact === 'AS14' || clean === 'YW' || clean.includes('YIWU')) return 'AS-14';
  return clean;
}

export function getWarehouseGroupRegexes(raw?: string | null): RegExp[] {
  const grp = canonicalWarehouseGroup(raw);
  if (grp === 'RS-21') {
    return [/^RS-?21$/i, /^GZ$/i, /GUANGZHOU/i, /NANSHA/i];
  }
  if (grp === 'AS-14') {
    return [/^AS-?14$/i, /^YW$/i, /YIWU/i];
  }
  if (grp === 'YW-55') {
    return [/^YW-?55$/i, /^YIWU[-\s]?55$/i];
  }
  if (grp === 'KS-29') {
    return [/^KS-?29$/i, /^GZ-?SEA$/i];
  }
  const clean = String(raw || '').trim();
  return clean ? [new RegExp(`^${clean.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i')] : [];
}

export interface RecomputedReceiptStock {
  quantity: number;
  loadedQuantity: number;
  remainingQuantity: number;
  deliveredQuantity: number;
  loadedVolume: number;
  remainingVolume: number;
  loadedWeight: number;
  remainingWeight: number;
  balanceItem: {
    name: string;
    ctn: number;
    cbm: number;
    weight: number;
  };
  loadedItems: any[];
  status: string;
  stockstatus: string;
  isDelivered: boolean;
}

/**
 * Pure computation enforcing the single source of truth:
 *   Available to Load = max(0, Received in Warehouse - Loaded in Container)
 */
export function computeCanonicalReceiptInventory(
  whDoc: any,
  matchingShipments: any[]
): RecomputedReceiptStock {
  const bal = calculateReceiptBalance(whDoc, matchingShipments || []);
  const totalQty = Math.max(0, Math.round(Number(whDoc?.quantity || 0)));
  const loadedQty = Math.max(0, bal.loadedQty);
  const remainingQty = Math.max(0, totalQty - loadedQty);

  const origCbm = Math.max(0, parseMetricNumber(whDoc?.volume));
  const origWeight = Math.max(0, parseMetricNumber(whDoc?.weight));
  const loadedCbm = Math.max(0, Number(bal.loadedCbm.toFixed(3)));
  const loadedWeight = Math.max(0, Number(bal.loadedWeight.toFixed(3)));
  const remainingCbm = Math.max(0, Number((origCbm - loadedCbm).toFixed(3)));
  const remainingWeight = Math.max(0, Number((origWeight - loadedWeight).toFixed(3)));

  let deliveredQty = 0;
  for (const s of matchingShipments || []) {
    const isShipDeliv = Boolean(
      s?.isDelivered ||
        (s?.deliveryDate && String(s.deliveryDate).trim() !== '' && !/^(—|-|n\/a|pending)$/i.test(String(s.deliveryDate).trim())) ||
        (s?.status && String(s.status).toLowerCase().includes('deliver'))
    );
    if (isShipDeliv) {
      deliveredQty += Math.max(0, parseInt(String(s.quantity || 0), 10) || 0);
    }
  }

  const isKs29 = isKs29Warehouse(whDoc?.warehouse);
  let status = 'Received in Warehouse';
  let stockstatus = 'In Stock';
  let isDelivered = false;

  if (deliveredQty > 0) {
    if (deliveredQty >= totalQty && totalQty > 0 && remainingQty === 0) {
      status = 'Delivered';
      stockstatus = 'Delivered';
      isDelivered = true;
    } else {
      status = 'Partially Delivered';
      stockstatus = 'Partially Delivered';
      isDelivered = false;
    }
  } else if (loadedQty > 0) {
    if (remainingQty === 0 && totalQty > 0) {
      status = isKs29 ? 'Loaded in Container' : 'Fully Loaded';
      stockstatus = 'Dispatched';
    } else {
      status = 'Partially Loaded';
      stockstatus = 'Partially Dispatched';
    }
  }

  return {
    quantity: totalQty,
    loadedQuantity: loadedQty,
    remainingQuantity: remainingQty,
    deliveredQuantity: deliveredQty,
    loadedVolume: loadedCbm,
    remainingVolume: remainingCbm,
    loadedWeight: loadedWeight,
    remainingWeight: remainingWeight,
    balanceItem: {
      name: bal.balanceName,
      ctn: remainingQty,
      cbm: remainingCbm,
      weight: remainingWeight,
    },
    loadedItems: bal.loadedItems,
    status,
    stockstatus,
    isDelivered,
  };
}

/**
 * Recomputes stored WarehouseReceipt balances strictly from actual Shipment documents in DB
 * so Excel re-uploads, China sync, split loads, and deallocations never double-count or drift.
 */
export async function recomputeWarehouseReceiptsFromShipments(options: {
  receiptIds?: any[];
  receipts?: string[];
  includeAllNonKs29?: boolean;
} = {}): Promise<{ scanned: number; updated: number }> {
  let whQuery: Record<string, any> = {};
  if (options.receiptIds && options.receiptIds.length > 0 && options.receipts && options.receipts.length > 0) {
    const recVariants = Array.from(
      new Set(
        options.receipts.flatMap((r) => {
          const clean = String(r || '').trim();
          return clean ? [clean, clean.toUpperCase(), clean.toLowerCase()] : [];
        })
      )
    );
    whQuery = {
      $or: [{ _id: { $in: options.receiptIds } }, ...(recVariants.length > 0 ? [{ receipt: { $in: recVariants } }] : [])],
    };
  } else if (options.receiptIds && options.receiptIds.length > 0) {
    whQuery = { _id: { $in: options.receiptIds } };
  } else if (options.receipts && options.receipts.length > 0) {
    const recVariants = Array.from(
      new Set(
        options.receipts.flatMap((r) => {
          const clean = String(r || '').trim();
          return clean ? [clean, clean.toUpperCase(), clean.toLowerCase()] : [];
        })
      )
    );
    whQuery = { receipt: { $in: recVariants } };
  }

  const targetReceipts: any[] = await WarehouseReceipt.find(whQuery).lean();
  if (targetReceipts.length === 0) return { scanned: 0, updated: 0 };

  const targetIds = targetReceipts.map((r) => r._id).filter(Boolean);
  const recVariantSet = new Set<string>();
  for (const r of targetReceipts) {
    const clean = String(r.receipt || '').trim();
    if (!clean) continue;
    recVariantSet.add(clean);
    recVariantSet.add(clean.toUpperCase());
    recVariantSet.add(clean.toLowerCase());
  }
  const recVariants = Array.from(recVariantSet);

  const shipments: any[] =
    targetIds.length === 0 && recVariants.length === 0
      ? []
      : await Shipment.find({
          $or: [
            ...(targetIds.length > 0 ? [{ receiptId: { $in: targetIds } }] : []),
            ...(recVariants.length > 0 ? [{ receipt: { $in: recVariants } }] : []),
          ],
        })
          .select('receipt receiptId warehouse container quantity weight volume commodity english goodsItems isDelivered deliveryDate status')
          .lean();

  const shipsById = new Map<string, any[]>();
  const shipsByWhGroupRec = new Map<string, any[]>();
  for (const s of shipments) {
    if (s.receiptId) {
      const idStr = String(s.receiptId);
      if (!shipsById.has(idStr)) shipsById.set(idStr, []);
      shipsById.get(idStr)!.push(s);
    }
    const rUpper = String(s.receipt || '').trim().toUpperCase();
    const whGrp = canonicalWarehouseGroup(s.warehouse);
    if (rUpper && whGrp) {
      const key = `${whGrp}___${rUpper}`;
      if (!shipsByWhGroupRec.has(key)) shipsByWhGroupRec.set(key, []);
      shipsByWhGroupRec.get(key)!.push(s);
    }
  }

  const bulkOps: any[] = [];
  for (const r of targetReceipts) {
    const rId = String(r._id || '');
    const rUpper = String(r.receipt || '').trim().toUpperCase();
    const whGrp = canonicalWarehouseGroup(r.warehouse);

    const seenShipIds = new Set<string>();
    const matchedShips: any[] = [];
    const addShipIfValid = (s: any) => {
      const sid = String(s?._id || `${s?.container || ''}_${s?.quantity || ''}_${s?.warehouse || ''}`);
      if (seenShipIds.has(sid)) return;
      const sGrp = canonicalWarehouseGroup(s?.warehouse);
      if (whGrp && sGrp && sGrp !== whGrp) return;
      if (s?.receiptId && String(s.receiptId) !== rId) return;
      seenShipIds.add(sid);
      matchedShips.push(s);
    };

    for (const s of shipsById.get(rId) || []) addShipIfValid(s);
    if (whGrp && rUpper) {
      for (const s of shipsByWhGroupRec.get(`${whGrp}___${rUpper}`) || []) addShipIfValid(s);
    }

    // Preserve pre-backfill KS-29 China-dispatched/delivered items until KS-29 shipment rows exist
    if (isKs29Warehouse(r.warehouse) && matchedShips.length === 0 && (r.isDelivered || Number(r.chinaStockState) === 1)) {
      continue;
    }

    const computed = computeCanonicalReceiptInventory(r, matchedShips);
    const curLoaded = Number(r.loadedQuantity || 0);
    const curRem = r.remainingQuantity === undefined ? -1 : Number(r.remainingQuantity);
    const needsUpdate =
      curLoaded !== computed.loadedQuantity ||
      curRem !== computed.remainingQuantity ||
      Math.abs(parseMetricNumber(r.loadedVolume) - computed.loadedVolume) > 0.01 ||
      Math.abs(parseMetricNumber(r.remainingVolume) - computed.remainingVolume) > 0.01 ||
      Math.abs(parseMetricNumber(r.loadedWeight) - computed.loadedWeight) > 0.05 ||
      Math.abs(parseMetricNumber(r.remainingWeight) - computed.remainingWeight) > 0.05 ||
      r.status !== computed.status ||
      r.stockstatus !== computed.stockstatus ||
      Boolean(r.isDelivered) !== computed.isDelivered;

    if (needsUpdate) {
      bulkOps.push({
        updateOne: {
          filter: { _id: r._id },
          update: {
            $set: {
              loadedQuantity: computed.loadedQuantity,
              remainingQuantity: computed.remainingQuantity,
              loadedVolume: computed.loadedVolume,
              remainingVolume: computed.remainingVolume,
              loadedWeight: computed.loadedWeight,
              remainingWeight: computed.remainingWeight,
              balanceItem: computed.balanceItem,
              ...(computed.loadedItems.length > 0 ? { loadedItems: computed.loadedItems } : { loadedItems: [] }),
              status: computed.status,
              stockstatus: computed.stockstatus,
              isDelivered: computed.isDelivered,
            },
          },
        },
      });
    }
  }

  if (bulkOps.length > 0) {
    await WarehouseReceipt.bulkWrite(bulkOps, { ordered: false });
  }

  return { scanned: targetReceipts.length, updated: bulkOps.length };
}
