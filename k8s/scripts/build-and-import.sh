#!/usr/bin/env bash
# Builds the frontend and backend images with Docker and imports them into K3s containerd.
# Run inside WSL Ubuntu from the repository root:   ./k8s/scripts/build-and-import.sh 0.1.0
# Asks for your sudo password (k3s ctr needs root). Do not run the whole script with sudo.
set -euo pipefail

TAG="${1:-0.1.0}"
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
ARCHIVE="$(mktemp --suffix=.tar)"
trap 'rm -f "$ARCHIVE"' EXIT

for app in backend frontend; do
  echo "==> build shopsphere-$app:$TAG"
  docker build -f "$ROOT/$app/Dockerfile.dev" -t "shopsphere-$app:$TAG" "$ROOT/$app"
done

echo "==> save"
docker save -o "$ARCHIVE" "shopsphere-backend:$TAG" "shopsphere-frontend:$TAG"

echo "==> import into K3s containerd"
sudo k3s ctr -n k8s.io images import "$ARCHIVE"

echo "==> verify"
sudo k3s crictl images | grep -E "shopsphere-(backend|frontend)"
