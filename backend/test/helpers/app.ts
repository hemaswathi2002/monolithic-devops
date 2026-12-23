import type { FastifyInstance, LightMyRequestResponse } from 'fastify';
import { buildApp } from '../../src/app.js';
import type { Env } from '../../src/config/env.js';
import type { DbPool } from '../../src/shared/db/pool.js';
import { runMigrations } from '../../src/shared/db/migrator.js';
import { MIGRATIONS_DIR } from '../../src/shared/db/paths.js';
import { ALL_SCHEMAS } from '../../src/shared/db/schemas.js';
import { createLogger } from '../../src/shared/logger.js';
import type { RedisClient } from '../../src/shared/redis/client.js';
import { testEnv } from './env.js';
import { createTestPool, createTestRedis, integrationUrls, resetDatabase } from './integration.js';

export interface TestContext {
  app: FastifyInstance;
  db: DbPool;
  redis: RedisClient;
  env: Env;
  /** Clears the database tables' data and Redis state between tests. */
  reset: () => Promise<void>;
  close: () => Promise<void>;
}

/** Real app + real PostgreSQL + real Redis, with all migrations applied to a clean test database. */
export async function createTestContext(envOverrides: Record<string, string | undefined> = {}): Promise<TestContext> {
  const urls = integrationUrls();
  const env = testEnv({ DATABASE_URL: urls.databaseUrl, REDIS_URL: urls.redisUrl, ...envOverrides });
  const db = createTestPool(8);
  const redis = createTestRedis();

  await resetDatabase(db);
  await runMigrations(db, { dir: MIGRATIONS_DIR });
  const app = await buildApp({ env, logger: createLogger(env), db, redis });

  return {
    app,
    db,
    redis,
    env,
    reset: async () => {
      const { rows } = await db.query<{ t: string }>(
        "SELECT format('%I.%I', schemaname, tablename) AS t FROM pg_tables WHERE schemaname = ANY($1::text[])",
        [ALL_SCHEMAS],
      );
      if (rows.length > 0) await db.query(`TRUNCATE ${rows.map((r) => r.t).join(', ')} RESTART IDENTITY CASCADE`);
      await redis.flushdb();
    },
    close: async () => {
      await app.close();
      await redis.quit();
      await db.end();
    },
  };
}

export const REFRESH_COOKIE = 'refresh_token';

export function refreshCookieOf(res: LightMyRequestResponse): { value: string; raw: Record<string, unknown> } | undefined {
  const cookie = res.cookies.find((c) => c.name === REFRESH_COOKIE);
  return cookie ? { value: cookie.value, raw: cookie as unknown as Record<string, unknown> } : undefined;
}

/** The refresh token from a response's Set-Cookie, or a clear failure if the cookie is missing. */
export function refreshTokenOf(res: LightMyRequestResponse): string {
  const cookie = refreshCookieOf(res);
  if (!cookie) throw new Error('response did not set a refresh cookie');
  return cookie.value;
}

let counter = 0;
export function uniqueEmail(prefix = 'user'): string {
  counter += 1;
  return `${prefix}${counter}-${Date.now()}@example.test`;
}

export const STRONG_PASSWORD = 'Sup3r-secret-pass';

export interface Registered {
  email: string;
  accessToken: string;
  refreshToken: string;
  userId: string;
}

export async function register(
  app: FastifyInstance,
  overrides: { email?: string; password?: string; fullName?: string } = {},
): Promise<Registered> {
  const email = overrides.email ?? uniqueEmail();
  const res = await app.inject({
    method: 'POST',
    url: '/api/v1/auth/register',
    payload: { email, password: overrides.password ?? STRONG_PASSWORD, fullName: overrides.fullName ?? 'Test User' },
  });
  if (res.statusCode !== 201) throw new Error(`register failed: ${res.statusCode} ${res.body}`);
  const body = res.json<{ accessToken: string; user: { id: string } }>();
  const cookie = refreshCookieOf(res);
  if (!cookie) throw new Error('no refresh cookie set');
  return { email, accessToken: body.accessToken, refreshToken: cookie.value, userId: body.user.id };
}

export const bearer = (accessToken: string) => ({ authorization: `Bearer ${accessToken}` });
export const withRefreshCookie = (token: string) => ({ cookie: `${REFRESH_COOKIE}=${token}` });

export const validAddress = (overrides: Record<string, unknown> = {}) => ({
  fullName: 'Asha Rao',
  phone: '+919876543210',
  line1: '12 MG Road',
  city: 'Bengaluru',
  state: 'Karnataka',
  postalCode: '560001',
  ...overrides,
});
