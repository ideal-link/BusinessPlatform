import test from 'node:test'
import assert from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'
import { createRequire } from 'node:module'
import { Accounts } from '../apps/api/build/src/auth/accounts.js'
import { installAccounts } from '../apps/api/build/src/auth/http.js'
import { registrationSms } from '../apps/api/build/src/auth/registration/sms.js'

const require = createRequire(new URL('../apps/api/package.json', import.meta.url))
const url = process.env.BP_ACCOUNT_TEST_URL
const host = 'account.invalid'
const otherHost = 'product.invalid'
const origins = 'https://' + host + ',https://platform.invalid,https://' + otherHost
const terms = 'https://terms.invalid/v2'
const phone = '13900001112'

test('模拟注册短信须先获取，限制重发、有效期、重放和失败次数', async (t) => {
  let now = Date.now()
  t.mock.method(Date, 'now', () => now)
  const sms = registrationSms({ limitRegistration() {} })
  const send = () => sms.send('local', 'binding')
  const consume = () => sms.consume('binding', '666666')
  assert.throws(consume, { code: 400 })
  send()
  assert.throws(() => sms.consume('other', '666666'), { code: 400 })
  consume()
  assert.throws(consume, { code: 400 })
  now += 59_999
  assert.throws(send, { code: 429 })
  now++
  send()
  now += 300_000
  assert.throws(consume, { code: 400 })
  send()
  for (let i = 0; i < 5; i++)
    assert.throws(() => sms.consume('binding', '000000'), { code: 400 })
  assert.throws(consume, { code: 400 })
})

test('正式域名模拟注册、无外发、用途隔离、协议、租户及新账号权限', { skip: !url }, async (t) => {
  delete process.env.BP_REGISTER_MODE
  Object.assign(process.env, {
    NODE_ENV: 'production',
    BP_SITE_IAM: '1',
    BP_DOCUMENT_KEY: randomBytes(32).toString('base64'),
    BP_REGISTER_TERMS_URL: terms,
    BP_REGISTER_TERMS_VERSION: 'v2',
    // Stale gateway settings must not trigger an outbound request.
    BP_REGISTER_SMS_URL: 'https://sms.invalid/register',
    BP_REGISTER_SMS_TOKEN: randomUUID(),
  })
  const network = t.mock.method(globalThis, 'fetch', () => {
    throw Error('UNEXPECTED_NETWORK_CALL')
  })
  async function start() {
    const store = new Accounts(url, 'live' + randomBytes(10).toString('hex'))
    await store.bootstrap('owner', randomUUID())
    const server = require('fastify')()
    await installAccounts(server, store, async () => ({ people: [] }), origins)
    t.after(() => server.close())
    let cookie = ''
    async function request(path, payload, expected = 200, domain = host) {
      const res = await server.inject({
        method: payload ? 'POST' : 'GET',
        url: '/auth/' + path,
        headers: { host: domain, origin: 'https://' + domain, cookie, 'x-bp-request': '1' },
        payload,
      })
      assert.equal(res.statusCode, expected, path)
      if (res.headers['set-cookie']) cookie = res.headers['set-cookie'].split(';')[0]
      return res.json()
    }
    return { server, request }
  }
  const { server, request } = await start()
  const other = (await start()).request
  const config = await request('register/config', {})
  assert.equal(config.fixed, true)
  assert.equal(config.agreementUrl, terms)
  assert.equal(config.agreementVersion, 'v2')
  assert.ok(!JSON.stringify(config).includes(process.env.BP_REGISTER_SMS_TOKEN))
  await request('register/send', { phone }, 403, otherHost)
  await request('register/send', { phone, tenant: 'x' }, 400)
  const verification = { phone, code: '666666' }
  await request('register/verify', verification, 400)
  assert.deepEqual(await request('register/send', { phone }), { sent: true })
  assert.equal(network.mock.callCount(), 0)
  await request('register/send', { phone }, 429)
  await request('register/verify', { phone, code: '123456' }, 400)
  await other('register/verify', verification, 400)
  await request('personal', { action: 'login', ...verification }, 503)
  const { grant } = await request('register/verify', verification)
  await request('register/verify', verification, 400)
  const password = 'Az!' + randomBytes(7).toString('hex')
  const data = { grant, phone, password, name: '样例', kind: '护照', number: 'TEST001',
    agreed: true, agreementVersion: config.agreementVersion }
  await other('register', data, 410)
  await request('register', { ...data, agreementVersion: 'test-v1' }, 400)
  await request('register', data)
  await request('register', data, 410)
  for (const purpose of ['login', 'recover'])
    await request('personal', { action: 'send', phone, purpose }, 503)
  await request('personal', { action: 'recover', ...verification, next: 'Other123' }, 503)
  assert.equal(network.mock.callCount(), 0)
  network.mock.restore()
  await request('login', { login: phone, password })
  assert.deepEqual(await request('me'), {
    login: phone, owner: false, roles: [], posts: [], applications: [], origins: {
      enterprise: 'https://' + host, platform: 'https://platform.invalid', product: 'https://' + otherHost,
    },
  })

  if (process.env.CHROME_PATH) {
    const { chromium } = await import('playwright-core')
    const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH })
    t.after(() => browser.close())
    const page = await browser.newPage({ viewport: { width: 375, height: 760 } })
    page.setDefaultTimeout(5000)
    const base = await server.listen({ host: '127.0.0.1', port: 0 })
    await page.route('**/gongwuhou.png', (r) => r.abort())
    await page.goto(base + '/account')
    await page.click('#register')
    await page.waitForSelector('#send')
    await page.locator('header img').evaluate(img => img.decode())
    assert.match(await page.innerText('body'), /模拟发送/)
    assert.doesNotMatch(await page.innerText('body'), /测试环境|666666/)
    const mobile = '13900001113'
    await page.fill('#real', '注册样例')
    await page.fill('#phone', mobile)
    await page.click('#send')
    await page.getByText(/重新发送/).waitFor()
    assert.equal(await page.isDisabled('#send'), true)
    assert.equal(await page.evaluate(() => document.activeElement.id), 'code')
    await page.fill('#code', '666666')
    await page.fill('#pwd', password)
    await page.fill('#again', password)
    await page.click('#personal > button')
    await page.waitForSelector('#policy')
    assert.equal(await page.getAttribute('#policy', 'href'), terms)
    await page.selectOption('#kind', '护照')
    await page.fill('#number', 'TEST002')
    await page.check('#agree')
    await page.click('#extra .row button:last-child')
    await page.waitForSelector('#home')
    assert.equal(await page.innerText('#who'), mobile)
  }
})
