import test from 'node:test'
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { mkdtemp, rm, readdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { planFor, people } from './registry-fixture.mjs'
import { openAccountCommands } from '../apps/api/build/src/data/account-commands.js'
import { defineModel, field } from '../apps/api/build/src/data/schema.js'
import { Accounts, AccountError } from '../apps/api/build/src/auth/accounts.js'
import { createAuthority } from '../apps/api/build/src/auth/grants.js'
import { verifiedIdentity } from '../apps/api/build/src/auth/verified.js'
import { startServer } from '../apps/api/build/src/http/bootstrap.js'

const postgresUrl = process.env.BP_ACCOUNT_TEST_URL
assert.match(process.env.BP_ISOLATED_IAM_DATABASE ?? '', /^check_iam_[a-f0-9]{24}$/)
assert.equal(new URL(postgresUrl).pathname, '/' + process.env.BP_ISOLATED_IAM_DATABASE)
test('personal fixture: no post, registered actions only, session and site isolation', async t => {
  const tenant = 'check' + randomBytes(10).toString('hex')
  const folder = await mkdtemp(join(tmpdir(), 'personal-'))
  t.after(() => rm(folder, { recursive: true, force: true }))
  const store = new Accounts(postgresUrl, tenant)
  t.after(() => store.close())
  const secret = () => randomBytes(20).toString('hex')
  await store.bootstrap('owner', secret())
  let [admin] = await store.list()
  await store.setPassword(admin, secret())
  ;[admin] = await store.list()
  const login = 'person'
  const { temporaryPassword } = await store.manage(admin, 'create', login, 0, [], null, true)
  const authority = createAuthority()
  const actions = ['home', 'apply', 'receipt', 'history', 'copy', 'invitation', 'decide',
    'decision-receipt', 'messages', 'read', 'organizations', 'organization']
  const assets = (await readdir('apps/enterprise-web/dist/assets'))
    .filter(file => /\.(css|js)$/.test(file)).map(file => '/assets/' + file)
  assert.ok(assets.length)
  let seen, probe
  const portal = { authority, page: { assets }, actions: Object.fromEntries(actions.map(action =>
    [action, async (g, body) => {
      await authority.verify(g)
      seen = g
      assert.deepEqual(body, {})
      assert.equal(g.origin, 'person')
      assert.equal(g.site, 'https://work.test')
      assert.equal(g.purpose, action)
      if (action === 'apply' && probe) return probe(g)
      return { ok: true }
    }])) }
  const app = await startServer(folder, 0, { postgres: { postgresUrl, tenant } },
    { origin: 'https://work.test,https://platform.test,https://product.test', portal })
  t.after(() => app.close())
  const api = app.getHttpAdapter().getInstance()
  let cookie = ''
  async function request(url, status, payload, extra = {}) {
    const res = await api.inject({ url, method: payload ? 'POST' : 'GET', payload,
      headers: { host: 'work.test', origin: 'https://work.test', cookie,
        'x-bp-request': '1', ...extra } })
    assert.equal(res.statusCode, status, url + ' expected ' + status + ', got ' + res.statusCode)
    assert.equal(res.headers['cache-control'], 'no-store')
    if (res.headers['set-cookie']) cookie = res.headers['set-cookie'].split(';')[0]
    return res
  }
  const path = '/api/enterprise/onboarding/'
  await request(path + 'home', 401, {})
  await request('/?personal', 302)
  await request('/auth/login', 200, { login, password: temporaryPassword })
  await request('/?personal', 302)
  await request(path + 'home', 403, {})
  const password = secret()
  await request('/auth/password', 200, { old: temporaryPassword, next: password })
  await request('/auth/login', 200, { login, password })
  assert.equal((await request('/auth/me', 200)).json().personal, true)
  for (const asset of ['/?personal', '/?personal', ...assets]) await request(asset, 200)
  for (const bad of ['/', '/?personal=1', '/?personal&other', '/platform/?personal', '/product/?personal'])
    await request(bad, 302)
  await request('/api/workspace/state', 403, {})
  await request('/api', 403, { op: 'state', postId: 'manager' })
  await request(path + 'home', 403, {}, { origin: 'https://other.test' })
  await request(path + 'home', 403, {}, { 'x-bp-request': '0' })
  await request(path + 'home', 401, {}, { host: 'product.test', origin: 'https://product.test' })
  for (const key of ['actor', 'postId', 'accountId', 'grant', 'connection', 'tenantId', 'origin'])
    await request(path + 'home', 403, { nested: [{ [key]: 'fake' }] })
  await request(path + 'home/', 403, {})
  await request(path + 'home?x', 403, {})
  for (const action of actions) {
    const res = await request(path + action, 200, {})
    assert.equal(seen.trace, res.headers['x-trace-id'])
    await assert.rejects(authority.verify(seen), /GRANT_EXPIRED/)
  }
  // T03: log out while a real request holds an uncommitted registry write.
  const owner = 'enterprise.fixture'
  const marker = defineModel({
    name: 'marker', classification: { kind: 'private', reason: 'Session rollback probe' },
    versions: [{ version: 1, add: { handler: field.text() } }],
  })
  const plans = new Map()
  const peerEntered = Promise.withResolvers()
  const host = await openAccountCommands(owner, {
    tenant: tenant + '_shared', postgresUrl, mode: 'apply', models: [{ owner, model: marker, principal: 'handler' }],
  }, {
    verify: authority.verify,
    async now() { return Date.now() },
    async existing() { return 'free' },
    async authorize(g, key) {
      assert.equal(g.purpose, 'apply')
      if (key === 'peer') peerEntered.resolve()
      return { version: 'v1', plan: plans.get(g.id),
        rules: [{ model: marker, allow: (_op, _id, data) => data.handler === g.id }] }
    },
    async revalidate() { return true },
  })
  t.after(() => host.close())
  const started = Promise.withResolvers(), resume = Promise.withResolvers()
  let staged, firstAccount
  probe = g => host.commands.atomic(g, { requestId: 'logout', input: {} }, async tx => {
    firstAccount = g.id
    staged = await tx.model(marker).create({ handler: g.id })
    started.resolve()
    await resume.promise
    return { ok: true }
  })
  const inFlight = request(path + 'apply', 401, {})
  try {
    await Promise.race([started.promise, inFlight])
    assert.ok(staged)
    await request('/auth/logout', 200, {})
  } finally { resume.resolve() }
  await inFlight
  await request(path + 'apply', 401, {})
  await request('/auth/login', 200, { login, password })
  probe = async g => {
    assert.equal(g.id, firstAccount)
    await assert.rejects(host.commands.atomic(g, { requestId: 'check', input: {} },
      tx => tx.model(marker).get(staged)), /ROW_UNAVAILABLE/)
    return { ok: true }
  }
  await request(path + 'apply', 200, {})

  // T04: two independently authenticated HTTP sessions, one SDK writer.
  const peerLogin = 'peer', peerPassword = secret()
  await store.manage(admin, 'create', peerLogin, 0, [], null, true)
  const peer = (await store.list()).find(u => u.login === peerLogin)
  await store.setPassword(peer, peerPassword)
  const firstCookie = cookie
  await request('/auth/login', 200, { login: peerLogin, password: peerPassword })
  const peerCookie = cookie
  cookie = firstCookie
  const first = planFor('h')
  first.links[0].account = firstAccount
  first.links[1].account = peer.user_id
  plans.set(firstAccount, first)
  plans.set(peer.user_id, { ...planFor('j'), links: first.links, credit: first.credit.toUpperCase() })
  const reserved = Promise.withResolvers(), release = Promise.withResolvers()
  let creations = 0, conflicts = 0
  probe = async g => {
    const winner = g.id === firstAccount
    try {
      return await host.commands.atomic(g, { requestId: winner ? 'winner' : 'peer', input: {} }, async tx => {
        await tx.tenant.reserve()
        if (winner) {
          reserved.resolve()
          await release.promise
        }
        await tx.tenant.initialize()
        for (const p of people) await tx.tenant.link(p)
        await tx.tenant.authorize()
        creations++
        return { ok: true }
      })
    } catch (e) {
      if (!winner && e.message === 'TENANT_CONFLICT') {
        conflicts++
        throw new AccountError(409, '冲突')
      }
      throw e
    }
  }
  const primary = request(path + 'apply', 200, {})
  let competing
  try {
    await Promise.race([reserved.promise, primary])
    competing = request(path + 'apply', 409, {}, { cookie: peerCookie })
    await Promise.race([peerEntered.promise, competing])
  } finally { release.resolve() }
  await Promise.all([primary, competing])
  await request(path + 'apply', 200, {})
  assert.equal(creations, 1)
  assert.equal(conflicts, 1)
  t.diagnostic('T03 session revoked during write, T04 distinct authenticated sessions and one creation')
  probe = undefined
  await request('/auth/logout', 200, {})
  await request(path + 'home', 401, {})
  await request('/auth/login', 200, { login, password })
  const user = (await store.list()).find(u => u.login === login)
  await store.manage(admin, 'edit', login, user.revision, [], null, false)
  await request(path + 'home', 401, {})
})

test('grant lifecycle, job separation, identity continuity and quota', async () => {
  const log = []
  const authority = createAuthority({
    async authorize(g) { assert.notEqual(g.purpose, 'replay', 'DENIED') },
    async record(g, status) { log.push([g.purpose, status]) },
  })
  const ids = { traceId: 'trace', requestId: 'request' }
  await assert.rejects(authority.job(ids, { id: 'task', purpose: 'activation' }, async () => {}), /JOB_SCOPE/)
  await assert.rejects(authority.job(ids, { id: 'task', purpose: 'replay', target: 'r', generation: 1 },
    async () => {}), /DENIED/)
  assert.deepEqual(log.at(-1), ['replay', 'denied'])
  await authority.job(ids, { id: 'task', purpose: 'sweep' }, async g => {
    assert.equal(g.origin, 'system')
    await assert.rejects(authority.verify({ ...g }), /GRANT_EXPIRED/)
  })
  await authority.person(ids, 'site', 'self', 1, 'apply', async () => {}, async g => {
    await assert.rejects(verifiedIdentity(authority.verify).current(g), /IDENTITY_UNVERIFIABLE/)
    const profile = { account: 'other', name: 'fixture', phone: 'fixture', version: 'one',
      enabled: true, verified: true, evidence: 'reference' }
    let quota = 3, count = 0
    const provider = verifiedIdentity(authority.verify, {
      async current(id) { return { ...profile, account: id } },
      async consumeMatchQuota() { return quota-- > 0 },
      async exact() { return Array(count).fill(profile) },
    })
    const match = () => provider.exact(g, profile.name, profile.phone)
    assert.equal((await match()).kind, 'none')
    count = 2
    assert.equal((await match()).kind, 'multiple')
    count = 1
    const result = await match()
    assert.equal(result.same, false)
    await assert.rejects(match(), /MATCH_LIMIT/)
    profile.version = 'two'
    assert.equal(await provider.continuous([result.binding]), false)
  })
})
