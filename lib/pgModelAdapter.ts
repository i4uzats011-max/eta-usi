import { Model } from 'mongoose';
import crypto from 'crypto';
import { isPostgresEnabled, pgQuery, ensurePgSchema } from '@/lib/postgres';

type CoreTableName =
  | 'users'
  | 'warehouses'
  | 'containers'
  | 'warehouse_receipts'
  | 'shipments'
  | 'receipt_trackings'
  | 'accounting_ledgers'
  | 'accounting_receipt_mappings'
  | 'accounting_vouchers'
  | 'bills';

const COLLECTION_TO_CORE_TABLE: Record<string, CoreTableName> = {
  users: 'users',
  warehouses: 'warehouses',
  containers: 'containers',
  warehousereceipts: 'warehouse_receipts',
  shipments: 'shipments',
  receipttrackings: 'receipt_trackings',
  accountingledgers: 'accounting_ledgers',
  accountingreceiptmappings: 'accounting_receipt_mappings',
  accountingvouchers: 'accounting_vouchers',
  bills: 'bills',
};

function genId(): string {
  return crypto.randomBytes(12).toString('hex');
}

function toStr(v: any, fallback = ''): string {
  if (v === null || v === undefined) return fallback;
  return String(v);
}

function toNum(v: any, fallback = 0): number {
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  const n = parseFloat(String(v ?? ''));
  return Number.isFinite(n) ? n : fallback;
}

function toDateOrNull(v: any): Date | null {
  if (!v) return null;
  const d = new Date(v);
  return isNaN(d.getTime()) ? null : d;
}

function getByPath(obj: any, path: string): any {
  if (!obj || !path) return undefined;
  if (Object.prototype.hasOwnProperty.call(obj, path)) return obj[path];
  const parts = path.split('.');
  let cur = obj;
  for (const p of parts) {
    if (cur === null || cur === undefined) return undefined;
    if (Array.isArray(cur) && !/^\d+$/.test(p)) {
      return cur.map((item) => getByPath(item, p));
    }
    cur = cur[p];
  }
  return cur;
}

function setByPath(obj: any, path: string, val: any) {
  const parts = path.split('.');
  let cur = obj;
  for (let i = 0; i < parts.length - 1; i++) {
    const p = parts[i];
    if (!cur[p] || typeof cur[p] !== 'object') cur[p] = {};
    cur = cur[p];
  }
  cur[parts[parts.length - 1]] = val;
}

function deleteByPath(obj: any, path: string) {
  const parts = path.split('.');
  let cur = obj;
  for (let i = 0; i < parts.length - 1; i++) {
    if (!cur || typeof cur !== 'object') return;
    cur = cur[parts[i]];
  }
  if (cur && typeof cur === 'object') {
    delete cur[parts[parts.length - 1]];
  }
}

function normVal(v: any): any {
  if (v && typeof v === 'object' && typeof v.toHexString === 'function') return v.toHexString();
  if (v instanceof Date) return v.getTime();
  return v;
}

function eqVal(a: any, b: any): boolean {
  const na = normVal(a);
  const nb = normVal(b);
  if (na === nb) return true;
  if (na !== null && na !== undefined && nb !== null && nb !== undefined) {
    return String(na) === String(nb);
  }
  return false;
}

function matchCondition(val: any, cond: any): boolean {
  if (cond instanceof RegExp) {
    if (Array.isArray(val)) return val.some((x) => cond.test(String(x ?? '')));
    return cond.test(String(val ?? ''));
  }
  if (cond && typeof cond === 'object' && !Array.isArray(cond) && !(cond instanceof Date) && typeof cond.toHexString !== 'function') {
    const keys = Object.keys(cond);
    const hasOp = keys.some((k) => k.startsWith('$'));
    if (hasOp) {
      for (const op of keys) {
        const arg = cond[op];
        switch (op) {
          case '$eq':
            if (!eqVal(val, arg)) return false;
            break;
          case '$ne':
            if (eqVal(val, arg)) return false;
            break;
          case '$in': {
            const arr = Array.isArray(arg) ? arg : [];
            if (Array.isArray(val)) {
              if (!val.some((v) => arr.some((a) => (a instanceof RegExp ? a.test(String(v ?? '')) : eqVal(v, a))))) return false;
            } else {
              if (!arr.some((a) => (a instanceof RegExp ? a.test(String(val ?? '')) : eqVal(val, a)))) return false;
            }
            break;
          }
          case '$nin': {
            const arr = Array.isArray(arg) ? arg : [];
            if (Array.isArray(val)) {
              if (val.some((v) => arr.some((a) => eqVal(v, a)))) return false;
            } else {
              if (arr.some((a) => eqVal(val, a))) return false;
            }
            break;
          }
          case '$gt':
            if (!(normVal(val) > normVal(arg))) return false;
            break;
          case '$gte':
            if (!(normVal(val) >= normVal(arg))) return false;
            break;
          case '$lt':
            if (!(normVal(val) < normVal(arg))) return false;
            break;
          case '$lte':
            if (!(normVal(val) <= normVal(arg))) return false;
            break;
          case '$exists':
            if (Boolean(arg) !== (val !== undefined)) return false;
            break;
          case '$regex': {
            const rx = arg instanceof RegExp ? arg : new RegExp(String(arg), cond.$options || '');
            if (Array.isArray(val)) {
              if (!val.some((x) => rx.test(String(x ?? '')))) return false;
            } else if (!rx.test(String(val ?? ''))) {
              return false;
            }
            break;
          }
          case '$options':
            break;
          case '$elemMatch':
            if (!Array.isArray(val) || !val.some((item) => matchesFilter(item, arg))) return false;
            break;
          case '$not':
            if (matchCondition(val, arg)) return false;
            break;
          default:
            break;
        }
      }
      return true;
    }
  }
  if (Array.isArray(val) && !Array.isArray(cond)) {
    return val.some((x) => eqVal(x, cond));
  }
  return eqVal(val, cond);
}

export function matchesFilter(doc: any, filter: any): boolean {
  if (!filter || Object.keys(filter).length === 0) return true;
  if (!doc) return false;
  for (const [key, val] of Object.entries(filter)) {
    if (key === '$and') {
      if (!Array.isArray(val) || !val.every((sub) => matchesFilter(doc, sub))) return false;
    } else if (key === '$or') {
      if (!Array.isArray(val) || !val.some((sub) => matchesFilter(doc, sub))) return false;
    } else if (key === '$nor') {
      if (Array.isArray(val) && val.some((sub) => matchesFilter(doc, sub))) return false;
    } else {
      const docVal = getByPath(doc, key);
      if (!matchCondition(docVal, val)) return false;
    }
  }
  return true;
}

function applySelect(doc: any, selectSpec?: any): any {
  if (!doc || !selectSpec) return doc;
  let fields: Record<string, number> = {};
  if (typeof selectSpec === 'string') {
    for (const part of selectSpec.trim().split(/\s+/)) {
      if (!part) continue;
      if (part.startsWith('-')) fields[part.slice(1)] = 0;
      else fields[part.replace(/^\+/, '')] = 1;
    }
  } else if (typeof selectSpec === 'object') {
    fields = selectSpec;
  }
  const keys = Object.keys(fields);
  if (keys.length === 0) return doc;
  const isInclude = keys.some((k) => fields[k] === 1 && k !== '_id');
  if (isInclude) {
    const out: any = {};
    if (fields._id !== 0 && doc._id !== undefined) out._id = doc._id;
    for (const k of keys) {
      if (fields[k]) {
        const v = getByPath(doc, k);
        if (v !== undefined) setByPath(out, k, v);
      }
    }
    return out;
  }
  const out = { ...doc };
  for (const k of keys) {
    if (fields[k] === 0) deleteByPath(out, k);
  }
  return out;
}

function applySort(docs: any[], sortSpec?: any): any[] {
  if (!sortSpec || docs.length <= 1) return docs;
  const entries: Array<[string, number]> = [];
  if (typeof sortSpec === 'string') {
    for (const part of sortSpec.trim().split(/\s+/)) {
      if (!part) continue;
      if (part.startsWith('-')) entries.push([part.slice(1), -1]);
      else entries.push([part, 1]);
    }
  } else if (typeof sortSpec === 'object') {
    for (const [k, v] of Object.entries(sortSpec)) {
      entries.push([k, v === -1 || v === 'desc' || v === 'descending' ? -1 : 1]);
    }
  }
  if (entries.length === 0) return docs;
  return [...docs].sort((a, b) => {
    for (const [field, dir] of entries) {
      const va = normVal(getByPath(a, field));
      const vb = normVal(getByPath(b, field));
      if (va === vb) continue;
      if (va === undefined || va === null) return 1;
      if (vb === undefined || vb === null) return -1;
      if (va < vb) return -1 * dir;
      if (va > vb) return 1 * dir;
    }
    return 0;
  });
}

function applyUpdate(doc: any, update: any, isInsert = false): any {
  const next = { ...doc };
  if (!update || typeof update !== 'object') return next;
  const keys = Object.keys(update);
  const hasOps = keys.some((k) => k.startsWith('$'));
  if (!hasOps) {
    Object.assign(next, update);
  } else {
    if (update.$set) {
      for (const [k, v] of Object.entries(update.$set)) setByPath(next, k, v);
    }
    if (isInsert && update.$setOnInsert) {
      for (const [k, v] of Object.entries(update.$setOnInsert)) setByPath(next, k, v);
    }
    if (update.$unset) {
      for (const k of Object.keys(update.$unset)) deleteByPath(next, k);
    }
    if (update.$inc) {
      for (const [k, v] of Object.entries(update.$inc)) {
        const cur = Number(getByPath(next, k) || 0);
        setByPath(next, k, cur + Number(v || 0));
      }
    }
    if (update.$push) {
      for (const [k, v] of Object.entries(update.$push)) {
        const arr = Array.isArray(getByPath(next, k)) ? [...getByPath(next, k)] : [];
        if (v && typeof v === 'object' && Array.isArray((v as any).$each)) arr.push(...(v as any).$each);
        else arr.push(v);
        setByPath(next, k, arr);
      }
    }
    if (update.$addToSet) {
      for (const [k, v] of Object.entries(update.$addToSet)) {
        const arr = Array.isArray(getByPath(next, k)) ? [...getByPath(next, k)] : [];
        const items = v && typeof v === 'object' && Array.isArray((v as any).$each) ? (v as any).$each : [v];
        for (const item of items) {
          if (!arr.some((x) => eqVal(x, item))) arr.push(item);
        }
        setByPath(next, k, arr);
      }
    }
    if (update.$pull) {
      for (const [k, v] of Object.entries(update.$pull)) {
        const arr = Array.isArray(getByPath(next, k)) ? getByPath(next, k) : [];
        setByPath(
          next,
          k,
          arr.filter((item: any) => (v && typeof v === 'object' ? !matchesFilter(item, v) : !eqVal(item, v)))
        );
      }
    }
  }
  next.updatedAt = new Date().toISOString();
  if (!next.createdAt) next.createdAt = next.updatedAt;
  if (!next._id) next._id = genId();
  return next;
}

async function upsertDocToPg(collectionName: string, doc: any): Promise<any> {
  await ensurePgSchema();
  const normalized = { ...doc };
  if (!normalized._id) normalized._id = genId();
  normalized._id = String(normalized._id);
  const now = new Date();
  if (!normalized.createdAt) normalized.createdAt = now.toISOString();
  normalized.updatedAt = now.toISOString();
  const rawJson = JSON.stringify(normalized);
  const createdAt = toDateOrNull(normalized.createdAt) || now;
  const updatedAt = toDateOrNull(normalized.updatedAt) || now;

  const coreTable = COLLECTION_TO_CORE_TABLE[collectionName];
  if (!coreTable) {
    await pgQuery(
      `INSERT INTO mongo_aux_docs (collection_name, doc_id, raw_doc, created_at, updated_at)
       VALUES ($1,$2,$3,$4,$5)
       ON CONFLICT (collection_name, doc_id) DO UPDATE SET raw_doc=EXCLUDED.raw_doc, updated_at=EXCLUDED.updated_at`,
      [collectionName, normalized._id, rawJson, createdAt, updatedAt]
    );
    return normalized;
  }

  switch (coreTable) {
    case 'users':
      await pgQuery(
        `INSERT INTO users (id, username, name, role, password_hash, is_active, admin_access_granted, assigned_warehouses, last_login_at, raw_doc, created_at, updated_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)
         ON CONFLICT (id) DO UPDATE SET username=EXCLUDED.username, name=EXCLUDED.name, role=EXCLUDED.role, password_hash=EXCLUDED.password_hash, is_active=EXCLUDED.is_active, admin_access_granted=EXCLUDED.admin_access_granted, assigned_warehouses=EXCLUDED.assigned_warehouses, last_login_at=EXCLUDED.last_login_at, raw_doc=EXCLUDED.raw_doc, updated_at=EXCLUDED.updated_at`,
        [
          normalized._id,
          toStr(normalized.username || normalized._id),
          toStr(normalized.name),
          toStr(normalized.role, 'staff'),
          toStr(normalized.passwordHash),
          normalized.isActive !== false,
          Boolean(normalized.adminAccessGranted),
          JSON.stringify(Array.isArray(normalized.assignedWarehouses) ? normalized.assignedWarehouses : []),
          toDateOrNull(normalized.lastLoginAt),
          rawJson,
          createdAt,
          updatedAt,
        ]
      );
      break;
    case 'warehouses':
      await pgQuery(
        `INSERT INTO warehouses (id, code, name, country, is_active, raw_doc, created_at, updated_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
         ON CONFLICT (id) DO UPDATE SET code=EXCLUDED.code, name=EXCLUDED.name, country=EXCLUDED.country, is_active=EXCLUDED.is_active, raw_doc=EXCLUDED.raw_doc, updated_at=EXCLUDED.updated_at`,
        [
          normalized._id,
          toStr(normalized.code || normalized.name || normalized._id),
          toStr(normalized.name || normalized.code),
          toStr(normalized.country, 'China'),
          normalized.isActive !== false,
          rawJson,
          createdAt,
          updatedAt,
        ]
      );
      break;
    case 'containers':
      await pgQuery(
        `INSERT INTO containers (id, container, container_number, shipping_line, status, eta, raw_eta, port_date, rail_out_date, loading_date, destination_date, delivery_date, is_delivered, shipped_from, shipped_to, current_location, remarks, raw_doc, created_at, updated_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20)
         ON CONFLICT (id) DO UPDATE SET container=EXCLUDED.container, container_number=EXCLUDED.container_number, shipping_line=EXCLUDED.shipping_line, status=EXCLUDED.status, eta=EXCLUDED.eta, raw_eta=EXCLUDED.raw_eta, port_date=EXCLUDED.port_date, rail_out_date=EXCLUDED.rail_out_date, loading_date=EXCLUDED.loading_date, destination_date=EXCLUDED.destination_date, delivery_date=EXCLUDED.delivery_date, is_delivered=EXCLUDED.is_delivered, shipped_from=EXCLUDED.shipped_from, shipped_to=EXCLUDED.shipped_to, current_location=EXCLUDED.current_location, remarks=EXCLUDED.remarks, raw_doc=EXCLUDED.raw_doc, updated_at=EXCLUDED.updated_at`,
        [
          normalized._id,
          toStr(normalized.container),
          toStr(normalized.containerNumber),
          toStr(normalized.shippingLine),
          toStr(normalized.status),
          toStr(normalized.eta),
          toStr(normalized.rawEta),
          toStr(normalized.portDate),
          toStr(normalized.railOutDate),
          toStr(normalized.loadingDate),
          toStr(normalized.destinationDate),
          toStr(normalized.deliveryDate),
          Boolean(normalized.isDelivered),
          toStr(normalized.shippedFrom),
          toStr(normalized.shippedTo),
          toStr(normalized.currentLocation),
          toStr(normalized.remarks),
          rawJson,
          createdAt,
          updatedAt,
        ]
      );
      break;
    case 'warehouse_receipts':
      await pgQuery(
        `INSERT INTO warehouse_receipts (id, receipt_unique_key, receipt, warehouse, warehouse_entry, party, phone, date, quantity, loaded_quantity, remaining_quantity, weight, loaded_weight, remaining_weight, volume, loaded_volume, remaining_volume, commodity, chinese, english, packaging, main_marka, sub_marka, status, stockstatus, delivery_date, is_delivered, is_labbler_goods, sales_person, sales_status, loading_hold, china_id, china_stock_state, items, raw_doc, created_at, updated_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,$26,$27,$28,$29,$30,$31,$32,$33,$34,$35,$36,$37)
         ON CONFLICT (id) DO UPDATE SET receipt=EXCLUDED.receipt, warehouse=EXCLUDED.warehouse, party=EXCLUDED.party, quantity=EXCLUDED.quantity, loaded_quantity=EXCLUDED.loaded_quantity, remaining_quantity=EXCLUDED.remaining_quantity, main_marka=EXCLUDED.main_marka, sub_marka=EXCLUDED.sub_marka, status=EXCLUDED.status, stockstatus=EXCLUDED.stockstatus, is_delivered=EXCLUDED.is_delivered, raw_doc=EXCLUDED.raw_doc, updated_at=EXCLUDED.updated_at`,
        [
          normalized._id,
          normalized.receiptUniqueKey ? toStr(normalized.receiptUniqueKey) : null,
          toStr(normalized.receipt),
          toStr(normalized.warehouse),
          toStr(normalized.warehouseEntry),
          toStr(normalized.party),
          toStr(normalized.phone),
          toStr(normalized.date),
          toNum(normalized.quantity, 0),
          toNum(normalized.loadedQuantity, 0),
          toNum(normalized.remainingQuantity, 0),
          toStr(normalized.weight),
          toStr(normalized.loadedWeight),
          toStr(normalized.remainingWeight),
          toStr(normalized.volume),
          toStr(normalized.loadedVolume),
          toStr(normalized.remainingVolume),
          toStr(normalized.commodity),
          toStr(normalized.chinese),
          toStr(normalized.english),
          toStr(normalized.packaging),
          toStr(normalized.mainMarka),
          toStr(normalized.subMarka),
          toStr(normalized.status, 'Received in Warehouse'),
          toStr(normalized.stockstatus, 'In Stock'),
          toStr(normalized.deliveryDate),
          Boolean(normalized.isDelivered),
          Boolean(normalized.isLabblerGoods),
          toStr(normalized.salesPerson),
          toStr(normalized.salesStatus, 'Normal'),
          Boolean(normalized.loadingHold),
          toStr(normalized.chinaId),
          typeof normalized.chinaStockState === 'number' ? normalized.chinaStockState : null,
          JSON.stringify(Array.isArray(normalized.items) ? normalized.items : []),
          rawJson,
          createdAt,
          updatedAt,
        ]
      );
      break;
    case 'shipments':
      await pgQuery(
        `INSERT INTO shipments (id, receipt, receipt_id, container, container_number, bl_number, shipping_line, warehouse, warehouse_entry, date, loading_date, quantity, original_total_quantity, is_split, split_index, weight, volume, commodity, chinese, english, packaging, main_marka, sub_marka, party, phone, eta, raw_eta, port_date, destination_date, delivery_date, days_to_deliver, is_delivered, status, stockstatus, rate, rate_fixed, upload_batch_id, raw_doc, created_at, updated_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,$26,$27,$28,$29,$30,$31,$32,$33,$34,$35,$36,$37,$38,$39,$40)
         ON CONFLICT (id) DO UPDATE SET receipt=EXCLUDED.receipt, container=EXCLUDED.container, container_number=EXCLUDED.container_number, main_marka=EXCLUDED.main_marka, sub_marka=EXCLUDED.sub_marka, quantity=EXCLUDED.quantity, status=EXCLUDED.status, is_delivered=EXCLUDED.is_delivered, raw_doc=EXCLUDED.raw_doc, updated_at=EXCLUDED.updated_at`,
        [
          normalized._id,
          toStr(normalized.receipt),
          normalized.receiptId ? toStr(normalized.receiptId) : null,
          toStr(normalized.container),
          toStr(normalized.containerNumber),
          toStr(normalized.blNumber),
          toStr(normalized.shippingLine),
          toStr(normalized.warehouse),
          toStr(normalized.warehouseEntry),
          toStr(normalized.date),
          toStr(normalized.loadingDate),
          toStr(normalized.quantity, '0'),
          toStr(normalized.originalTotalQuantity),
          Boolean(normalized.isSplit),
          typeof normalized.splitIndex === 'number' ? normalized.splitIndex : 1,
          toStr(normalized.weight),
          toStr(normalized.volume),
          toStr(normalized.commodity),
          toStr(normalized.chinese),
          toStr(normalized.english),
          toStr(normalized.packaging),
          toStr(normalized.mainMarka),
          toStr(normalized.subMarka),
          toStr(normalized.party),
          toStr(normalized.phone),
          toStr(normalized.eta),
          toStr(normalized.rawEta),
          toStr(normalized.portDate),
          toStr(normalized.destinationDate),
          toStr(normalized.deliveryDate),
          typeof normalized.daysToDeliver === 'number' ? normalized.daysToDeliver : null,
          Boolean(normalized.isDelivered),
          toStr(normalized.status),
          toStr(normalized.stockstatus),
          toStr(normalized.rate),
          Boolean(normalized.rateFixed),
          toStr(normalized.uploadBatchId),
          rawJson,
          createdAt,
          updatedAt,
        ]
      );
      break;
    case 'receipt_trackings':
      await pgQuery(
        `INSERT INTO receipt_trackings (id, token, name, receipts, telegram_subscribers, raw_doc, created_at, updated_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
         ON CONFLICT (id) DO UPDATE SET token=EXCLUDED.token, name=EXCLUDED.name, receipts=EXCLUDED.receipts, telegram_subscribers=EXCLUDED.telegram_subscribers, raw_doc=EXCLUDED.raw_doc, updated_at=EXCLUDED.updated_at`,
        [
          normalized._id,
          toStr(normalized.token || normalized._id),
          toStr(normalized.name),
          JSON.stringify(Array.isArray(normalized.receipts) ? normalized.receipts : []),
          JSON.stringify(Array.isArray(normalized.telegramSubscribers) ? normalized.telegramSubscribers : []),
          rawJson,
          createdAt,
          updatedAt,
        ]
      );
      break;
    case 'accounting_ledgers':
      await pgQuery(
        `INSERT INTO accounting_ledgers (id, ledger_name, party_name, mobile_no, gstin, opening_balance, opening_type, raw_doc, created_at, updated_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
         ON CONFLICT (id) DO UPDATE SET ledger_name=EXCLUDED.ledger_name, party_name=EXCLUDED.party_name, mobile_no=EXCLUDED.mobile_no, gstin=EXCLUDED.gstin, opening_balance=EXCLUDED.opening_balance, raw_doc=EXCLUDED.raw_doc, updated_at=EXCLUDED.updated_at`,
        [
          normalized._id,
          toStr(normalized.ledgerName || normalized.partyName || normalized._id),
          toStr(normalized.partyName),
          toStr(normalized.mobileNo),
          toStr(normalized.gstin),
          toNum(normalized.openingBalance, 0),
          toStr(normalized.openingType, 'Dr'),
          rawJson,
          createdAt,
          updatedAt,
        ]
      );
      break;
    case 'accounting_receipt_mappings':
      await pgQuery(
        `INSERT INTO accounting_receipt_mappings (id, receipt_no, warehouse, marks, ledger_id, ledger_name, mobile_no, amount, raw_doc, created_at, updated_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
         ON CONFLICT (id) DO UPDATE SET receipt_no=EXCLUDED.receipt_no, ledger_name=EXCLUDED.ledger_name, amount=EXCLUDED.amount, raw_doc=EXCLUDED.raw_doc, updated_at=EXCLUDED.updated_at`,
        [
          normalized._id,
          toStr(normalized.receiptNo || normalized.receipt),
          toStr(normalized.warehouse),
          toStr(normalized.marks),
          normalized.ledgerId ? toStr(normalized.ledgerId) : null,
          toStr(normalized.ledgerName),
          toStr(normalized.mobileNo),
          toNum(normalized.amount, 0),
          rawJson,
          createdAt,
          updatedAt,
        ]
      );
      break;
    case 'accounting_vouchers':
      await pgQuery(
        `INSERT INTO accounting_vouchers (id, voucher_type, voucher_no, voucher_date, ledger_id, ledger_name, mobile_no, reference_no, amount, dr_cr, narration, raw_doc, created_at, updated_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)
         ON CONFLICT (id) DO UPDATE SET voucher_type=EXCLUDED.voucher_type, amount=EXCLUDED.amount, raw_doc=EXCLUDED.raw_doc, updated_at=EXCLUDED.updated_at`,
        [
          normalized._id,
          toStr(normalized.voucherType),
          toStr(normalized.voucherNo),
          toStr(normalized.voucherDate || normalized.date),
          normalized.ledgerId ? toStr(normalized.ledgerId) : null,
          toStr(normalized.ledgerName),
          toStr(normalized.mobileNo),
          toStr(normalized.referenceNo),
          toNum(normalized.amount, 0),
          toStr(normalized.drCr || normalized.type, 'Dr'),
          toStr(normalized.narration),
          rawJson,
          createdAt,
          updatedAt,
        ]
      );
      break;
    case 'bills':
      await pgQuery(
        `INSERT INTO bills (id, bill_number, container_number, party, main_marka, total_amount, eway_bill_no, status, raw_doc, created_at, updated_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
         ON CONFLICT (id) DO UPDATE SET bill_number=EXCLUDED.bill_number, total_amount=EXCLUDED.total_amount, raw_doc=EXCLUDED.raw_doc, updated_at=EXCLUDED.updated_at`,
        [
          normalized._id,
          toStr(normalized.billNumber),
          toStr(normalized.containerNumber),
          toStr(normalized.party),
          toStr(normalized.mainMarka),
          toNum(normalized.totalAmount, 0),
          toStr(normalized.eWayBillNo),
          toStr(normalized.status),
          rawJson,
          createdAt,
          updatedAt,
        ]
      );
      break;
  }
  return normalized;
}

async function fetchCandidatesFromPg(collectionName: string, filter: any): Promise<any[]> {
  await ensurePgSchema();
  const coreTable = COLLECTION_TO_CORE_TABLE[collectionName];
  if (!coreTable) {
    if (filter && typeof filter._id === 'string') {
      const { rows } = await pgQuery<{ raw_doc: any }>(
        `SELECT raw_doc FROM mongo_aux_docs WHERE collection_name = $1 AND doc_id = $2`,
        [collectionName, filter._id]
      );
      return rows.map((r) => r.raw_doc);
    }
    const { rows } = await pgQuery<{ raw_doc: any }>(
      `SELECT raw_doc FROM mongo_aux_docs WHERE collection_name = $1 ORDER BY created_at DESC`,
      [collectionName]
    );
    return rows.map((r) => r.raw_doc);
  }

  // Fast indexed SQL pushdown for common single-field lookups
  if (filter && typeof filter._id === 'string') {
    const { rows } = await pgQuery<{ raw_doc: any }>(`SELECT raw_doc FROM ${coreTable} WHERE id = $1`, [filter._id]);
    return rows.map((r) => r.raw_doc);
  }
  if (coreTable === 'shipments' || coreTable === 'warehouse_receipts') {
    if (filter && typeof filter.receipt === 'string') {
      const { rows } = await pgQuery<{ raw_doc: any }>(
        `SELECT raw_doc FROM ${coreTable} WHERE LOWER(receipt) = LOWER($1)`,
        [filter.receipt]
      );
      return rows.map((r) => r.raw_doc);
    }
  }
  if (coreTable === 'users' && filter && typeof filter.username === 'string') {
    const { rows } = await pgQuery<{ raw_doc: any }>(
      `SELECT raw_doc FROM users WHERE LOWER(username) = LOWER($1)`,
      [filter.username]
    );
    return rows.map((r) => r.raw_doc);
  }
  if (coreTable === 'bills' && filter && typeof filter.billNumber === 'string') {
    const { rows } = await pgQuery<{ raw_doc: any }>(
      `SELECT raw_doc FROM bills WHERE bill_number = $1`,
      [filter.billNumber]
    );
    return rows.map((r) => r.raw_doc);
  }
  if (coreTable === 'receipt_trackings' && filter && typeof filter.token === 'string') {
    const { rows } = await pgQuery<{ raw_doc: any }>(
      `SELECT raw_doc FROM receipt_trackings WHERE token = $1`,
      [filter.token]
    );
    return rows.map((r) => r.raw_doc);
  }

  const { rows } = await pgQuery<{ raw_doc: any }>(`SELECT raw_doc FROM ${coreTable}`);
  return rows.map((r) => r.raw_doc);
}

async function deleteIdsFromPg(collectionName: string, ids: string[]): Promise<number> {
  if (ids.length === 0) return 0;
  await ensurePgSchema();
  const coreTable = COLLECTION_TO_CORE_TABLE[collectionName];
  if (!coreTable) {
    const res = await pgQuery(
      `DELETE FROM mongo_aux_docs WHERE collection_name = $1 AND doc_id = ANY($2::text[])`,
      [collectionName, ids]
    );
    return res.rowCount || 0;
  }
  const res = await pgQuery(`DELETE FROM ${coreTable} WHERE id = ANY($1::text[])`, [ids]);
  return res.rowCount || 0;
}

function wrapDocInstance(collectionName: string, data: any): any {
  if (!data) return data;
  const instance: any = { ...data };
  Object.defineProperty(instance, 'save', {
    enumerable: false,
    value: async function () {
      const saved = await upsertDocToPg(collectionName, this);
      Object.assign(this, saved);
      return this;
    },
  });
  Object.defineProperty(instance, 'toObject', {
    enumerable: false,
    value: function () {
      return { ...this };
    },
  });
  Object.defineProperty(instance, 'toJSON', {
    enumerable: false,
    value: function () {
      return { ...this };
    },
  });
  Object.defineProperty(instance, 'markModified', {
    enumerable: false,
    value: function () {},
  });
  return instance;
}

class PgQueryBuilder<R = any> implements PromiseLike<R> {
  private sortSpec: any = null;
  private selectSpec: any = null;
  private limitNum: number | null = null;
  private skipNum = 0;
  private isLean = false;

  constructor(
    private collectionName: string,
    private filter: any,
    private single: boolean,
    projection?: any
  ) {
    if (projection) this.selectSpec = projection;
  }

  sort(s: any) {
    this.sortSpec = s;
    return this;
  }
  select(s: any) {
    this.selectSpec = s;
    return this;
  }
  limit(n: number) {
    this.limitNum = n;
    return this;
  }
  skip(n: number) {
    this.skipNum = n;
    return this;
  }
  lean(_flag?: boolean) {
    this.isLean = _flag !== false;
    return this;
  }
  populate(_arg?: any) {
    return this;
  }
  collation(_arg?: any) {
    return this;
  }
  hint(_arg?: any) {
    return this;
  }

  async exec(): Promise<R> {
    const candidates = await fetchCandidatesFromPg(this.collectionName, this.filter);
    let matched = candidates.filter((d) => matchesFilter(d, this.filter));
    if (this.sortSpec) matched = applySort(matched, this.sortSpec);
    if (this.skipNum > 0) matched = matched.slice(this.skipNum);
    if (this.limitNum !== null && this.limitNum >= 0) matched = matched.slice(0, this.limitNum);
    if (this.selectSpec) matched = matched.map((d) => applySelect(d, this.selectSpec));

    if (this.single) {
      const first = matched[0] || null;
      return (first && !this.isLean ? wrapDocInstance(this.collectionName, first) : first) as R;
    }
    return (this.isLean ? matched : matched.map((d) => wrapDocInstance(this.collectionName, d))) as R;
  }

  then<TResult1 = R, TResult2 = never>(
    onfulfilled?: ((value: R) => TResult1 | PromiseLike<TResult1>) | null,
    onrejected?: ((reason: any) => TResult2 | PromiseLike<TResult2>) | null
  ): Promise<TResult1 | TResult2> {
    return this.exec().then(onfulfilled, onrejected);
  }
}

function runAggregate(docs: any[], pipeline: any[]): any[] {
  let rows = [...docs];
  for (const stage of pipeline) {
    if (stage.$match) {
      rows = rows.filter((d) => matchesFilter(d, stage.$match));
    } else if (stage.$unwind) {
      const path = typeof stage.$unwind === 'string' ? stage.$unwind.replace(/^\$/, '') : stage.$unwind.path?.replace(/^\$/, '');
      const out: any[] = [];
      for (const r of rows) {
        const arr = getByPath(r, path);
        if (Array.isArray(arr)) {
          for (const item of arr) {
            const copy = { ...r };
            setByPath(copy, path, item);
            out.push(copy);
          }
        }
      }
      rows = out;
    } else if (stage.$group) {
      const groups = new Map<string, { _id: any; items: any[] }>();
      const idExpr = stage.$group._id;
      for (const r of rows) {
        let keyVal: any = null;
        if (typeof idExpr === 'string' && idExpr.startsWith('$')) {
          keyVal = getByPath(r, idExpr.slice(1));
        } else if (idExpr && typeof idExpr === 'object') {
          keyVal = {};
          for (const [k, v] of Object.entries(idExpr)) {
            keyVal[k] = typeof v === 'string' && v.startsWith('$') ? getByPath(r, v.slice(1)) : v;
          }
        } else {
          keyVal = idExpr;
        }
        const mapKey = JSON.stringify(keyVal ?? null);
        if (!groups.has(mapKey)) groups.set(mapKey, { _id: keyVal, items: [] });
        groups.get(mapKey)!.items.push(r);
      }
      const out: any[] = [];
      for (const g of groups.values()) {
        const row: any = { _id: g._id };
        for (const [field, acc] of Object.entries(stage.$group)) {
          if (field === '_id') continue;
          const accObj = acc as any;
          if (accObj.$sum !== undefined) {
            if (typeof accObj.$sum === 'number') {
              row[field] = g.items.length * accObj.$sum;
            } else if (typeof accObj.$sum === 'string' && accObj.$sum.startsWith('$')) {
              const p = accObj.$sum.slice(1);
              row[field] = g.items.reduce((s, it) => s + (Number(getByPath(it, p)) || 0), 0);
            }
          } else if (accObj.$avg && typeof accObj.$avg === 'string') {
            const p = accObj.$avg.slice(1);
            const vals = g.items.map((it) => Number(getByPath(it, p))).filter((n) => !isNaN(n));
            row[field] = vals.length ? vals.reduce((a, b) => a + b, 0) / vals.length : 0;
          } else if (accObj.$max && typeof accObj.$max === 'string') {
            const p = accObj.$max.slice(1);
            row[field] = g.items.reduce((m, it) => {
              const v = getByPath(it, p);
              return m === null || v > m ? v : m;
            }, null as any);
          } else if (accObj.$min && typeof accObj.$min === 'string') {
            const p = accObj.$min.slice(1);
            row[field] = g.items.reduce((m, it) => {
              const v = getByPath(it, p);
              return m === null || v < m ? v : m;
            }, null as any);
          } else if (accObj.$first && typeof accObj.$first === 'string') {
            row[field] = getByPath(g.items[0], accObj.$first.slice(1));
          } else if (accObj.$last && typeof accObj.$last === 'string') {
            row[field] = getByPath(g.items[g.items.length - 1], accObj.$last.slice(1));
          } else if (accObj.$push && typeof accObj.$push === 'string') {
            const p = accObj.$push.slice(1);
            row[field] = g.items.map((it) => getByPath(it, p));
          } else if (accObj.$addToSet && typeof accObj.$addToSet === 'string') {
            const p = accObj.$addToSet.slice(1);
            row[field] = Array.from(new Set(g.items.map((it) => getByPath(it, p))));
          }
        }
        out.push(row);
      }
      rows = out;
    } else if (stage.$sort) {
      rows = applySort(rows, stage.$sort);
    } else if (stage.$skip) {
      rows = rows.slice(Number(stage.$skip) || 0);
    } else if (stage.$limit) {
      rows = rows.slice(0, Number(stage.$limit) || 0);
    } else if (stage.$project) {
      rows = rows.map((r) => applySelect(r, stage.$project));
    } else if (stage.$count) {
      rows = [{ [stage.$count]: rows.length }];
    }
  }
  return rows;
}

export function createPgAwareModel<T = any>(mongooseModel: Model<T>, explicitCollectionName?: string): Model<T> {
  const collectionName = (explicitCollectionName || mongooseModel.collection?.collectionName || '').toLowerCase();

  function PgModelConstructor(this: any, data: any) {
    if (!isPostgresEnabled()) {
      return new (mongooseModel as any)(data);
    }
    return wrapDocInstance(collectionName, { ...data, _id: data?._id ? String(data._id) : genId() });
  }

  const staticMethods: Record<string, any> = {
    find(filter: any = {}, projection?: any) {
      return new PgQueryBuilder(collectionName, filter, false, projection);
    },
    findOne(filter: any = {}, projection?: any) {
      return new PgQueryBuilder(collectionName, filter, true, projection);
    },
    findById(id: any, projection?: any) {
      return new PgQueryBuilder(collectionName, { _id: String(id) }, true, projection);
    },
    async countDocuments(filter: any = {}) {
      const candidates = await fetchCandidatesFromPg(collectionName, filter);
      return candidates.filter((d) => matchesFilter(d, filter)).length;
    },
    async estimatedDocumentCount() {
      const candidates = await fetchCandidatesFromPg(collectionName, {});
      return candidates.length;
    },
    async distinct(field: string, filter: any = {}) {
      const candidates = await fetchCandidatesFromPg(collectionName, filter);
      const matched = candidates.filter((d) => matchesFilter(d, filter));
      const set = new Set<any>();
      for (const d of matched) {
        const v = getByPath(d, field);
        if (Array.isArray(v)) v.forEach((x) => x !== undefined && x !== null && set.add(x));
        else if (v !== undefined && v !== null) set.add(v);
      }
      return Array.from(set);
    },
    async create(docOrDocs: any) {
      if (Array.isArray(docOrDocs)) {
        const out = [];
        for (const d of docOrDocs) {
          out.push(wrapDocInstance(collectionName, await upsertDocToPg(collectionName, d)));
        }
        return out;
      }
      return wrapDocInstance(collectionName, await upsertDocToPg(collectionName, docOrDocs));
    },
    async insertMany(docs: any[]) {
      const out = [];
      for (const d of docs) {
        out.push(wrapDocInstance(collectionName, await upsertDocToPg(collectionName, d)));
      }
      return out;
    },
    async updateOne(filter: any, update: any, opts: any = {}) {
      const candidates = await fetchCandidatesFromPg(collectionName, filter);
      const target = candidates.find((d) => matchesFilter(d, filter));
      if (!target) {
        if (opts.upsert) {
          const base = { ...(filter && !Object.keys(filter).some((k) => k.startsWith('$')) ? filter : {}) };
          await upsertDocToPg(collectionName, applyUpdate(base, update, true));
          return { acknowledged: true, matchedCount: 0, modifiedCount: 0, upsertedCount: 1 };
        }
        return { acknowledged: true, matchedCount: 0, modifiedCount: 0, upsertedCount: 0 };
      }
      await upsertDocToPg(collectionName, applyUpdate(target, update, false));
      return { acknowledged: true, matchedCount: 1, modifiedCount: 1, upsertedCount: 0 };
    },
    async updateMany(filter: any, update: any) {
      const candidates = await fetchCandidatesFromPg(collectionName, filter);
      const matched = candidates.filter((d) => matchesFilter(d, filter));
      for (const target of matched) {
        await upsertDocToPg(collectionName, applyUpdate(target, update, false));
      }
      return { acknowledged: true, matchedCount: matched.length, modifiedCount: matched.length };
    },
    async findOneAndUpdate(filter: any, update: any, opts: any = {}) {
      const candidates = await fetchCandidatesFromPg(collectionName, filter);
      const target = candidates.find((d) => matchesFilter(d, filter));
      if (!target) {
        if (opts.upsert) {
          const base = { ...(filter && !Object.keys(filter).some((k) => k.startsWith('$')) ? filter : {}) };
          const inserted = await upsertDocToPg(collectionName, applyUpdate(base, update, true));
          return opts.lean ? inserted : wrapDocInstance(collectionName, inserted);
        }
        return null;
      }
      const updated = await upsertDocToPg(collectionName, applyUpdate(target, update, false));
      const res = opts.new !== false ? updated : target;
      return opts.lean ? res : wrapDocInstance(collectionName, res);
    },
    async findByIdAndUpdate(id: any, update: any, opts: any = {}) {
      return staticMethods.findOneAndUpdate({ _id: String(id) }, update, opts);
    },
    async deleteOne(filter: any) {
      const candidates = await fetchCandidatesFromPg(collectionName, filter);
      const target = candidates.find((d) => matchesFilter(d, filter));
      if (!target) return { acknowledged: true, deletedCount: 0 };
      const cnt = await deleteIdsFromPg(collectionName, [String(target._id)]);
      return { acknowledged: true, deletedCount: cnt };
    },
    async deleteMany(filter: any = {}) {
      const candidates = await fetchCandidatesFromPg(collectionName, filter);
      const matched = candidates.filter((d) => matchesFilter(d, filter));
      const cnt = await deleteIdsFromPg(
        collectionName,
        matched.map((d) => String(d._id))
      );
      return { acknowledged: true, deletedCount: cnt };
    },
    async findOneAndDelete(filter: any) {
      const candidates = await fetchCandidatesFromPg(collectionName, filter);
      const target = candidates.find((d) => matchesFilter(d, filter));
      if (!target) return null;
      await deleteIdsFromPg(collectionName, [String(target._id)]);
      return wrapDocInstance(collectionName, target);
    },
    async findByIdAndDelete(id: any) {
      return staticMethods.findOneAndDelete({ _id: String(id) });
    },
    async aggregate(pipeline: any[]) {
      const candidates = await fetchCandidatesFromPg(collectionName, {});
      return runAggregate(candidates, pipeline);
    },
    async bulkWrite(ops: any[]) {
      let modifiedCount = 0;
      let upsertedCount = 0;
      let deletedCount = 0;
      for (const op of ops) {
        if (op.insertOne) {
          await staticMethods.create(op.insertOne.document);
          upsertedCount++;
        } else if (op.updateOne) {
          const r = await staticMethods.updateOne(op.updateOne.filter, op.updateOne.update, { upsert: op.updateOne.upsert });
          modifiedCount += r.modifiedCount || 0;
          upsertedCount += r.upsertedCount || 0;
        } else if (op.updateMany) {
          const r = await staticMethods.updateMany(op.updateMany.filter, op.updateMany.update);
          modifiedCount += r.modifiedCount || 0;
        } else if (op.deleteOne) {
          const r = await staticMethods.deleteOne(op.deleteOne.filter);
          deletedCount += r.deletedCount || 0;
        } else if (op.deleteMany) {
          const r = await staticMethods.deleteMany(op.deleteMany.filter);
          deletedCount += r.deletedCount || 0;
        }
      }
      return { acknowledged: true, modifiedCount, upsertedCount, deletedCount };
    },
  };

  return new Proxy(PgModelConstructor as any, {
    get(target, prop, receiver) {
      if (isPostgresEnabled() && typeof prop === 'string' && prop in staticMethods) {
        return staticMethods[prop];
      }
      if (prop === 'collection') {
        return isPostgresEnabled() ? { collectionName } : (mongooseModel as any).collection;
      }
      return Reflect.get(mongooseModel, prop, receiver);
    },
    construct(_target, args) {
      if (isPostgresEnabled()) {
        return new (PgModelConstructor as any)(args[0]);
      }
      return new (mongooseModel as any)(...args);
    },
  }) as Model<T>;
}
