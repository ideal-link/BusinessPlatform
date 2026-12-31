import { openService } from './site-designation.mjs'
import assert from 'node:assert/strict'
import test from 'node:test'
import { randomUUID, randomBytes } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Accounts } from '../apps/api/build/src/auth/accounts.js'
import { SiteAccess } from '../apps/api/build/src/auth/iam.js'
import { registration } from '../apps/api/build/src/auth/registration/service.js'
import { startServer } from '../apps/api/build/src/http/bootstrap.js'
import { publicEvent } from '../apps/api/build/src/events/events.module.js'

test('三端取数授权使用同一永久账号，独立会话、岗位与历史事件隔离', async (t) => {
  const tenant = 'check' + randomBytes(10).toString('hex')
  const url = process.env.BP_ACCOUNT_TEST_URL
  assert.ok(url)
  const store = new Accounts(url, tenant)
  const folder = await mkdtemp(join(tmpdir(), 'pr-iam-'))
  t.after(async () => {
    await store.close()
    await rm(folder, { recursive: true, force: true })
  })
  const first = randomUUID(),
    next = randomUUID()
  await store.bootstrap('owner', first)
  await store.changePassword((await store.list())[0], first, next)
  const [owner] = await store.list()
  process.env.NODE_ENV = 'test'
  process.env.BP_REGISTER_MODE = 'fixed'
  process.env.BP_DOCUMENT_KEY = randomBytes(32).toString('base64')
  const phone = '13900000991',
    password = 'aB' + randomBytes(6).toString('hex')
  const signup = registration(store, tenant)
  await signup.send({ phone }, '127.0.0.1')
  const { grant } = await signup.verify({ phone, code: '666666' }, '127.0.0.1')
  await signup.register({
    phone,
    password,
    name: '授权样例',
    kind: '护照',
    number: 'TEST90001',
    agreed: true,
    agreementVersion: 'test-v1',
    grant,
  })
  const user = await store.registeredAccount(phone)
  await store.manage(owner, 'edit', phone, user.revision, ['admin', 'product-admin'], 'li', true)
  const received = []
  const app = await startServer(
    folder,
    0,
    {
      postgres: { postgresUrl: url, tenant },
      subscribers: {
        verify: async (e) => {
          received.push(e)
          return 'applied'
        },
      },
    },
    {},
  )
  t.after(() => app.close())
  const origin = await app.getUrl()
  const cookies = new Map()
  async function call(path, body, status = 200) {
    const r = await fetch(origin + path, {
      method: body ? 'POST' : 'GET',
      redirect: 'manual',
      headers: {
        origin,
        cookie: [...cookies.values()].join('; '),
        'content-type': 'application/json',
        'X-BP-Request': '1',
      },
      body: JSON.stringify(body),
    })
    const cookie = r.headers.get('set-cookie')?.split(';')[0]
    if (cookie) cookies.set(cookie.split('=')[0], cookie)
    const data = await r.json()
    assert.equal(r.status, status, path + ' ' + (r.status === status ? '' : data.error))
    return { data, traceId: r.headers.get('x-trace-id') }
  }
  await call('/auth/login', { login: phone, password })
  const entries = async (expected) => {
    const { data } = await call('/auth/me')
    assert.deepEqual(data.roles, ['admin'])
    assert.deepEqual(data.applications, expected)
    assert.ok(data.posts.some((x) => x.userId === 'li' && x.postId === 'director'))
  }
  await entries([])
  const iam = new SiteAccess(store)
  const scopes = ['platform', 'product', 'enterprise']
  const changes = []
  for (const [i, scope] of scopes.entries()) {
    const path = '/api/' + scope + '/resources'
    if (i < 2) {
      if (!i) assert.equal(await iam.init(scope, phone), '已完成')
      else await openService(store, tenant, phone, password)
      await entries(scopes.slice(0, i + 1))
      await call(path, {}, 401)
      await call('/iam/' + scope, { action: 'login', login: phone, password })
      if (i === 1) assert.equal((await call('/iam/product', { action: 'roles' })).data.total, 0)
    }
    if (i === 0) {
      await call(path, {}, 403)
      const {
        data: {
          rows: [role],
        },
      } = await call('/iam/' + scope, { action: 'roles' })
      const { data: session } = await call('/iam/' + scope, { action: 'session' })
      await iam.provision(scope, session.me.account, session.version, ['resource.view', 'resource.reportAccess'])
      await call('/iam/' + scope, {
        action: 'role.edit',
        expectedAccount: session.me.account,
        id: role.id,
        name: role.name,
        count: 1,
        version: role.version + 1,
        rights: [...role.rights, 'resource.view', 'resource.reportAccess'],
      })
    }
    await call(path, { actor: 'admin' }, 403)
    const {
      data: { value: catalog },
    } = await call(path, {})
    const command = {
      op: 'reportAccess',
      revision: catalog.revision,
      key: 'messages',
      requestId: randomUUID(),
      ...(i < 2
        ? { target: catalog.target, access: 'summary', minimum: 2 }
        : {
            organizationVersion: catalog.organizationVersion,
            posts: [{ post: 'director', scope: 'company', access: 'summary' }],
          }),
    }
    const { data, traceId } = await call(path + '/change', { input: command })
    assert.equal(data.value, catalog.revision + 1)
    changes.push(command.requestId)
    const history = await call('/api/events/history', { input: { traceId } })
    assert.ok(!JSON.stringify(history).includes(phone))
    const [event] = history.data.value.rows
    assert.equal(event.context.adminId, 'account:' + user.user_id)
    assert.equal(event.commandId, command.requestId)
    assert.equal(event.data.revision, data.value)
    assert.equal(event.data.scope, scope)
    await call(path + '/change', { input: command })
  }
  const until = Date.now() + 5000
  while (received.filter((e) => changes.includes(e.commandId)).length < 3 && Date.now() < until)
    await new Promise((r) => setTimeout(r, 40))
  const events = received.filter((e) => changes.includes(e.commandId))
  assert.equal(events.length, 3)
  assert.ok(events.every((e) => e.context.adminId === 'account:' + user.user_id))
  assert.ok(!JSON.stringify(events).includes(phone))
  const legacy = { ...events[0], context: { ...events[0].context, adminId: 'account:' + phone } }
  const mapped = await publicEvent(legacy, (id) => store.legacyPrincipal(id))
  assert.equal(mapped.context.adminId, 'account:' + user.user_id)
  assert.equal(mapped.eventId, legacy.eventId)
  const log = await store.transaction((db, t) =>
    db.query("SELECT actor,site FROM bp_auth.site_event WHERE tenant=$1 AND action='role.edit'", [
      t,
    ]),
  )
  assert.equal(log.rows.length, 2)
  assert.ok(log.rows.every((r) => r.actor === user.user_id))
  await call('/iam/platform', { action: 'logout' })
  await call('/api/platform/resources', {}, 401)
  await call('/api/product/resources', {})
  await entries(['platform', 'product'])
  await call('/auth/logout', {})
  await call('/api/product/resources', {})
  await call('/api/enterprise/resources', {}, 401)
})
