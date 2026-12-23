import { createHmac, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import type { DbPool } from '../../shared/db/pool.js';
import { withTransaction } from '../../shared/db/transaction.js';
import { AppError } from '../../shared/http/errors.js';
import { uuidv7 } from '../../shared/ids.js';
import type { Logger } from '../../shared/logger.js';
import type { PaymentRepository, PaymentRow, PaymentStatus } from './payment.repository.js';

export const PaymentSchema = z
  .object({
    id: z.uuid(),
    orderId: z.uuid(),
    amountPaise: z.int(),
    currency: z.literal('INR'),
    status: z.enum(['pending', 'succeeded', 'failed', 'cancelled', 'refunded']),
    refundedPaise: z.int(),
    createdAt: z.string(),
  })
  .meta({ id: 'Payment' });
export type PaymentDto = z.infer<typeof PaymentSchema>;

export type PaymentOutcome = 'succeeded' | 'failed';

export interface PaymentResult {
  orderId: string;
  paymentId: string;
  userId: string;
  outcome: PaymentOutcome;
  eventId: string;
  reason?: string | undefined;
}
export type PaymentResultHandler = (result: PaymentResult) => Promise<void>;

/** What the order module uses. */
export interface PaymentPublicApi {
  /** Starts a (simulated) payment. Idempotent per order. */
  create(input: { orderId: string; userId: string; amountPaise: number }): Promise<PaymentDto>;
  getByOrderId(orderId: string): Promise<PaymentDto | null>;
  /** The order was cancelled before paying: a pending payment can no longer be completed. Idempotent. */
  cancel(orderId: string): Promise<void>;
  /** Returns the money for a paid order. Idempotent. `refunded` is false if nothing had been paid. */
  refund(orderId: string): Promise<{ refunded: boolean; amountPaise: number }>;
  /** Registers who is told when the provider confirms or fails a payment. */
  onResult(handler: PaymentResultHandler): void;
}

export const WebhookEventSchema = z.object({
  id: z.string().min(8).max(100),
  type: z.enum(['payment.succeeded', 'payment.failed']),
  paymentId: z.uuid(),
  /** Amount the provider says it handled. If present it must match what we asked for. */
  amountPaise: z.int().min(0).optional(),
  reason: z.string().max(200).optional(),
  createdAt: z.iso.datetime(),
});
export type WebhookEvent = z.infer<typeof WebhookEventSchema>;

export const SIGNATURE_HEADER = 'x-signature';
/** How long one delivery may hold an event while the order module processes it. */
const EVENT_LEASE_SECONDS = 30;

/** `sha256=<hex>` HMAC over the exact bytes of the request body. */
export function signPayload(secret: string, rawBody: string): string {
  return `sha256=${createHmac('sha256', secret).update(rawBody, 'utf8').digest('hex')}`;
}

export function verifySignature(secret: string, rawBody: string, signature: string | undefined): boolean {
  if (!signature) return false;
  const expected = Buffer.from(signPayload(secret, rawBody));
  const actual = Buffer.from(signature);
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}

export type WebhookDeliverer = (rawBody: string, signature: string) => Promise<{ statusCode: number }>;

const toDto = (p: PaymentRow): PaymentDto => ({
  id: p.id,
  orderId: p.orderId,
  amountPaise: p.amountPaise,
  currency: p.currency,
  status: p.status,
  refundedPaise: p.refundedPaise,
  createdAt: new Date(p.createdAt).toISOString(),
});

export interface PaymentServiceDeps {
  db: DbPool;
  repo: PaymentRepository;
  webhookSecret: string;
  /** Sends the simulated provider callback to our own webhook endpoint (set by the composition root). */
  deliverWebhook: WebhookDeliverer;
  logger: Logger;
}

export class PaymentService implements PaymentPublicApi {
  private handler: PaymentResultHandler | null = null;

  constructor(private readonly deps: PaymentServiceDeps) {}

  onResult(handler: PaymentResultHandler): void {
    this.handler = handler;
  }

  async create(input: { orderId: string; userId: string; amountPaise: number }): Promise<PaymentDto> {
    return toDto(await this.deps.repo.getOrCreate({ ...input, providerRef: `sim_${uuidv7()}` }));
  }

  async getByOrderId(orderId: string): Promise<PaymentDto | null> {
    const row = await this.deps.repo.findByOrderId(orderId);
    return row ? toDto(row) : null;
  }

  async getForUser(userId: string, paymentId: string): Promise<PaymentDto> {
    const row = await this.deps.repo.findById(paymentId);
    if (!row || row.userId !== userId) throw new AppError(404, 'PAYMENT_NOT_FOUND', 'Payment not found');
    return toDto(row);
  }

  async cancel(orderId: string): Promise<void> {
    await withTransaction(this.deps.db, async (tx) => {
      const payment = await this.deps.repo.lockByOrderId(orderId, tx);
      if (payment?.status === 'pending') await this.deps.repo.setStatus(payment.id, 'cancelled', null, tx);
    });
  }

  async refund(orderId: string): Promise<{ refunded: boolean; amountPaise: number }> {
    return withTransaction(this.deps.db, async (tx) => {
      const payment = await this.deps.repo.lockByOrderId(orderId, tx);
      if (!payment) return { refunded: false, amountPaise: 0 };
      if (payment.status === 'refunded') return { refunded: true, amountPaise: payment.refundedPaise };
      if (payment.status !== 'succeeded') return { refunded: false, amountPaise: 0 };
      await this.deps.repo.markRefunded(payment.id, payment.amountPaise, tx);
      return { refunded: true, amountPaise: payment.amountPaise };
    });
  }

  /**
   * The "payment page" of the simulator. The customer chooses an outcome and the simulated
   * provider calls our webhook, exactly as a real provider would. Nothing here marks an order paid:
   * only the signed webhook does.
   */
  async simulate(userId: string, paymentId: string, outcome: PaymentOutcome): Promise<PaymentDto> {
    const payment = await this.getForUser(userId, paymentId);
    if (payment.status !== 'pending') throw new AppError(409, 'PAYMENT_NOT_PENDING', `This payment is already ${payment.status}`);

    const event: WebhookEvent = {
      id: `evt_${uuidv7()}`,
      type: outcome === 'succeeded' ? 'payment.succeeded' : 'payment.failed',
      paymentId,
      amountPaise: payment.amountPaise,
      ...(outcome === 'failed' ? { reason: 'Card declined (simulated)' } : {}),
      createdAt: new Date().toISOString(),
    };
    const body = JSON.stringify(event);
    const res = await this.deps.deliverWebhook(body, signPayload(this.deps.webhookSecret, body));
    if (res.statusCode >= 300) throw new AppError(502, 'PAYMENT_WEBHOOK_FAILED', 'The payment provider callback failed. Please try again');
    return this.getForUser(userId, paymentId);
  }

  /**
   * Provider callback. Authenticated by HMAC signature (no JWT). Idempotent: an event id is
   * applied once, a repeated delivery is acknowledged without side effects, and a delivery that
   * failed half-way is finished on retry.
   */
  async handleWebhook(rawBody: string, signature: string | undefined): Promise<{ status: 'applied' | 'duplicate' | 'ignored' }> {
    if (!verifySignature(this.deps.webhookSecret, rawBody, signature)) {
      throw new AppError(401, 'INVALID_SIGNATURE', 'Invalid webhook signature');
    }
    let json: unknown;
    try {
      json = JSON.parse(rawBody);
    } catch {
      throw new AppError(400, 'INVALID_PAYLOAD', 'Webhook body is not valid JSON');
    }
    const parsed = WebhookEventSchema.safeParse(json);
    if (!parsed.success) throw new AppError(400, 'INVALID_PAYLOAD', 'Webhook payload is invalid');
    const event = parsed.data;
    const target: PaymentOutcome = event.type === 'payment.succeeded' ? 'succeeded' : 'failed';

    const decision = await withTransaction(this.deps.db, async (tx) => {
      const payment = await this.deps.repo.lockById(event.paymentId, tx);
      if (!payment) throw new AppError(404, 'PAYMENT_NOT_FOUND', 'Payment not found');
      if (event.amountPaise !== undefined && event.amountPaise !== payment.amountPaise) {
        throw new AppError(422, 'AMOUNT_MISMATCH', 'Amount does not match the payment');
      }

      await this.deps.repo.insertEvent({ eventId: event.id, paymentId: payment.id, eventType: event.type, payload: event }, tx);
      const recorded = await this.deps.repo.lockEvent(event.id, tx);
      if (recorded?.processedAt) return { kind: 'duplicate' as const };
      // Another delivery of this same event is being processed right now: let it finish.
      if (!(await this.deps.repo.claimEvent(event.id, EVENT_LEASE_SECONDS, tx))) return { kind: 'duplicate' as const };

      // pending -> succeeded|failed. cancelled -> succeeded: the customer paid a payment we had
      // already cancelled, which the order module will refund.
      if (payment.status === 'pending' || (payment.status === 'cancelled' && target === 'succeeded')) {
        await this.deps.repo.setStatus(payment.id, target, target === 'failed' ? (event.reason ?? 'Payment failed') : null, tx);
      } else if (payment.status !== target) {
        this.deps.logger.warn({ paymentId: payment.id, status: payment.status, event: event.type }, 'webhook conflicts with payment state, ignored');
        return { kind: 'ignored' as const, payment };
      }
      return { kind: 'apply' as const, payment };
    });

    if (decision.kind === 'duplicate') return { status: 'duplicate' };
    if (decision.kind === 'ignored') {
      await this.deps.repo.markEventProcessed(event.id);
      return { status: 'ignored' };
    }

    // Outside the payment transaction: the order module runs its own transactions. If it fails the
    // event stays unprocessed, the provider retries, and the (idempotent) handler runs again.
    try {
      if (this.handler) {
        await this.handler({
          orderId: decision.payment.orderId,
          paymentId: decision.payment.id,
          userId: decision.payment.userId,
          outcome: target,
          eventId: event.id,
          reason: event.reason,
        });
      }
    } catch (err) {
      // Give the lease back so the provider's retry can run straight away instead of waiting for it to expire.
      await this.deps.repo.releaseEventClaim(event.id).catch(() => undefined);
      throw err;
    }
    await this.deps.repo.markEventProcessed(event.id);
    return { status: 'applied' };
  }
}

export type { PaymentStatus };
