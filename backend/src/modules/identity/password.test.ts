import { describe, expect, it } from 'vitest';
import { hashPassword, verifyPassword } from './password.js';
import { generateRefreshToken, hashRefreshToken } from './refresh-token.js';

describe('password hashing', () => {
  it('verifies the right password and rejects a wrong one', async () => {
    const hash = await hashPassword('correct horse 9 battery');
    expect(await verifyPassword('correct horse 9 battery', hash)).toBe(true);
    expect(await verifyPassword('correct horse 9 batterY', hash)).toBe(false);
  });

  it('salts every hash: same password gives different hashes', async () => {
    const [a, b] = await Promise.all([hashPassword('same-password-1'), hashPassword('same-password-1')]);
    expect(a).not.toBe(b);
  });

  it('never contains the plain password and records its parameters', async () => {
    const hash = await hashPassword('plain-secret-123');
    expect(hash).not.toContain('plain-secret-123');
    expect(hash).toMatch(/^scrypt\$16384\$8\$1\$/);
  });

  it.each(['', 'garbage', 'scrypt$1$2', 'bcrypt$a$b$c$d$e', 'scrypt$x$y$z$AAAA$BBBB'])(
    'rejects malformed stored hash %j without throwing',
    async (stored) => {
      expect(await verifyPassword('anything-1234', stored)).toBe(false);
    },
  );
});

describe('refresh token', () => {
  it('is long, random and url-safe', () => {
    const a = generateRefreshToken();
    const b = generateRefreshToken();
    expect(a.token).not.toBe(b.token);
    expect(a.token).toMatch(/^[A-Za-z0-9_-]{43}$/); // 256 bits, base64url
  });

  it('stores only a sha256 hash that matches the raw token', () => {
    const { token, hash } = generateRefreshToken();
    expect(hash).toMatch(/^[0-9a-f]{64}$/);
    expect(hash).not.toContain(token);
    expect(hashRefreshToken(token)).toBe(hash);
  });
});
