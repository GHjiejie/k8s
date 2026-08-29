package controller

import (
	"context"

	corev1 "k8s.io/api/core/v1"
	"k8s.io/apimachinery/pkg/util/intstr"
	"sigs.k8s.io/controller-runtime/pkg/controller/controllerutil"

	platformv1alpha1 "example.com/local-higress/cloudapp-operator/api/v1alpha1"
)

func (r *CloudAppReconciler) reconcileService(
	ctx context.Context,
	app *platformv1alpha1.CloudApp,
) (*corev1.Service, controllerutil.OperationResult, error) {
	service := &corev1.Service{ObjectMeta: ownedObjectMeta(app)}
	operation, err := controllerutil.CreateOrPatch(ctx, r.Client, service, func() error {
		if err := controllerutil.SetControllerReference(app, service, r.Scheme); err != nil {
			return err
		}

		service.Labels = mergeLabels(service.Labels, managedLabels(app))
		service.Spec.Type = corev1.ServiceTypeClusterIP
		service.Spec.Selector = selectorLabels(app)
		service.Spec.Ports = []corev1.ServicePort{{
			Name:       appPortName,
			Port:       desiredServicePort(app),
			Protocol:   corev1.ProtocolTCP,
			TargetPort: intstr.FromString(appPortName),
		}}
		return nil
	})
	return service, operation, err
}
