import assert from 'node:assert/strict';
import { recoverAddresses } from './recover.mjs';
import { systemFields } from './model.mjs';

export const ledger = 'bp_model_versions';
const inventorySql = {
  pg: {
    tables:
      'select table_name as name from information_schema.tables where table_schema=current_schema()',
    columns:
      "select table_name as name,column_name as field,data_type as kind,is_nullable='NO' as required from information_schema.columns where table_schema=current_schema() and left(table_name,4)='biz_'",
    indexes:
      'select tablename as name,indexname as idx from pg_indexes where schemaname=current_schema()',
  },
  sqlite: {
    tables: "select name from sqlite_master where type='table'",
    columns: `select m.name as name,c.name as field,lower(c.type) as kind,c."notnull" as required
       from sqlite_master m join pragma_table_info(m.name) c where m.type='table' and substr(m.name,1,4)='biz_'`,
    indexes: "select tbl_name as name,name as idx from sqlite_master where type='index'",
  },
};

export async function inventory(read, pg) {
  const sql = pg ? inventorySql.pg : inventorySql.sqlite;
  const names = new Set((await read(sql.tables)).map((r) => r.name));
  return {
    names,
    columns: await read(sql.columns),
    indexes: await read(sql.indexes),
    history: names.has(ledger)
      ? await read('select * from bp_model_versions order by version')
      : [],
  };
}

function validateTable(state, spec, revision) {
  const columns = state.columns.filter((r) => r.name === spec.table);
  const expected = {
    ...Object.fromEntries(systemFields.map((k) => [k, { type: 'text' }])),
    ...revision.fields,
  };
  assert.ok(
    columns.length === Object.keys(expected).length &&
      columns.every(({ field, kind, required }) => {
        const f = expected[field];
        return (
          Object.hasOwn(expected, field) &&
          kind === (f.type === 'integer' ? 'integer' : 'text') &&
          !!required === (f.required !== false)
        );
      }),
    'MODEL_COLUMN_DRIFT',
  );
  for (const index of revision.indexes)
    assert.ok(
      state.indexes.some((r) => r.name === spec.table && r.idx === index.name),
      'MODEL_INDEX_DRIFT',
    );
}

// Reject an edited history, missing module, unowned pre-existing table or downgrade.
// The same planner is used for preview, deployment and application startup.
export function plan(registry, tenant, state) {
  const specs = [...registry.values()].sort((a, b) => a.table.localeCompare(b.table));
  const tables = new Set(specs.map((s) => s.table));
  for (const name of state.names)
    if (name.startsWith('biz_')) assert.ok(tables.has(name), 'UNREGISTERED_MODEL_TABLE');
  for (const r of state.history)
    assert.ok(
      r.organization_id === tenant && specs.some((s) => s.owner === r.owner && s.name === r.model),
      'MODEL_OWNERSHIP_MISMATCH',
    );
  return specs.map((spec) => {
    const history = state.history.filter((h) => h.owner === spec.owner && h.model === spec.name);
    assert.ok(history.length <= spec.versions.length, 'MODEL_DOWNGRADE');
    for (const [i, h] of history.entries())
      assert.ok(
        h.version === i + 1 && h.digest === spec.versions[i].digest,
        'MODEL_HISTORY_CHANGED',
      );
    assert.equal(state.names.has(spec.table), history.length > 0, 'MODEL_TABLE_CONFLICT');
    if (history.length) validateTable(state, spec, spec.versions[history.length - 1]);
    return {
      owner: spec.owner,
      model: spec.name,
      table: spec.table,
      current: history.length,
      target: spec.versions.length,
      pending: spec.versions
        .slice(history.length)
        .map(({ version, digest, add, rename, backfill, createIndexes, reporting }) => ({
          ...(reporting ? { reporting } : {}),
          version,
          digest,
          add,
          rename,
          backfill,
          createIndexes,
        })),
    };
  });
}
export function readState(tx) {
  const pg = tx.client.config.client === 'pg';
  return inventory(async (sql) => {
    const result = await tx.raw(sql);
    return pg ? result.rows : result;
  }, pg);
}
function column(builder, key, f) {
  const c = f.type === 'integer' ? builder.integer(key) : builder.text(key);
  if (f.required !== false) c.notNullable();
  return c;
}
async function apply(tx, tenant, item, step) {
  const { table, owner, model } = item;
  const { version, digest, add, rename, backfill, createIndexes } = step;
  if (version === 1) {
    await tx.schema.createTable(table, (b) => {
      for (const k of systemFields) b.text(k).notNullable();
      for (const [key, f] of Object.entries(add)) column(b, key, f);
      b.primary(['organization_id', 'id']);
    });
  } else {
    for (const [from, to] of Object.entries(rename))
      await tx.raw('ALTER TABLE ?? RENAME COLUMN ?? TO ??', [table, from, to]);
    for (const [key, f] of Object.entries(add)) {
      // Knex formats the typed, validated constant as a literal in the DDL.
      // ADD ... DEFAULT populates older rows even when the new field is required.
      await tx.schema.alterTable(table, (b) => {
        const c = column(b, key, f);
        if (Object.hasOwn(backfill, key)) c.defaultTo(backfill[key]);
      });
    }
  }
  if (step.reporting && version > 1) await recoverAddresses(tx, tenant, table, step.reporting);
  for (const index of createIndexes) {
    const keys = ['organization_id', ...index.fields];
    await tx.raw(
      'CREATE ' +
        (index.unique ? 'UNIQUE ' : '') +
        'INDEX ?? ON ?? (' +
        keys.map(() => '??').join(',') +
        ')',
      [index.name, table, ...keys],
    );
  }
  await tx(ledger).insert({
    organization_id: tenant,
    owner,
    model,
    version,
    digest,
    applied_at: new Date().toISOString(),
  });
}

export async function reconcile(tx, registry, tenant, mode) {
  assert.ok(mode === 'apply' || mode === 'verify', 'INVALID_SCHEMA_MODE');
  const before = await readState(tx);
  const changes = plan(registry, tenant, before);
  if (!changes.some((c) => c.pending.length)) return changes;
  assert.equal(mode, 'apply', 'MODEL_MIGRATION_REQUIRED');
  if (!before.names.has(ledger))
    await tx.schema.createTable(ledger, (b) => {
      for (const k of ['organization_id', 'owner', 'model', 'digest', 'applied_at'])
        b.text(k).notNullable();
      b.integer('version').notNullable();
      b.primary(['organization_id', 'owner', 'model', 'version']);
    });
  for (const item of changes) for (const step of item.pending) await apply(tx, tenant, item, step);
  const result = plan(registry, tenant, await readState(tx));
  assert.ok(
    result.every((m) => !m.pending.length),
    'MODEL_MIGRATION_INCOMPLETE',
  );
  return result;
}
