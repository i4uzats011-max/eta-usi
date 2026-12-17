import type * as CryptoType from 'crypto';

function getNodeCrypto(): typeof CryptoType | null {
  if (typeof window !== 'undefined') return null;
  try {
    const nodeRequire: NodeRequire = Function('return require')();
    return nodeRequire('crypto') as typeof CryptoType;
  } catch {
    return null;
  }
}

/**
 * End-to-End Application-Layer Encryption Engine (AES-256-GCM + HMAC-SHA256 Blind Indexes)
 *
 * Wire format (100% identical to Python `ml_customs/crypto_utils.py`):
 *   Strings:  enc:v1:s:<base64_iv_12b>:<base64_tag_16b>:<base64_ciphertext>
 *   JSON/Obj: enc:v1:j:<base64_iv_12b>:<base64_tag_16b>:<base64_ciphertext>
 *
 * Security guarantees:
 * - Random 96-bit (12-byte) IV per encryption call -> identical values produce different ciphertext.
 * - 128-bit GCM authentication tag -> detects any tampering in MongoDB / Redis.
 * - Master key lives ONLY in server environment (`DATA_ENCRYPTION_KEY`), NEVER in MongoDB or Git.
 * - Database provider (MongoDB Atlas / Upstash) cannot read or decode encrypted fields.
 */

export const ENC_PREFIX = 'enc:v1:';
const STRING_PREFIX = 'enc:v1:s:';
const JSON_PREFIX = 'enc:v1:j:';
const IV_LENGTH = 12;
const AUTH_TAG_LENGTH = 16;

let cachedDataKey: Buffer | null = null;
let cachedBlindKey: Buffer | null = null;
let keyWarningLogged = false;
let cachedFileKeys: { DATA_ENCRYPTION_KEY?: string; BLIND_INDEX_KEY?: string } | null | undefined = undefined;

function loadKeysFromExternalFile(): { DATA_ENCRYPTION_KEY?: string; BLIND_INDEX_KEY?: string } | null {
  if (cachedFileKeys !== undefined) return cachedFileKeys;
  if (typeof window !== 'undefined') {
    cachedFileKeys = null;
    return null;
  }

  try {
    // Dynamic server-only require so Next.js/Webpack client bundles never try to resolve 'fs'/'path'
    const nodeRequire: NodeRequire = Function('return require')();
    const fs = nodeRequire('fs') as typeof import('fs');
    const path = nodeRequire('path') as typeof import('path');

    const candidates = [
      process.env.ENCRYPTION_KEY_FILE,
      path.join(process.cwd(), 'PRIVATE_MASTER_KEY_KEEP_SAFE.key.json'),
    ].filter(Boolean) as string[];

    for (const fp of candidates) {
      if (fs.existsSync(fp)) {
        const parsed = JSON.parse(fs.readFileSync(fp, 'utf8'));
        if (parsed && (parsed.DATA_ENCRYPTION_KEY || parsed.dataEncryptionKey)) {
          cachedFileKeys = {
            DATA_ENCRYPTION_KEY: parsed.DATA_ENCRYPTION_KEY || parsed.dataEncryptionKey,
            BLIND_INDEX_KEY: parsed.BLIND_INDEX_KEY || parsed.blindIndexKey,
          };
          return cachedFileKeys;
        }
      }
    }
  } catch {
    // Ignore unreadable key file and fall back to env
  }
  cachedFileKeys = null;
  return null;
}

function decodeKeyMaterial(raw: string): Buffer {
  const trimmed = raw.trim();
  // 64 hex chars = 32 bytes (256-bit)
  if (/^[0-9a-fA-F]{64}$/.test(trimmed)) {
    return Buffer.from(trimmed, 'hex');
  }
  // Base64 32 bytes
  const b64 = Buffer.from(trimmed, 'base64');
  if (b64.length === 32) {
    return b64;
  }
  // Fallback: derive deterministic 32-byte key via SHA-256
  const crypto = getNodeCrypto();
  if (!crypto) return Buffer.alloc(32);
  return crypto.createHash('sha256').update(trimmed, 'utf8').digest();
}

export function getDataEncryptionKey(): Buffer | null {
  if (typeof window !== 'undefined') return null;
  if (cachedDataKey) return cachedDataKey;
  const raw = process.env.DATA_ENCRYPTION_KEY || loadKeysFromExternalFile()?.DATA_ENCRYPTION_KEY;
  if (!raw || !raw.trim()) {
    if (!keyWarningLogged) {
      keyWarningLogged = true;
      console.warn(
        '[E2EE] DATA_ENCRYPTION_KEY is not set in environment or key file. Encryption/decryption is bypassed.'
      );
    }
    return null;
  }
  cachedDataKey = decodeKeyMaterial(raw);
  return cachedDataKey;
}

export function getBlindIndexKey(): Buffer | null {
  if (typeof window !== 'undefined') return null;
  if (cachedBlindKey) return cachedBlindKey;
  const fileKeys = loadKeysFromExternalFile();
  const explicitBlind = process.env.BLIND_INDEX_KEY || fileKeys?.BLIND_INDEX_KEY;
  const raw = explicitBlind || process.env.DATA_ENCRYPTION_KEY || fileKeys?.DATA_ENCRYPTION_KEY;
  if (!raw || !raw.trim()) return null;
  // Domain-separate blind index key if derived from DATA_ENCRYPTION_KEY
  if (!explicitBlind) {
    const crypto = getNodeCrypto();
    if (!crypto) return null;
    cachedBlindKey = crypto
      .createHash('sha256')
      .update('blind-index-v1:')
      .update(decodeKeyMaterial(raw))
      .digest();
  } else {
    cachedBlindKey = decodeKeyMaterial(raw);
  }
  return cachedBlindKey;
}

export function isEncryptionEnabled(): boolean {
  if (process.env.DISABLE_DB_ENCRYPTION === 'true') return false;
  return getDataEncryptionKey() !== null;
}

export function resetKeyCache(): void {
  cachedDataKey = null;
  cachedBlindKey = null;
  cachedFileKeys = undefined;
  keyWarningLogged = false;
}

export function isEncryptedValue(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    (value.startsWith(STRING_PREFIX) || value.startsWith(JSON_PREFIX))
  );
}

/**
 * Encrypt a plaintext string using AES-256-GCM.
 * Idempotent: already-encrypted strings are returned as-is.
 * Empty strings, null, undefined are returned as-is.
 */
export function encryptString(plaintext: string): string {
  if (typeof plaintext !== 'string' || plaintext.length === 0) return plaintext;
  if (isEncryptedValue(plaintext)) return plaintext;

  const crypto = getNodeCrypto();
  const key = getDataEncryptionKey();
  if (!crypto || !key) return plaintext;

  const iv = crypto.randomBytes(IV_LENGTH);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv, {
    authTagLength: AUTH_TAG_LENGTH,
  });

  const encrypted = Buffer.concat([
    cipher.update(plaintext, 'utf8'),
    cipher.final(),
  ]);
  const tag = cipher.getAuthTag();

  return `${STRING_PREFIX}${iv.toString('base64')}:${tag.toString('base64')}:${encrypted.toString('base64')}`;
}

/**
 * Decrypt an `enc:v1:s:...` or `enc:v1:j:...` string.
 * Zero-downtime safe: plaintext values (legacy unencrypted rows) are returned unchanged.
 */
export function decryptString(ciphertext: string): string {
  if (typeof ciphertext !== 'string' || !isEncryptedValue(ciphertext)) {
    return ciphertext;
  }

  const crypto = getNodeCrypto();
  const key = getDataEncryptionKey();
  if (!crypto || !key) return ciphertext;

  try {
    const isJson = ciphertext.startsWith(JSON_PREFIX);
    const body = ciphertext.slice(isJson ? JSON_PREFIX.length : STRING_PREFIX.length);
    const parts = body.split(':');
    if (parts.length !== 3) return ciphertext;

    const iv = Buffer.from(parts[0], 'base64');
    const tag = Buffer.from(parts[1], 'base64');
    const data = Buffer.from(parts[2], 'base64');

    const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv, {
      authTagLength: AUTH_TAG_LENGTH,
    });
    decipher.setAuthTag(tag);

    const decrypted = Buffer.concat([decipher.update(data), decipher.final()]);
    return decrypted.toString('utf8');
  } catch (err) {
    // Do not crash app on corrupt/mismatched key; return raw ciphertext
    console.error('[E2EE] Failed to decrypt value:', (err as Error)?.message || err);
    return ciphertext;
  }
}

/**
 * Encrypt any JSON-serializable value (objects, arrays, numbers, booleans, strings).
 * Used for Mixed / Object / Array fields and Redis cache payloads.
 */
export function encryptJson(value: unknown): unknown {
  if (value === null || value === undefined) return value;
  if (typeof value === 'string') {
    if (isEncryptedValue(value)) return value;
    return encryptString(value);
  }

  const crypto = getNodeCrypto();
  const key = getDataEncryptionKey();
  if (!crypto || !key) return value;

  const serialized = JSON.stringify(value);
  const iv = crypto.randomBytes(IV_LENGTH);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv, {
    authTagLength: AUTH_TAG_LENGTH,
  });

  const encrypted = Buffer.concat([
    cipher.update(serialized, 'utf8'),
    cipher.final(),
  ]);
  const tag = cipher.getAuthTag();

  return `${JSON_PREFIX}${iv.toString('base64')}:${tag.toString('base64')}:${encrypted.toString('base64')}`;
}

/**
 * Decrypt a value encrypted with `encryptJson` or `encryptString`.
 * Returns original type (object/array/number/boolean/string).
 */
export function decryptValue<T = any>(value: T): T {
  if (typeof value !== 'string' || !isEncryptedValue(value)) {
    return value;
  }

  if (value.startsWith(STRING_PREFIX)) {
    return decryptString(value) as unknown as T;
  }

  const rawJson = decryptString(value);
  if (rawJson === value) return value; // Decryption failed or no key
  try {
    return JSON.parse(rawJson) as T;
  } catch {
    return rawJson as unknown as T;
  }
}

/**
 * Deterministic HMAC-SHA256 Blind Index for exact-match lookups on encrypted fields.
 * Normalized (trimmed + lowercased) so searches are case-insensitive.
 */
export function computeBlindIndex(value: unknown): string {
  if (value === null || value === undefined) return '';
  const normalized = String(value).trim().toLowerCase();
  if (!normalized) return '';

  const crypto = getNodeCrypto();
  const key = getBlindIndexKey();
  if (!crypto || !key) return normalized;

  return crypto
    .createHmac('sha256', key)
    .update(normalized, 'utf8')
    .digest('hex');
}

/**
 * Recursively encrypt all string values inside a plain object or array
 * (skipping MongoDB internal keys like `_id`, `__v`, and specified skipKeys).
 */
export function encryptDeep(
  obj: any,
  skipKeys: Set<string> = new Set(['_id', '__v', 'createdAt', 'updatedAt'])
): any {
  if (obj === null || obj === undefined) return obj;
  if (typeof obj === 'string') return encryptString(obj);
  if (typeof obj !== 'object') return obj;
  if (obj instanceof Date || Buffer.isBuffer(obj) || obj instanceof RegExp) return obj;
  if (obj._bsontype === 'ObjectId' || obj._bsontype === 'ObjectID') return obj;

  if (Array.isArray(obj)) {
    return obj.map((item) => encryptDeep(item, skipKeys));
  }

  const out: Record<string, any> = {};
  for (const [k, v] of Object.entries(obj)) {
    if (skipKeys.has(k) || k.endsWith('_bidx')) {
      out[k] = v;
    } else {
      out[k] = encryptDeep(v, skipKeys);
    }
  }
  return out;
}

/**
 * Recursively decrypt any `enc:v1:...` values anywhere inside an object or array.
 */
export function decryptDeep(obj: any, seen: WeakSet<object> = new WeakSet()): any {
  if (obj === null || obj === undefined) return obj;
  if (typeof obj === 'string') {
    return isEncryptedValue(obj) ? decryptValue(obj) : obj;
  }
  if (typeof obj !== 'object') return obj;
  if (obj instanceof Date || Buffer.isBuffer(obj) || obj instanceof RegExp) return obj;
  if (obj._bsontype === 'ObjectId' || obj._bsontype === 'ObjectID' || typeof obj.toHexString === 'function') {
    return obj;
  }
  if (seen.has(obj)) return obj;
  seen.add(obj);

  if (Array.isArray(obj)) {
    const arr = Array.from(obj);
    return arr.map((item) => decryptDeep(item, seen));
  }

  // Unwrap Mongoose Subdocuments cleanly so internal `$__` parent pointers never recurse infinitely
  if (typeof obj.toObject === 'function' && obj.$__) {
    const plain = obj.toObject({ depopulate: true });
    return decryptDeep(plain, seen);
  }

  for (const k of Object.keys(obj)) {
    if (k.startsWith('$') || k === '__parentArray' || k === '__index') continue;
    const v = obj[k];
    if (typeof v === 'string') {
      if (isEncryptedValue(v)) {
        obj[k] = decryptValue(v);
      }
    } else if (v && typeof v === 'object') {
      obj[k] = decryptDeep(v, seen);
    }
  }
  return obj;
}
