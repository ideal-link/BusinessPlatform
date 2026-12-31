import { readFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import assert from 'node:assert/strict'
import test from 'node:test'
import { Accounts } from '../apps/api/build/src/auth/accounts.js'
import { SiteAccess } from '../apps/api/build/src/auth/iam.js'
import { managementMenus, keys } from '../apps/api/build/src/auth/site-menus.js'

// Exclusive disposable database, before any other suite. Exercise actual
// statements with bound parameters, never print plans containing literals.
test('旧站点升级和回退、查询计划、授权事务回滚及跨租户隔离', async (t) => {
  const target = new URL(process.env.BP_ACCOUNT_TEST_URL)
  assert.match(target.pathname, /^\/check_iam_[a-f0-9]{24}$/)
  assert.equal(target.pathname.slice(1), process.env.BP_ISOLATED_IAM_DATABASE)
  const tenant = randomUUID()
  const store = new Accounts(process.env.BP_ACCOUNT_TEST_URL, tenant)
  t.after(() => store.close())
  const secret = randomUUID(),
    password = randomUUID(),
    phone = '13900002001'
  await store.bootstrap('legacy', secret)
  const [owner] = await store.list()
  await store.changePassword(owner, secret, password)
  const creator = owner.user_id
  const base = () => ({
    id: randomUUID(),
    enabled: true,
    version: 3,
    created: new Date().toISOString(),
    creator,
  })
  const role = {
    ...base(),
    name: '历史管理员',
    rights: keys(managementMenus),
    description: '历史描述',
  }
  const account = { ...base(), role: role.id, user: creator }
  const snapshot = {
    alias: 'legacydemo',
    version: 14,
    first: account.id,
    accounts: [account],
    roles: [role],
  }
  const file = (name) => readFileSync('apps/api/account/' + name + '.sql', 'utf8')
  const db = async (sql, ...params) =>
    await store.transaction(async (c) => (await c.query(sql, params)).rows)
  const migrate = async (name) =>
    store.transaction(async (c) => {
      // The fixture already has an outer transaction.
      await c.query(file(name).replace(/^(BEGIN|COMMIT);/gm, ''))
    })
  await db(
    "UPDATE bp_auth.accounts SET phone=$2,display_name='历史账号' WHERE tenant=$1",
    tenant,
    phone,
  )
  await db("INSERT INTO bp_auth.site_policy VALUES($1,'platform','ready',$2)", tenant, snapshot)
  const [{ id }] = await db(
    "INSERT INTO bp_auth.site_event(tenant,site,actor,action,detail) VALUES($1,'platform',$2,'init',$3) RETURNING id",
    tenant,
    creator,
    { account, role },
  )
  await db("INSERT INTO bp_auth.site_policy VALUES($1,'product','ready',$2)", tenant, snapshot)
  await migrate('iam')
  await migrate('iam')
  const iam = new SiteAccess(store)
  const login = async () =>
    (await iam.run('platform', '', { action: 'login', login: snapshot.alias, password })).token
  let token = await login()
  const call = (action, params = {}) => iam.run('platform', token, { action, ...params })
  const verify = async () => {
    const { me, rights } = await call('session')
    assert.equal(me.account, account.id)
    assert.equal(me.id, creator)
    assert.deepEqual(rights.sort(), role.rights.slice().sort())
    const [legacy] = (await call('accounts', { q: '历史' })).rows
    assert.equal(legacy.role, role.id)
    assert.equal(legacy.isInitialAdmin, true)
    const [old] = await db(
      'SELECT detail FROM bp_auth.site_event WHERE tenant=$1 AND id=$2',
      tenant,
      id,
    )
    assert.deepEqual(old.detail, { account, role })
  }
  await verify()
  assert.equal((await call('session')).version, 14)
  // Fault after mutation and revision increment, before the success audit insert.
  await db(
    "ALTER TABLE bp_auth.site_event ADD CONSTRAINT reject_audit CHECK(action<>'role.create') NOT VALID",
  )
  try {
    await assert.rejects(call('role.create', { name: '回滚', rights: [] }), { code: '23514' })
    assert.equal((await call('session')).version, 14)
    assert.equal((await call('roles')).total, 1)
  } finally {
    await db('ALTER TABLE bp_auth.site_event DROP CONSTRAINT reject_audit')
  }
  await call('role.create', { name: '只读', rights: ['account.view'] })
  const read = (await call('roles')).rows.find((x) => x.name === '只读')
  await migrate('iam-rollback')
  const [{ policy }] = await db(
    "SELECT policy FROM bp_auth.site_policy WHERE tenant=$1 AND site='platform'",
    tenant,
  )
  assert.equal(policy.version, 15)
  assert.ok(policy.roles.some((r) => r.id === read.id))
  await migrate('iam')
  await assert.rejects(call('session'), { code: 401 })
  token = await login()
  await verify()
  await db(
    `INSERT INTO bp_auth.accounts(tenant,login,display_name,phone,verifier,must_change)
 SELECT $1,'sample'||n,'候选'||n,(13800000000+n)::text,'disabled',false FROM generate_series(1,3000) n`,
    tenant,
  )
  await db(
    `INSERT INTO bp_auth.accounts(tenant,login,display_name,phone,verifier,must_change)
 VALUES($1,'foreign','跨租户','13900000001','disabled',false)`,
    randomUUID(),
  )
  assert.equal((await call('choices', { q: '跨租户' })).users.length, 0)
  for (let i = 0; i < 25; i++) {
    const { users } = await call('choices')
    await call('account.create', { id: users[0].id, role: read.id })
  }
  const members = await call('members', { id: read.id, paged: true, page: 3 })
  assert.equal(members.rows.length, 5)
  assert.equal(members.more, false)
  const assigned = await call('accounts', { q: '候选', page: 3 })
  assert.equal(assigned.total, 25)
  assert.equal(assigned.rows.length, 5)
  const user = assigned.rows[0].user
  assert.deepEqual(await iam.applications(user), ['platform'])
  await call('role.status', { id: read.id, count: 25, version: 1, enabled: false })
  assert.deepEqual(await iam.applications(user), [])
  await call('role.status', { id: read.id, count: 25, version: 2, enabled: true })
  assert.deepEqual(await iam.applications(user), ['platform'])
  await call('role.delete', { id: read.id, count: 25, version: 3 })
  assert.equal((await call('accounts', { q: '候选' })).rows[0].role, null)
  for (let i = 1; i <= 12; i++) await call('role.create', { name: '分页' + i, rights: [] })
  await db('ANALYZE bp_auth.accounts')
  await db('ANALYZE bp_auth.site_account')
  const plans = []
  const transaction = store.transaction.bind(store)
  store.transaction = (fn) =>
    transaction((client, t) =>
      fn(
        {
          async query(sql, params) {
            if (/LIMIT (10|11) OFFSET/.test(sql)) {
              const { rows } = await client.query(
                'EXPLAIN (ANALYZE,BUFFERS,FORMAT JSON) ' + sql,
                params,
              )
              const plan = rows[0]['QUERY PLAN'][0].Plan
              const nodes = []
              function visit(n) {
                nodes.push(n['Index Name'] || n['Node Type'])
                for (const next of n.Plans ?? []) visit(next)
              }
              visit(plan)
              assert.equal(plan['Node Type'], 'Limit')
              assert.ok(plan['Actual Rows'] <= 11)
              plans.push({ rows: plan['Actual Rows'], nodes })
            }
            return client.query(sql, params)
          },
        },
        t,
      ),
    )
  const first = await call('choices')
  const second = await call('choices', { page: 2 })
  assert.equal(new Set([...first.users, ...second.users].map((u) => u.id)).size, 20)
  assert.ok(second.more)
  assert.equal((await call('accounts', { page: 2 })).rows.length, 10)
  assert.equal((await call('roles', { page: 2 })).rows.length, 3)
  assert.equal(plans.length, 4)
  console.log('IAM_EXPLAIN', JSON.stringify(plans))
  assert.ok(plans[0].nodes.includes('identity_phone'))
  store.transaction = transaction
  await assert.rejects(
    iam.run('product', '', { action: 'login', login: phone, password }),
    /尚未开通/,
  )
  const current = (await call('session')).version
  const additions = ['frontend.view', 'frontend.edit']
  await assert.rejects(iam.provision('platform', account.id, current - 1, additions), { code: 409 })
  await assert.rejects(iam.provision('platform', account.id, current, ['frontend.edit']), { code: 400 })
  await iam.provision('platform', account.id, current, additions)
  assert.equal((await call('session')).version, current + 1)
  await iam.provision('platform', account.id, current + 1, additions)
  assert.equal((await call('session')).version, current + 1)
  const [audit] = await db(
    "SELECT detail FROM bp_auth.site_event WHERE tenant=$1 AND action='role.provision'",
    tenant,
  )
  assert.deepEqual(audit.detail.affected, [account.id])
  assert.deepEqual(audit.detail.before.rights.sort(), role.rights.slice().sort())
  assert.deepEqual(audit.detail.after.rights.sort(), [...role.rights, ...additions].sort())
  const editor = new SiteAccess(
    store,
    undefined,
    (scope, actor) => scope === tenant && actor === account.id,
  )
  const designate = (userId, version) =>
    editor.run('platform', token, {
      action: 'frontend.designate',
      target: 'product',
      userId,
      version,
      requestId: randomUUID(),
    })
  const initial = await designate(creator, 14)
  assert.equal(initial.accountId, account.id)
  const previous = (
    await iam.run('product', '', {
      action: 'login',
      login: snapshot.alias,
      password,
    })
  ).token
  await db(
    "ALTER TABLE bp_auth.site_event ADD CONSTRAINT reject_change CHECK(action<>'frontend.designate') NOT VALID",
  )
  try {
    await assert.rejects(designate(user, initial.version), { code: '23514' })
    const list = await iam.run('product', previous, { action: 'accounts' })
    assert.equal(list.version, initial.version)
    assert.equal(list.total, 1)
    assert.equal(list.rows[0].id, account.id)
    assert.equal(list.rows[0].isSuperAdmin, true)
    assert.equal(list.rows[0].role, null)
  } finally {
    await db('ALTER TABLE bp_auth.site_event DROP CONSTRAINT reject_change')
  }
  await migrate('iam')
  await assert.rejects(migrate('iam-rollback'), /V4_DESIGNATION_REQUIRES_VERIFIED_BACKUP/)
  assert.equal((await iam.run('product', previous, { action: 'session' })).me.isSuperAdmin, true)
})
