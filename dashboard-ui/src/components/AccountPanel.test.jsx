import { cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { SESSION_STORAGE_KEY } from '../api.js'
import AccountPanel from './AccountPanel.jsx'

function memoryStorage() {
  const values = new Map()
  return {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, String(value)),
    removeItem: (key) => values.delete(key),
    clear: () => values.clear(),
  }
}

function jsonResponse(data, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => data,
  }
}

beforeEach(() => {
  vi.stubGlobal('localStorage', memoryStorage())
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

describe('AccountPanel', () => {
  it('registers a user, stores the session, and renders the account name', async () => {
    const fetchMock = vi.fn(async (url, options = {}) => {
      if (url === '/api/users/register' && options.method === 'POST') {
        expect(JSON.parse(options.body)).toEqual({
          displayName: '小明',
          email: 'ming@example.com',
          password: 'password123',
        })
        return jsonResponse({
          user: { id: 'user_1', email: 'ming@example.com', displayName: '小明' },
          sessionToken: 'session-token',
        })
      }
      throw new Error(`Unexpected request: ${options.method || 'GET'} ${url}`)
    })
    vi.stubGlobal('fetch', fetchMock)
    const user = userEvent.setup()

    render(<AccountPanel />)
    await user.click(screen.getByRole('button', { name: '注册' }))
    await user.type(screen.getByLabelText('昵称'), '小明')
    await user.type(screen.getByLabelText('邮箱'), 'ming@example.com')
    await user.type(screen.getByLabelText('密码'), 'password123')
    await user.click(screen.getByRole('button', { name: '注册并登录' }))

    expect(await screen.findByRole('button', { name: '👤 小明' })).toBeInTheDocument()
    expect(localStorage.getItem(SESSION_STORAGE_KEY)).toBe('session-token')
  })

  it('loads, updates, and deletes the current account', async () => {
    localStorage.setItem(SESSION_STORAGE_KEY, 'session-token')
    let displayName = '小明'
    const fetchMock = vi.fn(async (url, options = {}) => {
      expect(options.headers.Authorization).toBe('Bearer session-token')
      if (url === '/api/users/me' && !options.method) {
        return jsonResponse({ user: { id: 'user_1', email: 'ming@example.com', displayName } })
      }
      if (url === '/api/users/me' && options.method === 'PATCH') {
        displayName = JSON.parse(options.body).displayName
        return jsonResponse({ user: { id: 'user_1', email: 'ming@example.com', displayName } })
      }
      if (url === '/api/users/me' && options.method === 'DELETE') {
        return jsonResponse({})
      }
      throw new Error(`Unexpected request: ${options.method || 'GET'} ${url}`)
    })
    vi.stubGlobal('fetch', fetchMock)
    vi.stubGlobal('confirm', vi.fn(() => true))
    const user = userEvent.setup()

    render(<AccountPanel />)
    await user.click(await screen.findByRole('button', { name: '👤 小明' }))
    const displayNameInput = screen.getByLabelText('昵称')
    await user.clear(displayNameInput)
    await user.type(displayNameInput, '小红')
    await user.click(screen.getByRole('button', { name: '保存修改' }))

    expect(await screen.findByRole('button', { name: '👤 小红' })).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: '👤 小红' }))
    await user.click(screen.getByRole('button', { name: '删除账号' }))

    await waitFor(() => expect(screen.getByRole('button', { name: '登录' })).toBeInTheDocument())
    expect(localStorage.getItem(SESSION_STORAGE_KEY)).toBeNull()
  })
})
