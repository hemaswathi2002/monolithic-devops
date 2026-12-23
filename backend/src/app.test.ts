import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { afterEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { fakeDeps } from '../test/helpers/fakes.js';
import { buildApp } from './app.js';
import { AppError } from './shared/http/errors.js';

let app: FastifyInstance | undefined;

afterEach(async () => {
  await app?.close();
  app = undefined;
});

describe('health endpoints', () => {
  it('GET /api/v1/health/live returns 200 without touching dependencies', async () => {
    app = await buildApp(fakeDeps({ dbUp: false, redisUp: false }));
    const res = await app.inject({ method: 'GET', url: '/api/v1/health/live' });

    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ status: 'ok' });
  });

  it('GET /api/v1/health/ready returns 200 when PostgreSQL and Redis are up', async () => {
    app = await buildApp(fakeDeps());
    const res = await app.inject({ method: 'GET', url: '/api/v1/health/ready' });

    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({
      status: 'ready',
      checks: { postgres: { status: 'up' }, redis: { status: 'up' } },
    });
  });

  it('GET /api/v1/health/ready returns 503 and names the failed dependency without leaking details', async () => {
    app = await buildApp(fakeDeps({ redisUp: false }));
    const res = await app.inject({ method: 'GET', url: '/api/v1/health/ready' });

    expect(res.statusCode).toBe(503);
    expect(res.json()).toMatchObject({
      status: 'not_ready',
      checks: { postgres: { status: 'up' }, redis: { status: 'down' } },
    });
    expect(res.body).not.toContain('10.1.2.3');
  });
});

describe('request id', () => {
  it('generates an X-Request-Id when none is sent', async () => {
    app = await buildApp(fakeDeps());
    const res = await app.inject({ method: 'GET', url: '/api/v1/health/live' });
    expect(res.headers['x-request-id']).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('propagates a well-formed incoming X-Request-Id', async () => {
    app = await buildApp(fakeDeps());
    const res = await app.inject({
      method: 'GET',
      url: '/api/v1/health/live',
      headers: { 'x-request-id': 'frontend-abc-12345' },
    });
    expect(res.headers['x-request-id']).toBe('frontend-abc-12345');
  });

  it('replaces a malformed X-Request-Id (log-injection defence)', async () => {
    app = await buildApp(fakeDeps());
    const res = await app.inject({
      method: 'GET',
      url: '/api/v1/health/live',
      headers: { 'x-request-id': 'bad id\nwith newline' },
    });
    expect(res.headers['x-request-id']).not.toContain('bad id');
  });
});

describe('error format', () => {
  async function appWithTestRoutes(): Promise<FastifyInstance> {
    const instance = await buildApp(fakeDeps());
    const typed = instance.withTypeProvider<ZodTypeProvider>();
    typed.get(
      '/test/validate',
      { schema: { querystring: z.object({ qty: z.coerce.number().int().min(1) }) } },
      async (req) => ({ qty: req.query.qty }),
    );
    typed.get('/test/app-error', async () => {
      throw new AppError(409, 'CONFLICT', 'Already exists');
    });
    typed.get('/test/crash', async () => {
      throw new Error('db password=hunter2 leaked in message');
    });
    return instance;
  }

  it('returns 404 NOT_FOUND in the standard shape for unknown routes', async () => {
    app = await buildApp(fakeDeps());
    const res = await app.inject({ method: 'GET', url: '/api/v1/nope' });

    expect(res.statusCode).toBe(404);
    expect(res.json()).toMatchObject({ error: { code: 'NOT_FOUND', requestId: res.headers['x-request-id'] } });
  });

  it('returns 400 VALIDATION_ERROR with field details for invalid input', async () => {
    app = await appWithTestRoutes();
    const res = await app.inject({ method: 'GET', url: '/test/validate?qty=0' });

    expect(res.statusCode).toBe(400);
    const body = res.json();
    expect(body.error.code).toBe('VALIDATION_ERROR');
    expect(body.error.details[0].path).toContain('qty');
  });

  it('maps AppError to its status and code', async () => {
    app = await appWithTestRoutes();
    const res = await app.inject({ method: 'GET', url: '/test/app-error' });

    expect(res.statusCode).toBe(409);
    expect(res.json()).toMatchObject({ error: { code: 'CONFLICT', message: 'Already exists' } });
  });

  it('hides internal error messages behind a generic 500', async () => {
    app = await appWithTestRoutes();
    const res = await app.inject({ method: 'GET', url: '/test/crash' });

    expect(res.statusCode).toBe(500);
    expect(res.json()).toMatchObject({ error: { code: 'INTERNAL_ERROR', message: 'Internal server error' } });
    expect(res.body).not.toContain('hunter2');
  });
});

describe('OpenAPI', () => {
  it('serves an OpenAPI 3.1 document that includes the health routes', async () => {
    app = await buildApp(fakeDeps());
    const res = await app.inject({ method: 'GET', url: '/docs/json' });

    expect(res.statusCode).toBe(200);
    const spec = res.json();
    expect(spec.openapi).toBe('3.1.0');
    expect(Object.keys(spec.paths)).toEqual(
      expect.arrayContaining(['/api/v1/health/live', '/api/v1/health/ready']),
    );
  });
});
