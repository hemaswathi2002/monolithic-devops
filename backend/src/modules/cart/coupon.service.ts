import { z } from 'zod';
import type { DbPool } from '../../shared/db/pool.js';
import { withTransaction } from '../../shared/db/transaction.js';
import { AppError } from '../../shared/http/errors.js';
import { buildPage, toLimitOffset, type Page, type PaginationQuery } from '../../shared/http/pagination.js';
import type { CartRepository, CouponRow } from './cart.repository.js';
import { COUPON_MESSAGES, computeDiscount, findCouponProblem } from './coupon.logic.js';

export const CouponSchema = z
  .object({
    id: z.uuid(),
    code: z.string(),
    description: z.string(),
    discountType: z.enum(['percent', 'fixed']),
    /** percent: 1-100. fixed: paise. */
    discountValue: z.int(),
    maxDiscountPaise: z.int().nullable(),
    minOrderPaise: z.int(),
    usageLimit: z.int().nullable(),
    usedCount: z.int(),
    perUserLimit: z.int().nullable(),
    startsAt: z.string().nullable(),
    expiresAt: z.string().nullable(),
    isActive: z.boolean(),
  })
  .meta({ id: 'Coupon' });

export const CreateCouponBodySchema = z
  .object({
    code: z.string().trim().toUpperCase().regex(/^[A-Z0-9_-]{3,32}$/, '3-32 letters, numbers, - or _'),
    description: z.string().trim().max(200).default(''),
    discountType: z.enum(['percent', 'fixed']),
    discountValue: z.int().min(1).max(100_000_000),
    maxDiscountPaise: z.int().min(1).nullish(),
    minOrderPaise: z.int().min(0).default(0),
    usageLimit: z.int().min(1).nullish(),
    perUserLimit: z.int().min(1).nullish(),
    startsAt: z.iso.datetime().nullish(),
    expiresAt: z.iso.datetime().nullish(),
    isActive: z.boolean().default(true),
  })
  .refine((v) => v.discountType !== 'percent' || v.discountValue <= 100, { message: 'A percentage cannot exceed 100', path: ['discountValue'] })
  .refine((v) => !v.startsAt || !v.expiresAt || new Date(v.startsAt) < new Date(v.expiresAt), { message: 'expiresAt must be after startsAt', path: ['expiresAt'] });

export const UpdateCouponBodySchema = z
  .object({
    description: z.string().trim().max(200),
    isActive: z.boolean(),
    expiresAt: z.iso.datetime().nullable(),
    usageLimit: z.int().min(1).nullable(),
    perUserLimit: z.int().min(1).nullable(),
    minOrderPaise: z.int().min(0),
  })
  .partial()
  .refine((v) => Object.values(v).some((x) => x !== undefined), 'Provide at least one field to update');

export type CouponDto = z.infer<typeof CouponSchema>;
export type CreateCouponBody = z.infer<typeof CreateCouponBodySchema>;
export type UpdateCouponBody = z.infer<typeof UpdateCouponBodySchema>;

export interface CouponEvaluation {
  couponId: string;
  code: string;
  discountPaise: number;
}

/** What the order module uses at checkout and payment time. */
export interface CouponPublicApi {
  /** Checks every rule and returns the discount. Throws COUPON_INVALID (422). Does not change any state. */
  evaluate(code: string, userId: string | null, subtotalPaise: number): Promise<CouponEvaluation>;
  /** Checkout: counts one use (under a row lock, so limits hold under concurrency). Idempotent per order. Returns the discount. */
  reserve(code: string, userId: string, orderId: string, subtotalPaise: number): Promise<number>;
  /** Payment succeeded: the use becomes permanent. Idempotent. */
  confirm(orderId: string): Promise<void>;
  /** Payment failed / order cancelled / refunded: the use is given back. Idempotent. */
  release(orderId: string): Promise<void>;
}

export const normalizeCode = (code: string): string => code.trim().toUpperCase();

function invalid(reason: string, message: string): AppError {
  return new AppError(422, 'COUPON_INVALID', message, { reason });
}

export function toCouponDto(c: CouponRow): CouponDto {
  return {
    id: c.id,
    code: c.code,
    description: c.description,
    discountType: c.discountType,
    discountValue: c.discountValue,
    maxDiscountPaise: c.maxDiscountPaise,
    minOrderPaise: c.minOrderPaise,
    usageLimit: c.usageLimit,
    usedCount: c.usedCount,
    perUserLimit: c.perUserLimit,
    startsAt: c.startsAt ? new Date(c.startsAt).toISOString() : null,
    expiresAt: c.expiresAt ? new Date(c.expiresAt).toISOString() : null,
    isActive: c.isActive,
  };
}

export class CouponService implements CouponPublicApi {
  constructor(
    private readonly db: DbPool,
    private readonly repo: CartRepository,
  ) {}

  async evaluate(code: string, userId: string | null, subtotalPaise: number): Promise<CouponEvaluation> {
    const coupon = await this.repo.findCouponByCode(normalizeCode(code));
    if (!coupon) throw invalid('not_found', 'Coupon not found');
    const userUses = userId ? await this.repo.countUserUses(coupon.id, userId) : null;
    const problem = findCouponProblem(coupon, { now: new Date(), subtotalPaise, userUses });
    if (problem) throw invalid(problem, COUPON_MESSAGES[problem]);
    return { couponId: coupon.id, code: coupon.code, discountPaise: computeDiscount(coupon, subtotalPaise) };
  }

  async reserve(code: string, userId: string, orderId: string, subtotalPaise: number): Promise<number> {
    return withTransaction(this.db, async (tx) => {
      const coupon = await this.repo.lockCouponByCode(normalizeCode(code), tx);
      if (!coupon) throw invalid('not_found', 'Coupon not found');

      const existing = await this.repo.findRedemptionByOrder(orderId, tx, true);
      if (existing) return existing.discountPaise; // retried checkout

      const userUses = await this.repo.countUserUses(coupon.id, userId, tx);
      const problem = findCouponProblem(coupon, { now: new Date(), subtotalPaise, userUses });
      if (problem) throw invalid(problem, COUPON_MESSAGES[problem]);

      const discountPaise = computeDiscount(coupon, subtotalPaise);
      await this.repo.insertRedemption({ couponId: coupon.id, userId, orderId, discountPaise }, tx);
      await this.repo.addUsed(coupon.id, 1, tx);
      return discountPaise;
    });
  }

  async confirm(orderId: string): Promise<void> {
    await withTransaction(this.db, async (tx) => {
      const redemption = await this.repo.findRedemptionByOrder(orderId, tx, true);
      if (redemption?.status === 'reserved') await this.repo.setRedemptionStatus(redemption.id, 'confirmed', tx);
    });
  }

  async release(orderId: string): Promise<void> {
    await withTransaction(this.db, async (tx) => {
      const peek = await this.repo.findRedemptionByOrder(orderId, tx);
      if (!peek || peek.status === 'released') return;
      // Same lock order as reserve(): coupon first, then its redemption. No deadlock.
      await this.repo.lockCouponById(peek.couponId, tx);
      const redemption = await this.repo.findRedemptionByOrder(orderId, tx, true);
      if (!redemption || redemption.status === 'released') return;
      await this.repo.setRedemptionStatus(redemption.id, 'released', tx);
      await this.repo.addUsed(redemption.couponId, -1, tx);
    });
  }

  // --- admin ---------------------------------------------------------------------

  async createCoupon(input: CreateCouponBody): Promise<CouponDto> {
    try {
      const row = await this.repo.insertCoupon({
        code: input.code,
        description: input.description,
        discountType: input.discountType,
        discountValue: input.discountValue,
        maxDiscountPaise: input.discountType === 'percent' ? (input.maxDiscountPaise ?? null) : null,
        minOrderPaise: input.minOrderPaise,
        usageLimit: input.usageLimit ?? null,
        perUserLimit: input.perUserLimit ?? null,
        startsAt: input.startsAt ? new Date(input.startsAt) : null,
        expiresAt: input.expiresAt ? new Date(input.expiresAt) : null,
        isActive: input.isActive,
      });
      return toCouponDto(row);
    } catch (err) {
      if ((err as { code?: string }).code === '23505') throw new AppError(409, 'COUPON_CODE_TAKEN', 'A coupon with this code already exists');
      throw err;
    }
  }

  async updateCoupon(id: string, input: UpdateCouponBody): Promise<{ before: CouponDto; after: CouponDto }> {
    return withTransaction(this.db, async (tx) => {
      const before = await this.repo.lockCouponById(id, tx);
      if (!before) throw new AppError(404, 'COUPON_NOT_FOUND', 'Coupon not found');
      if (input.usageLimit != null && input.usageLimit < before.usedCount) {
        throw new AppError(422, 'LIMIT_BELOW_USAGE', `This coupon was already used ${before.usedCount} times`);
      }
      await this.repo.patchCoupon(
        id,
        { ...input, expiresAt: input.expiresAt === undefined ? undefined : input.expiresAt === null ? null : new Date(input.expiresAt) },
        tx,
      );
      const after = (await this.repo.findCouponById(id, tx)) as CouponRow;
      return { before: toCouponDto(before), after: toCouponDto(after) };
    });
  }

  async listCoupons(query: PaginationQuery): Promise<Page<CouponDto>> {
    const { limit, offset } = toLimitOffset(query);
    const { rows, total } = await this.repo.listCoupons(limit, offset);
    return buildPage(rows.map(toCouponDto), total, query);
  }
}
