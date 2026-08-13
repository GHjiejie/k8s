import {
  Activity, AlertTriangle, ArrowRight, Braces, Check, CloudCog, Code2, Container, Database,
  Eye, FileInput, GitBranch, Info, ListChecks, Network, Pause, Play, RotateCcw, Server,
  ShieldCheck, SkipForward, TerminalSquare, X,
} from 'lucide-react'
import { useState } from 'react'
import EventTable from '../components/EventTable.jsx'
import TraceTable from '../components/TraceTable.jsx'

const icons = [TerminalSquare, CloudCog, ShieldCheck, ShieldCheck, Braces, ListChecks, ShieldCheck, Database, GitBranch, ListChecks, Activity, GitBranch, Server, FileInput, Container, Network, CloudCog, Container, Activity, Eye]

function StatusDot({ state }) {
  return <span className={`status-dot ${state}`} aria-hidden="true" />
}

function LifecycleNode({ step, index, current, runStatus, onSelect }) {
  const Icon = icons[index % icons.length]
  const state = runStatus === 'idle'
    ? 'waiting'
    : runStatus === 'failed' && index === current
      ? 'failed'
      : index < current || (runStatus === 'complete' && index === current)
        ? 'complete'
        : index === current
          ? 'active'
          : 'waiting'
  return (
    <button className={`life-node ${state}`} type="button" onClick={() => onSelect(index)} aria-current={runStatus !== 'idle' && index === current ? 'step' : undefined}>
      <span className="node-icon"><Icon size={17} /></span>
      <span className="node-copy"><span className="node-phase">{step.phase}</span><span className="node-title">{step.title}</span><span className="node-short">{step.short}</span></span>
      <span className="node-state" aria-label={state}>{state === 'complete' ? <Check size={15} /> : state === 'failed' ? <X size={15} /> : index + 1}</span>
    </button>
  )
}

function DetailOverview({ step, simulation }) {
  return (
    <div className="detail-content rich-detail">
      <div className="detail-index">{String(step.index + 1).padStart(2, '0')}</div>
      <span className="detail-eyebrow">{step.phase} · {step.component}</span>
      <h3>{step.title}</h3>
      <p className="detail-lead">{step.description}</p>
      <div className="api-call"><span>接口 / 扩展点</span><code>{step.api}</code></div>
      <section className="detail-section"><h4>内部机制</h4><p>{step.mechanism}</p></section>
      <div className="io-grid"><div><span>输入</span><p>{step.input}</p></div><ArrowRight size={16} /><div><span>输出</span><p>{step.output}</p></div></div>
      <section className="detail-section"><h4>关键动作</h4><ol className="operation-list">{step.operations.map((operation) => <li key={operation}>{operation}</li>)}</ol></section>
      {simulation.status === 'failed' && simulation.selected === simulation.current && <div className="failure-callout"><AlertTriangle size={18} /><div><strong>{simulation.failureInfo.title}</strong><p>{simulation.failureInfo.message}</p><small>{simulation.failureInfo.hint}</small></div></div>}
    </div>
  )
}

function StateDetail({ step, simulation, pod, failure }) {
  return (
    <div className="state-detail">
      <div className="state-summary"><span>当前模拟快照</span><strong>{simulation.podPhase}</strong><small>{simulation.currentCondition}</small></div>
      <dl className="object-state">
        <div><dt>metadata.name</dt><dd>{pod.name}</dd></div><div><dt>metadata.namespace</dt><dd>{pod.namespace}</dd></div><div><dt>status.phase</dt><dd>{simulation.podPhase}</dd></div><div><dt>spec.nodeName</dt><dd>{simulation.reachedStep('bind') ? 'node-a' : 'null'}</dd></div><div><dt>status.podIP</dt><dd>{simulation.reachedStep('network') ? '10.244.1.18' : 'null'}</dd></div><div><dt>Ready</dt><dd>{simulation.status === 'complete' ? 'True' : 'False'}</dd></div><div><dt>restartCount</dt><dd>{failure === 'crash' && simulation.status === 'failed' ? '4' : '0'}</dd></div>
      </dl>
      <section className="field-changes"><span className="section-kicker">STEP FIELD CHANGES</span><h4>本步骤关注字段</h4>{step.stateChanges.map((change) => <div key={change.path}><code>{change.path}</code><span>{change.value}</span></div>)}</section>
    </div>
  )
}

function ObserveDetail({ step, onCopy }) {
  return (
    <div className="observe-detail">
      <section><span className="section-kicker">OBSERVABILITY</span><h4>可观测信号</h4><ul>{step.signals.map((signal) => <li key={signal}><Info size={14} />{signal}</li>)}</ul></section>
      <section><span className="section-kicker">DEBUG COMMANDS</span><h4>针对本步骤的命令</h4><div className="step-commands">{step.commands.map((command) => <code key={command}>{command}<button type="button" onClick={() => onCopy(command, '命令已复制')}>复制</button></code>)}</div></section>
      <div className="observe-note"><AlertTriangle size={15} /><span>并非所有内部步骤都会产生 Kubernetes Event。API audit log、组件日志和 metrics 往往是唯一证据。</span></div>
    </div>
  )
}

export default function LabView({ simulation, steps, pod, failure, setFailure, speed, setSpeed, onCopy, onOpenManifest }) {
  const [rightTab, setRightTab] = useState('detail')
  const [bottomTab, setBottomTab] = useState('trace')
  const selectedStep = steps[simulation.selected]
  const controlSteps = steps.filter((step) => step.lane === 'control')
  const nodeSteps = steps.filter((step) => step.lane === 'node')
  const commands = [`kubectl get pod ${pod.name} -n ${pod.namespace} -w`, `kubectl describe pod ${pod.name} -n ${pod.namespace}`, `kubectl get events -n ${pod.namespace} --sort-by=.lastTimestamp`, `kubectl logs ${pod.name} -n ${pod.namespace} -c ${pod.primaryContainer} --previous`]
  const statusTitle = simulation.status === 'failed' ? simulation.failureInfo?.title : simulation.status === 'complete' ? 'Pod 已就绪' : simulation.status === 'running' ? '创建中' : simulation.status === 'paused' ? '已暂停' : '等待开始'

  return (
    <>
      <section className="summary-grid" aria-label="运行概览">
        <div className="summary-card primary"><span className="summary-label">当前状态</span><strong>{statusTitle}</strong><span><StatusDot state={simulation.status === 'failed' ? 'error' : simulation.status === 'complete' ? 'healthy' : 'pending'} />{simulation.podPhase}</span></div>
        <div className="summary-card"><span className="summary-label">已完成步骤</span><strong>{simulation.completedCount}<small> / {steps.length}</small></strong><span>{simulation.progress}% 完成 · {(simulation.elapsedMs / 1000).toFixed(1)}s</span></div>
        <div className="summary-card"><span className="summary-label">目标节点</span><strong>{simulation.reachedStep('bind') ? 'node-a' : '待调度'}</strong><span>CPU 请求 {pod.cpu}</span></div>
        <div className="summary-card"><span className="summary-label">Pod IP</span><strong>{simulation.reachedStep('network') ? '10.244.1.18' : '—'}</strong><span>{pod.resource}</span></div>
      </section>

      <section className="control-bar" aria-label="模拟控制">
        <div className="run-controls">
          {simulation.status === 'running' ? <button className="primary-button" type="button" onClick={simulation.pause}><Pause size={17} fill="currentColor" />暂停</button> : <button className="primary-button" type="button" onClick={simulation.start}><Play size={17} fill="currentColor" />{simulation.status === 'idle' ? '运行生命周期' : ['failed', 'complete'].includes(simulation.status) ? '重新运行' : '继续'}</button>}
          <button className="icon-button" type="button" onClick={simulation.next} disabled={simulation.status === 'running' || simulation.status === 'complete'} aria-label="下一步"><SkipForward size={18} /></button><button className="icon-button" type="button" onClick={simulation.reset} aria-label="重置"><RotateCcw size={18} /></button><button className="icon-button manifest-shortcut" type="button" onClick={onOpenManifest} aria-label="编辑 Pod YAML"><Code2 size={18} /></button>
        </div>
        <div className="control-fields"><label>故障注入<select value={failure} onChange={(event) => { setFailure(event.target.value); simulation.reset() }}><option value="none">无故障 · 正常流程</option><option value="unschedulable">CPU 不足 · Pending</option><option value="image">私有镜像 · ImagePullBackOff</option><option value="crash">进程退出 · CrashLoopBackOff</option><option value="probe">探针失败 · NotReady</option></select></label><label>运行速度<select value={speed} onChange={(event) => setSpeed(Number(event.target.value))}><option value="1700">慢速 · 1.7s</option><option value="1100">标准 · 1.1s</option><option value="600">快速 · 0.6s</option></select></label></div>
      </section>

      <section id="lifecycle" className="lifecycle-panel detailed-lifecycle">
        <div className="panel-heading"><div><span className="section-kicker">20-STAGE COMPONENT TRACE</span><h2>组件协作轨迹</h2></div><div className="legend"><span><StatusDot state="healthy" />已完成</span><span><StatusDot state="active" />进行中</span><span><StatusDot state="idle" />等待</span></div></div>
        <div className="progress-track" aria-label={`生命周期进度 ${simulation.progress}%`}><span style={{ width: `${simulation.progress}%` }} /></div>
        <div className="trace-layout">
          <div className="trace-map">
            <div className="lane-label"><span>CLIENT & CONTROL PLANE · {controlSteps.length} STEPS</span><i /></div>
            <div className="node-list control-steps">{controlSteps.map((step) => <LifecycleNode key={step.id} step={step} index={step.index} current={simulation.current} runStatus={simulation.status} onSelect={simulation.setSelected} />)}</div>
            <div className="lane-bridge"><span>Binding 写入后由 node-a 的 kubelet 接管</span><ArrowRight size={16} /></div>
            <div className="lane-label node"><span>WORKER NODE · node-a · {nodeSteps.length} STEPS</span><i /></div>
            <div className="node-list worker">{nodeSteps.map((step) => <LifecycleNode key={step.id} step={step} index={step.index} current={simulation.current} runStatus={simulation.status} onSelect={simulation.setSelected} />)}</div>
          </div>
          <aside className="detail-panel expanded-detail">
            <div className="detail-tabs" role="tablist"><button type="button" className={rightTab === 'detail' ? 'active' : ''} onClick={() => setRightTab('detail')} role="tab" aria-selected={rightTab === 'detail'}>机制详情</button><button type="button" className={rightTab === 'state' ? 'active' : ''} onClick={() => setRightTab('state')} role="tab" aria-selected={rightTab === 'state'}>字段变化</button><button type="button" className={rightTab === 'observe' ? 'active' : ''} onClick={() => setRightTab('observe')} role="tab" aria-selected={rightTab === 'observe'}>观察排障</button></div>
            {rightTab === 'detail' && <DetailOverview step={selectedStep} simulation={simulation} />}
            {rightTab === 'state' && <StateDetail step={selectedStep} simulation={simulation} pod={pod} failure={failure} />}
            {rightTab === 'observe' && <ObserveDetail step={selectedStep} onCopy={onCopy} />}
          </aside>
        </div>
      </section>

      <section id="events" className="observability-panel">
        <div className="bottom-tabs" role="tablist"><button type="button" className={bottomTab === 'trace' ? 'active' : ''} onClick={() => setBottomTab('trace')} aria-selected={bottomTab === 'trace'}><Braces size={16} />内部追踪 <span>{simulation.traces.length}</span></button><button type="button" className={bottomTab === 'events' ? 'active' : ''} onClick={() => setBottomTab('events')} aria-selected={bottomTab === 'events'}><Activity size={16} />Kubernetes Events <span>{simulation.events.length}</span></button><button type="button" className={bottomTab === 'commands' ? 'active' : ''} onClick={() => setBottomTab('commands')} aria-selected={bottomTab === 'commands'}><TerminalSquare size={16} />通用命令</button></div>
        {bottomTab === 'trace' && <TraceTable traces={simulation.traces} onSelect={(index) => { simulation.setSelected(index); setRightTab('detail') }} />}
        {bottomTab === 'events' && <EventTable events={simulation.events} />}
        {bottomTab === 'commands' && <div className="command-grid">{commands.map((command) => <code key={command}>{command}<button type="button" onClick={() => onCopy(command, '命令已复制')}>复制</button></code>)}</div>}
      </section>
    </>
  )
}
