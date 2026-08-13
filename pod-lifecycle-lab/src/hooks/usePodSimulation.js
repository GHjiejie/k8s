import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { failureModes, getPodPhase } from '../lifecycle.js'

export function usePodSimulation({ steps, failure, speed, pod, onFinish }) {
  const [current, setCurrent] = useState(0)
  const [selected, setSelected] = useState(0)
  const [status, setStatus] = useState('idle')
  const [elapsedMs, setElapsedMs] = useState(0)
  const startedAt = useRef(null)
  const recordedRun = useRef(null)
  const failureInfo = failureModes[failure]
  const failureIndex = failureInfo ? steps.findIndex((step) => step.id === failureInfo.stepId) : -1

  const reset = useCallback(() => {
    setCurrent(0)
    setSelected(0)
    setStatus('idle')
    setElapsedMs(0)
    startedAt.current = null
    recordedRun.current = null
  }, [])

  const start = useCallback(() => {
    if (status === 'complete' || status === 'failed') {
      setCurrent(0)
      setSelected(0)
      setElapsedMs(0)
      recordedRun.current = null
      startedAt.current = Date.now()
    } else {
      startedAt.current = Date.now() - elapsedMs
    }
    setStatus('running')
  }, [elapsedMs, status])

  const pause = useCallback(() => setStatus('paused'), [])

  const next = useCallback(() => {
    if (status === 'running' || status === 'complete') return
    startedAt.current ||= Date.now() - elapsedMs
    if (failureInfo && current === failureIndex) {
      setStatus('failed')
      return
    }
    const nextIndex = Math.min(current + 1, steps.length - 1)
    setCurrent(nextIndex)
    setSelected(nextIndex)
    setStatus(nextIndex === steps.length - 1 ? 'complete' : 'paused')
  }, [current, elapsedMs, failureIndex, failureInfo, status, steps.length])

  useEffect(() => {
    reset()
  }, [pod.name, pod.namespace, reset])

  useEffect(() => {
    if (status !== 'running') return undefined
    const ticker = window.setInterval(() => setElapsedMs(Date.now() - startedAt.current), 100)
    return () => window.clearInterval(ticker)
  }, [status])

  useEffect(() => {
    if (status !== 'running') return undefined
    const timer = window.setTimeout(() => {
      if (failureInfo && current === failureIndex) {
        setStatus('failed')
        setSelected(current)
        return
      }
      if (current >= steps.length - 1) {
        setStatus('complete')
        setSelected(current)
        return
      }
      setCurrent((value) => value + 1)
      setSelected(current + 1)
    }, speed)
    return () => window.clearTimeout(timer)
  }, [current, failureIndex, failureInfo, speed, status, steps.length])

  useEffect(() => {
    if (!['complete', 'failed'].includes(status) || recordedRun.current) return
    const endedAt = Date.now()
    const record = {
      id: `${endedAt}-${Math.random().toString(16).slice(2)}`,
      createdAt: new Date(endedAt).toISOString(),
      podName: pod.name,
      namespace: pod.namespace,
      image: pod.image,
      outcome: status,
      failure,
      durationMs: startedAt.current ? endedAt - startedAt.current : elapsedMs,
      completedSteps: status === 'complete' ? steps.length : current,
      totalSteps: steps.length,
    }
    recordedRun.current = record.id
    setElapsedMs(record.durationMs)
    onFinish(record)
  }, [current, elapsedMs, failure, onFinish, pod, status, steps.length])

  const completedCount = status === 'complete' ? steps.length : Math.max(0, current)
  const progress = status === 'complete' ? 100 : Math.round((completedCount / steps.length) * 100)
  const currentStep = steps[current]
  const podPhase = getPodPhase(currentStep, status, failureInfo)
  const events = useMemo(() => {
    if (status === 'idle') return []
    const normalCount = status === 'complete' ? steps.length : status === 'failed' ? current : current + 1
    const rows = steps.slice(0, normalCount).flatMap((step, index) => step.events.map((event, eventIndex) => ({
      id: `${step.id}-${event.reason}-${eventIndex}`,
      time: `00:${String(index * 2 + eventIndex + 1).padStart(2, '0')}`,
      ...event,
    })))
    if (status === 'failed') {
      rows.push({
        id: `failure-${failure}`,
        time: `00:${String(current * 2 + 2).padStart(2, '0')}`,
        type: 'Warning',
        reason: failureInfo.title,
        source: steps[current]?.lane === 'control' ? 'default-scheduler' : 'kubelet/node-a',
        message: failureInfo.message,
        hint: failureInfo.hint,
      })
    }
    return rows
  }, [current, failure, failureInfo, status, steps])

  const traces = useMemo(() => {
    if (status === 'idle') return []
    const count = status === 'complete' ? steps.length : current + 1
    return steps.slice(0, count).map((step, index) => ({
      id: step.id,
      sequence: index + 1,
      time: `+${(index * 0.18).toFixed(2)}s`,
      component: step.component,
      phase: step.phase,
      action: step.title,
      api: step.api,
      output: status === 'failed' && index === current ? failureInfo.message : step.output,
      result: status === 'failed' && index === current ? 'failed' : index < current || status === 'complete' ? 'complete' : 'active',
    }))
  }, [current, failureInfo, status, steps])

  const reachedStep = useCallback((id) => {
    const index = steps.findIndex((step) => step.id === id)
    return status !== 'idle' && index >= 0 && current >= index
  }, [current, status, steps])

  return {
    current,
    selected,
    setSelected,
    status,
    failureInfo,
    elapsedMs,
    completedCount,
    progress,
    podPhase,
    currentStep,
    currentCondition: status === 'idle' ? '尚未开始' : currentStep.condition,
    events,
    traces,
    reachedStep,
    start,
    pause,
    next,
    reset,
  }
}
