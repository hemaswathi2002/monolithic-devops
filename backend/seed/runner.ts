import type { DbClient, DbPool } from '../src/shared/db/pool.js';
import { withTransaction } from '../src/shared/db/transaction.js';
import type { Logger } from '../src/shared/logger.js';

/**
 * A development seed. Rules:
 *  - Idempotent: running it twice must not duplicate data (use ON CONFLICT ... DO NOTHING/UPDATE
 *    on natural keys such as email, sku or slug).
 *  - Writes only to the schema of the module named in `module`.
 *  - Contains no real customer data or real secrets. Demo passwords come from env.
 */
export interface Seed {
  /** Unique, human-readable name, for example "catalog:categories". */
  name: string;
  /** Owning module; documents which schema this seed is allowed to touch. */
  module: string;
  run(tx: DbClient): Promise<void>;
}

export class SeedError extends Error {
  override readonly name = 'SeedError';
}

/** Runs seeds in order, each in its own transaction, so a failing seed leaves no partial data. */
export async function runSeeds(pool: DbPool, seeds: readonly Seed[], logger?: Logger): Promise<string[]> {
  const names = new Set<string>();
  for (const seed of seeds) {
    if (names.has(seed.name)) throw new SeedError(`Duplicate seed name "${seed.name}"`);
    names.add(seed.name);
  }

  const completed: string[] = [];
  for (const seed of seeds) {
    try {
      await withTransaction(pool, (tx) => seed.run(tx));
    } catch (err) {
      throw new SeedError(`Seed "${seed.name}" failed: ${(err as Error).message}`, { cause: err });
    }
    logger?.info({ seed: seed.name, module: seed.module }, 'seed applied');
    completed.push(seed.name);
  }
  return completed;
}
