import type { DbPool, Queryable } from '../../shared/db/pool.js';

/** Only file in this module that talks to PostgreSQL. Reads and writes the `notification` schema only. */

export type OutboxStatus = 'pending' | 'sent' | 'failed';

export interface OutboxRow {
  id: string;
  aggregateType: string;
  aggregateId: string;
  eventType: string;
  payload: Record<string, unknown>;
  status: OutboxStatus;
  attempts: number;
  lastError: string | null;
  createdAt: Date;
  sentAt: Date | null;
}

const COLS = `id, aggregate_type AS "aggregateType", aggregate_id AS "aggregateId", event_type AS "eventType", payload,
  status, attempts, last_error AS "lastError", created_at AS "createdAt", sent_at AS "sentAt"`;

export class NotificationRepository {
  constructor(private readonly db: DbPool) {}

  async insert(event: { aggregateType: string; aggregateId: string; eventType: string; payload: Record<string, unknown> }, q: Queryable): Promise<void> {
    await q.query('INSERT INTO notification.outbox (aggregate_type, aggregate_id, event_type, payload) VALUES ($1, $2, $3, $4)', [
      event.aggregateType,
      event.aggregateId,
      event.eventType,
      JSON.stringify(event.payload),
    ]);
  }

  /** Due events, locked for this transaction; rows another worker holds are skipped. */
  async lockDue(limit: number, q: Queryable): Promise<OutboxRow[]> {
    const { rows } = await q.query<OutboxRow>(
      `SELECT ${COLS} FROM notification.outbox WHERE status = 'pending' AND next_attempt_at <= now()
       ORDER BY created_at LIMIT $1 FOR UPDATE SKIP LOCKED`,
      [limit],
    );
    return rows;
  }

  async markSent(id: string, q: Queryable): Promise<void> {
    await q.query("UPDATE notification.outbox SET status = 'sent', sent_at = now(), attempts = attempts + 1, last_error = NULL WHERE id = $1", [id]);
  }

  async markFailedAttempt(id: string, attempts: number, error: string, dead: boolean, retryInSeconds: number, q: Queryable): Promise<void> {
    await q.query(
      `UPDATE notification.outbox SET attempts = $2, last_error = $3, status = $4, next_attempt_at = now() + make_interval(secs => $5) WHERE id = $1`,
      [id, attempts, error, dead ? 'failed' : 'pending', retryInSeconds],
    );
  }

  async list(limit: number, offset: number, status?: OutboxStatus): Promise<{ rows: OutboxRow[]; total: number }> {
    const [list, count] = await Promise.all([
      this.db.query<OutboxRow>(
        `SELECT ${COLS} FROM notification.outbox ${status ? 'WHERE status = $3' : ''} ORDER BY created_at DESC, id DESC LIMIT $1 OFFSET $2`,
        status ? [limit, offset, status] : [limit, offset],
      ),
      this.db.query<{ n: number }>(`SELECT count(*)::int AS n FROM notification.outbox ${status ? 'WHERE status = $1' : ''}`, status ? [status] : []),
    ]);
    return { rows: list.rows, total: count.rows[0]?.n ?? 0 };
  }

  async requeueFailed(id: string): Promise<boolean> {
    const { rowCount } = await this.db.query("UPDATE notification.outbox SET status = 'pending', attempts = 0, next_attempt_at = now() WHERE id = $1 AND status = 'failed'", [id]);
    return (rowCount ?? 0) > 0;
  }
}
