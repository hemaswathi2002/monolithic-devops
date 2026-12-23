import type { Logger } from '../logger.js';
import type { RedisClient } from './client.js';

export interface LimitState {
  blocked: boolean;
  /** Seconds until the window resets (0 when not blocked). */
  retryAfterSeconds: number;
}

/**
 * Fixed-window counters in Redis. Redis holds temporary state only.
 * Fail-open: if Redis is down, requests are allowed and a warning is logged, because the
 * rate limiter must never turn a cache outage into a login outage. Password hashing cost and
 * the database remain the backstop.
 */
export class RateLimiter {
  constructor(
    private readonly redis: RedisClient,
    private readonly logger?: Logger,
  ) {}

  /** Is `key` already at or over `limit`? Does not count this call. */
  async check(key: string, limit: number): Promise<LimitState> {
    try {
      const [count, ttl] = await Promise.all([this.redis.get(key), this.redis.ttl(key)]);
      const blocked = Number(count ?? 0) >= limit;
      return { blocked, retryAfterSeconds: blocked ? Math.max(ttl, 1) : 0 };
    } catch (err) {
      this.logger?.warn({ err }, 'rate limiter unavailable, allowing request');
      return { blocked: false, retryAfterSeconds: 0 };
    }
  }

  /** Counts one event. The window starts at the first event and is not extended by later ones. */
  async record(key: string, windowSeconds: number): Promise<void> {
    try {
      const count = await this.redis.incr(key);
      if (count === 1) await this.redis.expire(key, windowSeconds);
    } catch (err) {
      this.logger?.warn({ err }, 'rate limiter unavailable, event not counted');
    }
  }

  async reset(key: string): Promise<void> {
    try {
      await this.redis.del(key);
    } catch (err) {
      this.logger?.warn({ err }, 'rate limiter unavailable, key not reset');
    }
  }
}
