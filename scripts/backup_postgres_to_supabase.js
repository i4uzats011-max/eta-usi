/**
 * Hostinger Local PostgreSQL -> Supabase PostgreSQL Backup Script
 *
 * Syncs all tables from primary DATABASE_URL (Hostinger 127.0.0.1:5432/eta_usi)
 * to SUPABASE_BACKUP_URL (Supabase PostgreSQL) using idempotent batch upserts,
 * verifies 100% row-count completion per table, and writes live telemetry to
 * ml_customs/data/supabase_backup_status.json for the Developer Tab.
 *
 * Scheduled via cron: 30 18 * * * (UTC) = 12:00 AM IST (Midnight Daily)
 */
const fs = require('fs');
const path = require('path');
const { Pool } = require('pg');
const { getAllAuxSpecs } = require('../lib/pgAuxCore.js');

function loadEnvFileIfExists(filePath) {
  try {
    if (!fs.existsSync(filePath)) return;
    const lines = fs.readFileSync(filePath, 'utf8').split(/\r?\n/);
    for (const raw of lines) {
      const line = raw.trim();
      if (!line || line.startsWith('#')) continue;
      const eq = line.indexOf('=');
      if (eq <= 0) continue;
      const k = line.slice(0, eq).trim();
      let v = line.slice(eq + 1).trim();
      if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) {
        v = v.slice(1, -1);
      }
      if (!(k in process.env) || !process.env[k]) {
        process.env[k] = v;
      }
    }
  } catch {
    // non-fatal
  }
}

const ROOT_DIR = path.resolve(__dirname, '..');
loadEnvFileIfExists(path.join(ROOT_DIR, '.env.local'));
loadEnvFileIfExists(path.join(ROOT_DIR, '.env'));

const STATUS_PATH = path.join(ROOT_DIR, 'ml_customs', 'data', 'supabase_backup_status.json');

// Exclude pure rebuildable ML float-embedding caches & empty legacy tables so Supabase 500MB free tier stays healthy (<300MB)
// while 100% of all business, accounting, billing, shipments, warehouse, containers, tracking, dispatch, khata, and WhatsApp data backs up cleanly.
const EXCLUDED_BLOAT_TABLES = new Set([
  'customs_ml_vectors', // 252MB+ rebuildable float embeddings (primary copy stays on Hostinger VPS 193GB disk)
  'mongo_aux_docs', // Legacy pre-migration duplicate table (0 rows on primary VPS)
]);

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
  ...getAllAuxSpecs()
    .filter((s) => !EXCLUDED_BLOAT_TABLES.has(s.table))
    .map((s) => ({ name: s.table, pk: ['id'] })),
];

function fmtIst(dateObj) {
  const ist = new Date(dateObj.getTime() + 5.5 * 3600 * 1000);
  return ist.toISOString().replace('T', ' ').slice(0, 19) + ' IST';
}

function readExistingStatus() {
  try {
    if (fs.existsSync(STATUS_PATH)) {
      const parsed = JSON.parse(fs.readFileSync(STATUS_PATH, 'utf8'));
      if (parsed && typeof parsed === 'object') return parsed;
    }
  } catch {
    // ignore corrupt
  }
  return { history: [] };
}

function writeStatusAtomic(payload) {
  try {
    fs.mkdirSync(path.dirname(STATUS_PATH), { recursive: true });
    const tmp = STATUS_PATH + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(payload, null, 2), 'utf8');
    fs.renameSync(tmp, STATUS_PATH);
  } catch (err) {
    console.error('[Backup Status Write Warning]', err.message);
  }
}

function makePool(url) {
  const needsSsl = url.includes('supabase.co') || url.includes('supabase.com') || url.includes('sslmode=require');
  return new Pool({
    connectionString: url,
    ssl: needsSsl ? { rejectUnauthorized: false } : undefined,
    connectionTimeoutMillis: 20000,
    idleTimeoutMillis: 30000,
  });
}

async function main() {
  const triggerArg = process.argv.find((a) => a.startsWith('--trigger='));
  const trigger = triggerArg ? triggerArg.split('=')[1] : 'manual';
  const startedAt = new Date();
  const prevState = readExistingStatus();
  const history = Array.isArray(prevState.history) ? prevState.history.slice(0, 29) : [];

  const srcUrl = process.env.DATABASE_URL || process.env.POSTGRES_URL;
  const dstUrl = process.env.SUPABASE_BACKUP_URL;

  const baseState = {
    scheduleCronUtc: '30 18 * * *',
    scheduleDisplayIst: '12:00 AM IST (Midnight Daily)',
    lastTrigger: trigger,
    status: 'RUNNING',
    is100Percent: false,
    completionPercent: 0,
    startedAt: startedAt.toISOString(),
    startedAtIst: fmtIst(startedAt),
    completedAt: null,
    completedAtIst: null,
    durationMs: 0,
    totalTables: TABLES.length,
    completedTables: 0,
    failedTables: 0,
    totalSourceRows: 0,
    totalSyncedRows: 0,
    totalVerifiedDestRows: 0,
    errorMessage: '',
    tables: TABLES.map((t) => ({
      name: t.name,
      sourceRows: 0,
      syncedRows: 0,
      verifiedDestRows: 0,
      matchPercent: 0,
      status: 'PENDING',
      error: '',
    })),
    history,
  };
  writeStatusAtomic(baseState);

  if (!srcUrl) throw new Error('DATABASE_URL is required');
  if (!dstUrl) throw new Error('SUPABASE_BACKUP_URL is required');

  const src = makePool(srcUrl);
  const dst = makePool(dstUrl);

  try {
    const schemaSql = fs.readFileSync(path.join(ROOT_DIR, 'sql', '001_init_schema.sql'), 'utf8');
    await dst.query(schemaSql);
    const auxSchemaPath = path.join(ROOT_DIR, 'sql', '002_aux_tables_restructure.sql');
    if (fs.existsSync(auxSchemaPath)) {
      await dst.query(fs.readFileSync(auxSchemaPath, 'utf8'));
    }

    let completedTables = 0;
    let failedTables = 0;
    let totalSourceRows = 0;
    let totalSyncedRows = 0;
    let totalVerifiedDestRows = 0;

    for (let idx = 0; idx < TABLES.length; idx++) {
      const tbl = TABLES[idx];
      const tEntry = baseState.tables[idx];
      tEntry.status = 'SYNCING';
      writeStatusAtomic(baseState);

      try {
        const { rows } = await src.query(`SELECT * FROM ${tbl.name}`);
        tEntry.sourceRows = rows.length;
        totalSourceRows += rows.length;

        if (rows.length > 0) {
          // Query exact JSON / JSONB columns so primitive values (strings/numbers/booleans) stored in JSONB are ALWAYS JSON.stringify'd
          const colTypeRes = await dst.query(
            `SELECT column_name, data_type FROM information_schema.columns WHERE table_schema = 'public' AND table_name = $1`,
            [tbl.name],
          );
          const jsonCols = new Set(
            (colTypeRes.rows || [])
              .filter((r) => r.data_type === 'json' || r.data_type === 'jsonb')
              .map((r) => r.column_name),
          );

          const cols = Object.keys(rows[0]);
          const updateCols = cols.filter((c) => !tbl.pk.includes(c));
          const setClause =
            updateCols.length > 0
              ? updateCols.map((c) => `${c}=EXCLUDED.${c}`).join(', ')
              : `${tbl.pk[0]}=EXCLUDED.${tbl.pk[0]}`;
          // Dynamic batch size (fast yet safely under Postgres 65,535 bind-param limit)
          const chunkSize = Math.max(25, Math.min(250, Math.floor(25000 / Math.max(1, cols.length))));

          const client = await dst.connect();
          try {
            await client.query('BEGIN');
            for (let i = 0; i < rows.length; i += chunkSize) {
              const batch = rows.slice(i, i + chunkSize);
              const params = [];
              const placeholders = batch.map((row, rIdx) => {
                const base = rIdx * cols.length;
                for (const c of cols) {
                  let val = row[c];
                  if (val === undefined) val = null;
                  if (val !== null) {
                    if (jsonCols.has(c)) {
                      val = JSON.stringify(val).replace(/\\u0000/g, '');
                    } else if (typeof val === 'object' && !(val instanceof Date) && !Buffer.isBuffer(val)) {
                      val = JSON.stringify(val).replace(/\\u0000/g, '');
                    } else if (typeof val === 'string' && val.includes('\u0000')) {
                      val = val.replace(/\u0000/g, '');
                    }
                  }
                  params.push(val);
                }
                return `(${cols.map((_, cIdx) => `$${base + cIdx + 1}`).join(',')})`;
              });
              await client.query(
                `INSERT INTO ${tbl.name} (${cols.join(',')}) VALUES ${placeholders.join(',')}
                 ON CONFLICT (${tbl.pk.join(',')}) DO UPDATE SET ${setClause}`,
                params,
              );
            }
            await client.query('COMMIT');
            tEntry.syncedRows = rows.length;
            totalSyncedRows += rows.length;
          } catch (err) {
            await client.query('ROLLBACK').catch(() => {});
            throw err;
          } finally {
            client.release();
          }
        }

        // Verify actual Supabase destination row count
        const verRes = await dst.query(`SELECT COUNT(*)::int AS cnt FROM ${tbl.name}`);
        const dstCount = Number(verRes.rows?.[0]?.cnt || 0);
        tEntry.verifiedDestRows = dstCount;
        totalVerifiedDestRows += dstCount;
        tEntry.matchPercent =
          tEntry.sourceRows === 0 ? 100 : Math.min(100, Math.round((dstCount / tEntry.sourceRows) * 100));
        tEntry.status = tEntry.matchPercent >= 100 ? 'OK' : 'PARTIAL';
        completedTables++;
        console.log(
          `[Backup -> Supabase] ${tbl.name}: src=${tEntry.sourceRows} synced=${tEntry.syncedRows} dst=${dstCount} (${tEntry.matchPercent}%)`,
        );
      } catch (tblErr) {
        failedTables++;
        tEntry.status = 'FAILED';
        tEntry.error = String(tblErr?.message || tblErr).slice(0, 220);
        console.error(`[Backup -> Supabase] TABLE FAILED ${tbl.name}:`, tEntry.error);
      }

      baseState.completedTables = completedTables;
      baseState.failedTables = failedTables;
      baseState.totalSourceRows = totalSourceRows;
      baseState.totalSyncedRows = totalSyncedRows;
      baseState.totalVerifiedDestRows = totalVerifiedDestRows;
      baseState.completionPercent = Math.round(((completedTables) / TABLES.length) * 100);
      baseState.durationMs = Date.now() - startedAt.getTime();
      writeStatusAtomic(baseState);
    }

    const finishedAt = new Date();
    const allTablesVerified100 =
      failedTables === 0 &&
      completedTables === TABLES.length &&
      baseState.tables.every((t) => t.status === 'OK' && t.matchPercent === 100);

    const rowPct =
      totalSourceRows === 0
        ? 100
        : Math.min(100, Math.round((totalSyncedRows / totalSourceRows) * 100));
    const tablePct = Math.round((completedTables / TABLES.length) * 100);
    const finalPct = allTablesVerified100 ? 100 : Math.min(99, Math.round((rowPct + tablePct) / 2));

    baseState.status = allTablesVerified100 ? 'COMPLETED_100%' : failedTables === TABLES.length ? 'FAILED' : 'PARTIAL';
    baseState.is100Percent = allTablesVerified100;
    baseState.completionPercent = finalPct;
    baseState.completedAt = finishedAt.toISOString();
    baseState.completedAtIst = fmtIst(finishedAt);
    baseState.durationMs = finishedAt.getTime() - startedAt.getTime();

    const runSummary = {
      startedAt: baseState.startedAt,
      completedAt: baseState.completedAt,
      completedAtIst: baseState.completedAtIst,
      trigger,
      status: baseState.status,
      is100Percent: baseState.is100Percent,
      completionPercent: baseState.completionPercent,
      completedTables,
      totalTables: TABLES.length,
      failedTables,
      totalSourceRows,
      totalSyncedRows,
      durationMs: baseState.durationMs,
    };
    baseState.history = [runSummary, ...history].slice(0, 30);
    writeStatusAtomic(baseState);

    console.log(
      `[Backup -> Supabase] FINISHED status=${baseState.status} pct=${finalPct}% tables=${completedTables}/${TABLES.length} rows=${totalSyncedRows}/${totalSourceRows} durationMs=${baseState.durationMs}`,
    );

    if (!allTablesVerified100) {
      process.exitCode = 1;
    }
  } catch (fatalErr) {
    const finishedAt = new Date();
    baseState.status = 'FAILED';
    baseState.is100Percent = false;
    baseState.errorMessage = String(fatalErr?.message || fatalErr).slice(0, 400);
    baseState.completedAt = finishedAt.toISOString();
    baseState.completedAtIst = fmtIst(finishedAt);
    baseState.durationMs = finishedAt.getTime() - startedAt.getTime();
    baseState.history = [
      {
        startedAt: baseState.startedAt,
        completedAt: baseState.completedAt,
        completedAtIst: baseState.completedAtIst,
        trigger,
        status: 'FAILED',
        is100Percent: false,
        completionPercent: baseState.completionPercent,
        completedTables: baseState.completedTables,
        totalTables: TABLES.length,
        failedTables: TABLES.length - baseState.completedTables,
        totalSourceRows: baseState.totalSourceRows,
        totalSyncedRows: baseState.totalSyncedRows,
        durationMs: baseState.durationMs,
        errorMessage: baseState.errorMessage,
      },
      ...history,
    ].slice(0, 30);
    writeStatusAtomic(baseState);
    throw fatalErr;
  } finally {
    await src.end().catch(() => {});
    await dst.end().catch(() => {});
  }
}

main().catch((err) => {
  console.error('[Backup -> Supabase Error]', err);
  process.exit(1);
});
