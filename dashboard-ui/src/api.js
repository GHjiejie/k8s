import axios from 'axios'

export const SESSION_STORAGE_KEY = 'fruit-store-session-token'

export class APIError extends Error {
  constructor(message, { code = 'INTERNAL_ERROR', status = 0, details } = {}) {
    super(message)
    this.name = 'APIError'
    this.code = code
    this.status = status
    this.details = details
  }
}

export const apiClient = axios.create({
  timeout: 10_000,
})

apiClient.interceptors.request.use((config) => {
  let token = ''
  try {
    token = localStorage.getItem(SESSION_STORAGE_KEY)
  } catch {
    // Storage can be unavailable in privacy-restricted browser contexts.
  }
  if (token) config.headers.Authorization = `Bearer ${token}`
  return config
})

apiClient.interceptors.response.use(
  (response) => response.data,
  (error) => {
    if (error.name === 'AbortError') throw error
    if (axios.isCancel(error) || error.code === 'ERR_CANCELED') {
      throw new DOMException('The operation was aborted', 'AbortError')
    }

    const response = error.response
    if (!response) {
      throw new APIError('无法连接商店服务，请稍后重试')
    }
    const body = response.data || {}
    throw new APIError(body.message || '请求失败，请稍后重试', {
      code: body.code,
      status: response.status,
      details: body.details,
    })
  },
)

export const saveSessionToken = (token) => localStorage.setItem(SESSION_STORAGE_KEY, token)
export const clearSessionToken = () => localStorage.removeItem(SESSION_STORAGE_KEY)
export const hasSessionToken = () => Boolean(localStorage.getItem(SESSION_STORAGE_KEY))

export const loadProducts = (signal) => apiClient.get('/api/products', { signal })
export const createCart = () => apiClient.post('/api/carts')
export const loadCart = (cartId) => apiClient.get('/api/cart', {
  headers: { 'X-Cart-ID': cartId },
})
export const setCartItem = (cartId, productId, quantity) => apiClient.put(
  `/api/cart/items/${encodeURIComponent(productId)}`,
  { quantity },
  { headers: { 'X-Cart-ID': cartId } },
)
export const checkoutCart = (cartId, checkout) => apiClient.post(
  '/api/cart/checkout',
  checkout,
  { headers: { 'X-Cart-ID': cartId } },
)

export const registerUser = (registration) => apiClient.post('/api/users/register', registration)
export const loginUser = (credentials) => apiClient.post('/api/users/login', credentials)
export const loadCurrentUser = () => apiClient.get('/api/users/me')
export const updateCurrentUser = (changes) => apiClient.patch('/api/users/me', changes)
export const deleteCurrentUser = () => apiClient.delete('/api/users/me')
