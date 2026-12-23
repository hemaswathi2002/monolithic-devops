# ShopSphere

**A production-minded e-commerce laboratory for DevOps, Platform Engineering, DevSecOps, SRE, and AI engineering.**

ShopSphere combines a useful Amazon-style shopping journey with a long-term engineering platform. The application is the workload; the repeatable, secure, observable, resilient, and recoverable platform is the learning objective.

```text
Modular Monolith
  -> Docker Compose
  -> KIND on a home server
  -> CI/CD + GitOps
  -> Observability + SRE
  -> Microservices
  -> AI assistant
  -> Chaos and incident labs
```

## Table of Contents

- [Goals](#goals)
- [Application Overview](#application-overview)
- [Application Architecture](#application-architecture)
- [Tech Stack](#tech-stack)
- [Repository Structure](#repository-structure)
- [Roadmap](#roadmap)
- [Weekly Workflow](#weekly-workflow)
- [Development Workflow](#development-workflow)
- [Home Server](#home-server)
- [AI Assistant](#ai-assistant)
- [Attack and Fix Labs](#attack-and-fix-labs)
- [Offensive Security Lab](#offensive-security-lab)
- [Skills and Interview Readiness](#skills-and-interview-readiness)
- [Project Rules](#project-rules)
- [Project Status](#project-status)

## Goals

By the end of 4-6 months, this project should demonstrate the ability to:

- Build a complete e-commerce journey.
- Containerize and deploy the application with Docker Compose and Kubernetes (KIND).
- Build CI/CD pipelines with security scanning and GitOps.
- Implement metrics, logs, traces, SLOs, and alerts.
- Break the system safely, detect failures, recover, and write postmortems.
- Split a modular monolith into microservices based on evidence.
- Deploy a cost-controlled AI assistant as an independent service.
- Explain major architecture decisions in an interview.

### Non-Goals

- This is not a production-ready Amazon clone.
- No real payments, customer data, or money are used.
- Microservices are not added for their own sake.
- Kafka, a service mesh, ELK, and Wazuh are optional investigations, not core milestones.

---

## Application Overview

### User Roles

| Role | Capabilities |
| --- | --- |
| **Customer** | Browse and search products, manage a wishlist and cart, apply coupons, complete checkout, track orders, and cancel or return orders. |
| **Admin** | Manage products, categories, inventory, coupons, orders, order statuses, and audit logs. |

### Customer Journey

```text
Browse/Search
  -> Product details
  -> Wishlist/cart
  -> Login
  -> Address
  -> Coupon
  -> Checkout
  -> Simulated payment
  -> Order confirmed
  -> Track order
  -> Cancel/return
```

Guest users can browse and use the cart. Login is required at checkout.

### Real-World Rules

- **Last-item protection:** Two simultaneous checkouts cannot purchase the final unit.
- **Stock reservation:** Stock is reserved for 10 minutes during checkout and released on payment failure or timeout.
- **Idempotent checkout:** A retry or duplicate click creates only one order.
- **Price snapshot:** Orders preserve purchase-time prices.
- **Order state machine:** `placed -> paid -> packed -> shipped -> delivered`
- **Cancellation:** Allowed only before shipping.
- **Returns:** Allowed after delivery within 7 days.
- **Coupon validation:** Expiry, usage limits, minimum order value, and one-coupon-per-order rules apply.
- **Payment confirmation:** Only the simulated payment webhook confirms payment.
- **Backend price calculation:** The frontend sends product IDs and quantities; the backend calculates totals.
- **Audit log:** Price, stock, coupon, and order-status changes are recorded.

---

## Application Architecture

```text
Customer / Admin Browser
        |
        v
React + Vite Frontend
  - Customer UI
  - Admin UI
  - AI chat panel
        |
        | REST API + JWT
        v
Node.js + Fastify
Modular Monolith
  |-- Identity
  |-- Catalog
  |-- Inventory
  |-- Cart
  |-- Order
  |-- Payment Simulation
  |-- Admin
  `-- Notification
        |
        +--> PostgreSQL
        +--> Redis

AI Chat -> AI Service -> PostgreSQL + pgvector
                       -> Catalog API
                       -> Small LLM API
```

### Modules

Eight backend modules each own exactly one PostgreSQL schema (eight schemas in total, plus `ai` in Phase 5).

| Module | Responsibility | Schema | Tables |
| --- | --- | --- | --- |
| **identity** | Registration, login, access/refresh tokens, roles, profile, and addresses | `identity` | `users`, `addresses`, `refresh_tokens` |
| **catalog** | Products, categories, search, filtering, and pagination | `catalog` | `products`, `categories` |
| **inventory** | Stock, reservations, release, restock, and low-stock state | `inventory` | `stock`, `reservations` |
| **cart** | Guest/user carts, wishlist, coupons, and coupon redemption | `cart` | `carts`, `cart_items`, `wishlist_items`, `coupons`, `coupon_redemptions` |
| **order** | Checkout attempts, orders, status history, cancellation, and returns | `orders` | `checkout_attempts`, `orders`, `order_items`, `status_history`, `returns` |
| **payment-sim** | Simulated payments, signed webhooks, and refunds | `payment` | `payments`, `payment_webhook_events` |
| **admin** | Administrative operations and audit trails | `admin` | `audit_logs` |
| **notification** | Reliable domain events through a transactional outbox | `notification` | `outbox` |
| **ai-service** (Phase 5) | Product and support assistant with RAG | `ai` | `documents` |

### Architecture Rules

- One module owns one database schema.
- No cross-schema foreign keys. References across modules are plain UUIDs validated through service interfaces. Foreign keys exist only inside a schema.
- Modules do not perform cross-module table joins.
- Modules communicate through service interfaces (each module's `index.ts`) before APIs are split.
- Modules never pass a database transaction to another module. The single documented exception is `notification.enqueue(event, { tx })` for the transactional outbox ([ADR-001](docs/architecture/adr-001-outbox-transaction.md)).
- Every order status change writes `orders.status_history` and an outbox event in the same transaction.
- PostgreSQL is the source of truth.
- Redis is only a cache, lock, or temporary-state store.
- Backend structure follows `Route -> Service -> Repository -> Database`.
- Routes never query the database directly.
- List APIs are paginated and all inputs are validated.
- The AI assistant is read-only; it cannot change orders, prices, stock, or coupons.

### Data Conventions

- **IDs:** UUIDv7 everywhere, generated by PostgreSQL 18's native `uuidv7()`.
- **Time:** `timestamptz`, stored and returned in UTC.
- **Money:** INR only, integer paise. Every money column ends in `_paise` (for example `price_paise`, `total_paise`). No floats. The frontend formats to ₹ for display only.
- **Deletion:** soft delete (`deleted_at`) for users, products, and categories. Orders, payments, refunds, and audit logs are never deleted.

### Authentication

- Access JWT: 15 minutes, sent in the `Authorization: Bearer` header.
- Refresh token: 7 days, sent in an `httpOnly`, `SameSite=Lax` cookie (`Secure` outside localhost) and rotated on every use.
- Only a hash of each refresh token is stored (`identity.refresh_tokens`: `user_id`, `expires_at`, `revoked_at`, `replaced_by_id`). Reusing a rotated token revokes the whole token family. Logout revokes the token.

### Checkout Flow

Checkout uses separate per-module transactions with compensation, not one large transaction.

1. The client sends `POST /checkout` with an `Idempotency-Key` header. The backend reads the cart; the client never sends prices.
2. A row in `orders.checkout_attempts` is created with that key and a `request_hash` of the cart contents. If the key was already used with the same hash, the existing result is returned. If it was used with a different hash, the response is `409 Conflict`.
3. Live prices are loaded and the coupon is validated, but not redeemed yet.
4. `inventory.reserve(checkout_ref, items, expires_at)` reserves stock for 10 minutes with a conditional atomic update.
5. `order.create(...)` creates the order with price and address snapshots.
6. `payment.create(...)` starts a simulated payment.
7. If any step fails, the reservation is released and the attempt is marked `failed`.
8. Only the signed payment webhook confirms or fails the payment.
9. On success, stock is committed, the coupon is redeemed (under a row lock and unique constraint), the purchased items and quantities are removed from the cart (items added later stay), and the status change and outbox event are written together.
10. On failure or expiry, the reservation is released and the cart is left intact so the customer can retry.
11. A background job releases expired reservations. This is the crash-recovery path.

### Order State Machine

```text
placed -> paid -> packed -> shipped -> delivered
placed -> payment_failed | cancelled (customer, admin, or reservation expiry)
paid | packed -> cancelled (refund + restock)
delivered -> return_requested (customer, within 7 days)
return_requested -> return_approved | return_rejected (admin, with reason)
return_approved -> returned (admin confirms receipt)
returned -> refunded (payment-sim refund; inventory restocks only here)
```

Only full-order returns are supported in Phase 1 (`orders.returns`).

### Microservice Split Path

| Version | Services |
| --- | --- |
| **v1** | Identity, catalog, inventory, cart, and order in one backend |
| **v2** | Auth service + remaining monolith |
| **v3** | Auth + cart + remaining monolith |
| **v4** | Auth + cart + order + catalog/inventory + AI service |

The split reuses module code, schemas, APIs, and tests. The added learning is networking, independent deployment, observability, and partial failure.

---

## Tech Stack

| Area | Technology |
| --- | --- |
| Frontend | React, Vite |
| Backend | Node.js, Fastify, REST, OpenAPI |
| AI Service | Python, FastAPI, RAG, pgvector |
| Database | PostgreSQL |
| Cache | Redis |
| Containers | Docker, Docker Compose |
| Kubernetes | KIND, kubectl, Helm, Ingress |
| CI/CD | GitHub Actions, Argo CD |
| DevSecOps | Trivy, Gitleaks, Semgrep, SBOM |
| Observability | Prometheus, Grafana, Loki, OpenTelemetry |
| Load and chaos | k6, controlled failure experiments |
| Server | Old laptop, 16 GB RAM, Ubuntu LTS |

---

## Repository Structure

```text
shopsphere/
├── frontend/                  # React + Vite (TypeScript, strict)
├── backend/                   # Fastify modular monolith (TypeScript, strict)
│   ├── migrations/            # Ordered SQL migrations
│   ├── seed/                  # Idempotent development seed data
│   └── src/modules/           # identity, catalog, inventory, cart, order, payment-sim, admin, notification
├── ai-service/                # AI service, added in Phase 5
├── infra/
│   ├── compose/               # Docker Compose configuration
│   ├── kind/                  # KIND cluster configuration
│   ├── helm/shopsphere/       # Helm chart
│   └── observability/         # Dashboards, alerts, and collector configuration
├── docs/
│   ├── architecture/          # Diagrams and architecture decision records
│   ├── runbooks/              # Operational procedures
│   ├── postmortems/           # Incident reviews
│   └── experiments/           # Attack-and-fix experiment cards
├── .github/workflows/         # CI pipelines
├── docker-compose.yml
└── README.md
```

---

## Roadmap

The roadmap covers 4-6 months. Each phase advances only after an exit gate is demonstrated.

| Phase | Build | Learn | Attack / Fix | Exit Gate |
| --- | --- | --- | --- | --- |
| **1. Application** | Modular monolith, schemas, migrations, seed data, tests, and checkout | REST, OpenAPI, PostgreSQL transactions and indexes, JWT, RBAC, Git workflows | Double checkout, last-item race, invalid status jump | Full journey works locally and tests pass |
| **2. Server + Docker** | Server hardening, Dockerfiles, Compose, reverse proxy, backup and restore | Linux, networking, DNS, HTTP/TLS, Docker networks and volumes | Database outage, volume loss, leaked secret, startup race | One command starts the stack; restore is proven |
| **3. Kubernetes** | KIND, Ingress, probes, limits, HPA, NetworkPolicy, auth service split | Pod/Service/Ingress flow, configuration, RBAC, PVC, rollout and rollback | CrashLoopBackOff, ImagePullBackOff, OOMKilled, selector mismatch | App runs on KIND and is reachable from another device |
| **4. CI/CD + DevSecOps** | GitHub Actions, scans, SBOM, Helm, Argo CD, cart service split | Pipeline gates, image tagging, GitOps, drift, rollback | Vulnerable image, committed secret, bad deploy, cluster drift | Commit-to-deploy traceability and rollback in under 5 minutes |
| **5. SRE + AI** | Metrics, logs, traces, SLOs, alerts, runbooks, k6, AI RAG service, order split | SLI/SLO, error budgets, incident debugging, RAG, AI cost metrics | Slow query, exhausted pool, hallucination, prompt injection, LLM outage | Incident diagnosis from telemetry; AI answers are grounded |
| **6. Chaos + Interview** | Final microservices, incident labs, postmortems, ADRs, capstone demo | Threat modeling, OWASP, recovery, capacity, trade-offs | Pod/DB failure, traffic spike, brute force, expired secret, AI spam | Live demo, recovery evidence, interview-ready explanations |

---

## Weekly Workflow

Every week should produce:

1. One deployed or demonstrable working change.
2. One break-and-fix experiment with evidence.
3. A short note or postmortem explaining the failure and recovery.
4. One plain-language answer to an interview question.

> A week with tutorials and no hands-on experiment does not count as progress.

### Daily Session Template

```text
Goal for this session:
Smallest experiment:
Expected result:
Actual result / error:
Root cause:
Fix:
What I learned:
Next step:
```

---

## Development Workflow

```text
Create branch
  -> Build one vertical slice
  -> Add/update tests
  -> Run locally
  -> Commit small, clear changes
  -> Push and open a Pull Request
  -> CI: tests + lint + security scans
  -> Review the diff
  -> Merge to main
  -> Build a versioned image
  -> Update Helm values
  -> Argo CD deploys to KIND
  -> Verify health, metrics, and the user journey
  -> Record evidence or a postmortem
```

### Branch and Commit Examples

```text
feature/catalog-search
feature/cart-checkout
fix/checkout-idempotency
infra/kind-ingress
docs/postmortem-db-outage
```

```text
feat(catalog): add paginated product search
fix(order): prevent duplicate checkout with an idempotency key
infra(k8s): add a readiness probe to the backend
docs(sre): add a checkout latency runbook
```

### Definition of Done

- The feature works through the real user journey.
- Tests cover the main rule and a failure case.
- No secrets or real customer data are committed.
- Logs and errors are understandable.
- Documentation or an ADR is updated when a consequential decision changes.
- Infrastructure changes have a known rollback or recovery path.

---

## Home Server

The old laptop is the ShopSphere server.

```text
Main Laptop
  Coding, kubectl, browser
        |
        | SSH + kubectl + Git
        v
Old Laptop Server
  Ubuntu LTS, static IP, SSH key login
        |
        +-- Docker
        +-- KIND Kubernetes
        |     +-- ShopSphere services
        |     +-- PostgreSQL + Redis
        |     +-- Ingress
        |     +-- Prometheus + Grafana + Loki
        |     +-- Argo CD
        `-- Backups
```

### Server Rules

- Keep the charger connected and disable sleep or hibernation.
- Use a static LAN IP.
- Allow SSH key login and disable password login after setup.
- Allow only required ports: SSH, HTTP, and HTTPS.
- Do not expose databases or monitoring publicly.
- Copy backups outside the server.
- Keep the host clean and run workloads in containers or Kubernetes.

### Resource Budget

| Component | Budget |
| --- | --- |
| Ubuntu OS | 2 GB |
| KIND and Kubernetes | 3 GB |
| Application services | 3 GB |
| PostgreSQL and Redis | 2 GB |
| Monitoring | 3 GB |
| AI service | 1 GB |
| Free buffer | 2 GB |

---

## AI Assistant

The AI assistant is a separate deployable service, isolated from checkout.

### Capabilities

- Product discovery: "Running shoes under 3000".
- Product comparison and explanation.
- Return and refund policy answers.
- Read-only order-status help for authenticated users.

### Safety and Cost Controls

- Read-only access; it cannot place or cancel orders or create coupons.
- Live price and stock are verified through the catalog API.
- Only the top matching documents are sent to the model.
- Output length and per-user request rates are limited.
- Common FAQ answers are cached.
- Mock LLM mode is used for development, tests, and CI.
- Token usage and estimated cost are exposed as metrics.
- Normal search and checkout continue if the AI service is unavailable.

---

## Attack and Fix Labs

Minimum incident set:

- Kill the auth pod during login.
- Stop PostgreSQL and restore from backup.
- Deploy a bad image and roll back.
- Use a wrong or expired secret.
- Generate traffic with k6 and observe HPA behavior.
- Introduce a slow catalog query and fix it with indexing or caching.
- Brute-force login and verify rate limiting.
- Stop the cart service and verify checkout fails safely.
- Prompt-inject the AI assistant and verify refusal.
- Simulate an LLM outage and verify fallback behavior.

For each lab, record the hypothesis, blast radius, detection, timeline, mitigation, recovery, verification, and follow-up.

---

## Offensive Security Lab

> Test only your own server, domain, and GitHub repository. Use fake secrets in attack simulations.

| Tool / Attack | Use in ShopSphere | Phase |
| --- | --- | --- |
| **Shodan** | Check public exposure of the owned IP/domain, open ports, banners, and forgotten services | Phase 6 |
| **Amass** | Enumerate owned subdomains and find forgotten admin or monitoring endpoints | Phase 6 |
| **Honeypot / Canary** | Use fake admin paths, a canary secret, or an isolated Cowrie SSH honeypot | Phase 6 |
| **CI/CD Poisoning** | Simulate a poisoned pipeline, dependency confusion, or artifact tampering in a lab branch or fork | Phase 4 |

### CI/CD Poisoning Defenses

- Protect branches and require Pull Request review; do not push directly to `main`.
- Pin GitHub Actions to commit SHAs instead of floating tags.
- Use least-privilege `GITHUB_TOKEN` permissions and OIDC instead of long-lived keys.
- Make secrets unavailable to fork Pull Requests.
- Apply CODEOWNERS rules to workflows and infrastructure.
- Gate merges with Trivy, Gitleaks, and Semgrep.
- Deploy only signed or digest-pinned verified images.

### Exposure Lab Flow

```text
Expose the app through a domain or tunnel
  -> Enumerate owned subdomains with Amass
  -> Check owned public exposure with Shodan
  -> Close or protect databases, monitoring, and admin surfaces
  -> Re-scan and record evidence of reduced attack surface
```

---

## Skills and Interview Readiness

### Strong Hands-On Areas

| Area | Evidence |
| --- | --- |
| Linux and networking | SSH hardening, firewall, DNS, HTTP/TLS, and real-server resource debugging |
| Docker | Multi-stage builds, Compose networks and volumes, health checks, backup and restore |
| Kubernetes | Ingress, probes, limits, HPA, RBAC, NetworkPolicy, Helm, rollout and rollback |
| CI/CD and GitOps | GitHub Actions, security gates, Argo CD, drift detection, traceable deployment |
| DevSecOps | Scanning, SBOM, secret defense, CI/CD poisoning labs, Shodan/Amass exposure labs |
| SRE and observability | Prometheus, Grafana, Loki, tracing, SLI/SLO, alerts, runbooks, and postmortems |
| Application architecture | Modular monolith to microservices, idempotency, races, and schema ownership |
| PostgreSQL | Schema design, indexing, slow queries, backup and restore, and pgvector |
| AI deployment | RAG, prompt-injection defense, cost and latency metrics, and LLM fallback |
| Incident handling | Detect, mitigate, recover, verify, and document failure labs |

### Working Knowledge

- AWS concepts mapped from KIND: EKS, ECR, RDS, ALB, and IAM.
- Terraform: add a small optional lab after Kubernetes is strong.
- Kafka and service mesh: study concepts only, rather than treating them as core operations.

### Target Roles

- DevOps Engineer
- SRE
- Platform Engineer
- DevSecOps Engineer

### Final Capstone Demonstration

1. Ask the AI assistant for a product and complete checkout.
2. Show commit -> CI scans -> versioned image -> Argo CD -> KIND deployment.
3. Show latency, errors, saturation, and AI cost dashboards.
4. Inject a controlled failure.
5. Detect it through alerts or telemetry and follow the runbook.
6. Recover and verify that no order is duplicated or lost.
7. Roll back a bad deployment live.
8. Explain monolith versus microservices using project evidence.

---

## Project Rules

- Build one vertical slice at a time.
- Add infrastructure only when a real problem appears.
- Measure outcomes, not tool count.
- Never commit secrets or real customer data.
- Green pods do not prove reliability; verify user journeys and data correctness.
- Back up before destructive tests and verify restoration.
- Document consequential decisions as ADRs.
- A failed experiment with good evidence is still progress.

---

## Project Status

- [ ] Phase 1: Application foundation
- [ ] Phase 2: Home server and Docker Compose
- [ ] Phase 3: Kubernetes on KIND and auth split
- [ ] Phase 4: CI/CD, DevSecOps, GitOps, and cart split
- [ ] Phase 5: SRE, AI assistant, and order split
- [ ] Phase 6: Chaos labs, capstone, and interview preparation

**Current phase:** Phase 1 (application) is fully built and its automated tests pass. It is waiting for your manual review: walk through [docs/manual-test-checklist.md](docs/manual-test-checklist.md), then tick the Phase 1 box above.  
**Next step:** Phase 2 (server hardening, production Dockerfiles, reverse proxy, backup and restore). Not started on purpose.

## Local Development

Requirements: Docker Desktop (or Docker Engine) with Compose v2.

```bash
cp .env.example .env        # then change the placeholder secrets
docker compose up --build   # postgres, redis, backend, and frontend with hot reload
```

| URL | What |
| --- | --- |
| http://localhost:5173 | Frontend |
| http://localhost:3000/api/v1/health/live | Liveness (process is up) |
| http://localhost:3000/api/v1/health/ready | Readiness (PostgreSQL + Redis reachable) |
| http://localhost:3000/docs | OpenAPI / Swagger UI |

If a host port is already taken, change `BACKEND_PORT`, `FRONTEND_PORT`, `POSTGRES_HOST_PORT` or `REDIS_HOST_PORT` in `.env`, and keep `CORS_ORIGINS` matched to the frontend port. Swagger UI is also available through the frontend at `/docs`. After changing `package.json`, rebuild with `docker compose up --build -V` so the container's `node_modules` volume is refreshed.

### What you can do (Phase 1)

Sign in with a seeded demo account (the `SEED_*` values in your `.env`; defaults `admin@shopsphere.local` and `customer@shopsphere.local`, passwords as you set them), or create an account.

| Area | Customer | Admin |
| --- | --- | --- |
| Shop | Browse, search, filter by category and price, sort, product pages with live stock | Manage products (create, change price, hide), categories |
| Cart | Guest or signed-in cart, quantities, coupons, a wishlist; a guest cart merges when you sign in | Manage coupons (percent or fixed, limits, expiry) |
| Checkout | Pick an address, place the order (stock held for 10 minutes), pay on a simulated payment page | Adjust stock with a reason |
| Orders | Track status, cancel before shipping, request a return within 7 days of delivery | Move orders through packed, shipped, delivered; approve or reject returns, refund |
| Trust | Prices and totals are always calculated by the server | Audit log of every price, stock, coupon and status change; notification outbox |

How sessions work: the access token (15 minutes) is kept only in browser memory. The refresh token (7 days) is an `httpOnly`, `SameSite=Lax` cookie limited to `/api/v1/auth`, and it is replaced on every use. If an old refresh token is ever presented again, the server treats it as stolen and revokes that whole session. Login is limited to 5 failed attempts per 15 minutes per email and IP (counted in Redis; if Redis is down, login keeps working).

### API

The complete, always-current contract is the OpenAPI document at `/docs` (Swagger UI) and `/docs/json`. Money is always integer paise.

| Module | Endpoints (under `/api/v1`) |
| --- | --- |
| health | `GET /health/live`, `GET /health/ready` |
| identity | `POST /auth/register`, `/auth/login`, `/auth/refresh`, `/auth/logout`; `GET/PATCH /me`; `GET/POST /me/addresses`, `PATCH/DELETE /me/addresses/:id` |
| catalog | `GET /products` (`q`, `category`, `minPrice`, `maxPrice`, `sort`, `page`, `pageSize`), `GET /products/:idOrSlug`, `GET /categories` |
| cart | `GET /cart`, `POST /cart/items`, `PATCH/DELETE /cart/items/:productId`, `POST/DELETE /cart/coupon`, `POST /cart/merge`; guests send `X-Cart-Token` |
| wishlist | `GET /wishlist`, `PUT/DELETE /wishlist/:productId` |
| order | `POST /checkout` (needs an `Idempotency-Key` header), `GET /orders`, `GET /orders/:id`, `POST /orders/:id/cancel`, `POST /orders/:id/return` |
| payment-sim | `GET /payments/:id`, `POST /payment-sim/payments/:id/simulate`, `POST /webhooks/payment` (HMAC-signed, no JWT) |
| admin | `/admin/products`, `/admin/categories`, `/admin/inventory`, `/admin/coupons`, `/admin/orders` (+ `/:id/status`), `/admin/audit-logs`, `/admin/outbox` |

Design notes: [ADR-001 outbox](docs/architecture/adr-001-outbox-transaction.md) and [ADR-002 checkout with compensation](docs/architecture/adr-002-checkout-compensation.md).

### The three Phase 1 attack-and-fix labs

They run through the real API against real PostgreSQL and Redis: `docker compose exec backend npx vitest run test/labs`.

| Attack | What the test does | Why it holds |
| --- | --- | --- |
| **Double checkout** | 10 identical checkout requests at once, then a late retry; 5 simultaneous payments | One unique `(user, Idempotency-Key)`; payment webhook events are recorded once |
| **Last-item race** | 15 customers buy the last unit at the same instant; a 12-customer crowd buys limited stock; a coupon with one use left | One conditional `UPDATE` for stock, a row lock for coupons, CHECK constraints as the last line of defence |
| **Invalid status jump** | Ship an unpaid order, deliver without shipping, go backwards, revive a closed order, forge a payment | The state machine is data and every change goes through one function; only the signed webhook can mark an order paid |

How sessions work: the access token (15 minutes) is kept only in browser memory. The refresh token (7 days) is an `httpOnly`, `SameSite=Lax` cookie limited to `/api/v1/auth`, and it is replaced on every use. If an old refresh token is ever presented again, the server treats it as stolen and revokes that whole session. Login is limited to 5 failed attempts per 15 minutes per email and IP (counted in Redis; if Redis is down, login keeps working).

The backend runs migrations and seed data on startup. Useful commands:

```bash
docker compose exec backend npm run migrate   # apply pending migrations
docker compose exec backend npm run seed      # re-run idempotent seeds
docker compose exec backend npm test          # Vitest (unit + integration, about 2 minutes)
docker compose exec backend npm run test:unit # fast tests only, no database needed
docker compose exec backend npm run typecheck
docker compose exec backend npm run lint
```
