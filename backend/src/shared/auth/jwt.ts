import { jwtVerify, SignJWT } from 'jose';

export type Role = 'customer' | 'admin';
export const ROLES: readonly Role[] = ['customer', 'admin'];

export interface AuthContext {
  userId: string;
  role: Role;
}

const ISSUER = 'shopsphere';
const AUDIENCE = 'shopsphere-api';

function isRole(value: unknown): value is Role {
  return value === 'customer' || value === 'admin';
}

/**
 * Short-lived access tokens (HS256). Stateless: verifying one needs no database call, which is
 * what lets a separate auth service issue tokens that other services only verify (Phase 3 split).
 * The role is a claim, so a role change takes effect at the next refresh (within the access TTL).
 */
export class AccessTokenService {
  private readonly key: Uint8Array;

  constructor(
    secret: string,
    readonly ttlSeconds: number,
  ) {
    this.key = new TextEncoder().encode(secret);
  }

  async sign(ctx: AuthContext): Promise<string> {
    const now = Math.floor(Date.now() / 1000);
    return new SignJWT({ role: ctx.role })
      .setProtectedHeader({ alg: 'HS256', typ: 'JWT' })
      .setSubject(ctx.userId)
      .setIssuer(ISSUER)
      .setAudience(AUDIENCE)
      .setIssuedAt(now)
      .setExpirationTime(now + this.ttlSeconds)
      .sign(this.key);
  }

  /** Returns null for any invalid, expired or malformed token. Never throws. */
  async verify(token: string): Promise<AuthContext | null> {
    try {
      const { payload } = await jwtVerify(token, this.key, {
        algorithms: ['HS256'],
        issuer: ISSUER,
        audience: AUDIENCE,
      });
      if (typeof payload.sub !== 'string' || !isRole(payload.role)) return null;
      return { userId: payload.sub, role: payload.role };
    } catch {
      return null;
    }
  }
}
