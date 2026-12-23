import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { ErrorResponseSchema } from '../../shared/http/errors.js';
import { PaginationQuerySchema, paginatedSchema } from '../../shared/http/pagination.js';
import { CategorySchema, ProductListQuerySchema, ProductParamsSchema, ProductSchema } from './catalog.schemas.js';
import type { CatalogService } from './catalog.service.js';

export const catalogRoutes: FastifyPluginAsyncZod<{ service: CatalogService }> = async (app, { service }) => {
  app.get(
    '/categories',
    {
      schema: {
        tags: ['catalog'],
        summary: 'List categories (paginated)',
        querystring: PaginationQuerySchema,
        response: { 200: paginatedSchema(CategorySchema) },
      },
    },
    async (request) => service.listCategories(request.query),
  );

  app.get(
    '/products',
    {
      schema: {
        tags: ['catalog'],
        summary: 'Search and filter active products (paginated)',
        description: 'Prices are integer paise. `q` matches name and description by word prefix. `category` is a slug and includes its sub-categories.',
        querystring: ProductListQuerySchema,
        response: { 200: paginatedSchema(ProductSchema), 400: ErrorResponseSchema },
      },
    },
    async (request) => service.listProducts(request.query),
  );

  app.get(
    '/products/:idOrSlug',
    {
      schema: {
        tags: ['catalog'],
        summary: 'Product details with live availability',
        params: ProductParamsSchema,
        response: { 200: ProductSchema, 404: ErrorResponseSchema },
      },
    },
    async (request) => service.getProduct(request.params.idOrSlug),
  );
};
