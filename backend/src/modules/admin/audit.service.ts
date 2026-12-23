import { z } from 'zod';
import { buildPage, toLimitOffset, type Page, type PaginationQuery } from '../../shared/http/pagination.js';
import type { Logger } from '../../shared/logger.js';
import type { AuditRepository } from './audit.repository.js';

export type ActorRole = 'customer' | 'admin' | 'system';

export interface AuditEntry {
  actorId: string | null;
  actorRole: ActorRole;
  /** e.g. product.price_changed, stock.adjusted, coupon.created, order.status_changed */
  action: string;
  entityType: string;
  entityId: string;
  before?: unknown;
  after?: unknown;
  requestId?: string | undefined;
}

/** What other modules use to record price, stock, coupon and order-status changes. */
export interface AuditPublicApi {
  record(entry: AuditEntry): Promise<void>;
}

export const AuditLogSchema = z
  .object({
    id: z.uuid(),
    actorId: z.uuid().nullable(),
    actorRole: z.enum(['customer', 'admin', 'system']),
    action: z.string(),
    entityType: z.string(),
    entityId: z.string(),
    before: z.unknown().nullable(),
    after: z.unknown().nullable(),
    requestId: z.string().nullable(),
    createdAt: z.string(),
  })
  .meta({ id: 'AuditLog' });
export type AuditLog = z.infer<typeof AuditLogSchema>;

export const AuditQuerySchema = z.object({
  entityType: z.string().trim().max(50).optional(),
  entityId: z.string().trim().max(100).optional(),
  actorId: z.uuid().optional(),
  action: z.string().trim().max(80).optional(),
  from: z.iso.datetime().optional(),
  to: z.iso.datetime().optional(),
});
export type AuditQuery = z.infer<typeof AuditQuerySchema>;

export class AuditService implements AuditPublicApi {
  constructor(
    private readonly repo: AuditRepository,
    private readonly logger?: Logger,
  ) {}

  /**
   * Never throws: an audit write failure must not undo or block the business action that already
   * happened. It is logged loudly instead (an order's own status_history is the durable record
   * for order changes).
   */
  async record(entry: AuditEntry): Promise<void> {
    try {
      await this.repo.insert({
        actorId: entry.actorId,
        actorRole: entry.actorRole,
        action: entry.action,
        entityType: entry.entityType,
        entityId: entry.entityId,
        before: entry.before,
        after: entry.after,
        requestId: entry.requestId ?? null,
      });
    } catch (err) {
      this.logger?.error({ err, action: entry.action, entityType: entry.entityType, entityId: entry.entityId }, 'AUDIT WRITE FAILED');
    }
  }

  async list(filter: AuditQuery, query: PaginationQuery): Promise<Page<AuditLog>> {
    const { limit, offset } = toLimitOffset(query);
    const { rows, total } = await this.repo.list(filter, limit, offset);
    return buildPage(rows.map((r) => ({ ...r, createdAt: new Date(r.createdAt).toISOString() })), total, query);
  }
}
