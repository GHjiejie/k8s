#!/usr/bin/env bash
set -euo pipefail

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
fake_bin="$root/tests/fakes/higress-uninstall"
tmpdir="$(mktemp -d)"
trap 'rm -rf "$tmpdir"' EXIT

run_scenario() {
  local scenario=$1
  log="$tmpdir/$scenario.kubectl.log"
  output="$tmpdir/$scenario.output.log"
  set +e
  PATH="$fake_bin:$PATH" KUBECTL_LOG="$log" KUBECTL_SCENARIO="$scenario" \
    make -C "$root/higress" uninstall >"$output" 2>&1
  status=$?
  set -e
}

assert_status() {
  local expected=$1
  if [ "$status" -ne "$expected" ]; then
    cat "$output" >&2
    echo "scenario must exit $expected, got $status" >&2
    exit 1
  fi
}

assert_no_delete() {
  if grep -qx 'delete gatewayclass higress' "$log"; then
    cat "$output" >&2
    echo 'GatewayClass cleanup unexpectedly issued delete' >&2
    exit 1
  fi
}

assert_output() {
  local expected=$1
  grep -Fq "$expected" "$output" || {
    cat "$output" >&2
    echo "missing cleanup diagnostic: $expected" >&2
    exit 1
  }
}

run_scenario absent
assert_status 0
assert_no_delete
assert_output 'GatewayClass/higress is already absent'
! grep -q 'spec.controllerName' "$log"

run_scenario class-query-error
assert_status 2
assert_no_delete
assert_output 'Unable to query GatewayClass/higress; refusing cleanup'
! grep -q 'spec.controllerName' "$log"

run_scenario controller-query-error
assert_status 2
assert_no_delete
assert_output 'Unable to query controllerName for GatewayClass/higress; preserving it'
! grep -q '^get gateways.gateway.networking.k8s.io ' "$log"

run_scenario foreign
assert_status 0
assert_no_delete
assert_output "Preserving GatewayClass/higress: controllerName is 'example.com/foreign-controller'"
! grep -q '^get gateways.gateway.networking.k8s.io ' "$log"

run_scenario list-query-error
assert_status 2
assert_no_delete
assert_output 'Unable to list Gateways; preserving GatewayClass/higress'

run_scenario referenced
assert_status 0
assert_no_delete
assert_output 'Preserving GatewayClass/higress: referenced by Gateway(s):'
assert_output 'default/higress-demo'
assert_output 'team-a/shared-gateway'

run_scenario unreferenced
assert_status 0
if [ "$(grep -xc 'delete gatewayclass higress' "$log")" -ne 1 ]; then
  cat "$output" >&2
  echo 'unreferenced owned GatewayClass must be deleted exactly once' >&2
  exit 1
fi

echo 'GatewayClass cleanup branch contracts pass'
