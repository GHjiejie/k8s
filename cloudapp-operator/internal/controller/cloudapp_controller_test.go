package controller

import (
	"context"
	"strings"
	"testing"
	"time"

	appsv1 "k8s.io/api/apps/v1"
	corev1 "k8s.io/api/core/v1"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	apiMeta "k8s.io/apimachinery/pkg/api/meta"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/runtime"
	"k8s.io/apimachinery/pkg/types"
	"k8s.io/apimachinery/pkg/util/validation"
	"k8s.io/client-go/tools/record"
	ctrl "sigs.k8s.io/controller-runtime"
	"sigs.k8s.io/controller-runtime/pkg/client"
	"sigs.k8s.io/controller-runtime/pkg/client/fake"
	gatewayv1 "sigs.k8s.io/gateway-api/apis/v1"

	platformv1alpha1 "example.com/local-higress/cloudapp-operator/api/v1alpha1"
)

func TestReconcileCloudAppLifecycle(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	scheme := testScheme(t)
	app := testCloudApp()
	fakeClient := fake.NewClientBuilder().
		WithScheme(scheme).
		WithStatusSubresource(&platformv1alpha1.CloudApp{}, &appsv1.Deployment{}, &gatewayv1.HTTPRoute{}).
		WithObjects(app, testGateway()).
		Build()
	reconciler := &CloudAppReconciler{
		Client:   fakeClient,
		Scheme:   scheme,
		Recorder: record.NewFakeRecorder(100),
	}
	request := ctrl.Request{NamespacedName: types.NamespacedName{Namespace: app.Namespace, Name: app.Name}}

	if _, err := reconciler.Reconcile(ctx, request); err != nil {
		t.Fatalf("initial reconcile failed: %v", err)
	}

	deployment := &appsv1.Deployment{}
	mustGet(t, ctx, fakeClient, request.NamespacedName, deployment)
	if got := *deployment.Spec.Replicas; got != 2 {
		t.Fatalf("Deployment replicas = %d, want 2", got)
	}
	if got := deployment.Spec.Template.Spec.Containers[0].Image; got != "nginx:1.27-alpine" {
		t.Fatalf("Deployment image = %q, want nginx:1.27-alpine", got)
	}
	if !metav1.IsControlledBy(deployment, app) {
		t.Fatal("Deployment is not controlled by CloudApp")
	}

	service := &corev1.Service{}
	mustGet(t, ctx, fakeClient, request.NamespacedName, service)
	if got := service.Spec.Ports[0].Port; got != 80 {
		t.Fatalf("Service port = %d, want 80", got)
	}

	route := &gatewayv1.HTTPRoute{}
	mustGet(t, ctx, fakeClient, request.NamespacedName, route)
	if got := string(route.Spec.Hostnames[0]); got != "hello.localhost" {
		t.Fatalf("HTTPRoute hostname = %q, want hello.localhost", got)
	}

	currentApp := &platformv1alpha1.CloudApp{}
	mustGet(t, ctx, fakeClient, request.NamespacedName, currentApp)
	if currentApp.Status.Phase != platformv1alpha1.CloudAppPhaseProgressing {
		t.Fatalf("initial phase = %q, want Progressing", currentApp.Status.Phase)
	}
	if apiMeta.IsStatusConditionTrue(currentApp.Status.Conditions, platformv1alpha1.ConditionReady) {
		t.Fatal("CloudApp unexpectedly Ready before child statuses are ready")
	}

	deployment.Status.ObservedGeneration = deployment.Generation
	deployment.Status.Replicas = 2
	deployment.Status.UpdatedReplicas = 2
	deployment.Status.ReadyReplicas = 2
	deployment.Status.AvailableReplicas = 2
	if err := fakeClient.Status().Update(ctx, deployment); err != nil {
		t.Fatalf("update Deployment status: %v", err)
	}

	section := gatewayv1.SectionName("http")
	gatewayNamespace := gatewayv1.Namespace("higress-system")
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
	if err := fakeClient.Status().Update(ctx, route); err != nil {
		t.Fatalf("update HTTPRoute status: %v", err)
	}

	if _, err := reconciler.Reconcile(ctx, request); err != nil {
		t.Fatalf("ready reconcile failed: %v", err)
	}
	mustGet(t, ctx, fakeClient, request.NamespacedName, currentApp)
	if !apiMeta.IsStatusConditionTrue(currentApp.Status.Conditions, platformv1alpha1.ConditionReady) {
		t.Fatalf("Ready condition is not true: %#v", currentApp.Status.Conditions)
	}
	if currentApp.Status.Phase != platformv1alpha1.CloudAppPhaseReady {
		t.Fatalf("ready phase = %q, want Ready", currentApp.Status.Phase)
	}
	if currentApp.Status.Ready != "2/2" {
		t.Fatalf("ready display = %q, want 2/2", currentApp.Status.Ready)
	}
	if currentApp.Status.URL != "http://hello.localhost" {
		t.Fatalf("URL = %q, want http://hello.localhost", currentApp.Status.URL)
	}

	currentApp.Spec.Image = "nginx:1.28-alpine"
	if err := fakeClient.Update(ctx, currentApp); err != nil {
		t.Fatalf("update CloudApp image: %v", err)
	}
	if _, err := reconciler.Reconcile(ctx, request); err != nil {
		t.Fatalf("image update reconcile failed: %v", err)
	}
	mustGet(t, ctx, fakeClient, request.NamespacedName, deployment)
	if got := deployment.Spec.Template.Spec.Containers[0].Image; got != "nginx:1.28-alpine" {
		t.Fatalf("updated Deployment image = %q, want nginx:1.28-alpine", got)
	}
	mustGet(t, ctx, fakeClient, request.NamespacedName, currentApp)

	three := int32(3)
	currentApp.Spec.Replicas = &three
	if err := fakeClient.Update(ctx, currentApp); err != nil {
		t.Fatalf("scale CloudApp: %v", err)
	}
	if _, err := reconciler.Reconcile(ctx, request); err != nil {
		t.Fatalf("scale reconcile failed: %v", err)
	}
	mustGet(t, ctx, fakeClient, request.NamespacedName, deployment)
	if got := *deployment.Spec.Replicas; got != 3 {
		t.Fatalf("scaled Deployment replicas = %d, want 3", got)
	}

	if err := fakeClient.Delete(ctx, deployment); err != nil {
		t.Fatalf("delete Deployment for drift test: %v", err)
	}
	if _, err := reconciler.Reconcile(ctx, request); err != nil {
		t.Fatalf("drift recovery reconcile failed: %v", err)
	}
	mustGet(t, ctx, fakeClient, request.NamespacedName, deployment)

	mustGet(t, ctx, fakeClient, request.NamespacedName, currentApp)
	currentApp.Spec.Route.Enabled = false
	if err := fakeClient.Update(ctx, currentApp); err != nil {
		t.Fatalf("disable routing: %v", err)
	}
	if _, err := reconciler.Reconcile(ctx, request); err != nil {
		t.Fatalf("disable route reconcile failed: %v", err)
	}
	err := fakeClient.Get(ctx, request.NamespacedName, &gatewayv1.HTTPRoute{})
	if !apierrors.IsNotFound(err) {
		t.Fatalf("HTTPRoute still exists after disabling route: %v", err)
	}
}

func TestRejectedRouteMakesCloudAppDegraded(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	scheme := testScheme(t)
	app := testCloudApp()
	fakeClient := fake.NewClientBuilder().
		WithScheme(scheme).
		WithStatusSubresource(&platformv1alpha1.CloudApp{}, &appsv1.Deployment{}, &gatewayv1.HTTPRoute{}).
		WithObjects(app, testGateway()).
		Build()
	reconciler := &CloudAppReconciler{Client: fakeClient, Scheme: scheme}
	request := ctrl.Request{NamespacedName: types.NamespacedName{Namespace: app.Namespace, Name: app.Name}}
	if _, err := reconciler.Reconcile(ctx, request); err != nil {
		t.Fatalf("initial reconcile failed: %v", err)
	}

	route := &gatewayv1.HTTPRoute{}
	mustGet(t, ctx, fakeClient, request.NamespacedName, route)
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
			newRouteCondition(string(gatewayv1.RouteConditionAccepted), metav1.ConditionFalse, "NotAllowedByListeners"),
		},
	}}
	if err := fakeClient.Status().Update(ctx, route); err != nil {
		t.Fatalf("update rejected route status: %v", err)
	}
	if _, err := reconciler.Reconcile(ctx, request); err != nil {
		t.Fatalf("reconcile rejected route failed: %v", err)
	}

	currentApp := &platformv1alpha1.CloudApp{}
	mustGet(t, ctx, fakeClient, request.NamespacedName, currentApp)
	if currentApp.Status.Phase != platformv1alpha1.CloudAppPhaseDegraded {
		t.Fatalf("phase = %q, want Degraded", currentApp.Status.Phase)
	}
	routeCondition := apiMeta.FindStatusCondition(currentApp.Status.Conditions, platformv1alpha1.ConditionRouteReady)
	if routeCondition == nil || routeCondition.Reason != "NotAllowedByListeners" {
		t.Fatalf("unexpected RouteReady condition: %#v", routeCondition)
	}
}

func TestRequestsForGatewayUsesReferenceIndex(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	scheme := testScheme(t)
	matching := testCloudApp()
	nonMatching := testCloudApp()
	nonMatching.Name = "other"
	nonMatching.UID = types.UID("other-uid")
	nonMatching.Spec.Route.GatewayRef.Name = "other-gateway"
	fakeClient := fake.NewClientBuilder().
		WithScheme(scheme).
		WithObjects(matching, nonMatching).
		WithIndex(&platformv1alpha1.CloudApp{}, gatewayRefIndexField, func(object client.Object) []string {
			key := cloudAppGatewayIndexKey(object.(*platformv1alpha1.CloudApp))
			if key == "" {
				return nil
			}
			return []string{key}
		}).
		Build()
	reconciler := &CloudAppReconciler{Client: fakeClient, Scheme: scheme}
	requests := reconciler.requestsForGateway(ctx, &gatewayv1.Gateway{ObjectMeta: metav1.ObjectMeta{
		Name:      "higress-demo",
		Namespace: "higress-system",
	}})
	if len(requests) != 1 || requests[0].Name != "hello" {
		t.Fatalf("Gateway mapped requests = %#v, want only default/hello", requests)
	}
}

func TestMissingGatewaySetsExplicitCondition(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	scheme := testScheme(t)
	app := testCloudApp()
	fakeClient := fake.NewClientBuilder().
		WithScheme(scheme).
		WithStatusSubresource(&platformv1alpha1.CloudApp{}, &appsv1.Deployment{}, &gatewayv1.HTTPRoute{}).
		WithObjects(app).
		Build()
	reconciler := &CloudAppReconciler{Client: fakeClient, Scheme: scheme}
	request := ctrl.Request{NamespacedName: types.NamespacedName{Namespace: app.Namespace, Name: app.Name}}
	if _, err := reconciler.Reconcile(ctx, request); err != nil {
		t.Fatalf("reconcile with missing Gateway failed: %v", err)
	}
	current := &platformv1alpha1.CloudApp{}
	mustGet(t, ctx, fakeClient, request.NamespacedName, current)
	condition := apiMeta.FindStatusCondition(current.Status.Conditions, platformv1alpha1.ConditionRouteReady)
	if condition == nil || condition.Reason != "GatewayNotFound" {
		t.Fatalf("RouteReady condition = %#v, want GatewayNotFound", condition)
	}
	if current.Status.Phase != platformv1alpha1.CloudAppPhaseDegraded {
		t.Fatalf("phase = %q, want Degraded", current.Status.Phase)
	}
}

func TestChildResourceNameIsValidAndCollisionResistant(t *testing.T) {
	t.Parallel()
	app := &platformv1alpha1.CloudApp{ObjectMeta: metav1.ObjectMeta{Name: "hello"}}
	if got := childResourceName(app); got != "hello" {
		t.Fatalf("ordinary child name = %q, want hello", got)
	}

	dotted := &platformv1alpha1.CloudApp{ObjectMeta: metav1.ObjectMeta{Name: "hello.example"}}
	dashed := &platformv1alpha1.CloudApp{ObjectMeta: metav1.ObjectMeta{Name: "hello-example"}}
	if childResourceName(dotted) == childResourceName(dashed) {
		t.Fatal("dotted and dashed CloudApp names mapped to the same child name")
	}

	longName := strings.Repeat("a", 63) + "." + strings.Repeat("b", 63)
	longApp := &platformv1alpha1.CloudApp{ObjectMeta: metav1.ObjectMeta{Name: longName}}
	got := childResourceName(longApp)
	if len(got) > validation.DNS1123LabelMaxLength {
		t.Fatalf("long child name has %d characters, want at most 63", len(got))
	}
	if problems := validation.IsDNS1123Label(got); len(problems) != 0 {
		t.Fatalf("long child name %q is invalid: %v", got, problems)
	}
	if got != childResourceName(longApp) {
		t.Fatal("child name mapping is not deterministic")
	}
}

func testScheme(t *testing.T) *runtime.Scheme {
	t.Helper()
	scheme := runtime.NewScheme()
	for name, add := range map[string]func(*runtime.Scheme) error{
		"core":        corev1.AddToScheme,
		"apps":        appsv1.AddToScheme,
		"cloudapp":    platformv1alpha1.AddToScheme,
		"gateway-api": gatewayv1.Install,
	} {
		if err := add(scheme); err != nil {
			t.Fatalf("add %s to scheme: %v", name, err)
		}
	}
	return scheme
}

func testCloudApp() *platformv1alpha1.CloudApp {
	replicas := int32(2)
	return &platformv1alpha1.CloudApp{
		TypeMeta: metav1.TypeMeta{APIVersion: platformv1alpha1.GroupVersion.String(), Kind: "CloudApp"},
		ObjectMeta: metav1.ObjectMeta{
			Name:      "hello",
			Namespace: "default",
			UID:       types.UID("hello-uid"),
		},
		Spec: platformv1alpha1.CloudAppSpec{
			Image:         "nginx:1.27-alpine",
			Replicas:      &replicas,
			ContainerPort: 80,
			Service:       platformv1alpha1.CloudAppServiceSpec{Port: 80},
			Route: platformv1alpha1.CloudAppRouteSpec{
				Enabled:    true,
				Hostname:   "hello.localhost",
				PathPrefix: "/",
				GatewayRef: platformv1alpha1.GatewayReference{
					Name:        "higress-demo",
					Namespace:   "higress-system",
					SectionName: "http",
				},
			},
		},
	}
}

func testGateway() *gatewayv1.Gateway {
	return &gatewayv1.Gateway{
		TypeMeta: metav1.TypeMeta{APIVersion: gatewayv1.GroupVersion.String(), Kind: "Gateway"},
		ObjectMeta: metav1.ObjectMeta{
			Name:      "higress-demo",
			Namespace: "higress-system",
		},
		Spec: gatewayv1.GatewaySpec{
			GatewayClassName: "higress",
			Listeners: []gatewayv1.Listener{{
				Name:     "http",
				Protocol: gatewayv1.HTTPProtocolType,
				Port:     80,
			}},
		},
	}
}

func mustGet(t *testing.T, ctx context.Context, c client.Client, key types.NamespacedName, object client.Object) {
	t.Helper()
	if err := c.Get(ctx, key, object); err != nil {
		t.Fatalf("get %T %s: %v", object, key, err)
	}
}

func newRouteCondition(conditionType string, status metav1.ConditionStatus, reason string) metav1.Condition {
	return metav1.Condition{
		Type:               conditionType,
		Status:             status,
		Reason:             reason,
		Message:            reason,
		ObservedGeneration: 1,
		LastTransitionTime: metav1.NewTime(time.Now()),
	}
}
