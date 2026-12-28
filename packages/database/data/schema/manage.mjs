import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import pg from 'pg';
import { SqliteWasmDriver } from '@objectstack/driver-sqlite-wasm';
import { postgresDriver } from '../postgres.mjs';
import { registry } from './model.mjs';
import { inventory, plan, reconcile } from './migrations.mjs';

// Inspect without booting ObjectQL, creating a schema, or touching a SQLite file.
async function snapshot({ tenant, postgresUrl }, filename) {
  if (!postgresUrl) {
    const db = new DatabaseSync(existsSync(filename) ? filename : ':memory:', { readOnly: true });
    try {
      db.exec('PRAGMA query_only=ON; PRAGMA trusted_schema=OFF; BEGIN');
      return await inventory(async (sql) => db.prepare(sql).all(), false);
    } finally {
      db.close();
    }
  }
  const db = new pg.Client({ connectionString: postgresUrl });
  await db.connect();
  try {
    await db.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    await db.query('SET LOCAL search_path TO "bp_' + tenant + '"');
    return await inventory(async (sql) => (await db.query(sql)).rows, true);
  } finally {
    await db.end();
  }
}

export async function manageSchemas(command, models, target) {
  const { tenant, postgresUrl, directory } = target;
  assert.ok(typeof tenant === 'string' && /^[a-z][a-z0-9_-]{0,39}$/.test(tenant), 'INVALID_TENANT');
  assert.ok(
    ['check', 'diff', 'generate', 'status', 'migrate'].includes(command),
    'INVALID_SCHEMA_COMMAND',
  );
  const catalog = registry(models);
  const full = plan(catalog, tenant, { names: new Set(), history: [] });
  if (command === 'check')
    return full.map(({ owner, model, target }) => ({ owner, model, target }));
  if (command === 'generate') return full;
  assert.ok(Boolean(postgresUrl) !== Boolean(directory), 'INVALID_STORAGE');
  const filename = directory ? join(directory, tenant + '.sqlite') : undefined;
  if (command !== 'migrate') {
    const changes = plan(catalog, tenant, await snapshot(target, filename));
    return command === 'diff'
      ? changes.filter((m) => m.pending.length)
      : changes.map(({ owner, model, current, target }) => ({ owner, model, current, target }));
  }
  if (directory) await mkdir(directory, { recursive: true });
  const driver = postgresUrl
    ? postgresDriver({ postgresUrl, tenant })
    : new SqliteWasmDriver({ filename, persist: 'on-write' });
  try {
    await driver.connect();
    return await driver.getKnex().transaction((tx) => reconcile(tx, catalog, tenant, 'apply'));
  } finally {
    await driver.disconnect();
  }
}
