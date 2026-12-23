import type { Env } from '../src/config/env.js';
import { cartSeeds } from './cart.js';
import { catalogSeeds } from './catalog.js';
import { identitySeeds } from './identity.js';
import { inventorySeeds } from './inventory.js';
import type { Seed } from './runner.js';

/**
 * Ordered list of development seeds. Each slice appends its own.
 * Seeds never use cross-schema foreign keys or reads: IDs are derived deterministically.
 */
export function buildSeeds(env: Env): Seed[] {
  return [...identitySeeds(env), ...catalogSeeds, ...inventorySeeds, ...cartSeeds];
}
