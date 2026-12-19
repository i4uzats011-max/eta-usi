/**
 * Read-Only MongoDB Atlas -> PostgreSQL Migration & Parity Verification Script
 * Usage:
 *   node --env-file=.env scripts/migrate_mongo_to_postgres.js --dry-run
 *   node --env-file=.env scripts/migrate_mongo_to_postgres.js --execute
 */
const fs = require('fs');
const path = require('path');
const mongoose = require('mongoose');
const { Pool } = require('pg');

const DRY_RUN = !process.argv.includes('--execute');

function toStr(v, fallback = '') {
  if (v === null || v === undefined) return fallback;
  return String(v);
}

function toNum(v, fallback = 0) {
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  const n = parseFloat(String(v ?? ''));
  return Number.isFinite(n) ? n : fallback;
}

function toDateOrNull(v) {
  if (!v) return null;
  const d = new Date(v);
  return isNaN(d.getTime()) ? null : d;
}

async function main() {
  const mongoUri = process.env.MONGO_URI;
  const pgUrl = process.env.DATABASE_URL || process.env.POSTGRES_URL;
  if (!mongoUri) throw new Error('MONGO_URI is required');
  if (!DRY_RUN && !pgUrl) throw new Error('DATABASE_URL (or POSTGRES_URL) is required for --execute');

  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      await mongoose.connect(mongoUri, { family: 4, serverSelectionTimeoutMS: 20000 });
      break;
    } catch (err) {
      if (attempt === 3) throw err;
      await new Promise((r) => setTimeout(r, 1500 * attempt));
    }
  }
  const db = mongoose.connection.db;
  const collections = (await db.listCollections().toArray()).map((c) => c.name);
  console.log(`[Migrate] Connected to MongoDB (${collections.length} collections). Mode: ${DRY_RUN ? 'DRY-RUN' : 'EXECUTE'}`);

  let pool = null;
  if (!DRY_RUN) {
    const needsSsl = pgUrl.includes('supabase.co') || pgUrl.includes('supabase.com') || pgUrl.includes('sslmode=require');
    pool = new Pool({
      connectionString: pgUrl,
      ssl: needsSsl ? { rejectUnauthorized: false } : undefined,
    });
    const schemaSql = fs.readFileSync(path.join(process.cwd(), 'sql', '001_init_schema.sql'), 'utf8');
    await pool.query(schemaSql);
    console.log('[Migrate] PostgreSQL schema ensured.');
  }

  const counts = {};
  const coreCollections = new Set([
    'users',
    'warehouses',
    'containers',
    'warehousereceipts',
    'shipments',
    'receipttrackings',
    'accountingledgers',
    'accountingreceiptmappings',
    'accountingvouchers',
    'bills',
  ]);

  const batchUpsertTable = async (mongoName, pgTable, cols, mapRow) => {
    const updateCols = cols.filter((c) => c !== 'id' && c !== 'created_at');
    const total = await db.collection(mongoName).countDocuments({});
    if (DRY_RUN) {
      counts[mongoName] = { mongo: total, pg: total };
      return;
    }
    counts[mongoName] = { mongo: total, pg: 0 };
    console.log(`[Migrate] Streaming ${total} docs from ${mongoName} -> ${pgTable}...`);
    if (total === 0) {
      console.log(`[Migrate] ${mongoName} -> ${pgTable}: 0/0`);
      return;
    }
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const chunkSize = 200;
      const setClause = updateCols.map((c) => `${c}=EXCLUDED.${c}`).join(', ');
      const cursor = db.collection(mongoName).find({}).batchSize(500);
      let batch = [];
      let processed = 0;

      const flushBatch = async () => {
        if (batch.length === 0) return;
        const params = [];
        const placeholders = batch.map((doc, rowIdx) => {
          const row = mapRow(doc);
          const base = rowIdx * cols.length;
          params.push(...row);
          return `(${cols.map((_, colIdx) => `$${base + colIdx + 1}`).join(',')})`;
        });
        await client.query(
          `INSERT INTO ${pgTable} (${cols.join(',')}) VALUES ${placeholders.join(',')} ON CONFLICT (id) DO UPDATE SET ${setClause}`,
          params
        );
        processed += batch.length;
        batch = [];
        if (processed % 1000 === 0 || processed === total) {
          console.log(`[Migrate] ${pgTable}: ${processed}/${total}`);
        }
      };

      for await (const doc of cursor) {
        batch.push(doc);
        if (batch.length >= chunkSize) {
          await flushBatch();
        }
      }
      await flushBatch();

      await client.query('COMMIT');
      const res = await client.query(`SELECT COUNT(*)::int AS cnt FROM ${pgTable}`);
      counts[mongoName].pg = res.rows[0].cnt;
      console.log(`[Migrate] ${mongoName} -> ${pgTable}: ${counts[mongoName].pg}/${total}`);
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  };

  await batchUpsertTable(
    'users',
    'users',
    ['id', 'username', 'name', 'role', 'password_hash', 'is_active', 'admin_access_granted', 'assigned_warehouses', 'last_login_at', 'raw_doc', 'created_at', 'updated_at'],
    (d) => [
      toStr(d._id),
      toStr(d.username || d._id),
      toStr(d.name),
      toStr(d.role, 'staff'),
      toStr(d.passwordHash),
      d.isActive !== false,
      Boolean(d.adminAccessGranted),
      JSON.stringify(Array.isArray(d.assignedWarehouses) ? d.assignedWarehouses : []),
      toDateOrNull(d.lastLoginAt),
      JSON.stringify(d),
      toDateOrNull(d.createdAt) || new Date(),
      toDateOrNull(d.updatedAt) || new Date(),
    ]
  );

  await batchUpsertTable(
    'warehouses',
    'warehouses',
    ['id', 'code', 'name', 'country', 'is_active', 'raw_doc', 'created_at', 'updated_at'],
    (d) => [
      toStr(d._id),
      toStr(d.code || d.name || d._id),
      toStr(d.name || d.code),
      toStr(d.country, 'China'),
      d.isActive !== false,
      JSON.stringify(d),
      toDateOrNull(d.createdAt) || new Date(),
      toDateOrNull(d.updatedAt) || new Date(),
    ]
  );

  await batchUpsertTable(
    'containers',
    'containers',
    ['id', 'container', 'container_number', 'shipping_line', 'status', 'eta', 'raw_eta', 'port_date', 'rail_out_date', 'loading_date', 'destination_date', 'delivery_date', 'is_delivered', 'shipped_from', 'shipped_to', 'current_location', 'remarks', 'raw_doc', 'created_at', 'updated_at'],
    (d) => [
      toStr(d._id),
      toStr(d.container),
      toStr(d.containerNumber),
      toStr(d.shippingLine),
      toStr(d.status),
      toStr(d.eta),
      toStr(d.rawEta),
      toStr(d.portDate),
      toStr(d.railOutDate),
      toStr(d.loadingDate),
      toStr(d.destinationDate),
      toStr(d.deliveryDate),
      Boolean(d.isDelivered),
      toStr(d.shippedFrom),
      toStr(d.shippedTo),
      toStr(d.currentLocation),
      toStr(d.remarks),
      JSON.stringify(d),
      toDateOrNull(d.createdAt) || new Date(),
      toDateOrNull(d.updatedAt) || new Date(),
    ]
  );

  await batchUpsertTable(
    'warehousereceipts',
    'warehouse_receipts',
    ['id', 'receipt_unique_key', 'receipt', 'warehouse', 'warehouse_entry', 'party', 'phone', 'date', 'quantity', 'loaded_quantity', 'remaining_quantity', 'weight', 'loaded_weight', 'remaining_weight', 'volume', 'loaded_volume', 'remaining_volume', 'commodity', 'chinese', 'english', 'packaging', 'main_marka', 'sub_marka', 'status', 'stockstatus', 'delivery_date', 'is_delivered', 'is_labbler_goods', 'sales_person', 'sales_status', 'loading_hold', 'china_id', 'china_stock_state', 'items', 'raw_doc', 'created_at', 'updated_at'],
    (d) => [
      toStr(d._id),
      d.receiptUniqueKey ? toStr(d.receiptUniqueKey) : null,
      toStr(d.receipt),
      toStr(d.warehouse),
      toStr(d.warehouseEntry),
      toStr(d.party),
      toStr(d.phone),
      toStr(d.date),
      toNum(d.quantity, 0),
      toNum(d.loadedQuantity, 0),
      toNum(d.remainingQuantity, 0),
      toStr(d.weight),
      toStr(d.loadedWeight),
      toStr(d.remainingWeight),
      toStr(d.volume),
      toStr(d.loadedVolume),
      toStr(d.remainingVolume),
      toStr(d.commodity),
      toStr(d.chinese),
      toStr(d.english),
      toStr(d.packaging),
      toStr(d.mainMarka),
      toStr(d.subMarka),
      toStr(d.status, 'Received in Warehouse'),
      toStr(d.stockstatus, 'In Stock'),
      toStr(d.deliveryDate),
      Boolean(d.isDelivered),
      Boolean(d.isLabblerGoods),
      toStr(d.salesPerson),
      toStr(d.salesStatus, 'Normal'),
      Boolean(d.loadingHold),
      toStr(d.chinaId),
      typeof d.chinaStockState === 'number' ? d.chinaStockState : null,
      JSON.stringify(Array.isArray(d.items) ? d.items : []),
      JSON.stringify(d),
      toDateOrNull(d.createdAt) || new Date(),
      toDateOrNull(d.updatedAt) || new Date(),
    ]
  );

  await batchUpsertTable(
    'shipments',
    'shipments',
    ['id', 'receipt', 'receipt_id', 'container', 'container_number', 'bl_number', 'shipping_line', 'warehouse', 'warehouse_entry', 'date', 'loading_date', 'quantity', 'original_total_quantity', 'is_split', 'split_index', 'weight', 'volume', 'commodity', 'chinese', 'english', 'packaging', 'main_marka', 'sub_marka', 'party', 'phone', 'eta', 'raw_eta', 'port_date', 'destination_date', 'delivery_date', 'days_to_deliver', 'is_delivered', 'status', 'stockstatus', 'rate', 'rate_fixed', 'upload_batch_id', 'raw_doc', 'created_at', 'updated_at'],
    (d) => [
      toStr(d._id),
      toStr(d.receipt),
      d.receiptId ? toStr(d.receiptId) : null,
      toStr(d.container),
      toStr(d.containerNumber),
      toStr(d.blNumber),
      toStr(d.shippingLine),
      toStr(d.warehouse),
      toStr(d.warehouseEntry),
      toStr(d.date),
      toStr(d.loadingDate),
      toStr(d.quantity, '0'),
      toStr(d.originalTotalQuantity),
      Boolean(d.isSplit),
      typeof d.splitIndex === 'number' ? d.splitIndex : 1,
      toStr(d.weight),
      toStr(d.volume),
      toStr(d.commodity),
      toStr(d.chinese),
      toStr(d.english),
      toStr(d.packaging),
      toStr(d.mainMarka),
      toStr(d.subMarka),
      toStr(d.party),
      toStr(d.phone),
      toStr(d.eta),
      toStr(d.rawEta),
      toStr(d.portDate),
      toStr(d.destinationDate),
      toStr(d.deliveryDate),
      typeof d.daysToDeliver === 'number' ? d.daysToDeliver : null,
      Boolean(d.isDelivered),
      toStr(d.status),
      toStr(d.stockstatus),
      toStr(d.rate),
      Boolean(d.rateFixed),
      toStr(d.uploadBatchId),
      JSON.stringify(d),
      toDateOrNull(d.createdAt) || new Date(),
      toDateOrNull(d.updatedAt) || new Date(),
    ]
  );

  await batchUpsertTable(
    'receipttrackings',
    'receipt_trackings',
    ['id', 'token', 'name', 'receipts', 'telegram_subscribers', 'raw_doc', 'created_at', 'updated_at'],
    (d) => [
      toStr(d._id),
      toStr(d.token || d._id),
      toStr(d.name),
      JSON.stringify(Array.isArray(d.receipts) ? d.receipts : []),
      JSON.stringify(Array.isArray(d.telegramSubscribers) ? d.telegramSubscribers : []),
      JSON.stringify(d),
      toDateOrNull(d.createdAt) || new Date(),
      toDateOrNull(d.updatedAt) || new Date(),
    ]
  );

  await batchUpsertTable(
    'accountingledgers',
    'accounting_ledgers',
    ['id', 'ledger_name', 'party_name', 'mobile_no', 'gstin', 'opening_balance', 'opening_type', 'raw_doc', 'created_at', 'updated_at'],
    (d) => [
      toStr(d._id),
      toStr(d.ledgerName || d.partyName || d._id),
      toStr(d.partyName),
      toStr(d.mobileNo),
      toStr(d.gstin),
      toNum(d.openingBalance, 0),
      toStr(d.openingType, 'Dr'),
      JSON.stringify(d),
      toDateOrNull(d.createdAt) || new Date(),
      toDateOrNull(d.updatedAt) || new Date(),
    ]
  );

  await batchUpsertTable(
    'accountingreceiptmappings',
    'accounting_receipt_mappings',
    ['id', 'receipt_no', 'warehouse', 'marks', 'ledger_id', 'ledger_name', 'mobile_no', 'amount', 'raw_doc', 'created_at', 'updated_at'],
    (d) => [
      toStr(d._id),
      toStr(d.receiptNo || d.receipt),
      toStr(d.warehouse),
      toStr(d.marks),
      d.ledgerId ? toStr(d.ledgerId) : null,
      toStr(d.ledgerName),
      toStr(d.mobileNo),
      toNum(d.amount, 0),
      JSON.stringify(d),
      toDateOrNull(d.createdAt) || new Date(),
      toDateOrNull(d.updatedAt) || new Date(),
    ]
  );

  await batchUpsertTable(
    'accountingvouchers',
    'accounting_vouchers',
    ['id', 'voucher_type', 'voucher_no', 'voucher_date', 'ledger_id', 'ledger_name', 'mobile_no', 'reference_no', 'amount', 'dr_cr', 'narration', 'raw_doc', 'created_at', 'updated_at'],
    (d) => [
      toStr(d._id),
      toStr(d.voucherType),
      toStr(d.voucherNo),
      toStr(d.voucherDate || d.date),
      d.ledgerId ? toStr(d.ledgerId) : null,
      toStr(d.ledgerName),
      toStr(d.mobileNo),
      toStr(d.referenceNo),
      toNum(d.amount, 0),
      toStr(d.drCr || d.type, 'Dr'),
      toStr(d.narration),
      JSON.stringify(d),
      toDateOrNull(d.createdAt) || new Date(),
      toDateOrNull(d.updatedAt) || new Date(),
    ]
  );

  await batchUpsertTable(
    'bills',
    'bills',
    ['id', 'bill_number', 'container_number', 'party', 'main_marka', 'total_amount', 'eway_bill_no', 'status', 'raw_doc', 'created_at', 'updated_at'],
    (d) => [
      toStr(d._id),
      toStr(d.billNumber),
      toStr(d.containerNumber),
      toStr(d.party),
      toStr(d.mainMarka),
      toNum(d.totalAmount, 0),
      toStr(d.eWayBillNo),
      toStr(d.status),
      JSON.stringify(d),
      toDateOrNull(d.createdAt) || new Date(),
      toDateOrNull(d.updatedAt) || new Date(),
    ]
  );

  // Migrate all remaining auxiliary/ML collections into mongo_aux_docs
  let auxTotal = 0;
  const auxCounts = {};
  for (const colName of collections) {
    if (coreCollections.has(colName)) continue;
    const colTotal = await db.collection(colName).countDocuments({});
    auxTotal += colTotal;
    auxCounts[colName] = { mongo: colTotal, pg: DRY_RUN ? colTotal : 0 };
    if (!DRY_RUN && colTotal > 0) {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        let colNames = [];
        let docIds = [];
        let rawDocs = [];
        let createdAts = [];
        let updatedAts = [];
        const flushAux = async () => {
          if (docIds.length === 0) return;
          await client.query(
            `INSERT INTO mongo_aux_docs (collection_name, doc_id, raw_doc, created_at, updated_at)
             SELECT * FROM unnest($1::text[], $2::text[], $3::jsonb[], $4::timestamptz[], $5::timestamptz[])
             ON CONFLICT (collection_name, doc_id) DO UPDATE SET raw_doc=EXCLUDED.raw_doc, updated_at=EXCLUDED.updated_at
             WHERE mongo_aux_docs.raw_doc IS DISTINCT FROM EXCLUDED.raw_doc`,
            [colNames, docIds, rawDocs, createdAts, updatedAts]
          );
          colNames = [];
          docIds = [];
          rawDocs = [];
          createdAts = [];
          updatedAts = [];
        };
        let auxProcessed = 0;
        for await (const d of db.collection(colName).find({}).batchSize(1000)) {
          colNames.push(colName);
          docIds.push(toStr(d._id));
          rawDocs.push(JSON.stringify(d));
          createdAts.push((toDateOrNull(d.createdAt) || new Date()).toISOString());
          updatedAts.push((toDateOrNull(d.updatedAt) || new Date()).toISOString());
          auxProcessed++;
          if (docIds.length >= 500) {
            await flushAux();
            if (auxProcessed % 5000 === 0) {
              console.log(`[Migrate] aux ${colName}: ${auxProcessed}/${colTotal}`);
            }
          }
        }
        await flushAux();
        await client.query('COMMIT');
        const auxCntRes = await client.query(
          `SELECT COUNT(*)::int AS cnt FROM mongo_aux_docs WHERE collection_name = $1`,
          [colName]
        );
        auxCounts[colName].pg = auxCntRes.rows[0].cnt;
        console.log(`[Migrate] aux ${colName}: ${auxCounts[colName].pg}/${colTotal} docs`);
      } catch (err) {
        await client.query('ROLLBACK');
        throw err;
      } finally {
        client.release();
      }
    }
  }

  let mismatches = 0;
  for (const [k, v] of Object.entries(counts)) {
    if (v.pg < v.mongo) mismatches++;
  }
  for (const [k, v] of Object.entries(auxCounts)) {
    if (v.pg < v.mongo) mismatches++;
  }

  console.log('\n[Parity Report] Core tables:', counts);
  console.log(`[Parity Report] Auxiliary collections checked: ${Object.keys(auxCounts).length} (${auxTotal} Mongo docs)`);
  if (!DRY_RUN) {
    const pgAuxRes = await pool.query(`SELECT COUNT(*)::int AS cnt FROM mongo_aux_docs`);
    console.log(`[Parity Report] PostgreSQL mongo_aux_docs total: ${pgAuxRes.rows[0].cnt}`);
    if (mismatches > 0) {
      throw new Error(`Parity check failed with ${mismatches} collection mismatches!`);
    }
  }

  await mongoose.disconnect();
  if (pool) await pool.end();
}

main().catch((err) => {
  console.error('[Migrate Error]', err);
  process.exit(1);
});
