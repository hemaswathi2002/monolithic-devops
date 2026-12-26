#!/usr/bin/env bash
# Regenerates the plain manifests in k8s/base from the Helm chart (the single source of truth).
# Run from anywhere. Do not edit k8s/base/*.yaml by hand, except namespace.yaml and kustomization.yaml.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
for template in "$ROOT"/helm/shopsphere/templates/*.yaml; do
  name="$(basename "$template")"
  helm template shopsphere "$ROOT/helm/shopsphere" --namespace shopsphere \
    --show-only "templates/$name" > "$ROOT/k8s/base/$name"
done
echo "Rendered into k8s/base"
