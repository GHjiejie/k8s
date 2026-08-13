import { AlertTriangle, Check, Clock3, Play, Trash2 } from 'lucide-react'

function formatDate(value) {
  return new Intl.DateTimeFormat('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' }).format(new Date(value))
}

export default function HistoryView({ history, onReplay, onClear, clearConfirm, setClearConfirm }) {
  return (
    <section className="content-panel">
      <div className="content-heading">
        <div><span className="section-kicker">RUN HISTORY</span><h2>运行记录</h2><p>保留最近 20 次完成或失败的模拟，便于比较不同故障场景。</p></div>
        {history.length > 0 && !clearConfirm && <button className="secondary-button danger-button" type="button" onClick={() => setClearConfirm(true)}><Trash2 size={15} />清空记录</button>}
        {clearConfirm && <div className="confirm-actions"><span>确认清空？</span><button className="secondary-button" type="button" onClick={() => setClearConfirm(false)}>取消</button><button className="danger-solid" type="button" onClick={onClear}>确认</button></div>}
      </div>
      {history.length === 0 ? (
        <div className="empty-state large"><Clock3 size={26} /><strong>暂无运行记录</strong><span>完整运行一次生命周期或触发一个故障后，记录会自动保存在本地。</span></div>
      ) : (
        <div className="history-list">
          {history.map((record) => (
            <article key={record.id}>
              <span className={`history-outcome ${record.outcome}`}>{record.outcome === 'complete' ? <Check size={15} /> : <AlertTriangle size={15} />}</span>
              <div className="history-main"><strong>{record.namespace}/{record.podName}</strong><span>{record.image}</span></div>
              <div className="history-meta"><span>{record.outcome === 'complete' ? 'Ready' : record.failure}</span><span>{record.completedSteps} / {record.totalSteps || 20} 步</span><span>{(record.durationMs / 1000).toFixed(1)}s</span><span>{formatDate(record.createdAt)}</span></div>
              <button className="secondary-button" type="button" onClick={() => onReplay(record)}><Play size={14} />再次运行</button>
            </article>
          ))}
        </div>
      )}
    </section>
  )
}
