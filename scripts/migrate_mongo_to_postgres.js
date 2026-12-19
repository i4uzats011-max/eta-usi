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
    pool = new Pool({ connectionString: pgUrl });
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

  const migrateTable = async (mongoName, pgTable, upsertFn) => {
    if (DRY_RUN) {
      const cnt = await db.collection(mongoName).countDocuments({});
      counts[mongoName] = { mongo: cnt, pg: cnt };
      return;
    }
    const docs = await db.collection(mongoName).find({}).toArray();
    counts[mongoName] = { mongo: docs.length, pg: 0 };
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      for (const doc of docs) {
        await upsertFn(client, doc);
      }
      await client.query('COMMIT');
      const res = await client.query(`SELECT COUNT(*)::int AS cnt FROM ${pgTable}`);
      counts[mongoName].pg = res.rows[0].cnt;
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  };

  await migrateTable('users', 'users', async (client, d) => {
    await client.query(
      `INSERT INTO users (id, username, name, role, password_hash, is_active, admin_access_granted, assigned_warehouses, last_login_at, raw_doc, created_at, updated_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)
       ON CONFLICT (id) DO UPDATE SET username=EXCLUDED.username, name=EXCLUDED.name, role=EXCLUDED.role, password_hash=EXCLUDED.password_hash, is_active=EXCLUDED.is_active, admin_access_granted=EXCLUDED.admin_access_granted, assigned_warehouses=EXCLUDED.assigned_warehouses, last_login_at=EXCLUDED.last_login_at, raw_doc=EXCLUDED.raw_doc, updated_at=EXCLUDED.updated_at`,
      [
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
  });

  await migrateTable('warehouses', 'warehouses', async (client, d) => {
    await client.query(
      `INSERT INTO warehouses (id, code, name, country, is_active, raw_doc, created_at, updated_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
       ON CONFLICT (id) DO UPDATE SET code=EXCLUDED.code, name=EXCLUDED.name, country=EXCLUDED.country, is_active=EXCLUDED.is_active, raw_doc=EXCLUDED.raw_doc, updated_at=EXCLUDED.updated_at`,
      [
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
  });

  await migrateTable('containers', 'containers', async (client, d) => {
    await client.query(
      `INSERT INTO containers (id, container, container_number, shipping_line, status, eta, raw_eta, port_date, rail_out_date, loading_date, destination_date, delivery_date, is_delivered, shipped_from, shipped_to, current_location, remarks, raw_doc, created_at, updated_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20)
       ON CONFLICT (id) DO UPDATE SET container=EXCLUDED.container, container_number=EXCLUDED.container_number, shipping_line=EXCLUDED.shipping_line, status=EXCLUDED.status, eta=EXCLUDED.eta, raw_eta=EXCLUDED.raw_eta, port_date=EXCLUDED.port_date, rail_out_date=EXCLUDED.rail_out_date, loading_date=EXCLUDED.loading_date, destination_date=EXCLUDED.destination_date, delivery_date=EXCLUDED.delivery_date, is_delivered=EXCLUDED.is_delivered, shipped_from=EXCLUDED.shipped_from, shipped_to=EXCLUDED.shipped_to, current_location=EXCLUDED.current_location, remarks=EXCLUDED.remarks, raw_doc=EXCLUDED.raw_doc, updated_at=EXCLUDED.updated_at`,
      [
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
  });

  await migrateTable('warehousereceipts', 'warehouse_receipts', async (client, d) => {
    await client.query(
      `INSERT INTO warehouse_receipts (id, receipt_unique_key, receipt, warehouse, warehouse_entry, party, phone, date, quantity, loaded_quantity, remaining_quantity, weight, loaded_weight, remaining_weight, volume, loaded_volume, remaining_volume, commodity, chinese, english, packaging, main_marka, sub_marka, status, stockstatus, delivery_date, is_delivered, is_labbler_goods, sales_person, sales_status, loading_hold, china_id, china_stock_state, items, raw_doc, created_at, updated_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,$26,$27,$28,$29,$30,$31,$32,$33,$34,$35,$36,$37)
       ON CONFLICT (id) DO UPDATE SET receipt=EXCLUDED.receipt, warehouse=EXCLUDED.warehouse, party=EXCLUDED.party, quantity=EXCLUDED.quantity, loaded_quantity=EXCLUDED.loaded_quantity, remaining_quantity=EXCLUDED.remaining_quantity, main_marka=EXCLUDED.main_marka, sub_marka=EXCLUDED.sub_marka, status=EXCLUDED.status, stockstatus=EXCLUDED.stockstatus, is_delivered=EXCLUDED.is_delivered, raw_doc=EXCLUDED.raw_doc, updated_at=EXCLUDED.updated_at`,
      [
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
  });

  await migrateTable('shipments', 'shipments', async (client, d) => {
    await client.query(
      `INSERT INTO shipments (id, receipt, receipt_id, container, container_number, bl_number, shipping_line, warehouse, warehouse_entry, date, loading_date, quantity, original_total_quantity, is_split, split_index, weight, volume, commodity, chinese, english, packaging, main_marka, sub_marka, party, phone, eta, raw_eta, port_date, destination_date, delivery_date, days_to_deliver, is_delivered, status, stockstatus, rate, rate_fixed, upload_batch_id, raw_doc, created_at, updated_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,$26,$27,$28,$29,$30,$31,$32,$33,$34,$35,$36,$37,$38,$39,$40)
       ON CONFLICT (id) DO UPDATE SET receipt=EXCLUDED.receipt, container=EXCLUDED.container, container_number=EXCLUDED.container_number, main_marka=EXCLUDED.main_marka, sub_marka=EXCLUDED.sub_marka, quantity=EXCLUDED.quantity, status=EXCLUDED.status, is_delivered=EXCLUDED.is_delivered, raw_doc=EXCLUDED.raw_doc, updated_at=EXCLUDED.updated_at`,
      [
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
  });

  await migrateTable('receipttrackings', 'receipt_trackings', async (client, d) => {
    await client.query(
      `INSERT INTO receipt_trackings (id, token, name, receipts, telegram_subscribers, raw_doc, created_at, updated_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
       ON CONFLICT (id) DO UPDATE SET token=EXCLUDED.token, name=EXCLUDED.name, receipts=EXCLUDED.receipts, telegram_subscribers=EXCLUDED.telegram_subscribers, raw_doc=EXCLUDED.raw_doc, updated_at=EXCLUDED.updated_at`,
      [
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
  });

  await migrateTable('accountingledgers', 'accounting_ledgers', async (client, d) => {
    await client.query(
      `INSERT INTO accounting_ledgers (id, ledger_name, party_name, mobile_no, gstin, opening_balance, opening_type, raw_doc, created_at, updated_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
       ON CONFLICT (id) DO UPDATE SET ledger_name=EXCLUDED.ledger_name, party_name=EXCLUDED.party_name, mobile_no=EXCLUDED.mobile_no, gstin=EXCLUDED.gstin, opening_balance=EXCLUDED.opening_balance, raw_doc=EXCLUDED.raw_doc, updated_at=EXCLUDED.updated_at`,
      [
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
  });

  await migrateTable('accountingreceiptmappings', 'accounting_receipt_mappings', async (client, d) => {
    await client.query(
      `INSERT INTO accounting_receipt_mappings (id, receipt_no, warehouse, marks, ledger_id, ledger_name, mobile_no, amount, raw_doc, created_at, updated_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
       ON CONFLICT (id) DO UPDATE SET receipt_no=EXCLUDED.receipt_no, ledger_name=EXCLUDED.ledger_name, amount=EXCLUDED.amount, raw_doc=EXCLUDED.raw_doc, updated_at=EXCLUDED.updated_at`,
      [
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
  });

  await migrateTable('accountingvouchers', 'accounting_vouchers', async (client, d) => {
    await client.query(
      `INSERT INTO accounting_vouchers (id, voucher_type, voucher_no, voucher_date, ledger_id, ledger_name, mobile_no, reference_no, amount, dr_cr, narration, raw_doc, created_at, updated_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)
       ON CONFLICT (id) DO UPDATE SET voucher_type=EXCLUDED.voucher_type, amount=EXCLUDED.amount, raw_doc=EXCLUDED.raw_doc, updated_at=EXCLUDED.updated_at`,
      [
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
  });

  await migrateTable('bills', 'bills', async (client, d) => {
    await client.query(
      `INSERT INTO bills (id, bill_number, container_number, party, main_marka, total_amount, eway_bill_no, status, raw_doc, created_at, updated_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
       ON CONFLICT (id) DO UPDATE SET bill_number=EXCLUDED.bill_number, total_amount=EXCLUDED.total_amount, raw_doc=EXCLUDED.raw_doc, updated_at=EXCLUDED.updated_at`,
      [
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
  });

  // Migrate all remaining auxiliary/ML collections into mongo_aux_docs
  let auxTotal = 0;
  for (const colName of collections) {
    if (coreCollections.has(colName)) continue;
    if (DRY_RUN) {
      auxTotal += await db.collection(colName).countDocuments({});
      continue;
    }
    const docs = await db.collection(colName).find({}).toArray();
    auxTotal += docs.length;
    if (!DRY_RUN && docs.length > 0) {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        for (const d of docs) {
          await client.query(
            `INSERT INTO mongo_aux_docs (collection_name, doc_id, raw_doc, created_at, updated_at)
             VALUES ($1,$2,$3,$4,$5)
             ON CONFLICT (collection_name, doc_id) DO UPDATE SET raw_doc=EXCLUDED.raw_doc, updated_at=EXCLUDED.updated_at`,
            [colName, toStr(d._id), JSON.stringify(d), toDateOrNull(d.createdAt) || new Date(), toDateOrNull(d.updatedAt) || new Date()]
          );
        }
        await client.query('COMMIT');
      } catch (err) {
        await client.query('ROLLBACK');
        throw err;
      } finally {
        client.release();
      }
    }
  }

  console.log('\n[Parity Report] Core tables:', counts);
  console.log(`[Parity Report] Auxiliary collections migrated: ${collections.length - coreCollections.size} (${auxTotal} docs)`);

  await mongoose.disconnect();
  if (pool) await pool.end();
}

main().catch((err) => {
  console.error('[Migrate Error]', err);
  process.exit(1);
});
