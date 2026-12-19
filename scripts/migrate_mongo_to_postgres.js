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
const { getAuxSpec, upsertAuxBatchToQueryable } = require('../lib/pgAuxCore.js');

const DRY_RUN = !process.argv.includes('--execute');
const FULL_SYNC = process.argv.includes('--full');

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
    const auxSchemaPath = path.join(process.cwd(), 'sql', '002_aux_tables_restructure.sql');
    if (fs.existsSync(auxSchemaPath)) {
      await pool.query(fs.readFileSync(auxSchemaPath, 'utf8'));
    }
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

  const findDeltaIds = async (mongoName, pgRows) => {
    const pgMap = new Map(
      pgRows.map((r) => [String(r.id), r.updated_at ? new Date(r.updated_at).getTime() : 0])
    );
    const missingOrNewer = [];
    for await (const d of db.collection(mongoName).find({}, { projection: { _id: 1, updatedAt: 1 } }).batchSize(5000)) {
      const idStr = toStr(d._id);
      if (!pgMap.has(idStr)) {
        missingOrNewer.push(d._id);
      } else if (d.updatedAt) {
        const mTime = new Date(d.updatedAt).getTime();
        const pTime = pgMap.get(idStr) || 0;
        if (Number.isFinite(mTime) && mTime > pTime + 1000) {
          missingOrNewer.push(d._id);
        }
      }
    }
    return missingOrNewer;
  };

  const batchUpsertTable = async (mongoName, pgTable, cols, mapRow) => {
    const updateCols = cols.filter((c) => c !== 'id' && c !== 'created_at');
    const total = await db.collection(mongoName).countDocuments({});
    if (DRY_RUN) {
      counts[mongoName] = { mongo: total, pg: total };
      return;
    }
    counts[mongoName] = { mongo: total, pg: 0 };
    if (total === 0) {
      console.log(`[Migrate] ${mongoName} -> ${pgTable}: 0/0`);
      return;
    }
    const client = await pool.connect();
    try {
      const existingRes = await client.query(`SELECT id, updated_at FROM ${pgTable}`);
      let deltaIds = null;
      if (!FULL_SYNC && existingRes.rows.length > 0) {
        deltaIds = await findDeltaIds(mongoName, existingRes.rows);
        console.log(`[Migrate] ${mongoName} -> ${pgTable}: ${existingRes.rows.length} in PG, ${deltaIds.length} new/updated to sync...`);
      } else {
        console.log(`[Migrate] Streaming ${total} docs from ${mongoName} -> ${pgTable}...`);
      }

      const chunkSize = 200;
      const setClause = updateCols.map((c) => `${c}=EXCLUDED.${c}`).join(', ');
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
        if (processed % 1000 === 0) {
          console.log(`[Migrate] ${pgTable}: ${processed}/${deltaIds ? deltaIds.length : total}`);
        }
      };

      await client.query('BEGIN');
      if (deltaIds === null) {
        const cursor = db.collection(mongoName).find({}).batchSize(500);
        for await (const doc of cursor) {
          batch.push(doc);
          if (batch.length >= chunkSize) await flushBatch();
        }
        await flushBatch();
      } else if (deltaIds.length > 0) {
        for (let i = 0; i < deltaIds.length; i += 200) {
          const idChunk = deltaIds.slice(i, i + 200);
          for await (const doc of db.collection(mongoName).find({ _id: { $in: idChunk } }).batchSize(200)) {
            batch.push(doc);
            if (batch.length >= chunkSize) await flushBatch();
          }
          await flushBatch();
        }
      }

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
    ['id', 'receipt_unique_key', 'receipt', 'warehouse', 'warehouse_entry', 'party', 'phone', 'date', 'quantity', 'loaded_quantity', 'remaining_quantity', 'weight', 'loaded_weight', 'remaining_weight', 'volume', 'loaded_volume', 'remaining_volume', 'commodity', 'chinese', 'english', 'packaging', 'main_marka', 'sub_marka', 'status', 'stockstatus', 'delivery_date', 'is_delivered', 'is_labbler_goods', 'sales_person', 'sales_status', 'loading_hold', 'china_id', 'china_stock_state', 'items', 'raw_doc', 'uploaded_at', 'created_at', 'updated_at'],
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
      toDateOrNull(d.uploadedAt),
      toDateOrNull(d.createdAt) || new Date(),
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

  // Backfill any relational columns from raw_doc on core tables in case older runs skipped partial updateCols
  if (!DRY_RUN) {
    await pool.query(`
      UPDATE warehouse_receipts SET
        warehouse_entry = COALESCE(raw_doc->>'warehouseEntry', warehouse_entry),
        phone = COALESCE(raw_doc->>'phone', phone),
        date = COALESCE(raw_doc->>'date', date),
        weight = COALESCE(raw_doc->>'weight', weight),
        loaded_weight = COALESCE(raw_doc->>'loadedWeight', loaded_weight),
        remaining_weight = COALESCE(raw_doc->>'remainingWeight', remaining_weight),
        volume = COALESCE(raw_doc->>'volume', volume),
        loaded_volume = COALESCE(raw_doc->>'loadedVolume', loaded_volume),
        remaining_volume = COALESCE(raw_doc->>'remainingVolume', remaining_volume),
        commodity = COALESCE(raw_doc->>'commodity', commodity),
        chinese = COALESCE(raw_doc->>'chinese', chinese),
        english = COALESCE(raw_doc->>'english', english),
        packaging = COALESCE(raw_doc->>'packaging', packaging),
        delivery_date = COALESCE(raw_doc->>'deliveryDate', delivery_date),
        is_labbler_goods = COALESCE((raw_doc->>'isLabblerGoods')::boolean, is_labbler_goods),
        sales_person = COALESCE(raw_doc->>'salesPerson', sales_person),
        sales_status = COALESCE(raw_doc->>'salesStatus', sales_status),
        loading_hold = COALESCE((raw_doc->>'loadingHold')::boolean, loading_hold),
        china_id = COALESCE(raw_doc->>'chinaId', china_id),
        items = COALESCE(raw_doc->'items', items),
        uploaded_at = NULLIF(raw_doc->>'uploadedAt', '')::timestamptz
      WHERE raw_doc IS NOT NULL;
    `);
    await pool.query(`
      UPDATE shipments SET
        receipt_id = COALESCE(NULLIF(raw_doc->>'receiptId', ''), receipt_id),
        bl_number = COALESCE(raw_doc->>'blNumber', bl_number),
        shipping_line = COALESCE(raw_doc->>'shippingLine', shipping_line),
        warehouse = COALESCE(raw_doc->>'warehouse', warehouse),
        warehouse_entry = COALESCE(raw_doc->>'warehouseEntry', warehouse_entry),
        date = COALESCE(raw_doc->>'date', date),
        loading_date = COALESCE(raw_doc->>'loadingDate', loading_date),
        original_total_quantity = COALESCE(raw_doc->>'originalTotalQuantity', original_total_quantity),
        is_split = COALESCE((raw_doc->>'isSplit')::boolean, is_split),
        weight = COALESCE(raw_doc->>'weight', weight),
        volume = COALESCE(raw_doc->>'volume', volume),
        commodity = COALESCE(raw_doc->>'commodity', commodity),
        chinese = COALESCE(raw_doc->>'chinese', chinese),
        english = COALESCE(raw_doc->>'english', english),
        packaging = COALESCE(raw_doc->>'packaging', packaging),
        party = COALESCE(raw_doc->>'party', party),
        phone = COALESCE(raw_doc->>'phone', phone),
        eta = COALESCE(raw_doc->>'eta', eta),
        raw_eta = COALESCE(raw_doc->>'rawEta', raw_eta),
        port_date = COALESCE(raw_doc->>'portDate', port_date),
        destination_date = COALESCE(raw_doc->>'destinationDate', destination_date),
        delivery_date = COALESCE(raw_doc->>'deliveryDate', delivery_date),
        stockstatus = COALESCE(raw_doc->>'stockstatus', stockstatus),
        rate = COALESCE(raw_doc->>'rate', rate),
        rate_fixed = COALESCE((raw_doc->>'rateFixed')::boolean, rate_fixed),
        upload_batch_id = COALESCE(raw_doc->>'uploadBatchId', upload_batch_id)
      WHERE raw_doc IS NOT NULL;
    `);
    console.log('[Migrate] Core relational columns backfilled from raw_doc.');
  }

  // Migrate all remaining auxiliary/ML collections into dedicated native tables (or mongo_aux_docs fallback)
  let auxTotal = 0;
  let dedicatedAuxPgTotal = 0;
  const auxCounts = {};
  for (const colName of collections) {
    if (coreCollections.has(colName)) continue;
    const colTotal = await db.collection(colName).countDocuments({});
    auxTotal += colTotal;
    const auxSpec = getAuxSpec(colName);
    auxCounts[colName] = { table: auxSpec ? auxSpec.table : 'mongo_aux_docs', mongo: colTotal, pg: DRY_RUN ? colTotal : 0 };
    if (!DRY_RUN && colTotal > 0) {
      const client = await pool.connect();
      try {
        const existingAux = auxSpec
          ? await client.query(`SELECT id, updated_at FROM ${auxSpec.table}`)
          : await client.query(
              `SELECT doc_id AS id, updated_at FROM mongo_aux_docs WHERE collection_name = $1`,
              [colName]
            );
        let deltaIds = null;
        if (!FULL_SYNC && existingAux.rows.length > 0) {
          deltaIds = await findDeltaIds(colName, existingAux.rows);
        }

        await client.query('BEGIN');
        let dedicatedBuf = [];
        let colNames = [];
        let docIds = [];
        let rawDocs = [];
        let createdAts = [];
        let updatedAts = [];
        const flushAux = async () => {
          if (auxSpec) {
            if (dedicatedBuf.length === 0) return;
            await upsertAuxBatchToQueryable(client, auxSpec, dedicatedBuf, { onlyIfRawChanged: true });
            dedicatedBuf = [];
            return;
          }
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
        const pushAuxDoc = async (d) => {
          const id = toStr(d._id);
          const rawJson = JSON.stringify(d);
          const createdAt = toDateOrNull(d.createdAt) || new Date();
          const updatedAt = toDateOrNull(d.updatedAt) || new Date();
          if (auxSpec) {
            dedicatedBuf.push({ id, doc: d, rawJson, createdAt, updatedAt });
            if (dedicatedBuf.length >= 250) await flushAux();
            return;
          }
          colNames.push(colName);
          docIds.push(id);
          rawDocs.push(rawJson);
          createdAts.push(createdAt.toISOString());
          updatedAts.push(updatedAt.toISOString());
          if (docIds.length >= 250) await flushAux();
        };

        if (deltaIds === null) {
          for await (const d of db.collection(colName).find({}).batchSize(1000)) {
            await pushAuxDoc(d);
          }
          await flushAux();
        } else if (deltaIds.length > 0) {
          for (let i = 0; i < deltaIds.length; i += 200) {
            const idChunk = deltaIds.slice(i, i + 200);
            for await (const d of db.collection(colName).find({ _id: { $in: idChunk } }).batchSize(200)) {
              await pushAuxDoc(d);
            }
            await flushAux();
          }
        }
        await client.query('COMMIT');
        const auxCntRes = auxSpec
          ? await client.query(`SELECT COUNT(*)::int AS cnt FROM ${auxSpec.table}`)
          : await client.query(
              `SELECT COUNT(*)::int AS cnt FROM mongo_aux_docs WHERE collection_name = $1`,
              [colName]
            );
        auxCounts[colName].pg = auxCntRes.rows[0].cnt;
        if (auxSpec) dedicatedAuxPgTotal += auxCntRes.rows[0].cnt;
        const deltaNote = deltaIds === null ? 'full' : `delta=${deltaIds.length}`;
        console.log(`[Migrate] aux ${colName} -> ${auxCounts[colName].table}: ${auxCounts[colName].pg}/${colTotal} docs (${deltaNote})`);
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
    console.log(`[Parity Report] Dedicated aux SQL rows: ${dedicatedAuxPgTotal}, fallback mongo_aux_docs rows: ${pgAuxRes.rows[0].cnt}`);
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
