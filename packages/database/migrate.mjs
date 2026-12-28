// Offline import only. Only the PostgreSQL destination is writable.
import { DatabaseSync } from 'node:sqlite';
import assert from 'node:assert/strict';
import { registry } from './data/schema/model.mjs';
import { inventory, ledger, plan, readState, reconcile } from './data/schema/migrations.mjs';
import { openEngine } from './business.mjs';
import { catalog, compileObjects, POLICY } from './data/catalog.mjs';
import { definitions } from './phase2/reference.mjs';

const models = [...compileObjects(catalog()), ...definitions];
const tables = models.map((m) => m.name);
const pageSize = 100;

async function inspect(source, tenant, modules) {
  source.exec('PRAGMA query_only=ON; PRAGMA trusted_schema=OFF; BEGIN');
  assert.equal(source.prepare('PRAGMA quick_check').get().quick_check, 'ok', 'INVALID_SQLITE');
  const names = source
    .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'")
    .all()
    .map((r) => r.name);
  const state = await inventory(async (sql) => source.prepare(sql).all(), false);
  const specs = registry(modules);
  const current = plan(specs, tenant, state);
  const installed = current.filter((item) => item.current > 0);
  const known = [
    ...tables,
    ...installed.map((item) => item.table),
    ...(installed.length ? [ledger] : []),
  ];
  assert.ok(
    names.every((name) => known.includes(name)) && tables.every((t) => names.includes(t)),
    'UNSUPPORTED_SOURCE_SCHEMA',
  );
  assert.ok(
    source.prepare(`SELECT id FROM ${POLICY} WHERE organization_id=? LIMIT 1`).get(tenant),
    'SOURCE_TENANT_NOT_FOUND',
  );
  for (const table of known) {
    assert.ok(
      !source
        .prepare(`SELECT 1 FROM "${table}" WHERE organization_id IS NOT ? LIMIT 1`)
        .get(tenant),
      'SOURCE_TENANT_MISMATCH',
    );
  }
  const previous = new Map();
  for (const [key, spec] of specs) {
    const match = installed.find((item) => item.table === spec.table);
    if (match) previous.set(key, { ...spec, versions: spec.versions.slice(0, match.current) });
  }
  return { specs, previous, installed };
}

function canonical(row, types) {
  const result = {};
  for (const [key, value] of Object.entries(row)) {
    const type = types[key];
    if (value == null) result[key] = null;
    else if (type === 'timestamp with time zone') result[key] = new Date(value).toISOString();
    else if (type === 'numeric') {
      const n = Number(value);
      assert.ok(Number.isSafeInteger(n), 'INVALID_SOURCE_NUMBER');
      result[key] = n;
    } else if (type === 'date') result[key] = String(value).slice(0, 10);
    else result[key] = value;
  }
  return result;
}

async function copyTable(source, tx, table) {
  const typeRows = await tx('information_schema.columns')
    .select('column_name', 'data_type')
    .where('table_schema', tx.raw('current_schema()'))
    .andWhere('table_name', table);
  const types = Object.fromEntries(typeRows.map((c) => [c.column_name, c.data_type]));
  const columns = source
    .prepare(`PRAGMA table_info("${table}")`)
    .all()
    .map((c) => c.name);
  assert.ok(
    columns.length === typeRows.length && columns.every((c) => Object.hasOwn(types, c)),
    'UNSUPPORTED_SOURCE_COLUMNS',
  );
  const select = source.prepare(`SELECT * FROM "${table}" ORDER BY id`);
  let batch = [],
    count = 0;
  async function flush() {
    if (!batch.length) return;
    await tx(table).insert(batch);
    const saved = await tx(table)
      .whereIn(
        'id',
        batch.map((r) => r.id),
      )
      .select('*');
    const byId = new Map(saved.map((r) => [r.id, r]));
    for (const row of batch) {
      assert.ok(byId.has(row.id), 'MIGRATION_MISSING_ROW');
      assert.deepEqual(
        canonical(byId.get(row.id), types),
        canonical(row, types),
        'MIGRATION_VALUE_MISMATCH',
      );
    }
    count += batch.length;
    batch = [];
  }
  for (const row of select.iterate()) {
    batch.push({ ...row });
    if (batch.length === pageSize) await flush();
  }
  await flush();
  const result = await tx(table).count({ n: '*' }).first();
  assert.equal(Number(result.n), count, 'MIGRATION_COUNT_MISMATCH');
  return count;
}

export async function migrateSqlite({ filename, postgresUrl, tenant, modules = [] }) {
  assert.ok(
    typeof filename === 'string' && filename && postgresUrl,
    'MIGRATION_ARGUMENTS_REQUIRED',
  );
  assert.ok(typeof tenant === 'string' && /^[a-z][a-z0-9_-]{0,39}$/.test(tenant), 'INVALID_TENANT');
  const source = new DatabaseSync(filename, { readOnly: true });
  try {
    const { specs, previous, installed } = await inspect(source, tenant, modules);
    const engine = await openEngine({ postgresUrl, tenant }, models);
    try {
      const knex = engine.getDriverForObject(POLICY).getKnex();
      return await knex.transaction(async (tx) => {
        for (const table of tables) assert.ok(!(await tx(table).first('id')), 'TARGET_NOT_EMPTY');
        const counts = {};
        for (const table of tables) counts[table] = await copyTable(source, tx, table);
        if (specs.size) {
          const state = await readState(tx);
          const existing = plan(specs, tenant, state);
          for (const item of existing)
            if (item.current) {
              assert.ok(!(await tx(item.table).first('id')), 'TARGET_NOT_EMPTY');
            }
          // Recreate the source versions before copying. A newer destination
          // must not reinterpret older columns or silently discard a field.
          if (installed.length) {
            await reconcile(tx, previous, tenant, 'apply');
            for (const item of installed)
              counts[item.table] = await copyTable(source, tx, item.table);
          }
          await reconcile(tx, specs, tenant, 'apply');
        }
        return counts;
      });
    } finally {
      await engine.destroy();
    }
  } finally {
    source.close();
  }
}
if (import.meta.main) {
  try {
    const filename = process.argv.slice(2).filter((arg) => arg !== '--');
    assert.equal(filename.length, 1, 'MIGRATION_ARGUMENTS_REQUIRED');
    const counts = await migrateSqlite({
      filename: filename[0],
      postgresUrl: process.env.DATABASE_URL,
      tenant: process.env.BP_TENANT ?? 'demo',
    });
    console.log('迁移完成，已逐行回读核验', counts);
  } catch (e) {
    console.error(
      '迁移失败',
      /^[A-Z_]+$/.test(e.message) ? e.message : (e.code ?? 'IMPORT_FAILED'),
    );
    process.exitCode = 1;
  }
}
