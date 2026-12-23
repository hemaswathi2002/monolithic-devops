import { describe, expect, it } from 'vitest';
import { ADMIN_TARGET_STATUSES, checkTransition, isTerminal, isWithinReturnWindow, nextStatuses, ORDER_STATUSES, type ActorType, type OrderStatus } from './order.state.js';

const ACTORS: ActorType[] = ['customer', 'admin', 'system'];

describe('order state machine', () => {
  it('allows the happy path in order, by the right actors', () => {
    expect(checkTransition('placed', 'paid', 'system')).toBe('ok');
    expect(checkTransition('paid', 'packed', 'admin')).toBe('ok');
    expect(checkTransition('packed', 'shipped', 'admin')).toBe('ok');
    expect(checkTransition('shipped', 'delivered', 'admin')).toBe('ok');
  });

  it('only the system can mark an order paid or payment_failed (no customer, no admin)', () => {
    for (const to of ['paid', 'payment_failed'] as const) {
      expect(checkTransition('placed', to, 'customer')).toBe('forbidden_actor');
      expect(checkTransition('placed', to, 'admin')).toBe('forbidden_actor');
      expect(checkTransition('placed', to, 'system')).toBe('ok');
    }
  });

  it('INVALID STATUS JUMPS are rejected: nothing skips a step', () => {
    const jumps: [OrderStatus, OrderStatus][] = [
      ['placed', 'packed'],
      ['placed', 'shipped'],
      ['placed', 'delivered'],
      ['paid', 'shipped'],
      ['paid', 'delivered'],
      ['packed', 'delivered'],
      ['shipped', 'paid'],
      ['delivered', 'shipped'],
      ['delivered', 'refunded'],
      ['delivered', 'cancelled'],
      ['paid', 'placed'],
      ['placed', 'refunded'],
      ['return_requested', 'returned'],
      ['return_approved', 'refunded'],
    ];
    for (const [from, to] of jumps) {
      for (const actor of ACTORS) expect(checkTransition(from, to, actor), `${from} -> ${to} by ${actor}`).toBe('invalid_transition');
    }
  });

  it('cancellation is allowed only before shipping', () => {
    for (const from of ['placed', 'paid', 'packed'] as const) expect(checkTransition(from, 'cancelled', 'customer')).toBe('ok');
    for (const from of ['shipped', 'delivered', 'return_requested', 'refunded'] as const) {
      expect(checkTransition(from, 'cancelled', 'customer')).toBe('invalid_transition');
      expect(checkTransition(from, 'cancelled', 'admin')).toBe('invalid_transition');
    }
  });

  it('the return flow: customer requests, admin decides, admin receives, admin refunds', () => {
    expect(checkTransition('delivered', 'return_requested', 'customer')).toBe('ok');
    expect(checkTransition('delivered', 'return_requested', 'admin')).toBe('forbidden_actor');
    expect(checkTransition('return_requested', 'return_approved', 'admin')).toBe('ok');
    expect(checkTransition('return_requested', 'return_approved', 'customer')).toBe('forbidden_actor');
    expect(checkTransition('return_requested', 'return_rejected', 'admin')).toBe('ok');
    expect(checkTransition('return_approved', 'returned', 'admin')).toBe('ok');
    expect(checkTransition('returned', 'refunded', 'admin')).toBe('ok');
    expect(checkTransition('returned', 'refunded', 'customer')).toBe('forbidden_actor');
  });

  it('terminal states have no way out', () => {
    for (const s of ['payment_failed', 'cancelled', 'return_rejected', 'refunded'] as const) {
      expect(isTerminal(s)).toBe(true);
      for (const to of ORDER_STATUSES) for (const actor of ACTORS) expect(checkTransition(s, to, actor)).toBe('invalid_transition');
    }
  });

  it('every non-terminal state has a way forward, and every target is a known status', () => {
    for (const s of ORDER_STATUSES) {
      for (const to of nextStatuses(s)) expect(ORDER_STATUSES).toContain(to);
      if (!isTerminal(s)) expect(nextStatuses(s).length).toBeGreaterThan(0);
    }
  });

  it('an order cannot stay stuck: from `placed` there is always an exit', () => {
    expect(nextStatuses('placed')).toEqual(expect.arrayContaining(['paid', 'payment_failed', 'cancelled']));
  });

  it('admin-requestable targets never include the system-only ones', () => {
    expect(ADMIN_TARGET_STATUSES).not.toContain('paid');
    expect(ADMIN_TARGET_STATUSES).not.toContain('payment_failed');
    expect(ADMIN_TARGET_STATUSES).not.toContain('return_requested');
  });
});

describe('return window', () => {
  const delivered = new Date('2026-06-01T12:00:00Z');
  it('is open for 7 days after delivery, including the deadline moment', () => {
    expect(isWithinReturnWindow(delivered, new Date('2026-06-08T12:00:00Z'), 7)).toBe(true);
    expect(isWithinReturnWindow(delivered, new Date('2026-06-05T00:00:00Z'), 7)).toBe(true);
  });
  it('closes right after', () => {
    expect(isWithinReturnWindow(delivered, new Date('2026-06-08T12:00:01Z'), 7)).toBe(false);
  });
});
