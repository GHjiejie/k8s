import { afterEach, describe, expect, it, vi } from 'vitest'
import { APIError, checkoutCart, createCart, loadCart, loadProducts, setCartItem } from './api.js'

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('fruit store API client', () => {
  it('sends each request to the expected endpoint with the expected options', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({}),
    })
    vi.stubGlobal('fetch', fetchMock)

    await loadProducts()
    await createCart()
    await loadCart('cart_1')
    await setCartItem('cart_1', 'mango', 2)
    await checkoutCart('cart_1', {
      recipient: '张三',
      mobile: '13800138000',
      address: '地址',
      paymentMethod: 'wechat',
    })

    expect(fetchMock).toHaveBeenNthCalledWith(1, '/api/products', {
      headers: {},
      signal: undefined,
    })
    expect(fetchMock).toHaveBeenNthCalledWith(2, '/api/carts', {
      headers: {},
      method: 'POST',
      signal: undefined,
    })
    expect(fetchMock).toHaveBeenNthCalledWith(3, '/api/cart', {
      headers: { 'X-Cart-ID': 'cart_1' },
      signal: undefined,
    })
    expect(fetchMock).toHaveBeenNthCalledWith(4, '/api/cart/items/mango', {
      body: '{"quantity":2}',
      headers: {
        'Content-Type': 'application/json',
        'X-Cart-ID': 'cart_1',
      },
      method: 'PUT',
      signal: undefined,
    })
    expect(fetchMock).toHaveBeenNthCalledWith(5, '/api/cart/checkout', {
      body: '{"recipient":"张三","mobile":"13800138000","address":"地址","paymentMethod":"wechat"}',
      headers: {
        'Content-Type': 'application/json',
        'X-Cart-ID': 'cart_1',
      },
      method: 'POST',
      signal: undefined,
    })
  })

  it('throws a structured APIError for an unsuccessful response', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
      ok: false,
      status: 404,
      json: async () => ({
        code: 'CART_NOT_FOUND',
        message: '购物车不存在或已过期',
      }),
    }))

    const error = await loadCart('cart_1').catch((reason) => reason)

    expect(error).toBeInstanceOf(APIError)
    expect(error).toMatchObject({
      code: 'CART_NOT_FOUND',
      message: '购物车不存在或已过期',
      status: 404,
    })
  })

  it('reports a friendly error when the store service cannot be reached', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('Failed to fetch')))

    await expect(loadProducts()).rejects.toMatchObject({
      name: 'APIError',
      message: '无法连接商店服务，请稍后重试',
    })
  })
})
