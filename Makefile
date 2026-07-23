SHELL := /bin/bash

.PHONY: build test lint install-gateway-api install-higress deploy verify reset-store-for-store-smoke port-forward console-forward uninstall uninstall-gateway-api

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
	$(MAKE) -C postgresql lint
	$(MAKE) -C higress lint

install-gateway-api:
	$(MAKE) -C higress install-gateway-api

install-higress:
	$(MAKE) -C higress install-higress

deploy:
	$(MAKE) -C postgresql deploy
	$(MAKE) -C backend-service deploy
	$(MAKE) -C dashboard-ui deploy
	$(MAKE) -C higress deploy

verify:
	$(MAKE) -C postgresql verify
	$(MAKE) -C backend-service verify
	$(MAKE) -C dashboard-ui verify
	$(MAKE) -C higress verify
	curl -fsS http://localhost:8080/ | grep -q '鲜果小铺'
	$(MAKE) reset-store-for-store-smoke
	bash tests/store-api-e2e.sh

reset-store-for-store-smoke:
	kubectl exec -i statefulset/postgresql --namespace default -- sh -c 'psql -v ON_ERROR_STOP=1 -U "$$POSTGRES_USER" -d "$$POSTGRES_DB"' < tests/reset-store-smoke.sql
	@deadline=$$((SECONDS + 60)); \
	until curl -fsS http://localhost:8080/api/products >/dev/null 2>&1; do \
		if (( SECONDS >= deadline )); then \
			echo "Timed out waiting for backend-service through Higress" >&2; \
			exit 1; \
		fi; \
		sleep 1; \
	done

port-forward:
	$(MAKE) -C higress port-forward

console-forward:
	$(MAKE) -C higress console-forward

uninstall:
	$(MAKE) -C higress uninstall
	$(MAKE) -C dashboard-ui uninstall
	$(MAKE) -C backend-service uninstall
	$(MAKE) -C postgresql uninstall

uninstall-gateway-api:
	$(MAKE) -C higress uninstall-gateway-api
