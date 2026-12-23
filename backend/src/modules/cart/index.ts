import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import type { AuthHooks } from '../../shared/auth/hooks.js';
import type { DbPool } from '../../shared/db/pool.js';
import type { CatalogPublicApi } from '../catalog/index.js';
import type { InventoryPublicApi } from '../inventory/index.js';
import { CartRepository } from './cart.repository.js';
import { cartRoutes } from './cart.routes.js';
import { CartService, type CartPublicApi } from './cart.service.js';
import { CouponService, type CouponPublicApi } from './coupon.service.js';

/** Public surface of the cart module (cart, wishlist and coupons). */
export type { CartPublicApi, PurchasedItem } from './cart.service.js';
export type { CouponPublicApi, CouponDto, CreateCouponBody, UpdateCouponBody } from './coupon.service.js';
export { CouponSchema, CouponService, CreateCouponBodySchema, UpdateCouponBodySchema } from './coupon.service.js';
export type { CartView } from './cart.schemas.js';

export interface CartModuleDeps {
  db: DbPool;
  auth: AuthHooks;
  catalog: CatalogPublicApi;
  inventory: InventoryPublicApi;
}

export interface CartModule {
  routes: FastifyPluginAsyncZod;
  /** For the order module. */
  api: CartPublicApi;
  coupons: CouponPublicApi;
  /** Full services, for the admin module (coupon management), background jobs and tests. */
  service: CartService;
  couponService: CouponService;
}

export function createCartModule(deps: CartModuleDeps): CartModule {
  const repo = new CartRepository(deps.db);
  const couponService = new CouponService(deps.db, repo);
  const service = new CartService({ db: deps.db, repo, coupons: couponService, catalog: deps.catalog, inventory: deps.inventory });
  return {
    routes: async (app) => {
      await app.register(cartRoutes, { service, auth: deps.auth });
    },
    api: service,
    coupons: couponService,
    service,
    couponService,
  };
}
