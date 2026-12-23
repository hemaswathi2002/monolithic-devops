import type { DbClient, DbPool } from './pool.js';

/**
 * Runs `fn` inside a single PostgreSQL transaction on one pooled client.
 * Commits if `fn` resolves and rolls back if it throws. The client is always released.
 *
 * Architecture rule: a module may open transactions only on its own schema. It must never
 * hand its `DbClient` to another module's service. The single exception is
 * `notification.enqueue(event, { tx })` (docs/architecture/adr-001-outbox-transaction.md).
 */
export async function withTransaction<T>(pool: DbPool, fn: (tx: DbClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    try {
      await client.query('ROLLBACK');
    } catch {
      // The connection may already be broken. The original error is the one that matters.
    }
    throw err;
  } finally {
    client.release();
  }
}
