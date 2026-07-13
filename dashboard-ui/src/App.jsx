import { useCallback, useEffect, useState } from 'react'
import { loadMessage } from './api.js'

export default function App() {
  const [attempt, setAttempt] = useState(0)
  const [state, setState] = useState({ status: 'loading' })

  const retry = useCallback(() => setAttempt((value) => value + 1), [])

  useEffect(() => {
    const controller = new AbortController()
    setState({ status: 'loading' })
    loadMessage(controller.signal)
      .then((data) => setState({ status: 'success', data }))
      .catch((error) => {
        if (error.name !== 'AbortError') {
          setState({ status: 'error', message: error.message })
        }
      })
    return () => controller.abort()
  }, [attempt])

  return (
    <main className="shell">
      <section className="card">
        <p className="eyebrow">Local Kubernetes</p>
        <h1>Higress Gateway Demo</h1>
        <p className="frontend-status">Frontend: dashboard-ui</p>

        {state.status === 'loading' && <p>Connecting to backend…</p>}

        {state.status === 'error' && (
          <div className="error" role="alert">
            <p>{state.message}</p>
            <button type="button" onClick={retry}>Retry</button>
          </div>
        )}

        {state.status === 'success' && (
          <div className="success">
            <span className="status-dot" aria-hidden="true" />
            <p>{state.data.message}</p>
            <small>{state.data.service}</small>
          </div>
        )}
      </section>
    </main>
  )
}
