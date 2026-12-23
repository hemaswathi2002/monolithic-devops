import type { Logger } from '../logger.js';
import type { RedisClient } from './client.js';

/**
 * Cache-aside over Redis. Redis is only a cache: every failure falls back to the loader (PostgreSQL),
 * so a Redis outage makes things slower, never wrong or unavailable.
 *
 * Invalidation uses a per-namespace version number baked into every key. Bumping it makes all old
 * entries unreachable at once (they expire by TTL), with no key scanning.
 */
export class Cache {
  constructor(
    private readonly redis: RedisClient,
    private readonly namespace: string,
    private readonly logger?: Logger,
  ) {}

  private async version(): Promise<string> {
    try {
      // Missing means 0, so the first INCR (-> 1) really changes the version.
      return (await this.redis.get(`${this.namespace}:version`)) ?? '0';
    } catch {
      return 'x';
    }
  }

  async getOrLoad<T>(key: string, ttlSeconds: number, loader: () => Promise<T>): Promise<T> {
    let fullKey: string | null = null;
    try {
      fullKey = `${this.namespace}:v${await this.version()}:${key}`;
      const hit = await this.redis.get(fullKey);
      if (hit !== null) return JSON.parse(hit) as T;
    } catch (err) {
      this.logger?.warn({ err }, 'cache read failed, loading from database');
    }

    const value = await loader();
    if (fullKey) {
      try {
        await this.redis.set(fullKey, JSON.stringify(value), 'EX', ttlSeconds);
      } catch (err) {
        this.logger?.warn({ err }, 'cache write failed');
      }
    }
    return value;
  }

  /** Makes every cached entry in this namespace stale. */
  async invalidateAll(): Promise<void> {
    try {
      await this.redis.incr(`${this.namespace}:version`);
    } catch (err) {
      this.logger?.warn({ err }, 'cache invalidation failed');
    }
  }
}
