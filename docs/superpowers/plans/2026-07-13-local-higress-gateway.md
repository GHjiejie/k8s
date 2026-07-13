# Local Higress Gateway Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build and deploy a React dashboard and Go backend through a local Higress 2.2.3 Gateway API entrypoint on OrbStack Kubernetes.

**Architecture:** `dashboard-ui` and `backend-service` are peer projects with their own Docker image, Helm chart, and Makefile. A third peer project, `higress`, installs pinned Gateway API CRDs and the official Higress chart. Higress 2.2.3 Controller dynamically creates and owns `GatewayClass/higress`; the local routes chart owns only a Gateway and two HTTPRoutes. The root Makefile only orchestrates component targets.

**Tech Stack:** React 19, Vite 7, Vitest, unprivileged Nginx, Go 1.24+, Docker, Helm 4, Kubernetes Gateway API v1.5.1, Higress 2.2.3, OrbStack Kubernetes.

## Global Constraints

- Deploy application resources and HTTPRoutes into the existing `default` namespace; do not create a `demo` namespace.
- Deploy Higress, Higress Console, and `Gateway/higress-demo` into `higress-system`.
- Use Gateway API resources, not Kubernetes Ingress or Higress-only route CRDs.
- Pin Gateway API CRDs to v1.5.1 and the official Higress Helm chart to 2.2.3.
- Build application images as `dashboard-ui:dev` and `backend-service:dev`; set `imagePullPolicy: Never` and do not run a registry.
- Serve the gateway at `http://localhost:8080` and Higress Console at `http://localhost:8081` through foreground port-forwards.
- Keep `dashboard-ui/`, `backend-service/`, and `higress/` as peer directories; each owns its own `charts/` directory and Makefile.
- Do not add TLS, authentication, authorization, databases, persistence, CORS, autoscaling, or production registry support.
- Use TDD for application behavior, `helm lint` plus `helm template` for charts, and small commits after every independently testable task.

## File Map

- `backend-service/internal/httpapi/handler.go`: API routing, JSON responses, method validation, and request logging.
- `backend-service/internal/httpapi/handler_test.go`: handler contract tests.
- `backend-service/cmd/server/main.go`: process startup, signal handling, and graceful shutdown.
- `backend-service/Dockerfile`: reproducible non-root Go runtime image.
- `backend-service/charts/backend-service/`: backend Deployment and Service chart.
- `backend-service/Makefile`: backend test, lint, image, Helm, rollout, and removal targets.
- `dashboard-ui/src/api.js`: browser API client for `/api/message`.
- `dashboard-ui/src/App.jsx`: loading, success, failure, and retry UI state.
- `dashboard-ui/src/App.test.jsx`: user-visible frontend behavior tests.
- `dashboard-ui/nginx.conf`: static SPA serving on unprivileged port 8080 without API proxying.
- `dashboard-ui/Dockerfile`: Vite build and unprivileged Nginx runtime.
- `dashboard-ui/charts/dashboard-ui/`: frontend Deployment and Service chart.
- `dashboard-ui/Makefile`: frontend test, lint, image, Helm, rollout, and removal targets.
- `higress/charts/higress-routes/`: Gateway and HTTPRoute chart; it references but does not create the controller-owned GatewayClass.
- `higress/Makefile`: Gateway API, Higress, route, status, forwarding, and removal targets.
- `Makefile`: cross-component orchestration only.
- `README.md`: prerequisites, first install, verification, troubleshooting, and cleanup.

---

### Task 1: Go backend HTTP contract

**Files:**
- Create: `backend-service/go.mod`
- Create: `backend-service/internal/httpapi/handler_test.go`
- Create: `backend-service/internal/httpapi/handler.go`
- Create: `backend-service/cmd/server/main.go`

**Interfaces:**
- Produces: `httpapi.NewHandler(logger *slog.Logger) http.Handler`.
- Produces: HTTP `GET /api/message`, `GET /healthz`, and `GET /readyz` on port 8080.
- Produces: JSON errors shaped as `{"error":"<message>"}`.

- [ ] **Step 1: Create the module and failing HTTP contract tests**

Create `backend-service/go.mod`:

```go
module example.com/local-higress/backend-service

go 1.24
```

Create `backend-service/internal/httpapi/handler_test.go`:

```go
package httpapi_test

import (
	"encoding/json"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"testing"

	"example.com/local-higress/backend-service/internal/httpapi"
)

func newServer() http.Handler {
	return httpapi.NewHandler(slog.New(slog.NewTextHandler(io.Discard, nil)))
}

func TestMessage(t *testing.T) {
	req := httptest.NewRequest(http.MethodGet, "/api/message", nil)
	res := httptest.NewRecorder()
	newServer().ServeHTTP(res, req)

	if res.Code != http.StatusOK {
		t.Fatalf("status = %d, want %d", res.Code, http.StatusOK)
	}
	var body map[string]string
	if err := json.NewDecoder(res.Body).Decode(&body); err != nil {
		t.Fatal(err)
	}
	if body["service"] != "backend-service" || body["message"] != "Hello through Higress" {
		t.Fatalf("body = %#v", body)
	}
}

func TestHealthEndpoints(t *testing.T) {
	for _, path := range []string{"/healthz", "/readyz"} {
		t.Run(path, func(t *testing.T) {
			res := httptest.NewRecorder()
			newServer().ServeHTTP(res, httptest.NewRequest(http.MethodGet, path, nil))
			if res.Code != http.StatusOK || res.Body.String() != "{\"status\":\"ok\"}\n" {
				t.Fatalf("status/body = %d %q", res.Code, res.Body.String())
			}
		})
	}
}

func TestJSONNotFound(t *testing.T) {
	res := httptest.NewRecorder()
	newServer().ServeHTTP(res, httptest.NewRequest(http.MethodGet, "/missing", nil))
	if res.Code != http.StatusNotFound || res.Body.String() != "{\"error\":\"not found\"}\n" {
		t.Fatalf("status/body = %d %q", res.Code, res.Body.String())
	}
}

func TestJSONMethodNotAllowed(t *testing.T) {
	res := httptest.NewRecorder()
	newServer().ServeHTTP(res, httptest.NewRequest(http.MethodPost, "/api/message", nil))
	if res.Code != http.StatusMethodNotAllowed || res.Body.String() != "{\"error\":\"method not allowed\"}\n" {
		t.Fatalf("status/body = %d %q", res.Code, res.Body.String())
	}
}
```

- [ ] **Step 2: Run the backend test and confirm the expected failure**

Run: `cd backend-service && go test ./...`

Expected: FAIL because package `internal/httpapi` does not yet provide `NewHandler`.

- [ ] **Step 3: Implement the minimal handler**

Create `backend-service/internal/httpapi/handler.go`:

```go
package httpapi

import (
	"encoding/json"
	"log/slog"
	"net/http"
	"time"
)

type handler struct {
	logger *slog.Logger
}

func NewHandler(logger *slog.Logger) http.Handler {
	return &handler{logger: logger}
}

func (h *handler) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	started := time.Now()
	defer func() {
		h.logger.Info("request", "method", r.Method, "path", r.URL.Path, "duration", time.Since(started))
	}()

	switch r.URL.Path {
	case "/api/message":
		if !allowGET(w, r) {
			return
		}
		writeJSON(w, http.StatusOK, map[string]string{
			"service": "backend-service",
			"message": "Hello through Higress",
		})
	case "/healthz", "/readyz":
		if !allowGET(w, r) {
			return
		}
		writeJSON(w, http.StatusOK, map[string]string{"status": "ok"})
	default:
		writeJSON(w, http.StatusNotFound, map[string]string{"error": "not found"})
	}
}

func allowGET(w http.ResponseWriter, r *http.Request) bool {
	if r.Method == http.MethodGet {
		return true
	}
	w.Header().Set("Allow", http.MethodGet)
	writeJSON(w, http.StatusMethodNotAllowed, map[string]string{"error": "method not allowed"})
	return false
}

func writeJSON(w http.ResponseWriter, status int, value any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(value)
}
```

- [ ] **Step 4: Run the handler tests**

Run: `cd backend-service && go test ./...`

Expected: PASS for package `internal/httpapi`.

- [ ] **Step 5: Add graceful process startup**

Create `backend-service/cmd/server/main.go`:

```go
package main

import (
	"context"
	"errors"
	"log/slog"
	"net/http"
	"os"
	"os/signal"
	"syscall"
	"time"

	"example.com/local-higress/backend-service/internal/httpapi"
)

func main() {
	logger := slog.New(slog.NewJSONHandler(os.Stdout, nil))
	server := &http.Server{
		Addr:              ":8080",
		Handler:           httpapi.NewHandler(logger),
		ReadHeaderTimeout: 5 * time.Second,
	}

	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	defer stop()

	go func() {
		logger.Info("server started", "address", server.Addr)
		if err := server.ListenAndServe(); err != nil && !errors.Is(err, http.ErrServerClosed) {
			logger.Error("server failed", "error", err)
			os.Exit(1)
		}
	}()

	<-ctx.Done()
	shutdownCtx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	if err := server.Shutdown(shutdownCtx); err != nil {
		logger.Error("graceful shutdown failed", "error", err)
		os.Exit(1)
	}
	logger.Info("server stopped")
}
```

- [ ] **Step 6: Format, vet, test, and commit**

Run: `cd backend-service && gofmt -w . && go vet ./... && go test ./...`

Expected: all commands exit 0.

```bash
git add backend-service
git commit -m "feat: add backend HTTP service"
```

---

### Task 2: Backend image, Helm chart, and component workflow

**Files:**
- Create: `backend-service/.dockerignore`
- Create: `backend-service/Dockerfile`
- Create: `backend-service/charts/backend-service/Chart.yaml`
- Create: `backend-service/charts/backend-service/values.yaml`
- Create: `backend-service/charts/backend-service/templates/_helpers.tpl`
- Create: `backend-service/charts/backend-service/templates/deployment.yaml`
- Create: `backend-service/charts/backend-service/templates/service.yaml`
- Create: `backend-service/Makefile`

**Interfaces:**
- Consumes: executable package `./cmd/server` and HTTP health paths from Task 1.
- Produces: image `backend-service:dev`, Helm release `backend-service`, Service `backend-service:8080`.

- [ ] **Step 1: Confirm the chart does not exist yet**

Run: `helm lint backend-service/charts/backend-service`

Expected: FAIL because `Chart.yaml` does not exist.

- [ ] **Step 2: Add the backend container build**

Create `backend-service/.dockerignore`:

```text
.git
charts
```

Create `backend-service/Dockerfile`:

```dockerfile
FROM golang:1.24-alpine AS build
WORKDIR /src
COPY go.mod ./
COPY cmd ./cmd
COPY internal ./internal
RUN CGO_ENABLED=0 GOOS=linux go build -trimpath -ldflags="-s -w" -o /out/backend-service ./cmd/server

FROM gcr.io/distroless/static-debian12:nonroot
COPY --from=build /out/backend-service /backend-service
EXPOSE 8080
ENTRYPOINT ["/backend-service"]
```

- [ ] **Step 3: Add backend chart metadata and defaults**

Create `backend-service/charts/backend-service/Chart.yaml`:

```yaml
apiVersion: v2
name: backend-service
description: Local Higress demo backend
type: application
version: 0.1.0
appVersion: "dev"
```

Create `backend-service/charts/backend-service/values.yaml`:

```yaml
replicaCount: 1

image:
  repository: backend-service
  tag: dev
  pullPolicy: Never

service:
  port: 8080

resources:
  requests:
    cpu: 10m
    memory: 16Mi
  limits:
    cpu: 100m
    memory: 64Mi
```

- [ ] **Step 4: Add backend Kubernetes templates**

Create `backend-service/charts/backend-service/templates/_helpers.tpl`:

```gotemplate
{{- define "backend-service.name" -}}
backend-service
{{- end }}

{{- define "backend-service.labels" -}}
app.kubernetes.io/name: {{ include "backend-service.name" . }}
app.kubernetes.io/instance: {{ .Release.Name }}
app.kubernetes.io/managed-by: {{ .Release.Service }}
helm.sh/chart: {{ printf "%s-%s" .Chart.Name .Chart.Version }}
{{- end }}

{{- define "backend-service.selectorLabels" -}}
app.kubernetes.io/name: {{ include "backend-service.name" . }}
app.kubernetes.io/instance: {{ .Release.Name }}
{{- end }}
```

Create `backend-service/charts/backend-service/templates/deployment.yaml`:

```yaml
apiVersion: apps/v1
kind: Deployment
metadata:
  name: {{ include "backend-service.name" . }}
  labels:
    {{- include "backend-service.labels" . | nindent 4 }}
spec:
  replicas: {{ .Values.replicaCount }}
  selector:
    matchLabels:
      {{- include "backend-service.selectorLabels" . | nindent 6 }}
  template:
    metadata:
      labels:
        {{- include "backend-service.selectorLabels" . | nindent 8 }}
    spec:
      automountServiceAccountToken: false
      securityContext:
        runAsNonRoot: true
        runAsUser: 65532
        runAsGroup: 65532
        seccompProfile:
          type: RuntimeDefault
      containers:
        - name: backend-service
          image: "{{ .Values.image.repository }}:{{ .Values.image.tag }}"
          imagePullPolicy: {{ .Values.image.pullPolicy }}
          securityContext:
            allowPrivilegeEscalation: false
            readOnlyRootFilesystem: true
            capabilities:
              drop: ["ALL"]
          ports:
            - name: http
              containerPort: 8080
          livenessProbe:
            httpGet:
              path: /healthz
              port: http
          readinessProbe:
            httpGet:
              path: /readyz
              port: http
          resources:
            {{- toYaml .Values.resources | nindent 12 }}
```

Create `backend-service/charts/backend-service/templates/service.yaml`:

```yaml
apiVersion: v1
kind: Service
metadata:
  name: {{ include "backend-service.name" . }}
  labels:
    {{- include "backend-service.labels" . | nindent 4 }}
spec:
  type: ClusterIP
  selector:
    {{- include "backend-service.selectorLabels" . | nindent 4 }}
  ports:
    - name: http
      port: {{ .Values.service.port }}
      targetPort: http
```

- [ ] **Step 5: Add the backend Makefile**

Create `backend-service/Makefile`:

```makefile
SHELL := /bin/bash

IMAGE ?= backend-service:dev
CHART := charts/backend-service
RELEASE := backend-service

.PHONY: check-tools check-context test lint build check-image deploy verify uninstall

check-tools:
	@for tool in docker kubectl helm go; do command -v $$tool >/dev/null || { echo "missing executable: $$tool"; exit 1; }; done

check-context: check-tools
	@test "$$(kubectl config current-context)" = "orbstack" || { echo "expected Kubernetes context orbstack"; exit 1; }
	kubectl cluster-info >/dev/null

test:
	go test ./...

lint:
	@test -z "$$(gofmt -l .)" || (gofmt -l . && exit 1)
	go vet ./...
	helm lint $(CHART)
	helm template $(RELEASE) $(CHART) --namespace default >/dev/null

build:
	docker build -t $(IMAGE) .

check-image:
	@docker image inspect $(IMAGE) >/dev/null || (echo "missing local image: $(IMAGE); run make build" && exit 1)

deploy: check-context check-image
	helm upgrade --install $(RELEASE) $(CHART) --namespace default --wait --atomic --timeout 5m
	kubectl rollout restart deployment/$(RELEASE) --namespace default
	kubectl rollout status deployment/$(RELEASE) --namespace default --timeout=120s

verify: check-context
	kubectl rollout status deployment/backend-service --namespace default --timeout=120s

uninstall: check-context
	helm uninstall $(RELEASE) --namespace default --ignore-not-found
```

- [ ] **Step 6: Validate the backend artifact and commit**

Run:

```bash
make -C backend-service test lint
make -C backend-service build
docker run --rm -d --name backend-service-plan-test -p 18080:8080 backend-service:dev
curl -fsS http://localhost:18080/api/message
docker rm -f backend-service-plan-test
```

Expected: lint/test/build succeed, and curl prints JSON containing `"service":"backend-service"`.

```bash
git add backend-service
git commit -m "feat: package backend service for Helm"
```

---

### Task 3: React dashboard behavior

**Files:**
- Create: `dashboard-ui/package.json`
- Create: `dashboard-ui/package-lock.json` (generated by npm)
- Create: `dashboard-ui/index.html`
- Create: `dashboard-ui/vite.config.js`
- Create: `dashboard-ui/eslint.config.js`
- Create: `dashboard-ui/src/setupTests.js`
- Create: `dashboard-ui/src/App.test.jsx`
- Create: `dashboard-ui/src/api.js`
- Create: `dashboard-ui/src/App.jsx`
- Create: `dashboard-ui/src/main.jsx`
- Create: `dashboard-ui/src/styles.css`

**Interfaces:**
- Consumes: same-origin `GET /api/message` returning `{service: string, message: string}`.
- Produces: `loadMessage(signal?: AbortSignal): Promise<{service: string, message: string}>`.
- Produces: visible loading, success, error, and retry states.

- [ ] **Step 1: Create the frontend test harness and failing UI tests**

Create `dashboard-ui/package.json`:

```json
{
  "name": "dashboard-ui",
  "private": true,
  "version": "0.1.0",
  "type": "module",
  "scripts": {
    "dev": "vite",
    "build": "vite build",
    "lint": "eslint .",
    "test": "vitest run"
  },
  "dependencies": {
    "react": "19.1.0",
    "react-dom": "19.1.0"
  },
  "devDependencies": {
    "@eslint/js": "9.31.0",
    "@testing-library/jest-dom": "6.6.3",
    "@testing-library/react": "16.3.0",
    "@testing-library/user-event": "14.6.1",
    "@vitejs/plugin-react": "4.6.0",
    "eslint": "9.31.0",
    "eslint-plugin-react-hooks": "5.2.0",
    "globals": "16.3.0",
    "jsdom": "26.1.0",
    "vite": "7.0.4",
    "vitest": "3.2.4"
  }
}
```

Create `dashboard-ui/vite.config.js`:

```js
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

export default defineConfig({
  plugins: [react()],
  test: {
    environment: 'jsdom',
    setupFiles: './src/setupTests.js',
  },
})
```

Create `dashboard-ui/src/setupTests.js`:

```js
import '@testing-library/jest-dom/vitest'
```

Create `dashboard-ui/src/App.test.jsx`:

```jsx
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import App from './App.jsx'

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

describe('App', () => {
  it('shows the backend response received through the gateway', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ service: 'backend-service', message: 'Hello through Higress' }),
    })
    vi.stubGlobal('fetch', fetchMock)

    render(<App />)

    expect(screen.getByText('Connecting to backend…')).toBeInTheDocument()
    expect(await screen.findByText('Hello through Higress')).toBeInTheDocument()
    expect(screen.getByText('backend-service')).toBeInTheDocument()
    expect(fetchMock).toHaveBeenCalledWith('/api/message', expect.objectContaining({ signal: expect.any(AbortSignal) }))
  })

  it('shows an error and retries the request', async () => {
    const fetchMock = vi.fn()
      .mockRejectedValueOnce(new Error('gateway unavailable'))
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ service: 'backend-service', message: 'Hello through Higress' }),
      })
    vi.stubGlobal('fetch', fetchMock)

    render(<App />)

    expect(await screen.findByRole('alert')).toHaveTextContent('gateway unavailable')
    await userEvent.click(screen.getByRole('button', { name: 'Retry' }))
    expect(await screen.findByText('Hello through Higress')).toBeInTheDocument()
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })
})
```

Run: `cd dashboard-ui && npm install && npm test`

Expected: FAIL because `src/App.jsx` does not exist.

- [ ] **Step 2: Implement the API client and dashboard states**

Create `dashboard-ui/src/api.js`:

```js
export async function loadMessage(signal) {
  const response = await fetch('/api/message', { signal })
  if (!response.ok) {
    throw new Error(`Backend request failed with status ${response.status}`)
  }
  return response.json()
}
```

Create `dashboard-ui/src/App.jsx`:

```jsx
import { useCallback, useEffect, useState } from 'react'
import { loadMessage } from './api.js'

export default function App() {
  const [attempt, setAttempt] = useState(0)
  const [state, setState] = useState({ status: 'loading' })

  const retry = useCallback(() => setAttempt((value) => value + 1), [])

  useEffect(() => {
    const controller = new AbortController()
    setState({ status: 'loading' })
    loadMessage(controller.signal)
      .then((data) => setState({ status: 'success', data }))
      .catch((error) => {
        if (error.name !== 'AbortError') {
          setState({ status: 'error', message: error.message })
        }
      })
    return () => controller.abort()
  }, [attempt])

  return (
    <main className="shell">
      <section className="card">
        <p className="eyebrow">Local Kubernetes</p>
        <h1>Higress Gateway Demo</h1>
        <p className="frontend-status">Frontend: dashboard-ui</p>

        {state.status === 'loading' && <p>Connecting to backend…</p>}

        {state.status === 'error' && (
          <div className="error" role="alert">
            <p>{state.message}</p>
            <button type="button" onClick={retry}>Retry</button>
          </div>
        )}

        {state.status === 'success' && (
          <div className="success">
            <span className="status-dot" aria-hidden="true" />
            <p>{state.data.message}</p>
            <small>{state.data.service}</small>
          </div>
        )}
      </section>
    </main>
  )
}
```

- [ ] **Step 3: Add the Vite entrypoint and minimal styling**

Create `dashboard-ui/index.html`:

```html
<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>Higress Gateway Demo</title>
  </head>
  <body>
    <div id="root"></div>
    <script type="module" src="/src/main.jsx"></script>
  </body>
</html>
```

Create `dashboard-ui/src/main.jsx`:

```jsx
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import App from './App.jsx'
import './styles.css'

createRoot(document.getElementById('root')).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
```

Create `dashboard-ui/src/styles.css`:

```css
:root {
  font-family: Inter, ui-sans-serif, system-ui, sans-serif;
  color: #10233f;
  background: #eef4ff;
}

* { box-sizing: border-box; }
body { margin: 0; min-width: 320px; min-height: 100vh; }
button { font: inherit; }
.shell { min-height: 100vh; display: grid; place-items: center; padding: 24px; }
.card { width: min(560px, 100%); padding: 40px; border-radius: 24px; background: white; box-shadow: 0 24px 70px rgb(29 78 216 / 14%); }
.eyebrow { color: #2563eb; font-weight: 700; letter-spacing: .08em; text-transform: uppercase; }
h1 { margin: 8px 0; font-size: clamp(2rem, 7vw, 3.5rem); line-height: 1; }
.frontend-status { color: #64748b; }
.success, .error { margin-top: 28px; padding: 20px; border-radius: 16px; }
.success { background: #ecfdf5; color: #065f46; }
.error { background: #fff1f2; color: #9f1239; }
.status-dot { display: inline-block; width: 10px; height: 10px; margin-right: 8px; border-radius: 50%; background: #10b981; }
.success p { display: inline; font-size: 1.2rem; font-weight: 700; }
.success small { display: block; margin-top: 10px; }
.error button { border: 0; border-radius: 8px; padding: 10px 16px; color: white; background: #be123c; cursor: pointer; }
```

- [ ] **Step 4: Add ESLint configuration**

Create `dashboard-ui/eslint.config.js`:

```js
import js from '@eslint/js'
import globals from 'globals'
import reactHooks from 'eslint-plugin-react-hooks'

export default [
  { ignores: ['dist'] },
  {
    files: ['**/*.{js,jsx}'],
    languageOptions: {
      ecmaVersion: 2022,
      globals: globals.browser,
      parserOptions: { ecmaFeatures: { jsx: true }, sourceType: 'module' },
    },
    plugins: { 'react-hooks': reactHooks },
    rules: {
      ...js.configs.recommended.rules,
      ...reactHooks.configs.recommended.rules,
      'no-unused-vars': ['error', { varsIgnorePattern: '^[A-Z_]' }],
    },
  },
]
```

- [ ] **Step 5: Run the frontend checks and commit**

Run: `cd dashboard-ui && npm test && npm run lint && npm run build`

Expected: two tests pass, ESLint exits 0, and Vite creates `dist/index.html`.

```bash
git add dashboard-ui
git commit -m "feat: add dashboard gateway status UI"
```

---

### Task 4: Frontend image, Helm chart, and component workflow

**Files:**
- Create: `dashboard-ui/.dockerignore`
- Create: `dashboard-ui/nginx.conf`
- Create: `dashboard-ui/Dockerfile`
- Create: `dashboard-ui/charts/dashboard-ui/Chart.yaml`
- Create: `dashboard-ui/charts/dashboard-ui/values.yaml`
- Create: `dashboard-ui/charts/dashboard-ui/templates/_helpers.tpl`
- Create: `dashboard-ui/charts/dashboard-ui/templates/deployment.yaml`
- Create: `dashboard-ui/charts/dashboard-ui/templates/service.yaml`
- Create: `dashboard-ui/Makefile`

**Interfaces:**
- Consumes: Vite build output from Task 3.
- Produces: image `dashboard-ui:dev`, Helm release `dashboard-ui`, Service `dashboard-ui:80` targeting container port 8080.

- [ ] **Step 1: Confirm the frontend chart does not exist yet**

Run: `helm lint dashboard-ui/charts/dashboard-ui`

Expected: FAIL because `Chart.yaml` does not exist.

- [ ] **Step 2: Add Nginx and the frontend image**

Create `dashboard-ui/.dockerignore`:

```text
.git
charts
dist
node_modules
```

Create `dashboard-ui/nginx.conf`:

```nginx
server {
  listen 8080;
  server_name _;
  root /usr/share/nginx/html;
  index index.html;

  location ^~ /api {
    default_type application/json;
    return 404 '{"error":"API requests must be routed by Higress"}\n';
  }

  location / {
    try_files $uri $uri/ /index.html;
  }
}
```

Create `dashboard-ui/Dockerfile`:

```dockerfile
FROM node:22-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY index.html vite.config.js ./
COPY src ./src
RUN npm run build

FROM nginxinc/nginx-unprivileged:1.27-alpine
COPY nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=build /app/dist /usr/share/nginx/html
EXPOSE 8080
```

- [ ] **Step 3: Add frontend chart metadata and defaults**

Create `dashboard-ui/charts/dashboard-ui/Chart.yaml`:

```yaml
apiVersion: v2
name: dashboard-ui
description: Local Higress demo dashboard
type: application
version: 0.1.0
appVersion: "dev"
```

Create `dashboard-ui/charts/dashboard-ui/values.yaml`:

```yaml
replicaCount: 1

image:
  repository: dashboard-ui
  tag: dev
  pullPolicy: Never

service:
  port: 80

resources:
  requests:
    cpu: 10m
    memory: 16Mi
  limits:
    cpu: 100m
    memory: 64Mi
```

- [ ] **Step 4: Add frontend Kubernetes templates**

Create `dashboard-ui/charts/dashboard-ui/templates/_helpers.tpl`:

```gotemplate
{{- define "dashboard-ui.name" -}}
dashboard-ui
{{- end }}

{{- define "dashboard-ui.labels" -}}
app.kubernetes.io/name: {{ include "dashboard-ui.name" . }}
app.kubernetes.io/instance: {{ .Release.Name }}
app.kubernetes.io/managed-by: {{ .Release.Service }}
helm.sh/chart: {{ printf "%s-%s" .Chart.Name .Chart.Version }}
{{- end }}

{{- define "dashboard-ui.selectorLabels" -}}
app.kubernetes.io/name: {{ include "dashboard-ui.name" . }}
app.kubernetes.io/instance: {{ .Release.Name }}
{{- end }}
```

Create `dashboard-ui/charts/dashboard-ui/templates/deployment.yaml`:

```yaml
apiVersion: apps/v1
kind: Deployment
metadata:
  name: {{ include "dashboard-ui.name" . }}
  labels:
    {{- include "dashboard-ui.labels" . | nindent 4 }}
spec:
  replicas: {{ .Values.replicaCount }}
  selector:
    matchLabels:
      {{- include "dashboard-ui.selectorLabels" . | nindent 6 }}
  template:
    metadata:
      labels:
        {{- include "dashboard-ui.selectorLabels" . | nindent 8 }}
    spec:
      automountServiceAccountToken: false
      securityContext:
        runAsNonRoot: true
        runAsUser: 101
        runAsGroup: 101
        seccompProfile:
          type: RuntimeDefault
      containers:
        - name: dashboard-ui
          image: "{{ .Values.image.repository }}:{{ .Values.image.tag }}"
          imagePullPolicy: {{ .Values.image.pullPolicy }}
          securityContext:
            allowPrivilegeEscalation: false
            readOnlyRootFilesystem: true
            capabilities:
              drop: ["ALL"]
          ports:
            - name: http
              containerPort: 8080
          livenessProbe:
            httpGet:
              path: /
              port: http
          readinessProbe:
            httpGet:
              path: /
              port: http
          resources:
            {{- toYaml .Values.resources | nindent 12 }}
          volumeMounts:
            - name: nginx-cache
              mountPath: /var/cache/nginx
            - name: tmp
              mountPath: /tmp
      volumes:
        - name: nginx-cache
          emptyDir: {}
        - name: tmp
          emptyDir: {}
```

Create `dashboard-ui/charts/dashboard-ui/templates/service.yaml`:

```yaml
apiVersion: v1
kind: Service
metadata:
  name: {{ include "dashboard-ui.name" . }}
  labels:
    {{- include "dashboard-ui.labels" . | nindent 4 }}
spec:
  type: ClusterIP
  selector:
    {{- include "dashboard-ui.selectorLabels" . | nindent 4 }}
  ports:
    - name: http
      port: {{ .Values.service.port }}
      targetPort: http
```

- [ ] **Step 5: Add the frontend Makefile**

Create `dashboard-ui/Makefile`:

```makefile
SHELL := /bin/bash

IMAGE ?= dashboard-ui:dev
CHART := charts/dashboard-ui
RELEASE := dashboard-ui

.PHONY: check-tools check-context install test lint build check-image deploy verify uninstall

check-tools:
	@for tool in docker kubectl helm node npm; do command -v $$tool >/dev/null || { echo "missing executable: $$tool"; exit 1; }; done

check-context: check-tools
	@test "$$(kubectl config current-context)" = "orbstack" || { echo "expected Kubernetes context orbstack"; exit 1; }
	kubectl cluster-info >/dev/null

install: node_modules/.package-lock.json

node_modules/.package-lock.json: package.json package-lock.json
	npm ci

test: install
	npm test

lint: install
	npm run lint
	npm run build
	helm lint $(CHART)
	helm template $(RELEASE) $(CHART) --namespace default >/dev/null

build:
	docker build -t $(IMAGE) .

check-image:
	@docker image inspect $(IMAGE) >/dev/null || (echo "missing local image: $(IMAGE); run make build" && exit 1)

deploy: check-context check-image
	helm upgrade --install $(RELEASE) $(CHART) --namespace default --wait --atomic --timeout 5m
	kubectl rollout restart deployment/$(RELEASE) --namespace default
	kubectl rollout status deployment/$(RELEASE) --namespace default --timeout=120s

verify: check-context
	kubectl rollout status deployment/dashboard-ui --namespace default --timeout=120s

uninstall: check-context
	helm uninstall $(RELEASE) --namespace default --ignore-not-found
```

- [ ] **Step 6: Validate the frontend artifact and commit**

Run:

```bash
make -C dashboard-ui test lint
make -C dashboard-ui build
docker run --rm -d --name dashboard-ui-plan-test -p 18081:8080 dashboard-ui:dev
curl -fsS http://localhost:18081/ | grep 'Higress Gateway Demo'
docker rm -f dashboard-ui-plan-test
```

Expected: all checks succeed and grep finds the page title.

```bash
git add dashboard-ui
git commit -m "feat: package dashboard UI for Helm"
```

---

### Task 5: Higress Gateway API resources and infrastructure workflow

**Files:**
- Create: `higress/charts/higress-routes/Chart.yaml`
- Create: `higress/charts/higress-routes/values.yaml`
- Create: `higress/charts/higress-routes/templates/gateway.yaml`
- Create: `higress/charts/higress-routes/templates/httproutes.yaml`
- Create: `higress/Makefile`

**Interfaces:**
- Consumes: Services `dashboard-ui:80` and `backend-service:8080` in `default`.
- Consumes: controller-created `GatewayClass/higress` owned by `higress.io/gateway-controller`.
- Produces: `Gateway/higress-demo` and HTTPRoutes `dashboard-ui` and `backend-service`.
- Produces: foreground gateway port 8080 and Console port 8081.

- [ ] **Step 1: Confirm the route chart does not exist yet**

Run: `helm lint higress/charts/higress-routes`

Expected: FAIL because `Chart.yaml` does not exist.

- [ ] **Step 2: Add route chart metadata and values**

Create `higress/charts/higress-routes/Chart.yaml`:

```yaml
apiVersion: v2
name: higress-routes
description: Gateway API routes for the local Higress demo
type: application
version: 0.1.0
appVersion: "1.0"
```

Create `higress/charts/higress-routes/values.yaml`:

```yaml
gatewayClass:
  name: higress

gateway:
  name: higress-demo
  namespace: higress-system

dashboard:
  serviceName: dashboard-ui
  servicePort: 80

backend:
  serviceName: backend-service
  servicePort: 8080
```

- [ ] **Step 3: Add the Gateway template**

Higress 2.2.3 Controller dynamically creates and owns `GatewayClass/higress`; do not add a GatewayClass template to the routes chart.

Create `higress/charts/higress-routes/templates/gateway.yaml`:

```yaml
apiVersion: gateway.networking.k8s.io/v1
kind: Gateway
metadata:
  name: {{ .Values.gateway.name }}
  namespace: {{ .Values.gateway.namespace }}
spec:
  gatewayClassName: {{ .Values.gatewayClass.name }}
  listeners:
    - name: http
      protocol: HTTP
      port: 80
      allowedRoutes:
        namespaces:
          from: All
```

- [ ] **Step 4: Add the two HTTPRoutes**

Create `higress/charts/higress-routes/templates/httproutes.yaml`:

```yaml
apiVersion: gateway.networking.k8s.io/v1
kind: HTTPRoute
metadata:
  name: dashboard-ui
  namespace: {{ .Release.Namespace }}
spec:
  parentRefs:
    - name: {{ .Values.gateway.name }}
      namespace: {{ .Values.gateway.namespace }}
      sectionName: http
  rules:
    - matches:
        - path:
            type: PathPrefix
            value: /
      backendRefs:
        - name: {{ .Values.dashboard.serviceName }}
          port: {{ .Values.dashboard.servicePort }}
---
apiVersion: gateway.networking.k8s.io/v1
kind: HTTPRoute
metadata:
  name: backend-service
  namespace: {{ .Release.Namespace }}
spec:
  parentRefs:
    - name: {{ .Values.gateway.name }}
      namespace: {{ .Values.gateway.namespace }}
      sectionName: http
  rules:
    - matches:
        - path:
            type: PathPrefix
            value: /api
      backendRefs:
        - name: {{ .Values.backend.serviceName }}
          port: {{ .Values.backend.servicePort }}
```

- [ ] **Step 5: Add the infrastructure Makefile**

Create `higress/Makefile`:

```makefile
SHELL := /bin/bash

GATEWAY_API_VERSION ?= v1.5.1
HIGRESS_VERSION ?= 2.2.3
HIGRESS_NAMESPACE := higress-system
HIGRESS_REPO := https://higress.cn/helm-charts
GATEWAY_API_URL := https://github.com/kubernetes-sigs/gateway-api/releases/download/$(GATEWAY_API_VERSION)/standard-install.yaml
ROUTES_CHART := charts/higress-routes
ROUTES_RELEASE := higress-routes

.PHONY: check-tools check-context install-gateway-api install-higress lint deploy verify port-forward console-forward uninstall uninstall-gateway-api

check-tools:
	@for tool in docker kubectl helm curl; do command -v $$tool >/dev/null || { echo "missing executable: $$tool"; exit 1; }; done

check-context: check-tools
	@test "$$(kubectl config current-context)" = "orbstack" || { echo "expected Kubernetes context orbstack"; exit 1; }
	kubectl cluster-info >/dev/null

install-gateway-api: check-tools check-context
	kubectl apply -f $(GATEWAY_API_URL)

install-higress: check-tools check-context
	helm upgrade --install higress higress --repo $(HIGRESS_REPO) --version $(HIGRESS_VERSION) --namespace $(HIGRESS_NAMESPACE) --create-namespace --set global.local=true --set global.enableGatewayAPI=true --set higress-core.gateway.service.type=ClusterIP --set higress-console.replicaCount=1 --wait --atomic --timeout 10m
	kubectl delete ingress --namespace $(HIGRESS_NAMESPACE) --selector 'higress.io/resource-definer=higress,higress.io/domain_higress-default-domain=true' --ignore-not-found

lint:
	helm lint $(ROUTES_CHART)
	helm template $(ROUTES_RELEASE) $(ROUTES_CHART) --namespace default >/dev/null

deploy: check-context
	helm upgrade --install $(ROUTES_RELEASE) $(ROUTES_CHART) --namespace default --wait --atomic --timeout 5m

verify: check-context
	kubectl rollout status deployment/higress-controller --namespace $(HIGRESS_NAMESPACE) --timeout=180s
	kubectl rollout status deployment/higress-gateway --namespace $(HIGRESS_NAMESPACE) --timeout=180s
	kubectl rollout status deployment/higress-console --namespace $(HIGRESS_NAMESPACE) --timeout=180s
	kubectl wait --for=condition=Accepted gatewayclass/higress --timeout=120s
	kubectl wait --for=condition=Programmed gateway/higress-demo --namespace $(HIGRESS_NAMESPACE) --timeout=120s
	@for route in dashboard-ui backend-service; do \
		accepted="$$(kubectl get httproute $$route --namespace default -o jsonpath='{.status.parents[0].conditions[?(@.type=="Accepted")].status}')"; \
		resolved="$$(kubectl get httproute $$route --namespace default -o jsonpath='{.status.parents[0].conditions[?(@.type=="ResolvedRefs")].status}')"; \
		test "$$accepted" = "True" && test "$$resolved" = "True" || { echo "route $$route is not Accepted/ResolvedRefs"; kubectl get httproute $$route --namespace default -o yaml; exit 1; }; \
	done

port-forward: check-context
	kubectl port-forward service/higress-gateway --namespace $(HIGRESS_NAMESPACE) 8080:80

console-forward: check-context
	kubectl port-forward service/higress-console --namespace $(HIGRESS_NAMESPACE) 8081:8080

uninstall: check-context
	helm uninstall $(ROUTES_RELEASE) --namespace default --ignore-not-found
	helm uninstall higress --namespace $(HIGRESS_NAMESPACE) --ignore-not-found
	@class_name="$$(kubectl get gatewayclass higress --ignore-not-found -o name)" || { \
		echo "Unable to query GatewayClass/higress; refusing cleanup" >&2; \
		exit 1; \
	}; \
	if [ -z "$$class_name" ]; then \
		echo "GatewayClass/higress is already absent"; \
	else \
		controller_name="$$(kubectl get gatewayclass higress -o jsonpath='{.spec.controllerName}')" || { \
			echo "Unable to query controllerName for GatewayClass/higress; preserving it" >&2; \
			exit 1; \
		}; \
		if [ "$$controller_name" != "higress.io/gateway-controller" ]; then \
			echo "Preserving GatewayClass/higress: controllerName is '$$controller_name'"; \
		else \
			references="$$(kubectl get gateways.gateway.networking.k8s.io --all-namespaces -o jsonpath='{range .items[?(@.spec.gatewayClassName=="higress")]}{.metadata.namespace}/{.metadata.name}{"\n"}{end}')" || { \
				echo "Unable to list Gateways; preserving GatewayClass/higress" >&2; \
				exit 1; \
			}; \
			if [ -n "$$references" ]; then \
				echo "Preserving GatewayClass/higress: referenced by Gateway(s):"; \
				printf '%s\n' "$$references"; \
			else \
				kubectl delete gatewayclass higress; \
			fi; \
		fi; \
	fi

uninstall-gateway-api: check-context
	kubectl delete --ignore-not-found -f $(GATEWAY_API_URL)
```

- [ ] **Step 6: Render the chart and commit**

Run:

```bash
make -C higress lint
helm template higress-routes higress/charts/higress-routes --namespace default | grep -E '^kind: (Gateway|HTTPRoute)$'
```

Expected: lint exits 0 and grep prints one Gateway and two HTTPRoute lines. Higress Controller creates `GatewayClass/higress` dynamically after installation.

```bash
git add higress
git commit -m "feat: add Higress Gateway API deployment"
```

---

### Task 6: Root orchestration and operating guide

**Files:**
- Create: `Makefile`
- Create: `README.md`

**Interfaces:**
- Consumes: all component Makefile targets from Tasks 2, 4, and 5.
- Produces: the documented root workflow `build`, `test`, `lint`, `install-gateway-api`, `install-higress`, `deploy`, `verify`, forwarding, and cleanup.

- [ ] **Step 1: Add the root orchestrator**

Create `Makefile`:

```makefile
SHELL := /bin/bash

.PHONY: build test lint install-gateway-api install-higress deploy verify port-forward console-forward uninstall uninstall-gateway-api

build:
	$(MAKE) -C backend-service build
	$(MAKE) -C dashboard-ui build

test:
	$(MAKE) -C backend-service test
	$(MAKE) -C dashboard-ui test
	bash tests/makefile-contracts.sh
	bash tests/gatewayclass-cleanup.sh

lint:
	$(MAKE) -C backend-service lint
	$(MAKE) -C dashboard-ui lint
	$(MAKE) -C higress lint

install-gateway-api:
	$(MAKE) -C higress install-gateway-api

install-higress:
	$(MAKE) -C higress install-higress

deploy:
	$(MAKE) -C backend-service deploy
	$(MAKE) -C dashboard-ui deploy
	$(MAKE) -C higress deploy

verify:
	$(MAKE) -C backend-service verify
	$(MAKE) -C dashboard-ui verify
	$(MAKE) -C higress verify
	curl -fsS http://localhost:8080/ | grep -q 'Higress Gateway Demo'
	curl -fsS http://localhost:8080/api/message | grep -q '"service":"backend-service"'

port-forward:
	$(MAKE) -C higress port-forward

console-forward:
	$(MAKE) -C higress console-forward

uninstall:
	$(MAKE) -C higress uninstall
	$(MAKE) -C dashboard-ui uninstall
	$(MAKE) -C backend-service uninstall

uninstall-gateway-api:
	$(MAKE) -C higress uninstall-gateway-api
```

- [ ] **Step 2: Write the operating guide**

Create `README.md` with these exact sections and commands:

````markdown
# Local Higress Gateway Demo

This repository deploys a React dashboard and Go backend through Higress Gateway API on the local OrbStack Kubernetes cluster.

## Prerequisites

- OrbStack Kubernetes is enabled and `kubectl config current-context` prints `orbstack`.
- Docker, kubectl, Helm 4, curl, Node.js 22.12+, npm, and Go 1.24+ are installed.
- Local ports 8080 and 8081 are available for port-forwards, and Kubernetes node hostPorts 80 and 443 are available for the `global.local=true` gateway Pod.
- Internet access is available for npm packages, container base images, Gateway API CRDs, and the official Higress chart/images.

## Build and test

```bash
make build
make test
make lint
```

Application images remain local as `dashboard-ui:dev` and `backend-service:dev`.

## Install cluster prerequisites

```bash
make install-gateway-api
make install-higress
```

This installs Gateway API v1.5.1 and Higress 2.2.3 with Console into `higress-system`.

## Deploy applications and routes

```bash
make deploy
```

The application Deployments, Services, and HTTPRoutes are installed in `default`. The Gateway remains in `higress-system`.

## Access the application

Keep this running in terminal 1:

```bash
make port-forward
```

Open http://localhost:8080. The page must display `Hello through Higress` from `backend-service`.

In terminal 2, verify the cluster and HTTP path:

```bash
make verify
```

To open Higress Console, keep this running in another terminal:

```bash
make console-forward
```

Open http://localhost:8081.

## Troubleshooting

```bash
kubectl get pods -A
kubectl get gatewayclass,gateway,httproute -A
kubectl describe gateway higress-demo -n higress-system
kubectl get httproute dashboard-ui backend-service -n default -o yaml
kubectl get events -A --sort-by=.lastTimestamp
kubectl logs -n higress-system deployment/higress-controller
kubectl logs -n default deployment/backend-service
```

If a Pod reports `ErrImageNeverPull`, run `make build` and then `make deploy`.

If `higress-gateway` is Pending, check scheduling events for conflicts on node `hostPort` 80 or 443. Ports 8080 and 8081 are workstation port-forward ports, not substitutes for those node ports.

## Cleanup

Remove applications, routes, and Higress while retaining Gateway API CRDs. The controller-owned `GatewayClass/higress` is deleted only when the class existence query succeeds, the class exists, its controller query succeeds and returns exactly `higress.io/gateway-controller`, and the cluster-wide Gateway query succeeds with no references. An absent, foreign-owned, or referenced class is preserved with a message. Any query error also preserves the class, prints a diagnostic, and makes uninstall exit nonzero:

```bash
make uninstall
```

Remove the cluster-wide Gateway API CRDs only when no other workload uses them:

```bash
make uninstall-gateway-api
```
````

- [ ] **Step 3: Run repository-level static verification**

Run: `make test && make lint`

Expected: Go and frontend tests pass; frontend build, Go vet, all Helm lints, and all Helm renders exit 0.

- [ ] **Step 4: Commit the orchestration and guide**

```bash
git add Makefile README.md
git commit -m "docs: add local deployment workflow"
```

---

### Task 7: Install and prove the complete local path

**Files:**
- Modify only if verification finds a defect: files owned by Tasks 1-6.

**Interfaces:**
- Consumes: all root Makefile targets and the active `orbstack` context.
- Produces: a verified local deployment at ports 8080 and 8081.

- [ ] **Step 1: Establish a clean preflight result**

Run:

```bash
kubectl config current-context
docker image inspect dashboard-ui:dev backend-service:dev >/dev/null
make test
make lint
```

Expected: context is `orbstack`; both images exist; all checks pass.

- [ ] **Step 2: Install Gateway API and Higress**

Run:

```bash
make install-gateway-api
make install-higress
kubectl get pods -n higress-system
```

Expected: the Gateway API apply succeeds and `higress-controller`, `higress-gateway`, and `higress-console` Pods are Running and Ready.

- [ ] **Step 3: Deploy the two applications and routes**

Run:

```bash
make deploy
helm list -A
kubectl get gatewayclass,gateway,httproute -A
```

Expected: releases `backend-service`, `dashboard-ui`, and `higress-routes` are deployed in `default`; release `higress` is deployed in `higress-system`.

- [ ] **Step 4: Start the gateway forward and run end-to-end verification**

In terminal 1 run: `make port-forward`

Expected: `Forwarding from 127.0.0.1:8080 -> 80` remains active.

In terminal 2 run: `make verify`

Expected: all rollouts and Gateway API conditions pass; both curl assertions exit 0.

- [ ] **Step 5: Verify the browser-facing payloads explicitly**

Run in terminal 2:

```bash
curl -fsS http://localhost:8080/ | grep 'Higress Gateway Demo'
curl -fsS http://localhost:8080/api/message
```

Expected: the first command finds the dashboard title; the second prints `{"message":"Hello through Higress","service":"backend-service"}` with JSON key order allowed to vary.

- [ ] **Step 6: Verify Console separately**

In terminal 3 run: `make console-forward`

Expected: `Forwarding from 127.0.0.1:8081 -> 8080` remains active, and `curl -fsS http://localhost:8081/ >/dev/null` exits 0.

- [ ] **Step 7: Record final evidence without cleanup**

Run:

```bash
git status --short
kubectl get deployments,services -n default
kubectl get deployments,services -n higress-system
kubectl get gatewayclass,gateway,httproute -A
```

Expected: Git is clean; both application Deployments are Available; Higress components are Available; Gateway API objects show accepted/programmed state. Leave the verified deployment running because the requested outcome is a locally installed gateway and services.
