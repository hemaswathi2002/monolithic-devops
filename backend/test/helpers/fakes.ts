import { loadEnv } from '../../src/config/env.js';
import type { AppDeps } from '../../src/app.js';
import type { DbPool } from '../../src/shared/db/pool.js';
import { createLogger } from '../../src/shared/logger.js';
import type { RedisClient } from '../../src/shared/redis/client.js';

/** App dependencies with in-memory fakes, for unit tests that must not touch real services. */
export function fakeDeps(options: { dbUp?: boolean; redisUp?: boolean } = {}): AppDeps {
  const { dbUp = true, redisUp = true } = options;
  const env = loadEnv({
    NODE_ENV: 'test',
    LOG_LEVEL: 'silent',
    DATABASE_URL: 'postgres://fake:fake@127.0.0.1:1/fake',
    REDIS_URL: 'redis://127.0.0.1:1/0',
  });

  const db = {
    query: async () => {
      if (!dbUp) throw new Error('connect ECONNREFUSED 10.1.2.3:5432');
      return { rows: [{ '?column?': 1 }] };
    },
  } as unknown as DbPool;

  const redis = {
    ping: async () => {
      if (!redisUp) throw new Error('connect ECONNREFUSED 10.1.2.3:6379');
      return 'PONG';
    },
  } as unknown as RedisClient;

  return { env, logger: createLogger(env), db, redis };
}
