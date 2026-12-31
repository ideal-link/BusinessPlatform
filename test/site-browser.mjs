import { walkthrough } from './site-menus.mjs'
import { createRequire } from 'node:module'
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { chromium } from 'playwright-core'
import { Accounts } from '../apps/api/build/src/auth/accounts.js'
import { SiteAccess } from '../apps/api/build/src/auth/iam.js'
import { installAccounts } from '../apps/api/build/src/auth/http.js'
import assert from 'node:assert/strict'
// Use an isolated database provisioned by site-postgres.mjs.
const url = process.env.BP_ACCOUNT_TEST_URL
assert.ok(url, 'BP_ACCOUNT_TEST_URL_REQUIRED')
process.env.BP_SITE_IAM = '1'
const tenant = randomUUID()
const store = new Accounts(url, tenant)
const app = createRequire(new URL('../apps/api/package.json', import.meta.url))('fastify')()
let browser
try {
  const pw = randomUUID()
  await store.bootstrap('user', pw)
  await store.changePassword((await store.list())[0], pw, pw + 'x')
  const { temporaryPassword } = await store.manage(
    (await store.list())[0],
    'create',
    'second',
    0,
    [],
    null,
    true,
  )
  await store.changePassword(
    (await store.list()).find((u) => u.login === 'second'),
    temporaryPassword,
    pw + 'x',
  )
  execFileSync(process.execPath, ['apps/api/build/src/auth/identity-profile.js'], {
    env: { ...process.env, DATABASE_URL: url, BP_TENANT: tenant },
    input: JSON.stringify([
      { login: 'user', name: '接任者', phone: '13900001001' },
      { login: 'second', name: '新负责人', phone: '13900001002' },
    ]),
  })
  const iam = new SiteAccess(store, walkthrough)
  await iam.init('platform', '13900001001', 'demo')
  const { token } = await iam.run('platform', '', {
    action: 'login',
    login: 'demo',
    password: pw + 'x',
  })
  const { me, version } = await iam.run('platform', token, { action: 'session' })
  await iam.provision(me.account, version, ['frontend.view', 'frontend.edit'])
  await iam.run('platform', token, { action: 'logout' })
  process.env.BP_SITE_DESIGNATORS = JSON.stringify([
    { tenant, accountId: me.account, target: 'product' },
  ])
  await installAccounts(app, store, async () => ({ people: [] }), undefined, walkthrough)
  const addr = await app.listen({ port: 0, host: '127.0.0.1' })
  browser = await chromium.launch({ executablePath: process.env.CHROME_PATH })
  const ctx = await browser.newContext()
  let platform
  for (const site of ['platform', 'product']) {
    const page = await ctx.newPage()
    page.setDefaultTimeout(5000)
    page.on('pageerror', console.error)
    // Also exercise a reverse proxy mounted below the origin root.
    const prefix = '/preview/run/3988'
    const paths = new Set()
    await page.route(addr + prefix + '/**', (route) => {
      const path = new URL(route.request().url()).pathname.slice(prefix.length)
      paths.add(route.request().method() + ' ' + path)
      return route.continue({ url: addr + path })
    })
    await page.route('**/gongwuhou.png', (route) => route.abort())
    await page.goto(addr + prefix + '/iam/' + site)
    const click = async (name) => page.getByRole('button', { name, exact: true }).first().click()
    const brand = site === 'platform' ? '共效社' : '公悟侯'
    await page.getByRole('heading', { name: brand + '管理后台' }).waitFor()
    assert.equal(await page.title(), brand + '管理后台登录')
    await page.getByRole('img', { name: brand }).waitFor()
    assert.deepEqual([...paths].filter((p) => p.endsWith('.css') && p.startsWith('GET /iam-')), [
      'GET /iam-' + site + '.css',
    ])
    assert.equal(
      await page.locator('.login-page').evaluate((el) => getComputedStyle(el).getPropertyValue('--accent').trim()),
      site === 'platform' ? '#079e90' : '#4d7bf6',
    )
    assert.equal(await page.locator('#site-brand').getAttribute('data-site'), site)
    if (site === 'product') {
      const mark = page.locator('img.brand')
      await mark.evaluate((img) => img.decode())
      assert.equal(await mark.evaluate((img) => img.naturalWidth), 129)
    }
    assert.equal(await page.locator('.login').evaluate((x) => x.offsetWidth), 500)
    await page.setViewportSize({ width: 375, height: 667 })
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
    assert.ok(await page.locator('.login .primary').evaluate((x) => x.getBoundingClientRect().bottom <= innerHeight))
    await click('显示密码')
    assert.equal(await page.locator('#login-secret').getAttribute('type'), 'text')
    await click('隐藏密码')
    await page.setViewportSize({ width: 1280, height: 720 })
    await page.locator('[autocomplete=username]').fill('DEMO')
    await page.locator('[type=password]').fill(pw + 'x')
    await click('登录')
    if (site === 'product') {
      await click('账号管理')
      await page.locator('tbody td:nth-child(4) .super-admin').waitFor()
      assert.deepEqual(await page.locator('tbody button').allTextContents(), ['查看'])
      assert.match(await page.locator('tbody').innerText(), /共效社/)
    }
    await click('查看')
    for (const path of ['GET /iam-city.svg', 'GET /iam-wave.svg', 'POST /iam/' + site])
      assert.ok(paths.has(path), path)
    await page
      .locator('dialog')
      .getByText(/创建时间/)
      .waitFor()
    await click('关闭')
    await click('角色管理')
    await click('添加角色')
    assert.deepEqual(
      await page
        .locator('dialog .row')
        .evaluateAll((rows) =>
          rows.map((x) => x.childNodes[x.firstChild.nodeName === 'B' ? 1 : 0].textContent),
        ),
      ['角色：', '权限：', '描述：'],
    )
    assert.equal(await page.locator('dialog').evaluate((el) => el.offsetWidth), 478)
    await page.getByLabel('角色名称').fill('字'.repeat(31))
    assert.ok(await page.locator('dialog .primary').isDisabled())
    if (site === 'platform') {
      await page.getByLabel('角色名称').fill('管理负责人')
      await click('确定')
      await page.getByText('角色名称已存在').waitFor()
    }
    await page.getByLabel('角色名称').fill('运营维护')
    assert.deepEqual(
      await page.locator('nav button').allTextContents(),
      walkthrough[site].filter((m) => m.id !== 'settings').map((m) => m.label),
    )
    assert.deepEqual(
      (await page.locator('.group > label').allTextContents()).map((x) => x.trim()),
      walkthrough[site].filter((m) => m.id !== 'settings').map((m) => m.label),
    )
    assert.equal(await page.locator('.sub:visible').count(), 0)
    const group = (id) =>
      page.locator('.group').filter({ has: page.locator('[data-group="' + id + '"]') })
    const toggle = (id) => group(id).locator('button').click()
    await toggle('account')
    assert.ok(await group('account').locator('.sub').isVisible())
    await toggle('account')
    assert.ok(await group('account').locator('.sub').isHidden())
    await toggle('account')
    if (site === 'product') {
      await toggle('company')
      await page.locator('[value="company.review"]').check()
      assert.ok(await page.locator('[value="company.view"]').isChecked())
      assert.ok(await page.locator('[data-group="company"]').evaluate((x) => x.indeterminate))
      await page.locator('[value="company.view"]').uncheck()
      assert.equal(await group('company').locator('input:checked').count(), 0)
    }
    await page.locator('[data-group="role"]').check()
    assert.equal(await group('role').locator('.sub input:checked').count(), 3)
    await page.locator('[data-group="role"]').uncheck()
    await page.locator('[value="account.edit"]').check()
    assert.ok(await page.locator('[value="account.view"]').isChecked())
    await click('确定')
    await page.getByText('运营维护', { exact: true }).waitFor()
    await click('查看权限')
    await page
      .locator('dialog')
      .getByText(/账号管理　查看、编辑/)
      .waitFor()
    await page.keyboard.press('Escape')
    if (site === 'platform') {
      const owner = page.locator('tbody tr').filter({ hasText: '管理负责人' })
      await owner.getByRole('button', { name: '删除' }).click()
      await click('确定')
      await page
        .locator('dialog')
        .getByText(/请至少保留/)
        .waitFor()
      await click('取消')
      await owner.getByRole('button', { name: '编辑' }).click()
      await page.getByLabel('角色名称').fill('运营维护')
      await click('确定')
      await click('确定')
      await page.locator('dialog').getByText('角色名称已存在').waitFor()
      assert.equal(await page.getByLabel('角色名称').inputValue(), '运营维护')
      await page.getByLabel('角色名称').fill('管理负责人')
      await toggle('frontend')
      assert.ok(await page.locator('[value="frontend.edit"]').isChecked())
      assert.equal(await page.locator('[data-group="settings"]').count(), 0)
      await click('确定')
      await page
        .locator('dialog')
        .getByText(/立即影响 1/)
        .waitFor()
      await click('确定')
      await page.getByRole('status').filter({ hasText: '保存成功' }).waitFor()
      await click('服务前端管理')
      await click('开通')
      await page.getByRole('dialog', { name: '开通服务前端' }).waitFor()
      await page.selectOption('#user', { index: 1 })
      await page.fill('#alias', 'demo')
      await click('确定')
      await page
        .locator('dialog')
        .getByText(/公悟侯.*接任者/)
        .waitFor()
      await click('确定')
      await page.locator('tbody').getByText('已开通').waitFor()
      platform = page
      continue
    }
    await click('企业管理')
    await page.locator('article').waitFor()
    assert.deepEqual(await page.locator('article button').allTextContents(), [
      '查看',
      '编辑',
      '删除',
      '审核',
    ])
    for (const confirm of ['取消', '确定']) {
      await platform.click('[data-action=designate]')
      await platform.getByRole('dialog', { name: '编辑服务前端' }).waitFor()
      await platform.selectOption('#user', { index: 2 })
      await platform.click('dialog .primary')
      await platform
        .locator('dialog')
        .getByText(/公悟侯.*接任者.*失效.*新负责人/)
        .waitFor()
      await platform.getByRole('button', { name: confirm, exact: true }).click()
      await platform.locator('dialog').waitFor({ state: 'hidden' })
      if (confirm === '取消') assert.match(await platform.locator('tbody').innerText(), /接任者/)
    }
    await platform
      .locator('tbody')
      .getByText(/新负责人/)
      .waitFor()
    await page.reload()
    await page.locator('[autocomplete=username]').waitFor()
    await platform.getByRole('button', { name: '登录人：接任者' }).click()
    await platform.getByRole('button', { name: '退出登录' }).click()
    await platform.locator('[autocomplete=username]').waitFor()
    console.log(site, 'ok')
  }
} finally {
  await browser?.close()
  await app.close()
}
