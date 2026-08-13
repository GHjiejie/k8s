import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { handleKubernetesApi } from './server/kubernetes.js'

const kubernetesApi = {
  name: 'podscope-kubernetes-api',
  configureServer(server) {
    server.middlewares.use((req, res, next) => handleKubernetesApi(req, res, next))
  },
}

export default defineConfig({
  plugins: [react(), kubernetesApi],
  test: {
    environment: 'jsdom',
    globals: true,
  },
})
