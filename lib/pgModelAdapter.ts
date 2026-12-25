import { Model } from 'mongoose';
import crypto from 'crypto';
import { isPostgresEnabled, pgQuery, ensurePgSchema, getPgPool } from '@/lib/postgres';
import { computeContainerStatus, hasActualContainerNumber } from '@/lib/containerStatus';
import {
  computeReceiptUniqueKey,
  computePartyGroupKeyFromMobile,
  normalizePartyMobile,
} from '@/lib/receiptUniqueKey';
import { decryptValue, isEncryptedValue } from '@/lib/cryptoEngine';
import {
  buildAuxRowParams,
  getAuxDistinctCol,
  getAuxOrderByDescCol,
  getAuxSpec,
  getTableForCollection,
  tryPushAuxColumnFilter,
  upsertAuxBatchToQueryable,
  type AuxTableSpec,
} from '@/lib/pgAuxRegistry';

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

function resolveCoreTable(collectionName: string): CoreTableName | undefined {
  return COLLECTION_TO_CORE_TABLE[collectionName] || COLLECTION_TO_CORE_TABLE[collectionName.toLowerCase()];
}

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

function extractIdStr(v: any): string | null {
  if (typeof v === 'string') return v;
  if (v && typeof v === 'object' && typeof v.toHexString === 'function') return v.toHexString();
  return null;
}

function isPlainScalarOrDate(v: any): boolean {
  if (v === null || v === undefined) return true;
  if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') return true;
  if (v instanceof Date) return true;
  if (typeof v === 'object' && typeof v.toHexString === 'function') return true;
  return false;
}

function extractExactCaseInsensitiveLiteral(rx: any): string | null {
  if (!(rx instanceof RegExp)) return null;
  const src = rx.source;
  if (!src.startsWith('^') || !src.endsWith('$')) return null;
  const inner = src.slice(1, -1);
  // Unescape escaped characters (e.g. \-) while rejecting regex metacharacters
  let out = '';
  for (let i = 0; i < inner.length; i++) {
    const ch = inner[i];
    if (ch === '\\') {
      if (i + 1 >= inner.length) return null;
      const next = inner[i + 1];
      if ('dDwWsSbBpPkKuUxXc'.includes(next)) return null;
      out += next;
      i++;
    } else if ('.*+?^${}()|[]'.includes(ch)) {
      return null;
    } else {
      out += ch;
    }
  }
  return out;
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

function tryDateMs(v: any): number | null {
  if (v instanceof Date) return v.getTime();
  if (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}(?:T|\s|$)/.test(v)) {
    const t = Date.parse(v);
    if (!Number.isNaN(t)) return t;
  }
  return null;
}

function cmpOrdered(a: any, b: any): number | null {
  if (a === undefined || a === null || b === undefined || b === null) return null;
  if (a instanceof Date || b instanceof Date) {
    const ta = tryDateMs(a);
    const tb = tryDateMs(b);
    if (ta !== null && tb !== null) return ta < tb ? -1 : ta > tb ? 1 : 0;
  }
  const na = normVal(a);
  const nb = normVal(b);
  if (na === nb) return 0;
  return na < nb ? -1 : 1;
}

function eqVal(a: any, b: any): boolean {
  if (a instanceof Date || b instanceof Date) {
    const ta = tryDateMs(a);
    const tb = tryDateMs(b);
    if (ta !== null && tb !== null) return ta === tb;
  }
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
  if (
    cond &&
    typeof cond === 'object' &&
    !Array.isArray(cond) &&
    !(cond instanceof Date) &&
    typeof cond.toHexString !== 'function'
  ) {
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
            if (arr.length > 16 && !arr.some((a) => a instanceof RegExp)) {
              const strSet = new Set<string>();
              let hasNull = false;
              let hasBool = false;
              const boolVals = new Set<boolean>();
              for (const a of arr) {
                const na = normVal(a);
                if (na === null || na === undefined) hasNull = true;
                else if (typeof na === 'boolean') {
                  hasBool = true;
                  boolVals.add(na);
                } else strSet.add(String(na));
              }
              const checkOne = (item: any) => {
                const nv = normVal(item);
                if (nv === null || nv === undefined) return hasNull;
                if (typeof nv === 'boolean') return hasBool && boolVals.has(nv);
                return strSet.has(String(nv));
              };
              if (Array.isArray(val)) {
                if (!val.some(checkOne)) return false;
              } else if (!checkOne(val)) {
                return false;
              }
            } else if (Array.isArray(val)) {
              if (!val.some((v) => arr.some((a) => (a instanceof RegExp ? a.test(String(v ?? '')) : eqVal(v, a))))) {
                return false;
              }
            } else {
              if (!arr.some((a) => (a instanceof RegExp ? a.test(String(val ?? '')) : eqVal(val, a)))) {
                return false;
              }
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
          case '$gt': {
            const c = cmpOrdered(val, arg);
            if (c === null || !(c > 0)) return false;
            break;
          }
          case '$gte': {
            const c = cmpOrdered(val, arg);
            if (c === null || !(c >= 0)) return false;
            break;
          }
          case '$lt': {
            const c = cmpOrdered(val, arg);
            if (c === null || !(c < 0)) return false;
            break;
          }
          case '$lte': {
            const c = cmpOrdered(val, arg);
            if (c === null || !(c <= 0)) return false;
            break;
          }
          case '$exists':
            if (Boolean(arg) !== (val !== undefined)) return false;
            break;
          case '$type': {
            const actualType =
              val === null ? 'null' : Array.isArray(val) ? 'array' : val instanceof Date ? 'date' : typeof val;
            if (typeof arg === 'string' && actualType !== arg) return false;
            break;
          }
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

function projectInto(src: any, dst: any, parts: string[]) {
  if (!src || typeof src !== 'object' || parts.length === 0) return;
  const [head, ...rest] = parts;
  const val = src[head];
  if (val === undefined) return;
  if (rest.length === 0) {
    dst[head] = val;
    return;
  }
  if (Array.isArray(val)) {
    if (!Array.isArray(dst[head])) {
      dst[head] = val.map(() => ({}));
    }
    for (let i = 0; i < val.length; i++) {
      if (val[i] && typeof val[i] === 'object') {
        if (!dst[head][i] || typeof dst[head][i] !== 'object') dst[head][i] = {};
        projectInto(val[i], dst[head][i], rest);
      }
    }
    return;
  }
  if (val && typeof val === 'object') {
    if (!dst[head] || typeof dst[head] !== 'object') dst[head] = {};
    projectInto(val, dst[head], rest);
  }
}

export function applySelect(doc: any, selectSpec?: any): any {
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
  const isInclude = keys.some((k) => Boolean(fields[k]) && k !== '_id');
  if (isInclude) {
    const out: any = {};
    if (fields._id !== 0 && doc._id !== undefined) out._id = doc._id;
    for (const k of keys) {
      if (fields[k]) {
        projectInto(doc, out, k.split('.'));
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
      const ra = getByPath(a, field);
      const rb = getByPath(b, field);
      const va = normVal(ra);
      const vb = normVal(rb);
      if (va === vb) continue;
      if (va === undefined || va === null) return 1;
      if (vb === undefined || vb === null) return -1;
      const cmp = cmpOrdered(ra, rb);
      if (cmp !== null && cmp !== 0) return cmp * dir;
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
        let arr = Array.isArray(getByPath(next, k)) ? [...getByPath(next, k)] : [];
        if (v && typeof v === 'object' && Array.isArray((v as any).$each)) {
          arr.push(...(v as any).$each);
          if (typeof (v as any).$slice === 'number') {
            const sl = (v as any).$slice;
            arr = sl < 0 ? arr.slice(sl) : arr.slice(0, sl);
          }
        } else {
          arr.push(v);
        }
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

function buildInsertBaseFromFilter(filter: any): Record<string, any> {
  if (!filter || typeof filter !== 'object') return {};
  const base: Record<string, any> = {};
  for (const [k, v] of Object.entries(filter)) {
    if (k.startsWith('$') || k.includes('.')) continue;
    if (isPlainScalarOrDate(v)) {
      base[k] = extractIdStr(v) ?? v;
    }
  }
  return base;
}

function applyModelBusinessHooks(collectionName: string, doc: any): any {
  const d = { ...doc };
  if (collectionName === 'containers') {
    const computed = computeContainerStatus({
      container: d.container,
      containerNumber: d.containerNumber,
      warehouse: d.warehouse,
      shippingLine: d.shippingLine,
      isDelivered: d.isDelivered,
      deliveryDate: d.deliveryDate,
      status: d.status,
      destinationDate: d.destinationDate,
      eta: d.eta,
      rawEta: d.rawEta,
      portDate: d.portDate,
      shippedTo: d.shippedTo,
      remarks: d.remarks,
    });
    d.status = computed.status;
    if (d.planStatus && d.planStatus !== 'Delivered') {
      if (computed.status === 'Delivered') d.planStatus = 'Delivered';
      else if (computed.status === 'Loaded in Container') d.planStatus = 'Loaded in Container';
      else if (hasActualContainerNumber(d.containerNumber, d.container)) d.planStatus = 'In Transit';
      else d.planStatus = 'Planning';
    }
  } else if (collectionName === 'warehousereceipts') {
    const plainMainMarka =
      typeof d.mainMarka === 'string' && isEncryptedValue(d.mainMarka)
        ? String(decryptValue(d.mainMarka) || '')
        : String(d.mainMarka || '');
    const plainSubMarka =
      typeof d.subMarka === 'string' && isEncryptedValue(d.subMarka)
        ? String(decryptValue(d.subMarka) || '')
        : String(d.subMarka || '');
    const computedUniqueKey = computeReceiptUniqueKey({
      warehouse: d.warehouse,
      receipt: d.receipt,
      date: d.date,
      mainMarka: plainMainMarka,
      subMarka: plainSubMarka,
    });
    if (computedUniqueKey) d.receiptUniqueKey = computedUniqueKey;

    if (Array.isArray(d.items) && d.items.length > 0) {
      const calculatedQty = d.items.reduce((sum: number, it: any) => sum + (Number(it?.quantity) || 0), 0);
      if (calculatedQty > 0) d.quantity = calculatedQty;
      if (!d.commodity && !d.english) {
        const names = d.items.map((it: any) => it?.itemName || it?.english).filter(Boolean);
        d.commodity = names.join(', ');
        d.english = names.join(', ');
      }
    }

    if (d.quantity !== undefined && d.loadedQuantity !== undefined) {
      d.remainingQuantity = Math.max(0, Number(d.quantity) - Number(d.loadedQuantity));
      if (d.remainingQuantity > 0) {
        d.isDelivered = false;
        if (Number(d.loadedQuantity) <= 0) {
          d.status = 'Received in Warehouse';
          d.stockstatus = 'In Stock';
        } else if (d.status === 'Partially Delivered' || d.stockstatus === 'Partially Delivered') {
          d.status = 'Partially Delivered';
          d.stockstatus = 'Partially Delivered';
        } else {
          d.status = 'Partially Loaded';
          d.stockstatus = 'Partially Dispatched';
        }
      } else {
        if (d.isDelivered) {
          d.status = 'Delivered';
          d.stockstatus = 'Delivered';
        } else if (d.status === 'Partially Delivered' || d.stockstatus === 'Partially Delivered') {
          d.status = 'Partially Delivered';
          d.stockstatus = 'Partially Delivered';
        } else if (Number(d.loadedQuantity) <= 0) {
          d.status = 'Received in Warehouse';
          d.stockstatus = 'In Stock';
        } else {
          const whNorm = String(d.warehouse || '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
          d.status = whNorm === 'KS29' || whNorm === 'GZSEA' ? 'Loaded in Container' : 'Fully Loaded';
          d.stockstatus = 'Dispatched';
        }
      }
    }
  } else if (collectionName === 'accountingledgers') {
    const rawPrimary =
      typeof d.mobileNo === 'string' && isEncryptedValue(d.mobileNo)
        ? String(decryptValue(d.mobileNo) || '')
        : String(d.mobileNo || '');
    const cleanPrimary = normalizePartyMobile(rawPrimary);
    const rawSecondaries = Array.isArray(d.secondaryMobileNos) ? d.secondaryMobileNos : [];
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
    if (d.alternateMobileNo) {
      const rawAlt =
        typeof d.alternateMobileNo === 'string' && isEncryptedValue(d.alternateMobileNo)
          ? String(decryptValue(d.alternateMobileNo) || '')
          : String(d.alternateMobileNo || '');
      const normAlt = normalizePartyMobile(rawAlt);
      if (normAlt && !seenSec.has(normAlt)) {
        seenSec.add(normAlt);
        plainSecondaries.push(normAlt);
      }
    }
    if (cleanPrimary) {
      if (!isEncryptedValue(d.mobileNo)) d.mobileNo = cleanPrimary;
      d.partyGroupKey = computePartyGroupKeyFromMobile(cleanPrimary);
      d.activationStatus = 'active';
      d.isActive = true;
    } else {
      d.partyGroupKey = '';
      d.activationStatus = 'pending_mobile';
      d.isActive = false;
    }
    const anyEncryptedSec = rawSecondaries.some((x: any) => typeof x === 'string' && isEncryptedValue(x));
    if (!anyEncryptedSec) d.secondaryMobileNos = plainSecondaries;
    if (!isEncryptedValue(d.alternateMobileNo || '')) d.alternateMobileNo = plainSecondaries[0] || '';
    d.allMobileGroupKeys = Array.from(
      new Set(
        [cleanPrimary, ...plainSecondaries]
          .filter(Boolean)
          .map((m) => computePartyGroupKeyFromMobile(m))
          .filter(Boolean)
      )
    );
    d.currentBalance =
      Math.round(
        ((Number(d.openingBalance) || 0) + (Number(d.totalDebits) || 0) - (Number(d.totalCredits) || 0)) * 100
      ) / 100;
  } else if (collectionName === 'accountingreceiptmappings') {
    const plainMarks =
      typeof d.marks === 'string' && isEncryptedValue(d.marks)
        ? String(decryptValue(d.marks) || '')
        : String(d.marks || '');
    const computed = computeReceiptUniqueKey({
      warehouse: d.warehouse,
      receipt: d.receiptNo,
      date: d.receiptDate,
      marks: plainMarks,
    });
    if (computed) d.receiptUniqueKey = computed;
  }
  return d;
}

function buildCoreRowParams(coreTable: CoreTableName, normalized: any, rawJson: string, createdAt: Date, updatedAt: Date) {
  switch (coreTable) {
    case 'users':
      return {
        cols: ['id', 'username', 'name', 'role', 'password_hash', 'is_active', 'admin_access_granted', 'assigned_warehouses', 'last_login_at', 'raw_doc', 'created_at', 'updated_at'],
        vals: [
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
        ],
      };
    case 'warehouses':
      return {
        cols: ['id', 'code', 'name', 'country', 'is_active', 'raw_doc', 'created_at', 'updated_at'],
        vals: [
          normalized._id,
          toStr(normalized.code || normalized.name || normalized._id),
          toStr(normalized.name || normalized.code),
          toStr(normalized.country, 'China'),
          normalized.isActive !== false,
          rawJson,
          createdAt,
          updatedAt,
        ],
      };
    case 'containers':
      return {
        cols: ['id', 'container', 'container_number', 'shipping_line', 'status', 'eta', 'raw_eta', 'port_date', 'rail_out_date', 'loading_date', 'destination_date', 'delivery_date', 'is_delivered', 'shipped_from', 'shipped_to', 'current_location', 'remarks', 'raw_doc', 'created_at', 'updated_at'],
        vals: [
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
        ],
      };
    case 'warehouse_receipts':
      return {
        cols: ['id', 'receipt_unique_key', 'receipt', 'warehouse', 'warehouse_entry', 'party', 'phone', 'date', 'quantity', 'loaded_quantity', 'remaining_quantity', 'weight', 'loaded_weight', 'remaining_weight', 'volume', 'loaded_volume', 'remaining_volume', 'commodity', 'chinese', 'english', 'packaging', 'main_marka', 'sub_marka', 'status', 'stockstatus', 'delivery_date', 'is_delivered', 'is_labbler_goods', 'sales_person', 'sales_status', 'loading_hold', 'china_id', 'china_stock_state', 'items', 'raw_doc', 'uploaded_at', 'created_at', 'updated_at'],
        vals: [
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
          toDateOrNull(normalized.uploadedAt),
          createdAt,
          updatedAt,
        ],
      };
    case 'shipments':
      return {
        cols: ['id', 'receipt', 'receipt_id', 'container', 'container_number', 'bl_number', 'shipping_line', 'warehouse', 'warehouse_entry', 'date', 'loading_date', 'quantity', 'original_total_quantity', 'is_split', 'split_index', 'weight', 'volume', 'commodity', 'chinese', 'english', 'packaging', 'main_marka', 'sub_marka', 'party', 'phone', 'eta', 'raw_eta', 'port_date', 'destination_date', 'delivery_date', 'days_to_deliver', 'is_delivered', 'status', 'stockstatus', 'rate', 'rate_fixed', 'upload_batch_id', 'raw_doc', 'created_at', 'updated_at'],
        vals: [
          normalized._id,
          toStr(normalized.receipt),
          extractIdStr(normalized.receiptId) ?? (normalized.receiptId ? toStr(normalized.receiptId) : null),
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
        ],
      };
    case 'receipt_trackings':
      return {
        cols: ['id', 'token', 'name', 'receipts', 'telegram_subscribers', 'raw_doc', 'created_at', 'updated_at'],
        vals: [
          normalized._id,
          toStr(normalized.token || normalized._id),
          toStr(normalized.name),
          JSON.stringify(Array.isArray(normalized.receipts) ? normalized.receipts : []),
          JSON.stringify(Array.isArray(normalized.telegramSubscribers) ? normalized.telegramSubscribers : []),
          rawJson,
          createdAt,
          updatedAt,
        ],
      };
    case 'accounting_ledgers':
      return {
        cols: ['id', 'ledger_name', 'party_name', 'mobile_no', 'gstin', 'opening_balance', 'opening_type', 'raw_doc', 'created_at', 'updated_at'],
        vals: [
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
        ],
      };
    case 'accounting_receipt_mappings':
      return {
        cols: ['id', 'receipt_no', 'warehouse', 'marks', 'ledger_id', 'ledger_name', 'mobile_no', 'amount', 'raw_doc', 'created_at', 'updated_at'],
        vals: [
          normalized._id,
          toStr(normalized.receiptNo || normalized.receipt),
          toStr(normalized.warehouse),
          toStr(normalized.marks),
          extractIdStr(normalized.ledgerId) ?? (normalized.ledgerId ? toStr(normalized.ledgerId) : null),
          toStr(normalized.ledgerName),
          toStr(normalized.mobileNo),
          toNum(normalized.totalChargeAmount ?? normalized.amount, 0),
          rawJson,
          createdAt,
          updatedAt,
        ],
      };
    case 'accounting_vouchers':
      return {
        cols: ['id', 'voucher_type', 'voucher_no', 'voucher_date', 'ledger_id', 'ledger_name', 'mobile_no', 'reference_no', 'amount', 'dr_cr', 'narration', 'raw_doc', 'created_at', 'updated_at'],
        vals: [
          normalized._id,
          toStr(normalized.voucherType),
          toStr(normalized.voucherNo),
          toStr(normalized.voucherDate || normalized.date),
          extractIdStr(normalized.ledgerId) ?? (normalized.ledgerId ? toStr(normalized.ledgerId) : null),
          toStr(normalized.ledgerName),
          toStr(normalized.mobileNo),
          toStr(normalized.referenceNo),
          toNum(normalized.amount ?? normalized.debit ?? normalized.credit, 0),
          toStr(normalized.drCr || normalized.type || (Number(normalized.credit || 0) > 0 ? 'Cr' : 'Dr')),
          toStr(normalized.narration),
          rawJson,
          createdAt,
          updatedAt,
        ],
      };
    case 'bills':
      return {
        cols: ['id', 'bill_number', 'container_number', 'party', 'main_marka', 'total_amount', 'eway_bill_no', 'status', 'raw_doc', 'created_at', 'updated_at'],
        vals: [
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
        ],
      };
  }
}

function normalizeDocForPg(collectionName: string, doc: any) {
  let normalized = applyModelBusinessHooks(collectionName, doc);
  const existingId = extractIdStr(normalized._id);
  normalized._id = existingId || genId();
  const now = new Date();
  if (!normalized.createdAt) normalized.createdAt = now.toISOString();
  normalized.updatedAt = now.toISOString();
  const rawJson = JSON.stringify(normalized);
  // Re-parse so returned plain JS doc matches JSONB representation (e.g. ObjectIds serialized cleanly)
  const cleanDoc = JSON.parse(rawJson);
  const createdAt = toDateOrNull(cleanDoc.createdAt) || now;
  const updatedAt = toDateOrNull(cleanDoc.updatedAt) || now;
  return { cleanDoc, rawJson, createdAt, updatedAt };
}

async function upsertDocToPg(collectionName: string, doc: any): Promise<any> {
  await ensurePgSchema();
  const { cleanDoc, rawJson, createdAt, updatedAt } = normalizeDocForPg(collectionName, doc);
  const coreTable = resolveCoreTable(collectionName);

  if (!coreTable) {
    const auxSpec = getAuxSpec(collectionName);
    if (auxSpec) {
      const { columns, values } = buildAuxRowParams(auxSpec, cleanDoc._id, cleanDoc, rawJson, createdAt, updatedAt);
      const updateCols = columns.filter((c) => c !== 'id' && c !== 'created_at');
      const placeholders = columns.map((_, idx) => `$${idx + 1}`).join(',');
      const setClause = updateCols.map((c) => `${c}=EXCLUDED.${c}`).join(', ');
      await pgQuery(
        `INSERT INTO ${auxSpec.table} (${columns.join(',')}) VALUES (${placeholders}) ON CONFLICT (id) DO UPDATE SET ${setClause}`,
        values
      );
      return cleanDoc;
    }

    await pgQuery(
      `INSERT INTO mongo_aux_docs (collection_name, doc_id, raw_doc, created_at, updated_at)
       VALUES ($1,$2,$3,$4,$5)
       ON CONFLICT (collection_name, doc_id) DO UPDATE SET raw_doc=EXCLUDED.raw_doc, updated_at=EXCLUDED.updated_at`,
      [collectionName, cleanDoc._id, rawJson, createdAt, updatedAt]
    );
    return cleanDoc;
  }

  const { cols, vals } = buildCoreRowParams(coreTable, cleanDoc, rawJson, createdAt, updatedAt);
  const updateCols = cols.filter((c) => c !== 'id' && c !== 'created_at');
  const placeholders = cols.map((_, idx) => `$${idx + 1}`).join(',');
  const setClause = updateCols.map((c) => `${c}=EXCLUDED.${c}`).join(', ');
  await pgQuery(
    `INSERT INTO ${coreTable} (${cols.join(',')}) VALUES (${placeholders}) ON CONFLICT (id) DO UPDATE SET ${setClause}`,
    vals
  );
  return cleanDoc;
}

async function batchUpsertDocsToPg(collectionName: string, docs: any[]): Promise<any[]> {
  if (!Array.isArray(docs) || docs.length === 0) return [];
  await ensurePgSchema();
  const prepared = docs.map((d) => normalizeDocForPg(collectionName, d));
  const coreTable = resolveCoreTable(collectionName);

  if (!coreTable) {
    const auxSpec = getAuxSpec(collectionName);
    const pool = getPgPool();
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      if (auxSpec) {
        await upsertAuxBatchToQueryable(
          client,
          auxSpec,
          prepared.map((x) => ({
            id: x.cleanDoc._id,
            doc: x.cleanDoc,
            rawJson: x.rawJson,
            createdAt: x.createdAt,
            updatedAt: x.updatedAt,
          }))
        );
      } else {
        const chunkSize = 200;
        for (let i = 0; i < prepared.length; i += chunkSize) {
          const chunk = prepared.slice(i, i + chunkSize);
          await client.query(
            `INSERT INTO mongo_aux_docs (collection_name, doc_id, raw_doc, created_at, updated_at)
             SELECT * FROM unnest($1::text[], $2::text[], $3::jsonb[], $4::timestamptz[], $5::timestamptz[])
             ON CONFLICT (collection_name, doc_id) DO UPDATE SET raw_doc=EXCLUDED.raw_doc, updated_at=EXCLUDED.updated_at`,
            [
              chunk.map(() => collectionName),
              chunk.map((x) => x.cleanDoc._id),
              chunk.map((x) => x.rawJson),
              chunk.map((x) => x.createdAt.toISOString()),
              chunk.map((x) => x.updatedAt.toISOString()),
            ]
          );
        }
      }
      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
    return prepared.map((x) => x.cleanDoc);
  }

  const chunkSize = 40;
  const pool = getPgPool();
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    for (let i = 0; i < prepared.length; i += chunkSize) {
      const chunk = prepared.slice(i, i + chunkSize);
      const firstBuilt = buildCoreRowParams(coreTable, chunk[0].cleanDoc, chunk[0].rawJson, chunk[0].createdAt, chunk[0].updatedAt);
      const cols = firstBuilt.cols;
      const updateCols = cols.filter((c) => c !== 'id' && c !== 'created_at');
      const setClause = updateCols.map((c) => `${c}=EXCLUDED.${c}`).join(', ');
      const params: any[] = [];
      const rowPlaceholders = chunk.map((item, rIdx) => {
        const built = buildCoreRowParams(coreTable, item.cleanDoc, item.rawJson, item.createdAt, item.updatedAt);
        const base = rIdx * cols.length;
        params.push(...built.vals);
        return `(${cols.map((_, cIdx) => `$${base + cIdx + 1}`).join(',')})`;
      });
      await client.query(
        `INSERT INTO ${coreTable} (${cols.join(',')}) VALUES ${rowPlaceholders.join(',')} ON CONFLICT (id) DO UPDATE SET ${setClause}`,
        params
      );
    }
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
  return prepared.map((x) => x.cleanDoc);
}

interface SqlPushdownPlan {
  table: string;
  whereSql: string;
  params: any[];
  fullyPushed: boolean;
}

function buildClauseFromObject(
  coreTable: CoreTableName | undefined,
  collectionName: string,
  f: any,
  params: any[],
  auxSpec?: AuxTableSpec | null
): { clauses: string[]; fullyPushed: boolean } {
  const pushParam = (v: any) => {
    params.push(v);
    return `$${params.length}`;
  };
  const clauses: string[] = [];
  let fullyPushed = true;
  if (!f || typeof f !== 'object') return { clauses, fullyPushed };

  const pushIdColEqOrIn = (colName: string, val: any): boolean => {
    const id = extractIdStr(val);
    if (id) {
      clauses.push(`${colName} = ${pushParam(id)}`);
      return true;
    }
    if (val && typeof val === 'object' && Array.isArray((val as any).$in)) {
      const ids = (val as any).$in.map(extractIdStr).filter(Boolean) as string[];
      if (ids.length === (val as any).$in.length && ids.length > 0) {
        clauses.push(`${colName} = ANY(${pushParam(ids)}::text[])`);
        return true;
      }
    }
    return false;
  };

  const pushLowerEqOrIn = (sqlExpr: string, v: any): boolean => {
    if (typeof v === 'string') {
      clauses.push(`${sqlExpr} = LOWER(${pushParam(v)})`);
      return true;
    }
    const lit = extractExactCaseInsensitiveLiteral(v);
    if (lit !== null) {
      clauses.push(`${sqlExpr} = LOWER(${pushParam(lit)})`);
      return true;
    }
    if (v && typeof v === 'object' && Array.isArray((v as any).$in)) {
      const lits = (v as any).$in.map((x: any) => (typeof x === 'string' ? x : extractExactCaseInsensitiveLiteral(x)));
      if (lits.length > 0 && lits.every((x: any) => x !== null)) {
        clauses.push(`${sqlExpr} = ANY(${pushParam(lits.map((x: string) => x.toLowerCase()))}::text[])`);
        return true;
      }
    }
    return false;
  };

  for (const [k, v] of Object.entries(f)) {
    if (v === undefined) continue;

    if (k === '$or' && Array.isArray(v) && v.length > 0) {
      const savedLen = params.length;
      const subSqls: string[] = [];
      let allOrPushed = true;
      for (const sub of v) {
        const subRes = buildClauseFromObject(coreTable, collectionName, sub, params, auxSpec);
        if (!subRes.fullyPushed || subRes.clauses.length === 0) {
          allOrPushed = false;
          break;
        }
        subSqls.push(subRes.clauses.length === 1 ? subRes.clauses[0] : `(${subRes.clauses.join(' AND ')})`);
      }
      if (allOrPushed && subSqls.length > 0) {
        clauses.push(`(${subSqls.join(' OR ')})`);
        continue;
      }
      params.length = savedLen;
      fullyPushed = false;
      continue;
    }

    if (k === '$and' && Array.isArray(v) && v.length > 0) {
      for (const sub of v) {
        const subRes = buildClauseFromObject(coreTable, collectionName, sub, params, auxSpec);
        clauses.push(...subRes.clauses);
        if (!subRes.fullyPushed) fullyPushed = false;
      }
      continue;
    }

    if (k === '_id') {
      const idStr = extractIdStr(v);
      const idCol = coreTable || auxSpec ? 'id' : 'doc_id';
      if (idStr) {
        clauses.push(`${idCol} = ${pushParam(idStr)}`);
        continue;
      }
      if (v && typeof v === 'object' && Array.isArray((v as any).$in)) {
        const ids = (v as any).$in.map(extractIdStr).filter(Boolean) as string[];
        if (ids.length === (v as any).$in.length && ids.length > 0) {
          clauses.push(`${idCol} = ANY(${pushParam(ids)}::text[])`);
          continue;
        }
      }
      fullyPushed = false;
      continue;
    }

    if (k.startsWith('$') || k.includes('.')) {
      fullyPushed = false;
      continue;
    }

    if (!coreTable && auxSpec && tryPushAuxColumnFilter(auxSpec, k, v, params, clauses)) {
      continue;
    }

    if ((coreTable === 'shipments' || coreTable === 'warehouse_receipts') && k === 'receipt') {
      if (pushLowerEqOrIn('LOWER(receipt)', v)) continue;
      fullyPushed = false;
      continue;
    }

    if ((coreTable === 'shipments' || coreTable === 'containers') && k === 'container') {
      if (pushLowerEqOrIn('LOWER(container)', v)) continue;
      fullyPushed = false;
      continue;
    }

    if ((coreTable === 'shipments' || coreTable === 'containers') && k === 'containerNumber') {
      if (pushLowerEqOrIn('LOWER(container_number)', v)) continue;
      fullyPushed = false;
      continue;
    }

    if ((coreTable === 'shipments' || coreTable === 'warehouse_receipts') && k === 'mainMarka') {
      if (pushLowerEqOrIn('LOWER(main_marka)', v)) continue;
      fullyPushed = false;
      continue;
    }

    if ((coreTable === 'shipments' || coreTable === 'warehouse_receipts') && k === 'subMarka') {
      if (pushLowerEqOrIn('LOWER(sub_marka)', v)) continue;
      fullyPushed = false;
      continue;
    }

    if ((coreTable === 'shipments' || coreTable === 'warehouse_receipts') && k === 'party') {
      if (pushLowerEqOrIn("LOWER(COALESCE(raw_doc->>'party',''))", v)) continue;
      fullyPushed = false;
      continue;
    }

    if ((coreTable === 'shipments' || coreTable === 'containers') && k === 'shippingLine') {
      if (pushLowerEqOrIn('LOWER(shipping_line)', v)) continue;
      fullyPushed = false;
      continue;
    }

    if ((coreTable === 'shipments' || coreTable === 'warehouse_receipts') && k === 'warehouseEntry') {
      if (pushLowerEqOrIn("LOWER(COALESCE(raw_doc->>'warehouseEntry',''))", v)) continue;
      fullyPushed = false;
      continue;
    }

    if (coreTable === 'users' && k === 'username') {
      if (pushLowerEqOrIn('LOWER(username)', v)) continue;
      fullyPushed = false;
      continue;
    }

    if (coreTable === 'bills' && k === 'billNumber' && typeof v === 'string') {
      clauses.push(`bill_number = ${pushParam(v)}`);
      continue;
    }

    if (coreTable === 'bills' && k === 'containerNumber' && typeof v === 'string') {
      clauses.push(`container_number = ${pushParam(v)}`);
      continue;
    }

    if (coreTable === 'receipt_trackings' && k === 'token' && typeof v === 'string') {
      clauses.push(`token = ${pushParam(v)}`);
      continue;
    }

    if ((coreTable === 'accounting_receipt_mappings' || coreTable === 'accounting_vouchers') && k === 'ledgerId') {
      if (pushIdColEqOrIn('ledger_id', v)) continue;
      fullyPushed = false;
      continue;
    }

    if (coreTable === 'shipments' && k === 'receiptId') {
      if (pushIdColEqOrIn('receipt_id', v)) continue;
      fullyPushed = false;
      continue;
    }

    if (coreTable === 'warehouse_receipts' && k === 'quantity') {
      if (typeof v === 'number' && Number.isFinite(v)) {
        clauses.push(`quantity = ${pushParam(v)}`);
        continue;
      }
      if (v && typeof v === 'object' && !Array.isArray(v)) {
        const ops: Array<[string, string]> = [
          ['$gt', '>'],
          ['$gte', '>='],
          ['$lt', '<'],
          ['$lte', '<='],
        ];
        const vKeys = Object.keys(v);
        if (
          vKeys.length > 0 &&
          vKeys.every((vk) => ops.some(([m]) => m === vk) && typeof (v as any)[vk] === 'number' && Number.isFinite((v as any)[vk]))
        ) {
          for (const [m, sqlOp] of ops) {
            if ((v as any)[m] !== undefined) {
              clauses.push(`quantity ${sqlOp} ${pushParam((v as any)[m])}`);
            }
          }
          continue;
        }
      }
    }

    if (coreTable === 'warehouse_receipts' && k === 'date') {
      if (typeof v === 'string') {
        clauses.push(`date = ${pushParam(v)}`);
        continue;
      }
      if (v && typeof v === 'object' && !Array.isArray(v)) {
        const ops: Array<[string, string]> = [
          ['$gt', '>'],
          ['$gte', '>='],
          ['$lt', '<'],
          ['$lte', '<='],
        ];
        const vKeys = Object.keys(v);
        if (
          vKeys.length > 0 &&
          vKeys.every((vk) => ops.some(([m]) => m === vk) && typeof (v as any)[vk] === 'string')
        ) {
          for (const [m, sqlOp] of ops) {
            if ((v as any)[m] !== undefined) {
              clauses.push(`date ${sqlOp} ${pushParam((v as any)[m])}`);
            }
          }
          continue;
        }
      }
    }

    if (k === 'createdAt' || k === 'updatedAt' || (coreTable === 'warehouse_receipts' && k === 'uploadedAt')) {
      const tsCol = k === 'createdAt' ? 'created_at' : k === 'updatedAt' ? 'updated_at' : 'uploaded_at';
      const exactDt = toDateOrNull(v);
      if (exactDt) {
        clauses.push(`${tsCol} = ${pushParam(exactDt)}`);
        continue;
      }
      if (v && typeof v === 'object' && !Array.isArray(v)) {
        const ops: Array<[string, string]> = [
          ['$gt', '>'],
          ['$gte', '>='],
          ['$lt', '<'],
          ['$lte', '<='],
        ];
        const vKeys = Object.keys(v);
        const parsedOps: Array<[string, Date]> = [];
        let ok = vKeys.length > 0;
        for (const vk of vKeys) {
          const sqlOp = ops.find(([m]) => m === vk)?.[1];
          const dt = sqlOp ? toDateOrNull((v as any)[vk]) : null;
          if (!sqlOp || !dt) {
            ok = false;
            break;
          }
          parsedOps.push([sqlOp, dt]);
        }
        if (ok) {
          for (const [sqlOp, dt] of parsedOps) {
            clauses.push(`${tsCol} ${sqlOp} ${pushParam(dt)}`);
          }
          continue;
        }
      }
      fullyPushed = false;
      continue;
    }

    if ((coreTable === 'shipments' || coreTable === 'warehouse_receipts') && k === 'warehouse') {
      if (pushLowerEqOrIn('LOWER(warehouse)', v)) continue;
      fullyPushed = false;
      continue;
    }

    if (
      (coreTable === 'shipments' || coreTable === 'warehouse_receipts' || coreTable === 'containers') &&
      k === 'isDelivered' &&
      v === true
    ) {
      clauses.push(`is_delivered = TRUE`);
      continue;
    }

    // Generic GIN JSONB pushdown for exact string or boolean values (and $in arrays of strings)
    if (k !== 'createdAt' && k !== 'updatedAt' && (typeof v === 'string' || typeof v === 'boolean')) {
      const pScalar = pushParam(JSON.stringify({ [k]: v }));
      const pArr = pushParam(JSON.stringify({ [k]: [v] }));
      clauses.push(`(raw_doc @> ${pScalar}::jsonb OR raw_doc @> ${pArr}::jsonb)`);
      continue;
    }

    if (
      k !== 'createdAt' &&
      k !== 'updatedAt' &&
      v &&
      typeof v === 'object' &&
      Array.isArray((v as any).$in) &&
      (v as any).$in.length > 0 &&
      (v as any).$in.length <= 25 &&
      (v as any).$in.every((x: any) => typeof x === 'string')
    ) {
      const arr = (v as any).$in as string[];
      const orParts = arr.map((item) => {
        const pS = pushParam(JSON.stringify({ [k]: item }));
        return `raw_doc @> ${pS}::jsonb`;
      });
      clauses.push(`(${orParts.join(' OR ')})`);
      continue;
    }

    fullyPushed = false;
  }

  return { clauses, fullyPushed };
}

export function buildSqlPushdown(collectionName: string, filter: any): SqlPushdownPlan {
  const coreTable = resolveCoreTable(collectionName);
  const auxSpec = coreTable ? null : getAuxSpec(collectionName);
  const table = coreTable || auxSpec?.table || 'mongo_aux_docs';
  const clauses: string[] = [];
  const params: any[] = [];
  const pushParam = (v: any) => {
    params.push(v);
    return `$${params.length}`;
  };

  if (!coreTable && !auxSpec) {
    clauses.push(`collection_name = ${pushParam(collectionName)}`);
  }

  const res = buildClauseFromObject(coreTable, collectionName, filter, params, auxSpec);
  clauses.push(...res.clauses);

  return {
    table,
    whereSql: clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '',
    params,
    fullyPushed: res.fullyPushed,
  };
}

export function getSqlOrderByDescCol(collectionName: string, sortSpec: any): string | null {
  if (!sortSpec) return null;
  let field: string | null = null;
  if (typeof sortSpec === 'string') {
    const s = sortSpec.trim();
    if (s.startsWith('-') && !s.includes(' ')) field = s.slice(1);
  } else if (typeof sortSpec === 'object') {
    const entries = Object.entries(sortSpec);
    if (entries.length === 1 && (entries[0][1] === -1 || entries[0][1] === 'desc' || entries[0][1] === 'descending')) {
      field = entries[0][0];
    }
  }
  if (!field) return null;
  if (field === 'createdAt' || field === '_id') return 'created_at';
  if (field === 'updatedAt') return 'updated_at';
  const coreTable = resolveCoreTable(collectionName);
  if (field === 'uploadedAt' && coreTable === 'warehouse_receipts') return 'uploaded_at';
  if (!coreTable) {
    const auxSpec = getAuxSpec(collectionName);
    if (auxSpec) return getAuxOrderByDescCol(auxSpec, sortSpec);
  }
  return null;
}

export function isSimpleCreatedAtDescSort(sortSpec: any): boolean {
  return getSqlOrderByDescCol('shipments', sortSpec) === 'created_at';
}

async function fetchCandidatesFromPg(
  collectionName: string,
  filter: any,
  opts?: { sortSpec?: any; limitNum?: number | null; skipNum?: number }
): Promise<any[]> {
  await ensurePgSchema();
  const plan = buildSqlPushdown(collectionName, filter);
  let tailSql = '';
  const params = [...plan.params];
  const orderCol = opts ? getSqlOrderByDescCol(collectionName, opts.sortSpec) : null;

  if (plan.fullyPushed && opts && orderCol && opts.limitNum !== null && opts.limitNum !== undefined && opts.limitNum >= 0) {
    tailSql += ` ORDER BY ${orderCol} DESC NULLS LAST LIMIT $${params.length + 1}`;
    params.push(opts.limitNum);
    if (opts.skipNum && opts.skipNum > 0) {
      tailSql += ` OFFSET $${params.length + 1}`;
      params.push(opts.skipNum);
    }
  } else if (!resolveCoreTable(collectionName) && !opts?.sortSpec) {
    tailSql = ` ORDER BY created_at DESC`;
  }

  const { rows } = await pgQuery<{ raw_doc: any }>(`SELECT raw_doc FROM ${plan.table} ${plan.whereSql}${tailSql}`, params);
  return rows.map((r) => r.raw_doc);
}

async function deleteIdsFromPg(collectionName: string, ids: string[]): Promise<number> {
  if (ids.length === 0) return 0;
  await ensurePgSchema();
  const coreTable = resolveCoreTable(collectionName);
  const targetTable = coreTable || getTableForCollection(collectionName);
  if (!targetTable) {
    const res = await pgQuery(
      `DELETE FROM mongo_aux_docs WHERE collection_name = $1 AND doc_id = ANY($2::text[])`,
      [collectionName, ids]
    );
    return res.rowCount || 0;
  }
  const res = await pgQuery(`DELETE FROM ${targetTable} WHERE id = ANY($1::text[])`, [ids]);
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
  private collectionName: string;
  private filter: any;
  private single: boolean;
  private sortSpec: any = null;
  private selectSpec: any = null;
  private limitNum: number | null = null;
  private skipNum = 0;
  private isLean = false;

  constructor(
    collectionName: string,
    filter: any,
    single: boolean,
    projection?: any
  ) {
    this.collectionName = collectionName;
    this.filter = filter;
    this.single = single;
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
  allowDiskUse(_flag?: boolean) {
    return this;
  }
  project(s: any) {
    this.selectSpec = s;
    return this;
  }
  maxTimeMS(_ms?: number) {
    return this;
  }
  batchSize(_n?: number) {
    return this;
  }
  async countDocuments() {
    const plan = buildSqlPushdown(this.collectionName, this.filter);
    if (plan.fullyPushed) {
      const { rows } = await pgQuery<{ cnt: number }>(
        `SELECT COUNT(*)::int AS cnt FROM ${plan.table} ${plan.whereSql}`,
        plan.params
      );
      return rows[0]?.cnt ?? 0;
    }
    const candidates = await fetchCandidatesFromPg(this.collectionName, this.filter);
    return candidates.filter((d) => matchesFilter(d, this.filter)).length;
  }
  toArray() {
    return this.exec();
  }

  async exec(): Promise<R> {
    const plan = buildSqlPushdown(this.collectionName, this.filter);
    const usedSqlSortLimit =
      plan.fullyPushed &&
      getSqlOrderByDescCol(this.collectionName, this.sortSpec) !== null &&
      this.limitNum !== null &&
      this.limitNum >= 0;

    const candidates = await fetchCandidatesFromPg(this.collectionName, this.filter, {
      sortSpec: this.sortSpec,
      limitNum: this.limitNum,
      skipNum: this.skipNum,
    });

    let matched = plan.fullyPushed ? candidates : candidates.filter((d) => matchesFilter(d, this.filter));
    if (!usedSqlSortLimit) {
      if (this.sortSpec) matched = applySort(matched, this.sortSpec);
      if (this.skipNum > 0) matched = matched.slice(this.skipNum);
      if (this.limitNum !== null && this.limitNum >= 0) matched = matched.slice(0, this.limitNum);
    }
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

  catch<TResult = never>(
    onrejected?: ((reason: any) => TResult | PromiseLike<TResult>) | null
  ): Promise<R | TResult> {
    return this.exec().catch(onrejected);
  }

  finally(onfinally?: (() => void) | null): Promise<R> {
    return this.exec().finally(onfinally);
  }
}

class PgActionChain<R = any> implements PromiseLike<R> {
  private runner: (opts: { lean?: boolean; selectSpec?: any }) => Promise<R>;
  private opts: { lean?: boolean; selectSpec?: any } = {};
  private promise: Promise<R> | null = null;

  constructor(runner: (opts: { lean?: boolean; selectSpec?: any }) => Promise<R>) {
    this.runner = runner;
  }

  lean(flag?: boolean) {
    this.opts.lean = flag !== false;
    return this;
  }

  select(spec: any) {
    this.opts.selectSpec = spec;
    return this;
  }

  sort(_spec?: any) {
    return this;
  }

  populate(_arg?: any) {
    return this;
  }

  allowDiskUse(_flag?: boolean) {
    return this;
  }

  collation(_arg?: any) {
    return this;
  }

  exec(): Promise<R> {
    if (!this.promise) {
      this.promise = this.runner(this.opts);
    }
    return this.promise;
  }

  then<TResult1 = R, TResult2 = never>(
    onfulfilled?: ((value: R) => TResult1 | PromiseLike<TResult1>) | null,
    onrejected?: ((reason: any) => TResult2 | PromiseLike<TResult2>) | null
  ): Promise<TResult1 | TResult2> {
    return this.exec().then(onfulfilled, onrejected);
  }

  catch<TResult = never>(
    onrejected?: ((reason: any) => TResult | PromiseLike<TResult>) | null
  ): Promise<R | TResult> {
    return this.exec().catch(onrejected);
  }

  finally(onfinally?: (() => void) | null): Promise<R> {
    return this.exec().finally(onfinally);
  }
}

const REMOVE_SENTINEL = Symbol('REMOVE_SENTINEL');

function evalAggExpr(doc: any, expr: any): any {
  if (expr === '$$REMOVE') return REMOVE_SENTINEL;
  if (typeof expr === 'string') {
    if (expr.startsWith('$$')) return undefined;
    if (expr.startsWith('$')) return getByPath(doc, expr.slice(1));
    return expr;
  }
  if (expr === null || typeof expr !== 'object' || expr instanceof Date || typeof expr.toHexString === 'function') {
    return expr;
  }
  if (Array.isArray(expr)) {
    return expr.map((x) => evalAggExpr(doc, x));
  }

  const keys = Object.keys(expr);
  if (keys.length === 1 && keys[0].startsWith('$')) {
    const op = keys[0];
    const arg = expr[op];
    switch (op) {
      case '$ifNull': {
        const arr = Array.isArray(arg) ? arg : [];
        for (const item of arr) {
          const val = evalAggExpr(doc, item);
          if (val !== null && val !== undefined) return val;
        }
        return null;
      }
      case '$cond': {
        const ifPart = Array.isArray(arg) ? arg[0] : arg?.if;
        const thenPart = Array.isArray(arg) ? arg[1] : arg?.then;
        const elsePart = Array.isArray(arg) ? arg[2] : arg?.else;
        return evalAggExpr(doc, ifPart) ? evalAggExpr(doc, thenPart) : evalAggExpr(doc, elsePart);
      }
      case '$and':
        return Array.isArray(arg) && arg.every((x) => Boolean(evalAggExpr(doc, x)));
      case '$or':
        return Array.isArray(arg) && arg.some((x) => Boolean(evalAggExpr(doc, x)));
      case '$not': {
        const inner = Array.isArray(arg) ? arg[0] : arg;
        return !Boolean(evalAggExpr(doc, inner));
      }
      case '$eq':
        return eqVal(evalAggExpr(doc, arg[0]), evalAggExpr(doc, arg[1]));
      case '$ne':
        return !eqVal(evalAggExpr(doc, arg[0]), evalAggExpr(doc, arg[1]));
      case '$gt': {
        const c = cmpOrdered(evalAggExpr(doc, arg[0]), evalAggExpr(doc, arg[1]));
        return c !== null && c > 0;
      }
      case '$gte': {
        const c = cmpOrdered(evalAggExpr(doc, arg[0]), evalAggExpr(doc, arg[1]));
        return c !== null && c >= 0;
      }
      case '$lt': {
        const c = cmpOrdered(evalAggExpr(doc, arg[0]), evalAggExpr(doc, arg[1]));
        return c !== null && c < 0;
      }
      case '$lte': {
        const c = cmpOrdered(evalAggExpr(doc, arg[0]), evalAggExpr(doc, arg[1]));
        return c !== null && c <= 0;
      }
      case '$toDouble': {
        const v = evalAggExpr(doc, arg);
        const n = parseFloat(String(v ?? '0').replace(/[^\d.-]/g, ''));
        return Number.isFinite(n) ? n : 0;
      }
      case '$toInt': {
        const v = evalAggExpr(doc, arg);
        const n = parseInt(String(v ?? '0'), 10);
        return Number.isFinite(n) ? n : 0;
      }
      case '$toString': {
        const v = evalAggExpr(doc, arg);
        return v === null || v === undefined ? '' : String(v);
      }
      case '$toUpper':
        return String(evalAggExpr(doc, arg) ?? '').toUpperCase();
      case '$toLower':
        return String(evalAggExpr(doc, arg) ?? '').toLowerCase();
      case '$trim': {
        const raw = typeof arg === 'object' && arg?.input !== undefined ? evalAggExpr(doc, arg.input) : evalAggExpr(doc, arg);
        return String(raw ?? '').trim();
      }
      case '$convert': {
        const raw = evalAggExpr(doc, arg?.input);
        if (raw === null || raw === undefined || raw === '') {
          return arg?.onNull !== undefined ? evalAggExpr(doc, arg.onNull) : null;
        }
        if (arg?.to === 'double' || arg?.to === 'decimal' || arg?.to === 'int') {
          const n = Number(String(raw).replace(/[^\d.-]/g, ''));
          if (Number.isFinite(n)) return arg.to === 'int' ? Math.trunc(n) : n;
          return arg?.onError !== undefined ? evalAggExpr(doc, arg.onError) : null;
        }
        if (arg?.to === 'string') return String(raw);
        return raw;
      }
      default:
        return undefined;
    }
  }

  const out: Record<string, any> = {};
  for (const [k, v] of Object.entries(expr)) {
    const val = evalAggExpr(doc, v);
    if (val !== REMOVE_SENTINEL) out[k] = val;
  }
  return out;
}

function runAggregate(docs: any[], pipeline: any[], firstMatchAlreadyApplied = false): any[] {
  let rows = [...docs];
  for (let idx = 0; idx < pipeline.length; idx++) {
    const stage = pipeline[idx];
    if (stage.$match) {
      if (idx === 0 && firstMatchAlreadyApplied) continue;
      rows = rows.filter((d) => matchesFilter(d, stage.$match));
    } else if (stage.$addFields || stage.$set) {
      const spec = stage.$addFields || stage.$set;
      rows = rows.map((r) => {
        const next = { ...r };
        for (const [k, expr] of Object.entries(spec)) {
          const val = evalAggExpr(next, expr);
          if (val !== REMOVE_SENTINEL) setByPath(next, k, val);
        }
        return next;
      });
    } else if (stage.$unwind) {
      const path =
        typeof stage.$unwind === 'string'
          ? stage.$unwind.replace(/^\$/, '')
          : stage.$unwind.path?.replace(/^\$/, '');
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
        const keyVal = idExpr === null ? null : evalAggExpr(r, idExpr);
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
            } else {
              row[field] = g.items.reduce((s, it) => s + (Number(evalAggExpr(it, accObj.$sum)) || 0), 0);
            }
          } else if (accObj.$avg !== undefined) {
            const vals = g.items.map((it) => Number(evalAggExpr(it, accObj.$avg))).filter((n) => !isNaN(n));
            row[field] = vals.length ? vals.reduce((a, b) => a + b, 0) / vals.length : 0;
          } else if (accObj.$max !== undefined) {
            row[field] = g.items.reduce((m, it) => {
              const v = evalAggExpr(it, accObj.$max);
              if (v === undefined || v === null) return m;
              if (m === null) return v;
              const c = cmpOrdered(v, m);
              return c !== null && c > 0 ? v : m;
            }, null as any);
          } else if (accObj.$min !== undefined) {
            row[field] = g.items.reduce((m, it) => {
              const v = evalAggExpr(it, accObj.$min);
              if (v === undefined || v === null) return m;
              if (m === null) return v;
              const c = cmpOrdered(v, m);
              return c !== null && c < 0 ? v : m;
            }, null as any);
          } else if (accObj.$first !== undefined) {
            row[field] = evalAggExpr(g.items[0], accObj.$first);
          } else if (accObj.$last !== undefined) {
            row[field] = evalAggExpr(g.items[g.items.length - 1], accObj.$last);
          } else if (accObj.$push !== undefined) {
            const arr: any[] = [];
            for (const it of g.items) {
              const val = evalAggExpr(it, accObj.$push);
              if (val !== REMOVE_SENTINEL) arr.push(val);
            }
            row[field] = arr;
          } else if (accObj.$addToSet !== undefined) {
            const setVals: any[] = [];
            const seen = new Set<string>();
            for (const it of g.items) {
              const val = evalAggExpr(it, accObj.$addToSet);
              if (val === REMOVE_SENTINEL || val === undefined) continue;
              const k = JSON.stringify(val);
              if (!seen.has(k)) {
                seen.add(k);
                setVals.push(val);
              }
            }
            row[field] = setVals;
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
      const spec = stage.$project;
      const hasComplexExpr = Object.values(spec).some(
        (v) => (typeof v === 'string' && v.startsWith('$')) || (v && typeof v === 'object')
      );
      if (!hasComplexExpr) {
        rows = rows.map((r) => applySelect(r, spec));
      } else {
        rows = rows.map((r) => {
          const out: Record<string, any> = {};
          if (spec._id !== 0 && r._id !== undefined) out._id = r._id;
          for (const [k, v] of Object.entries(spec)) {
            if (v === 0) continue;
            if (v === 1) {
              const val = getByPath(r, k);
              if (val !== undefined) setByPath(out, k, val);
            } else {
              const val = evalAggExpr(r, v);
              if (val !== REMOVE_SENTINEL) setByPath(out, k, val);
            }
          }
          return out;
        });
      }
    } else if (stage.$count) {
      rows = [{ [stage.$count]: rows.length }];
    }
  }
  return rows;
}

const DISTINCT_SQL_COLUMN_MAP: Partial<Record<CoreTableName, Record<string, string>>> = {
  shipments: {
    container: 'container',
    receipt: 'receipt',
    warehouse: 'warehouse',
    mainMarka: 'main_marka',
    subMarka: 'sub_marka',
    party: 'party',
    shippingLine: 'shipping_line',
  },
  warehouse_receipts: {
    receipt: 'receipt',
    warehouse: 'warehouse',
    date: 'date',
    mainMarka: 'main_marka',
    subMarka: 'sub_marka',
    party: 'party',
  },
  containers: {
    container: 'container',
    shippingLine: 'shipping_line',
  },
};

export function getPgCollection(collectionNameRaw: string) {
  const collectionName = collectionNameRaw.toLowerCase();
  const staticOps = {
    collectionName,
    find(filter: any = {}, opts?: any) {
      return new PgQueryBuilder(collectionName, filter, false, opts?.projection).lean(true);
    },
    async findOne(filter: any = {}, opts?: any) {
      return new PgQueryBuilder(collectionName, filter, true, opts?.projection).lean(true).exec();
    },
    async countDocuments(filter: any = {}) {
      await ensurePgSchema();
      const plan = buildSqlPushdown(collectionName, filter);
      if (plan.fullyPushed) {
        const { rows } = await pgQuery<{ cnt: number }>(
          `SELECT COUNT(*)::int AS cnt FROM ${plan.table} ${plan.whereSql}`,
          plan.params
        );
        return rows[0]?.cnt ?? 0;
      }
      const candidates = await fetchCandidatesFromPg(collectionName, filter);
      return candidates.filter((d) => matchesFilter(d, filter)).length;
    },
    async insertOne(doc: any) {
      const created = await upsertDocToPg(collectionName, doc);
      return { acknowledged: true, insertedId: created._id };
    },
    async insertMany(docs: any[]) {
      const inserted = await batchUpsertDocsToPg(collectionName, docs);
      return { acknowledged: true, insertedCount: inserted.length };
    },
    async updateOne(filter: any, update: any, opts: any = {}) {
      const candidates = await fetchCandidatesFromPg(collectionName, filter);
      const target = candidates.find((d) => matchesFilter(d, filter));
      if (!target) {
        if (opts.upsert) {
          const base = buildInsertBaseFromFilter(filter);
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
      const updatedDocs = matched.map((target) => applyUpdate(target, update, false));
      await batchUpsertDocsToPg(collectionName, updatedDocs);
      return { acknowledged: true, matchedCount: matched.length, modifiedCount: matched.length };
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
    async estimatedDocumentCount() {
      return staticOps.countDocuments({});
    },
    async count(filter: any = {}) {
      return staticOps.countDocuments(filter);
    },
    aggregate(pipeline: any[]) {
      return new PgActionChain(async () => {
        const firstMatch = Array.isArray(pipeline) && pipeline[0]?.$match ? pipeline[0].$match : {};
        const plan = buildSqlPushdown(collectionName, firstMatch);
        const candidates = await fetchCandidatesFromPg(collectionName, firstMatch);
        const preFiltered =
          Object.keys(firstMatch).length > 0 ? candidates.filter((d) => matchesFilter(d, firstMatch)) : candidates;
        return runAggregate(preFiltered, pipeline, Object.keys(firstMatch).length > 0 || plan.fullyPushed);
      });
    },
    async dropIndex(_name?: any) {
      return { ok: 1 };
    },
    async dropIndexes() {
      return { ok: 1 };
    },
    async createIndex(_spec?: any, _opts?: any) {
      return 'pg_managed_index';
    },
    async createIndexes(_specs?: any) {
      return ['pg_managed_index'];
    },
    async ensureIndex(_spec?: any, _opts?: any) {
      return 'pg_managed_index';
    },
    async indexes() {
      return [];
    },
    listIndexes() {
      return {
        toArray: async () => [],
      };
    },
  };
  return staticOps;
}

export function createPgAwareModel<T = any>(mongooseModel: Model<T>, explicitCollectionName?: string): Model<T> {
  const collectionName = (explicitCollectionName || mongooseModel.collection?.collectionName || '').toLowerCase();
  const pgCol = getPgCollection(collectionName);

  function PgModelConstructor(this: any, data: any) {
    if (!isPostgresEnabled()) {
      return new (mongooseModel as any)(data);
    }
    return wrapDocInstance(collectionName, { ...data, _id: extractIdStr(data?._id) || genId() });
  }

  const staticMethods: Record<string, any> = {
    find(filter: any = {}, projection?: any) {
      return new PgQueryBuilder(collectionName, filter, false, projection);
    },
    findOne(filter: any = {}, projection?: any) {
      return new PgQueryBuilder(collectionName, filter, true, projection);
    },
    findById(id: any, projection?: any) {
      const idStr = extractIdStr(id);
      if (!idStr) {
        return new PgQueryBuilder(collectionName, { _id: '__invalid_null_id__' }, true, projection);
      }
      return new PgQueryBuilder(collectionName, { _id: idStr }, true, projection);
    },
    async countDocuments(filter: any = {}) {
      return pgCol.countDocuments(filter);
    },
    async estimatedDocumentCount() {
      return pgCol.countDocuments({});
    },
    async distinct(field: string, filter: any = {}) {
      await ensurePgSchema();
      const coreTable = resolveCoreTable(collectionName);
      const auxSpec = coreTable ? null : getAuxSpec(collectionName);
      const targetTable = coreTable || auxSpec?.table;
      const coreDistinctCol = coreTable ? DISTINCT_SQL_COLUMN_MAP[coreTable]?.[field] : undefined;
      const auxDistinct = !coreTable && auxSpec ? getAuxDistinctCol(auxSpec, field) : null;
      const sqlCol = coreDistinctCol || auxDistinct?.col;
      const checkNonEmpty = coreDistinctCol ? true : Boolean(auxDistinct?.isText);
      if (targetTable && sqlCol) {
        const plan = buildSqlPushdown(collectionName, filter);
        if (plan.fullyPushed) {
          const nonEmptyCond = checkNonEmpty
            ? `${sqlCol} IS NOT NULL AND ${sqlCol} <> ''`
            : `${sqlCol} IS NOT NULL`;
          const extraWhere = plan.whereSql ? `${plan.whereSql} AND ${nonEmptyCond}` : `WHERE ${nonEmptyCond}`;
          const { rows } = await pgQuery<{ val: any }>(
            `SELECT DISTINCT ${sqlCol} AS val FROM ${targetTable} ${extraWhere}`,
            plan.params
          );
          return rows.map((r) => r.val);
        }
      }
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
        const inserted = await batchUpsertDocsToPg(collectionName, docOrDocs);
        return inserted.map((d) => wrapDocInstance(collectionName, d));
      }
      return wrapDocInstance(collectionName, await upsertDocToPg(collectionName, docOrDocs));
    },
    async insertMany(docs: any[]) {
      const inserted = await batchUpsertDocsToPg(collectionName, docs);
      return inserted.map((d) => wrapDocInstance(collectionName, d));
    },
    async updateOne(filter: any, update: any, opts: any = {}) {
      return pgCol.updateOne(filter, update, opts);
    },
    async updateMany(filter: any, update: any) {
      return pgCol.updateMany(filter, update);
    },
    findOneAndUpdate(filter: any, update: any, opts: any = {}) {
      return new PgActionChain(async (chainOpts) => {
        const isLean = Boolean(opts.lean || chainOpts.lean);
        const selSpec = chainOpts.selectSpec || opts.projection;
        const candidates = await fetchCandidatesFromPg(collectionName, filter);
        const target = candidates.find((d) => matchesFilter(d, filter));
        if (!target) {
          if (opts.upsert) {
            const base = buildInsertBaseFromFilter(filter);
            const inserted = await upsertDocToPg(collectionName, applyUpdate(base, update, true));
            const outDoc = selSpec ? applySelect(inserted, selSpec) : inserted;
            return isLean ? outDoc : wrapDocInstance(collectionName, outDoc);
          }
          return null;
        }
        const updated = await upsertDocToPg(collectionName, applyUpdate(target, update, false));
        const res = opts.new !== false ? updated : target;
        const outDoc = selSpec ? applySelect(res, selSpec) : res;
        return isLean ? outDoc : wrapDocInstance(collectionName, outDoc);
      });
    },
    findByIdAndUpdate(id: any, update: any, opts: any = {}) {
      const idStr = extractIdStr(id);
      if (!idStr) return new PgActionChain(async () => null);
      return staticMethods.findOneAndUpdate({ _id: idStr }, update, opts);
    },
    async deleteOne(filter: any) {
      return pgCol.deleteOne(filter);
    },
    async deleteMany(filter: any = {}) {
      return pgCol.deleteMany(filter);
    },
    findOneAndDelete(filter: any) {
      return new PgActionChain(async (chainOpts) => {
        const candidates = await fetchCandidatesFromPg(collectionName, filter);
        const target = candidates.find((d) => matchesFilter(d, filter));
        if (!target) return null;
        await deleteIdsFromPg(collectionName, [String(target._id)]);
        const outDoc = chainOpts.selectSpec ? applySelect(target, chainOpts.selectSpec) : target;
        return chainOpts.lean ? outDoc : wrapDocInstance(collectionName, outDoc);
      });
    },
    findByIdAndDelete(id: any) {
      const idStr = extractIdStr(id);
      if (!idStr) return new PgActionChain(async () => null);
      return staticMethods.findOneAndDelete({ _id: idStr });
    },
    async syncIndexes() {
      return [];
    },
    async createIndexes() {
      return [];
    },
    aggregate(pipeline: any[]) {
      return pgCol.aggregate(pipeline);
    },
    async bulkWrite(ops: any[]) {
      let modifiedCount = 0;
      let upsertedCount = 0;
      let deletedCount = 0;
      const toInsert: any[] = [];
      for (const op of ops) {
        if (op.insertOne) {
          toInsert.push(op.insertOne.document);
        } else if (op.updateOne) {
          const r = await staticMethods.updateOne(op.updateOne.filter, op.updateOne.update, {
            upsert: op.updateOne.upsert,
          });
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
      if (toInsert.length > 0) {
        await batchUpsertDocsToPg(collectionName, toInsert);
        upsertedCount += toInsert.length;
      }
      return { acknowledged: true, modifiedCount, upsertedCount, deletedCount };
    },
  };

  return new Proxy(PgModelConstructor as any, {
    get(_target, prop, receiver) {
      if (isPostgresEnabled() && typeof prop === 'string' && prop in staticMethods) {
        return staticMethods[prop];
      }
      if (prop === 'collection') {
        return isPostgresEnabled() ? pgCol : (mongooseModel as any).collection;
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
