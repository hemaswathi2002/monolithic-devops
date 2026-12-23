import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createTestContext, type TestContext } from '../../../test/helpers/app.js';
import { uuidv7 } from '../../shared/ids.js';
import type { InventoryService } from './inventory.service.js';

let t: TestContext;
let inv: InventoryService;
const P1 = '0195a000-0000-7000-8000-0000000000c1';
const P2 = '0195a000-0000-7000-8000-0000000000c2';
const inFuture = (ms = 600_000) => new Date(Date.now() + ms);

beforeAll(async () => {
  t = await createTestContext();
  inv = t.app.modules.inventory.service;
});
beforeEach(async () => {
  await t.reset();
  await inv.initStock(P1, 5);
  await inv.initStock(P2, 1);
});
afterAll(async () => {
  await t.close();
});

const stock = async (id: string) => {
  const s = await inv.getStockFor(id);
  if (!s) throw new Error(`no stock row for ${id}`);
  return s;
};

describe('reserve', () => {
  it('holds stock without selling it', async () => {
    await inv.reserve(uuidv7(), [{ productId: P1, quantity: 2 }], inFuture());
    expect(await stock(P1)).toMatchObject({ onHand: 5, reserved: 2, available: 3 });
  });

  it('is all-or-nothing: one short item reserves nothing and names the product', async () => {
    const err = await inv
      .reserve(uuidv7(), [{ productId: P1, quantity: 2 }, { productId: P2, quantity: 2 }], inFuture())
      .catch((e: unknown) => e as { statusCode: number; code: string; details: { productId: string; available: number } });
    expect(err).toMatchObject({ statusCode: 409, code: 'INSUFFICIENT_STOCK', details: { productId: P2, requested: 2, available: 1 } });
    expect(await stock(P1)).toMatchObject({ reserved: 0 });
    expect(await stock(P2)).toMatchObject({ reserved: 0 });
  });

  it('is idempotent per reference: retrying the same reservation does not double-hold', async () => {
    const ref = uuidv7();
    await inv.reserve(ref, [{ productId: P1, quantity: 2 }], inFuture());
    await inv.reserve(ref, [{ productId: P1, quantity: 2 }], inFuture());
    expect((await stock(P1)).reserved).toBe(2);
  });

  it('LAST-ITEM RACE: 20 simultaneous buyers of the last unit, exactly one wins', async () => {
    const results = await Promise.allSettled(Array.from({ length: 20 }, () => inv.reserve(uuidv7(), [{ productId: P2, quantity: 1 }], inFuture())));
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const failures = results.filter((r): r is PromiseRejectedResult => r.status === 'rejected');
    expect(failures).toHaveLength(19);
    expect(failures.every((f) => (f.reason as { code: string }).code === 'INSUFFICIENT_STOCK')).toBe(true);
    expect(await stock(P2)).toMatchObject({ onHand: 1, reserved: 1, available: 0 });
  });

  it('never oversells under mixed concurrent quantities', async () => {
    await Promise.allSettled(Array.from({ length: 30 }, (_, i) => inv.reserve(uuidv7(), [{ productId: P1, quantity: (i % 3) + 1 }], inFuture())));
    const s = await stock(P1);
    expect(s.reserved).toBeLessThanOrEqual(s.onHand);
    expect(s.available).toBeGreaterThanOrEqual(0);
  });

  it('does not deadlock when concurrent carts share products in different orders', async () => {
    await inv.adjustStock(P1, 95); // initStock never overwrites an existing row
    await inv.adjustStock(P2, 99);
    const jobs = Array.from({ length: 20 }, (_, i) =>
      inv.reserve(uuidv7(), i % 2 ? [{ productId: P1, quantity: 1 }, { productId: P2, quantity: 1 }] : [{ productId: P2, quantity: 1 }, { productId: P1, quantity: 1 }], inFuture()),
    );
    expect((await Promise.allSettled(jobs)).every((r) => r.status === 'fulfilled')).toBe(true);
  });

  it('rejects invalid quantities', async () => {
    await expect(inv.reserve(uuidv7(), [{ productId: P1, quantity: 0 }], inFuture())).rejects.toMatchObject({ code: 'INVALID_QUANTITY' });
  });

  it('the database itself refuses reserved > on_hand', async () => {
    await expect(t.db.query('UPDATE inventory.stock SET reserved = on_hand + 1 WHERE product_id = $1', [P1])).rejects.toThrow(/stock_reserved_within_on_hand/);
  });
});

describe('commit / release / restock', () => {
  it('commit sells the held stock and is idempotent', async () => {
    const ref = uuidv7();
    await inv.reserve(ref, [{ productId: P1, quantity: 2 }], inFuture());
    expect(await inv.commit(ref)).toBe('committed');
    expect(await inv.commit(ref)).toBe('committed');
    expect(await stock(P1)).toMatchObject({ onHand: 3, reserved: 0, available: 3 });
  });

  it('release frees the hold and is idempotent; a released hold cannot be released twice into negatives', async () => {
    const ref = uuidv7();
    await inv.reserve(ref, [{ productId: P1, quantity: 2 }], inFuture());
    await inv.release(ref);
    await inv.release(ref);
    expect(await stock(P1)).toMatchObject({ onHand: 5, reserved: 0 });
  });

  it('restock returns sold units exactly once', async () => {
    const ref = uuidv7();
    await inv.reserve(ref, [{ productId: P1, quantity: 2 }], inFuture());
    await inv.commit(ref);
    await inv.restock(ref);
    await inv.restock(ref);
    expect(await stock(P1)).toMatchObject({ onHand: 5, reserved: 0 });
  });

  it('restock and release do nothing for stock that was never committed / is not active', async () => {
    const ref = uuidv7();
    await inv.reserve(ref, [{ productId: P1, quantity: 2 }], inFuture());
    await inv.restock(ref); // not committed yet
    expect(await stock(P1)).toMatchObject({ onHand: 5, reserved: 2 });
    await inv.commit(ref);
    await inv.release(ref); // already sold
    expect(await stock(P1)).toMatchObject({ onHand: 3, reserved: 0 });
  });

  it('commit reports not_found for an unknown reference', async () => {
    expect(await inv.commit(uuidv7())).toBe('not_found');
  });
});

describe('expiry', () => {
  it('releases holds past expiry (plus grace) and leaves live ones', async () => {
    const stale = uuidv7();
    const live = uuidv7();
    await inv.reserve(stale, [{ productId: P1, quantity: 2 }], new Date(Date.now() - 120_000));
    await inv.reserve(live, [{ productId: P1, quantity: 1 }], inFuture());

    expect(await inv.expireDue(60)).toBe(1);
    expect(await stock(P1)).toMatchObject({ reserved: 1, available: 4 });
    expect(await inv.expireDue(60)).toBe(0);
  });

  it('respects the grace period', async () => {
    await inv.reserve(uuidv7(), [{ productId: P1, quantity: 1 }], new Date(Date.now() - 10_000));
    expect(await inv.expireDue(60)).toBe(0);
    expect(await inv.expireDue(0)).toBe(1);
  });

  it('a payment that arrives after the hold lapsed still gets stock if any is free', async () => {
    const ref = uuidv7();
    await inv.reserve(ref, [{ productId: P1, quantity: 2 }], new Date(Date.now() - 120_000));
    await inv.expireDue(0);
    expect(await inv.commit(ref)).toBe('committed');
    expect(await stock(P1)).toMatchObject({ onHand: 3, reserved: 0 });
  });

  it('reports out_of_stock (and changes nothing) if the lapsed stock was sold to someone else', async () => {
    const late = uuidv7();
    await inv.reserve(late, [{ productId: P2, quantity: 1 }], new Date(Date.now() - 120_000));
    await inv.expireDue(0);
    const other = uuidv7();
    await inv.reserve(other, [{ productId: P2, quantity: 1 }], inFuture());
    await inv.commit(other);

    expect(await inv.commit(late)).toBe('out_of_stock');
    expect(await stock(P2)).toMatchObject({ onHand: 0, reserved: 0 });
  });
});

describe('admin adjustments', () => {
  it('adjusts on-hand stock and returns before/after', async () => {
    const { before, after } = await inv.adjustStock(P1, 10);
    expect(before.onHand).toBe(5);
    expect(after.onHand).toBe(15);
  });

  it('refuses to go negative or below what open orders have reserved', async () => {
    await expect(inv.adjustStock(P1, -6)).rejects.toMatchObject({ code: 'STOCK_NEGATIVE' });
    await inv.reserve(uuidv7(), [{ productId: P1, quantity: 4 }], inFuture());
    await expect(inv.adjustStock(P1, -2)).rejects.toMatchObject({ code: 'STOCK_BELOW_RESERVED' });
    await expect(inv.adjustStock('0195a000-0000-7000-8000-0000000000ff', 1)).rejects.toMatchObject({ code: 'STOCK_NOT_FOUND' });
  });

  it('lists stock paginated, low-stock first, with a low-stock filter', async () => {
    const all = await inv.listStock({ page: 1, pageSize: 10 }, false);
    expect(all.total).toBe(2);
    expect(all.items[0]?.available).toBeLessThanOrEqual(all.items[1]?.available ?? 99);
    expect((await inv.listStock({ page: 1, pageSize: 10 }, true)).total).toBe(2); // both are at or below the threshold of 5
    await inv.adjustStock(P1, 50);
    expect((await inv.listStock({ page: 1, pageSize: 10 }, true)).items.map((s) => s.productId)).toEqual([P2]);
  });
});
