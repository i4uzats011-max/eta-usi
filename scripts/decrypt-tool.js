#!/usr/bin/env node
/**
 * Standalone Offline Decryption Utility
 *
 * Decrypts any `enc:v1:...` string OR an entire MongoDB JSON export file
 * using your personal `PRIVATE_MASTER_KEY_KEEP_SAFE.key.json` file.
 *
 * Usage:
 *   node scripts/decrypt-tool.js --text "enc:v1:s:..."
 *   node scripts/decrypt-tool.js --input dump.json --output decrypted.json
 *   node scripts/decrypt-tool.js --key-file "D:\backup\PRIVATE_MASTER_KEY_KEEP_SAFE.key.json" --input dump.json
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const STRING_PREFIX = 'enc:v1:s:';
const JSON_PREFIX = 'enc:v1:j:';

function parseArgs(argv) {
  const args = {};
  for (let i = 2; i < argv.length; i++) {
    const k = argv[i];
    if (k.startsWith('--')) {
      const val = argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[++i] : true;
      args[k.slice(2)] = val;
    }
  }
  return args;
}

function decodeKey(raw) {
  const trimmed = String(raw).trim();
  if (/^[0-9a-fA-F]{64}$/.test(trimmed)) return Buffer.from(trimmed, 'hex');
  const b64 = Buffer.from(trimmed, 'base64');
  if (b64.length === 32) return b64;
  return crypto.createHash('sha256').update(trimmed, 'utf8').digest();
}

function loadMasterKey(keyFileArg) {
  const keyFile =
    keyFileArg ||
    process.env.ENCRYPTION_KEY_FILE ||
    path.join(process.cwd(), 'PRIVATE_MASTER_KEY_KEEP_SAFE.key.json');

  if (fs.existsSync(keyFile)) {
    const parsed = JSON.parse(fs.readFileSync(keyFile, 'utf8'));
    if (parsed.DATA_ENCRYPTION_KEY) {
      return decodeKey(parsed.DATA_ENCRYPTION_KEY);
    }
  }
  if (process.env.DATA_ENCRYPTION_KEY) {
    return decodeKey(process.env.DATA_ENCRYPTION_KEY);
  }
  throw new Error(
    `Master key not found! Provide --key-file path/to/PRIVATE_MASTER_KEY_KEEP_SAFE.key.json`
  );
}

function decryptVal(val, key) {
  if (typeof val !== 'string') return val;
  const isJson = val.startsWith(JSON_PREFIX);
  const isStr = val.startsWith(STRING_PREFIX);
  if (!isJson && !isStr) return val;

  const body = val.slice(isJson ? JSON_PREFIX.length : STRING_PREFIX.length);
  const parts = body.split(':');
  if (parts.length !== 3) return val;

  const iv = Buffer.from(parts[0], 'base64');
  const tag = Buffer.from(parts[1], 'base64');
  const data = Buffer.from(parts[2], 'base64');

  const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv, { authTagLength: 16 });
  decipher.setAuthTag(tag);
  const plain = Buffer.concat([decipher.update(data), decipher.final()]).toString('utf8');
  if (isJson) {
    try {
      return JSON.parse(plain);
    } catch {
      return plain;
    }
  }
  return plain;
}

function decryptDeep(obj, key) {
  if (obj === null || obj === undefined) return obj;
  if (typeof obj === 'string') return decryptVal(obj, key);
  if (Array.isArray(obj)) return obj.map((x) => decryptDeep(x, key));
  if (typeof obj === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(obj)) {
      out[k] = decryptDeep(v, key);
    }
    return out;
  }
  return obj;
}

function main() {
  const args = parseArgs(process.argv);
  const key = loadMasterKey(args['key-file']);

  if (args.text) {
    console.log(decryptVal(args.text, key));
    return;
  }

  if (args.input) {
    const raw = fs.readFileSync(args.input, 'utf8');
    const parsed = JSON.parse(raw);
    const decrypted = decryptDeep(parsed, key);
    const outPath = args.output || args.input.replace(/(\.json)?$/i, '.decrypted.json');
    fs.writeFileSync(outPath, JSON.stringify(decrypted, null, 2), 'utf8');
    console.log(`Decrypted successfully -> ${outPath}`);
    return;
  }

  console.log('Usage:');
  console.log('  node scripts/decrypt-tool.js --text "enc:v1:s:..."');
  console.log('  node scripts/decrypt-tool.js --input dump.json --output decrypted.json');
  console.log('  node scripts/decrypt-tool.js --key-file PRIVATE_MASTER_KEY_KEEP_SAFE.key.json --input dump.json');
}

main();
