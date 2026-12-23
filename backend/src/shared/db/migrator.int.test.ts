import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { createTestPool, resetDatabase } from '../../../test/helpers/integration.js';
import { MigrationError, runMigrations } from './migrator.js';
import { MIGRATIONS_DIR } from './paths.js';
import { ALL_SCHEMAS } from './schemas.js';

const pool = createTestPool();

beforeEach(async () => {
  await resetDatabase(pool);
});

afterAll(async () => {
  await pool.end();
});

describe('runMigrations (real PostgreSQL)', () => {
  it('creates all eight module schemas on an empty database', async () => {
    const applied = await runMigrations(pool, { dir: MIGRATIONS_DIR });
    expect(applied).toContain('0001_create_module_schemas.sql');

    const { rows } = await pool.query<{ nspname: string }>(
      'SELECT nspname FROM pg_namespace WHERE nspname = ANY($1::text[]) ORDER BY nspname',
      [ALL_SCHEMAS],
    );
    expect(rows.map((r) => r.nspname)).toEqual([...ALL_SCHEMAS].sort());
  });

  it('is idempotent: a second run applies nothing', async () => {
    await runMigrations(pool, { dir: MIGRATIONS_DIR });
    expect(await runMigrations(pool, { dir: MIGRATIONS_DIR })).toEqual([]);
  });

  it('serialises concurrent runners with an advisory lock (each migration applied once)', async () => {
    const results = await Promise.all([
      runMigrations(pool, { dir: MIGRATIONS_DIR }),
      runMigrations(pool, { dir: MIGRATIONS_DIR }),
      runMigrations(pool, { dir: MIGRATIONS_DIR }),
    ]);
    const { rows } = await pool.query<{ count: string }>('SELECT count(*) FROM public.schema_migrations');

    expect(results.flat().length).toBe(Number(rows[0]?.count));
    expect(results.filter((r) => r.length > 0)).toHaveLength(1);
  });

  it('detects an applied migration whose file changed', async () => {
    await runMigrations(pool, { dir: MIGRATIONS_DIR });
    await pool.query("UPDATE public.schema_migrations SET checksum = 'tampered' WHERE version = '0001'");

    await expect(runMigrations(pool, { dir: MIGRATIONS_DIR })).rejects.toThrow(MigrationError);
  });

  it('provides native uuidv7() (PostgreSQL 18+), which all tables use for IDs', async () => {
    const { rows } = await pool.query<{ id: string }>('SELECT uuidv7()::text AS id');
    // Version nibble is 7.
    expect(rows[0]?.id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  });

  it('runs every session in UTC', async () => {
    const { rows } = await pool.query<{ tz: string }>("SELECT current_setting('TimeZone') AS tz");
    expect(rows[0]?.tz).toBe('UTC');
  });
});
