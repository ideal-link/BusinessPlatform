import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFile, readdir, realpath } from 'node:fs/promises'
import { resolve, relative, dirname, sep } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import './account-entry.test.mjs'
import test from 'node:test'
import './review-context.test.mjs'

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

test('业务模块可以在当前岗位下自定义事务，模块归属与登录身份由服务端绑定', async (t) => {
  const { mkdtemp, rm } = await import('node:fs/promises')
  const { tmpdir } = await import('node:os')
  const { LocalDataAdapter } = await import('../apps/api/build/src/data/local.adapter.js')
  const { FeatureDataModule, ModuleData } = await import(
    '../apps/api/build/src/data/data.module.js'
  )
  const { default: Message } = await import(
    '../apps/api/build/src/modules/enterprise/messages/schemas/message.schema.js'
  )
  const adapter = new LocalDataAdapter()
  const dir = await mkdtemp(resolve(tmpdir(), 'module-tx-'))
  t.after(async () => {
    await adapter.close()
    await rm(dir, { recursive: true, force: true })
  })
  await adapter.open(dir)
  const client = await adapter.post({
    tenantId: adapter.tenantId,
    companyId: adapter.companyId,
    userId: 'lin',
    postId: 'buyer',
    requestId: 'transaction',
    traceId: 'test',
  })
  function feature(name, accounts = null) {
    const url = pathToFileURL(
      resolve('apps/api/build/src/modules/enterprise', name, name + '.module.js'),
    )
    const module = FeatureDataModule.forFeature(url.href)
    return module.providers
      .find((item) => item.provide === ModuleData)
      .useFactory(adapter, accounts)
  }
  const data = feature('messages')
  const list = (tx) => tx.model(Message).list({})
  const command = { requestId: 'example', input: { value: 1 } }
  await assert.rejects(data.accountTransaction(command, list), /ACCOUNT_TRANSACTIONS_DISABLED/)
  const { openTenantRegistry } = await import('../packages/database/sdk.mjs')
  const { defineModel, field } = await import('../packages/database/schema.mjs')
  const pending = defineModel({
    name: 'pending',
    classification: { kind: 'private', reason: 'Account-only pending data' },
    versions: [{ version: 1, add: { handler: field.text(), value: field.integer() } }],
  })
  const registry = await openTenantRegistry({
    directory: dir,
    tenant: 'registry',
    mode: 'apply',
    models: [{ owner: 'enterprise.messages', model: pending, principal: 'handler' }],
  })
  t.after(() => registry.close())
  let allowed = true
  const accounts = {
    registry,
    async authorize(owner, requestId) {
      assert.equal(owner, 'enterprise.messages')
      assert.equal(requestId, 'example')
      assert.ok(allowed, 'NOT_AUTHORIZED')
      return { accountId: 'current' }
    },
  }
  const featureData = feature('messages', accounts)
  const add = async (tx, input) =>
    tx.model(pending).create({ handler: 'current', value: input.value })
  await assert.rejects(
    featureData.accountTransaction(
      { ...command, tenantGrant: { tenant: 'injected' } },
      async (tx) => tx.createTenant(),
    ),
    /TENANT_CREATION_FORBIDDEN/,
  )
  const id = await featureData.accountTransaction(command, add)
  assert.equal(await featureData.accountTransaction(command, add), id)
  const records = registry.bind({ owner: 'enterprise.messages', accountId: 'current' })
  assert.equal((await records.model(pending).get(id)).created_by, 'current')
  allowed = false
  await assert.rejects(featureData.accountTransaction(command, add), /NOT_AUTHORIZED/)
  assert.throws(() => data.transaction({ ...client }, list), /UNKNOWN_MODEL_CLIENT/)
  await assert.rejects(feature('other').transaction(client, list), /MODEL_FORBIDDEN/)
  const message = {
    request_id: 'request',
    sender_name: 'Sender',
    recipient: 'wang',
    recipient_name: 'Recipient',
    title: 'Title',
    priority: 'normal',
    body: 'Body',
  }
  await assert.rejects(
    data.transaction(client, async (tx) => {
      await tx.model(Message).create(message)
      throw new Error('BUSINESS_ABORT')
    }),
    /BUSINESS_ABORT/,
  )
  assert.deepEqual(await data.model(client, Message).list({}), [])
  const row = await data.transaction(client, (tx) => tx.model(Message).create(message))
  assert.equal(row.created_by, 'lin')
  assert.equal(row.created_post, 'buyer')
  assert.equal((await data.transaction(client, list))[0].id, row.id)
})
