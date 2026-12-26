#!/usr/bin/env bash
# Creates the namespace and the application Secret from a local env file (default: ./.env).
# The values are never printed or written into the repository.
# It refuses to overwrite an existing Secret.
set -euo pipefail

ENV_FILE="${1:-.env}"
NAMESPACE="${NAMESPACE:-shopsphere}"
NAME="${SECRET_NAME:-shopsphere-secrets}"

[ -f "$ENV_FILE" ] || { echo "No such file: $ENV_FILE" >&2; exit 1; }

if kubectl -n "$NAMESPACE" get secret "$NAME" >/dev/null 2>&1; then
  echo "Secret $NAMESPACE/$NAME already exists. Nothing changed."
  exit 0
fi

umask 077
tmp="$(mktemp)"
trap 'rm -f "$tmp"' EXIT

keys='POSTGRES_USER|POSTGRES_PASSWORD|JWT_ACCESS_SECRET|PAYMENT_WEBHOOK_SECRET|SEED_ADMIN_EMAIL|SEED_ADMIN_PASSWORD|SEED_CUSTOMER_EMAIL|SEED_CUSTOMER_PASSWORD'
tr -d '\r' < "$ENV_FILE" | grep -E "^($keys)=." > "$tmp" || true

for required in POSTGRES_USER POSTGRES_PASSWORD JWT_ACCESS_SECRET PAYMENT_WEBHOOK_SECRET; do
  grep -q "^$required=" "$tmp" || { echo "$required is missing from $ENV_FILE" >&2; exit 1; }
done

kubectl get namespace "$NAMESPACE" >/dev/null 2>&1 || kubectl create namespace "$NAMESPACE"
kubectl -n "$NAMESPACE" create secret generic "$NAME" --from-env-file="$tmp"
