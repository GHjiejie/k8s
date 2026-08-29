package controller

import (
	"crypto/sha256"
	"fmt"
	"strings"

	corev1 "k8s.io/api/core/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/labels"
	"k8s.io/apimachinery/pkg/types"
	"k8s.io/apimachinery/pkg/util/validation"

	platformv1alpha1 "example.com/local-higress/cloudapp-operator/api/v1alpha1"
)

const (
	appContainerName     = "app"
	appPortName          = "http"
	gatewayRefIndexField = "cloudapp.route.gatewayRef"
)

func desiredReplicas(app *platformv1alpha1.CloudApp) int32 {
	if app.Spec.Replicas == nil {
		return 1
	}
	return *app.Spec.Replicas
}

func desiredContainerPort(app *platformv1alpha1.CloudApp) int32 {
	if app.Spec.ContainerPort == 0 {
		return 8080
	}
	return app.Spec.ContainerPort
}

func desiredServicePort(app *platformv1alpha1.CloudApp) int32 {
	if app.Spec.Service.Port == 0 {
		return 80
	}
	return app.Spec.Service.Port
}

func desiredPullPolicy(app *platformv1alpha1.CloudApp) corev1.PullPolicy {
	if app.Spec.ImagePullPolicy == "" {
		return corev1.PullIfNotPresent
	}
	return app.Spec.ImagePullPolicy
}

func desiredPathPrefix(app *platformv1alpha1.CloudApp) string {
	if app.Spec.Route.PathPrefix == "" {
		return "/"
	}
	return app.Spec.Route.PathPrefix
}

func desiredGatewayNamespace(app *platformv1alpha1.CloudApp) string {
	if app.Spec.Route.GatewayRef.Namespace == "" {
		return app.Namespace
	}
	return app.Spec.Route.GatewayRef.Namespace
}

func gatewayIndexKey(namespace, name string) string {
	return types.NamespacedName{Namespace: namespace, Name: name}.String()
}

func cloudAppGatewayIndexKey(app *platformv1alpha1.CloudApp) string {
	if !app.Spec.Route.Enabled || app.Spec.Route.GatewayRef.Name == "" {
		return ""
	}
	return gatewayIndexKey(desiredGatewayNamespace(app), app.Spec.Route.GatewayRef.Name)
}

func selectorLabels(app *platformv1alpha1.CloudApp) map[string]string {
	return map[string]string{
		"platform.example.com/cloudapp": childResourceName(app),
	}
}

func managedLabels(app *platformv1alpha1.CloudApp) map[string]string {
	return map[string]string{
		"app.kubernetes.io/name":                  "cloudapp",
		"app.kubernetes.io/instance":              childResourceName(app),
		"app.kubernetes.io/managed-by":            "cloudapp-operator",
		"platform.example.com/cloudapp":           childResourceName(app),
		"platform.example.com/cloudapp-namespace": app.Namespace,
	}
}

func childResourceName(app *platformv1alpha1.CloudApp) string {
	if len(app.Name) <= validation.DNS1123LabelMaxLength && len(validation.IsDNS1123Label(app.Name)) == 0 {
		return app.Name
	}

	name := strings.ReplaceAll(app.Name, ".", "-")
	digest := fmt.Sprintf("%x", sha256.Sum256([]byte(app.Name)))[:10]
	maxPrefixLength := validation.DNS1123LabelMaxLength - len(digest) - 1
	if len(name) > maxPrefixLength {
		name = name[:maxPrefixLength]
	}
	name = strings.TrimRight(name, "-.")
	return name + "-" + digest
}

func mergeLabels(existing map[string]string, desired map[string]string) map[string]string {
	if existing == nil {
		existing = make(map[string]string, len(desired))
	}
	for key, value := range desired {
		existing[key] = value
	}
	return existing
}

func selectorString(app *platformv1alpha1.CloudApp) string {
	return labels.SelectorFromSet(selectorLabels(app)).String()
}

func validateCloudApp(app *platformv1alpha1.CloudApp) error {
	if strings.TrimSpace(app.Spec.Image) == "" {
		return fmt.Errorf("spec.image must not be empty")
	}
	if replicas := desiredReplicas(app); replicas < 0 || replicas > 100 {
		return fmt.Errorf("spec.replicas must be between 0 and 100")
	}
	if port := desiredContainerPort(app); port < 1 || port > 65535 {
		return fmt.Errorf("spec.containerPort must be between 1 and 65535")
	}
	if port := desiredServicePort(app); port < 1 || port > 65535 {
		return fmt.Errorf("spec.service.port must be between 1 and 65535")
	}
	if app.Spec.Route.Enabled {
		if app.Spec.Route.Hostname == "" {
			return fmt.Errorf("spec.route.hostname is required when routing is enabled")
		}
		if app.Spec.Route.GatewayRef.Name == "" {
			return fmt.Errorf("spec.route.gatewayRef.name is required when routing is enabled")
		}
		if !strings.HasPrefix(desiredPathPrefix(app), "/") {
			return fmt.Errorf("spec.route.pathPrefix must start with /")
		}
	}
	return nil
}

func ownedObjectMeta(app *platformv1alpha1.CloudApp) metav1.ObjectMeta {
	return metav1.ObjectMeta{
		Name:      childResourceName(app),
		Namespace: app.Namespace,
		Labels:    managedLabels(app),
	}
}
