# Payment Platform Implementation Program

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace immediate simulated checkout with a Kafka- and Redis-enabled microservice payment platform supporting Alipay sandbox, wallet recharge, wallet payment, direct Alipay payment, and original-route refunds.

**Architecture:** Keep the repository as a Go monorepo but build independently deployable service binaries with separate PostgreSQL databases and Kafka contracts. Execute five ordered plans; each phase ends with a runnable, testable system and preserves the current browser API until the final checkout switch.

**Tech Stack:** Go 1.24, React 19/Vite, PostgreSQL 16, Apache Kafka 4.3.1 in KRaft mode, Redis 8.8, franz-go 1.21, go-redis 9.20, gRPC/Protobuf/Buf, Higress Gateway API, Helm, Vitest, Go testing.

## Global Constraints

- Approved design: `docs/superpowers/specs/2026-07-26-alipay-wallet-microservices-design.md`.
- All money uses signed 64-bit integer cents and currency `CNY`.
- PostgreSQL is authoritative for payments, wallets, orders, refunds, inventory, and durable carts.
- Redis stores only rebuildable data and every Redis read path has a PostgreSQL fallback.
- Kafka delivery is at least once; Transactional Outbox, Inbox deduplication, unique business references, and aggregate versions provide correctness.
- Services use separate databases and database users; cross-database SQL is forbidden.
- Browser return data never marks a payment successful.
- Anonymous users may browse and add items; recharge and payment require login.
- No Alipay secret, buyer credential, session token, or tunnel credential may enter Git.
- Preserve the existing untracked `test-demo/secret.yaml`.
- Use TDD for every domain or behavior change and commit after every independently reviewable task.

---

## Program Order

1. [Phase 1 — Platform Foundation](2026-07-26-payment-platform-phase-1-foundation.md)

   Adds Kafka, Redis, multi-database bootstrap, event contracts, Inbox/Outbox primitives, runtime observability, and infrastructure smoke tests.
2. [Phase 2 — Commerce Service Extraction](2026-07-26-payment-platform-phase-2-commerce-services.md)

   Extracts identity, catalog/inventory, cart, and the browser-facing BFF while preserving catalog, cart, and account behavior.
3. [Phase 3 — Wallet and Payment Core](2026-07-26-payment-platform-phase-3-wallet-payments.md)

   Adds wallet ledger, payment intents, RSA2 local sandbox, recharge flow, payment-result polling, and reconciliation.
4. [Phase 4 — Order, Refund, and UI](2026-07-26-payment-platform-phase-4-order-refunds-ui.md)

   Adds order and refund Sagas, direct and wallet checkout, inventory compensation, order center, partial refunds, and removes immediate-paid checkout.
5. [Phase 5 — Alipay and Resilience Acceptance](2026-07-26-payment-platform-phase-5-alipay-resilience.md)

   Adds the official Alipay sandbox adapter, public notification route, secret injection, HA profile, chaos exercises, security verification, and final documentation.

Do not start a phase until the prior phase's full verification target passes and its review findings are resolved.

## Locked Source Layout

```text
backend-service/
  cmd/
    store-bff/
    identity-service/
    catalog-service/
    cart-service/
    order-service/
    payment-service/
    wallet-service/
    refund-service/
    reconciliation-service/
    local-payment-sandbox/
  contracts/events/v1/
  gen/
  openapi/store-api.yaml
  internal/
    bff/
    platform/
      config/
      event/
      inbox/
      kafka/
      observability/
      outbox/
      postgres/
      redisx/
      runtime/
    users/
    catalog/
    cart/
    order/
    payment/
    wallet/
    refund/
    reconciliation/
    sandbox/
  proto/
    user/v1/
    catalog/v1/
    cart/v1/
    order/v1/
    payment/v1/
    wallet/v1/
    refund/v1/
  charts/commerce-services/
kafka/charts/kafka/
redis/charts/redis/
postgresql/charts/postgresql/
dashboard-ui/src/
tests/
```

Each `internal/<domain>` package may import `internal/platform` and generated contracts, but must not import another domain package. `internal/bff` may import `internal/platform` and generated contracts but no domain package. `internal/platform` must not import a domain package. `tests/architecture-boundaries.sh` enforces these rules.

## Cross-Phase Verification

Run after every phase:

```bash
make test
make lint
```

Run after phases that change deployed behavior:

```bash
make build
make deploy
make verify
```

Expected final result:

- All Go, React, shell-contract, Helm, and end-to-end tests pass.
- `git status --short` shows only intentional changes and the pre-existing untracked `test-demo/secret.yaml`.
- `make verify-payment-local` covers deterministic local payment and refund flows.
- `make verify-payment-alipay` passes when the Alipay Secret and public HTTPS callback URL are installed; otherwise it exits successfully with an explicit `SKIP` message.
