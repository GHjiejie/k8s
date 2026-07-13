import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import App from './App.jsx'

const products = [
  {
    id: 'mango',
    name: '芒果',
    categoryId: 'tropical',
    categoryName: '热带水果',
    package: '1kg/袋',
    priceCents: 2990,
    stock: 2,
    illustration: '🥭',
  },
  {
    id: 'banana',
    name: '香蕉',
    categoryId: 'tropical',
    categoryName: '热带水果',
    package: '1kg/把',
    priceCents: 1290,
    stock: 0,
    illustration: '🍌',
  },
  {
    id: 'apple-fuji',
    name: '红富士',
    categoryId: 'apple-pear',
    categoryName: '苹果与梨',
    package: '1kg/袋',
    priceCents: 1990,
    stock: 5,
    illustration: '🍎',
  },
]

const emptyCart = { cartId: 'cart_new', items: [], totalCents: 0 }

function jsonResponse(body, { ok = true, status = 200 } = {}) {
  return { ok, status, json: async () => body }
}

function successfulStoreFetch(cart = emptyCart) {
  return vi.fn(async (url, options = {}) => {
    if (url === '/api/products') return jsonResponse(products)
    if (url === '/api/carts' && options.method === 'POST') return jsonResponse(cart, { status: 201 })
    if (url === '/api/cart') return jsonResponse(cart)
    throw new Error(`Unexpected request: ${options.method || 'GET'} ${url}`)
  })
}

function memoryStorage() {
  const values = new Map()
  return {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, String(value)),
    removeItem: (key) => values.delete(key),
    clear: () => values.clear(),
  }
}

beforeEach(() => {
  vi.stubGlobal('localStorage', memoryStorage())
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

describe('App catalog', () => {
  it('loads the fruit catalog and presents stock-aware product cards', async () => {
    const fetchMock = successfulStoreFetch()
    vi.stubGlobal('fetch', fetchMock)

    render(<App />)

    expect(screen.getByText('正在准备今日鲜果…')).toBeInTheDocument()
    expect(await screen.findByRole('heading', { name: '今日鲜果' })).toBeInTheDocument()
    expect(screen.getByText('仅剩 2 份')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '香蕉已售罄' })).toBeDisabled()
    const storeLayout = screen.getByRole('main')
    expect(storeLayout).toHaveClass('store-layout')
    expect(storeLayout.children).toHaveLength(3)
    expect(screen.getByRole('complementary', { name: '商品筛选' })).toHaveClass('filters')
    expect(screen.getByLabelText('水果商品列表')).toHaveClass('product-grid')
    expect(screen.getByRole('complementary', { name: '购物车摘要' })).toHaveClass('cart-panel')
    const mangoCard = screen.getByRole('heading', { name: '芒果' }).closest('article')
    expect(within(mangoCard).getByText('1kg/袋')).toBeInTheDocument()
    expect(within(mangoCard).getByText('¥29.90')).toBeInTheDocument()
    expect(fetchMock).toHaveBeenCalledWith('/api/products', expect.objectContaining({
      signal: expect.any(AbortSignal),
    }))
    expect(localStorage.getItem('fruit-store-cart-id')).toBe('cart_new')
  })

  it('combines category, keyword, stock, and sort filters', async () => {
    vi.stubGlobal('fetch', successfulStoreFetch())
    const user = userEvent.setup()

    render(<App />)
    await screen.findByRole('heading', { name: '今日鲜果' })

    await user.selectOptions(screen.getByLabelText('水果分类'), 'tropical')
    await user.type(screen.getByLabelText('搜索水果'), '水果')
    await user.click(screen.getByLabelText('仅看有货'))
    await user.selectOptions(screen.getByLabelText('价格排序'), 'price-desc')

    expect(screen.getByRole('heading', { name: '芒果' })).toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: '香蕉' })).not.toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: '红富士' })).not.toBeInTheDocument()
  })

  it('shows an empty result and clears every active filter', async () => {
    vi.stubGlobal('fetch', successfulStoreFetch())
    const user = userEvent.setup()

    render(<App />)
    await screen.findByRole('heading', { name: '今日鲜果' })

    await user.type(screen.getByLabelText('搜索水果'), '不存在')

    const emptyState = screen.getByRole('status')
    expect(within(emptyState).getByRole('heading', { name: '没有找到合适的水果' })).toBeInTheDocument()
    await user.click(within(emptyState).getByRole('button', { name: '清空筛选' }))

    expect(screen.getByRole('heading', { name: '芒果' })).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: '香蕉' })).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: '红富士' })).toBeInTheDocument()
    expect(screen.getByLabelText('搜索水果')).toHaveValue('')
  })

  it('validates an inverted price range', async () => {
    vi.stubGlobal('fetch', successfulStoreFetch())
    const user = userEvent.setup()

    render(<App />)
    await screen.findByRole('heading', { name: '今日鲜果' })

    await user.type(screen.getByLabelText('最低价'), '30')
    await user.type(screen.getByLabelText('最高价'), '20')

    expect(screen.getByRole('alert')).toHaveTextContent('最低价格不能高于最高价格')
  })

  it('shows load failures without fallback products and retries', async () => {
    let productAttempts = 0
    const fetchMock = vi.fn(async (url, options = {}) => {
      if (url === '/api/products') {
        productAttempts += 1
        if (productAttempts === 1) throw new TypeError('Failed to fetch')
        return jsonResponse(products)
      }
      if (url === '/api/carts' && options.method === 'POST') return jsonResponse(emptyCart)
      if (url === '/api/cart') return jsonResponse(emptyCart)
      throw new Error(`Unexpected request: ${options.method || 'GET'} ${url}`)
    })
    vi.stubGlobal('fetch', fetchMock)
    const user = userEvent.setup()

    render(<App />)

    expect(await screen.findByRole('alert')).toHaveTextContent('无法连接商店服务，请稍后重试')
    expect(screen.queryByRole('heading', { name: '芒果' })).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: '重新加载' }))

    expect(await screen.findByRole('heading', { name: '今日鲜果' })).toBeInTheDocument()
    expect(productAttempts).toBe(2)
  })

  it('restores a saved cart and adds one to the existing quantity', async () => {
    const savedCart = {
      cartId: 'cart_saved',
      items: [{
        productId: 'mango',
        name: '芒果',
        package: '1kg/袋',
        illustration: '🥭',
        quantity: 1,
        availableStock: 2,
        unitPriceCents: 2990,
        lineTotalCents: 2990,
      }],
      totalCents: 2990,
    }
    const updatedCart = {
      ...savedCart,
      items: [{ ...savedCart.items[0], quantity: 2, lineTotalCents: 5980 }],
      totalCents: 5980,
    }
    localStorage.setItem('fruit-store-cart-id', 'cart_saved')
    const fetchMock = vi.fn(async (url, options = {}) => {
      if (url === '/api/products') return jsonResponse(products)
      if (url === '/api/cart' && !options.method) return jsonResponse(savedCart)
      if (url === '/api/cart/items/mango' && options.method === 'PUT') return jsonResponse(updatedCart)
      throw new Error(`Unexpected request: ${options.method || 'GET'} ${url}`)
    })
    vi.stubGlobal('fetch', fetchMock)
    const user = userEvent.setup()

    render(<App />)
    await screen.findByRole('heading', { name: '今日鲜果' })
    await user.click(screen.getByRole('button', { name: '加入购物车：芒果' }))

    const summary = screen.getByRole('complementary', { name: '购物车摘要' })
    expect(within(summary).getByText('共 2 份')).toBeInTheDocument()
    expect(within(summary).getByText('¥59.80')).toBeInTheDocument()
    expect(fetchMock).toHaveBeenCalledWith('/api/cart/items/mango', expect.objectContaining({
      body: '{"quantity":2}',
      headers: expect.objectContaining({ 'X-Cart-ID': 'cart_saved' }),
      method: 'PUT',
    }))
  })

  it('replaces an expired saved cart and explains the recovery', async () => {
    localStorage.setItem('fruit-store-cart-id', 'cart_expired')
    const fetchMock = vi.fn(async (url, options = {}) => {
      if (url === '/api/products') return jsonResponse(products)
      if (url === '/api/cart') {
        return jsonResponse(
          { code: 'CART_NOT_FOUND', message: '购物车不存在或已过期' },
          { ok: false, status: 404 },
        )
      }
      if (url === '/api/carts' && options.method === 'POST') return jsonResponse(emptyCart)
      throw new Error(`Unexpected request: ${options.method || 'GET'} ${url}`)
    })
    vi.stubGlobal('fetch', fetchMock)

    render(<App />)

    expect(await screen.findByText('之前的购物车已过期，请重新选择商品')).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: '今日鲜果' })).toBeInTheDocument()
    expect(localStorage.getItem('fruit-store-cart-id')).toBe('cart_new')
  })
})
