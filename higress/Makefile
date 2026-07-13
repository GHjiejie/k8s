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
