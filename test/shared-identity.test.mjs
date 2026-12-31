import assert from 'node:assert/strict'
import test from 'node:test'
import { createRequire } from 'node:module'
import { mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { execFileSync } from 'node:child_process'
import { siteBindings, designationPolicy } from '../apps/api/build/src/core/site-bindings.js'
import { configuredAuthority, serviceSite } from '../apps/api/build/src/auth/site-designation.js'
import { installAccountPages } from '../apps/api/build/src/auth/account-pages.js'
import { installAccounts } from '../apps/api/build/src/auth/http.js'
import { effective, requireScope, visibleMenus } from '../apps/api/build/src/auth/iam/permissions.js'

const api = createRequire(new URL('../apps/api/package.json', import.meta.url))
const fastify = api('fastify')
const web = createRequire(new URL('../apps/platform-admin/package.json', import.meta.url))
const entries = ['platform-admin', 'product-admin', 'enterprise-web'].map(app =>
  execFileSync(process.execPath, [
    '--input-type=module', '-e', "console.log(import.meta.resolve('@ideal-link/array-designer/identity'))",
  ], { cwd: new URL('../apps/' + app + '/', import.meta.url), encoding: 'utf8' }).trim())
const shared = await import(entries[0])

test('三端只使用公开身份入口，控件按会话的可授范围渲染', () => {
  const { createElement } = web('react')
  const { renderToStaticMarkup } = web('react-dom/server')
  assert.equal(new Set(entries).size, 1)
  for (const key of ['SiteLoginForm', 'SiteAccountManager', 'SiteRoleManager', 'UserPicker', 'useSiteSession'])
    assert.equal(typeof shared[key], 'function')
  const session = {
    menus: [{ id: 'account', label: '<账号>', actions: { view: '查看', edit: '编辑' } }],
    rights: ['account.view'], catalog: ['account.view', 'account.edit'],
  }
  const html = renderToStaticMarkup(createElement(shared.PermissionTree, { session, value: [] }))
  assert.match(html, /&lt;账号&gt;/)
  assert.doesNotMatch(html, /编辑/)
  assert.deepEqual(shared.visibleSiteMenus(session, ['other']), [])
  assert.equal(shared.visibleSiteMenus(session, ['account']).length, 1)
})

test('同源客户端保留代理前缀，拒绝跨域和非法响应，未知结果不重试', async t => {
  const calls = []
  let reply = { exit: false }
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    calls.push({ url, ...options })
    if (reply instanceof Response) return reply
    return Response.json(reply)
  })
  for (const basePath of ['//other', 'https://other', '/a/../b', '/%2f', '/x?y'])
    assert.throws(() => shared.createAccountClient({ basePath }))
  const client = shared.createSiteClient({ site: 'product', basePath: '/app/' })
  await client.send({ action: 'login', login: 'fixture', password: ' example ' })
  assert.equal(calls[0].url, '/app/iam/product')
  assert.equal(calls[0].credentials, 'same-origin')
  assert.equal(calls[0].headers['X-BP-Request'], '1')
  assert.equal(JSON.parse(calls[0].body).password, ' example ')
  const command = { action: 'role.create', name: 'test', rights: [] }
  await assert.rejects(client.send(command), { status: 400 })
  reply = new Response('<html>')
  await assert.rejects(client.send({ ...command, expectedAccount: 'fixture' }), { uncertain: true })
  assert.equal(calls.length, 2)
  for (const status of [401, 403, 409]) {
    reply = new Response('', { status })
    await assert.rejects(client.send({ action: 'session' }), { status, uncertain: false })
  }
  reply = { me: {}, rights: [] }
  await assert.rejects(client.send({ action: 'session' }), { uncertain: true })
  const account = shared.createAccountClient({ basePath: '/app' })
  reply = { login: 'demo', roles: ['platform-admin'], applications: [], posts: [], owner: false }
  assert.deepEqual(await account.me(), reply)
  assert.equal(calls.at(-1).url, '/app/auth/me')
  assert.equal(calls.at(-1).cache, 'no-store')
  reply = { enabled: false }
  await account.post('/auth/register/config', {})
  assert.equal(calls.at(-1).url, '/app/auth/register/config')
})

test('同一权限表约束独立路由和旧操作，适配方不能更改站点、降低权限或覆盖操作', () => {
  const read = { operation: 'platformCatalog', mode: 'read', permission: 'resource.view' }
  const write = { operation: 'platformChange', mode: 'write', permission: { grant: 'resource.grant' } }
  const resource = { id: 'resource', label: '数组', actions: { view: '查看', grant: '授权' } }
  const provider = (actions, menus = [resource]) => ({ platform: { site: 'platform', menus, actions } })
  const binding = siteBindings(provider([read, write]))
  assert.throws(() => siteBindings({ platform: null }), /OWNER/)
  assert.throws(() => siteBindings(provider([read, write], [])), /RIGHT/)
  const viewOnly = { ...resource, actions: { view: '查看' } }
  assert.throws(() => siteBindings(provider([read, write], [viewOnly])), /RIGHT/)
  assert.throws(() => siteBindings(provider([read, { ...write, permission: {} }])), /RIGHT/)
  write.permission.grant = 'resource.view'
  for (const path of ['/api', '/api/platform/resources/change']) {
    assert.equal(binding.owner(path, 'platformChange'), 'platform')
    assert.equal(binding.right('platform', path, 'platformChange', 'grant'), 'resource.grant')
    assert.equal(binding.right('platform', path, 'platformChange', 'publish'), undefined)
    assert.equal(binding.right('platform', path, 'platformChange', '__proto__'), undefined)
    assert.equal(binding.right('product', path, 'platformChange', 'grant'), undefined)
  }
  assert.throws(() => siteBindings(provider([read, write])), /RIGHT/)
  assert.throws(() => siteBindings(provider([read, read])), /ACTION/)
  assert.throws(() => siteBindings(provider([read])), /MISSING/)
  assert.throws(() => siteBindings(provider([{ ...read, operation: 'productCatalog' }])), /ACTION/)
  assert.throws(() => siteBindings(provider([{ ...read, mode: 'write' }])), /ACTION/)
  assert.equal(binding.right('product', '/api', 'productCatalog'), 'resource.view')
  for (const site of ['platform', 'product']) {
    const legacy = siteBindings()
    for (const path of ['/api', '/api/' + site + '/resources/change']) {
      for (const action of ['publish', 'grant', 'revoke', 'reportAccess'])
        assert.equal(legacy.right(site, path, site + 'Change', action), 'resource.' + action)
      assert.equal(legacy.right(site, path, site + 'Change', 'unknown'), undefined)
    }
  }
})

test('指定适配缺项时拒绝装配，仅未配置适配时保留部署白名单', t => {
  const previous = process.env.BP_SITE_DESIGNATORS
  t.after(() => {
    if (previous === undefined) delete process.env.BP_SITE_DESIGNATORS
    else process.env.BP_SITE_DESIGNATORS = previous
  })
  const accountId = '12345678-1234-4123-8123-123456789abc'
  const args = ['tenant', accountId, serviceSite.target]
  delete process.env.BP_SITE_DESIGNATORS
  assert.equal(configuredAuthority()(...args), false)
  process.env.BP_SITE_DESIGNATORS = JSON.stringify([{ tenant: 'tenant', accountId, target: serviceSite.target }])
  const adapter = { relation: serviceSite, acceptedSources: [serviceSite.source], policy: { allows: () => true } }
  assert.equal(configuredAuthority()(...args), true)
  assert.equal(configuredAuthority(adapter)(...args), true)
  assert.equal(configuredAuthority(adapter)('other', accountId, serviceSite.target), false)
  assert.equal(configuredAuthority({ ...adapter, policy: { allows: () => false } })(...args), false)
  for (const key of Object.keys(adapter))
    assert.throws(() => configuredAuthority({ ...adapter, [key]: undefined }), /INVALID_DESIGNATION_RELATION/)
  assert.throws(() => configuredAuthority({ ...adapter, acceptedSources: 'platform' }), /INVALID_DESIGNATION_RELATION/)
})

test('指定权限受来源、目标、租户、本站账号、部署与业务策略共同约束', () => {
  const relation = { source: 'platform', target: 'product', targetLabel: '目标', issuerLabel: '来源' }
  const scope = { source: 'platform', target: 'product', tenant: 't', accountId: 'a' }
  const deployment = { allows: s => s.tenant === 't' && s.accountId === 'a' }
  const allow = { allows: s => Object.isFrozen(s) }
  assert.throws(() => designationPolicy(relation, [], deployment, allow))
  const policy = designationPolicy(relation, ['platform'], deployment, allow)
  assert.equal(policy.allows(scope), true)
  for (const key of Object.keys(scope)) assert.equal(policy.allows({ ...scope, [key]: 'other' }), false)
  assert.equal(designationPolicy(relation, ['platform'], deployment, { allows: () => false }).allows(scope), false)
})

test('撤权后过滤动作并拒绝越界授权', () => {
  const rights = effective(['x.view', 'x.edit', 'y.edit'], { active: true, rights: ['x.view', 'y.edit'] })
  assert.deepEqual(rights, ['x.view'])
  assert.deepEqual(effective(rights, { active: false, rights }), [])
  assert.throws(() => requireScope(rights, ['x.edit']), { code: 403 })
  const menus = [{ id: 'x', actions: { view: '查看', edit: '编辑' } }, { id: 'y', actions: {} }]
  assert.deepEqual(visibleMenus(menus, rights), [{ id: 'x', actions: { view: '查看' } }])
})

test('受控 GET 挂载只允许指定构建文件，三域访问隔离，旧 POST 守卫保持有效', async t => {
  const root = await mkdtemp(join(tmpdir(), 'identity-build-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  await writeFile(join(root, 'index.html'), '<main>test-entry</main>')
  await writeFile(join(root, 'screen.js'), 'void 0')
  await symlink(new URL(import.meta.url), join(root, 'escape.js'))
  const build = { root, html: 'index.html', version: 'v1', assets: ['screen.js'] }
  for (const name of ['../x.js', 'escape.js', 'private.sql', 'index.html', '/screen.js']) {
    const app = fastify()
    t.after(() => app.close())
    await assert.rejects(installAccountPages(app, false, [], { account: { ...build, assets: [name] } }))
  }
  const app = fastify({ routerOptions: { ignoreTrailingSlash: true } })
  t.after(() => app.close())
  const store = { ready: async () => {}, close: async () => {}, session: async () => undefined }
  await installAccounts(app, store, async () => ({}),
    'https://home.test,https://a.test,https://b.test', undefined, undefined, undefined,
    { pages: { account: build, register: build } })
  const get = (url, host = 'home.test') => app.inject({ url, headers: { host } })
  const asset = '/identity-assets/account/v1/screen.js'
  assert.match((await get('/account')).body, /test-entry/)
  const redirect = await get('/account/?target=platform&challenge=a%2Bb')
  assert.equal(redirect.statusCode, 302)
  assert.equal(redirect.headers.location, '../account?target=platform&challenge=a%2Bb')
  assert.match((await get(asset)).headers['content-type'], /javascript/)
  assert.equal((await get(asset, 'b.test')).statusCode, 404)
  assert.equal((await get('/account', 'a.test')).headers.location, 'https://home.test/account')
  assert.doesNotMatch((await get('/register/')).body, /test-entry/)
  assert.notEqual((await get('/identity-assets/account/v1/missing.js')).statusCode, 200)
  assert.equal((await app.inject({ method: 'POST', url: '/auth/login', headers: { host: 'home.test' } })).statusCode, 403)
})

test('个人资格、旧单点和空应用列表互不补权', () => {
  const me = { login: 'x', roles: ['platform-admin'], origins: {}, owner: true, posts: [] }
  assert.deepEqual(shared.accountAccess(me, 'platform'),
    { personal: false, workspace: false, backend: true, legacySSO: true })
  assert.deepEqual(shared.accountAccess({ ...me, personal: true, applications: [] }, 'platform'),
    { personal: true, workspace: false, backend: false, legacySSO: false })
  assert.equal(shared.accountAccess({ ...me, personal: 'true' }, 'product').personal, false)
})

test('指定结果未知时复查目标，换号停止，不自动重放', async () => {
  const prior = { me: { account: 'one' }, version: 5, rights: ['frontend.view', 'frontend.edit'] }
  const command = { action: 'frontend.designate', expectedAccount: 'one', target: 'product',
    requestId: 'original', userId: 'u', version: 7 }
  const calls = []
  const snapshot = { target: 'product', version: 8, allowed: true }
  const client = { async send({ action }) {
    calls.push(action)
    return action === 'session' ? prior : snapshot
  } }
  assert.equal((await shared.inspectDesignation(client, prior, command)).state, 'review')
  snapshot.version = 7
  const result = await shared.inspectDesignation(client, prior, command)
  assert.equal(result.state, 'unchanged')
  assert.deepEqual(result.original, command)
  assert.ok(Object.isFrozen(result.original))
  const changed = { ...prior, me: { account: 'two' } }
  assert.equal((await shared.inspectDesignation(client, changed, command)).state, 'invalidated')
  assert.deepEqual(calls, ['session', 'frontends', 'session', 'frontends', 'session'])
})
