import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createTestContext, type Registered, type TestContext } from '../../../test/helpers/app.js';
import {
  adminUser,
  api,
  count,
  getOrder,
  P,
  placeAndPay,
  placeOrder,
  resetShop,
  sendWebhook,
  shopper,
  simulate,
  stock,
  webhookEvent,
  type Shopper,
} from '../../../test/helpers/shop.js';

let t: TestContext;
let user: Shopper;
let admin: Registered;

beforeAll(async () => {
  t = await createTestContext();
});
beforeEach(async () => {
  await resetShop(t);
  user = await shopper(t);
  admin = await adminUser(t);
});
afterAll(async () => {
  await t.close();
});

const advance = (orderId: string, to: string, extra: object = {}) => api(t, 'POST', `/admin/orders/${orderId}/status`, admin, { to, ...extra });
const status = async (orderId: string) => (await getOrder(t, user, orderId)).status as string;
const statusInDb = async (orderId: string) => (await t.db.query('SELECT status FROM orders.orders WHERE id = $1', [orderId])).rows[0].status as string;
const payment = async (orderId: string) => (await t.db.query('SELECT status, refunded_paise FROM payment.payments WHERE order_id = $1', [orderId])).rows[0] as { status: string; refunded_paise: number };

/** Walks a paid order to `delivered` through the admin API. */
async function deliver(orderId: string): Promise<void> {
  for (const to of ['packed', 'shipped', 'delivered']) expect((await advance(orderId, to)).statusCode).toBe(200);
}

describe('reading orders', () => {
  it('lists my orders newest first with pagination and a status filter, and nobody else\'s', async () => {
    const a = await placeOrder(t, user, [[P.TEE, 1]]);
    const b = await placeAndPay(t, user, [[P.KETTLE, 1]]);
    const other = await shopper(t);
    await placeOrder(t, other, [[P.TEE, 1]]);

    const all = (await api(t, 'GET', '/orders', user)).json();
    expect(all.total).toBe(2);
    expect(all.items.map((o: { id: string }) => o.id)).toEqual([b.orderId, a.orderId]);

    const paidOnly = (await api(t, 'GET', '/orders?status=paid', user)).json();
    expect(paidOnly.items.map((o: { id: string }) => o.id)).toEqual([b.orderId]);
    expect((await api(t, 'GET', '/orders?pageSize=1&page=2', user)).json().items.map((o: { id: string }) => o.id)).toEqual([a.orderId]);
    expect((await api(t, 'GET', '/orders?status=bogus', user)).statusCode).toBe(400);
    expect((await t.app.inject({ method: 'GET', url: '/api/v1/orders' })).statusCode).toBe(401);
  });

  it('another customer\'s order looks exactly like a missing one', async () => {
    const placed = await placeOrder(t, user, [[P.TEE, 1]]);
    const other = await shopper(t);
    const res = await api(t, 'GET', `/orders/${placed.orderId}`, other);
    expect(res.statusCode).toBe(404);
    expect((await api(t, 'POST', `/orders/${placed.orderId}/cancel`, other, {})).statusCode).toBe(404);
    expect(await status(placed.orderId)).toBe('placed');
  });
});

describe('cancellation (customer)', () => {
  it('cancelling an unpaid order releases the stock, the coupon and the pending payment', async () => {
    await t.app.modules.cart.couponService.createCoupon({ code: 'CXL', description: '', discountType: 'percent', discountValue: 10, minOrderPaise: 0, isActive: true, usageLimit: 3 } as never);
    await api(t, 'POST', '/cart/items', user, { productId: P.KETTLE, quantity: 2 });
    await api(t, 'POST', '/cart/coupon', user, { code: 'CXL' });
    const placed = await placeOrder(t, user, []);
    expect(await stock(t, P.KETTLE)).toMatchObject({ reserved: 2 });

    const res = await api(t, 'POST', `/orders/${placed.orderId}/cancel`, user, { reason: 'changed my mind' });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ status: 'cancelled', canCancel: false });
    expect(res.json().history.at(-1)).toMatchObject({ to: 'cancelled', actor: 'customer', reason: 'changed my mind' });
    expect(await stock(t, P.KETTLE)).toMatchObject({ onHand: 65, reserved: 0 });
    expect((await payment(placed.orderId)).status).toBe('cancelled');
    expect((await t.db.query("SELECT used_count FROM cart.coupons WHERE code = 'CXL'")).rows[0].used_count).toBe(0);
    expect(await count(t, "SELECT count(*)::int AS n FROM notification.outbox WHERE event_type = 'order.cancelled'")).toBe(1);
  });

  it('cancelling a PAID order refunds the money and puts the stock back', async () => {
    const placed = await placeAndPay(t, user, [[P.KETTLE, 2]]);
    expect(await stock(t, P.KETTLE)).toMatchObject({ onHand: 63 });

    expect((await api(t, 'POST', `/orders/${placed.orderId}/cancel`, user, {})).json().status).toBe('cancelled');
    expect(await payment(placed.orderId)).toEqual({ status: 'refunded', refunded_paise: placed.totalPaise });
    expect(await stock(t, P.KETTLE)).toMatchObject({ onHand: 65, reserved: 0 });
  });

  it('can be cancelled while packed, but NOT once shipped', async () => {
    const packed = await placeAndPay(t, user, [[P.TEE, 1]]);
    await advance(packed.orderId, 'packed');
    expect((await api(t, 'POST', `/orders/${packed.orderId}/cancel`, user, {})).statusCode).toBe(200);

    const shipped = await placeAndPay(t, user, [[P.TEE, 1]]);
    await advance(shipped.orderId, 'packed');
    await advance(shipped.orderId, 'shipped');
    const res = await api(t, 'POST', `/orders/${shipped.orderId}/cancel`, user, {});
    expect(res.statusCode).toBe(409);
    expect(res.json().error).toMatchObject({ code: 'INVALID_TRANSITION', details: { from: 'shipped', to: 'cancelled' } });
    expect(await status(shipped.orderId)).toBe('shipped');
  });

  it('cancelling twice is a clear 409, and refunds only once', async () => {
    const placed = await placeAndPay(t, user, [[P.KETTLE, 1]]);
    await api(t, 'POST', `/orders/${placed.orderId}/cancel`, user, {});
    const again = await api(t, 'POST', `/orders/${placed.orderId}/cancel`, user, {});
    expect(again.statusCode).toBe(409);
    expect(await stock(t, P.KETTLE)).toMatchObject({ onHand: 65 });
    expect(await payment(placed.orderId)).toEqual({ status: 'refunded', refunded_paise: placed.totalPaise });
  });
});

describe('admin fulfilment and the state machine', () => {
  it('walks paid -> packed -> shipped -> delivered, recording who did each step', async () => {
    const placed = await placeAndPay(t, user, [[P.TEE, 1]]);
    await deliver(placed.orderId);

    const order = await getOrder(t, user, placed.orderId);
    expect(order).toMatchObject({ status: 'delivered', canCancel: false, canReturn: true });
    expect(order.history.map((h: { to: string; actor: string }) => `${h.to}:${h.actor}`)).toEqual(['placed:customer', 'paid:system', 'packed:admin', 'shipped:admin', 'delivered:admin']);
    expect(order.deliveredAt).not.toBeNull();

    const events = (await t.db.query('SELECT event_type FROM notification.outbox WHERE aggregate_id = $1 ORDER BY created_at, id', [placed.orderId])).rows.map((r) => r.event_type);
    expect(events).toEqual(['order.placed', 'order.paid', 'order.packed', 'order.shipped', 'order.delivered']);
    expect(await count(t, "SELECT count(*)::int AS n FROM admin.audit_logs WHERE entity_id = $1 AND action = 'order.status_changed' AND actor_role = 'admin'", [placed.orderId])).toBe(3);
  });

  it('EVERY status change writes history AND an outbox event together (counts always match)', async () => {
    const placed = await placeAndPay(t, user, [[P.TEE, 1]]);
    await deliver(placed.orderId);
    const history = await count(t, 'SELECT count(*)::int AS n FROM orders.status_history WHERE order_id = $1', [placed.orderId]);
    const outbox = await count(t, "SELECT count(*)::int AS n FROM notification.outbox WHERE aggregate_id = $1 AND aggregate_type = 'order'", [placed.orderId]);
    expect(history).toBe(outbox);
  });

  it('INVALID STATUS JUMPS are rejected with 409 and change nothing', async () => {
    const unpaid = await placeOrder(t, user, [[P.TEE, 1]]);
    const paid = await placeAndPay(t, user, [[P.KETTLE, 1]]);

    for (const [orderId, to] of [[unpaid.orderId, 'packed'], [unpaid.orderId, 'shipped'], [unpaid.orderId, 'delivered'], [paid.orderId, 'shipped'], [paid.orderId, 'delivered'], [paid.orderId, 'refunded'], [paid.orderId, 'returned']] as const) {
      const res = await advance(orderId, to);
      expect(res.statusCode, `${to}`).toBe(409);
      expect(res.json().error.code).toBe('INVALID_TRANSITION');
    }
    expect(await status(unpaid.orderId)).toBe('placed');
    expect(await status(paid.orderId)).toBe('paid');
    expect(await count(t, 'SELECT count(*)::int AS n FROM orders.status_history WHERE order_id = $1', [paid.orderId])).toBe(2); // placed, paid. Nothing else
  });

  it('an admin can NEVER mark an order paid (or any system-only / customer-only status)', async () => {
    const placed = await placeOrder(t, user, [[P.TEE, 1]]);
    for (const to of ['paid', 'payment_failed', 'return_requested', 'placed', 'nonsense']) {
      expect((await advance(placed.orderId, to)).statusCode, to).toBe(400);
    }
    expect(await status(placed.orderId)).toBe('placed');
  });

  it('terminal orders cannot be moved at all', async () => {
    const placed = await placeAndPay(t, user, [[P.TEE, 1]]);
    await api(t, 'POST', `/orders/${placed.orderId}/cancel`, user, {});
    for (const to of ['packed', 'cancelled', 'refunded']) expect((await advance(placed.orderId, to)).statusCode).toBe(409);
  });

  it('only admins reach the admin API', async () => {
    const placed = await placeOrder(t, user, [[P.TEE, 1]]);
    expect((await t.app.inject({ method: 'POST', url: `/api/v1/admin/orders/${placed.orderId}/status`, payload: { to: 'packed' } })).statusCode).toBe(401);
    const res = await api(t, 'POST', `/admin/orders/${placed.orderId}/status`, user, { to: 'packed' });
    expect(res.statusCode).toBe(403);
    expect((await api(t, 'GET', '/admin/orders', user)).statusCode).toBe(403);
  });

  it('RACE: admin ships while the customer cancels: exactly one wins and the books stay consistent', async () => {
    for (let round = 0; round < 6; round++) {
      const placed = await placeAndPay(t, user, [[P.TEE, 1]]);
      await advance(placed.orderId, 'packed');
      const before = await stock(t, P.TEE);

      const [ship, cancel] = await Promise.all([advance(placed.orderId, 'shipped'), api(t, 'POST', `/orders/${placed.orderId}/cancel`, user, {})]);
      expect([ship.statusCode, cancel.statusCode].sort(), `round ${round}`).toEqual([200, 409]);

      const finalStatus = await status(placed.orderId);
      const after = await stock(t, P.TEE);
      if (finalStatus === 'shipped') {
        expect(after.onHand).toBe(before.onHand); // stays sold
        expect((await payment(placed.orderId)).status).toBe('succeeded');
      } else {
        expect(finalStatus).toBe('cancelled');
        expect(after.onHand).toBe(before.onHand + 1); // restocked
        expect((await payment(placed.orderId)).status).toBe('refunded');
      }
    }
  });
});

describe('returns', () => {
  async function delivered(): Promise<{ orderId: string; totalPaise: number }> {
    const placed = await placeAndPay(t, user, [[P.KETTLE, 2]]);
    await deliver(placed.orderId);
    return placed;
  }
  const requestReturn = (orderId: string, reason = 'Handle is loose') => api(t, 'POST', `/orders/${orderId}/return`, user, { reason });

  it('full flow: request -> approve -> received -> refunded. Stock returns ONLY at the refund', async () => {
    const { orderId, totalPaise } = await delivered();
    expect(await stock(t, P.KETTLE)).toMatchObject({ onHand: 63 });

    const requested = await requestReturn(orderId);
    expect(requested.statusCode).toBe(200);
    expect(requested.json()).toMatchObject({ status: 'return_requested', return: { status: 'requested', reason: 'Handle is loose' } });
    expect(await stock(t, P.KETTLE)).toMatchObject({ onHand: 63 }); // NOT restocked on request

    expect((await advance(orderId, 'return_approved', { note: 'Send it back' })).json().return).toMatchObject({ status: 'approved', adminNote: 'Send it back' });
    expect(await stock(t, P.KETTLE)).toMatchObject({ onHand: 63 });

    expect((await advance(orderId, 'returned')).json()).toMatchObject({ status: 'returned', return: { status: 'received' } });
    expect(await stock(t, P.KETTLE)).toMatchObject({ onHand: 63 }); // received, but still not restocked
    expect((await payment(orderId)).status).toBe('succeeded');

    const refunded = await advance(orderId, 'refunded');
    expect(refunded.json()).toMatchObject({ status: 'refunded', return: { status: 'refunded' } });
    expect(refunded.json().return.resolvedAt).not.toBeNull();
    expect(await stock(t, P.KETTLE)).toMatchObject({ onHand: 65, reserved: 0 }); // restocked only now
    expect(await payment(orderId)).toEqual({ status: 'refunded', refunded_paise: totalPaise });
  });

  it('a rejected return needs a reason, is final, and the customer keeps the goods (no refund, no restock)', async () => {
    const { orderId } = await delivered();
    await requestReturn(orderId);

    const noReason = await advance(orderId, 'return_rejected');
    expect(noReason.statusCode).toBe(422);
    expect(noReason.json().error.code).toBe('REASON_REQUIRED');

    const rejected = await advance(orderId, 'return_rejected', { reason: 'Damaged by customer' });
    expect(rejected.json()).toMatchObject({ status: 'return_rejected', return: { status: 'rejected', adminNote: 'Damaged by customer' } });
    expect((await advance(orderId, 'return_approved')).statusCode).toBe(409);
    expect((await advance(orderId, 'refunded')).statusCode).toBe(409);
    expect(await stock(t, P.KETTLE)).toMatchObject({ onHand: 63 });
    expect((await payment(orderId)).status).toBe('succeeded');
  });

  it('is allowed only within 7 days of delivery', async () => {
    const { orderId } = await delivered();
    await t.db.query("UPDATE orders.orders SET delivered_at = now() - interval '6 days 23 hours' WHERE id = $1", [orderId]);
    expect((await getOrder(t, user, orderId)).canReturn).toBe(true);

    await t.db.query("UPDATE orders.orders SET delivered_at = now() - interval '7 days 1 hour' WHERE id = $1", [orderId]);
    expect((await getOrder(t, user, orderId)).canReturn).toBe(false);
    const late = await requestReturn(orderId);
    expect(late.statusCode).toBe(422);
    expect(late.json().error.code).toBe('RETURN_WINDOW_CLOSED');
    expect(await status(orderId)).toBe('delivered');
  });

  it('is impossible before delivery, twice, for someone else\'s order, or with a missing reason', async () => {
    const paid = await placeAndPay(t, user, [[P.TEE, 1]]);
    const early = await requestReturn(paid.orderId);
    expect(early.statusCode).toBe(409);

    const { orderId } = await delivered();
    expect((await requestReturn(orderId, 'x')).statusCode).toBe(400);
    expect((await requestReturn(orderId)).statusCode).toBe(200);
    expect((await requestReturn(orderId)).statusCode).toBe(409);

    const other = await shopper(t);
    expect((await api(t, 'POST', `/orders/${orderId}/return`, other, { reason: 'not mine' })).statusCode).toBe(404);
    expect(await count(t, 'SELECT count(*)::int AS n FROM orders.returns')).toBe(1);
  });

  it('admins cannot request a return on a customer\'s behalf', async () => {
    const { orderId } = await delivered();
    expect((await api(t, 'POST', `/orders/${orderId}/return`, admin, { reason: 'because I can' })).statusCode).toBe(404);
  });
});

describe('unpaid orders expire', () => {
  it('cancels an unpaid order after its reservation window and gives everything back', async () => {
    const placed = await placeOrder(t, user, [[P.KETTLE, 2]]);
    const paid = await placeAndPay(t, await shopper(t), [[P.TEE, 1]]); // a different customer, with their own cart
    await t.db.query("UPDATE orders.orders SET reservation_expires_at = now() - interval '1 minute'");

    expect(await t.app.modules.order.service.expireStaleOrders()).toBe(1); // only the unpaid one
    expect(await status(placed.orderId)).toBe('cancelled');
    expect(await statusInDb(paid.orderId)).toBe('paid');
    expect((await getOrder(t, user, placed.orderId)).history.at(-1)).toMatchObject({ actor: 'system', reason: 'reservation_expired' });
    expect(await stock(t, P.KETTLE)).toMatchObject({ onHand: 65, reserved: 0 });
    expect((await payment(placed.orderId)).status).toBe('cancelled');
    expect(await t.app.modules.order.service.expireStaleOrders()).toBe(0);
  });

  it('a payment that arrives after expiry is refunded, not honoured', async () => {
    const placed = await placeOrder(t, user, [[P.KETTLE, 1]]);
    await t.db.query("UPDATE orders.orders SET reservation_expires_at = now() - interval '1 minute'");
    await t.app.modules.order.service.expireStaleOrders();

    expect((await sendWebhook(t, webhookEvent(placed.paymentId, 'payment.succeeded', { amountPaise: placed.totalPaise }))).statusCode).toBe(200);
    expect(await status(placed.orderId)).toBe('cancelled');
    expect((await payment(placed.orderId)).status).toBe('refunded');
  });

  it('RACE: payment and expiry at the same moment: the order ends up either paid or cancelled+refunded, never half-way', async () => {
    for (let round = 0; round < 6; round++) {
      const buyer = await shopper(t); // a fresh cart each round, so every order is exactly one T-shirt
      const placed = await placeOrder(t, buyer, [[P.TEE, 1]]);
      await t.db.query("UPDATE orders.orders SET reservation_expires_at = now() - interval '1 minute' WHERE id = $1", [placed.orderId]);
      const before = await stock(t, P.TEE);

      await Promise.all([simulate(t, buyer, placed.paymentId, 'succeeded'), t.app.modules.order.service.expireStaleOrders()]);

      const final = await statusInDb(placed.orderId);
      const after = await stock(t, P.TEE);
      expect(['paid', 'cancelled'], `round ${round}`).toContain(final);
      if (final === 'paid') {
        expect((await payment(placed.orderId)).status).toBe('succeeded');
        expect(after.onHand).toBe(before.onHand - 1);
        expect(after.reserved).toBe(before.reserved - 1);
      } else {
        expect((await payment(placed.orderId)).status).toBe('refunded');
        expect(after.onHand).toBe(before.onHand);
        expect(after.reserved).toBe(before.reserved - 1);
      }
    }
  });
});
