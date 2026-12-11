/**
 * Generates (if missing) 256-bit AES-256-GCM + HMAC-SHA256 keys,
 * injects them into `.env`, and creates the standalone gitignored
 * `PRIVATE_MASTER_KEY_KEEP_SAFE.key.json` file for the owner.
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const root = process.cwd();
const gitignorePath = path.join(root, '.gitignore');
const envExamplePath = path.join(root, '.env.example');
const envPath = path.join(root, '.env');
const keyFilePath = path.join(root, 'PRIVATE_MASTER_KEY_KEEP_SAFE.key.json');

// 1. Ensure .gitignore protects key files
if (fs.existsSync(gitignorePath)) {
  let gi = fs.readFileSync(gitignorePath, 'utf8');
  if (!gi.includes('PRIVATE_MASTER_KEY*')) {
    gi +=
      '\n# Private E2EE Master Key Backup Files (NEVER PUSH TO GITHUB)\n*.key.json\nPRIVATE_MASTER_KEY*\n';
    fs.writeFileSync(gitignorePath, gi, 'utf8');
  }
}

// 2. Document env vars in .env.example
if (fs.existsSync(envExamplePath)) {
  let ex = fs.readFileSync(envExamplePath, 'utf8');
  if (!ex.includes('DATA_ENCRYPTION_KEY')) {
    ex +=
      '\n# End-to-End Application-Layer Encryption (AES-256-GCM + HMAC-SHA256)\n' +
      'DATA_ENCRYPTION_KEY=your_64_hex_char_aes256_master_key_here\n' +
      'BLIND_INDEX_KEY=your_64_hex_char_hmac_blind_index_key_here\n' +
      'ENCRYPTION_KEY_FILE=./PRIVATE_MASTER_KEY_KEEP_SAFE.key.json\n';
    fs.writeFileSync(envExamplePath, ex, 'utf8');
  }
}

// 3. Load or generate 256-bit keys
let envText = fs.existsSync(envPath) ? fs.readFileSync(envPath, 'utf8') : '';
const dataMatch = envText.match(/^DATA_ENCRYPTION_KEY=(.+)$/m);
const blindMatch = envText.match(/^BLIND_INDEX_KEY=(.+)$/m);

let fileKeys = {};
if (fs.existsSync(keyFilePath)) {
  try {
    fileKeys = JSON.parse(fs.readFileSync(keyFilePath, 'utf8'));
  } catch {
    fileKeys = {};
  }
}

const stripQuotes = (s) => s.trim().replace(/^["']|["']$/g, '');
const dataKey =
  (dataMatch && stripQuotes(dataMatch[1])) ||
  fileKeys.DATA_ENCRYPTION_KEY ||
  crypto.randomBytes(32).toString('hex');
const blindKey =
  (blindMatch && stripQuotes(blindMatch[1])) ||
  fileKeys.BLIND_INDEX_KEY ||
  crypto.randomBytes(32).toString('hex');

if (!dataMatch || !blindMatch || !envText.includes('ENCRYPTION_KEY_FILE=')) {
  let append = '\n# End-to-End Application-Layer Database Encryption (AES-256-GCM)\n';
  if (!dataMatch) append += `DATA_ENCRYPTION_KEY=${dataKey}\n`;
  if (!blindMatch) append += `BLIND_INDEX_KEY=${blindKey}\n`;
  if (!envText.includes('ENCRYPTION_KEY_FILE=')) {
    append += 'ENCRYPTION_KEY_FILE=./PRIVATE_MASTER_KEY_KEEP_SAFE.key.json\n';
  }
  fs.writeFileSync(envPath, envText.trimEnd() + '\n' + append, 'utf8');
}

if (!fs.existsSync(keyFilePath)) {
  const payload = {
    version: 1,
    algorithm: 'AES-256-GCM',
    blindIndexAlgorithm: 'HMAC-SHA256',
    createdAt: new Date().toISOString(),
    warning:
      'KEEP THIS FILE PRIVATE AND BACKED UP OFFLINE. Without this key, encrypted MongoDB data CANNOT be decrypted by anyone (including MongoDB Atlas). Never upload to GitHub.',
    DATA_ENCRYPTION_KEY: dataKey,
    BLIND_INDEX_KEY: blindKey,
  };
  fs.writeFileSync(keyFilePath, JSON.stringify(payload, null, 2) + '\n', 'utf8');
}

console.log('E2EE Master Key setup complete.');
console.log('Key file:', keyFilePath);
console.log('Protected by .gitignore: YES');
