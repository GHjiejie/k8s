# Feishu Login Design

**Date:** 2026-07-26

**Status:** Approved design

**Target environment:** Local OrbStack Kubernetes behind Higress, opened at `http://127.0.0.1:8080`

## 1. Context

The fruit store currently provides local email-and-password registration, login, profile editing, password changes, account deletion, and opaque bearer sessions stored in browser `localStorage`. The Go backend stores email addresses and bcrypt password hashes in PostgreSQL.

This design replaces that authentication model with browser-based Feishu OAuth for members of one Feishu enterprise or test enterprise. Feishu becomes the source of truth for the user's display name and avatar. The application continues to create an internal user identifier so business data does not depend directly on a provider-specific identifier.

The developer does not yet have a Feishu application or test enterprise. The implementation must therefore:

- include a concrete Feishu console setup guide;
- remain securely disabled when no Feishu configuration exists;
- support deterministic automated tests through an in-process fake Feishu server;
- never require real provider credentials in automated tests.

This design supersedes the password-authentication assumptions for `identity-service` in `2026-07-26-alipay-wallet-microservices-design.md`. If that service is extracted later, it owns Feishu identities and local sessions rather than password hashes.

## 2. Goals

1. Replace local registration and password login with a single “使用飞书登录” browser flow.
2. Allow only members of the configured Feishu enterprise or test enterprise.
3. Keep the App Secret, authorization code, and provider tokens out of the browser.
4. Use an opaque, fixed seven-day local session in an HttpOnly cookie.
5. Synchronize the user's Feishu name and avatar on every successful login.
6. Store only the minimum provider identity data required for stable account mapping.
7. Work locally through Higress without a public domain.
8. Provide secure behavior when Feishu is unconfigured or partially configured.
9. Remove obsolete password, profile-editing, and self-service account-deletion paths.
10. Test the complete callback flow without external network access.

## 3. Non-Goals

- Supporting arbitrary personal Feishu users outside the configured enterprise.
- Publishing a Feishu Marketplace application or supporting multiple customer tenants.
- Feishu in-app automatic login from the workbench.
- Keeping local password login as a fallback.
- Importing or linking legacy users by email.
- Reading email addresses, phone numbers, departments, or the broader Feishu directory.
- Persisting Feishu access tokens or refresh tokens.
- Requesting `offline_access`.
- Letting users edit their Feishu-managed name or avatar locally.
- Letting users delete their account from the fruit store.
- Implementing immediate employee-offboarding revocation through Feishu events in this iteration.
- Providing a development bypass login button.

## 4. Selected Approach

The Go backend directly implements the Feishu OAuth browser flow.

The React frontend performs a full-page navigation to the backend. The backend generates and validates OAuth state, exchanges the authorization code, fetches the user's basic profile, maps the Feishu identity to an internal user, and creates the local session.

This approach was selected over:

1. exchanging the code in React, which would expose more authentication state to the browser and make secret handling unsafe; and
2. introducing Keycloak or Logto as an identity broker, which would add an unnecessary deployment and operational layer for one provider.

## 5. Architecture

### 5.1 Browser and Entry Layer

- Higress remains the only browser entry point.
- Existing `/api` routing sends the new authentication endpoints to `backend-service`.
- The local application origin is standardized as `http://127.0.0.1:8080`.
- `localhost` must not be mixed with `127.0.0.1`, because OAuth cookies are host-scoped.
- The browser never receives the App Secret, Feishu access token, refresh token, or raw provider response.

### 5.2 Backend Components

Add an `internal/feishu` provider client with responsibilities to:

- construct the authorization URL;
- exchange a one-time authorization code;
- request the authenticated user's basic profile;
- normalize provider errors without leaking secrets.

Add an `internal/auth` HTTP layer with responsibilities to:

- report whether Feishu login is enabled;
- create and validate OAuth state;
- handle start, callback, current-user, and logout routes;
- synchronize local users and Feishu identities;
- create, authenticate, revoke, and expire local sessions;
- set and clear authentication cookies.

The provider client must be expressed behind an interface so tests can use an `httptest` server. Test endpoints are injected into the client constructor; provider base URLs are not exposed as unrestricted production environment variables.

Browser authentication routes and `GET /api/users/me` are served by the dedicated HTTP layer. The old gRPC registration, password login, profile update, and account deletion methods are removed. The user repository and service remain reusable if authentication later moves into a separate `identity-service`.

### 5.3 Successful Login Sequence

1. React requests `GET /api/auth/config`.
2. React sends the browser to `GET /api/auth/feishu/start`.
3. The backend generates a high-entropy state value.
4. The backend stores state in a short-lived HttpOnly cookie and redirects to Feishu.
5. Feishu redirects to `GET /api/auth/feishu/callback` with a one-time code and state.
6. The backend validates state and clears the state cookie.
7. The backend exchanges the code and requests only the authenticated user's basic identity.
8. The backend validates that the returned tenant matches the configured tenant.
9. In one database transaction, the backend creates or finds the Feishu identity and synchronizes the internal user's name and avatar.
10. The backend creates a random seven-day local session and stores only its hash.
11. The backend writes the raw session token to an HttpOnly cookie.
12. The backend redirects to `/`.
13. React requests `GET /api/users/me` and renders the authenticated account panel.

There is no dynamic `return_to` parameter. A successful callback always returns to the same-origin root page.

## 6. HTTP API

### 6.1 Authentication Configuration

`GET /api/auth/config`

Always returns `200 OK` when the backend is healthy:

```json
{
  "feishuLoginEnabled": true
}
```

The response contains no application identifier, tenant identifier, secret, provider endpoint, or diagnostic configuration value.

### 6.2 Start Login

`GET /api/auth/feishu/start`

When enabled:

- creates a new OAuth state value;
- sets the state cookie;
- returns a redirect to Feishu's authorization endpoint.

When disabled, it returns `503 Service Unavailable` with a stable public error code. It never constructs a partial authorization URL.

### 6.3 Callback

`GET /api/auth/feishu/callback`

On success, it sets the local session cookie and redirects to `/`.

On a user-facing failure, it clears the state cookie and redirects to one of:

```text
/?auth_error=cancelled
/?auth_error=state_invalid
/?auth_error=provider_unavailable
/?auth_error=tenant_mismatch
```

Provider error descriptions, authorization codes, tokens, and stack traces are never placed in the URL.

### 6.4 Current User

`GET /api/users/me`

Returns `401 Unauthorized` when there is no valid local session.

The authenticated response is:

```json
{
  "id": "internal-user-id",
  "displayName": "Feishu display name",
  "avatarUrl": "https://...",
  "createdAt": "2026-07-26T00:00:00Z",
  "updatedAt": "2026-07-26T00:00:00Z"
}
```

Email is not part of the user contract.

### 6.5 Logout

`POST /api/auth/logout`

Logout is idempotent:

- deletes the matching session record when one exists;
- clears the session cookie even if the server-side session is already absent or expired;
- returns `204 No Content`.

### 6.6 Removed APIs

The following routes are removed and return `404 Not Found`:

```text
POST   /api/users/register
POST   /api/users/login
PATCH  /api/users/me
DELETE /api/users/me
```

No compatibility shim, password fallback, or development bypass remains.

## 7. Data Model

### 7.1 Users

```text
users
- id                primary key
- display_name      not null
- avatar_url        not null, default empty string
- created_at        not null
- updated_at        not null
```

The internal user ID is provider-neutral and remains the identifier referenced by business data.

### 7.2 External Identities

```text
user_identities
- user_id           foreign key to users(id), on delete cascade
- provider          not null, currently "feishu"
- tenant_key        not null
- open_id           not null
- created_at        not null
- updated_at        not null
```

Constraints:

- unique `(provider, tenant_key, open_id)`;
- unique `(user_id, provider)`.

`open_id` is sufficient for this single Feishu application. `tenant_key` prevents cross-tenant collisions and supports explicit tenant validation. Email, phone, employee number, union ID, directory data, access tokens, and refresh tokens are not stored.

Changing to a different Feishu App ID may change the application's `open_id` namespace. Such a change requires an explicit identity migration and must not be treated as an ordinary secret rotation.

### 7.3 Sessions

```text
user_sessions
- token_hash        primary key
- user_id           foreign key to users(id), on delete cascade
- created_at        not null
- expires_at        not null
```

The browser receives a cryptographically random raw token. PostgreSQL stores only its SHA-256 hash. A new session is issued after every successful Feishu login. Expired sessions may be deleted opportunistically during authentication and by a later scheduled cleanup.

## 8. Legacy Authentication Migration

The user has explicitly selected destructive removal of all legacy password users and sessions. There is no email-based migration or account linking.

Introduce a small versioned migration mechanism:

```text
schema_migrations
- version            primary key
- applied_at         not null
```

The Feishu authentication migration must:

1. acquire a PostgreSQL advisory lock so only one backend instance migrates at a time;
2. start one database transaction;
3. remove every legacy session;
4. remove every legacy user;
5. drop the obsolete `email` and `password_hash` columns and their constraints;
6. add `avatar_url`;
7. create `user_identities` and its constraints;
8. record the migration version;
9. commit only after every step succeeds.

Any failure rolls back the complete migration. The recorded version ensures later restarts do not delete Feishu users created after the migration.

## 9. Profile Synchronization

On each successful login:

- look up `(provider, tenant_key, open_id)`;
- create the internal user and identity when no mapping exists;
- otherwise update `display_name`, `avatar_url`, and `updated_at`;
- do not match or merge by name;
- do not let the browser provide profile fields.

The displayed profile is a snapshot from the most recent successful login. Changes made in Feishu appear after the next login.

## 10. Cookie and Request Security

### 10.1 OAuth State Cookie

Recommended name: `fruit_store_feishu_state`

- value: at least 32 random bytes encoded safely;
- `HttpOnly`;
- `SameSite=Lax`;
- path: `/api/auth/feishu/callback`;
- maximum age: 10 minutes;
- `Secure=true` in HTTPS environments;
- compared in constant time;
- cleared on success and every callback failure.

`SameSite=Lax` permits the top-level GET redirect from Feishu while limiting ambient cross-site cookie transmission.

### 10.2 Session Cookie

Recommended name: `fruit_store_session`

- contains only the opaque local session token;
- `HttpOnly`;
- `SameSite=Lax`;
- path: `/api`;
- fixed maximum age: seven days (168 hours);
- `Secure=false` only for explicit loopback HTTP development;
- `Secure=true` for every HTTPS or non-loopback deployment.

The application does not use browser `localStorage` for authentication.

### 10.3 CSRF and Request Trust

- Logout uses `POST`, never `GET`.
- Every unsafe cookie-authenticated route validates a same-origin `Origin` header.
- Future authenticated mutation APIs must use the same protection.
- The backend does not trust client-supplied user IDs or internal authentication headers.
- Authorization codes are accepted only at the callback and exchanged once.

## 11. Feishu Provider Security

- Use the official browser authorization endpoint and OAuth token endpoint.
- Request only `auth:user.id:read` and `user_profile`.
- Do not request `offline_access`.
- Validate both HTTP status and Feishu's structured error code.
- Apply a bounded total request timeout and response-body size limit.
- Reject missing identity fields and missing or mismatched tenant keys.
- Do not retry an authorization-code exchange, because the code is one-time.
- Provider-unavailable errors are mapped to stable public codes.
- Logs may contain a generated request/correlation identifier, but never the App Secret, authorization code, access token, Cookie header, or raw session token.

## 12. Configuration

When Feishu login is enabled, the backend requires:

```text
FEISHU_APP_ID
FEISHU_APP_SECRET
FEISHU_REDIRECT_URI
FEISHU_EXPECTED_TENANT_KEY
AUTH_COOKIE_SECURE
```

Local values use:

```text
FEISHU_REDIRECT_URI=http://127.0.0.1:8080/api/auth/feishu/callback
AUTH_COOKIE_SECURE=false
```

Configuration behavior:

- if all Feishu variables are absent, login is disabled and the backend remains healthy;
- if only some required variables are present, startup fails with the names of missing fields but no secret values;
- `AUTH_COOKIE_SECURE=false` is rejected for a non-loopback redirect URI;
- an enabled configuration rejects a redirect URI whose callback path is not the expected path.

`FEISHU_APP_SECRET` is injected from a Kubernetes Secret. It must not appear in committed Helm values, rendered documentation examples with real values, frontend environment variables, or ConfigMaps.

## 13. Feishu Console Setup

The setup guide added to the project README must instruct a developer to:

1. create or join a Feishu enterprise; a test enterprise is sufficient;
2. create an enterprise custom application in the Feishu developer console;
3. enable browser/web application login;
4. register the exact redirect URI:

   ```text
   http://127.0.0.1:8080/api/auth/feishu/callback
   ```

5. grant only:

   ```text
   auth:user.id:read
   user_profile
   ```

6. restrict the application's availability to the intended test users;
7. obtain the App ID, App Secret, and expected tenant key;
8. create or update the local Kubernetes Secret without committing its values;
9. deploy the backend configuration;
10. open the application at `http://127.0.0.1:8080`, not `localhost`.

The guide must link to the official Feishu browser OAuth guide and current test-enterprise setup guide because console labels and workflows can change.

Official references:

- [Feishu web application OAuth guide](https://open.feishu.cn/document/sso/web-application-end-user-consent/guide)
- [Feishu test-enterprise application setup](https://open.feishu.cn/document/home/quick-start-of-personnel-and-attendance-management-system/step-1-create-and-configure-an-application)

## 14. Frontend Experience

### 14.1 Initial State

The React account panel first requests both authentication configuration and current-user state.

While loading, it shows a neutral loading state and does not briefly display the obsolete password form.

### 14.2 Signed Out

When configured, show one primary button:

```text
使用飞书登录
```

The button performs:

```js
window.location.assign("/api/auth/feishu/start");
```

OAuth is a browser navigation, not an Axios request.

When unconfigured, show a disabled button and:

```text
飞书登录尚未配置
```

When the configuration check fails, show:

```text
暂时无法检查登录配置，请稍后重试
```

### 14.3 Signed In

Show:

- Feishu display name;
- Feishu avatar;
- a name-initial or neutral fallback when the avatar cannot load;
- one “退出登录” action.

Do not show email, edit-profile, change-password, registration, or delete-account controls.

### 14.4 Callback Errors

Map stable error codes to Chinese messages:

| Error code | Message |
|---|---|
| `cancelled` | 已取消飞书授权。 |
| `state_invalid` | 登录请求已过期，请重新登录。 |
| `provider_unavailable` | 暂时无法连接飞书，请稍后重试。 |
| `tenant_mismatch` | 当前飞书账号不属于允许登录的企业。 |

After reading the error, React uses `history.replaceState` to remove `auth_error` so a refresh does not repeat the message.

### 14.5 Client Authentication State

- Remove the `fruit-store-session-token` `localStorage` key and bearer interceptor.
- Configure API requests with credentials enabled.
- Treat `GET /api/users/me` returning `401` as signed out.
- Restore authentication after reload only by requesting `/api/users/me`.
- Treat logout as successful when the backend returns `204`, including when the previous session was already absent.

## 15. Error Handling

- Invalid, missing, expired, or replayed state becomes `state_invalid`.
- A user-denied provider response becomes `cancelled`.
- Network timeout, provider 5xx, invalid provider JSON, or structured provider failure becomes `provider_unavailable`.
- A missing or mismatched tenant becomes `tenant_mismatch`.
- Database failure prevents session creation and produces a generic login failure without partial authentication.
- A session is not written until identity synchronization succeeds.
- Cookie clearing occurs even when logout cannot find a database session.
- Internal errors retain correlation IDs for server-side diagnosis, but browser messages remain stable and non-sensitive.

## 16. Testing Strategy

### 16.1 Backend Unit Tests

Cover:

- fully absent, complete, and partial configuration;
- authorization URL construction and exact redirect URI;
- state entropy, cookie attributes, expiry, mismatch, replay, and clearing;
- provider response parsing and public error normalization;
- tenant validation;
- session token hashing, seven-day expiry, authentication, and revocation;
- session cookie attributes in local HTTP and HTTPS modes;
- first-login creation and later profile synchronization;
- idempotent logout;
- secret and token redaction from logs.

### 16.2 Fake Feishu Integration Tests

Use an in-process `httptest` provider to exercise:

- start redirect;
- successful callback and current-user retrieval;
- user cancellation;
- invalid state;
- exchange timeout;
- one-time-code failure;
- malformed JSON;
- provider error responses;
- missing profile fields;
- tenant mismatch.

No automated test calls Feishu or requires a real App ID or App Secret.

### 16.3 PostgreSQL Migration Tests

Start from the legacy schema with at least one password user and session, then verify:

- legacy users and sessions are removed;
- password and email columns are removed;
- Feishu identity creation succeeds;
- restarting migration does not delete the new Feishu user;
- a failed migration rolls back;
- concurrent migration attempts are serialized.

### 16.4 Frontend Tests

Cover:

- loading without flashing a password form;
- configured login button;
- unconfigured disabled state;
- configuration-fetch failure;
- full-page login navigation;
- authenticated avatar/name/logout state;
- avatar fallback;
- `401` current-user response;
- each stable callback error and URL cleanup;
- logout state cleanup.

### 16.5 Deployment Tests

Verify:

- rendered backend manifests reference a Kubernetes Secret;
- no secret value is present in tracked files;
- empty configuration leaves login safely disabled;
- partial configuration fails startup;
- local loopback HTTP permits a non-Secure cookie;
- non-loopback or HTTPS deployment requires a Secure cookie.

### 16.6 Manual Acceptance

After creating a real Feishu test application:

1. configure the exact loopback redirect;
2. sign in as an allowed test user;
3. confirm name and avatar;
4. reload and confirm the session persists;
5. log out and confirm the session is invalid;
6. attempt login as a user outside the allowed enterprise or availability range;
7. cancel provider authorization and verify the public error;
8. verify no provider token appears in browser storage, URL, console, or server logs.

## 17. Rollout and Documentation

Implementation updates must include:

- backend configuration and Kubernetes Secret references;
- the exact Feishu console checklist;
- the canonical `127.0.0.1` application URL;
- the destructive legacy-user migration warning;
- login, logout, troubleshooting, and credential-rotation instructions;
- removal of README instructions for local email/password registration.

The migration invalidates all existing accounts and sessions at deployment. This must be stated before the migration command or deployment step.

## 18. Known Limitations

### 18.1 Offboarding Window

Because local sessions last a fixed seven days and the application does not persist provider tokens or consume Feishu offboarding events, removing a member from Feishu prevents the next login but does not immediately revoke an already-issued local session. The maximum residual access window is seven days.

Immediate offboarding would require a future Feishu event subscription or an administrative session-revocation capability.

### 18.2 Profile Freshness

Name and avatar synchronize only at successful login. They may remain stale for the life of the current local session.

### 18.3 Single Application and Tenant

The design supports one Feishu App ID and one expected tenant. Marketplace distribution, multiple tenants, and identity migration between App IDs require a separate design.

## 19. Acceptance Criteria

The design is successfully implemented when:

1. no registration, password login, profile edit, password change, or self-delete UI remains;
2. no email or password hash remains in the active user schema or API;
3. unconfigured installations display “飞书登录尚未配置” and expose no bypass;
4. a configured allowed Feishu user can sign in through the backend callback;
5. a user from a mismatched tenant cannot obtain a local session;
6. the browser stores authentication only in an HttpOnly cookie;
7. local sessions expire after exactly seven days (168 hours) and can be revoked by logout;
8. profile name and avatar refresh on the next successful login;
9. legacy users and sessions are deleted exactly once by a transactional migration;
10. automated tests pass without real Feishu credentials or external network access;
11. Kubernetes manifests never contain the App Secret directly;
12. the README enables a developer with no domain to configure and test login at `127.0.0.1`.
