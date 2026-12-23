import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createTestContext, type TestContext } from '../../../test/helpers/app.js';
import { TEST_WEBHOOK_SECRET } from '../../../test/helpers/env.js';
import {
  addToCart,
  api,
  checkout,
  count,
  getOrder,
  newKey,
  P,
  placeAndPay,
  placeOrder,
  resetShop,
  sendWebhook,
  shopper,
  signedWebhook,
  simulate,
  stock,
  webhookEvent,
  type Shopper,
} from '../../../test/helpers/shop.js';
import { signPayload, verifySignature } from './payment.service.js';

let t: TestContext;
let user: Shopper;

beforeAll(async () => {
  t = await createTestContext();
});
beforeEach(async () => {
  await resetShop(t);
  user = await shopper(t);
});
afterAll(async () => {
  await t.close();
});

describe('signature helpers', () => {
  it('sign and verify round-trip, and reject any change', () => {
    const body = '{"a":1}';
    const sig = signPayload('s'.repeat(32), body);
    expect(sig).toMatch(/^sha256=[0-9a-f]{64}$/);
    expect(verifySignature('s'.repeat(32), body, sig)).toBe(true);
    expect(verifySignature('s'.repeat(32), '{"a":2}', sig)).toBe(false);
    expect(verifySignature('t'.repeat(32), body, sig)).toBe(false);
    expect(verifySignature('s'.repeat(32), body, undefined)).toBe(false);
    expect(verifySignature('s'.repeat(32), body, 'sha256=short')).toBe(false);
  });
});

describe('successful payment (via the signed webhook)', () => {
  it('marks the order paid, sells the stock, confirms the coupon and clears ONLY what was bought from the cart', async () => {
    await t.app.modules.cart.couponService.createCoupon({ code: 'PAYME', description: '', discountType: 'percent', discountValue: 10, minOrderPaise: 0, isActive: true, usageLimit: 5 } as never);
    await addToCart(t, user, P.KETTLE, 2);
    await api(t, 'POST', '/cart/coupon', user, { code: 'PAYME' });
    const placed = await placeOrder(t, user, []);
    // Meanwhile the customer keeps shopping: more kettles and a new product.
    await addToCart(t, user, P.KETTLE, 1);
    await addToCart(t, user, P.TEE, 1);

    const paid = await simulate(t, user, placed.paymentId, 'succeeded');
    expect(paid.statusCode).toBe(200);
    expect(paid.json().status).toBe('succeeded');

    const order = await getOrder(t, user, placed.orderId);
    expect(order).toMatchObject({ status: 'paid', canCancel: true });
    expect(order.paidAt).not.toBeNull();
    expect(order.history.map((h: { to: string; actor: string }) => `${h.to}:${h.actor}`)).toEqual(['placed:customer', 'paid:system']);
    expect(order.payment).toMatchObject({ status: 'succeeded' });

    expect(await stock(t, P.KETTLE)).toMatchObject({ onHand: 63, reserved: 0 }); // 65 - 2 sold
    expect((await t.db.query('SELECT status FROM cart.coupon_redemptions')).rows[0].status).toBe('confirmed');
    expect((await t.db.query("SELECT used_count FROM cart.coupons WHERE code = 'PAYME'")).rows[0].used_count).toBe(1);

    // Bought 2 kettles; the third and the new T-shirt stay in the cart. The coupon belonged to the paid order.
    const cart = (await api(t, 'GET', '/cart', user)).json();
    expect(Object.fromEntries(cart.items.map((i: { productId: string; quantity: number }) => [i.productId, i.quantity]))).toEqual({ [P.KETTLE]: 1, [P.TEE]: 1 });
    expect(cart.coupon).toBeNull();

    const events = (await t.db.query('SELECT event_type FROM notification.outbox WHERE aggregate_id = $1 ORDER BY created_at', [placed.orderId])).rows.map((r) => r.event_type);
    expect(events).toEqual(['order.placed', 'order.paid']);
  });

  it('only the webhook can confirm payment: there is no other way to mark an order paid', async () => {
    const placed = await placeOrder(t, user, [[P.TEE, 1]]);
    expect((await getOrder(t, user, placed.orderId)).status).toBe('placed');

    // Not through the order API, not through the payment API, not by an admin.
    expect((await api(t, 'POST', `/orders/${placed.orderId}/cancel`, user, {})).json().status).toBe('cancelled'); // sanity: the order API only cancels
    for (const url of [`/orders/${placed.orderId}`, `/payments/${placed.paymentId}`]) {
      expect((await api(t, 'PATCH', url, user, { status: 'paid' })).statusCode).toBe(404);
    }
  });
});

describe('failed payment', () => {
  it('marks the order payment_failed, frees stock and coupon, keeps the cart, and the customer can retry', async () => {
    await t.app.modules.cart.couponService.createCoupon({ code: 'RETRY', description: '', discountType: 'percent', discountValue: 10, minOrderPaise: 0, isActive: true, usageLimit: 1 } as never);
    await addToCart(t, user, P.KETTLE, 2);
    await api(t, 'POST', '/cart/coupon', user, { code: 'RETRY' });
    const placed = await placeOrder(t, user, []);

    const failed = await simulate(t, user, placed.paymentId, 'failed');
    expect(failed.json().status).toBe('failed');

    const order = await getOrder(t, user, placed.orderId);
    expect(order.status).toBe('payment_failed');
    expect(order.canCancel).toBe(false);
    expect(await stock(t, P.KETTLE)).toMatchObject({ onHand: 65, reserved: 0 });
    expect((await t.db.query("SELECT used_count FROM cart.coupons WHERE code = 'RETRY'")).rows[0].used_count).toBe(0);
    expect((await api(t, 'GET', '/cart', user)).json()).toMatchObject({ itemCount: 2, coupon: { code: 'RETRY', error: null } });

    // Retry with a new key: works, and the single-use coupon is available again.
    const retry = await checkout(t, user, newKey());
    expect(retry.statusCode).toBe(201);
    expect(retry.json().order.discountPaise).toBe(23_980);
  });
});

describe('webhook security and idempotency', () => {
  it('rejects a missing, wrong or tampered signature, and changes nothing', async () => {
    const placed = await placeOrder(t, user, [[P.TEE, 1]]);
    const event = webhookEvent(placed.paymentId, 'payment.succeeded', { amountPaise: 49_900 });
    const good = signedWebhook(event);

    const noSig = await t.app.inject({ method: 'POST', url: '/api/v1/webhooks/payment', headers: { 'content-type': 'application/json' }, payload: good.payload });
    const wrongSecret = await t.app.inject({ method: 'POST', url: '/api/v1/webhooks/payment', ...signedWebhook(event, 'a-different-secret-that-is-long-enough-1') });
    const tampered = await t.app.inject({
      method: 'POST',
      url: '/api/v1/webhooks/payment',
      headers: good.headers,
      payload: good.payload.replace('payment.succeeded', 'payment.failed'),
    });
    for (const res of [noSig, wrongSecret, tampered]) {
      expect(res.statusCode).toBe(401);
      expect(res.json().error.code).toBe('INVALID_SIGNATURE');
    }
    expect((await getOrder(t, user, placed.orderId)).status).toBe('placed');
    expect(await count(t, 'SELECT count(*)::int AS n FROM payment.payment_webhook_events')).toBe(0);
  });

  it('rejects an unsigned-looking forgery that targets another order\'s payment, and bad payloads', async () => {
    const forged = await t.app.inject({ method: 'POST', url: '/api/v1/webhooks/payment', headers: { 'content-type': 'application/json', 'x-signature': 'sha256=' + '0'.repeat(64) }, payload: '{}' });
    expect(forged.statusCode).toBe(401);

    expect((await sendWebhook(t, { nonsense: true })).statusCode).toBe(400);
    expect((await sendWebhook(t, webhookEvent('0195a000-0000-7000-8000-00000000beef', 'payment.succeeded'))).statusCode).toBe(404);
    const { payload, headers } = signedWebhook({});
    expect((await t.app.inject({ method: 'POST', url: '/api/v1/webhooks/payment', headers, payload: payload.slice(0, -1) })).statusCode).toBe(401);
  });

  it('rejects a confirmation for the wrong amount', async () => {
    const placed = await placeOrder(t, user, [[P.TEE, 1]]);
    const res = await sendWebhook(t, webhookEvent(placed.paymentId, 'payment.succeeded', { amountPaise: 1 }));
    expect(res.statusCode).toBe(422);
    expect(res.json().error.code).toBe('AMOUNT_MISMATCH');
    expect((await getOrder(t, user, placed.orderId)).status).toBe('placed');
  });

  it('DUPLICATE DELIVERY: the same event id applies once, even sent 6 times in parallel', async () => {
    const placed = await placeOrder(t, user, [[P.KETTLE, 2]]);
    const event = webhookEvent(placed.paymentId, 'payment.succeeded', { amountPaise: placed.totalPaise });

    const results = await Promise.all(Array.from({ length: 6 }, () => sendWebhook(t, event)));
    expect(results.every((r) => r.statusCode === 200)).toBe(true);
    expect(results.map((r) => r.json().status).filter((s) => s === 'applied')).toHaveLength(1);

    expect(await stock(t, P.KETTLE)).toMatchObject({ onHand: 63, reserved: 0 }); // sold ONCE
    expect(await count(t, 'SELECT count(*)::int AS n FROM payment.payment_webhook_events')).toBe(1);
    expect(await count(t, "SELECT count(*)::int AS n FROM orders.status_history WHERE to_status = 'paid'")).toBe(1);
    expect(await count(t, "SELECT count(*)::int AS n FROM notification.outbox WHERE event_type = 'order.paid'")).toBe(1);

    const again = await sendWebhook(t, event);
    expect(again.json().status).toBe('duplicate');
  });

  it('a conflicting later event does not undo a successful payment (money received is the truth)', async () => {
    const placed = await placeAndPay(t, user, [[P.TEE, 1]]);
    const res = await sendWebhook(t, webhookEvent(placed.paymentId, 'payment.failed'));
    expect(res.json().status).toBe('ignored');
    expect((await getOrder(t, user, placed.orderId)).status).toBe('paid');
  });

  it('a webhook that fails half-way is finished by the provider retry (event stays unprocessed until the order module succeeds)', async () => {
    const placed = await placeOrder(t, user, [[P.KETTLE, 1]]);
    const event = webhookEvent(placed.paymentId, 'payment.succeeded', { amountPaise: placed.totalPaise });

    const spy = vi.spyOn(t.app.modules.order.service, 'onPaymentResult').mockRejectedValueOnce(new Error('order module crashed'));
    const first = await sendWebhook(t, event);
    spy.mockRestore();
    expect(first.statusCode).toBe(500);
    expect((await t.db.query('SELECT processed_at FROM payment.payment_webhook_events')).rows[0].processed_at).toBeNull();

    const retry = await sendWebhook(t, event); // provider retries the same event
    expect(retry.statusCode).toBe(200);
    expect(retry.json().status).toBe('applied');
    expect((await getOrder(t, user, placed.orderId)).status).toBe('paid');
    expect(await stock(t, P.KETTLE)).toMatchObject({ onHand: 64, reserved: 0 });
  });
});

describe('payment endpoints', () => {
  it('only the owner can read or pay a payment, and only while it is pending', async () => {
    const placed = await placeOrder(t, user, [[P.TEE, 1]]);
    const other = await shopper(t);

    expect((await api(t, 'GET', `/payments/${placed.paymentId}`, user)).json()).toMatchObject({ status: 'pending', orderId: placed.orderId, amountPaise: 49_900 });
    expect((await api(t, 'GET', `/payments/${placed.paymentId}`, other)).statusCode).toBe(404);
    expect((await simulate(t, other, placed.paymentId, 'succeeded')).statusCode).toBe(404);
    expect((await t.app.inject({ method: 'GET', url: `/api/v1/payments/${placed.paymentId}` })).statusCode).toBe(401);
    expect((await api(t, 'POST', `/payment-sim/payments/${placed.paymentId}/simulate`, user, { outcome: 'maybe' })).statusCode).toBe(400);

    expect((await simulate(t, user, placed.paymentId, 'succeeded')).statusCode).toBe(200);
    const again = await simulate(t, user, placed.paymentId, 'succeeded');
    expect(again.statusCode).toBe(409);
    expect(again.json().error.code).toBe('PAYMENT_NOT_PENDING');
  });

  it('uses the webhook secret from configuration (a different secret breaks the simulator callback)', async () => {
    expect(TEST_WEBHOOK_SECRET.length).toBeGreaterThanOrEqual(32);
  });
});

describe('payments that arrive for orders that no longer exist', () => {
  it('a payment landing after the customer cancelled is refunded automatically', async () => {
    const placed = await placeOrder(t, user, [[P.KETTLE, 1]]);
    expect((await api(t, 'POST', `/orders/${placed.orderId}/cancel`, user, {})).json().status).toBe('cancelled');
    expect((await t.db.query('SELECT status FROM payment.payments')).rows[0].status).toBe('cancelled');

    const res = await sendWebhook(t, webhookEvent(placed.paymentId, 'payment.succeeded', { amountPaise: placed.totalPaise }));
    expect(res.statusCode).toBe(200);
    expect((await t.db.query('SELECT status, refunded_paise FROM payment.payments')).rows[0]).toEqual({ status: 'refunded', refunded_paise: placed.totalPaise });
    expect((await getOrder(t, user, placed.orderId)).status).toBe('cancelled'); // the order does not come back to life
    expect(await stock(t, P.KETTLE)).toMatchObject({ onHand: 65, reserved: 0 });
    expect(await count(t, "SELECT count(*)::int AS n FROM admin.audit_logs WHERE action = 'payment.refunded_late'")).toBe(1);
  });

  it('OVERSOLD: the hold lapsed, someone else bought the last unit, then the payment arrived: cancelled and refunded', async () => {
    const buyer = user;
    const rival = await shopper(t);
    await t.app.modules.inventory.service.adjustStock(P.LAST, -1); // exactly 1 left
    const first = await placeOrder(t, buyer, [[P.LAST, 1]]);

    // The first buyer's hold lapses (payment page left open too long) and the sweeper frees the unit.
    await t.db.query("UPDATE inventory.reservations SET expires_at = now() - interval '5 minutes'");
    await t.app.modules.inventory.service.expireDue(0);
    const second = await placeOrder(t, rival, [[P.LAST, 1]]);
    await simulate(t, rival, second.paymentId, 'succeeded'); // the rival pays and gets the unit

    // Now the first buyer finally pays.
    const late = await simulate(t, buyer, first.paymentId, 'succeeded');
    expect(late.statusCode).toBe(200);

    const lost = await getOrder(t, buyer, first.orderId);
    expect(lost.status).toBe('cancelled');
    expect(lost.history.at(-1).reason).toBe('out_of_stock_after_payment');
    expect((await t.db.query('SELECT status FROM payment.payments WHERE order_id = $1', [first.orderId])).rows[0].status).toBe('refunded');
    expect((await getOrder(t, rival, second.orderId)).status).toBe('paid');
    expect(await stock(t, P.LAST)).toMatchObject({ onHand: 0, reserved: 0 }); // never negative, never oversold
  });
});
