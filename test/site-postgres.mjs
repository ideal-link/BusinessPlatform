// Only run against the explicitly configured integration server. Never reuse
// an existing auth schema or the application's database.
import { createRequire } from 'node:module'
import { readFileSync } from 'node:fs'
import { randomBytes } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import assert from 'node:assert/strict'
const { Client } = createRequire(new URL('../apps/api/package.json', import.meta.url))('pg')
const url = new URL(process.env.PG_TEST_URL)
const db = new Client({ connectionString: url.href })
const name = 'check_iam_' + randomBytes(12).toString('hex')
await db.connect()
try {
  const { rows } = await db.query(
    'SELECT rolcreatedb OR rolsuper AS allowed FROM pg_roles WHERE rolname=current_user',
  )
  if (!rows[0].allowed) console.log('SKIP isolated IAM tests: test role lacks CREATEDB')
  else {
    await db.query('CREATE DATABASE ' + name)
    try {
      url.pathname = '/' + name
      const isolated = new Client({ connectionString: url.href })
      await isolated.connect()
      try {
        await isolated.query('CREATE SCHEMA bp_auth')
        for (const file of ['schema', 'iam', 'iam'])
          await isolated.query(readFileSync('apps/api/account/' + file + '.sql', 'utf8'))
      } finally {
        await isolated.end()
      }
      const run = spawnSync(process.execPath, ['--test', '--test-concurrency=1', 'test/site-iam.mjs', 'test/registration.test.mjs'], {
        stdio: 'inherit',
        env: { ...process.env, BP_ACCOUNT_TEST_URL: url.href, BP_SITE_IAM: '1' },
      })
      assert.equal(run.status, 0, 'SITE_IAM_TEST_FAILED')
    } finally {
      await db.query('DROP DATABASE ' + name)
    }
  }
} finally {
  await db.end()
}
