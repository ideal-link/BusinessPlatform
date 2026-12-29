// Only the server composition root can open a registry. A business module gets
// neither a connection nor a callback accepting arbitrary SQL.
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { mkdir, mkdtemp, rm, realpath } from 'node:fs/promises';
import { closeSync, openSync, existsSync, unlinkSync, statSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { SqlDriver } from '@objectstack/driver-sql';
import { postgresDriver } from '../postgres.mjs';
import { manageSchemas } from '../schema/manage.mjs';
import { openDataLayer, reserveSqlite } from '../service.mjs';

async function initialize(target, plan) {
  const db = await openDataLayer({
    ...target,
    tenant: plan.tenant,
    organization: plan.organization,
    schemas: { models: plan.models, mode: 'apply' },
  });
  try {
    assert.ok(db.initialized(), 'TENANT_EXISTS');
  } finally {
    await db.close();
  }
}

// ObjectStack 19 uses driver.knex.transaction() for both ObjectQL commands
// and model migrations. Bind a fresh driver to the existing transaction so
// those inner commits release savepoints. Never rebind a shared tenant handle.
class BootstrapDriver extends SqlDriver {
  async connect() {}
  async disconnect() {}
}

async function postgres(target) {
  const driver = postgresDriver(target);
  await driver.connect();
  return {
    close: () => driver.disconnect(),
    transact: (fn) =>
      driver.getKnex().transaction(async (tx) => {
        const query = async (sql, args) => (await tx.raw(sql, args)).rows;
        async function bootstrap(plan) {
          const schema = 'bp_' + plan.tenant;
          const [lock] = await query(
            'SELECT pg_try_advisory_xact_lock(180365,hashtext(?)) AS acquired',
            [schema],
          );
          assert.ok(lock.acquired, 'TENANT_BUSY');
          const found = await query('SELECT 1 FROM pg_namespace WHERE nspname=?', [schema]);
          assert.equal(found.length, 0, 'TENANT_EXISTS');
          await tx.raw('CREATE SCHEMA ??', [schema]);
          await tx.raw('SET LOCAL search_path TO ??', [schema]);
          const child = new BootstrapDriver({ client: 'pg' });
          await child.getKnex().destroy();
          child.knex = tx;
          await initialize({ postgresUrl: target.postgresUrl, bootstrapDriver: child }, plan);
          await tx.raw('SET LOCAL search_path TO ??', ['bp_' + target.tenant]);
        }
        return fn({ query, bootstrap });
      }),
  };
}

const quote = (name) => '"' + name.replaceAll('"', '""') + '"';

// The normal SQLite driver persists a WASM database by replacing a file.
// Give it a private staging directory. Only the native SQLite transaction
// writes the final file, using an attached database and rollback journals.
function install(db, source, file) {
  db.prepare('ATTACH DATABASE ? AS seed').run(source);
  db.prepare('ATTACH DATABASE ? AS dest').run(file);
  assert.equal(db.prepare('PRAGMA dest.journal_mode').get().journal_mode, 'delete');
  const items = db
    .prepare(
      "SELECT type,name,sql FROM seed.sqlite_master WHERE name NOT LIKE 'sqlite_%' AND sql IS NOT NULL ORDER BY type DESC",
    )
    .all();
  assert.ok(items.length, 'EMPTY_TENANT');
  for (const { type, name, sql } of items) {
    assert.ok(['table', 'index'].includes(type), 'UNSUPPORTED_TENANT_DDL');
    const ddl = sql.replace(/^(CREATE (?:UNIQUE )?(?:TABLE|INDEX) )/i, '$1dest.');
    assert.notEqual(ddl, sql, 'UNSUPPORTED_TENANT_DDL');
    db.exec(ddl);
    if (type === 'table')
      db.exec('INSERT INTO dest.' + quote(name) + ' SELECT * FROM seed.' + quote(name));
  }
}

function sqlite(base, path, release) {
  return {
    close: async () => release(),
    async transact(fn) {
      const db = new DatabaseSync(path, { enableDoubleQuotedStringLiterals: false });
      let temp,
        file,
        unlock,
        committed = false;
      try {
        db.exec('PRAGMA trusted_schema=OFF; PRAGMA synchronous=FULL; PRAGMA busy_timeout=3000');
        assert.equal(db.prepare('PRAGMA journal_mode').get().journal_mode, 'delete');
        db.exec('BEGIN IMMEDIATE');
        const query = async (sql, args) => db.prepare(sql).all(...args);
        async function bootstrap(plan) {
          const targetFile = join(base, plan.tenant + '.sqlite');
          assert.ok(!existsSync(targetFile), 'TENANT_EXISTS');
          unlock = reserveSqlite(targetFile);
          temp = await mkdtemp(join(base, '.seed-'));
          await initialize({ directory: temp }, plan);
          closeSync(openSync(targetFile, 'wx', 0o600));
          file = targetFile;
          install(db, join(temp, plan.tenant + '.sqlite'), file);
        }
        const result = await fn({ query, bootstrap });
        db.exec('COMMIT');
        committed = true;
        return result;
      } finally {
        try {
          if (db.isTransaction) db.exec('ROLLBACK');
        } finally {
          db.close();
          unlock?.();
        }
        if (!committed && file && existsSync(file) && statSync(file).size === 0) unlinkSync(file);
        if (temp) await rm(temp, { recursive: true, force: true });
      }
    },
  };
}

export async function storage(target, registrations, mode) {
  const { tenant, directory, postgresUrl } = target;
  assert.ok(typeof tenant === 'string' && /^[a-z][a-z0-9_-]{0,39}$/.test(tenant), 'INVALID_TENANT');
  assert.ok(Boolean(postgresUrl) !== Boolean(directory), 'INVALID_STORAGE');
  let release, base, path;
  if (directory) {
    if (mode === 'apply') await mkdir(directory, { recursive: true });
    base = await realpath(directory);
    path = join(base, tenant + '.sqlite');
    release = reserveSqlite(path);
  }
  try {
    const status = await manageSchemas(
      mode === 'apply' ? 'migrate' : 'diff',
      registrations,
      target,
    );
    if (mode === 'verify') assert.equal(status.length, 0, 'MODEL_MIGRATION_REQUIRED');
    return postgresUrl ? await postgres(target) : sqlite(base, path, release);
  } catch (error) {
    release?.();
    throw error;
  }
}
