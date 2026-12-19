/**
 * Hostinger Local PostgreSQL -> Supabase PostgreSQL Backup Script
 *
 * Syncs all tables from primary DATABASE_URL (Hostinger 127.0.0.1:5432/eta_usi)
 * to SUPABASE_BACKUP_URL (Supabase PostgreSQL) using idempotent batch upserts.
 *
 * Usage:
 *   node --env-file=.env scripts/backup_postgres_to_supabase.js
 */
const fs = require('fs');
const path = require('path');
const { Pool } = require('pg');
const { getAllAuxSpecs } = require('../lib/pgAuxCore.js');

const TABLES = [
  { name: 'users', pk: ['id'] },
  { name: 'warehouses', pk: ['id'] },
  { name: 'containers', pk: ['id'] },
  { name: 'warehouse_receipts', pk: ['id'] },
  { name: 'shipments', pk: ['id'] },
  { name: 'receipt_trackings', pk: ['id'] },
  { name: 'accounting_ledgers', pk: ['id'] },
  { name: 'accounting_receipt_mappings', pk: ['id'] },
  { name: 'accounting_vouchers', pk: ['id'] },
  { name: 'bills', pk: ['id'] },
  ...getAllAuxSpecs().map((s) => ({ name: s.table, pk: ['id'] })),
  { name: 'mongo_aux_docs', pk: ['collection_name', 'doc_id'] },
];

function makePool(url) {
  const needsSsl = url.includes('supabase.co') || url.includes('supabase.com') || url.includes('sslmode=require');
  return new Pool({
    connectionString: url,
    ssl: needsSsl ? { rejectUnauthorized: false } : undefined,
  });
}

async function main() {
  const srcUrl = process.env.DATABASE_URL || process.env.POSTGRES_URL;
  const dstUrl = process.env.SUPABASE_BACKUP_URL;
  if (!srcUrl) throw new Error('DATABASE_URL is required');
  if (!dstUrl) throw new Error('SUPABASE_BACKUP_URL is required');

  const src = makePool(srcUrl);
  const dst = makePool(dstUrl);

  try {
    const schemaSql = fs.readFileSync(path.join(process.cwd(), 'sql', '001_init_schema.sql'), 'utf8');
    await dst.query(schemaSql);
    const auxSchemaPath = path.join(process.cwd(), 'sql', '002_aux_tables_restructure.sql');
    if (fs.existsSync(auxSchemaPath)) {
      await dst.query(fs.readFileSync(auxSchemaPath, 'utf8'));
    }

    const summary = {};
    for (const tbl of TABLES) {
      const { rows } = await src.query(`SELECT * FROM ${tbl.name}`);
      if (rows.length === 0) {
        summary[tbl.name] = 0;
        continue;
      }

      const cols = Object.keys(rows[0]);
      const updateCols = cols.filter((c) => !tbl.pk.includes(c));
      const setClause = updateCols.map((c) => `${c}=EXCLUDED.${c}`).join(', ');
      const chunkSize = 50;

      const client = await dst.connect();
      try {
        await client.query('BEGIN');
        for (let i = 0; i < rows.length; i += chunkSize) {
          const batch = rows.slice(i, i + chunkSize);
          const params = [];
          const placeholders = batch.map((row, rIdx) => {
            const base = rIdx * cols.length;
            for (const c of cols) {
              const val = row[c];
              params.push(val !== null && typeof val === 'object' && !(val instanceof Date) ? JSON.stringify(val) : val);
            }
            return `(${cols.map((_, cIdx) => `$${base + cIdx + 1}`).join(',')})`;
          });
          await client.query(
            `INSERT INTO ${tbl.name} (${cols.join(',')}) VALUES ${placeholders.join(',')}
             ON CONFLICT (${tbl.pk.join(',')}) DO UPDATE SET ${setClause}`,
            params
          );
        }
        await client.query('COMMIT');
        summary[tbl.name] = rows.length;
        console.log(`[Backup -> Supabase] ${tbl.name}: ${rows.length} rows synced`);
      } catch (err) {
        await client.query('ROLLBACK');
        throw err;
      } finally {
        client.release();
      }
    }

    console.log('[Backup -> Supabase] Complete:', summary);
  } finally {
    await src.end();
    await dst.end();
  }
}

main().catch((err) => {
  console.error('[Backup -> Supabase Error]', err);
  process.exit(1);
});
