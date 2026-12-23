import type { FastifyRequest } from 'fastify';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import {
  CategorySchema,
  CreateCategoryBodySchema,
  CreateProductBodySchema,
  ProductListQuerySchema,
  ProductSchema,
  UpdateCategoryBodySchema,
  UpdateProductBodySchema,
} from '../catalog/index.js';
import { CouponSchema, CreateCouponBodySchema, UpdateCouponBodySchema } from '../cart/index.js';
import { OutboxItemSchema } from '../notification/index.js';
import { AdminOrderListQuerySchema, AdminStatusBodySchema, OrderDetailSchema, OrderParamsSchema, OrderSummarySchema } from '../order/index.js';
import { authOf, type AuthHooks } from '../../shared/auth/hooks.js';
import { ErrorResponseSchema } from '../../shared/http/errors.js';
import { PaginationQuerySchema, paginatedSchema } from '../../shared/http/pagination.js';
import { AdjustStockBodySchema, StockItemSchema, type AdminActor, type AdminService } from './admin.service.js';
import { AuditLogSchema, AuditQuerySchema } from './audit.service.js';

const bearer = [{ bearerAuth: [] }];
const E = ErrorResponseSchema;
const Id = z.object({ id: z.uuid() });

const actorOf = (request: FastifyRequest): AdminActor => ({ id: authOf(request).userId, requestId: request.id });

export const adminRoutes: FastifyPluginAsyncZod<{ service: AdminService; auth: AuthHooks }> = async (app, { service, auth }) => {
  // Every route in this plugin is admin-only. The check runs before the body is read or validated.
  app.addHook('onRequest', auth.requireRole('admin'));
  app.addHook('onSend', async (_request, reply) => {
    void reply.header('Cache-Control', 'no-store');
  });
  const base = { security: bearer } as const;

  // --- products & categories ---------------------------------------------------------

  app.get('/admin/products', {
    schema: { ...base, tags: ['admin'], summary: 'List products including inactive ones', querystring: ProductListQuerySchema, response: { 200: paginatedSchema(ProductSchema), 400: E, 401: E, 403: E } },
  }, async (request) => service.listProducts(request.query));

  app.post('/admin/products', {
    schema: { ...base, tags: ['admin'], summary: 'Create a product (with opening stock)', body: CreateProductBodySchema, response: { 201: ProductSchema, 400: E, 401: E, 403: E, 409: E, 422: E } },
  }, async (request, reply) => reply.code(201).send(await service.createProduct(request.body, actorOf(request))));

  app.patch('/admin/products/:id', {
    schema: { ...base, tags: ['admin'], summary: 'Update a product (price changes are audited)', params: Id, body: UpdateProductBodySchema, response: { 200: ProductSchema, 400: E, 401: E, 403: E, 404: E, 422: E } },
  }, async (request) => service.updateProduct(request.params.id, request.body, actorOf(request)));

  app.post('/admin/categories', {
    schema: { ...base, tags: ['admin'], summary: 'Create a category', body: CreateCategoryBodySchema, response: { 201: CategorySchema, 400: E, 401: E, 403: E, 409: E, 422: E } },
  }, async (request, reply) => reply.code(201).send(await service.createCategory(request.body, actorOf(request))));

  app.patch('/admin/categories/:id', {
    schema: { ...base, tags: ['admin'], summary: 'Update a category', params: Id, body: UpdateCategoryBodySchema, response: { 200: CategorySchema, 400: E, 401: E, 403: E, 404: E, 422: E } },
  }, async (request) => service.updateCategory(request.params.id, request.body, actorOf(request)));

  // --- inventory ---------------------------------------------------------------------

  app.get('/admin/inventory', {
    schema: {
      ...base,
      tags: ['admin'],
      summary: 'Stock levels, lowest first',
      querystring: PaginationQuerySchema.extend({ lowStock: z.enum(['true', 'false']).default('false') }),
      response: { 200: paginatedSchema(StockItemSchema), 400: E, 401: E, 403: E },
    },
  }, async (request) => service.listStock(request.query, request.query.lowStock === 'true'));

  app.patch('/admin/inventory/:id', {
    schema: {
      ...base,
      tags: ['admin'],
      summary: 'Adjust stock by a delta (audited with a reason). `id` is the product id',
      params: Id,
      body: AdjustStockBodySchema,
      response: { 200: StockItemSchema, 400: E, 401: E, 403: E, 404: E, 422: E },
    },
  }, async (request) => service.adjustStock(request.params.id, request.body, actorOf(request)));

  // --- coupons -----------------------------------------------------------------------

  app.get('/admin/coupons', {
    schema: { ...base, tags: ['admin'], summary: 'List coupons', querystring: PaginationQuerySchema, response: { 200: paginatedSchema(CouponSchema), 400: E, 401: E, 403: E } },
  }, async (request) => service.listCoupons(request.query));

  app.post('/admin/coupons', {
    schema: { ...base, tags: ['admin'], summary: 'Create a coupon', body: CreateCouponBodySchema, response: { 201: CouponSchema, 400: E, 401: E, 403: E, 409: E } },
  }, async (request, reply) => reply.code(201).send(await service.createCoupon(request.body, actorOf(request))));

  app.patch('/admin/coupons/:id', {
    schema: { ...base, tags: ['admin'], summary: 'Update a coupon', params: Id, body: UpdateCouponBodySchema, response: { 200: CouponSchema, 400: E, 401: E, 403: E, 404: E, 422: E } },
  }, async (request) => service.updateCoupon(request.params.id, request.body, actorOf(request)));

  // --- orders ------------------------------------------------------------------------

  app.get('/admin/orders', {
    schema: { ...base, tags: ['admin'], summary: 'All orders (paginated, filter by status or customer)', querystring: AdminOrderListQuerySchema, response: { 200: paginatedSchema(OrderSummarySchema), 400: E, 401: E, 403: E } },
  }, async (request) => service.listOrders({ status: request.query.status, userId: request.query.userId }, request.query));

  app.get('/admin/orders/:id', {
    schema: { ...base, tags: ['admin'], summary: 'Any order, with history and payment', params: OrderParamsSchema, response: { 200: OrderDetailSchema, 401: E, 403: E, 404: E } },
  }, async (request) => service.getOrder(request.params.id));

  app.post('/admin/orders/:id/status', {
    schema: {
      ...base,
      tags: ['admin'],
      summary: 'Move an order to its next status',
      description:
        'The state machine decides what is allowed (409 INVALID_TRANSITION otherwise). Admins cannot mark an order paid: only the payment webhook can. ' +
        'Rejecting a return needs a `reason`. Refunding a returned order returns the money and puts the stock back.',
      params: OrderParamsSchema,
      body: AdminStatusBodySchema,
      response: { 200: OrderDetailSchema, 400: E, 401: E, 403: E, 404: E, 409: E, 422: E },
    },
  }, async (request) => (await service.changeOrderStatus(request.params.id, request.body, actorOf(request))).after);

  // --- audit and outbox --------------------------------------------------------------

  app.get('/admin/audit-logs', {
    schema: { ...base, tags: ['admin'], summary: 'Audit trail (newest first)', querystring: PaginationQuerySchema.extend(AuditQuerySchema.shape), response: { 200: paginatedSchema(AuditLogSchema), 400: E, 401: E, 403: E } },
  }, async (request) => service.listAudit(request.query, request.query));

  app.get('/admin/outbox', {
    schema: { ...base, tags: ['admin'], summary: 'Notification outbox', querystring: PaginationQuerySchema.extend({ status: z.enum(['pending', 'sent', 'failed']).optional() }), response: { 200: paginatedSchema(OutboxItemSchema), 400: E, 401: E, 403: E } },
  }, async (request) => service.listOutbox(request.query, request.query.status));

  app.post('/admin/outbox/:id/retry', {
    schema: { ...base, tags: ['admin'], summary: 'Re-queue a failed notification', params: Id, response: { 204: z.null(), 401: E, 403: E, 404: E } },
  }, async (request, reply) => {
    const requeued = await service.retryOutbox(request.params.id, actorOf(request));
    if (!requeued) return reply.code(404).send({ error: { code: 'NOT_FOUND', message: 'No failed notification with this id', requestId: request.id } });
    return reply.code(204).send(null);
  });
};
