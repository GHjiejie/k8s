# Feishu Login Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace local email/password authentication with single-tenant Feishu browser OAuth and a fixed seven-day HttpOnly-cookie session.

**Architecture:** Higress continues to expose one same-origin `/api` entry point. A focused Go HTTP authentication layer owns OAuth state, Feishu callback handling, local identity synchronization, and cookie sessions; an injectable Feishu client keeps provider traffic server-side and testable with `httptest`. React reads configuration and current-user state from the backend, performs a full-page OAuth navigation, and never reads an authentication token.

**Tech Stack:** Go 1.24, `net/http`, PostgreSQL via `database/sql` and pgx v5, React 19.1, Axios 1.18, Vitest 3.2, Testing Library, Helm, Kubernetes, Higress.

## Global Constraints

- Canonical local origin: `http://127.0.0.1:8080`.
- Exact local callback: `http://127.0.0.1:8080/api/auth/feishu/callback`.
- Request only `auth:user.id:read user_profile`; do not request `offline_access`.
- Allow only `FEISHU_EXPECTED_TENANT_KEY`.
- Store only Feishu `tenant_key`, `open_id`, display name, and avatar URL; never store provider access or refresh tokens.
- Use at least 32 random bytes for OAuth state and local session tokens.
- State cookie: HttpOnly, SameSite=Lax, callback-only path, 10-minute maximum age, one-time use.
- Session cookie: HttpOnly, SameSite=Lax, `/api` path, fixed 168-hour lifetime.
- Do not accept `return_to` or any dynamic post-login target; every successful callback redirects to `/`.
- `Secure=false` is valid only for explicit `http://127.0.0.1` development; every other deployment requires HTTPS and `Secure=true`.
- The browser must not use `localStorage` or an Authorization bearer header for authentication.
- All Feishu variables absent means login is safely disabled; partial configuration is a startup error.
- The App Secret comes only from a Kubernetes Secret and never appears in tracked values, browser data, URLs, or logs.
- The legacy migration intentionally deletes every password user and session exactly once; it never links by email.
- Removed registration, login, profile-update, password-change, and self-delete APIs return `404`.
- Automated tests use an in-process fake Feishu server and make no external provider request.
- Baseline before implementation: `go test ./...` passes in `backend-service`, and 41 Vitest tests pass in `dashboard-ui`.
- Design source: `docs/superpowers/specs/2026-07-26-feishu-login-design.md`.

---

## File Structure

### New backend files

- `backend-service/internal/auth/config.go` — environment parsing and secure enabled/disabled validation.
- `backend-service/internal/auth/config_test.go` — configuration state table tests.
- `backend-service/internal/auth/handler.go` — `/api/auth/*` and `/api/users/me`, state/session cookies, callback error mapping, and Origin validation.
- `backend-service/internal/auth/handler_test.go` — HTTP contract tests with fake provider and identity service.
- `backend-service/internal/feishu/client.go` — production OAuth URL, code exchange, user-info request, response limits, and normalized profile.
- `backend-service/internal/feishu/client_test.go` — `httptest` provider contract, failure, timeout, and secret-redaction tests.
- `backend-service/internal/store/migrations.go` — advisory-locked, versioned migrations including destructive legacy-auth conversion.
- `backend-service/internal/store/migrations_integration_test.go` — legacy conversion, restart, rollback, and concurrency tests.
- `backend-service/internal/users/service_test.go` — deterministic token helper tests.
- `backend-service/cmd/server/main_test.go` — application router ownership and obsolete-route tests.
- `tests/backend-auth-chart.sh` — rendered Helm configuration and Secret-reference contract.
- `.env.example` — empty Feishu credential key template; real `.env.feishu` remains ignored.

### Modified backend files

- `backend-service/internal/store/postgres.go` — move schema migration work into the versioned runner while preserving commerce seeding.
- `backend-service/internal/users/service.go` — replace the gRPC password service with Feishu identity synchronization and local session persistence.
- `backend-service/internal/users/service_integration_test.go` — replace password lifecycle coverage with identity/session coverage.
- `backend-service/cmd/server/main.go` — wire configuration, Feishu client, auth handler, and commerce handler without the internal gRPC gateway.
- `backend-service/go.mod` and `backend-service/go.sum` — remove bcrypt/gRPC/protobuf dependencies after the obsolete API is deleted.
- `backend-service/Dockerfile` — stop copying the removed generated gRPC tree.
- `backend-service/Makefile` — remove Buf generation/lint steps and accept optional Helm arguments.
- `backend-service/charts/backend-service/values.yaml` — disabled-by-default Feishu chart values.
- `backend-service/charts/backend-service/templates/deployment.yaml` — conditionally inject Feishu configuration and Secret references.

### Deleted backend files

- `backend-service/proto/user/v1/user.proto`
- `backend-service/gen/user/v1/user.pb.go`
- `backend-service/gen/user/v1/user.pb.gw.go`
- `backend-service/gen/user/v1/user_grpc.pb.go`
- `backend-service/buf.yaml`
- `backend-service/buf.lock`
- `backend-service/buf.gen.yaml`

These files become dead code because the only gRPC service is the removed password-oriented `UserService`; the approved design serves the reduced user contract directly over HTTP.

### Modified frontend files

- `dashboard-ui/src/api.js` — cookie credentials and three authentication calls only.
- `dashboard-ui/src/api.test.js` — cookie transport and endpoint tests.
- `dashboard-ui/src/setupTests.js` — preserve `withCredentials` in the test adapter and stop forwarding Authorization.
- `dashboard-ui/src/components/AccountPanel.jsx` — Feishu loading, disabled, signed-out, signed-in, error, avatar fallback, and logout states.
- `dashboard-ui/src/components/AccountPanel.test.jsx` — replace local password lifecycle tests with Feishu UX tests.
- `dashboard-ui/src/App.test.jsx` — isolate store behavior tests from the separately tested account panel.
- `dashboard-ui/src/styles.css` — remove obsolete account-dialog styles and add identity/avatar/login-status styles.

### Modified repository files

- `Makefile` — pass optional backend Helm arguments and standardize verification on `127.0.0.1`.
- `README.md` — Feishu test-enterprise setup, Kubernetes Secret creation, deployment, migration warning, acceptance, rotation, and troubleshooting.
- `tests/makefile-contracts.sh` — update canonical origin and backend Helm argument contract.
- `tests/store-api-e2e.sh` — use `127.0.0.1` and verify the default-disabled authentication endpoints.

---

### Task 1: Parse and Validate Feishu Authentication Configuration

**Files:**
- Create: `backend-service/internal/auth/config.go`
- Create: `backend-service/internal/auth/config_test.go`

**Interfaces:**
- Produces:

  ```go
  type Config struct {
      Enabled           bool
      AppID             string
      AppSecret         string
      RedirectURI       string
      ExpectedTenantKey string
      CookieSecure      bool
      PublicOrigin      string
  }

  func LoadConfig(getenv func(string) string) (Config, error)
  ```

- `PublicOrigin` is derived from the validated redirect URI and is later used for unsafe-request Origin checks.

- [ ] **Step 1: Write failing configuration table tests**

Create `config_test.go` with a map-backed environment reader and explicit cases:

```go
package auth

import (
    "strings"
    "testing"
)

func env(values map[string]string) func(string) string {
    return func(key string) string { return values[key] }
}

func TestLoadConfigDisabledWhenAllFeishuValuesAreAbsent(t *testing.T) {
    cfg, err := LoadConfig(env(nil))
    if err != nil || cfg.Enabled {
        t.Fatalf("config/error = %#v/%v, want disabled config", cfg, err)
    }
}

func TestLoadConfigAcceptsLoopbackHTTP(t *testing.T) {
    cfg, err := LoadConfig(env(map[string]string{
        "FEISHU_APP_ID":              "cli_test",
        "FEISHU_APP_SECRET":          "secret",
        "FEISHU_REDIRECT_URI":        "http://127.0.0.1:8080/api/auth/feishu/callback",
        "FEISHU_EXPECTED_TENANT_KEY": "tenant_test",
        "AUTH_COOKIE_SECURE":          "false",
    }))
    if err != nil {
        t.Fatal(err)
    }
    if !cfg.Enabled || cfg.CookieSecure || cfg.PublicOrigin != "http://127.0.0.1:8080" {
        t.Fatalf("config = %#v", cfg)
    }
}

func TestLoadConfigRejectsPartialAndUnsafeValues(t *testing.T) {
    cases := []struct {
        name   string
        values map[string]string
        want   string
    }{
        {"partial", map[string]string{"FEISHU_APP_ID": "cli_test"}, "FEISHU_APP_SECRET"},
        {"invalid bool", map[string]string{
            "FEISHU_APP_ID": "cli", "FEISHU_APP_SECRET": "secret",
            "FEISHU_REDIRECT_URI": "https://shop.example/api/auth/feishu/callback",
            "FEISHU_EXPECTED_TENANT_KEY": "tenant", "AUTH_COOKIE_SECURE": "sometimes",
        }, "AUTH_COOKIE_SECURE"},
        {"localhost alias", map[string]string{
            "FEISHU_APP_ID": "cli", "FEISHU_APP_SECRET": "secret",
            "FEISHU_REDIRECT_URI": "http://localhost:8080/api/auth/feishu/callback",
            "FEISHU_EXPECTED_TENANT_KEY": "tenant", "AUTH_COOKIE_SECURE": "false",
        }, "127.0.0.1"},
        {"insecure https", map[string]string{
            "FEISHU_APP_ID": "cli", "FEISHU_APP_SECRET": "secret",
            "FEISHU_REDIRECT_URI": "https://shop.example/api/auth/feishu/callback",
            "FEISHU_EXPECTED_TENANT_KEY": "tenant", "AUTH_COOKIE_SECURE": "false",
        }, "Secure"},
        {"wrong callback", map[string]string{
            "FEISHU_APP_ID": "cli", "FEISHU_APP_SECRET": "secret",
            "FEISHU_REDIRECT_URI": "https://shop.example/oauth/callback",
            "FEISHU_EXPECTED_TENANT_KEY": "tenant", "AUTH_COOKIE_SECURE": "true",
        }, "/api/auth/feishu/callback"},
    }
    for _, tt := range cases {
        t.Run(tt.name, func(t *testing.T) {
            _, err := LoadConfig(env(tt.values))
            if err == nil || !strings.Contains(err.Error(), tt.want) {
                t.Fatalf("error = %v, want text %q", err, tt.want)
            }
        })
    }
}
```

- [ ] **Step 2: Run the tests and verify the package is missing**

Run:

```bash
cd backend-service
go test ./internal/auth -run TestLoadConfig -v
```

Expected: FAIL because `internal/auth` and `LoadConfig` do not exist.

- [ ] **Step 3: Implement strict configuration parsing**

Create `config.go` with these rules:

```go
package auth

import (
    "fmt"
    "net/url"
    "strconv"
    "strings"
)

const callbackPath = "/api/auth/feishu/callback"

type Config struct {
    Enabled           bool
    AppID             string
    AppSecret         string
    RedirectURI       string
    ExpectedTenantKey string
    CookieSecure      bool
    PublicOrigin      string
}

func LoadConfig(getenv func(string) string) (Config, error) {
    cfg := Config{
        AppID:             strings.TrimSpace(getenv("FEISHU_APP_ID")),
        AppSecret:         strings.TrimSpace(getenv("FEISHU_APP_SECRET")),
        RedirectURI:       strings.TrimSpace(getenv("FEISHU_REDIRECT_URI")),
        ExpectedTenantKey: strings.TrimSpace(getenv("FEISHU_EXPECTED_TENANT_KEY")),
    }
    providerValues := []struct {
        key   string
        value string
    }{
        {"FEISHU_APP_ID", cfg.AppID},
        {"FEISHU_APP_SECRET", cfg.AppSecret},
        {"FEISHU_REDIRECT_URI", cfg.RedirectURI},
        {"FEISHU_EXPECTED_TENANT_KEY", cfg.ExpectedTenantKey},
    }
    anyProviderValue := false
    for _, item := range providerValues {
        anyProviderValue = anyProviderValue || item.value != ""
    }
    if !anyProviderValue {
        return cfg, nil
    }
    for _, item := range providerValues {
        if item.value == "" {
            return Config{}, fmt.Errorf("%s is required when Feishu login is configured", item.key)
        }
    }
    rawSecure := strings.TrimSpace(getenv("AUTH_COOKIE_SECURE"))
    if rawSecure == "" {
        return Config{}, fmt.Errorf("AUTH_COOKIE_SECURE is required when Feishu login is configured")
    }
    secure, err := strconv.ParseBool(rawSecure)
    if err != nil {
        return Config{}, fmt.Errorf("AUTH_COOKIE_SECURE must be true or false")
    }
    redirect, err := url.Parse(cfg.RedirectURI)
    if err != nil || redirect.Host == "" || redirect.RawQuery != "" || redirect.Fragment != "" {
        return Config{}, fmt.Errorf("FEISHU_REDIRECT_URI must be an absolute URL without query or fragment")
    }
    if redirect.Path != callbackPath {
        return Config{}, fmt.Errorf("FEISHU_REDIRECT_URI path must be %s", callbackPath)
    }
    if redirect.Scheme == "http" && redirect.Hostname() != "127.0.0.1" {
        return Config{}, fmt.Errorf("local HTTP must use 127.0.0.1")
    }
    loopbackHTTP := redirect.Scheme == "http" && redirect.Hostname() == "127.0.0.1"
    productionHTTPS := redirect.Scheme == "https" && secure
    if !loopbackHTTP && !productionHTTPS {
        return Config{}, fmt.Errorf("non-loopback callbacks require HTTPS and Secure cookies")
    }
    if loopbackHTTP && secure {
        return Config{}, fmt.Errorf("Secure cookies cannot complete the explicit loopback HTTP flow")
    }
    cfg.Enabled = true
    cfg.CookieSecure = secure
    cfg.PublicOrigin = redirect.Scheme + "://" + redirect.Host
    return cfg, nil
}
```

Ensure error strings contain only variable names and validation descriptions, never configured values.

- [ ] **Step 4: Run configuration tests**

Run:

```bash
cd backend-service
gofmt -w internal/auth/config.go internal/auth/config_test.go
go test ./internal/auth -run TestLoadConfig -v
```

Expected: PASS.

- [ ] **Step 5: Commit the configuration boundary**

```bash
git add backend-service/internal/auth/config.go backend-service/internal/auth/config_test.go
git commit -m "feat(auth): validate Feishu configuration"
```

---

### Task 2: Add the Server-Side Feishu OAuth Client

**Files:**
- Create: `backend-service/internal/feishu/client.go`
- Create: `backend-service/internal/feishu/client_test.go`

**Interfaces:**
- Consumes: `auth.Config.AppID`, `AppSecret`, and `RedirectURI` from Task 1.
- Produces:

  ```go
  type Profile struct {
      OpenID    string
      TenantKey string
      Name      string
      AvatarURL string
  }

  type Provider interface {
      AuthorizationURL(state string) string
      Authenticate(ctx context.Context, code string) (Profile, error)
  }

  type Endpoints struct {
      Authorize string
      Token     string
      UserInfo  string
  }

  func ProductionEndpoints() Endpoints
  func NewClient(appID, appSecret, redirectURI string, httpClient *http.Client, endpoints Endpoints) *Client
  ```

- [ ] **Step 1: Write failing provider contract tests**

Use one `httptest.Server` to emulate token and user-info endpoints:

```go
func TestClientAuthorizationURLAndAuthenticate(t *testing.T) {
    var tokenBody map[string]string
    provider := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
        switch r.URL.Path {
        case "/token":
            if r.Method != http.MethodPost {
                t.Fatalf("token method = %s", r.Method)
            }
            if err := json.NewDecoder(r.Body).Decode(&tokenBody); err != nil {
                t.Fatal(err)
            }
            writeJSON(w, map[string]any{"code": 0, "access_token": "user-token", "token_type": "Bearer"})
        case "/user":
            if got := r.Header.Get("Authorization"); got != "Bearer user-token" {
                t.Fatalf("Authorization = %q", got)
            }
            writeJSON(w, map[string]any{"code": 0, "data": map[string]string{
                "open_id": "ou_1", "tenant_key": "tenant_1",
                "name": "小明", "avatar_url": "https://example.test/avatar.png",
            }})
        default:
            http.NotFound(w, r)
        }
    }))
    defer provider.Close()

    client := NewClient("cli_test", "app-secret", "http://127.0.0.1:8080/api/auth/feishu/callback",
        provider.Client(), Endpoints{
            Authorize: provider.URL + "/authorize",
            Token: provider.URL + "/token",
            UserInfo: provider.URL + "/user",
        })

    authURL, err := url.Parse(client.AuthorizationURL("state-value"))
    if err != nil {
        t.Fatal(err)
    }
    query := authURL.Query()
    if query.Get("client_id") != "cli_test" ||
        query.Get("redirect_uri") != "http://127.0.0.1:8080/api/auth/feishu/callback" ||
        query.Get("state") != "state-value" ||
        query.Get("scope") != "auth:user.id:read user_profile" {
        t.Fatalf("authorization query = %v", query)
    }

    profile, err := client.Authenticate(context.Background(), "one-time-code")
    if err != nil {
        t.Fatal(err)
    }
    if profile.OpenID != "ou_1" || profile.TenantKey != "tenant_1" || profile.Name != "小明" {
        t.Fatalf("profile = %#v", profile)
    }
    if tokenBody["grant_type"] != "authorization_code" ||
        tokenBody["client_id"] != "cli_test" ||
        tokenBody["client_secret"] != "app-secret" ||
        tokenBody["code"] != "one-time-code" {
        t.Fatalf("token request = %#v", tokenBody)
    }
}
```

Use this local test helper so fake responses always have the expected media type:

```go
func writeJSON(w http.ResponseWriter, value any) {
    w.Header().Set("Content-Type", "application/json")
    if err := json.NewEncoder(w).Encode(value); err != nil {
        panic(err)
    }
}
```

Add table tests for:

- non-2xx token response;
- Feishu `code != 0`;
- missing access token;
- malformed user JSON;
- missing `open_id`, `tenant_key`, or `name`;
- a body larger than one MiB;
- a request that exceeds an `http.Client{Timeout: 20 * time.Millisecond}`;
- errors that do not contain the App Secret, authorization code, or access token.

- [ ] **Step 2: Run provider tests and verify failure**

Run:

```bash
cd backend-service
go test ./internal/feishu -v
```

Expected: FAIL because the package and client do not exist.

- [ ] **Step 3: Implement the provider client**

Use the current official endpoints and exact minimal scopes:

```go
const (
    scope          = "auth:user.id:read user_profile"
    maxResponseBody = 1 << 20
)

func ProductionEndpoints() Endpoints {
    return Endpoints{
        Authorize: "https://accounts.feishu.cn/open-apis/authen/v1/authorize",
        Token:     "https://open.feishu.cn/open-apis/authen/v2/oauth/token",
        UserInfo:  "https://open.feishu.cn/open-apis/authen/v1/user_info",
    }
}

func (c *Client) AuthorizationURL(state string) string {
    values := url.Values{
        "client_id":     {c.appID},
        "redirect_uri":  {c.redirectURI},
        "response_type": {"code"},
        "scope":         {scope},
        "state":         {state},
    }
    return c.endpoints.Authorize + "?" + values.Encode()
}
```

Exchange the code once with JSON:

```go
requestBody := struct {
    GrantType   string `json:"grant_type"`
    ClientID    string `json:"client_id"`
    ClientSecret string `json:"client_secret"`
    Code        string `json:"code"`
    RedirectURI string `json:"redirect_uri"`
}{
    GrantType: "authorization_code",
    ClientID: c.appID,
    ClientSecret: c.appSecret,
    Code: code,
    RedirectURI: c.redirectURI,
}
```

Decode the token response as:

```go
var token struct {
    Code        int    `json:"code"`
    Message     string `json:"msg"`
    AccessToken string `json:"access_token"`
    TokenType   string `json:"token_type"`
}
```

Then make one `GET` user-info request with `Authorization: Bearer <access_token>` and decode:

```go
var response struct {
    Code    int    `json:"code"`
    Message string `json:"msg"`
    Data struct {
        OpenID    string `json:"open_id"`
        TenantKey string `json:"tenant_key"`
        Name      string `json:"name"`
        AvatarURL string `json:"avatar_url"`
    } `json:"data"`
}
```

Read through `io.LimitReader(response.Body, maxResponseBody+1)`, reject oversized bodies before unmarshalling, and return errors containing only the operation and HTTP/Feishu status code. Do not include request bodies or response bodies in errors. Do not retry code exchange.

- [ ] **Step 4: Run and format provider tests**

Run:

```bash
cd backend-service
gofmt -w internal/feishu/client.go internal/feishu/client_test.go
go test ./internal/feishu -v
go vet ./internal/feishu
```

Expected: PASS with no network request outside `httptest`.

- [ ] **Step 5: Commit the provider boundary**

```bash
git add backend-service/internal/feishu
git commit -m "feat(auth): add Feishu OAuth client"
```

---

### Task 3: Introduce the One-Time Destructive Authentication Migration

**Files:**
- Create: `backend-service/internal/store/migrations.go`
- Create: `backend-service/internal/store/migrations_integration_test.go`
- Modify: `backend-service/internal/store/postgres.go:59-152`

**Interfaces:**
- Produces:

  ```go
  type migration struct {
      version    string
      statements []string
  }

  const feishuAuthMigrationVersion = "2026072601_feishu_auth"

  func applyPendingMigrations(ctx context.Context, tx *sql.Tx, migrations []migration) error
  ```

- Preserves: `OpenPostgres`, `PostgresStore.Database`, commerce schema, and catalog seeding.
- Creates: `schema_migrations`, final `users`, `user_identities`, and `user_sessions`.

- [ ] **Step 1: Write failing legacy-migration integration tests**

In a unique PostgreSQL schema derived from `TEST_DATABASE_URL`, create the legacy tables and one legacy record:

```go
func isolatedDatabaseURL(t *testing.T) string {
    t.Helper()
    raw := os.Getenv("TEST_DATABASE_URL")
    if raw == "" {
        t.Skip("TEST_DATABASE_URL is not set")
    }
    parsed, err := url.Parse(raw)
    if err != nil {
        t.Fatal(err)
    }
    schema := fmt.Sprintf("auth_test_%d", time.Now().UnixNano())
    admin, err := sql.Open("pgx", raw)
    if err != nil {
        t.Fatal(err)
    }
    t.Cleanup(func() {
        _, _ = admin.Exec(`DROP SCHEMA IF EXISTS "` + schema + `" CASCADE`)
        _ = admin.Close()
    })
    if _, err := admin.Exec(`CREATE SCHEMA "` + schema + `"`); err != nil {
        t.Fatal(err)
    }
    query := parsed.Query()
    query.Set("search_path", schema)
    parsed.RawQuery = query.Encode()
    return parsed.String()
}
```

The schema identifier is generated only from the fixed prefix and `UnixNano`, so quoting it in the setup and cleanup SQL does not accept user input.

Then create:

```go
CREATE TABLE users (
    id TEXT PRIMARY KEY,
    email TEXT NOT NULL UNIQUE,
    display_name TEXT NOT NULL,
    password_hash TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL
);
CREATE TABLE user_sessions (
    token_hash BYTEA PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at TIMESTAMPTZ NOT NULL,
    expires_at TIMESTAMPTZ NOT NULL
);
INSERT INTO users VALUES (
    'user_legacy', 'legacy@example.com', 'Legacy', 'bcrypt',
    CURRENT_TIMESTAMP, CURRENT_TIMESTAMP
);
INSERT INTO user_sessions VALUES (
    decode('0011', 'hex'), 'user_legacy', CURRENT_TIMESTAMP,
    CURRENT_TIMESTAMP + INTERVAL '30 days'
);
```

After `OpenPostgres`, assert:

```go
assertCount(t, db, "users", 0)
assertCount(t, db, "user_sessions", 0)
assertCount(t, db, "schema_migrations", 1)
assertColumnAbsent(t, db, "users", "email")
assertColumnAbsent(t, db, "users", "password_hash")
assertColumnPresent(t, db, "users", "avatar_url")
assertTablePresent(t, db, "user_identities")
```

Insert one Feishu user and identity, close and reopen the store, then assert the user remains and the migration count is still one.

Add:

- a rollback test using a test migration with `CREATE TABLE rollback_marker (...)` followed by `SELECT missing_column FROM missing_table`;
- a concurrency test that calls `OpenPostgres` twice against the same isolated schema and expects both calls to succeed with one migration row.

Also add a non-skipping definition test so the TDD failure is visible without PostgreSQL:

```go
func TestFeishuAuthMigrationDefinition(t *testing.T) {
    if feishuAuthMigration.version != "2026072601_feishu_auth" {
        t.Fatalf("version = %q", feishuAuthMigration.version)
    }
    joined := strings.Join(feishuAuthMigration.statements, "\n")
    required := []string{
        "DELETE FROM user_sessions",
        "DELETE FROM users",
        "DROP COLUMN IF EXISTS email",
        "DROP COLUMN IF EXISTS password_hash",
        "CREATE TABLE IF NOT EXISTS user_identities",
        "UNIQUE (provider, tenant_key, open_id)",
    }
    for _, fragment := range required {
        if !strings.Contains(joined, fragment) {
            t.Fatalf("migration is missing %q", fragment)
        }
    }
}
```

- [ ] **Step 2: Run the migration tests and verify the legacy schema remains unchanged**

Run:

```bash
cd backend-service
TEST_DATABASE_URL="${TEST_DATABASE_URL:-}" go test ./internal/store -run 'TestFeishuAuthMigration|TestMigrationRollback|TestConcurrentMigration' -v
```

Expected: FAIL because `feishuAuthMigration` and versioned migrations do not exist. Without `TEST_DATABASE_URL`, PostgreSQL cases report SKIP after the package-level definition failure is fixed.

- [ ] **Step 3: Implement advisory-locked versioned migrations**

Move the existing `products`, `carts`, `cart_items`, `orders`, and `order_items` statements into `commerceSchemaStatements` without changing their SQL. Remove the legacy `users`, `user_sessions`, `user_sessions_user_id_idx`, and `user_sessions_expires_at_idx` statements from the always-run list; the versioned authentication migration owns all four.

Define the authentication migration exactly in `migrations.go`:

```go
var feishuAuthMigration = migration{
    version: feishuAuthMigrationVersion,
    statements: []string{
        `CREATE TABLE IF NOT EXISTS users (
            id TEXT PRIMARY KEY,
            display_name TEXT NOT NULL,
            avatar_url TEXT NOT NULL DEFAULT '',
            created_at TIMESTAMPTZ NOT NULL,
            updated_at TIMESTAMPTZ NOT NULL
        )`,
        `CREATE TABLE IF NOT EXISTS user_sessions (
            token_hash BYTEA PRIMARY KEY,
            user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            created_at TIMESTAMPTZ NOT NULL,
            expires_at TIMESTAMPTZ NOT NULL
        )`,
        `DELETE FROM user_sessions`,
        `DELETE FROM users`,
        `ALTER TABLE users DROP COLUMN IF EXISTS email`,
        `ALTER TABLE users DROP COLUMN IF EXISTS password_hash`,
        `ALTER TABLE users ADD COLUMN IF NOT EXISTS avatar_url TEXT NOT NULL DEFAULT ''`,
        `CREATE TABLE IF NOT EXISTS user_identities (
            user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            provider TEXT NOT NULL CHECK (provider = 'feishu'),
            tenant_key TEXT NOT NULL,
            open_id TEXT NOT NULL,
            created_at TIMESTAMPTZ NOT NULL,
            updated_at TIMESTAMPTZ NOT NULL,
            UNIQUE (provider, tenant_key, open_id),
            UNIQUE (user_id, provider)
        )`,
        `CREATE INDEX IF NOT EXISTS user_sessions_user_id_idx ON user_sessions(user_id)`,
        `CREATE INDEX IF NOT EXISTS user_sessions_expires_at_idx ON user_sessions(expires_at)`,
    },
}
```

Run all schema work on one `*sql.Conn`:

```go
const migrationAdvisoryLock int64 = 706501841761

conn, err := s.db.Conn(ctx)
if err != nil {
    return err
}
defer conn.Close()
if _, err := conn.ExecContext(ctx, `SELECT pg_advisory_lock($1)`, migrationAdvisoryLock); err != nil {
    return err
}
defer func() {
    _, _ = conn.ExecContext(context.Background(), `SELECT pg_advisory_unlock($1)`, migrationAdvisoryLock)
}()
tx, err := conn.BeginTx(ctx, nil)
```

Inside the transaction:

1. create `schema_migrations(version TEXT PRIMARY KEY, applied_at TIMESTAMPTZ NOT NULL)`;
2. execute every `commerceSchemaStatements` item;
3. call `applyPendingMigrations(ctx, tx, []migration{feishuAuthMigration})`;
4. run the existing catalog seed loop;
5. commit.

`applyPendingMigrations` checks `SELECT EXISTS`, executes every statement in order, and inserts the version only after the last statement succeeds.

- [ ] **Step 4: Run migration and commerce regression tests**

Run:

```bash
cd backend-service
gofmt -w internal/store/postgres.go internal/store/migrations.go internal/store/migrations_integration_test.go
go test ./internal/store -v
```

When a test database is available, also run:

```bash
cd backend-service
TEST_DATABASE_URL="$TEST_DATABASE_URL" go test ./internal/store -run 'TestFeishuAuthMigration|TestMigrationRollback|TestConcurrentMigration|TestPostgresStorePersistsCommerceData' -v
```

Expected: PASS; reopening never deletes the newly inserted Feishu user.

- [ ] **Step 5: Commit the migration**

```bash
git add backend-service/internal/store/postgres.go backend-service/internal/store/migrations.go backend-service/internal/store/migrations_integration_test.go
git commit -m "feat(auth): migrate legacy users to Feishu identities"
```

---

### Task 4: Replace Password Users with Feishu Identities and Seven-Day Sessions

**Files:**
- Rewrite: `backend-service/internal/users/service.go`
- Create: `backend-service/internal/users/service_test.go`
- Rewrite: `backend-service/internal/users/service_integration_test.go`

**Interfaces:**
- Consumes: final auth tables from Task 3 and `feishu.Profile` fields from Task 2.
- Produces:

  ```go
  const SessionLifetime = 168 * time.Hour

  var ErrUnauthenticated = errors.New("unauthenticated")
  var ErrInvalidIdentity = errors.New("invalid Feishu identity")

  type User struct {
      ID          string    `json:"id"`
      DisplayName string    `json:"displayName"`
      AvatarURL   string    `json:"avatarUrl"`
      CreatedAt   time.Time `json:"createdAt"`
      UpdatedAt   time.Time `json:"updatedAt"`
  }

  type FeishuIdentity struct {
      TenantKey  string
      OpenID     string
      DisplayName string
      AvatarURL  string
  }

  func NewService(db *sql.DB) *Service
  func (s *Service) LoginWithFeishu(ctx context.Context, identity FeishuIdentity) (User, string, error)
  func (s *Service) CurrentUser(ctx context.Context, rawToken string) (User, error)
  func (s *Service) Logout(ctx context.Context, rawToken string) error
  ```

- [ ] **Step 1: Write failing deterministic token and integration tests**

Unit-test token generation without PostgreSQL:

```go
func TestNewSessionTokenHashesRawToken(t *testing.T) {
    raw, hash, err := newSessionToken(bytes.NewReader(bytes.Repeat([]byte{0x2a}, 32)))
    if err != nil {
        t.Fatal(err)
    }
    if raw == "" || bytes.Contains(hash, []byte(raw)) {
        t.Fatalf("raw/hash = %q/%x", raw, hash)
    }
    expected := sha256.Sum256([]byte(raw))
    if !bytes.Equal(hash, expected[:]) {
        t.Fatalf("hash = %x, want %x", hash, expected)
    }
}
```

Replace `TestUserLifecycle` with a PostgreSQL-backed test that:

1. logs in `tenant_1/ou_1` as “小明”;
2. confirms only the SHA-256 hash is stored;
3. confirms `expires_at == fixedNow.Add(168*time.Hour)`;
4. resolves `CurrentUser` from the raw token;
5. logs in the same identity as “小红” with a new avatar and receives the same internal user ID;
6. confirms there is one identity and two sessions;
7. logs out the second session and receives `ErrUnauthenticated`;
8. advances the injected clock beyond 168 hours and confirms the first session expires;
9. logs in the same `open_id` under a different tenant and receives a different internal user ID.

- [ ] **Step 2: Run user tests and verify password-service mismatch**

Run:

```bash
cd backend-service
go test ./internal/users -v
```

Expected: FAIL because the current service exposes gRPC password methods and a 30-day bearer session.

- [ ] **Step 3: Implement identity synchronization and session persistence**

Replace protobuf, bcrypt, email, and gRPC status dependencies with domain types and sentinel errors.

At the start of `LoginWithFeishu`, trim `TenantKey`, `OpenID`, and `DisplayName`; return `ErrInvalidIdentity` when any is empty. Keep `AvatarURL` optional so the frontend fallback remains usable.

Before selecting an identity, serialize concurrent first logins for the same provider key:

```go
identityKey := "feishu\x00" + identity.TenantKey + "\x00" + identity.OpenID
if _, err := tx.ExecContext(ctx,
    `SELECT pg_advisory_xact_lock(hashtextextended($1, 0))`, identityKey); err != nil {
    return User{}, "", fmt.Errorf("lock Feishu identity: %w", err)
}
```

Query the identity:

```sql
SELECT u.id, u.display_name, u.avatar_url, u.created_at, u.updated_at
FROM user_identities identity
JOIN users u ON u.id = identity.user_id
WHERE identity.provider = 'feishu'
  AND identity.tenant_key = $1
  AND identity.open_id = $2
FOR UPDATE OF u
```

For a first login, insert a generated `user_<24 hex chars>` and:

```sql
INSERT INTO user_identities
    (user_id, provider, tenant_key, open_id, created_at, updated_at)
VALUES ($1, 'feishu', $2, $3, $4, $4)
```

For a returning login:

```sql
UPDATE users
SET display_name = $2, avatar_url = $3, updated_at = $4
WHERE id = $1
```

Before inserting the new session, delete rows whose `expires_at <= now`. Generate 32 random bytes with `crypto/rand.Reader`, encode with `base64.RawURLEncoding`, hash with SHA-256, and insert `expires_at = now.Add(SessionLifetime)`.

`CurrentUser` rejects an empty token, hashes the raw token, and queries only a session with `expires_at > now`. `Logout` is idempotent and deletes by token hash.

Keep `now func() time.Time` and `random io.Reader` fields on `Service` so same-package tests can set deterministic values.

- [ ] **Step 4: Run user tests**

Run:

```bash
cd backend-service
gofmt -w internal/users/service.go internal/users/service_test.go internal/users/service_integration_test.go
go test ./internal/users -v
```

With PostgreSQL:

```bash
cd backend-service
TEST_DATABASE_URL="$TEST_DATABASE_URL" go test ./internal/users -v
```

Expected: PASS; no test or production source references email, password, bcrypt, protobuf, bearer metadata, or a 30-day lifetime.

- [ ] **Step 5: Commit the identity service**

```bash
git add backend-service/internal/users
git commit -m "feat(auth): persist Feishu users and cookie sessions"
```

---

### Task 5: Add OAuth HTTP Routes, Cookies, and Error Mapping

**Files:**
- Create: `backend-service/internal/auth/handler.go`
- Create: `backend-service/internal/auth/handler_test.go`

**Interfaces:**
- Consumes:

  ```go
  feishu.Provider
  users.FeishuIdentity
  users.User
  users.ErrUnauthenticated
  ```

- Produces:

  ```go
  type IdentityService interface {
      LoginWithFeishu(context.Context, users.FeishuIdentity) (users.User, string, error)
      CurrentUser(context.Context, string) (users.User, error)
      Logout(context.Context, string) error
  }

  func NewHandler(logger *slog.Logger, cfg Config, provider feishu.Provider, identities IdentityService) http.Handler
  ```

- Owns exact routes:

  ```text
  GET  /api/auth/config
  GET  /api/auth/feishu/start
  GET  /api/auth/feishu/callback
  POST /api/auth/logout
  GET  /api/users/me
  ```

- [ ] **Step 1: Write failing HTTP contract tests with fakes**

Create fake provider and identity service types that record inputs. Cover:

```go
func TestConfigReportsEnabledWithoutSecrets(t *testing.T)
func TestDisabledStartReturns503WithoutProviderCall(t *testing.T)
func TestStartSetsStateCookieAndRedirects(t *testing.T)
func TestStartDoesNotHonorReturnTo(t *testing.T)
func TestCallbackRejectsMissingMismatchedAndReplayedState(t *testing.T)
func TestCallbackCreatesSessionCookieAndRedirectsHome(t *testing.T)
func TestCallbackRejectsTenantMismatch(t *testing.T)
func TestCallbackMapsCancellationOnlyAfterValidStateAndMapsProviderFailure(t *testing.T)
func TestCurrentUserRequiresSessionCookie(t *testing.T)
func TestLogoutRequiresSameOriginAndClearsCookie(t *testing.T)
func TestSecureConfigurationSetsSecureCookies(t *testing.T)
func TestAuthenticationErrorsReturnSafeRequestID(t *testing.T)
func TestRemovedCurrentUserMutationsReturn404(t *testing.T)
func TestUnknownAuthRouteReturns404(t *testing.T)
```

The successful callback assertion must check:

```go
if cookie.Name != "fruit_store_session" ||
    !cookie.HttpOnly ||
    cookie.SameSite != http.SameSiteLaxMode ||
    cookie.Path != "/api" ||
    cookie.MaxAge != int((168*time.Hour).Seconds()) {
    t.Fatalf("session cookie = %#v", cookie)
}
```

Also assert that callback redirects contain only the approved stable values and never contain the authorization code, App Secret, provider token, or provider response text.

- [ ] **Step 2: Run handler tests and verify failure**

Run:

```bash
cd backend-service
go test ./internal/auth -run 'TestConfig|TestDisabled|TestStart|TestCallback|TestCurrentUser|TestLogout|TestSecure|TestUnknown' -v
```

Expected: FAIL because `NewHandler` does not exist.

- [ ] **Step 3: Implement exact routing and cookie helpers**

Use constants:

```go
const (
    stateCookieName   = "fruit_store_feishu_state"
    sessionCookieName = "fruit_store_session"
    stateLifetime     = 10 * time.Minute
)
```

The handler stores `now func() time.Time` and `random io.Reader` for deterministic tests. Generate state through the same 32-byte base64url helper pattern used for sessions. At the start of every request, generate a separate 16-byte base64url request ID, set it as `X-Request-ID`, and include it in authentication error logs. Do not accept a client-supplied request ID as the authoritative log identifier.

Route by exact method and path. Return JSON errors shaped as:

```go
type publicError struct {
    Code    string `json:"code"`
    Message string `json:"message"`
}
```

For login start:

```go
http.SetCookie(w, &http.Cookie{
    Name: stateCookieName, Value: state, Path: callbackPath,
    HttpOnly: true, Secure: h.config.CookieSecure,
    SameSite: http.SameSiteLaxMode,
    MaxAge: int(stateLifetime.Seconds()),
    Expires: h.now().Add(stateLifetime),
})
http.Redirect(w, r, h.provider.AuthorizationURL(state), http.StatusFound)
```

For callback:

1. clear the state cookie on every exit;
2. require one state cookie and one query state for both success and provider-error callbacks;
3. compare states with `subtle.ConstantTimeCompare`;
4. after successful state validation, map `error=access_denied` to `cancelled` and any other non-empty provider error to `provider_unavailable`;
5. require one non-empty authorization code when no provider error exists;
6. call `provider.Authenticate` exactly once;
7. compare `profile.TenantKey` to `ExpectedTenantKey`;
8. call `LoginWithFeishu`;
9. set the seven-day session cookie;
10. redirect to `/`.

Use only:

```go
func redirectAuthError(w http.ResponseWriter, r *http.Request, code string) {
    target := "/?auth_error=" + url.QueryEscape(code)
    http.Redirect(w, r, target, http.StatusFound)
}
```

For logout, require `r.Header.Get("Origin") == cfg.PublicOrigin`, attempt server-side deletion, and clear the cookie using the same name/path with `MaxAge: -1`. Missing or expired sessions still return `204`.

Map `users.ErrUnauthenticated` to `401`; log other database failures with request ID, method, and path only, then return a generic `500`. The response header lets an operator correlate the browser failure without exposing database or provider details.

- [ ] **Step 4: Run the complete auth package tests**

Run:

```bash
cd backend-service
gofmt -w internal/auth/handler.go internal/auth/handler_test.go
go test ./internal/auth -v
go vet ./internal/auth
```

Expected: PASS, including state replay, tenant mismatch, Origin rejection, and cookie attributes.

- [ ] **Step 5: Commit the HTTP authentication layer**

```bash
git add backend-service/internal/auth/handler.go backend-service/internal/auth/handler_test.go
git commit -m "feat(auth): add Feishu login HTTP flow"
```

---

### Task 6: Wire the Server and Remove the Password gRPC Stack

**Files:**
- Modify: `backend-service/cmd/server/main.go`
- Create: `backend-service/cmd/server/main_test.go`
- Modify: `backend-service/go.mod`
- Modify: `backend-service/go.sum`
- Modify: `backend-service/Dockerfile`
- Modify: `backend-service/Makefile`
- Delete: `backend-service/proto/user/v1/user.proto`
- Delete: `backend-service/gen/user/v1/user.pb.go`
- Delete: `backend-service/gen/user/v1/user.pb.gw.go`
- Delete: `backend-service/gen/user/v1/user_grpc.pb.go`
- Delete: `backend-service/buf.yaml`
- Delete: `backend-service/buf.lock`
- Delete: `backend-service/buf.gen.yaml`

**Interfaces:**
- Consumes: `auth.LoadConfig`, `feishu.NewClient`, `feishu.ProductionEndpoints`, `users.NewService`, and `auth.NewHandler`.
- Produces:

  ```go
  func newApplicationHandler(commerceHandler, authenticationHandler http.Handler) http.Handler
  ```

- [ ] **Step 1: Write failing application-router tests**

Add `main_test.go`:

```go
func TestApplicationRouterOwnsOnlyNewAuthenticationRoutes(t *testing.T) {
    commerce := markerHandler("commerce")
    authentication := markerHandler("auth")
    handler := newApplicationHandler(commerce, authentication)

    cases := []struct {
        path string
        want string
    }{
        {"/api/auth/config", "auth"},
        {"/api/auth/feishu/start", "auth"},
        {"/api/auth/feishu/callback", "auth"},
        {"/api/auth/logout", "auth"},
        {"/api/users/me", "auth"},
        {"/api/users/login", "commerce"},
        {"/api/users/register", "commerce"},
        {"/api/products", "commerce"},
    }
    for _, tt := range cases {
        req := httptest.NewRequest(http.MethodGet, tt.path, nil)
        res := httptest.NewRecorder()
        handler.ServeHTTP(res, req)
        if strings.TrimSpace(res.Body.String()) != tt.want {
            t.Fatalf("%s routed to %q, want %q", tt.path, res.Body.String(), tt.want)
        }
    }
}
```

Add a second test with the real commerce handler and a minimal auth stub:

```go
func TestApplicationRouterLeavesRemovedPasswordRoutesNotFound(t *testing.T) {
    logger := slog.New(slog.NewTextHandler(io.Discard, nil))
    handler := newApplicationHandler(
        httpapi.NewHandler(logger, store.New()),
        http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
            http.NotFound(w, r)
        }),
    )
    for _, path := range []string{"/api/users/register", "/api/users/login"} {
        req := httptest.NewRequest(http.MethodPost, path, nil)
        res := httptest.NewRecorder()
        handler.ServeHTTP(res, req)
        if res.Code != http.StatusNotFound {
            t.Fatalf("%s status = %d, want 404", path, res.Code)
        }
    }
}
```

- [ ] **Step 2: Run the server test and verify failure**

Run:

```bash
cd backend-service
go test ./cmd/server -run TestApplicationRouter -v
```

Expected: FAIL because `newApplicationHandler` is undefined.

- [ ] **Step 3: Replace gRPC startup with direct HTTP wiring**

Implement:

```go
func newApplicationHandler(commerceHandler, authenticationHandler http.Handler) http.Handler {
    mux := http.NewServeMux()
    mux.Handle("/api/auth/", authenticationHandler)
    mux.Handle("/api/users/me", authenticationHandler)
    mux.Handle("/", commerceHandler)
    return mux
}
```

At startup:

```go
authConfig, err := auth.LoadConfig(os.Getenv)
if err != nil {
    logger.Error("authentication configuration invalid", "error", err)
    os.Exit(1)
}

identityService := users.NewService(commerce.Database())
var provider feishu.Provider
if authConfig.Enabled {
    provider = feishu.NewClient(
        authConfig.AppID,
        authConfig.AppSecret,
        authConfig.RedirectURI,
        &http.Client{Timeout: 10 * time.Second},
        feishu.ProductionEndpoints(),
    )
}
authenticationHandler := auth.NewHandler(logger, authConfig, provider, identityService)
handler := newApplicationHandler(httpapi.NewHandler(logger, commerce), authenticationHandler)
```

Delete the loopback gRPC listener, server, gateway, Authorization matcher, protobuf registration, gRPC shutdown, and related imports. Keep the existing HTTP server timeouts and graceful shutdown.

- [ ] **Step 4: Remove obsolete generated/proto tooling and dependencies**

Run:

```bash
git rm backend-service/proto/user/v1/user.proto
git rm backend-service/gen/user/v1/user.pb.go
git rm backend-service/gen/user/v1/user.pb.gw.go
git rm backend-service/gen/user/v1/user_grpc.pb.go
git rm backend-service/buf.yaml backend-service/buf.lock backend-service/buf.gen.yaml
cd backend-service
go mod tidy
```

In `backend-service/Dockerfile`, remove:

```dockerfile
COPY gen ./gen
```

In `backend-service/Makefile`:

- remove `generate` from `.PHONY`;
- remove the `generate` target;
- remove `buf lint` from `lint`;
- leave `go test`, `gofmt`, `go vet`, Helm lint, and Helm template checks intact.

- [ ] **Step 5: Run backend regression and dead-code checks**

Run:

```bash
cd backend-service
gofmt -w cmd/server/main.go cmd/server/main_test.go
go test ./...
go vet ./...
test -z "$(gofmt -l .)"
cd ..
! rg -n 'RegisterRequest|LoginRequest|UpdateUserRequest|DeleteUserRequest|bcrypt|grpcgateway|Authorization: Bearer' backend-service
```

Expected: all commands pass; `go list ./...` contains no generated `user/v1` package.

- [ ] **Step 6: Commit server wiring and obsolete-stack removal**

```bash
git add backend-service
git commit -m "refactor(auth): remove local password gRPC API"
```

---

### Task 7: Replace the React Account UI and Browser Token Handling

**Files:**
- Modify: `dashboard-ui/src/api.js`
- Modify: `dashboard-ui/src/api.test.js`
- Modify: `dashboard-ui/src/setupTests.js`
- Rewrite: `dashboard-ui/src/components/AccountPanel.jsx`
- Rewrite: `dashboard-ui/src/components/AccountPanel.test.jsx`
- Modify: `dashboard-ui/src/App.test.jsx`
- Modify: `dashboard-ui/src/styles.css:254-361`

**Interfaces:**
- Consumes backend JSON:

  ```js
  { feishuLoginEnabled: boolean }
  { id, displayName, avatarUrl, createdAt, updatedAt }
  ```

- Produces:

  ```js
  export const loadAuthConfig = () => apiClient.get('/api/auth/config')
  export const loadCurrentUser = () => apiClient.get('/api/users/me')
  export const logoutUser = () => apiClient.post('/api/auth/logout')
  ```

- `AccountPanel` accepts an injectable `navigate` function for component tests:

  ```js
  export default function AccountPanel({
    navigate = (url) => window.location.assign(url),
  })
  ```

- [ ] **Step 1: Rewrite API tests for cookie transport**

Update `api.test.js` imports and add:

```js
it('uses cookie credentials for authentication endpoints', async () => {
  const fetchMock = vi.fn()
    .mockResolvedValueOnce(jsonResponse({ feishuLoginEnabled: true }))
    .mockResolvedValueOnce(jsonResponse({
      id: 'user_1', displayName: '小明', avatarUrl: '',
    }))
    .mockResolvedValueOnce({ ok: true, status: 204, json: async () => { throw new Error('empty') } })
  vi.stubGlobal('fetch', fetchMock)

  await loadAuthConfig()
  await loadCurrentUser()
  await logoutUser()

  expect(fetchMock).toHaveBeenNthCalledWith(1, '/api/auth/config',
    expect.objectContaining({ credentials: 'include' }))
  expect(fetchMock).toHaveBeenNthCalledWith(2, '/api/users/me',
    expect.objectContaining({ credentials: 'include' }))
  expect(fetchMock).toHaveBeenNthCalledWith(3, '/api/auth/logout',
    expect.objectContaining({ method: 'POST', credentials: 'include' }))
  expect(fetchMock.mock.calls.flatMap(([, options]) => Object.keys(options.headers || {})))
    .not.toContain('Authorization')
})
```

Remove tests and imports for session-token storage, registration, login, update, and deletion.

- [ ] **Step 2: Rewrite account-panel tests before implementation**

Cover these visible contracts:

```jsx
it('shows a neutral loading state without password controls')
it('shows the configured Feishu button and performs full-page navigation')
it('shows a disabled unconfigured state')
it('shows the configuration-check failure message')
it('renders current Feishu name and avatar without email or edit controls')
it('falls back to the display-name initial after avatar failure')
it('posts logout and returns to signed-out state')
it.each([
  ['cancelled', '已取消飞书授权。'],
  ['state_invalid', '登录请求已过期，请重新登录。'],
  ['provider_unavailable', '暂时无法连接飞书，请稍后重试。'],
  ['tenant_mismatch', '当前飞书账号不属于允许登录的企业。'],
])('maps %s and removes it from the URL')
```

For the navigation test:

```jsx
const navigate = vi.fn()
render(<AccountPanel navigate={navigate} />)
await user.click(await screen.findByRole('button', { name: '使用飞书登录' }))
expect(navigate).toHaveBeenCalledWith('/api/auth/feishu/start')
```

- [ ] **Step 3: Run focused frontend tests and verify failure**

Run:

```bash
cd dashboard-ui
npm test -- --run src/api.test.js src/components/AccountPanel.test.jsx
```

Expected: FAIL because the old localStorage/password API and UI remain.

- [ ] **Step 4: Change Axios and the test adapter to cookies**

In `api.js`:

```js
export const apiClient = axios.create({
  timeout: 10_000,
  withCredentials: true,
})
```

Delete `SESSION_STORAGE_KEY`, the request interceptor, token save/clear/query helpers, and obsolete user mutation calls. Keep the response interceptor and commerce calls.

In `setupTests.js`, remove Authorization from the header allowlist and preserve the Axios credential setting:

```js
const options = {
  headers,
  signal: config.signal,
  ...(config.withCredentials ? { credentials: 'include' } : {}),
}
```

- [ ] **Step 5: Implement the Feishu account states**

Replace `AccountPanel.jsx` with focused state:

```jsx
const AUTH_ERRORS = {
  cancelled: '已取消飞书授权。',
  state_invalid: '登录请求已过期，请重新登录。',
  provider_unavailable: '暂时无法连接飞书，请稍后重试。',
  tenant_mismatch: '当前飞书账号不属于允许登录的企业。',
}
```

Consume and remove the callback error:

```js
function consumeAuthError() {
  const url = new URL(window.location.href)
  const message = AUTH_ERRORS[url.searchParams.get('auth_error')] || ''
  if (url.searchParams.has('auth_error')) {
    url.searchParams.delete('auth_error')
    window.history.replaceState({}, '', `${url.pathname}${url.search}${url.hash}`)
  }
  return message
}
```

On mount, settle both requests:

```js
const [configResult, userResult] = await Promise.allSettled([
  loadAuthConfig(),
  loadCurrentUser(),
])
if (!active) return
if (configResult.status === 'fulfilled') {
  setLoginEnabled(configResult.value.feishuLoginEnabled)
} else {
  setConfigError('暂时无法检查登录配置，请稍后重试')
}
if (userResult.status === 'fulfilled') {
  setUser(userResult.value)
} else if (userResult.reason?.status !== 401) {
  setSessionError('暂时无法检查登录状态，请稍后重试')
}
setLoading(false)
```

Render:

- `正在检查登录状态…` while loading;
- signed-in avatar, display name, and `退出登录`;
- configured `使用飞书登录`;
- disabled `使用飞书登录` plus `飞书登录尚未配置`;
- the stable callback/config/session error in `role="alert"`.

On logout, call `logoutUser`; clear the user on success or an API `401`. Keep the user and show a retryable message for a network or `5xx` failure.

Use component-local `avatarFailed` state and render a `.account-avatar-fallback` containing the first Unicode character of `displayName` when the image errors or `avatarUrl` is empty.

- [ ] **Step 6: Isolate store tests and replace obsolete CSS**

At the top of `App.test.jsx`, mock the independently tested account panel:

```js
vi.mock('./components/AccountPanel.jsx', () => ({
  default: () => <div data-testid="account-panel" />,
}))
```

In `styles.css`, remove `.account-dialog-*`, `.account-form`, `.password-fields`, `.account-actions`, and `.danger-button`. Add:

```css
.account-identity {
  display: flex;
  align-items: center;
  gap: 9px;
  font-weight: 850;
}

.account-avatar,
.account-avatar-fallback {
  display: inline-grid;
  width: 38px;
  height: 38px;
  overflow: hidden;
  place-items: center;
  border: 2px solid var(--ink);
  border-radius: 50%;
  background: var(--surface);
  object-fit: cover;
}

.account-status {
  max-width: 280px;
  margin: 0;
  font-size: .85rem;
}
```

Retain the existing small-screen account-panel layout.

- [ ] **Step 7: Run frontend test, lint, and build**

Run:

```bash
cd dashboard-ui
npm test -- --run
npm run lint
npm run build
```

Expected: all tests pass; no rendered test contains labels for 邮箱、密码、注册、保存修改、删除账号.

- [ ] **Step 8: Commit the frontend switch**

```bash
git add dashboard-ui/src/api.js dashboard-ui/src/api.test.js dashboard-ui/src/setupTests.js
git add dashboard-ui/src/components/AccountPanel.jsx dashboard-ui/src/components/AccountPanel.test.jsx
git add dashboard-ui/src/App.test.jsx dashboard-ui/src/styles.css
git commit -m "feat(ui): replace local login with Feishu"
```

---

### Task 8: Add Disabled-by-Default Helm Configuration and Secret Contracts

**Files:**
- Modify: `backend-service/charts/backend-service/values.yaml`
- Modify: `backend-service/charts/backend-service/templates/deployment.yaml`
- Modify: `backend-service/Makefile`
- Modify: `Makefile`
- Create: `tests/backend-auth-chart.sh`
- Modify: `tests/makefile-contracts.sh`
- Create: `.env.example`

**Interfaces:**
- Chart values:

  ```yaml
  feishu:
    enabled: false
    redirectURI: ""
    cookieSecure: false
    secret:
      name: ""
      appIDKey: FEISHU_APP_ID
      appSecretKey: FEISHU_APP_SECRET
      tenantKeyKey: FEISHU_EXPECTED_TENANT_KEY
  ```

- Backend Make interface:

  ```make
  HELM_ARGS ?=
  ```

- Root Make interface:

  ```make
  BACKEND_HELM_ARGS ?=
  ```

- [ ] **Step 1: Write the failing rendered-chart contract**

Create executable `tests/backend-auth-chart.sh`:

```bash
#!/usr/bin/env bash
set -euo pipefail
root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
chart="$root/backend-service/charts/backend-service"

disabled="$(helm template backend-service "$chart" --namespace default)"
if grep -q 'FEISHU_' <<<"$disabled"; then
  echo "disabled chart must not inject Feishu environment variables" >&2
  exit 1
fi

if helm template backend-service "$chart" --namespace default \
  --set feishu.enabled=true >/dev/null 2>&1; then
  echo "enabled chart must require redirect URI and Secret name" >&2
  exit 1
fi

enabled="$(helm template backend-service "$chart" --namespace default \
  --set feishu.enabled=true \
  --set feishu.redirectURI=http://127.0.0.1:8080/api/auth/feishu/callback \
  --set feishu.cookieSecure=false \
  --set feishu.secret.name=backend-service-feishu)"

grep -q 'name: FEISHU_APP_ID' <<<"$enabled"
grep -q 'name: FEISHU_APP_SECRET' <<<"$enabled"
grep -q 'name: FEISHU_EXPECTED_TENANT_KEY' <<<"$enabled"
grep -q 'name: backend-service-feishu' <<<"$enabled"
grep -q 'key: FEISHU_APP_SECRET' <<<"$enabled"
grep -q 'name: FEISHU_REDIRECT_URI' <<<"$enabled"
grep -q 'http://127.0.0.1:8080/api/auth/feishu/callback' <<<"$enabled"
grep -q 'name: AUTH_COOKIE_SECURE' <<<"$enabled"

if grep -q 'app-secret-value' <<<"$enabled"; then
  echo "rendered chart contains a secret value" >&2
  exit 1
fi
```

Add `bash tests/backend-auth-chart.sh` to root `make test`.

- [ ] **Step 2: Run the chart test and verify failure**

Run:

```bash
bash tests/backend-auth-chart.sh
```

Expected: FAIL because the chart has no Feishu values or environment variables.

- [ ] **Step 3: Add conditional Secret-backed environment variables**

Add the exact `feishu` value tree above to `values.yaml`.

Inside the container `env` list:

```yaml
{{- if .Values.feishu.enabled }}
{{- $secretName := required "feishu.secret.name is required when Feishu login is enabled" .Values.feishu.secret.name }}
{{- $redirectURI := required "feishu.redirectURI is required when Feishu login is enabled" .Values.feishu.redirectURI }}
- name: FEISHU_APP_ID
  valueFrom:
    secretKeyRef:
      name: {{ $secretName }}
      key: {{ .Values.feishu.secret.appIDKey }}
- name: FEISHU_APP_SECRET
  valueFrom:
    secretKeyRef:
      name: {{ $secretName }}
      key: {{ .Values.feishu.secret.appSecretKey }}
- name: FEISHU_EXPECTED_TENANT_KEY
  valueFrom:
    secretKeyRef:
      name: {{ $secretName }}
      key: {{ .Values.feishu.secret.tenantKeyKey }}
- name: FEISHU_REDIRECT_URI
  value: {{ $redirectURI | quote }}
- name: AUTH_COOKIE_SECURE
  value: {{ .Values.feishu.cookieSecure | quote }}
{{- end }}
```

Do not create a Secret template. Deployment only references a user-created Secret.

Create `.env.example`:

```dotenv
FEISHU_APP_ID=
FEISHU_APP_SECRET=
FEISHU_EXPECTED_TENANT_KEY=
```

- [ ] **Step 4: Preserve optional Helm arguments through Make**

In `backend-service/Makefile`:

```make
HELM_ARGS ?=

deploy: check-context check-image
	helm upgrade --install $(RELEASE) $(CHART) --namespace default $(HELM_ARGS) --wait --atomic --timeout 5m
```

In the root `Makefile`:

```make
BACKEND_HELM_ARGS ?=

deploy:
	$(MAKE) -C postgresql deploy
	$(MAKE) -C backend-service deploy HELM_ARGS="$(BACKEND_HELM_ARGS)"
```

Extend `tests/makefile-contracts.sh` to assert the backend deploy line contains `HELM_ARGS="$(BACKEND_HELM_ARGS)"`.

- [ ] **Step 5: Run chart and Make contracts**

Run:

```bash
chmod +x tests/backend-auth-chart.sh
bash tests/backend-auth-chart.sh
bash tests/makefile-contracts.sh
helm lint backend-service/charts/backend-service
helm template backend-service backend-service/charts/backend-service --namespace default >/dev/null
```

Expected: PASS; the default manifest has no Feishu variables and the enabled manifest uses only Secret references for credentials and tenant key.

- [ ] **Step 6: Commit deployment configuration**

```bash
git add .env.example Makefile backend-service/Makefile
git add backend-service/charts/backend-service/values.yaml
git add backend-service/charts/backend-service/templates/deployment.yaml
git add tests/backend-auth-chart.sh tests/makefile-contracts.sh
git commit -m "feat(auth): configure Feishu credentials in Helm"
```

---

### Task 9: Document Setup, Canonical Origin, Migration, and Acceptance

**Files:**
- Modify: `README.md`
- Modify: `Makefile`
- Modify: `tests/makefile-contracts.sh`
- Modify: `tests/store-api-e2e.sh`

**Interfaces:**
- Default unauthenticated deployment must return:

  ```json
  {"feishuLoginEnabled":false}
  ```

- Default `GET /api/auth/feishu/start` must return HTTP `503`.
- Store smoke traffic uses `BASE_URL=http://127.0.0.1:8080` by default.

- [ ] **Step 1: Add failing canonical-origin and disabled-auth smoke assertions**

In `tests/store-api-e2e.sh`, change:

```bash
base_url="${BASE_URL:-http://127.0.0.1:8080}"
```

Before the commerce workflow, add:

```bash
curl -fsS "$base_url/api/auth/config" >"$work_dir/auth-config.json"
grep -q '"feishuLoginEnabled":false' "$work_dir/auth-config.json"

start_status="$(curl -sS -o "$work_dir/auth-start.json" -w '%{http_code}' \
  "$base_url/api/auth/feishu/start")"
test "$start_status" = "503"
grep -q '"code":"FEISHU_LOGIN_DISABLED"' "$work_dir/auth-start.json"
```

Change both root Makefile verification URLs and the matching Makefile-contract expectations from `localhost:8080` to `127.0.0.1:8080`.

- [ ] **Step 2: Run static contracts**

Run:

```bash
bash tests/makefile-contracts.sh
rg -n 'localhost:8080' Makefile tests README.md
```

Expected before README changes: the contract test passes after its paired edit, while `rg` still finds the old README access and authentication instructions.

- [ ] **Step 3: Rewrite README authentication and deployment sections**

The README must state:

1. all old password users and sessions are deleted on the first upgraded backend start;
2. the store must be opened at `http://127.0.0.1:8080`;
3. a personal Feishu account may create or join a test enterprise, then create an enterprise custom application; the test version permits the loopback HTTP callback and does not require a public domain;
4. configure the exact callback `http://127.0.0.1:8080/api/auth/feishu/callback`;
5. request only `auth:user.id:read` and `user_profile`;
6. restrict application availability to the intended test users;
7. collect App ID, App Secret, and expected tenant key;
8. never send the App Secret in chat or commit it;
9. default deployment is healthy but displays `飞书登录尚未配置`;
10. existing local sessions can remain valid for at most 168 hours after a member is removed from Feishu;
11. display name and avatar are snapshots refreshed on the next successful login;
12. this iteration supports one Feishu App ID and one tenant only.

Include the official links:

```markdown
- [Feishu web application OAuth guide](https://open.feishu.cn/document/sso/web-application-end-user-consent/guide)
- [Feishu test-enterprise application setup](https://open.feishu.cn/document/home/quick-start-of-personnel-and-attendance-management-system/step-1-create-and-configure-an-application)
```

Document secure local Secret creation without placing the secret on a committed command line:

```bash
cp .env.example .env.feishu
chmod 600 .env.feishu
# Edit .env.feishu locally and keep it untracked.
kubectl create secret generic backend-service-feishu \
  --namespace default \
  --from-env-file=.env.feishu \
  --dry-run=client -o yaml | kubectl apply -f -
```

Document local deployment:

```bash
make deploy BACKEND_HELM_ARGS='--set feishu.enabled=true --set-string feishu.redirectURI=http://127.0.0.1:8080/api/auth/feishu/callback --set feishu.cookieSecure=false --set feishu.secret.name=backend-service-feishu'
```

Document production rules:

- HTTPS callback;
- `feishu.cookieSecure=true`;
- provider redirect must exactly match;
- Secret rotation may update App Secret without changing App ID;
- changing App ID requires an identity migration because `open_id` is app-scoped.

Replace browser acceptance step 2 with:

1. configured user signs in through Feishu;
2. name and avatar appear;
3. refresh preserves the cookie session;
4. logout invalidates it;
5. cancellation and disallowed-tenant errors are friendly;
6. browser storage, URL, console, network response, and server logs contain no provider or session token.

Update the existing “no external image requests” assertion: the authenticated account may load only the avatar URL returned by Feishu; the catalog must continue making no external image requests.

- [ ] **Step 4: Run documentation and obsolete-contract scans**

Run:

```bash
! rg -n 'localhost:8080|/api/users/register|/api/users/login|PATCH /api/users/me|DELETE /api/users/me|Authorization: Bearer|bcrypt|session tokens in `localStorage`' README.md Makefile tests
rg -n '127.0.0.1:8080|auth:user.id:read|user_profile|backend-service-feishu|168 hours|168 小时' README.md
```

Expected: the first scan has no match; the second finds every required setup and security concept.

- [ ] **Step 5: Run the complete repository verification**

Run:

```bash
make test
make lint
git diff --check
```

If `TEST_DATABASE_URL` is available, also run:

```bash
cd backend-service
TEST_DATABASE_URL="$TEST_DATABASE_URL" go test ./internal/store ./internal/users -v
```

After a real Feishu test application is configured and the cluster is deployed:

```bash
make port-forward
```

Then complete the README browser acceptance at desktop and mobile widths. Confirm the callback returns to `/`, `/api/users/me` returns the direct user object, logout clears the cookie, and DevTools Application storage contains no authentication `localStorage` key.

- [ ] **Step 6: Commit documentation and end-to-end contracts**

```bash
git add README.md Makefile tests/makefile-contracts.sh tests/store-api-e2e.sh
git commit -m "docs(auth): add Feishu setup and acceptance guide"
```

---

## Final Verification Checklist

- [ ] `go test ./...` passes in `backend-service`.
- [ ] PostgreSQL migration tests pass with `TEST_DATABASE_URL`.
- [ ] `go vet ./...` and `gofmt -l .` are clean in `backend-service`.
- [ ] `npm test -- --run`, `npm run lint`, and `npm run build` pass in `dashboard-ui`.
- [ ] `bash tests/backend-auth-chart.sh` passes.
- [ ] `bash tests/makefile-contracts.sh` passes.
- [ ] `helm lint` and default `helm template` pass for the backend chart.
- [ ] Default `/api/auth/config` reports disabled and start returns `503`.
- [ ] Legacy auth routes return `404`.
- [ ] No tracked source contains a real App Secret, provider token, session token, or `.env.feishu`.
- [ ] No browser authentication code reads or writes `localStorage` or sends Authorization.
- [ ] No backend source references bcrypt, password request types, the old gRPC gateway, or a 30-day session.
- [ ] Real Feishu test-enterprise login, callback, refresh, avatar, logout, cancellation, and tenant rejection pass manually.
- [ ] The accepted seven-day offboarding window is documented.
