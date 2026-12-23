import { deterministicUuid } from '../src/shared/ids.js';
import { SEED_CATEGORIES, SEED_PRODUCTS } from './data.js';
import type { Seed } from './runner.js';

/** Seeds derive IDs from slugs/SKUs, so the inventory seed needs no read access to the catalog schema. */
export const categoryId = (slug: string) => deterministicUuid(`category:${slug}`);
export const productId = (sku: string) => deterministicUuid(`product:${sku}`);

export const catalogSeeds: Seed[] = [
  {
    name: 'catalog:categories',
    module: 'catalog',
    run: async (tx) => {
      // Parents first, so child rows can reference them.
      const ordered = [...SEED_CATEGORIES].sort((a, b) => Number(Boolean(a.parent)) - Number(Boolean(b.parent)));
      for (const c of ordered) {
        await tx.query(
          `INSERT INTO catalog.categories (id, name, slug, parent_id) VALUES ($1, $2, $3, $4)
           ON CONFLICT (slug) DO NOTHING`,
          [categoryId(c.slug), c.name, c.slug, c.parent ? categoryId(c.parent) : null],
        );
      }
    },
  },
  {
    name: 'catalog:products',
    module: 'catalog',
    run: async (tx) => {
      for (const p of SEED_PRODUCTS) {
        const slug = p.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
        await tx.query(
          `INSERT INTO catalog.products (id, sku, slug, name, description, category_id, price_paise)
           VALUES ($1, $2, $3, $4, $5, $6, $7) ON CONFLICT (sku) DO NOTHING`,
          [productId(p.sku), p.sku, slug, p.name, p.description, categoryId(p.category), p.rupees * 100],
        );
      }
    },
  },
];
