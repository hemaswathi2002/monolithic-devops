import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { HealthService } from './health.service.js';

const CheckResultSchema = z.object({
  status: z.enum(['up', 'down']),
  latencyMs: z.int().nonnegative(),
});

const LiveResponseSchema = z.object({ status: z.literal('ok') });

const ReadyResponseSchema = z.object({
  status: z.enum(['ready', 'not_ready']),
  checks: z.record(z.string(), CheckResultSchema),
});

export interface HealthRoutesOptions {
  healthService: HealthService;
}

export const healthRoutes: FastifyPluginAsyncZod<HealthRoutesOptions> = async (app, { healthService }) => {
  app.get(
    '/health/live',
    {
      logLevel: 'warn', // probes hit this every few seconds; keep it out of info logs
      schema: {
        tags: ['health'],
        summary: 'Liveness probe: the process is up and serving HTTP',
        response: { 200: LiveResponseSchema },
      },
    },
    async () => ({ status: 'ok' as const }),
  );

  app.get(
    '/health/ready',
    {
      logLevel: 'warn',
      schema: {
        tags: ['health'],
        summary: 'Readiness probe: PostgreSQL and Redis are reachable',
        response: { 200: ReadyResponseSchema, 503: ReadyResponseSchema },
      },
    },
    async (_request, reply) => {
      const report = await healthService.readiness();
      return reply
        .code(report.ready ? 200 : 503)
        .send({ status: report.ready ? 'ready' : 'not_ready', checks: report.checks });
    },
  );
};
