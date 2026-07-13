export class APIError extends Error {
  constructor(message, { code = 'INTERNAL_ERROR', status = 0, details } = {}) {
    super(message)
    this.name = 'APIError'
    this.code = code
    this.status = status
    this.details = details
  }
}

async function request(path, { signal, cartId, passthroughNetworkErrors = false, ...options } = {}) {
  const headers = { ...options.headers }
  if (cartId) headers['X-Cart-ID'] = cartId
  if (options.body) headers['Content-Type'] = 'application/json'

  let response
  try {
    response = await fetch(path, { ...options, headers, signal })
  } catch (error) {
    if (error.name === 'AbortError' || passthroughNetworkErrors) throw error
    throw new APIError('无法连接商店服务，请稍后重试')
  }

  const body = await response.json().catch(() => ({}))
  if (!response.ok) {
    throw new APIError(body.message || '请求失败，请稍后重试', {
      code: body.code,
      status: response.status,
      details: body.details,
    })
  }
  return body
}

export const loadProducts = (signal) => request('/api/products', { signal })
export const loadMessage = (signal) => request('/api/message', { signal, passthroughNetworkErrors: true })
export const createCart = () => request('/api/carts', { method: 'POST' })
export const loadCart = (cartId) => request('/api/cart', { cartId })
export const setCartItem = (cartId, productId, quantity) => request(`/api/cart/items/${encodeURIComponent(productId)}`, {
  method: 'PUT',
  cartId,
  body: JSON.stringify({ quantity }),
})
export const checkoutCart = (cartId, checkout) => request('/api/cart/checkout', {
  method: 'POST',
  cartId,
  body: JSON.stringify(checkout),
})
