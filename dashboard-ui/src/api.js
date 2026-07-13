export async function loadMessage(signal) {
  const response = await fetch('/api/message', { signal })
  if (!response.ok) {
    throw new Error(`Backend request failed with status ${response.status}`)
  }
  return response.json()
}
