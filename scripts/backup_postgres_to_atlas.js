/**
 * Safe Midnight PostgreSQL -> MongoDB Atlas Backup Script
 *
 * Reads all tables from PostgreSQL (DATABASE_URL / POSTGRES_URL) and writes
 * snapshots into a SEPARATE MongoDB Atlas database (`cargo_tracker_v2_pg_backup`
 * by default, or ATLAS_BACKUP_DB) so it NEVER clashes with or overwrites the
 * live `cargo_tracker_v2` collections used by Vercel.
 *
 * Usage:
 *   node --env-file=.env scripts/backup_postgres_to_atlas.js
 */
const mongoose = require('mongoose');
const { Pool } = require('pg');

const CORE_TABLES = [
  'users',
  'warehouses',
  'containers',
  'warehouse_receipts',
  'shipments',
  'receipt_trackings',
  'accounting_ledgers',
  'accounting_receipt_mappings',
  'accounting_vouchers',
  'bills',
  'mongo_aux_docs',
];

async function connectMongoWithRetry(uri) {
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      await mongoose.connect(uri, { family: 4, serverSelectionTimeoutMS: 20000 });
      return;
    } catch (err) {
      if (attempt === 3) throw err;
      await new Promise((r) => setTimeout(r, 1500 * attempt));
    }
  }
}

async function main() {
  const pgUrl = process.env.DATABASE_URL || process.env.POSTGRES_URL;
  const mongoUri = process.env.ATLAS_BACKUP_URI || process.env.MONGO_URI;
  const backupDbName = process.env.ATLAS_BACKUP_DB || 'cargo_tracker_v2_pg_backup';

  if (!pgUrl) throw new Error('DATABASE_URL (or POSTGRES_URL) is required');
  if (!mongoUri) throw new Error('ATLAS_BACKUP_URI or MONGO_URI is required');
  if (backupDbName === 'cargo_tracker_v2') {
    throw new Error('Refusing to overwrite live cargo_tracker_v2 database; set a separate ATLAS_BACKUP_DB');
  }

  const needsSsl = pgUrl.includes('supabase.co') || pgUrl.includes('supabase.com') || pgUrl.includes('sslmode=require');
  const pool = new Pool({
    connectionString: pgUrl,
    ssl: needsSsl ? { rejectUnauthorized: false } : undefined,
  });
  await connectMongoWithRetry(mongoUri);
  const backupDb = mongoose.connection.useDb(backupDbName, { useCache: false }).db;
  const syncedAt = new Date();
  const summary = {};

  try {
    for (const table of CORE_TABLES) {
      const { rows } = await pool.query(`SELECT * FROM ${table}`);
      const colName = `pg_backup_${table}`;
      const col = backupDb.collection(colName);

      if (rows.length === 0) {
        summary[table] = 0;
        continue;
      }

      const ops = rows.map((row) => {
        const key = table === 'mongo_aux_docs' ? `${row.collection_name}:${row.doc_id}` : String(row.id);
        return {
          replaceOne: {
            filter: { _pgKey: key },
            replacement: { _pgKey: key, _syncedAt: syncedAt, ...row },
            upsert: true,
          },
        };
      });

      for (let i = 0; i < ops.length; i += 500) {
        await col.bulkWrite(ops.slice(i, i + 500), { ordered: false });
      }
      summary[table] = rows.length;
    }

    await backupDb.collection('pg_backup_meta').insertOne({
      syncedAt,
      backupDbName,
      tables: summary,
    });

    console.log(`[PG->Atlas Backup] Completed at ${syncedAt.toISOString()} into DB "${backupDbName}":`, summary);
  } finally {
    await mongoose.disconnect();
    await pool.end();
  }
}

main().catch((err) => {
  console.error('[PG->Atlas Backup Error]', err);
  process.exit(1);
});
