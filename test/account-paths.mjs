import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer, request } from 'node:http'
import test from 'node:test'
import { chromium } from 'playwright-core'

// Keep redirects in the browser, including the fragment that never reaches the server.
test('账号、注册和双站登录页在根目录及代理前缀下兼容两种尾斜杠', async t => {
  const port = Number(process.env.BP_REGISTER_TEST_PORT)
  assert.ok(port)
  const origin = 'http://127.0.0.1:' + port
  const proxy = createServer((req, res) => {
    if (!req.url.startsWith('/work/')) return res.writeHead(404).end()
    const headers = { ...req.headers, host: '127.0.0.1:' + port }
    if (headers.origin === 'http://' + req.headers.host) headers.origin = origin
    const upstream = request({ hostname: '127.0.0.1', port, method: req.method,
      path: req.url.slice('/work'.length), headers }, response => {
      res.writeHead(response.statusCode, response.headers)
      response.pipe(res)
    })
    upstream.on('error', () => res.writeHead(502).end())
    req.pipe(upstream)
  })
  proxy.listen(0, '127.0.0.1')
  await once(proxy, 'listening')
  t.after(() => proxy.close())
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH })
  t.after(() => browser.close())
  const page = await browser.newPage()
  page.setDefaultTimeout(6000)
  const assets = new Map()
  page.on('response', response => {
    const path = new URL(response.url()).pathname
    if (/\.(js|css)$/.test(path) && response.ok())
      assets.set(path, response.headers()['content-type'])
  })
  const key = 'a'.repeat(43)
  for (const base of [origin, 'http://127.0.0.1:' + proxy.address().port + '/work']) {
    for (const [canonical, asset, selector] of [
      ['/account', '/account', '#identity'],
      ['/register/', '/register/main', '#real'],
      ['/iam/platform', '/iam', '[autocomplete=username]'],
      ['/iam/product', '/iam', '[autocomplete=username]'],
    ]) {
      const other = canonical.endsWith('/') ? canonical.slice(0, -1) : canonical + '/'
      const suffix = canonical === '/account' ? '?target=platform&challenge=' + key + '#scan=' + key : ''
      for (const path of [other, canonical]) {
        // Force a document load even when the previous redirect landed on this same fragment.
        await page.goto('about:blank')
        assets.clear()
        const result = await page.goto(base + path + suffix)
        assert.equal(result.status(), 200)
        assert.equal(page.url(), base + canonical + suffix)
        await page.waitForSelector(selector)
        const prefix = new URL(base + asset).pathname
        assert.match(assets.get(prefix + '.js'), /javascript/)
        assert.match(assets.get(prefix + '.css'), /text\/css/)
        if (canonical.startsWith('/iam/'))
          assert.match(await page.title(), canonical.endsWith('platform') ? /共效社/ : /公悟侯/)
      }
    }
  }
})
