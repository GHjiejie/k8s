import { useCallback, useEffect, useMemo, useState } from 'react'
import { Code2, Menu, X } from 'lucide-react'
import ManifestEditor from './components/ManifestEditor.jsx'
import Sidebar from './components/Sidebar.jsx'
import { createLifecycleSteps, manifest } from './lifecycle.js'
import { parsePodManifest } from './manifest.js'
import { usePodSimulation } from './hooks/usePodSimulation.js'
import { useClusterPod } from './hooks/useClusterPod.js'
import EventsView from './views/EventsView.jsx'
import HistoryView from './views/HistoryView.jsx'
import LabView from './views/LabView.jsx'
import { ConceptsView, DiagnosisView } from './views/LearningViews.jsx'

const MANIFEST_KEY = 'podscope-manifest-v1'
const HISTORY_KEY = 'podscope-run-history-v1'

function getStorage() {
  try {
    return typeof globalThis.localStorage?.getItem === 'function' ? globalThis.localStorage : null
  } catch {
    return null
  }
}

const pageMeta = {
  lab: ['交互实验 · POD-001', 'Pod 创建生命周期', '从一份 YAML 到一个可接收流量的容器，观察每个组件如何协作。'],
  manifest: ['配置输入', 'Pod 清单编辑器', '使用真实 YAML 解析与结构校验，为生命周期模拟提供输入。'],
  events: ['可观测性', '事件观察器', '过滤、搜索并复制本次模拟产生的 Kubernetes Events。'],
  history: ['本地记录', '运行记录', '比较成功流程与不同故障场景的运行结果。'],
  concepts: ['学习中心', 'Pod 核心概念', '串联期望状态、Phase、容器状态、Conditions 与探针。'],
  diagnosis: ['排障手册', 'Pod 故障诊断', '从症状出发，找到第一观察点、常见原因与调试命令。'],
}

function readStoredManifest() {
  const saved = getStorage()?.getItem(MANIFEST_KEY)
  return saved && parsePodManifest(saved).valid ? saved : manifest
}

function readHistory() {
  try {
    const value = JSON.parse(getStorage()?.getItem(HISTORY_KEY) || '[]')
    return Array.isArray(value) ? value : []
  } catch {
    return []
  }
}

function downloadText(value, filename, type) {
  const url = URL.createObjectURL(new Blob([value], { type }))
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = filename
  anchor.click()
  URL.revokeObjectURL(url)
}

export default function App() {
  const [view, setView] = useState('lab')
  const [sidebarOpen, setSidebarOpen] = useState(false)
  const [yamlOpen, setYamlOpen] = useState(false)
  const [activeYaml, setActiveYaml] = useState(readStoredManifest)
  const [yamlDraft, setYamlDraft] = useState(readStoredManifest)
  const [failure, setFailure] = useState('none')
  const [speed, setSpeed] = useState(1100)
  const [history, setHistory] = useState(readHistory)
  const [clearConfirm, setClearConfirm] = useState(false)
  const [toast, setToast] = useState('')
  const [mode, setMode] = useState('simulation')
  const [confirmation, setConfirmation] = useState(null)

  const activeValidation = useMemo(() => parsePodManifest(activeYaml), [activeYaml])
  const draftValidation = useMemo(() => parsePodManifest(yamlDraft), [yamlDraft])
  const pod = activeValidation.pod
  const steps = useMemo(() => createLifecycleSteps(pod), [pod])

  const saveRun = useCallback((record) => {
    setHistory((current) => {
      const next = [record, ...current].slice(0, 20)
      getStorage()?.setItem(HISTORY_KEY, JSON.stringify(next))
      return next
    })
  }, [])

  const simulation = usePodSimulation({ steps, failure, speed, pod, onFinish: saveRun })
  const clusterRuntime = useClusterPod({ steps, podContext: pod })
  const runtime = mode === 'cluster' ? clusterRuntime : simulation

  useEffect(() => {
    if (!toast) return undefined
    const timer = window.setTimeout(() => setToast(''), 2200)
    return () => window.clearTimeout(timer)
  }, [toast])

  useEffect(() => {
    if (!yamlOpen) return undefined
    const closeOnEscape = (event) => {
      if (event.key === 'Escape') setYamlOpen(false)
    }
    window.addEventListener('keydown', closeOnEscape)
    return () => window.removeEventListener('keydown', closeOnEscape)
  }, [yamlOpen])

  const navigate = (nextView) => {
    setView(nextView)
    setSidebarOpen(false)
    setClearConfirm(false)
    window.scrollTo({ top: 0, behavior: 'smooth' })
  }

  const copyText = async (value, successMessage) => {
    try {
      if (navigator.clipboard?.writeText) await navigator.clipboard.writeText(value)
      else {
        const field = document.createElement('textarea')
        field.value = value
        document.body.appendChild(field)
        field.select()
        document.execCommand('copy')
        field.remove()
      }
      setToast(successMessage)
    } catch {
      setToast('复制失败，请手动选择文本')
    }
  }

  const applyManifest = () => {
    if (!draftValidation.valid) return
    if (mode === 'cluster' && clusterRuntime.resource) {
      setToast(`请先清理真实 Pod ${clusterRuntime.resource.metadata.namespace}/${clusterRuntime.resource.metadata.name}`)
      return
    }
    setActiveYaml(yamlDraft)
    getStorage()?.setItem(MANIFEST_KEY, yamlDraft)
    simulation.reset()
    setYamlOpen(false)
    navigate('lab')
    setToast(`已应用 ${draftValidation.pod.resource}`)
  }

  const resetManifest = () => {
    setYamlDraft(manifest)
    setToast('已恢复示例清单，点击“应用到实验室”后生效')
  }

  const commands = useMemo(() => [
    { command: `kubectl get pod ${pod.name} -n ${pod.namespace} -w`, help: '持续观察 Pod 状态' },
    { command: `kubectl describe pod ${pod.name} -n ${pod.namespace}`, help: '查看 Conditions 与 Events' },
    { command: `kubectl get events -n ${pod.namespace} --sort-by=.lastTimestamp`, help: '按时间查看命名空间事件' },
    { command: `kubectl logs ${pod.name} -n ${pod.namespace} -c ${pod.primaryContainer} --previous`, help: '读取上一次崩溃的容器日志' },
  ], [pod])

  const replay = (record) => {
    setFailure(record.failure || 'none')
    simulation.reset()
    navigate('lab')
    setToast(`已载入 ${record.outcome === 'complete' ? '正常' : record.failure} 场景`)
  }

  const clearHistory = () => {
    setHistory([])
    getStorage()?.removeItem(HISTORY_KEY)
    setClearConfirm(false)
    setToast('运行记录已清空')
  }

  const switchMode = (nextMode) => {
    setMode(nextMode)
    setConfirmation(null)
    if (nextMode === 'simulation') simulation.reset()
    else clusterRuntime.refresh({ silent: true })
  }

  const confirmClusterAction = async () => {
    const action = confirmation
    setConfirmation(null)
    try {
      if (action === 'create') {
        await clusterRuntime.create(activeYaml)
        setToast(`已向 ${clusterRuntime.cluster.info?.context || '当前集群'} 提交 ${pod.resource}`)
      } else if (action === 'delete') {
        await clusterRuntime.remove()
        setToast(`已删除 ${pod.resource}`)
      }
    } catch (actionError) {
      setToast(actionError.message)
    }
  }

  const [eyebrow, title, subtitle] = pageMeta[view]

  return (
    <div className="app-shell">
      <Sidebar view={view} onNavigate={navigate} open={sidebarOpen} onClose={() => setSidebarOpen(false)} historyCount={history.length} mode={mode} cluster={clusterRuntime.cluster} />
      <main className="workspace">
        <header className="topbar">
          <div className="title-wrap">
            <button className="mobile-menu" type="button" onClick={() => setSidebarOpen(true)} aria-label="打开导航"><Menu size={20} /></button>
            <div><div className="eyebrow">{eyebrow}</div><h1>{title}</h1><p>{mode === 'cluster' && view === 'lab' ? '连接当前 kubeconfig，创建真实 Pod 并持续读取状态与 Events。' : subtitle}</p></div>
          </div>
          <div className="topbar-actions">
            {view === 'lab' && <div className="mode-switch" aria-label="运行模式"><button type="button" className={mode === 'simulation' ? 'active' : ''} onClick={() => switchMode('simulation')}>模拟</button><button type="button" className={mode === 'cluster' ? 'active' : ''} onClick={() => switchMode('cluster')}>真实集群</button></div>}
            <button className="yaml-trigger" type="button" onClick={() => setYamlOpen(true)}><Code2 size={17} />查看 Pod YAML</button>
          </div>
        </header>

        {view === 'lab' && <LabView mode={mode} simulation={runtime} steps={steps} pod={pod} failure={failure} setFailure={setFailure} speed={speed} setSpeed={setSpeed} onCopy={copyText} onOpenManifest={() => setYamlOpen(true)} onCreate={() => setConfirmation('create')} onDelete={() => setConfirmation('delete')} />}
        {view === 'manifest' && <ManifestEditor value={yamlDraft} onChange={setYamlDraft} validation={draftValidation} onApply={applyManifest} onReset={resetManifest} onDownload={() => downloadText(yamlDraft, `${draftValidation.pod?.name || 'pod'}.yaml`, 'application/yaml')} />}
        {view === 'events' && <EventsView events={runtime.events} commands={commands} onCopy={copyText} onGoLab={() => navigate('lab')} />}
        {view === 'history' && <HistoryView history={history} onReplay={replay} onClear={clearHistory} clearConfirm={clearConfirm} setClearConfirm={setClearConfirm} />}
        {view === 'concepts' && <ConceptsView />}
        {view === 'diagnosis' && <DiagnosisView onCopy={copyText} />}
      </main>

      {yamlOpen && (
        <div className="drawer-layer" role="presentation">
          <button className="drawer-scrim" type="button" aria-label="关闭 YAML 编辑器" onClick={() => setYamlOpen(false)} />
          <aside className="yaml-drawer" role="dialog" aria-modal="true" aria-labelledby="yaml-title">
            <div className="drawer-head"><div><span className="section-kicker">POD MANIFEST</span><h2 id="yaml-title">创建清单</h2></div><button className="icon-button" type="button" onClick={() => setYamlOpen(false)} aria-label="关闭"><X size={19} /></button></div>
            <p>修改和应用清单本身不会操作集群；它会更新模拟输入或真实模式的待创建目标。</p>
            <ManifestEditor compact value={yamlDraft} onChange={setYamlDraft} validation={draftValidation} onApply={applyManifest} onReset={resetManifest} onDownload={() => {}} />
          </aside>
        </div>
      )}

      {confirmation && (
        <div className="confirm-layer" role="presentation">
          <button className="drawer-scrim" type="button" aria-label="取消操作" onClick={() => setConfirmation(null)} />
          <section className="confirm-dialog" role="alertdialog" aria-modal="true" aria-labelledby="cluster-confirm-title">
            <span className="section-kicker">REAL CLUSTER OPERATION</span>
            <h2 id="cluster-confirm-title">{confirmation === 'create' ? '确认创建真实 Pod？' : '确认删除真实 Pod？'}</h2>
            <p>{confirmation === 'create' ? `将在 kubeconfig 上下文 ${clusterRuntime.cluster.info?.context || '未知'} 中创建 ${pod.resource}。这会真实消耗集群资源。` : `将从 ${clusterRuntime.cluster.info?.context || '当前集群'} 删除 ${pod.resource}。仅 PodScope 创建并标记的 Pod 可以被删除。`}</p>
            <dl><div><dt>操作</dt><dd>{confirmation === 'create' ? 'create Pod' : 'delete Pod'}</dd></div><div><dt>目标</dt><dd>{pod.resource}</dd></div><div><dt>上下文</dt><dd>{clusterRuntime.cluster.info?.context || '连接中'}</dd></div><div><dt>镜像</dt><dd>{pod.image}</dd></div></dl>
            <div className="confirm-dialog-actions"><button className="secondary-button" type="button" onClick={() => setConfirmation(null)}>取消</button><button className={confirmation === 'delete' ? 'danger-solid' : 'primary-button'} type="button" onClick={confirmClusterAction}>{confirmation === 'create' ? '确认创建' : '确认删除'}</button></div>
          </section>
        </div>
      )}

      {toast && <div className="toast" role="status">{toast}</div>}
    </div>
  )
}
