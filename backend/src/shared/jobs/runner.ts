import { randomUUID } from 'node:crypto';
import type { Logger } from '../logger.js';
import type { RedisClient } from '../redis/client.js';

export interface JobOptions {
  name: string;
  intervalMs: number;
  run: () => Promise<unknown>;
  redis: RedisClient;
  logger: Logger;
}

const RELEASE_SCRIPT = `if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('del', KEYS[1]) else return 0 end`;

/**
 * Runs `run` every `intervalMs` in this process.
 *
 *  - Never overlaps itself in one process.
 *  - Takes a short Redis lock so that when several API instances run, one runs the job per tick
 *    (an optimisation: every job is also safe to run concurrently, because the work is claimed
 *    with row locks / SKIP LOCKED in PostgreSQL).
 *  - If Redis is down it runs anyway. Redis is only a cache and lock helper, and expiring stock
 *    must keep working during a Redis outage.
 *  - A failing run is logged and retried on the next tick. It never crashes the process.
 *
 * Returns a function that stops the job.
 */
export function startJob(options: JobOptions): () => void {
  const { name, intervalMs, run, redis, logger } = options;
  const lockKey = `job-lock:${name}`;
  const owner = randomUUID();
  let running = false;
  let stopped = false;

  const tick = async (): Promise<void> => {
    if (running || stopped) return;
    running = true;
    let locked = false;
    try {
      try {
        locked = (await redis.set(lockKey, owner, 'PX', Math.max(intervalMs * 2, 10_000), 'NX')) === 'OK';
        if (!locked) return; // another instance has this tick
      } catch {
        logger.warn({ job: name }, 'job lock unavailable, running without it');
      }
      await run();
    } catch (err) {
      logger.error({ err, job: name }, 'background job failed');
    } finally {
      running = false;
      if (locked) await redis.eval(RELEASE_SCRIPT, 1, lockKey, owner).catch(() => undefined);
    }
  };

  const timer = setInterval(() => void tick(), intervalMs);
  timer.unref();
  return () => {
    stopped = true;
    clearInterval(timer);
  };
}
