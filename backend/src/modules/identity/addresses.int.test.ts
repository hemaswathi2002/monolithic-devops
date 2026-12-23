import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  bearer,
  createTestContext,
  register,
  validAddress,
  type Registered,
  type TestContext,
} from '../../../test/helpers/app.js';
import { MAX_ADDRESSES_PER_USER } from './identity.service.js';

let t: TestContext;
let alice: Registered;
let bob: Registered;

beforeAll(async () => {
  t = await createTestContext();
});
beforeEach(async () => {
  await t.reset();
  alice = await register(t.app, { fullName: 'Alice' });
  bob = await register(t.app, { fullName: 'Bob' });
});
afterAll(async () => {
  await t.close();
});

const call = (user: Registered, method: 'GET' | 'POST' | 'PATCH' | 'DELETE', url: string, payload?: object) =>
  t.app.inject({ method, url: `/api/v1${url}`, headers: bearer(user.accessToken), ...(payload === undefined ? {} : { payload }) });

const addAddress = async (user: Registered, overrides: Record<string, unknown> = {}) => {
  const res = await call(user, 'POST', '/me/addresses', validAddress(overrides));
  expect(res.statusCode).toBe(201);
  return res.json<{ id: string; isDefault: boolean }>();
};

const defaults = async (user: Registered) => {
  const res = await call(user, 'GET', '/me/addresses?pageSize=100');
  return res.json<{ items: { id: string; isDefault: boolean }[] }>().items.filter((a) => a.isDefault);
};

describe('addresses: create and read', () => {
  it('requires authentication on every address route', async () => {
    const id = '0195a000-0000-7000-8000-000000000001';
    for (const [method, url] of [
      ['GET', '/me/addresses'],
      ['POST', '/me/addresses'],
      ['PATCH', `/me/addresses/${id}`],
      ['DELETE', `/me/addresses/${id}`],
    ] as const) {
      expect((await t.app.inject({ method, url: `/api/v1${url}` })).statusCode).toBe(401);
    }
  });

  it('makes the first address the default and trims/normalises fields', async () => {
    const res = await call(alice, 'POST', '/me/addresses', validAddress({ city: '  Pune ', country: 'in', line2: null }));
    expect(res.statusCode).toBe(201);
    expect(res.json()).toMatchObject({ isDefault: true, city: 'Pune', country: 'IN', line2: null });
  });

  it('does not make a second address the default unless asked', async () => {
    const first = await addAddress(alice);
    const second = await addAddress(alice, { line1: '2nd street' });
    expect(first.isDefault).toBe(true);
    expect(second.isDefault).toBe(false);
  });

  it('moves the default when a new address is created with isDefault: true', async () => {
    await addAddress(alice);
    const second = await addAddress(alice, { isDefault: true });
    const current = await defaults(alice);
    expect(current.map((a) => a.id)).toEqual([second.id]);
  });

  it('lists only my addresses, default first, with pagination', async () => {
    await addAddress(alice, { line1: 'a1' });
    await addAddress(alice, { line1: 'a2' });
    await addAddress(alice, { line1: 'a3' });
    await addAddress(bob, { line1: 'bobs' });

    const page1 = (await call(alice, 'GET', '/me/addresses?page=1&pageSize=2')).json();
    expect(page1).toMatchObject({ page: 1, pageSize: 2, total: 3, totalPages: 2 });
    expect(page1.items).toHaveLength(2);
    expect(page1.items[0].isDefault).toBe(true);

    const page2 = (await call(alice, 'GET', '/me/addresses?page=2&pageSize=2')).json();
    expect(page2.items).toHaveLength(1);
    expect(JSON.stringify([page1, page2])).not.toContain('bobs');
  });

  it('rejects a pageSize above the maximum', async () => {
    expect((await call(alice, 'GET', '/me/addresses?pageSize=101')).statusCode).toBe(400);
  });

  it.each([
    ['bad phone', { phone: 'call me' }],
    ['missing line1', { line1: '' }],
    ['bad postal code', { postalCode: '!!' }],
    ['bad country', { country: 'India' }],
  ])('returns 400 for %s', async (_label, override) => {
    const res = await call(alice, 'POST', '/me/addresses', validAddress(override));
    expect(res.statusCode).toBe(400);
  });

  it(`allows at most ${MAX_ADDRESSES_PER_USER} addresses per user`, async () => {
    for (let i = 0; i < MAX_ADDRESSES_PER_USER; i++) await addAddress(alice, { line1: `street ${i}` });
    const res = await call(alice, 'POST', '/me/addresses', validAddress());
    expect(res.statusCode).toBe(422);
    expect(res.json().error.code).toBe('ADDRESS_LIMIT_REACHED');
    // The limit is per user.
    await addAddress(bob);
  });

  it('keeps exactly one default under concurrent creates with isDefault: true', async () => {
    await addAddress(alice);
    await Promise.all(Array.from({ length: 6 }, (_, i) => call(alice, 'POST', '/me/addresses', validAddress({ line1: `c${i}`, isDefault: true }))));
    expect(await defaults(alice)).toHaveLength(1);
  });
});

describe('addresses: update', () => {
  it('updates only the provided fields', async () => {
    const created = await addAddress(alice);
    const res = await call(alice, 'PATCH', `/me/addresses/${created.id}`, { city: 'Mysuru' });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ city: 'Mysuru', line1: '12 MG Road', phone: '+919876543210' });
  });

  it('switches the default atomically', async () => {
    const first = await addAddress(alice);
    const second = await addAddress(alice, { line1: 'other' });
    const res = await call(alice, 'PATCH', `/me/addresses/${second.id}`, { isDefault: true });
    expect(res.json().isDefault).toBe(true);
    expect((await defaults(alice)).map((a) => a.id)).toEqual([second.id]);
    expect(first.id).not.toBe(second.id);
  });

  it('refuses to unset the only default (the user must pick another one)', async () => {
    const first = await addAddress(alice);
    const res = await call(alice, 'PATCH', `/me/addresses/${first.id}`, { isDefault: false });
    expect(res.statusCode).toBe(422);
    expect(res.json().error.code).toBe('DEFAULT_REQUIRED');
    expect(await defaults(alice)).toHaveLength(1);
  });

  it('rejects an empty patch and invalid values', async () => {
    const created = await addAddress(alice);
    expect((await call(alice, 'PATCH', `/me/addresses/${created.id}`, {})).statusCode).toBe(400);
    expect((await call(alice, 'PATCH', `/me/addresses/${created.id}`, { phone: 'x' })).statusCode).toBe(400);
    expect((await call(alice, 'PATCH', '/me/addresses/not-a-uuid', { city: 'X' })).statusCode).toBe(400);
  });
});

describe('addresses: delete', () => {
  it('soft-deletes: the address disappears from the API but the row is kept', async () => {
    const created = await addAddress(alice);
    expect((await call(alice, 'DELETE', `/me/addresses/${created.id}`)).statusCode).toBe(204);

    expect((await call(alice, 'GET', '/me/addresses')).json().total).toBe(0);
    const { rows } = await t.db.query('SELECT deleted_at FROM identity.addresses WHERE id = $1', [created.id]);
    expect(rows[0].deleted_at).not.toBeNull();
  });

  it('promotes the newest remaining address when the default is deleted', async () => {
    const first = await addAddress(alice, { line1: 'first' });
    await addAddress(alice, { line1: 'second' });
    const third = await addAddress(alice, { line1: 'third' });

    await call(alice, 'DELETE', `/me/addresses/${first.id}`);
    expect((await defaults(alice)).map((a) => a.id)).toEqual([third.id]);
  });

  it('returns 404 when deleting twice', async () => {
    const created = await addAddress(alice);
    await call(alice, 'DELETE', `/me/addresses/${created.id}`);
    expect((await call(alice, 'DELETE', `/me/addresses/${created.id}`)).statusCode).toBe(404);
  });
});

describe('addresses: isolation between users (no IDOR)', () => {
  it("returns 404 when Bob edits or deletes Alice's address, and leaves it unchanged", async () => {
    const alices = await addAddress(alice, { city: 'Delhi' });

    const patch = await call(bob, 'PATCH', `/me/addresses/${alices.id}`, { city: 'Hacked' });
    const del = await call(bob, 'DELETE', `/me/addresses/${alices.id}`);
    expect(patch.statusCode).toBe(404);
    expect(del.statusCode).toBe(404);
    expect(patch.json().error.code).toBe('ADDRESS_NOT_FOUND');

    const list = (await call(alice, 'GET', '/me/addresses')).json();
    expect(list.items).toHaveLength(1);
    expect(list.items[0].city).toBe('Delhi');
  });

  it('exposes getAddress only for the owner (the interface checkout will use)', async () => {
    const { createIdentityModule } = await import('./index.js');
    const { createAuthHooks } = await import('../../shared/auth/hooks.js');
    const { AccessTokenService } = await import('../../shared/auth/jwt.js');
    const { RateLimiter } = await import('../../shared/redis/rate-limiter.js');
    const { createLogger } = await import('../../shared/logger.js');

    const tokens = new AccessTokenService(t.env.JWT_ACCESS_SECRET, 900);
    const identity = createIdentityModule({
      db: t.db,
      tokens,
      auth: createAuthHooks(tokens),
      limiter: new RateLimiter(t.redis),
      logger: createLogger(t.env),
      refreshTtlSeconds: 3600,
      registerMaxPerIpPerHour: 1000,
      cookieSecure: false,
    });

    const alices = await addAddress(alice);
    expect((await identity.api.getAddress(alice.userId, alices.id))?.id).toBe(alices.id);
    expect(await identity.api.getAddress(bob.userId, alices.id)).toBeNull();
    expect((await identity.api.getUser(alice.userId))?.email).toBe(alice.email);
  });
});
