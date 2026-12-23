import { loadEnv } from '../src/config/env.js';
import { createPool } from '../src/shared/db/pool.js';
import { createLogger } from '../src/shared/logger.js';
import { buildSeeds } from './registry.js';
import { runSeeds } from './runner.js';

const env = loadEnv();
const logger = createLogger(env, 'shopsphere-seed');

if (env.NODE_ENV === 'production') {
  logger.error('refusing to run development seeds with NODE_ENV=production');
  process.exit(1);
}

const pool = createPool({ connectionString: env.DATABASE_URL, max: 1, logger, applicationName: 'shopsphere-seed' });

try {
  const completed = await runSeeds(pool, buildSeeds(env), logger);
  logger.info({ count: completed.length }, 'seeding complete');
} catch (err) {
  logger.error({ err }, 'seeding failed');
  process.exitCode = 1;
} finally {
  await pool.end();
}
