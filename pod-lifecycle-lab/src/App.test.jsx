import '@testing-library/jest-dom/vitest'
import { fireEvent, render, screen } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import App from './App.jsx'

describe('Pod lifecycle lab', () => {
  beforeEach(() => {
    vi.stubGlobal('scrollTo', vi.fn())
    vi.stubGlobal('fetch', vi.fn(() => new Promise(() => {})))
  })

  it('renders the lifecycle steps and opens the manifest drawer', () => {
    render(<App />)
    expect(screen.getByRole('heading', { name: 'Pod 创建生命周期' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /准备请求上下文/ })).toBeInTheDocument()
    expect(screen.getAllByRole('button', { name: /创建并启动业务容器/ })).toHaveLength(1)
    fireEvent.click(screen.getByRole('button', { name: /查看 Pod YAML/ }))
    expect(screen.getByRole('dialog', { name: '创建清单' })).toBeInTheDocument()
    expect(screen.getByLabelText('Pod YAML 清单').value).toContain('kind: Pod')
  })

  it('advances the simulation one step', () => {
    render(<App />)
    fireEvent.click(screen.getByRole('button', { name: '下一步' }))
    expect(screen.getByText('1', { selector: '.summary-card strong' })).toBeInTheDocument()
    expect(screen.getAllByRole('button', { name: /发送 HTTPS 创建请求/ })[0]).toHaveAttribute('aria-current', 'step')
  })

  it('navigates to every feature page', () => {
    render(<App />)
    fireEvent.click(screen.getByRole('button', { name: '清单编辑器' }))
    expect(screen.getByRole('heading', { name: '清单编辑器', level: 2 })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '核心概念' }))
    expect(screen.getByRole('heading', { name: 'Pod 核心概念', level: 2 })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '故障诊断' }))
    expect(screen.getByRole('heading', { name: '故障诊断', level: 2 })).toBeInTheDocument()
  })

  it('validates manifest edits before applying', () => {
    render(<App />)
    fireEvent.click(screen.getByRole('button', { name: '清单编辑器' }))
    fireEvent.change(screen.getByLabelText('Pod YAML 清单'), { target: { value: 'kind: Service' } })
    expect(screen.getByText('需要修复清单')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '应用到实验室' })).toBeDisabled()
  })
})
