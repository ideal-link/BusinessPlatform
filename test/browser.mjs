import { chromium } from 'playwright-core'
import { mkdtemp, rm, mkdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { once } from 'node:events'
import test from 'node:test'
import assert from 'node:assert/strict'

// Each run starts its own server and SDK store. Never write fixtures into a user's demo.
test('业务人员从零配出仓库盘点，并按权限回查和统计', { timeout: 90000 }, async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'gwy-ui-'))
  const proc = spawn(process.execPath, ['apps/api/build/src/server.js'], {
    env: { ...process.env, PORT: '0', DATA_DIR: dir },
    stdio: ['ignore', 'pipe', 'inherit'],
  })
  const stopped = once(proc, 'exit')
  t.after(async () => {
    proc.kill('SIGTERM')
    await stopped
    await rm(dir, { recursive: true, force: true })
  })
  let url
  for await (const line of createInterface({ input: proc.stdout })) {
    if (line.startsWith('公务云业务平台  ')) {
      url = line.split('  ')[1]
      break
    }
  }
  proc.stdout.resume()
  assert.ok(url, '启动失败')
  const browser = await chromium.launch(
    process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : { channel: 'chrome' },
  )
  t.after(() => browser.close())
  const capture = async (name) => {
    if (!process.env.SCREENSHOTS) return
    await page.locator('.toast').waitFor({ state: 'hidden' })
    await mkdir('test-results', { recursive: true })
    await page.screenshot({ path: 'test-results/' + name + '.png' })
  }
  const page = await browser.newPage({ viewport: { width: 1366, height: 850 } })
  page.setDefaultTimeout(12000)
  const errors = []
  page.on('pageerror', (e) => {
    errors.push(String(e))
    console.log(e)
  })
  page.on('response', (r) => {
    if (r.status() >= 400) errors.push(r.status() + ' ' + r.url())
  })
  const button = (name) => page.getByRole('button', { name, exact: true }).first()
  const click = async (name) => button(name).click()
  const choose = async (name, label) => {
    const select = page.getByLabel(name, { exact: true })
    await select.selectOption({ label })
    if (name === '切换演示身份') {
      await page.locator('main[aria-busy="false"]').waitFor()
      assert.equal(await select.locator('option:checked').textContent(), label)
    }
  }
  const confirm = async () => {
    await page.locator('form').getByText('预览变更').click()
    await click('确认发布')
    await page.locator('.overlay').first().waitFor({ state: 'hidden' })
  }
  const fill = async (text) => page.locator('.modal input[name=name]').fill(text)
  try {
    await page.goto(url)
    await page.getByText('岗位详情').waitFor()
    await capture('organization')
    await click('新增部门')
    await choose('上级组织', '理想建设集团')
    await fill('采购部')
    await confirm()
    await click('新增岗位')
    await fill('采购员')
    await confirm()
    await click('任职')
    await fill('陆可')
    await confirm()
    await page.locator('.inspector').getByText('陆可', { exact: false }).waitFor()
    console.log('1 新建部门、岗位和任职完成')
    await click('变更记录')
    await page.locator('summary').filter({ hasText: '陆可' }).first().waitFor()
    await capture('timeline')
    await click('关闭')
    await click('数组与数元')
    await click('新建数组')
    await page.getByPlaceholder('例如 设备检查').fill('仓库盘点')
    await choose('责任岗位', '采购员')
    await page.getByLabel('数元名称0').fill('盘点件数')
    await choose('数元类型0', '正整数')
    await page.getByLabel('限制或单位0').fill('件')
    await page.getByLabel('必填0').check()
    await click('添加数元')
    await page.getByLabel('数元名称1').fill('库存单号')
    await click('添加数元')
    await page.getByLabel('数元名称2').fill('清点人员')
    await choose('数元类型2', '人员引用')
    await capture('array')
    await confirm()
    await page.locator('.tools h2').getByText('V1').waitFor()
    await click('管理授权')
    await page.locator('.side').getByText('项目经理').first().click()
    await page.getByLabel('盘点件数可读').check()
    await click('预览变更')
    await click('确认发布')
    await page.locator('.overlay').waitFor({ state: 'hidden' })
    console.log('2 新建数组、选择数元、授权可读')
    await click('岗位录入')
    await page.getByRole('heading', { name: '岗位录入', exact: true }).waitFor()
    await choose('切换演示身份', '陆可 · 采购员')
    await page.getByPlaceholder('请输入盘点件数', { exact: false }).fill('27')
    await page.getByPlaceholder('请输入库存单号', { exact: false }).fill('NO-01')
    await choose('选择清点人员', '陆可')
    assert.equal(await page.getByLabel('选择清点人员').locator('option').count(), 2)
    await click('提交记录')
    await click('查看本次记录')
    await page.getByText('运营记录追溯').waitFor()
    await click('关闭')
    await choose('切换演示身份', '王建明 · 项目经理')
    await choose('数据来源', '仓库盘点')
    await page
      .locator('td')
      .getByText('27', { exact: true })
      .or(page.locator('td').filter({ hasText: '27' }))
      .first()
      .waitFor()
    assert(
      !(await page
        .locator('body')
        .textContent()
        .then((t) => t.includes('NO-01'))),
    )
    await capture('report')
    console.log('3 业务录入、查询与字段权限 OK')
    await click('岗位录入')
    await page.getByRole('heading', { name: '岗位录入', exact: true }).waitFor()
    await choose('切换演示身份', '林晓 · 材料员')
    await page.getByPlaceholder('请输入材料名称').fill('钢管')
    await page.getByPlaceholder('请输入清点数量').fill('18')
    await page.getByPlaceholder('请输入交接备注').fill('只写备注 ABC')
    await click('提交记录')
    await click('查看本次记录')
    await page.getByText('运营记录追溯').waitFor()
    assert(
      !(await page
        .locator('body')
        .textContent()
        .then((t) => t.includes('ABC'))),
    )
    await click('关闭')
    await page.locator('.metrics').getByText('38', { exact: false }).waitFor()
    await choose('切换演示身份', '王建明 · 项目经理')
    await page.getByText('只写备注 ABC').waitFor()
    await choose('分组维度', '材料名称')
    await choose('筛选数元', '清点数量')
    await choose('比较方式', '大于')
    await page.getByLabel('条件值').fill('10')
    await click('查询')
    await page.locator('.metrics').getByText('30', { exact: false }).waitFor()
    await click('清点数量')
    await page.getByText('数元历史定义').waitFor()
    await click('关闭')
    await click('SDK 调用')
    await page.getByText('Data SDK 调用记录').waitFor()
    assert.equal(await button('平台事件').count(), 0)
    await click('关闭')
    console.log('4 只写、统计、筛选、历史定义、真实调用 OK')
    await click('按部门对照在岗任职数')
    await page
      .locator('.metrics')
      .getByText(/在岗任职 3 条/)
      .waitFor()
    await capture('compare')
    await choose('数据来源', '基础 · 人员')
    await page.locator('tbody').getByText('林晓').waitFor()
    assert.equal(await page.locator('tbody tr').count(), 3)
    await capture('people')
    await choose('数据来源', '基础 · 任职')
    await choose('筛选数元', '人员')
    await choose('条件值', '林晓')
    await click('查询')
    await page.locator('.metrics b').getByText('条').waitFor()
    await page
      .locator('.metrics b')
      .filter({ hasText: /^1\s*条/ })
      .waitFor()
    assert.equal(await page.locator('tbody tr').count(), 1)
    await page.locator('tbody').getByText('材料员').waitFor()
    await click('岗位授权')
    await click('基础数组授权')
    await choose('查看岗位', '项目经理')
    await choose('可读范围', '当前任职')
    await capture('grants')
    await page.locator('.modal').getByRole('button', { name: '预览变更' }).click()
    await click('确认发布')
    await page.getByText('确认发布', { exact: true }).first().waitFor({ state: 'hidden' })
    await page.locator('.modal').getByText('查看已发布效果').click()
    await page.locator('tbody').getByText('王建明').waitFor()
    assert.equal(await page.locator('tbody tr').count(), 1)
    console.log('组织日志、人员引用、部门联合统计、收窄人员范围 OK')
    await click('组织架构')
    await click('任职')
    await choose('任职方式', '接替林晓')
    await fill('小夏')
    await page.locator('form').getByText('预览变更').click()
    await page.getByLabel('变更事由').fill('项目材料交接')
    await capture('handover')
    await click('确认发布')
    await page.locator('.overlay').first().waitFor({ state: 'hidden' })
    await page.locator('.inspector').getByText('小夏', { exact: false }).waitFor()
    await click('SDK 调用')
    const write = page
      .locator('.modal details')
      .filter({ hasText: 'organization.execute()' })
      .first()
    const trace = await write.locator('code').first().textContent()
    assert.match(trace, /^[a-f0-9-]{36}$/)
    await click('平台事件')
    await page.getByLabel('链路编号').fill(trace)
    await click('查找事件')
    await page
      .locator('.modal details:only-of-type summary')
      .filter({ hasText: '变更任职' })
      .click()
    await page.getByText(trace, { exact: true }).waitFor()
    assert.equal(await page.locator('.modal details').count(), 1)
    await capture('events')
    await click('关闭')
    console.log('按链路编号定位已提交的任职变更 OK')
    await click('经营取数')
    await choose('切换演示身份', '小夏 · 材料员')
    await page.locator('.metrics').getByText('38', { exact: false }).waitFor()
    assert.equal(await page.locator('option').filter({ hasText: '林晓 · 材料员' }).count(), 0)
    await click('追溯')
    await page
      .locator('.modal')
      .getByText(/材料员 · 林晓/)
      .waitFor()
    await click('关闭')
    console.log('接替岗位后继任者能查看原始记录，经办人保持林晓')
    await page.setViewportSize({ width: 390, height: 844 })
    await page.reload()
    await page
      .locator('td')
      .getByText('材料员')
      .or(page.locator('td').filter({ hasText: '材料员' }))
      .first()
      .waitFor()
    await capture('phone')
    await click('展开导航')
    await click('经营取数')
    await page.locator('.metrics').getByText('38', { exact: false }).waitFor()
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
    assert.equal(errors.length, 0)
    console.log('5 移动布局与刷新持久化 OK')
  } catch (e) {
    await mkdir('test-results', { recursive: true })
    await page.screenshot({ path: 'test-results/ui-error.png' })
    throw e
  }
})
