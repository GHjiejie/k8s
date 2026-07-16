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

assert_ordered "$root/Makefile" \
  'verify:' \
  '$(MAKE) -C backend-service verify' \
  '$(MAKE) -C dashboard-ui verify' \
  '$(MAKE) -C higress verify' \
  "curl -fsS http://localhost:8080/ | grep -q '鲜果小铺'" \
  '$(MAKE) reset-backend-for-store-smoke' \
  'bash tests/store-api-e2e.sh'

assert_ordered "$root/Makefile" \
  'reset-backend-for-store-smoke:' \
  'kubectl rollout restart deployment/backend-service --namespace default' \
  'kubectl rollout status deployment/backend-service --namespace default --timeout=120s' \
  'until curl -fsS http://localhost:8080/api/products >/dev/null 2>&1; do' \
  'if (( SECONDS >= deadline )); then' \
  'Timed out waiting for backend-service through Higress' \
  'sleep 1'

smoke_reset_line=$(grep -nF '$(MAKE) reset-backend-for-store-smoke' "$root/Makefile" | cut -d: -f1)
smoke_test_line=$(grep -nF 'bash tests/store-api-e2e.sh' "$root/Makefile" | cut -d: -f1)
if (( smoke_test_line != smoke_reset_line + 1 )); then
  echo 'root verify must reset the backend immediately before the paid store smoke test' >&2
  exit 1
fi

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
