'use strict';

const rawAuxSpecs = require('./pgAuxSpecs.json');

const PG_INT64_MIN = BigInt('-9223372036854775808');
const PG_INT64_MAX = BigInt('9223372036854775807');
const RESERVED_BASE_COLS = new Set(['id', 'created_at', 'updated_at', 'raw_doc']);
const IDENT_RE = /^[a-z_][a-z0-9_]*$/;

function assertSafeIdent(ident) {
  if (!IDENT_RE.test(ident)) {
    throw new Error(`Unsafe SQL identifier in pgAuxSpecs: ${ident}`);
  }
  return ident;
}

const ALL_AUX_SPECS = Array.isArray(rawAuxSpecs)
  ? rawAuxSpecs
  : Array.isArray(rawAuxSpecs && rawAuxSpecs.tables)
    ? rawAuxSpecs.tables
    : [];

const AUX_BY_COLLECTION = new Map();
const AUX_BY_TABLE = new Map();

for (const spec of ALL_AUX_SPECS) {
  assertSafeIdent(spec.table);
  for (const col of spec.cols) {
    assertSafeIdent(col.col);
  }
  AUX_BY_COLLECTION.set(spec.collection.toLowerCase(), spec);
  AUX_BY_TABLE.set(spec.table.toLowerCase(), spec);
}

/** Return all configured dedicated auxiliary SQL table specs. */
function getAllAuxSpecs() {
  return ALL_AUX_SPECS;
}

/** Look up a dedicated SQL table spec by Mongo/Mongoose collection name (case-insensitive). */
function getAuxSpec(collectionName) {
  if (!collectionName) return null;
  return AUX_BY_COLLECTION.get(String(collectionName).trim().toLowerCase()) || null;
}

/** Look up an aux spec by PostgreSQL table name (case-insensitive). */
function getAuxSpecByTable(tableName) {
  if (!tableName) return null;
  return AUX_BY_TABLE.get(String(tableName).trim().toLowerCase()) || null;
}

/** Return true when collectionName maps to a dedicated native SQL aux table. */
function isAuxDedicatedTable(collectionName) {
  return getAuxSpec(collectionName) !== null;
}

/** Return dedicated PostgreSQL table name for collectionName, or null if none. */
function getTableForCollection(collectionName) {
  const spec = getAuxSpec(collectionName);
  return spec ? spec.table : null;
}

function sqlTypeFor(colType) {
  switch (colType) {
    case 'text':
      return 'TEXT';
    case 'num':
      return 'DOUBLE PRECISION';
    case 'bigint':
      return 'BIGINT';
    case 'bool':
      return 'BOOLEAN';
    case 'date':
      return 'TIMESTAMPTZ';
    case 'jsonb':
      return 'JSONB';
    default:
      throw new Error(`Unsupported aux column type: ${colType}`);
  }
}

/** Generate idempotent PostgreSQL DDL (tables + B-tree/GIN indexes) for all aux collections. */
function generateAuxSchemaSql(options) {
  const includeRawGin = !options || options.includeRawGin !== false;
  const statements = [
    '-- Auto-generated native SQL schema for all structured auxiliary, log, and ML collections.',
    '-- Safe to execute multiple times (CREATE TABLE IF NOT EXISTS / CREATE INDEX IF NOT EXISTS).',
    '',
  ];

  for (const spec of ALL_AUX_SPECS) {
    const tbl = assertSafeIdent(spec.table);
    const colLines = ['  id TEXT PRIMARY KEY'];
    const seenCols = new Set(['id']);

    for (const c of spec.cols) {
      const col = assertSafeIdent(c.col);
      if (RESERVED_BASE_COLS.has(col) || seenCols.has(col)) continue;
      seenCols.add(col);
      colLines.push(`  ${col} ${sqlTypeFor(c.type)}`);
    }

    colLines.push('  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()');
    colLines.push('  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()');
    colLines.push(`  raw_doc JSONB NOT NULL DEFAULT '{}'::jsonb`);

    statements.push(`CREATE TABLE IF NOT EXISTS ${tbl} (\n${colLines.join(',\n')}\n);`);

    let hasCreatedAtIdx = false;
    let hasUpdatedAtIdx = false;
    const createdIndexNames = new Set();

    for (const c of spec.cols) {
      const col = assertSafeIdent(c.col);
      const shouldIndex = Boolean(c.idx || c.filter || c.sortDesc || c.distinct);
      if (!shouldIndex) continue;

      if (c.type === 'jsonb') {
        const idxName = `idx_${tbl}_${col}_gin`;
        if (!createdIndexNames.has(idxName)) {
          createdIndexNames.add(idxName);
          statements.push(`CREATE INDEX IF NOT EXISTS ${idxName} ON ${tbl} USING GIN (${col});`);
        }
        continue;
      }

      if (c.filter === 'lower') {
        const idxLower = `idx_${tbl}_${col}_lower`;
        if (!createdIndexNames.has(idxLower)) {
          createdIndexNames.add(idxLower);
          statements.push(`CREATE INDEX IF NOT EXISTS ${idxLower} ON ${tbl} (LOWER(${col}));`);
        }
      }

      if (c.sortDesc) {
        const idxDesc = `idx_${tbl}_${col}_desc`;
        if (!createdIndexNames.has(idxDesc)) {
          createdIndexNames.add(idxDesc);
          statements.push(`CREATE INDEX IF NOT EXISTS ${idxDesc} ON ${tbl} (${col} DESC);`);
        }
        if (col === 'created_at') hasCreatedAtIdx = true;
        if (col === 'updated_at') hasUpdatedAtIdx = true;
      } else if (c.idx || c.distinct || c.filter === 'eq' || c.filter === 'dateRange') {
        const idxPlain = `idx_${tbl}_${col}`;
        if (!createdIndexNames.has(idxPlain)) {
          createdIndexNames.add(idxPlain);
          statements.push(`CREATE INDEX IF NOT EXISTS ${idxPlain} ON ${tbl} (${col});`);
        }
        if (col === 'created_at') hasCreatedAtIdx = true;
        if (col === 'updated_at') hasUpdatedAtIdx = true;
      }
    }

    if (!hasCreatedAtIdx) {
      statements.push(`CREATE INDEX IF NOT EXISTS idx_${tbl}_created_at_desc ON ${tbl} (created_at DESC);`);
    }

    if (!hasUpdatedAtIdx) {
      statements.push(`CREATE INDEX IF NOT EXISTS idx_${tbl}_updated_at_desc ON ${tbl} (updated_at DESC);`);
    }

    if (includeRawGin) {
      statements.push(`CREATE INDEX IF NOT EXISTS idx_${tbl}_raw_doc_gin ON ${tbl} USING GIN (raw_doc);`);
    }

    statements.push('');
  }

  return statements.join('\n');
}

function readDocField(doc, fieldPath) {
  if (!doc || typeof doc !== 'object') return undefined;
  if (Object.prototype.hasOwnProperty.call(doc, fieldPath)) {
    return doc[fieldPath];
  }
  if (!fieldPath.includes('.')) return undefined;
  let cur = doc;
  for (const part of fieldPath.split('.')) {
    if (cur === null || cur === undefined || typeof cur !== 'object') return undefined;
    cur = cur[part];
  }
  return cur;
}

/** Coerce an arbitrary JS/Mongo value safely into the target PostgreSQL column representation. */
function coerceAuxValue(colType, val) {
  if (val === undefined || val === null) {
    return null;
  }

  switch (colType) {
    case 'text': {
      if (val instanceof Date) {
        return Number.isFinite(val.getTime()) ? val.toISOString() : null;
      }
      if (typeof val === 'object') {
        if (typeof val.toHexString === 'function') return val.toHexString();
        if (val.toString !== Object.prototype.toString) return String(val);
        return JSON.stringify(val);
      }
      return String(val);
    }

    case 'num': {
      if (typeof val === 'string' && val.trim() === '') return null;
      const n = typeof val === 'number' ? val : Number(val);
      return Number.isFinite(n) ? n : null;
    }

    case 'bigint': {
      if (typeof val === 'bigint') {
        return val >= PG_INT64_MIN && val <= PG_INT64_MAX ? val.toString() : null;
      }
      if (val instanceof Date) {
        const ms = val.getTime();
        return Number.isFinite(ms) ? Math.trunc(ms) : null;
      }
      if (typeof val === 'string') {
        const trimmed = val.trim();
        if (!trimmed) return null;
        if (/^-?\d+$/.test(trimmed)) {
          try {
            const bi = BigInt(trimmed);
            return bi >= PG_INT64_MIN && bi <= PG_INT64_MAX ? bi.toString() : null;
          } catch {
            return null;
          }
        }
      }
      const n = typeof val === 'number' ? val : Number(val);
      if (!Number.isFinite(n)) return null;
      const t = Math.trunc(n);
      return Math.abs(t) <= Number.MAX_SAFE_INTEGER ? t : null;
    }

    case 'bool': {
      if (typeof val === 'boolean') return val;
      if (typeof val === 'number') return Number.isFinite(val) ? val !== 0 : null;
      if (typeof val === 'string') {
        const s = val.trim().toLowerCase();
        if (!s) return null;
        if (s === 'true' || s === '1' || s === 'yes') return true;
        if (s === 'false' || s === '0' || s === 'no') return false;
        return null;
      }
      return Boolean(val);
    }

    case 'date': {
      if (val instanceof Date) {
        return Number.isFinite(val.getTime()) ? val : null;
      }
      if (typeof val === 'number') {
        if (!Number.isFinite(val)) return null;
        const d = new Date(val);
        return Number.isFinite(d.getTime()) ? d : null;
      }
      if (typeof val === 'string') {
        const trimmed = val.trim();
        if (!trimmed) return null;
        const d = new Date(trimmed);
        return Number.isFinite(d.getTime()) ? d : null;
      }
      return null;
    }

    case 'jsonb': {
      // node-postgres formats JS arrays as Postgres ARRAY literals unless JSON-stringified.
      try {
        return JSON.stringify(val);
      } catch {
        return null;
      }
    }

    default:
      return null;
  }
}

/** Build ordered SQL columns and parameter values for an auxiliary table INSERT / ON CONFLICT DO UPDATE. */
function buildAuxRowParams(spec, id, doc, rawJson, createdAt, updatedAt) {
  const columns = ['id'];
  const values = [id];
  const seen = new Set(['id']);

  let hasCreatedAt = false;
  let hasUpdatedAt = false;

  for (const c of spec.cols) {
    const col = assertSafeIdent(c.col);
    if (col === 'id' || col === 'raw_doc' || seen.has(col)) continue;
    seen.add(col);
    columns.push(col);

    const rawVal = readDocField(doc, c.doc);
    if (col === 'created_at') {
      hasCreatedAt = true;
      values.push(coerceAuxValue('date', rawVal) || createdAt);
    } else if (col === 'updated_at') {
      hasUpdatedAt = true;
      values.push(coerceAuxValue('date', rawVal) || updatedAt);
    } else {
      values.push(coerceAuxValue(c.type, rawVal));
    }
  }

  if (!hasCreatedAt) {
    columns.push('created_at');
    values.push(createdAt);
  }
  if (!hasUpdatedAt) {
    columns.push('updated_at');
    values.push(updatedAt);
  }

  columns.push('raw_doc');
  values.push(rawJson);

  return { columns, values };
}

/**
 * Batch-upsert normalized auxiliary documents into their dedicated PostgreSQL table.
 * Each item must have { id, doc, rawJson, createdAt, updatedAt }.
 */
async function upsertAuxBatchToQueryable(queryable, spec, items, opts) {
  if (!Array.isArray(items) || items.length === 0) return;
  const tbl = assertSafeIdent(spec.table);
  const firstBuilt = buildAuxRowParams(
    spec,
    items[0].id,
    items[0].doc,
    items[0].rawJson,
    items[0].createdAt,
    items[0].updatedAt,
  );
  const cols = firstBuilt.columns;
  const updateCols = cols.filter((c) => c !== 'id' && c !== 'created_at');
  const setClause = updateCols.map((c) => `${c}=EXCLUDED.${c}`).join(', ');
  const whereChanged = opts && opts.onlyIfRawChanged ? ` WHERE ${tbl}.raw_doc IS DISTINCT FROM EXCLUDED.raw_doc` : '';
  const chunkSize = Math.min(200, Math.max(20, Math.floor(4000 / cols.length)));

  for (let i = 0; i < items.length; i += chunkSize) {
    const chunk = items.slice(i, i + chunkSize);
    const params = [];
    const rowPlaceholders = chunk.map((item, rIdx) => {
      const built = buildAuxRowParams(spec, item.id, item.doc, item.rawJson, item.createdAt, item.updatedAt);
      const base = rIdx * cols.length;
      for (const v of built.values) params.push(v);
      return `(${cols.map((_, cIdx) => `$${base + cIdx + 1}`).join(',')})`;
    });
    await queryable.query(
      `INSERT INTO ${tbl} (${cols.join(',')}) VALUES ${rowPlaceholders.join(',')} ON CONFLICT (id) DO UPDATE SET ${setClause}${whereChanged}`,
      params,
    );
  }
}

module.exports = {
  assertSafeIdent,
  getAllAuxSpecs,
  getAuxSpec,
  getAuxSpecByTable,
  isAuxDedicatedTable,
  getTableForCollection,
  generateAuxSchemaSql,
  coerceAuxValue,
  buildAuxRowParams,
  upsertAuxBatchToQueryable,
};
