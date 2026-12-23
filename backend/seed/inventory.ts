import { productId } from './catalog.js';
import { SEED_PRODUCTS } from './data.js';
import type { Seed } from './runner.js';

export const inventorySeeds: Seed[] = [
  {
    name: 'inventory:stock',
    module: 'inventory',
    run: async (tx) => {
      for (const p of SEED_PRODUCTS) {
        // DO NOTHING: re-seeding must never reset stock that orders have already changed.
        await tx.query(
          'INSERT INTO inventory.stock (product_id, on_hand) VALUES ($1, $2) ON CONFLICT (product_id) DO NOTHING',
          [productId(p.sku), p.stock],
        );
      }
    },
  },
];
