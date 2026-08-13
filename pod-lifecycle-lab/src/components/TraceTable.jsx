import { Check, LoaderCircle, X } from 'lucide-react'

export default function TraceTable({ traces, onSelect }) {
  if (traces.length === 0) {
    return <div className="empty-state"><strong>还没有内部追踪</strong><span>运行或单步推进后，这里会展示每个组件的调用、接口和输出。</span></div>
  }
  return (
    <div className="events-table-wrap trace-table-wrap">
      <table className="trace-table">
        <thead><tr><th>#</th><th>相对时间</th><th>组件</th><th>动作</th><th>接口 / 扩展点</th><th>结果</th></tr></thead>
        <tbody>
          {traces.map((trace) => (
            <tr key={trace.id}>
              <td className="trace-sequence">{String(trace.sequence).padStart(2, '0')}</td>
              <td className="event-time">{trace.time}</td>
              <td><strong className="trace-component">{trace.component}</strong><small>{trace.phase}{trace.evidence && <span className={`evidence-mark ${trace.evidence}`}>{trace.evidence === 'observed' ? '实测' : '推断'}</span>}</small></td>
              <td><button type="button" className="trace-link" onClick={() => onSelect(trace.sequence - 1)}>{trace.action}</button><small>{trace.output}</small></td>
              <td><code>{trace.api}</code></td>
              <td><span className={`trace-result ${trace.result}`}>{trace.result === 'complete' ? <Check size={12} /> : trace.result === 'failed' ? <X size={12} /> : <LoaderCircle size={12} />}{trace.result === 'complete' ? '完成' : trace.result === 'failed' ? '失败' : '处理中'}</span></td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}
