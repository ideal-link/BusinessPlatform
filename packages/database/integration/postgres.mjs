// Explicit opt-in. Never use the application DATABASE_URL as a test database.
// Use a fresh, verified-empty namespace even on a shared test server.
import { readdirSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
import pg from 'pg';

const url = process.env.PG_TEST_URL;
assert.ok(url, 'PG_TEST_URL_REQUIRED');
const root = fileURLToPath(new URL('../../../', import.meta.url));
const prefix = 'check' + randomBytes(10).toString('hex');
const db = new pg.Client({ connectionString: url });
await db.connect();
const start = 'bp_' + prefix + '_';
const schemas = async () =>
  (await db.query('SELECT nspname FROM pg_namespace WHERE starts_with(nspname,$1)', [start])).rows;

function run(command, extra = {}) {
  const env = { ...process.env, BP_TEST_PREFIX: prefix, ...extra };
  delete env.DATABASE_URL;
  const proc = spawnSync(process.execPath, command, { env, cwd: root, stdio: 'inherit' });
  if (proc.error) throw proc.error;
  assert.equal(proc.status, 0, 'POSTGRES_TEST_FAILED');
}
let owned = false;
try {
  assert.deepEqual(await schemas(), []);
  owned = true;
  if (process.argv.includes('--ui')) {
    run(['test/browser.mjs'], { BP_UI_PG_URL: url, BP_TENANT: prefix + '_browser' });
    run(['test/payment.mjs'], { BP_UI_PG_URL: url, BP_TENANT: prefix + '_payments' });
  } else {
    run(['--test', 'packages/database/integration/storage.test.mjs']);
    run(['--test', 'packages/database/test/provisioning.test.mjs'], { BP_PROVISION_PG: '1' });
    run(
      [
        '--test',
        'packages/database/test/schema.test.mjs',
        'packages/database/test/inventory.test.mjs',
      ],
      { BP_SCHEMA_PG_URL: url },
    );
    const dir = 'apps/api/build/test/enterprise/';
    const features = readdirSync(root + dir)
      .filter((f) => f.endsWith('.test.js'))
      .map((f) => dir + f);
    run(['--test', 'apps/api/build/test/http.test.js', ...features], { BP_HTTP_PG_URL: url });
  }
} finally {
  try {
    for (const { nspname } of owned ? await schemas() : []) {
      assert.match(nspname, /^bp_check[a-f0-9]{20}_[a-z0-9]+$/);
      await db.query('DROP SCHEMA "' + nspname + '" CASCADE');
    }
  } finally {
    await db.end();
  }
}
