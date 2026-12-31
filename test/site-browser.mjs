import { proxyIdentity } from './identity-proxy.mjs'
import { openService } from './site-designation.mjs'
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
  execFileSync(process.execPath, ['apps/api/build/src/auth/identity-profile.js'], {
    env: { ...process.env, DATABASE_URL: url, BP_TENANT: tenant },
    input: JSON.stringify([{ login: 'user', name: '接任者', phone: '13900001001' }]),
  })
  const iam = new SiteAccess(store, walkthrough)
  {
    const site = 'platform'
    await iam.init(site, '13900001001', 'demo')
    await openService(store, tenant, '13900001001', pw + 'x', 'demo')
    const { token } = await iam.run(site, '', { action: 'login', login: 'demo', password: pw + 'x' })
    const s = await iam.run(site, token, { action: 'session' })
    const rights = walkthrough[site].flatMap(m => Object.keys(m.actions).map(k => m.id + '.' + k))
    await iam.provision(site, s.me.account, s.version, rights)
    process.env.BP_SITE_DESIGNATORS = JSON.stringify([{ tenant, accountId: s.me.account, target: 'product' }])
    await iam.run(site, token, { action: 'logout' })
  }
  await installAccounts(app, store, async () => ({ people: [] }), undefined, walkthrough)
  const addr = await app.listen({ port: 0, host: '127.0.0.1' })
  browser = await chromium.launch({ executablePath: process.env.CHROME_PATH })
  const ctx = await browser.newContext()
  for (const site of ['platform', 'product']) {
    const page = await ctx.newPage()
    page.setDefaultTimeout(5000)
    page.on('pageerror', console.error)
    const prefix = site === 'product' ? '/work' : ''
    await proxyIdentity(page, addr, prefix)
    await page.goto(addr + prefix + '/iam/' + site)
    const click = async (name) => page.getByRole('button', { name, exact: true }).first().click()
    await page.locator('[autocomplete=username]').fill('DEMO')
    await page.locator('[type=password]').fill(pw + 'x')
    await click('登录')
    if (site === 'platform') {
      await click('服务前端管理')
      await click('指定管理员')
      await page.selectOption('#candidate', { index: 1 })
      await click('确定')
      await page.locator('dialog').getByText(/同人保存/).waitFor()
      const done = page.waitForResponse(response =>
        response.request().method() === 'POST' &&
        response.request().postDataJSON().action === 'frontend.designate')
      await click('确定')
      assert.equal((await (await done).json()).changed, false)
      await page.locator('dialog').waitFor({ state: 'hidden' })
      // Lose a committed response. The page must read back the target without replaying the write.
      const actions = []
      const intercept = async route => {
        const action = route.request().postDataJSON().action
        actions.push(action)
        if (action !== 'frontend.designate') return route.continue()
        const result = await route.fetch()
        assert.equal(result.status(), 200)
        assert.equal((await result.json()).changed, false)
        await route.abort('connectionclosed')
      }
      await click('指定管理员')
      await page.selectOption('#candidate', { index: 1 })
      await click('确定')
      await page.locator('dialog').getByText(/同人保存/).waitFor()
      await page.route(addr + '/iam/' + site, intercept)
      await click('确定')
      await page.getByText(/指定结果待核实/).waitFor()
      await page.unroute(addr + '/iam/' + site, intercept)
      assert.equal(actions.filter(action => action === 'frontend.designate').length, 1)
      assert.ok(actions.indexOf('session') > actions.indexOf('frontend.designate'))
      assert.ok(actions.indexOf('frontends') > actions.indexOf('session'))
    }
    await click('账号管理')
    if (site === 'product') {
      const admin = page.locator('tbody tr').filter({ hasText: '超级管理员' })
      await admin.getByText('查看').waitFor()
      assert.equal(await admin.locator('button').count(), 1)
    }
    await click('查看')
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
    if (site === 'product') {
      await page.getByLabel('角色名称').fill('管理负责人')
      await click('确定')
      await page.getByText('管理负责人', { exact: true }).waitFor()
      await click('添加角色')
    }
    await page.getByLabel('角色名称').fill('管理负责人')
    await click('确定')
    await page.getByText('角色名称已存在').waitFor()
    await page.getByLabel('角色名称').fill('运营维护')
    assert.deepEqual(await page.locator('nav button').allTextContents(), walkthrough[site].map(m => m.label))
    assert.deepEqual(
      (await page.locator('.group > label').allTextContents()).map((x) => x.trim()),
      walkthrough[site].map((m) => m.label),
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
    if (site === 'product') {
      await click('企业管理')
      await page.locator('article').waitFor()
      assert.ok((await page.locator('article button').allTextContents()).includes('审核'))
      await click('登录人：接任者')
      await click('退出登录')
      await page.locator('[autocomplete=username]').waitFor()
      continue
    }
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
    const id = 'settings'
    await toggle(id)
    await page.locator('[data-group="' + id + '"]').uncheck()
    await page.locator('[value="' + id + '.view"]').check()
    await click('确定')
    await page
      .locator('dialog')
      .getByText(/立即影响 1/)
      .waitFor()
    await click('确定')
    await page.getByText('操作成功，权限已更新', { exact: true }).waitFor()
    await click('系统设置')
    await page.locator('article').waitFor()
    assert.deepEqual(await page.locator('article button').allTextContents(), ['查看'])
    await click('登录人：接任者')
    await click('退出登录')
    await page.locator('[autocomplete=username]').waitFor()
    console.log(site, 'ok')
  }
} finally {
  await browser?.close()
  await app.close()
}
