import assert from 'node:assert/strict'
import test from 'node:test'
import { randomBytes, randomUUID } from 'node:crypto'
import { Accounts } from '../apps/api/build/src/auth/accounts.js'
import { SiteAccess } from '../apps/api/build/src/auth/iam.js'
import { registration } from '../apps/api/build/src/auth/registration/service.js'

test('指定管理员的授权范围、只读保护、换人撤权、重试及并发', async (t) => {
  const tenant = 'check' + randomBytes(10).toString('hex')
  const url = process.env.BP_ACCOUNT_TEST_URL
  assert.ok(url)
  const store = new Accounts(url, tenant)
  t.after(() => store.close())
  process.env.NODE_ENV = 'test'
  process.env.BP_REGISTER_MODE = 'fixed'
  process.env.BP_DOCUMENT_KEY = randomBytes(32).toString('base64')
  const password = 'aB' + randomBytes(6).toString('hex')
  async function register(n, target = store, scope = tenant) {
    const signup = registration(target, scope)
    const phone = '1390000100' + n
    await signup.send({ phone }, '127.0.0.' + n)
    const { grant } = await signup.verify({ phone, code: '666666' }, '127.0.0.' + n)
    await signup.register({
      phone,
      password,
      name: '测试' + '甲乙丙丁'[n - 1],
      kind: '护照',
      number: 'TEST9100' + n,
      agreed: true,
      agreementVersion: 'test-v1',
      grant,
    })
    return { phone, id: (await target.registeredAccount(phone)).user_id }
  }
  const a = await register(1),
    b = await register(2),
    c = await register(3)
  const foreign = new Accounts(url, tenant + 'b')
  t.after(() => foreign.close())
  const outside = await register(4, foreign, tenant + 'b')
  const iam = new SiteAccess(store)
  assert.equal(await iam.init('platform', a.phone), '已完成')
  const login = async (site, login) =>
    (await iam.run(site, '', { action: 'login', login, password })).token
  const token = await login('platform', a.phone)
  const source = (action, data = {}) => iam.run('platform', token, { action, ...data })
  const { me } = await source('session')
  const trusted = new SiteAccess(
    store,
    undefined,
    (scope, actor, target) => scope === tenant && actor === me.account && target === 'product',
  )
  const configure = (body) => trusted.run('platform', token, body)
  const config = () => configure({ action: 'frontends' })
  const command = (userId, version) => ({
    action: 'frontend.designate',
    target: 'product',
    userId,
    requestId: randomUUID(),
    version,
  })
  const first = { ...command(a.id, 0), alias: 'sitefirst' }
  await assert.rejects(configure(first), { code: 403 })
  const [{ id, name, rights }] = (await source('roles')).rows
  await assert.rejects(
    source('role.edit', { id, name, rights: [...rights, 'frontend.view'], count: 1, version: 1 }),
    { code: 403 },
  )
  await iam.provision('platform', me.account, 1, ['frontend.view', 'frontend.edit'])
  assert.equal((await source('frontends')).allowed, false)
  await assert.rejects(source('candidates'), { code: 403 })
  await assert.rejects(source(first.action, first), { code: 403 })
  await assert.rejects(configure({ ...first, tenant, isSuperAdmin: true }), /tenant/)
  await assert.rejects(configure({ ...first, target: 'platform' }))
  await assert.rejects(configure(command(outside.id, 0)), /已注册用户/)
  assert.equal((await config()).current, null)
  const opened = await configure(first)
  await assert.rejects(source(first.action, first), { code: 403 })
  await assert.rejects(configure({ ...first, expectedAccount: randomUUID() }), { code: 409 })
  assert.deepEqual(await configure(first), opened)
  await assert.rejects(configure({ ...first, userId: b.id }), /其他请求/)
  const old = await login('product', 'SITEFIRST')
  const product = (action, data = {}, session = old) =>
    iam.run('product', session, { action, ...data })
  const [admin] = (await product('accounts')).rows
  assert.equal(admin.isSuperAdmin, true)
  assert.equal(admin.by, '上级后台')
  assert.equal(admin.role, null)
  assert.equal((await product('roles')).total, 0)
  const superSession = await product('session')
  assert.ok(superSession.catalog.includes('resource.grant'))
  assert.deepEqual(superSession.catalog, superSession.rights)
  await product('role.create', { name: '超级管理员', rights: superSession.catalog })
  const [role] = (await product('roles')).rows
  await product('account.create', { id: b.id, role: role.id })
  const ordinary = (await product('accounts', { q: b.phone })).rows[0]
  assert.equal(ordinary.isSuperAdmin, false)
  const other = await login('product', b.phone)
  for (const session of [old, other]) {
    for (const op of ['status', 'assign', 'delete']) {
      await assert.rejects(
        product(
          'account.' + op,
          {
            id: admin.id.toUpperCase(),
            version: admin.version,
            enabled: false,
            role: role.id,
          },
          session,
        ),
        { code: 403 },
      )
    }
    await assert.rejects(product('account.delete', { ids: [admin.id] }, session))
    await assert.rejects(product('account.edit', { id: admin.id }, session))
    await assert.rejects(product(first.action, first, session), { code: 403 })
  }
  const status = (enabled, version) =>
    product('account.status', { id: ordinary.id, enabled, version })
  await status(false, 1)
  await assert.rejects(configure(command(b.id, (await config()).version)), /禁用/)
  assert.equal((await config()).current.id, a.id)
  await status(true, 2)
  const promoted = await login('product', b.phone)
  const replace = command(b.id, (await config()).version)
  const result = await configure(replace)
  assert.equal(result.accountId, ordinary.id)
  assert.equal(result.revokedAccountId, admin.id)
  assert.equal(result.previousUserId, a.id)
  assert.deepEqual(await configure(replace), result)
  assert.deepEqual(await configure(first), opened)
  assert.equal((await config()).current.id, b.id)
  await assert.rejects(configure(command(c.id, replace.version)), /数据已变化/)
  await assert.rejects(product('session'), { code: 401 })
  await assert.rejects(product('session', {}, promoted), { code: 401 })
  await assert.rejects(login('product', 'sitefirst'))
  await assert.rejects(login('product', a.phone))
  assert.deepEqual(await iam.applications(a.id), ['platform'])
  assert.equal((await source('session')).me.account, me.account)
  const next = await login('product', b.phone)
  const list = await product('accounts', {}, next)
  assert.equal(list.total, 1)
  assert.equal(list.rows[0].isSuperAdmin, true)
  assert.equal((await product('roles', {}, next)).rows[0].count, 0)
  assert.deepEqual(await product('members', { id: role.id }, next), [])
  await assert.rejects(
    product('role.create', { expectedAccount: admin.id, name: '过期表单', rights }, next),
    /数据已变化/,
  )
  const same = await configure(command(b.id, result.version))
  assert.equal(same.changed, false)
  assert.equal(same.version, result.version)
  assert.equal((await product('session', {}, next)).me.isSuperAdmin, true)
  const race = await Promise.allSettled([a, c].map((u) => configure(command(u.id, result.version))))
  assert.equal(race.filter((r) => r.status === 'fulfilled').length, 1)
  assert.match(race.find((r) => r.status === 'rejected').reason.message, /数据已变化/)
  assert.equal((await config()).version, result.version + 1)
  await assert.rejects(login('product', 'sitefirst'))
  const audit = await store.transaction((db, scope) =>
    db.query(
      "SELECT actor,detail FROM bp_auth.site_event WHERE tenant=$1 AND site='product' AND action='frontend.designate' AND detail->>'requestId'=$2",
      [scope, replace.requestId],
    ),
  )
  assert.equal(audit.rows.length, 1)
  assert.equal(audit.rows[0].actor, a.id)
  assert.deepEqual(audit.rows[0].detail.result, result)

  await t.test('管理员不能通过角色、启用或账号改派扩大授权范围', async () => {
    const roleRights = ['role.view', 'role.edit']
    const accountRights = ['account.view', 'account.edit']
    const create = async (name, rights) => {
      await source('role.create', { name, rights })
      return (await source('roles')).rows.find((r) => r.name === name)
    }
    const editor = await create('角色编辑', roleRights)
    const assigner = await create('账号编辑', accountRights)
    const disabled = await create('停用角色', ['frontend.view'])
    await source('role.status', { id: disabled.id, enabled: false, count: 0, version: 1 })
    await source('account.create', { id: b.id, role: editor.id })
    const limitedToken = await login('platform', b.phone)
    const limited = (action, data = {}) => iam.run('platform', limitedToken, { action, ...data })
    const prior = await limited('session')
    assert.deepEqual(prior.catalog, roleRights)
    assert.deepEqual(prior.menus.map((m) => m.id), ['role'])
    assert.deepEqual(Object.keys(prior.menus[0].actions), ['view', 'edit'])
    const denied = (action, data) => assert.rejects(limited(action, data), { code: 403 })
    for (const extra of ['account.view', 'resource.view', 'frontend.view']) {
      const rights = [...roleRights, extra]
      await denied('role.create', { name: '越权', rights })
      await denied('role.edit', { id: editor.id, name: editor.name, rights, count: 1, version: 1 })
    }
    await denied('role.status', { id: disabled.id, enabled: true, count: 0, version: 2 })
    assert.deepEqual(await limited('session'), prior)
    const roles = (await source('roles')).rows
    assert.equal(roles.find((r) => r.id === disabled.id).enabled, false)
    assert.equal(roles.find((r) => r.id === editor.id).version, 1)
    assert.ok(!roles.some((r) => r.name === '越权'))
    await limited('role.create', { name: '授权范围内', rights: ['role.view'] })
    await source('account.assign', { id: prior.me.account, role: assigner.id, version: 1 })
    await source('account.create', { id: c.id, role: id })
    const [higher] = (await source('accounts', { q: c.phone })).rows
    const policy = (await limited('session')).version
    await denied('account.assign', { id: higher.id, role: assigner.id, version: higher.version })
    assert.equal((await limited('session')).version, policy)
    assert.deepEqual((await source('accounts', { q: c.phone })).rows[0], higher)
    await assert.rejects(
      iam.provision('platform', me.account, (await source('session')).version, ['resource.view']),
      /独立角色/,
    )
    await source('account.status', { id: higher.id, version: 1, enabled: false })
    await denied('account.status', { id: higher.id, version: 2, enabled: true })
    assert.equal((await source('accounts', { q: c.phone })).rows[0].enabled, false)
    await source('account.delete', { id: higher.id, version: 2 })
    const current = await limited('session')
    assert.deepEqual(current.rights.sort(), accountRights.slice().sort())
    assert.deepEqual(current.catalog, [])
    assert.deepEqual((await limited('choices')).roles.map((r) => r.id), [assigner.id])
    await denied('account.assign', { id: prior.me.account, role: id, version: 2 })
    await denied('account.create', { id: c.id, role: id })
    assert.equal((await limited('session')).version, current.version)
    assert.equal((await source('accounts', { q: b.phone })).rows[0].role, assigner.id)
    assert.equal((await source('accounts', { q: c.phone })).total, 0)
    const rejected = await store.transaction((db, scope) =>
      db.query(
        "SELECT action FROM bp_auth.site_event WHERE tenant=$1 AND site='platform' AND actor=$2 AND action LIKE '%.denied' ORDER BY action",
        [scope, b.id],
      ),
    )
    assert.deepEqual(rejected.rows.map((r) => r.action), [
      'account.assign.denied', 'account.assign.denied', 'account.create.denied', 'account.status.denied',
      ...Array(3).fill('role.create.denied'), ...Array(3).fill('role.edit.denied'),
      'role.status.denied',
    ])
  })
})
