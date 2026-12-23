import { SignJWT } from 'jose';
import type { FastifyInstance } from 'fastify';
import { afterEach, describe, expect, it } from 'vitest';
import { fakeDeps } from '../../../test/helpers/fakes.js';
import { TEST_JWT_SECRET } from '../../../test/helpers/env.js';
import { buildApp } from '../../app.js';
import { AccessTokenService } from './jwt.js';
import { authOf, createAuthHooks } from './hooks.js';

const tokens = new AccessTokenService(TEST_JWT_SECRET, 900);
const USER_ID = '0195a000-0000-7000-8000-000000000001';

describe('AccessTokenService', () => {
  it('round-trips user id and role', async () => {
    const token = await tokens.sign({ userId: USER_ID, role: 'admin' });
    expect(await tokens.verify(token)).toEqual({ userId: USER_ID, role: 'admin' });
  });

  it('rejects a token signed with a different secret', async () => {
    const other = new AccessTokenService('a-completely-different-secret-0123456789', 900);
    expect(await tokens.verify(await other.sign({ userId: USER_ID, role: 'customer' }))).toBeNull();
  });

  it('rejects an expired token', async () => {
    const shortLived = new AccessTokenService(TEST_JWT_SECRET, 1);
    const token = await shortLived.sign({ userId: USER_ID, role: 'customer' });
    await new Promise((resolve) => setTimeout(resolve, 2_100));
    expect(await tokens.verify(token)).toBeNull();
  });

  it('rejects tampered, empty and garbage tokens', async () => {
    const token = await tokens.sign({ userId: USER_ID, role: 'customer' });
    const [header, payload, signature] = token.split('.');
    expect(await tokens.verify(`${header}.${payload}.${signature?.slice(0, -2)}xx`)).toBeNull();
    expect(await tokens.verify('')).toBeNull();
    expect(await tokens.verify('not.a.jwt')).toBeNull();
  });

  it('rejects the "none" algorithm (algorithm-confusion attack)', async () => {
    const header = Buffer.from(JSON.stringify({ alg: 'none', typ: 'JWT' })).toString('base64url');
    const payload = Buffer.from(
      JSON.stringify({ sub: USER_ID, role: 'admin', iss: 'shopsphere', aud: 'shopsphere-api', exp: 9_999_999_999 }),
    ).toString('base64url');
    expect(await tokens.verify(`${header}.${payload}.`)).toBeNull();
  });

  it('rejects a validly signed token with an unknown role or wrong audience', async () => {
    const key = new TextEncoder().encode(TEST_JWT_SECRET);
    const base = () =>
      new SignJWT({ role: 'superuser' }).setProtectedHeader({ alg: 'HS256' }).setSubject(USER_ID).setIssuer('shopsphere').setAudience('shopsphere-api').setExpirationTime('5m');
    expect(await tokens.verify(await base().sign(key))).toBeNull();

    const wrongAudience = new SignJWT({ role: 'admin' }).setProtectedHeader({ alg: 'HS256' }).setSubject(USER_ID).setIssuer('shopsphere').setAudience('someone-else').setExpirationTime('5m');
    expect(await tokens.verify(await wrongAudience.sign(key))).toBeNull();
  });
});

describe('auth hooks on a route (no database needed)', () => {
  let app: FastifyInstance | undefined;
  afterEach(async () => {
    await app?.close();
    app = undefined;
  });

  async function appWithProtectedRoutes(): Promise<FastifyInstance> {
    const instance = await buildApp(fakeDeps());
    const hooks = createAuthHooks(tokens);
    instance.get('/t/any', { preHandler: hooks.authenticate }, async (req) => ({ user: authOf(req).userId }));
    instance.get('/t/admin', { preHandler: hooks.requireRole('admin') }, async () => ({ ok: true }));
    return instance;
  }

  const bearer = async (role: 'customer' | 'admin') => ({ authorization: `Bearer ${await tokens.sign({ userId: USER_ID, role })}` });

  it('returns 401 without a token', async () => {
    app = await appWithProtectedRoutes();
    const res = await app.inject({ method: 'GET', url: '/t/any' });
    expect(res.statusCode).toBe(401);
    expect(res.json()).toMatchObject({ error: { code: 'UNAUTHENTICATED' } });
  });

  it.each(['Basic abc', 'Bearer', 'Bearer a b', 'bearer lowercase-scheme'])('returns 401 for malformed header %j', async (header) => {
    app = await appWithProtectedRoutes();
    const res = await app.inject({ method: 'GET', url: '/t/any', headers: { authorization: header } });
    expect(res.statusCode).toBe(401);
  });

  it('lets a valid token through and exposes the user id', async () => {
    app = await appWithProtectedRoutes();
    const res = await app.inject({ method: 'GET', url: '/t/any', headers: await bearer('customer') });
    expect(res.json()).toEqual({ user: USER_ID });
  });

  it('returns 403 for a customer on an admin route, and 200 for an admin', async () => {
    app = await appWithProtectedRoutes();
    expect((await app.inject({ method: 'GET', url: '/t/admin', headers: await bearer('customer') })).statusCode).toBe(403);
    expect((await app.inject({ method: 'GET', url: '/t/admin', headers: await bearer('admin') })).statusCode).toBe(200);
  });

  it('returns 401, not 403, for an unauthenticated call to an admin route', async () => {
    app = await appWithProtectedRoutes();
    expect((await app.inject({ method: 'GET', url: '/t/admin' })).statusCode).toBe(401);
  });
});
