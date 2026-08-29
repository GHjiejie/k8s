package controller

import (
	"context"
	"fmt"

	apierrors "k8s.io/apimachinery/pkg/api/errors"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/types"
	"sigs.k8s.io/controller-runtime/pkg/controller/controllerutil"
	gatewayv1 "sigs.k8s.io/gateway-api/apis/v1"

	platformv1alpha1 "example.com/local-higress/cloudapp-operator/api/v1alpha1"
)

const operationResultDeleted controllerutil.OperationResult = "deleted"

func (r *CloudAppReconciler) reconcileHTTPRoute(
	ctx context.Context,
	app *platformv1alpha1.CloudApp,
) (*gatewayv1.HTTPRoute, controllerutil.OperationResult, error) {
	route := &gatewayv1.HTTPRoute{}
	key := types.NamespacedName{Namespace: app.Namespace, Name: childResourceName(app)}

	if !app.Spec.Route.Enabled {
		if err := r.Get(ctx, key, route); err != nil {
			if apierrors.IsNotFound(err) {
				return nil, controllerutil.OperationResultNone, nil
			}
			return nil, controllerutil.OperationResultNone, err
		}
		if !metav1.IsControlledBy(route, app) {
			return nil, controllerutil.OperationResultNone, fmt.Errorf("HTTPRoute %s/%s exists but is not controlled by CloudApp %s", route.Namespace, route.Name, app.Name)
		}
		if err := r.Delete(ctx, route); err != nil && !apierrors.IsNotFound(err) {
			return nil, controllerutil.OperationResultNone, err
		}
		return nil, operationResultDeleted, nil
	}

	route = &gatewayv1.HTTPRoute{ObjectMeta: ownedObjectMeta(app)}
	operation, err := controllerutil.CreateOrPatch(ctx, r.Client, route, func() error {
		if err := controllerutil.SetControllerReference(app, route, r.Scheme); err != nil {
			return err
		}

		route.Labels = mergeLabels(route.Labels, managedLabels(app))
		gatewayGroup := gatewayv1.Group(gatewayv1.GroupName)
		gatewayKind := gatewayv1.Kind("Gateway")
		gatewayNamespace := gatewayv1.Namespace(desiredGatewayNamespace(app))
		parent := gatewayv1.ParentReference{
			Group:     &gatewayGroup,
			Kind:      &gatewayKind,
			Namespace: &gatewayNamespace,
			Name:      gatewayv1.ObjectName(app.Spec.Route.GatewayRef.Name),
		}
		if app.Spec.Route.GatewayRef.SectionName != "" {
			sectionName := gatewayv1.SectionName(app.Spec.Route.GatewayRef.SectionName)
			parent.SectionName = &sectionName
		}

		pathType := gatewayv1.PathMatchPathPrefix
		pathValue := desiredPathPrefix(app)
		backendGroup := gatewayv1.Group("")
		backendKind := gatewayv1.Kind("Service")
		backendPort := gatewayv1.PortNumber(desiredServicePort(app))
		backendWeight := int32(1)
		route.Spec = gatewayv1.HTTPRouteSpec{
			CommonRouteSpec: gatewayv1.CommonRouteSpec{
				ParentRefs: []gatewayv1.ParentReference{parent},
			},
			Hostnames: []gatewayv1.Hostname{gatewayv1.Hostname(app.Spec.Route.Hostname)},
			Rules: []gatewayv1.HTTPRouteRule{{
				Matches: []gatewayv1.HTTPRouteMatch{{
					Path: &gatewayv1.HTTPPathMatch{Type: &pathType, Value: &pathValue},
				}},
				BackendRefs: []gatewayv1.HTTPBackendRef{{
					BackendRef: gatewayv1.BackendRef{
						BackendObjectReference: gatewayv1.BackendObjectReference{
							Group: &backendGroup,
							Kind:  &backendKind,
							Name:  gatewayv1.ObjectName(childResourceName(app)),
							Port:  &backendPort,
						},
						Weight: &backendWeight,
					},
				}},
			}},
		}
		return nil
	})
	return route, operation, err
}
