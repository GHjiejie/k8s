import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { createClusterPod, deleteClusterPod, loadClusterInfo, loadClusterPod } from '../clusterApi.js'

const OBSERVED_STEPS = new Set(['persist', 'bind', 'network', 'image-pull', 'init-containers', 'container-start', 'probes-ready'])

function getCondition(pod, type) {
  return pod?.status?.conditions?.find((condition) => condition.type === type)
}

function deriveState(pod, steps) {
  if (!pod) return { current: 0, status: 'idle', phase: '—', condition: '集群中尚未创建' }
  let current = steps.findIndex((step) => step.id === 'persist')
  const scheduled = Boolean(pod.spec?.nodeName) || getCondition(pod, 'PodScheduled')?.status === 'True'
  const podIP = pod.status?.podIP
  const initStatuses = pod.status?.initContainerStatuses || []
  const containerStatuses = pod.status?.containerStatuses || []
  const waiting = [...initStatuses, ...containerStatuses].find((item) => item.state?.waiting?.reason && !['ContainerCreating', 'PodInitializing'].includes(item.state.waiting.reason))
  const terminatedFailure = containerStatuses.find((item) => item.state?.terminated && item.state.terminated.exitCode !== 0)
  const ready = getCondition(pod, 'Ready')?.status === 'True'
  const running = containerStatuses.some((item) => item.state?.running)
  const imageReady = containerStatuses.some((item) => item.imageID)
  const initComplete = initStatuses.length === 0 || initStatuses.every((item) => item.state?.terminated?.exitCode === 0)

  if (scheduled) current = steps.findIndex((step) => step.id === 'bind')
  if (podIP) current = steps.findIndex((step) => step.id === 'network')
  if (imageReady) current = steps.findIndex((step) => step.id === 'image-pull')
  if (initComplete && imageReady) current = steps.findIndex((step) => step.id === 'init-containers')
  if (running) current = steps.findIndex((step) => step.id === 'container-start')
  if (ready) current = steps.findIndex((step) => step.id === 'probes-ready')

  const phase = ready ? 'Running · Ready' : pod.status?.phase || 'Pending'
  if (waiting || terminatedFailure) {
    const detail = waiting?.state?.waiting || terminatedFailure?.state?.terminated
    return { current: Math.max(current, 0), status: 'failed', phase, condition: detail.reason || 'ContainerFailed', failure: { title: detail.reason || 'ContainerFailed', message: detail.message || `exitCode=${detail.exitCode}`, hint: '查看真实 Events、容器状态与日志。' } }
  }
  return {
    current: Math.max(current, 0),
    status: ready ? 'complete' : 'running',
    phase,
    condition: ready ? 'Ready=True' : getCondition(pod, 'Ready')?.reason || getCondition(pod, 'PodScheduled')?.reason || '创建中',
  }
}

function normalizeEvents(events) {
  const base = events.length ? new Date(events[0].firstTimestamp || events[0].lastTimestamp).getTime() : Date.now()
  return [...events].sort((a, b) => new Date(a.lastTimestamp) - new Date(b.lastTimestamp)).map((event) => ({
    ...event,
    time: `+${Math.max(0, (new Date(event.lastTimestamp).getTime() - base) / 1000).toFixed(1)}s`,
    message: event.count > 1 ? `${event.message}（重复 ${event.count} 次）` : event.message,
  }))
}

export function useClusterPod({ steps, podContext }) {
  const [cluster, setCluster] = useState({ status: 'loading', info: null, error: '' })
  const [resource, setResource] = useState(null)
  const [events, setEvents] = useState([])
  const [selected, setSelected] = useState(0)
  const [operation, setOperation] = useState('idle')
  const [error, setError] = useState('')
  const timerRef = useRef(null)

  const refreshCluster = useCallback(async () => {
    try {
      const info = await loadClusterInfo()
      setCluster({ status: 'connected', info, error: '' })
    } catch (clusterError) {
      setCluster({ status: 'error', info: null, error: clusterError.message })
    }
  }, [])

  const refresh = useCallback(async ({ silent = false } = {}) => {
    if (!silent) setOperation('refreshing')
    try {
      const data = await loadClusterPod(podContext.namespace, podContext.name)
      setResource(data.pod)
      setEvents(normalizeEvents(data.events || []))
      setError('')
    } catch (loadError) {
      if (loadError.status === 404) {
        setResource(null)
        setEvents([])
        setError('')
      } else setError(loadError.message)
    } finally {
      if (!silent) setOperation('idle')
    }
  }, [podContext.name, podContext.namespace])

  useEffect(() => { refreshCluster() }, [refreshCluster])
  useEffect(() => {
    setResource(null)
    setEvents([])
    setSelected(0)
    refresh({ silent: true })
  }, [refresh])

  const state = useMemo(() => deriveState(resource, steps), [resource, steps])

  useEffect(() => {
    if (!resource || state.status === 'complete') return undefined
    timerRef.current = window.setInterval(() => refresh({ silent: true }), 1000)
    return () => window.clearInterval(timerRef.current)
  }, [refresh, resource, state.status])

  useEffect(() => {
    if (resource) setSelected(state.current)
  }, [resource, state])

  const create = useCallback(async (yaml) => {
    setOperation('creating')
    setError('')
    try {
      const data = await createClusterPod(yaml)
      setResource(data.pod)
      setEvents([])
      setSelected(steps.findIndex((step) => step.id === 'persist'))
      return data
    } catch (createError) {
      setError(createError.message)
      throw createError
    } finally {
      setOperation('idle')
    }
  }, [steps])

  const remove = useCallback(async () => {
    setOperation('deleting')
    setError('')
    try {
      await deleteClusterPod(podContext.namespace, podContext.name)
      setResource(null)
      setEvents([])
      setSelected(0)
    } catch (deleteError) {
      setError(deleteError.message)
      throw deleteError
    } finally {
      setOperation('idle')
    }
  }, [podContext.name, podContext.namespace])

  const traces = useMemo(() => {
    if (!resource) return []
    return steps.slice(0, state.current + 1).map((step, index) => ({
      id: step.id,
      sequence: index + 1,
      time: index === 0 ? '+0.0s' : '集群观测',
      component: step.component,
      phase: step.phase,
      action: step.title,
      api: step.api,
      output: index === state.current ? state.condition : step.output,
      result: state.status === 'failed' && index === state.current ? 'failed' : index < state.current || state.status === 'complete' ? 'complete' : 'active',
      evidence: OBSERVED_STEPS.has(step.id) ? 'observed' : 'inferred',
    }))
  }, [resource, state, steps])

  const createdAt = resource?.metadata?.creationTimestamp ? new Date(resource.metadata.creationTimestamp).getTime() : Date.now()
  const elapsedMs = resource ? Math.max(0, Date.now() - createdAt) : 0
  const completedCount = resource ? (state.status === 'complete' ? steps.length : state.current) : 0
  const reachedStep = useCallback((id) => resource && state.current >= steps.findIndex((step) => step.id === id), [resource, state, steps])

  return {
    mode: 'cluster', cluster, resource, events, traces, selected, setSelected, operation, error,
    current: state.current, status: resource ? state.status : 'idle', failureInfo: state.failure,
    elapsedMs, completedCount, progress: resource ? (state.status === 'complete' ? 100 : Math.round((completedCount / steps.length) * 100)) : 0,
    podPhase: state.phase, currentCondition: state.condition, currentStep: steps[state.current], reachedStep,
    create, remove, refresh, refreshCluster,
  }
}
