import type { FastifyRequest } from 'fastify';
import { AppError } from '../http/errors.js';
import type { AccessTokenService, AuthContext, Role } from './jwt.js';

declare module 'fastify' {
  interface FastifyRequest {
    /** Set by `authenticate`. Null on routes that do not require login. */
    auth: AuthContext | null;
  }
}

/** The authenticated caller. Only valid in handlers whose route runs `authenticate` first. */
export function authOf(request: FastifyRequest): AuthContext {
  if (!request.auth) throw new AppError(401, 'UNAUTHENTICATED', 'Authentication required');
  return request.auth;
}

export type AuthHook =(request: FastifyRequest) => Promise<void>;

export interface AuthHooks {
  /**
   * Requires a valid `Authorization: Bearer <access token>`. Sets `request.auth`.
   * Register it as an `onRequest` hook (not `preHandler`), so unauthenticated callers get 401
   * before any body is parsed or validated.
   */
  authenticate: AuthHook;
  /**
   * For routes that work for guests and signed-in users. No Authorization header: continue as a guest.
   * A header that is present but invalid is still a 401, so an expired token is never silently
   * treated as a guest (the client must refresh instead).
   */
  authenticateOptional: AuthHook;
  /** Like `authenticate`, and also requires the given role. */
  requireRole: (role: Role) => AuthHook;
}

const BEARER = /^Bearer ([A-Za-z0-9._~+/=-]+)$/;

export function createAuthHooks(tokens: AccessTokenService): AuthHooks {
  const authenticate: AuthHook = async (request) => {
    const header = request.headers.authorization;
    const token = header ? BEARER.exec(header)?.[1] : undefined;
    const ctx = token ? await tokens.verify(token) : null;
    if (!ctx) throw new AppError(401, 'UNAUTHENTICATED', 'Authentication required');
    request.auth = ctx;
  };

  const authenticateOptional: AuthHook = async (request) => {
    if (request.headers.authorization === undefined) return;
    await authenticate(request);
  };

  const requireRole =
    (role: Role): AuthHook =>
    async (request) => {
      await authenticate(request);
      if (request.auth?.role !== role) throw new AppError(403, 'FORBIDDEN', 'You do not have access to this resource');
    };

  return { authenticate, authenticateOptional, requireRole };
}
