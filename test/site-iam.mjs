import { openService } from './site-designation.mjs'
import { walkthrough } from './site-menus.mjs'
import test from 'node:test'
import { execFileSync } from 'node:child_process'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { Accounts } from '../apps/api/build/src/auth/accounts.js'
import { SiteAccess } from '../apps/api/build/src/auth/iam.js'
test('双站登录、交接、撤权和独立会话', { skip: !process.env.BP_ACCOUNT_TEST_URL }, async () => {
  const tenant = randomUUID(),
    store = new Accounts(process.env.BP_ACCOUNT_TEST_URL, tenant)
  try {
    const password = randomUUID(),
      site = new SiteAccess(store)
    await store.bootstrap('owner', password)
    const [owner] = await store.list()
    await store.changePassword(owner, password, password + 'x')
    const { temporaryPassword } = await store.manage(
      (await store.list())[0],
      'create',
      'staff',
      0,
      [],
      null,
      true,
    )
    await store.changePassword(
      (await store.list()).find((x) => x.login === 'staff'),
      temporaryPassword,
      password + 'x',
    )
    execFileSync(process.execPath, ['apps/api/build/src/auth/identity-profile.js'], {
      env: { ...process.env, DATABASE_URL: process.env.BP_ACCOUNT_TEST_URL, BP_TENANT: tenant },
      input: JSON.stringify([
        { login: 'owner', name: '负责人', phone: '13900001001' },
        { login: 'staff', name: '接任人', phone: '13900001002' },
      ]),
    })
    const init = () => site.init('platform', '13900001001', 'Demo')
    assert.match(await site.init('platform', '13900001001', '1bad'), /失败/)
    assert.equal(await init(), '已完成')
    assert.match(await site.init('product', '13900001001', 'Demo'), /指定超级管理员/)
    await openService(store, tenant, '13900001001', password + 'x', 'Demo')
    const login = (s = 'platform', login = 'demo') =>
      site.run(s, '', { action: 'login', login, password: password + 'x' })
    const p = (await login()).token,
      other = (await login('product')).token
    const call = (action, data = {}, token = p) => site.run('platform', token, { action, ...data })
    await assert.rejects(call('session', {}, other))
    const sample = new SiteAccess(store, walkthrough)
    const custom = (site, token, data) => sample.run(site, token, data)
    const tree = await custom('platform', p, { action: 'session' })
    assert.deepEqual(
      tree.menus.map((m) => m.label),
      ['账号管理', '角色管理'],
    )
    assert.equal(tree.rights.length, 6)
    const create = {
      action: 'role.create',
      name: '预配置',
      rights: ['company.view', 'company.review'],
    }
    await assert.rejects(custom('platform', p, create), /权限项/)
    await assert.rejects(
      custom('product', other, { ...create, rights: ['company.review'] }),
      /查看依赖/,
    )
    const session = await custom('product', other, { action: 'session' })
    assert.equal(session.me.isSuperAdmin, true)
    await assert.rejects(sample.provision('product', session.me.account, session.version, create.rights), { code: 403 })
    await custom('product', other, create)
    const product = await custom('product', other, { action: 'roles' })
    assert.deepEqual(product.rows.find((r) => r.name === create.name).permissions, [
      { label: '企业管理', actions: ['查看', '审核'] },
    ])
    await assert.rejects(
      site.run(
        'product',
        other,
        { action: 'session' },
        { right: 'company.review', execute: async () => true },
      ),
      /权限已变更/,
    )
    const [me] = (await call('accounts')).rows
    assert.equal(me.isInitialAdmin, true)
    await assert.rejects(call('account.delete', { id: me.id, version: 1 }), /请至少保留/)
    const choices = await call('choices')
    const add = { id: choices.users[0].id, role: me.role }
    const race = await Promise.allSettled([
      call('account.create', add),
      call('account.create', add),
    ])
    assert.equal(race.filter((x) => x.status === 'fulfilled').length, 1)
    await assert.rejects(call('account.create', add), /重复/)
    let staff = (await login('platform', '13900001002')).token
    await assert.rejects(call('role.delete', { id: me.role, version: 3, count: 1 }), /数据已变化/)
    await assert.rejects(call('role.create', { name: '😀'.repeat(31), rights: [] }), /30/)
    await assert.rejects(call('role.create', { name: 'test', rights: ['account.edit'] }), /依赖/)
    await call('role.create', { name: '😀'.repeat(30), rights: ['account.view'] })
    const role = (await call('roles')).rows.find((x) => x.count === 0)
    const staffId = (await call('session', {}, staff)).me.account
    const race2 = await Promise.allSettled([
      call('account.delete', { id: me.id, version: 1 }),
      call('account.delete', { id: staffId, version: 1 }, staff),
    ])
    assert.equal(race2.filter((x) => x.status === 'fulfilled').length, 1)
    if (race2[0].status === 'rejected') {
      await call('account.create', add)
      staff = (await login('platform', '13900001002')).token
      await call('account.delete', { id: me.id, version: 1 })
    }
    await assert.rejects(call('session'))
    await init()
    await call('account.create', { id: me.user, role: role.id }, staff)
    await assert.rejects(login())
    const viewer = (await login('platform', '13900001001')).token
    await assert.rejects(call('roles', {}, viewer))
    const limited = await custom('platform', viewer, { action: 'session' })
    assert.deepEqual(limited.catalog, [])
    assert.deepEqual(
      limited.menus.map((m) => m.id),
      ['account'],
    )
    await assert.rejects(custom('platform', viewer, create), /权限已变更/)
    await httpCheck(new Accounts(process.env.BP_ACCOUNT_TEST_URL, tenant), password + 'x')
    // A limited editor cannot promote itself through role changes or assignment.
    const editorRights = ['account.view', 'account.edit', 'role.view', 'role.edit']
    await call('role.edit', { id: role.id, name: '受限编辑', rights: editorRights, version: 1, count: 1 }, staff)
    const editor = await call('session', {}, viewer)
    assert.deepEqual(editor.catalog.slice().sort(), editorRights.slice().sort())
    assert.ok(!(await call('choices', {}, viewer)).roles.some(r => r.id === me.role))
    await assert.rejects(call('account.assign', {
      id: editor.me.account, expectedAccount: editor.me.account, role: me.role, version: 1,
    }, viewer), { code: 403 })
    await assert.rejects(call('role.edit', {
      id: role.id, name: '受限编辑', rights: [...editorRights, 'role.delete'], version: 2, count: 1,
    }, viewer), { code: 403 })
    await assert.rejects(call('role.create', { name: '越权', rights: ['account.view', 'account.delete'] }, viewer), { code: 403 })
    assert.deepEqual(await call('session', {}, viewer), editor)
    await call('role.delete', { id: role.id, version: 2, count: 1 }, staff)
    await assert.rejects(call('session', {}, viewer), /当前后台访问权限已失效/)
    const admin = (await call('roles', {}, staff)).rows[0]
    const grant = {
      id: admin.id,
      version: admin.version,
      name: admin.name,
      rights: [...admin.rights, 'resource.view'],
      count: 1,
    }
    const before = await call('session', {}, staff)
    await assert.rejects(call('role.edit', grant, staff), { code: 403 })
    await assert.rejects(call('role.edit', { ...grant, expectedAccount: me.id }, staff), { code: 409 })
    assert.deepEqual(await call('session', {}, staff), before)
    await site.provision('platform', before.me.account, before.version, ['resource.view'])
    await assert.rejects(site.provision('platform', before.me.account, before.version, ['resource.view']), { code: 409 })
    const op = { right: 'resource.view', execute: async () => true }
    assert.equal(await site.run('platform', staff, { action: 'session' }, op), true)
    await call('role.edit', { ...grant, version: admin.version + 1, rights: admin.rights }, staff)
    await assert.rejects(site.run('platform', staff, { action: 'session' }, op), /权限已变更/)
    await call('logout', {}, staff)
    await assert.rejects(call('session', {}, staff))
    assert.ok(
      (await site.run('product', other, { action: 'session' })).rights.includes('role.edit'),
    )
  } finally {
    await store.close()
  }
})

async function httpCheck(store, password) {
  const { createRequire } = await import('node:module')
  const fastify = createRequire(new URL('../apps/api/package.json', import.meta.url))('fastify')
  const { installAccounts } = await import('../apps/api/build/src/auth/http.js')
  const { guarded } = await import('../apps/api/build/src/http/request.js')
  const server = fastify()
  const origin = 'https://test.invalid'
  await installAccounts(server, store, async () => ({ people: [] }), origin)
  for (const url of ['/api', '/api/platform/resources'])
    server.post(url, (req) => guarded(req, async () => ({ ok: true })))
  const request = (url, payload, cookie = '') =>
    server.inject({
      url,
      method: payload ? 'POST' : 'GET',
      headers: { host: 'test.invalid', origin, 'x-bp-request': '1', cookie },
      payload,
    })
  try {
    assert.equal((await request('/iam/platform')).statusCode, 200)
    const response = await request('/iam/platform', {
      action: 'login',
      login: '13900001001',
      password,
    })
    assert.equal(response.statusCode, 200)
    assert.equal(response.json().token, undefined)
    const cookie = response.headers['set-cookie'].split(';')[0]
    assert.equal((await request('/iam/platform', { action: 'accounts' }, cookie)).statusCode, 200)
    assert.equal((await request('/iam/product', { action: 'accounts' }, cookie)).statusCode, 401)
    assert.equal((await request('/iam/platform', { action: 'roles' }, cookie)).statusCode, 403)
    assert.equal((await request('/api', { op: 'platformCatalog' }, cookie)).statusCode, 403)
    assert.equal((await request('/api/platform/resources', {}, cookie)).statusCode, 403)
    assert.equal((await request('/api/platform/resources', { op: 'productCatalog' }, cookie)).statusCode, 400)
    for (const payload of [{ actor: 'admin' }, { postId: 'other' }, { tenant: 'other' }, { userId: 'other' }]) {
      assert.equal((await request('/api/platform/resources', payload, cookie)).statusCode, 403)
    }
  } finally {
    await server.close()
  }
}
