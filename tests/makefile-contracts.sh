#!/usr/bin/env bash
set -euo pipefail

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

assert_ordered() {
  local file=$1
  shift
  local previous=0 line pattern
  for pattern in "$@"; do
    line=$(grep -nF "$pattern" "$file" | head -n1 | cut -d: -f1 || true)
    test -n "$line" || { echo "$file: missing '$pattern'" >&2; return 1; }
    test "$line" -gt "$previous" || { echo "$file: '$pattern' is out of order" >&2; return 1; }
    previous=$line
  done
}

for component in backend-service dashboard-ui; do
  assert_ordered "$root/$component/Makefile" \
    'helm upgrade --install $(RELEASE)' \
    'kubectl rollout restart deployment/$(RELEASE) --namespace default' \
    'kubectl rollout status deployment/$(RELEASE) --namespace default --timeout=120s'
done

assert_ordered "$root/higress/Makefile" \
  'helm uninstall $(ROUTES_RELEASE)' \
  'helm uninstall higress' \
  'class_name="$$(kubectl get gatewayclass higress --ignore-not-found -o name)' \
  'controller_name="$$(kubectl get gatewayclass higress' \
  'higress.io/gateway-controller' \
  'gatewayClassName=="higress")]}{.metadata.namespace}/{.metadata.name}{"\n"}{end}' \
  'kubectl delete gatewayclass higress'

if grep -Rq 'controllerName:' "$root/higress/charts/higress-routes"; then
  echo 'routes chart must not configure the controller-owned GatewayClass' >&2
  exit 1
fi

if helm template higress-routes "$root/higress/charts/higress-routes" --namespace default | grep -q '^kind: GatewayClass$'; then
  echo 'routes chart must not render a controller-owned GatewayClass' >&2
  exit 1
fi

echo 'Makefile deployment and cleanup contracts pass'
