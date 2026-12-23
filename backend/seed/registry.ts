import type { Seed } from './runner.js';

/**
 * Ordered list of development seeds. Each slice appends its own, for example:
 *   identity:demo-users -> catalog:categories -> catalog:products -> inventory:stock -> cart:coupons
 * Order matters only for readability. Seeds never use cross-schema foreign keys.
 */
export const seeds: readonly Seed[] = [];
