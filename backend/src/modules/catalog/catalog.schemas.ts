import { z } from 'zod';
import { PaginationQuerySchema } from '../../shared/http/pagination.js';

export const PRICE_MAX_PAISE = 100_000_000; // ₹10,00,000

export const CategorySchema = z
  .object({ id: z.uuid(), name: z.string(), slug: z.string(), parentId: z.uuid().nullable() })
  .meta({ id: 'Category' });

export const ProductSchema = z
  .object({
    id: z.uuid(),
    sku: z.string(),
    slug: z.string(),
    name: z.string(),
    description: z.string(),
    /** Integer paise. Format as ₹ in the UI only. */
    pricePaise: z.int(),
    currency: z.literal('INR'),
    imageUrl: z.string().nullable(),
    isActive: z.boolean(),
    category: z.object({ id: z.uuid(), name: z.string(), slug: z.string() }),
    createdAt: z.string(),
    /** Units that can be bought right now (on hand minus reserved). */
    available: z.int(),
    inStock: z.boolean(),
  })
  .meta({ id: 'Product' });

export const SORTS = ['newest', 'price_asc', 'price_desc', 'relevance'] as const;
export type ProductSort = (typeof SORTS)[number];

export const ProductListQuerySchema = PaginationQuerySchema.extend({
  q: z.string().trim().max(100).optional(),
  category: z.string().trim().max(100).optional(),
  minPrice: z.coerce.number().int().min(0).max(PRICE_MAX_PAISE).optional(),
  maxPrice: z.coerce.number().int().min(0).max(PRICE_MAX_PAISE).optional(),
  sort: z.enum(SORTS).default('newest'),
}).refine((v) => v.minPrice === undefined || v.maxPrice === undefined || v.minPrice <= v.maxPrice, {
  message: 'minPrice must not exceed maxPrice',
  path: ['minPrice'],
});

export const ProductParamsSchema = z.object({ idOrSlug: z.string().trim().min(1).max(200) });

// --- admin inputs --------------------------------------------------------------

const Slug = z.string().trim().regex(/^[a-z0-9]+(-[a-z0-9]+)*$/, 'Use lowercase letters, numbers and hyphens');

export const CreateProductBodySchema = z.object({
  sku: z.string().trim().min(2).max(64).regex(/^[A-Za-z0-9._-]+$/, 'Letters, numbers, . _ - only'),
  name: z.string().trim().min(1).max(200),
  description: z.string().trim().max(5_000).default(''),
  categoryId: z.uuid(),
  pricePaise: z.int().min(0).max(PRICE_MAX_PAISE),
  imageUrl: z.url({ protocol: /^https?$/ }).max(500).nullish(),
  slug: Slug.max(200).optional(),
  initialStock: z.int().min(0).max(1_000_000).default(0),
});

export const UpdateProductBodySchema = z
  .object({
    name: z.string().trim().min(1).max(200),
    description: z.string().trim().max(5_000),
    categoryId: z.uuid(),
    pricePaise: z.int().min(0).max(PRICE_MAX_PAISE),
    imageUrl: z.url({ protocol: /^https?$/ }).max(500).nullable(),
    isActive: z.boolean(),
  })
  .partial()
  .refine((v) => Object.values(v).some((x) => x !== undefined), 'Provide at least one field to update');

export const CreateCategoryBodySchema = z.object({
  name: z.string().trim().min(1).max(100),
  slug: Slug.max(100).optional(),
  parentId: z.uuid().nullish(),
});
export const UpdateCategoryBodySchema = z
  .object({ name: z.string().trim().min(1).max(100), parentId: z.uuid().nullable() })
  .partial()
  .refine((v) => Object.values(v).some((x) => x !== undefined), 'Provide at least one field to update');

export type ProductDto = z.infer<typeof ProductSchema>;
export type CategoryDto = z.infer<typeof CategorySchema>;
export type ProductListQuery = z.infer<typeof ProductListQuerySchema>;
export type CreateProductBody = z.infer<typeof CreateProductBodySchema>;
export type UpdateProductBody = z.infer<typeof UpdateProductBodySchema>;
export type CreateCategoryBody = z.infer<typeof CreateCategoryBodySchema>;
export type UpdateCategoryBody = z.infer<typeof UpdateCategoryBodySchema>;
