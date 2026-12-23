# ADR-002: Checkout uses separate transactions with compensation

- **Status:** Accepted
- **Date:** 2026-12-23

## Context

Checkout touches five modules, each owning its own schema: cart (coupons), inventory (stock), order, payment, and notification. A single database transaction across all of them would work in a monolith, but it would:

- tie the modules together at the database level, which breaks the rule "no cross-module tables, no passing transactions" ([ADR-001](adr-001-outbox-transaction.md));
- make the Phase 3-6 service split much harder, because that transaction cannot span services.

## Decision

Checkout is a sequence of **small, local transactions**. Each step is **idempotent**, and each has an **undo** (compensation):

| Step | Module | Undo |
| --- | --- | --- |
| 1. Record the attempt (`Idempotency-Key`, `request_hash`) | order | mark the attempt `failed` |
| 2. Reserve stock for 10 minutes (one conditional `UPDATE`) | inventory | `release(orderId)` |
| 3. Reserve one coupon use (under the coupon row lock) | cart | `release(orderId)` |
| 4. Create the order, snapshots, history row and outbox event (one transaction) | order (+ outbox exception) | cancel the order |
| 5. Create the pending payment | payment-sim | cancel the order |

If any step throws, the compensations run in reverse and the attempt is marked `failed`. The customer's cart is untouched, so they can retry with a **new** key.

The order id is generated **up front** and used as the reference for the stock reservation, the coupon redemption, the payment and the order itself. That makes every step idempotent per order and every undo addressable.

### Idempotency
`orders.checkout_attempts` has a unique `(user_id, idempotency_key)`.
`request_hash` is a SHA-256 of the address, the cart lines and the coupon.

- same key, same request: the existing order is returned (`200`, `Idempotent-Replayed: true`);
- same key, different request: `409 IDEMPOTENCY_KEY_REUSED`, never the old order silently;
- same key while the first request is still running: `409 CHECKOUT_IN_PROGRESS`;
- same key after a failure: `409 CHECKOUT_FAILED`; use a new key.

### Crash recovery
A process can die between steps. Nothing is lost or stuck:

- **Reservation expiry (10 minutes)** is the primary recovery: a background job cancels unpaid orders and releases their stock, coupon use and pending payment.
- **Stale-attempt sweeper:** an attempt still `processing` after 2 minutes is repaired. No order yet: release stock and coupon, mark failed. Order but no payment: cancel it. Order and payment: mark it completed.
- The inventory sweeper (60 s grace) is a backstop for the stock itself.

### Payment is confirmed only by the signed webhook
`placed -> paid` is allowed for the `system` actor only, and only the HMAC-verified webhook acts as the system for this. The webhook is idempotent per event id (with a short processing lease against parallel duplicates) and retry-safe: the event stays "unprocessed" until the order module has applied it, so the provider's retry finishes a half-applied delivery. Every follow-up (commit stock, confirm coupon, clear the purchased cart items) is idempotent.

### Late and conflicting payments
- Payment arrives for an order already cancelled or expired: it is **refunded automatically**.
- Payment arrives after the stock hold lapsed: stock is re-taken from free stock if any remains; otherwise the order is cancelled and refunded (`out_of_stock_after_payment`). Stock never goes negative (the database CHECK also forbids it).

### Order status changes
Every status change goes through one function. In one transaction it locks the order row, checks the state machine, updates the status, writes `orders.status_history` and enqueues the outbox event. The follow-up effects (stock, coupon, refund, audit) run after the commit and are idempotent.

## Consequences

**Positive**
- No cross-module transaction; modules can be split into services later with the same interfaces.
- Every race the labs try (double click, last item, coupon limit, payment vs expiry, ship vs cancel) is decided by one row lock or one conditional `UPDATE`, and covered by a test.

**Negative / accepted**
- There are brief windows where the system is "between steps" (for example stock reserved, order not yet created). They are bounded by the 2-minute attempt deadline and the 10-minute reservation.
- Post-commit effects run in the request that caused the change. If one fails after the status was committed (for example a refund call), the request returns an error although the status changed. For payment results the provider retry re-runs the effects. For admin and customer actions the status history shows what happened, and the operation can be repaired by hand. A durable "pending effects" queue is a Phase 5 candidate if the incident labs show a need.
- The audit write is best effort: it is logged loudly on failure rather than failing the business action. `orders.status_history` is the durable record for order changes.
