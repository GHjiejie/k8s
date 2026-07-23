import { useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import {
  clearSessionToken,
  deleteCurrentUser,
  hasSessionToken,
  loadCurrentUser,
  loginUser,
  registerUser,
  saveSessionToken,
  updateCurrentUser,
} from '../api.js'

const emptyFields = {
  email: '',
  displayName: '',
  password: '',
  currentPassword: '',
  newPassword: '',
}

export default function AccountPanel() {
  const [user, setUser] = useState(null)
  const [mode, setMode] = useState('')
  const [fields, setFields] = useState(emptyFields)
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    if (!hasSessionToken()) return
    loadCurrentUser()
      .then((response) => setUser(response.user))
      .catch(() => clearSessionToken())
  }, [])

  const open = (nextMode) => {
    setMode(nextMode)
    setError('')
    setFields(nextMode === 'profile' && user
      ? { ...emptyFields, email: user.email, displayName: user.displayName }
      : emptyFields)
  }

  const close = () => {
    if (pending) return
    setMode('')
    setError('')
  }

  const submit = async (event) => {
    event.preventDefault()
    setPending(true)
    setError('')
    try {
      if (mode === 'register') {
        const response = await registerUser({
          email: fields.email,
          password: fields.password,
          displayName: fields.displayName,
        })
        saveSessionToken(response.sessionToken)
        setUser(response.user)
      } else if (mode === 'login') {
        const response = await loginUser({
          email: fields.email,
          password: fields.password,
        })
        saveSessionToken(response.sessionToken)
        setUser(response.user)
      } else {
        const changes = {
          email: fields.email,
          displayName: fields.displayName,
        }
        if (fields.newPassword) {
          changes.currentPassword = fields.currentPassword
          changes.newPassword = fields.newPassword
        }
        const response = await updateCurrentUser(changes)
        setUser(response.user)
      }
      setMode('')
      setFields(emptyFields)
    } catch (requestError) {
      setError(requestError.message)
    } finally {
      setPending(false)
    }
  }

  const logout = () => {
    clearSessionToken()
    setUser(null)
    setMode('')
  }

  const removeAccount = async () => {
    if (!window.confirm('确定永久删除账号吗？此操作无法撤销。')) return
    setPending(true)
    setError('')
    try {
      await deleteCurrentUser()
      clearSessionToken()
      setUser(null)
      setMode('')
    } catch (requestError) {
      setError(requestError.message)
    } finally {
      setPending(false)
    }
  }

  return (
    <div className="account-panel">
      {user ? (
        <>
          <button type="button" className="account-trigger" onClick={() => open('profile')}>
            👤 {user.displayName}
          </button>
          <button type="button" className="account-secondary" onClick={logout}>退出</button>
        </>
      ) : (
        <>
          <button type="button" className="account-trigger" onClick={() => open('login')}>登录</button>
          <button type="button" className="account-secondary" onClick={() => open('register')}>注册</button>
        </>
      )}

      {mode && createPortal((
        <div className="account-dialog-backdrop" role="presentation" onMouseDown={(event) => {
          if (event.target === event.currentTarget) close()
        }}>
          <section
            className="account-dialog"
            role="dialog"
            aria-modal="true"
            aria-labelledby="account-dialog-title"
          >
            <div className="account-dialog-heading">
              <h2 id="account-dialog-title">
                {mode === 'login' && '登录账号'}
                {mode === 'register' && '创建账号'}
                {mode === 'profile' && '账号设置'}
              </h2>
              <button type="button" className="account-close" aria-label="关闭" onClick={close}>×</button>
            </div>

            <form className="account-form" onSubmit={submit}>
              {mode !== 'login' && (
                <label>
                  昵称
                  <input
                    name="displayName"
                    autoComplete="name"
                    required
                    maxLength={80}
                    value={fields.displayName}
                    onChange={(event) => setFields({ ...fields, displayName: event.target.value })}
                  />
                </label>
              )}

              <label>
                邮箱
                <input
                  name="email"
                  type="email"
                  autoComplete="email"
                  required
                  value={fields.email}
                  onChange={(event) => setFields({ ...fields, email: event.target.value })}
                />
              </label>

              {mode !== 'profile' && (
                <label>
                  密码
                  <input
                    name="password"
                    type="password"
                    autoComplete={mode === 'login' ? 'current-password' : 'new-password'}
                    required
                    minLength={8}
                    maxLength={72}
                    value={fields.password}
                    onChange={(event) => setFields({ ...fields, password: event.target.value })}
                  />
                </label>
              )}

              {mode === 'profile' && (
                <fieldset className="password-fields">
                  <legend>修改密码（可选）</legend>
                  <label>
                    当前密码
                    <input
                      name="currentPassword"
                      type="password"
                      autoComplete="current-password"
                      value={fields.currentPassword}
                      onChange={(event) => setFields({ ...fields, currentPassword: event.target.value })}
                    />
                  </label>
                  <label>
                    新密码
                    <input
                      name="newPassword"
                      type="password"
                      autoComplete="new-password"
                      minLength={8}
                      maxLength={72}
                      value={fields.newPassword}
                      onChange={(event) => setFields({ ...fields, newPassword: event.target.value })}
                    />
                  </label>
                </fieldset>
              )}

              {error && <p role="alert">{error}</p>}

              <div className="account-actions">
                <button type="submit" disabled={pending}>
                  {pending ? '正在提交…' : mode === 'profile' ? '保存修改' : mode === 'login' ? '登录' : '注册并登录'}
                </button>
                {mode === 'profile' && (
                  <button type="button" className="danger-button" disabled={pending} onClick={removeAccount}>
                    删除账号
                  </button>
                )}
              </div>
            </form>
          </section>
        </div>
      ), document.body)}
    </div>
  )
}
