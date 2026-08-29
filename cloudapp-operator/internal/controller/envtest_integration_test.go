//go:build integration

package controller

import (
	"context"
	"fmt"
	"os"
	"path/filepath"
	"testing"
	"time"

	appsv1 "k8s.io/api/apps/v1"
	corev1 "k8s.io/api/core/v1"
	apiMeta "k8s.io/apimachinery/pkg/api/meta"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/types"
	"k8s.io/client-go/tools/record"
	ctrl "sigs.k8s.io/controller-runtime"
	"sigs.k8s.io/controller-runtime/pkg/client"
	"sigs.k8s.io/controller-runtime/pkg/envtest"
	metricsserver "sigs.k8s.io/controller-runtime/pkg/metrics/server"
	gatewayv1 "sigs.k8s.io/gateway-api/apis/v1"

	platformv1alpha1 "example.com/local-higress/cloudapp-operator/api/v1alpha1"
)

func TestEnvtestReconciliation(t *testing.T) {
	gatewayCRDPath := os.Getenv("GATEWAY_API_CRD_PATH")
	if gatewayCRDPath == "" {
		t.Fatal("GATEWAY_API_CRD_PATH must point to the Gateway API standard CRD directory")
	}
	cloudAppCRDPath, err := filepath.Abs(filepath.Join("..", "..", "config", "crd", "bases"))
	if err != nil {
		t.Fatalf("resolve CloudApp CRD path: %v", err)
	}

	testEnvironment := &envtest.Environment{
		CRDDirectoryPaths:     []string{cloudAppCRDPath, gatewayCRDPath},
		ErrorIfCRDPathMissing: true,
	}
	config, err := testEnvironment.Start()
	if err != nil {
		t.Fatalf("start envtest: %v", err)
	}
	t.Cleanup(func() {
		if stopErr := testEnvironment.Stop(); stopErr != nil {
			t.Errorf("stop envtest: %v", stopErr)
		}
	})

	scheme := testScheme(t)
	manager, err := ctrl.NewManager(config, ctrl.Options{
		Scheme:                 scheme,
		Metrics:                metricsserver.Options{BindAddress: "0"},
		HealthProbeBindAddress: "0",
	})
	if err != nil {
		t.Fatalf("create manager: %v", err)
	}
	reconciler := &CloudAppReconciler{
		Client:   manager.GetClient(),
		Scheme:   manager.GetScheme(),
		Recorder: record.NewFakeRecorder(100),
	}
	if err := reconciler.SetupWithManager(manager); err != nil {
		t.Fatalf("set up CloudApp controller: %v", err)
	}

	ctx, cancel := context.WithCancel(context.Background())
	t.Cleanup(cancel)
	managerErrors := make(chan error, 1)
	go func() {
		managerErrors <- manager.Start(ctx)
	}()
	if !manager.GetCache().WaitForCacheSync(ctx) {
		t.Fatal("manager cache did not synchronize")
	}

	if err := manager.GetClient().Create(ctx, &corev1.Namespace{ObjectMeta: metav1.ObjectMeta{Name: "higress-system"}}); err != nil {
		t.Fatalf("create Gateway namespace: %v", err)
	}
	if err := manager.GetClient().Create(ctx, testGateway()); err != nil {
		t.Fatalf("create Gateway: %v", err)
	}
	app := testCloudApp()
	app.ResourceVersion = ""
	app.UID = ""
	if err := manager.GetClient().Create(ctx, app); err != nil {
		t.Fatalf("create CloudApp: %v", err)
	}
	key := types.NamespacedName{Namespace: app.Namespace, Name: app.Name}

	waitFor(t, 15*time.Second, func() (bool, error) {
		objects := []client.Object{&appsv1.Deployment{}, &corev1.Service{}, &gatewayv1.HTTPRoute{}}
		for _, object := range objects {
			if err := manager.GetClient().Get(ctx, key, object); err != nil {
				return false, client.IgnoreNotFound(err)
			}
		}
		return true, nil
	})

	deployment := &appsv1.Deployment{}
	if err := manager.GetClient().Get(ctx, key, deployment); err != nil {
		t.Fatalf("get Deployment: %v", err)
	}
	deployment.Status.ObservedGeneration = deployment.Generation
	deployment.Status.Replicas = 2
	deployment.Status.UpdatedReplicas = 2
	deployment.Status.ReadyReplicas = 2
	deployment.Status.AvailableReplicas = 2
	if err := manager.GetClient().Status().Update(ctx, deployment); err != nil {
		t.Fatalf("update Deployment status: %v", err)
	}

	route := &gatewayv1.HTTPRoute{}
	if err := manager.GetClient().Get(ctx, key, route); err != nil {
		t.Fatalf("get HTTPRoute: %v", err)
	}
	gatewayNamespace := gatewayv1.Namespace("higress-system")
	section := gatewayv1.SectionName("http")
	route.Status.Parents = []gatewayv1.RouteParentStatus{{
		ParentRef: gatewayv1.ParentReference{
			Name:        gatewayv1.ObjectName("higress-demo"),
			Namespace:   &gatewayNamespace,
			SectionName: &section,
		},
		ControllerName: "higress.io/gateway-controller",
		Conditions: []metav1.Condition{
			newRouteCondition(string(gatewayv1.RouteConditionAccepted), metav1.ConditionTrue, "Accepted"),
			newRouteCondition(string(gatewayv1.RouteConditionResolvedRefs), metav1.ConditionTrue, "ResolvedRefs"),
		},
	}}
	if err := manager.GetClient().Status().Update(ctx, route); err != nil {
		t.Fatalf("update HTTPRoute status: %v", err)
	}

	waitFor(t, 15*time.Second, func() (bool, error) {
		current := &platformv1alpha1.CloudApp{}
		if err := manager.GetClient().Get(ctx, key, current); err != nil {
			return false, err
		}
		return current.Status.ObservedGeneration == current.Generation &&
			apiMeta.IsStatusConditionTrue(current.Status.Conditions, platformv1alpha1.ConditionReady), nil
	})

	cancel()
	select {
	case managerErr := <-managerErrors:
		if managerErr != nil {
			t.Fatalf("manager stopped with error: %v", managerErr)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("manager did not stop after cancellation")
	}
}

func waitFor(t *testing.T, timeout time.Duration, check func() (bool, error)) {
	t.Helper()
	deadline := time.Now().Add(timeout)
	var lastErr error
	for time.Now().Before(deadline) {
		ready, err := check()
		if err != nil {
			lastErr = err
		} else if ready {
			return
		}
		time.Sleep(100 * time.Millisecond)
	}
	if lastErr != nil {
		t.Fatalf("condition not met before timeout: %v", lastErr)
	}
	t.Fatal(fmt.Sprintf("condition not met before %s timeout", timeout))
}
