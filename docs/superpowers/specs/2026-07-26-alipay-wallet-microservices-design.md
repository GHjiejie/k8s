# Alipay Sandbox, Wallet, Kafka, and Redis Design

**Date:** 2026-07-26

**Status:** Approved design

**Target environment:** Local OrbStack Kubernetes behind Higress

## 1. Context

The current fruit store has a React frontend, a Go backend, PostgreSQL persistence, and user authentication. Checkout accepts WeChat Pay, Alipay, or bank card as labels, but the backend completes checkout synchronously, immediately stores the order as `paid`, deducts inventory, and clears the cart. No payment provider is contacted.

The project has no wallet, recharge, payment-intent state machine, asynchronous provider notification, provider signature verification, payment query, payment close, refund workflow, reconciliation, Kafka, or Redis.

This design replaces the immediate simulated checkout with a high-fidelity payment platform. It supports:

- A real Alipay official sandbox adapter for manual acceptance.
- A deterministic local payment sandbox for automated and failure testing.
- Direct Alipay order payment.
- Alipay wallet recharge followed by wallet order payment.
- Full and partial order refunds to the original payment route.
- Kafka-driven long-running workflows.
- Redis-backed acceleration that never becomes the financial source of truth.
- Strict microservice data ownership.

## 2. Goals

1. Exercise a realistic payment lifecycle without moving real money.
2. Make duplicate, delayed, lost, and out-of-order events safe.
3. Keep wallet balances, order states, inventory, and refunds auditable.
4. Support both real Alipay sandbox acceptance and deterministic CI tests through one provider contract.
5. Let anonymous visitors browse and add items while requiring login for recharge and payment.
6. Expose wallet, order history, payment progress, and refund progress in the React UI.
7. Use Kafka for durable asynchronous commands and events.
8. Use Redis for rebuildable, low-latency state only.
9. Run locally in a lightweight profile and provide a higher-availability sandbox profile for failure exercises.

## 3. Non-Goals

- Production Alipay onboarding or real-money collection.
- WeChat Pay, bank-card processing, or additional payment providers.
- Cash withdrawal from the wallet.
- Refunding a wallet recharge as a withdrawal.
- Mixed or split payment between wallet and Alipay for one order.
- Chargebacks, disputes, settlement, merchant payout, tax, or accounting-general-ledger integration.
- Shipping, delivery tracking, promotions, coupons, or loyalty points.
- Storing Alipay buyer credentials or collecting payment credentials in the store UI.
- A production multi-region deployment.

## 4. Selected Approach

The system uses two implementations of one `PaymentProvider` contract:

1. `AlipaySandboxProvider` signs requests with RSA2, opens the official sandbox cashier, verifies asynchronous notifications, queries payment state, closes unpaid trades, and submits and queries refunds.
2. `LocalSandboxProvider` talks to a local sandbox service that implements the same observable behavior and can deterministically produce success, failure, delay, timeout, duplicate notification, out-of-order notification, query recovery, and refund failure. The local service signs callbacks with its own RSA2 test key so automated tests exercise signature verification instead of bypassing it.

The local provider is the default for automated tests. The Alipay provider is enabled only when the sandbox secret and a public HTTPS base URL are present. Business services do not branch on the provider beyond the provider contract.

## 5. System Architecture

### 5.1 Entry Layer

- The React application exposes the catalog, cart, checkout, wallet, order center, payment result, and refund interfaces.
- Higress remains the public entry point.
- A thin BFF exposes stable REST APIs to the browser, propagates trace and correlation identifiers, enforces authentication requirements, and applies distributed rate limits.
- Browser requests never contain provider secrets and never construct Alipay gateway parameters.

### 5.2 Services

#### `identity-service`

Owns users, password hashes, sessions, and user profile data. It is the evolution of the current gRPC user service.

#### `catalog-service`

Owns product data, prices, physical inventory, and stock reservations. It provides idempotent reserve, commit, and release operations.

#### `cart-service`

Owns durable carts and cart items. Redis accelerates cart reads, while `cart_db` is the recoverable source of truth.

#### `order-service`

Owns immutable order snapshots, order status, refundable quantities, and the order Saga. It orchestrates price and stock locking, payment initiation, payment-result handling, inventory confirmation, cancellation, and compensation.

#### `payment-service`

Owns payment intents, provider trades, provider event ingestion, provider adapters, payment status, payment close, and payment query. It handles both wallet recharges and direct Alipay order payments.

The Alipay asynchronous notification endpoint belongs to this service. It verifies the signature and business identity before persisting an Inbox record.

#### `wallet-service`

Owns wallet balances and the immutable wallet ledger. It performs idempotent credit, debit, and reversal operations under a local database transaction and never allows a negative balance.

#### `refund-service`

Owns refund requests, refund items, refund status, and the refund Saga. It coordinates order eligibility, Alipay refund or wallet credit, and final order refund state.

#### `reconciliation-service`

Runs scheduled payment and refund queries, compares provider state with local state, detects stuck Sagas and Inbox/Outbox backlog, and records reconciliation issues for review and replay.

#### `local-payment-sandbox`

Exists only in non-production profiles. It renders a clear sandbox cashier, accepts test actions, and emits RSA2-signed callbacks with configured timing and failure scenarios. `payment-service` verifies those callbacks with the local sandbox public key through the same verification boundary used by the Alipay adapter. Its control API is not routed by the production profile.

### 5.3 Synchronous and Asynchronous Communication

- Browser-facing commands and queries use REST through Higress/BFF.
- Internal request/response calls use versioned Protobuf/gRPC.
- Cross-service state transitions use versioned Kafka commands and events.
- A service never queries another service's database.

Synchronous gRPC calls are limited to operations that must return an immediate answer, such as current-user validation, initial inventory reservation, wallet balance display, and creation of an Alipay cashier action. Long-running results and compensation are Kafka-driven.

## 6. Data Ownership

The local cluster uses one PostgreSQL server for operational simplicity, but every service receives:

- A separate PostgreSQL database.
- A separate database user.
- Permission only for its own database.
- Independent migrations.

The databases are:

- `identity_db`
- `catalog_db`
- `cart_db`
- `order_db`
- `payment_db`
- `wallet_db`
- `refund_db`
- `reconciliation_db`

This arrangement allows a later move to separate PostgreSQL servers without changing service contracts.

### 6.1 Principal Tables

`identity_db`:

- `users`
- `user_sessions`

`catalog_db`:

- `products`
- `stock_levels`
- `stock_reservations`
- `inbox_events`
- `outbox_events`

`cart_db`:

- `carts`
- `cart_items`
- `outbox_events`

`order_db`:

- `orders`
- `order_items`
- `order_saga_steps`
- `idempotency_records`
- `inbox_events`
- `outbox_events`

`payment_db`:

- `payment_intents`
- `provider_transactions`
- `provider_event_inbox`
- `idempotency_records`
- `outbox_events`

`wallet_db`:

- `wallets`
- `wallet_ledger`
- `idempotency_records`
- `inbox_events`
- `outbox_events`

`refund_db`:

- `refunds`
- `refund_items`
- `refund_saga_steps`
- `idempotency_records`
- `inbox_events`
- `outbox_events`

`reconciliation_db`:

- `reconciliation_runs`
- `reconciliation_issues`
- `replay_audit`

### 6.2 Money and Wallet Invariants

- All application amounts use signed 64-bit integer cents and currency `CNY`.
- Provider decimal amounts are converted at the provider boundary with exact two-decimal validation.
- `wallets.balance_cents` is updated in the same transaction as an immutable `wallet_ledger` entry.
- A wallet debit is rejected when it would make the balance negative.
- Every ledger entry has a globally unique business reference.
- One successful recharge can create at most one credit.
- One wallet order can create at most one debit and one compensating reversal.
- Cumulative refunds cannot exceed the captured amount or refundable item quantities.
- No application path updates a wallet balance without a ledger entry.

## 7. Kafka Design

### 7.1 Delivery Semantics

Kafka provides at-least-once delivery. Financial correctness comes from:

- Transactional Outbox in every producing service.
- Inbox or consumer-record deduplication in every consuming service.
- Unique business references.
- Aggregate versions and legal transition tables.
- Idempotent command handlers.

The design does not claim cross-service exactly-once delivery.

### 7.2 Partitioning and Ordering

Messages are keyed by the aggregate that requires ordering:

- `order_id` for order commands and events.
- `payment_id` for payment commands and events.
- `wallet_id` for wallet commands and events.
- `refund_id` for refund commands and events.

Ordering is guaranteed only within one aggregate. Consumers must tolerate duplicates and unrelated interleaving.

### 7.3 Event Envelope

Each Kafka message contains:

- `eventId`
- `eventType`
- `schemaVersion`
- `aggregateType`
- `aggregateId`
- `aggregateVersion`
- `occurredAt`
- `producer`
- `correlationId`
- `causationId`
- `traceId`
- `payload`

Payloads contain immutable data required by the consumer. They exclude secrets and unnecessary personal information.

### 7.4 Topics

Version-one topics are:

- `commerce.order.commands.v1`
- `commerce.order.events.v1`
- `commerce.stock.commands.v1`
- `commerce.stock.events.v1`
- `commerce.payment.commands.v1`
- `commerce.payment.events.v1`
- `commerce.wallet.commands.v1`
- `commerce.wallet.events.v1`
- `commerce.refund.commands.v1`
- `commerce.refund.events.v1`
- `commerce.reconciliation.commands.v1`
- `commerce.reconciliation.events.v1`

Each topic has a corresponding dead-letter topic ending in `.dlq.v1`.

### 7.5 Principal Events

- `StockReserved`
- `StockReservationRejected`
- `StockCommitted`
- `StockReleased`
- `OrderAwaitingPayment`
- `OrderPaid`
- `OrderPaymentFailed`
- `OrderCancelled`
- `PaymentActionRequired`
- `PaymentProcessing`
- `PaymentSucceeded`
- `PaymentFailed`
- `PaymentExpired`
- `WalletCredited`
- `WalletDebited`
- `WalletDebitRejected`
- `WalletDebitReversed`
- `RefundRequested`
- `RefundSucceeded`
- `RefundFailed`
- `ReconciliationMismatchDetected`
- `UserAnonymizationRequested`

JSON Schema files are versioned in the repository. Compatibility tests reject removal or incompatible redefinition of existing fields within the same major topic version.

### 7.6 Retries and Dead Letters

- Retriable infrastructure failures use bounded exponential backoff with jitter.
- Business rejections produce explicit domain events rather than retries.
- A poison message enters the DLQ after the configured retry limit.
- DLQ records retain the original message, consumer name, failure category, last error, and timestamps.
- Replays create an audited replay record and preserve the original event ID so normal Inbox deduplication remains effective.

## 8. Redis Design

Redis stores only data that is safe to lose and rebuild:

- Gateway distributed rate-limit counters.
- Short-lived session validation and session-revocation cache.
- Cart read cache backed by `cart_db`.
- Payment-result polling cache backed by `payment_db`.
- Hot idempotency-key cache backed by durable idempotency records.
- Local sandbox scenario state and delayed-action TTLs.

Redis does not store the authoritative wallet balance, authoritative payment state, authoritative order state, or the only copy of a cart.

The local deployment may use one Redis installation, but services use separate ACL users and key prefixes. Production-style configuration does not rely on Redis logical database numbers for isolation.

When Redis is unavailable:

- Reads fall back to the owning PostgreSQL database.
- Writes that require durable idempotency continue through the database.
- Gateway rate limiting enters a conservative local fallback.
- The system reports degraded health and higher latency, not incorrect funds.

## 9. External REST API

Authenticated endpoints derive the user from the server-side session. A client cannot provide another user ID.

Every mutating endpoint that declares `Idempotency-Key` scopes the key to the authenticated user and operation. The service stores a canonical request hash and final resource reference for at least the life of the created resource. Reusing the key with the same payload returns the original result; reusing it with a different payload returns `409 IDEMPOTENCY_CONFLICT`. Redis may cache the result but cannot shorten the durable guarantee.

Accepted asynchronous commands return `202 Accepted` with a resource ID and current status. Synchronously created resources return `201 Created`. Domain rejections use stable machine-readable error codes; clients do not infer retry safety from HTTP status alone.

### 9.1 Wallet

- `GET /api/wallet`
- `GET /api/wallet/ledger?cursor=<opaque>&limit=<n>`
- `POST /api/wallet/topups`
- `GET /api/wallet/topups/{topupId}`

`POST /api/wallet/topups` requires `Idempotency-Key` and accepts:

```json
{
  "amountCents": 10000,
  "checkoutSurface": "web"
}
```

`checkoutSurface` is `web` or `wap`. The default configurable range is ¥1.00 through ¥5,000.00 per recharge.

### 9.2 Orders and Payment

- `POST /api/orders`
- `GET /api/orders?cursor=<opaque>&status=<optional>`
- `GET /api/orders/{orderId}`
- `POST /api/orders/{orderId}/payments`
- `GET /api/payments/{paymentId}`

`POST /api/orders` requires `Idempotency-Key` and accepts a cart ID, delivery information, and payment method `alipay` or `wallet`. Prices, stock, total, user, and wallet balance are never trusted from the request.

An asynchronous Alipay response contains:

```json
{
  "orderId": "order_...",
  "paymentId": "payment_...",
  "status": "REQUIRES_ACTION",
  "nextAction": {
    "type": "redirect",
    "url": "https://..."
  },
  "expiresAt": "2026-07-26T12:15:00Z"
}
```

The provider URL is created and allow-listed by the server. The browser does not generate or modify signed fields.

### 9.3 Refunds

- `POST /api/refunds`
- `GET /api/refunds/{refundId}`

`POST /api/refunds` requires `Idempotency-Key` and accepts the order ID, selected order-line quantities, and a bounded plain-text reason. The backend derives the refundable amount from the immutable order snapshot and prior successful refunds.

### 9.4 Provider Notification

- `POST /api/payments/alipay/notify`

This route is unauthenticated because Alipay calls it, but it:

1. Applies strict method, content-type, body-size, and field-count limits.
2. Parses the provider form exactly once.
3. Verifies the RSA2 signature with the configured Alipay public key.
4. Verifies the sandbox application, seller, merchant trade number, currency, amount, and legal provider status.
5. Inserts a uniquely keyed `provider_event_inbox` record.
6. Returns the provider-required acknowledgement only after durable persistence.

The browser return route never marks a payment successful. It shows `PROCESSING` and polls the store API.

## 10. Internal gRPC Contracts

The repository stores versioned Protobuf definitions for:

- Identity session validation.
- Catalog stock reservation, commit, and release.
- Cart snapshot retrieval.
- Payment creation, close, query, refund, and notification verification.
- Wallet balance query and immediate command acceptance.

gRPC calls use deadlines, propagate trace context, and return stable domain codes. A transport timeout is treated as an unknown outcome when the operation may have been accepted.

## 11. Payment and Order State Machines

### 11.1 Payment Intent

Payment-intent type is `TOP_UP` or `ORDER`. Its legal states are:

- `CREATED`
- `REQUIRES_ACTION`
- `PROCESSING`
- `SUCCEEDED`
- `FAILED`
- `EXPIRED`
- `CANCELLED`

Terminal states never move backward. A delayed success received while local timeout handling is in progress is resolved by provider query before cancellation.

### 11.2 Order

Order states are:

- `CREATED`
- `RESERVING_STOCK`
- `AWAITING_PAYMENT`
- `PAYMENT_PROCESSING`
- `PAID`
- `PAYMENT_FAILED`
- `CANCELLED`
- `PARTIALLY_REFUNDED`
- `REFUNDED`

Order payment and fulfillment status remain separate internally even when the UI presents one concise status.

### 11.3 Refund

Refund states are:

- `REQUESTED`
- `PROCESSING`
- `RETRYABLE_FAILED`
- `MANUAL_REVIEW`
- `SUCCEEDED`
- `REJECTED`

An unknown provider response remains `PROCESSING` or becomes `RETRYABLE_FAILED` only after query evidence. The system does not blindly submit a second refund.

### 11.4 Stock Reservation

Reservation states are:

- `ACTIVE`
- `COMMITTED`
- `RELEASED`
- `EXPIRED`

The standard payment window is 15 minutes. `expires_at` schedules timeout handling but does not independently release inventory. The order Saga first closes and queries the Alipay trade; only a confirmed unpaid result permits reservation release. This prevents a payment-success/timeout race from overselling or cancelling a paid order.

## 12. Saga Flows

### 12.1 Direct Alipay Order

1. The BFF authenticates the user and passes the idempotent order command to `order-service`.
2. `order-service` obtains a durable cart snapshot and requests a stock reservation.
3. On reservation success, it creates an immutable order snapshot.
4. It asks `payment-service` to create an Alipay order payment.
5. The browser follows the returned cashier action.
6. The Alipay notification is verified and durably ingested.
7. `PaymentSucceeded` advances the order Saga.
8. `order-service` requests inventory commit and marks the order paid.
9. If payment expires or is confirmed failed, the Saga releases inventory and cancels or exposes a retry while the reservation remains active.

### 12.2 Wallet Order

1. The order and stock reservation are created as above.
2. `order-service` sends an idempotent wallet-debit command.
3. `wallet-service` locks the wallet row, verifies the balance, adds one debit ledger entry, and updates the balance in one transaction.
4. `WalletDebited` advances the order to paid and commits inventory.
5. `WalletDebitRejected` releases inventory and marks payment failed.
6. A permanent failure after a successful debit triggers one uniquely referenced wallet reversal before order cancellation.

### 12.3 Wallet Recharge

1. The authenticated user creates a top-up intent.
2. `payment-service` derives the amount and creates an Alipay sandbox payment.
3. The verified success event produces `PaymentSucceeded`.
4. `wallet-service` creates one uniquely referenced credit ledger entry.
5. `WalletCredited` completes the top-up view.
6. Duplicate provider events or Kafka redelivery return the original result without another credit.

### 12.4 Refund

1. The user selects whole-order or partial line quantities.
2. `refund-service` asks `order-service` to reserve those refundable quantities, preventing concurrent over-refund.
3. For an Alipay-paid order, it asks `payment-service` to submit and query the provider refund.
4. For a wallet-paid order, it asks `wallet-service` to create one refund credit.
5. Success finalizes the reserved quantities and changes the order to `PARTIALLY_REFUNDED` or `REFUNDED`.
6. Rejection releases the refundable-quantity reservation.
7. Unknown or exhausted technical failures enter `MANUAL_REVIEW` without issuing a duplicate refund.

## 13. User Experience

### 13.1 Authentication Rule

Anonymous users may browse and modify a cart. Opening recharge or submitting an order requires login. After login, the existing cart remains available and can be checked out.

### 13.2 Checkout

Checkout displays:

- Backend-authoritative items and total.
- Delivery details.
- The stock-reservation deadline.
- `支付宝沙箱` and `钱包余额` payment methods.
- The current wallet balance.
- A recharge shortcut when the wallet balance is insufficient.
- A visible sandbox label.

Submission is idempotent and disables duplicate actions while pending.

### 13.3 Wallet

The wallet view displays:

- Available balance.
- Preset recharge amounts ¥50, ¥100, ¥200, and ¥500.
- A custom amount within the server-configured range.
- Ledger entries for recharge, purchase, refund, and reversal.
- Business reference, timestamp, signed amount, and processing status.

### 13.4 Payment Result

Returning from Alipay opens a processing page. It displays the merchant order number and polls `GET /api/payments/{paymentId}`. A manual query button is safe and idempotent. The page never treats query-string values as proof of payment.

### 13.5 Order Center and Refund

The order center filters orders by status and displays payment route and payment/refund progress. Eligible paid orders expose a refund action.

The refund dialog permits whole-order or partial line quantities, calculates the amount from the order snapshot, collects a bounded reason, identifies the original refund route, and displays asynchronous progress and manual-review status.

## 14. Failure Handling

### 14.1 Alipay or Network Uncertainty

A timeout after sending create, close, query, or refund is treated according to whether the provider may have accepted the operation. Potentially accepted operations become unknown/processing and are queried. They are not immediately repeated with a new merchant reference.

### 14.2 Kafka Failure

Business transactions still commit their local state and Outbox rows. The relay resumes publication after Kafka recovers. Readiness reflects a sustained inability to publish, and metrics expose oldest Outbox age.

### 14.3 Redis Failure

Services fall back to their databases and continue durable idempotency checks. Payment and wallet correctness does not change.

### 14.4 Service or Database Failure

Saga steps remain durable. Retriable failures use bounded exponential backoff. Exhausted steps enter manual review with a complete causal timeline.

### 14.5 Duplicate and Out-of-Order Data

- Provider notification identity and merchant trade numbers have uniqueness constraints.
- Inbox records deduplicate Kafka events.
- Aggregate versions reject stale transitions.
- Legal state-transition tables prevent terminal-state reversal.
- A conflicting duplicate is recorded as a reconciliation issue rather than silently accepted.

## 15. Security

- Alipay credentials are stored only in a Kubernetes Secret or local environment variables.
- The application private key, Alipay public key, sandbox buyer credentials, and session tokens are never committed.
- Provider endpoints and redirect hosts are allow-listed.
- Callback signature and business fields are both verified.
- Provider payloads, HTTP logs, Kafka payloads, and traces redact signatures, credentials, session tokens, full mobile numbers, and unnecessary addresses.
- Services use distinct database and Redis ACL credentials.
- Kubernetes workloads run as non-root with read-only filesystems and no service-account token unless required.
- Network policies restrict direct access to databases, Kafka, Redis, and internal services.
- Replay controls use unique event identity, provider trade identity, timestamps, and legal state transitions.
- Local sandbox control endpoints are unavailable in the Alipay acceptance profile.

Deleting an account revokes its sessions and emits `UserAnonymizationRequested`. Services remove or pseudonymize user-facing profile copies and direct personal data that is no longer required, while retaining opaque transaction identifiers, ledger amounts, state transitions, and audit evidence needed to preserve financial invariants. A deleted account cannot be restored by logging in again, and its wallet cannot be accessed.

## 16. Observability and Operations

All services emit structured logs and OpenTelemetry traces carrying the correlation, causation, trace, user-safe order, payment, and refund identifiers.

Metrics cover:

- Payment and refund success/failure/unknown rates.
- Payment duration by provider operation.
- Active and expired stock reservations.
- Wallet debit rejection and reversal counts.
- Kafka consumer lag and DLQ rate.
- Inbox duplicate count.
- Outbox backlog count and oldest age.
- Saga age and manual-review count.
- Redis hit rate and database fallback rate.
- Reconciliation mismatches.

The order and refund views expose a sanitized Saga timeline for development diagnostics. Operational replay is audited.

## 17. Kubernetes Deployment

Every service has its own Deployment, Service, ConfigMap, Secret references, probes, resource controls, and Helm chart values. Higress routes only public BFF, Alipay notification, and permitted local-sandbox endpoints.

### 17.1 `dev-lite`

- One Kafka broker in KRaft mode with a PVC.
- One Redis instance.
- One replica per business service and worker.
- One PostgreSQL instance hosting separate service databases.
- Local provider enabled by default.
- Alipay provider enabled when its Secret and public HTTPS URL are supplied.

### 17.2 `sandbox-ha`

- Three Kafka brokers.
- Redis primary, replicas, and Sentinel.
- Multiple payment, order, wallet, refund, and relay workers.
- Pod disruption and failure exercises.
- The same one-server/multiple-database PostgreSQL arrangement for this local project; database high availability remains outside scope.

Both profiles provide deterministic Make targets for install, deploy, verify, and uninstall. Uninstall does not delete PVCs unless an explicit destructive cleanup target is used.

## 18. Required External Resources

The user will supply:

1. An authenticated Alipay Open Platform sandbox application from <https://open.alipay.com/develop/sandbox/app>.
2. Sandbox `APP_ID`.
3. Application private key.
4. Alipay public key.
5. Sandbox gateway URL.
6. Sandbox seller identity when the console exposes it separately.
7. Sandbox buyer credentials for manual acceptance.
8. A temporary public HTTPS base URL that forwards to the local Higress payment-notification route.

The repository supplies a Secret template containing keys but no values. The user must not paste private keys or buyer passwords into chat or commit them.

Official entry points:

- Alipay Open Platform: <https://open.alipay.com/>
- Sandbox application: <https://open.alipay.com/develop/sandbox/app>
- Web/mobile application access: <https://open.alipay.com/module/webApp>
- Developer and key tools: <https://open.alipay.com/tool>

## 19. Test Strategy

### 19.1 Unit and Property Tests

- Legal and illegal state transitions.
- Exact cent/decimal conversion.
- Wallet balance and ledger invariants.
- Cumulative refund and refundable-quantity limits.
- Idempotency under repeated commands.
- Order Saga compensation decisions.
- Provider callback field validation.

### 19.2 Contract Tests

- REST OpenAPI request and response compatibility.
- Internal Protobuf backward compatibility.
- Kafka JSON Schema compatibility.
- Producer/consumer contract fixtures for every command and event.
- Both payment providers pass the same provider contract suite.

### 19.3 Component Tests

Tests use real disposable PostgreSQL databases, Kafka, and Redis:

- Transactional Outbox publication.
- Inbox deduplication.
- Kafka redelivery and partition ordering.
- Redis failure and database fallback.
- Service restart between transaction commit and event publication.
- DLQ production and audited replay.

### 19.4 Local Sandbox End-to-End Matrix

The deterministic suite covers:

- Recharge success, rejection, cancellation, expiration, and delayed success.
- Direct Alipay-style order success and failure.
- Wallet success and insufficient balance.
- Duplicate button submissions.
- Duplicate, delayed, and out-of-order callbacks.
- Callback loss recovered by query.
- Payment success at the order-expiry boundary.
- Kafka outage with Outbox catch-up.
- Redis outage.
- Worker and service restarts.
- Full refund, partial refund, duplicate refund, refund failure, and query recovery.
- Reconciliation mismatch and manual replay.

### 19.5 Official Alipay Sandbox Acceptance

Manual or opt-in tests verify:

- Web and WAP sandbox cashier actions.
- RSA2 request signing.
- Public HTTPS asynchronous notification.
- Signature and business-field verification.
- Payment query and close.
- Whole and partial refund.
- Refund query.
- Browser return remaining untrusted.
- Account deletion revoking access while preserving anonymized ledger invariants.

Official sandbox tests do not run in ordinary CI and skip with an explicit reason when credentials or the public callback URL are absent.

### 19.6 Resilience Exercises

The `sandbox-ha` profile verifies:

- Kafka broker disruption and consumer catch-up.
- Redis primary failover.
- Concurrent worker processing.
- Pod restart during each Saga stage.
- Backlog recovery without duplicate wallet or refund entries.

## 20. Migration Strategy

The implementation proceeds behind existing Higress routes:

1. Add infrastructure, contracts, shared message-envelope conventions, and observability.
2. Move current identity data and API into `identity-service`.
3. Extract catalog/inventory and cart ownership while preserving browser API compatibility through the BFF.
4. Add payment, wallet, local sandbox, and reconciliation services.
5. Add order and refund Sagas.
6. Add wallet, payment-result, order-center, and refund UI.
7. Switch checkout from immediate `paid` creation to the new order API.
8. Remove legacy payment labels and immediate-paid checkout after migration verification.

No step permits two services to write the same business table. Compatibility adapters are temporary and are removed in the final switch.

## 21. Acceptance Criteria

- Anonymous users can browse and add items but must log in to recharge or pay.
- A logged-in user can recharge through the local provider and the official Alipay sandbox.
- A successful recharge creates exactly one wallet credit under duplicate callbacks and Kafka redelivery.
- A user can pay an order directly through Alipay or from wallet balance.
- Prices, totals, inventory, identity, and refundable amounts are server-authoritative.
- Payment completion depends on verified notification or provider query, never browser return data.
- An unpaid order expires without losing inventory; a paid-at-boundary order is not cancelled.
- A user can request whole or partial original-route refunds.
- Wallet and Alipay refunds are idempotent and cannot exceed captured funds.
- Kafka downtime delays events without losing committed work.
- Redis downtime degrades latency without changing financial results.
- Every service owns a separate database and cannot query another service's database.
- The deterministic local sandbox covers the documented failure matrix in automated tests.
- Official Alipay sandbox payment, query, close, notification, and refund pass acceptance with user-supplied resources.
- Secrets and sandbox credentials are absent from Git history and logs.
- Account deletion revokes access and removes direct profile data without corrupting wallet, order, payment, or refund audit records.
