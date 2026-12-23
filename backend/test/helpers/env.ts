import { loadEnv, type Env } from '../../src/config/env.js';

/** A valid test configuration. The JWT secret is a fixed, public, test-only value. */
export const TEST_JWT_SECRET = 'test-only-secret-not-for-real-use-0123456789';
export const TEST_WEBHOOK_SECRET = 'test-only-webhook-secret-0123456789-abcdef';

export function testEnv(overrides: Record<string, string | undefined> = {}): Env {
  return loadEnv({
    NODE_ENV: 'test',
    LOG_LEVEL: 'silent',
    DATABASE_URL: process.env.DATABASE_URL_TEST ?? 'postgres://fake:fake@127.0.0.1:1/fake',
    REDIS_URL: process.env.REDIS_URL_TEST ?? 'redis://127.0.0.1:1/0',
    JWT_ACCESS_SECRET: TEST_JWT_SECRET,
    PAYMENT_WEBHOOK_SECRET: TEST_WEBHOOK_SECRET,
    JOBS_ENABLED: 'false',
    REGISTER_MAX_PER_IP_PER_HOUR: '100000', // tests create many users from one IP
    ...overrides,
  });
}
