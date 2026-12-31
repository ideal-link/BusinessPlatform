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
  assert.ok(rows[0].allowed, 'ISOLATED_DATABASE_CREATION_REQUIRED')
  {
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
      function run(args, iam) {
        const result = spawnSync(process.execPath, args, {
          stdio: 'inherit',
          env: {
            ...process.env,
            BP_ACCOUNT_TEST_URL: url.href,
            BP_ISOLATED_IAM_DATABASE: name,
            BP_SITE_IAM: iam,
          },
        })
        if (result.error) throw result.error
        assert.equal(result.status, 0, 'SITE_IAM_TEST_FAILED')
      }
      if (process.argv.includes('--ui')) run(['test/account-ui-fixture.mjs'], '1')
      else {
        run(['--test', 'test/iam-upgrade.mjs'], '1')
        for (const mode of ['0', '1']) run(['--test', 'test/site-actions.mjs'], mode)
        run(
          ['--test', '--test-concurrency=1', 'test/iam-designation.mjs', 'test/registration-sms.mjs'],
          '1',
        )
        run(['--test', 'apps/api/build/test/accounts.test.js'], '0')
        run(['--test', 'test/public-commands.mjs', 'test/personal-access.mjs'], '0')
        // The personal portal must also work when admin sites have independent sessions.
        run(['--test', 'test/personal-access.mjs'], '1')
        run(
          [
            '--test',
            '--test-concurrency=1',
            'test/site-iam.mjs',
            'test/registration.test.mjs',
            'test/iam-principal.mjs',
          ],
          '1',
        )
      }
    } finally {
      await db.query('DROP DATABASE ' + name)
    }
  }
} finally {
  await db.end()
}
