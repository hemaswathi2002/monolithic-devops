import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createTestContext, type TestContext } from '../../../test/helpers/app.js';
import { addToCart, api, checkout, count, newKey, P, resetShop, shopper, stock, type Shopper } from '../../../test/helpers/shop.js';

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

const orderCount = () => count(t, 'SELECT count(*)::int AS n FROM orders.orders');

describe('POST /checkout: happy path', () => {
  it('creates an order priced by the server, reserves stock and starts a pending payment', async () => {
    await addToCart(t, user, P.KETTLE, 2);
    await addToCart(t, user, P.TEE, 1);
    const res = await checkout(t, user);

    expect(res.statusCode).toBe(201);
    const { order, payment } = res.json();
    expect(order).toMatchObject({ status: 'placed', subtotalPaise: 2 * 119_900 + 49_900, discountPaise: 0, totalPaise: 289_700, currency: 'INR', itemCount: 3, canCancel: true, canReturn: false });
    expect(order.items.map((i: { name: string; unitPricePaise: number; quantity: number }) => [i.name, i.unitPricePaise, i.quantity]).sort()).toEqual(
      [['Essential Cotton T-Shirt', 49_900, 1], ['SteelPro Electric Kettle 1.8L', 119_900, 2]].sort(),
    );
    expect(payment).toMatchObject({ orderId: order.id, amountPaise: 289_700, status: 'pending' });
    expect(res.headers['idempotent-replayed']).toBe('false');
    expect(new Date(order.reservationExpiresAt).getTime()).toBeGreaterThan(Date.now() + 9 * 60_000);

    // Stock is held, not sold.
    expect(await stock(t, P.KETTLE)).toMatchObject({ onHand: 65, reserved: 2, available: 63 });
    // The cart stays intact until the payment succeeds.
    expect((await api(t, 'GET', '/cart', user)).json().itemCount).toBe(3);
  });

  it('snapshots the shipping address and writes history and an outbox event in the same transaction', async () => {
    await addToCart(t, user, P.TEE, 1);
    const { order } = (await checkout(t, user)).json();
    expect(order.shippingAddress).toMatchObject({ fullName: 'Asha Rao', city: 'Bengaluru', postalCode: '560001' });
    expect(order.history).toEqual([expect.objectContaining({ from: null, to: 'placed', actor: 'customer' })]);

    const { rows } = await t.db.query("SELECT event_type, status, payload FROM notification.outbox WHERE aggregate_id = $1", [order.id]);
    expect(rows).toEqual([expect.objectContaining({ event_type: 'order.placed', status: 'pending' })]);
    expect(rows[0].payload).toMatchObject({ orderId: order.id, to: 'placed', totalPaise: 49_900 });

    // Editing the saved address afterwards never changes the order.
    await api(t, 'PATCH', `/me/addresses/${user.addressId}`, user, { city: 'Mumbai' });
    expect((await api(t, 'GET', `/orders/${order.id}`, user)).json().shippingAddress.city).toBe('Bengaluru');
  });

  it('PRICE SNAPSHOT: later price changes do not touch an existing order', async () => {
    await addToCart(t, user, P.KETTLE, 1);
    const { order } = (await checkout(t, user)).json();
    await t.app.modules.catalog.service.updateProduct(P.KETTLE, { pricePaise: 1_000, name: 'Renamed Kettle' });

    const again = (await api(t, 'GET', `/orders/${order.id}`, user)).json();
    expect(again.items[0]).toMatchObject({ unitPricePaise: 119_900, name: 'SteelPro Electric Kettle 1.8L' });
    expect(again.totalPaise).toBe(119_900);
  });

  it('ignores any price or total the client tries to send', async () => {
    await addToCart(t, user, P.KETTLE, 1);
    const res = await api(t, 'POST', '/checkout', user, { addressId: user.addressId, totalPaise: 1, subtotalPaise: 1, items: [{ productId: P.KETTLE, pricePaise: 1 }] } as object, { 'idempotency-key': newKey() });
    expect(res.statusCode).toBe(201);
    expect(res.json().order.totalPaise).toBe(119_900);
  });

  it('applies a coupon: discount is server-calculated and the use is reserved', async () => {
    await t.app.modules.cart.couponService.createCoupon({ code: 'TEN', description: '', discountType: 'percent', discountValue: 10, minOrderPaise: 0, isActive: true, usageLimit: 5 } as never);
    await addToCart(t, user, P.SHOES, 1);
    await api(t, 'POST', '/cart/coupon', user, { code: 'ten' });

    const { order, payment } = (await checkout(t, user)).json();
    expect(order).toMatchObject({ subtotalPaise: 299_900, discountPaise: 29_990, totalPaise: 269_910, couponCode: 'TEN' });
    expect(payment.amountPaise).toBe(269_910);
    expect((await t.db.query("SELECT used_count FROM cart.coupons WHERE code = 'TEN'")).rows[0].used_count).toBe(1);
    expect((await t.db.query('SELECT status FROM cart.coupon_redemptions')).rows[0].status).toBe('reserved'); // confirmed only when paid
  });
});

describe('POST /checkout: validation', () => {
  it('requires login and a well-formed Idempotency-Key', async () => {
    await addToCart(t, user, P.TEE, 1);
    const noAuth = await t.app.inject({ method: 'POST', url: '/api/v1/checkout', headers: { 'idempotency-key': newKey() }, payload: { addressId: user.addressId } });
    expect(noAuth.statusCode).toBe(401);

    const noKey = await api(t, 'POST', '/checkout', user, { addressId: user.addressId });
    expect(noKey.statusCode).toBe(400);
    for (const bad of ['short', 'has spaces in it!', 'x'.repeat(129)]) {
      expect((await api(t, 'POST', '/checkout', user, { addressId: user.addressId }, { 'idempotency-key': bad })).statusCode).toBe(400);
    }
    expect(await orderCount()).toBe(0);
  });

  it('rejects an empty cart, an unknown address and someone else address', async () => {
    const empty = await checkout(t, user);
    expect(empty.statusCode).toBe(422);
    expect(empty.json().error.code).toBe('CART_EMPTY');

    await addToCart(t, user, P.TEE, 1);
    expect((await checkout(t, user, newKey(), '0195a000-0000-7000-8000-00000000beef')).json().error.code).toBe('ADDRESS_NOT_FOUND');

    const other = await shopper(t);
    const stolen = await checkout(t, user, newKey(), other.addressId);
    expect(stolen.statusCode).toBe(422);
    expect(stolen.json().error.code).toBe('ADDRESS_NOT_FOUND');
    expect(await orderCount()).toBe(0);
  });

  it('rejects a product that was deactivated after it was added, and leaves no reservation', async () => {
    await addToCart(t, user, P.TEE, 1);
    await addToCart(t, user, P.KETTLE, 1);
    await t.app.modules.catalog.service.updateProduct(P.TEE, { isActive: false });
    const res = await checkout(t, user);
    expect(res.statusCode).toBe(422);
    expect(res.json().error.code).toBe('PRODUCT_UNAVAILABLE');
    expect(await orderCount()).toBe(0);
    expect(await stock(t, P.KETTLE)).toMatchObject({ reserved: 0 });
  });

  it('rejects when stock is short: nothing is reserved for ANY line, no order, no coupon use', async () => {
    await t.app.modules.cart.couponService.createCoupon({ code: 'KEEP', description: '', discountType: 'percent', discountValue: 10, minOrderPaise: 0, isActive: true, usageLimit: 5 } as never);
    await addToCart(t, user, P.KETTLE, 1);
    await addToCart(t, user, P.LAST, 3); // only 2 exist
    await api(t, 'POST', '/cart/coupon', user, { code: 'KEEP' });

    const res = await checkout(t, user);
    expect(res.statusCode).toBe(409);
    expect(res.json().error).toMatchObject({ code: 'INSUFFICIENT_STOCK', details: { productId: P.LAST, requested: 3, available: 2 } });
    expect(await orderCount()).toBe(0);
    expect(await stock(t, P.KETTLE)).toMatchObject({ reserved: 0 });
    expect(await stock(t, P.LAST)).toMatchObject({ reserved: 0 });
    expect((await t.db.query("SELECT used_count FROM cart.coupons WHERE code = 'KEEP'")).rows[0].used_count).toBe(0);
    expect((await t.db.query('SELECT status, failure_code FROM orders.checkout_attempts')).rows).toEqual([{ status: 'failed', failure_code: 'INSUFFICIENT_STOCK' }]);
  });

  it('refuses a coupon that stopped being valid, before touching stock', async () => {
    const coupon = await t.app.modules.cart.couponService.createCoupon({ code: 'GONE', description: '', discountType: 'percent', discountValue: 10, minOrderPaise: 0, isActive: true } as never);
    await addToCart(t, user, P.KETTLE, 1);
    await api(t, 'POST', '/cart/coupon', user, { code: 'GONE' });
    await t.app.modules.cart.couponService.updateCoupon(coupon.id, { isActive: false });

    const res = await checkout(t, user);
    expect(res.statusCode).toBe(422);
    expect(res.json().error).toMatchObject({ code: 'COUPON_INVALID', details: { reason: 'inactive' } });
    expect(await stock(t, P.KETTLE)).toMatchObject({ reserved: 0 });
  });
});

describe('POST /checkout: idempotency', () => {
  it('a retry with the same key and cart returns the SAME order (200), creating nothing new', async () => {
    await addToCart(t, user, P.KETTLE, 2);
    const key = newKey();
    const first = await checkout(t, user, key);
    const second = await checkout(t, user, key);

    expect(first.statusCode).toBe(201);
    expect(second.statusCode).toBe(200);
    expect(second.headers['idempotent-replayed']).toBe('true');
    expect(second.json().order.id).toBe(first.json().order.id);
    expect(second.json().payment.id).toBe(first.json().payment.id);
    expect(await orderCount()).toBe(1);
    expect(await stock(t, P.KETTLE)).toMatchObject({ reserved: 2 }); // held once, not twice
  });

  it('DOUBLE CLICK: 8 simultaneous identical requests create exactly one order', async () => {
    await addToCart(t, user, P.KETTLE, 1);
    const key = newKey();
    const results = await Promise.all(Array.from({ length: 8 }, () => checkout(t, user, key)));

    const ok = results.filter((r) => r.statusCode === 201 || r.statusCode === 200);
    const inProgress = results.filter((r) => r.statusCode === 409);
    expect(results.filter((r) => r.statusCode === 201)).toHaveLength(1);
    expect(ok.length + inProgress.length).toBe(8);
    expect(inProgress.every((r) => r.json().error.code === 'CHECKOUT_IN_PROGRESS')).toBe(true);

    expect(await orderCount()).toBe(1);
    expect(await count(t, 'SELECT count(*)::int AS n FROM orders.checkout_attempts')).toBe(1);
    expect(await count(t, 'SELECT count(*)::int AS n FROM payment.payments')).toBe(1);
    expect(await stock(t, P.KETTLE)).toMatchObject({ reserved: 1 });
    const ids = new Set(ok.map((r) => r.json().order.id));
    expect(ids.size).toBe(1);
  });

  it('the same key with a DIFFERENT cart is a 409, never the old order silently', async () => {
    await addToCart(t, user, P.KETTLE, 1);
    const key = newKey();
    const first = await checkout(t, user, key);
    await addToCart(t, user, P.TEE, 1); // the cart changed

    const second = await checkout(t, user, key);
    expect(second.statusCode).toBe(409);
    expect(second.json().error.code).toBe('IDEMPOTENCY_KEY_REUSED');
    expect(second.json().error.details.orderId).toBe(first.json().order.id);
    expect(await orderCount()).toBe(1);
  });

  it('the same key with a different address is also a 409', async () => {
    await addToCart(t, user, P.KETTLE, 1);
    const second = (await api(t, 'POST', '/me/addresses', user, { fullName: 'B', phone: '+919876543210', line1: 'x', city: 'y', state: 'z', postalCode: '110001' })).json();
    const key = newKey();
    await checkout(t, user, key);
    expect((await checkout(t, user, key, second.id)).json().error.code).toBe('IDEMPOTENCY_KEY_REUSED');
  });

  it('keys are scoped per user: someone else using the same key gets their own order', async () => {
    const other = await shopper(t);
    await addToCart(t, user, P.KETTLE, 1);
    await addToCart(t, other, P.KETTLE, 1);
    const key = newKey();
    const a = await checkout(t, user, key);
    const b = await checkout(t, other, key);
    expect([a.statusCode, b.statusCode]).toEqual([201, 201]);
    expect(a.json().order.id).not.toBe(b.json().order.id);
  });

  it('a failed attempt keeps its key: retrying it says so, and a NEW key works', async () => {
    await addToCart(t, user, P.LAST, 3);
    const key = newKey();
    expect((await checkout(t, user, key)).statusCode).toBe(409);
    const retry = await checkout(t, user, key);
    expect(retry.statusCode).toBe(409);
    expect(retry.json().error.code).toBe('CHECKOUT_FAILED');

    await api(t, 'PATCH', `/cart/items/${P.LAST}`, user, { quantity: 1 });
    expect((await checkout(t, user, newKey())).statusCode).toBe(201);
  });
});

describe('POST /checkout: compensation when a later step fails', () => {
  it('payment creation fails: the order is cancelled, stock and coupon are released, the attempt fails', async () => {
    await t.app.modules.cart.couponService.createCoupon({ code: 'UNDO', description: '', discountType: 'percent', discountValue: 10, minOrderPaise: 0, isActive: true, usageLimit: 5 } as never);
    await addToCart(t, user, P.KETTLE, 2);
    await api(t, 'POST', '/cart/coupon', user, { code: 'UNDO' });

    const spy = vi.spyOn(t.app.modules.payment.service, 'create').mockRejectedValueOnce(new Error('payment provider down'));
    const res = await checkout(t, user);
    spy.mockRestore();

    expect(res.statusCode).toBe(500);
    const { rows } = await t.db.query('SELECT status FROM orders.orders');
    expect(rows).toEqual([{ status: 'cancelled' }]);
    expect(await stock(t, P.KETTLE)).toMatchObject({ onHand: 65, reserved: 0 });
    expect((await t.db.query("SELECT used_count FROM cart.coupons WHERE code = 'UNDO'")).rows[0].used_count).toBe(0);
    expect((await t.db.query('SELECT status FROM orders.checkout_attempts')).rows[0].status).toBe('failed');
    expect((await api(t, 'GET', '/cart', user)).json().itemCount).toBe(2); // cart untouched: the customer can retry

    expect((await checkout(t, user)).statusCode).toBe(201); // and the retry works
  });

  it('a crash BEFORE the order exists is repaired by the sweeper: stock and coupon come back', async () => {
    await addToCart(t, user, P.KETTLE, 2);
    // Simulate a process that died after reserving stock but before creating the order.
    const orderId = '0195a000-0000-7000-8000-0000000000e1';
    await t.app.modules.inventory.api.reserve(orderId, [{ productId: P.KETTLE, quantity: 2 }], new Date(Date.now() + 600_000));
    await t.db.query(
      `INSERT INTO orders.checkout_attempts (user_id, idempotency_key, request_hash, order_id, expires_at) VALUES ($1, 'crashed-attempt-1', 'h', $2, now() - interval '1 minute')`,
      [user.userId, orderId],
    );
    expect(await stock(t, P.KETTLE)).toMatchObject({ reserved: 2 });

    expect(await t.app.modules.order.service.sweepStaleAttempts()).toBe(1);
    expect(await stock(t, P.KETTLE)).toMatchObject({ reserved: 0 });
    expect((await t.db.query('SELECT status, failure_code FROM orders.checkout_attempts')).rows[0]).toEqual({ status: 'failed', failure_code: 'STALE_NO_ORDER' });
  });

  it('a crash AFTER the order exists but before payment is cancelled cleanly by the sweeper', async () => {
    await addToCart(t, user, P.TEE, 1);
    const spy = vi.spyOn(t.app.modules.payment.service, 'create').mockImplementationOnce(async () => {
      throw new Error('simulated hard crash');
    });
    await checkout(t, user);
    spy.mockRestore();
    // Undo the compensation to mimic a process that never got to run it.
    await t.db.query("UPDATE orders.checkout_attempts SET status = 'processing', failure_code = NULL, expires_at = now() - interval '1 minute'");
    await t.db.query("UPDATE orders.orders SET status = 'placed', cancelled_at = NULL");
    await t.db.query("UPDATE inventory.reservations SET status = 'active'");
    await t.db.query('UPDATE inventory.stock SET reserved = 1 WHERE product_id = $1', [P.TEE]);

    expect(await t.app.modules.order.service.sweepStaleAttempts()).toBe(1);
    expect((await t.db.query('SELECT status FROM orders.orders')).rows[0].status).toBe('cancelled');
    expect(await stock(t, P.TEE)).toMatchObject({ reserved: 0 });
  });
});
