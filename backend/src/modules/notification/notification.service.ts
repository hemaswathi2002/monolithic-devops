import { z } from 'zod';
import type { DbPool, Queryable } from '../../shared/db/pool.js';
import { withTransaction } from '../../shared/db/transaction.js';
import { buildPage, toLimitOffset, type Page, type PaginationQuery } from '../../shared/http/pagination.js';
import type { Logger } from '../../shared/logger.js';
import type { NotificationRepository, OutboxRow, OutboxStatus } from './notification.repository.js';

export interface OutboxEvent {
  aggregateType: string;
  aggregateId: string;
  eventType: string;
  payload: Record<string, unknown>;
}

/**
 * The transactional outbox (docs/architecture/adr-001-outbox-transaction.md).
 *
 * `enqueue` is the ONLY method in the whole backend that accepts another module's transaction.
 * The caller inserts the event in the same transaction as its own state change, so an event exists
 * if and only if that change committed. In the microservice split each service gets its own local
 * outbox and this interface stays the same.
 */
export interface NotificationPublicApi {
  enqueue(event: OutboxEvent, options: { tx: Queryable }): Promise<void>;
}

export const OutboxItemSchema = z
  .object({
    id: z.uuid(),
    aggregateType: z.string(),
    aggregateId: z.uuid(),
    eventType: z.string(),
    payload: z.record(z.string(), z.unknown()),
    status: z.enum(['pending', 'sent', 'failed']),
    attempts: z.int(),
    lastError: z.string().nullable(),
    createdAt: z.string(),
    sentAt: z.string().nullable(),
  })
  .meta({ id: 'OutboxItem' });
export type OutboxItem = z.infer<typeof OutboxItemSchema>;

export type Deliverer = (event: { id: string; eventType: string; aggregateType: string; aggregateId: string; payload: Record<string, unknown> }) => Promise<void>;

export const MAX_ATTEMPTS = 5;

const toItem = (r: OutboxRow): OutboxItem => ({
  ...r,
  createdAt: new Date(r.createdAt).toISOString(),
  sentAt: r.sentAt ? new Date(r.sentAt).toISOString() : null,
});

/** Backoff before retry number `attempts`: 10s, 20s, 40s, 80s ... capped at 1 hour. */
export function retryDelaySeconds(attempts: number): number {
  return Math.min(3_600, 5 * 2 ** attempts);
}

export class NotificationService implements NotificationPublicApi {
  constructor(
    private readonly db: DbPool,
    private readonly repo: NotificationRepository,
    private readonly deliver: Deliverer,
    private readonly logger?: Logger,
  ) {}

  async enqueue(event: OutboxEvent, options: { tx: Queryable }): Promise<void> {
    await this.repo.insert(event, options.tx);
  }

  /**
   * Delivers due events at least once. Rows are locked with SKIP LOCKED, so several backend
   * instances can run this at the same time without sending the same event twice at once.
   * Consumers must still deduplicate by event id, because a crash after delivery means a retry.
   */
  async dispatchDue(limit = 25): Promise<{ sent: number; failed: number }> {
    let sent = 0;
    let failed = 0;
    await withTransaction(this.db, async (tx) => {
      for (const row of await this.repo.lockDue(limit, tx)) {
        try {
          await this.deliver({ id: row.id, eventType: row.eventType, aggregateType: row.aggregateType, aggregateId: row.aggregateId, payload: row.payload });
          await this.repo.markSent(row.id, tx);
          sent++;
        } catch (err) {
          const attempts = row.attempts + 1;
          const dead = attempts >= MAX_ATTEMPTS;
          await this.repo.markFailedAttempt(row.id, attempts, String((err as Error).message).slice(0, 500), dead, retryDelaySeconds(attempts), tx);
          this.logger?.warn({ eventId: row.id, attempts, dead }, 'notification delivery failed');
          failed++;
        }
      }
    });
    return { sent, failed };
  }

  async list(query: PaginationQuery, status?: OutboxStatus): Promise<Page<OutboxItem>> {
    const { limit, offset } = toLimitOffset(query);
    const { rows, total } = await this.repo.list(limit, offset, status);
    return buildPage(rows.map(toItem), total, query);
  }

  /** Puts a dead (failed) event back in the queue. Admin action. Returns false if it was not failed. */
  retry(id: string): Promise<boolean> {
    return this.repo.requeueFailed(id);
  }
}

/** Phase 1 "delivery": a structured log line. Email/SMS/webhook senders plug in here later. */
export function loggingDeliverer(logger: Logger): Deliverer {
  return async (event) => {
    logger.info({ eventId: event.id, eventType: event.eventType, aggregateType: event.aggregateType, aggregateId: event.aggregateId }, 'notification delivered (simulated)');
  };
}
