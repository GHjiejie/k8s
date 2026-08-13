import { Activity, Copy, Filter, Play, TerminalSquare } from 'lucide-react'
import { useMemo, useState } from 'react'
import EventTable from '../components/EventTable.jsx'

export default function EventsView({ events, commands, onCopy, onGoLab }) {
  const [type, setType] = useState('all')
  const [query, setQuery] = useState('')
  const filtered = useMemo(() => events.filter((event) => {
    const matchesType = type === 'all' || event.type === type
    const needle = query.trim().toLowerCase()
    const matchesQuery = !needle || [event.reason, event.source, event.message].join(' ').toLowerCase().includes(needle)
    return matchesType && matchesQuery
  }), [events, query, type])

  return (
    <div className="page-stack">
      <section className="content-panel">
        <div className="content-heading">
          <div><span className="section-kicker">EVENT STREAM</span><h2>事件观察器</h2><p>按时间查看模拟过程中由 API Server、Scheduler 和 kubelet 产生的事件。</p></div>
          <button className="secondary-button" type="button" disabled={events.length === 0} onClick={() => onCopy(JSON.stringify(events, null, 2), '事件 JSON 已复制')}><Copy size={15} />复制 JSON</button>
        </div>
        <div className="filter-bar">
          <label><Filter size={14} />事件类型
            <select value={type} onChange={(event) => setType(event.target.value)}>
              <option value="all">全部</option><option value="Normal">Normal</option><option value="Warning">Warning</option>
            </select>
          </label>
          <label className="search-field">搜索
            <input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="原因、来源或消息" />
          </label>
          <span className="result-count">显示 {filtered.length} / {events.length} 条</span>
        </div>
        <EventTable events={filtered} />
        {events.length === 0 && <button className="primary-button empty-action" type="button" onClick={onGoLab}><Play size={15} fill="currentColor" />前往实验室</button>}
      </section>

      <section className="content-panel">
        <div className="content-heading compact-heading"><div><span className="section-kicker">KUBECTL TOOLBOX</span><h2>调试命令</h2></div></div>
        <div className="command-grid expanded">
          {commands.map(({ command, help }) => (
            <div className="command-item" key={command}><span>{help}</span><code>{command}<button type="button" onClick={() => onCopy(command, '命令已复制')}>复制</button></code></div>
          ))}
        </div>
      </section>
    </div>
  )
}
