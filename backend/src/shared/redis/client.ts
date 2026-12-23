import { Redis } from 'ioredis';
import type { Logger } from '../logger.js';

export type RedisClient = Redis;

/**
 * Redis holds only cache, lock and temporary state. PostgreSQL is the source of truth.
 * Commands fail fast (maxRetriesPerRequest: 1), so a Redis outage degrades features instead of
 * hanging requests. The client keeps reconnecting in the background.
 */
export function createRedis(url: string, logger?: Logger): RedisClient {
  const client = new Redis(url, {
    connectionName: 'shopsphere-backend',
    connectTimeout: 5_000,
    maxRetriesPerRequest: 1,
    retryStrategy: (attempt) => Math.min(attempt * 200, 5_000),
  });

  let lastErrorLoggedAt = 0;
  client.on('error', (err) => {
    // Avoid flooding the logs while Redis is down: at most one line every 10 seconds.
    const now = Date.now();
    if (now - lastErrorLoggedAt > 10_000) {
      lastErrorLoggedAt = now;
      logger?.warn({ err }, 'redis connection error');
    }
  });

  return client;
}

export async function pingRedis(client: RedisClient): Promise<void> {
  const reply = await client.ping();
  if (reply !== 'PONG') throw new Error(`Unexpected Redis PING reply: ${reply}`);
}
