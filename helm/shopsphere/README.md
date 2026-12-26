# ShopSphere Helm chart

Deploys the frontend, backend, PostgreSQL 18 and Redis 8 to a single-node K3s cluster.
The full procedure is in [docs/kubernetes-deployment.md](../../docs/kubernetes-deployment.md).

## Prerequisites

- Images `shopsphere-frontend` and `shopsphere-backend` imported into K3s containerd
- A Secret in the target namespace (default name `shopsphere-secrets`)

| Secret key | Required |
| --- | --- |
| `POSTGRES_USER`, `POSTGRES_PASSWORD` | yes (password must be URL-safe) |
| `JWT_ACCESS_SECRET`, `PAYMENT_WEBHOOK_SECRET` | yes (32+ characters) |
| `SEED_ADMIN_EMAIL`, `SEED_ADMIN_PASSWORD`, `SEED_CUSTOMER_EMAIL`, `SEED_CUSTOMER_PASSWORD` | no |

## Main values

| Value | Default | Meaning |
| --- | --- | --- |
| `existingSecret` | `shopsphere-secrets` | Name of the pre-created Secret |
| `<component>.image.repository` / `.tag` / `.pullPolicy` | | `frontend`, `backend`, `postgres`, `redis` |
| `<component>.replicaCount` | `1` | `postgres` and `redis` accept only 0 or 1 |
| `<component>.resources` | see `values.yaml` | Requests and limits |
| `<component>.service.port` | 5173 / 3000 / 5432 / 6379 | Service port |
| `frontend.env`, `backend.env` | | Non-secret environment variables |
| `backend.migrate.enabled` / `.seed` | `true` | Init container that migrates and seeds |
| `postgres.database` | `shopsphere` | Database the backend connects to |
| `postgres.storage.size` / `.className` | `2Gi` / `local-path` | Set at first install; a StatefulSet's volume template cannot be changed later |
| `redis.maxmemory` | `128mb` | |
| `ingress.enabled` / `.host` / `.className` / `.annotations` / `.tls` | `shopsphere.localhost`, `traefik` | Routes everything to the frontend |

## Commands

```bash
helm lint helm/shopsphere
helm template shopsphere helm/shopsphere -n shopsphere
helm upgrade --install shopsphere helm/shopsphere -n shopsphere --wait --timeout 5m
```

Once Argo CD manages the application, do not run `helm install` or `upgrade` against it. Change the chart in Git instead.

## Limits of this setup

- Both application images are development images (Vite dev server, TypeScript run through `tsx`).
- No TLS, no high availability, no NetworkPolicy.
- `local-path` does not enforce the volume size, and its reclaim policy is `Delete`.
