import test from 'node:test'
import assert from 'node:assert/strict'
import { createDecipheriv, randomBytes } from 'node:crypto'
import { createRequire } from 'node:module'
import { Accounts } from '../apps/api/build/src/auth/accounts.js'
import { installAccounts } from '../apps/api/build/src/auth/http.js'

const require = createRequire(new URL('../apps/api/package.json', import.meta.url))
const url = process.env.BP_ACCOUNT_TEST_URL
test('注册凭证、租户、事务、资料加密和新账号权限', { skip: !url }, async (t) => {
  const key = randomBytes(32)
  process.env.NODE_ENV = 'test'
  process.env.BP_REGISTER_MODE = 'fixed'
  process.env.BP_DOCUMENT_KEY = key.toString('base64')
  const pool = new (require('pg').Pool)({ connectionString: url })
  t.after(() => pool.end())
  const secret = () => randomBytes(20).toString('hex')
  const tenant = 'check' + secret().slice(0, 20)
  const phone = '13900000001',
    password = 'A!' + secret().slice(0, 4)
  async function start(id) {
    const store = new Accounts(url, id)
    await store.bootstrap('owner', secret())
    const server = require('fastify')()
    await installAccounts(server, store, async () => ({}))
    const origin = await server.listen({ host: '127.0.0.1', port: 0 })
    t.after(() => server.close())
    let cookie = ''
    return async (path, body, status = 200, source = origin) => {
      const r = await fetch(origin + '/auth/' + path, {
        method: body ? 'POST' : 'GET',
        headers: {
          origin: source,
          cookie,
          'X-BP-Request': '1',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(body),
      })
      if (status === null) {
        await r.text()
        return r.status
      }
      assert.equal(r.status, status, path)
      if (r.headers.has('set-cookie')) cookie = r.headers.get('set-cookie').split(';')[0]
      return r.json()
    }
  }
  const call = await start(tenant)
  const other = await start(tenant + 'b')
  const verify = { phone, code: '666666' }
  await call('register/verify', verify, 403, 'https://invalid.test')
  await call('register/send', { phone })
  await call('register/verify', { ...verify, code: '111111' }, 400)
  const { grant } = await call('register/verify', verify)
  const data = {
    phone,
    password,
    grant,
    name: '样例',
    kind: '护照',
    number: 'TEST00001',
    agreed: true,
    agreementVersion: 'test-v1',
  }
  for (const invalid of ['Ab123', 'Ab' + '1'.repeat(19), '123456', 'abcdef', 'ABCDEF', '!@#$%^', 'Ab 123', '中文Ab12', 'Ab123_']) {
    await call('register', { ...data, password: invalid }, 400)
  }
  for (const symbol of '!@#$%^&*') {
    await other('register', { ...data, password: '12345' + symbol }, 410)
  }
  await other('register', data, 410)
  await call('register', { ...data, phone: '13900000002' }, 410)
  await call('register', { ...data, agreed: false }, 400)
  await call('register', { ...data, agreementVersion: 'old' }, 400)
  await call('register', { ...data, kind: '居民身份证' }, 400)
  await call('register', { ...data, owner: true }, 400)
  const race = await Promise.all([call('register', data, null), call('register', data, null)])
  assert.deepEqual(race.sort(), [200, 410])
  await call('register', data, 410)
  const now = Date.now()
  t.mock.method(Date, 'now', () => now + 61_000)
  await call('register/send', { phone })
  const repeated = await call('register/verify', verify)
  await call('register', { ...data, ...repeated, password: 'aB' + secret().slice(0, 18) }, 409)
  const rows = async (sql) => (await pool.query(sql, [tenant])).rows
  assert.equal(
    (await rows('SELECT count(*)::int n FROM bp_auth.registration_grants WHERE tenant=$1'))[0].n,
    1,
  )
  await rows(
    "UPDATE bp_auth.registration_grants SET expires=now()-interval '1 minute' WHERE tenant=$1",
  )
  await call('register', { ...data, ...repeated }, 410)
  const [{ profile }] = await rows(
    'SELECT profile FROM bp_auth.registration_profiles WHERE tenant=$1',
  )
  const decipher = createDecipheriv('aes-256-gcm', key, profile.subarray(0, 12))
  decipher.setAAD(Buffer.from(JSON.stringify([tenant, phone, 'profile', 'v1'])))
  decipher.setAuthTag(profile.subarray(-16))
  assert.deepEqual(
    JSON.parse(
      Buffer.concat([decipher.update(profile.subarray(12, -16)), decipher.final()]).toString(),
    ),
    { name: data.name, kind: data.kind, number: data.number },
  )
  await call('me', undefined, 401)
  await call('login', { login: phone, password })
  assert.deepEqual(await call('me'), { login: phone, owner: false, roles: [], posts: [], ...(process.env.BP_SITE_IAM==='1'?{applications:[]}: {}) })
  await call('users', undefined, 403)
  await call('logout', {})
  await call('me', undefined, 401)
  await call('register/verify', verify, 400)
  await call('register/verify', verify, 400)
  await call('register/verify', verify, 429)
  const send = { action: 'send', phone, purpose: 'login' }
  const sms = { action: 'login', ...verify }
  const recover = { action: 'recover', ...verify, next: 'New123' }
  await call('personal', send, 403, 'https://invalid.test')
  await call('personal', { ...send, tenant }, 400)
  await call('personal', send)
  await call('personal', send, 429)
  await call('personal', recover, 400)
  await other('personal', sms, 400)
  await call('personal', { ...sms, code: '000000' }, 400)
  await call('personal', sms)
  await call('personal', sms, 400)
  assert.deepEqual((await call('me')).roles, [])
  await call('users', undefined, 403)

  const challenge = async () => {
    const { scan, digits, secret } = await call('personal', { action: 'start' })
    return {
      approve: { action: 'approve', scan, digits },
      poll: { action: 'poll', scan, secret },
    }
  }
  const first = await challenge()
  await other('personal', first.approve, 410)
  await call('personal', { ...first.poll, secret: first.poll.scan }, 410)
  assert.deepEqual(await call('personal', first.poll), { pending: true })
  await call('personal', { ...first.approve, digits: '0000' }, 410)
  await call('personal', first.poll, 410)
  const revoked = await challenge()
  await call('personal', revoked.approve)
  await call('logout', {})
  await call('personal', revoked.poll, 410)
  const qr = await challenge()
  await call('personal', qr.approve, 401)
  await call('login', { login: phone, password })
  await call('personal', qr.approve)
  await call('personal', qr.approve, 410)
  assert.deepEqual(await call('personal', qr.poll), { ok: true })
  await call('personal', qr.poll, 410)
  assert.deepEqual(await call('me'), { login: phone, owner: false, roles: [], posts: [], ...(process.env.BP_SITE_IAM==='1'?{applications:[]}: {}) })

  await call('personal', { ...send, purpose: 'recover' })
  await call('personal', { ...recover, next: '123456' }, 400)
  await call('personal', recover)
  await call('personal', recover, 400)
  await call('me', undefined, 401)
  await call('login', { login: phone, password }, 401)
  await call('login', { login: phone, password: recover.next })
  await call('logout', {})
  process.env.NODE_ENV = 'production'
  delete process.env.BP_REGISTER_MODE
  const live = await start('live' + secret().slice(0, 20))
  assert.deepEqual(await live('register/config', {}), await call('register/config', {}))
  await live('register/send', { phone })
  assert.ok((await live('register/verify', verify)).grant)
  await live('personal', send, 503)
  await live('personal', sms, 503)
  delete process.env.BP_DOCUMENT_KEY
  const closed = await start(tenant + 'c')
  assert.equal((await closed('register/config', {})).enabled, false)
  await closed('register/verify', verify, 403)
})
