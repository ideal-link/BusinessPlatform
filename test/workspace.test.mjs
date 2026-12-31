import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFile, readdir, realpath } from 'node:fs/promises'
import { resolve, relative, dirname, sep } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import './account-entry.test.mjs'
import test from 'node:test'

async function manifest(folder) {
  return JSON.parse(await readFile(resolve(folder, 'package.json'), 'utf8'))
}

test('服务端运行时直接解析到工作区中的 SDK，与单独打包共用公开入口', async () => {
  const api = await manifest('apps/api')
  const sdk = await manifest('packages/database')
  assert.equal(api.dependencies[sdk.name], 'workspace:*')
  const url = execFileSync(
    process.execPath,
    ['--input-type=module', '-e', "console.log(import.meta.resolve('@ideal-link/database'))"],
    { cwd: 'apps/api', encoding: 'utf8' },
  ).trim()
  assert.equal(await realpath(fileURLToPath(url)), await realpath('packages/database/sdk.mjs'))
  assert.equal(sdk.exports['.'].import, './sdk.mjs')
  assert.equal(sdk.exports['.'].types, './sdk.d.mts')
  assert.equal(typeof (await import(url)).openDatabase, 'function')
})

test('浏览器通过共享契约取路由和模型，不依赖后端或 SDK 运行时代码', async () => {
  const web = await manifest('apps/enterprise-web')
  assert.equal(web.dependencies['@ideal-link/contracts'], 'workspace:*')
  assert.ok(!Object.hasOwn(web.dependencies, '@ideal-link/database'))
  const clients = ['apps/platform-admin', 'apps/product-admin', 'apps/enterprise-web']
  for (const app of clients) {
    const pkg = await manifest(app)
    assert.equal(pkg.dependencies['@ideal-link/array-designer'], 'workspace:*')
    assert.ok(!Object.hasOwn(pkg.dependencies, '@ideal-link/database'))
  }
  for (const dir of [
    ...clients.map((d) => d + '/src'),
    'packages/array-designer/src',
    'packages/array-designer/dist',
    'packages/contracts/dist',
  ]) {
    for (const name of await readdir(dir, { recursive: true })) {
      if (!/\.(?:js|tsx?)$/.test(name) || name.endsWith('.d.ts')) continue
      const file = resolve(dir, name)
      const source = await readFile(file, 'utf8')
      assert.doesNotMatch(source, /@ideal-link\/(?:database|api)|@nestjs\/|@objectstack\//, name)
      for (const [, spec] of source.matchAll(/(?:from\s+|import\s*\(?\s*)['"](\.[^'"]+)['"]/g)) {
        const target = resolve(dirname(file), spec)
        assert.ok(!relative(dir, target).startsWith('..' + sep), name + ' imports ' + spec)
      }
    }
  }
})

test('账号页面按开关和站点挂载，静态资源不提供认证写入口', async (t) => {
  const { createRequire } = await import('node:module')
  const fastify = createRequire(new URL('../apps/api/package.json', import.meta.url))('fastify')
  const { installAccountPages } = await import('../apps/api/build/src/auth/account-pages.js')
  for (const enabled of [false, true]) {
    const server = fastify()
    t.after(() => server.close())
    const routes = await installAccountPages(server, enabled, enabled ? ['platform', 'product'] : [])
    assert.ok(routes.has('/account'))
    assert.equal(routes.has('/register/'), enabled)
    assert.equal(routes.has('/iam.js'), enabled)
    for (const site of ['platform', 'product']) {
      const url = '/iam/' + site
      const response = await server.inject({ url })
      assert.equal(response.statusCode, enabled ? 200 : 404)
      assert.equal(routes.has('/iam-' + site + '.css'), enabled)
      assert.equal((await server.inject({ method: 'POST', url })).statusCode, 404)
      if (enabled) {
        assert.ok(response.body.includes('data-site="' + site + '"'))
        assert.ok(!response.body.includes('{{'))
        assert.equal(response.body.includes('共效社'), site === 'platform')
        assert.equal(response.body.includes('公悟侯'), site === 'product')
      }
    }
    for (const url of ['/sites/platform.html', '/iam.sql', '/schema.sql', '/iam/other'])
      assert.equal((await server.inject({ url })).statusCode, 404)
  }
})

test('切换启动目录仍定位原有 var 和企业前端构建结果，支持 DATA_DIR 覆盖', async () => {
  const url = pathToFileURL(resolve('apps/api/build/src/paths.js')).href
  const env = { ...process.env }
  delete env.DATA_DIR
  for (const directory of [undefined, 'var/second', resolve('external-data')]) {
    if (directory) env.DATA_DIR = directory
    const result = execFileSync(
      process.execPath,
      [
        '--input-type=module',
        '-e',
        'console.log(JSON.stringify(await import(' + JSON.stringify(url) + ')))',
      ],
      { cwd: 'apps/api', env, encoding: 'utf8' },
    )
    const { dataDirectory, webDirectory } = JSON.parse(result)
    assert.equal(dataDirectory, resolve(directory ?? 'var'))
    assert.equal(webDirectory, resolve('apps/enterprise-web/dist'))
    const index = await readFile(resolve(webDirectory, 'index.html'), 'utf8')
    assert.match(index, /src="\/assets\/[^"]+\.js"/)
  }
})
