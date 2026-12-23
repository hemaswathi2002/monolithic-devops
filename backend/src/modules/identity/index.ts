import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import type { AuthHooks } from '../../shared/auth/hooks.js';
import type { AccessTokenService } from '../../shared/auth/jwt.js';
import type { DbPool } from '../../shared/db/pool.js';
import type { Logger } from '../../shared/logger.js';
import type { RateLimiter } from '../../shared/redis/rate-limiter.js';
import { IdentityRepository } from './identity.repository.js';
import { identityRoutes } from './identity.routes.js';
import { IdentityService, type IdentityPublicApi } from './identity.service.js';

/**
 * Public surface of the identity module. Other modules and the app import only from here.
 * (Enforced by an ESLint rule: no deep imports into another module's files.)
 */
export type { IdentityPublicApi } from './identity.service.js';
export type { UserDto, AddressDto } from './identity.schemas.js';
export { hashPassword } from './password.js';

export interface IdentityModuleDeps {
  db: DbPool;
  tokens: AccessTokenService;
  auth: AuthHooks;
  limiter: RateLimiter;
  logger: Logger;
  refreshTtlSeconds: number;
  registerMaxPerIpPerHour: number;
  cookieSecure: boolean;
}

export interface IdentityModule {
  /** Register under the API prefix. */
  routes: FastifyPluginAsyncZod;
  /** For other modules. */
  api: IdentityPublicApi;
}

export function createIdentityModule(deps: IdentityModuleDeps): IdentityModule {
  const service = new IdentityService({
    db: deps.db,
    repo: new IdentityRepository(deps.db),
    tokens: deps.tokens,
    limiter: deps.limiter,
    refreshTtlSeconds: deps.refreshTtlSeconds,
    registerMaxPerIpPerHour: deps.registerMaxPerIpPerHour,
    logger: deps.logger,
  });

  return {
    routes: async (app) => {
      await app.register(identityRoutes, { service, auth: deps.auth, cookieSecure: deps.cookieSecure });
    },
    api: service,
  };
}
