/**
 * PostgreSQL Schema, ACID Transaction & Search Parity Verification Test
 * Usage: node --env-file=.env scripts/test_postgres_migration.js
 */
const { Pool } = require('pg');
const fs = require('fs');
const path = require('path');

async function main() {
  const pgUrl = process.env.DATABASE_URL || process.env.POSTGRES_URL;
  if (!pgUrl) {
    console.error('DATABASE_URL is not set. Skipping live PG connection test.');
    process.exit(1);
  }
  const needsSsl = pgUrl.includes('supabase.co') || pgUrl.includes('supabase.com') || pgUrl.includes('sslmode=require');
  const pool = new Pool({
    connectionString: pgUrl,
    ssl: needsSsl ? { rejectUnauthorized: false } : undefined,
  });

  // 1. Verify schema applies cleanly
  const schemaSql = fs.readFileSync(path.join(process.cwd(), 'sql', '001_init_schema.sql'), 'utf8');
  await pool.query(schemaSql);
  console.log('1. Schema applied: OK');

  // 2. Verify ACID rollback works
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query(`INSERT INTO warehouses (id, code, name) VALUES ('__test_acid__', '__TEST__', 'Test WH') ON CONFLICT (id) DO NOTHING`);
    await client.query('ROLLBACK');
    const check = await client.query(`SELECT id FROM warehouses WHERE id = '__test_acid__'`);
    if (check.rows.length !== 0) throw new Error('ACID rollback failed!');
    console.log('2. ACID Transaction Rollback: OK');
  } finally {
    client.release();
  }

  // 3. Benchmark indexed receipt & marka queries
  const t1 = Date.now();
  const r1 = await pool.query(`SELECT id, receipt, warehouse, main_marka, status FROM shipments WHERE receipt = $1`, ['261109021']);
  console.log(`3. Receipt 261109021 query (${Date.now() - t1} ms): ${r1.rows.length} rows`);

  const t2 = Date.now();
  const r2 = await pool.query(`SELECT DISTINCT main_marka FROM shipments WHERE main_marka ILIKE $1 LIMIT 50`, ['%KNA%']);
  console.log(`4. Marka KNA query (${Date.now() - t2} ms): ${r2.rows.length} rows`);

  await pool.end();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
