import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import type { AuditPublicApi } from '../admin/index.js';
import type { CartPublicApi, CouponPublicApi } from '../cart/index.js';
import type { CatalogPublicApi } from '../catalog/index.js';
import type { IdentityPublicApi } from '../identity/index.js';
import type { InventoryPublicApi } from '../inventory/index.js';
import type { NotificationPublicApi } from '../notification/index.js';
import type { PaymentPublicApi } from '../payment-sim/index.js';
import type { AuthHooks } from '../../shared/auth/hooks.js';
import type { DbPool } from '../../shared/db/pool.js';
import type { Logger } from '../../shared/logger.js';
import { OrderRepository } from './order.repository.js';
import { orderRoutes } from './order.routes.js';
import { OrderService } from './order.service.js';

/** Public surface of the order module. */
export type { OrderDetail, OrderSummary, AdminStatusBody } from './order.schemas.js';
export { AdminOrderListQuerySchema, AdminStatusBodySchema, OrderDetailSchema, OrderParamsSchema, OrderSummarySchema } from './order.schemas.js';
export { ORDER_STATUSES } from './order.state.js';
export type { OrderStatus } from './order.state.js';
export { OrderService } from './order.service.js';

export interface OrderModuleDeps {
  db: DbPool;
  auth: AuthHooks;
  logger: Logger;
  identity: IdentityPublicApi;
  catalog: CatalogPublicApi;
  inventory: InventoryPublicApi;
  cart: CartPublicApi;
  coupons: CouponPublicApi;
  payments: PaymentPublicApi;
  notification: NotificationPublicApi;
  audit: AuditPublicApi;
  reservationTtlSeconds: number;
  returnWindowDays: number;
}

export interface OrderModule {
  routes: FastifyPluginAsyncZod;
  /** Full service: admin operations, payment results and background jobs. */
  service: OrderService;
}

export function createOrderModule(deps: OrderModuleDeps): OrderModule {
  const service = new OrderService({
    db: deps.db,
    repo: new OrderRepository(deps.db),
    identity: deps.identity,
    catalog: deps.catalog,
    inventory: deps.inventory,
    cart: deps.cart,
    coupons: deps.coupons,
    payments: deps.payments,
    notification: deps.notification,
    audit: deps.audit,
    logger: deps.logger,
    reservationTtlSeconds: deps.reservationTtlSeconds,
    returnWindowDays: deps.returnWindowDays,
  });
  return {
    routes: async (app) => {
      await app.register(orderRoutes, { service, auth: deps.auth });
    },
    service,
  };
}
