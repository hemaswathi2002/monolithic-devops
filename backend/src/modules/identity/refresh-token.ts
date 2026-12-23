import { createHash, randomBytes } from 'node:crypto';

/** Opaque 256-bit random token. Only its hash is stored, so a database leak cannot be replayed. */
export function generateRefreshToken(): { token: string; hash: string } {
  const token = randomBytes(32).toString('base64url');
  return { token, hash: hashRefreshToken(token) };
}

export function hashRefreshToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}
