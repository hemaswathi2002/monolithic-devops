import type { Env } from '../src/config/env.js';
import { hashPassword } from '../src/modules/identity/index.js';
import type { Seed } from './runner.js';

/**
 * Demo accounts for local development. Emails and passwords come from the environment
 * (.env), never from code. If a pair is not configured, that account is skipped.
 * Existing accounts are left untouched (ON CONFLICT DO NOTHING), so re-seeding never resets a password.
 */
export function identitySeeds(env: Env): Seed[] {
  const accounts = [
    { role: 'admin', fullName: 'Demo Admin', email: env.SEED_ADMIN_EMAIL, password: env.SEED_ADMIN_PASSWORD },
    { role: 'customer', fullName: 'Demo Customer', email: env.SEED_CUSTOMER_EMAIL, password: env.SEED_CUSTOMER_PASSWORD },
  ] as const;

  return [
    {
      name: 'identity:demo-users',
      module: 'identity',
      run: async (tx) => {
        for (const account of accounts) {
          if (!account.email || !account.password) continue;
          await tx.query(
            `INSERT INTO identity.users (email, password_hash, full_name, role)
             VALUES ($1, $2, $3, $4)
             ON CONFLICT (email) DO NOTHING`,
            [account.email.trim().toLowerCase(), await hashPassword(account.password), account.fullName, account.role],
          );
        }
      },
    },
  ];
}
