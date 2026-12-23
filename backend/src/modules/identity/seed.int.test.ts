import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { buildApp } from '../../app.js';
import { createAuthHooks } from '../../shared/auth/hooks.js';
import { AccessTokenService } from '../../shared/auth/jwt.js';
import { createLogger } from '../../shared/logger.js';
import { identitySeeds } from '../../../seed/identity.js';
import { runSeeds } from '../../../seed/runner.js';
import { createTestContext, type TestContext } from '../../../test/helpers/app.js';
import { testEnv } from '../../../test/helpers/env.js';

let t: TestContext;

const seedEnv = () =>
  testEnv({
    SEED_ADMIN_EMAIL: 'Admin@Seed.test',
    SEED_ADMIN_PASSWORD: 'Seeded-admin-pass-1',
    SEED_CUSTOMER_EMAIL: 'customer@seed.test',
    SEED_CUSTOMER_PASSWORD: 'Seeded-customer-pass-1',
  });

beforeAll(async () => {
  t = await createTestContext();
});
beforeEach(async () => {
  await t.reset();
});
afterAll(async () => {
  await t.close();
});

describe('identity:demo-users seed', () => {
  it('creates an admin and a customer who can log in, with the right roles', async () => {
    await runSeeds(t.db, identitySeeds(seedEnv()));

    const admin = await t.app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { email: 'admin@seed.test', password: 'Seeded-admin-pass-1' },
    });
    expect(admin.statusCode).toBe(200);
    expect(admin.json().user.role).toBe('admin');

    const customer = await t.app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { email: 'customer@seed.test', password: 'Seeded-customer-pass-1' },
    });
    expect(customer.json().user.role).toBe('customer');
  });

  it('is idempotent and never resets an existing password', async () => {
    await runSeeds(t.db, identitySeeds(seedEnv()));
    await runSeeds(t.db, identitySeeds({ ...seedEnv(), SEED_ADMIN_PASSWORD: 'A-different-password-2' }));

    const { rows } = await t.db.query('SELECT count(*)::int AS n FROM identity.users');
    expect(rows[0].n).toBe(2);
    const stillOld = await t.app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { email: 'admin@seed.test', password: 'Seeded-admin-pass-1' },
    });
    expect(stillOld.statusCode).toBe(200);
  });

  it('skips accounts that are not configured', async () => {
    await runSeeds(t.db, identitySeeds(testEnv()));
    const { rows } = await t.db.query('SELECT count(*)::int AS n FROM identity.users');
    expect(rows[0].n).toBe(0);
  });

  it('only a seeded admin can pass the admin role check', async () => {
    await runSeeds(t.db, identitySeeds(seedEnv()));
    // A fresh app instance, because routes cannot be added to one that already served requests.
    const app = await buildApp({ env: t.env, logger: createLogger(t.env), db: t.db, redis: t.redis });
    try {
      const hooks = createAuthHooks(new AccessTokenService(t.env.JWT_ACCESS_SECRET, 900));
      app.get('/t/admin-only', { onRequest: hooks.requireRole('admin') }, async () => ({ ok: true }));

      const login = (email: string, password: string) =>
        app.inject({ method: 'POST', url: '/api/v1/auth/login', payload: { email, password } });
      const adminToken = (await login('admin@seed.test', 'Seeded-admin-pass-1')).json().accessToken as string;
      const customerToken = (await login('customer@seed.test', 'Seeded-customer-pass-1')).json().accessToken as string;

      const call = (token: string) =>
        app.inject({ method: 'GET', url: '/t/admin-only', headers: { authorization: `Bearer ${token}` } });
      expect((await call(adminToken)).statusCode).toBe(200);
      expect((await call(customerToken)).statusCode).toBe(403);
    } finally {
      await app.close();
    }
  });
});
