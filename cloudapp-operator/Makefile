SHELL := /bin/bash

IMG ?= cloudapp-operator:dev
CONTROLLER_GEN_VERSION ?= v0.20.0
CONTROLLER_GEN := go run sigs.k8s.io/controller-tools/cmd/controller-gen@$(CONTROLLER_GEN_VERSION)
SETUP_ENVTEST_VERSION ?= v0.24.1
SETUP_ENVTEST := go run sigs.k8s.io/controller-runtime/tools/setup-envtest@$(SETUP_ENVTEST_VERSION)
ENVTEST_K8S_VERSION ?= 1.35.x

.PHONY: all manifests generate fmt vet lint test test-envtest build run install uninstall docker-build deploy undeploy sync-helm-crd e2e

all: test build

manifests:
	$(CONTROLLER_GEN) rbac:roleName=manager-role crd paths="./..." output:crd:artifacts:config=config/crd/bases output:rbac:artifacts:config=config/rbac
	mkdir -p charts/cloudapp-operator/crds
	cp config/crd/bases/platform.example.com_cloudapps.yaml charts/cloudapp-operator/crds/platform.example.com_cloudapps.yaml

generate:
	$(CONTROLLER_GEN) object paths="./api/..."

fmt:
	gofmt -w $$(find . -name '*.go' -not -path './vendor/*')

vet:
	go vet ./...

lint: manifests
	test -z "$$(gofmt -l $$(find . -name '*.go' -not -path './vendor/*'))"
	go vet ./...
	kubectl kustomize config/default >/dev/null
	helm lint charts/cloudapp-operator
	helm template cloudapp-operator charts/cloudapp-operator --namespace cloudapp-operator-system --include-crds >/dev/null

test: generate manifests fmt vet
	go test ./... -coverprofile cover.out

test-envtest: generate manifests fmt vet
	KUBEBUILDER_ASSETS="$$($(SETUP_ENVTEST) use -p path $(ENVTEST_K8S_VERSION))" \
	GATEWAY_API_CRD_PATH="$$(go list -m -f '{{.Dir}}' sigs.k8s.io/gateway-api)/config/crd/standard" \
	go test -tags=integration ./internal/controller -run '^TestEnvtestReconciliation$$' -count=1

build: generate fmt vet
	go build -o bin/manager ./cmd

run: manifests generate fmt vet
	go run ./cmd

install: manifests
	kubectl apply -k config/crd

uninstall:
	kubectl delete -k config/crd --ignore-not-found=true

docker-build: test
	docker build -t $(IMG) .

deploy: manifests
	kubectl apply -k config/default
	kubectl -n cloudapp-operator-system set image deployment/cloudapp-operator-controller-manager manager=$(IMG)
	kubectl -n cloudapp-operator-system rollout restart deployment/cloudapp-operator-controller-manager
	kubectl -n cloudapp-operator-system rollout status deployment/cloudapp-operator-controller-manager --timeout=120s

undeploy:
	kubectl delete -k config/default --ignore-not-found=true

sync-helm-crd: manifests

e2e:
	bash test/e2e/cloudapp-e2e.sh
