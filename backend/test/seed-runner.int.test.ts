import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { runSeeds, SeedError, type Seed } from '../seed/runner.js';
import { createTestPool } from './helpers/integration.js';

const pool = createTestPool();

beforeEach(async () => {
  await pool.query('DROP TABLE IF EXISTS public.seed_probe');
  await pool.query('CREATE TABLE public.seed_probe (key text PRIMARY KEY)');
});

afterAll(async () => {
  await pool.query('DROP TABLE IF EXISTS public.seed_probe');
  await pool.end();
});

const insertA: Seed = {
  name: 'probe:a',
  module: 'test',
  run: async (tx) => {
    await tx.query("INSERT INTO public.seed_probe (key) VALUES ('a') ON CONFLICT DO NOTHING");
  },
};

describe('runSeeds (real PostgreSQL)', () => {
  it('is idempotent when seeds use ON CONFLICT', async () => {
    await runSeeds(pool, [insertA]);
    await runSeeds(pool, [insertA]);
    const { rows } = await pool.query('SELECT key FROM public.seed_probe');
    expect(rows).toEqual([{ key: 'a' }]);
  });

  it('rolls back a failing seed completely and stops', async () => {
    const halfThenFail: Seed = {
      name: 'probe:fail',
      module: 'test',
      run: async (tx) => {
        await tx.query("INSERT INTO public.seed_probe (key) VALUES ('partial')");
        throw new Error('boom');
      },
    };
    const neverRuns: Seed = { ...insertA, name: 'probe:after' };

    await expect(runSeeds(pool, [halfThenFail, neverRuns])).rejects.toThrow(SeedError);
    const { rows } = await pool.query('SELECT key FROM public.seed_probe');
    expect(rows).toEqual([]);
  });

  it('rejects duplicate seed names before running anything', async () => {
    await expect(runSeeds(pool, [insertA, insertA])).rejects.toThrow(/Duplicate seed name/);
    const { rows } = await pool.query('SELECT key FROM public.seed_probe');
    expect(rows).toEqual([]);
  });
});
