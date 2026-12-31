import assert from 'node:assert/strict'
import { randomBytes, randomInt } from 'node:crypto'
import test from 'node:test'
import { chromium } from 'playwright-core'

// Same disposable fixture as registration-sites.mjs. Drop responses only
// after a successful request, so the database and browser disagree.
const port = Number(process.env.BP_REGISTER_TEST_PORT)
const base = 'http://127.0.0.1:' + port
const admin = process.env.BP_TEST_ADMIN
const secret = process.env.BP_TEST_PASSWORD
async function open(t) {
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH })
  const page = await browser.newPage()
  const errors = []
  page.on('pageerror', (err) => errors.push(err.name))
  t.after(async () => {
    await browser.close()
    assert.deepEqual(errors, [])
  })
  page.setDefaultTimeout(6000)
  return page
}
async function loseResponse(route) {
  const result = await route.fetch()
  assert.equal(result.status(), 200)
  await route.abort('connectionclosed')
}
test('账号中心兼容新旧个人入口标记及两个后台的独立权限', { skip: !port }, async (t) => {
  const p = await open(t)
  for (const personal of [undefined, false, 'true', true]) {
    await p.route('**/auth/me', (route) => route.fulfill({
      json: { login: 'fixture', applications: ['platform', 'product'], roles: [], posts: [], personal },
    }), { times: 1 })
    await p.goto(base + '/account')
    await p.waitForSelector('#home')
    assert.deepEqual(await p.locator('#portals a').allTextContents(), [
      '共效社管理后台', '公悟侯管理后台', ...(personal === true ? ['个人中心'] : []),
    ])
    assert.equal((await p.innerText('#roles')).includes('个人中心'), personal === true)
    if (personal === true)
      assert.equal(await p.locator('#portals a').last().getAttribute('href'), '/?personal')
  }
})

test('个人首屏、注册配置重试和写入响应丢失', { skip: !port }, async (t) => {
  const p = await open(t)
  const once = { times: 1 }
  await p.route('**/auth/me', (r) => r.fulfill({ status: 502, body: '<html>Bad Gateway</html>' }), once)
  await p.goto(base + '/account')
  await p.context().setOffline(true)
  await p.click('#retryAccount')
  await p.waitForSelector('#retryAccount:enabled')
  assert.match(await p.innerText('#notice'), /暂时不可用/)
  await p.context().setOffline(false)
  await p.waitForSelector('#register')
  await p.route('**/auth/register/config', (r) => r.abort(), once)
  await p.reload()
  await p.click('#retrySignup')
  await p.waitForSelector('#register')
  await p.route('**/auth/register/config', (r) => r.abort(), once)
  await p.click('#register')
  await p.click('#retryConfig')
  const phone = '139' + randomInt(10000000, 100000000)
  const password = 'Az1!' + randomBytes(5).toString('hex')
  await p.fill('#real', '断线测试')
  await p.fill('#phone', phone)
  await p.click('#send')
  await p.getByText(/已模拟发送/).waitFor()
  await p.fill('#code', '666666')
  await p.fill('#pwd', password)
  await p.fill('#again', password)
  await p.click('#personal > button')
  await p.selectOption('#kind', '护照')
  await p.fill('#number', 'TEST00001')
  await p.check('#agree')
  await p.route('**/auth/register', loseResponse, once)
  await p.click('#extra .row button:last-child')
  await p.getByText('注册结果待确认').waitFor()
  assert.ok(await p.isHidden('#extra'))
  assert.equal(await p.inputValue('#number'), '')
  await p.click('#enter')
  const login = async (pass) => {
    await p.fill('#identity', phone)
    await p.fill('#pass', pass)
    await p.click('#enterAccount')
    await p.waitForSelector('#home')
    assert.equal(await p.innerText('#who'), phone)
  }
  await login(password)
  await p.click('#logout')
  await p.click('#forgot')
  await p.fill('#identity', phone)
  await p.click('#sendCode')
  await p.getByText(/秒后重发/).waitFor()
  await p.fill('#smsCode', '666666')
  const next = password + 'x'
  await p.fill('#newPass', next)
  await p.fill('#againPass', next)
  await p.route('**/auth/personal', loseResponse, once)
  await p.click('#enterAccount')
  await p.getByText(/无法确认重置结果/).waitFor()
  await login(next)
})

test('后台保存后丢包、停止等待、慢网撤权及退出复核', { skip: !(port && admin && secret), timeout: 30000 }, async (t) => {
  const p = await open(t)
  const url = base + '/iam/platform'
  await p.goto(url + '#role')
  await p.fill('[autocomplete=username]', admin)
  await p.fill('[type=password]', secret)
  await p.click('.login .primary')
  const add = async () => {
    const name = '复测' + randomBytes(5).toString('hex')
    await p.click('[data-action=add]')
    await p.fill('#rn', name)
    return name
  }
  const name = await add()
  let creates = 0
  const loseCreate = async (route) => {
    if (route.request().postDataJSON().action !== 'role.create') return route.continue()
    creates++
    await loseResponse(route)
  }
  await p.route(url, loseCreate)
  await p.click('dialog .primary')
  await p.getByText(name, { exact: true }).waitFor()
  assert.ok(await p.isHidden('dialog'))
  assert.equal(creates, 1)
  await p.unroute(url, loseCreate)

  const hold = async (action) => {
    const { promise, resolve } = Promise.withResolvers()
    const handler = (route) => {
      if (route.request().postDataJSON().action !== action) return route.continue()
      resolve(route)
    }
    await p.route(url, handler)
    return { promise, clear: () => p.unroute(url, handler) }
  }
  const pending = await hold('role.create')
  const draft = await add()
  await p.click('dialog .primary')
  const write = await pending.promise
  await p.getByText('停止等待').click()
  await p.getByText(/尚未变化/).waitFor()
  assert.equal(await p.inputValue('#rn'), draft)
  await write.abort().catch(() => {})
  await pending.clear()
  await p.getByText('取消', { exact: true }).click()

  const check = await hold('session')
  await p.evaluate(() => {
    document.dispatchEvent(new Event('visibilitychange'))
    document.dispatchEvent(new Event('visibilitychange'))
  })
  const session = await check.promise
  await session.fulfill({ status: 401, json: { error: '登录已过期，请重新登录' } })
  await p.waitForSelector('.login form')
  assert.ok(await p.isHidden('table'))
  await check.clear()
  await p.reload()
  await p.click('[data-action=profile]')
  await p.route(url, (r) => r.request().postDataJSON().action === 'logout'
    ? loseResponse(r) : r.continue())
  await p.click('[data-action=logout]')
  await p.getByText('已退出当前后台').waitFor()
  assert.ok(await p.isHidden('table'))
})
