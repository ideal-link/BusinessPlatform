import assert from 'node:assert/strict'
import test from 'node:test'
import { execFileSync } from 'node:child_process'
import { randomBytes, randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Accounts } from '../apps/api/build/src/auth/accounts.js'
import { SiteAccess } from '../apps/api/build/src/auth/iam.js'
import { startServer } from '../apps/api/build/src/http/bootstrap.js'

const iam = process.env.BP_SITE_IAM === '1'
test('显式站点动作限制同时约束兼容和独立路由，IAM=' + Number(iam), async t => {
  const postgresUrl = process.env.BP_ACCOUNT_TEST_URL
  assert.ok(postgresUrl)
  const tenant = 'check' + randomBytes(10).toString('hex')
  const folder = await mkdtemp(join(tmpdir(), 'bp-actions-'))
  t.after(() => rm(folder, { recursive: true, force: true }))
  const store = new Accounts(postgresUrl, tenant)
  t.after(() => store.close())
  const first = randomUUID(), password = randomUUID(), phone = '13900001001'
  await store.bootstrap('owner', first)
  await store.changePassword((await store.list())[0], first, password)
  const platform = {
    site: 'platform',
    menus: [{ id: 'resource', label: '数组管理',
      actions: { view: '查看', publish: '发布', reportAccess: '报表授权' } }],
    actions: [
      { operation: 'platformCatalog', mode: 'read', permission: 'resource.view' },
      { operation: 'platformChange', mode: 'write', permission: { reportAccess: 'resource.reportAccess' } },
    ],
  }
  const app = await startServer(folder, 0, { postgres: { postgresUrl, tenant } },
    { adapters: { sites: { platform } } })
  t.after(() => app.close())
  const origin = await app.getUrl()
  const cookies = new Map()
  async function post(path, body, status = 200) {
    const result = await fetch(origin + path, {
      method: 'POST',
      headers: { origin, cookie: [...cookies.values()].join('; '),
        'content-type': 'application/json', 'x-bp-request': '1' },
      body: JSON.stringify(body),
    })
    assert.equal(result.status, status, path)
    const cookie = result.headers.get('set-cookie')?.split(';')[0]
    if (cookie) cookies.set(cookie.split('=')[0], cookie)
    return { data: await result.json(), traceId: result.headers.get('x-trace-id') }
  }
  if (iam) {
    execFileSync(process.execPath, ['apps/api/build/src/auth/identity-profile.js'], {
      env: { ...process.env, DATABASE_URL: postgresUrl, BP_TENANT: tenant },
      input: JSON.stringify([{ login: 'owner', name: '测试管理员', phone }]),
    })
    const access = new SiteAccess(store)
    assert.equal(await access.init('platform', phone), '已完成')
    await post('/iam/platform', { action: 'login', login: phone, password })
    const { data } = await post('/iam/platform', { action: 'session' })
    // Even a role with publish rights is limited by the host's action list.
    await access.provision('platform', data.me.account, data.version,
      ['resource.view', 'resource.publish', 'resource.reportAccess'])
  }
  await post('/auth/login', { login: 'owner', password })
  const path = '/api/platform/resources'
  const catalog = async () => (await post(path, {})).data.value
  const { revision, target } = await catalog()
  const allowed = { op: 'reportAccess', key: 'messages', target, access: 'summary',
    minimum: 2, revision, requestId: randomUUID() }
  for (const legacy of [true, false]) {
    const change = (input, status) => legacy
      ? post('/api', { op: 'platformChange', input }, status)
      : post(path + '/change', { input }, status)
    const denied = await change({ op: 'publish', key: 'payment', label: '款项', fields: {},
      required: [], sourceVersion: 0, revision: (await catalog()).revision, requestId: randomUUID() }, 403)
    assert.equal(denied.data.error, '未登记操作')
    assert.ok(denied.traceId)
    const history = await post('/api/events/history', { input: { traceId: denied.traceId } })
    assert.deepEqual(history.data.value.rows, [])
    assert.equal((await catalog()).revision, legacy ? revision : revision + 1)
    // Replaying an allowed command through the other route must not advance twice.
    assert.equal((await change(allowed, 200)).data.value, revision + 1)
  }
  assert.equal((await post('/api', { op: 'platformCatalog' })).data.value.revision, revision + 1)
})
