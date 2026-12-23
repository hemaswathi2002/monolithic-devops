import { describe, expect, it } from 'vitest';
import { InvalidEnvError, loadEnv } from './env.js';

const valid = {
  DATABASE_URL: 'postgres://app:s3cret-value@localhost:5432/shopsphere',
  REDIS_URL: 'redis://localhost:6379/0',
  JWT_ACCESS_SECRET: 'x'.repeat(32),
  PAYMENT_WEBHOOK_SECRET: 'y'.repeat(32),
};

describe('loadEnv', () => {
  it('applies defaults for optional settings', () => {
    const env = loadEnv(valid);
    expect(env).toMatchObject({
      NODE_ENV: 'development',
      HOST: '0.0.0.0',
      PORT: 3000,
      LOG_LEVEL: 'info',
      DATABASE_POOL_MAX: 10,
      CORS_ORIGINS: ['http://localhost:5173'],
    });
  });

  it('coerces numbers and splits comma-separated CORS origins', () => {
    const env = loadEnv({ ...valid, PORT: '8080', CORS_ORIGINS: 'http://a.test, http://b.test ,' });
    expect(env.PORT).toBe(8080);
    expect(env.CORS_ORIGINS).toEqual(['http://a.test', 'http://b.test']);
  });

  it('fails fast when a required variable is missing', () => {
    expect(() => loadEnv({ REDIS_URL: valid.REDIS_URL })).toThrow(InvalidEnvError);
  });

  it('rejects a database URL with the wrong protocol', () => {
    expect(() => loadEnv({ ...valid, DATABASE_URL: 'mysql://localhost/db' })).toThrow(/DATABASE_URL/);
  });

  it('requires a JWT secret of at least 32 characters', () => {
    expect(() => loadEnv({ ...valid, JWT_ACCESS_SECRET: 'too-short' })).toThrow(/JWT_ACCESS_SECRET/);
    expect(() => loadEnv({ DATABASE_URL: valid.DATABASE_URL, REDIS_URL: valid.REDIS_URL })).toThrow(/JWT_ACCESS_SECRET/);
  });

  it('defaults token lifetimes to 15 minutes and 7 days', () => {
    const env = loadEnv(valid);
    expect(env.ACCESS_TOKEN_TTL_SECONDS).toBe(900);
    expect(env.REFRESH_TOKEN_TTL_SECONDS).toBe(604_800);
  });

  it('parses COOKIE_SECURE as a boolean and leaves it undefined when unset', () => {
    expect(loadEnv(valid).COOKIE_SECURE).toBeUndefined();
    expect(loadEnv({ ...valid, COOKIE_SECURE: 'true' }).COOKIE_SECURE).toBe(true);
    expect(() => loadEnv({ ...valid, COOKIE_SECURE: 'yes' })).toThrow(/COOKIE_SECURE/);
  });

  it('rejects an out-of-range port', () => {
    expect(() => loadEnv({ ...valid, PORT: '70000' })).toThrow(/PORT/);
  });

  it('never echoes secret values in the error message', () => {
    try {
      loadEnv({ ...valid, DATABASE_URL: 'mysql://app:TOP-SECRET@localhost/db' });
      expect.unreachable();
    } catch (err) {
      expect((err as Error).message).not.toContain('TOP-SECRET');
    }
  });
});
