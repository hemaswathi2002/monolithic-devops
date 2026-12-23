import fastifyCookie from '@fastify/cookie';
import fastifyCors from '@fastify/cors';
import fastifyHelmet from '@fastify/helmet';
import fastifySwagger from '@fastify/swagger';
import fastifySwaggerUi from '@fastify/swagger-ui';
import Fastify, { LogController, type FastifyBaseLogger, type FastifyInstance } from 'fastify';
import {
  jsonSchemaTransform,
  jsonSchemaTransformObject,
  serializerCompiler,
  validatorCompiler,
  type ZodTypeProvider,
} from 'fastify-type-provider-zod';
import type { Env } from './config/env.js';
import { createIdentityModule } from './modules/identity/index.js';
import { healthRoutes } from './platform/health/health.routes.js';
import { createAuthHooks } from './shared/auth/hooks.js';
import { AccessTokenService } from './shared/auth/jwt.js';
import { RateLimiter } from './shared/redis/rate-limiter.js';
import { HealthService } from './platform/health/health.service.js';
import { pingDatabase, type DbPool } from './shared/db/pool.js';
import { registerErrorHandling } from './shared/http/errors.js';
import { generateRequestId, REQUEST_ID_HEADER } from './shared/http/request-id.js';
import type { Logger } from './shared/logger.js';
import { pingRedis, type RedisClient } from './shared/redis/client.js';

export const API_PREFIX = '/api/v1';

export interface AppDeps {
  env: Env;
  logger: Logger;
  db: DbPool;
  redis: RedisClient;
}

/**
 * Builds the Fastify app without starting it. Tests call this directly and use `app.inject()`.
 * Dependencies (DB pool, Redis) are created by the caller and passed in, so the app never
 * reads global state.
 */
export async function buildApp(deps: AppDeps): Promise<FastifyInstance> {
  // Upcast so the concrete pino type does not leak into Fastify's instance generics.
  const loggerInstance: FastifyBaseLogger = deps.logger;
  const app = Fastify({
    loggerInstance,
    genReqId: generateRequestId,
    logController: new LogController({ requestIdLogLabel: 'requestId' }),
    bodyLimit: 1_048_576, // 1 MiB; the API never accepts uploads
  }).withTypeProvider<ZodTypeProvider>();

  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);

  app.addHook('onRequest', async (request, reply) => {
    reply.header(REQUEST_ID_HEADER, request.id);
  });

  // The API only returns JSON. A CSP is for HTML documents, and it would block the Swagger UI
  // assets. The frontend's own CSP is configured where it is served (Phase 2 reverse proxy).
  await app.register(fastifyHelmet, { contentSecurityPolicy: false });
  await app.register(fastifyCors, {
    origin: deps.env.CORS_ORIGINS,
    credentials: true, // needed for the httpOnly refresh-token cookie (Slice 2)
    exposedHeaders: [REQUEST_ID_HEADER],
  });

  await app.register(fastifySwagger, {
    openapi: {
      openapi: '3.1.0',
      info: {
        title: 'ShopSphere API',
        description: 'Modular monolith REST API. All money values are integer paise (INR).',
        version: '0.1.0',
      },
      tags: [
        { name: 'health', description: 'Liveness and readiness probes' },
        { name: 'auth', description: 'Register, login, token refresh, logout' },
        { name: 'profile', description: 'Current user' },
        { name: 'addresses', description: 'Saved shipping addresses' },
      ],
      components: {
        securitySchemes: {
          bearerAuth: { type: 'http', scheme: 'bearer', bearerFormat: 'JWT', description: 'Access token from /auth/login' },
        },
      },
    },
    transform: jsonSchemaTransform,
    transformObject: jsonSchemaTransformObject,
  });
  await app.register(fastifySwaggerUi, { routePrefix: '/docs' });

  await app.register(fastifyCookie);
  app.decorateRequest('auth', null);

  registerErrorHandling(app);

  const accessTokens = new AccessTokenService(deps.env.JWT_ACCESS_SECRET, deps.env.ACCESS_TOKEN_TTL_SECONDS);
  const authHooks = createAuthHooks(accessTokens);
  const limiter = new RateLimiter(deps.redis, deps.logger);

  const identity = createIdentityModule({
    db: deps.db,
    tokens: accessTokens,
    auth: authHooks,
    limiter,
    logger: deps.logger,
    refreshTtlSeconds: deps.env.REFRESH_TOKEN_TTL_SECONDS,
    cookieSecure: deps.env.COOKIE_SECURE ?? deps.env.NODE_ENV === 'production',
  });
  await app.register(identity.routes, { prefix: API_PREFIX });

  const healthService = new HealthService(
    [
      { name: 'postgres', check: () => pingDatabase(deps.db) },
      { name: 'redis', check: () => pingRedis(deps.redis) },
    ],
    { logger: deps.logger },
  );
  await app.register(healthRoutes, { prefix: API_PREFIX, healthService });

  return app;
}
