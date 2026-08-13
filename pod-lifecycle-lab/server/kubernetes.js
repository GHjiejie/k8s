import { spawn } from 'node:child_process'
import { parse, stringify } from 'yaml'

const MAX_BODY_BYTES = 256 * 1024
const LAB_LABEL_KEY = 'podscope.dev/managed'
const LAB_LABEL_VALUE = 'true'

function runKubectl(args, input) {
  return new Promise((resolve, reject) => {
    const child = spawn('kubectl', args, { env: process.env, stdio: ['pipe', 'pipe', 'pipe'] })
    let stdout = ''
    let stderr = ''
    child.stdout.on('data', (chunk) => { stdout += chunk })
    child.stderr.on('data', (chunk) => { stderr += chunk })
    child.on('error', reject)
    child.on('close', (code) => {
      if (code === 0) resolve(stdout)
      else {
        const error = new Error(stderr.trim() || `kubectl exited with code ${code}`)
        error.code = code
        error.stderr = stderr
        reject(error)
      }
    })
    if (input) child.stdin.write(input)
    child.stdin.end()
  })
}

function jsonResponse(res, status, value) {
  res.statusCode = status
  res.setHeader('Content-Type', 'application/json; charset=utf-8')
  res.setHeader('Cache-Control', 'no-store')
  res.end(JSON.stringify(value))
}

async function readBody(req) {
  const chunks = []
  let total = 0
  for await (const chunk of req) {
    total += chunk.length
    if (total > MAX_BODY_BYTES) throw new Error('请求体超过 256 KiB 限制')
    chunks.push(chunk)
  }
  if (chunks.length === 0) return {}
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'))
  } catch {
    throw new Error('请求体必须是 JSON')
  }
}

function validateSegment(value, label) {
  if (!/^[a-z0-9](?:[-a-z0-9.]*[a-z0-9])?$/.test(value || '')) throw new Error(`${label} 非法`)
  return value
}

export function securePodManifest(source) {
  let pod
  try {
    pod = parse(source)
  } catch (error) {
    throw new Error(`YAML 解析失败：${error.message.split('\n')[0]}`)
  }
  if (!pod || pod.apiVersion !== 'v1' || pod.kind !== 'Pod') throw new Error('真实模式只允许创建 apiVersion: v1、kind: Pod 的资源')
  const name = validateSegment(pod.metadata?.name, 'metadata.name')
  const namespace = validateSegment(pod.metadata?.namespace || 'default', 'metadata.namespace')
  if (!Array.isArray(pod.spec?.containers) || pod.spec.containers.length === 0) throw new Error('Pod 至少需要一个容器')
  if (pod.spec.nodeName) throw new Error('真实模式禁止直接指定 spec.nodeName')
  if (pod.spec.hostNetwork || pod.spec.hostPID || pod.spec.hostIPC) throw new Error('真实模式禁止 hostNetwork、hostPID 和 hostIPC')

  const allContainers = [...(pod.spec.initContainers || []), ...pod.spec.containers]
  for (const container of allContainers) {
    const security = container.securityContext || {}
    if (security.privileged) throw new Error(`容器 ${container.name} 禁止 privileged: true`)
    if (security.allowPrivilegeEscalation === true) throw new Error(`容器 ${container.name} 禁止 allowPrivilegeEscalation: true`)
  }
  for (const volume of pod.spec.volumes || []) {
    if (volume.hostPath) throw new Error(`卷 ${volume.name} 禁止使用 hostPath`)
  }

  pod.metadata = pod.metadata || {}
  pod.metadata.namespace = namespace
  pod.metadata.labels = { ...(pod.metadata.labels || {}), [LAB_LABEL_KEY]: LAB_LABEL_VALUE }
  delete pod.metadata.uid
  delete pod.metadata.resourceVersion
  delete pod.metadata.creationTimestamp
  delete pod.metadata.managedFields
  delete pod.status
  return { pod, name, namespace, yaml: stringify(pod) }
}

async function getPod(namespace, name) {
  try {
    return JSON.parse(await runKubectl(['get', 'pod', name, '-n', namespace, '-o', 'json']))
  } catch (error) {
    if (/NotFound|not found/i.test(error.message)) return null
    throw error
  }
}

async function getEvents(namespace, name, uid) {
  const selectors = uid ? `involvedObject.uid=${uid}` : `involvedObject.name=${name}`
  const raw = await runKubectl(['get', 'events', '-n', namespace, '--field-selector', selectors, '-o', 'json'])
  return JSON.parse(raw).items || []
}

function normalizeEvent(event) {
  return {
    id: event.metadata?.uid || `${event.reason}-${event.lastTimestamp || event.eventTime}`,
    type: event.type || 'Normal',
    reason: event.reason || 'Unknown',
    source: event.reportingComponent || event.source?.component || 'unknown',
    message: event.note || event.message || '',
    count: event.count || event.series?.count || 1,
    firstTimestamp: event.firstTimestamp || event.eventTime || event.metadata?.creationTimestamp,
    lastTimestamp: event.lastTimestamp || event.series?.lastObservedTime || event.eventTime || event.metadata?.creationTimestamp,
  }
}

async function clusterInfo() {
  const [context, version, canCreate, canDelete] = await Promise.all([
    runKubectl(['config', 'current-context']).then((value) => value.trim()),
    runKubectl(['version', '-o', 'json']).then(JSON.parse),
    runKubectl(['auth', 'can-i', 'create', 'pods', '-n', 'default']).then((value) => value.trim() === 'yes').catch(() => false),
    runKubectl(['auth', 'can-i', 'delete', 'pods', '-n', 'default']).then((value) => value.trim() === 'yes').catch(() => false),
  ])
  return {
    connected: true,
    context,
    serverVersion: version.serverVersion?.gitVersion || 'unknown',
    clientVersion: version.clientVersion?.gitVersion || 'unknown',
    permissions: { createPods: canCreate, deletePods: canDelete },
  }
}

function routeMatch(pathname, pattern) {
  const match = pathname.match(pattern)
  return match ? match.slice(1).map(decodeURIComponent) : null
}

export async function handleKubernetesApi(req, res, next) {
  const url = new URL(req.url, 'http://127.0.0.1')
  if (!url.pathname.startsWith('/api/')) return next?.()
  try {
    if (req.method === 'GET' && url.pathname === '/api/cluster') {
      return jsonResponse(res, 200, await clusterInfo())
    }

    if (req.method === 'POST' && url.pathname === '/api/pods') {
      const body = await readBody(req)
      if (typeof body.yaml !== 'string') return jsonResponse(res, 400, { error: '缺少 yaml 字段' })
      const secured = securePodManifest(body.yaml)
      const existing = await getPod(secured.namespace, secured.name)
      if (existing) return jsonResponse(res, 409, { error: `Pod ${secured.namespace}/${secured.name} 已存在，请先清理或修改名称`, pod: existing })
      await runKubectl(['create', '-f', '-'], secured.yaml)
      const pod = await getPod(secured.namespace, secured.name)
      return jsonResponse(res, 201, { pod, resource: `${secured.namespace}/${secured.name}` })
    }

    const podRoute = routeMatch(url.pathname, /^\/api\/pods\/([^/]+)\/([^/]+)$/)
    if (podRoute && req.method === 'GET') {
      const [namespaceValue, nameValue] = podRoute
      const namespace = validateSegment(namespaceValue, 'namespace')
      const name = validateSegment(nameValue, 'name')
      const pod = await getPod(namespace, name)
      if (!pod) return jsonResponse(res, 404, { error: `Pod ${namespace}/${name} 不存在` })
      const events = await getEvents(namespace, name, pod.metadata?.uid)
      return jsonResponse(res, 200, { pod, events: events.map(normalizeEvent) })
    }

    if (podRoute && req.method === 'DELETE') {
      const [namespaceValue, nameValue] = podRoute
      const namespace = validateSegment(namespaceValue, 'namespace')
      const name = validateSegment(nameValue, 'name')
      const pod = await getPod(namespace, name)
      if (!pod) return jsonResponse(res, 404, { error: `Pod ${namespace}/${name} 不存在` })
      if (pod.metadata?.labels?.[LAB_LABEL_KEY] !== LAB_LABEL_VALUE) {
        return jsonResponse(res, 403, { error: '拒绝删除：该 Pod 不是由 PodScope 创建的资源' })
      }
      await runKubectl(['delete', 'pod', name, '-n', namespace, '--wait=false'])
      return jsonResponse(res, 200, { deleted: true, resource: `${namespace}/${name}` })
    }

    return jsonResponse(res, 404, { error: 'API 路径不存在' })
  } catch (error) {
    const status = /禁止|只允许|非法|必须|超过|解析失败|至少需要/.test(error.message) ? 400 : 500
    return jsonResponse(res, status, { error: error.message })
  }
}
