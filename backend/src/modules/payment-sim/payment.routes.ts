import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { authOf, type AuthHooks } from '../../shared/auth/hooks.js';
import { ErrorResponseSchema } from '../../shared/http/errors.js';
import { PaymentSchema, SIGNATURE_HEADER, type PaymentService } from './payment.service.js';

const bearer = [{ bearerAuth: [] }];
const IdParams = z.object({ id: z.uuid() });

export const paymentRoutes: FastifyPluginAsyncZod<{ service: PaymentService; auth: AuthHooks }> = async (app, { service, auth }) => {
  app.addHook('onSend', async (_request, reply) => {
    void reply.header('Cache-Control', 'no-store');
  });

  app.get(
    '/payments/:id',
    {
      onRequest: auth.authenticate,
      schema: {
        tags: ['payments'],
        summary: 'Payment status (owner only)',
        security: bearer,
        params: IdParams,
        response: { 200: PaymentSchema, 401: ErrorResponseSchema, 404: ErrorResponseSchema },
      },
    },
    async (request) => service.getForUser(authOf(request).userId, request.params.id),
  );

  app.post(
    '/payment-sim/payments/:id/simulate',
    {
      onRequest: auth.authenticate,
      schema: {
        tags: ['payments'],
        summary: 'Simulated payment page: choose an outcome',
        description: 'Makes the simulated provider call our signed webhook. This endpoint never marks an order paid by itself.',
        security: bearer,
        params: IdParams,
        body: z.object({ outcome: z.enum(['succeeded', 'failed']) }),
        response: { 200: PaymentSchema, 401: ErrorResponseSchema, 404: ErrorResponseSchema, 409: ErrorResponseSchema, 502: ErrorResponseSchema },
      },
    },
    async (request) => service.simulate(authOf(request).userId, request.params.id, request.body.outcome),
  );
};

/**
 * Provider callback. It needs the exact raw bytes of the body to check the HMAC, so this plugin
 * (and only this plugin) parses JSON as a string. Fastify's plugin encapsulation keeps that parser
 * away from every other route.
 */
export const webhookRoutes: FastifyPluginAsyncZod<{ service: PaymentService }> = async (app, { service }) => {
  app.addContentTypeParser('application/json', { parseAs: 'string' }, (_request, body, done) => done(null, body));

  app.post(
    '/webhooks/payment',
    {
      schema: {
        tags: ['payments'],
        summary: 'Payment provider webhook (HMAC-SHA256 signed, no JWT)',
        description: `Header \`${SIGNATURE_HEADER}: sha256=<hex hmac of the raw body>\`. Events are idempotent by \`id\`.`,
        response: {
          200: z.object({ status: z.enum(['applied', 'duplicate', 'ignored']) }),
          400: ErrorResponseSchema,
          401: ErrorResponseSchema,
          404: ErrorResponseSchema,
          422: ErrorResponseSchema,
        },
      },
    },
    async (request) => {
      const raw = typeof request.body === 'string' ? request.body : '';
      const signature = request.headers[SIGNATURE_HEADER];
      return service.handleWebhook(raw, typeof signature === 'string' ? signature : undefined);
    },
  );
};
