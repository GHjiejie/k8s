#!/usr/bin/env bash
set -euo pipefail

app_name="cloudapp-e2e"
app_namespace="default"
hostname="cloudapp-e2e.localhost"
gateway_local_port=""
port_forward_pid=""
port_forward_log="$(mktemp)"

cleanup() {
  if [[ -n "$port_forward_pid" ]] && kill -0 "$port_forward_pid" 2>/dev/null; then
    kill "$port_forward_pid" 2>/dev/null || true
    wait "$port_forward_pid" 2>/dev/null || true
  fi
  rm -f "$port_forward_log"
  kubectl delete cloudapp "$app_name" --namespace "$app_namespace" --ignore-not-found=true --wait=true >/dev/null
}
trap cleanup EXIT

kubectl get gateway higress-demo --namespace higress-system >/dev/null
kubectl api-resources --api-group=platform.example.com | grep -q '^cloudapps'

kubectl apply -f - <<YAML
apiVersion: platform.example.com/v1alpha1
kind: CloudApp
metadata:
  name: ${app_name}
  namespace: ${app_namespace}
spec:
  image: nginx:1.27-alpine
  replicas: 1
  containerPort: 80
  imagePullPolicy: IfNotPresent
  service:
    port: 80
  route:
    enabled: true
    hostname: ${hostname}
    pathPrefix: /
    gatewayRef:
      name: higress-demo
      namespace: higress-system
      sectionName: http
YAML

kubectl wait --for=condition=Ready "cloudapp/${app_name}" --namespace "$app_namespace" --timeout=180s
kubectl get deployment "$app_name" --namespace "$app_namespace" -o jsonpath='{.metadata.ownerReferences[0].kind}' | grep -qx 'CloudApp'
kubectl get service "$app_name" --namespace "$app_namespace" -o jsonpath='{.metadata.ownerReferences[0].kind}' | grep -qx 'CloudApp'
kubectl get httproute "$app_name" --namespace "$app_namespace" -o jsonpath='{.metadata.ownerReferences[0].kind}' | grep -qx 'CloudApp'

kubectl port-forward --namespace higress-system service/higress-gateway ":80" >"$port_forward_log" 2>&1 &
port_forward_pid=$!
deadline=$((SECONDS + 30))
until [[ -n "$gateway_local_port" ]]; do
  gateway_local_port="$(sed -n 's/^Forwarding from 127\.0\.0\.1:\([0-9][0-9]*\) -> 80$/\1/p' "$port_forward_log" | head -n 1)"
  if ! kill -0 "$port_forward_pid" 2>/dev/null; then
    cat "$port_forward_log" >&2
    echo "Higress port-forward exited before opening a local port" >&2
    exit 1
  fi
  if (( SECONDS >= deadline )); then
    cat "$port_forward_log" >&2
    echo "Timed out waiting for the Higress port-forward" >&2
    exit 1
  fi
  sleep 1
done

deadline=$((SECONDS + 30))
response=""
until response="$(curl --fail --silent --show-error -H "Host: ${hostname}" "http://127.0.0.1:${gateway_local_port}/" 2>/dev/null)"; do
  if ! kill -0 "$port_forward_pid" 2>/dev/null; then
    cat "$port_forward_log" >&2
    echo "Higress port-forward exited before route verification" >&2
    exit 1
  fi
  if (( SECONDS >= deadline )); then
    cat "$port_forward_log" >&2
    echo "Timed out reaching CloudApp through Higress" >&2
    exit 1
  fi
  sleep 1
done
grep -qi 'Welcome to nginx' <<<"$response"
kill "$port_forward_pid"
wait "$port_forward_pid" 2>/dev/null || true
port_forward_pid=""

deployment_generation="$(kubectl get deployment "$app_name" --namespace "$app_namespace" -o jsonpath='{.metadata.generation}')"
route_generation="$(kubectl get httproute "$app_name" --namespace "$app_namespace" -o jsonpath='{.metadata.generation}')"
sleep 3
test "$(kubectl get deployment "$app_name" --namespace "$app_namespace" -o jsonpath='{.metadata.generation}')" = "$deployment_generation"
test "$(kubectl get httproute "$app_name" --namespace "$app_namespace" -o jsonpath='{.metadata.generation}')" = "$route_generation"

kubectl scale "cloudapp/${app_name}" --namespace "$app_namespace" --replicas=3
deadline=$((SECONDS + 180))
until [[ "$(kubectl get cloudapp "$app_name" --namespace "$app_namespace" -o jsonpath='{.status.ready}')" == "3/3" ]]; do
  if (( SECONDS >= deadline )); then
    echo "Timed out waiting for CloudApp to reach 3/3 replicas" >&2
    exit 1
  fi
  sleep 2
done

kubectl delete deployment "$app_name" --namespace "$app_namespace" --wait=true
kubectl wait --for=condition=Available "deployment/${app_name}" --namespace "$app_namespace" --timeout=180s

kubectl patch cloudapp "$app_name" --namespace "$app_namespace" --type=merge -p '{"spec":{"route":{"enabled":false}}}'
kubectl wait --for=delete "httproute/${app_name}" --namespace "$app_namespace" --timeout=60s

kubectl delete cloudapp "$app_name" --namespace "$app_namespace" --wait=true
kubectl wait --for=delete "deployment/${app_name}" --namespace "$app_namespace" --timeout=60s
kubectl wait --for=delete "service/${app_name}" --namespace "$app_namespace" --timeout=60s
rm -f "$port_forward_log"
trap - EXIT

echo "CloudApp end-to-end test passed"
