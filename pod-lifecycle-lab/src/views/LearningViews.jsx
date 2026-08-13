import { AlertTriangle, ArrowRight, CheckCircle2, Copy, Search } from 'lucide-react'
import { useMemo, useState } from 'react'
import { concepts, diagnostics } from '../lifecycle.js'

export function ConceptsView() {
  return (
    <section className="content-panel">
      <div className="content-heading"><div><span className="section-kicker">KUBERNETES FUNDAMENTALS</span><h2>Pod 核心概念</h2><p>理解状态字段之间的区别，才能准确判断 Pod 处于生命周期的哪个位置。</p></div></div>
      <div className="concept-grid">
        {concepts.map((concept, index) => (
          <article className="concept-card" key={concept.title}>
            <span className="concept-number">0{index + 1}</span><small>{concept.tag}</small><h3>{concept.title}</h3><p>{concept.text}</p>
          </article>
        ))}
      </div>
      <div className="concept-flow" aria-label="Pod 状态关系">
        <span>YAML 期望状态</span><ArrowRight size={16} /><span>Pod Phase</span><ArrowRight size={16} /><span>Container Status</span><ArrowRight size={16} /><span>Conditions / Ready</span>
      </div>
    </section>
  )
}

export function DiagnosisView({ onCopy }) {
  const [selected, setSelected] = useState(diagnostics[0].id)
  const [query, setQuery] = useState('')
  const visible = useMemo(() => diagnostics.filter((item) => item.symptom.toLowerCase().includes(query.trim().toLowerCase())), [query])
  const detail = diagnostics.find((item) => item.id === selected) || visible[0]

  return (
    <section className="content-panel diagnosis-page">
      <div className="content-heading"><div><span className="section-kicker">TROUBLESHOOTING</span><h2>故障诊断</h2><p>从可见症状出发，沿事件、状态和日志逐层定位原因。</p></div></div>
      <label className="diagnosis-search"><Search size={15} /><span className="sr-only">搜索故障</span><input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="搜索故障，例如 Pending" /></label>
      <div className="diagnosis-layout">
        <div className="diagnosis-list" role="list">
          {visible.map((item) => <button type="button" key={item.id} className={selected === item.id ? 'active' : ''} onClick={() => setSelected(item.id)}><AlertTriangle size={16} /><span>{item.symptom}</span><ArrowRight size={14} /></button>)}
        </div>
        {detail ? (
          <article className="diagnosis-detail">
            <span className="section-kicker">DIAGNOSIS PLAYBOOK</span><h3>{detail.symptom}</h3>
            <div className="diagnosis-focus"><CheckCircle2 size={17} /><span><strong>第一观察点</strong>{detail.focus}</span></div>
            <h4>常见原因</h4><ul>{detail.reasons.map((reason) => <li key={reason}>{reason}</li>)}</ul>
            <h4>建议命令</h4><div className="diagnosis-commands">{detail.commands.map((command) => <code key={command}>{command}<button type="button" onClick={() => onCopy(command, '命令已复制')} aria-label={`复制 ${command}`}><Copy size={13} /></button></code>)}</div>
          </article>
        ) : <div className="empty-state"><strong>没有匹配的诊断手册</strong><span>尝试搜索 Pending、Image 或 Ready。</span></div>}
      </div>
    </section>
  )
}
