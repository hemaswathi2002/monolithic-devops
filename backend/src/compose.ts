import type { FastifyInstance } from 'fastify';
import type { Env } from './config/env.js';
import { createAdminRoutes, createAuditModule } from './modules/admin/index.js';
import type { AuditService } from './modules/admin/audit.service.js';
import { createCartModule, type CartModule } from './modules/cart/index.js';
import { createCatalogModule, type CatalogModule } from './modules/catalog/index.js';
import { createIdentityModule, type IdentityModule } from './modules/identity/index.js';
import { createInventoryModule, type InventoryModule } from './modules/inventory/index.js';
import { createNotificationModule, type NotificationModule } from './modules/notification/index.js';
import { createOrderModule, type OrderModule } from './modules/order/index.js';
import { createPaymentModule, type PaymentModule } from './modules/payment-sim/index.js';
import { createAuthHooks, type AuthHooks } from './shared/auth/hooks.js';
import { AccessTokenService } from './shared/auth/jwt.js';
import type { DbPool } from './shared/db/pool.js';
import { startJob } from './shared/jobs/runner.js';
import type { Logger } from './shared/logger.js';
import type { RedisClient } from './shared/redis/client.js';
import { RateLimiter } from './shared/redis/rate-limiter.js';

export interface ComposeDeps {
  env: Env;
  logger: Logger;
  db: DbPool;
  redis: RedisClient;
  /** URL prefix for every API route, e.g. /api/v1 */
  prefix: string;
}

/** Everything the rest of the process (background jobs, tests) may need from the modules. */
export interface AppModules {
  auth: AuthHooks;
  identity: IdentityModule;
  catalog: CatalogModule;
  inventory: InventoryModule;
  cart: CartModule;
  notification: NotificationModule;
  payment: PaymentModule;
  order: OrderModule;
  audit: AuditService;
}

declare module 'fastify' {
  interface FastifyInstance {
    modules: AppModules;
  }
}

/**
 * The only place that knows how modules depend on each other. Modules receive each other as
 * interfaces (never as repositories), which is what lets one be split into a service later.
 */
export async function composeModules(app: FastifyInstance, deps: ComposeDeps): Promise<AppModules> {
  const { env, logger, db, redis, prefix } = deps;

  const tokens = new AccessTokenService(env.JWT_ACCESS_SECRET, env.ACCESS_TOKEN_TTL_SECONDS);
  const auth = createAuthHooks(tokens);
  const limiter = new RateLimiter(redis, logger);

  const identity = createIdentityModule({
    db,
    tokens,
    auth,
    limiter,
    logger,
    refreshTtlSeconds: env.REFRESH_TOKEN_TTL_SECONDS,
    registerMaxPerIpPerHour: env.REGISTER_MAX_PER_IP_PER_HOUR,
    cookieSecure: env.COOKIE_SECURE ?? env.NODE_ENV === 'production',
  });
  const inventory = createInventoryModule({ db, logger });
  const catalog = createCatalogModule({ db, redis, logger, availability: (ids) => inventory.api.getAvailability(ids) });
  const cart = createCartModule({ db, auth, catalog: catalog.api, inventory: inventory.api });
  const notification = createNotificationModule({ db, logger });
  const { audit, auditService } = createAuditModule({ db, logger });

  // The simulated provider calls our own webhook endpoint over the normal HTTP pipeline.
  const payment = createPaymentModule({
    db,
    auth,
    logger,
    webhookSecret: env.PAYMENT_WEBHOOK_SECRET,
    deliverWebhook: async (rawBody, signature) => {
      const res = await app.inject({
        method: 'POST',
        url: `${prefix}/webhooks/payment`,
        headers: { 'content-type': 'application/json', 'x-signature': signature },
        payload: rawBody,
      });
      return { statusCode: res.statusCode };
    },
  });

  const order = createOrderModule({
    db,
    auth,
    logger,
    identity: identity.api,
    catalog: catalog.api,
    inventory: inventory.api,
    cart: cart.api,
    coupons: cart.coupons,
    payments: payment.api,
    notification: notification.api,
    audit,
    reservationTtlSeconds: env.RESERVATION_TTL_SECONDS,
    returnWindowDays: env.RETURN_WINDOW_DAYS,
  });
  // Payment tells the order module about confirmed results. The order module never calls payment back through a route.
  payment.service.onResult((result) => order.service.onPaymentResult(result));

  const adminRoutes = createAdminRoutes({
    auth,
    auditService,
    catalog: catalog.service,
    inventory: inventory.service,
    coupons: cart.couponService,
    orders: order.service,
    notification: notification.service,
  });

  await app.register(identity.routes, { prefix });
  await app.register(catalog.routes, { prefix });
  await app.register(cart.routes, { prefix });
  await app.register(payment.routes, { prefix });
  await app.register(order.routes, { prefix });
  await app.register(adminRoutes, { prefix });

  const modules: AppModules = { auth, identity, catalog, inventory, cart, notification, payment, order, audit: auditService };
  app.decorate('modules', modules);
  return modules;
}

/** Starts the background jobs. Returns a function that stops them all (call it on shutdown). */
export function startBackgroundJobs(modules: AppModules, deps: Pick<ComposeDeps, 'logger' | 'redis'>): () => void {
  const { logger, redis } = deps;
  const job = (name: string, intervalMs: number, run: () => Promise<unknown>) => startJob({ name, intervalMs, run, redis, logger });

  const stops = [
    // Stock held for orders nobody paid for comes back. The order module cancels first; the
    // inventory sweeper (with a 60 s grace) is the backstop.
    job('orders.expire-unpaid', 30_000, () => modules.order.service.expireStaleOrders()),
    job('inventory.expire-reservations', 30_000, () => modules.inventory.service.expireDue(60)),
    job('orders.sweep-stale-checkouts', 60_000, () => modules.order.service.sweepStaleAttempts()),
    job('notification.dispatch', 5_000, () => modules.notification.service.dispatchDue()),
    job('cart.purge-guest-carts', 60 * 60_000, () => modules.cart.service.purgeExpiredGuestCarts()),
  ];
  return () => stops.forEach((stop) => stop());
}
