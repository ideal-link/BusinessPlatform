import { openService } from './site-designation.mjs'
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { Accounts } from '../apps/api/build/src/auth/accounts.js'
import { startServer } from '../apps/api/build/src/http/bootstrap.js'
import { SiteAccess } from '../apps/api/build/src/auth/iam.js'

// Invoked by site-postgres.mjs after creating a disposable database.
const url = process.env.BP_ACCOUNT_TEST_URL
assert.ok(url && process.env.CHROME_PATH, 'ACCOUNT_UI_FIXTURE_REQUIRED')
const tenant = 'check' + randomBytes(10).toString('hex')
const password = randomBytes(18).toString('hex')
const phone = '13900001001'
process.env.NODE_ENV = 'test'
process.env.BP_SITE_IAM = '1'
process.env.BP_REGISTER_MODE = 'fixed'
process.env.BP_DOCUMENT_KEY = randomBytes(32).toString('base64')
const folder = await mkdtemp(join(tmpdir(), 'bp-account-ui-'))
let app
const store = new Accounts(url, tenant)
try {
  const first = randomBytes(18).toString('hex')
  await store.bootstrap('fixture', first)
  await store.changePassword((await store.list())[0], first, password)
  await store.transaction((db, t) =>
    db.query(
      "UPDATE bp_auth.accounts SET phone=$2, display_name='测试负责人' WHERE tenant=$1 AND owner",
      [t, phone],
    ),
  )
  // A registered candidate must remain discoverable beyond the first page.
  await store.transaction((db, t) =>
    db.query(
      `
    INSERT INTO bp_auth.accounts(tenant,login,verifier,phone,display_name,must_change)
    SELECT $1,'fixture'||n,'unusable',(13600000000+n)::text,'目录测试'||n,false FROM generate_series(1,12) n`,
      [t],
    ),
  )
  const iam = new SiteAccess(store)
  assert.equal(await iam.init('platform', phone), '已完成')
  await openService(store, tenant, phone, password)
  app = await startServer(folder, 0, { postgres: { postgresUrl: url, tenant } }, {})
  const origin = await app.getUrl()
  const child = spawn(
    process.execPath,
    [
      '--test',
      '--test-reporter=spec',
      '--test-concurrency=1',
      'test/registration-ui.mjs',
      'test/account-paths.mjs',
      'test/registration-sites.mjs',
      'test/site-browser.mjs',
      'test/account-recovery.mjs',
    ],
    {
      stdio: ['ignore', 'pipe', 'inherit'],
      env: {
        ...process.env,
        BP_REGISTER_TEST_PORT: new URL(origin).port,
        BP_TEST_ADMIN: phone,
        BP_TEST_PASSWORD: password,
      },
    },
  )
  let output = ''
  child.stdout.on('data', (chunk) => {
    process.stdout.write(chunk)
    output += chunk
  })
  const [status] = await once(child, 'close')
  assert.equal(status, 0, 'ACCOUNT_UI_FAILED')
  assert.match(output, /skipped 0\b/, 'ACCOUNT_UI_SKIPPED')
  assert.match(output, /pass (?:[7-9]|\d{2,})\b/, 'ACCOUNT_UI_MISSING')
} finally {
  await app?.close()
  await store.close()
  await rm(folder, { recursive: true, force: true })
}
