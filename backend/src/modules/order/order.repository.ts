import type { DbPool, Queryable } from '../../shared/db/pool.js';
import type { ActorType, OrderStatus } from './order.state.js';

/** Only file in this module that talks to PostgreSQL. Reads and writes the `orders` schema only. */

export interface ShippingAddress {
  fullName: string;
  phone: string;
  line1: string;
  line2: string | null;
  city: string;
  state: string;
  postalCode: string;
  country: string;
}

export interface OrderRow {
  id: string;
  userId: string;
  status: OrderStatus;
  subtotalPaise: number;
  discountPaise: number;
  totalPaise: number;
  currency: 'INR';
  couponCode: string | null;
  shippingAddress: ShippingAddress;
  reservationExpiresAt: Date | null;
  paidAt: Date | null;
  deliveredAt: Date | null;
  cancelledAt: Date | null;
  cartClearedAt: Date | null;
  createdAt: Date;
}

export interface ItemRow {
  productId: string;
  sku: string;
  productName: string;
  unitPricePaise: number;
  quantity: number;
  lineTotalPaise: number;
}

export interface HistoryRow {
  fromStatus: OrderStatus | null;
  toStatus: OrderStatus;
  actorType: ActorType;
  actorId: string | null;
  reason: string | null;
  createdAt: Date;
}

export type ReturnStatus = 'requested' | 'approved' | 'rejected' | 'received' | 'refunded';
export interface ReturnRow {
  id: string;
  orderId: string;
  status: ReturnStatus;
  reason: string;
  adminNote: string | null;
  requestedAt: Date;
  resolvedAt: Date | null;
}

export type AttemptStatus = 'processing' | 'completed' | 'failed';
export interface AttemptRow {
  id: string;
  userId: string;
  idempotencyKey: string;
  requestHash: string;
  status: AttemptStatus;
  orderId: string | null;
  failureCode: string | null;
  expiresAt: Date;
}

export interface NewOrder {
  id: string;
  userId: string;
  subtotalPaise: number;
  discountPaise: number;
  totalPaise: number;
  couponCode: string | null;
  shippingAddress: ShippingAddress;
  reservationExpiresAt: Date;
  items: readonly ItemRow[];
}

export interface OrderListFilter {
  userId?: string | undefined;
  status?: OrderStatus | undefined;
}

const ORDER_COLS = `id, user_id AS "userId", status, subtotal_paise AS "subtotalPaise", discount_paise AS "discountPaise",
  total_paise AS "totalPaise", currency, coupon_code AS "couponCode", shipping_address AS "shippingAddress",
  reservation_expires_at AS "reservationExpiresAt", paid_at AS "paidAt", delivered_at AS "deliveredAt",
  cancelled_at AS "cancelledAt", cart_cleared_at AS "cartClearedAt", created_at AS "createdAt"`;
const ATTEMPT_COLS = `id, user_id AS "userId", idempotency_key AS "idempotencyKey", request_hash AS "requestHash", status,
  order_id AS "orderId", failure_code AS "failureCode", expires_at AS "expiresAt"`;
const RETURN_COLS = `id, order_id AS "orderId", status, reason, admin_note AS "adminNote", requested_at AS "requestedAt", resolved_at AS "resolvedAt"`;

export class OrderRepository {
  constructor(private readonly db: DbPool) {}

  // --- checkout attempts -----------------------------------------------------------

  /** Returns the new attempt, or null if this (user, key) was already used. */
  async insertAttempt(input: { userId: string; key: string; hash: string; orderId: string; expiresAt: Date }): Promise<AttemptRow | null> {
    const { rows } = await this.db.query<AttemptRow>(
      `INSERT INTO orders.checkout_attempts (user_id, idempotency_key, request_hash, order_id, expires_at)
       VALUES ($1, $2, $3, $4, $5) ON CONFLICT (user_id, idempotency_key) DO NOTHING RETURNING ${ATTEMPT_COLS}`,
      [input.userId, input.key, input.hash, input.orderId, input.expiresAt],
    );
    return rows[0] ?? null;
  }

  async findAttempt(userId: string, key: string): Promise<AttemptRow | null> {
    const { rows } = await this.db.query<AttemptRow>(`SELECT ${ATTEMPT_COLS} FROM orders.checkout_attempts WHERE user_id = $1 AND idempotency_key = $2`, [userId, key]);
    return rows[0] ?? null;
  }

  async failAttempt(id: string, failureCode: string): Promise<void> {
    await this.db.query("UPDATE orders.checkout_attempts SET status = 'failed', failure_code = $2, updated_at = now() WHERE id = $1 AND status = 'processing'", [id, failureCode]);
  }

  async completeAttempt(id: string, q: Queryable): Promise<void> {
    await q.query("UPDATE orders.checkout_attempts SET status = 'completed', updated_at = now() WHERE id = $1", [id]);
  }

  /** Processing attempts whose deadline passed: the process that owned them died. */
  async findStaleAttempts(now: Date, limit: number): Promise<AttemptRow[]> {
    const { rows } = await this.db.query<AttemptRow>(
      `SELECT ${ATTEMPT_COLS} FROM orders.checkout_attempts WHERE status = 'processing' AND expires_at < $1 ORDER BY expires_at LIMIT $2`,
      [now, limit],
    );
    return rows;
  }

  // --- orders ----------------------------------------------------------------------

  async insertOrder(o: NewOrder, q: Queryable): Promise<void> {
    await q.query(
      `INSERT INTO orders.orders (id, user_id, status, subtotal_paise, discount_paise, total_paise, coupon_code, shipping_address, reservation_expires_at)
       VALUES ($1, $2, 'placed', $3, $4, $5, $6, $7, $8)`,
      [o.id, o.userId, o.subtotalPaise, o.discountPaise, o.totalPaise, o.couponCode, JSON.stringify(o.shippingAddress), o.reservationExpiresAt],
    );
    for (const i of o.items) {
      await q.query(
        `INSERT INTO orders.order_items (order_id, product_id, sku, product_name, unit_price_paise, quantity, line_total_paise)
         VALUES ($1, $2, $3, $4, $5, $6, $7)`,
        [o.id, i.productId, i.sku, i.productName, i.unitPricePaise, i.quantity, i.lineTotalPaise],
      );
    }
  }

  async findOrder(id: string, q: Queryable = this.db): Promise<OrderRow | null> {
    const { rows } = await q.query<OrderRow>(`SELECT ${ORDER_COLS} FROM orders.orders WHERE id = $1`, [id]);
    return rows[0] ?? null;
  }

  async lockOrder(id: string, q: Queryable): Promise<OrderRow | null> {
    const { rows } = await q.query<OrderRow>(`SELECT ${ORDER_COLS} FROM orders.orders WHERE id = $1 FOR UPDATE`, [id]);
    return rows[0] ?? null;
  }

  async listOrders(filter: OrderListFilter, limit: number, offset: number): Promise<{ rows: OrderRow[]; total: number }> {
    const where: string[] = [];
    const params: unknown[] = [];
    if (filter.userId) {
      params.push(filter.userId);
      where.push(`user_id = $${params.length}`);
    }
    if (filter.status) {
      params.push(filter.status);
      where.push(`status = $${params.length}`);
    }
    const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
    const [list, count] = await Promise.all([
      this.db.query<OrderRow>(`SELECT ${ORDER_COLS} FROM orders.orders ${whereSql} ORDER BY created_at DESC, id DESC LIMIT $${params.length + 1} OFFSET $${params.length + 2}`, [...params, limit, offset]),
      this.db.query<{ n: number }>(`SELECT count(*)::int AS n FROM orders.orders ${whereSql}`, params),
    ]);
    return { rows: list.rows, total: count.rows[0]?.n ?? 0 };
  }

  async getItems(orderId: string, q: Queryable = this.db): Promise<ItemRow[]> {
    const { rows } = await q.query<ItemRow>(
      `SELECT product_id AS "productId", sku, product_name AS "productName", unit_price_paise AS "unitPricePaise", quantity,
              line_total_paise AS "lineTotalPaise" FROM orders.order_items WHERE order_id = $1 ORDER BY product_name, product_id`,
      [orderId],
    );
    return rows;
  }

  async getItemsForOrders(orderIds: readonly string[]): Promise<Map<string, ItemRow[]>> {
    const map = new Map<string, ItemRow[]>();
    if (orderIds.length === 0) return map;
    const { rows } = await this.db.query<ItemRow & { orderId: string }>(
      `SELECT order_id AS "orderId", product_id AS "productId", sku, product_name AS "productName", unit_price_paise AS "unitPricePaise",
              quantity, line_total_paise AS "lineTotalPaise" FROM orders.order_items WHERE order_id = ANY($1::uuid[]) ORDER BY product_name, product_id`,
      [orderIds],
    );
    for (const r of rows) {
      const list = map.get(r.orderId) ?? [];
      list.push(r);
      map.set(r.orderId, list);
    }
    return map;
  }

  async getHistory(orderId: string): Promise<HistoryRow[]> {
    const { rows } = await this.db.query<HistoryRow>(
      `SELECT from_status AS "fromStatus", to_status AS "toStatus", actor_type AS "actorType", actor_id AS "actorId", reason, created_at AS "createdAt"
       FROM orders.status_history WHERE order_id = $1 ORDER BY created_at, id`,
      [orderId],
    );
    return rows;
  }

  async insertHistory(
    h: { orderId: string; from: OrderStatus | null; to: OrderStatus; actorType: ActorType; actorId: string | null; reason: string | null },
    q: Queryable,
  ): Promise<void> {
    await q.query('INSERT INTO orders.status_history (order_id, from_status, to_status, actor_type, actor_id, reason) VALUES ($1, $2, $3, $4, $5, $6)', [
      h.orderId,
      h.from,
      h.to,
      h.actorType,
      h.actorId,
      h.reason,
    ]);
  }

  async updateStatus(id: string, to: OrderStatus, q: Queryable): Promise<void> {
    await q.query(
      `UPDATE orders.orders SET status = $2, updated_at = now(),
         paid_at = CASE WHEN $2 = 'paid' THEN now() ELSE paid_at END,
         delivered_at = CASE WHEN $2 = 'delivered' THEN now() ELSE delivered_at END,
         cancelled_at = CASE WHEN $2 = 'cancelled' THEN now() ELSE cancelled_at END
       WHERE id = $1`,
      [id, to],
    );
  }

  async markCartCleared(id: string): Promise<void> {
    await this.db.query('UPDATE orders.orders SET cart_cleared_at = now() WHERE id = $1 AND cart_cleared_at IS NULL', [id]);
  }

  async findExpiredPlacedIds(now: Date, limit: number): Promise<string[]> {
    const { rows } = await this.db.query<{ id: string }>(
      "SELECT id FROM orders.orders WHERE status = 'placed' AND reservation_expires_at < $1 ORDER BY reservation_expires_at LIMIT $2",
      [now, limit],
    );
    return rows.map((r) => r.id);
  }

  // --- returns -----------------------------------------------------------------------

  async findReturn(orderId: string, q: Queryable = this.db): Promise<ReturnRow | null> {
    const { rows } = await q.query<ReturnRow>(`SELECT ${RETURN_COLS} FROM orders.returns WHERE order_id = $1`, [orderId]);
    return rows[0] ?? null;
  }

  async insertReturn(orderId: string, reason: string, q: Queryable): Promise<void> {
    await q.query('INSERT INTO orders.returns (order_id, reason) VALUES ($1, $2)', [orderId, reason]);
  }

  async updateReturn(orderId: string, status: ReturnStatus, adminNote: string | null, resolved: boolean, q: Queryable): Promise<void> {
    await q.query(
      `UPDATE orders.returns SET status = $2, admin_note = COALESCE($3, admin_note),
         resolved_at = CASE WHEN $4::boolean THEN now() ELSE resolved_at END WHERE order_id = $1`,
      [orderId, status, adminNote, resolved],
    );
  }
}
