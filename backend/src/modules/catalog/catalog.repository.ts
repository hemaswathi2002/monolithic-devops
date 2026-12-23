import type { DbPool, Queryable } from '../../shared/db/pool.js';
import type { ProductSort } from './catalog.schemas.js';

/** Only file in this module that talks to PostgreSQL. Reads and writes the `catalog` schema only. */

export interface CategoryRow {
  id: string;
  name: string;
  slug: string;
  parentId: string | null;
}

export interface ProductRow {
  id: string;
  sku: string;
  slug: string;
  name: string;
  description: string;
  pricePaise: number;
  currency: 'INR';
  imageUrl: string | null;
  isActive: boolean;
  createdAt: Date;
  categoryId: string;
  categoryName: string;
  categorySlug: string;
}

export interface ProductFilters {
  /** Already reduced to safe `word:*` tokens joined with `&`. */
  tsQuery?: string | undefined;
  categorySlug?: string | undefined;
  minPrice?: number | undefined;
  maxPrice?: number | undefined;
  includeInactive?: boolean | undefined;
  sort: ProductSort;
}

const PRODUCT_SELECT = `
  p.id, p.sku, p.slug, p.name, p.description, p.price_paise AS "pricePaise", p.currency,
  p.image_url AS "imageUrl", p.is_active AS "isActive", p.created_at AS "createdAt",
  c.id AS "categoryId", c.name AS "categoryName", c.slug AS "categorySlug"
  FROM catalog.products p JOIN catalog.categories c ON c.id = p.category_id`;

const SORT_SQL: Record<Exclude<ProductSort, 'relevance'>, string> = {
  newest: 'p.created_at DESC, p.id DESC',
  price_asc: 'p.price_paise ASC, p.id ASC',
  price_desc: 'p.price_paise DESC, p.id ASC',
};

export class CatalogRepository {
  constructor(private readonly db: DbPool) {}

  // --- categories ------------------------------------------------------------

  async listCategories(limit: number, offset: number): Promise<{ rows: CategoryRow[]; total: number }> {
    const [list, count] = await Promise.all([
      this.db.query<CategoryRow>(
        `SELECT id, name, slug, parent_id AS "parentId" FROM catalog.categories
         WHERE deleted_at IS NULL ORDER BY parent_id NULLS FIRST, name, id LIMIT $1 OFFSET $2`,
        [limit, offset],
      ),
      this.db.query<{ total: number }>('SELECT count(*)::int AS total FROM catalog.categories WHERE deleted_at IS NULL'),
    ]);
    return { rows: list.rows, total: count.rows[0]?.total ?? 0 };
  }

  async findCategory(id: string, q: Queryable = this.db): Promise<CategoryRow | null> {
    const { rows } = await q.query<CategoryRow>(
      'SELECT id, name, slug, parent_id AS "parentId" FROM catalog.categories WHERE id = $1 AND deleted_at IS NULL',
      [id],
    );
    return rows[0] ?? null;
  }

  async insertCategory(input: { name: string; slug: string; parentId: string | null }): Promise<CategoryRow> {
    const { rows } = await this.db.query<CategoryRow>(
      `INSERT INTO catalog.categories (name, slug, parent_id) VALUES ($1, $2, $3)
       RETURNING id, name, slug, parent_id AS "parentId"`,
      [input.name, input.slug, input.parentId],
    );
    return rows[0] as CategoryRow;
  }

  async updateCategory(id: string, patch: { name?: string | undefined; parentId?: string | null | undefined }): Promise<CategoryRow | null> {
    const { rows } = await this.db.query<CategoryRow>(
      `UPDATE catalog.categories SET
         name = COALESCE($2, name),
         parent_id = CASE WHEN $3::boolean THEN $4::uuid ELSE parent_id END,
         updated_at = now()
       WHERE id = $1 AND deleted_at IS NULL RETURNING id, name, slug, parent_id AS "parentId"`,
      [id, patch.name ?? null, patch.parentId !== undefined, patch.parentId ?? null],
    );
    return rows[0] ?? null;
  }

  // --- products --------------------------------------------------------------

  async listProducts(f: ProductFilters, limit: number, offset: number): Promise<{ rows: ProductRow[]; total: number }> {
    const where: string[] = ['p.deleted_at IS NULL'];
    const params: unknown[] = [];
    const param = (value: unknown) => {
      params.push(value);
      return `$${params.length}`;
    };

    if (!f.includeInactive) where.push('p.is_active');
    if (f.tsQuery) where.push(`p.search_vector @@ to_tsquery('simple', ${param(f.tsQuery)})`);
    if (f.categorySlug) {
      // The category itself plus its direct children, so "Electronics" includes "Phones".
      where.push(
        `p.category_id IN (SELECT id FROM catalog.categories
           WHERE deleted_at IS NULL AND (slug = ${param(f.categorySlug)} OR parent_id = (SELECT id FROM catalog.categories WHERE slug = $${params.length} AND deleted_at IS NULL)))`,
      );
    }
    if (f.minPrice !== undefined) where.push(`p.price_paise >= ${param(f.minPrice)}`);
    if (f.maxPrice !== undefined) where.push(`p.price_paise <= ${param(f.maxPrice)}`);

    const whereSql = where.join(' AND ');
    let orderSql: string;
    if (f.sort === 'relevance' && f.tsQuery) {
      orderSql = `ts_rank(p.search_vector, to_tsquery('simple', $${params.indexOf(f.tsQuery) + 1})) DESC, p.id ASC`;
    } else {
      orderSql = SORT_SQL[f.sort === 'relevance' ? 'newest' : f.sort];
    }

    const countParams = [...params];
    const [list, count] = await Promise.all([
      this.db.query<ProductRow>(`SELECT ${PRODUCT_SELECT} WHERE ${whereSql} ORDER BY ${orderSql} LIMIT ${param(limit)} OFFSET ${param(offset)}`, params),
      this.db.query<{ total: number }>(
        `SELECT count(*)::int AS total FROM catalog.products p JOIN catalog.categories c ON c.id = p.category_id WHERE ${whereSql}`,
        countParams,
      ),
    ]);
    return { rows: list.rows, total: count.rows[0]?.total ?? 0 };
  }

  async findProduct(idOrSlug: { id: string } | { slug: string }, includeInactive: boolean, q: Queryable = this.db): Promise<ProductRow | null> {
    const column = 'id' in idOrSlug ? 'p.id' : 'p.slug';
    const value = 'id' in idOrSlug ? idOrSlug.id : idOrSlug.slug;
    const { rows } = await q.query<ProductRow>(
      `SELECT ${PRODUCT_SELECT} WHERE ${column} = $1 AND p.deleted_at IS NULL ${includeInactive ? '' : 'AND p.is_active'}`,
      [value],
    );
    return rows[0] ?? null;
  }

  /** Live rows straight from PostgreSQL (never cached): used to price carts and orders. */
  async findProductsByIds(ids: readonly string[]): Promise<ProductRow[]> {
    if (ids.length === 0) return [];
    const { rows } = await this.db.query<ProductRow>(`SELECT ${PRODUCT_SELECT} WHERE p.id = ANY($1::uuid[]) AND p.deleted_at IS NULL`, [ids]);
    return rows;
  }

  async lockProduct(id: string, q: Queryable): Promise<ProductRow | null> {
    const { rows } = await q.query<ProductRow>(
      `SELECT ${PRODUCT_SELECT} WHERE p.id = $1 AND p.deleted_at IS NULL FOR UPDATE OF p`,
      [id],
    );
    return rows[0] ?? null;
  }

  async insertProduct(input: {
    sku: string;
    slug: string;
    name: string;
    description: string;
    categoryId: string;
    pricePaise: number;
    imageUrl: string | null;
  }): Promise<string> {
    const { rows } = await this.db.query<{ id: string }>(
      `INSERT INTO catalog.products (sku, slug, name, description, category_id, price_paise, image_url)
       VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id`,
      [input.sku, input.slug, input.name, input.description, input.categoryId, input.pricePaise, input.imageUrl],
    );
    return (rows[0] as { id: string }).id;
  }

  async patchProduct(
    id: string,
    patch: {
      name?: string | undefined;
      description?: string | undefined;
      categoryId?: string | undefined;
      pricePaise?: number | undefined;
      imageUrl?: string | null | undefined;
      isActive?: boolean | undefined;
    },
    q: Queryable,
  ): Promise<void> {
    await q.query(
      `UPDATE catalog.products SET
         name = COALESCE($2, name),
         description = COALESCE($3, description),
         category_id = COALESCE($4, category_id),
         price_paise = COALESCE($5, price_paise),
         image_url = CASE WHEN $6::boolean THEN $7 ELSE image_url END,
         is_active = COALESCE($8, is_active),
         updated_at = now()
       WHERE id = $1 AND deleted_at IS NULL`,
      [id, patch.name ?? null, patch.description ?? null, patch.categoryId ?? null, patch.pricePaise ?? null, patch.imageUrl !== undefined, patch.imageUrl ?? null, patch.isActive ?? null],
    );
  }
}
