import pg from 'pg';
import type { Logger } from '../logger.js';

export type DbPool = pg.Pool;
export type DbClient = pg.PoolClient;
/** Anything that can run a query: the pool, or a client checked out for a transaction. */
export type Queryable = pg.Pool | pg.PoolClient;

export interface CreatePoolOptions {
  connectionString: string;
  max: number;
  logger?: Logger;
  applicationName?: string;
}

export function createPool(options: CreatePoolOptions): DbPool {
  const pool = new pg.Pool({
    connectionString: options.connectionString,
    max: options.max,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 5_000,
    application_name: options.applicationName ?? 'shopsphere-backend',
    // Every session runs in UTC, so timestamptz values never depend on server locale.
    options: '-c TimeZone=UTC',
  });

  // An idle client that errors (for example, the DB restarted) must not crash the process.
  pool.on('error', (err) => {
    options.logger?.error({ err }, 'postgres idle client error');
  });

  return pool;
}

/** Cheap connectivity probe used by readiness checks. */
export async function pingDatabase(db: Queryable): Promise<void> {
  await db.query('SELECT 1');
}
