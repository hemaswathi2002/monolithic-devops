import type { DbPool } from '../../shared/db/pool.js';

/** Only file in the admin module that talks to PostgreSQL. Reads and writes the `admin` schema only. */

export interface AuditInsert {
  actorId: string | null;
  actorRole: string;
  action: string;
  entityType: string;
  entityId: string;
  before: unknown;
  after: unknown;
  requestId: string | null;
}

export interface AuditRow {
  id: string;
  actorId: string | null;
  actorRole: 'customer' | 'admin' | 'system';
  action: string;
  entityType: string;
  entityId: string;
  before: unknown;
  after: unknown;
  requestId: string | null;
  createdAt: Date;
}

export interface AuditFilter {
  entityType?: string | undefined;
  entityId?: string | undefined;
  actorId?: string | undefined;
  action?: string | undefined;
  from?: string | undefined;
  to?: string | undefined;
}

export class AuditRepository {
  constructor(private readonly db: DbPool) {}

  async insert(e: AuditInsert): Promise<void> {
    await this.db.query(
      `INSERT INTO admin.audit_logs (actor_id, actor_role, action, entity_type, entity_id, before, after, request_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [e.actorId, e.actorRole, e.action, e.entityType, e.entityId, e.before === undefined ? null : JSON.stringify(e.before), e.after === undefined ? null : JSON.stringify(e.after), e.requestId],
    );
  }

  async list(filter: AuditFilter, limit: number, offset: number): Promise<{ rows: AuditRow[]; total: number }> {
    const where: string[] = [];
    const params: unknown[] = [];
    const add = (sql: string, value: unknown) => {
      params.push(value);
      where.push(sql.replace('?', `$${params.length}`));
    };
    if (filter.entityType) add('entity_type = ?', filter.entityType);
    if (filter.entityId) add('entity_id = ?', filter.entityId);
    if (filter.actorId) add('actor_id = ?', filter.actorId);
    if (filter.action) add('action = ?', filter.action);
    if (filter.from) add('created_at >= ?', filter.from);
    if (filter.to) add('created_at <= ?', filter.to);
    const whereSql = where.length > 0 ? `WHERE ${where.join(' AND ')}` : '';

    const [list, count] = await Promise.all([
      this.db.query<AuditRow>(
        `SELECT id, actor_id AS "actorId", actor_role AS "actorRole", action, entity_type AS "entityType", entity_id AS "entityId",
                before, after, request_id AS "requestId", created_at AS "createdAt"
         FROM admin.audit_logs ${whereSql} ORDER BY created_at DESC, id DESC LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
        [...params, limit, offset],
      ),
      this.db.query<{ n: number }>(`SELECT count(*)::int AS n FROM admin.audit_logs ${whereSql}`, params),
    ]);
    return { rows: list.rows, total: count.rows[0]?.n ?? 0 };
  }
}
