import { StrictMode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react'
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

function deferred() {
  let resolve
  let reject
  const promise = new Promise((onResolve, onReject) => {
    resolve = onResolve
    reject = onReject
  })
  return { promise, resolve, reject }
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

  it('applies price bounds and changes rendered card order', async () => {
    vi.stubGlobal('fetch', successfulStoreFetch())
    const user = userEvent.setup()

    render(<App />)
    await screen.findByRole('heading', { name: '今日鲜果' })

    await user.type(screen.getByLabelText('最低价'), '15')
    await user.type(screen.getByLabelText('最高价'), '25')
    expect(screen.getByRole('heading', { name: '红富士' })).toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: '香蕉' })).not.toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: '芒果' })).not.toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: '清空筛选' }))
    const productGrid = screen.getByLabelText('水果商品列表')
    await user.selectOptions(screen.getByLabelText('价格排序'), 'price-asc')
    expect(within(productGrid).getAllByRole('heading').map((heading) => heading.textContent))
      .toEqual(['香蕉', '红富士', '芒果'])
    await user.selectOptions(screen.getByLabelText('价格排序'), 'price-desc')
    expect(within(productGrid).getAllByRole('heading').map((heading) => heading.textContent))
      .toEqual(['芒果', '红富士', '香蕉'])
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

  it('starts one active initialization when rendered under StrictMode', async () => {
    const productsRequest = deferred()
    const cartRequest = deferred()
    const fetchMock = vi.fn((url, options = {}) => {
      if (url === '/api/products') return productsRequest.promise
      if (url === '/api/carts' && options.method === 'POST') return cartRequest.promise
      throw new Error(`Unexpected request: ${options.method || 'GET'} ${url}`)
    })
    vi.stubGlobal('fetch', fetchMock)

    render(<StrictMode><App /></StrictMode>)

    await waitFor(() => {
      expect(fetchMock.mock.calls.filter(([url]) => url === '/api/products')).toHaveLength(1)
      expect(fetchMock.mock.calls.filter(([url]) => url === '/api/carts')).toHaveLength(1)
    })
    productsRequest.resolve(jsonResponse(products))
    cartRequest.resolve(jsonResponse(emptyCart))

    expect(await screen.findByRole('heading', { name: '今日鲜果' })).toBeInTheDocument()
    expect(localStorage.getItem('fruit-store-cart-id')).toBe('cart_new')
  })

  it('does not let a stale cart creation overwrite a retried initialization', async () => {
    const staleCartRequest = deferred()
    const staleBodyRead = deferred()
    const updatedCart = {
      cartId: 'cart_current',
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
    let productAttempts = 0
    let cartAttempts = 0
    const fetchMock = vi.fn((url, options = {}) => {
      if (url === '/api/products') {
        productAttempts += 1
        return productAttempts === 1
          ? Promise.reject(new TypeError('Failed to fetch'))
          : Promise.resolve(jsonResponse(products))
      }
      if (url === '/api/carts' && options.method === 'POST') {
        cartAttempts += 1
        return cartAttempts === 1
          ? staleCartRequest.promise
          : Promise.resolve(jsonResponse({ ...emptyCart, cartId: 'cart_current' }))
      }
      if (url === '/api/cart/items/mango' && options.method === 'PUT') {
        return Promise.resolve(jsonResponse(updatedCart))
      }
      throw new Error(`Unexpected request: ${options.method || 'GET'} ${url}`)
    })
    vi.stubGlobal('fetch', fetchMock)
    const user = userEvent.setup()

    render(<App />)
    await screen.findByRole('alert')
    await user.click(screen.getByRole('button', { name: '重新加载' }))
    await screen.findByRole('heading', { name: '今日鲜果' })
    expect(localStorage.getItem('fruit-store-cart-id')).toBe('cart_current')

    await act(async () => {
      staleCartRequest.resolve({
        ok: true,
        status: 200,
        json: async () => {
          staleBodyRead.resolve()
          return { ...emptyCart, cartId: 'cart_stale' }
        },
      })
      await staleBodyRead.promise
    })
    expect(localStorage.getItem('fruit-store-cart-id')).toBe('cart_current')

    await user.click(screen.getByRole('button', { name: '加入购物车：芒果' }))
    expect(fetchMock).toHaveBeenCalledWith('/api/cart/items/mango', expect.objectContaining({
      headers: expect.objectContaining({ 'X-Cart-ID': 'cart_current' }),
    }))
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

  it('disables every add action while a serialized mutation is pending', async () => {
    const mutationRequest = deferred()
    const fetchMock = vi.fn((url, options = {}) => {
      if (url === '/api/products') return Promise.resolve(jsonResponse(products))
      if (url === '/api/carts' && options.method === 'POST') return Promise.resolve(jsonResponse(emptyCart))
      if (url === '/api/cart/items/mango' && options.method === 'PUT') return mutationRequest.promise
      throw new Error(`Unexpected request: ${options.method || 'GET'} ${url}`)
    })
    vi.stubGlobal('fetch', fetchMock)
    const user = userEvent.setup()

    render(<App />)
    await screen.findByRole('heading', { name: '今日鲜果' })
    await user.click(screen.getByRole('button', { name: '加入购物车：芒果' }))

    expect(screen.getByRole('button', { name: '加入购物车：芒果' })).toBeDisabled()
    expect(screen.getByRole('button', { name: '加入购物车：红富士' })).toBeDisabled()
    expect(fetchMock.mock.calls.filter(([url]) => url.startsWith('/api/cart/items/'))).toHaveLength(1)

    mutationRequest.resolve(jsonResponse({
      cartId: 'cart_new',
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
    }))

    await waitFor(() => expect(screen.getByRole('button', { name: '加入购物车：红富士' })).toBeEnabled())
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
