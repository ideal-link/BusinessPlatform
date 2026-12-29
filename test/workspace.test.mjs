import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFile, readdir, realpath } from 'node:fs/promises'
import { resolve, relative, dirname, sep } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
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
  function feature(name) {
    const url = pathToFileURL(
      resolve('apps/api/build/src/modules/enterprise', name, name + '.module.js'),
    )
    const module = FeatureDataModule.forFeature(url.href)
    return module.providers.find((item) => item.provide === ModuleData).useFactory(adapter)
  }
  const data = feature('messages')
  const list = (tx) => tx.model(Message).list({})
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
