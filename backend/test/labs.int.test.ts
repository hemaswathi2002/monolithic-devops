import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createTestContext, type Registered, type TestContext } from './helpers/app.js';
import { adminUser, addToCart, api, checkout, count, getOrder, newKey, P, placeAndPay, placeOrder, resetShop, shopper, simulate, stock, type Shopper } from './helpers/shop.js';

/**
 * The three "attack and fix" labs of Phase 1 (README roadmap): double checkout, last-item race,
 * invalid status jump. Each one is an attack that would break a naive implementation; the tests
 * prove ours holds. They run through the real HTTP API against real PostgreSQL and Redis.
 */
let t: TestContext;

beforeAll(async () => {
  t = await createTestContext();
});
beforeEach(async () => {
  await resetShop(t);
});
afterAll(async () => {
  await t.close();
});

const invariants = async () => {
  // Things that must be true no matter what happened: money adds up, stock never negative or oversold.
  const bad = await t.db.query(`
    SELECT 'stock_oversold' AS problem FROM inventory.stock WHERE reserved > on_hand OR on_hand < 0 OR reserved < 0
    UNION ALL SELECT 'order_money_mismatch' FROM orders.orders o
      WHERE o.total_paise <> (SELECT COALESCE(sum(line_total_paise), 0) FROM orders.order_items i WHERE i.order_id = o.id) - o.discount_paise
    UNION ALL SELECT 'duplicate_payment' FROM payment.payments GROUP BY order_id HAVING count(*) > 1
    UNION ALL SELECT 'coupon_overused' FROM cart.coupons WHERE usage_limit IS NOT NULL AND used_count > usage_limit`);
  expect(bad.rows).toEqual([]);
};

describe('LAB 1: double checkout', () => {
  it('ATTACK: the customer double-clicks "Pay" and a flaky network retries. FIX: one order, one payment, stock held once', async () => {
    const user = await shopper(t);
    await addToCart(t, user, P.KETTLE, 3);
    const key = newKey();

    // A burst of identical requests (double click + automatic retries), all in flight together.
    const burst = await Promise.all(Array.from({ length: 10 }, () => checkout(t, user, key)));
    // ...and a late retry after the dust settled.
    const late = await checkout(t, user, key);

    const created = burst.filter((r) => r.statusCode === 201);
    expect(created).toHaveLength(1);
    const orderId = created[0]?.json().order.id as string;
    for (const r of [...burst, late]) {
      if (r.statusCode === 200 || r.statusCode === 201) expect(r.json().order.id).toBe(orderId);
      else expect(r.json().error.code).toBe('CHECKOUT_IN_PROGRESS');
    }
    expect(late.statusCode).toBe(200);

    expect(await count(t, 'SELECT count(*)::int AS n FROM orders.orders')).toBe(1);
    expect(await count(t, 'SELECT count(*)::int AS n FROM payment.payments')).toBe(1);
    expect(await stock(t, P.KETTLE)).toMatchObject({ reserved: 3 });
    await invariants();
  });

  it('ATTACK: the customer pays twice at once. FIX: the order is paid once, stock sold once', async () => {
    const user = await shopper(t);
    const placed = await placeOrder(t, user, [[P.KETTLE, 2]]);
    await Promise.all(Array.from({ length: 5 }, () => simulate(t, user, placed.paymentId, 'succeeded')));

    expect((await getOrder(t, user, placed.orderId)).status).toBe('paid');
    expect(await stock(t, P.KETTLE)).toMatchObject({ onHand: 63, reserved: 0 });
    expect(await count(t, "SELECT count(*)::int AS n FROM orders.status_history WHERE to_status = 'paid'")).toBe(1);
    expect(await count(t, "SELECT count(*)::int AS n FROM notification.outbox WHERE event_type = 'order.paid'")).toBe(1);
    await invariants();
  });

  it('ATTACK: replay the old key after the cart changed. FIX: 409, never a silent wrong order', async () => {
    const user = await shopper(t);
    await addToCart(t, user, P.KETTLE, 1);
    const key = newKey();
    await checkout(t, user, key);
    await addToCart(t, user, P.PHONE, 1);
    const replay = await checkout(t, user, key);
    expect(replay.statusCode).toBe(409);
    expect(replay.json().error.code).toBe('IDEMPOTENCY_KEY_REUSED');
    expect(await count(t, 'SELECT count(*)::int AS n FROM orders.orders')).toBe(1);
  });
});

describe('LAB 2: last-item race', () => {
  it('ATTACK: 15 customers buy the last unit at the same instant. FIX: exactly one gets it', async () => {
    await t.app.modules.inventory.service.adjustStock(P.LAST, -1); // exactly 1 left
    const buyers: Shopper[] = [];
    for (let i = 0; i < 15; i++) {
      const b = await shopper(t);
      await addToCart(t, b, P.LAST, 1);
      buyers.push(b);
    }

    const results = await Promise.all(buyers.map((b) => checkout(t, b)));
    const winners = results.filter((r) => r.statusCode === 201);
    const losers = results.filter((r) => r.statusCode === 409);
    expect(winners).toHaveLength(1);
    expect(losers).toHaveLength(14);
    expect(losers.every((r) => r.json().error.code === 'INSUFFICIENT_STOCK')).toBe(true);

    expect(await count(t, 'SELECT count(*)::int AS n FROM orders.orders')).toBe(1);
    expect(await stock(t, P.LAST)).toMatchObject({ onHand: 1, reserved: 1, available: 0 });
    // The losers' failed attempts left nothing behind.
    expect(await count(t, "SELECT count(*)::int AS n FROM inventory.reservations WHERE status = 'active'")).toBe(1);
    await invariants();
  });

  it('ATTACK: a larger crowd buys a limited stock of 5 in mixed quantities. FIX: never more sold than exists', async () => {
    await t.app.modules.inventory.service.adjustStock(P.LAST, 3); // 5 in total
    const buyers: Shopper[] = [];
    for (let i = 0; i < 12; i++) {
      const b = await shopper(t);
      await addToCart(t, b, P.LAST, (i % 3) + 1);
      buyers.push(b);
    }
    const results = await Promise.all(buyers.map((b) => checkout(t, b)));
    const sold = results.filter((r) => r.statusCode === 201).reduce((sum, r) => sum + (r.json().order.itemCount as number), 0);
    expect(sold).toBeLessThanOrEqual(5);
    expect(sold).toBeGreaterThan(0);
    expect((await stock(t, P.LAST)).reserved).toBe(sold);
    await invariants();
  });

  it('the winner pays, the stock is sold; the losers can buy nothing more. After the unit is gone the product shows out of stock', async () => {
    await t.app.modules.inventory.service.adjustStock(P.LAST, -1);
    const winner = await shopper(t);
    const loser = await shopper(t);
    await addToCart(t, winner, P.LAST, 1);
    await addToCart(t, loser, P.LAST, 1);
    const [a, b] = await Promise.all([checkout(t, winner), checkout(t, loser)]);
    const paid = a.statusCode === 201 ? { user: winner, res: a } : { user: loser, res: b };
    await simulate(t, paid.user, paid.res.json().payment.id, 'succeeded');

    expect(await stock(t, P.LAST)).toMatchObject({ onHand: 0, reserved: 0, available: 0 });
    const product = (await api(t, 'GET', `/products/${P.LAST}`)).json();
    expect(product).toMatchObject({ available: 0, inStock: false });
    await invariants();
  });

  it('ATTACK: the winner walks away without paying. FIX: the unit comes back after the hold expires and the next person can buy it', async () => {
    await t.app.modules.inventory.service.adjustStock(P.LAST, -1);
    const walkaway = await shopper(t);
    const next = await shopper(t);
    await addToCart(t, walkaway, P.LAST, 1);
    await addToCart(t, next, P.LAST, 1);
    expect((await checkout(t, walkaway)).statusCode).toBe(201);
    expect((await checkout(t, next)).statusCode).toBe(409); // held for the first customer

    await t.db.query("UPDATE orders.orders SET reservation_expires_at = now() - interval '1 minute'");
    await t.app.modules.order.service.expireStaleOrders();
    expect((await checkout(t, next)).statusCode).toBe(201);
    await invariants();
  });

  it('ATTACK: a coupon with ONE use left, claimed by 10 checkouts at once. FIX: exactly one gets the discount, the rest are refused and their stock released', async () => {
    await t.app.modules.cart.couponService.createCoupon({ code: 'ONLYONE', description: '', discountType: 'percent', discountValue: 10, minOrderPaise: 0, isActive: true, usageLimit: 1 } as never);
    const buyers: Shopper[] = [];
    for (let i = 0; i < 10; i++) {
      const b = await shopper(t);
      await addToCart(t, b, P.SHOES, 1);
      await api(t, 'POST', '/cart/coupon', b, { code: 'ONLYONE' });
      buyers.push(b);
    }
    const results = await Promise.all(buyers.map((b) => checkout(t, b)));
    expect(results.filter((r) => r.statusCode === 201)).toHaveLength(1);
    const refused = results.filter((r) => r.statusCode !== 201);
    expect(refused.every((r) => r.statusCode === 422 && r.json().error.code === 'COUPON_INVALID')).toBe(true);

    expect((await t.db.query("SELECT used_count FROM cart.coupons WHERE code = 'ONLYONE'")).rows[0].used_count).toBe(1);
    expect(await stock(t, P.SHOES)).toMatchObject({ reserved: 1 }); // only the winner's unit is held
    await invariants();
  });
});

describe('LAB 3: invalid status jump', () => {
  let admin: Registered;
  beforeEach(async () => {
    admin = await adminUser(t);
  });
  const jump = (orderId: string, to: string) => api(t, 'POST', `/admin/orders/${orderId}/status`, admin, { to });

  it('ATTACK: skip steps (ship an unpaid order, deliver without shipping). FIX: 409 and the order is untouched', async () => {
    const user = await shopper(t);
    const unpaid = await placeOrder(t, user, [[P.TEE, 1]]);
    const paid = await placeAndPay(t, await shopper(t), [[P.TEE, 1]]);

    for (const to of ['packed', 'shipped', 'delivered', 'refunded']) expect((await jump(unpaid.orderId, to)).statusCode).toBe(409);
    for (const to of ['shipped', 'delivered', 'returned', 'refunded']) expect((await jump(paid.orderId, to)).statusCode).toBe(409);

    expect((await getOrder(t, user, unpaid.orderId)).status).toBe('placed');
    expect(await count(t, "SELECT count(*)::int AS n FROM orders.orders WHERE status = 'paid'")).toBe(1);
    // Stock was never released or sold by the rejected attempts.
    expect(await stock(t, P.TEE)).toMatchObject({ onHand: 299, reserved: 1 });
    await invariants();
  });

  it('ATTACK: go backwards, or revive a closed order. FIX: terminal and past states are final', async () => {
    const user = await shopper(t);
    const placed = await placeAndPay(t, user, [[P.TEE, 1]]);
    for (const to of ['packed', 'shipped', 'delivered']) await jump(placed.orderId, to);

    expect((await jump(placed.orderId, 'packed')).statusCode).toBe(409);
    expect((await jump(placed.orderId, 'cancelled')).statusCode).toBe(409);

    const cancelled = await placeAndPay(t, await shopper(t), [[P.TEE, 1]]);
    await jump(cancelled.orderId, 'cancelled');
    for (const to of ['packed', 'shipped', 'delivered']) expect((await jump(cancelled.orderId, to)).statusCode).toBe(409);
    await invariants();
  });

  it('ATTACK: a customer forges their own payment or fulfilment. FIX: only the signed webhook can pay, only admins can fulfil', async () => {
    const user = await shopper(t);
    const placed = await placeOrder(t, user, [[P.TEE, 1]]);
    expect((await api(t, 'POST', `/admin/orders/${placed.orderId}/status`, user, { to: 'shipped' })).statusCode).toBe(403);
    expect((await jump(placed.orderId, 'paid')).statusCode).toBe(400);
    expect((await api(t, 'POST', '/webhooks/payment', undefined, { id: 'evt_forged_by_customer', type: 'payment.succeeded', paymentId: placed.paymentId, createdAt: new Date().toISOString() })).statusCode).toBe(401);
    expect((await getOrder(t, user, placed.orderId)).status).toBe('placed');
  });
});

describe('end to end: the whole customer journey', () => {
  it('browse -> cart -> coupon -> checkout -> pay -> ship -> deliver -> return -> refund, with every invariant intact', async () => {
    const admin = await adminUser(t);
    const user = await shopper(t);

    const catalog = (await api(t, 'GET', '/products?q=running')).json();
    const shoes = catalog.items[0];
    expect(shoes.name).toContain('Running');

    const stockBefore = await stock(t, shoes.id);
    await addToCart(t, user, shoes.id, 1);
    await addToCart(t, user, P.TEE, 2);
    const withCoupon = (await api(t, 'POST', '/cart/coupon', user, { code: 'WELCOME10' })).json();
    expect(withCoupon.discountPaise).toBe(Math.floor(((shoes.pricePaise as number) + 2 * 49_900) * 0.1));

    const placed = await checkout(t, user);
    expect(placed.statusCode).toBe(201);
    const { order, payment } = placed.json();
    expect(order.totalPaise).toBe(order.subtotalPaise - order.discountPaise);
    expect(payment.amountPaise).toBe(order.totalPaise);

    await simulate(t, user, payment.id, 'succeeded');
    expect((await api(t, 'GET', '/cart', user)).json().items).toEqual([]);
    for (const to of ['packed', 'shipped', 'delivered']) expect((await api(t, 'POST', `/admin/orders/${order.id}/status`, admin, { to })).statusCode).toBe(200);

    expect((await api(t, 'POST', `/orders/${order.id}/return`, user, { reason: 'Wrong size' })).statusCode).toBe(200);
    for (const to of ['return_approved', 'returned', 'refunded']) expect((await api(t, 'POST', `/admin/orders/${order.id}/status`, admin, { to })).statusCode).toBe(200);

    const final = await getOrder(t, user, order.id);
    expect(final).toMatchObject({ status: 'refunded', payment: { status: 'refunded', refundedPaise: order.totalPaise }, return: { status: 'refunded' } });
    expect(final.history.map((h: { to: string }) => h.to)).toEqual(['placed', 'paid', 'packed', 'shipped', 'delivered', 'return_requested', 'return_approved', 'returned', 'refunded']);
    expect(await stock(t, shoes.id)).toMatchObject({ onHand: stockBefore.onHand, reserved: 0 }); // sold, then returned and restocked
    expect((await t.db.query("SELECT used_count FROM cart.coupons WHERE code = 'WELCOME10'")).rows[0].used_count).toBe(0); // the coupon use was given back
    await invariants();
  });
});
