import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import type { DbPool } from '../../shared/db/pool.js';
import type { Logger } from '../../shared/logger.js';
import { Cache } from '../../shared/redis/cache.js';
import type { RedisClient } from '../../shared/redis/client.js';
import { CatalogRepository } from './catalog.repository.js';
import { catalogRoutes } from './catalog.routes.js';
import { CatalogService, type AvailabilityProvider, type CatalogPublicApi } from './catalog.service.js';

/** Public surface of the catalog module. */
export type { CatalogPublicApi, ProductSnapshot, AvailabilityProvider } from './catalog.service.js';
export type { ProductDto, CategoryDto, CreateProductBody, UpdateProductBody, CreateCategoryBody, UpdateCategoryBody, ProductListQuery } from './catalog.schemas.js';
export { ProductListQuerySchema, CreateProductBodySchema, UpdateProductBodySchema, CreateCategoryBodySchema, UpdateCategoryBodySchema, ProductSchema, CategorySchema } from './catalog.schemas.js';
export { CatalogService } from './catalog.service.js';

export interface CatalogModuleDeps {
  db: DbPool;
  redis: RedisClient;
  logger: Logger;
  availability: AvailabilityProvider;
}

export interface CatalogModule {
  routes: FastifyPluginAsyncZod;
  /** Read API for other modules. */
  api: CatalogPublicApi;
  /** Full service, for the admin module (writes) and tests. */
  service: CatalogService;
}

export function createCatalogModule(deps: CatalogModuleDeps): CatalogModule {
  const service = new CatalogService({
    db: deps.db,
    repo: new CatalogRepository(deps.db),
    cache: new Cache(deps.redis, 'catalog', deps.logger),
    availability: deps.availability,
  });
  return {
    routes: async (app) => {
      await app.register(catalogRoutes, { service });
    },
    api: service,
    service,
  };
}
