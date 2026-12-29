import test from 'node:test'
import assert from 'node:assert/strict'
import { fixture } from './ui-fixture.mjs'
import { mkdir } from 'node:fs/promises'

test('共效社 → 公务侯 → 企业岗位 → 一笔款项 → 管理取数与撤权', { timeout: 110000 }, async (t) => {
  const { page, click, capture, url, choose, errors } = await fixture(t)
  const wait = (s) => page.getByText(s, { exact: false }).first().waitFor()
  const fill = (name, value) => page.getByLabel(name, { exact: true }).fill(value)
  const actor = (label) => choose('切换演示身份', label)
  const add = async (label) => {
    await click('添加数元')
    await fill('数元名称0', label)
    await page.getByLabel('必填0').check()
  }
  const has = async (selector, text) =>
    page.locator(selector).filter({ hasText: text }).first().waitFor()
  const narrow = async () => {
    await page.setViewportSize({ width: 390, height: 844 })
    assert(
      await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
      '移动端出现横向溢出',
    )
    await page.setViewportSize({ width: 1366, height: 850 })
  }
  try {
    await page.goto(url + '/platform/')
    await wait('款项基础数元')
    await add('合同编号')
    await narrow()
    await click('发布标准')
    await click('授权给公务侯')
    await wait('已授权，下一级')
    await capture('platform')
    await page.goto(url + '/product/')
    await wait('合同编号')
    await add('项目名称')
    await click('发布平台版本')
    await click('授权给企业')
    await wait('已授权，下一级')
    await narrow()
    await capture('product')
    await page.goto(url)
    await click('继承数组')
    await wait('项目名称')
    await add('成本中心')
    await capture('enterprise')
    await narrow()
    await click('发布到岗位')
    await wait('已发布到岗位')
    await click('款项办理')
    await fill('单号', 'FK-001')
    await fill('收款方', '杭州建材公司')
    await fill('申请金额（元）', '10000')
    await fill('用途', '钢材采购')
    await fill('合同编号', 'HT-2026')
    await fill('项目名称', '杭州一期')
    await fill('成本中心', '工程组')
    await click('提交申请')
    await wait('待核定')
    await actor('王建明 · 项目经理')
    await fill('核定金额（元）', '9600')
    await click('确认核定')
    await wait('待复核')
    await actor('张敏 · 财务会计')
    await click('确认复核')
    await wait('待实付')
    await actor('陈静 · 出纳')
    await fill('支付凭证号', 'P-001')
    await click('登记实付')
    await wait('已实付')
    await actor('李明远 · 总经理')
    await has('.pay-history', '陈静')
    assert.equal(await page.locator('.pay-history li').count(), 4)
    const stats = await page.locator('.pay-stats b').allTextContents()
    assert.deepEqual(stats, ['1 笔', '¥10,000.00', '¥9,600.00', '¥9,600.00'])
    const text = await page.locator('.pay-data').textContent()
    for (const s of ['杭州一期', 'HT-2026', '工程组', 'P-001']) assert.ok(text.includes(s))
    await capture('payment')
    await narrow()
    await page.locator('.title').getByRole('button', { name: '经营取数' }).click()
    await has('td', 'FK-001')
    await choose('统计指标', '实付金额合计')
    await has('.metrics', /960,?000/)
    await has('td', '杭州一期')
    await page.getByText('FK-001', { exact: true }).click()
    await has('.pay-history', '林晓')
    await actor('周宁 · 安全员')
    await wait('当前岗位没有可用')
    assert.equal(await page.locator('.pay-history').count(), 0)
    await page.goto(url + '/platform')
    await click('撤销授权')
    await click('确认撤销')
    await wait('已撤销授权')
    await page.goto(url)
    await click('款项办理')
    await wait('当前岗位没有可用')
    await click('继承数组')
    await wait('已暂停')
    // A user-defined array follows the same path into the existing workbench.
    await page.goto(url + '/platform/')
    await click('新建通用数组')
    await fill('本级数组名称', '材料验收')
    await fill('数元名称0', '验收意见')
    await page.getByLabel('必填0').check()
    await click('发布标准')
    await click('授权给公务侯')
    await wait('已授权，下一级')
    await page.goto(url + '/product/')
    await page.locator('.ra-catalog button').filter({ hasText: '材料验收' }).click()
    await click('发布平台版本')
    await click('授权给企业')
    await wait('已授权，下一级')
    await page.goto(url)
    await click('继承数组')
    await page.locator('.ra-catalog button').filter({ hasText: '材料验收' }).click()
    await click('发布到岗位')
    await wait('已发布到岗位')
    await click('岗位录入')
    await click('材料验收')
    await page.getByPlaceholder('请输入验收意见').fill('符合要求')
    await page.locator('form button[type=submit]').click()
    await click('查看本次记录')
    await has('.modal', '符合要求')
    assert.deepEqual(errors, [])
    console.log('三级必填数元、四岗办理、1 笔实付 9600 元、管理取数、越权和撤权均通过')
  } catch (e) {
    console.log(errors, (await page.locator('body').innerText()).slice(-700))
    await mkdir('test-results', { recursive: true })
    await page.screenshot({ path: 'test-results/payment-error.png' })
    throw e
  }
})

test(
  '请假模板经三级授权生成办理表单，审批、销假后从经营取数回看',
  { timeout: 95000 },
  async (t) => {
    const { page, click, capture, url, choose, errors } = await fixture(t)
    const wait = (s) => page.getByText(s, { exact: false }).first().waitFor()
    const selectItem = () =>
      page.locator('.ra-catalog button').filter({ hasText: '请假' }).first().click()
    const fill = (name, value) => page.getByLabel(name, { exact: true }).fill(value)
    const actor = (label) => choose('切换演示身份', label)
    try {
      await page.goto(url + '/platform/')
      await click('新建请假事项')
      await wait('批准天数 ≤ 申请天数')
      await click('发布标准')
      await click('授权给公务侯')
      await wait('已授权，下一级')
      await page.goto(url + '/product/')
      await selectItem()
      await click('发布平台版本')
      await click('授权给企业')
      await wait('已授权，下一级')
      await page.goto(url)
      await click('继承数组')
      await selectItem()
      for (const [action, post] of [
        ['申请请假', 'buyer'],
        ['批准', 'manager'],
        ['驳回', 'manager'],
        ['销假', 'buyer'],
      ]) {
        await page.getByLabel(action + '岗位', { exact: true }).selectOption(post)
      }
      await page.getByLabel('总经理', { exact: true }).check()
      await click('发布到岗位')
      await wait('已发布到岗位')
      await click('事项办理')
      await fill('单号', 'QJ-001')
      await choose('假别', '年假')
      await fill('开始日期', '2026-12-21')
      await fill('结束日期', '2026-12-23')
      await fill('申请天数', '3')
      await fill('请假事由', '家庭安排')
      await click('申请请假')
      await wait('办理记录 · 1 次')
      await actor('王建明 · 项目经理')
      await fill('批准天数', '2')
      await click('批准')
      await wait('办理记录 · 2 次')
      await actor('林晓 · 材料员')
      await click('销假')
      await wait('办理记录 · 3 次')
      await actor('李明远 · 总经理')
      await wait('已销假')
      await page.locator('.pay-history').filter({ hasText: '王建明' }).waitFor()
      assert.equal(await page.locator('.pay-form').count(), 0)
      await capture('matter')
      await page.setViewportSize({ width: 390, height: 844 })
      assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
      await page.setViewportSize({ width: 1366, height: 850 })
      await page.locator('.title').getByRole('button', { name: '经营取数' }).click()
      await choose('统计指标', '批准天数合计')
      await page.locator('td').filter({ hasText: '已销假' }).waitFor()
      await choose('筛选数元', '办理状态')
      await fill('条件值', '已销假')
      await click('查询')
      await wait('已应用筛选条件')
      await page
        .locator('.metrics b')
        .filter({ hasText: /2\s*天/ })
        .waitFor()
      await page.getByText('QJ-001', { exact: true }).click()
      await wait('办理记录 · 3 次')
      await actor('周宁 · 安全员')
      await wait('当前岗位没有可用事项')
      assert.deepEqual(errors, [])
    } catch (e) {
      console.log(errors, (await page.locator('body').innerText()).slice(-850))
      await mkdir('test-results', { recursive: true })
      await page.screenshot({ path: 'test-results/matter-error.png' })
      throw e
    }
  },
)

test(
  '消息中心按本人收发，其他岗位用户不可见，优先级和已读回执可回查',
  { timeout: 75000 },
  async (t) => {
    const { page, url, click, capture, choose, errors } = await fixture(t)
    const actor = (label) => choose('切换演示身份', label)
    const row = page.locator('.mail-item').filter({ hasText: '进场计划' })
    try {
      await page.goto(url)
      await click('消息中心')
      await actor('王建明 · 项目经理')
      await click('写消息')
      await choose('收件人', '林晓')
      await choose('优先级', '紧急')
      await page.getByLabel('标题', { exact: true }).fill('进场计划')
      await page.getByLabel('正文', { exact: true }).fill('请确认本周的进场材料清单。')
      await capture('message-compose')
      await click('发送消息')
      await row.filter({ hasText: '未读' }).waitFor()
      await actor('周宁 · 安全员')
      await page.getByText('暂无收到的消息').waitFor()
      assert.equal(await row.count(), 0)
      await actor('林晓 · 材料员')
      await row.filter({ hasText: '紧急' }).waitFor()
      await capture('inbox')
      await page.setViewportSize({ width: 390, height: 844 })
      await row.click()
      await page.getByText(/已读于/).waitFor()
      assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
      await click('关闭')
      await page.setViewportSize({ width: 1366, height: 850 })
      await actor('王建明 · 项目经理')
      await click('已发送')
      await row.filter({ hasText: '已读' }).waitFor()
      assert.deepEqual(errors, [])
    } catch (e) {
      console.log(errors, (await page.locator('body').innerText()).slice(-650))
      throw e
    }
  },
)

test('经营取数组合消息数组，跨部门查看已读率并切换岗位统计', { timeout: 95000 }, async (t) => {
  const { page, click, capture, choose, url, errors } = await fixture(t, true)
  const actor = (label) => choose('切换演示身份', label)
  const expand = () => page.locator('summary').filter({ hasText: '消息收发与阅读' }).click()
  const saved = () => page.getByText(/经营取数授权已保存/).waitFor()
  const fill = (name, value) => page.getByLabel(name, { exact: true }).fill(value)
  try {
    for (const [path, submit] of [
      ['/platform/', '发布并授权公务侯'],
      ['/product/', '授权企业取数'],
    ]) {
      await page.goto(url + path)
      await expand()
      await choose('取数权限上限', '统计和受限明细')
      await fill('最少人数', '1')
      await click(submit)
      await saved()
    }
    await page.goto(url)
    await click('继承数组')
    await expand()
    await choose('总经理取数权限', '仅统计')
    await choose('总经理取数范围', '全企业')
    await choose('人事专员取数权限', '统计和受限明细')
    await choose('人事专员取数范围', '全企业')
    await capture('report-grants')
    await click('保存取数岗位')
    await saved()
    await click('消息中心')
    await actor('刘佳 · 人事专员')
    for (const [receiver, priority] of [
      ['林晓', '紧急'],
      ['周宁', '普通'],
      ['张敏', '普通'],
    ]) {
      await click('写消息')
      await choose('收件人', receiver)
      await choose('优先级', priority)
      await fill('标题', '请核对资料' + receiver)
      await fill('正文', '仅供本人查阅')
      await click('发送消息')
      await page
        .locator('.mail-item')
        .filter({ hasText: '请核对资料' + receiver })
        .waitFor()
    }
    await actor('林晓 · 材料员')
    await page.locator('.mail-item').filter({ hasText: '请核对资料林晓' }).click()
    await page.getByText(/已读于/).waitFor()
    await click('关闭')
    await actor('李明远 · 总经理')
    await click('经营取数')
    await choose('数据来源', '消息收发与阅读 · 发送量')
    const table = page.getByRole('table', { name: '组合统计' })
    await table.getByText('50.0%', { exact: true }).waitFor()
    assert.match(await table.innerText(), /工程项目部/)
    assert.doesNotMatch(await page.locator('main').innerText(), /仅供本人查阅|请核对资料|查看明细/)
    await capture('report-departments')
    await choose('分组方式', '部门和岗位')
    await table.getByText('工程项目部 / 材料员', { exact: true }).waitFor()
    await choose('筛选部门', '工程项目部')
    await table.getByText('财务管理部 / 财务会计', { exact: true }).waitFor({ state: 'detached' })
    await choose('筛选部门', '全部部门')
    await choose('分组方式', '岗位')
    await table.getByText('材料员', { exact: true }).waitFor()
    await choose('优先级', '紧急')
    await table.getByText('100.0%', { exact: true }).waitFor()
    assert.doesNotMatch(await table.innerText(), /财务会计|安全员/)
    await page.setViewportSize({ width: 390, height: 844 })
    await capture('report-mobile')
    assert(
      await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
      '手机页面出现横向溢出',
    )
    await page.setViewportSize({ width: 1280, height: 900 })
    assert.equal(await page.getByText('查看明细', { exact: true }).count(), 0)
    await actor('刘佳 · 人事专员')
    await choose('数据来源', '消息收发与阅读 · 接收量')
    await click('查看明细')
    await page
      .getByRole('row')
      .filter({ hasText: '材料员' })
      .getByRole('button', { name: '追溯变更' })
      .click()
    const history = page.getByRole('table', { name: '数元变更记录' })
    await history.getByText('修改', { exact: true }).waitFor()
    assert.match(await history.innerText(), /身份受限/)
    assert.doesNotMatch(await history.innerText(), /林晓|请核对资料|仅供本人查阅/)
    await page.setViewportSize({ width: 390, height: 844 })
    await capture('report-history')
    assert(
      await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
      '手机页面出现横向溢出',
    )
    assert.deepEqual(errors, [])
  } catch (e) {
    console.log(errors, (await page.locator('body').innerText()).slice(-700))
    await capture('report-error')
    throw e
  }
})
