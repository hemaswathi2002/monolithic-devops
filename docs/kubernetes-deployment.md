# ShopSphere on K3s with Helm and Argo CD

All commands run in **WSL Ubuntu**, from the repository root:

```bash
cd /mnt/c/Users/CJP/Downloads/awsclone
```

## Architecture

```text
browser ─► Traefik Ingress (shopsphere.localhost)
             └─► shopsphere-frontend:5173   Deployment, Vite dev server
                   └─ /api, /docs ─► shopsphere-backend:3000   Deployment
                                       ├─► shopsphere-postgres:5432   StatefulSet + PVC (local-path)
                                       └─► shopsphere-redis:6379      Deployment, no persistence
```

| Path | Purpose |
| --- | --- |
| `helm/shopsphere/` | The chart, and the only place to edit Kubernetes configuration |
| `k8s/base/` | Plain manifests rendered from the chart by `k8s/scripts/render.sh`, with Kustomize |
| `k8s/scripts/` | Secret creation, image build and import, rendering |
| `argocd/shopsphere-application.yaml` | Argo CD Application |

Differences from Docker Compose:

| Compose | Kubernetes |
| --- | --- |
| Backend runs migrate, seed, then `nodemon` | Init container migrates and seeds; the app runs as one `node` process |
| Source bind-mounted | Source baked into the image |
| Redis `maxmemory 256mb` | `128mb` |
| Test database created by `infra/postgres/initdb` | Not created; tests stay in Compose |
| Published host ports | ClusterIP only; the Ingress exposes the frontend |

## Before you start: memory

The WSL virtual machine has 6 GB. If other Compose stacks are running, stop the ones you do not need. `docker compose stop` keeps containers and volumes.

```bash
free -h
docker compose stop        # in each project directory you want to pause
```

Never add `-v` to `docker compose down`: it deletes the database volume.

## Phase 5: build and import images

Docker Desktop and K3s have separate image stores, so images are copied across.

```bash
./k8s/scripts/build-and-import.sh 0.1.0
```

The script runs these steps:

```bash
docker build -f backend/Dockerfile.dev  -t shopsphere-backend:0.1.0  backend
docker build -f frontend/Dockerfile.dev -t shopsphere-frontend:0.1.0 frontend
docker save -o /tmp/shopsphere-images.tar shopsphere-backend:0.1.0 shopsphere-frontend:0.1.0
sudo k3s ctr -n k8s.io images import /tmp/shopsphere-images.tar
sudo k3s crictl images | grep shopsphere
```

To give an existing image a new tag instead of rebuilding: `docker tag shopsphere-backend:latest shopsphere-backend:0.1.0`.

The chart uses `imagePullPolicy: Never` for these two images. A missing import shows up as `ErrImageNeverPull`. PostgreSQL and Redis are pulled from Docker Hub (`IfNotPresent`).

## Phase 6: first deployment with Helm

```bash
./k8s/scripts/create-secret.sh .env        # creates the namespace and Secret
helm upgrade --install shopsphere helm/shopsphere -n shopsphere --wait --timeout 5m
kubectl -n shopsphere get pods,svc,pvc,ingress
```

### Open the application

Traefik listens on the WSL address, but Windows `localhost:80` does not reach it. Forward a port and keep the terminal open:

```bash
kubectl -n kube-system port-forward svc/traefik 8088:80
```

Then browse to <http://shopsphere.localhost:8088>. Swagger UI is at `/docs`. Keep a `*.localhost` host name, because the Vite dev server rejects unknown hosts.

Now run the checks in Phase 8. When they pass, remove the Helm release so that Argo CD is the only owner:

```bash
helm uninstall shopsphere -n shopsphere
kubectl -n shopsphere get pvc,secret       # both must still be listed
```

This removes the workloads and causes downtime until Argo CD syncs. The database PVC and the Secret stay, and Argo CD reuses them because the names are the same.

## Phase 7: hand over to Argo CD

Argo CD reads from GitHub, so the chart must be on `main` first. Commit `helm/`, `k8s/`, `argocd/` and `docs/kubernetes-deployment.md` on a branch, open a pull request and merge it. `.env` is ignored by Git.

### Give Argo CD read access to the private repository

On GitHub, create a fine-grained personal access token limited to `monolithic-devops`, with **Contents: Read-only**. Then:

```bash
read -rsp "GitHub token: " TOKEN; echo
kubectl apply -f - <<EOF
apiVersion: v1
kind: Secret
metadata:
  name: repo-shopsphere
  namespace: argocd
  labels:
    argocd.argoproj.io/secret-type: repository
stringData:
  type: git
  url: https://github.com/hemaswathi2002/monolithic-devops.git
  username: git
  password: $TOKEN
EOF
unset TOKEN
```

### Create the Application

```bash
kubectl apply -f argocd/shopsphere-application.yaml
kubectl -n argocd get application shopsphere -w      # wait for Synced / Healthy
```

Argo CD UI:

```bash
kubectl -n argocd port-forward svc/argocd-server 8443:443     # https://localhost:8443, user admin
kubectl -n argocd get secret argocd-initial-admin-secret -o jsonpath='{.data.password}' | base64 -d; echo
```

### How Argo CD manages the application

1. The repo server clones `main` and renders `helm/shopsphere` with `helm template`.
2. The application controller compares the result with the cluster and applies the differences.
3. `selfHeal` reverts manual `kubectl` changes to managed resources.
4. `prune: false` means a resource removed from Git stays in the cluster until you delete it.

There is no Helm release any more, so `helm list` shows nothing. Deploy by committing, and roll back with `git revert`. The Secret and the PVC are not managed by Argo CD.

### Releasing a new image

```bash
./k8s/scripts/build-and-import.sh 0.1.1
# set frontend.image.tag and backend.image.tag to "0.1.1" in helm/shopsphere/values.yaml
./k8s/scripts/render.sh
# commit and merge; Argo CD rolls it out
```

Always use a new tag. Reusing one changes nothing in Git, so nothing is rolled out. Import before you merge.

### Changing a secret

```bash
kubectl -n shopsphere rollout restart deployment/shopsphere-backend
```

`POSTGRES_PASSWORD` is applied only when the volume is first initialised. Changing it in the Secret alone breaks the login; change it inside PostgreSQL too (`ALTER ROLE ... PASSWORD`).

## Phase 8: verification

```bash
# 1. Everything Running and Ready
kubectl -n shopsphere get pods

# 2. Ingress -> frontend -> backend -> PostgreSQL and Redis
NODE_IP=$(kubectl get nodes -o jsonpath='{.items[0].status.addresses[?(@.type=="InternalIP")].address}')
curl -s -H 'Host: shopsphere.localhost' "http://$NODE_IP/api/v1/health/ready"; echo

# 3. Database content
kubectl -n shopsphere exec shopsphere-postgres-0 -- sh -c \
  'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -c "SELECT version FROM public.schema_migrations ORDER BY 1"'

# 4. Redis
kubectl -n shopsphere exec deploy/shopsphere-redis -- redis-cli ping

# 5. PostgreSQL and Redis are not exposed: every Service is ClusterIP, the Ingress lists only the frontend
kubectl -n shopsphere get svc,ingress

# 6. Memory
kubectl top pods -n shopsphere
```

In the browser: sign in, add to the cart, check out and pay on the simulated payment page.

### Persistence

Note an order in the browser, then:

```bash
kubectl -n shopsphere delete pod shopsphere-postgres-0     # the StatefulSet recreates it
kubectl -n shopsphere wait --for=condition=Ready pod/shopsphere-postgres-0 --timeout=120s
```

The order must still be there.

## Database storage, backup and restore

PostgreSQL 18 images set `PGDATA=/var/lib/postgresql/18/docker`, so the volume is mounted at `/var/lib/postgresql`. The data lives on the node under `/var/lib/rancher/k3s/storage/`.

**Data loss warning:** the `local-path` reclaim policy is `Delete`. Deleting the PVC or the `shopsphere` namespace destroys the database. Uninstalling the release or deleting a pod does not.

### Backup

```bash
mkdir -p ~/shopsphere-backups
kubectl -n shopsphere exec shopsphere-postgres-0 -- sh -c \
  'pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" -Fc' \
  > ~/shopsphere-backups/k8s-$(date +%Y%m%d-%H%M%S).dump
```

A dump does not include roles or passwords. Keep a copy outside WSL.

### Restore (into a new database, so nothing is overwritten)

```bash
FILE=~/shopsphere-backups/<file>.dump
kubectl -n shopsphere exec shopsphere-postgres-0 -- sh -c 'createdb -U "$POSTGRES_USER" shopsphere_restore'
kubectl -n shopsphere exec -i shopsphere-postgres-0 -- sh -c \
  'pg_restore -U "$POSTGRES_USER" -d shopsphere_restore --no-owner --exit-on-error' < "$FILE"
kubectl -n shopsphere exec shopsphere-postgres-0 -- sh -c \
  'psql -U "$POSTGRES_USER" -d shopsphere_restore -c "SELECT count(*) FROM identity.users"'
```

To switch the application to it, set `postgres.database: shopsphere_restore` in `values.yaml` and commit (with plain Helm, run `helm upgrade` again). The previous database stays untouched.

### Optional: copy your Compose data into K3s

This only reads from the Compose database.

```bash
mkdir -p ~/shopsphere-backups
docker compose up -d postgres
docker compose exec -T postgres sh -c 'pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" -Fc' \
  > ~/shopsphere-backups/compose.dump
```

Then follow the restore steps with that file.

## Troubleshooting

| Symptom | Check |
| --- | --- |
| `ErrImageNeverPull` | `sudo k3s crictl images`: the tag in `values.yaml` must match |
| `CreateContainerConfigError` | The Secret or one of its keys is missing |
| Backend stuck in `Init` | `kubectl -n shopsphere logs deploy/shopsphere-backend -c wait-for-postgres` (or `-c migrate`) |
| Password authentication failed | The PVC was initialised with a different password |
| `OOMKilled` | Raise that component's memory limit |
| `Blocked request. This host is not allowed` | Use the `shopsphere.localhost` host name |
| Argo CD `ComparisonError` | Repository token, or the chart is not on `main` yet |
