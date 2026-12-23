/** Pure coupon rules. No I/O, so every rule is unit-testable. */

export type DiscountType = 'percent' | 'fixed';

export interface CouponRules {
  code: string;
  discountType: DiscountType;
  /** percent: 1-100. fixed: paise. */
  discountValue: number;
  maxDiscountPaise: number | null;
  minOrderPaise: number;
  usageLimit: number | null;
  usedCount: number;
  perUserLimit: number | null;
  startsAt: Date | null;
  expiresAt: Date | null;
  isActive: boolean;
}

export type CouponProblem =
  | 'inactive'
  | 'not_started'
  | 'expired'
  | 'min_order'
  | 'usage_limit'
  | 'user_limit';

export const COUPON_MESSAGES: Record<CouponProblem, string> = {
  inactive: 'This coupon is not active',
  not_started: 'This coupon is not valid yet',
  expired: 'This coupon has expired',
  min_order: 'Your order is below the minimum amount for this coupon',
  usage_limit: 'This coupon has reached its usage limit',
  user_limit: 'You have already used this coupon the maximum number of times',
};

/** Discount in paise. Never negative and never more than the subtotal. */
export function computeDiscount(rules: Pick<CouponRules, 'discountType' | 'discountValue' | 'maxDiscountPaise'>, subtotalPaise: number): number {
  const raw = rules.discountType === 'percent' ? Math.floor((subtotalPaise * rules.discountValue) / 100) : rules.discountValue;
  const capped = rules.maxDiscountPaise === null ? raw : Math.min(raw, rules.maxDiscountPaise);
  return Math.max(0, Math.min(capped, subtotalPaise));
}

/**
 * First rule the coupon breaks, or null if it can be used.
 * `userUses` is how many reserved/confirmed redemptions this user already has; pass null for guests
 * (the per-user limit is then checked at checkout, when the user is known).
 */
export function findCouponProblem(rules: CouponRules, ctx: { now: Date; subtotalPaise: number; userUses: number | null }): CouponProblem | null {
  if (!rules.isActive) return 'inactive';
  if (rules.startsAt && ctx.now < rules.startsAt) return 'not_started';
  if (rules.expiresAt && ctx.now >= rules.expiresAt) return 'expired';
  if (ctx.subtotalPaise < rules.minOrderPaise) return 'min_order';
  if (rules.usageLimit !== null && rules.usedCount >= rules.usageLimit) return 'usage_limit';
  if (rules.perUserLimit !== null && ctx.userUses !== null && ctx.userUses >= rules.perUserLimit) return 'user_limit';
  return null;
}
