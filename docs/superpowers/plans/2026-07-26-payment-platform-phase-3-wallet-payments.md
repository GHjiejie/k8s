# Payment Platform Phase 3 Wallet and Payments Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add an auditable wallet, payment intents, a deterministic RSA2 local payment sandbox, wallet recharge, payment polling, and provider reconciliation.

**Architecture:** `payment-service` owns provider-facing payment state, `wallet-service` owns balance and ledger, and Kafka connects successful top-ups to idempotent wallet credits. The browser creates top-ups through the BFF, leaves for the local cashier, and treats the return page as untrusted until the service reports success and applied wallet credit.

**Tech Stack:** Go 1.24, PostgreSQL 16, Kafka 4.3.1, Redis 8.8, RSA2 from Go `crypto/rsa`, gRPC/Protobuf, React/Vitest, Helm.

## Global Constraints

- Phase 2 verification must pass before starting.
- All amounts are `int64` cents in `CNY`; provider decimal conversion occurs only inside provider adapters.
- Wallet balance changes only with an immutable ledger entry in one local transaction.
- A business reference can affect a wallet exactly once.
- Local sandbox callbacks use RSA2 and the same verification boundary as Alipay callbacks.
- Browser return parameters never mark a payment successful.
- Recharge requires an authenticated user and an `Idempotency-Key`.
- Default recharge range is 100 through 500000 cents.

---

### Task 1: Define Wallet, Payment, and Recharge Event Contracts

**Files:**
- Create: `backend-service/proto/wallet/v1/wallet.proto`
- Create: `backend-service/proto/payment/v1/payment.proto`
- Generate: `backend-service/gen/wallet/v1/*`
- Generate: `backend-service/gen/payment/v1/*`
- Create: `backend-service/contracts/events/v1/payment-action-required.schema.json`
- Modify: `backend-service/contracts/events/v1/payment-succeeded.schema.json`
- Create: `backend-service/contracts/events/v1/payment-failed.schema.json`
- Create: `backend-service/contracts/events/v1/wallet-credit-command.schema.json`
- Create: `backend-service/contracts/events/v1/wallet-debit-command.schema.json`
- Create: `backend-service/contracts/events/v1/wallet-debit-reversal-command.schema.json`
- Modify: `backend-service/contracts/events/v1/wallet-credited.schema.json`
- Create: `backend-service/contracts/events/v1/wallet-debited.schema.json`
- Create: `backend-service/contracts/events/v1/wallet-debit-rejected.schema.json`
- Create: `backend-service/contracts/events/v1/wallet-debit-reversed.schema.json`
- Create: `backend-service/internal/platform/contracts/payment_contracts_test.go`

**Interfaces:**
- Produces:

```protobuf
service PaymentService {
  rpc CreateTopUp(CreateTopUpRequest) returns (PaymentIntent);
  rpc GetTopUp(GetTopUpRequest) returns (PaymentIntent);
  rpc GetPayment(GetPaymentRequest) returns (PaymentIntent);
  rpc QueryPayment(QueryPaymentRequest) returns (PaymentIntent);
}

service WalletService {
  rpc GetWallet(GetWalletRequest) returns (Wallet);
  rpc ListLedger(ListLedgerRequest) returns (ListLedgerResponse);
}
```

- [ ] **Step 1: Write failing descriptor and schema tests**

Assert:

- `CreateTopUpRequest` has `user_id`, `amount_cents`, `currency`, `checkout_surface`, `idempotency_key`, and `request_hash`.
- `PaymentIntent` has `payment_id`, `purpose`, `subject_id`, `user_id`, `amount_cents`, `currency`, `provider`, `status`, `completion_status`, `next_action`, and timestamps. For `TOP_UP`, `subject_id` is a generated `topup_...` ID distinct from `payment_id`.
- `Wallet` has `wallet_id`, `user_id`, `balance_cents`, `currency`, and `version`.
- Event schemas require opaque IDs and exclude email, mobile, address, signatures, and tokens.

- [ ] **Step 2: Run tests to verify failure**

Run: `cd backend-service && go test ./internal/platform/contracts -run 'Payment|Wallet' -v`

Expected: FAIL because contracts are absent.

- [ ] **Step 3: Define contracts and schemas**

Use enums:

```protobuf
enum PaymentStatus {
  PAYMENT_STATUS_UNSPECIFIED = 0;
  PAYMENT_STATUS_CREATED = 1;
  PAYMENT_STATUS_REQUIRES_ACTION = 2;
  PAYMENT_STATUS_PROCESSING = 3;
  PAYMENT_STATUS_SUCCEEDED = 4;
  PAYMENT_STATUS_FAILED = 5;
  PAYMENT_STATUS_EXPIRED = 6;
  PAYMENT_STATUS_CANCELLED = 7;
}

enum CompletionStatus {
  COMPLETION_STATUS_UNSPECIFIED = 0;
  COMPLETION_STATUS_PENDING = 1;
  COMPLETION_STATUS_APPLIED = 2;
}
```

`NextAction` supports `REDIRECT` with a server-generated URL. Ledger pagination uses opaque cursor bytes encoded as URL-safe base64 by the BFF.

- [ ] **Step 4: Generate and test**

Run:

```bash
cd backend-service
make generate
buf lint
go test ./internal/platform/contracts -run 'Payment|Wallet' -v
```

Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add backend-service/proto/payment backend-service/proto/wallet backend-service/gen/payment backend-service/gen/wallet backend-service/contracts/events/v1 backend-service/internal/platform/contracts/payment_contracts_test.go
git commit -m "feat: define payment and wallet contracts"
```

### Task 2: Implement `wallet-service` and Immutable Ledger

**Files:**
- Create: `backend-service/cmd/wallet-service/main.go`
- Create: `backend-service/internal/wallet/model.go`
- Create: `backend-service/internal/wallet/service.go`
- Create: `backend-service/internal/wallet/repository.go`
- Create: `backend-service/internal/wallet/consumer.go`
- Create: `backend-service/internal/wallet/migrations/001_wallet.sql`
- Create: `backend-service/internal/wallet/service_test.go`
- Create: `backend-service/internal/wallet/repository_integration_test.go`

**Interfaces:**
- Consumes `WalletCreditRequested`, `WalletDebitRequested`, and `WalletDebitReversalRequested`.
- Produces `WalletCredited`, `WalletDebited`, `WalletDebitRejected`, and `WalletDebitReversed`.
- Produces:

```go
func (s *Service) Credit(ctx context.Context, cmd CreditCommand) (Entry, error)
func (s *Service) Debit(ctx context.Context, cmd DebitCommand) (Entry, error)
func (s *Service) ReverseDebit(ctx context.Context, cmd ReverseCommand) (Entry, error)
```

- [ ] **Step 1: Write failing wallet invariant tests**

Cover:

- First access creates one `CNY` wallet with zero balance.
- Credit 10000 creates balance 10000 and one positive ledger entry.
- Duplicate credit business reference returns the original entry.
- Duplicate reference with a different amount returns `ErrIdempotencyConflict`.
- Debit 3000 creates balance 7000 and one negative entry.
- Debit 8000 returns `ErrInsufficientFunds` without a ledger row.
- Concurrent debits never make balance negative.
- Reversal links to the original debit and runs once.

- [ ] **Step 2: Run tests to verify failure**

Run: `cd backend-service && go test ./internal/wallet -v`

Expected: FAIL because the package does not exist.

- [ ] **Step 3: Implement schema and row-lock transactions**

Use:

```sql
CREATE TABLE wallets (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL UNIQUE,
    currency TEXT NOT NULL CHECK (currency = 'CNY'),
    balance_cents BIGINT NOT NULL DEFAULT 0 CHECK (balance_cents >= 0),
    version BIGINT NOT NULL DEFAULT 1,
    created_at TIMESTAMPTZ NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL
);

CREATE TABLE wallet_ledger (
    id TEXT PRIMARY KEY,
    wallet_id TEXT NOT NULL REFERENCES wallets(id),
    business_reference TEXT NOT NULL UNIQUE,
    entry_type TEXT NOT NULL,
    amount_cents BIGINT NOT NULL CHECK (amount_cents <> 0),
    balance_after_cents BIGINT NOT NULL CHECK (balance_after_cents >= 0),
    related_entry_id TEXT,
    metadata JSONB NOT NULL DEFAULT '{}',
    created_at TIMESTAMPTZ NOT NULL
);
```

Lock the wallet row with `FOR UPDATE`, check existing business reference before mutation, update balance and version, insert ledger and Outbox event, and commit once.

- [ ] **Step 4: Run tests**

Run:

```bash
cd backend-service
TEST_WALLET_DATABASE_URL="$TEST_DATABASE_URL" go test ./internal/wallet -v
TEST_WALLET_DATABASE_URL="$TEST_DATABASE_URL" go test -race ./internal/wallet
```

Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add backend-service/cmd/wallet-service backend-service/internal/wallet
git commit -m "feat: add wallet ledger service"
```

### Task 3: Build RSA2 `local-payment-sandbox`

**Files:**
- Create: `backend-service/cmd/local-payment-sandbox/main.go`
- Create: `backend-service/internal/sandbox/model.go`
- Create: `backend-service/internal/sandbox/server.go`
- Create: `backend-service/internal/sandbox/signing.go`
- Create: `backend-service/internal/sandbox/scenarios.go`
- Create: `backend-service/internal/sandbox/templates/checkout.html`
- Create: `backend-service/internal/sandbox/server_test.go`
- Create: `backend-service/internal/sandbox/signing_test.go`
- Create: `tests/ensure-local-sandbox-key.sh`

**Interfaces:**
- Consumes an RSA private key mounted from `local-sandbox-signing`.
- Produces internal create/query/close/refund endpoints and `/sandbox/checkout/{token}`.
- Produces RSA2-signed form callbacks.

- [ ] **Step 1: Write failing RSA2 and scenario tests**

```go
func TestSignAndVerifyCallback(t *testing.T) {
    privateKey := generateKey(t)
    values := url.Values{
        "out_trade_no": {"pay_1"},
        "trade_status": {"TRADE_SUCCESS"},
        "total_amount": {"100.00"},
    }
    signature, err := sandbox.SignForm(privateKey, values)
    if err != nil {
        t.Fatal(err)
    }
    if err := sandbox.VerifyForm(&privateKey.PublicKey, values, signature); err != nil {
        t.Fatal(err)
    }
}
```

Scenario tests cover success, rejection, cancel, delayed success, callback loss, duplicate callback, out-of-order callback, query success, and refund failure.

- [ ] **Step 2: Run tests to verify failure**

Run: `cd backend-service && go test ./internal/sandbox -v`

Expected: FAIL because the package does not exist.

- [ ] **Step 3: Implement deterministic sandbox behavior**

Canonical signing sorts non-empty form fields by key, excludes `sign` and `sign_type`, joins `key=value` with `&`, hashes with SHA-256, and signs with PKCS#1 v1.5. Verify uses the corresponding public key.

The sandbox stores scenario state in Redis with PostgreSQL-free TTLs because it is non-authoritative. A random one-time checkout token maps to merchant trade number and scenario. A protected internal scenario endpoint requires `X-Sandbox-Control-Token`.

`ensure-local-sandbox-key.sh`:

1. Uses `mktemp -d`.
2. Generates a 2048-bit RSA private/public pair with `openssl`.
3. Generates a 32-byte random scenario-control token.
4. Applies the Kubernetes Secret from files and literal token.
5. Mounts the private key and control token only into the sandbox; mounts only the public key into `payment-service`.
6. Deletes the temporary directory through a trap.
7. Never prints key or token material.

- [ ] **Step 4: Run tests and shell safety checks**

Run:

```bash
cd backend-service
go test ./internal/sandbox -v
cd ..
bash -n tests/ensure-local-sandbox-key.sh
```

Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add backend-service/cmd/local-payment-sandbox backend-service/internal/sandbox tests/ensure-local-sandbox-key.sh
git commit -m "feat: add rsa2 local payment sandbox"
```

### Task 4: Implement Payment Domain and Provider Contract

**Files:**
- Create: `backend-service/internal/payment/model.go`
- Create: `backend-service/internal/payment/provider.go`
- Create: `backend-service/internal/payment/state_machine.go`
- Create: `backend-service/internal/payment/state_machine_test.go`
- Create: `backend-service/internal/payment/local_provider.go`
- Create: `backend-service/internal/payment/local_provider_test.go`

**Interfaces:**
- Produces:

```go
type Provider interface {
    Create(ctx context.Context, req CreateRequest) (CreateResult, error)
    Query(ctx context.Context, merchantTradeNo string) (QueryResult, error)
    Close(ctx context.Context, merchantTradeNo string) (CloseResult, error)
    Refund(ctx context.Context, req RefundRequest) (RefundResult, error)
    QueryRefund(ctx context.Context, merchantTradeNo, merchantRefundNo string) (RefundQueryResult, error)
    VerifyNotification(ctx context.Context, body []byte, contentType string) (Notification, error)
}

func Transition(current Status, event DomainEvent) (Status, error)
func FormatCNY(cents int64) (string, error)
func ParseCNY(raw string) (int64, error)
```

- [ ] **Step 1: Write failing provider-contract and state tests**

State tests cover every legal transition and reject terminal-state reversal. Money tests accept `0.01`, `100.00`, and `5000.00`, and reject negative, exponent, comma, more than two decimals, overflow, and non-CNY input.

Provider-contract tests run against an in-memory local sandbox and require create → action → success callback → query, close unpaid, refund, refund query, signature tamper rejection, and amount mismatch rejection.

- [ ] **Step 2: Run tests**

Run: `cd backend-service && go test ./internal/payment -v`

Expected: FAIL because the package does not exist.

- [ ] **Step 3: Implement the provider boundary**

`LocalProvider` calls internal sandbox endpoints with timeouts and maps sandbox statuses into provider-neutral results. `VerifyNotification` verifies RSA2 first, then checks application ID, seller ID, merchant trade number format, `CNY`, amount, and recognized state.

`FormatCNY` and `ParseCNY` use integer arithmetic and strict string parsing; do not use binary floating point.

- [ ] **Step 4: Run contract tests**

Run: `cd backend-service && go test ./internal/payment -v`

Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add backend-service/internal/payment
git commit -m "feat: define payment provider boundary"
```

### Task 5: Implement `payment-service` Top-Up Workflow

**Files:**
- Create: `backend-service/cmd/payment-service/main.go`
- Create: `backend-service/internal/payment/service.go`
- Create: `backend-service/internal/payment/repository.go`
- Create: `backend-service/internal/payment/notifications.go`
- Create: `backend-service/internal/payment/consumer.go`
- Create: `backend-service/internal/payment/migrations/001_payment.sql`
- Create: `backend-service/internal/payment/service_test.go`
- Create: `backend-service/internal/payment/repository_integration_test.go`

**Interfaces:**
- Consumes `CreateTopUp`, provider notification, `WalletCredited`.
- Produces `PaymentActionRequired`, `PaymentSucceeded`, `PaymentFailed`, and `WalletCreditRequested`.

- [ ] **Step 1: Write failing top-up tests**

Cover:

- Unauthenticated user is rejected by the BFF contract.
- 99 and 500001 cents are rejected.
- 10000 cents creates one payment intent and one provider trade.
- Same idempotency key and request returns the original payment.
- Same key and different amount returns conflict.
- Valid signed success notification is durably ingested once.
- Duplicate notification does not emit a second `PaymentSucceeded`.
- Success emits one `WalletCreditRequested` with `businessReference = "topup:"+paymentID`.
- `WalletCredited` changes `completion_status` from `PENDING` to `APPLIED`.
- Browser return input cannot call a success transition.

- [ ] **Step 2: Run tests to verify failure**

Run: `cd backend-service && go test ./internal/payment -run 'TopUp|Notification|Completion' -v`

Expected: FAIL because service/repository behavior is absent.

- [ ] **Step 3: Implement durable payment workflow**

Use:

```sql
CREATE TABLE payment_intents (
    id TEXT PRIMARY KEY,
    merchant_trade_no TEXT NOT NULL UNIQUE,
    purpose TEXT NOT NULL CHECK (purpose IN ('TOP_UP','ORDER')),
    subject_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    amount_cents BIGINT NOT NULL CHECK (amount_cents > 0),
    currency TEXT NOT NULL CHECK (currency = 'CNY'),
    provider TEXT NOT NULL,
    status TEXT NOT NULL,
    completion_status TEXT NOT NULL,
    request_hash TEXT NOT NULL,
    aggregate_version BIGINT NOT NULL,
    expires_at TIMESTAMPTZ NOT NULL,
    created_at TIMESTAMPTZ NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL
);
```

The notification endpoint persists the verified normalized event in `provider_event_inbox` and enqueues a provider-event envelope before acknowledging. A Kafka consumer applies legal payment transitions and emits domain events in one transaction.

- [ ] **Step 4: Run tests**

Run:

```bash
cd backend-service
TEST_PAYMENT_DATABASE_URL="$TEST_DATABASE_URL" go test ./internal/payment -v
```

Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add backend-service/cmd/payment-service backend-service/internal/payment
git commit -m "feat: add wallet top-up payment workflow"
```

### Task 6: Expose Wallet and Top-Up REST APIs through the BFF

**Files:**
- Create: `backend-service/internal/bff/wallet_handlers.go`
- Create: `backend-service/internal/bff/payment_handlers.go`
- Modify: `backend-service/internal/bff/server.go`
- Create: `backend-service/internal/bff/wallet_handlers_test.go`
- Modify: `backend-service/openapi/store-api.yaml`
- Modify: `backend-service/internal/bff/openapi_contract_test.go`
- Modify: `backend-service/charts/commerce-services/values.yaml`
- Modify: `backend-service/charts/commerce-services/templates/deployments.yaml`
- Modify: `backend-service/charts/commerce-services/templates/services.yaml`
- Modify: `backend-service/Makefile`

**Interfaces:**
- Produces `GET /api/wallet`, `GET /api/wallet/ledger`, `POST /api/wallet/topups`, `GET /api/wallet/topups/{topupId}`, and `GET /api/payments/{paymentId}`.

- [ ] **Step 1: Write failing HTTP tests**

Assert:

- Wallet routes return 401 without a valid session.
- Top-up requires `Idempotency-Key`.
- Amount and surface unknown fields are rejected.
- `202` response contains only server-derived payment ID, status, safe redirect URL, and expiry.
- A user cannot query another user's payment.
- A user cannot query another user's top-up.
- Payment polling returns `Cache-Control: no-store`.
- Payment polling caches only the sanitized status projection for 3 seconds, falls back to `payment-service` on miss or Redis failure, and never treats a cached status as authorization.
- OpenAPI validates and documents wallet, ledger, top-up, and payment polling requests/responses including `Idempotency-Key`.

- [ ] **Step 2: Run tests**

Run: `cd backend-service && go test ./internal/bff -run 'Wallet|TopUp|Payment' -v`

Expected: FAIL because handlers do not exist.

- [ ] **Step 3: Implement handlers and deploy services**

Canonicalize the request for SHA-256 hashing before calling `CreateTopUp`. Permit redirect hosts from `PAYMENT_REDIRECT_HOSTS`. Cache sanitized payment status under `payment-status:v1:<paymentId>` for 3 seconds only after ownership is verified; a cache miss or Redis error calls `payment-service`. Add wallet, payment, reconciliation, and local-sandbox service entries to the chart and image build list. Mount `local-sandbox-signing` private key only into `local-payment-sandbox` and its public key only into `payment-service`.

Expose `/sandbox/*` and exact callback path `/api/payments/local/notify` only when `profile.localSandbox.enabled` is true. Route the callback directly to `payment-service`. Do not expose the internal scenario control API through Higress.

- [ ] **Step 4: Run tests and chart lint**

Run:

```bash
cd backend-service
go test ./internal/bff -run 'Wallet|TopUp|Payment' -v
make lint
```

Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add backend-service/internal/bff backend-service/openapi/store-api.yaml backend-service/charts/commerce-services backend-service/Makefile
git commit -m "feat: expose wallet recharge APIs"
```

### Task 7: Add Wallet and Payment-Result UI

**Files:**
- Create: `dashboard-ui/src/components/WalletPanel.jsx`
- Create: `dashboard-ui/src/components/WalletPanel.test.jsx`
- Create: `dashboard-ui/src/components/PaymentResultView.jsx`
- Create: `dashboard-ui/src/components/PaymentResultView.test.jsx`
- Modify: `dashboard-ui/src/api.js`
- Modify: `dashboard-ui/src/api.test.js`
- Modify: `dashboard-ui/src/App.jsx`
- Modify: `dashboard-ui/src/App.test.jsx`
- Modify: `dashboard-ui/src/components/AccountPanel.jsx`
- Modify: `dashboard-ui/src/styles.css`

**Interfaces:**
- Consumes wallet and payment REST responses.
- Produces preset/custom recharge, ledger display, redirect action, and trusted result polling.

- [ ] **Step 1: Write failing UI tests**

Test:

1. Logged-out users see no wallet balance and opening wallet opens login.
2. Logged-in user sees ¥128.00 and ledger entries.
3. Preset ¥100 posts `amountCents: 10000`, `checkoutSurface: web`, and a stable idempotency key.
4. ¥0.99 and ¥5,000.01 show validation errors without API calls.
5. Safe redirect calls `window.location.assign`.
6. Unsafe redirect host is rejected even if returned by a mocked API.
7. `?payment_id=payment_1` opens processing view, ignores `trade_status=TRADE_SUCCESS`, polls until `SUCCEEDED/APPLIED`, then reloads wallet.

- [ ] **Step 2: Run tests to verify failure**

Run:

```bash
cd dashboard-ui
npm test -- --run src/components/WalletPanel.test.jsx src/components/PaymentResultView.test.jsx
```

Expected: FAIL because components and API methods are absent.

- [ ] **Step 3: Implement the UI**

Add API functions:

```js
export const loadWallet = () => apiClient.get('/api/wallet')
export const loadWalletLedger = (cursor = '') =>
  apiClient.get('/api/wallet/ledger', { params: cursor ? { cursor } : {} })
export const createTopUp = (body, idempotencyKey) =>
  apiClient.post('/api/wallet/topups', body, { headers: { 'Idempotency-Key': idempotencyKey } })
export const loadPayment = (paymentId) =>
  apiClient.get(`/api/payments/${encodeURIComponent(paymentId)}`)
```

Poll at 1 second for the first 10 seconds, then 3 seconds, stop after 2 minutes with a manual-query button, and cancel timers on unmount. Display a persistent `支付宝沙箱` badge.

- [ ] **Step 4: Run frontend tests and lint**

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
git commit -m "feat: add wallet recharge interface"
```

### Task 8: Add Reconciliation and Phase 3 End-to-End Verification

**Files:**
- Create: `backend-service/cmd/reconciliation-service/main.go`
- Create: `backend-service/internal/reconciliation/service.go`
- Create: `backend-service/internal/reconciliation/repository.go`
- Create: `backend-service/internal/reconciliation/migrations/001_reconciliation.sql`
- Create: `backend-service/internal/reconciliation/service_test.go`
- Create: `tests/wallet-topup-e2e.sh`
- Create: `tests/payment-duplicate-events.sh`
- Create: `tests/payment-query-recovery.sh`
- Modify: `Makefile`
- Modify: `README.md`

**Interfaces:**
- Consumes stuck payment IDs and provider query results.
- Produces normalized payment-result events and `ReconciliationMismatchDetected`.
- Produces `make verify-wallet-payments`.

- [ ] **Step 1: Write failing reconciliation tests**

Cover:

- `PROCESSING` payment older than 30 seconds is queried.
- Provider success emits one result event.
- Provider/local mismatch records an issue.
- Re-running the same reconciliation issue does not create duplicates.
- Query timeout preserves processing state and schedules a later attempt.

- [ ] **Step 2: Run tests**

Run: `cd backend-service && go test ./internal/reconciliation -v`

Expected: FAIL because the package does not exist.

- [ ] **Step 3: Implement reconciliation and E2E scripts**

The service claims due records using `FOR UPDATE SKIP LOCKED`. It publishes provider results through Outbox and stores a unique issue key `(resource_type, resource_id, provider_state, local_state)`.

E2E scripts:

- Create/login user, recharge ¥100, complete local cashier, wait for wallet ¥100.
- Re-deliver the same callback and Kafka event, assert one ledger credit.
- Suppress callback, complete cashier, trigger query, assert recovery.
- Print IDs and statuses but no bearer token.

- [ ] **Step 4: Run the phase gate**

Run:

```bash
cd backend-service
TEST_RECONCILIATION_DATABASE_URL="$TEST_DATABASE_URL" go test ./internal/reconciliation -v
cd ..
make test
make lint
make build
make deploy
make verify-wallet-payments
```

Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add backend-service/cmd/reconciliation-service backend-service/internal/reconciliation tests/wallet-topup-e2e.sh tests/payment-duplicate-events.sh tests/payment-query-recovery.sh Makefile README.md
git commit -m "test: verify wallet recharge lifecycle"
```
