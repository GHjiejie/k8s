#!/usr/bin/env bash
set -euo pipefail
base_url="${BASE_URL:-http://localhost:8080}"
work_dir="$(mktemp -d)"
trap 'rm -rf "$work_dir"' EXIT

curl -fsS "$base_url/api/products" >"$work_dir/products.json"
grep -q '"name":"芒果"' "$work_dir/products.json"
grep -q '"name":"车厘子"' "$work_dir/products.json"
curl -fsS -X POST "$base_url/api/carts" >"$work_dir/cart.json"
cart_id="$(sed -n 's/.*"cartId":"\([^"]*\)".*/\1/p' "$work_dir/cart.json")"
test -n "$cart_id"

curl -fsS -X PUT -H 'Content-Type: application/json' -H "X-Cart-ID: $cart_id" \
  -d '{"quantity":2}' "$base_url/api/cart/items/apple-fuji" >"$work_dir/updated.json"
grep -q '"totalCents":3980' "$work_dir/updated.json"

curl -fsS -X POST -H 'Content-Type: application/json' -H "X-Cart-ID: $cart_id" \
  -d '{"recipient":"张三","mobile":"13800138000","address":"上海市浦东新区示例路 1 号","paymentMethod":"wechat"}' \
  "$base_url/api/cart/checkout" >"$work_dir/order.json"
grep -q '"status":"paid"' "$work_dir/order.json"
grep -q '"totalCents":3980' "$work_dir/order.json"

curl -fsS -H "X-Cart-ID: $cart_id" "$base_url/api/cart" >"$work_dir/empty.json"
grep -q '"items":\[\]' "$work_dir/empty.json"
grep -q '"totalCents":0' "$work_dir/empty.json"
