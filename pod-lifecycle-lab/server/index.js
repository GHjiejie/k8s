import { createReadStream, existsSync, statSync } from 'node:fs'
import { createServer } from 'node:http'
import { extname, join, normalize } from 'node:path'
import { fileURLToPath } from 'node:url'
import { handleKubernetesApi } from './kubernetes.js'

const root = fileURLToPath(new URL('../dist', import.meta.url))
const port = Number(process.env.PODSCOPE_PORT || 4173)
const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml' }

function serveFile(req, res) {
  const url = new URL(req.url, 'http://127.0.0.1')
  const relative = normalize(decodeURIComponent(url.pathname)).replace(/^(\.\.(\/|\\|$))+/, '')
  let path = join(root, relative === '/' ? 'index.html' : relative)
  if (!path.startsWith(root) || !existsSync(path) || statSync(path).isDirectory()) path = join(root, 'index.html')
  res.statusCode = 200
  res.setHeader('Content-Type', types[extname(path)] || 'application/octet-stream')
  createReadStream(path).pipe(res)
}

const server = createServer((req, res) => handleKubernetesApi(req, res, () => serveFile(req, res)))
server.listen(port, '127.0.0.1', () => console.log(`PodScope: http://127.0.0.1:${port}`))
