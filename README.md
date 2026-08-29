# Local Higress Fruit Store

This repository deploys a React fruit store and Go backend through Higress Gateway API on the local OrbStack Kubernetes cluster. The store offers 20 fruits and five filter dimensions: keyword, category, price range, in-stock availability, and price order.

The backend is authoritative for users, sessions, the catalog, stock, carts, and orders. PostgreSQL stores all application state on a persistent volume; restarting the backend or PostgreSQL does not reset it. The browser persists only opaque cart and session tokens in `localStorage`; user passwords are stored as bcrypt hashes and session tokens are stored as SHA-256 hashes. Checkout supports WeChat Pay, Alipay, and bank card, but all three payment flows are simulated and do not contact a payment provider.

## Prerequisites

- OrbStack Kubernetes is enabled and `kubectl config current-context` prints `orbstack`.
- Docker, kubectl, Helm 4, curl, Node.js 22.12+, npm, and Go 1.26+ are installed.
- Local ports 8080 and 8081 are available for the two port-forwards.
- Kubernetes node ports 80 and 443 are available. Higress `global.local=true` binds the gateway Pod to these ports with `hostPort`.
- Internet access is available for npm packages, container base images, Gateway API CRDs, and the official Higress chart/images.

## Build and test

```bash
make build
make test
make lint
```

Application images remain local as `dashboard-ui:dev` and `backend-service:dev`.

## CloudApp custom resource

The repository also contains a Go-based Kubernetes operator under `cloudapp-operator`. It adds the namespaced `CloudApp` API and reconciles each instance into a Deployment, Service, and optional Gateway API HTTPRoute.

Build and test it through the root Makefile:

```bash
make operator-test
make operator-test-envtest
```

For local controller development against the current OrbStack context:

```bash
make operator-install
make operator-run
```

In another terminal, create the sample and use native Kubernetes commands:

```bash
kubectl apply -f cloudapp-operator/config/samples/platform_v1alpha1_cloudapp.yaml
kubectl get cloudapps
kubectl scale cloudapp hello --replicas=3
kubectl wait --for=condition=Ready cloudapp/hello --timeout=120s
```

For an in-cluster controller and the full drift, scale, route, and garbage-collection test:

```bash
make -C cloudapp-operator docker-build IMG=cloudapp-operator:dev
make operator-deploy
make operator-e2e
```

See `cloudapp-operator/README.md` for API and packaging details. The operator does not install or remove the repository's shared Gateway API CRDs.

The user API contract is defined in `backend-service/proto/user/v1/user.proto`. After changing it, regenerate the Go gRPC server and HTTP gateway bindings with:

```bash
cd backend-service
make generate
```

The backend serves gRPC internally on `127.0.0.1:9091` and exposes its JSON/HTTP gateway together with the existing API on port `9090`. The React frontend uses Axios for these requests. Available user routes are:

- `POST /api/users/register`
- `POST /api/users/login`
- `GET /api/users/me`
- `PATCH /api/users/me`
- `DELETE /api/users/me`

The three `/me` routes require `Authorization: Bearer <session-token>`.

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

The PostgreSQL StatefulSet, Secret, PVC, and Service, along with the application Deployments, Services, and HTTPRoutes, are installed in `default`. The existing Higress release and Gateway remain in `higress-system`.

Each application deploy restarts and waits for its Deployment, so a newly rebuilt local `:dev` image is loaded even though its image tag is unchanged.

The backend reads `DATABASE_URL` from the `postgresql` Secret. For local development outside Kubernetes, it defaults to `postgres://fruit_store:fruit_store@localhost:5432/fruit_store?sslmode=disable`; set `DATABASE_URL` to override it.

## Access the application

Keep this running in terminal 1:

```bash
make port-forward
```

Open the fruit store at http://localhost:8080.

In terminal 2, verify the rollouts, Gateway/HTTPRoute conditions, store HTML, and public API purchase flow:

```bash
make verify
```

`make verify` first checks the database, application rollouts, Gateway, routes, and store HTML. Immediately before its paid public-API smoke test, it clears the smoke-test carts/orders and restores the Red Fuji stock directly in PostgreSQL. The smoke test then creates a cart through the public Higress `/api` route, buys two Red Fuji apples with simulated WeChat Pay, checks the paid order total, and confirms that checkout emptied the cart.

To open Higress Console, keep this running in another terminal:

```bash
make console-forward
```

Open Higress Console at http://localhost:8081.

## Browser acceptance

Test once at desktop width and once at a viewport no wider than 560px:

1. Filter the catalog, add an in-stock fruit, and change its cart quantity.
2. Register an account, log out, log back in, and update the nickname or password.
3. Open checkout, enter the recipient, 11-digit mobile number, and address, select a simulated payment method, and confirm payment.
4. Confirm the success dialog contains the order number, time, line items, total, payment method, and delivery details; then continue shopping.
5. Confirm the cart is empty and the purchased fruit has lower stock. Also inspect the sold-out and low-stock states.

Desktop uses three columns for filters, products, and cart. Mobile uses a bottom cart drawer. At both sizes, confirm dialogs work from the keyboard, focus returns to the control that opened them, the page has no horizontal overflow, the browser console/network log has no errors, and no external image requests are made.

## Troubleshooting

```bash
kubectl get pods -A
kubectl get gatewayclass,gateway,httproute -A
kubectl describe gateway higress-demo -n higress-system
kubectl get httproute dashboard-ui backend-service -n default -o yaml
kubectl get events -A --sort-by=.lastTimestamp
kubectl get statefulset,pvc,secret -n default
kubectl logs -n higress-system deployment/higress-controller
kubectl logs -n default deployment/backend-service
```

If a Pod reports `ErrImageNeverPull`, run `make build` and then `make deploy`.

If `higress-gateway` remains Pending, inspect its scheduling events. The local Higress profile requires node `hostPort` 80 and 443; another workload using either port prevents the gateway Pod from scheduling. Ports 8080 and 8081 are only the workstation-side port-forward ports and do not resolve a node `hostPort` conflict.

## Cleanup

Remove applications, PostgreSQL resources, routes, and Higress while retaining Gateway API CRDs. The PostgreSQL PVC is retained by Kubernetes so the database volume is not removed by the Helm uninstall. Cleanup also deletes the controller-owned `GatewayClass/higress` only when its controller name is exactly `higress.io/gateway-controller` and no remaining Gateway references it; otherwise it is preserved with an explanatory message:

```bash
make uninstall
```

Remove the cluster-wide Gateway API CRDs only when no other workload uses them:

```bash
make uninstall-gateway-api
```
