import { randomUUID } from 'node:crypto';
import type { AccessTokenService, Role } from '../../shared/auth/jwt.js';
import type { DbPool } from '../../shared/db/pool.js';
import { withTransaction } from '../../shared/db/transaction.js';
import { AppError } from '../../shared/http/errors.js';
import { buildPage, toLimitOffset, type Page, type PaginationQuery } from '../../shared/http/pagination.js';
import type { Logger } from '../../shared/logger.js';
import type { RateLimiter } from '../../shared/redis/rate-limiter.js';
import type {
  AddressDto,
  CreateAddressBody,
  LoginBody,
  RegisterBody,
  UpdateAddressBody,
  UserDto,
} from './identity.schemas.js';
import type { AddressFields, AddressRow, IdentityRepository, UserRow } from './identity.repository.js';
import { hashPassword, verifyPassword } from './password.js';
import { generateRefreshToken, hashRefreshToken } from './refresh-token.js';

export const MAX_ADDRESSES_PER_USER = 10;
export const LOGIN_MAX_FAILURES = 5;
export const LOGIN_WINDOW_SECONDS = 15 * 60;
export const REGISTER_WINDOW_SECONDS = 60 * 60;

export interface ClientContext {
  ip: string;
}

export interface Session {
  user: UserDto;
  accessToken: string;
  expiresIn: number;
  refreshToken: string;
  refreshExpiresAt: Date;
}

/**
 * What other modules may use (README: "Modules communicate through service interfaces").
 * Checkout (order module) will call getAddress() to snapshot the shipping address.
 */
export interface IdentityPublicApi {
  getUser(userId: string): Promise<UserDto | null>;
  /** Returns the address only if it belongs to `userId`. Never returns another user's address. */
  getAddress(userId: string, addressId: string): Promise<AddressDto | null>;
}

export interface IdentityServiceDeps {
  db: DbPool;
  repo: IdentityRepository;
  tokens: AccessTokenService;
  limiter: RateLimiter;
  refreshTtlSeconds: number;
  registerMaxPerIpPerHour: number;
  logger: Logger;
}

const INVALID_CREDENTIALS = () => new AppError(401, 'INVALID_CREDENTIALS', 'Invalid email or password');
const INVALID_REFRESH = () => new AppError(401, 'INVALID_REFRESH_TOKEN', 'Session expired. Please sign in again');

export function toUserDto(row: UserRow): UserDto {
  return { id: row.id, email: row.email, fullName: row.fullName, role: row.role, createdAt: row.createdAt.toISOString() };
}

export function toAddressDto(row: AddressRow): AddressDto {
  return {
    id: row.id,
    fullName: row.fullName,
    phone: row.phone,
    line1: row.line1,
    line2: row.line2,
    city: row.city,
    state: row.state,
    postalCode: row.postalCode,
    country: row.country.trim(),
    isDefault: row.isDefault,
    createdAt: row.createdAt.toISOString(),
  };
}

export class IdentityService implements IdentityPublicApi {
  /** Verified against when the email is unknown, so "no such user" costs the same time as "wrong password". */
  private dummyHash: Promise<string> | undefined;

  constructor(private readonly deps: IdentityServiceDeps) {}

  // --- authentication ----------------------------------------------------------

  async register(input: RegisterBody, client: ClientContext): Promise<Session> {
    const key = `rl:register:${client.ip}`;
    const state = await this.deps.limiter.check(key, this.deps.registerMaxPerIpPerHour);
    if (state.blocked) throw this.tooManyRequests(state.retryAfterSeconds);
    await this.deps.limiter.record(key, REGISTER_WINDOW_SECONDS);

    const passwordHash = await hashPassword(input.password);
    const user = await this.deps.repo.insertUser({
      email: input.email,
      passwordHash,
      fullName: input.fullName,
      role: 'customer', // Self-registration can never create an admin.
    });
    if (!user) throw new AppError(409, 'EMAIL_TAKEN', 'An account with this email already exists');

    return this.startSession(user);
  }

  async login(input: LoginBody, client: ClientContext): Promise<Session> {
    const key = `rl:login:${client.ip}:${input.email}`;
    const state = await this.deps.limiter.check(key, LOGIN_MAX_FAILURES);
    if (state.blocked) throw this.tooManyRequests(state.retryAfterSeconds);

    const user = await this.deps.repo.findUserByEmail(input.email);
    const hash = user?.passwordHash ?? (await this.getDummyHash());
    const passwordOk = await verifyPassword(input.password, hash);

    if (!user || !passwordOk) {
      await this.deps.limiter.record(key, LOGIN_WINDOW_SECONDS);
      throw INVALID_CREDENTIALS();
    }
    await this.deps.limiter.reset(key);
    return this.startSession(user);
  }

  /**
   * Rotates the refresh token: the presented token is revoked and a new one issued in the same
   * transaction. Presenting an already-used token means it was copied (stolen) or replayed, so
   * the whole family is revoked and both the thief and the real user must sign in again.
   */
  async refresh(rawToken: string): Promise<Session> {
    const hash = hashRefreshToken(rawToken);

    type Outcome =
      | { kind: 'ok'; user: UserRow; token: string; expiresAt: Date }
      | { kind: 'reuse'; userId: string; familyId: string }
      | { kind: 'invalid' };

    const outcome = await withTransaction(this.deps.db, async (tx): Promise<Outcome> => {
      const current = await this.deps.repo.findRefreshTokenForUpdate(hash, tx);
      if (!current) return { kind: 'invalid' };

      if (current.revokedAt) {
        // Revoke inside the transaction and report after commit: throwing here would roll it back.
        await this.deps.repo.revokeFamily(current.familyId, tx);
        return { kind: 'reuse', userId: current.userId, familyId: current.familyId };
      }
      if (current.expiresAt.getTime() <= Date.now()) return { kind: 'invalid' };

      const user = await this.deps.repo.findUserById(current.userId, tx);
      if (!user) {
        await this.deps.repo.revokeFamily(current.familyId, tx);
        return { kind: 'invalid' };
      }

      const next = generateRefreshToken();
      const expiresAt = new Date(Date.now() + this.deps.refreshTtlSeconds * 1000);
      const nextId = await this.deps.repo.insertRefreshToken(
        { userId: user.id, familyId: current.familyId, tokenHash: next.hash, expiresAt },
        tx,
      );
      await this.deps.repo.markRotated(current.id, nextId, tx);
      return { kind: 'ok', user, token: next.token, expiresAt };
    });

    if (outcome.kind === 'reuse') {
      this.deps.logger.warn(
        { userId: outcome.userId, familyId: outcome.familyId },
        'refresh token reuse detected: session family revoked',
      );
      throw INVALID_REFRESH();
    }
    if (outcome.kind === 'invalid') throw INVALID_REFRESH();

    return this.buildSession(outcome.user, outcome.token, outcome.expiresAt);
  }

  /** Idempotent: an unknown or already-revoked token is not an error. */
  async logout(rawToken: string | undefined): Promise<void> {
    if (!rawToken) return;
    await this.deps.repo.revokeFamilyByTokenHash(hashRefreshToken(rawToken));
  }

  // --- profile -----------------------------------------------------------------

  async getUser(userId: string): Promise<UserDto | null> {
    const row = await this.deps.repo.findUserById(userId);
    return row ? toUserDto(row) : null;
  }

  async getProfile(userId: string): Promise<UserDto> {
    const user = await this.getUser(userId);
    if (!user) throw new AppError(401, 'UNAUTHENTICATED', 'Authentication required');
    return user;
  }

  async updateProfile(userId: string, fullName: string): Promise<UserDto> {
    const row = await this.deps.repo.updateUserName(userId, fullName);
    if (!row) throw new AppError(401, 'UNAUTHENTICATED', 'Authentication required');
    return toUserDto(row);
  }

  // --- addresses ---------------------------------------------------------------

  async listAddresses(userId: string, query: PaginationQuery): Promise<Page<AddressDto>> {
    const { limit, offset } = toLimitOffset(query);
    const { rows, total } = await this.deps.repo.listAddresses(userId, limit, offset);
    return buildPage(rows.map(toAddressDto), total, query);
  }

  async getAddress(userId: string, addressId: string): Promise<AddressDto | null> {
    const row = await this.deps.repo.findAddress(userId, addressId);
    return row ? toAddressDto(row) : null;
  }

  async createAddress(userId: string, input: CreateAddressBody): Promise<AddressDto> {
    return withTransaction(this.deps.db, async (tx) => {
      await this.lockUserOrFail(userId, tx);
      const existing = await this.deps.repo.countAddresses(userId, tx);
      if (existing >= MAX_ADDRESSES_PER_USER) {
        throw new AppError(422, 'ADDRESS_LIMIT_REACHED', `You can save up to ${MAX_ADDRESSES_PER_USER} addresses`);
      }
      // The first address is always the default. Otherwise only if asked.
      const makeDefault = existing === 0 || input.isDefault === true;
      if (makeDefault) await this.deps.repo.clearDefault(userId, tx);

      const row = await this.deps.repo.insertAddress(
        userId,
        {
          fullName: input.fullName,
          phone: input.phone,
          line1: input.line1,
          line2: input.line2 ?? null,
          city: input.city,
          state: input.state,
          postalCode: input.postalCode,
          country: input.country,
        },
        makeDefault,
        tx,
      );
      return toAddressDto(row);
    });
  }

  async updateAddress(userId: string, addressId: string, input: UpdateAddressBody): Promise<AddressDto> {
    return withTransaction(this.deps.db, async (tx) => {
      await this.lockUserOrFail(userId, tx);
      const { isDefault, ...rest } = input;

      const patch: Partial<AddressFields> = {};
      for (const [key, value] of Object.entries(rest) as [keyof AddressFields, never][]) {
        if (value !== undefined) patch[key] = value;
      }

      const updated = await this.deps.repo.patchAddress(userId, addressId, patch, tx);
      if (!updated) throw this.addressNotFound();

      if (isDefault === true && !updated.isDefault) {
        await this.deps.repo.clearDefault(userId, tx);
        await this.deps.repo.setDefault(userId, addressId, tx);
      } else if (isDefault === false && updated.isDefault) {
        // A user with addresses always has a default. Pick another one instead of leaving none.
        throw new AppError(422, 'DEFAULT_REQUIRED', 'Set another address as default instead');
      }

      const fresh = await this.deps.repo.findAddress(userId, addressId, tx);
      if (!fresh) throw this.addressNotFound();
      return toAddressDto(fresh);
    });
  }

  async deleteAddress(userId: string, addressId: string): Promise<void> {
    await withTransaction(this.deps.db, async (tx) => {
      await this.lockUserOrFail(userId, tx);
      const existing = await this.deps.repo.findAddress(userId, addressId, tx);
      if (!existing) throw this.addressNotFound();

      await this.deps.repo.softDeleteAddress(userId, addressId, tx);
      if (existing.isDefault) await this.deps.repo.promoteNewestAddress(userId, tx);
    });
  }

  // --- internals ---------------------------------------------------------------

  private async startSession(user: UserRow): Promise<Session> {
    const refresh = generateRefreshToken();
    const expiresAt = new Date(Date.now() + this.deps.refreshTtlSeconds * 1000);
    await this.deps.repo.insertRefreshToken({
      userId: user.id,
      familyId: randomUUID(),
      tokenHash: refresh.hash,
      expiresAt,
    });
    return this.buildSession(user, refresh.token, expiresAt);
  }

  private async buildSession(user: UserRow, refreshToken: string, refreshExpiresAt: Date): Promise<Session> {
    const accessToken = await this.deps.tokens.sign({ userId: user.id, role: user.role satisfies Role });
    return {
      user: toUserDto(user),
      accessToken,
      expiresIn: this.deps.tokens.ttlSeconds,
      refreshToken,
      refreshExpiresAt,
    };
  }

  private getDummyHash(): Promise<string> {
    this.dummyHash ??= hashPassword(randomUUID());
    return this.dummyHash;
  }

  private async lockUserOrFail(userId: string, tx: Parameters<IdentityRepository['lockUser']>[1]): Promise<void> {
    if (!(await this.deps.repo.lockUser(userId, tx))) {
      throw new AppError(401, 'UNAUTHENTICATED', 'Authentication required');
    }
  }

  private addressNotFound(): AppError {
    return new AppError(404, 'ADDRESS_NOT_FOUND', 'Address not found');
  }

  private tooManyRequests(retryAfterSeconds: number): AppError {
    return new AppError(
      429,
      'TOO_MANY_REQUESTS',
      'Too many attempts. Please try again later',
      { retryAfterSeconds },
      { 'Retry-After': String(retryAfterSeconds) },
    );
  }
}
