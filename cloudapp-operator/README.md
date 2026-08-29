# CloudApp Operator

CloudApp Operator adds the namespaced `CloudApp` API to Kubernetes. A `CloudApp` is the source of truth for one Deployment, one ClusterIP Service, and an optional Gateway API HTTPRoute.

The implementation uses the tutorial API group `platform.example.com`. Replace that group and the Kubebuilder domain with a DNS domain you control before publishing the API outside this local project.

## Prerequisites

- Go 1.26 or newer (the module itself targets Go 1.25; the envtest setup tool requires Go 1.26)
- Docker
- kubectl with access to a Kubernetes cluster
- Gateway API v1 CRDs when `spec.route.enabled` is true

The operator deliberately does not install or remove Gateway API CRDs. This repository's existing Higress installation owns those cluster-wide prerequisites.

## Local development

Install the CloudApp CRD and run the controller against the current kubeconfig context:

```bash
make install
make run
```

In another terminal, create the sample and inspect it:

```bash
kubectl apply -f config/samples/platform_v1alpha1_cloudapp.yaml
kubectl get cloudapps
kubectl describe cloudapp hello
kubectl wait --for=condition=Ready cloudapp/hello --timeout=120s
```

Scale through the native CRD scale subresource:

```bash
kubectl scale cloudapp hello --replicas=3
```

## In-cluster deployment

OrbStack can run the local development image without pushing it:

```bash
make docker-build IMG=cloudapp-operator:dev
make deploy IMG=cloudapp-operator:dev
kubectl rollout status -n cloudapp-operator-system deployment/cloudapp-operator-controller-manager
```

The development manager manifest uses `imagePullPolicy: Never`. Change it to `IfNotPresent` for a registry-hosted image.

The same installation is available as a Helm chart under `charts/cloudapp-operator`. Helm installs CRDs from the chart's `crds` directory but does not upgrade or delete those CRDs automatically; run `make manifests` and apply CRD upgrades deliberately before upgrading a release.

## Reconciliation rules

- Missing owned resources are recreated.
- Managed fields on Deployment, Service, and HTTPRoute converge back to the CloudApp spec.
- Disabling routing deletes only an HTTPRoute controlled by that CloudApp.
- Deployment and HTTPRoute status changes update CloudApp conditions.
- Deleting a CloudApp relies on Kubernetes garbage collection through owner references; no finalizer is needed for these in-cluster children.

The aggregate `Ready` condition is true only when the Deployment has observed the desired generation and all desired replicas are available, and the HTTPRoute is both `Accepted` and `ResolvedRefs` when routing is enabled.
