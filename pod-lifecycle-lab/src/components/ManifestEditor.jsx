import { Check, Download, Play, RotateCcw, Save, TriangleAlert } from 'lucide-react'

export default function ManifestEditor({ value, onChange, validation, onApply, onReset, onDownload, compact = false }) {
  const containerCount = validation.pod?.containers.length || 0
  return (
    <div className={`manifest-editor ${compact ? 'compact' : ''}`}>
      {!compact && (
        <div className="manifest-toolbar">
          <div>
            <span className="section-kicker">POD MANIFEST</span>
            <h2>清单编辑器</h2>
            <p>编辑并校验模拟输入。只有通过校验后才能应用。</p>
          </div>
          <div className="toolbar-actions">
            <button className="secondary-button" type="button" onClick={onReset}><RotateCcw size={15} />恢复示例</button>
            <button className="secondary-button" type="button" onClick={onDownload}><Download size={15} />导出 YAML</button>
          </div>
        </div>
      )}
      <div className="editor-layout">
        <div className="editor-field">
          <label htmlFor={compact ? 'drawer-manifest' : 'page-manifest'}>Pod YAML 清单</label>
          <textarea
            id={compact ? 'drawer-manifest' : 'page-manifest'}
            value={value}
            onChange={(event) => onChange(event.target.value)}
            spellCheck="false"
          />
        </div>
        <aside className="validation-panel" aria-live="polite">
          <div className={`validation-title ${validation.valid ? 'valid' : 'invalid'}`}>
            {validation.valid ? <Check size={17} /> : <TriangleAlert size={17} />}
            <strong>{validation.valid ? '清单校验通过' : '需要修复清单'}</strong>
          </div>
          {validation.valid ? (
            <dl className="manifest-facts">
              <div><dt>资源</dt><dd>{validation.pod.resource}</dd></div>
              <div><dt>容器</dt><dd>{containerCount} 个</dd></div>
              <div><dt>主镜像</dt><dd>{validation.pod.image}</dd></div>
              <div><dt>容器端口</dt><dd>{validation.pod.port || '未声明'}</dd></div>
              <div><dt>CPU 请求</dt><dd>{validation.pod.cpu}</dd></div>
              <div><dt>内存请求</dt><dd>{validation.pod.memory}</dd></div>
            </dl>
          ) : (
            <ul className="validation-list errors">
              {validation.errors.map((error) => <li key={error}>{error}</li>)}
            </ul>
          )}
          {validation.warnings.length > 0 && (
            <div className="validation-warnings">
              <strong>建议</strong>
              <ul className="validation-list">{validation.warnings.map((warning) => <li key={warning}>{warning}</li>)}</ul>
            </div>
          )}
          <button className="primary-button apply-manifest" type="button" disabled={!validation.valid} onClick={onApply}>
            {compact ? <Play size={16} fill="currentColor" /> : <Save size={16} />}
            {compact ? '应用并模拟' : '应用到实验室'}
          </button>
        </aside>
      </div>
    </div>
  )
}
