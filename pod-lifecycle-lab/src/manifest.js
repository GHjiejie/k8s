import { parse } from 'yaml'

const DNS_LABEL = /^[a-z0-9](?:[-a-z0-9]*[a-z0-9])?$/

export function parsePodManifest(source) {
  const errors = []
  const warnings = []
  let document

  try {
    document = parse(source)
  } catch (error) {
    return {
      valid: false,
      errors: [`YAML 语法错误：${error.message.split('\n')[0]}`],
      warnings,
      pod: null,
    }
  }

  if (!document || typeof document !== 'object' || Array.isArray(document)) {
    errors.push('清单必须是一个 YAML 对象。')
  }
  if (document?.apiVersion !== 'v1') errors.push('apiVersion 必须为 v1。')
  if (document?.kind !== 'Pod') errors.push('kind 必须为 Pod。')

  const name = document?.metadata?.name?.trim?.() || ''
  const namespace = document?.metadata?.namespace?.trim?.() || 'default'
  if (!name) errors.push('metadata.name 不能为空。')
  else if (name.length > 63 || !DNS_LABEL.test(name)) errors.push('metadata.name 必须是合法的 DNS 标签。')
  if (namespace.length > 63 || !DNS_LABEL.test(namespace)) errors.push('metadata.namespace 必须是合法的 DNS 标签。')

  const containers = document?.spec?.containers
  if (!Array.isArray(containers) || containers.length === 0) {
    errors.push('spec.containers 至少需要一个容器。')
  } else {
    containers.forEach((container, index) => {
      if (!container?.name) errors.push(`第 ${index + 1} 个容器缺少 name。`)
      if (!container?.image) errors.push(`容器 ${container?.name || index + 1} 缺少 image。`)
    })
  }

  const primary = Array.isArray(containers) ? containers[0] : null
  const initContainers = Array.isArray(document?.spec?.initContainers) ? document.spec.initContainers : []
  const port = primary?.ports?.[0]?.containerPort
  if (port !== undefined && (!Number.isInteger(port) || port < 1 || port > 65535)) {
    errors.push('containerPort 必须是 1–65535 的整数。')
  }
  if (!primary?.resources?.requests) warnings.push('未设置资源 requests，调度结果可能不可预测。')
  if (!primary?.readinessProbe) warnings.push('未设置 readinessProbe，容器启动后会立即被视为就绪。')

  const pod = errors.length === 0 ? {
    name,
    namespace,
    resource: `${namespace}/${name}`,
    containers: containers.map((container) => ({
      name: container.name,
      image: container.image,
      port: container.ports?.[0]?.containerPort ?? null,
    })),
    primaryContainer: primary.name,
    image: primary.image,
    imagePullPolicy: primary.imagePullPolicy || (primary.image.includes(':latest') || !primary.image.includes(':') ? 'Always' : 'IfNotPresent'),
    port: port ?? null,
    cpu: primary.resources?.requests?.cpu ?? '未设置',
    memory: primary.resources?.requests?.memory ?? '未设置',
    hasReadinessProbe: Boolean(primary.readinessProbe),
    initContainerCount: initContainers.length,
    initContainers: initContainers.map((container) => ({ name: container.name, image: container.image })),
    restartPolicy: document.spec.restartPolicy || 'Always',
    schedulerName: document.spec.schedulerName || 'default-scheduler',
    serviceAccountName: document.spec.serviceAccountName || 'default',
    nodeSelector: document.spec.nodeSelector || {},
    labels: document.metadata?.labels || {},
  } : null

  return { valid: errors.length === 0, errors, warnings, pod }
}
