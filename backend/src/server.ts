import { buildApp } from './app.js';
import { startBackgroundJobs } from './compose.js';
import { loadEnv } from './config/env.js';
import { createPool } from './shared/db/pool.js';
import { createLogger } from './shared/logger.js';
import { createRedis } from './shared/redis/client.js';

const env = loadEnv();
const logger = createLogger(env);
const db = createPool({ connectionString: env.DATABASE_URL, max: env.DATABASE_POOL_MAX, logger });
const redis = createRedis(env.REDIS_URL, logger);
const app = await buildApp({ env, logger, db, redis });
// Reservation expiry, notification dispatch, cleanup. Safe to run on several instances at once.
const stopJobs = env.JOBS_ENABLED ? startBackgroundJobs(app.modules, { logger, redis }) : () => undefined;

/**
 * Graceful shutdown (SIGTERM comes from `docker compose stop` and later from Kubernetes):
 * stop accepting requests, let in-flight requests finish, then close the pools.
 */
let shuttingDown = false;
async function shutdown(signal: NodeJS.Signals): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  logger.info({ signal }, 'shutting down');
  const forceExit = setTimeout(() => {
    logger.error('graceful shutdown timed out, forcing exit');
    process.exit(1);
  }, 10_000);
  forceExit.unref();
  try {
    stopJobs();
    await app.close();
    await Promise.allSettled([db.end(), redis.quit()]);
    logger.info('shutdown complete');
  } catch (err) {
    logger.error({ err }, 'error during shutdown');
    process.exitCode = 1;
  }
}

process.once('SIGTERM', (signal) => void shutdown(signal));
process.once('SIGINT', (signal) => void shutdown(signal));

try {
  await app.listen({ host: env.HOST, port: env.PORT });
} catch (err) {
  logger.fatal({ err }, 'failed to start server');
  await Promise.allSettled([db.end(), redis.quit()]);
  process.exit(1);
}
