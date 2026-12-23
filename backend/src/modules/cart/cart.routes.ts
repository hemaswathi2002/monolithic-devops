import type { FastifyRequest } from 'fastify';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { authOf, type AuthHooks } from '../../shared/auth/hooks.js';
import { ErrorResponseSchema } from '../../shared/http/errors.js';
import { PaginationQuerySchema, paginatedSchema } from '../../shared/http/pagination.js';
import {
  AddItemBodySchema,
  CartViewSchema,
  CouponBodySchema,
  ItemParamsSchema,
  MergeBodySchema,
  SetQuantityBodySchema,
  WishlistItemSchema,
} from './cart.schemas.js';
import type { CartOwner, CartService } from './cart.service.js';

export const CART_TOKEN_HEADER = 'x-cart-token';

export interface CartRoutesOptions {
  service: CartService;
  auth: AuthHooks;
}

const bearer = [{ bearerAuth: [] }];

/** Signed-in users own a cart by user id. Guests own one by a secret token sent as X-Cart-Token. */
function ownerOf(request: FastifyRequest): CartOwner {
  if (request.auth) return { userId: request.auth.userId };
  const token = request.headers[CART_TOKEN_HEADER];
  return { guestToken: typeof token === 'string' && token.length > 0 ? token : null };
}

export const cartRoutes: FastifyPluginAsyncZod<CartRoutesOptions> = async (app, { service, auth }) => {
  app.addHook('onSend', async (_request, reply) => {
    void reply.header('Cache-Control', 'no-store');
  });

  const optional = { onRequest: auth.authenticateOptional };
  const err = { 400: ErrorResponseSchema, 401: ErrorResponseSchema } as const;

  // --- cart (guest or signed in) ---------------------------------------------------

  app.get(
    '/cart',
    {
      ...optional,
      schema: {
        tags: ['cart'],
        summary: 'Current cart with live prices and totals calculated by the server',
        description: 'Signed-in users: Bearer token. Guests: send the X-Cart-Token you received when the cart was created.',
        security: [...bearer, {}],
        response: { 200: CartViewSchema, ...err },
      },
    },
    async (request) => service.getCart(ownerOf(request)),
  );

  app.post(
    '/cart/items',
    {
      ...optional,
      schema: {
        tags: ['cart'],
        summary: 'Add a product (the client sends only the product id and quantity, never a price)',
        security: [...bearer, {}],
        body: AddItemBodySchema,
        response: { 200: CartViewSchema, ...err, 404: ErrorResponseSchema, 422: ErrorResponseSchema },
      },
    },
    async (request, reply) => {
      const view = await service.addItem(ownerOf(request), request.body.productId, request.body.quantity);
      if (view.guestToken) void reply.header(CART_TOKEN_HEADER, view.guestToken);
      return view;
    },
  );

  app.patch(
    '/cart/items/:productId',
    {
      ...optional,
      schema: {
        tags: ['cart'],
        summary: 'Set the quantity of an item',
        security: [...bearer, {}],
        params: ItemParamsSchema,
        body: SetQuantityBodySchema,
        response: { 200: CartViewSchema, ...err, 404: ErrorResponseSchema },
      },
    },
    async (request) => service.setQuantity(ownerOf(request), request.params.productId, request.body.quantity),
  );

  app.delete(
    '/cart/items/:productId',
    {
      ...optional,
      schema: {
        tags: ['cart'],
        summary: 'Remove an item',
        security: [...bearer, {}],
        params: ItemParamsSchema,
        response: { 200: CartViewSchema, ...err },
      },
    },
    async (request) => service.removeItem(ownerOf(request), request.params.productId),
  );

  app.post(
    '/cart/coupon',
    {
      ...optional,
      schema: {
        tags: ['cart'],
        summary: 'Apply a coupon code (validated now and again at checkout)',
        security: [...bearer, {}],
        body: CouponBodySchema,
        response: { 200: CartViewSchema, ...err, 422: ErrorResponseSchema },
      },
    },
    async (request) => service.applyCoupon(ownerOf(request), request.body.code),
  );

  app.delete(
    '/cart/coupon',
    {
      ...optional,
      schema: { tags: ['cart'], summary: 'Remove the coupon', security: [...bearer, {}], response: { 200: CartViewSchema, ...err } },
    },
    async (request) => service.removeCoupon(ownerOf(request)),
  );

  app.post(
    '/cart/merge',
    {
      onRequest: auth.authenticate,
      schema: {
        tags: ['cart'],
        summary: 'After login: merge the guest cart into your cart',
        security: bearer,
        body: MergeBodySchema,
        response: { 200: CartViewSchema, ...err },
      },
    },
    async (request) => service.mergeGuestCart(authOf(request).userId, request.body.guestToken),
  );

  // --- wishlist (signed in) --------------------------------------------------------

  app.get(
    '/wishlist',
    {
      onRequest: auth.authenticate,
      schema: {
        tags: ['wishlist'],
        summary: 'My wishlist (paginated)',
        security: bearer,
        querystring: PaginationQuerySchema,
        response: { 200: paginatedSchema(WishlistItemSchema), 401: ErrorResponseSchema },
      },
    },
    async (request) => service.listWishlist(authOf(request).userId, request.query),
  );

  app.put(
    '/wishlist/:productId',
    {
      onRequest: auth.authenticate,
      schema: {
        tags: ['wishlist'],
        summary: 'Save a product to the wishlist (idempotent)',
        security: bearer,
        params: ItemParamsSchema,
        response: { 204: z.null(), 401: ErrorResponseSchema, 404: ErrorResponseSchema },
      },
    },
    async (request, reply) => {
      await service.addToWishlist(authOf(request).userId, request.params.productId);
      return reply.code(204).send(null);
    },
  );

  app.delete(
    '/wishlist/:productId',
    {
      onRequest: auth.authenticate,
      schema: {
        tags: ['wishlist'],
        summary: 'Remove a product from the wishlist (idempotent)',
        security: bearer,
        params: ItemParamsSchema,
        response: { 204: z.null(), 401: ErrorResponseSchema },
      },
    },
    async (request, reply) => {
      await service.removeFromWishlist(authOf(request).userId, request.params.productId);
      return reply.code(204).send(null);
    },
  );
};
