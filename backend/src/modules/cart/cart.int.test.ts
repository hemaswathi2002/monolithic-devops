import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { catalogSeeds, productId } from '../../../seed/catalog.js';
import { inventorySeeds } from '../../../seed/inventory.js';
import { runSeeds } from '../../../seed/runner.js';
import { bearer, createTestContext, register, type TestContext } from '../../../test/helpers/app.js';

let t: TestContext;
const KETTLE = productId('HOM-KET-01'); // ₹1,199 -> 119_900 paise
const SHOES = productId('FTW-RUN-01'); // ₹2,999
const LAST = productId('SPT-LAST-05'); // 2 in stock
const TEE = productId('MEN-TEE-01');

beforeAll(async () => {
  t = await createTestContext();
  await t.reset();
  await runSeeds(t.db, [...catalogSeeds, ...inventorySeeds]);
});
beforeEach(async () => {
  await t.db.query('TRUNCATE cart.carts, cart.wishlist_items, cart.coupons, cart.coupon_redemptions RESTART IDENTITY CASCADE');
  await t.redis.flushdb();
});
afterAll(async () => {
  await t.close();
});

type Headers = Record<string, string>;
const call = (method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE', url: string, headers: Headers = {}, payload?: object) =>
  t.app.inject({ method, url: `/api/v1${url}`, headers, ...(payload ? { payload } : {}) });

/** A guest with a fresh cart: returns the token after the first add. */
async function guestWith(productId: string, quantity = 1): Promise<string> {
  const res = await call('POST', '/cart/items', {}, { productId, quantity });
  expect(res.statusCode).toBe(200);
  const token = res.headers['x-cart-token'];
  expect(typeof token).toBe('string');
  return token as string;
}
const tokenHeader = (token: string): Headers => ({ 'x-cart-token': token });

describe('guest cart', () => {
  it('is empty by default and creates a private token on the first add', async () => {
    const empty = (await call('GET', '/cart')).json();
    expect(empty).toMatchObject({ items: [], itemCount: 0, subtotalPaise: 0, totalPaise: 0, canCheckout: false });

    const res = await call('POST', '/cart/items', {}, { productId: KETTLE, quantity: 2 });
    expect(res.statusCode).toBe(200);
    expect(res.headers['x-cart-token']).toBe(res.json().guestToken);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.json()).toMatchObject({ itemCount: 2, subtotalPaise: 239_800, totalPaise: 239_800, canCheckout: true });
  });

  it('keeps the same cart across requests with the token, and adds quantities together', async () => {
    const token = await guestWith(KETTLE, 2);
    const res = await call('POST', '/cart/items', tokenHeader(token), { productId: KETTLE, quantity: 3 });
    expect(res.json().items).toHaveLength(1);
    expect(res.json().items[0].quantity).toBe(5);
    expect(res.json().guestToken).toBeUndefined(); // only issued once
    expect((await call('GET', '/cart', tokenHeader(token))).json().itemCount).toBe(5);
  });

  it('cannot see another guest cart, and treats an unknown token as an empty cart', async () => {
    await guestWith(KETTLE);
    const other = await guestWith(SHOES);
    expect((await call('GET', '/cart', tokenHeader(other))).json().items.map((i: { productId: string }) => i.productId)).toEqual([SHOES]);
    expect((await call('GET', '/cart', tokenHeader('x'.repeat(43)))).json().items).toEqual([]);
  });

  it('stores only a hash of the token', async () => {
    const token = await guestWith(KETTLE);
    const { rows } = await t.db.query('SELECT guest_token_hash FROM cart.carts');
    expect(rows[0].guest_token_hash).toMatch(/^[0-9a-f]{64}$/);
    expect(rows[0].guest_token_hash).not.toBe(token);
  });
});

describe('prices and totals are calculated by the server', () => {
  it('ignores any price the client sends and uses the live catalog price', async () => {
    const res = await call('POST', '/cart/items', {}, { productId: KETTLE, quantity: 2, pricePaise: 1, unitPricePaise: 1, totalPaise: 1 });
    const line = res.json().items[0];
    expect(line).toMatchObject({ unitPricePaise: 119_900, quantity: 2, lineTotalPaise: 239_800 });
    expect(res.json().totalPaise).toBe(239_800);
  });

  it('follows catalog price changes immediately', async () => {
    const token = await guestWith(KETTLE, 1);
    await t.app.modules.catalog.service.updateProduct(KETTLE, { pricePaise: 100_000 });
    try {
      expect((await call('GET', '/cart', tokenHeader(token))).json().subtotalPaise).toBe(100_000);
    } finally {
      await t.app.modules.catalog.service.updateProduct(KETTLE, { pricePaise: 119_900 });
    }
  });

  it('sums several lines exactly in integer paise', async () => {
    const token = await guestWith(KETTLE, 3);
    await call('POST', '/cart/items', tokenHeader(token), { productId: TEE, quantity: 7 });
    const cart = (await call('GET', '/cart', tokenHeader(token))).json();
    expect(cart.subtotalPaise).toBe(3 * 119_900 + 7 * 49_900);
    expect(Number.isInteger(cart.subtotalPaise)).toBe(true);
  });
});

describe('cart rules', () => {
  it('allows at most 10 of one item', async () => {
    const token = await guestWith(KETTLE, 8);
    const res = await call('POST', '/cart/items', tokenHeader(token), { productId: KETTLE, quantity: 3 });
    expect(res.statusCode).toBe(422);
    expect(res.json().error.code).toBe('QUANTITY_LIMIT');
    expect((await call('GET', '/cart', tokenHeader(token))).json().items[0].quantity).toBe(8);
  });

  it.each([[{ quantity: 0 }], [{ quantity: 11 }], [{ quantity: 1.5 }], [{ productId: 'nope' }], [{ quantity: '2' }]])('rejects invalid input %j', async (bad) => {
    const res = await call('POST', '/cart/items', {}, { productId: KETTLE, quantity: 1, ...bad });
    expect(res.statusCode).toBe(400);
  });

  it('rejects unknown and inactive products', async () => {
    expect((await call('POST', '/cart/items', {}, { productId: '0195a000-0000-7000-8000-00000000beef', quantity: 1 })).statusCode).toBe(404);
    await t.app.modules.catalog.service.updateProduct(TEE, { isActive: false });
    try {
      expect((await call('POST', '/cart/items', {}, { productId: TEE, quantity: 1 })).statusCode).toBe(404);
    } finally {
      await t.app.modules.catalog.service.updateProduct(TEE, { isActive: true });
    }
  });

  it('updates and removes items; unknown items are 404 on update, harmless on delete', async () => {
    const token = await guestWith(KETTLE, 2);
    const patched = await call('PATCH', `/cart/items/${KETTLE}`, tokenHeader(token), { quantity: 4 });
    expect(patched.json().items[0].quantity).toBe(4);
    expect((await call('PATCH', `/cart/items/${SHOES}`, tokenHeader(token), { quantity: 1 })).statusCode).toBe(404);

    const removed = await call('DELETE', `/cart/items/${KETTLE}`, tokenHeader(token));
    expect(removed.json().items).toEqual([]);
    expect((await call('DELETE', `/cart/items/${KETTLE}`, tokenHeader(token))).statusCode).toBe(200);
  });

  it('flags lines that cannot be bought and blocks checkout, without charging for them', async () => {
    const token = await guestWith(LAST, 2);
    await call('POST', '/cart/items', tokenHeader(token), { productId: KETTLE, quantity: 1 });
    await t.app.modules.inventory.service.adjustStock(LAST, -1); // 1 left, cart wants 2
    const cart = (await call('GET', '/cart', tokenHeader(token))).json();
    expect(cart.items.find((i: { productId: string }) => i.productId === LAST)).toMatchObject({ status: 'insufficient_stock', available: 1 });
    expect(cart.canCheckout).toBe(false);

    await t.app.modules.inventory.service.adjustStock(LAST, -1); // none left
    expect((await call('GET', '/cart', tokenHeader(token))).json().items.find((i: { productId: string }) => i.productId === LAST).status).toBe('out_of_stock');
    await t.app.modules.inventory.service.adjustStock(LAST, 2);

    await t.app.modules.catalog.service.updateProduct(KETTLE, { isActive: false });
    try {
      const view = (await call('GET', '/cart', tokenHeader(token))).json();
      const kettle = view.items.find((i: { productId: string }) => i.productId === KETTLE);
      expect(kettle).toMatchObject({ status: 'unavailable', lineTotalPaise: 0 });
      expect(view.subtotalPaise).toBe(2 * 499_900); // only the football is priced
    } finally {
      await t.app.modules.catalog.service.updateProduct(KETTLE, { isActive: true });
    }
  });
});

describe('signed-in cart and merge', () => {
  it('belongs to the user and persists across sessions', async () => {
    const user = await register(t.app);
    await call('POST', '/cart/items', bearer(user.accessToken), { productId: SHOES, quantity: 1 });
    const again = await call('GET', '/cart', bearer(user.accessToken));
    expect(again.json().itemCount).toBe(1);
    expect(again.json().guestToken).toBeUndefined();
  });

  it('rejects an invalid Bearer token instead of silently treating it as a guest', async () => {
    expect((await call('GET', '/cart', bearer('abc.def.ghi'))).statusCode).toBe(401);
  });

  it('merges a guest cart into the user cart: quantities add (capped at 10) and the guest cart is deleted', async () => {
    const user = await register(t.app);
    await call('POST', '/cart/items', bearer(user.accessToken), { productId: KETTLE, quantity: 8 });
    await call('POST', '/cart/items', bearer(user.accessToken), { productId: TEE, quantity: 1 });
    const guest = await guestWith(KETTLE, 5);
    await call('POST', '/cart/items', tokenHeader(guest), { productId: SHOES, quantity: 2 });

    const merged = await call('POST', '/cart/merge', bearer(user.accessToken), { guestToken: guest });
    expect(merged.statusCode).toBe(200);
    const byId = Object.fromEntries(merged.json().items.map((i: { productId: string; quantity: number }) => [i.productId, i.quantity]));
    expect(byId).toEqual({ [KETTLE]: 10, [TEE]: 1, [SHOES]: 2 });

    expect((await call('GET', '/cart', tokenHeader(guest))).json().items).toEqual([]);
    expect((await call('POST', '/cart/merge', bearer(user.accessToken), { guestToken: guest })).statusCode).toBe(200); // idempotent
  });

  it('requires login to merge', async () => {
    expect((await call('POST', '/cart/merge', {}, { guestToken: 'x'.repeat(40) })).statusCode).toBe(401);
  });

  it('two users never share a cart', async () => {
    const a = await register(t.app);
    const b = await register(t.app);
    await call('POST', '/cart/items', bearer(a.accessToken), { productId: KETTLE, quantity: 1 });
    expect((await call('GET', '/cart', bearer(b.accessToken))).json().items).toEqual([]);
  });

  it('concurrent first adds create exactly one user cart', async () => {
    const user = await register(t.app);
    const results = await Promise.all(Array.from({ length: 6 }, () => call('POST', '/cart/items', bearer(user.accessToken), { productId: TEE, quantity: 1 })));
    expect(results.every((r) => r.statusCode === 200)).toBe(true);
    const { rows } = await t.db.query('SELECT count(*)::int AS n FROM cart.carts WHERE user_id = $1', [user.userId]);
    expect(rows[0].n).toBe(1);
    expect((await call('GET', '/cart', bearer(user.accessToken))).json().items[0].quantity).toBe(6);
  });
});

describe('removePurchased (after a successful payment)', () => {
  it('removes bought items but keeps things added after checkout started, and lowers partial quantities', async () => {
    const user = await register(t.app);
    const auth = bearer(user.accessToken);
    await call('POST', '/cart/items', auth, { productId: KETTLE, quantity: 2 });
    await call('POST', '/cart/items', auth, { productId: TEE, quantity: 1 });
    const snapshot = await t.app.modules.cart.api.getCheckoutSnapshot(user.userId); // checkout starts here
    expect(snapshot.items).toHaveLength(2);

    await call('POST', '/cart/items', auth, { productId: KETTLE, quantity: 1 }); // customer adds more meanwhile
    await call('POST', '/cart/items', auth, { productId: SHOES, quantity: 1 });

    await t.app.modules.cart.api.removePurchased(user.userId, snapshot.items);
    const view = (await call('GET', '/cart', auth)).json();
    const byId = Object.fromEntries(view.items.map((i: { productId: string; quantity: number }) => [i.productId, i.quantity]));
    expect(byId).toEqual({ [KETTLE]: 1, [SHOES]: 1 });
  });

  it('is idempotent and harmless for a user without a cart', async () => {
    const user = await register(t.app);
    await t.app.modules.cart.api.removePurchased(user.userId, [{ productId: KETTLE, quantity: 1 }]);
    await call('POST', '/cart/items', bearer(user.accessToken), { productId: KETTLE, quantity: 3 });
    const items = [{ productId: KETTLE, quantity: 3 }];
    await t.app.modules.cart.api.removePurchased(user.userId, items);
    await t.app.modules.cart.api.removePurchased(user.userId, items);
    expect((await call('GET', '/cart', bearer(user.accessToken))).json().items).toEqual([]);
  });
});

describe('guest cart cleanup', () => {
  it('purges expired guest carts only', async () => {
    const stale = await guestWith(KETTLE);
    await t.db.query("UPDATE cart.carts SET expires_at = now() - interval '1 day'");
    const fresh = await guestWith(SHOES);
    expect(await t.app.modules.cart.service.purgeExpiredGuestCarts()).toBe(1);
    expect((await call('GET', '/cart', tokenHeader(stale))).json().items).toEqual([]);
    expect((await call('GET', '/cart', tokenHeader(fresh))).json().itemCount).toBe(1);
  });
});

describe('wishlist', () => {
  it('requires login', async () => {
    expect((await call('GET', '/wishlist')).statusCode).toBe(401);
    expect((await call('PUT', `/wishlist/${KETTLE}`)).statusCode).toBe(401);
  });

  it('adds idempotently, lists with live info and pagination, and removes', async () => {
    const user = await register(t.app);
    const auth = bearer(user.accessToken);
    expect((await call('PUT', `/wishlist/${KETTLE}`, auth)).statusCode).toBe(204);
    expect((await call('PUT', `/wishlist/${KETTLE}`, auth)).statusCode).toBe(204);
    await call('PUT', `/wishlist/${SHOES}`, auth);
    await call('PUT', `/wishlist/${TEE}`, auth);

    const page = (await call('GET', '/wishlist?pageSize=2', auth)).json();
    expect(page).toMatchObject({ total: 3, totalPages: 2, pageSize: 2 });
    expect(page.items).toHaveLength(2);
    expect(page.items[0]).toMatchObject({ pricePaise: expect.any(Number), inStock: true });

    expect((await call('DELETE', `/wishlist/${KETTLE}`, auth)).statusCode).toBe(204);
    expect((await call('DELETE', `/wishlist/${KETTLE}`, auth)).statusCode).toBe(204);
    expect((await call('GET', '/wishlist', auth)).json().total).toBe(2);
  });

  it('is private per user and rejects unknown products', async () => {
    const a = await register(t.app);
    const b = await register(t.app);
    await call('PUT', `/wishlist/${KETTLE}`, bearer(a.accessToken));
    expect((await call('GET', '/wishlist', bearer(b.accessToken))).json().total).toBe(0);
    expect((await call('PUT', '/wishlist/0195a000-0000-7000-8000-00000000beef', bearer(a.accessToken))).statusCode).toBe(404);
  });
});
