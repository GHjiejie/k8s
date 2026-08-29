// Package controller contains the CloudApp reconciliation loop.
package controller

import (
	"context"
	"errors"
	"fmt"

	appsv1 "k8s.io/api/apps/v1"
	corev1 "k8s.io/api/core/v1"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	"k8s.io/apimachinery/pkg/runtime"
	"k8s.io/apimachinery/pkg/types"
	"k8s.io/client-go/tools/record"
	ctrl "sigs.k8s.io/controller-runtime"
	"sigs.k8s.io/controller-runtime/pkg/client"
	"sigs.k8s.io/controller-runtime/pkg/controller/controllerutil"
	"sigs.k8s.io/controller-runtime/pkg/handler"
	"sigs.k8s.io/controller-runtime/pkg/reconcile"
	gatewayv1 "sigs.k8s.io/gateway-api/apis/v1"

	platformv1alpha1 "example.com/local-higress/cloudapp-operator/api/v1alpha1"
)

// +kubebuilder:rbac:groups=platform.example.com,resources=cloudapps,verbs=get;list;watch
// +kubebuilder:rbac:groups=platform.example.com,resources=cloudapps/status,verbs=get;update;patch
// +kubebuilder:rbac:groups=apps,resources=deployments,verbs=get;list;watch;create;update;patch;delete
// +kubebuilder:rbac:groups="",resources=services,verbs=get;list;watch;create;update;patch;delete
// +kubebuilder:rbac:groups="",resources=events,verbs=create;patch
// +kubebuilder:rbac:groups=gateway.networking.k8s.io,resources=httproutes,verbs=get;list;watch;create;update;patch;delete
// +kubebuilder:rbac:groups=gateway.networking.k8s.io,resources=gateways,verbs=get;list;watch

// CloudAppReconciler reconciles CloudApp resources.
type CloudAppReconciler struct {
	client.Client
	Scheme   *runtime.Scheme
	Recorder record.EventRecorder
}

// Reconcile makes the generated Deployment, Service, HTTPRoute, and CloudApp status converge.
func (r *CloudAppReconciler) Reconcile(ctx context.Context, req ctrl.Request) (ctrl.Result, error) {
	log := ctrl.LoggerFrom(ctx)
	app := &platformv1alpha1.CloudApp{}
	if err := r.Get(ctx, req.NamespacedName, app); err != nil {
		return ctrl.Result{}, client.IgnoreNotFound(err)
	}
	if !app.DeletionTimestamp.IsZero() {
		return ctrl.Result{}, nil
	}

	if err := validateCloudApp(app); err != nil {
		r.recordWarning(app, "InvalidSpec", err)
		return ctrl.Result{}, r.updateFailureStatus(ctx, app, "InvalidSpec", err)
	}

	deployment, deploymentOperation, err := r.reconcileDeployment(ctx, app)
	if err != nil {
		return ctrl.Result{}, r.handleReconcileError(ctx, app, "DeploymentReconcileFailed", err)
	}
	r.recordOperation(app, "Deployment", deploymentOperation)

	service, serviceOperation, err := r.reconcileService(ctx, app)
	if err != nil {
		return ctrl.Result{}, r.handleReconcileError(ctx, app, "ServiceReconcileFailed", err)
	}
	r.recordOperation(app, "Service", serviceOperation)

	route, routeOperation, err := r.reconcileHTTPRoute(ctx, app)
	if err != nil {
		return ctrl.Result{}, r.handleReconcileError(ctx, app, "HTTPRouteReconcileFailed", err)
	}
	r.recordOperation(app, "HTTPRoute", routeOperation)

	gatewayPresent, err := r.gatewayPresent(ctx, app)
	if err != nil {
		return ctrl.Result{}, r.handleReconcileError(ctx, app, "GatewayReadFailed", err)
	}
	if err := r.updateStatus(ctx, app, deployment, service, route, gatewayPresent); err != nil {
		if apierrors.IsConflict(err) {
			log.V(1).Info("status changed concurrently; retrying")
			return ctrl.Result{Requeue: true}, nil
		}
		return ctrl.Result{}, fmt.Errorf("update CloudApp status: %w", err)
	}
	return ctrl.Result{}, nil
}

func (r *CloudAppReconciler) gatewayPresent(ctx context.Context, app *platformv1alpha1.CloudApp) (bool, error) {
	if !app.Spec.Route.Enabled {
		return true, nil
	}
	gateway := &gatewayv1.Gateway{}
	err := r.Get(ctx, types.NamespacedName{
		Namespace: desiredGatewayNamespace(app),
		Name:      app.Spec.Route.GatewayRef.Name,
	}, gateway)
	if apierrors.IsNotFound(err) {
		return false, nil
	}
	if err != nil {
		return false, fmt.Errorf("get referenced Gateway: %w", err)
	}
	return true, nil
}

func (r *CloudAppReconciler) handleReconcileError(ctx context.Context, app *platformv1alpha1.CloudApp, reason string, reconcileErr error) error {
	r.recordWarning(app, reason, reconcileErr)
	statusErr := r.updateFailureStatus(ctx, app, reason, reconcileErr)
	if statusErr != nil {
		return errors.Join(reconcileErr, fmt.Errorf("update failure status: %w", statusErr))
	}
	return reconcileErr
}

func (r *CloudAppReconciler) recordOperation(app *platformv1alpha1.CloudApp, kind string, operation controllerutil.OperationResult) {
	if r.Recorder == nil || operation == controllerutil.OperationResultNone {
		return
	}
	r.Recorder.Eventf(app, corev1.EventTypeNormal, "ResourceReconciled", "%s was %s", kind, operation)
}

func (r *CloudAppReconciler) recordWarning(app *platformv1alpha1.CloudApp, reason string, err error) {
	if r.Recorder != nil {
		r.Recorder.Event(app, corev1.EventTypeWarning, reason, err.Error())
	}
}

// SetupWithManager registers the primary and owned-resource watches plus a Gateway reference index.
func (r *CloudAppReconciler) SetupWithManager(mgr ctrl.Manager) error {
	if err := mgr.GetFieldIndexer().IndexField(context.Background(), &platformv1alpha1.CloudApp{}, gatewayRefIndexField, func(raw client.Object) []string {
		app := raw.(*platformv1alpha1.CloudApp)
		key := cloudAppGatewayIndexKey(app)
		if key == "" {
			return nil
		}
		return []string{key}
	}); err != nil {
		return fmt.Errorf("index CloudApp gateway references: %w", err)
	}

	return ctrl.NewControllerManagedBy(mgr).
		For(&platformv1alpha1.CloudApp{}).
		Owns(&appsv1.Deployment{}).
		Owns(&corev1.Service{}).
		Owns(&gatewayv1.HTTPRoute{}).
		Watches(
			&gatewayv1.Gateway{},
			handler.EnqueueRequestsFromMapFunc(r.requestsForGateway),
		).
		Complete(r)
}

func (r *CloudAppReconciler) requestsForGateway(ctx context.Context, object client.Object) []reconcile.Request {
	gateway, ok := object.(*gatewayv1.Gateway)
	if !ok {
		return nil
	}
	apps := &platformv1alpha1.CloudAppList{}
	key := gatewayIndexKey(gateway.Namespace, gateway.Name)
	if err := r.List(ctx, apps, client.MatchingFields{gatewayRefIndexField: key}); err != nil {
		ctrl.LoggerFrom(ctx).Error(err, "unable to list CloudApps for Gateway", "gateway", key)
		return nil
	}
	requests := make([]reconcile.Request, 0, len(apps.Items))
	for i := range apps.Items {
		requests = append(requests, reconcile.Request{NamespacedName: types.NamespacedName{
			Namespace: apps.Items[i].Namespace,
			Name:      apps.Items[i].Name,
		}})
	}
	return requests
}
