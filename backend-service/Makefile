SHELL := /bin/bash

IMAGE ?= backend-service:dev
CHART := charts/backend-service
RELEASE := backend-service

.PHONY: check-tools check-context generate test lint build check-image deploy verify uninstall

check-tools:
	@for tool in docker kubectl helm go; do command -v $$tool >/dev/null || { echo "missing executable: $$tool"; exit 1; }; done

check-context: check-tools
	@test "$$(kubectl config current-context)" = "orbstack" || { echo "expected Kubernetes context orbstack"; exit 1; }
	kubectl cluster-info >/dev/null

generate:
	PATH="$$(go env GOPATH)/bin:$$PATH" buf generate

test:
	go test ./...

lint:
	@test -z "$$(gofmt -l .)" || (gofmt -l . && exit 1)
	buf lint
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
