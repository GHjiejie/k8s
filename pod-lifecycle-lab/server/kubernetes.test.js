import { describe, expect, it } from 'vitest'
import { securePodManifest } from './kubernetes.js'

const validPod = `
apiVersion: v1
kind: Pod
metadata:
  name: pod-scope
  namespace: default
  labels:
    app: demo
spec:
  containers:
    - name: web
      image: nginx:1.27-alpine
`

describe('securePodManifest', () => {
  it('labels an accepted Pod as managed by PodScope', () => {
    const result = securePodManifest(validPod)

    expect(result.name).toBe('pod-scope')
    expect(result.namespace).toBe('default')
    expect(result.pod.metadata.labels).toMatchObject({ app: 'demo', 'podscope.dev/managed': 'true' })
  })

  it('removes server-owned metadata and status before creation', () => {
    const source = `${validPod}\nstatus:\n  phase: Running\n`.replace('  labels:', '  uid: old-uid\n  resourceVersion: "42"\n  labels:')
    const result = securePodManifest(source)

    expect(result.pod.metadata.uid).toBeUndefined()
    expect(result.pod.metadata.resourceVersion).toBeUndefined()
    expect(result.pod.status).toBeUndefined()
  })

  it.each([
    ['non-Pod resources', validPod.replace('kind: Pod', 'kind: Deployment'), /只允许/],
    ['fixed node assignment', validPod.replace('spec:', 'spec:\n  nodeName: worker-1'), /nodeName/],
    ['host networking', validPod.replace('spec:', 'spec:\n  hostNetwork: true'), /hostNetwork/],
    ['privileged containers', validPod.replace('      image:', '      securityContext:\n        privileged: true\n      image:'), /privileged/],
    ['hostPath volumes', validPod.replace('  containers:', '  volumes:\n    - name: host\n      hostPath:\n        path: /\n  containers:'), /hostPath/],
  ])('rejects %s', (_label, source, expected) => {
    expect(() => securePodManifest(source)).toThrow(expected)
  })
})
