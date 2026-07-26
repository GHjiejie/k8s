# Payment Platform Phase 4 Order, Refund, and UI Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace immediate-paid checkout with inventory-safe order and refund Sagas supporting direct local-sandbox payment, wallet payment, whole refunds, partial refunds, order history, and user-visible progress.

**Architecture:** `order-service` owns immutable order snapshots and orchestrates inventory and payment. `payment-service` creates provider or wallet payment intents and normalizes their results. `refund-service` reserves refundable quantities and coordinates original-route refunds. Kafka carries long-running results; each service persists its own Saga state.

**Tech Stack:** Go 1.24, PostgreSQL 16, Kafka 4.3.1, Redis 8.8, gRPC/Protobuf, React/Vitest, local RSA2 payment sandbox.

## Global Constraints

- Phase 3 verification must pass before starting.
- Order totals and refundable amounts come only from immutable server-side snapshots.
- A stock reservation is not released from elapsed time alone; payment close and query must confirm unpaid.
- Order, payment, inventory, wallet, and refund services use local transactions only.
- One order uses exactly one payment method: `alipay` or `wallet`.
- Refunds follow the original route and cumulative success cannot exceed captured amount or line quantities.
- Delivery information is not emitted to Kafka.
- Current browser cart ID remains usable through the checkout migration.

---

### Task 1: Define Order, Order-Payment, and Refund Contracts

**Files:**
- Create: `backend-service/proto/order/v1/order.proto`
- Create: `backend-service/proto/refund/v1/refund.proto`
- Modify: `backend-service/proto/payment/v1/payment.proto`
- Generate: `backend-service/gen/order/v1/*`
- Generate: `backend-service/gen/refund/v1/*`
- Regenerate: `backend-service/gen/payment/v1/*`
- Create: `backend-service/contracts/events/v1/order-events.schema.json`
- Create: `backend-service/contracts/events/v1/stock-events.schema.json`
- Modify: `backend-service/contracts/events/v1/wallet-debit-command.schema.json`
- Create: `backend-service/contracts/events/v1/refund-events.schema.json`
- Create: `backend-service/internal/platform/contracts/order_refund_contracts_test.go`

**Interfaces:**
- Produces:

```protobuf
service OrderService {
  rpc CreateOrder(CreateOrderRequest) returns (Order);
  rpc GetOrder(GetOrderRequest) returns (Order);
  rpc ListOrders(ListOrdersRequest) returns (ListOrdersResponse);
  rpc RetryPayment(RetryPaymentRequest) returns (PaymentAction);
  rpc ReserveRefundable(ReserveRefundableRequest) returns (RefundReservation);
  rpc FinalizeRefund(FinalizeRefundRequest) returns (Order);
  rpc ReleaseRefundable(ReleaseRefundableRequest) returns (Order);
}

service RefundService {
  rpc CreateRefund(CreateRefundRequest) returns (Refund);
  rpc GetRefund(GetRefundRequest) returns (Refund);
}
```

`PaymentService` gains:

```protobuf
rpc CreateOrderPayment(CreateOrderPaymentRequest) returns (PaymentIntent);
rpc ClosePayment(ClosePaymentRequest) returns (PaymentIntent);
rpc CreateProviderRefund(CreateProviderRefundRequest) returns (ProviderRefund);
rpc QueryProviderRefund(QueryProviderRefundRequest) returns (ProviderRefund);
```

- [ ] **Step 1: Write failing contract tests**

Assert:

- Order line contains product ID, name, package, quantity, unit price cents, line total cents, and refundable/refunded quantity.
- `CreateOrderRequest` contains user ID, cart ID, delivery, payment method, checkout surface, idempotency key, and request hash.
- Refund request contains order ID, repeated `{order_line_id, quantity}`, bounded reason, idempotency key, and request hash; it does not accept amount.
- Kafka schemas exclude recipient, mobile, address, email, and provider signature.

- [ ] **Step 2: Run tests**

Run: `cd backend-service && go test ./internal/platform/contracts -run 'Order|Refund' -v`

Expected: FAIL because contracts are absent.

- [ ] **Step 3: Define enums and messages**

Use exact order states:

```protobuf
ORDER_STATUS_CREATED
ORDER_STATUS_RESERVING_STOCK
ORDER_STATUS_AWAITING_PAYMENT
ORDER_STATUS_PAYMENT_PROCESSING
ORDER_STATUS_PAID
ORDER_STATUS_PAYMENT_FAILED
ORDER_STATUS_CANCELLED
ORDER_STATUS_PARTIALLY_REFUNDED
ORDER_STATUS_REFUNDED
```

Use refund states `REQUESTED`, `PROCESSING`, `RETRYABLE_FAILED`, `MANUAL_REVIEW`, `SUCCEEDED`, and `REJECTED`.

- [ ] **Step 4: Generate and verify**

Run:

```bash
cd backend-service
make generate
buf lint
go test ./internal/platform/contracts -run 'Order|Refund' -v
```

Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add backend-service/proto/order backend-service/proto/refund backend-service/proto/payment backend-service/gen/order backend-service/gen/refund backend-service/gen/payment backend-service/contracts/events/v1 backend-service/internal/platform/contracts/order_refund_contracts_test.go
git commit -m "feat: define order and refund contracts"
```

### Task 2: Implement `order-service` and Stock-Reservation Saga

**Files:**
- Create: `backend-service/cmd/order-service/main.go`
- Create: `backend-service/internal/order/model.go`
- Create: `backend-service/internal/order/service.go`
- Create: `backend-service/internal/order/repository.go`
- Create: `backend-service/internal/order/saga.go`
- Create: `backend-service/internal/order/consumer.go`
- Create: `backend-service/internal/order/migrations/001_order.sql`
- Create: `backend-service/internal/order/service_test.go`
- Create: `backend-service/internal/order/saga_test.go`
- Create: `backend-service/internal/order/repository_integration_test.go`

**Interfaces:**
- Consumes cart snapshot, catalog reservation gRPC, `PaymentSucceeded`, `PaymentFailed`, and `PaymentExpired`.
- Produces `OrderAwaitingPayment`, `OrderPaid`, `OrderPaymentFailed`, `OrderCancelled`, stock commit/release commands, and payment-creation commands.

- [ ] **Step 1: Write failing order and Saga tests**

Cover:

- Creating an order from a cart obtains product snapshots and computes totals in integer cents.
- Cart/client prices are ignored.
- Reservation rejection creates no payable order.
- Duplicate create request returns the same order.
- Failure after reservation but before order commit emits/retries a release command.
- Payment success commits stock and marks paid exactly once.
- Payment failure releases stock and marks payment failed.
- `RetryPayment` before the original order deadline either reuses an active reservation or creates a new reservation from the immutable order lines after a prior release; it is rejected after the deadline or after payment success.
- Delivery fields are trimmed and validated; mobile uses `^1[3-9][0-9]{9}$`.
- User can list/get only their orders.
- `UserAnonymizationRequested` replaces recipient, mobile, and address with fixed redacted values, clears read access through the deleted user, and preserves opaque order/payment IDs and amounts.

- [ ] **Step 2: Run tests**

Run: `cd backend-service && go test ./internal/order -v`

Expected: FAIL because the package does not exist.

- [ ] **Step 3: Implement order persistence**

Use:

```sql
CREATE TABLE orders (
    id TEXT PRIMARY KEY,
    user_id TEXT,
    cart_id TEXT NOT NULL,
    reservation_id TEXT NOT NULL UNIQUE,
    payment_id TEXT UNIQUE,
    payment_method TEXT NOT NULL,
    status TEXT NOT NULL,
    total_cents BIGINT NOT NULL CHECK (total_cents >= 0),
    currency TEXT NOT NULL CHECK (currency = 'CNY'),
    recipient TEXT NOT NULL,
    mobile TEXT NOT NULL,
    address TEXT NOT NULL,
    aggregate_version BIGINT NOT NULL,
    expires_at TIMESTAMPTZ NOT NULL,
    legacy BOOLEAN NOT NULL DEFAULT FALSE,
    created_at TIMESTAMPTZ NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL
);
```

`order_items` stores immutable product snapshots and refund quantity counters. `order_saga_steps` stores step name, status, attempt count, next attempt, and last error.

The 15-minute expiration timestamp schedules timeout handling but does not autonomously mutate the reservation.

`RetryPayment` never extends the original order deadline. When a previous reservation was released, it requests a new reservation ID for the same order and immutable quantities; `catalog-service` permits only one `ACTIVE` reservation per order. A new attempt fails cleanly when stock is no longer available.

The order Kafka consumer handles `UserAnonymizationRequested` idempotently. It overwrites direct delivery PII with `已删除用户`, `00000000000`, and `[redacted]`, increments aggregate version, and retains item, amount, payment, and refund audit fields.

- [ ] **Step 4: Run tests**

Run:

```bash
cd backend-service
TEST_ORDER_DATABASE_URL="$TEST_DATABASE_URL" go test ./internal/order -v
TEST_ORDER_DATABASE_URL="$TEST_DATABASE_URL" go test -race ./internal/order
```

Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add backend-service/cmd/order-service backend-service/internal/order
git commit -m "feat: add order inventory saga"
```

### Task 3: Add Order-Payment Creation for Alipay and Wallet

**Files:**
- Modify: `backend-service/internal/payment/service.go`
- Modify: `backend-service/internal/payment/repository.go`
- Modify: `backend-service/internal/payment/consumer.go`
- Create: `backend-service/internal/payment/order_payment_test.go`
- Modify: `backend-service/internal/wallet/consumer.go`
- Create: `backend-service/internal/wallet/order_payment_test.go`

**Interfaces:**
- Consumes `CreateOrderPayment`.
- Produces local-provider cashier action for `alipay`.
- Produces `WalletDebitRequested` for `wallet`.
- Normalizes both routes into `PaymentSucceeded` or `PaymentFailed`.

- [ ] **Step 1: Write failing payment-route tests**

Test:

- Alipay order payment creates a `purpose=ORDER`, `provider=local`, `REQUIRES_ACTION` intent and safe redirect URL.
- Wallet order payment creates `provider=wallet`, `PROCESSING`, and one debit command with business reference `order:<orderId>:payment`.
- `WalletDebited` moves payment to succeeded once.
- `WalletDebitRejected` maps insufficient balance to payment failure.
- Duplicate wallet events do not emit duplicate payment events.
- Payment amount cannot differ from the order command amount on a repeated idempotency key.

- [ ] **Step 2: Run focused tests**

Run:

```bash
cd backend-service
go test ./internal/payment -run OrderPayment -v
go test ./internal/wallet -run OrderPayment -v
```

Expected: FAIL because order payment handling is absent.

- [ ] **Step 3: Implement both routes**

`payment-service` owns the payment ID for both methods. For wallet, it publishes:

```json
{
  "walletId": "",
  "userId": "user_...",
  "paymentId": "payment_...",
  "orderId": "order_...",
  "businessReference": "order:order_...:payment",
  "amountCents": 5980,
  "currency": "CNY"
}
```

`wallet-service` resolves the wallet from user ID, performs one debit, and emits a sanitized result. `payment-service` consumes the result and publishes the provider-neutral payment event used by the order Saga.

- [ ] **Step 4: Run tests**

Run:

```bash
cd backend-service
TEST_PAYMENT_DATABASE_URL="$TEST_DATABASE_URL" TEST_WALLET_DATABASE_URL="$TEST_DATABASE_URL" go test ./internal/payment ./internal/wallet -v
```

Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add backend-service/internal/payment backend-service/internal/wallet
git commit -m "feat: support alipay and wallet order payments"
```

### Task 4: Implement Payment Expiration, Close, Query, and Compensation

**Files:**
- Create: `backend-service/internal/order/timeout_worker.go`
- Create: `backend-service/internal/order/timeout_worker_test.go`
- Modify: `backend-service/internal/order/saga.go`
- Modify: `backend-service/internal/payment/service.go`
- Create: `backend-service/internal/payment/close_query_test.go`

**Interfaces:**
- Consumes due unpaid orders.
- Produces close/query commands, reservation release, or paid confirmation.

- [ ] **Step 1: Write failing timeout-race tests**

Cover:

1. Due `AWAITING_PAYMENT` order requests payment close.
2. Confirmed unpaid/closed result releases inventory and cancels order.
3. Provider success returned during close/query commits inventory and pays order.
4. Network timeout leaves order processing and schedules query.
5. Repeated worker claims process one order once using `SKIP LOCKED`.
6. A delayed success after local deadline but before confirmed close wins.

- [ ] **Step 2: Run tests**

Run: `cd backend-service && go test ./internal/order ./internal/payment -run 'Timeout|Close|Query' -v`

Expected: FAIL because timeout worker behavior is absent.

- [ ] **Step 3: Implement safe expiration**

Claim due orders in batches of 50. Never call `ReleaseStock` directly from elapsed time. The legal sequence is:

```text
deadline reached
→ ClosePayment
→ QueryPayment when close is unknown or reports already paid
→ PaymentSucceeded: commit stock
→ confirmed unpaid/cancelled: release stock, cancel order
→ unknown: retry with jitter, then manual review
```

Store every step outcome in `order_saga_steps`.

- [ ] **Step 4: Run tests**

Run: `cd backend-service && go test ./internal/order ./internal/payment -run 'Timeout|Close|Query' -v`

Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add backend-service/internal/order backend-service/internal/payment
git commit -m "feat: safely expire unpaid orders"
```

### Task 5: Implement `refund-service` and Refundable-Quantity Reservation

**Files:**
- Create: `backend-service/cmd/refund-service/main.go`
- Create: `backend-service/internal/refund/model.go`
- Create: `backend-service/internal/refund/service.go`
- Create: `backend-service/internal/refund/repository.go`
- Create: `backend-service/internal/refund/saga.go`
- Create: `backend-service/internal/refund/consumer.go`
- Create: `backend-service/internal/refund/migrations/001_refund.sql`
- Create: `backend-service/internal/refund/service_test.go`
- Create: `backend-service/internal/refund/saga_test.go`
- Modify: `backend-service/internal/order/service.go`
- Create: `backend-service/internal/order/refundable_test.go`

**Interfaces:**
- Consumes refund requests and provider/wallet refund results.
- Produces `RefundRequested`, local-provider refund command, wallet credit command, `RefundSucceeded`, `RefundFailed`, and order refund-finalization calls.

- [ ] **Step 1: Write failing original-route refund tests**

Cover:

- Unpaid/cancelled orders cannot refund.
- Quantity zero, quantity above purchased, and already-refunded quantity are rejected.
- Two concurrent refund requests cannot reserve the same quantity.
- Alipay/local order uses provider refund.
- Wallet order uses credit business reference `refund:<refundId>`.
- Whole refund changes order to `REFUNDED`.
- Partial quantity changes order to `PARTIALLY_REFUNDED`.
- Duplicate request returns the original refund.
- Unknown provider result stays processing and is queried.
- Exhausted technical failure enters `MANUAL_REVIEW` without a second refund submission.
- `UserAnonymizationRequested` replaces the free-text reason with `[redacted]` while retaining refund identity, route, amount, and status.

- [ ] **Step 2: Run tests**

Run: `cd backend-service && go test ./internal/refund ./internal/order -run Refund -v`

Expected: FAIL because refund service and reservations are absent.

- [ ] **Step 3: Implement refund schema and Saga**

Use:

```sql
CREATE TABLE refunds (
    id TEXT PRIMARY KEY,
    order_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    payment_id TEXT NOT NULL,
    route TEXT NOT NULL CHECK (route IN ('ALIPAY','WALLET')),
    merchant_refund_no TEXT NOT NULL UNIQUE,
    amount_cents BIGINT NOT NULL CHECK (amount_cents > 0),
    currency TEXT NOT NULL CHECK (currency = 'CNY'),
    status TEXT NOT NULL,
    reason TEXT NOT NULL,
    request_hash TEXT NOT NULL,
    aggregate_version BIGINT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL
);
```

Order service atomically reserves refundable quantities before the refund is submitted. Refund amount is computed from order line snapshots. On rejection, release the reservation. On success, finalize quantities exactly once.

- [ ] **Step 4: Run tests**

Run:

```bash
cd backend-service
TEST_REFUND_DATABASE_URL="$TEST_DATABASE_URL" TEST_ORDER_DATABASE_URL="$TEST_DATABASE_URL" go test ./internal/refund ./internal/order -v
```

Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add backend-service/cmd/refund-service backend-service/internal/refund backend-service/internal/order
git commit -m "feat: add original-route refunds"
```

### Task 6: Expose Order and Refund REST APIs

**Files:**
- Create: `backend-service/internal/bff/order_handlers.go`
- Create: `backend-service/internal/bff/refund_handlers.go`
- Modify: `backend-service/internal/bff/server.go`
- Create: `backend-service/internal/bff/order_handlers_test.go`
- Create: `backend-service/internal/bff/refund_handlers_test.go`
- Modify: `backend-service/openapi/store-api.yaml`
- Modify: `backend-service/internal/bff/openapi_contract_test.go`
- Modify: `backend-service/charts/commerce-services/values.yaml`
- Modify: `backend-service/Makefile`

**Interfaces:**
- Produces `POST /api/orders`, `GET /api/orders`, `GET /api/orders/{id}`, `POST /api/orders/{id}/payments`, `POST /api/refunds`, and `GET /api/refunds/{id}`.

- [ ] **Step 1: Write failing HTTP tests**

Assert:

- Every route requires login.
- Order create rejects client price/total fields through unknown-field checking.
- `202` Alipay order response returns payment action; wallet order returns processing or paid status.
- User cannot read/refund another user's order.
- Refund accepts line IDs and quantities but no amount.
- Pagination cursors are opaque.
- Idempotency conflict returns 409 with `IDEMPOTENCY_CONFLICT`.
- With `DEVELOPMENT_DIAGNOSTICS=true`, owner-only order/refund details include a sanitized `diagnostics.sagaSteps` timeline containing step name, normalized state, attempt count, and timestamps only; the field is absent otherwise.
- OpenAPI validates and documents order, payment retry, and refund routes without accepting client totals.

- [ ] **Step 2: Run tests**

Run: `cd backend-service && go test ./internal/bff -run 'Order|Refund' -v`

Expected: FAIL because handlers do not exist.

- [ ] **Step 3: Implement REST translations**

Keep request size at 1 MiB, reason length at 500 Unicode code points, recipient at 80, address at 500, and page limit at 50. Use `Cache-Control: no-store` for payment, wallet, order, and refund responses. Build development diagnostics from service-owned Saga transition rows; never include provider payloads, addresses, tokens, account identifiers, or raw error text.

Add order and refund service images, Deployments, gRPC Services, database Secrets, Kafka settings, probes, and NetworkPolicy rules.

- [ ] **Step 4: Run tests and lint**

Run:

```bash
cd backend-service
go test ./internal/bff -run 'Order|Refund' -v
make lint
```

Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add backend-service/internal/bff backend-service/openapi/store-api.yaml backend-service/charts/commerce-services backend-service/Makefile
git commit -m "feat: expose order and refund APIs"
```

### Task 7: Replace Checkout UI and Add Order Center/Refund UI

**Files:**
- Modify: `dashboard-ui/src/components/CheckoutDialog.jsx`
- Modify: `dashboard-ui/src/components/OrderSuccessDialog.jsx`
- Create: `dashboard-ui/src/components/OrderCenter.jsx`
- Create: `dashboard-ui/src/components/OrderCenter.test.jsx`
- Create: `dashboard-ui/src/components/RefundDialog.jsx`
- Create: `dashboard-ui/src/components/RefundDialog.test.jsx`
- Modify: `dashboard-ui/src/api.js`
- Modify: `dashboard-ui/src/api.test.js`
- Modify: `dashboard-ui/src/App.jsx`
- Modify: `dashboard-ui/src/App.test.jsx`
- Modify: `dashboard-ui/src/styles.css`

**Interfaces:**
- Consumes new order/payment/refund APIs.
- Produces login-gated checkout, payment method selection, order history, and whole/partial refund flows.

- [ ] **Step 1: Write failing UI workflow tests**

Test:

1. Anonymous checkout opens login rather than submitting an order.
2. Checkout shows only `支付宝沙箱` and `钱包余额（¥…）`.
3. Wallet-insufficient state links to recharge.
4. Alipay submit creates one order and follows safe redirect.
5. Wallet submit reaches paid order without redirect.
6. Return page polls trusted payment/order status.
7. Order center filters statuses and shows route.
8. Refund dialog derives selection amount from order lines, supports partial quantity, and sends no amount.
9. Duplicate refund click sends one request.
10. Manual-review status remains visible and does not invite another refund.
11. In development diagnostics mode, order/refund detail renders a collapsible sanitized processing timeline; it is absent in normal mode.

- [ ] **Step 2: Run tests to verify failure**

Run:

```bash
cd dashboard-ui
npm test -- --run src/components/OrderCenter.test.jsx src/components/RefundDialog.test.jsx src/App.test.jsx
```

Expected: FAIL because components and flows are absent.

- [ ] **Step 3: Implement API and components**

Add:

```js
export const createOrder = (body, key) =>
  apiClient.post('/api/orders', body, { headers: { 'Idempotency-Key': key } })
export const loadOrders = (params = {}) => apiClient.get('/api/orders', { params })
export const loadOrder = (id) => apiClient.get(`/api/orders/${encodeURIComponent(id)}`)
export const createRefund = (body, key) =>
  apiClient.post('/api/refunds', body, { headers: { 'Idempotency-Key': key } })
export const loadRefund = (id) => apiClient.get(`/api/refunds/${encodeURIComponent(id)}`)
```

Generate idempotency keys once per user action and retain them across retryable network errors. Never regenerate a key merely because the first response was lost.

- [ ] **Step 4: Run frontend verification**

Run:

```bash
cd dashboard-ui
npm test
npm run lint
npm run build
```

Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add dashboard-ui/src
git commit -m "feat: add order and refund experience"
```

### Task 8: Migrate Legacy Orders and Remove Immediate-Paid Checkout

**Files:**
- Modify: `tests/migrate-commerce-data.sh`
- Create: `tests/migrate-legacy-orders.sql`
- Modify: `backend-service/internal/httpapi/handler.go`
- Modify: `backend-service/internal/store/store.go`
- Modify: `backend-service/internal/store/postgres.go`
- Modify/Delete: legacy checkout tests under `backend-service/internal/httpapi` and `backend-service/internal/store`
- Modify: `backend-service/cmd/server/main.go`
- Modify: `backend-service/charts/backend-service/*`
- Modify: `higress/charts/higress-routes/templates/httproutes.yaml`

**Interfaces:**
- Produces archived legacy orders with `legacy=true`, null user ID, and payment route `LEGACY_SIMULATED`.
- Removes the legacy backend from public routing.

- [ ] **Step 1: Write failing migration and route tests**

Assert legacy order rows and item snapshots are copied idempotently into `order_db`, are not visible to any authenticated user, and remain available to migration verification.

Assert `/api/cart/checkout` is served only by the BFF/new order flow and no code path writes `status = paid` before a payment/wallet result.

- [ ] **Step 2: Run tests to verify failure**

Run:

```bash
bash tests/migrate-commerce-data.sh --verify-only
rg -n 'Status: *"paid"|status.*paid' backend-service/internal/store backend-service/internal/httpapi
```

Expected: migration verification FAIL and legacy immediate-paid implementation is found.

- [ ] **Step 3: Implement migration and removal**

Copy legacy orders as archival records, derive totals from legacy order items, and map payment labels to `LEGACY_SIMULATED`. Remove the legacy checkout handler and stop deploying/routing the legacy `backend-service` after the new services pass smoke tests.

Retain only reusable seed fixtures already moved into `catalog-service`; delete obsolete mutable commerce ownership from `internal/store`.

- [ ] **Step 4: Run backend tests and route contracts**

Run:

```bash
cd backend-service
go test ./...
cd ..
bash tests/commerce-services-chart.sh
bash tests/migrate-commerce-data.sh --verify-only
```

Expected: PASS and the `rg` query finds only historical docs/tests, not active checkout code.

- [ ] **Step 5: Commit**

```bash
git add tests backend-service/internal backend-service/cmd backend-service/charts higress
git commit -m "refactor: replace immediate checkout with payment sagas"
```

### Task 9: Add Local Payment and Refund Failure Matrix

**Files:**
- Create: `tests/order-payment-e2e.sh`
- Create: `tests/wallet-payment-e2e.sh`
- Create: `tests/refund-e2e.sh`
- Create: `tests/payment-timeout-race.sh`
- Create: `tests/payment-event-ordering.sh`
- Modify: `Makefile`
- Modify: `README.md`

**Interfaces:**
- Produces `make verify-payment-local`.

- [ ] **Step 1: Write the deterministic E2E scripts**

Cover:

- Local Alipay-style direct order success.
- Wallet payment success and insufficient balance.
- Duplicate order submission.
- Callback loss recovered by query.
- Duplicate and out-of-order provider callbacks.
- Success at the 15-minute timeout boundary.
- Whole and partial provider refund.
- Wallet refund.
- Duplicate refund.
- Refund failure, query recovery, and manual review.
- Cart emptying only after order creation and stock committing only after payment.

- [ ] **Step 2: Run the target before adding it**

Run: `make verify-payment-local`

Expected: FAIL because the target does not exist.

- [ ] **Step 3: Add the verification target**

```make
verify-payment-local:
	bash tests/order-payment-e2e.sh
	bash tests/wallet-payment-e2e.sh
	bash tests/refund-e2e.sh
	bash tests/payment-timeout-race.sh
	bash tests/payment-event-ordering.sh
```

Every script must use temporary fixture IDs, bounded polling, and traps for scale/timeout changes.

- [ ] **Step 4: Run the phase gate**

Run:

```bash
make test
make lint
make build
make deploy
make verify
make verify-payment-local
```

Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add tests/order-payment-e2e.sh tests/wallet-payment-e2e.sh tests/refund-e2e.sh tests/payment-timeout-race.sh tests/payment-event-ordering.sh Makefile README.md
git commit -m "test: cover payment and refund sagas"
```
