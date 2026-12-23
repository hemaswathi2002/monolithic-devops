import { createHash } from 'node:crypto';
import type { DbPool } from '../../shared/db/pool.js';
import { withTransaction } from '../../shared/db/transaction.js';
import { AppError } from '../../shared/http/errors.js';
import { buildPage, toLimitOffset, type Page, type PaginationQuery } from '../../shared/http/pagination.js';
import type { Cache } from '../../shared/redis/cache.js';
import type { CatalogRepository, CategoryRow, ProductRow } from './catalog.repository.js';
import type {
  CategoryDto,
  CreateCategoryBody,
  CreateProductBody,
  ProductDto,
  ProductListQuery,
  UpdateCategoryBody,
  UpdateProductBody,
} from './catalog.schemas.js';

/** Live product data other modules may use (prices come from here, never from the client). */
export interface ProductSnapshot {
  id: string;
  sku: string;
  slug: string;
  name: string;
  pricePaise: number;
  imageUrl: string | null;
  isActive: boolean;
}

export interface CatalogPublicApi {
  /** Live rows from PostgreSQL, never cached. Unknown ids are simply absent. */
  getProductsByIds(ids: readonly string[]): Promise<ProductSnapshot[]>;
}

/** How many units can be bought right now, per product id. Provided by the inventory module. */
export type AvailabilityProvider = (productIds: readonly string[]) => Promise<Map<string, number>>;

/** Product as stored, before availability is merged in. */
type StoredProduct = Omit<ProductDto, 'available' | 'inStock'>;

export interface CatalogServiceDeps {
  db: DbPool;
  repo: CatalogRepository;
  cache: Cache;
  availability: AvailabilityProvider;
}

const LIST_TTL_SECONDS = 60;
const DETAIL_TTL_SECONDS = 120;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function slugify(text: string): string {
  return text
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80);
}

/** Turns free text into a safe prefix tsquery ("runn shoe" -> "runn:* & shoe:*"). Null if nothing searchable. */
export function toTsQuery(text: string | undefined): string | null | undefined {
  if (text === undefined || text.trim() === '') return undefined;
  // \p{M} keeps combining marks (Devanagari vowel signs etc.) attached to their word.
  const words = text.toLowerCase().match(/[\p{L}\p{M}\p{N}]+/gu)?.slice(0, 8);
  return words && words.length > 0 ? words.map((w) => `${w}:*`).join(' & ') : null;
}

function isUniqueViolation(err: unknown, constraint: string): boolean {
  return typeof err === 'object' && err !== null && (err as { code?: string }).code === '23505' && (err as { constraint?: string }).constraint === constraint;
}

function toStored(row: ProductRow): StoredProduct {
  return {
    id: row.id,
    sku: row.sku,
    slug: row.slug,
    name: row.name,
    description: row.description,
    pricePaise: row.pricePaise,
    currency: row.currency,
    imageUrl: row.imageUrl,
    isActive: row.isActive,
    category: { id: row.categoryId, name: row.categoryName, slug: row.categorySlug },
    createdAt: new Date(row.createdAt).toISOString(),
  };
}

const toCategoryDto = (row: CategoryRow): CategoryDto => ({ id: row.id, name: row.name, slug: row.slug, parentId: row.parentId });

export class CatalogService implements CatalogPublicApi {
  constructor(private readonly deps: CatalogServiceDeps) {}

  // --- public reads ----------------------------------------------------------

  async listCategories(query: PaginationQuery): Promise<Page<CategoryDto>> {
    const { limit, offset } = toLimitOffset(query);
    const { rows, total } = await this.deps.cache.getOrLoad(`categories:${query.page}:${query.pageSize}`, LIST_TTL_SECONDS, () =>
      this.deps.repo.listCategories(limit, offset),
    );
    return buildPage(rows.map(toCategoryDto), total, query);
  }

  async listProducts(query: ProductListQuery, options: { includeInactive?: boolean } = {}): Promise<Page<ProductDto>> {
    const tsQuery = toTsQuery(query.q);
    if (tsQuery === null) return buildPage([], 0, query); // text given, but nothing searchable in it

    const filters = {
      tsQuery,
      categorySlug: query.category,
      minPrice: query.minPrice,
      maxPrice: query.maxPrice,
      includeInactive: options.includeInactive,
      sort: query.sort,
    };
    const { limit, offset } = toLimitOffset(query);
    const cacheKey = `list:${createHash('sha1').update(JSON.stringify([filters, limit, offset])).digest('hex')}`;

    // Product data is cached. Availability changes with every order, so it is always read live.
    const cached = await this.deps.cache.getOrLoad(cacheKey, LIST_TTL_SECONDS, async () => {
      const { rows, total } = await this.deps.repo.listProducts(filters, limit, offset);
      return { items: rows.map(toStored), total };
    });
    const items = await this.withAvailability(cached.items);
    return buildPage(items, cached.total, query);
  }

  async getProduct(idOrSlug: string, options: { includeInactive?: boolean } = {}): Promise<ProductDto> {
    const include = options.includeInactive === true;
    const stored = await this.deps.cache.getOrLoad(`product:${include}:${idOrSlug}`, DETAIL_TTL_SECONDS, async () => {
      const row = await this.deps.repo.findProduct(UUID.test(idOrSlug) ? { id: idOrSlug } : { slug: idOrSlug }, include);
      return row ? toStored(row) : null;
    });
    if (!stored) throw new AppError(404, 'PRODUCT_NOT_FOUND', 'Product not found');
    const [item] = await this.withAvailability([stored]);
    return item as ProductDto;
  }

  async getProductsByIds(ids: readonly string[]): Promise<ProductSnapshot[]> {
    const rows = await this.deps.repo.findProductsByIds(ids);
    return rows.map((r) => ({ id: r.id, sku: r.sku, slug: r.slug, name: r.name, pricePaise: r.pricePaise, imageUrl: r.imageUrl, isActive: r.isActive }));
  }

  // --- admin writes (called by the admin module, which records the audit trail) ----

  async createCategory(input: CreateCategoryBody): Promise<CategoryDto> {
    if (input.parentId && !(await this.deps.repo.findCategory(input.parentId))) {
      throw new AppError(422, 'PARENT_CATEGORY_NOT_FOUND', 'Parent category not found');
    }
    try {
      const row = await this.deps.repo.insertCategory({ name: input.name, slug: input.slug ?? slugify(input.name), parentId: input.parentId ?? null });
      await this.deps.cache.invalidateAll();
      return toCategoryDto(row);
    } catch (err) {
      if (isUniqueViolation(err, 'categories_slug_key')) throw new AppError(409, 'SLUG_TAKEN', 'A category with this slug already exists');
      throw err;
    }
  }

  async updateCategory(id: string, input: UpdateCategoryBody): Promise<{ before: CategoryDto; after: CategoryDto }> {
    const before = await this.deps.repo.findCategory(id);
    if (!before) throw new AppError(404, 'CATEGORY_NOT_FOUND', 'Category not found');
    if (input.parentId === id) throw new AppError(422, 'INVALID_PARENT', 'A category cannot be its own parent');
    if (input.parentId && !(await this.deps.repo.findCategory(input.parentId))) {
      throw new AppError(422, 'PARENT_CATEGORY_NOT_FOUND', 'Parent category not found');
    }
    const after = await this.deps.repo.updateCategory(id, input);
    await this.deps.cache.invalidateAll();
    return { before: toCategoryDto(before), after: toCategoryDto(after ?? before) };
  }

  async createProduct(input: CreateProductBody): Promise<ProductDto> {
    if (!(await this.deps.repo.findCategory(input.categoryId))) {
      throw new AppError(422, 'CATEGORY_NOT_FOUND', 'Category not found');
    }
    let id: string;
    try {
      id = await this.deps.repo.insertProduct({
        sku: input.sku,
        slug: input.slug ?? (slugify(input.name) || slugify(input.sku)),
        name: input.name,
        description: input.description,
        categoryId: input.categoryId,
        pricePaise: input.pricePaise,
        imageUrl: input.imageUrl ?? null,
      });
    } catch (err) {
      if (isUniqueViolation(err, 'products_sku_key')) throw new AppError(409, 'SKU_TAKEN', 'A product with this SKU already exists');
      if (isUniqueViolation(err, 'products_slug_key')) throw new AppError(409, 'SLUG_TAKEN', 'A product with this slug already exists');
      throw err;
    }
    await this.deps.cache.invalidateAll();
    return this.getProductUncached(id);
  }

  /** Returns before/after so the admin module can write an audit entry (price changes must be audited). */
  async updateProduct(id: string, input: UpdateProductBody): Promise<{ before: ProductDto; after: ProductDto }> {
    if (input.categoryId && !(await this.deps.repo.findCategory(input.categoryId))) {
      throw new AppError(422, 'CATEGORY_NOT_FOUND', 'Category not found');
    }
    const before = await withTransaction(this.deps.db, async (tx) => {
      const locked = await this.deps.repo.lockProduct(id, tx);
      if (!locked) throw new AppError(404, 'PRODUCT_NOT_FOUND', 'Product not found');
      await this.deps.repo.patchProduct(id, input, tx);
      return locked;
    });
    await this.deps.cache.invalidateAll();
    return { before: { ...toStored(before), available: 0, inStock: false }, after: await this.getProductUncached(id) };
  }

  async getProductUncached(id: string): Promise<ProductDto> {
    const row = await this.deps.repo.findProduct({ id }, true);
    if (!row) throw new AppError(404, 'PRODUCT_NOT_FOUND', 'Product not found');
    const [item] = await this.withAvailability([toStored(row)]);
    return item as ProductDto;
  }

  private async withAvailability(items: StoredProduct[]): Promise<ProductDto[]> {
    const available = await this.deps.availability(items.map((i) => i.id));
    return items.map((item) => {
      const qty = available.get(item.id) ?? 0;
      return { ...item, available: qty, inStock: qty > 0 };
    });
  }
}
