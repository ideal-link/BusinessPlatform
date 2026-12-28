import { chromium } from 'playwright-core'
import { mkdtemp, rm, mkdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { once } from 'node:events'
import assert from 'node:assert/strict'

export async function fixture(t, reports = false) {
  const dir = await mkdtemp(join(tmpdir(), 'gwy-ui-'))
  // Never point a test at the normal runtime's DATABASE_URL.
  const env = { ...process.env, PORT: '0', DATA_DIR: dir }
  delete env.DATABASE_URL
  if (process.env.BP_UI_PG_URL) {
    assert.match(process.env.BP_TENANT ?? '', /^check[a-f0-9]{20}_(browser|payments)$/)
    if (reports) env.BP_TENANT = process.env.BP_TENANT.replace(/_payments$/, '_reports')
    env.DATABASE_URL = process.env.BP_UI_PG_URL
    env.BP_SEED_DEMO = '1'
  }
  const proc = spawn(process.execPath, ['apps/api/build/src/server.js', '--test-fixture'], {
    env,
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
  return { page, button, click, capture, url, choose, errors }
}
