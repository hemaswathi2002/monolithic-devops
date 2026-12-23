/**
 * The order state machine, as data. Every status change in the system goes through `checkTransition`.
 *
 *   placed ──> paid ──> packed ──> shipped ──> delivered ──> return_requested ──> return_approved ──> returned ──> refunded
 *     │          │         │                                        └──> return_rejected
 *     │          └─────────┴──> cancelled (refund + restock)
 *     ├──> payment_failed
 *     └──> cancelled (stock released)
 */

export const ORDER_STATUSES = [
  'placed',
  'payment_failed',
  'paid',
  'packed',
  'shipped',
  'delivered',
  'cancelled',
  'return_requested',
  'return_approved',
  'return_rejected',
  'returned',
  'refunded',
] as const;
export type OrderStatus = (typeof ORDER_STATUSES)[number];
export type ActorType = 'customer' | 'admin' | 'system';

/** from -> to -> who may do it. A missing entry means the change is not allowed at all. */
const TRANSITIONS: Readonly<Record<OrderStatus, Readonly<Partial<Record<OrderStatus, readonly ActorType[]>>>>> = {
  // `paid` and `payment_failed` can only be set by the system, in reaction to the signed payment webhook.
  placed: { paid: ['system'], payment_failed: ['system'], cancelled: ['customer', 'admin', 'system'] },
  paid: { packed: ['admin'], cancelled: ['customer', 'admin', 'system'] },
  packed: { shipped: ['admin'], cancelled: ['customer', 'admin'] },
  // Cancellation is allowed only before shipping.
  shipped: { delivered: ['admin'] },
  delivered: { return_requested: ['customer'] },
  return_requested: { return_approved: ['admin'], return_rejected: ['admin'] },
  return_approved: { returned: ['admin'] },
  returned: { refunded: ['admin'] },
  payment_failed: {},
  cancelled: {},
  return_rejected: {},
  refunded: {},
};

export type TransitionCheck = 'ok' | 'invalid_transition' | 'forbidden_actor';

export function checkTransition(from: OrderStatus, to: OrderStatus, actor: ActorType): TransitionCheck {
  const allowedActors = TRANSITIONS[from][to];
  if (!allowedActors) return 'invalid_transition';
  return allowedActors.includes(actor) ? 'ok' : 'forbidden_actor';
}

export const nextStatuses = (from: OrderStatus): OrderStatus[] => Object.keys(TRANSITIONS[from]) as OrderStatus[];
export const isTerminal = (status: OrderStatus): boolean => nextStatuses(status).length === 0;

/** Statuses an admin may request through the admin API. */
export const ADMIN_TARGET_STATUSES = ['packed', 'shipped', 'delivered', 'cancelled', 'return_approved', 'return_rejected', 'returned', 'refunded'] as const;

/** Statuses from which a cancel has to give money and stock back, because the customer already paid. */
export const PAID_STATUSES: readonly OrderStatus[] = ['paid', 'packed'];

export const RETURN_WINDOW_DAYS_DEFAULT = 7;

/** A return can be requested for 7 days after delivery. The deadline itself is still inside the window. */
export function isWithinReturnWindow(deliveredAt: Date, now: Date, windowDays: number): boolean {
  return now.getTime() <= deliveredAt.getTime() + windowDays * 24 * 60 * 60 * 1000;
}
