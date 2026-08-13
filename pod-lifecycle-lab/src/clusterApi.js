async function request(path, options = {}) {
  const response = await fetch(path, {
    ...options,
    headers: { 'Content-Type': 'application/json', ...(options.headers || {}) },
  })
  const data = await response.json().catch(() => ({}))
  if (!response.ok) {
    const error = new Error(data.error || `请求失败：HTTP ${response.status}`)
    error.status = response.status
    error.data = data
    throw error
  }
  return data
}

export function loadClusterInfo() {
  return request('/api/cluster')
}

export function createClusterPod(yaml) {
  return request('/api/pods', { method: 'POST', body: JSON.stringify({ yaml }) })
}

export function loadClusterPod(namespace, name) {
  return request(`/api/pods/${encodeURIComponent(namespace)}/${encodeURIComponent(name)}`)
}

export function deleteClusterPod(namespace, name) {
  return request(`/api/pods/${encodeURIComponent(namespace)}/${encodeURIComponent(name)}`, { method: 'DELETE' })
}
