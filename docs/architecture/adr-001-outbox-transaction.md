# ADR-001: The notification outbox may share the caller's transaction

- **Status:** Accepted
- **Date:** 2026-12-23
- **Deciders:** ShopSphere maintainers

## Context

ShopSphere is a modular monolith. Each module owns exactly one PostgreSQL schema, and the rules are:

- no cross-schema foreign keys or joins;
- modules call each other only through service interfaces;
- **modules never pass a database transaction to another module.**

The transaction rule keeps every module's consistency boundary local. Then splitting a module into its own service later (README: "Microservice Split Path") does not silently break an invariant that relied on a shared transaction. Checkout follows the rule: it uses separate per-module transactions with compensation, and reservation expiry is the crash-recovery path.

Domain events break the rule. Examples are `order.placed`, `order.paid`, `order.cancelled` and `order.refunded`. An event must be recorded **if and only if** the state change that caused it commits. The alternatives below all fail that test:

| Option | Failure mode |
| --- | --- |
| Commit the state change, then write the event in a second transaction | A crash between the two commits loses the event (the order is paid but no notification is sent). |
| Write the event first, then the state change | A rollback leaves an event for something that never happened. |
| Publish directly to a broker or send email inside the request | Same dual-write problem. It also couples request latency to an external system. |
| Two-phase commit | Not available across our components, and too much complexity for this project. |

## Decision

`notification.enqueue(event, { tx })` accepts the **caller's** transaction handle. The caller then inserts into `notification.outbox` in the same transaction as its own state change. This is the transactional outbox pattern.

This is the **only** permitted exception to the "no transaction passing between modules" rule. Specifically:

1. Only `notification.enqueue` accepts a foreign transaction. No other public service method in any module may take a `tx` parameter from another module.
2. `enqueue` performs a single `INSERT` into `notification.outbox`. It never reads or locks data owned by the caller, and it never calls other modules.
3. Every order status change writes `orders.status_history` and calls `notification.enqueue` in the **same** transaction.
4. A background dispatcher (`SELECT ... FOR UPDATE SKIP LOCKED`) delivers pending events with retries and backoff, so delivery is at least once. Consumers must therefore be idempotent, keyed by event `id`.
5. The exception is enforced by code review and documented on the `enqueue` signature.

## Consequences

**Positive**

- Event recording is atomic with the state change. No lost events and no phantom events.
- Notification delivery is decoupled from request latency and from failures in delivery channels.
- The outbox table gives a durable, inspectable audit of what was emitted (`GET /admin/outbox`).

**Negative**

- The notification module's write path is tied to the caller's database. The notification module cannot move to a different database without changing this contract.
- At-least-once delivery means duplicates are possible. Consumers must deduplicate.

## Microservices migration

When modules are split into services (Phases 3–6), the shared-transaction exception goes away. It is replaced by a **local outbox per service**:

- Each service owns an `outbox` table **in its own schema or database** (for example `orders.outbox`, `payment.outbox`) and writes to it in its own local transaction.
- Each service runs its own relay, which publishes from its local outbox to the transport (HTTP webhook, queue or broker) at least once.
- The notification service becomes a consumer of those events instead of a table that other services write into.

The calling code keeps the same shape (`enqueue(event, { tx })`). Only the implementation behind the interface changes, from "insert into `notification.outbox`" to "insert into this service's own outbox". This is why the exception is narrowly defined now.
