import { Pool, PoolClient, QueryResult, QueryResultRow } from 'pg';
import fs from 'fs';
import path from 'path';

declare global {
  // eslint-disable-next-line no-var
  var __pgPool: Pool | undefined;
  // eslint-disable-next-line no-var
  var __pgSchemaReady: boolean | undefined;
}

export function getPostgresUrl(): string {
  if (typeof window !== 'undefined') return '';
  return (process.env.DATABASE_URL || process.env.POSTGRES_URL || '').trim();
}

export function isPostgresEnabled(): boolean {
  return Boolean(getPostgresUrl());
}

export function getPgPool(): Pool {
  const url = getPostgresUrl();
  if (!url) {
    throw new Error('DATABASE_URL (or POSTGRES_URL) is not configured in environment.');
  }
  if (!global.__pgPool) {
    const needsSsl = url.includes('supabase.co') || url.includes('supabase.com') || url.includes('sslmode=require');
    global.__pgPool = new Pool({
      connectionString: url,
      ssl: needsSsl ? { rejectUnauthorized: false } : undefined,
      max: 20,
      idleTimeoutMillis: 30_000,
      connectionTimeoutMillis: 10_000,
    });
  }
  return global.__pgPool;
}

export async function pgQuery<T extends QueryResultRow = any>(
  text: string,
  params: any[] = []
): Promise<QueryResult<T>> {
  const pool = getPgPool();
  return pool.query<T>(text, params);
}

/**
 * Execute work inside a strict PostgreSQL ACID transaction (BEGIN / COMMIT / ROLLBACK).
 */
export async function withPgTransaction<T>(fn: (client: PoolClient) => Promise<T>): Promise<T> {
  const pool = getPgPool();
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

export async function ensurePgSchema(): Promise<void> {
  if (global.__pgSchemaReady) return;
  const schemaPath = path.join(process.cwd(), 'sql', '001_init_schema.sql');
  const sql = fs.readFileSync(schemaPath, 'utf8');
  await pgQuery(sql);
  const auxSchemaPath = path.join(process.cwd(), 'sql', '002_aux_tables_restructure.sql');
  if (fs.existsSync(auxSchemaPath)) {
    const auxSql = fs.readFileSync(auxSchemaPath, 'utf8');
    await pgQuery(auxSql);
  }
  global.__pgSchemaReady = true;
}
