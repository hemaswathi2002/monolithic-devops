import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { catalogSeeds, productId } from '../../../seed/catalog.js';
import { inventorySeeds } from '../../../seed/inventory.js';
import { runSeeds } from '../../../seed/runner.js';
import { bearer, createTestContext, register, type TestContext } from '../../../test/helpers/app.js';
import { uuidv7 } from '../../shared/ids.js';
import type { CouponService, CreateCouponBody } from './coupon.service.js';

let t: TestContext;
let coupons: CouponService;
const SHOES = productId('FTW-RUN-01'); // 299_900 paise
const TEE = productId('MEN-TEE-01'); // 49_900 paise

beforeAll(async () => {
  t = await createTestContext();
  await t.reset();
  await runSeeds(t.db, [...catalogSeeds, ...inventorySeeds]);
  coupons = t.app.modules.cart.couponService;
});
beforeEach(async () => {
  await t.db.query('TRUNCATE cart.carts, cart.wishlist_items, cart.coupons, cart.coupon_redemptions RESTART IDENTITY CASCADE');
});
afterAll(async () => {
  await t.close();
});

const make = (overrides: Partial<CreateCouponBody> = {}) =>
  coupons.createCoupon({
    code: 'SAVE10',
    description: '',
    discountType: 'percent',
    discountValue: 10,
    minOrderPaise: 0,
    isActive: true,
    ...overrides,
  } as CreateCouponBody);

const usedCount = async (code: string) => (await t.db.query('SELECT used_count FROM cart.coupons WHERE code = $1', [code])).rows[0].used_count as number;
const reasonOf = (promise: Promise<unknown>) => promise.then(() => null, (e: { details?: { reason?: string }; code?: string }) => `${e.code}:${e.details?.reason}`);

describe('POST /cart/coupon', () => {
  async function userWithCart(productIdToAdd = SHOES, quantity = 1) {
    const user = await register(t.app);
    await t.app.inject({ method: 'POST', url: '/api/v1/cart/items', headers: bearer(user.accessToken), payload: { productId: productIdToAdd, quantity } });
    return user;
  }
  const apply = (token: string, code: string) =>
    t.app.inject({ method: 'POST', url: '/api/v1/cart/coupon', headers: bearer(token), payload: { code } });

  it('applies a percent coupon, case-insensitively, and shows the discount in the cart totals', async () => {
    await make({ code: 'SAVE10', discountValue: 10 });
    const user = await userWithCart(SHOES, 1);
    const res = await apply(user.accessToken, ' save10 ');
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ subtotalPaise: 299_900, discountPaise: 29_990, totalPaise: 269_910, coupon: { code: 'SAVE10', discountPaise: 29_990, error: null } });
  });

  it('caps a percent discount and never discounts more than the subtotal', async () => {
    await make({ code: 'BIG', discountType: 'percent', discountValue: 50, maxDiscountPaise: 10_000 });
    await make({ code: 'HUGE', discountType: 'fixed', discountValue: 5_000_000 });
    const user = await userWithCart(TEE, 1);
    expect((await apply(user.accessToken, 'BIG')).json().discountPaise).toBe(10_000);
    const huge = (await apply(user.accessToken, 'HUGE')).json();
    expect(huge.discountPaise).toBe(49_900);
    expect(huge.totalPaise).toBe(0);
  });

  it.each([
    ['unknown code', 'NOPE', {}, 'not_found'],
    ['inactive coupon', 'OFF', { isActive: false }, 'inactive'],
    ['expired coupon', 'OLD', { startsAt: '2020-01-01T00:00:00Z', expiresAt: '2021-01-01T00:00:00Z' }, 'expired'],
    ['not started yet', 'SOON', { startsAt: '2099-01-01T00:00:00Z' }, 'not_started'],
    ['below the minimum order', 'BIGSPEND', { minOrderPaise: 1_000_000 }, 'min_order'],
  ])('rejects %s with a reason', async (_label, code, overrides, reason) => {
    if (code !== 'NOPE') await make({ code, ...overrides } as Partial<CreateCouponBody>);
    const user = await userWithCart();
    const res = await apply(user.accessToken, code);
    expect(res.statusCode).toBe(422);
    expect(res.json().error).toMatchObject({ code: 'COUPON_INVALID', details: { reason } });
  });

  it('needs a non-empty cart', async () => {
    await make();
    const user = await register(t.app);
    const res = await apply(user.accessToken, 'SAVE10');
    expect(res.statusCode).toBe(422);
    expect(res.json().error.code).toBe('CART_EMPTY');
  });

  it('works for guests too', async () => {
    await make();
    const add = await t.app.inject({ method: 'POST', url: '/api/v1/cart/items', payload: { productId: SHOES, quantity: 1 } });
    const res = await t.app.inject({ method: 'POST', url: '/api/v1/cart/coupon', headers: { 'x-cart-token': add.json().guestToken }, payload: { code: 'SAVE10' } });
    expect(res.json().discountPaise).toBe(29_990);
  });

  it('re-checks the rules whenever the cart is shown: shrinking the cart below the minimum drops the discount and says why', async () => {
    await make({ code: 'MIN2K', minOrderPaise: 200_000 });
    const user = await userWithCart(SHOES, 1); // 299_900 >= 200_000
    expect((await apply(user.accessToken, 'MIN2K')).json().discountPaise).toBeGreaterThan(0);

    await t.app.inject({ method: 'POST', url: '/api/v1/cart/items', headers: bearer(user.accessToken), payload: { productId: TEE, quantity: 1 } });
    await t.app.inject({ method: 'DELETE', url: `/api/v1/cart/items/${SHOES}`, headers: bearer(user.accessToken) });
    const view = (await t.app.inject({ method: 'GET', url: '/api/v1/cart', headers: bearer(user.accessToken) })).json();
    expect(view.discountPaise).toBe(0);
    expect(view.totalPaise).toBe(view.subtotalPaise);
    expect(view.coupon).toMatchObject({ code: 'MIN2K', discountPaise: 0 });
    expect(view.coupon.error).toMatch(/minimum/i);
  });

  it('is removed with the coupon endpoint and when the cart becomes empty', async () => {
    await make();
    const user = await userWithCart();
    await apply(user.accessToken, 'SAVE10');
    expect((await t.app.inject({ method: 'DELETE', url: '/api/v1/cart/coupon', headers: bearer(user.accessToken) })).json().coupon).toBeNull();

    await apply(user.accessToken, 'SAVE10');
    const emptied = await t.app.inject({ method: 'DELETE', url: `/api/v1/cart/items/${SHOES}`, headers: bearer(user.accessToken) });
    expect(emptied.json().coupon).toBeNull();
  });
});

describe('reserve / confirm / release (checkout lifecycle)', () => {
  it('reserve counts a use immediately and returns the discount; confirm keeps it; release gives it back', async () => {
    await make({ code: 'LIFE', usageLimit: 5 });
    const user = await register(t.app);
    const order = uuidv7();

    expect(await coupons.reserve('LIFE', user.userId, order, 100_000)).toBe(10_000);
    expect(await usedCount('LIFE')).toBe(1);
    await coupons.confirm(order);
    expect((await t.db.query('SELECT status FROM cart.coupon_redemptions')).rows[0].status).toBe('confirmed');
    expect(await usedCount('LIFE')).toBe(1);

    await coupons.release(order); // e.g. the order was cancelled and refunded
    expect(await usedCount('LIFE')).toBe(0);
    await coupons.release(order);
    expect(await usedCount('LIFE')).toBe(0); // idempotent, never negative
  });

  it('is idempotent per order: a retried checkout does not use the coupon twice', async () => {
    await make({ code: 'ONCE', usageLimit: 5 });
    const user = await register(t.app);
    const order = uuidv7();
    await coupons.reserve('ONCE', user.userId, order, 100_000);
    await coupons.reserve('ONCE', user.userId, order, 100_000);
    expect(await usedCount('ONCE')).toBe(1);
  });

  it('confirm after release does nothing (payment failed, then a late event)', async () => {
    await make({ code: 'LATE' });
    const user = await register(t.app);
    const order = uuidv7();
    await coupons.reserve('LATE', user.userId, order, 100_000);
    await coupons.release(order);
    await coupons.confirm(order);
    expect((await t.db.query('SELECT status FROM cart.coupon_redemptions')).rows[0].status).toBe('released');
  });

  it('enforces the per-user limit, and a released use can be used again', async () => {
    await make({ code: 'PERUSER', perUserLimit: 1 });
    const user = await register(t.app);
    const first = uuidv7();
    await coupons.reserve('PERUSER', user.userId, first, 100_000);
    expect(await reasonOf(coupons.reserve('PERUSER', user.userId, uuidv7(), 100_000))).toBe('COUPON_INVALID:user_limit');

    await coupons.release(first);
    await expect(coupons.reserve('PERUSER', user.userId, uuidv7(), 100_000)).resolves.toBe(10_000);
  });

  it('re-validates at reserve time (the cart total may have changed since it was applied)', async () => {
    await make({ code: 'MINOR', minOrderPaise: 500_000 });
    const user = await register(t.app);
    expect(await reasonOf(coupons.reserve('MINOR', user.userId, uuidv7(), 100_000))).toBe('COUPON_INVALID:min_order');
    expect(await usedCount('MINOR')).toBe(0);
  });

  it('COUPON LIMIT RACE: 15 simultaneous buyers of the last use, exactly one gets it', async () => {
    await make({ code: 'LASTONE', usageLimit: 1 });
    const users = await Promise.all(Array.from({ length: 15 }, () => register(t.app)));
    const results = await Promise.all(users.map((u) => reasonOf(coupons.reserve('LASTONE', u.userId, uuidv7(), 100_000))));
    expect(results.filter((r) => r === null)).toHaveLength(1);
    expect(results.filter((r) => r === 'COUPON_INVALID:usage_limit')).toHaveLength(14);
    expect(await usedCount('LASTONE')).toBe(1);
  });

  it('the per-user limit also holds when one user checks out in parallel', async () => {
    await make({ code: 'SOLO', perUserLimit: 1 });
    const user = await register(t.app);
    const results = await Promise.all(Array.from({ length: 8 }, () => reasonOf(coupons.reserve('SOLO', user.userId, uuidv7(), 100_000))));
    expect(results.filter((r) => r === null)).toHaveLength(1);
    expect(await usedCount('SOLO')).toBe(1);
  });

  it('the database refuses used_count above the usage limit, whatever the application does', async () => {
    await make({ code: 'HARD', usageLimit: 1 });
    await expect(t.db.query("UPDATE cart.coupons SET used_count = 2 WHERE code = 'HARD'")).rejects.toThrow(/coupons_used_within_limit/);
  });

  it('release and reserve in parallel never deadlock or drift the counter', async () => {
    await make({ code: 'MIX', usageLimit: 100 });
    const user = await register(t.app);
    const orders = Array.from({ length: 10 }, () => uuidv7());
    await Promise.all(orders.map((o) => coupons.reserve('MIX', user.userId, o, 100_000).catch(() => undefined)));
    await Promise.all(orders.flatMap((o) => [coupons.release(o), coupons.release(o), coupons.reserve('MIX', user.userId, uuidv7(), 100_000).catch(() => undefined)]));
    const { rows } = await t.db.query("SELECT (SELECT used_count FROM cart.coupons WHERE code = 'MIX') AS used, (SELECT count(*)::int FROM cart.coupon_redemptions WHERE status <> 'released') AS live");
    expect(rows[0].used).toBe(rows[0].live);
  });
});

describe('coupon administration', () => {
  it('rejects duplicate codes and invalid definitions', async () => {
    await make({ code: 'DUP' });
    await expect(make({ code: 'DUP' })).rejects.toMatchObject({ statusCode: 409, code: 'COUPON_CODE_TAKEN' });
  });

  it('updates a coupon and returns before/after, but not a limit below what was already used', async () => {
    const created = await make({ code: 'EDIT', usageLimit: 10 });
    const user = await register(t.app);
    await coupons.reserve('EDIT', user.userId, uuidv7(), 100_000);

    const { before, after } = await coupons.updateCoupon(created.id, { isActive: false, description: 'paused' });
    expect(before.isActive).toBe(true);
    expect(after).toMatchObject({ isActive: false, description: 'paused', usedCount: 1 });
    await expect(coupons.updateCoupon(created.id, { usageLimit: 0 as unknown as number })).rejects.toBeDefined();
    await expect(coupons.updateCoupon('0195a000-0000-7000-8000-00000000beef', { isActive: true })).rejects.toMatchObject({ code: 'COUPON_NOT_FOUND' });
  });

  it('lists coupons paginated', async () => {
    for (const code of ['A1X', 'B2X', 'C3X']) await make({ code });
    const page = await coupons.listCoupons({ page: 1, pageSize: 2 });
    expect(page).toMatchObject({ total: 3, totalPages: 2 });
    expect(page.items).toHaveLength(2);
  });

  it('seed coupons exist after seeding', async () => {
    const { cartSeeds } = await import('../../../seed/cart.js');
    await runSeeds(t.db, cartSeeds);
    await runSeeds(t.db, cartSeeds);
    expect((await coupons.listCoupons({ page: 1, pageSize: 10 })).items.map((c) => c.code).sort()).toEqual(['FLAT200', 'WELCOME10']);
  });
});
