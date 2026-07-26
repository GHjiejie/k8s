# Payment Platform Phase 5 Alipay and Resilience Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Integrate the official Alipay sandbox, verify public HTTPS notifications and refunds, add the `sandbox-ha` Kafka/Redis profile, exercise infrastructure failures, and complete security and operations documentation.

**Architecture:** Add a standard-library RSA2 Alipay gateway adapter behind the existing provider contract. Inject all sandbox secrets at runtime, route only the notification and application return paths publicly, and preserve the local sandbox for CI. Expand Kafka to three KRaft brokers and Redis to a Sentinel-managed primary/replica set for resilience exercises.

**Tech Stack:** Go 1.24 standard crypto/HTTP packages, Alipay Open Platform sandbox, Higress, temporary HTTPS tunnel, Kafka 4.3.1, Redis 8.8/Sentinel, Kubernetes, Helm.

## Global Constraints

- Phase 4 and `make verify-payment-local` must pass before starting.
- No Alipay key, buyer credential, or HTTPS tunnel credential may be committed or printed.
- Alipay sandbox and local sandbox must pass the same provider contract suite.
- Provider responses and notifications require both cryptographic and business-field verification.
- Notification acknowledgement happens only after durable Inbox persistence.
- An unknown payment or refund outcome is queried, not blindly resubmitted.
- `verify-payment-alipay` must explicitly skip when user-supplied resources are absent.
- Redis and Kafka failure may delay progress but may not duplicate wallet or refund entries.

---

### Task 1: Add Alipay Secret Injection and Configuration Validation

**Files:**
- Create: `backend-service/internal/payment/alipay_config.go`
- Create: `backend-service/internal/payment/alipay_config_test.go`
- Create: `backend-service/charts/commerce-services/templates/alipay-secret-example.yaml`
- Modify: `backend-service/charts/commerce-services/values.yaml`
- Modify: `backend-service/charts/commerce-services/templates/deployments.yaml`
- Create: `tests/ensure-alipay-sandbox-secret.sh`
- Create: `tests/alipay-secret-contract.sh`
- Modify: `.gitignore`

**Interfaces:**
- Consumes Secret `alipay-sandbox`.
- Produces:

```go
type AlipayConfig struct {
    AppID         string
    SellerID      string
    GatewayURL    *url.URL
    AllowedGatewayHosts map[string]struct{}
    PrivateKey    *rsa.PrivateKey
    AlipayPublicKey *rsa.PublicKey
    PublicBaseURL *url.URL
    Location      *time.Location
}

func LoadAlipayConfig(getenv func(string) string) (AlipayConfig, error)
```

- [ ] **Step 1: Write failing config and tracked-secret tests**

Config tests reject:

- Missing app/seller IDs.
- Non-HTTPS gateway or public URL.
- Public URL with query, fragment, or user info.
- Invalid PEM, non-RSA key, or RSA key below 2048 bits.
- Gateway host not present in the chart-configured `ALIPAY_ALLOWED_GATEWAY_HOSTS` set.

The shell test uses `git grep` and fails on tracked `BEGIN.*PRIVATE KEY`, sandbox buyer password labels, or any Alipay Secret example value other than the literal sentinel `NOT_CONFIGURED`.

- [ ] **Step 2: Run tests to verify failure**

Run:

```bash
cd backend-service
go test ./internal/payment -run AlipayConfig -v
cd ..
bash tests/alipay-secret-contract.sh
```

Expected: Go test FAIL because config loader is absent; secret scan PASS on the current tree.

- [ ] **Step 3: Implement secure Secret tooling**

`ensure-alipay-sandbox-secret.sh` accepts:

```text
--app-id
--seller-id
--private-key-file
--alipay-public-key-file
--gateway-url
--allowed-gateway-host
--public-base-url
```

It validates file permissions, uses `kubectl create secret generic ... --dry-run=client -o yaml | kubectl apply -f -`, and never echoes values. It rejects paths inside the repository. The chart supplies the allowed host as non-secret configuration; `LoadAlipayConfig` requires exact host membership and loads `Asia/Shanghai` into `Location`.

The committed Helm example contains only key names with the literal sentinel `NOT_CONFIGURED` and is not rendered as an installed Secret.

- [ ] **Step 4: Run tests**

Run:

```bash
cd backend-service
go test ./internal/payment -run AlipayConfig -v
cd ..
bash tests/alipay-secret-contract.sh
bash tests/alipay-secret-contract.sh --render-chart
```

Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add backend-service/internal/payment/alipay_config.go backend-service/internal/payment/alipay_config_test.go backend-service/charts/commerce-services tests/ensure-alipay-sandbox-secret.sh tests/alipay-secret-contract.sh .gitignore
git commit -m "feat: inject alipay sandbox secrets"
```

### Task 2: Implement the Alipay RSA2 Gateway Adapter

**Files:**
- Create: `backend-service/internal/payment/alipay_signing.go`
- Create: `backend-service/internal/payment/alipay_client.go`
- Create: `backend-service/internal/payment/alipay_provider.go`
- Create: `backend-service/internal/payment/alipay_signing_test.go`
- Create: `backend-service/internal/payment/alipay_provider_test.go`
- Create: `backend-service/internal/payment/provider_contract_test.go`

**Interfaces:**
- Implements the Phase 3 `payment.Provider`.
- Uses methods:
  - `alipay.trade.page.pay`
  - `alipay.trade.wap.pay`
  - `alipay.trade.query`
  - `alipay.trade.close`
  - `alipay.trade.refund`
  - `alipay.trade.fastpay.refund.query`

- [ ] **Step 1: Write failing canonical-signature tests**

Use runtime-generated RSA test keys. Assert:

- Parameters sort lexicographically.
- `sign` and empty values are excluded.
- UTF-8 values are preserved.
- SHA-256 with RSA PKCS#1 v1.5 verifies.
- One-byte tampering fails.
- Response body signature is verified before response fields are trusted.

The shared provider contract suite must run against local provider immediately and an HTTP fixture implementing Alipay-shaped responses.

- [ ] **Step 2: Run tests**

Run: `cd backend-service && go test ./internal/payment -run 'Alipay|ProviderContract' -v`

Expected: FAIL because the adapter is absent.

- [ ] **Step 3: Implement request construction and response verification**

Common gateway parameters:

```go
url.Values{
    "app_id":     {cfg.AppID},
    "method":     {method},
    "format":     {"JSON"},
    "charset":    {"utf-8"},
    "sign_type":  {"RSA2"},
    "timestamp":  {clock().In(cfg.Location).Format("2006-01-02 15:04:05")},
    "version":    {"1.0"},
    "notify_url": {cfg.PublicBaseURL.JoinPath("/api/payments/alipay/notify").String()},
    "return_url": {safeReturnURL},
    "biz_content": {string(bizJSON)},
}
```

Create cashier actions as signed gateway URLs; do not fetch or parse cashier HTML on the server. Query/close/refund use form POST with a 10-second timeout, response body limit 1 MiB, verified response signature, and exact response-node selection based on method name.

Map Alipay business codes into provider-neutral success, rejection, or unknown. Preserve `sub_code` as a sanitized diagnostic code but do not expose raw provider messages to end users.

- [ ] **Step 4: Run tests**

Run:

```bash
cd backend-service
go test ./internal/payment -run 'Alipay|ProviderContract' -v
go test -race ./internal/payment -run 'Alipay|ProviderContract'
```

Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add backend-service/internal/payment/alipay_signing.go backend-service/internal/payment/alipay_client.go backend-service/internal/payment/alipay_provider.go backend-service/internal/payment/alipay_signing_test.go backend-service/internal/payment/alipay_provider_test.go backend-service/internal/payment/provider_contract_test.go
git commit -m "feat: add alipay sandbox provider"
```

### Task 3: Add and Harden the Alipay Notification Endpoint

**Files:**
- Create: `backend-service/internal/payment/alipay_notification.go`
- Create: `backend-service/internal/payment/alipay_notification_test.go`
- Modify: `backend-service/cmd/payment-service/main.go`
- Modify: `backend-service/internal/payment/notifications.go`
- Modify: `backend-service/openapi/store-api.yaml`
- Modify: `backend-service/internal/bff/openapi_contract_test.go`
- Modify: `higress/charts/higress-routes/templates/httproutes.yaml`
- Modify: `higress/charts/higress-routes/values.yaml`
- Create: `tests/alipay-notification-route.sh`

**Interfaces:**
- Produces public `POST /api/payments/alipay/notify`.
- Returns plain text `success` only after durable verified ingestion; otherwise returns `failure`.

- [ ] **Step 1: Write failing notification tests**

Cover:

- Reject GET and unsupported content type.
- Reject body over 64 KiB.
- Reject invalid signature before database access.
- Reject wrong `app_id`, `seller_id`, merchant trade number, amount, currency, or unknown trade status.
- Accept `TRADE_SUCCESS` and `TRADE_FINISHED`.
- Persist duplicate `notify_id` once and still acknowledge duplicate valid delivery.
- Redact `sign`, buyer account, and full payload from logs.
- Database failure returns `failure`, causing provider retry.
- OpenAPI documents the form notification route, plain-text acknowledgement, 64 KiB limit, and no user-auth requirement.

- [ ] **Step 2: Run tests**

Run: `cd backend-service && go test ./internal/payment -run AlipayNotification -v`

Expected: FAIL because the endpoint is absent.

- [ ] **Step 3: Implement durable acknowledgement**

Parse `application/x-www-form-urlencoded` once through `http.MaxBytesReader`. Verify signature, then load the local payment intent by merchant trade number and compare:

```text
app_id
seller_id
out_trade_no
total_amount
currency
recognized trade_status
```

Use `notify_id` as provider event identity; when absent, use a SHA-256 digest of verified canonical business fields. Insert Inbox and Outbox records in one transaction.

Add a dedicated high-priority HTTPRoute match for exact path `/api/payments/alipay/notify` to `payment-service:9090`. Keep all other `/api` traffic on `store-bff`.

- [ ] **Step 4: Test route and handler**

Run:

```bash
cd backend-service
TEST_PAYMENT_DATABASE_URL="$TEST_DATABASE_URL" go test ./internal/payment -run AlipayNotification -v
cd ..
bash tests/alipay-notification-route.sh
make -C higress lint
```

Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add backend-service/internal/payment backend-service/cmd/payment-service backend-service/openapi/store-api.yaml backend-service/internal/bff/openapi_contract_test.go higress tests/alipay-notification-route.sh
git commit -m "feat: verify alipay notifications"
```

### Task 4: Add Official Sandbox Acceptance and HTTPS Tunnel Runbook

**Files:**
- Create: `tests/alipay-sandbox-acceptance.sh`
- Create: `tests/alipay-sandbox-refund.sh`
- Create: `docs/alipay-sandbox-runbook.md`
- Modify: `Makefile`
- Modify: `README.md`

**Interfaces:**
- Produces `make verify-payment-alipay`.

- [ ] **Step 1: Write the acceptance-script contract test**

Add a shell test asserting both scripts:

- Require `ALIPAY_ACCEPTANCE=1`.
- Verify Kubernetes Secret existence without reading it.
- Verify `PUBLIC_BASE_URL/healthz` and notification route reachability.
- Use bounded polling and traps.
- Never use shell tracing.
- Print an explicit `SKIP:` and exit 0 when opt-in/resources are absent.

- [ ] **Step 2: Run before adding the target**

Run: `make verify-payment-alipay`

Expected: FAIL because the target does not exist.

- [ ] **Step 3: Implement the manual acceptance workflow**

`alipay-sandbox-acceptance.sh`:

1. Creates/logs into a disposable store user.
2. Creates a ¥1.00 top-up and prints the safe cashier URL.
3. Prompts the operator to complete payment with the sandbox buyer account.
4. Polls until payment succeeds and wallet credit is applied.
5. Creates a direct ¥1.00-equivalent order fixture, prompts payment, and verifies order paid.
6. Runs query and close against a second unpaid fixture.

`alipay-sandbox-refund.sh` submits a partial refund, waits for success/query recovery, then refunds the remaining amount and verifies cumulative totals.

The runbook explains:

- Official sandbox resource links.
- Secret installation.
- Starting an approved temporary HTTPS tunnel to Higress.
- Updating `PUBLIC_BASE_URL`.
- Configuring no buyer credentials in the application.
- Rotating/removing local Secrets after acceptance.

- [ ] **Step 4: Validate scripts**

Run:

```bash
bash -n tests/alipay-sandbox-acceptance.sh
bash -n tests/alipay-sandbox-refund.sh
make verify-payment-alipay
```

Expected without resources: PASS with explicit `SKIP`. Expected with resources and opt-in: complete payment/query/close/refund acceptance.

- [ ] **Step 5: Commit**

```bash
git add tests/alipay-sandbox-acceptance.sh tests/alipay-sandbox-refund.sh docs/alipay-sandbox-runbook.md Makefile README.md
git commit -m "test: add alipay sandbox acceptance"
```

### Task 5: Add `sandbox-ha` Kafka and Redis Sentinel Profile

**Files:**
- Modify: `kafka/charts/kafka/values.yaml`
- Modify: `kafka/charts/kafka/templates/statefulset.yaml`
- Modify: `kafka/charts/kafka/templates/service.yaml`
- Create: `kafka/charts/kafka/values-sandbox-ha.yaml`
- Modify: `redis/charts/redis/values.yaml`
- Modify: `redis/charts/redis/templates/statefulset.yaml`
- Modify: `redis/charts/redis/templates/service.yaml`
- Create: `redis/charts/redis/templates/configmap.yaml`
- Create: `redis/charts/redis/values-sandbox-ha.yaml`
- Modify: `backend-service/internal/platform/redisx/client.go`
- Create: `backend-service/internal/platform/redisx/failover_test.go`
- Create: `tests/sandbox-ha-charts.sh`
- Modify: `Makefile`

**Interfaces:**
- Produces three Kafka broker/controllers with replication factor 3 and min ISR 2.
- Produces Redis primary plus two replicas, three Sentinel processes, and go-redis failover client configuration.

- [ ] **Step 1: Write failing HA chart tests**

Assert Kafka HA rendering includes:

```text
replicas: 3
controller.quorum.voters=0@kafka-0...,1@kafka-1...,2@kafka-2...
offsets.topic.replication.factor=3
transaction.state.log.replication.factor=3
transaction.state.log.min.isr=2
```

Assert Redis HA rendering includes three StatefulSet replicas, authenticated replication, Sentinel quorum 2, protected mode, ACL credentials, and Pod anti-affinity preference.

- [ ] **Step 2: Run tests**

Run: `bash tests/sandbox-ha-charts.sh`

Expected: FAIL because HA values/templates are absent.

- [ ] **Step 3: Implement profiles and failover client**

For Redis, ordinal 0 starts as initial primary; higher ordinals use authenticated `replicaof`. Sentinel monitors `fruit-store-master` with quorum 2 and auth-pass. Services use:

```go
redis.NewFailoverClient(&redis.FailoverOptions{
    MasterName:    cfg.MasterName,
    SentinelAddrs: cfg.SentinelAddrs,
    Username:      cfg.Username,
    Password:      cfg.Password,
    SentinelUsername: cfg.SentinelUsername,
    SentinelPassword: cfg.SentinelPassword,
    DB:            0,
})
```

Use normal `redis.NewClient` in `dev-lite`. Preserve the per-service ACL users and key-prefix restrictions from Phase 1 in both primary and replicas. Define a separate least-privilege Sentinel user, configure `sentinel auth-user` and `sentinel auth-pass`, and prove after failover that application users still cannot cross prefixes or execute administrative commands.

Add:

```make
deploy-sandbox-ha:
	$(MAKE) -C kafka deploy VALUES=values-sandbox-ha.yaml
	$(MAKE) -C redis deploy VALUES=values-sandbox-ha.yaml
	$(MAKE) -C backend-service deploy PROFILE=sandbox-ha
```

- [ ] **Step 4: Lint and test**

Run:

```bash
bash tests/sandbox-ha-charts.sh
make -C kafka lint
make -C redis lint
cd backend-service
go test ./internal/platform/redisx -run Failover -v
```

Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add kafka redis backend-service/internal/platform/redisx tests/sandbox-ha-charts.sh Makefile
git commit -m "feat: add payment resilience profile"
```

### Task 6: Add Kafka, Redis, Worker, and DLQ Resilience Exercises

**Files:**
- Create: `tests/kafka-outage-recovery.sh`
- Create: `tests/kafka-broker-failover.sh`
- Create: `tests/redis-sentinel-failover.sh`
- Create: `tests/payment-worker-restart.sh`
- Create: `tests/payment-dlq-replay.sh`
- Create: `backend-service/cmd/reconciliation-service/replay.go`
- Create: `backend-service/internal/reconciliation/replay.go`
- Create: `backend-service/internal/reconciliation/replay_test.go`
- Modify: `Makefile`

**Interfaces:**
- Produces `make verify-payment-resilience`.
- Produces audited DLQ replay by original event ID.

- [ ] **Step 1: Write failing replay tests**

Test:

- Replay requires explicit issue ID and operator reason.
- Replay writes `replay_audit` before publishing.
- Original event ID is preserved.
- Already-processed consumer ignores replay through Inbox.
- Changed payload is rejected.

- [ ] **Step 2: Run tests**

Run: `cd backend-service && go test ./internal/reconciliation -run Replay -v`

Expected: FAIL because replay behavior is absent.

- [ ] **Step 3: Implement replay and failure scripts**

Exercises:

- Scale Kafka to zero, create a top-up/order command, verify Outbox backlog, restore Kafka, verify exactly one final ledger/order transition.
- Delete one Kafka broker Pod in HA, verify consumer progress after leader election.
- Delete Redis primary, verify Sentinel failover and payment polling fallback without fund changes.
- Restart payment/wallet/refund workers between event receipt and completion; verify Inbox deduplication.
- Send a poison fixture to DLQ, replay with audit reason, and verify one processing attempt after correction while preserving original identity.

All scripts capture original replica counts and restore them through traps.

- [ ] **Step 4: Run resilience gate**

Run:

```bash
cd backend-service
TEST_RECONCILIATION_DATABASE_URL="$TEST_DATABASE_URL" go test ./internal/reconciliation -run Replay -v
cd ..
make deploy-sandbox-ha
make verify-payment-resilience
```

Expected: PASS with no duplicate wallet debit/credit or refund.

- [ ] **Step 5: Commit**

```bash
git add tests/kafka-outage-recovery.sh tests/kafka-broker-failover.sh tests/redis-sentinel-failover.sh tests/payment-worker-restart.sh tests/payment-dlq-replay.sh backend-service/cmd/reconciliation-service backend-service/internal/reconciliation Makefile
git commit -m "test: exercise payment infrastructure failures"
```

### Task 7: Add Payment Operations Rules and Final Security Verification

**Files:**
- Create: `ops/payment-alerts.yaml`
- Create: `ops/payment-dashboard.json`
- Create: `tests/payment-metrics.sh`
- Create: `tests/payment-log-redaction.sh`
- Create: `tests/payment-security.sh`
- Modify: `README.md`
- Modify: `docs/alipay-sandbox-runbook.md`
- Modify: `Makefile`

**Interfaces:**
- Produces alerts for unknown payment state, manual review, Outbox age, Kafka lag, DLQ growth, refund failure, and reconciliation mismatch.
- Produces `make verify-payment-security`.

- [ ] **Step 1: Write failing operations contract tests**

Assert the rules contain:

- `PaymentUnknownStateBacklog`
- `PaymentOutboxStalled`
- `PaymentKafkaConsumerLag`
- `PaymentDLQGrowing`
- `RefundManualReview`
- `PaymentReconciliationMismatch`

The redaction test generates a callback containing a fake signature, buyer email, mobile, address, and bearer token; captured logs must contain correlation/payment IDs but none of the sensitive values.

- [ ] **Step 2: Run tests**

Run:

```bash
bash tests/payment-metrics.sh
bash tests/payment-log-redaction.sh
bash tests/payment-security.sh
```

Expected: FAIL because operations artifacts and target checks are absent.

- [ ] **Step 3: Implement rules, dashboard, and security gate**

`payment-security.sh` verifies:

- Tracked files contain no private key or real credential patterns.
- Public routes are limited to intended BFF, notification, and local-sandbox profile paths.
- Workloads run non-root, read-only, drop capabilities, and disable service-account token by default.
- NetworkPolicy prevents public direct access to databases, Kafka, Redis, and internal gRPC services.
- Callback limits and `Cache-Control: no-store` contracts exist.
- Logs pass redaction fixtures.

- [ ] **Step 4: Run the complete program gate**

Run:

```bash
make test
make lint
make build
make deploy
make verify
make verify-payment-local
make verify-payment-alipay
make verify-payment-security
make deploy-sandbox-ha
make verify-payment-resilience
```

Expected:

- All local and resilience checks PASS.
- Alipay check PASS when resources are installed, otherwise explicit `SKIP`.
- No secret values appear in output.

- [ ] **Step 5: Commit**

```bash
git add ops tests/payment-metrics.sh tests/payment-log-redaction.sh tests/payment-security.sh README.md docs/alipay-sandbox-runbook.md Makefile
git commit -m "docs: complete payment platform operations"
```

### Task 8: Final Migration, Cleanup, and Acceptance Record

**Files:**
- Modify: `README.md`
- Modify: `Makefile`
- Modify: `tests/makefile-contracts.sh`
- Create: `docs/payment-acceptance-record.md`
- Delete: obsolete legacy backend chart and checkout-only scripts after replacement verification

**Interfaces:**
- Produces the final documented deployment and acceptance workflow.

- [ ] **Step 1: Write failing final contract assertions**

Assert:

- Root deploy order is PostgreSQL → Kafka → Redis → services → dashboard → Higress.
- Uninstall reverses dependent services before infrastructure.
- Default cleanup retains PVCs.
- Explicit destructive cleanup names exact PVC targets and requires `CONFIRM_DELETE_PAYMENT_DATA=yes`.
- README contains local sandbox, Alipay sandbox, Secret, tunnel, Kafka, Redis, DLQ, and refund instructions.

- [ ] **Step 2: Run contract test**

Run: `bash tests/makefile-contracts.sh`

Expected: FAIL until final targets/docs are aligned.

- [ ] **Step 3: Complete cleanup and acceptance record**

The acceptance record contains:

```text
Commit:
Profile:
Executed commands:
Local sandbox result:
Alipay payment result:
Alipay query/close result:
Alipay partial/full refund result:
Kafka outage result:
Redis failover result:
Secret scan result:
Known non-production limitations:
```

Populate it with executed command names and result categories, not credentials or raw provider payloads. Remove legacy resources only after the new default `make verify` succeeds.

- [ ] **Step 4: Run final verification**

Run:

```bash
bash tests/makefile-contracts.sh
make test
make lint
make verify
git status --short
```

Expected: all checks PASS; status contains only intentional implementation changes and the pre-existing `?? test-demo/secret.yaml`.

- [ ] **Step 5: Commit**

```bash
git add -A README.md Makefile tests docs/payment-acceptance-record.md backend-service/charts
git commit -m "chore: finalize payment platform migration"
```
