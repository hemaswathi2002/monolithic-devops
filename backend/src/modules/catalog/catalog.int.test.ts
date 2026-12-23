import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { catalogSeeds, productId } from '../../../seed/catalog.js';
import { inventorySeeds } from '../../../seed/inventory.js';
import { runSeeds } from '../../../seed/runner.js';
import { createTestContext, type TestContext } from '../../../test/helpers/app.js';
import { buildApp } from '../../app.js';
import { createLogger } from '../../shared/logger.js';
import { createRedis } from '../../shared/redis/client.js';

let t: TestContext;

beforeAll(async () => {
  t = await createTestContext();
  await t.reset();
  await runSeeds(t.db, [...catalogSeeds, ...inventorySeeds]);
});
afterAll(async () => {
  await t.close();
});

const get = (url: string) => t.app.inject({ method: 'GET', url: `/api/v1${url}` });
const names = (res: { json: () => { items: { name: string }[] } }) => res.json().items.map((i) => i.name);

describe('GET /products', () => {
  it('is public and paginated, with prices in integer paise and live availability', async () => {
    const res = await get('/products?pageSize=5');
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body).toMatchObject({ page: 1, pageSize: 5 });
    expect(body.total).toBeGreaterThanOrEqual(28);
    expect(body.items).toHaveLength(5);
    for (const p of body.items) {
      expect(Number.isInteger(p.pricePaise)).toBe(true);
      expect(p).toMatchObject({ currency: 'INR', isActive: true });
      expect(p.available).toBeGreaterThan(0);
      expect(p.inStock).toBe(true);
    }
  });

  it('pages through every product exactly once', async () => {
    const seen = new Set<string>();
    const first = (await get('/products?pageSize=10&page=1')).json();
    for (let page = 1; page <= first.totalPages; page++) {
      for (const p of (await get(`/products?pageSize=10&page=${page}`)).json().items) seen.add(p.id);
    }
    expect(seen.size).toBe(first.total);
  });

  it('searches by word prefix in name and description', async () => {
    expect(names(await get('/products?q=running'))).toEqual(expect.arrayContaining(['SwiftRun Running Shoes']));
    expect(names(await get('/products?q=runn%20shoes'))).toEqual(expect.arrayContaining(['SwiftRun Running Shoes']));
    expect(names(await get('/products?q=postgresql'))).toEqual(['PostgreSQL in Practice']);
    expect((await get('/products?q=zzzzqqq')).json().total).toBe(0);
  });

  it('is safe against injection-style search text', async () => {
    const res = await get(`/products?q=${encodeURIComponent(`'; DROP TABLE catalog.products; --`)}`);
    expect(res.statusCode).toBe(200);
    expect((await get('/products?pageSize=1')).json().total).toBeGreaterThan(0);
  });

  it('filters by category slug including sub-categories', async () => {
    const electronics = (await get('/products?category=electronics&pageSize=100')).json();
    const mobiles = (await get('/products?category=mobiles&pageSize=100')).json();
    expect(mobiles.total).toBe(3);
    expect(electronics.total).toBeGreaterThan(mobiles.total);
    expect(names({ json: () => electronics })).toEqual(expect.arrayContaining(['Nova X1 Smartphone 128GB']));
    expect((await get('/products?category=does-not-exist')).json().total).toBe(0);
  });

  it('filters by price range and sorts by price', async () => {
    const res = (await get('/products?minPrice=100000&maxPrice=300000&sort=price_asc&pageSize=100')).json();
    const prices = res.items.map((p: { pricePaise: number }) => p.pricePaise);
    expect(prices.length).toBeGreaterThan(3);
    expect(Math.min(...prices)).toBeGreaterThanOrEqual(100_000);
    expect(Math.max(...prices)).toBeLessThanOrEqual(300_000);
    expect(prices).toEqual([...prices].sort((a, b) => a - b));

    const desc = (await get('/products?sort=price_desc&pageSize=3')).json().items.map((p: { pricePaise: number }) => p.pricePaise);
    expect(desc).toEqual([...desc].sort((a, b) => b - a));
  });

  it.each(['minPrice=500&maxPrice=100', 'pageSize=101', 'page=0', 'sort=cheapest', 'minPrice=abc'])('returns 400 for %s', async (qs) => {
    const res = await get(`/products?${qs}`);
    expect(res.statusCode).toBe(400);
    expect(res.json().error.code).toBe('VALIDATION_ERROR');
  });
});

describe('GET /products/:idOrSlug', () => {
  it('returns a product by id and by slug, with availability', async () => {
    const id = productId('SPT-LAST-05');
    const byId = await get(`/products/${id}`);
    expect(byId.statusCode).toBe(200);
    expect(byId.json()).toMatchObject({ sku: 'SPT-LAST-05', available: 2, inStock: true, category: { slug: 'sports' } });

    const bySlug = await get(`/products/${byId.json().slug}`);
    expect(bySlug.json().id).toBe(id);
  });

  it('returns 404 for unknown and for deactivated products', async () => {
    expect((await get('/products/no-such-product')).statusCode).toBe(404);
    expect((await get('/products/0195a000-0000-7000-8000-00000000dead')).statusCode).toBe(404);

    const id = productId('MEN-TEE-01');
    await t.app.modules.catalog.service.updateProduct(id, { isActive: false });
    expect((await get(`/products/${id}`)).statusCode).toBe(404);
    expect(names(await get('/products?q=cotton'))).not.toContain('Essential Cotton T-Shirt');
    await t.app.modules.catalog.service.updateProduct(id, { isActive: true });
  });

  it('reports live availability: reserved stock is no longer available', async () => {
    const id = productId('SPT-LAST-05');
    const before = (await get(`/products/${id}`)).json().available;
    await t.app.modules.inventory.api.reserve('0195a000-0000-7000-8000-0000000000a1', [{ productId: id, quantity: 1 }], new Date(Date.now() + 60_000));
    expect((await get(`/products/${id}`)).json().available).toBe(before - 1);
    await t.app.modules.inventory.api.release('0195a000-0000-7000-8000-0000000000a1');
    expect((await get(`/products/${id}`)).json().available).toBe(before);
  });
});

describe('GET /categories', () => {
  it('lists categories with parents, paginated', async () => {
    const res = (await get('/categories')).json();
    expect(res.total).toBe(9);
    const mobiles = res.items.find((c: { slug: string }) => c.slug === 'mobiles');
    const electronics = res.items.find((c: { slug: string }) => c.slug === 'electronics');
    expect(mobiles.parentId).toBe(electronics.id);
    expect((await get('/categories?pageSize=4')).json().items).toHaveLength(4);
  });
});

describe('caching', () => {
  it('stores product data in Redis and serves it on repeat requests', async () => {
    await t.redis.flushdb();
    await get('/products?q=kettle');
    const keys = await t.redis.keys('catalog:*');
    expect(keys.some((k) => k.includes(':list:'))).toBe(true);
    expect((await get('/products?q=kettle')).json().total).toBe(1);
  });

  it('invalidates on admin changes: a new price is visible immediately', async () => {
    const id = productId('HOM-KET-01');
    expect((await get(`/products/${id}`)).json().pricePaise).toBe(119_900);
    expect((await get('/products?q=kettle')).json().items[0].pricePaise).toBe(119_900); // now cached

    await t.app.modules.catalog.service.updateProduct(id, { pricePaise: 99_900 });
    expect((await get(`/products/${id}`)).json().pricePaise).toBe(99_900);
    expect((await get('/products?q=kettle')).json().items[0].pricePaise).toBe(99_900);
    await t.app.modules.catalog.service.updateProduct(id, { pricePaise: 119_900 });
  });

  it('never caches availability: stock changes show up while product data is cached', async () => {
    const id = productId('AUD-SPK-03');
    await get(`/products/${id}`); // warm the cache
    await t.app.modules.inventory.service.adjustStock(id, -10);
    const after = (await get(`/products/${id}`)).json().available;
    expect(after).toBe(60);
    await t.app.modules.inventory.service.adjustStock(id, 10);
  });

  it('still works when Redis is down (falls back to PostgreSQL)', async () => {
    const dead = createRedis('redis://127.0.0.1:1/0');
    const app = await buildApp({ env: t.env, logger: createLogger(t.env), db: t.db, redis: dead });
    try {
      const res = await app.inject({ method: 'GET', url: '/api/v1/products?q=kettle' });
      expect(res.statusCode).toBe(200);
      expect(res.json().total).toBe(1);
    } finally {
      await app.close();
      dead.disconnect();
    }
  });
});
