import { describe, expect, it } from 'vitest'
import { manifest } from './lifecycle.js'
import { parsePodManifest } from './manifest.js'

describe('parsePodManifest', () => {
  it('extracts simulation context from a valid Pod', () => {
    const result = parsePodManifest(manifest)
    expect(result.valid).toBe(true)
    expect(result.pod).toMatchObject({
      name: 'pod-scope',
      namespace: 'default',
      image: 'nginx:1.27-alpine',
      port: 80,
      cpu: '100m',
    })
  })

  it('rejects invalid kinds and missing containers', () => {
    const result = parsePodManifest('apiVersion: v1\nkind: Service\nmetadata:\n  name: demo')
    expect(result.valid).toBe(false)
    expect(result.errors).toEqual(expect.arrayContaining(['kind 必须为 Pod。', 'spec.containers 至少需要一个容器。']))
  })

  it('reports YAML syntax errors', () => {
    const result = parsePodManifest('kind: [Pod')
    expect(result.valid).toBe(false)
    expect(result.errors[0]).toContain('YAML 语法错误')
  })
})
