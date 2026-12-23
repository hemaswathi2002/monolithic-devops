import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { authOf, type AuthHooks } from '../../shared/auth/hooks.js';
import { ErrorResponseSchema } from '../../shared/http/errors.js';
import { paginatedSchema } from '../../shared/http/pagination.js';
import {
  CancelBodySchema,
  CheckoutBodySchema,
  CheckoutResponseSchema,
  IdempotencyHeaderSchema,
  OrderDetailSchema,
  OrderListQuerySchema,
  OrderParamsSchema,
  OrderSummarySchema,
  ReturnBodySchema,
} from './order.schemas.js';
import type { OrderService } from './order.service.js';

const bearer = [{ bearerAuth: [] }];
const E = ErrorResponseSchema;

export const orderRoutes: FastifyPluginAsyncZod<{ service: OrderService; auth: AuthHooks }> = async (app, { service, auth }) => {
  app.addHook('onSend', async (_request, reply) => {
    void reply.header('Cache-Control', 'no-store');
  });

  app.post(
    '/checkout',
    {
      onRequest: auth.authenticate,
      schema: {
        tags: ['orders'],
        summary: 'Place an order from your cart',
        description:
          'The server reads your cart, prices it from the live catalog, reserves stock for 10 minutes and creates the order and a pending payment. ' +
          'Send a unique `Idempotency-Key` per checkout attempt: a retry with the same key and the same cart returns the same order (200); ' +
          'the same key with a different cart is a 409.',
        security: bearer,
        headers: IdempotencyHeaderSchema,
        body: CheckoutBodySchema,
        response: { 200: CheckoutResponseSchema, 201: CheckoutResponseSchema, 400: E, 401: E, 409: E, 422: E },
      },
    },
    async (request, reply) => {
      const result = await service.checkout(authOf(request).userId, request.headers['idempotency-key'], request.body, { requestId: request.id });
      void reply.header('Idempotent-Replayed', String(result.replayed));
      return reply.code(result.replayed ? 200 : 201).send({ order: result.order, payment: result.payment });
    },
  );

  app.get(
    '/orders',
    {
      onRequest: auth.authenticate,
      schema: {
        tags: ['orders'],
        summary: 'My orders (paginated, newest first)',
        security: bearer,
        querystring: OrderListQuerySchema,
        response: { 200: paginatedSchema(OrderSummarySchema), 400: E, 401: E },
      },
    },
    async (request) => service.listForUser(authOf(request).userId, request.query),
  );

  app.get(
    '/orders/:id',
    {
      onRequest: auth.authenticate,
      schema: { tags: ['orders'], summary: 'Order details, status history and payment', security: bearer, params: OrderParamsSchema, response: { 200: OrderDetailSchema, 401: E, 404: E } },
    },
    async (request) => service.getOrderForUser(authOf(request).userId, request.params.id),
  );

  app.post(
    '/orders/:id/cancel',
    {
      onRequest: auth.authenticate,
      schema: {
        tags: ['orders'],
        summary: 'Cancel an order (only before it ships). A paid order is refunded and its stock returned',
        security: bearer,
        params: OrderParamsSchema,
        body: CancelBodySchema,
        response: { 200: OrderDetailSchema, 401: E, 403: E, 404: E, 409: E },
      },
    },
    async (request) => service.cancelOrder(authOf(request).userId, request.params.id, request.body.reason, { requestId: request.id }),
  );

  app.post(
    '/orders/:id/return',
    {
      onRequest: auth.authenticate,
      schema: {
        tags: ['orders'],
        summary: 'Request a return of a delivered order (within 7 days of delivery)',
        security: bearer,
        params: OrderParamsSchema,
        body: ReturnBodySchema,
        response: { 200: OrderDetailSchema, 400: E, 401: E, 403: E, 404: E, 409: E, 422: E },
      },
    },
    async (request) => service.requestReturn(authOf(request).userId, request.params.id, request.body.reason, { requestId: request.id }),
  );
};
