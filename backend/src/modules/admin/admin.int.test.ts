import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createTestContext, type Registered, type TestContext } from '../../../test/helpers/app.js';
import { adminUser, api, count, P, placeAndPay, resetShop, shopper, stock, type Shopper } from '../../../test/helpers/shop.js';
import { productId } from '../../../seed/catalog.js';
import { SEED_PRODUCTS } from '../../../seed/data.js';

let t: TestContext;
let admin: Registered;
let customer: Shopper;
const CATEGORY = '0195a000-0000-7000-8000-00000000c0de';

beforeAll(async () => {
  t = await createTestContext();
});
beforeEach(async () => {
  await resetShop(t);
  admin = await adminUser(t);
  customer = await shopper(t);
});
afterAll(async () => {
  await t.close();
});

const call = (method: 'GET' | 'POST' | 'PATCH', url: string, payload?: object, who: { accessToken: string } = admin) => api(t, method, `/admin${url}`, who, payload);
const audit = async (filter: string) => (await call('GET', `/audit-logs?${filter}`)).json();

describe('access control', () => {
  const routes: [('GET' | 'POST' | 'PATCH'), string][] = [
    ['GET', '/products'],
    ['POST', '/products'],
    ['PATCH', `/products/${P.TEE}`],
    ['POST', '/categories'],
    ['GET', '/inventory'],
    ['PATCH', `/inventory/${P.TEE}`],
    ['GET', '/coupons'],
    ['POST', '/coupons'],
    ['GET', '/orders'],
    ['GET', '/audit-logs'],
    ['GET', '/outbox'],
  ];

  it.each(routes)('%s /admin%s: 401 without a token, 403 for a customer', async (method, url) => {
    expect((await t.app.inject({ method, url: `/api/v1/admin${url}` })).statusCode).toBe(401);
    expect((await call(method, url, undefined, customer)).statusCode).toBe(403);
  });

  it('the role check runs before the body is validated (a customer learns nothing about the schema)', async () => {
    expect((await call('POST', '/products', { junk: true }, customer)).statusCode).toBe(403);
  });
});

describe('products', () => {
  const create = (overrides: object = {}) =>
    call('POST', '/products', { sku: 'NEW-001', name: 'Brand New Gadget', description: 'Shiny', categoryId: productCategory, pricePaise: 150_000, initialStock: 12, ...overrides });
  let productCategory: string;

  beforeEach(async () => {
    productCategory = (await api(t, 'GET', '/categories?pageSize=100')).json().items.find((c: { slug: string }) => c.slug === 'electronics').id;
  });

  it('creates a product with opening stock, visible in the shop immediately, and audits it', async () => {
    const res = await create();
    expect(res.statusCode).toBe(201);
    expect(res.json()).toMatchObject({ sku: 'NEW-001', slug: 'brand-new-gadget', pricePaise: 150_000, available: 12, inStock: true, isActive: true });

    expect((await api(t, 'GET', '/products/brand-new-gadget')).json().available).toBe(12);
    expect((await audit('entityType=product&action=product.created')).items[0]).toMatchObject({ actorRole: 'admin', actorId: admin.userId, entityId: res.json().id });
  });

  it('rejects duplicates, bad prices and unknown categories', async () => {
    expect((await create()).statusCode).toBe(201);
    expect((await create()).json().error.code).toBe('SKU_TAKEN');
    expect((await create({ sku: 'NEW-002' })).json().error.code).toBe('SLUG_TAKEN');
    expect((await create({ sku: 'NEW-003', name: 'Other', pricePaise: -5 })).statusCode).toBe(400);
    expect((await create({ sku: 'NEW-004', name: 'Float', pricePaise: 10.5 })).statusCode).toBe(400);
    expect((await create({ sku: 'NEW-005', name: 'Huge', pricePaise: 999_999_999_999 })).statusCode).toBe(400);
    expect((await create({ sku: 'NEW-006', name: 'Lost', categoryId: CATEGORY })).json().error.code).toBe('CATEGORY_NOT_FOUND');
  });

  it('PRICE CHANGES ARE AUDITED with before and after, and take effect in the cart at once', async () => {
    await api(t, 'POST', '/cart/items', customer, { productId: P.KETTLE, quantity: 1 });
    const res = await call('PATCH', `/products/${P.KETTLE}`, { pricePaise: 99_900 });
    expect(res.statusCode).toBe(200);
    expect(res.json().pricePaise).toBe(99_900);

    const entry = (await audit(`entityId=${P.KETTLE}&action=product.price_changed`)).items[0];
    expect(entry).toMatchObject({ actorId: admin.userId, actorRole: 'admin', before: { pricePaise: 119_900 }, after: { pricePaise: 99_900 } });
    expect((await api(t, 'GET', '/cart', customer)).json().subtotalPaise).toBe(99_900);
  });

  it('deactivating hides a product from the shop and is audited; an update with no change is not', async () => {
    await call('PATCH', `/products/${P.TEE}`, { isActive: false });
    expect((await api(t, 'GET', `/products/${P.TEE}`)).statusCode).toBe(404);
    expect((await call('GET', '/products?q=cotton')).json().items.map((p: { id: string }) => p.id)).toContain(P.TEE); // admins still see it
    expect((await audit('action=product.deactivated')).total).toBe(1);

    await call('PATCH', `/products/${P.TEE}`, { isActive: false });
    expect((await audit('action=product.deactivated')).total).toBe(1);
    expect((await call('PATCH', `/products/${P.TEE}`, {})).statusCode).toBe(400);
    expect((await call('PATCH', '/products/0195a000-0000-7000-8000-00000000beef', { pricePaise: 1 })).statusCode).toBe(404);
  });

  it('creates and renames categories (audited)', async () => {
    const created = await call('POST', '/categories', { name: 'Toys & Games' });
    expect(created.statusCode).toBe(201);
    expect(created.json().slug).toBe('toys-games');
    expect((await call('POST', '/categories', { name: 'Toys & Games' })).json().error.code).toBe('SLUG_TAKEN');
    const renamed = await call('PATCH', `/categories/${created.json().id}`, { name: 'Toys' });
    expect(renamed.json().name).toBe('Toys');
    expect((await audit('entityType=category')).total).toBe(2);
  });
});

describe('inventory', () => {
  it('STOCK CHANGES ARE AUDITED with the reason, and are visible to shoppers', async () => {
    const res = await call('PATCH', `/inventory/${P.LAST}`, { delta: 10, reason: 'Supplier delivery #4471' });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ onHand: 12, available: 12, sku: 'SPT-LAST-05' });
    expect((await api(t, 'GET', `/products/${P.LAST}`)).json().available).toBe(12);

    expect((await audit(`action=stock.adjusted&entityId=${P.LAST}`)).items[0]).toMatchObject({
      before: { onHand: 2 },
      after: { onHand: 12, delta: 10, reason: 'Supplier delivery #4471' },
    });
  });

  it('refuses a missing reason, zero, below zero, and below what open orders hold', async () => {
    expect((await call('PATCH', `/inventory/${P.LAST}`, { delta: 1 })).statusCode).toBe(400);
    expect((await call('PATCH', `/inventory/${P.LAST}`, { delta: 0, reason: 'nothing' })).statusCode).toBe(400);
    expect((await call('PATCH', `/inventory/${P.LAST}`, { delta: -5, reason: 'shrinkage' })).json().error.code).toBe('STOCK_NEGATIVE');

    await api(t, 'POST', '/cart/items', customer, { productId: P.LAST, quantity: 2 });
    await api(t, 'POST', '/checkout', customer, { addressId: customer.addressId }, { 'idempotency-key': 'reserve-the-last-two' });
    const res = await call('PATCH', `/inventory/${P.LAST}`, { delta: -1, reason: 'damaged' });
    expect(res.statusCode).toBe(422);
    expect(res.json().error.code).toBe('STOCK_BELOW_RESERVED');
    expect(await stock(t, P.LAST)).toMatchObject({ onHand: 2, reserved: 2 });
  });

  it('lists stock paginated with lowest first and a low-stock filter', async () => {
    const all = (await call('GET', '/inventory?pageSize=5')).json();
    expect(all.total).toBeGreaterThanOrEqual(28);
    expect(all.items[0]).toMatchObject({ sku: 'SPT-LAST-05', available: 2, isLow: true });
    const low = (await call('GET', '/inventory?lowStock=true&pageSize=100')).json();
    expect(low.items.every((s: { isLow: boolean }) => s.isLow)).toBe(true);
    expect(low.total).toBeLessThan(all.total);
  });
});

describe('coupons', () => {
  const payload = { code: 'launch25', description: 'Launch offer', discountType: 'percent', discountValue: 25, maxDiscountPaise: 100_000, minOrderPaise: 50_000, usageLimit: 100, perUserLimit: 1 };

  it('creates (code upper-cased), lists and updates coupons, auditing every change', async () => {
    const created = await call('POST', '/coupons', payload);
    expect(created.statusCode).toBe(201);
    expect(created.json()).toMatchObject({ code: 'LAUNCH25', usedCount: 0, isActive: true });

    const updated = await call('PATCH', `/coupons/${created.json().id}`, { isActive: false });
    expect(updated.json().isActive).toBe(false);
    const entries = (await audit(`entityId=${created.json().id}`)).items;
    expect(entries.map((e: { action: string }) => e.action).sort()).toEqual(['coupon.created', 'coupon.updated']);
    expect(entries.find((e: { action: string }) => e.action === 'coupon.updated')).toMatchObject({ before: { isActive: true }, after: { isActive: false } });

    expect((await call('GET', '/coupons?pageSize=2')).json()).toMatchObject({ pageSize: 2, total: 3 }); // WELCOME10, FLAT200 and this one
  });

  it('rejects duplicate codes and invalid definitions', async () => {
    await call('POST', '/coupons', payload);
    expect((await call('POST', '/coupons', payload)).json().error.code).toBe('COUPON_CODE_TAKEN');
    expect((await call('POST', '/coupons', { ...payload, code: 'X1', discountValue: 150 })).statusCode).toBe(400);
    expect((await call('POST', '/coupons', { ...payload, code: 'X2', discountValue: 0 })).statusCode).toBe(400);
    expect((await call('POST', '/coupons', { ...payload, code: 'X3', startsAt: '2030-01-02T00:00:00Z', expiresAt: '2030-01-01T00:00:00Z' })).statusCode).toBe(400);
    expect((await call('POST', '/coupons', { ...payload, code: '!' })).statusCode).toBe(400);
  });
});

describe('orders (admin view)', () => {
  it('lists every customer\'s orders with filters, and shows full detail', async () => {
    const other = await shopper(t);
    const a = await placeAndPay(t, customer, [[P.TEE, 1]]);
    const b = await placeAndPay(t, other, [[P.KETTLE, 1]]);

    const all = (await call('GET', '/orders')).json();
    expect(all.total).toBe(2);
    expect((await call('GET', `/orders?userId=${other.userId}`)).json().items.map((o: { id: string }) => o.id)).toEqual([b.orderId]);
    expect((await call('GET', '/orders?status=paid')).json().total).toBe(2);
    expect((await call('GET', '/orders?status=shipped')).json().total).toBe(0);

    const detail = (await call('GET', `/orders/${a.orderId}`)).json();
    expect(detail).toMatchObject({ id: a.orderId, userId: customer.userId, status: 'paid', payment: { status: 'succeeded' } });
    expect(detail.history).toHaveLength(2);
    expect((await call('GET', '/orders/0195a000-0000-7000-8000-00000000beef')).statusCode).toBe(404);
  });
});

describe('audit log', () => {
  it('is filterable and paginated, newest first', async () => {
    await call('PATCH', `/products/${P.TEE}`, { pricePaise: 40_000 });
    await call('PATCH', `/products/${P.TEE}`, { pricePaise: 45_000 });
    await call('PATCH', `/inventory/${P.TEE}`, { delta: 5, reason: 'recount' });

    const all = await audit('pageSize=2');
    expect(all).toMatchObject({ pageSize: 2, totalPages: expect.any(Number) });
    expect(all.items[0].action).toBe('stock.adjusted'); // newest first
    expect((await audit(`action=product.price_changed&entityId=${P.TEE}`)).total).toBe(2);
    expect((await audit(`actorId=${admin.userId}`)).total).toBe(3);
    expect((await audit(`actorId=${customer.userId}`)).total).toBe(0);
    expect((await audit('from=2999-01-01T00:00:00Z')).total).toBe(0);
    expect((await audit('to=2999-01-01T00:00:00Z')).total).toBe(3);
    expect((await call('GET', '/audit-logs?actorId=not-a-uuid')).statusCode).toBe(400);
  });

  it('is APPEND-ONLY: the database refuses to change or delete an audit entry', async () => {
    await call('PATCH', `/products/${P.TEE}`, { pricePaise: 40_000 });
    await expect(t.db.query("UPDATE admin.audit_logs SET action = 'tampered'")).rejects.toThrow(/append-only/);
    await expect(t.db.query('DELETE FROM admin.audit_logs')).rejects.toThrow(/append-only/);
    expect(await count(t, 'SELECT count(*)::int AS n FROM admin.audit_logs')).toBeGreaterThan(0);
  });

  it('records customer-initiated order changes too, with the customer as the actor', async () => {
    const placed = await placeAndPay(t, customer, [[P.TEE, 1]]);
    await api(t, 'POST', `/orders/${placed.orderId}/cancel`, customer, { reason: 'oops' });
    const entries = (await audit(`entityId=${placed.orderId}&pageSize=20`)).items.map((e: { action: string; actorRole: string; after: { status?: string } }) => `${e.action}:${e.actorRole}:${e.after?.status ?? ''}`);
    expect(entries).toEqual(expect.arrayContaining(['order.placed:customer:placed', 'order.status_changed:system:paid', 'order.status_changed:customer:cancelled']));
  });
});

describe('notification outbox', () => {
  it('lists events with a status filter, and requeues a dead one', async () => {
    await placeAndPay(t, customer, [[P.TEE, 1]]);
    const pending = (await call('GET', '/outbox?status=pending')).json();
    expect(pending.total).toBe(2); // order.placed, order.paid
    expect(pending.items[0]).toMatchObject({ aggregateType: 'order', status: 'pending', attempts: 0 });
    expect((await call('GET', '/outbox?status=bogus')).statusCode).toBe(400);

    const id = pending.items[0].id;
    expect((await call('POST', `/outbox/${id}/retry`)).statusCode).toBe(404); // not failed
    await t.db.query("UPDATE notification.outbox SET status = 'failed', attempts = 5, last_error = 'boom' WHERE id = $1", [id]);
    expect((await call('POST', `/outbox/${id}/retry`)).statusCode).toBe(204);
    expect((await call('GET', '/outbox?status=pending')).json().total).toBe(2);
    expect((await audit('action=outbox.retried')).total).toBe(1);
  });
});

describe('seeded data', () => {
  it('the demo catalog is complete and consistent', async () => {
    expect(productId('SPT-LAST-05')).toBe(P.LAST);
    expect((await call('GET', '/products?pageSize=100')).json().total).toBe(SEED_PRODUCTS.length);
  });
});
