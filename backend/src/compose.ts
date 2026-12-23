import type { FastifyInstance } from 'fastify';
import type { Env } from './config/env.js';
import { createCartModule, type CartModule } from './modules/cart/index.js';
import { createCatalogModule, type CatalogModule } from './modules/catalog/index.js';
import { createIdentityModule, type IdentityModule } from './modules/identity/index.js';
import { createInventoryModule, type InventoryModule } from './modules/inventory/index.js';
import { createAuthHooks, type AuthHooks } from './shared/auth/hooks.js';
import { AccessTokenService } from './shared/auth/jwt.js';
import type { DbPool } from './shared/db/pool.js';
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

  await app.register(identity.routes, { prefix });
  await app.register(catalog.routes, { prefix });
  await app.register(cart.routes, { prefix });

  const modules: AppModules = { auth, identity, catalog, inventory, cart };
  app.decorate('modules', modules);
  return modules;
}
