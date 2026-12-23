import { createPool, type DbPool } from '../../src/shared/db/pool.js';
import { ALL_SCHEMAS } from '../../src/shared/db/schemas.js';
import { createRedis, type RedisClient } from '../../src/shared/redis/client.js';

/**
 * Integration tests run against real PostgreSQL and Redis, pointed to by DATABASE_URL_TEST and
 * REDIS_URL_TEST. Inside Docker Compose these are set for you
 * (`docker compose exec backend npm run test:int`).
 */
export function integrationUrls(): { databaseUrl: string; redisUrl: string } {
  const databaseUrl = process.env.DATABASE_URL_TEST;
  const redisUrl = process.env.REDIS_URL_TEST;
  if (!databaseUrl || !redisUrl) {
    throw new Error(
      'Integration tests need DATABASE_URL_TEST and REDIS_URL_TEST. ' +
        'Run them inside Compose: docker compose exec backend npm run test:int',
    );
  }
  // Safety net: integration tests drop schemas, so never let them near a non-test database.
  const dbName = new URL(databaseUrl).pathname.replace(/^\//, '');
  if (!dbName.endsWith('_test')) {
    throw new Error(`Refusing to run integration tests against database "${dbName}" (name must end in _test)`);
  }
  return { databaseUrl, redisUrl };
}

export function createTestPool(max = 5): DbPool {
  return createPool({ connectionString: integrationUrls().databaseUrl, max, applicationName: 'shopsphere-test' });
}

export function createTestRedis(): RedisClient {
  return createRedis(integrationUrls().redisUrl);
}

/** Drops every module schema and the migration history, leaving an empty test database. */
export async function resetDatabase(pool: DbPool): Promise<void> {
  const schemas = ALL_SCHEMAS.map((schema) => `"${schema}"`).join(', ');
  await pool.query(`DROP SCHEMA IF EXISTS ${schemas} CASCADE`);
  await pool.query('DROP TABLE IF EXISTS public.schema_migrations');
}
