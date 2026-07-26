# Payment Platform Phase 2 Commerce Services Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Extract identity, catalog/inventory, and cart into independently deployed services with separate databases and a compatibility BFF, while keeping the existing browser experience unchanged.

**Architecture:** Add gRPC contracts and domain-owned migrations, route the React API through `store-bff`, and use Redis only as a cart/session cache. `store-bff` translates current REST requests into gRPC and does not own commerce data.

**Tech Stack:** Go 1.24, gRPC/Protobuf/Buf, PostgreSQL 16, Redis 8.8, Kafka 4.3.1, Higress, Helm, React/Vitest.

## Global Constraints

- Phase 1 verification must pass before starting.
- Existing `/api/products`, `/api/carts`, `/api/cart`, `/api/cart/items/*`, and `/api/users/*` request/response behavior remains compatible.
- Each service owns its migrations and database.
- `catalog-service`, `cart-service`, and `identity-service` do not import one another.
- BFF authentication forwards the bearer token to `identity-service`; it does not query identity tables.
- Cart cache loss must not lose a durable cart.
- Legacy immediate checkout remains available until Phase 4 but is not copied into a new service in this phase.

---

### Task 1: Define User-Validation, Catalog, and Cart gRPC Contracts

**Files:**
- Modify: `backend-service/proto/user/v1/user.proto`
- Create: `backend-service/proto/catalog/v1/catalog.proto`
- Create: `backend-service/proto/cart/v1/cart.proto`
- Regenerate: `backend-service/gen/user/v1/*`
- Generate: `backend-service/gen/catalog/v1/*`
- Generate: `backend-service/gen/cart/v1/*`
- Create: `backend-service/contracts/events/v1/user-anonymization-requested.schema.json`
- Create: `backend-service/internal/platform/contracts/contracts_test.go`

**Interfaces:**
- Produces `UserService.ValidateSession`.
- Produces:

```protobuf
service CatalogService {
  rpc ListProducts(ListProductsRequest) returns (ListProductsResponse);
  rpc GetProducts(GetProductsRequest) returns (GetProductsResponse);
  rpc ReserveStock(ReserveStockRequest) returns (ReserveStockResponse);
  rpc CommitStock(CommitStockRequest) returns (CommitStockResponse);
  rpc ReleaseStock(ReleaseStockRequest) returns (ReleaseStockResponse);
}

service CartService {
  rpc CreateCart(CreateCartRequest) returns (Cart);
  rpc GetCart(GetCartRequest) returns (Cart);
  rpc SetCartItem(SetCartItemRequest) returns (Cart);
  rpc GetCartSnapshot(GetCartSnapshotRequest) returns (CartSnapshot);
}
```

- [ ] **Step 1: Write the failing contract test**

The Go test opens generated descriptors and asserts:

- `user.v1.UserService/ValidateSession` exists and has no public HTTP annotation.
- `catalog.v1.CatalogService` exposes all five RPCs.
- `cart.v1.CartService` exposes all four RPCs.
- Every cent amount uses `int64`.
- Reservation and cart item quantities use `int32`.
- `user-anonymization-requested.schema.json` requires only opaque `userId`, `requestedAt`, and `reasonCode`; it forbids profile fields.

- [ ] **Step 2: Run the test to verify it fails**

Run: `cd backend-service && go test ./internal/platform/contracts -v`

Expected: FAIL because descriptors and test package are missing.

- [ ] **Step 3: Define exact request fields**

Add:

```protobuf
rpc ValidateSession(ValidateSessionRequest) returns (ValidateSessionResponse);
message ValidateSessionRequest {}
message ValidateSessionResponse { User user = 1; }
```

The BFF forwards `authorization` metadata.

`ReserveStockRequest` contains `reservation_id`, `order_id`, repeated `{product_id, quantity}`, and `expires_at`. `ReserveStockResponse` returns reservation status and immutable product snapshots containing product name, package, unit price cents, and quantity.

`CartSnapshot` contains cart ID, repeated snapshot lines, total cents, and `snapshot_version`. `GetCartSnapshotRequest` contains cart ID and optional authenticated user ID for ownership binding.

- [ ] **Step 4: Generate and verify**

Run:

```bash
cd backend-service
make generate
buf lint
go test ./internal/platform/contracts -v
```

Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add backend-service/proto backend-service/gen backend-service/internal/platform/contracts
git commit -m "feat: define commerce service contracts"
```

### Task 2: Extract `identity-service`

**Files:**
- Create: `backend-service/cmd/identity-service/main.go`
- Create: `backend-service/internal/users/migrations/001_identity.sql`
- Create: `backend-service/internal/users/server.go`
- Modify: `backend-service/internal/users/service.go`
- Modify: `backend-service/internal/users/service_integration_test.go`
- Create: `backend-service/internal/users/validation_test.go`

**Interfaces:**
- Consumes: `identity-database` Secret and forwarded `authorization` metadata.
- Produces gRPC `UserService` on `:9091`, health/metrics HTTP on `:9090`, and `UserAnonymizationRequested` Outbox event on delete.

- [ ] **Step 1: Write failing session-validation and deletion tests**

```go
func TestValidateSessionReturnsAuthenticatedUser(t *testing.T) {
    ctx := metadata.NewIncomingContext(context.Background(),
        metadata.Pairs("authorization", "Bearer "+sessionToken))
    got, err := service.ValidateSession(ctx, &userv1.ValidateSessionRequest{})
    if err != nil {
        t.Fatal(err)
    }
    if got.User.Id != userID {
        t.Fatalf("user = %#v", got.User)
    }
}
```

The deletion test asserts the user becomes inaccessible, sessions are deleted, and one Outbox event named `UserAnonymizationRequested` is committed with the opaque user ID.

- [ ] **Step 2: Run focused tests**

Run: `cd backend-service && TEST_IDENTITY_DATABASE_URL="$TEST_DATABASE_URL" go test ./internal/users -v`

Expected: FAIL because `ValidateSession`, identity migrations, and the event are absent.

- [ ] **Step 3: Implement owned migrations and service entrypoint**

Move identity table creation out of `store.PostgresStore.migrate` into embedded `001_identity.sql`. Keep password and token hashing behavior unchanged. `main.go` must:

```go
cfg := config.MustLoadIdentity()
db := postgres.MustOpen(ctx, cfg.DatabaseURL)
users.MustMigrate(ctx, db)
srv := users.NewService(db)
runtime.ServeGRPCAndHTTP(ctx, cfg.GRPCAddress, cfg.HTTPAddress, registerUserService(srv))
```

Delete performs local identity deletion and Outbox enqueue in one transaction.

- [ ] **Step 4: Run service tests**

Run:

```bash
cd backend-service
TEST_IDENTITY_DATABASE_URL="$TEST_DATABASE_URL" go test ./internal/users -v
go test ./cmd/identity-service
```

Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add backend-service/cmd/identity-service backend-service/internal/users
git commit -m "feat: extract identity service"
```

### Task 3: Build `catalog-service` with Inventory Reservations

**Files:**
- Create: `backend-service/cmd/catalog-service/main.go`
- Create: `backend-service/internal/catalog/model.go`
- Create: `backend-service/internal/catalog/service.go`
- Create: `backend-service/internal/catalog/repository.go`
- Create: `backend-service/internal/catalog/migrations/001_catalog.sql`
- Create: `backend-service/internal/catalog/service_test.go`
- Create: `backend-service/internal/catalog/repository_integration_test.go`

**Interfaces:**
- Consumes: `catalog-database` Secret and catalog gRPC requests.
- Produces idempotent reservation, commit, and release operations plus stock events.

- [ ] **Step 1: Write failing reservation tests**

Cover:

1. Reserving two mangoes returns the immutable product snapshot and reduces available stock, not physical stock.
2. Repeating the same reservation ID and identical lines returns the first result.
3. Repeating the reservation ID with different lines returns `ALREADY_EXISTS`.
4. Concurrent reservations cannot exceed stock.
5. Commit subtracts physical stock exactly once.
6. Release restores availability exactly once.
7. `expires_at` alone does not release a reservation.
8. A released reservation allows one new active reservation for the same order, while two active reservations for one order are rejected.

- [ ] **Step 2: Run the test to verify it fails**

Run: `cd backend-service && go test ./internal/catalog -v`

Expected: FAIL because the package does not exist.

- [ ] **Step 3: Implement schema and transaction rules**

Use:

```sql
CREATE TABLE products (..., price_cents BIGINT NOT NULL CHECK (price_cents >= 0));
CREATE TABLE stock_levels (
    product_id TEXT PRIMARY KEY REFERENCES products(id),
    physical_quantity INTEGER NOT NULL CHECK (physical_quantity >= 0),
    reserved_quantity INTEGER NOT NULL DEFAULT 0
        CHECK (reserved_quantity >= 0 AND reserved_quantity <= physical_quantity),
    version BIGINT NOT NULL DEFAULT 1
);
CREATE TABLE stock_reservations (
    id TEXT PRIMARY KEY,
    order_id TEXT NOT NULL,
    request_hash TEXT NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('ACTIVE','COMMITTED','RELEASED','EXPIRED')),
    expires_at TIMESTAMPTZ NOT NULL,
    created_at TIMESTAMPTZ NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL
);
CREATE TABLE stock_reservation_items (...);
CREATE UNIQUE INDEX one_active_reservation_per_order
    ON stock_reservations(order_id)
    WHERE status = 'ACTIVE';
```

Lock stock rows in stable product-ID order. Enqueue stock events in the same transaction.

- [ ] **Step 4: Run unit, integration, and race tests**

Run:

```bash
cd backend-service
TEST_CATALOG_DATABASE_URL="$TEST_DATABASE_URL" go test ./internal/catalog -v
TEST_CATALOG_DATABASE_URL="$TEST_DATABASE_URL" go test -race ./internal/catalog
```

Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add backend-service/cmd/catalog-service backend-service/internal/catalog
git commit -m "feat: add catalog inventory service"
```

### Task 4: Build Durable `cart-service` with Redis Read Cache

**Files:**
- Create: `backend-service/cmd/cart-service/main.go`
- Create: `backend-service/internal/cart/model.go`
- Create: `backend-service/internal/cart/service.go`
- Create: `backend-service/internal/cart/repository.go`
- Create: `backend-service/internal/cart/cache.go`
- Create: `backend-service/internal/cart/migrations/001_cart.sql`
- Create: `backend-service/internal/cart/service_test.go`
- Create: `backend-service/internal/cart/repository_integration_test.go`

**Interfaces:**
- Consumes: `cart-database`, Redis ACL credentials, and `CatalogService.GetProducts`.
- Produces durable carts and immutable checkout snapshots.

- [ ] **Step 1: Write failing cache and snapshot tests**

Tests assert:

- Cart creation and item mutation persist to `cart_db`.
- Cache hit returns the same expanded cart.
- Redis failure reads from PostgreSQL and increments `redis_fallback_total`.
- Mutation invalidates the cache.
- Product price is fetched from catalog and never accepted from the client.
- `GetCartSnapshot` records item IDs and quantities plus a monotonically increasing cart version; catalog prices are resolved by the order flow, not cached as authoritative cart prices.
- `GetCartSnapshot` atomically binds an anonymous cart to the authenticated user on first checkout and rejects a different user thereafter.

- [ ] **Step 2: Run tests to verify they fail**

Run: `cd backend-service && go test ./internal/cart -v`

Expected: FAIL because the package does not exist.

- [ ] **Step 3: Implement cart ownership and cache**

Use `carts(id, user_id, version, updated_at)` and `cart_items(cart_id, product_id, quantity)`. Keep anonymous `user_id` nullable. Cache keys are `cart:v1:<cartId>`, TTL 10 minutes, maximum encoded size 64 KiB.

`SetCartItem` updates PostgreSQL first, commits, then deletes the cache key. A cache-delete failure is logged and measured but does not fail the mutation.

When `GetCartSnapshotRequest.user_id` is non-empty, lock the cart row. Set `user_id` only when it is null; otherwise require an exact match. This prevents a stolen cart ID from being checked out by another account.

- [ ] **Step 4: Run tests**

Run:

```bash
cd backend-service
TEST_CART_DATABASE_URL="$TEST_DATABASE_URL" TEST_CATALOG_GRPC_ADDR="bufconn" go test ./internal/cart -v
```

Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add backend-service/cmd/cart-service backend-service/internal/cart
git commit -m "feat: add durable cart service"
```

### Task 5: Add `store-bff` and Preserve Public APIs

**Files:**
- Create: `backend-service/cmd/store-bff/main.go`
- Create: `backend-service/internal/bff/server.go`
- Create: `backend-service/internal/bff/auth.go`
- Create: `backend-service/internal/bff/session_cache.go`
- Create: `backend-service/internal/bff/rate_limit.go`
- Create: `backend-service/internal/bff/catalog_handlers.go`
- Create: `backend-service/internal/bff/cart_handlers.go`
- Create: `backend-service/internal/bff/user_handlers.go`
- Create: `backend-service/internal/bff/errors.go`
- Create: `backend-service/internal/bff/server_test.go`
- Create: `backend-service/openapi/store-api.yaml`
- Create: `backend-service/internal/bff/openapi_contract_test.go`
- Modify: `dashboard-ui/src/api.test.js`

**Interfaces:**
- Consumes: user, catalog, and cart gRPC clients.
- Produces the existing browser-compatible REST routes and stable JSON error envelope `{code,message,details?}`.

- [ ] **Step 1: Write failing BFF compatibility tests**

Reuse the current HTTP handler fixtures and assert exact status/body compatibility for products, cart creation, cart lookup, item mutation, user registration/login/profile, method-not-allowed, malformed JSON, and maximum request body.

Add an authentication test that the BFF forwards bearer metadata to `ValidateSession` and never accepts `userId` from the JSON body.

Add tests that a validated session is cached for 30 seconds, `UserAnonymizationRequested` evicts and revokes the cached session, Redis failure falls back to identity validation, Redis rate-limit counters are shared across BFF instances, and Redis failure uses a conservative in-process token bucket.

Load `openapi/store-api.yaml` with kin-openapi, validate the document, and assert it describes every public route implemented in Phase 2 with the stable `{code,message,details}` error schema.

- [ ] **Step 2: Run tests to verify they fail**

Run: `cd backend-service && go test ./internal/bff -v`

Expected: FAIL because the package does not exist.

- [ ] **Step 3: Implement focused handlers**

`server.go` owns routing and shared middleware only. Each handler file translates between REST JSON and generated gRPC messages. Session cache keys are `bff:session:v1:<sha256-token>`, never contain raw bearer tokens, and have a 30-second TTL. A BFF Kafka consumer handles `UserAnonymizationRequested` by adding a 24-hour revocation marker and removing any cached identity. Rate limiting uses Redis atomic increment/expiry keys by route class and subject, with a smaller in-process fallback budget when Redis is down. Configure:

```go
server := &http.Server{
    Addr:              cfg.HTTPAddress,
    Handler:           observability.WrapHTTP(router),
    ReadHeaderTimeout: 5 * time.Second,
    ReadTimeout:       15 * time.Second,
    WriteTimeout:      15 * time.Second,
    IdleTimeout:       60 * time.Second,
}
```

Keep `/api/cart/checkout` as a bounded reverse proxy to `LEGACY_BACKEND_URL` during Phase 2. The BFF must not import `internal/store` or `internal/httpapi`; it forwards the original body and `X-Cart-ID`, applies a 15-second timeout, and maps transport failure to `LEGACY_CHECKOUT_UNAVAILABLE`. No new order is created by the BFF yet.

The OpenAPI document is authoritative for browser-facing REST. It describes current catalog, cart, user, and legacy-checkout compatibility routes with `additionalProperties: false` on request bodies.

- [ ] **Step 4: Run backend and frontend API tests**

Run:

```bash
cd backend-service
go test ./internal/bff -v
cd ../dashboard-ui
npm test -- --run src/api.test.js
```

Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add backend-service/cmd/store-bff backend-service/internal/bff backend-service/openapi dashboard-ui/src/api.test.js
git commit -m "feat: add commerce compatibility bff"
```

### Task 6: Build and Deploy Independent Commerce Binaries

**Files:**
- Modify: `backend-service/Dockerfile`
- Modify: `backend-service/Makefile`
- Create: `backend-service/charts/commerce-services/Chart.yaml`
- Create: `backend-service/charts/commerce-services/values.yaml`
- Create: `backend-service/charts/commerce-services/templates/_helpers.tpl`
- Create: `backend-service/charts/commerce-services/templates/deployments.yaml`
- Create: `backend-service/charts/commerce-services/templates/services.yaml`
- Create: `backend-service/charts/commerce-services/templates/networkpolicy.yaml`
- Modify: `higress/charts/higress-routes/values.yaml`
- Modify: `higress/charts/higress-routes/templates/httproutes.yaml`
- Create: `tests/commerce-services-chart.sh`

**Interfaces:**
- Produces images `store-bff:dev`, `identity-service:dev`, `catalog-service:dev`, and `cart-service:dev`.
- Routes `/api` to `store-bff:9090`.

- [ ] **Step 1: Write failing chart and Docker contract tests**

Assert each service has its own Deployment, Service, database Secret reference, non-root/read-only security context, probes, and only the BFF is selected by the public `/api` route.

- [ ] **Step 2: Run contract tests**

Run: `bash tests/commerce-services-chart.sh`

Expected: FAIL because the chart does not exist.

- [ ] **Step 3: Implement multi-binary images and chart**

Make the Dockerfile accept:

```dockerfile
ARG SERVICE=store-bff
RUN CGO_ENABLED=0 GOOS=linux go build -trimpath -ldflags="-s -w" -o /out/service "./cmd/${SERVICE}"
ENTRYPOINT ["/service"]
```

`backend-service/Makefile build` loops over the four services with explicit image tags and `--build-arg SERVICE=<name>`. The chart values map each service to its database Secret, ports, and Kafka/Redis configuration.

NetworkPolicy permits:

- BFF to service gRPC ports.
- Services to their configured PostgreSQL database endpoint.
- Cart and BFF to Redis.
- Services to Kafka.
- Ingress to BFF HTTP from Higress.

- [ ] **Step 4: Lint and build**

Run:

```bash
bash tests/commerce-services-chart.sh
make -C backend-service lint
make -C backend-service build
```

Expected: PASS and four local images exist.

- [ ] **Step 5: Commit**

```bash
git add backend-service/Dockerfile backend-service/Makefile backend-service/charts/commerce-services higress tests/commerce-services-chart.sh
git commit -m "feat: deploy commerce microservices"
```

### Task 7: Migrate Existing Commerce Data Without Cross-Database Runtime Access

**Files:**
- Create: `tests/migrate-commerce-data.sh`
- Create: `tests/verify-commerce-migration.sql`
- Modify: `Makefile`
- Modify: `README.md`

**Interfaces:**
- Consumes the legacy `fruit_store` database and the three new service databases.
- Produces idempotently copied identity, catalog/stock, and cart data.

- [ ] **Step 1: Write a failing migration fixture test**

The test creates a fixture user/session, product stock, cart, and cart item in the legacy database, runs `make migrate-commerce-data`, runs it a second time, and asserts exactly one copy in each destination database.

- [ ] **Step 2: Run the test to verify the target is missing**

Run: `make migrate-commerce-data`

Expected: FAIL with `No rule to make target 'migrate-commerce-data'`.

- [ ] **Step 3: Implement the one-time migration script**

The script:

1. Requires explicit source and destination URLs.
2. Uses `pg_dump --data-only --column-inserts` or `COPY` streams through the client; it never enables cross-database extensions.
3. Maps current `products.stock` to `stock_levels.physical_quantity`.
4. Inserts with `ON CONFLICT DO NOTHING` or an exact state update where idempotent.
5. Does not copy legacy orders because Phase 4 owns the order migration.
6. Prints row counts but no password-bearing URLs.

- [ ] **Step 4: Verify migration and current behavior**

Run:

```bash
make migrate-commerce-data
make deploy
make verify
```

Expected: catalog, cart, registration, login, and current simulated checkout remain functional through the BFF.

- [ ] **Step 5: Commit**

```bash
git add tests/migrate-commerce-data.sh tests/verify-commerce-migration.sql Makefile README.md
git commit -m "feat: migrate commerce service data"
```

### Task 8: Add Phase 2 End-to-End and Failure Verification

**Files:**
- Create: `tests/commerce-services-e2e.sh`
- Create: `tests/redis-cart-fallback.sh`
- Modify: `Makefile`

**Interfaces:**
- Produces `make verify-commerce-services`.

- [ ] **Step 1: Write the end-to-end scripts**

`commerce-services-e2e.sh` must create a user, log in, create and mutate a cart, restart identity/catalog/cart Pods one at a time, and confirm state persists.

`redis-cart-fallback.sh` scales Redis to zero, loads an existing cart successfully from PostgreSQL, mutates it, restores Redis, and confirms later reads succeed.

- [ ] **Step 2: Run the new target before adding it**

Run: `make verify-commerce-services`

Expected: FAIL because the target does not exist.

- [ ] **Step 3: Add the verification target**

```make
verify-commerce-services:
	bash tests/commerce-services-e2e.sh
	bash tests/redis-cart-fallback.sh
```

Add it to root `verify` before the legacy checkout smoke test.

- [ ] **Step 4: Run the phase gate**

Run:

```bash
make test
make lint
make build
make deploy
make verify-commerce-services
make verify
```

Expected: PASS; public behavior remains compatible.

- [ ] **Step 5: Commit**

```bash
git add tests/commerce-services-e2e.sh tests/redis-cart-fallback.sh Makefile
git commit -m "test: verify extracted commerce services"
```
