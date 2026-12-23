import type { DbPool, Queryable } from '../../shared/db/pool.js';
import type { Role } from '../../shared/auth/jwt.js';

/**
 * The only file in this module that talks to PostgreSQL. It reads and writes the `identity`
 * schema and nothing else. Methods take an optional `q` so the service can run several of them
 * inside one transaction.
 */

export interface UserRow {
  id: string;
  email: string;
  passwordHash: string;
  fullName: string;
  role: Role;
  createdAt: Date;
}

export interface AddressRow {
  id: string;
  userId: string;
  fullName: string;
  phone: string;
  line1: string;
  line2: string | null;
  city: string;
  state: string;
  postalCode: string;
  country: string;
  isDefault: boolean;
  createdAt: Date;
}

export interface RefreshTokenRow {
  id: string;
  userId: string;
  familyId: string;
  expiresAt: Date;
  revokedAt: Date | null;
  replacedById: string | null;
}

export interface AddressFields {
  fullName: string;
  phone: string;
  line1: string;
  line2: string | null;
  city: string;
  state: string;
  postalCode: string;
  country: string;
}

const USER_COLUMNS = `id, email, password_hash AS "passwordHash", full_name AS "fullName", role, created_at AS "createdAt"`;
const ADDRESS_COLUMNS = `id, user_id AS "userId", full_name AS "fullName", phone, line1, line2, city, state,
  postal_code AS "postalCode", country, is_default AS "isDefault", created_at AS "createdAt"`;

/** Column name for each patchable address field. Fixed whitelist: keys never come from user input. */
const ADDRESS_PATCH_COLUMNS: Readonly<Record<keyof AddressFields, string>> = {
  fullName: 'full_name',
  phone: 'phone',
  line1: 'line1',
  line2: 'line2',
  city: 'city',
  state: 'state',
  postalCode: 'postal_code',
  country: 'country',
};

export class IdentityRepository {
  constructor(private readonly db: DbPool) {}

  // --- users -----------------------------------------------------------------

  /** Returns null if the email is already registered. */
  async insertUser(
    input: { email: string; passwordHash: string; fullName: string; role: Role },
    q: Queryable = this.db,
  ): Promise<UserRow | null> {
    const { rows } = await q.query<UserRow>(
      `INSERT INTO identity.users (email, password_hash, full_name, role)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (email) DO NOTHING
       RETURNING ${USER_COLUMNS}`,
      [input.email, input.passwordHash, input.fullName, input.role],
    );
    return rows[0] ?? null;
  }

  async findUserByEmail(email: string, q: Queryable = this.db): Promise<UserRow | null> {
    const { rows } = await q.query<UserRow>(
      `SELECT ${USER_COLUMNS} FROM identity.users WHERE email = $1 AND deleted_at IS NULL`,
      [email],
    );
    return rows[0] ?? null;
  }

  async findUserById(id: string, q: Queryable = this.db): Promise<UserRow | null> {
    const { rows } = await q.query<UserRow>(
      `SELECT ${USER_COLUMNS} FROM identity.users WHERE id = $1 AND deleted_at IS NULL`,
      [id],
    );
    return rows[0] ?? null;
  }

  async updateUserName(id: string, fullName: string, q: Queryable = this.db): Promise<UserRow | null> {
    const { rows } = await q.query<UserRow>(
      `UPDATE identity.users SET full_name = $2, updated_at = now()
       WHERE id = $1 AND deleted_at IS NULL RETURNING ${USER_COLUMNS}`,
      [id, fullName],
    );
    return rows[0] ?? null;
  }

  /** Serialises address changes for one user (default flag and the per-user limit). */
  async lockUser(id: string, q: Queryable): Promise<boolean> {
    const { rowCount } = await q.query('SELECT 1 FROM identity.users WHERE id = $1 AND deleted_at IS NULL FOR UPDATE', [id]);
    return (rowCount ?? 0) > 0;
  }

  // --- refresh tokens ----------------------------------------------------------

  async insertRefreshToken(
    input: { userId: string; familyId: string; tokenHash: string; expiresAt: Date },
    q: Queryable = this.db,
  ): Promise<string> {
    const { rows } = await q.query<{ id: string }>(
      `INSERT INTO identity.refresh_tokens (user_id, family_id, token_hash, expires_at)
       VALUES ($1, $2, $3, $4) RETURNING id`,
      [input.userId, input.familyId, input.tokenHash, input.expiresAt],
    );
    const row = rows[0];
    if (!row) throw new Error('refresh token insert returned no row');
    return row.id;
  }

  /** Row-locks the token, so two concurrent refreshes with the same token are serialised. */
  async findRefreshTokenForUpdate(tokenHash: string, q: Queryable): Promise<RefreshTokenRow | null> {
    const { rows } = await q.query<RefreshTokenRow>(
      `SELECT id, user_id AS "userId", family_id AS "familyId", expires_at AS "expiresAt",
              revoked_at AS "revokedAt", replaced_by_id AS "replacedById"
       FROM identity.refresh_tokens WHERE token_hash = $1 FOR UPDATE`,
      [tokenHash],
    );
    return rows[0] ?? null;
  }

  async markRotated(id: string, replacedById: string, q: Queryable): Promise<void> {
    await q.query('UPDATE identity.refresh_tokens SET revoked_at = now(), replaced_by_id = $2 WHERE id = $1', [
      id,
      replacedById,
    ]);
  }

  async revokeFamily(familyId: string, q: Queryable = this.db): Promise<number> {
    const { rowCount } = await q.query(
      'UPDATE identity.refresh_tokens SET revoked_at = now() WHERE family_id = $1 AND revoked_at IS NULL',
      [familyId],
    );
    return rowCount ?? 0;
  }

  async revokeFamilyByTokenHash(tokenHash: string, q: Queryable = this.db): Promise<void> {
    await q.query(
      `UPDATE identity.refresh_tokens SET revoked_at = now()
       WHERE revoked_at IS NULL
         AND family_id = (SELECT family_id FROM identity.refresh_tokens WHERE token_hash = $1)`,
      [tokenHash],
    );
  }

  // --- addresses ---------------------------------------------------------------

  async listAddresses(userId: string, limit: number, offset: number): Promise<{ rows: AddressRow[]; total: number }> {
    const [list, count] = await Promise.all([
      this.db.query<AddressRow>(
        `SELECT ${ADDRESS_COLUMNS} FROM identity.addresses
         WHERE user_id = $1 AND deleted_at IS NULL
         ORDER BY is_default DESC, created_at DESC, id DESC
         LIMIT $2 OFFSET $3`,
        [userId, limit, offset],
      ),
      this.db.query<{ total: number }>(
        'SELECT count(*)::int AS total FROM identity.addresses WHERE user_id = $1 AND deleted_at IS NULL',
        [userId],
      ),
    ]);
    return { rows: list.rows, total: count.rows[0]?.total ?? 0 };
  }

  /** Scoped by user_id: a user can never read another user's address, even with a valid id. */
  async findAddress(userId: string, id: string, q: Queryable = this.db): Promise<AddressRow | null> {
    const { rows } = await q.query<AddressRow>(
      `SELECT ${ADDRESS_COLUMNS} FROM identity.addresses WHERE id = $1 AND user_id = $2 AND deleted_at IS NULL`,
      [id, userId],
    );
    return rows[0] ?? null;
  }

  async countAddresses(userId: string, q: Queryable): Promise<number> {
    const { rows } = await q.query<{ total: number }>(
      'SELECT count(*)::int AS total FROM identity.addresses WHERE user_id = $1 AND deleted_at IS NULL',
      [userId],
    );
    return rows[0]?.total ?? 0;
  }

  async insertAddress(userId: string, fields: AddressFields, isDefault: boolean, q: Queryable): Promise<AddressRow> {
    const { rows } = await q.query<AddressRow>(
      `INSERT INTO identity.addresses
         (user_id, full_name, phone, line1, line2, city, state, postal_code, country, is_default)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
       RETURNING ${ADDRESS_COLUMNS}`,
      [userId, fields.fullName, fields.phone, fields.line1, fields.line2, fields.city, fields.state, fields.postalCode, fields.country, isDefault],
    );
    const row = rows[0];
    if (!row) throw new Error('address insert returned no row');
    return row;
  }

  async patchAddress(userId: string, id: string, patch: Partial<AddressFields>, q: Queryable): Promise<AddressRow | null> {
    const sets: string[] = [];
    const values: unknown[] = [id, userId];
    for (const key of Object.keys(ADDRESS_PATCH_COLUMNS) as (keyof AddressFields)[]) {
      if (key in patch) {
        values.push(patch[key]);
        sets.push(`${ADDRESS_PATCH_COLUMNS[key]} = $${values.length}`);
      }
    }
    if (sets.length === 0) return this.findAddress(userId, id, q);
    const { rows } = await q.query<AddressRow>(
      `UPDATE identity.addresses SET ${sets.join(', ')}, updated_at = now()
       WHERE id = $1 AND user_id = $2 AND deleted_at IS NULL RETURNING ${ADDRESS_COLUMNS}`,
      values,
    );
    return rows[0] ?? null;
  }

  async clearDefault(userId: string, q: Queryable): Promise<void> {
    await q.query(
      'UPDATE identity.addresses SET is_default = false, updated_at = now() WHERE user_id = $1 AND is_default AND deleted_at IS NULL',
      [userId],
    );
  }

  async setDefault(userId: string, id: string, q: Queryable): Promise<void> {
    await q.query(
      'UPDATE identity.addresses SET is_default = true, updated_at = now() WHERE id = $1 AND user_id = $2 AND deleted_at IS NULL',
      [id, userId],
    );
  }

  /** Soft delete: order snapshots never depend on this row, but history stays traceable. */
  async softDeleteAddress(userId: string, id: string, q: Queryable): Promise<boolean> {
    const { rowCount } = await q.query(
      `UPDATE identity.addresses SET deleted_at = now(), is_default = false, updated_at = now()
       WHERE id = $1 AND user_id = $2 AND deleted_at IS NULL`,
      [id, userId],
    );
    return (rowCount ?? 0) > 0;
  }

  /** After the default is deleted, the newest remaining address becomes the default. */
  async promoteNewestAddress(userId: string, q: Queryable): Promise<void> {
    await q.query(
      `UPDATE identity.addresses SET is_default = true, updated_at = now()
       WHERE id = (SELECT id FROM identity.addresses WHERE user_id = $1 AND deleted_at IS NULL
                   ORDER BY created_at DESC, id DESC LIMIT 1)`,
      [userId],
    );
  }
}
