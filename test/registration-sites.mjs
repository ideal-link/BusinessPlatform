import { chromium } from 'playwright-core'
import { randomBytes, randomInt } from 'node:crypto'
import assert from 'node:assert/strict'
import test from 'node:test'

// Run only against a disposable local fixture with two provisioned administrators.
const port = Number(process.env.BP_REGISTER_TEST_PORT)
const admin = process.env.BP_TEST_ADMIN
const secret = process.env.BP_TEST_PASSWORD
test('个人注册、双站独立开通、退出和撤权', { skip: !(port && admin && secret) }, async (t) => {
  const browser = await chromium.launch(
    process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : { channel: 'chrome' },
  )
  t.after(() => browser.close())
  const base = 'http://127.0.0.1:' + port
  const adminCtx = await browser.newContext()
  const userCtx = await browser.newContext()
  adminCtx.setDefaultTimeout(5000)
  userCtx.setDefaultTimeout(5000)
  const page = await userCtx.newPage()
  const phone = '138' + randomInt(10000000, 100000000)
  const password = 'A!' + randomBytes(7).toString('hex')
  const click = (p, name) => p.getByRole('button', { name, exact: true }).click()
  const login = async (p, id, pwd) => {
    await p.fill('[autocomplete=username]', id)
    await p.fill('[type=password]', pwd)
    await click(p, '登录')
  }
  await page.goto(base + '/register/')
  await page.fill('#real', '联调用户')
  await page.fill('#phone', phone)
  await page.click('#send')
  await page.getByText(/已模拟发送/).waitFor()
  await page.fill('#code', '666666')
  await page.fill('#pwd', password)
  await page.fill('#again', password)
  await page.click('#personal > button')
  await page.selectOption('#kind', '护照')
  await page.fill('#number', 'TEST00001')
  await page.check('#agree')
  await page.click('#extra .row button:last-child')
  await page.waitForSelector('#home')
  assert.equal(await page.innerText('#who'), phone)
  const entries = async (expected) => {
    await page.reload()
    await page.waitForSelector('#home')
    assert.deepEqual(
      await page.locator('#portals a').evaluateAll((links) => links.map((a) => a.pathname)),
      expected,
    )
  }
  await entries([])
  const sites = []
  for (const site of ['platform', 'product']) {
    const user = await userCtx.newPage()
    const manager = await adminCtx.newPage()
    const path = base + '/iam/' + site
    await user.goto(path)
    await login(user, phone, password)
    await user.getByText(/当前后台无有效访问权限/).waitFor()
    assert.equal(await user.locator('.login form').count(), 0)
    await click(user, '切换账号')
    assert.equal(await user.inputValue('[autocomplete=username]'), '')
    assert.equal(await user.inputValue('[autocomplete=current-password]'), '')
    await manager.goto(path)
    await login(manager, admin, secret)
    await click(manager, '角色管理')
    await click(manager, '添加角色')
    const role = '查看' + randomBytes(3).toString('hex')
    await manager.getByLabel('角色名称').fill(role)
    await manager
      .locator('.group')
      .filter({ has: manager.locator('[data-group="account"]') })
      .locator('button')
      .click()
    await manager.check('[value="account.view"]')
    await click(manager, '确定')
    await manager.getByText(role, { exact: true }).waitFor()
    await click(manager, '账号管理')
    await click(manager, '添加账号')
    const search = async (term) => {
      await manager.fill('#lookup', term)
      await manager.click('#lookupButton')
      await manager.waitForSelector('#lookupButton:enabled')
    }
    await manager.waitForSelector('#user')
    if (await manager.isEnabled('#nextUser')) {
      await manager.click('#nextUser')
      await manager.getByText('第 2 页', { exact: true }).waitFor()
      await manager.click('#prevUser')
      await manager.getByText('第 1 页', { exact: true }).waitFor()
    }
    await search(site === 'platform' ? '联调' : phone)
    await manager.selectOption('#user', { label: '联调用户　' + phone })
    await manager.selectOption('#role', { label: role + '（启用）' })
    await click(manager, '确定')
    const row = manager.locator('tbody tr').filter({ hasText: phone })
    await row.waitFor()
    const initial = manager.locator('tbody tr').filter({ hasText: admin })
    const badge = site === 'product' ? '超级管理员' : '初始管理员'
    await initial.getByText(badge, { exact: true }).waitFor()
    assert.equal(await row.getByText(badge, { exact: true }).count(), 0)
    await click(initial, '查看')
    const detail = manager.locator('dialog')
    await detail.getByText(badge, { exact: true }).waitFor()
    assert.match(
      await detail.innerText(),
      site === 'product' ? /无需角色，拥有本站全部/ : /权限由当前角色决定/,
    )
    await click(detail, '关闭')
    await click(row, '查看')
    await detail.getByText(/联调用户/).waitFor()
    assert.doesNotMatch(await detail.innerText(), /初始管理员|超级管理员/)
    await click(detail, '关闭')
    await click(manager, '添加账号')
    await manager.waitForSelector('#user')
    await search(phone)
    assert.ok(!(await manager.innerText('#user')).includes(phone))
    await click(manager, '取消')
    await login(user, phone, password)
    await user.locator('tbody tr').filter({ hasText: phone }).waitFor()
    assert.equal(await user.getByText('添加账号').count(), 0)
    sites.push({ user, manager, row })
    await entries(sites.length === 1 ? ['/platform/'] : ['/platform/', '/product/'])
  }
  await click(sites[0].user, '登录人：联调用户')
  await click(sites[0].user, '退出登录')
  await sites[0].user.waitForSelector('.login form')
  await sites[1].user.reload()
  await sites[1].user.waitForSelector('table')
  await entries(['/platform/', '/product/'])
  for (const { manager, row } of sites) {
    await click(row, '删除')
    await click(manager, '确定')
    await row.waitFor({ state: 'detached' })
    await entries(manager === sites[0].manager ? ['/product/'] : [])
  }
  await sites[1].user.reload()
  await sites[1].user.waitForSelector('.login form')
  await page.reload()
  await page.waitForSelector('#home')
  assert.equal(await page.innerText('#who'), phone)
})
