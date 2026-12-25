import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { Accounts } from '../src/auth/accounts.ts'
import { startServer } from '../src/http/bootstrap.ts'

// Requires an isolated, disposable cluster with the account schema installed.
const url = process.env.BP_ACCOUNT_TEST_URL
test('三域单点登录、站点隔离、初始改密、本人岗位、撤权与退出', { skip: !url }, async (t) => {
  const tenant = 'check' + randomBytes(10).toString('hex')
  const folder = await mkdtemp(join(tmpdir(), 'bp-account-'))
  t.after(() => rm(folder, { recursive: true, force: true }))
  const owner = new Accounts(url!, tenant)
  const secret = () => randomBytes(24).toString('hex')
  const first = secret(),
    next = secret()
  try {
    await owner.bootstrap('owner', first)
  } finally {
    await owner.close()
  }
  const app = await startServer(
    folder,
    0,
    { postgres: { postgresUrl: url!, tenant } },
    { origin: 'https://work.test,https://platform.test,https://product.test' },
  )
  t.after(() => app.close())
  const base = await app.getUrl()
  const client = () => {
    let cookie = ''
    return async (path: string, status: number, body?: object, origin = base) => {
      const response = await fetch(base + path, {
        redirect: 'manual',
        method: body ? 'POST' : 'GET',
        headers: { cookie, origin, 'X-BP-Request': '1', 'Content-Type': 'application/json' },
        body: body ? JSON.stringify(body) : undefined,
      })
      const set = response.headers.get('set-cookie')
      if (set) {
        assert.match(set, /HttpOnly/)
        assert.match(set, /SameSite=Lax/)
        cookie = set.split(';')[0]
      }
      const data = await response.text()
      assert.equal(response.status, status, path)
      return data && response.headers.get('content-type')?.includes('json') ? JSON.parse(data) : {}
    }
  }
  const a = client(),
    b = client(),
    c = client()
  await a('/api', 401, { actor: 'admin', op: 'state' })
  await a('/auth/login', 403, {}, 'https://other.test')
  await a('/auth/login', 200, { login: 'owner', password: first })
  await a('/api/workspace/state', 403, {})
  await a('/auth/password', 200, { old: first, next })
  await a('/auth/me', 401)
  await a('/auth/login', 200, { login: 'owner', password: next })
  for (const path of ['/', '/platform/', '/product/']) await a(path, 200)
  for (const path of ['/api/platform/resources', '/api/product/resources', '/api/workspace/state'])
    await a(path, 200, {})
  // Bind each return ticket to the initiating browser and destination.
  const api = app.getHttpAdapter().getInstance()
  async function visit(host: string, path: string, cookie = '', body?: object) {
    return api.inject({
      url: path,
      method: body ? 'POST' : 'GET',
      headers: {
        host,
        cookie,
        origin: 'https://' + host,
        'x-bp-request': '1',
        ...(body ? { 'content-type': 'application/json' } : {}),
      },
      payload: body,
    })
  }
  const hub = 'work.test'
  const signed = await visit(hub, '/auth/login', '', { login: 'owner', password: next })
  assert.equal(signed.statusCode, 200)
  const central = String(signed.headers['set-cookie']).split(';')[0]
  const sessions: string[] = []
  for (const target of ['platform', 'product']) {
    const host = target + '.test'
    const start = await visit(host, '/' + target + '/')
    assert.equal(start.statusCode, 302)
    const flow = String(start.headers['set-cookie']).split(';')[0]
    const auth = new URL(start.headers.location!)
    assert.equal(auth.host, hub)
    const path = auth.pathname + auth.search
    assert.match((await visit(hub, path)).headers.location!, /^\/account\?target=/)
    const permit = await visit(hub, path, central)
    const back = new URL(permit.headers.location!)
    assert.equal(back.host, host)
    const callback = back.pathname + back.search
    assert.equal((await visit(host, callback)).headers['set-cookie'], undefined)
    const result = await visit(host, callback, flow)
    assert.equal(result.headers.location!, '/' + target + '/')
    assert.match(String(result.headers['set-cookie']), /; Secure/)
    const local = String(result.headers['set-cookie']).split(';')[0]
    assert.notEqual(central, local)
    sessions.push(local)
    assert.equal((await visit(host, callback, flow)).headers['set-cookie'], undefined)
    assert.equal((await visit(host, '/' + target + '/', local)).statusCode, 200)
    assert.equal((await visit(host, '/auth/me', central)).statusCode, 401)
    assert.equal((await visit(host, '/api/' + target + '/resources', local, {})).statusCode, 200)
    assert.equal((await visit(host, '/api/workspace/state', local, {})).statusCode, 403)
    assert.equal((await visit(host, '/api', local, { op: 'state' })).statusCode, 403)
    assert.equal((await visit(host, '/auth/users', local)).statusCode, 403)
  }
  assert.equal((await visit('product.test', '/auth/me', sessions[0])).statusCode, 401)
  assert.equal((await visit(hub, '/auth/logout', central, {})).statusCode, 200)
  assert.equal((await visit('platform.test', '/auth/me', sessions[0])).statusCode, 401)
  const login = 'employee'
  const { temporaryPassword } = await a('/auth/users', 200, {
    action: 'create',
    login,
    employee: 'lin',
  })
  await b('/auth/login', 200, { login, password: temporaryPassword })
  const password = secret()
  await b('/auth/password', 200, { old: temporaryPassword, next: password })
  await b('/auth/login', 200, { login, password })
  await b('/auth/users', 403)
  await b('/platform/', 302)
  await b('/api/platform/resources', 403, {})
  await b('/api', 403, { actor: 'admin', op: 'state' })
  await b('/api/workspace/state', 403, {})
  await b('/api/workspace/state', 400, { postId: 'manager' })
  const state = await b('/api', 200, { op: 'state', postId: 'buyer' })
  assert.equal(state.value.actors[0].id, 'lin/buyer')
  assert.equal(state.value.config, undefined)
  await b('/api/query/report', 400, {
    postId: 'buyer',
    input: { arrayId: 'arr_arrival', group: 'note' },
  })
  await c('/auth/login', 200, { login, password })
  await b('/auth/logout', 200, {})
  await b('/auth/me', 401)
  await a('/auth/users', 200, { action: 'edit', login, revision: 2, enabled: false })
  await c('/auth/me', 401)
  await b('/auth/login', 401, { login, password })
})
