import { createServer } from 'node:http'
import { readFile } from 'node:fs/promises'
import { join, extname } from 'node:path'
import { openPlatform } from './platform.ts'
import assert from 'node:assert/strict'
let port = Number(process.env.PORT ?? 3280)
const platform = await openPlatform(process.env.DATA_DIR ?? './var')
const server = createServer(async (req, res) => {
  res.setHeader('X-Content-Type-Options', 'nosniff')
  res.setHeader('Cache-Control', 'no-store')
  res.setHeader(
    'Content-Security-Policy',
    "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; frame-ancestors 'none'; base-uri 'none'",
  )
  try {
    assert(['localhost:' + port, '127.0.0.1:' + port].includes(req.headers.host ?? ''), 'HOST_FORBIDDEN')
    if (req.headers.origin)
      assert(req.headers.origin === 'http://' + req.headers.host, 'ORIGIN_FORBIDDEN')
    const path = (req.url ?? '/').split('?')[0]
    if (req.method === 'POST' && path === '/api') {
      assert(
        req.headers['content-type'] === 'application/json' && req.headers['x-demo'] === 'local',
        'INVALID_BODY',
      )
      const data = []
      let size = 0
      for await (const chunk of req) {
        size += chunk.length
        assert(size < 1024 * 1024, 'REQUEST_TOO_LARGE')
        data.push(chunk)
      }
      const result = await platform.run(JSON.parse(Buffer.concat(data).toString('utf8')))
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' })
      res.end(JSON.stringify(result))
      return
    }
    if (req.method !== 'GET' || (path !== '/' && !/^\/assets\/[a-zA-Z0-9_.-]+\.(css|js)$/.test(path))) {
      res.writeHead(404)
      res.end()
      return
    }
    const file = path === '/' ? 'index.html' : path.slice(1)
    const type =
      extname(file) === '.js' ? 'text/javascript' : extname(file) === '.css' ? 'text/css' : 'text/html'
    const body = await readFile(join('dist', file))
    res.writeHead(200, { 'Content-Type': type + '; charset=utf-8' })
    res.end(body)
  } catch (e) {
    const msg = (e as Error).message?.split('\n')[0] || ''
    const error = /^[A-Z_]+$/.test(msg) ? msg : 'INVALID_REQUEST'
    res.writeHead(400, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify({ error }))
  }
})
server.listen(port, '127.0.0.1', () => {
  const address = server.address()
  if (address && typeof address === 'object') port = address.port
  console.log('公务云业务平台  http://127.0.0.1:' + port)
})
for (const signal of ['SIGINT', 'SIGTERM'])
  process.once(signal, () => server.close(() => void platform.close()))
