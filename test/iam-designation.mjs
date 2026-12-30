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
  await source('role.edit', {
    id,
    name,
    rights: [...rights, 'frontend.view', 'frontend.edit'],
    count: 1,
    version: 1,
  })
  assert.equal((await source('frontends')).allowed, false)
  await assert.rejects(source('candidates'), { code: 403 })
  await assert.rejects(source(first.action, first), { code: 403 })
  await assert.rejects(configure({ ...first, tenant, isSuperAdmin: true }), /tenant/)
  await assert.rejects(configure({ ...first, target: 'platform' }))
  await assert.rejects(configure(command(outside.id, 0)), /已注册用户/)
  assert.equal((await config()).current, null)
  const opened = await configure(first)
  assert.deepEqual(await configure(first), opened)
  await assert.rejects(configure({ ...first, userId: b.id }), /其他请求/)
  const old = await login('product', 'SITEFIRST')
  const product = (action, data = {}, session = old) =>
    iam.run('product', session, { action, ...data })
  const [admin] = (await product('accounts')).rows
  assert.equal(admin.isSuperAdmin, true)
  assert.equal(admin.by, '共效社')
  assert.equal(admin.role, null)
  assert.equal((await product('roles')).total, 0)
  await product('role.create', { name: '超级管理员', rights })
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
})
