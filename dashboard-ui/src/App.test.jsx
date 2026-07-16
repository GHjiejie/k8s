import { StrictMode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import App from './App.jsx'
import OrderSuccessDialog from './components/OrderSuccessDialog.jsx'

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

function useViewport({ mobile }) {
  vi.stubGlobal('matchMedia', vi.fn((query) => ({
    matches: mobile && query === '(max-width: 900px)',
    media: query,
    onchange: null,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  })))
}

function expandedCart(quantity, { cartId = 'cart_new', availableStock = 2 } = {}) {
  return {
    cartId,
    items: quantity > 0 ? [{
      productId: 'mango',
      name: '芒果',
      package: '1kg/袋',
      illustration: '🥭',
      quantity,
      availableStock,
      unitPriceCents: 2990,
      lineTotalCents: quantity * 2990,
    }] : [],
    totalCents: quantity * 2990,
  }
}

function statefulStoreFetch({ initialQuantity = 0, checkoutResponse } = {}) {
  let quantity = initialQuantity
  let stock = 2
  const fetchMock = vi.fn(async (url, options = {}) => {
    if (url === '/api/products') {
      return jsonResponse(products.map((product) => (
        product.id === 'mango' ? { ...product, stock } : product
      )))
    }
    if (url === '/api/carts' && options.method === 'POST') {
      return jsonResponse(expandedCart(quantity), { status: 201 })
    }
    if (url === '/api/cart' && !options.method) return jsonResponse(expandedCart(quantity))
    if (url === '/api/cart/items/mango' && options.method === 'PUT') {
      quantity = JSON.parse(options.body).quantity
      return jsonResponse(expandedCart(quantity))
    }
    if (url === '/api/cart/checkout' && options.method === 'POST') {
      const fields = JSON.parse(options.body)
      const order = checkoutResponse || {
        orderNumber: 'order_1001',
        items: expandedCart(quantity).items,
        totalCents: quantity * 2990,
        ...fields,
        status: 'paid',
        createdAt: '2026-07-14T08:00:00Z',
      }
      stock -= quantity
      quantity = 0
      return jsonResponse(order, { status: 201 })
    }
    throw new Error(`Unexpected request: ${options.method || 'GET'} ${url}`)
  })
  return fetchMock
}

beforeEach(() => {
  vi.stubGlobal('localStorage', memoryStorage())
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

describe('App catalog', () => {
  it('collapses the complete mobile filters and preserves applied values across keyboard toggles', async () => {
    useViewport({ mobile: true })
    vi.stubGlobal('fetch', successfulStoreFetch())
    const user = userEvent.setup()

    render(<App />)
    await screen.findByRole('heading', { name: '今日鲜果' })

    const disclosure = screen.getByRole('button', { name: '展开商品筛选' })
    expect(disclosure).toHaveAttribute('aria-expanded', 'false')
    expect(disclosure).toHaveAttribute('aria-controls', 'product-filter-form')
    expect(screen.getByLabelText('搜索水果')).not.toBeVisible()
    expect(screen.getByLabelText('水果分类')).not.toBeVisible()
    expect(screen.getByLabelText('最低价')).not.toBeVisible()
    expect(screen.getByLabelText('最高价')).not.toBeVisible()
    expect(screen.getByLabelText('仅看有货')).not.toBeVisible()
    expect(screen.getByLabelText('价格排序')).not.toBeVisible()

    disclosure.focus()
    await user.keyboard('{Enter}')
    expect(disclosure).toHaveAttribute('aria-expanded', 'true')
    await user.type(screen.getByLabelText('搜索水果'), '芒')
    expect(screen.getByRole('heading', { name: '芒果' })).toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: '红富士' })).not.toBeInTheDocument()

    disclosure.focus()
    await user.keyboard(' ')
    expect(disclosure).toHaveAttribute('aria-expanded', 'false')
    expect(screen.getByLabelText('搜索水果')).not.toBeVisible()

    disclosure.focus()
    await user.keyboard('{Enter}')
    expect(screen.getByLabelText('搜索水果')).toHaveValue('芒')
    expect(screen.getByRole('heading', { name: '芒果' })).toBeInTheDocument()
  })

  it('shows the complete filter form directly on desktop', async () => {
    useViewport({ mobile: false })
    vi.stubGlobal('fetch', successfulStoreFetch())

    render(<App />)
    await screen.findByRole('heading', { name: '今日鲜果' })

    expect(screen.queryByRole('button', { name: /商品筛选/ })).not.toBeInTheDocument()
    expect(screen.getByLabelText('搜索水果')).toBeVisible()
    expect(screen.getByLabelText('水果分类')).toBeVisible()
    expect(screen.getByLabelText('最低价')).toBeVisible()
    expect(screen.getByLabelText('最高价')).toBeVisible()
    expect(screen.getByLabelText('仅看有货')).toBeVisible()
    expect(screen.getByLabelText('价格排序')).toBeVisible()
    expect(screen.getByRole('button', { name: '清空筛选' })).toBeVisible()
  })

  it('loads the fruit catalog and presents stock-aware product cards', async () => {
    const fetchMock = successfulStoreFetch()
    vi.stubGlobal('fetch', fetchMock)

    render(<App />)

    expect(screen.getByText('正在准备今日鲜果…')).toBeInTheDocument()
    expect(await screen.findByRole('heading', { name: '今日鲜果' })).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: '鲜果小铺' })).toBeInTheDocument()
    expect(screen.getByText('仅剩 2 份')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '香蕉已售罄' })).toBeDisabled()
    const storeLayout = screen.getByRole('main')
    expect(storeLayout).toHaveClass('store-layout')
    expect(storeLayout.children).toHaveLength(3)
    expect(screen.getByRole('complementary', { name: '商品筛选' })).toHaveClass('filters')
    expect(screen.getByLabelText('水果商品列表')).toHaveClass('product-grid')
    expect(screen.getByRole('complementary', { name: '购物车' })).toHaveClass('cart-panel')
    expect(screen.getByRole('button', { name: '打开购物车，共 0 份' })).toBeInTheDocument()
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

  it('does not recover a missing cart from a superseded initialization', async () => {
    const staleCartRequest = deferred()
    const staleBodyRead = deferred()
    let productAttempts = 0
    let cartLoads = 0
    let cartCreations = 0
    localStorage.setItem('fruit-store-cart-id', 'cart_saved')
    const fetchMock = vi.fn((url, options = {}) => {
      if (url === '/api/products') {
        productAttempts += 1
        return productAttempts === 1
          ? Promise.reject(new TypeError('Failed to fetch'))
          : Promise.resolve(jsonResponse(products))
      }
      if (url === '/api/cart') {
        cartLoads += 1
        return cartLoads === 1
          ? staleCartRequest.promise
          : Promise.resolve(jsonResponse({ ...emptyCart, cartId: 'cart_saved' }))
      }
      if (url === '/api/carts' && options.method === 'POST') {
        cartCreations += 1
        return Promise.resolve(jsonResponse({ ...emptyCart, cartId: 'cart_orphan' }))
      }
      throw new Error(`Unexpected request: ${options.method || 'GET'} ${url}`)
    })
    vi.stubGlobal('fetch', fetchMock)
    const user = userEvent.setup()

    render(<App />)
    await screen.findByRole('alert')
    await user.click(screen.getByRole('button', { name: '重新加载' }))
    await screen.findByRole('heading', { name: '今日鲜果' })

    await act(async () => {
      staleCartRequest.resolve({
        ok: false,
        status: 404,
        json: async () => {
          staleBodyRead.resolve()
          return { code: 'CART_NOT_FOUND', message: '购物车不存在或已过期' }
        },
      })
      await staleBodyRead.promise
      await Promise.resolve()
    })

    expect(cartCreations).toBe(0)
    expect(localStorage.getItem('fruit-store-cart-id')).toBe('cart_saved')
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

    const summary = screen.getByRole('complementary', { name: '购物车' })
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

describe('App cart and checkout', () => {
  it('updates an authoritative cart and presents the immutable paid order', async () => {
    const fetchMock = statefulStoreFetch({
      checkoutResponse: {
        orderNumber: 'order_1001',
        items: [{
          productId: 'mango-premium',
          name: '金煌芒果礼盒',
          package: '2kg/盒',
          quantity: 1,
          unitPriceCents: 6990,
          lineTotalCents: 6990,
        }],
        totalCents: 6990,
        recipient: '张三',
        mobile: '13800138000',
        address: '上海市浦东新区示例路 1 号',
        paymentMethod: 'wechat',
        status: 'paid',
        createdAt: '2026-07-14T08:00:00Z',
      },
    })
    vi.stubGlobal('fetch', fetchMock)
    const user = userEvent.setup()

    render(<App />)
    await screen.findByRole('heading', { name: '今日鲜果' })

    await user.click(screen.getByRole('button', { name: '加入购物车：芒果' }))
    await user.click(await screen.findByRole('button', { name: '增加芒果数量' }))

    const cart = screen.getByRole('complementary', { name: '购物车' })
    expect(within(cart).getByText('2')).toBeInTheDocument()
    expect(within(cart).getByText('¥59.80')).toBeInTheDocument()
    const checkoutOpener = within(cart).getByRole('button', { name: '去结算' })
    await user.click(checkoutOpener)

    const checkout = screen.getByRole('dialog')
    expect(within(checkout).getByLabelText('收货人')).toHaveFocus()
    await user.type(within(checkout).getByLabelText('收货人'), '张三')
    await user.type(within(checkout).getByLabelText('手机号'), '13800138000')
    await user.type(within(checkout).getByLabelText('收货地址'), '上海市浦东新区示例路 1 号')
    await user.click(within(checkout).getByRole('radio', { name: '微信支付' }))
    await user.click(within(checkout).getByRole('button', { name: '确认支付 ¥59.80' }))

    const success = await screen.findByRole('dialog')
    expect(within(success).getByRole('heading', { name: '支付成功' })).toBeInTheDocument()
    expect(within(success).getByRole('button', { name: '继续选购' })).toHaveFocus()
    expect(within(success).getByText('order_1001')).toBeInTheDocument()
    expect(within(success).getByText('金煌芒果礼盒')).toBeInTheDocument()
    expect(within(success).getByText('2kg/盒')).toBeInTheDocument()
    expect(within(success).getByText('1 份')).toBeInTheDocument()
    expect(within(success).getByText('¥69.90 / 份')).toBeInTheDocument()
    expect(within(success).getByText('小计 ¥69.90')).toBeInTheDocument()
    expect(within(success).getByText('支付金额 ¥69.90')).toBeInTheDocument()
    expect(within(success).getByText('下单时间 2026年7月14日 16:00')).toBeInTheDocument()
    expect(within(success).getByText('上海市浦东新区示例路 1 号')).toBeInTheDocument()
    expect(within(success).getByText('微信支付')).toBeInTheDocument()
    expect(fetchMock.mock.calls.filter(([url]) => url === '/api/cart/checkout')).toHaveLength(1)

    await user.click(within(success).getByRole('button', { name: '继续选购' }))
    expect(screen.getByRole('main')).toHaveFocus()
    expect(within(screen.getByRole('complementary', { name: '购物车' })).getByText('果篮还是空的')).toBeInTheDocument()
    expect(localStorage.getItem('fruit-store-cart-id')).toBe('cart_new')
  })

  it('closes checkout with Escape and restores focus to its opener', async () => {
    vi.stubGlobal('fetch', statefulStoreFetch({ initialQuantity: 1 }))
    const user = userEvent.setup()

    render(<App />)
    await screen.findByRole('heading', { name: '今日鲜果' })
    const opener = screen.getByRole('button', { name: '去结算' })
    await user.click(opener)
    expect(screen.getByRole('dialog')).toBeInTheDocument()

    await user.keyboard('{Escape}')
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(opener).toHaveFocus()
  })

  it('traps forward and backward Tab navigation inside checkout', async () => {
    vi.stubGlobal('fetch', statefulStoreFetch({ initialQuantity: 1 }))
    const user = userEvent.setup()

    render(<App />)
    await screen.findByRole('heading', { name: '今日鲜果' })
    const backgroundAction = screen.getByRole('button', { name: '加入购物车：芒果' })
    await user.click(screen.getByRole('button', { name: '去结算' }))

    const dialog = screen.getByRole('dialog')
    const recipient = within(dialog).getByLabelText('收货人')
    const close = within(dialog).getByRole('button', { name: '关闭结算' })
    const submit = within(dialog).getByRole('button', { name: '确认支付 ¥29.90' })
    expect(recipient).toHaveFocus()

    await user.tab({ shift: true })
    expect(close).toHaveFocus()
    expect(backgroundAction).not.toHaveFocus()
    await user.tab({ shift: true })
    expect(submit).toHaveFocus()
    expect(backgroundAction).not.toHaveFocus()

    await user.tab()
    expect(close).toHaveFocus()
    await user.tab({ shift: true })
    expect(submit).toHaveFocus()
    expect(backgroundAction).not.toHaveFocus()
  })

  it('restores mobile checkout focus to the launcher after closing its drawer', async () => {
    vi.stubGlobal('fetch', statefulStoreFetch({ initialQuantity: 1 }))
    const user = userEvent.setup()

    render(<App />)
    await screen.findByRole('heading', { name: '今日鲜果' })
    const launcher = screen.getByRole('button', { name: '打开购物车，共 1 份' })
    await user.click(launcher)
    expect(screen.getByRole('complementary', { name: '购物车' })).toHaveClass('is-open')
    await user.click(screen.getByRole('button', { name: '去结算' }))

    await user.keyboard('{Escape}')

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(screen.getByRole('complementary', { name: '购物车' })).not.toHaveClass('is-open')
    expect(launcher).toHaveFocus()
  })

  it('validates checkout fields without making a request', async () => {
    const fetchMock = statefulStoreFetch({ initialQuantity: 1 })
    vi.stubGlobal('fetch', fetchMock)
    const user = userEvent.setup()

    render(<App />)
    await screen.findByRole('heading', { name: '今日鲜果' })
    await user.click(screen.getByRole('button', { name: '去结算' }))
    await user.type(screen.getByLabelText('手机号'), '123')
    await user.click(screen.getByRole('button', { name: '确认支付 ¥29.90' }))

    expect(screen.getByRole('alert')).toHaveTextContent('请填写收货人、11 位手机号、收货地址并选择支付方式')
    expect(fetchMock.mock.calls.filter(([url]) => url === '/api/cart/checkout')).toHaveLength(0)
  })

  it('disables a pending payment and cannot submit it twice', async () => {
    const payment = deferred()
    const fetchMock = statefulStoreFetch({ initialQuantity: 1 })
    const originalImplementation = fetchMock.getMockImplementation()
    fetchMock.mockImplementation((url, options = {}) => {
      if (url === '/api/cart/checkout') return payment.promise
      return originalImplementation(url, options)
    })
    vi.stubGlobal('fetch', fetchMock)
    const user = userEvent.setup()

    render(<App />)
    await screen.findByRole('heading', { name: '今日鲜果' })
    await user.click(screen.getByRole('button', { name: '去结算' }))
    await user.type(screen.getByLabelText('收货人'), '张三')
    await user.type(screen.getByLabelText('手机号'), '13800138000')
    await user.type(screen.getByLabelText('收货地址'), '地址')
    await user.click(screen.getByRole('radio', { name: '支付宝' }))
    const submit = screen.getByRole('button', { name: '确认支付 ¥29.90' })
    await user.click(submit)

    expect(screen.getByRole('button', { name: '支付处理中…' })).toBeDisabled()
    fireEvent.click(screen.getByRole('button', { name: '支付处理中…' }))
    expect(fetchMock.mock.calls.filter(([url]) => url === '/api/cart/checkout')).toHaveLength(1)

    payment.resolve(jsonResponse({
      orderNumber: 'order_1001',
      items: expandedCart(1).items,
      totalCents: 2990,
      recipient: '张三',
      mobile: '13800138000',
      address: '地址',
      paymentMethod: 'alipay',
      status: 'paid',
      createdAt: '2026-07-14T08:00:00Z',
    }))
    expect(await screen.findByRole('heading', { name: '支付成功' })).toBeInTheDocument()
  })

  it('sends replacement quantities for increment, decrement, and delete', async () => {
    const fetchMock = statefulStoreFetch({ initialQuantity: 1 })
    vi.stubGlobal('fetch', fetchMock)
    const user = userEvent.setup()

    render(<App />)
    await screen.findByRole('heading', { name: '今日鲜果' })
    await user.click(screen.getByRole('button', { name: '增加芒果数量' }))
    await user.click(screen.getByRole('button', { name: '减少芒果数量' }))
    await user.click(screen.getByRole('button', { name: '删除芒果' }))

    expect(fetchMock.mock.calls
      .filter(([url]) => url === '/api/cart/items/mango')
      .map(([, options]) => options.body))
      .toEqual(['{"quantity":2}', '{"quantity":1}', '{"quantity":0}'])
  })

  it('shows insufficient stock and refreshes both products and cart', async () => {
    let productLoads = 0
    let cartLoads = 0
    const fetchMock = vi.fn(async (url, options = {}) => {
      if (url === '/api/products') {
        productLoads += 1
        return jsonResponse(products)
      }
      if (url === '/api/carts' && options.method === 'POST') return jsonResponse(expandedCart(1))
      if (url === '/api/cart/items/mango') {
        return jsonResponse(
          { code: 'INSUFFICIENT_STOCK', message: '芒果库存不足' },
          { ok: false, status: 409 },
        )
      }
      if (url === '/api/cart') {
        cartLoads += 1
        return jsonResponse(expandedCart(1, { availableStock: 1 }))
      }
      throw new Error(`Unexpected request: ${options.method || 'GET'} ${url}`)
    })
    vi.stubGlobal('fetch', fetchMock)
    const user = userEvent.setup()

    render(<App />)
    await screen.findByRole('heading', { name: '今日鲜果' })
    await user.click(screen.getByRole('button', { name: '增加芒果数量' }))

    expect(await screen.findByText('芒果库存不足')).toBeInTheDocument()
    expect(productLoads).toBe(2)
    expect(cartLoads).toBe(1)
    expect(screen.getByRole('button', { name: '增加芒果数量' })).toBeDisabled()
  })

  it('recovers a cart missing during mutation without replaying the mutation', async () => {
    let cartCreations = 0
    const fetchMock = vi.fn(async (url, options = {}) => {
      if (url === '/api/products') return jsonResponse(products)
      if (url === '/api/carts' && options.method === 'POST') {
        cartCreations += 1
        return jsonResponse({ ...emptyCart, cartId: `cart_${cartCreations}` })
      }
      if (url === '/api/cart/items/mango') {
        return jsonResponse(
          { code: 'CART_NOT_FOUND', message: '购物车不存在或已过期' },
          { ok: false, status: 404 },
        )
      }
      throw new Error(`Unexpected request: ${options.method || 'GET'} ${url}`)
    })
    vi.stubGlobal('fetch', fetchMock)
    const user = userEvent.setup()

    render(<App />)
    await screen.findByRole('heading', { name: '今日鲜果' })
    await user.click(screen.getByRole('button', { name: '加入购物车：芒果' }))

    expect(await screen.findByText('之前的购物车已过期，请重新选择商品')).toBeInTheDocument()
    expect(cartCreations).toBe(2)
    expect(fetchMock.mock.calls.filter(([url]) => url === '/api/cart/items/mango')).toHaveLength(1)
    expect(localStorage.getItem('fruit-store-cart-id')).toBe('cart_2')
  })

  it('clears an expired cart and offers retry when replacement cart creation fails', async () => {
    let cartCreations = 0
    const fetchMock = vi.fn(async (url, options = {}) => {
      if (url === '/api/products') return jsonResponse(products)
      if (url === '/api/carts' && options.method === 'POST') {
        cartCreations += 1
        if (cartCreations === 1) return jsonResponse(expandedCart(1, { cartId: 'cart_expired' }))
        if (cartCreations === 2) throw new TypeError('Failed to fetch')
        return jsonResponse({ ...emptyCart, cartId: 'cart_retried' })
      }
      if (url === '/api/cart/items/mango') {
        return jsonResponse(
          { code: 'CART_NOT_FOUND', message: '购物车不存在或已过期' },
          { ok: false, status: 404 },
        )
      }
      throw new Error(`Unexpected request: ${options.method || 'GET'} ${url}`)
    })
    vi.stubGlobal('fetch', fetchMock)
    const user = userEvent.setup()

    render(<App />)
    await screen.findByRole('heading', { name: '今日鲜果' })
    await user.click(screen.getByRole('button', { name: '删除芒果' }))

    const recoveryError = await screen.findByRole('alert')
    expect(recoveryError).toHaveTextContent('无法连接商店服务，请稍后重试')
    expect(within(recoveryError).getByRole('button', { name: '重新加载' })).toBeInTheDocument()
    expect(screen.queryByRole('complementary', { name: '购物车' })).not.toBeInTheDocument()
    expect(localStorage.getItem('fruit-store-cart-id')).toBeNull()

    await user.click(within(recoveryError).getByRole('button', { name: '重新加载' }))
    expect(await screen.findByRole('heading', { name: '今日鲜果' })).toBeInTheDocument()
    expect(localStorage.getItem('fruit-store-cart-id')).toBe('cart_retried')
  })

  it('recovers a cart missing during checkout without replaying checkout', async () => {
    let cartCreations = 0
    const fetchMock = vi.fn(async (url, options = {}) => {
      if (url === '/api/products') return jsonResponse(products)
      if (url === '/api/carts' && options.method === 'POST') {
        cartCreations += 1
        return jsonResponse(
          cartCreations === 1
            ? expandedCart(1, { cartId: 'cart_1' })
            : { ...emptyCart, cartId: 'cart_2' },
        )
      }
      if (url === '/api/cart/checkout' && options.method === 'POST') {
        return jsonResponse(
          { code: 'CART_NOT_FOUND', message: '购物车不存在或已过期' },
          { ok: false, status: 404 },
        )
      }
      throw new Error(`Unexpected request: ${options.method || 'GET'} ${url}`)
    })
    vi.stubGlobal('fetch', fetchMock)
    const user = userEvent.setup()

    render(<App />)
    await screen.findByRole('heading', { name: '今日鲜果' })
    await user.click(screen.getByRole('button', { name: '去结算' }))
    await user.type(screen.getByLabelText('收货人'), '张三')
    await user.type(screen.getByLabelText('手机号'), '13800138000')
    await user.type(screen.getByLabelText('收货地址'), '上海市浦东新区示例路 1 号')
    await user.click(screen.getByRole('radio', { name: '银行卡' }))
    await user.click(screen.getByRole('button', { name: '确认支付 ¥29.90' }))

    expect(await screen.findByText('购物车不存在或已过期')).toBeInTheDocument()
    expect(screen.getByRole('dialog')).toBeInTheDocument()
    expect(cartCreations).toBe(2)
    expect(fetchMock.mock.calls.filter(([url]) => url === '/api/cart/checkout')).toHaveLength(1)
    expect(localStorage.getItem('fruit-store-cart-id')).toBe('cart_2')

    await user.keyboard('{Escape}')
    expect(screen.getByRole('main')).toHaveFocus()
  })

  it('moves focus into the mobile cart and exposes a keyboard close action', async () => {
    vi.stubGlobal('fetch', successfulStoreFetch())
    const user = userEvent.setup()

    render(<App />)
    await screen.findByRole('heading', { name: '今日鲜果' })
    const launcher = screen.getByRole('button', { name: '打开购物车，共 0 份' })
    const cart = screen.getByRole('complementary', { name: '购物车' })
    expect(launcher).toHaveAttribute('aria-controls', 'shopping-cart')
    expect(cart).toHaveAttribute('id', 'shopping-cart')
    expect(launcher).toHaveAttribute('aria-expanded', 'false')

    await user.click(launcher)
    await waitFor(() => expect(cart).toHaveFocus())
    expect(launcher).toHaveAttribute('aria-expanded', 'true')
    expect(cart).toHaveClass('is-open')
    expect(screen.getByRole('button', { name: '关闭购物车，共 0 份' })).toBe(launcher)

    await user.tab()
    expect(launcher).toHaveFocus()
    await user.keyboard('{Enter}')
    expect(launcher).toHaveAttribute('aria-expanded', 'false')
    expect(cart).not.toHaveClass('is-open')
    expect(screen.getByRole('button', { name: '打开购物车，共 0 份' })).toBe(launcher)
    expect(launcher).toHaveFocus()
  })
})

describe('OrderSuccessDialog', () => {
  it('derives status and time from the order and traps Tab in both directions', async () => {
    const user = userEvent.setup()
    render(
      <>
        <button type="button">背景操作</button>
        <OrderSuccessDialog
          order={{
            orderNumber: 'order_pending',
            items: [],
            totalCents: 0,
            recipient: '张三',
            mobile: '13800138000',
            address: '上海',
            paymentMethod: 'bank_card',
            status: 'pending',
            createdAt: '2026-07-14T08:00:00Z',
          }}
          onClose={() => {}}
        />
      </>,
    )

    const dialog = screen.getByRole('dialog')
    const continueButton = within(dialog).getByRole('button', { name: '继续选购' })
    const backgroundAction = screen.getByRole('button', { name: '背景操作' })
    expect(within(dialog).getByRole('heading', { name: '等待支付' })).toBeInTheDocument()
    expect(within(dialog).getByText('下单时间 2026年7月14日 16:00')).toBeInTheDocument()
    expect(continueButton).toHaveFocus()

    await user.tab()
    expect(continueButton).toHaveFocus()
    expect(backgroundAction).not.toHaveFocus()
    await user.tab({ shift: true })
    expect(continueButton).toHaveFocus()
    expect(backgroundAction).not.toHaveFocus()
  })
})
