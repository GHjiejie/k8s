# Local Higress Gateway Demo

This repository deploys a React dashboard and Go backend through Higress Gateway API on the local OrbStack Kubernetes cluster.

## Prerequisites

- OrbStack Kubernetes is enabled and `kubectl config current-context` prints `orbstack`.
- Docker, kubectl, Helm 4, curl, Node.js 22+, npm, and Go 1.24+ are installed.
- Ports 8080 and 8081 are available.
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

## Cleanup

Remove applications, routes, and Higress while retaining Gateway API CRDs:

```bash
make uninstall
```

Remove the cluster-wide Gateway API CRDs only when no other workload uses them:

```bash
make uninstall-gateway-api
```
