import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { loadEnv } from '../src/config/env.js';
import type { DbPool } from '../src/shared/db/pool.js';
import { createLogger } from '../src/shared/logger.js';
import { createRedis, type RedisClient } from '../src/shared/redis/client.js';
import { createTestPool, createTestRedis, integrationUrls } from './helpers/integration.js';

/** Readiness against the real dependencies from docker-compose. */
describe('GET /api/v1/health/ready (real PostgreSQL + Redis)', () => {
  const urls = integrationUrls();
  const env = loadEnv({ NODE_ENV: 'test', LOG_LEVEL: 'silent', DATABASE_URL: urls.databaseUrl, REDIS_URL: urls.redisUrl });
  const logger = createLogger(env);

  let db: DbPool;
  let redis: RedisClient;
  let deadRedis: RedisClient;
  let app: FastifyInstance;
  let appWithDeadRedis: FastifyInstance;

  beforeAll(async () => {
    db = createTestPool(2);
    redis = createTestRedis();
    // Nothing listens on this port, so this client simulates a Redis outage.
    deadRedis = createRedis('redis://127.0.0.1:1/0');
    app = await buildApp({ env, logger, db, redis });
    appWithDeadRedis = await buildApp({ env, logger, db, redis: deadRedis });
  });

  afterAll(async () => {
    await app.close();
    await appWithDeadRedis.close();
    deadRedis.disconnect();
    await redis.quit();
    await db.end();
  });

  it('returns 200 ready when both dependencies are reachable', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/v1/health/ready' });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({
      status: 'ready',
      checks: { postgres: { status: 'up' }, redis: { status: 'up' } },
    });
  });

  it('returns 503 with redis down while postgres stays up', async () => {
    const res = await appWithDeadRedis.inject({ method: 'GET', url: '/api/v1/health/ready' });
    expect(res.statusCode).toBe(503);
    expect(res.json()).toMatchObject({
      status: 'not_ready',
      checks: { postgres: { status: 'up' }, redis: { status: 'down' } },
    });
  });
});
