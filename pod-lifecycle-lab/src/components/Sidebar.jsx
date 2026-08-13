import { Activity, BookOpen, ChevronRight, Clock3, Code2, Gauge, GitBranch, Hexagon, X } from 'lucide-react'

const items = [
  { id: 'lab', label: '生命周期实验室', icon: GitBranch, group: '工作台' },
  { id: 'manifest', label: '清单编辑器', icon: Code2 },
  { id: 'events', label: '事件观察器', icon: Activity },
  { id: 'history', label: '运行记录', icon: Clock3 },
  { id: 'concepts', label: '核心概念', icon: BookOpen, group: '学习' },
  { id: 'diagnosis', label: '故障诊断', icon: Gauge },
]

export default function Sidebar({ view, onNavigate, open, onClose, historyCount, mode, cluster }) {
  const realMode = mode === 'cluster'
  const connected = cluster?.status === 'connected'
  return (
    <>
      <aside className={`sidebar ${open ? 'open' : ''}`}>
        <div className="brand">
          <span className="brand-mark"><Hexagon size={22} strokeWidth={2.2} /></span>
          <span><strong>PodScope</strong><small>Kubernetes Lab</small></span>
          <button className="mobile-close" type="button" onClick={onClose} aria-label="关闭导航"><X size={18} /></button>
        </div>

        <nav aria-label="主导航">
          {items.map((item) => {
            const Icon = item.icon
            return (
              <div key={item.id}>
                {item.group && <p className="nav-label">{item.group}</p>}
                <button className={`nav-item ${view === item.id ? 'active' : ''}`} type="button" onClick={() => onNavigate(item.id)}>
                  <Icon size={18} />
                  <span>{item.label}</span>
                  {item.id === 'history' && historyCount > 0 && <small className="nav-count">{historyCount}</small>}
                </button>
              </div>
            )
          })}
        </nav>

        <div className="cluster-card">
          <div className="cluster-heading"><span><span className={`status-dot ${realMode ? connected ? 'healthy' : cluster?.status === 'error' ? 'error' : 'pending' : 'healthy'}`} />{realMode ? '真实集群' : '模拟环境'}</span><span>{realMode ? connected ? '已连接' : cluster?.status === 'error' ? '异常' : '连接中' : '就绪'}</span></div>
          <strong>{realMode ? cluster?.info?.context || '当前 kubeconfig' : 'podscope-local'}</strong>
          <small>{realMode ? 'Pod 状态与 Events 来自 API' : '安全模式 · 不连接真实集群'}</small>
          <div className="cluster-meta"><span>{realMode ? 'Live API' : '3 Nodes'}</span><span>{realMode ? cluster?.info?.serverVersion || '—' : 'v1.31.2'}</span></div>
        </div>

        <div className="profile" aria-label="当前实验配置">
          <span className="avatar">K</span>
          <span><strong>K8s Learner</strong><small>本地实验环境</small></span>
          <ChevronRight size={16} />
        </div>
      </aside>
      {open && <button className="sidebar-scrim" type="button" aria-label="关闭导航" onClick={onClose} />}
    </>
  )
}
