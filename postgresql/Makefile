SHELL := /bin/bash

CHART := charts/postgresql
RELEASE := postgresql

.PHONY: check-tools check-context lint deploy verify uninstall

check-tools:
	@for tool in kubectl helm; do command -v $$tool >/dev/null || { echo "missing executable: $$tool"; exit 1; }; done

check-context: check-tools
	@test "$$(kubectl config current-context)" = "orbstack" || { echo "expected Kubernetes context orbstack"; exit 1; }
	kubectl cluster-info >/dev/null

lint:
	helm lint $(CHART)
	helm template $(RELEASE) $(CHART) --namespace default >/dev/null

deploy: check-context
	helm upgrade --install $(RELEASE) $(CHART) --namespace default --wait --atomic --timeout 5m

verify: check-context
	kubectl rollout status statefulset/$(RELEASE) --namespace default --timeout=120s

uninstall: check-context
	helm uninstall $(RELEASE) --namespace default --ignore-not-found
