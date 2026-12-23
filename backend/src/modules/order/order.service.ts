import { createHash } from 'node:crypto';
import type { AuditPublicApi } from '../admin/index.js';
import type { CartPublicApi, CouponPublicApi } from '../cart/index.js';
import type { CatalogPublicApi } from '../catalog/index.js';
import type { IdentityPublicApi } from '../identity/index.js';
import type { InventoryPublicApi } from '../inventory/index.js';
import type { NotificationPublicApi } from '../notification/index.js';
import type { PaymentDto, PaymentPublicApi, PaymentResult } from '../payment-sim/index.js';
import type { DbClient, DbPool } from '../../shared/db/pool.js';
import { withTransaction } from '../../shared/db/transaction.js';
import { AppError } from '../../shared/http/errors.js';
import { uuidv7 } from '../../shared/ids.js';
import { buildPage, toLimitOffset, type Page, type PaginationQuery } from '../../shared/http/pagination.js';
import type { Logger } from '../../shared/logger.js';
import type { AdminStatusBody, OrderDetail, OrderSummary } from './order.schemas.js';
import type { AttemptRow, ItemRow, OrderListFilter, OrderRepository, OrderRow, ReturnRow } from './order.repository.js';
import { checkTransition, isWithinReturnWindow, PAID_STATUSES, type ActorType, type OrderStatus } from './order.state.js';

export interface Actor {
  type: ActorType;
  id: string | null;
}

export interface OrderServiceDeps {
  db: DbPool;
  repo: OrderRepository;
  identity: IdentityPublicApi;
  catalog: CatalogPublicApi;
  inventory: InventoryPublicApi;
  cart: CartPublicApi;
  coupons: CouponPublicApi;
  payments: PaymentPublicApi;
  notification: NotificationPublicApi;
  audit: AuditPublicApi;
  logger: Logger;
  reservationTtlSeconds: number;
  returnWindowDays: number;
}

export interface CheckoutResult {
  order: OrderDetail;
  payment: PaymentDto;
  /** True when this is a retry of an earlier request with the same Idempotency-Key. */
  replayed: boolean;
}

const ATTEMPT_DEADLINE_MS = 2 * 60 * 1000;
const CANCELLABLE: readonly OrderStatus[] = ['placed', 'paid', 'packed'];

/** Stable hash of what a checkout request means: same address, same items, same coupon. */
export function hashCheckoutRequest(addressId: string, items: readonly { productId: string; quantity: number }[], couponCode: string | null): string {
  const sorted = [...items].sort((a, b) => (a.productId < b.productId ? -1 : 1)).map((i) => [i.productId, i.quantity]);
  return createHash('sha256').update(JSON.stringify({ addressId, items: sorted, couponCode })).digest('hex');
}

const iso = (d: Date | null): string | null => (d ? new Date(d).toISOString() : null);

export class OrderService {
  constructor(private readonly deps: OrderServiceDeps) {}

  // ===== checkout ==================================================================

  /**
   * Checkout, as separate steps with compensation (no giant cross-module transaction):
   *   attempt (idempotency) -> reserve stock -> reserve coupon -> create order -> create payment.
   * If any step fails, what was already done is undone and the attempt is marked failed.
   * A crash in the middle is repaired by the sweeper (see `sweepStaleAttempts`) and by reservation expiry.
   */
  async checkout(userId: string, idempotencyKey: string, input: { addressId: string }, ctx: { requestId?: string | undefined } = {}): Promise<CheckoutResult> {
    const snapshot = await this.deps.cart.getCheckoutSnapshot(userId);
    const hash = hashCheckoutRequest(input.addressId, snapshot.items, snapshot.couponCode);

    // 1. Idempotency comes first: a retry must find its attempt even if the cart has changed since.
    const existing = await this.deps.repo.findAttempt(userId, idempotencyKey);
    if (existing) return this.replay(existing, hash);

    if (snapshot.items.length === 0) throw new AppError(422, 'CART_EMPTY', 'Your cart is empty');
    const address = await this.deps.identity.getAddress(userId, input.addressId);
    if (!address) throw new AppError(422, 'ADDRESS_NOT_FOUND', 'Choose a valid delivery address');

    const orderId = uuidv7();
    const attempt = await this.deps.repo.insertAttempt({ userId, key: idempotencyKey, hash, orderId, expiresAt: new Date(Date.now() + ATTEMPT_DEADLINE_MS) });
    if (!attempt) {
      // Lost a race with an identical request (double click): the winner owns the key.
      const winner = await this.deps.repo.findAttempt(userId, idempotencyKey);
      if (!winner) throw new AppError(409, 'CHECKOUT_IN_PROGRESS', 'Checkout is already in progress');
      return this.replay(winner, hash);
    }

    let orderCreated = false;
    let payment: PaymentDto;
    try {
      // 2. Price every line from the live catalog. The browser never sends a price.
      const products = new Map((await this.deps.catalog.getProductsByIds(snapshot.items.map((i) => i.productId))).map((p) => [p.id, p]));
      const lines: ItemRow[] = snapshot.items.map((item) => {
        const product = products.get(item.productId);
        if (!product?.isActive) {
          throw new AppError(422, 'PRODUCT_UNAVAILABLE', `${product?.name ?? 'An item in your cart'} is no longer available`, { productId: item.productId });
        }
        return {
          productId: product.id,
          sku: product.sku,
          productName: product.name,
          unitPricePaise: product.pricePaise,
          quantity: item.quantity,
          lineTotalPaise: product.pricePaise * item.quantity,
        };
      });
      const subtotalPaise = lines.reduce((sum, l) => sum + l.lineTotalPaise, 0);

      // 3. Fail early, before touching stock, if the coupon no longer applies.
      if (snapshot.couponCode) await this.deps.coupons.evaluate(snapshot.couponCode, userId, subtotalPaise);

      // 4. Hold the stock for 10 minutes (atomic, last-item safe), then the coupon use (under its row lock).
      const reservationExpiresAt = new Date(Date.now() + this.deps.reservationTtlSeconds * 1000);
      await this.deps.inventory.reserve(orderId, lines.map((l) => ({ productId: l.productId, quantity: l.quantity })), reservationExpiresAt);
      const discountPaise = snapshot.couponCode ? await this.deps.coupons.reserve(snapshot.couponCode, userId, orderId, subtotalPaise) : 0;
      const totalPaise = subtotalPaise - discountPaise;

      // 5. The order, with price and address snapshots, its first history row and its outbox event: one transaction.
      await withTransaction(this.deps.db, async (tx) => {
        await this.deps.repo.insertOrder(
          {
            id: orderId,
            userId,
            subtotalPaise,
            discountPaise,
            totalPaise,
            couponCode: snapshot.couponCode,
            shippingAddress: {
              fullName: address.fullName,
              phone: address.phone,
              line1: address.line1,
              line2: address.line2,
              city: address.city,
              state: address.state,
              postalCode: address.postalCode,
              country: address.country,
            },
            reservationExpiresAt,
            items: lines,
          },
          tx,
        );
        await this.deps.repo.insertHistory({ orderId, from: null, to: 'placed', actorType: 'customer', actorId: userId, reason: null }, tx);
        await this.enqueue(tx, orderId, userId, null, 'placed', totalPaise);
      });
      orderCreated = true;

      // 6. Start the simulated payment. Only its signed webhook can confirm it.
      payment = await this.deps.payments.create({ orderId, userId, amountPaise: totalPaise });
    } catch (err) {
      await this.compensate(attempt, orderCreated, err);
      throw err;
    }

    // From here the order is real. A failure below must NOT cancel it: the stale-attempt sweeper
    // finishes the bookkeeping, and the customer can simply retry with the same key.
    await this.deps.repo.completeAttempt(attempt.id, this.deps.db);
    await this.deps.audit.record({
      actorId: userId,
      actorRole: 'customer',
      action: 'order.placed',
      entityType: 'order',
      entityId: orderId,
      after: { status: 'placed', totalPaise: payment.amountPaise },
      requestId: ctx.requestId,
    });
    return { order: await this.getOrderForUser(userId, orderId), payment, replayed: false };
  }

  private async replay(attempt: AttemptRow, hash: string): Promise<CheckoutResult> {
    if (attempt.requestHash !== hash) {
      throw new AppError(409, 'IDEMPOTENCY_KEY_REUSED', 'This Idempotency-Key was already used for a different checkout. Use a new key', {
        orderId: attempt.status === 'completed' ? attempt.orderId : null,
      });
    }
    if (attempt.status === 'failed') {
      throw new AppError(409, 'CHECKOUT_FAILED', 'The earlier attempt with this Idempotency-Key failed. Start again with a new key', { failureCode: attempt.failureCode });
    }
    if (attempt.status === 'processing' || !attempt.orderId) {
      throw new AppError(409, 'CHECKOUT_IN_PROGRESS', 'This checkout is still being processed', undefined, { 'Retry-After': '1' });
    }
    const order = await this.getOrderForUser(attempt.userId, attempt.orderId);
    const payment = await this.deps.payments.getByOrderId(attempt.orderId);
    if (!payment) throw new AppError(409, 'CHECKOUT_IN_PROGRESS', 'This checkout is still being processed', undefined, { 'Retry-After': '1' });
    return { order, payment, replayed: true };
  }

  /** Undo whatever a failed checkout managed to do. Never throws: the original error is what the caller needs. */
  private async compensate(attempt: AttemptRow, orderCreated: boolean, cause: unknown): Promise<void> {
    const orderId = attempt.orderId as string;
    const code = cause instanceof AppError ? cause.code : 'INTERNAL_ERROR';
    try {
      if (orderCreated) await this.transition(orderId, 'cancelled', { type: 'system', id: null }, { reason: `checkout_failed:${code}` });
      else {
        await this.deps.inventory.release(orderId);
        await this.deps.coupons.release(orderId);
      }
    } catch (err) {
      this.deps.logger.error({ err, orderId }, 'checkout compensation failed; reservation expiry will clean up');
    }
    await this.deps.repo.failAttempt(attempt.id, code).catch((err: unknown) => this.deps.logger.error({ err }, 'could not mark checkout attempt failed'));
  }

  // ===== payment results (called by the payment webhook handler) ===================

  /**
   * Applies a confirmed payment result. Safe to run more than once for the same event: a webhook
   * retry after a partial failure finishes the remaining steps without repeating the finished ones.
   */
  async onPaymentResult(result: PaymentResult): Promise<void> {
    let order = await this.deps.repo.findOrder(result.orderId);
    if (!order) {
      this.deps.logger.error({ orderId: result.orderId, paymentId: result.paymentId }, 'payment result for an unknown order');
      return;
    }

    if (result.outcome === 'failed') {
      if (order.status === 'placed') await this.transition(order.id, 'payment_failed', { type: 'system', id: null }, { reason: result.reason ?? 'Payment failed' });
      return;
    }

    // outcome === 'succeeded'
    if (order.status === 'placed') {
      try {
        await this.transition(order.id, 'paid', { type: 'system', id: null }, { reason: `payment ${result.paymentId}` });
      } catch (err) {
        // The order was cancelled (or expired) a moment before the payment landed.
        if (!(err instanceof AppError && err.code === 'INVALID_TRANSITION')) throw err;
      }
      order = (await this.deps.repo.findOrder(order.id)) ?? order;
    }

    if (order.status === 'cancelled' || order.status === 'payment_failed') {
      // The customer paid for an order that no longer exists: give the money back.
      const refund = await this.deps.payments.refund(order.id);
      this.deps.logger.warn({ orderId: order.id, refunded: refund.refunded }, 'payment arrived for a closed order and was refunded');
      await this.deps.audit.record({ actorId: null, actorRole: 'system', action: 'payment.refunded_late', entityType: 'order', entityId: order.id, after: { status: order.status, paymentId: result.paymentId } });
      return;
    }

    await this.applyPaidEffects(order);
  }

  // ===== customer actions ==========================================================

  async cancelOrder(userId: string, orderId: string, reason: string | undefined, ctx: { requestId?: string | undefined } = {}): Promise<OrderDetail> {
    await this.requireOwned(userId, orderId);
    await this.transition(orderId, 'cancelled', { type: 'customer', id: userId }, { reason: reason ?? null, requestId: ctx.requestId });
    return this.getOrderForUser(userId, orderId);
  }

  async requestReturn(userId: string, orderId: string, reason: string, ctx: { requestId?: string | undefined } = {}): Promise<OrderDetail> {
    const order = await this.requireOwned(userId, orderId);
    if (order.status === 'delivered' && order.deliveredAt && !isWithinReturnWindow(new Date(order.deliveredAt), new Date(), this.deps.returnWindowDays)) {
      throw new AppError(422, 'RETURN_WINDOW_CLOSED', `Returns are accepted within ${this.deps.returnWindowDays} days of delivery`);
    }
    await this.transition(orderId, 'return_requested', { type: 'customer', id: userId }, {
      reason,
      requestId: ctx.requestId,
      inTx: (tx) => this.deps.repo.insertReturn(orderId, reason, tx),
    });
    return this.getOrderForUser(userId, orderId);
  }

  async listForUser(userId: string, query: PaginationQuery & { status?: OrderStatus | undefined }): Promise<Page<OrderSummary>> {
    return this.listOrders({ userId, status: query.status }, query);
  }

  async getOrderForUser(userId: string, orderId: string): Promise<OrderDetail> {
    const order = await this.requireOwned(userId, orderId);
    return this.toDetail(order);
  }

  // ===== admin ===================================================================

  async listAll(filter: OrderListFilter, query: PaginationQuery): Promise<Page<OrderSummary>> {
    return this.listOrders(filter, query);
  }

  async getOrderAdmin(orderId: string): Promise<OrderDetail> {
    const order = await this.deps.repo.findOrder(orderId);
    if (!order) throw new AppError(404, 'ORDER_NOT_FOUND', 'Order not found');
    return this.toDetail(order);
  }

  async adminChangeStatus(orderId: string, adminId: string, input: AdminStatusBody, ctx: { requestId?: string | undefined } = {}): Promise<{ before: OrderDetail; after: OrderDetail }> {
    if (input.to === 'return_rejected' && !input.reason) throw new AppError(422, 'REASON_REQUIRED', 'A reason is required to reject a return');
    const before = await this.getOrderAdmin(orderId);

    await this.transition(orderId, input.to, { type: 'admin', id: adminId }, {
      reason: input.reason ?? input.note ?? null,
      requestId: ctx.requestId,
      inTx: async (tx) => {
        // The return record moves in step with the order, in the same transaction.
        if (input.to === 'return_approved') await this.deps.repo.updateReturn(orderId, 'approved', input.note ?? null, false, tx);
        if (input.to === 'return_rejected') await this.deps.repo.updateReturn(orderId, 'rejected', input.reason ?? null, true, tx);
        if (input.to === 'returned') await this.deps.repo.updateReturn(orderId, 'received', input.note ?? null, false, tx);
        if (input.to === 'refunded') await this.deps.repo.updateReturn(orderId, 'refunded', input.note ?? null, true, tx);
      },
    });
    return { before, after: await this.getOrderAdmin(orderId) };
  }

  // ===== background jobs ===========================================================

  /** Cancels orders nobody paid for within the reservation window. Returns how many. */
  async expireStaleOrders(now: Date = new Date()): Promise<number> {
    let count = 0;
    for (const id of await this.deps.repo.findExpiredPlacedIds(now, 50)) {
      try {
        await this.transition(id, 'cancelled', { type: 'system', id: null }, { reason: 'reservation_expired' });
        count++;
      } catch (err) {
        // Paid or cancelled a moment ago by someone else: nothing to do.
        if (!(err instanceof AppError && err.code === 'INVALID_TRANSITION')) this.deps.logger.error({ err, orderId: id }, 'could not expire order');
      }
    }
    if (count > 0) this.deps.logger.info({ expired: count }, 'unpaid orders cancelled after reservation expiry');
    return count;
  }

  /** Repairs checkouts whose process died half-way. Returns how many attempts were cleaned up. */
  async sweepStaleAttempts(now: Date = new Date()): Promise<number> {
    let count = 0;
    for (const attempt of await this.deps.repo.findStaleAttempts(now, 50)) {
      const orderId = attempt.orderId;
      if (!orderId) continue;
      try {
        const order = await this.deps.repo.findOrder(orderId);
        if (!order) {
          await this.deps.inventory.release(orderId);
          await this.deps.coupons.release(orderId);
          await this.deps.repo.failAttempt(attempt.id, 'STALE_NO_ORDER');
        } else if (await this.deps.payments.getByOrderId(orderId)) {
          await this.deps.repo.completeAttempt(attempt.id, this.deps.db);
        } else {
          await this.transition(orderId, 'cancelled', { type: 'system', id: null }, { reason: 'checkout_incomplete' });
          await this.deps.repo.failAttempt(attempt.id, 'STALE_NO_PAYMENT');
        }
        count++;
      } catch (err) {
        this.deps.logger.error({ err, attemptId: attempt.id }, 'could not clean up stale checkout attempt');
      }
    }
    return count;
  }

  // ===== internals =================================================================

  private async requireOwned(userId: string, orderId: string): Promise<OrderRow> {
    const order = await this.deps.repo.findOrder(orderId);
    // Someone else's order looks exactly like a missing one.
    if (!order || order.userId !== userId) throw new AppError(404, 'ORDER_NOT_FOUND', 'Order not found');
    return order;
  }

  /**
   * THE ONLY place an order's status changes. In one transaction it: locks the order, checks the
   * state machine, updates the status, and writes `status_history` and the outbox event. After the
   * commit it runs the follow-up effects (stock, coupon, refund, cart) and records the audit entry.
   */
  private async transition(
    orderId: string,
    to: OrderStatus,
    actor: Actor,
    options: { reason?: string | null | undefined; requestId?: string | undefined; inTx?: (tx: DbClient) => Promise<void> } = {},
  ): Promise<OrderRow> {
    const { order, from } = await withTransaction(this.deps.db, async (tx) => {
      const locked = await this.deps.repo.lockOrder(orderId, tx);
      if (!locked) throw new AppError(404, 'ORDER_NOT_FOUND', 'Order not found');

      const verdict = checkTransition(locked.status, to, actor.type);
      if (verdict === 'invalid_transition') {
        throw new AppError(409, 'INVALID_TRANSITION', `An order that is ${locked.status.replace('_', ' ')} cannot become ${to.replace('_', ' ')}`, { from: locked.status, to });
      }
      if (verdict === 'forbidden_actor') throw new AppError(403, 'FORBIDDEN_TRANSITION', 'You are not allowed to make this change', { from: locked.status, to });

      await this.deps.repo.updateStatus(orderId, to, tx);
      await this.deps.repo.insertHistory({ orderId, from: locked.status, to, actorType: actor.type, actorId: actor.id, reason: options.reason ?? null }, tx);
      await this.enqueue(tx, orderId, locked.userId, locked.status, to, locked.totalPaise);
      if (options.inTx) await options.inTx(tx);
      return { order: locked, from: locked.status };
    });

    const updated = (await this.deps.repo.findOrder(orderId)) ?? order;
    await this.deps.audit.record({
      actorId: actor.id,
      actorRole: actor.type,
      action: 'order.status_changed',
      entityType: 'order',
      entityId: orderId,
      before: { status: from },
      after: { status: to, reason: options.reason ?? null },
      requestId: options.requestId,
    });
    await this.applyEffects(updated, from, to);
    return updated;
  }

  private async enqueue(tx: DbClient, orderId: string, userId: string, from: OrderStatus | null, to: OrderStatus, totalPaise: number): Promise<void> {
    await this.deps.notification.enqueue({ aggregateType: 'order', aggregateId: orderId, eventType: `order.${to}`, payload: { orderId, userId, from, to, totalPaise } }, { tx });
  }

  /** Follow-ups after a committed status change. Every step is idempotent. */
  private async applyEffects(order: OrderRow, from: OrderStatus, to: OrderStatus): Promise<void> {
    switch (to) {
      case 'paid':
        await this.applyPaidEffects(order);
        break;
      case 'payment_failed':
        await this.deps.inventory.release(order.id);
        await this.deps.coupons.release(order.id);
        break;
      case 'cancelled':
        if (PAID_STATUSES.includes(from)) {
          await this.deps.inventory.restock(order.id);
          await this.deps.payments.refund(order.id);
        } else {
          await this.deps.inventory.release(order.id);
          await this.deps.payments.cancel(order.id);
        }
        await this.deps.coupons.release(order.id);
        break;
      case 'refunded':
        // Stock goes back only now, not when the return was requested or received.
        await this.deps.payments.refund(order.id);
        await this.deps.inventory.restock(order.id);
        await this.deps.coupons.release(order.id);
        break;
      default:
        break;
    }
  }

  private async applyPaidEffects(order: OrderRow): Promise<void> {
    const committed = await this.deps.inventory.commit(order.id);
    if (committed === 'out_of_stock') {
      // The hold lapsed and the stock was sold to someone else before this payment arrived: refund.
      this.deps.logger.warn({ orderId: order.id }, 'stock gone after payment, cancelling and refunding');
      await this.transition(order.id, 'cancelled', { type: 'system', id: null }, { reason: 'out_of_stock_after_payment' });
      return;
    }
    await this.deps.coupons.confirm(order.id);
    if (!order.cartClearedAt) {
      // Only what was bought leaves the cart. Items added after checkout started stay.
      await this.deps.cart.removePurchased(order.userId, (await this.deps.repo.getItems(order.id)).map((i) => ({ productId: i.productId, quantity: i.quantity })));
      await this.deps.repo.markCartCleared(order.id);
    }
  }

  private async listOrders(filter: OrderListFilter, query: PaginationQuery): Promise<Page<OrderSummary>> {
    const { limit, offset } = toLimitOffset(query);
    const { rows, total } = await this.deps.repo.listOrders(filter, limit, offset);
    const items = await this.deps.repo.getItemsForOrders(rows.map((r) => r.id));
    return buildPage(rows.map((r) => this.toSummary(r, items.get(r.id) ?? [])), total, query);
  }

  private toSummary(order: OrderRow, items: readonly ItemRow[]): OrderSummary {
    const canReturn = order.status === 'delivered' && !!order.deliveredAt && isWithinReturnWindow(new Date(order.deliveredAt), new Date(), this.deps.returnWindowDays);
    return {
      id: order.id,
      userId: order.userId,
      status: order.status,
      subtotalPaise: order.subtotalPaise,
      discountPaise: order.discountPaise,
      totalPaise: order.totalPaise,
      currency: order.currency,
      couponCode: order.couponCode,
      itemCount: items.reduce((sum, i) => sum + i.quantity, 0),
      items: items.map((i) => ({ productId: i.productId, sku: i.sku, name: i.productName, unitPricePaise: i.unitPricePaise, quantity: i.quantity, lineTotalPaise: i.lineTotalPaise })),
      createdAt: new Date(order.createdAt).toISOString(),
      canCancel: CANCELLABLE.includes(order.status),
      canReturn,
    };
  }

  private async toDetail(order: OrderRow): Promise<OrderDetail> {
    const [items, history, payment, ret] = await Promise.all([
      this.deps.repo.getItems(order.id),
      this.deps.repo.getHistory(order.id),
      this.deps.payments.getByOrderId(order.id),
      this.deps.repo.findReturn(order.id),
    ]);
    return {
      ...this.toSummary(order, items),
      shippingAddress: order.shippingAddress,
      reservationExpiresAt: order.status === 'placed' ? iso(order.reservationExpiresAt) : null,
      paidAt: iso(order.paidAt),
      deliveredAt: iso(order.deliveredAt),
      cancelledAt: iso(order.cancelledAt),
      history: history.map((h) => ({ from: h.fromStatus, to: h.toStatus, actor: h.actorType, reason: h.reason, at: new Date(h.createdAt).toISOString() })),
      payment,
      return: ret ? toReturnDto(ret) : null,
    };
  }
}

function toReturnDto(r: ReturnRow): NonNullable<OrderDetail['return']> {
  return { status: r.status, reason: r.reason, adminNote: r.adminNote, requestedAt: new Date(r.requestedAt).toISOString(), resolvedAt: iso(r.resolvedAt) };
}
