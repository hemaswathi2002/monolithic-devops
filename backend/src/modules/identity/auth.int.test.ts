import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  bearer,
  createTestContext,
  refreshCookieOf,
  refreshTokenOf,
  register,
  STRONG_PASSWORD,
  uniqueEmail,
  withRefreshCookie,
  type TestContext,
} from '../../../test/helpers/app.js';
import { buildApp } from '../../app.js';
import { createLogger } from '../../shared/logger.js';
import { createRedis } from '../../shared/redis/client.js';
import { LOGIN_MAX_FAILURES } from './identity.service.js';

let t: TestContext;

beforeAll(async () => {
  t = await createTestContext();
});
beforeEach(async () => {
  await t.reset();
});
afterAll(async () => {
  await t.close();
});

const post = (url: string, payload?: object, headers?: Record<string, string>) =>
  t.app.inject({ method: 'POST', url: `/api/v1${url}`, ...(payload === undefined ? {} : { payload }), ...(headers ? { headers } : {}) });

describe('POST /auth/register', () => {
  it('creates a customer, returns an access token and sets a hardened refresh cookie', async () => {
    const email = uniqueEmail();
    const res = await post('/auth/register', { email, password: STRONG_PASSWORD, fullName: '  Asha Rao ' });

    expect(res.statusCode).toBe(201);
    const body = res.json();
    expect(body.user).toMatchObject({ email, fullName: 'Asha Rao', role: 'customer' });
    expect(body).toMatchObject({ tokenType: 'Bearer', expiresIn: 900 });
    expect(body.accessToken.split('.')).toHaveLength(3);
    expect(JSON.stringify(body)).not.toMatch(/password/i);
    expect(res.headers['cache-control']).toBe('no-store');

    const cookie = refreshCookieOf(res);
    expect(cookie?.raw).toMatchObject({ httpOnly: true, sameSite: 'Lax', path: '/api/v1/auth' });
    expect(cookie?.raw.secure).toBeFalsy(); // http://localhost in tests
    expect(cookie?.value).toMatch(/^[A-Za-z0-9_-]{43}$/);
  });

  it('marks the cookie Secure when COOKIE_SECURE=true (production behaviour)', async () => {
    const secure = await createTestContext({ COOKIE_SECURE: 'true' });
    try {
      const res = await secure.app.inject({
        method: 'POST',
        url: '/api/v1/auth/register',
        payload: { email: uniqueEmail(), password: STRONG_PASSWORD, fullName: 'Secure User' },
      });
      expect(refreshCookieOf(res)?.raw.secure).toBe(true);
    } finally {
      await secure.close();
    }
  });

  it('stores a hash of the password and only a hash of the refresh token', async () => {
    const user = await register(t.app, { password: 'My-plain-text-9' });
    const { rows: users } = await t.db.query('SELECT password_hash FROM identity.users WHERE id = $1', [user.userId]);
    expect(users[0].password_hash).toMatch(/^scrypt\$/);
    expect(users[0].password_hash).not.toContain('My-plain-text-9');

    const { rows: tokens } = await t.db.query('SELECT token_hash FROM identity.refresh_tokens WHERE user_id = $1', [user.userId]);
    expect(tokens).toHaveLength(1);
    expect(tokens[0].token_hash).toMatch(/^[0-9a-f]{64}$/);
    expect(tokens[0].token_hash).not.toBe(user.refreshToken);
  });

  it('can never create an admin, even if the client sends a role', async () => {
    const res = await post('/auth/register', { email: uniqueEmail(), password: STRONG_PASSWORD, fullName: 'Mallory', role: 'admin' });
    expect(res.statusCode).toBe(201);
    expect(res.json().user.role).toBe('customer');
  });

  it('rejects a duplicate email, ignoring case and spaces', async () => {
    const email = uniqueEmail();
    await register(t.app, { email });
    const res = await post('/auth/register', { email: `  ${email.toUpperCase()} `, password: STRONG_PASSWORD, fullName: 'Again' });
    expect(res.statusCode).toBe(409);
    expect(res.json().error.code).toBe('EMAIL_TAKEN');
  });

  it('creates exactly one account when the same email registers concurrently', async () => {
    const email = uniqueEmail();
    const results = await Promise.all(
      Array.from({ length: 5 }, () => post('/auth/register', { email, password: STRONG_PASSWORD, fullName: 'Racer' })),
    );
    expect(results.filter((r) => r.statusCode === 201)).toHaveLength(1);
    expect(results.filter((r) => r.statusCode === 409)).toHaveLength(4);
  });

  it.each([
    ['short password', { password: 'Ab1' }],
    ['password without a number', { password: 'onlyletterspassword' }],
    ['password without a letter', { password: '1234567890123' }],
    ['invalid email', { email: 'not-an-email' }],
    ['empty name', { fullName: '   ' }],
  ])('returns 400 for %s', async (_label, override) => {
    const res = await post('/auth/register', { email: uniqueEmail(), password: STRONG_PASSWORD, fullName: 'Ok Name', ...override });
    expect(res.statusCode).toBe(400);
    expect(res.json().error.code).toBe('VALIDATION_ERROR');
  });

  it('limits sign-ups per IP per hour (REGISTER_MAX_PER_IP_PER_HOUR)', async () => {
    const limited = await createTestContext({ REGISTER_MAX_PER_IP_PER_HOUR: '2' });
    try {
      const attempt = () =>
        limited.app.inject({ method: 'POST', url: '/api/v1/auth/register', payload: { email: uniqueEmail(), password: STRONG_PASSWORD, fullName: 'Spam Bot' } });
      expect((await attempt()).statusCode).toBe(201);
      expect((await attempt()).statusCode).toBe(201);
      const blocked = await attempt();
      expect(blocked.statusCode).toBe(429);
      expect(Number(blocked.headers['retry-after'])).toBeGreaterThan(0);
    } finally {
      await limited.close();
    }
  });

  it('returns 400 for a missing body', async () => {
    expect((await post('/auth/register')).statusCode).toBe(400);
  });
});

describe('POST /auth/login', () => {
  it('signs in with the right credentials (email case-insensitive)', async () => {
    const { email } = await register(t.app);
    const res = await post('/auth/login', { email: email.toUpperCase(), password: STRONG_PASSWORD });
    expect(res.statusCode).toBe(200);
    expect(res.json().user.email).toBe(email);
    expect(refreshCookieOf(res)).toBeDefined();
  });

  it('gives the same 401 for a wrong password and an unknown email (no user enumeration)', async () => {
    const { email } = await register(t.app);
    const wrongPassword = await post('/auth/login', { email, password: 'Wrong-password-1' });
    const unknownEmail = await post('/auth/login', { email: uniqueEmail('ghost'), password: 'Wrong-password-1' });

    expect(wrongPassword.statusCode).toBe(401);
    expect(unknownEmail.statusCode).toBe(401);
    expect(wrongPassword.json().error.code).toBe('INVALID_CREDENTIALS');
    expect(wrongPassword.json().error.message).toBe(unknownEmail.json().error.message);
    expect(refreshCookieOf(wrongPassword)).toBeUndefined();
  });

  it(`blocks after ${LOGIN_MAX_FAILURES} failures with 429 + Retry-After, even for the right password`, async () => {
    const { email } = await register(t.app);
    for (let i = 0; i < LOGIN_MAX_FAILURES; i++) {
      expect((await post('/auth/login', { email, password: 'Wrong-password-1' })).statusCode).toBe(401);
    }
    const blocked = await post('/auth/login', { email, password: STRONG_PASSWORD });
    expect(blocked.statusCode).toBe(429);
    expect(blocked.json().error.code).toBe('TOO_MANY_REQUESTS');
    expect(Number(blocked.headers['retry-after'])).toBeGreaterThan(0);
  });

  it('does not lock out a different account from the same IP', async () => {
    const victim = await register(t.app);
    const other = await register(t.app);
    for (let i = 0; i < LOGIN_MAX_FAILURES; i++) await post('/auth/login', { email: victim.email, password: 'Wrong-password-1' });

    expect((await post('/auth/login', { email: other.email, password: STRONG_PASSWORD })).statusCode).toBe(200);
  });

  it('resets the failure counter after a successful login', async () => {
    const { email } = await register(t.app);
    for (let i = 0; i < LOGIN_MAX_FAILURES - 1; i++) await post('/auth/login', { email, password: 'Wrong-password-1' });
    expect((await post('/auth/login', { email, password: STRONG_PASSWORD })).statusCode).toBe(200);
    for (let i = 0; i < LOGIN_MAX_FAILURES - 1; i++) {
      expect((await post('/auth/login', { email, password: 'Wrong-password-1' })).statusCode).toBe(401);
    }
    expect((await post('/auth/login', { email, password: STRONG_PASSWORD })).statusCode).toBe(200);
  });

  it('still lets users log in when Redis is unavailable (rate limiter fails open)', async () => {
    const { email } = await register(t.app);
    // Same database, but nothing listens on this Redis port.
    const deadRedis = createRedis('redis://127.0.0.1:1/0');
    const app = await buildApp({ env: t.env, logger: createLogger(t.env), db: t.db, redis: deadRedis });
    try {
      const res = await app.inject({ method: 'POST', url: '/api/v1/auth/login', payload: { email, password: STRONG_PASSWORD } });
      expect(res.statusCode).toBe(200);
    } finally {
      await app.close();
      deadRedis.disconnect();
    }
  });
});

describe('GET /me', () => {
  it('returns the current user for a valid access token', async () => {
    const user = await register(t.app, { fullName: 'Profile Person' });
    const res = await t.app.inject({ method: 'GET', url: '/api/v1/me', headers: bearer(user.accessToken) });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ id: user.userId, email: user.email, fullName: 'Profile Person', role: 'customer' });
  });

  it('returns 401 without a token, with a bad token, and with only the refresh cookie', async () => {
    const user = await register(t.app);
    expect((await t.app.inject({ method: 'GET', url: '/api/v1/me' })).statusCode).toBe(401);
    expect((await t.app.inject({ method: 'GET', url: '/api/v1/me', headers: bearer('abc.def.ghi') })).statusCode).toBe(401);
    expect((await t.app.inject({ method: 'GET', url: '/api/v1/me', headers: withRefreshCookie(user.refreshToken) })).statusCode).toBe(401);
  });

  it('updates the display name via PATCH /me', async () => {
    const user = await register(t.app);
    const res = await t.app.inject({ method: 'PATCH', url: '/api/v1/me', headers: bearer(user.accessToken), payload: { fullName: 'New Name' } });
    expect(res.statusCode).toBe(200);
    expect(res.json().fullName).toBe('New Name');
  });
});

describe('POST /auth/refresh (rotation)', () => {
  it('issues a new access token and a different refresh token, and revokes the old one', async () => {
    const user = await register(t.app);
    const res = await post('/auth/refresh', undefined, withRefreshCookie(user.refreshToken));

    expect(res.statusCode).toBe(200);
    const next = refreshCookieOf(res);
    expect(next?.value).toBeDefined();
    expect(next?.value).not.toBe(user.refreshToken);

    // The new access token works.
    const me = await t.app.inject({ method: 'GET', url: '/api/v1/me', headers: bearer(res.json().accessToken) });
    expect(me.statusCode).toBe(200);

    // The old token is recorded as replaced by the new one (audit chain for reuse detection).
    const { rows } = await t.db.query(
      'SELECT revoked_at, replaced_by_id, family_id FROM identity.refresh_tokens ORDER BY created_at, id',
    );
    expect(rows).toHaveLength(2);
    expect(rows[0].revoked_at).not.toBeNull();
    expect(rows[0].replaced_by_id).not.toBeNull();
    expect(rows[1].revoked_at).toBeNull();
    expect(rows[1].family_id).toBe(rows[0].family_id);
  });

  it('keeps working across many rotations', async () => {
    let token = (await register(t.app)).refreshToken;
    for (let i = 0; i < 4; i++) {
      const res = await post('/auth/refresh', undefined, withRefreshCookie(token));
      expect(res.statusCode).toBe(200);
      token = refreshTokenOf(res);
    }
  });

  it('detects reuse of a rotated token: rejects it AND revokes the whole session family', async () => {
    const user = await register(t.app);
    const first = await post('/auth/refresh', undefined, withRefreshCookie(user.refreshToken));
    const legitimateNext = refreshTokenOf(first);

    // An attacker replays the old, already-rotated token.
    const replay = await post('/auth/refresh', undefined, withRefreshCookie(user.refreshToken));
    expect(replay.statusCode).toBe(401);
    expect(replay.json().error.code).toBe('INVALID_REFRESH_TOKEN');

    // The legitimate user's newest token is dead too, so both parties must sign in again.
    const afterTheft = await post('/auth/refresh', undefined, withRefreshCookie(legitimateNext));
    expect(afterTheft.statusCode).toBe(401);

    const { rows } = await t.db.query('SELECT count(*)::int AS active FROM identity.refresh_tokens WHERE revoked_at IS NULL');
    expect(rows[0].active).toBe(0);
  });

  it('does not touch other sessions of the same user when one family is compromised', async () => {
    const { email } = await register(t.app);
    const phone = await post('/auth/login', { email, password: STRONG_PASSWORD });
    const laptop = await post('/auth/login', { email, password: STRONG_PASSWORD });
    const phoneToken = refreshTokenOf(phone);
    const laptopToken = refreshTokenOf(laptop);

    await post('/auth/refresh', undefined, withRefreshCookie(phoneToken));
    expect((await post('/auth/refresh', undefined, withRefreshCookie(phoneToken))).statusCode).toBe(401); // reuse

    expect((await post('/auth/refresh', undefined, withRefreshCookie(laptopToken))).statusCode).toBe(200);
  });

  it('lets only one of two simultaneous refreshes with the same token succeed', async () => {
    const user = await register(t.app);
    const [a, b] = await Promise.all([
      post('/auth/refresh', undefined, withRefreshCookie(user.refreshToken)),
      post('/auth/refresh', undefined, withRefreshCookie(user.refreshToken)),
    ]);
    expect([a.statusCode, b.statusCode].sort()).toEqual([200, 401]);
  });

  it('rejects an expired refresh token', async () => {
    const user = await register(t.app);
    await t.db.query("UPDATE identity.refresh_tokens SET expires_at = now() - interval '1 minute'");
    const res = await post('/auth/refresh', undefined, withRefreshCookie(user.refreshToken));
    expect(res.statusCode).toBe(401);
  });

  it('returns 401 without a cookie, and clears the cookie for a garbage token', async () => {
    expect((await post('/auth/refresh')).statusCode).toBe(401);

    const res = await post('/auth/refresh', undefined, withRefreshCookie('definitely-not-a-real-token'));
    expect(res.statusCode).toBe(401);
    const cleared = res.cookies.find((c) => c.name === 'refresh_token');
    expect(cleared?.value).toBe('');
  });

  it('rejects the refresh token of a deleted user', async () => {
    const user = await register(t.app);
    await t.db.query('UPDATE identity.users SET deleted_at = now() WHERE id = $1', [user.userId]);
    expect((await post('/auth/refresh', undefined, withRefreshCookie(user.refreshToken))).statusCode).toBe(401);
  });
});

describe('POST /auth/logout', () => {
  it('revokes the session: the refresh token stops working and the cookie is cleared', async () => {
    const user = await register(t.app);
    const res = await post('/auth/logout', undefined, withRefreshCookie(user.refreshToken));

    expect(res.statusCode).toBe(204);
    expect(res.cookies.find((c) => c.name === 'refresh_token')?.value).toBe('');
    expect((await post('/auth/refresh', undefined, withRefreshCookie(user.refreshToken))).statusCode).toBe(401);
  });

  it('revokes the whole family, including already-rotated successors', async () => {
    const user = await register(t.app);
    const rotated = refreshTokenOf(await post('/auth/refresh', undefined, withRefreshCookie(user.refreshToken)));

    expect((await post('/auth/logout', undefined, withRefreshCookie(rotated))).statusCode).toBe(204);
    const { rows } = await t.db.query('SELECT count(*)::int AS active FROM identity.refresh_tokens WHERE revoked_at IS NULL');
    expect(rows[0].active).toBe(0);
  });

  it('is idempotent: no cookie or an unknown token still returns 204', async () => {
    expect((await post('/auth/logout')).statusCode).toBe(204);
    expect((await post('/auth/logout', undefined, withRefreshCookie('unknown-token'))).statusCode).toBe(204);
  });
});
