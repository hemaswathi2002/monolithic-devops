import type { FastifyReply } from 'fastify';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { authOf, type AuthHooks } from '../../shared/auth/hooks.js';
import { AppError, ErrorResponseSchema } from '../../shared/http/errors.js';
import { PaginationQuerySchema, paginatedSchema } from '../../shared/http/pagination.js';
import {
  AddressIdParamsSchema,
  AddressSchema,
  AuthResponseSchema,
  CreateAddressBodySchema,
  LoginBodySchema,
  RegisterBodySchema,
  UpdateAddressBodySchema,
  UpdateProfileBodySchema,
  UserSchema,
} from './identity.schemas.js';
import type { IdentityService, Session } from './identity.service.js';

export const REFRESH_COOKIE = 'refresh_token';
/** The cookie is only sent to the auth endpoints, never to catalog, cart or order requests. */
export const REFRESH_COOKIE_PATH = '/api/v1/auth';

export interface IdentityRoutesOptions {
  service: IdentityService;
  auth: AuthHooks;
  cookieSecure: boolean;
}

const bearer = [{ bearerAuth: [] }];
const errorResponses = { 400: ErrorResponseSchema, 401: ErrorResponseSchema } as const;

export const identityRoutes: FastifyPluginAsyncZod<IdentityRoutesOptions> = async (app, { service, auth, cookieSecure }) => {
  function setRefreshCookie(reply: FastifyReply, session: Session): void {
    void reply.setCookie(REFRESH_COOKIE, session.refreshToken, {
      httpOnly: true, // not readable by JavaScript, so XSS cannot steal it
      secure: cookieSecure, // true in production (HTTPS), false on http://localhost
      sameSite: 'lax',
      path: REFRESH_COOKIE_PATH,
      expires: session.refreshExpiresAt,
    });
  }
  function clearRefreshCookie(reply: FastifyReply): void {
    void reply.clearCookie(REFRESH_COOKIE, { path: REFRESH_COOKIE_PATH });
  }
  function authBody(session: Session) {
    return { user: session.user, accessToken: session.accessToken, tokenType: 'Bearer' as const, expiresIn: session.expiresIn };
  }
  // Auth responses must never be cached by browsers or proxies.
  app.addHook('onSend', async (_request, reply) => {
    void reply.header('Cache-Control', 'no-store');
  });

  // --- auth ------------------------------------------------------------------

  app.post(
    '/auth/register',
    {
      schema: {
        tags: ['auth'],
        summary: 'Create a customer account and sign in',
        body: RegisterBodySchema,
        response: { 201: AuthResponseSchema, 400: ErrorResponseSchema, 409: ErrorResponseSchema, 429: ErrorResponseSchema },
      },
    },
    async (request, reply) => {
      const session = await service.register(request.body, { ip: request.ip });
      setRefreshCookie(reply, session);
      return reply.code(201).send(authBody(session));
    },
  );

  app.post(
    '/auth/login',
    {
      schema: {
        tags: ['auth'],
        summary: 'Sign in with email and password',
        body: LoginBodySchema,
        response: { 200: AuthResponseSchema, ...errorResponses, 429: ErrorResponseSchema },
      },
    },
    async (request, reply) => {
      const session = await service.login(request.body, { ip: request.ip });
      setRefreshCookie(reply, session);
      return authBody(session);
    },
  );

  app.post(
    '/auth/refresh',
    {
      schema: {
        tags: ['auth'],
        summary: 'Exchange the refresh cookie for a new access token (rotates the refresh token)',
        response: { 200: AuthResponseSchema, 401: ErrorResponseSchema },
      },
    },
    async (request, reply) => {
      const raw = request.cookies[REFRESH_COOKIE];
      if (!raw) throw new AppError(401, 'INVALID_REFRESH_TOKEN', 'Not signed in');
      try {
        const session = await service.refresh(raw);
        setRefreshCookie(reply, session);
        return authBody(session);
      } catch (err) {
        clearRefreshCookie(reply);
        throw err;
      }
    },
  );

  app.post(
    '/auth/logout',
    {
      schema: {
        tags: ['auth'],
        summary: 'Revoke the current session',
        response: { 204: z.null() },
      },
    },
    async (request, reply) => {
      await service.logout(request.cookies[REFRESH_COOKIE]);
      clearRefreshCookie(reply);
      return reply.code(204).send(null);
    },
  );

  // --- profile ---------------------------------------------------------------

  app.get(
    '/me',
    {
      onRequest: auth.authenticate,
      schema: { tags: ['profile'], summary: 'Current user', security: bearer, response: { 200: UserSchema, 401: ErrorResponseSchema } },
    },
    async (request) => service.getProfile(authOf(request).userId),
  );

  app.patch(
    '/me',
    {
      onRequest: auth.authenticate,
      schema: {
        tags: ['profile'],
        summary: 'Update the current user profile',
        security: bearer,
        body: UpdateProfileBodySchema,
        response: { 200: UserSchema, ...errorResponses },
      },
    },
    async (request) => service.updateProfile(authOf(request).userId, request.body.fullName),
  );

  // --- addresses -------------------------------------------------------------

  app.get(
    '/me/addresses',
    {
      onRequest: auth.authenticate,
      schema: {
        tags: ['addresses'],
        summary: 'List my addresses (paginated, default first)',
        security: bearer,
        querystring: PaginationQuerySchema,
        response: { 200: paginatedSchema(AddressSchema), ...errorResponses },
      },
    },
    async (request) => service.listAddresses(authOf(request).userId, request.query),
  );

  app.post(
    '/me/addresses',
    {
      onRequest: auth.authenticate,
      schema: {
        tags: ['addresses'],
        summary: 'Add an address (the first one becomes the default)',
        security: bearer,
        body: CreateAddressBodySchema,
        response: { 201: AddressSchema, ...errorResponses, 422: ErrorResponseSchema },
      },
    },
    async (request, reply) => reply.code(201).send(await service.createAddress(authOf(request).userId, request.body)),
  );

  app.patch(
    '/me/addresses/:id',
    {
      onRequest: auth.authenticate,
      schema: {
        tags: ['addresses'],
        summary: 'Update an address',
        security: bearer,
        params: AddressIdParamsSchema,
        body: UpdateAddressBodySchema,
        response: { 200: AddressSchema, ...errorResponses, 404: ErrorResponseSchema, 422: ErrorResponseSchema },
      },
    },
    async (request) => service.updateAddress(authOf(request).userId, request.params.id, request.body),
  );

  app.delete(
    '/me/addresses/:id',
    {
      onRequest: auth.authenticate,
      schema: {
        tags: ['addresses'],
        summary: 'Delete an address',
        security: bearer,
        params: AddressIdParamsSchema,
        response: { 204: z.null(), 401: ErrorResponseSchema, 404: ErrorResponseSchema },
      },
    },
    async (request, reply) => {
      await service.deleteAddress(authOf(request).userId, request.params.id);
      return reply.code(204).send(null);
    },
  );
};
