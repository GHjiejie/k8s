package v1alpha1

import (
	corev1 "k8s.io/api/core/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
)

// CloudAppPhase is a human-readable summary of a CloudApp's current state.
// Automated clients should use status.conditions instead.
type CloudAppPhase string

const (
	CloudAppPhasePending     CloudAppPhase = "Pending"
	CloudAppPhaseProgressing CloudAppPhase = "Progressing"
	CloudAppPhaseReady       CloudAppPhase = "Ready"
	CloudAppPhaseDegraded    CloudAppPhase = "Degraded"
)

const (
	ConditionResourcesReady  = "ResourcesReady"
	ConditionDeploymentReady = "DeploymentReady"
	ConditionRouteReady      = "RouteReady"
	ConditionReady           = "Ready"
)

// CloudAppServiceSpec controls the Service generated for a CloudApp.
type CloudAppServiceSpec struct {
	// Port is the Service port exposed inside the cluster.
	// +kubebuilder:default=80
	// +kubebuilder:validation:Minimum=1
	// +kubebuilder:validation:Maximum=65535
	Port int32 `json:"port,omitempty"`
}

// GatewayReference selects the Gateway listener used by the generated HTTPRoute.
type GatewayReference struct {
	// Name is the Gateway name.
	Name string `json:"name,omitempty"`

	// Namespace is the Gateway namespace. It defaults to the CloudApp namespace.
	Namespace string `json:"namespace,omitempty"`

	// SectionName optionally selects a specific Gateway listener.
	SectionName string `json:"sectionName,omitempty"`
}

// CloudAppRouteSpec controls the HTTPRoute generated for a CloudApp.
// +kubebuilder:validation:XValidation:rule="!self.enabled || (has(self.hostname) && size(self.hostname) > 0)",message="hostname is required when route.enabled is true"
// +kubebuilder:validation:XValidation:rule="!self.enabled || (has(self.gatewayRef) && has(self.gatewayRef.name) && size(self.gatewayRef.name) > 0)",message="gatewayRef.name is required when route.enabled is true"
type CloudAppRouteSpec struct {
	// Enabled controls whether an HTTPRoute is present.
	Enabled bool `json:"enabled,omitempty"`

	// Hostname is the DNS hostname matched by the HTTPRoute.
	// +kubebuilder:validation:MaxLength=253
	Hostname string `json:"hostname,omitempty"`

	// PathPrefix is the path prefix sent to the application.
	// +kubebuilder:default="/"
	// +kubebuilder:validation:Pattern=`^/`
	PathPrefix string `json:"pathPrefix,omitempty"`

	// GatewayRef identifies the parent Gateway and optional listener.
	GatewayRef GatewayReference `json:"gatewayRef,omitempty"`
}

// CloudAppSpec defines the desired state of CloudApp.
type CloudAppSpec struct {
	// Image is the OCI image run by the generated Deployment.
	// +kubebuilder:validation:MinLength=1
	Image string `json:"image"`

	// Replicas is the desired number of application Pods.
	// +kubebuilder:default=1
	// +kubebuilder:validation:Minimum=0
	// +kubebuilder:validation:Maximum=100
	Replicas *int32 `json:"replicas,omitempty"`

	// ContainerPort is the named HTTP port exposed by the application container.
	// +kubebuilder:default=8080
	// +kubebuilder:validation:Minimum=1
	// +kubebuilder:validation:Maximum=65535
	ContainerPort int32 `json:"containerPort,omitempty"`

	// ImagePullPolicy controls how the kubelet obtains the application image.
	// +kubebuilder:default=IfNotPresent
	// +kubebuilder:validation:Enum=Always;IfNotPresent;Never
	ImagePullPolicy corev1.PullPolicy `json:"imagePullPolicy,omitempty"`

	// Service configures the generated Service.
	Service CloudAppServiceSpec `json:"service,omitempty"`

	// Route configures the optional generated HTTPRoute.
	Route CloudAppRouteSpec `json:"route,omitempty"`

	// Resources specifies compute resource requests and limits for the app container.
	Resources corev1.ResourceRequirements `json:"resources,omitempty"`

	// Env specifies non-secret environment variables and references for the app container.
	Env []corev1.EnvVar `json:"env,omitempty"`

	// EnvFrom imports environment variables from ConfigMaps or Secrets.
	EnvFrom []corev1.EnvFromSource `json:"envFrom,omitempty"`
}

// CloudAppStatus defines the observed state of CloudApp.
type CloudAppStatus struct {
	// ObservedGeneration is the CloudApp generation reflected in this status.
	ObservedGeneration int64 `json:"observedGeneration,omitempty"`

	// Phase is a concise, human-readable state summary.
	Phase CloudAppPhase `json:"phase,omitempty"`

	// Replicas is the number of Pods currently targeted by the Deployment.
	Replicas int32 `json:"replicas,omitempty"`

	// ReadyReplicas is the number of ready application Pods.
	ReadyReplicas int32 `json:"readyReplicas,omitempty"`

	// Ready is a display value in ready/desired form.
	Ready string `json:"ready,omitempty"`

	// Selector is the label selector used by the generated workload.
	Selector string `json:"selector,omitempty"`

	// URL is the externally reachable route URL when routing is enabled.
	URL string `json:"url,omitempty"`

	// Conditions describe resource, Deployment, route, and aggregate readiness.
	Conditions []metav1.Condition `json:"conditions,omitempty"`
}

// +kubebuilder:object:root=true
// +kubebuilder:subresource:status
// +kubebuilder:subresource:scale:specpath=.spec.replicas,statuspath=.status.replicas,selectorpath=.status.selector
// +kubebuilder:resource:scope=Namespaced,shortName=capp
// +kubebuilder:printcolumn:name="Ready",type=string,JSONPath=".status.ready"
// +kubebuilder:printcolumn:name="Phase",type=string,JSONPath=".status.phase"
// +kubebuilder:printcolumn:name="Image",type=string,JSONPath=".spec.image",priority=1
// +kubebuilder:printcolumn:name="URL",type=string,JSONPath=".status.url"
// +kubebuilder:printcolumn:name="Age",type=date,JSONPath=".metadata.creationTimestamp"

// CloudApp describes an application workload, its in-cluster Service, and optional HTTP route.
type CloudApp struct {
	metav1.TypeMeta   `json:",inline"`
	metav1.ObjectMeta `json:"metadata,omitempty"`

	Spec   CloudAppSpec   `json:"spec,omitempty"`
	Status CloudAppStatus `json:"status,omitempty"`
}

// +kubebuilder:object:root=true

// CloudAppList contains a list of CloudApp resources.
type CloudAppList struct {
	metav1.TypeMeta `json:",inline"`
	metav1.ListMeta `json:"metadata,omitempty"`
	Items           []CloudApp `json:"items"`
}

func init() {
	SchemeBuilder.Register(&CloudApp{}, &CloudAppList{})
}
