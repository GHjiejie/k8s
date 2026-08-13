import { describe, expect, it } from 'vitest'
import { createLifecycleSteps, failureModes } from './lifecycle.js'

const pod = {
  name: 'demo', namespace: 'sandbox', resource: 'sandbox/demo', primaryContainer: 'app', image: 'demo/app:v2', port: 8080,
  cpu: '250m', memory: '128Mi', hasReadinessProbe: true, initContainerCount: 1, imagePullPolicy: 'IfNotPresent', restartPolicy: 'Always',
  schedulerName: 'default-scheduler', serviceAccountName: 'runner',
}

describe('detailed lifecycle model', () => {
  it('contains twenty ordered stages with deep diagnostic context', () => {
    const steps = createLifecycleSteps(pod)
    expect(steps).toHaveLength(20)
    expect(steps.map((step) => step.id)).toEqual([
      'client-prepare', 'request', 'authentication', 'authorization', 'mutating-admission', 'schema-validation', 'validating-admission',
      'persist', 'scheduler-queue', 'schedule-filter', 'schedule-score', 'bind', 'kubelet-sync', 'volumes', 'sandbox', 'network',
      'image-pull', 'init-containers', 'container-start', 'probes-ready',
    ])
    steps.forEach((step) => {
      expect(step.mechanism.length).toBeGreaterThan(40)
      expect(step.operations.length).toBeGreaterThanOrEqual(3)
      expect(step.stateChanges.length).toBeGreaterThanOrEqual(1)
      expect(step.signals.length).toBeGreaterThanOrEqual(2)
      expect(step.commands.length).toBeGreaterThanOrEqual(2)
      expect(step.api).toBeTruthy()
    })
  })

  it('uses manifest context in APIs and image preparation details', () => {
    const steps = createLifecycleSteps(pod)
    expect(steps.find((step) => step.id === 'request').api).toContain('/namespaces/sandbox/pods')
    expect(steps.find((step) => step.id === 'image-pull').description).toContain('demo/app:v2')
    expect(steps.find((step) => step.id === 'init-containers').description).toContain('1 个 init container')
  })

  it('anchors failures to stable lifecycle ids', () => {
    const ids = new Set(createLifecycleSteps(pod).map((step) => step.id))
    Object.values(failureModes).filter(Boolean).forEach((failure) => expect(ids.has(failure.stepId)).toBe(true))
  })
})
