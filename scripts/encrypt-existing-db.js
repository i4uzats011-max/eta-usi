#!/usr/bin/env node
/**
 * Full-Field E2EE + Blind Index Migration Script for Existing MongoDB Atlas Data
 *
 * Encrypts all existing plaintext sensitive fields across:
 *   - All 40 Mongoose model collections
 *   - All Python ML / Customs / Excel extraction collections
 *
 * 100% Idempotent: already-encrypted values (`enc:v1:...`) are skipped cleanly.
 *
 * Usage:
 *   node scripts/encrypt-existing-db.js --dry-run
 *   node scripts/encrypt-existing-db.js --execute
 *   node scripts/encrypt-existing-db.js --execute --collection shipments
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const mongoose = require('mongoose');

const STRING_PREFIX = 'enc:v1:s:';
const JSON_PREFIX = 'enc:v1:j:';
const SKIP_SUBDOC_KEYS = new Set([
  '_id', 'id', '__v', 'createdAt', 'updatedAt', 'date', 'status', 'unit', 'rateUnit',
]);

function loadDotEnv() {
  const envPath = path.join(process.cwd(), '.env');
  if (!fs.existsSync(envPath)) return;
  const lines = fs.readFileSync(envPath, 'utf8').split(/\r?\n/);
  for (const line of lines) {
    const s = line.trim();
    if (!s || s.startsWith('#') || !s.includes('=')) continue;
    const idx = s.indexOf('=');
    const k = s.slice(0, idx).trim();
    const v = s.slice(idx + 1).trim().replace(/^["']|["']$/g, '');
    if (k && !(k in process.env)) process.env[k] = v;
  }
}

function decodeKey(raw) {
  const trimmed = String(raw).trim();
  if (/^[0-9a-fA-F]{64}$/.test(trimmed)) return Buffer.from(trimmed, 'hex');
  const b64 = Buffer.from(trimmed, 'base64');
  if (b64.length === 32) return b64;
  return crypto.createHash('sha256').update(trimmed, 'utf8').digest();
}

function loadKeys() {
  let fileKeys = {};
  const keyFile =
    process.env.ENCRYPTION_KEY_FILE ||
    path.join(process.cwd(), 'PRIVATE_MASTER_KEY_KEEP_SAFE.key.json');
  if (fs.existsSync(keyFile)) {
    try {
      fileKeys = JSON.parse(fs.readFileSync(keyFile, 'utf8'));
    } catch {
      fileKeys = {};
    }
  }
  const rawData = process.env.DATA_ENCRYPTION_KEY || fileKeys.DATA_ENCRYPTION_KEY;
  if (!rawData) {
    throw new Error('DATA_ENCRYPTION_KEY missing! Run: node scripts/init-encryption-key.js');
  }
  const dataKey = decodeKey(rawData);
  const rawBlind = process.env.BLIND_INDEX_KEY || fileKeys.BLIND_INDEX_KEY;
  const blindKey = rawBlind
    ? decodeKey(rawBlind)
    : crypto.createHash('sha256').update('blind-index-v1:').update(dataKey).digest();
  return { dataKey, blindKey };
}

function isEncrypted(v) {
  return typeof v === 'string' && (v.startsWith(STRING_PREFIX) || v.startsWith(JSON_PREFIX));
}

function encryptString(plaintext, key) {
  if (typeof plaintext !== 'string' || plaintext.length === 0 || isEncrypted(plaintext)) {
    return plaintext;
  }
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv, { authTagLength: 16 });
  const ct = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${STRING_PREFIX}${iv.toString('base64')}:${tag.toString('base64')}:${ct.toString('base64')}`;
}

function encryptJson(val, key) {
  if (val === null || val === undefined) return val;
  if (typeof val === 'string') return encryptString(val, key);
  const serialized = JSON.stringify(val);
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv, { authTagLength: 16 });
  const ct = Buffer.concat([cipher.update(serialized, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${JSON_PREFIX}${iv.toString('base64')}:${tag.toString('base64')}:${ct.toString('base64')}`;
}

function blindIndex(val, blindKey) {
  if (val === null || val === undefined) return '';
  const norm = String(val).trim().toLowerCase();
  if (!norm) return '';
  return crypto.createHmac('sha256', blindKey).update(norm, 'utf8').digest('hex');
}

function encryptSubtree(val, key) {
  let changed = false;
  function walk(node) {
    if (node === null || node === undefined) return node;
    if (typeof node === 'string') {
      if (node.length > 0 && !isEncrypted(node)) {
        changed = true;
        return encryptString(node, key);
      }
      return node;
    }
    if (typeof node !== 'object') return node;
    if (node instanceof Date || Buffer.isBuffer(node) || node._bsontype === 'ObjectId') {
      return node;
    }
    if (Array.isArray(node)) {
      return node.map((x) => walk(x));
    }
    const out = {};
    for (const [k, v] of Object.entries(node)) {
      if (SKIP_SUBDOC_KEYS.has(k) || k.endsWith('_bidx')) {
        out[k] = v;
      } else {
        out[k] = walk(v);
      }
    }
    return out;
  }
  const result = walk(val);
  return { result, changed };
}

// Collection name -> encryption policy (matches lib/encryptionConfig.ts + Python ML collections)
const COLLECTION_POLICIES = {
  aicommoditybiscaches: {
    fields: ['sampleName', 'bisStandard', 'reasonSimple', 'chinaRuleSimple', 'indiaRuleSimple'],
  },
  apiusagelogs: {
    fields: ['errorMessage'],
    mixedFields: ['metadata'],
  },
  bills: {
    fields: [
      'containerNumber', 'party', 'mainMarka', 'subMarka', 'commodity', 'items',
      'sellerName', 'sellerGstin', 'sellerAddress', 'sellerCity', 'sellerPincode',
      'sellerState', 'sellerPhone', 'sellerEmail', 'purchaserName', 'purchaserGstin',
      'purchaserAddress', 'purchaserState', 'consigneeName', 'consigneeAddress',
      'consigneeGstin', 'consigneeState', 'buyerName', 'buyerMarka', 'buyerAddress',
      'buyerGstin', 'buyerState', 'deliveryAddressTitle', 'deliveryAddress',
      'deliveryPhone', 'vehicleNumber', 'dispatchRemarks', 'eWayBillNo',
      'eWayBillPdfBase64', 'cancelReason', 'autoCancelRemarks', 'autoExtendRemarks',
      'deliveryNote', 'referenceNo', 'otherReferences', 'buyerOrderNo',
      'dispatchDocNo', 'destination', 'termsOfDelivery',
    ],
    blindIndexFields: ['party', 'mainMarka', 'sellerGstin', 'purchaserGstin', 'buyerGstin', 'eWayBillNo', 'vehicleNumber'],
  },
  chinasyncmismatches: {
    fields: ['diffSummary', 'resolutionNotes'],
    mixedFields: ['dbData', 'portalData'],
  },
  clearancetemplates: {
    fields: ['label', 'exporterText', 'consigneeText', 'portOfDischarge', 'finalDestination', 'paymentTerms', 'preCarriageBy', 'stampTitle', 'stampSubtitle'],
  },
  clearancevectordocs: {
    fields: ['bisNumbers', 'supplementalNotes', 'sourceDocuments', 'items', 'aiSummary'],
    mixedFields: ['header', 'vectorData'],
  },
  containers: {
    fields: ['containerNumber', 'blNumber', 'vesselName', 'voyageNumber', 'currentLocation', 'etaChangeMessage', 'remarks', 'modifiedHistory', 'dailyChanges'],
    mixedFields: ['jsonCargoData'],
    blindIndexFields: ['containerNumber', 'blNumber'],
  },
  dailytasks: {
    fields: ['title', 'description'],
  },
  dispatchrequests: {
    fields: ['containerNumber', 'marka', 'party', 'commodity', 'vehicleNumber', 'place', 'remarks'],
    blindIndexFields: ['party', 'marka', 'vehicleNumber'],
  },
  draftloadingplans: {
    fields: ['include_markas', 'exclude_markas'],
    mixedFields: ['container_overrides', 'stock_diagnostics', 'historical_profile', 'summary', 'containers', 'unassigned_warehouse_goods'],
  },
  editlogs: {
    fields: ['description', 'ip', 'userAgent'],
    mixedFields: ['details'],
  },
  eta_training_snapshots: {
    fields: ['containerNumber', 'blNumber', 'mlErrorReasons'],
    mixedFields: ['newsSnapshot', 'modelFactors', 'remarkTimelineOffsets', 'pairwiseMilestoneIntervals'],
  },
  ewaycredentials: {
    fields: ['label', 'gstin', 'gstin_username', 'password', 'fromPlace', 'fromPincode', 'fromAddress'],
    blindIndexFields: ['gstin', 'gstin_username'],
  },
  frozenloadingplans: {
    fields: ['plan_name', 'source_filename', 'notes'],
    mixedFields: ['items'],
  },
  inventoryexceptionlogs: {
    fields: ['itemName', 'sku', 'party', 'resolutionNotes'],
    mixedFields: ['containerBreakdown'],
    blindIndexFields: ['party'],
  },
  itemhsns: {
    fields: ['description', 'category'],
  },
  khatacontacts: {
    fields: ['name', 'phone', 'email', 'upiId', 'address', 'notes'],
    blindIndexFields: ['name', 'phone', 'email'],
  },
  khatatransactions: {
    fields: ['contactName', 'category', 'description'],
    blindIndexFields: ['contactName'],
  },
  loadingplanmodelstates: {
    fields: [],
    mixedFields: ['metrics', 'anomalyDetection', 'rlPolicy', 'nlpModel', 'clusteringModel', 'gnnModel', 'tfModelWeights', 'learnedConstraints', 'featureWeights', 'feedbackCalibration'],
  },
  loadingplanpredictions: {
    fields: ['optionComparisonSummary'],
    mixedFields: ['items', 'deferredItemsSummary', 'customsComplianceReport', 'aiAgentReview', 'feedbackMatch'],
  },
  markaaddresses: {
    fields: ['purchaserName', 'gstin', 'pan', 'state', 'phone', 'email', 'buyerName', 'buyerAddress', 'buyerGstin', 'buyerState', 'addresses'],
    blindIndexFields: ['gstin', 'pan', 'phone', 'email', 'purchaserName'],
  },
  receipttrackings: {
    fields: ['name'],
  },
  rolecredentials: {
    fields: ['roleName'],
  },
  salesheadalertrules: {
    fields: ['name', 'keywords', 'notes'],
  },
  salesmessages: {
    fields: ['senderName', 'message', 'originalMessage'],
    mixedFields: ['metadata'],
  },
  sellers: {
    fields: ['name', 'gstin', 'pan', 'address', 'city', 'state', 'pincode', 'phone', 'email', 'ewayApiUsername', 'ewayApiPassword', 'dispatchAddress', 'dispatchCity', 'dispatchPincode'],
    blindIndexFields: ['name', 'gstin', 'pan', 'phone', 'email'],
  },
  shipments: {
    fields: [
      'containerNumber', 'blNumber', 'party', 'phone', 'partyPhone', 'plate', 'delivery',
      'commodity', 'chinese', 'english', 'packaging', 'mainMarka', 'subMarka', 'rate',
      'Overall / Receipt Freight Rate', 'salesRate', 'remarks', 'salesRemarks', 'holdReason',
      'unloadRemarks', 'etaChangeMessage', 'currentLocation', 'vesselName', 'voyageNumber',
      'aiClearanceSummary', 'aiClearanceDetails', 'costTag', 'partyProfileTag',
      'rateCostReason', 'rateCostTag', 'goodsItems', 'containerRemarks',
    ],
    mixedFields: ['jsonCargoData', 'costTagDetails', 'partyProfileDetails', 'salesDiscrepancy'],
    blindIndexFields: ['party', 'phone', 'partyPhone', 'mainMarka', 'subMarka', 'containerNumber', 'blNumber'],
  },
  shippinglines: {
    fields: ['website', 'notes'],
  },
  stockbalancemlmodels: {
    fields: [],
    mixedFields: ['featureWeights', 'warehouseBaselines', 'categoryDistribution', 'trainingHistory'],
  },
  syncerrors: {
    fields: ['containerNumber', 'errorMessage'],
  },
  trackingagentsnapshots: {
    fields: [],
    mixedFields: ['results', 'failureList', 'runHistory'],
  },
  trackingqueries: {
    fields: ['marka', 'senderName', 'senderPhone', 'message', 'reply'],
    blindIndexFields: ['marka', 'senderPhone'],
  },
  uploadhistories: {
    fields: ['fileName'],
    mixedFields: ['duplicates', 'missingDetails', 'receipts'],
  },
  users: {
    fields: ['name', 'plainPasswordView', 'phone', 'email', 'salesNotes'],
    blindIndexFields: ['phone', 'email'],
  },
  userlocations: {
    fields: ['name', 'vehicleNumber', 'googleMapsUrl', 'history'],
    blindIndexFields: ['vehicleNumber'],
  },
  visitorlogs: {
    fields: ['ip', 'referrer', 'userAgent', 'city', 'postal', 'isp', 'org'],
    blindIndexFields: ['ip'],
  },
  warehouses: {
    fields: ['address', 'contact'],
  },
  warehousereceipts: {
    fields: [
      'party', 'phone', 'partyPhone', 'commodity', 'chinese', 'english', 'packaging',
      'mainMarka', 'subMarka', 'items', 'notes', 'remarks', 'rate',
      'Overall / Receipt Freight Rate', 'salesRate', 'salesRemarks',
      'aiClearanceSummary', 'aiClearanceDetails', 'costTag', 'partyProfileTag',
      'rateCostReason', 'rateCostTag', 'holdReason', 'loadingHoldReason',
      'loadingHoldReleaseNote', 'unloadRemarks', 'goodsItems',
    ],
    mixedFields: ['balanceItem', 'loadedItems', 'costTagDetails', 'partyProfileDetails', 'salesDiscrepancy'],
    blindIndexFields: ['party', 'phone', 'partyPhone', 'mainMarka', 'subMarka'],
  },
  webpushsubscriptions: {
    fields: ['userAgent'],
    mixedFields: ['keys'],
  },
  whatsappqavectors: {
    fields: ['senderName', 'phoneNumber', 'questionText', 'imageSummary', 'replyText', 'extractedMarkas'],
    mixedFields: ['vectorWeights'],
    blindIndexFields: ['phoneNumber'],
  },
  // Python ML & Ingestion Collections
  customs_ml_shipments: {
    fields: ['party', 'consignee', 'exporter', 'item_name', 'summary'],
    mixedFields: ['vector'],
  },
  customs_ml_vectors: {
    fields: ['item_name', 'hsn_code', 'bis_r_number', 'semanticText'],
    mixedFields: ['vector', 'tokenWeights', 'featureVector', 'totals'],
  },
  customs_ml_unstructured_vectors: {
    fields: ['file_name', 'summary_text'],
    mixedFields: ['vector'],
  },
  customs_ml_party_profiles: {
    fields: ['partyProfileTag', 'canonicalName', 'phones', 'markas'],
    mixedFields: ['topItems', 'warehouses', 'summary'],
  },
  customs_ml_cost_tags: {
    fields: ['itemName', 'costTag'],
    mixedFields: ['costTagDetails'],
  },
  clearance_ingestion_audits: {
    fields: ['fileName', 'sourceFile', 'summary'],
    mixedFields: ['totals', 'items', 'rawPayload'],
  },
  excel_sheet_extractions: {
    fields: ['raw_markdown_snapshot', 'image_paths'],
    mixedFields: ['extracted_data'],
  },
};

async function main() {
  loadDotEnv();
  const isExecute = process.argv.includes('--execute');
  const colIdx = process.argv.indexOf('--collection');
  const singleCol = colIdx !== -1 ? process.argv[colIdx + 1] : null;

  const { dataKey, blindKey } = loadKeys();
  const mongoUri = process.env.MONGO_URI;
  const mongoDb = process.env.MONGO_DB || 'cargo_tracker_v2';

  if (!mongoUri) {
    throw new Error('MONGO_URI not configured in .env');
  }

  console.log(`\n=============================================================`);
  console.log(`  E2EE MongoDB Migration (${isExecute ? 'LIVE EXECUTE MODE' : 'DRY-RUN MODE'})`);
  console.log(`  Database: ${mongoDb}`);
  console.log(`=============================================================\n`);

  await mongoose.connect(mongoUri, { dbName: mongoDb });
  const db = mongoose.connection.db;
  const existingCollections = new Set(
    (await db.listCollections().toArray()).map((c) => c.name)
  );

  const targets = singleCol
    ? [singleCol]
    : Object.keys(COLLECTION_POLICIES).filter((c) => existingCollections.has(c));

  let grandTotalDocs = 0;
  let grandUpdatedDocs = 0;
  let grandEncryptedFields = 0;

  for (const colName of targets) {
    const policy = COLLECTION_POLICIES[colName];
    if (!policy) {
      console.log(`[SKIP] No policy for collection: ${colName}`);
      continue;
    }

    const col = db.collection(colName);
    const total = await col.countDocuments({});
    if (total === 0) continue;

    grandTotalDocs += total;
    const fields = policy.fields || [];
    const mixedFields = new Set(policy.mixedFields || []);
    const blindFields = new Set(policy.blindIndexFields || []);

    let colUpdated = 0;
    let colFieldsEncrypted = 0;
    let ops = [];

    const cursor = col.find({});
    for await (const doc of cursor) {
      const $set = {};

      for (const f of fields) {
        const val = doc[f];
        if (val === undefined || val === null) continue;

        if (typeof val === 'string') {
          if (val.length > 0 && !isEncrypted(val)) {
            if (blindFields.has(f)) {
              $set[`${f}_bidx`] = blindIndex(val, blindKey);
            }
            $set[f] = encryptString(val, dataKey);
            colFieldsEncrypted++;
          }
        } else if (typeof val === 'object') {
          const { result, changed } = encryptSubtree(val, dataKey);
          if (changed) {
            $set[f] = result;
            colFieldsEncrypted++;
          }
        }
      }

      for (const mf of mixedFields) {
        const val = doc[mf];
        if (val === undefined || val === null) continue;
        if (typeof val === 'string' && (val.length === 0 || isEncrypted(val))) continue;
        $set[mf] = encryptJson(val, dataKey);
        colFieldsEncrypted++;
      }

      if (Object.keys($set).length > 0) {
        colUpdated++;
        if (isExecute) {
          ops.push({
            updateOne: {
              filter: { _id: doc._id },
              update: { $set },
            },
          });
          if (ops.length >= 500) {
            await col.bulkWrite(ops, { ordered: false });
            ops = [];
          }
        }
      }
    }

    if (isExecute && ops.length > 0) {
      await col.bulkWrite(ops, { ordered: false });
    }

    grandUpdatedDocs += colUpdated;
    grandEncryptedFields += colFieldsEncrypted;
    console.log(
      `  [${colName.padEnd(32)}] docs: ${String(total).padStart(6)} | ${
        isExecute ? 'encrypted' : 'would encrypt'
      }: ${String(colUpdated).padStart(6)} docs (${colFieldsEncrypted} fields)`
    );
  }

  console.log(`\n-------------------------------------------------------------`);
  console.log(`  TOTAL SCANNED : ${grandTotalDocs} documents`);
  console.log(`  TOTAL ${isExecute ? 'ENCRYPTED' : 'TO ENCRYPT'}: ${grandUpdatedDocs} documents (${grandEncryptedFields} fields)`);
  console.log(`-------------------------------------------------------------\n`);

  await mongoose.disconnect();
}

main().catch((err) => {
  console.error('[E2EE Migration Error]:', err);
  process.exit(1);
});
