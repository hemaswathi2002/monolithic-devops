import { describe, expect, it } from 'vitest';
import { computeDiscount, findCouponProblem, type CouponRules } from './coupon.logic.js';

const base: CouponRules = {
  code: 'TEST',
  discountType: 'percent',
  discountValue: 10,
  maxDiscountPaise: null,
  minOrderPaise: 0,
  usageLimit: null,
  usedCount: 0,
  perUserLimit: null,
  startsAt: null,
  expiresAt: null,
  isActive: true,
};
const ctx = { now: new Date('2026-06-15T12:00:00Z'), subtotalPaise: 100_000, userUses: 0 };

describe('computeDiscount', () => {
  it('percent: rounds down to whole paise', () => {
    expect(computeDiscount({ ...base, discountValue: 10 }, 99_999)).toBe(9_999);
    expect(computeDiscount({ ...base, discountValue: 33 }, 101)).toBe(33);
  });
  it('percent: respects the maximum discount cap', () => {
    expect(computeDiscount({ ...base, discountValue: 50, maxDiscountPaise: 20_000 }, 100_000)).toBe(20_000);
  });
  it('fixed: gives the fixed amount', () => {
    expect(computeDiscount({ ...base, discountType: 'fixed', discountValue: 20_000 }, 100_000)).toBe(20_000);
  });
  it('never exceeds the subtotal, so a total can never go negative', () => {
    expect(computeDiscount({ ...base, discountType: 'fixed', discountValue: 500_000 }, 100_000)).toBe(100_000);
    expect(computeDiscount({ ...base, discountValue: 100 }, 12_345)).toBe(12_345);
  });
  it('is zero for an empty subtotal', () => {
    expect(computeDiscount(base, 0)).toBe(0);
  });
  it('always returns an integer', () => {
    for (const subtotal of [1, 7, 99, 12_345, 99_999]) {
      expect(Number.isInteger(computeDiscount({ ...base, discountValue: 7 }, subtotal))).toBe(true);
    }
  });
});

describe('findCouponProblem', () => {
  it('accepts a valid coupon', () => {
    expect(findCouponProblem(base, ctx)).toBeNull();
  });
  it('rejects an inactive coupon', () => {
    expect(findCouponProblem({ ...base, isActive: false }, ctx)).toBe('inactive');
  });
  it('rejects before the start and at/after the expiry (expiry instant is exclusive)', () => {
    expect(findCouponProblem({ ...base, startsAt: new Date('2026-07-01T00:00:00Z') }, ctx)).toBe('not_started');
    expect(findCouponProblem({ ...base, expiresAt: new Date('2026-06-15T12:00:00Z') }, ctx)).toBe('expired');
    expect(findCouponProblem({ ...base, expiresAt: new Date('2026-06-15T12:00:01Z') }, ctx)).toBeNull();
  });
  it('enforces the minimum order value (equal is fine)', () => {
    expect(findCouponProblem({ ...base, minOrderPaise: 100_001 }, ctx)).toBe('min_order');
    expect(findCouponProblem({ ...base, minOrderPaise: 100_000 }, ctx)).toBeNull();
  });
  it('enforces the total usage limit', () => {
    expect(findCouponProblem({ ...base, usageLimit: 5, usedCount: 5 }, ctx)).toBe('usage_limit');
    expect(findCouponProblem({ ...base, usageLimit: 5, usedCount: 4 }, ctx)).toBeNull();
  });
  it('enforces the per-user limit, and skips it for guests', () => {
    expect(findCouponProblem({ ...base, perUserLimit: 1 }, { ...ctx, userUses: 1 })).toBe('user_limit');
    expect(findCouponProblem({ ...base, perUserLimit: 1 }, { ...ctx, userUses: null })).toBeNull();
  });
});
