# Payment Platform Phase 1 Foundation Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Establish the infrastructure and reusable correctness primitives required by every payment microservice without changing current store behavior.

**Architecture:** Add versioned Kafka event contracts, PostgreSQL Transactional Outbox/Inbox helpers, Kafka and Redis clients, separate service databases, and lightweight Kafka/Redis Helm charts. Existing `backend-service` remains the serving application during this phase.

**Tech Stack:** Go 1.24, PostgreSQL 16, Apache Kafka 4.3.1, Redis 8.8, franz-go 1.21.0, go-redis 9.20.0, OpenTelemetry Go 1.41.0, Prometheus client 1.23.2, Helm.

## Global Constraints

- Do not change existing catalog, cart, checkout, or user API behavior.
- Do not use Redis as an authoritative data store.
- Kafka publishers and consumers must expose at-least-once behavior explicitly.
- Keep `backend-service` as one Go module with multiple future binaries.
- New platform packages cannot import domain packages.
- Docker and Kubernetes integration tests must skip with an explicit reason only when their required executable is absent; ordinary unit tests must never silently skip.

---

### Task 1: Pin Platform Dependencies and Enforce Package Boundaries

**Files:**
- Modify: `backend-service/go.mod`
- Modify: `backend-service/go.sum`
- Create: `tests/architecture-boundaries.sh`
- Modify: `Makefile`

**Interfaces:**
- Consumes: Existing Go module `example.com/local-higress/backend-service`.
- Produces: Allowed dependency rule for `internal/platform` and future domain packages.

- [ ] **Step 1: Write the failing architecture boundary test**

```bash
#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")/../backend-service"

violations="$(
  go list -f '{{.ImportPath}} {{join .Imports " "}}' ./internal/... |
  awk '
    $1 ~ /\/internal\/platform\// {
      for (i = 2; i <= NF; i++) {
        if ($i ~ /\/internal\/(users|catalog|cart|order|payment|wallet|refund|reconciliation|sandbox)(\/|$)/) print
      }
    }
    $1 ~ /\/internal\/bff(\/|$)/ {
      for (i = 2; i <= NF; i++) {
        if ($i ~ /\/internal\/(users|catalog|cart|order|payment|wallet|refund|reconciliation|sandbox)(\/|$)/) print
      }
    }
    $1 ~ /\/internal\/(users|catalog|cart|order|payment|wallet|refund|reconciliation|sandbox)(\/|$)/ {
      split($1, ownerParts, "/internal/")
      split(ownerParts[2], owner, "/")
      for (i = 2; i <= NF; i++) {
        if ($i ~ /\/internal\/(users|catalog|cart|order|payment|wallet|refund|reconciliation|sandbox)(\/|$)/ &&
            $i !~ ("/internal/" owner[1] "(/|$)")) print
      }
    }'
)"

if [[ -n "$violations" ]]; then
  printf '%s\n' "$violations" >&2
  exit 1
fi
```

- [ ] **Step 2: Run the test to verify the Make target is missing**

Run: `make test-architecture`

Expected: FAIL with `No rule to make target 'test-architecture'`.

- [ ] **Step 3: Add the dependency pins and Make target**

Run:

```bash
cd backend-service
go get github.com/twmb/franz-go@v1.21.0
go get github.com/redis/go-redis/v9@v9.20.0
go get go.opentelemetry.io/otel@v1.41.0
go get go.opentelemetry.io/otel/sdk@v1.41.0
go get github.com/prometheus/client_golang@v1.23.2
go get github.com/getkin/kin-openapi@v0.143.0
go get github.com/santhosh-tekuri/jsonschema/v6@v6.0.2
go mod tidy
```

Add to the root `Makefile`:

```make
.PHONY: test-architecture

test-architecture:
	bash tests/architecture-boundaries.sh
```

Add `$(MAKE) test-architecture` to the existing `test` target after backend tests.

- [ ] **Step 4: Run boundary and module tests**

Run:

```bash
make test-architecture
cd backend-service
go test ./...
```

Expected: both commands PASS.

- [ ] **Step 5: Commit**

```bash
git add Makefile tests/architecture-boundaries.sh backend-service/go.mod backend-service/go.sum
git commit -m "chore: add payment platform dependencies"
```

### Task 2: Define the Versioned Kafka Event Envelope

**Files:**
- Create: `backend-service/internal/platform/event/envelope.go`
- Create: `backend-service/internal/platform/event/envelope_test.go`
- Create: `backend-service/internal/platform/event/schema_test.go`
- Create: `backend-service/contracts/events/v1/envelope.schema.json`
- Create: `backend-service/contracts/events/v1/payment-succeeded.schema.json`
- Create: `backend-service/contracts/events/v1/wallet-credited.schema.json`

**Interfaces:**
- Produces:

```go
type Envelope struct {
    EventID         string          `json:"eventId"`
    EventType       string          `json:"eventType"`
    SchemaVersion   int             `json:"schemaVersion"`
    AggregateType   string          `json:"aggregateType"`
    AggregateID     string          `json:"aggregateId"`
    AggregateVersion int64          `json:"aggregateVersion"`
    OccurredAt      time.Time       `json:"occurredAt"`
    Producer        string          `json:"producer"`
    CorrelationID   string          `json:"correlationId"`
    CausationID     string          `json:"causationId"`
    TraceID         string          `json:"traceId"`
    Payload         json.RawMessage `json:"payload"`
}

func New(eventType, aggregateType, aggregateID, producer string, aggregateVersion int64, payload any, metadata Metadata) (Envelope, error)
func (e Envelope) Validate() error
```

- [ ] **Step 1: Write failing envelope tests**

```go
func TestEnvelopeRoundTripAndValidation(t *testing.T) {
    got, err := event.New("PaymentSucceeded", "payment", "payment_1", "payment-service", 2,
        map[string]any{"amountCents": int64(10000), "currency": "CNY"},
        event.Metadata{CorrelationID: "corr_1", CausationID: "cmd_1", TraceID: "trace_1"})
    if err != nil {
        t.Fatal(err)
    }
    if err := got.Validate(); err != nil {
        t.Fatal(err)
    }
    encoded, err := json.Marshal(got)
    if err != nil {
        t.Fatal(err)
    }
    if !bytes.Contains(encoded, []byte(`"schemaVersion":1`)) {
        t.Fatalf("envelope = %s", encoded)
    }
}

func TestEnvelopeRejectsMissingIdentity(t *testing.T) {
    err := (event.Envelope{EventType: "PaymentSucceeded"}).Validate()
    if err == nil {
        t.Fatal("expected validation error")
    }
}
```

Add a schema test that compiles every `contracts/events/v1/*.schema.json` with jsonschema v6.0.2 and validates one accepted and one rejected fixture for `PaymentSucceeded` and `WalletCredited`.

- [ ] **Step 2: Run the focused test to verify it fails**

Run: `cd backend-service && go test ./internal/platform/event -v`

Expected: FAIL because package `internal/platform/event` does not exist.

- [ ] **Step 3: Implement the envelope and schemas**

Implement `New` with `crypto/rand` event IDs prefixed `evt_`, UTC timestamps, JSON marshaling, and `SchemaVersion: 1`. `Validate` must reject blank identifiers, non-positive schema/aggregate versions, zero timestamps, invalid JSON payloads, and timestamps not normalized to UTC.

The base JSON Schema must set:

```json
{
  "$schema": "https://json-schema.org/draft/2020-12/schema",
  "$id": "https://fruit-store.local/contracts/events/v1/envelope.schema.json",
  "type": "object",
  "required": [
    "eventId", "eventType", "schemaVersion", "aggregateType", "aggregateId",
    "aggregateVersion", "occurredAt", "producer", "correlationId",
    "causationId", "traceId", "payload"
  ],
  "additionalProperties": false
}
```

`payment-succeeded.schema.json` requires `paymentId`, `purpose`, `userId`, `amountCents`, `currency`, and `provider`. `wallet-credited.schema.json` requires `walletId`, `userId`, `entryId`, `businessReference`, `amountCents`, and `balanceAfterCents`. Both use `additionalProperties: false` for version-one payloads.

- [ ] **Step 4: Run tests**

Run: `cd backend-service && go test ./internal/platform/event -v`

Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add backend-service/internal/platform/event backend-service/contracts/events/v1
git commit -m "feat: define payment event envelope"
```

### Task 3: Add Transactional Outbox and Inbox Primitives

**Files:**
- Create: `backend-service/internal/platform/outbox/outbox.go`
- Create: `backend-service/internal/platform/outbox/outbox_test.go`
- Create: `backend-service/internal/platform/inbox/inbox.go`
- Create: `backend-service/internal/platform/inbox/inbox_test.go`
- Create: `backend-service/internal/platform/migrations/migrations.go`
- Create: `backend-service/internal/platform/migrations/messaging.sql`

**Interfaces:**
- Consumes: `event.Envelope`.
- Produces:

```go
func outbox.Enqueue(ctx context.Context, tx *sql.Tx, topic, key string, envelope event.Envelope) error
func outbox.Claim(ctx context.Context, db *sql.DB, owner string, limit int, lease time.Duration) ([]outbox.Record, error)
func outbox.MarkPublished(ctx context.Context, db *sql.DB, id string, publishedAt time.Time) error
func outbox.MarkFailed(ctx context.Context, db *sql.DB, id string, cause error, nextAttemptAt time.Time) error

func inbox.Handle(ctx context.Context, db *sql.DB, consumer string, envelope event.Envelope, fn func(context.Context, *sql.Tx) error) (inbox.Result, error)
func migrations.EnsureMessagingSchema(ctx context.Context, db *sql.DB) error
```

- [ ] **Step 1: Write failing PostgreSQL integration tests**

Use the existing `TEST_DATABASE_URL` convention. The outbox test starts one transaction, writes a domain row and calls `Enqueue`, rolls back, and asserts neither row exists. It then commits a second transaction and asserts `Claim` returns exactly one record.

The Inbox test calls `Handle` twice with the same `(consumer, eventId)` and increments a counter table in `fn`. Assert the counter equals one and the second result is `inbox.Duplicate`.

- [ ] **Step 2: Run the tests to verify they fail**

Run:

```bash
cd backend-service
go test ./internal/platform/outbox ./internal/platform/inbox -v
```

Expected: FAIL because the packages do not exist.

- [ ] **Step 3: Implement schema and transaction behavior**

`messaging.sql` creates:

```sql
CREATE TABLE IF NOT EXISTS outbox_events (
    id TEXT PRIMARY KEY,
    topic TEXT NOT NULL,
    message_key TEXT NOT NULL,
    envelope JSONB NOT NULL,
    attempts INTEGER NOT NULL DEFAULT 0,
    next_attempt_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    lease_owner TEXT,
    lease_expires_at TIMESTAMPTZ,
    published_at TIMESTAMPTZ,
    last_error TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS inbox_events (
    consumer TEXT NOT NULL,
    event_id TEXT NOT NULL,
    processed_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (consumer, event_id)
);
```

`Claim` uses `FOR UPDATE SKIP LOCKED`, ignores published rows, and leases records whose lease is absent or expired. `Handle` inserts the Inbox key and performs `fn` in the same transaction; a unique violation returns `Duplicate` without calling `fn`.

`EnsureMessagingSchema` embeds and applies `messaging.sql` idempotently. Every later service entrypoint calls it against only that service's database before starting its Outbox relay or Inbox consumer.

- [ ] **Step 4: Run the integration tests**

Run: `cd backend-service && TEST_DATABASE_URL="$DATABASE_URL" go test ./internal/platform/outbox ./internal/platform/inbox -v`

Expected: PASS against PostgreSQL.

- [ ] **Step 5: Commit**

```bash
git add backend-service/internal/platform/outbox backend-service/internal/platform/inbox backend-service/internal/platform/migrations
git commit -m "feat: add transactional inbox and outbox"
```

### Task 4: Add Kafka Producer, Relay, and Idempotent Consumer Runner

**Files:**
- Create: `backend-service/internal/platform/kafka/client.go`
- Create: `backend-service/internal/platform/kafka/relay.go`
- Create: `backend-service/internal/platform/kafka/consumer.go`
- Create: `backend-service/internal/platform/kafka/kafka_test.go`

**Interfaces:**
- Consumes: Outbox `Record`, Inbox `Handle`, brokers and consumer group configuration.
- Produces:

```go
type Publisher interface {
    Publish(ctx context.Context, topic, key string, value []byte, headers map[string]string) error
}

type Relay struct {
    DB        *sql.DB
    Publisher Publisher
    Owner     string
    BatchSize int
}

func (r *Relay) RunOnce(ctx context.Context) (int, error)
func RunConsumer(ctx context.Context, client *kgo.Client, handler func(context.Context, Message) error) error
```

- [ ] **Step 1: Write failing relay tests with a recording publisher**

```go
func TestRelayPublishesAndMarksOutboxRecord(t *testing.T) {
    publisher := &recordingPublisher{}
    relay := kafka.Relay{DB: db, Publisher: publisher, Owner: "test", BatchSize: 10}
    count, err := relay.RunOnce(context.Background())
    if err != nil {
        t.Fatal(err)
    }
    if count != 1 || len(publisher.messages) != 1 {
        t.Fatalf("count=%d messages=%d", count, len(publisher.messages))
    }
    requirePublishedAt(t, db, eventID)
}
```

Add a failure test asserting `last_error`, incremented `attempts`, and a future `next_attempt_at`.

- [ ] **Step 2: Run the test to verify it fails**

Run: `cd backend-service && go test ./internal/platform/kafka -run Relay -v`

Expected: FAIL because the package does not exist.

- [ ] **Step 3: Implement Kafka configuration and relay**

Configure franz-go with:

```go
kgo.SeedBrokers(cfg.Brokers...),
kgo.ClientID(cfg.ClientID),
kgo.RequiredAcks(kgo.AllISRAcks()),
kgo.DisableAutoCommit(),
kgo.ProducerBatchMaxBytes(1<<20),
```

`RunConsumer` commits offsets only after the handler succeeds. It leaves retriable failures uncommitted, stops on context cancellation, and exposes message headers for trace propagation. `Relay.RunOnce` publishes the exact JSON envelope and marks the record only after broker acknowledgement.

- [ ] **Step 4: Run unit and race tests**

Run:

```bash
cd backend-service
go test ./internal/platform/kafka -v
go test -race ./internal/platform/kafka
```

Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add backend-service/internal/platform/kafka
git commit -m "feat: add kafka relay and consumer runner"
```

### Task 5: Add Redis Rebuildable-Cache and Durable-Idempotency Helpers

**Files:**
- Create: `backend-service/internal/platform/redisx/client.go`
- Create: `backend-service/internal/platform/redisx/cache.go`
- Create: `backend-service/internal/platform/redisx/idempotency.go`
- Create: `backend-service/internal/platform/redisx/redisx_test.go`

**Interfaces:**
- Produces:

```go
type Cache struct {
    Client *redis.Client
    Prefix string
}

type Config struct {
    Address  string
    Username string
    Password string
}

func NewClient(cfg Config) *redis.Client
func (c Cache) GetJSON(ctx context.Context, key string, dst any) (bool, error)
func (c Cache) SetJSON(ctx context.Context, key string, value any, ttl time.Duration) error
func (c Cache) Delete(ctx context.Context, key string) error

type DurableIdempotency interface {
    Find(ctx context.Context, scope, key string) (StoredResult, bool, error)
}

func ResolveIdempotency(ctx context.Context, cache Cache, durable DurableIdempotency, scope, key, requestHash string) (StoredResult, State, error)
```

- [ ] **Step 1: Write failing tests**

Test a Redis cache miss falling back to `DurableIdempotency`, then caching the result. Test Redis connection failure still returning the durable result. Test the same key with a different request hash returns `ErrConflict`.

- [ ] **Step 2: Run the focused test**

Run: `cd backend-service && go test ./internal/platform/redisx -v`

Expected: FAIL because the package does not exist.

- [ ] **Step 3: Implement Redis helpers**

Use `redis.NewClient` with the service-specific ACL username/password, DB `0`, context deadlines, JSON size limit `64 KiB`, and service-specific prefixes. Reject an empty username so no service can fall back to Redis's default user. Treat `redis.Nil` as a miss. Treat other Redis errors as degradations when a durable fallback is available. Do not cache secrets or complete delivery addresses.

- [ ] **Step 4: Run tests**

Run: `cd backend-service && go test ./internal/platform/redisx -v`

Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add backend-service/internal/platform/redisx
git commit -m "feat: add rebuildable redis primitives"
```

### Task 6: Bootstrap Separate Service Databases

**Files:**
- Modify: `postgresql/charts/postgresql/values.yaml`
- Modify: `postgresql/charts/postgresql/templates/secret.yaml`
- Create: `postgresql/charts/postgresql/templates/service-database-secrets.yaml`
- Create: `postgresql/charts/postgresql/templates/bootstrap-job.yaml`
- Modify: `postgresql/Makefile`
- Create: `tests/postgresql-service-databases.sh`

**Interfaces:**
- Produces Kubernetes Secrets named `<service>-database` with `DATABASE_URL`.
- Produces databases and roles for `identity`, `catalog`, `cart`, `order`, `payment`, `wallet`, `refund`, and `reconciliation`.

- [ ] **Step 1: Write the failing rendered-chart contract test**

The script renders the chart and asserts all eight Secret names, a `postgresql-bootstrap` Job, `backoffLimit: 3`, and no cross-service URL reuse:

```bash
rendered="$(helm template postgresql postgresql/charts/postgresql --namespace default)"
for service in identity catalog cart order payment wallet refund reconciliation; do
  grep -q "name: ${service}-database" <<<"$rendered"
  grep -q "/${service}_db?sslmode=disable" <<<"$rendered"
done
grep -q "name: postgresql-bootstrap" <<<"$rendered"
grep -q "backoffLimit: 3" <<<"$rendered"
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `bash tests/postgresql-service-databases.sh`

Expected: FAIL because service database resources are absent.

- [ ] **Step 3: Implement the bootstrap Job and Secrets**

Add values:

```yaml
serviceDatabases:
  - identity
  - catalog
  - cart
  - order
  - payment
  - wallet
  - refund
  - reconciliation
```

The idempotent Job connects to the admin database and, for each name, creates a login role when absent, changes its development password to the Secret value, creates `<name>_db` when absent, and sets the owner. Quote every identifier with `psql` variables; do not construct unquoted SQL from environment input.

Keep the current `DATABASE_URL` Secret during migration so the legacy backend still starts.

- [ ] **Step 4: Run Helm and shell tests**

Run:

```bash
bash tests/postgresql-service-databases.sh
make -C postgresql lint
```

Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add postgresql tests/postgresql-service-databases.sh
git commit -m "feat: provision service-owned databases"
```

### Task 7: Deploy Kafka 4.3.1 and Redis 8.8 in `dev-lite`

**Files:**
- Create: `kafka/Makefile`
- Create: `kafka/charts/kafka/Chart.yaml`
- Create: `kafka/charts/kafka/values.yaml`
- Create: `kafka/charts/kafka/templates/_helpers.tpl`
- Create: `kafka/charts/kafka/templates/service.yaml`
- Create: `kafka/charts/kafka/templates/statefulset.yaml`
- Create: `kafka/charts/kafka/templates/topic-bootstrap-job.yaml`
- Create: `redis/Makefile`
- Create: `redis/charts/redis/Chart.yaml`
- Create: `redis/charts/redis/values.yaml`
- Create: `redis/charts/redis/templates/_helpers.tpl`
- Create: `redis/charts/redis/templates/acl-secret.yaml`
- Create: `redis/charts/redis/templates/client-secrets.yaml`
- Create: `redis/charts/redis/templates/service.yaml`
- Create: `redis/charts/redis/templates/statefulset.yaml`
- Create: `tests/messaging-charts.sh`
- Modify: `Makefile`

**Interfaces:**
- Produces Kafka bootstrap endpoint `kafka:9092`.
- Produces Redis endpoint `redis:6379`.
- Produces one client Secret per Redis consumer (`bff-redis`, `cart-redis`, `payment-redis`, and `sandbox-redis`) containing `REDIS_USERNAME`, `REDIS_PASSWORD`, and `REDIS_ADDRESS`.

- [ ] **Step 1: Write failing chart tests**

Assert the rendered Kafka StatefulSet uses `apache/kafka:4.3.1`, `KAFKA_PROCESS_ROLES=broker,controller`, KRaft quorum voters, a PVC, and `automountServiceAccountToken: false`. Assert a post-install/post-upgrade Topic bootstrap Job creates every version-one topic and its DLQ with `--if-not-exists`.

Assert Redis uses `redis:8.8-alpine`, an ACL file, DB 0, a disabled default user, a non-root security context, and readiness authenticated with a dedicated health user. Rendered ACL rules must limit each application user to its own prefix and command set; the test must prove `cart` cannot read `bff:*`, and `bff` cannot use administrative commands.

- [ ] **Step 2: Run the contract test**

Run: `bash tests/messaging-charts.sh`

Expected: FAIL because the charts do not exist.

- [ ] **Step 3: Implement charts and root lifecycle**

Kafka uses one broker/controller in `dev-lite`, a stable cluster ID from values, internal plaintext listeners only, 1 GiB PVC, and topic auto-creation disabled. The idempotent Topic bootstrap Job waits for the broker and creates the command, event, and DLQ topics from chart values with replication factor 1.

Redis uses one StatefulSet replica, an ACL file mounted from `acl-secret.yaml`, `appendonly no`, `save ""`, an `emptyDir`, and a 128 MiB memory limit because it contains only rebuildable data. Disable the default user. Define least-privilege users:

| User | Key patterns | Required commands |
|---|---|---|
| `health` | none | `PING` |
| `bff` | `bff:*`, `payment-status:*` | cache/session/revocation/rate-limit primitives only |
| `cart` | `cart:*` | cart-cache primitives only |
| `payment` | `payment-status:*` | payment status cache primitives only |
| `sandbox` | `sandbox:*` | scenario-control cache primitives only |

Generate distinct development passwords from chart values into the server ACL Secret and matching per-client Secrets; production values must arrive through an external Secret mechanism and never be committed. Do not grant `KEYS`, `SCAN`, `CONFIG`, `ACL`, `FLUSH*`, scripting, pub/sub, or module commands. If an atomic rate limiter later requires `EVAL`, grant it only to `bff` with an exact reviewed script digest or replace it with Redis 8 field expiry primitives; do not grant unrestricted scripting in this task.

Add root targets:

```make
infra-deploy:
	$(MAKE) -C postgresql deploy
	$(MAKE) -C kafka deploy
	$(MAKE) -C redis deploy

infra-verify:
	$(MAKE) -C postgresql verify
	$(MAKE) -C kafka verify
	$(MAKE) -C redis verify
```

Integrate Kafka and Redis into root `lint` and `uninstall` in dependency-safe order.

- [ ] **Step 4: Lint and render**

Run:

```bash
bash tests/messaging-charts.sh
make -C kafka lint
make -C redis lint
```

Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add Makefile kafka redis tests/messaging-charts.sh
git commit -m "feat: add local kafka and redis"
```

### Task 8: Add Runtime Health, Metrics, and Infrastructure Smoke Verification

**Files:**
- Create: `backend-service/internal/platform/observability/metrics.go`
- Create: `backend-service/internal/platform/observability/tracing.go`
- Create: `backend-service/internal/platform/runtime/health.go`
- Create: `backend-service/internal/platform/runtime/health_test.go`
- Create: `tests/platform-infra-smoke.sh`
- Modify: `Makefile`
- Modify: `README.md`

**Interfaces:**
- Produces `/healthz`, `/readyz`, and `/metrics` handlers for all future service binaries.
- Produces metrics `outbox_pending_total`, `outbox_oldest_age_seconds`, `inbox_duplicate_total`, `kafka_consumer_lag`, and `redis_fallback_total`.

- [ ] **Step 1: Write failing health tests**

```go
func TestReadinessReportsDependencyDegradation(t *testing.T) {
    checker := runtime.NewHealthChecker(
        runtime.Dependency{Name: "postgres", Required: true, Check: ok},
        runtime.Dependency{Name: "redis", Required: false, Check: errors.New("down")},
    )
    got := checker.Readiness(context.Background())
    if !got.Ready || got.Dependencies["redis"].Status != "degraded" {
        t.Fatalf("readiness = %#v", got)
    }
}
```

Add a required PostgreSQL failure test expecting `Ready == false`.

- [ ] **Step 2: Run tests to verify they fail**

Run: `cd backend-service && go test ./internal/platform/runtime ./internal/platform/observability -v`

Expected: FAIL because the packages do not exist.

- [ ] **Step 3: Implement health and observability**

Use OpenTelemetry 1.41.0 because it is the last release line supporting Go 1.24. Default to W3C Trace Context propagation and a no-op exporter unless `OTEL_EXPORTER_OTLP_ENDPOINT` is set. Register Prometheus collectors on a service-local registry to avoid test pollution.

`platform-infra-smoke.sh` must:

1. Verify Kafka and Redis Pods are ready.
2. Create all version-one topics explicitly with replication factor 1.
3. Produce and consume one JSON envelope using Kafka CLI.
4. Authenticate as each Redis client user, exercise an allowed key, and prove a cross-prefix read and an administrative command are denied.
5. Print no password values.

- [ ] **Step 4: Run local verification**

Run:

```bash
cd backend-service
go test ./internal/platform/runtime ./internal/platform/observability -v
cd ..
bash tests/platform-infra-smoke.sh
```

Expected: unit tests PASS; smoke test PASS when the cluster infrastructure is deployed.

- [ ] **Step 5: Run the phase gate**

Run:

```bash
make test
make lint
make infra-verify
```

Expected: PASS with current store behavior unchanged.

- [ ] **Step 6: Commit**

```bash
git add backend-service/internal/platform/observability backend-service/internal/platform/runtime tests/platform-infra-smoke.sh Makefile README.md
git commit -m "feat: verify messaging platform foundation"
```
