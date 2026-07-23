import '@testing-library/jest-dom/vitest'
import { AxiosError } from 'axios'
import { apiClient } from './api.js'

apiClient.defaults.adapter = async (config) => {
  const axiosHeaders = config.headers?.toJSON?.() || config.headers || {}
  const headers = {}
  for (const [key, value] of Object.entries(axiosHeaders)) {
    const normalized = key.toLowerCase()
    if (
      (normalized === 'content-type' && config.data !== undefined)
      || normalized === 'x-cart-id'
      || normalized === 'authorization'
    ) {
      headers[key] = value
    }
  }

  const options = { headers, signal: config.signal }
  const method = config.method?.toUpperCase()
  if (method && method !== 'GET') options.method = method
  if (config.data !== undefined) options.body = config.data

  const fetchResponse = await fetch(config.url, options)
  const data = await fetchResponse.json().catch(() => ({}))
  const response = {
    data,
    status: fetchResponse.status || (fetchResponse.ok ? 200 : 500),
    statusText: '',
    headers: {},
    config,
    request: null,
  }
  if (!fetchResponse.ok) {
    throw new AxiosError('Request failed', AxiosError.ERR_BAD_RESPONSE, config, null, response)
  }
  return response
}
