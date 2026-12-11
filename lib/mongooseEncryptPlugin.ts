import { Schema, Query, Document } from 'mongoose';
import {
  isEncryptionEnabled,
  isEncryptedValue,
  encryptString,
  encryptJson,
  decryptValue,
  decryptDeep,
  computeBlindIndex,
} from './cryptoEngine';

export interface MongooseEncryptPluginOptions {
  /**
   * Top-level fields to encrypt.
   * - String fields -> AES-256-GCM string (`enc:v1:s:...`)
   * - Array of strings -> each string encrypted
   * - Array of subdocuments / nested objects -> every string property inside is encrypted
   * - Mixed fields (listed in `mixedFields`) -> entire value encrypted as `enc:v1:j:...`
   */
  fields: string[];
  /**
   * Fields of type `Schema.Types.Mixed` whose entire object/array/primitive
   * value should be encrypted into a single `enc:v1:j:...` ciphertext string.
   */
  mixedFields?: string[];
  /**
   * Subset of `fields` that should also maintain a deterministic HMAC-SHA256
   * blind index field (`<field>_bidx`) for fast exact-match queries.
   */
  blindIndexFields?: string[];
}

const SKIP_SUBDOC_KEYS = new Set([
  '_id',
  'id',
  '__v',
  'createdAt',
  'updatedAt',
  'date',
  'status',
  'unit',
  'rateUnit',
]);

function encryptSubtreeStrings(val: any): any {
  if (val === null || val === undefined) return val;
  if (typeof val === 'string') {
    return encryptString(val);
  }
  if (typeof val !== 'object') return val;
  if (val instanceof Date || Buffer.isBuffer(val) || val instanceof RegExp) return val;
  if (val._bsontype === 'ObjectId' || val._bsontype === 'ObjectID') return val;

  if (Array.isArray(val)) {
    return val.map((item) => encryptSubtreeStrings(item));
  }

  // Handle Mongoose subdocuments cleanly
  const plain = typeof val.toObject === 'function' ? val.toObject({ depopulate: true }) : val;
  const out: Record<string, any> = {};
  for (const [k, v] of Object.entries(plain)) {
    if (SKIP_SUBDOC_KEYS.has(k) || k.endsWith('_bidx')) {
      out[k] = v;
    } else if (typeof v === 'string') {
      out[k] = encryptString(v);
    } else if (v && typeof v === 'object') {
      out[k] = encryptSubtreeStrings(v);
    } else {
      out[k] = v;
    }
  }
  return out;
}

function encryptFieldValue(val: any, isMixed: boolean): any {
  if (val === null || val === undefined) return val;
  if (isMixed) {
    return encryptJson(val);
  }
  if (typeof val === 'string') {
    return encryptString(val);
  }
  if (Array.isArray(val) || typeof val === 'object') {
    return encryptSubtreeStrings(val);
  }
  return val;
}

function decryptDocInPlace(doc: any, fields: Set<string>, mixedFields: Set<string>): void {
  if (!doc || typeof doc !== 'object') return;

  // Mongoose Document instance
  if (typeof doc.get === 'function' && typeof doc.set === 'function' && doc._doc) {
    const raw = doc._doc;
    for (const f of fields) {
      if (raw[f] !== undefined && raw[f] !== null) {
        if (mixedFields.has(f) && typeof raw[f] === 'string' && isEncryptedValue(raw[f])) {
          raw[f] = decryptValue(raw[f]);
        } else {
          raw[f] = decryptDeep(raw[f]);
        }
      }
    }
    for (const f of mixedFields) {
      if (raw[f] !== undefined && raw[f] !== null && typeof raw[f] === 'string' && isEncryptedValue(raw[f])) {
        raw[f] = decryptValue(raw[f]);
      }
    }
    return;
  }

  // Plain object (from `.lean()` or raw cursor)
  for (const f of fields) {
    if (doc[f] !== undefined && doc[f] !== null) {
      if (mixedFields.has(f) && typeof doc[f] === 'string' && isEncryptedValue(doc[f])) {
        doc[f] = decryptValue(doc[f]);
      } else {
        doc[f] = decryptDeep(doc[f]);
      }
    }
  }
  for (const f of mixedFields) {
    if (doc[f] !== undefined && doc[f] !== null && typeof doc[f] === 'string' && isEncryptedValue(doc[f])) {
      doc[f] = decryptValue(doc[f]);
    }
  }
}

function encryptPlainDocInPlace(
  obj: Record<string, any>,
  allFields: Set<string>,
  mixedFields: Set<string>,
  blindFields: Set<string>
): void {
  if (!obj || typeof obj !== 'object') return;

  for (const key of Object.keys(obj)) {
    const topKey = key.split('.')[0];
    if (!allFields.has(topKey) && !mixedFields.has(topKey)) continue;

    const val = obj[key];
    if (val === undefined || val === null) continue;

    // Update blind index before encrypting plaintext
    if (blindFields.has(key) && typeof val === 'string' && !isEncryptedValue(val)) {
      obj[`${key}_bidx`] = computeBlindIndex(val);
    }

    const isMixed = mixedFields.has(key);
    obj[key] = encryptFieldValue(val, isMixed);
  }
}

function encryptUpdatePayload(
  update: any,
  allFields: Set<string>,
  mixedFields: Set<string>,
  blindFields: Set<string>
): void {
  if (!update || typeof update !== 'object' || Array.isArray(update)) return;

  const hasOperators = Object.keys(update).some((k) => k.startsWith('$'));
  if (!hasOperators) {
    encryptPlainDocInPlace(update, allFields, mixedFields, blindFields);
    return;
  }

  for (const op of ['$set', '$setOnInsert']) {
    if (update[op] && typeof update[op] === 'object') {
      encryptPlainDocInPlace(update[op], allFields, mixedFields, blindFields);
    }
  }

  for (const op of ['$push', '$addToSet']) {
    if (update[op] && typeof update[op] === 'object') {
      for (const [k, v] of Object.entries(update[op])) {
        const topKey = k.split('.')[0];
        if (!allFields.has(topKey) && !mixedFields.has(topKey)) continue;
        if (v && typeof v === 'object' && Array.isArray((v as any).$each)) {
          (v as any).$each = (v as any).$each.map((item: any) =>
            encryptFieldValue(item, mixedFields.has(topKey))
          );
        } else {
          update[op][k] = encryptFieldValue(v, mixedFields.has(topKey));
        }
      }
    }
  }
}

/**
 * Mongoose Transparent End-to-End Encryption Plugin
 *
 * Automatically:
 * 1. Adds `<field>_bidx` (indexed String) for all `blindIndexFields`.
 * 2. Encrypts configured fields on `save`, `insertMany`, `findOneAndUpdate`,
 *    `updateOne`, `updateMany`, `replaceOne`.
 * 3. Decrypts configured fields on `find`, `findOne`, `findOneAndUpdate`,
 *    `findOneAndDelete`, `save`, `insertMany` — INCLUDING `.lean()` queries!
 */
export function mongooseEncryptPlugin(
  schema: Schema,
  options: MongooseEncryptPluginOptions
): void {
  const fieldList = options?.fields || [];
  const mixedList = options?.mixedFields || [];
  const blindList = options?.blindIndexFields || [];

  const allFields = new Set<string>([...fieldList, ...mixedList]);
  const mixedFields = new Set<string>(mixedList);
  const blindFields = new Set<string>(blindList);

  if (allFields.size === 0) return;

  // Register blind-index schema paths so Mongoose persists & indexes them
  if (blindFields.size > 0) {
    const bidxPaths: Record<string, any> = {};
    for (const bf of blindFields) {
      bidxPaths[`${bf}_bidx`] = { type: String, index: true, select: false };
    }
    schema.add(bidxPaths);
  }

  // ---- WRITE HOOKS ----

  schema.pre('save', function (this: Document, next) {
    if (!isEncryptionEnabled()) return next();
    try {
      const doc: any = this;
      for (const f of allFields) {
        const val = doc.get ? doc.get(f) : doc[f];
        if (val === undefined || val === null) continue;

        if (blindFields.has(f) && typeof val === 'string' && !isEncryptedValue(val)) {
          doc.set(`${f}_bidx`, computeBlindIndex(val));
        }

        const encrypted = encryptFieldValue(val, mixedFields.has(f));
        doc.set(f, encrypted);
      }
    } catch (err) {
      console.error('[E2EE] pre-save encrypt error:', err);
    }
    next();
  });

  // Decrypt in memory right after save so caller receives readable doc
  schema.post('save', function (doc: any) {
    if (!isEncryptionEnabled() || !doc) return;
    decryptDocInPlace(doc, allFields, mixedFields);
  });

  schema.pre('insertMany', function (next, docs: any[]) {
    if (!isEncryptionEnabled() || !Array.isArray(docs)) return next();
    try {
      for (const d of docs) {
        encryptPlainDocInPlace(d, allFields, mixedFields, blindFields);
      }
    } catch (err) {
      console.error('[E2EE] pre-insertMany encrypt error:', err);
    }
    next();
  });

  schema.post('insertMany', function (docs: any[]) {
    if (!isEncryptionEnabled() || !Array.isArray(docs)) return;
    for (const d of docs) {
      decryptDocInPlace(d, allFields, mixedFields);
    }
  });

  const updateHooks = [
    'findOneAndUpdate',
    'updateOne',
    'updateMany',
    'replaceOne',
  ] as const;

  for (const hook of updateHooks) {
    schema.pre(hook, function (this: Query<any, any>, next) {
      if (!isEncryptionEnabled()) return next();
      try {
        const update = this.getUpdate();
        if (update) {
          encryptUpdatePayload(update, allFields, mixedFields, blindFields);
        }
      } catch (err) {
        console.error(`[E2EE] pre-${hook} encrypt error:`, err);
      }
      next();
    });
  }

  // ---- READ HOOKS (WORKS FOR BOTH HYDRATED DOCS AND `.lean()`) ----

  schema.post('find', function (docs: any[]) {
    if (!isEncryptionEnabled() || !Array.isArray(docs)) return;
    for (const doc of docs) {
      decryptDocInPlace(doc, allFields, mixedFields);
    }
  });

  const singleReadHooks = [
    'findOne',
    'findOneAndUpdate',
    'findOneAndDelete',
  ] as const;

  for (const hook of singleReadHooks) {
    schema.post(hook, function (doc: any) {
      if (!isEncryptionEnabled() || !doc) return;
      decryptDocInPlace(doc, allFields, mixedFields);
    });
  }
}
