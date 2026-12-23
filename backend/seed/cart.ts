import { SEED_COUPONS } from './data.js';
import type { Seed } from './runner.js';

export const cartSeeds: Seed[] = [
  {
    name: 'cart:coupons',
    module: 'cart',
    run: async (tx) => {
      for (const c of SEED_COUPONS) {
        await tx.query(
          `INSERT INTO cart.coupons (code, description, discount_type, discount_value, max_discount_paise, min_order_paise, usage_limit, per_user_limit)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8) ON CONFLICT (code) DO NOTHING`,
          [c.code, c.description, c.type, c.value, c.maxDiscountPaise, c.minOrderPaise, c.usageLimit, c.perUserLimit],
        );
      }
    },
  },
];
