import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import App from './App.jsx'

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

describe('App', () => {
  it('shows the backend response received through the gateway', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ service: 'backend-service', message: 'Hello through Higress' }),
    })
    vi.stubGlobal('fetch', fetchMock)

    render(<App />)

    expect(screen.getByText('Connecting to backend…')).toBeInTheDocument()
    expect(await screen.findByText('Hello through Higress')).toBeInTheDocument()
    expect(screen.getByText('backend-service')).toBeInTheDocument()
    expect(fetchMock).toHaveBeenCalledWith('/api/message', expect.objectContaining({ signal: expect.any(AbortSignal) }))
  })

  it('shows an error and retries the request', async () => {
    const fetchMock = vi.fn()
      .mockRejectedValueOnce(new Error('gateway unavailable'))
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ service: 'backend-service', message: 'Hello through Higress' }),
      })
    vi.stubGlobal('fetch', fetchMock)

    render(<App />)

    expect(await screen.findByRole('alert')).toHaveTextContent('gateway unavailable')
    await userEvent.click(screen.getByRole('button', { name: 'Retry' }))
    expect(await screen.findByText('Hello through Higress')).toBeInTheDocument()
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })
})
