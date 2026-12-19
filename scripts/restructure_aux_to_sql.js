/**
 * Migrate all structured auxiliary, log, and ML collections out of `mongo_aux_docs`
 * into their dedicated native PostgreSQL tables defined in `lib/pgAuxSpecs.json`.
 *
 * Usage:
 *   node --env-file=.env scripts/restructure_aux_to_sql.js
 *   node --env-file=.env scripts/restructure_aux_to_sql.js --keep-old
 */
'use strict';

const fs = require('fs');
const path = require('path');
const { Pool } = require('pg');
const { getAuxSpec, getAllAuxSpecs, upsertAuxBatchToQueryable } = require('../lib/pgAuxCore.js');

const KEEP_OLD = process.argv.includes('--keep-old');

function loadEnvFallback() {
  if (process.env.DATABASE_URL) return;
  const envPath = path.join(process.cwd(), '.env');
  if (!fs.existsSync(envPath)) return;
  for (const rawLine of fs.readFileSync(envPath, 'utf8').split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eqIdx = line.indexOf('=');
    if (eqIdx <= 0) continue;
    const key = line.slice(0, eqIdx).trim();
    let val = line.slice(eqIdx + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    if (!(key in process.env)) process.env[key] = val;
  }
}

async function main() {
  loadEnvFallback();
  const dbUrl = process.env.DATABASE_URL;
  if (!dbUrl) {
    throw new Error('DATABASE_URL is not set');
  }

  const pool = new Pool({ connectionString: dbUrl, max: 5 });
  try {
    const sqlPath = path.join(process.cwd(), 'sql', '002_aux_tables_restructure.sql');
    const ddl = fs.readFileSync(sqlPath, 'utf8');
    await pool.query(ddl);
    console.log(`[Restructure] Applied 002_aux_tables_restructure.sql (${getAllAuxSpecs().length} tables).`);

    const groupRes = await pool.query(
      `SELECT collection_name, COUNT(*)::int AS cnt
       FROM mongo_aux_docs
       GROUP BY collection_name
       ORDER BY cnt DESC, collection_name ASC`
    );

    const groups = groupRes.rows;
    if (groups.length === 0) {
      console.log('[Restructure] mongo_aux_docs is already empty (0 rows). Running ANALYZE on all aux tables...');
      for (const spec of getAllAuxSpecs()) {
        await pool.query(`ANALYZE ${spec.table}`);
      }
      return;
    }

    const unmapped = groups.filter((g) => !getAuxSpec(g.collection_name));
    if (unmapped.length > 0) {
      throw new Error(
        `Refusing to migrate: unmapped collections in mongo_aux_docs: ${unmapped
          .map((u) => `${u.collection_name}(${u.cnt})`)
          .join(', ')}`
      );
    }

    let totalSrcRows = 0;
    const summary = [];

    for (const grp of groups) {
      const colName = grp.collection_name;
      const spec = getAuxSpec(colName);
      totalSrcRows += grp.cnt;

      let lastId = null;
      let processed = 0;
      const client = await pool.connect();
      try {
        while (true) {
          const batchRes = await client.query(
            `SELECT doc_id, raw_doc, created_at, updated_at
             FROM mongo_aux_docs
             WHERE collection_name = $1 AND ($2::text IS NULL OR doc_id > $2)
             ORDER BY doc_id ASC
             LIMIT 400`,
            [colName, lastId]
          );
          if (batchRes.rows.length === 0) break;

          const items = batchRes.rows.map((r) => {
            const rawObj = r.raw_doc && typeof r.raw_doc === 'object' ? r.raw_doc : {};
            const docWithId = rawObj._id !== undefined ? rawObj : { ...rawObj, _id: r.doc_id };
            return {
              id: r.doc_id,
              doc: docWithId,
              rawJson: JSON.stringify(rawObj),
              createdAt: r.created_at || new Date(),
              updatedAt: r.updated_at || r.created_at || new Date(),
            };
          });

          await client.query('BEGIN');
          await upsertAuxBatchToQueryable(client, spec, items);
          await client.query('COMMIT');

          processed += items.length;
          lastId = batchRes.rows[batchRes.rows.length - 1].doc_id;
        }

        const parityRes = await client.query(
          `SELECT
             (SELECT COUNT(*)::int FROM mongo_aux_docs WHERE collection_name = $1) AS src_cnt,
             (SELECT COUNT(*)::int FROM ${spec.table}) AS dst_total,
             (SELECT COUNT(*)::int FROM mongo_aux_docs m
              WHERE m.collection_name = $1
                AND NOT EXISTS (SELECT 1 FROM ${spec.table} t WHERE t.id = m.doc_id)) AS missing_cnt`,
          [colName]
        );
        const { src_cnt, dst_total, missing_cnt } = parityRes.rows[0];
        if (missing_cnt > 0 || processed < src_cnt) {
          throw new Error(
            `Parity verification failed for ${colName} -> ${spec.table}: src=${src_cnt}, processed=${processed}, missing=${missing_cnt}, dst_total=${dst_total}`
          );
        }

        if (!KEEP_OLD) {
          await client.query(`DELETE FROM mongo_aux_docs WHERE collection_name = $1`, [colName]);
        }
        await client.query(`ANALYZE ${spec.table}`);
        summary.push({ collection: colName, table: spec.table, migrated: processed, dstTotal: dst_total });
        console.log(`[Restructure] ${colName} -> ${spec.table}: migrated=${processed}, dst_total=${dst_total}, missing=0`);
      } catch (err) {
        try {
          await client.query('ROLLBACK');
        } catch {
          // ignore
        }
        throw err;
      } finally {
        client.release();
      }
    }

    const remRes = await pool.query(`SELECT COUNT(*)::int AS cnt FROM mongo_aux_docs`);
    const remaining = remRes.rows[0].cnt;
    if (!KEEP_OLD && remaining !== 0) {
      throw new Error(`Expected mongo_aux_docs to be empty after migration, found ${remaining} rows`);
    }
    await pool.query(`ANALYZE mongo_aux_docs`);

    console.log(
      `\n[Restructure Complete] Collections=${summary.length}, SourceRowsMigrated=${totalSrcRows}, RemainingInMongoAuxDocs=${remaining}`
    );
  } finally {
    await pool.end();
  }
}

main().catch((err) => {
  console.error('[Restructure Error]', err);
  process.exit(1);
});
