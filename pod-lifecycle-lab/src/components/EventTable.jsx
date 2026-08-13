export default function EventTable({ events }) {
  if (events.length === 0) {
    return <div className="empty-state"><strong>还没有事件</strong><span>运行或单步推进生命周期后，事件会按时间顺序出现在这里。</span></div>
  }

  return (
    <div className="events-table-wrap">
      <table>
        <thead><tr><th>时间</th><th>类型</th><th>原因</th><th>来源</th><th>消息</th></tr></thead>
        <tbody>
          {events.map((event) => (
            <tr key={event.id}>
              <td className="event-time">{event.time}</td>
              <td><span className={`event-type ${event.type === 'Warning' ? 'warning' : ''}`}>{event.type}</span></td>
              <td className="event-reason">{event.reason}</td>
              <td>{event.source}</td>
              <td>{event.message}{event.hint && <small className="event-hint">{event.hint}</small>}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}
