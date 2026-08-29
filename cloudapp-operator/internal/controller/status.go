package controller

import (
	"context"
	"fmt"
	"strings"

	appsv1 "k8s.io/api/apps/v1"
	corev1 "k8s.io/api/core/v1"
	"k8s.io/apimachinery/pkg/api/equality"
	apiMeta "k8s.io/apimachinery/pkg/api/meta"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"sigs.k8s.io/controller-runtime/pkg/client"
	gatewayv1 "sigs.k8s.io/gateway-api/apis/v1"

	platformv1alpha1 "example.com/local-higress/cloudapp-operator/api/v1alpha1"
)

func (r *CloudAppReconciler) updateStatus(
	ctx context.Context,
	app *platformv1alpha1.CloudApp,
	deployment *appsv1.Deployment,
	service *corev1.Service,
	route *gatewayv1.HTTPRoute,
	gatewayPresent bool,
) error {
	base := app.DeepCopy()
	desired := desiredReplicas(app)

	app.Status.ObservedGeneration = app.Generation
	app.Status.Selector = selectorString(app)
	app.Status.Ready = fmt.Sprintf("%d/%d", deployment.Status.ReadyReplicas, desired)
	app.Status.Replicas = deployment.Status.Replicas
	app.Status.ReadyReplicas = deployment.Status.ReadyReplicas
	app.Status.URL = routeURL(app)

	resourcesReady := deployment != nil && service != nil && (!app.Spec.Route.Enabled || route != nil)
	setCondition(app, platformv1alpha1.ConditionResourcesReady, boolStatus(resourcesReady), conditionReason(resourcesReady, "ResourcesPresent", "ResourcesMissing"), conditionMessage(resourcesReady, "All managed resources are present", "One or more managed resources are missing"))

	deploymentReady, deploymentDegraded, deploymentReason, deploymentMessage := deploymentReadiness(deployment, desired)
	setCondition(app, platformv1alpha1.ConditionDeploymentReady, boolStatus(deploymentReady), deploymentReason, deploymentMessage)

	routeReady, routeDegraded, routeReason, routeMessage := routeReadiness(app, route, gatewayPresent)
	setCondition(app, platformv1alpha1.ConditionRouteReady, boolStatus(routeReady), routeReason, routeMessage)

	ready := resourcesReady && deploymentReady && routeReady
	setCondition(app, platformv1alpha1.ConditionReady, boolStatus(ready), conditionReason(ready, "Ready", "NotReady"), conditionMessage(ready, "CloudApp is ready", "CloudApp is waiting for its managed resources"))

	switch {
	case ready:
		app.Status.Phase = platformv1alpha1.CloudAppPhaseReady
	case deploymentDegraded || routeDegraded:
		app.Status.Phase = platformv1alpha1.CloudAppPhaseDegraded
	default:
		app.Status.Phase = platformv1alpha1.CloudAppPhaseProgressing
	}

	if equality.Semantic.DeepEqual(base.Status, app.Status) {
		return nil
	}
	return r.Status().Patch(ctx, app, client.MergeFrom(base))
}

func (r *CloudAppReconciler) updateFailureStatus(
	ctx context.Context,
	app *platformv1alpha1.CloudApp,
	reason string,
	err error,
) error {
	base := app.DeepCopy()
	app.Status.ObservedGeneration = app.Generation
	app.Status.Phase = platformv1alpha1.CloudAppPhaseDegraded
	app.Status.Selector = selectorString(app)
	app.Status.Ready = fmt.Sprintf("%d/%d", app.Status.ReadyReplicas, desiredReplicas(app))
	setCondition(app, platformv1alpha1.ConditionReady, metav1.ConditionFalse, reason, err.Error())
	if equality.Semantic.DeepEqual(base.Status, app.Status) {
		return nil
	}
	return r.Status().Patch(ctx, app, client.MergeFrom(base))
}

func setCondition(app *platformv1alpha1.CloudApp, conditionType string, status metav1.ConditionStatus, reason, message string) {
	apiMeta.SetStatusCondition(&app.Status.Conditions, metav1.Condition{
		Type:               conditionType,
		Status:             status,
		Reason:             reason,
		Message:            message,
		ObservedGeneration: app.Generation,
	})
}

func boolStatus(value bool) metav1.ConditionStatus {
	if value {
		return metav1.ConditionTrue
	}
	return metav1.ConditionFalse
}

func conditionReason(value bool, trueReason, falseReason string) string {
	if value {
		return trueReason
	}
	return falseReason
}

func conditionMessage(value bool, trueMessage, falseMessage string) string {
	if value {
		return trueMessage
	}
	return falseMessage
}

func deploymentReadiness(deployment *appsv1.Deployment, desired int32) (ready bool, degraded bool, reason string, message string) {
	for _, condition := range deployment.Status.Conditions {
		if condition.Type == appsv1.DeploymentProgressing && condition.Status == corev1.ConditionFalse && condition.Reason == "ProgressDeadlineExceeded" {
			return false, true, condition.Reason, condition.Message
		}
	}

	observed := deployment.Status.ObservedGeneration >= deployment.Generation
	if desired == 0 {
		ready = observed && deployment.Status.Replicas == 0
	} else {
		ready = observed && deployment.Status.UpdatedReplicas >= desired && deployment.Status.AvailableReplicas >= desired
	}
	if ready {
		return true, false, "DeploymentAvailable", fmt.Sprintf("Deployment has %d available replicas", deployment.Status.AvailableReplicas)
	}
	return false, false, "DeploymentProgressing", fmt.Sprintf("Deployment has %d/%d ready replicas", deployment.Status.ReadyReplicas, desired)
}

func routeReadiness(app *platformv1alpha1.CloudApp, route *gatewayv1.HTTPRoute, gatewayPresent bool) (ready bool, degraded bool, reason string, message string) {
	if !app.Spec.Route.Enabled {
		return true, false, "RoutingDisabled", "HTTP routing is disabled"
	}
	if !gatewayPresent {
		return false, true, "GatewayNotFound", fmt.Sprintf("Gateway %s/%s does not exist", desiredGatewayNamespace(app), app.Spec.Route.GatewayRef.Name)
	}
	if route == nil {
		return false, false, "HTTPRouteMissing", "HTTPRoute has not been created"
	}

	for _, parent := range route.Status.Parents {
		if !matchesGatewayParent(app, parent.ParentRef) {
			continue
		}
		accepted := findRouteCondition(parent.Conditions, string(gatewayv1.RouteConditionAccepted))
		resolved := findRouteCondition(parent.Conditions, string(gatewayv1.RouteConditionResolvedRefs))
		if accepted != nil && accepted.Status == metav1.ConditionFalse {
			return false, true, accepted.Reason, accepted.Message
		}
		if resolved != nil && resolved.Status == metav1.ConditionFalse {
			return false, true, resolved.Reason, resolved.Message
		}
		if accepted != nil && accepted.Status == metav1.ConditionTrue && resolved != nil && resolved.Status == metav1.ConditionTrue {
			return true, false, "RouteAccepted", "HTTPRoute is accepted and all references are resolved"
		}
	}
	return false, false, "RoutePending", "Waiting for the Gateway controller to accept the HTTPRoute"
}

func matchesGatewayParent(app *platformv1alpha1.CloudApp, parent gatewayv1.ParentReference) bool {
	if string(parent.Name) != app.Spec.Route.GatewayRef.Name {
		return false
	}
	parentNamespace := app.Namespace
	if parent.Namespace != nil {
		parentNamespace = string(*parent.Namespace)
	}
	if parentNamespace != desiredGatewayNamespace(app) {
		return false
	}
	if app.Spec.Route.GatewayRef.SectionName != "" {
		return parent.SectionName != nil && string(*parent.SectionName) == app.Spec.Route.GatewayRef.SectionName
	}
	return true
}

func findRouteCondition(conditions []metav1.Condition, conditionType string) *metav1.Condition {
	for i := range conditions {
		if conditions[i].Type == conditionType {
			return &conditions[i]
		}
	}
	return nil
}

func routeURL(app *platformv1alpha1.CloudApp) string {
	if !app.Spec.Route.Enabled || app.Spec.Route.Hostname == "" {
		return ""
	}
	path := desiredPathPrefix(app)
	if path == "/" {
		path = ""
	}
	return "http://" + strings.TrimSuffix(app.Spec.Route.Hostname, "/") + path
}
