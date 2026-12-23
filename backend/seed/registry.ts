import type { Env } from '../src/config/env.js';
import { identitySeeds } from './identity.js';
import type { Seed } from './runner.js';

/**
 * Ordered list of development seeds. Each slice appends its own, for example:
 *   identity:demo-users -> catalog:categories -> catalog:products -> inventory:stock -> cart:coupons
 * Seeds never use cross-schema foreign keys.
 */
export function buildSeeds(env: Env): Seed[] {
  return [...identitySeeds(env)];
}
