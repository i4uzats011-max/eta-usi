import {
  assertSafeIdent,
  buildAuxRowParams,
  coerceAuxValue,
  generateAuxSchemaSql,
  getAllAuxSpecs,
  getAuxSpec,
  getAuxSpecByTable,
  getTableForCollection,
  isAuxDedicatedTable,
  upsertAuxBatchToQueryable,
  type AuxBatchItem,
  type AuxColSpec,
  type AuxColType,
  type AuxFilterMode,
  type AuxTableSpec,
} from './pgAuxCore';

export type { AuxBatchItem, AuxColSpec, AuxColType, AuxFilterMode, AuxTableSpec };
export {
  buildAuxRowParams,
  coerceAuxValue,
  generateAuxSchemaSql,
  getAllAuxSpecs,
  getAuxSpec,
  getAuxSpecByTable,
  getTableForCollection,
  isAuxDedicatedTable,
  upsertAuxBatchToQueryable,
};

const REGEX_META_RE = /[\\^$.*+?()[\]{}|]/;

function isPlainObject(v: any): v is Record<string, any> {
  return (
    typeof v === 'object' &&
    v !== null &&
    !Array.isArray(v) &&
    !(v instanceof Date) &&
    !(v instanceof RegExp)
  );
}

function isOperatorObject(v: any): v is Record<string, any> {
  if (!isPlainObject(v)) return false;
  const keys = Object.keys(v);
  return keys.length > 0 && keys.every((k) => k.startsWith('$'));
}

function pgArrayCastFor(colType: AuxColType): string {
  switch (colType) {
    case 'num':
      return 'double precision[]';
    case 'bigint':
      return 'bigint[]';
    case 'bool':
      return 'boolean[]';
    case 'date':
      return 'timestamptz[]';
    default:
      return 'text[]';
  }
}

function trySimpleRegexToLike(
  regexSource: string,
  flags: string,
): { exact?: string; like?: string } | null {
  if (!flags.includes('i')) return null;

  let body = regexSource;
  const anchoredStart = body.startsWith('^');
  const anchoredEnd = body.endsWith('$');
  if (anchoredStart) body = body.slice(1);
  if (anchoredEnd) body = body.slice(0, -1);

  if (REGEX_META_RE.test(body)) return null;
  if (anchoredStart && anchoredEnd) {
    return { exact: body };
  }
  const escaped = body.replace(/[\\%_]/g, (m) => `\\${m}`);
  const prefix = anchoredStart ? '' : '%';
  const suffix = anchoredEnd ? '' : '%';
  return { like: `${prefix}${escaped}${suffix}` };
}

/**
 * Attempt to translate a single filter field condition into indexed PostgreSQL SQL predicates
 * against a dedicated auxiliary table column. Returns false when JS/raw fallback is needed.
 */
export function tryPushAuxColumnFilter(
  spec: AuxTableSpec,
  key: string,
  val: any,
  params: any[],
  clauses: string[],
): boolean {
  if (key === '_id' || key === 'id') {
    if (val === null) {
      clauses.push('id IS NULL');
      return true;
    }
    if (isOperatorObject(val)) {
      const keys = Object.keys(val);
      if (keys.length === 1 && Array.isArray(val.$in)) {
        const mapped: string[] = [];
        for (const x of val.$in) {
          const s = coerceAuxValue('text', x);
          if (s === null) return false;
          mapped.push(s);
        }
        if (mapped.length === 0) {
          clauses.push('FALSE');
          return true;
        }
        params.push(mapped);
        clauses.push(`id = ANY($${params.length}::text[])`);
        return true;
      }
      if (keys.length === 1 && keys[0] === '$ne' && !isOperatorObject(val.$ne)) {
        const ne = coerceAuxValue('text', val.$ne);
        if (ne === null) {
          clauses.push('id IS NOT NULL');
        } else {
          params.push(ne);
          clauses.push(`id IS DISTINCT FROM $${params.length}`);
        }
        return true;
      }
      return false;
    }
    if (val instanceof RegExp) return false;
    const strVal = coerceAuxValue('text', val);
    if (strVal === null) return false;
    params.push(strVal);
    clauses.push(`id = $${params.length}`);
    return true;
  }

  const colSpec = spec.cols.find((c) => c.doc === key || c.col === key);
  if (!colSpec || colSpec.type === 'jsonb') return false;

  const col = assertSafeIdent(colSpec.col);
  const useLower = colSpec.filter === 'lower' && colSpec.type === 'text';

  if (val === null) {
    clauses.push(`${col} IS NULL`);
    return true;
  }

  if (val instanceof RegExp) {
    if (useLower) {
      const simple = trySimpleRegexToLike(val.source, val.flags);
      if (simple?.exact !== undefined) {
        params.push(simple.exact.toLowerCase());
        clauses.push(`LOWER(${col}) = $${params.length}`);
        return true;
      }
      if (simple?.like !== undefined) {
        params.push(simple.like.toLowerCase());
        clauses.push(`LOWER(${col}) LIKE $${params.length} ESCAPE '\\'`);
        return true;
      }
    }
    return false;
  }

  if (isOperatorObject(val)) {
    const opKeys = Object.keys(val);

    if (opKeys.length === 1 && opKeys[0] === '$regex' && useLower && typeof val.$regex === 'string') {
      const flags = typeof val.$options === 'string' ? val.$options : '';
      const simple = trySimpleRegexToLike(val.$regex, flags);
      if (simple?.exact !== undefined) {
        params.push(simple.exact.toLowerCase());
        clauses.push(`LOWER(${col}) = $${params.length}`);
        return true;
      }
      if (simple?.like !== undefined) {
        params.push(simple.like.toLowerCase());
        clauses.push(`LOWER(${col}) LIKE $${params.length} ESCAPE '\\'`);
        return true;
      }
      return false;
    }

    if (opKeys.length === 1 && Array.isArray(val.$in)) {
      const mapped: any[] = [];
      for (const x of val.$in) {
        if (x === null || x === undefined) return false;
        if (x instanceof RegExp && useLower) {
          const simple = trySimpleRegexToLike(x.source, x.flags);
          if (simple?.exact === undefined) return false;
          mapped.push(simple.exact);
          continue;
        }
        const coercedItem = coerceAuxValue(colSpec.type, x);
        if (coercedItem === null) return false;
        mapped.push(coercedItem);
      }
      if (mapped.length === 0) {
        clauses.push('FALSE');
        return true;
      }
      if (useLower) {
        params.push(mapped.map((s: string) => s.toLowerCase()));
        clauses.push(`LOWER(${col}) = ANY($${params.length}::text[])`);
      } else {
        params.push(mapped);
        clauses.push(`${col} = ANY($${params.length}::${pgArrayCastFor(colSpec.type)})`);
      }
      return true;
    }

    if (opKeys.length === 1 && opKeys[0] === '$ne' && !isPlainObject(val.$ne)) {
      if (val.$ne === null) {
        clauses.push(`${col} IS NOT NULL`);
        return true;
      }
      const coerced = coerceAuxValue(colSpec.type, val.$ne);
      if (coerced === null) return false;
      if (useLower) {
        params.push(String(coerced).toLowerCase());
        clauses.push(`LOWER(${col}) IS DISTINCT FROM $${params.length}`);
      } else {
        params.push(coerced);
        clauses.push(`${col} IS DISTINCT FROM $${params.length}`);
      }
      return true;
    }

    const rangeOps: Array<[string, string]> = [
      ['$gte', '>='],
      ['$gt', '>'],
      ['$lte', '<='],
      ['$lt', '<'],
    ];
    const hasOnlyRangeOps =
      opKeys.length > 0 && opKeys.every((k) => rangeOps.some(([op]) => op === k));
    if (
      hasOnlyRangeOps &&
      (colSpec.type === 'date' || colSpec.type === 'num' || colSpec.type === 'bigint')
    ) {
      const pending: Array<{ sqlOp: string; coerced: any }> = [];
      for (const [op, sqlOp] of rangeOps) {
        if (val[op] === undefined) continue;
        const coerced = coerceAuxValue(colSpec.type, val[op]);
        if (coerced === null) return false;
        pending.push({ sqlOp, coerced });
      }
      for (const item of pending) {
        params.push(item.coerced);
        clauses.push(`${col} ${item.sqlOp} $${params.length}`);
      }
      return true;
    }

    return false;
  }

  if (isPlainObject(val) || Array.isArray(val)) return false;

  const coerced = coerceAuxValue(colSpec.type, val);
  if (coerced === null) return false;

  if (useLower) {
    params.push(String(coerced).toLowerCase());
    clauses.push(`LOWER(${col}) = $${params.length}`);
  } else {
    params.push(coerced);
    clauses.push(`${col} = $${params.length}`);
  }
  return true;
}

/** Resolve native SQL column info for distinct() on an aux table, or null to fall back to raw JSONB. */
export function getAuxDistinctCol(
  spec: AuxTableSpec,
  field: string,
): { col: string; isText: boolean } | null {
  if (field === '_id' || field === 'id') return { col: 'id', isText: true };
  const colSpec = spec.cols.find((c) => c.doc === field || c.col === field);
  if (!colSpec || colSpec.type === 'jsonb') return null;
  return { col: assertSafeIdent(colSpec.col), isText: colSpec.type === 'text' };
}

/** Resolve native SQL column name when a query sorts DESC on a single sortable column. */
export function getAuxOrderByDescCol(
  spec: AuxTableSpec,
  sortSpec: Record<string, any> | string | null | undefined,
): string | null {
  if (!sortSpec) return null;
  let field: string | null = null;
  if (typeof sortSpec === 'string') {
    const s = sortSpec.trim();
    if (s.startsWith('-') && !s.includes(' ')) field = s.slice(1);
  } else if (typeof sortSpec === 'object') {
    const entries = Object.entries(sortSpec);
    if (entries.length === 1 && (entries[0][1] === -1 || entries[0][1] === 'desc' || entries[0][1] === 'descending')) {
      field = entries[0][0];
    }
  }
  if (!field) return null;
  if (field === '_id' || field === 'id') return 'id';
  const colSpec = spec.cols.find((c) => c.doc === field || c.col === field);
  if (!colSpec || colSpec.type === 'jsonb') return null;
  return assertSafeIdent(colSpec.col);
}
