package controller

import (
	"context"
	"fmt"
	"reflect"

	appsv1 "k8s.io/api/apps/v1"
	corev1 "k8s.io/api/core/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/util/intstr"
	"sigs.k8s.io/controller-runtime/pkg/controller/controllerutil"

	platformv1alpha1 "example.com/local-higress/cloudapp-operator/api/v1alpha1"
)

func (r *CloudAppReconciler) reconcileDeployment(
	ctx context.Context,
	app *platformv1alpha1.CloudApp,
) (*appsv1.Deployment, controllerutil.OperationResult, error) {
	deployment := &appsv1.Deployment{ObjectMeta: ownedObjectMeta(app)}
	operation, err := controllerutil.CreateOrPatch(ctx, r.Client, deployment, func() error {
		if err := controllerutil.SetControllerReference(app, deployment, r.Scheme); err != nil {
			return err
		}

		deployment.Labels = mergeLabels(deployment.Labels, managedLabels(app))
		selector := selectorLabels(app)
		if deployment.Spec.Selector == nil {
			deployment.Spec.Selector = &metav1.LabelSelector{MatchLabels: selector}
		} else if !reflect.DeepEqual(deployment.Spec.Selector.MatchLabels, selector) || len(deployment.Spec.Selector.MatchExpressions) != 0 {
			return fmt.Errorf("Deployment %s/%s has an incompatible immutable selector", deployment.Namespace, deployment.Name)
		}

		replicas := desiredReplicas(app)
		deployment.Spec.Replicas = &replicas
		deployment.Spec.Template.Labels = mergeLabels(deployment.Spec.Template.Labels, managedLabels(app))

		appContainer := desiredAppContainer(app)
		containers := []corev1.Container{appContainer}
		for _, existing := range deployment.Spec.Template.Spec.Containers {
			if existing.Name != appContainerName {
				containers = append(containers, existing)
			}
		}
		deployment.Spec.Template.Spec.Containers = containers
		return nil
	})
	return deployment, operation, err
}

func desiredAppContainer(app *platformv1alpha1.CloudApp) corev1.Container {
	env := make([]corev1.EnvVar, len(app.Spec.Env))
	for i := range app.Spec.Env {
		app.Spec.Env[i].DeepCopyInto(&env[i])
	}
	envFrom := make([]corev1.EnvFromSource, len(app.Spec.EnvFrom))
	for i := range app.Spec.EnvFrom {
		app.Spec.EnvFrom[i].DeepCopyInto(&envFrom[i])
	}

	return corev1.Container{
		Name:            appContainerName,
		Image:           app.Spec.Image,
		ImagePullPolicy: desiredPullPolicy(app),
		Ports: []corev1.ContainerPort{{
			Name:          appPortName,
			ContainerPort: desiredContainerPort(app),
			Protocol:      corev1.ProtocolTCP,
		}},
		Env:                      env,
		EnvFrom:                  envFrom,
		Resources:                *app.Spec.Resources.DeepCopy(),
		TerminationMessagePath:   corev1.TerminationMessagePathDefault,
		TerminationMessagePolicy: corev1.TerminationMessageReadFile,
		ReadinessProbe: &corev1.Probe{
			ProbeHandler: corev1.ProbeHandler{
				TCPSocket: &corev1.TCPSocketAction{Port: intstr.FromString(appPortName)},
			},
			InitialDelaySeconds: 1,
			PeriodSeconds:       5,
			TimeoutSeconds:      1,
			SuccessThreshold:    1,
			FailureThreshold:    3,
		},
	}
}
