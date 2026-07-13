{{- define "dashboard-ui.name" -}}
dashboard-ui
{{- end }}

{{- define "dashboard-ui.labels" -}}
app.kubernetes.io/name: {{ include "dashboard-ui.name" . }}
app.kubernetes.io/instance: {{ .Release.Name }}
app.kubernetes.io/managed-by: {{ .Release.Service }}
helm.sh/chart: {{ printf "%s-%s" .Chart.Name .Chart.Version }}
{{- end }}

{{- define "dashboard-ui.selectorLabels" -}}
app.kubernetes.io/name: {{ include "dashboard-ui.name" . }}
app.kubernetes.io/instance: {{ .Release.Name }}
{{- end }}
