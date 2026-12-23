import type { DbPool, Queryable } from '../../shared/db/pool.js';

/** Only file in this module that talks to PostgreSQL. Reads and writes the `payment` schema only. */

export type PaymentStatus = 'pending' | 'succeeded' | 'failed' | 'cancelled' | 'refunded';

export interface PaymentRow {
  id: string;
  orderId: string;
  userId: string;
  amountPaise: number;
  currency: 'INR';
  status: PaymentStatus;
  failureReason: string | null;
  refundedPaise: number;
  createdAt: Date;
}

export interface WebhookEventRow {
  eventId: string;
  paymentId: string;
  processedAt: Date | null;
}

const COLS = `id, order_id AS "orderId", user_id AS "userId", amount_paise AS "amountPaise", currency, status,
  failure_reason AS "failureReason", refunded_paise AS "refundedPaise", created_at AS "createdAt"`;

export class PaymentRepository {
  constructor(private readonly db: DbPool) {}

  /** Creates the payment, or returns the existing one for this order (race-safe). */
  async getOrCreate(input: { orderId: string; userId: string; amountPaise: number; providerRef: string }): Promise<PaymentRow> {
    const { rows } = await this.db.query<PaymentRow>(
      `INSERT INTO payment.payments (order_id, user_id, amount_paise, provider_ref) VALUES ($1, $2, $3, $4)
       ON CONFLICT (order_id) DO UPDATE SET updated_at = payment.payments.updated_at
       RETURNING ${COLS}`,
      [input.orderId, input.userId, input.amountPaise, input.providerRef],
    );
    return rows[0] as PaymentRow;
  }

  async findById(id: string, q: Queryable = this.db): Promise<PaymentRow | null> {
    const { rows } = await q.query<PaymentRow>(`SELECT ${COLS} FROM payment.payments WHERE id = $1`, [id]);
    return rows[0] ?? null;
  }

  async findByOrderId(orderId: string, q: Queryable = this.db): Promise<PaymentRow | null> {
    const { rows } = await q.query<PaymentRow>(`SELECT ${COLS} FROM payment.payments WHERE order_id = $1`, [orderId]);
    return rows[0] ?? null;
  }

  async lockById(id: string, q: Queryable): Promise<PaymentRow | null> {
    const { rows } = await q.query<PaymentRow>(`SELECT ${COLS} FROM payment.payments WHERE id = $1 FOR UPDATE`, [id]);
    return rows[0] ?? null;
  }

  async lockByOrderId(orderId: string, q: Queryable): Promise<PaymentRow | null> {
    const { rows } = await q.query<PaymentRow>(`SELECT ${COLS} FROM payment.payments WHERE order_id = $1 FOR UPDATE`, [orderId]);
    return rows[0] ?? null;
  }

  async setStatus(id: string, status: PaymentStatus, failureReason: string | null, q: Queryable): Promise<void> {
    await q.query('UPDATE payment.payments SET status = $2, failure_reason = $3, updated_at = now() WHERE id = $1', [id, status, failureReason]);
  }

  async markRefunded(id: string, amountPaise: number, q: Queryable): Promise<void> {
    await q.query("UPDATE payment.payments SET status = 'refunded', refunded_paise = $2, refunded_at = now(), updated_at = now() WHERE id = $1", [id, amountPaise]);
  }

  // --- webhook events ----------------------------------------------------------

  /** True if this call recorded the event for the first time. */
  async insertEvent(event: { eventId: string; paymentId: string; eventType: string; payload: unknown }, q: Queryable): Promise<boolean> {
    const { rowCount } = await q.query(
      'INSERT INTO payment.payment_webhook_events (event_id, payment_id, event_type, payload) VALUES ($1, $2, $3, $4) ON CONFLICT (event_id) DO NOTHING',
      [event.eventId, event.paymentId, event.eventType, JSON.stringify(event.payload)],
    );
    return (rowCount ?? 0) > 0;
  }

  async lockEvent(eventId: string, q: Queryable): Promise<WebhookEventRow | null> {
    const { rows } = await q.query<WebhookEventRow>(
      'SELECT event_id AS "eventId", payment_id AS "paymentId", processed_at AS "processedAt" FROM payment.payment_webhook_events WHERE event_id = $1 FOR UPDATE',
      [eventId],
    );
    return rows[0] ?? null;
  }

  /** Takes the processing lease for an event. False if another delivery holds a fresh lease. */
  async claimEvent(eventId: string, leaseSeconds: number, q: Queryable): Promise<boolean> {
    const { rowCount } = await q.query(
      `UPDATE payment.payment_webhook_events SET claimed_at = now()
       WHERE event_id = $1 AND processed_at IS NULL AND (claimed_at IS NULL OR claimed_at < now() - make_interval(secs => $2))`,
      [eventId, leaseSeconds],
    );
    return (rowCount ?? 0) > 0;
  }

  async releaseEventClaim(eventId: string): Promise<void> {
    await this.db.query('UPDATE payment.payment_webhook_events SET claimed_at = NULL WHERE event_id = $1 AND processed_at IS NULL', [eventId]);
  }

  async markEventProcessed(eventId: string): Promise<void> {
    await this.db.query('UPDATE payment.payment_webhook_events SET processed_at = now() WHERE event_id = $1', [eventId]);
  }
}
