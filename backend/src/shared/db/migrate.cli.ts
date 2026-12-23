import { loadEnv } from '../../config/env.js';
import { createLogger } from '../logger.js';
import { runMigrations } from './migrator.js';
import { MIGRATIONS_DIR } from './paths.js';
import { createPool } from './pool.js';

const env = loadEnv();
const logger = createLogger(env, 'shopsphere-migrate');
const pool = createPool({
  connectionString: env.DATABASE_URL,
  max: 1,
  logger,
  applicationName: 'shopsphere-migrate',
});

try {
  const applied = await runMigrations(pool, { dir: MIGRATIONS_DIR, logger });
  logger.info({ count: applied.length }, applied.length ? 'migrations complete' : 'database is up to date');
} catch (err) {
  logger.error({ err }, 'migration failed');
  process.exitCode = 1;
} finally {
  await pool.end();
}
