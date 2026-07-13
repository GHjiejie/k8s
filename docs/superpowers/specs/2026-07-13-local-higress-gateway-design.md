# Local Higress Gateway Demo Design

## Goal

Build a minimal local Kubernetes demo that proves the complete request path:

```text
Browser -> Higress Gateway -> dashboard-ui -> /api/message -> backend-service
```

The demo runs on the existing OrbStack Kubernetes cluster. Both applications are deployed with independent Helm charts, and Higress routing is expressed with Kubernetes Gateway API resources. The user accesses the application at `http://localhost:8080` through a local port-forward.

## Scope

The implementation includes:

- A React/Vite frontend named `dashboard-ui`.
- A Go HTTP backend named `backend-service`.
- Local Docker images named `dashboard-ui:dev` and `backend-service:dev`.
- Independent Helm charts for the frontend, backend, and Higress routes.
- Higress 2.2.3 installed from the official Helm repository, including Higress Console.
- Kubernetes Gateway API standard CRDs pinned to v1.5.1.
- Makefiles for component-level tasks and root-level orchestration.
- Unit, Helm-rendering, and local cluster end-to-end verification.

The implementation deliberately excludes TLS, authentication, authorization, databases, persistence, CORS configuration, autoscaling, and production image registries.

## Repository Layout

All component directories are peers at the repository root. There are no root-level `apps/` or `charts/` directories.

```text
dashboard-ui/
  src/
  public/
  package.json
  Dockerfile
  Makefile
  charts/
    dashboard-ui/
      Chart.yaml
      values.yaml
      templates/

backend-service/
  cmd/
  internal/
  go.mod
  Dockerfile
  Makefile
  charts/
    backend-service/
      Chart.yaml
      values.yaml
      templates/

higress/
  Makefile
  charts/
    higress-routes/
      Chart.yaml
      values.yaml
      templates/

Makefile
README.md
```

Each component Makefile owns that component's build, test, deployment, and removal commands. The root Makefile composes those targets to provide a single workflow without duplicating their implementation.

## Namespaces and Ownership

The design uses only the existing `default` namespace for application resources and `higress-system` for Higress resources.

- `higress-system` contains Higress Controller, the Higress data-plane gateway, Higress Console, and `Gateway/higress-demo`.
- `default` contains both applications, their Services, and their `HTTPRoute` resources.
- Higress 2.2.3 Controller dynamically creates and owns cluster-scoped `GatewayClass/higress` with controller name `higress.io/gateway-controller`.

Application Helm templates do not hard-code `metadata.namespace`. Their releases default to the current Helm namespace, which is `default` in the documented workflow. The routes chart explicitly places the Gateway in `higress-system` and the HTTPRoutes in its release namespace (`default`).

## Gateway Architecture

The cluster prerequisite workflow installs the v1.5.1 standard Gateway API CRDs before installing Higress. Higress is installed from the official `higress` Helm chart at version 2.2.3 with its local profile, Console enabled, and `global.enableGatewayAPI=true` explicitly set.

Higress 2.2.3 Controller dynamically creates and owns `GatewayClass/higress` when Gateway API support is enabled. The `higress-routes` chart does not render that cluster-scoped resource; it owns only:

- `Gateway/higress-demo` in `higress-system` with an HTTP listener on port 80.
- A listener policy that permits routes from all namespaces, allowing routes in `default` to attach to the Gateway in `higress-system`.
- `HTTPRoute/dashboard-ui` in `default`, matching `PathPrefix /` and forwarding to `dashboard-ui:80`.
- `HTTPRoute/backend-service` in `default`, matching `PathPrefix /api` and forwarding to `backend-service:8080`.

Gateway API precedence selects the more specific `/api` route ahead of `/`. No path rewrite is required because the backend exposes its public API under `/api`.

With `global.local=true`, the gateway Pod binds Kubernetes node `hostPort` 80 and 443, so those ports must not be occupied by another workload. The gateway Service `higress-gateway` is exposed with `kubectl port-forward` at workstation URL `http://localhost:8080`. The Console Service `higress-console` is independently exposed at workstation URL `http://localhost:8081`; these forwarding ports are unrelated to the node hostPorts.

## dashboard-ui

`dashboard-ui` is a small React application built with Vite.

- The page displays the frontend status and requests the relative URL `/api/message` when it loads.
- A successful response displays the backend service name and the message `Hello through Higress`.
- A failed request displays an explicit error state and a retry button. It never substitutes mock success data.
- The frontend does not contain a backend hostname or Kubernetes Service address, ensuring browser API traffic goes through Higress.
- A multi-stage Dockerfile builds the Vite assets and serves them from an unprivileged Nginx runtime.
- Nginx supports single-page application fallback for frontend paths. It does not proxy `/api`.

The frontend Helm chart creates one Deployment and one ClusterIP Service. Nginx listens on container port 8080; the Service exposes it as port 80, and the liveness and readiness probes request `/` on port 8080. The chart defaults to image `dashboard-ui:dev` with `imagePullPolicy: Never`, one replica, CPU/memory requests of `10m`/`16Mi`, limits of `100m`/`64Mi`, and a restricted non-root security context.

## backend-service

`backend-service` is a lightweight Go HTTP server using the standard library.

It exposes:

- `GET /api/message`, returning JSON with `service: backend-service` and `message: Hello through Higress`.
- `GET /healthz`, used by the Kubernetes liveness probe.
- `GET /readyz`, used by the Kubernetes readiness probe.

Unknown paths return a JSON 404 response. Known paths reject unsupported methods with a JSON 405 response. The server emits basic request logs and performs graceful shutdown when Kubernetes terminates the Pod.

The backend listens on container port 8080, and its ClusterIP Service exposes port 8080. Its Helm chart defaults to image `backend-service:dev` with `imagePullPolicy: Never`, one replica, direct Pod health probes, CPU/memory requests of `10m`/`16Mi`, limits of `100m`/`64Mi`, and a restricted non-root security context.

## Images and Helm Distribution

Application images are built in the OrbStack Docker engine and consumed directly by the OrbStack Kubernetes node. They are not pushed to a registry. `imagePullPolicy: Never` makes accidental remote pulls impossible and gives an immediate, visible failure if `make build` has not produced the expected image.

The application charts are installed directly from their checked-in local chart directories. No Helm repository server is created. Higress itself is fetched from its official online Helm repository, and official Higress images are pulled from the registry configured by that chart.

## Makefile Interface

The root Makefile exposes:

- `make build`: build both local application images through the component Makefiles.
- `make test`: run frontend and backend unit tests.
- `make lint`: run frontend/backend static checks plus `helm lint` and `helm template` for all local charts.
- `make install-gateway-api`: install the pinned Gateway API CRDs.
- `make install-higress`: install or upgrade Higress 2.2.3 and Console.
- `make deploy`: deploy backend, frontend, and routes in dependency order.
- `make port-forward`: forward the Higress gateway to `localhost:8080` in the foreground.
- `make console-forward`: forward `higress-console:8080` to `localhost:8081` in the foreground.
- `make verify`: verify workloads, Gateway API status, the frontend response, and the backend response.
- `make uninstall`: remove the three local releases and Higress, retain Gateway API CRDs, and conditionally delete an unreferenced controller-owned `GatewayClass/higress` only when its controller name matches `higress.io/gateway-controller`.
- `make uninstall-gateway-api`: explicitly remove Gateway API CRDs when the user requests full cluster cleanup.

Commands that change the cluster validate required executables and the active Kubernetes context first. Build and deployment targets are composable, so a normal first-time workflow is explicit rather than hidden inside one opaque command:

Each application deploy explicitly restarts and waits for its Deployment after the Helm upgrade. This ensures rebuilding a fixed local `:dev` image replaces the Pod even though the rendered Helm manifest and image tag are unchanged.

```text
make build
make test lint
make install-gateway-api install-higress
make deploy
make port-forward
```

## Failure Handling

Helm deployments use `helm upgrade --install --wait --atomic`. Repeated commands are idempotent, and a failed upgrade rolls back to the preceding release state.

Make targets fail immediately when a required executable is missing, Kubernetes is unreachable, the current context is not `orbstack`, or a required local image does not exist. Diagnostic output identifies the failing release or Kubernetes resource and points to relevant `kubectl describe`, Event, and log commands.

Health probes contact each Pod directly and do not depend on Higress. This distinguishes application failure from routing failure. Gateway and HTTPRoute status conditions are treated as part of deployment health, not merely the existence of their resources.

Removing application releases does not implicitly remove cluster-wide Gateway API CRDs. After removing the routes and Higress releases, cleanup deletes `GatewayClass/higress` only if its controller name is exactly `higress.io/gateway-controller` and no Gateway in the cluster references it. A differently owned or referenced class is preserved with an explicit message. This cleanup is idempotent and avoids deleting shared APIs or resources as a side effect of uninstalling the demo.

## Testing and Verification

Testing has four layers:

1. Frontend unit tests cover successful API rendering, the error state, and retry behavior.
2. Go unit tests cover `/api/message`, `/healthz`, `/readyz`, JSON 404 responses, and JSON 405 responses.
3. Helm checks run `helm lint` and render every values-default path with `helm template`.
4. Local end-to-end verification checks:
   - Higress Controller, gateway, Console, and both application Deployments are Ready.
   - `GatewayClass/higress` is accepted by the Higress controller.
   - `Gateway/higress-demo` reports `Accepted=True` and `Programmed=True`.
   - Both HTTPRoutes report `Accepted=True` and `ResolvedRefs=True`.
   - `http://localhost:8080/` returns the frontend HTML.
   - `http://localhost:8080/api/message` returns the expected backend JSON.

Because `make port-forward` occupies the foreground, `make verify` is run from a second terminal while the forward is active. The README states this explicitly.

## Completion Criteria

Starting from the existing clean OrbStack Kubernetes cluster, a user following the README can build the two local images, install Gateway API and Higress, deploy all three local Helm releases, and start the gateway port-forward. Opening `http://localhost:8080` displays a React page containing the message returned by `backend-service` through Higress. Higress Console is independently accessible and shows the accepted Gateway API routes. All unit, Helm, rollout, route-condition, and HTTP verification commands pass.
