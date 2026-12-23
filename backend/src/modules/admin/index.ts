import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import type { CouponService } from '../cart/index.js';
import type { CatalogService } from '../catalog/index.js';
import type { InventoryService } from '../inventory/index.js';
import type { NotificationService } from '../notification/index.js';
import type { OrderService } from '../order/index.js';
import type { AuthHooks } from '../../shared/auth/hooks.js';
import type { DbPool } from '../../shared/db/pool.js';
import type { Logger } from '../../shared/logger.js';
import { AdminService } from './admin.service.js';
import { adminRoutes } from './admin.routes.js';
import { AuditRepository } from './audit.repository.js';
import { AuditService, type AuditPublicApi } from './audit.service.js';

/** Public surface of the admin module. */
export type { AuditPublicApi, AuditEntry, ActorRole } from './audit.service.js';

export interface AdminModule {
  routes: FastifyPluginAsyncZod;
  /** Audit trail, for every module that changes audited data. */
  audit: AuditPublicApi;
  auditService: AuditService;
}

/** The audit trail exists before the modules that write to it; the admin routes need those modules. */
export function createAuditModule(deps: { db: DbPool; logger: Logger }): { audit: AuditPublicApi; auditService: AuditService } {
  const auditService = new AuditService(new AuditRepository(deps.db), deps.logger);
  return { audit: auditService, auditService };
}

export function createAdminRoutes(deps: {
  auth: AuthHooks;
  auditService: AuditService;
  catalog: CatalogService;
  inventory: InventoryService;
  coupons: CouponService;
  orders: OrderService;
  notification: NotificationService;
}): FastifyPluginAsyncZod {
  const service = new AdminService({
    catalog: deps.catalog,
    inventory: deps.inventory,
    coupons: deps.coupons,
    orders: deps.orders,
    notification: deps.notification,
    audit: deps.auditService,
  });
  return async (app) => {
    await app.register(adminRoutes, { service, auth: deps.auth });
  };
}
