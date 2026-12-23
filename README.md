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

| Module | Responsibility | Tables |
| --- | --- | --- |
| **identity** | Registration, login, JWT, roles, profile, and addresses | `identity.users`, `identity.addresses` |
| **catalog** | Products, categories, search, filtering, and pagination | `catalog.products`, `catalog.categories` |
| **inventory** | Stock, reservations, release, and low-stock state | `inventory.stock`, `inventory.reservations` |
| **cart** | Cart, wishlist, and coupon validation | `cart.cart_items`, `cart.wishlist_items`, `cart.coupons` |
| **order** | Checkout, orders, status history, cancellation, and returns | `orders.orders`, `orders.order_items`, `orders.status_history` |
| **payment-sim** | Simulated payments, webhooks, and refunds | `orders.payments` |
| **admin** | Administrative operations and audit trails | `admin.audit_logs` |
| **notification** | Reliable order events through an outbox | `notification.outbox` |
| **ai-service** | Product and support assistant with RAG | `ai.documents` |

### Architecture Rules

- One module owns one database schema.
- Modules do not perform cross-module table joins.
- Modules communicate through service interfaces before APIs are split.
- PostgreSQL is the source of truth.
- Redis is only a cache, lock, or temporary-state store.
- Backend structure follows `Route -> Service -> Repository -> Database`.
- Routes never query the database directly.
- List APIs are paginated and all inputs are validated.
- The AI assistant is read-only; it cannot change orders, prices, stock, or coupons.

### Checkout Flow

1. The client sends a checkout request with an `Idempotency-Key`.
2. The backend returns the existing order if the key was already used.
3. Cart items are loaded and live prices are verified.
4. Inventory is reserved inside a database transaction.
5. The order is created with price snapshots.
6. A simulated payment is started.
7. The payment webhook confirms or fails the payment.
8. A successful payment confirms stock; a failed payment releases the reservation.
9. A notification outbox event is created.
10. The cart is cleared.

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
├── frontend/                  # React + Vite
├── backend/
│   └── src/modules/           # Identity, catalog, inventory, cart, order, admin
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

**Current phase:** Planning complete  
**Next step:** Repository setup and database schema design
