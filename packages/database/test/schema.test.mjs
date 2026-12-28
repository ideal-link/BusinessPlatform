import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { openDatabase, migrateSqlite } from '@ideal-link/database';
import { defineModel, field, manageSchemas } from '@ideal-link/database/schema';
import { config } from '../examples/sdk.mjs';

const pg = process.env.BP_SCHEMA_PG_URL;
const prefix = process.env.BP_TEST_PREFIX;
if (pg) assert.match(prefix, /^check[a-f0-9]{20}$/);
const actor = { userId: 'lin', postId: 'buyer' };
const owner = 'enterprise.stock';
const first = {
  version: 1,
  add: { name: field.text(), qty: field.integer() },
  indexes: [{ fields: ['name'] }],
};
const next = {
  version: 2,
  rename: { name: 'product' },
  add: { quality: field.enum(['good', 'bad']), date: field.datetime({ required: false }) },
  backfill: { quality: 'good' },
  indexes: [{ fields: ['quality'] }],
};
const v1 = defineModel({ name: 'item', versions: [first] });
const v2 = defineModel({ name: 'item', versions: [first, next] });
const models = (model) => [{ owner, model }];
async function setup(t, suffix) {
  const directory = await mkdtemp(join(tmpdir(), 'p0-schema-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const tenant = pg ? prefix + '_' + suffix : suffix;
  const local = { directory, tenant };
  const target = pg ? { postgresUrl: pg, tenant } : local;
  const open = (model, mode = 'apply', storage = target) =>
    openDatabase({
      ...storage,
      organization: config(),
      resume: true,
      schemas: { models: models(model), mode },
    });
  return { local, target, open };
}

test('模型限定标识符、所有权、类型及有序升级，不能传 SQL 或无回填加必填项', async () => {
  for (const patch of [
    { version: 3 },
    { add: { created_by: field.text() } },
    { add: { 'custom.name': field.integer() } },
    { rename: { name: 'qty' } },
    { rename: { missing: 'valid' } },
    { sql: 'unsupported' },
    { add: { quality: field.text() }, backfill: {} },
    { backfill: { quality: 'unknown' } },
    { indexes: [{ fields: ['unknown'] }] },
  ])
    assert.throws(() => defineModel({ name: 'item', versions: [first, { ...next, ...patch }] }));
  const target = { tenant: 'check', directory: '.' };
  await assert.rejects(
    manageSchemas('check', [...models(v2), ...models(v1)], target),
    /DUPLICATE_MODEL/,
  );
  await assert.rejects(
    manageSchemas('check', [{ owner: 'other.stock', model: v1 }], target),
    /INVALID_MODEL_OWNER/,
  );
  assert.throws(() => defineModel({ ...v1, owner: 'enterprise.other' }), /INVALID_MODEL/);
});

test('只读预览、受控迁移、重放、跨模块隔离与历史校验', async (t) => {
  const { open, target, local } = await setup(t, 'history');
  assert.equal((await manageSchemas('diff', models(v1), target))[0].current, 0);
  assert.deepEqual(await readdir(local.directory), []);
  await manageSchemas('migrate', models(v1), target);
  const db = await open(v1, 'verify');
  const client = db.forActor(actor);
  const a = client.model(owner, v1);
  const original = await a.create({ name: 'steel', qty: 38 });
  assert.equal(original.created_by, 'lin');
  assert.equal(original.organization_id, target.tenant);
  await assert.rejects(client.model('enterprise.other', v1).list({}), /MODEL_FORBIDDEN/);
  await assert.rejects(client.model(owner, structuredClone(v1)).list({}), /MODEL_FORBIDDEN/);
  await assert.rejects(
    a.create({ name: 'other', qty: 1, created_by: 'ma' }),
    /UNKNOWN_MODEL_FIELD/,
  );
  await assert.rejects(a.list({ organization_id: 'other' }), /UNKNOWN_MODEL_FIELD/);
  await assert.rejects(a.create({ name: 'missing' }), /REQUIRED_MODEL_FIELD/);
  await assert.rejects(a.update(original.id, {}, { qty: '10' }), /INVALID_MODEL_VALUE/);
  await db.close();
  const filename = join(local.directory, target.tenant + '.sqlite');
  const bytes = pg ? undefined : await readFile(filename);
  assert.equal((await manageSchemas('diff', models(v2), target))[0].pending[0].version, 2);
  if (bytes) assert.deepEqual(await readFile(filename), bytes);
  await assert.rejects(open(v2, 'verify'), /MODEL_MIGRATION_REQUIRED/);
  await manageSchemas('migrate', models(v2), target);
  await manageSchemas('migrate', models(v2), target);
  assert.deepEqual(await manageSchemas('diff', models(v2), target), []);
  const upgraded = await open(v2, 'verify');
  const items = upgraded.forActor(actor).model(owner, v2);
  const [row] = await items.list({ quality: 'good' });
  assert.equal(row.id, original.id);
  assert.equal(row.product, 'steel');
  assert.equal(row.qty, 38);
  assert.equal(row.date, null);
  assert.equal(row.name, undefined);
  assert.equal(await items.update(original.id, { quality: 'bad' }, { qty: 1 }), false);
  assert.equal(await items.update(original.id, { quality: 'good' }, { qty: 40 }), true);
  await upgraded.close();
  await assert.rejects(open(v1), /MODEL_DOWNGRADE/);
  await assert.rejects(manageSchemas('migrate', [], target), /UNREGISTERED_MODEL_TABLE/);
  const edited = defineModel({ name: 'item', versions: [{ ...first, indexes: [] }, next] });
  await assert.rejects(open(edited), /MODEL_HISTORY_CHANGED/);
});

test('唯一索引冲突时，改名、增列、数据与账本一起回滚', async (t) => {
  const { open, target } = await setup(t, 'rollback');
  const db = await open(v1);
  const a = db.forActor(actor).model(owner, v1);
  for (const qty of [1, 2]) await a.create({ name: 'same', qty });
  await db.close();
  const invalid = defineModel({
    name: 'item',
    versions: [
      first,
      { ...next, indexes: [{ fields: ['qty', 'quality'] }, { fields: ['quality'], unique: true }] },
    ],
  });
  await assert.rejects(manageSchemas('migrate', models(invalid), target), /unique/i);
  const prior = await open(v1, 'verify');
  assert.equal((await prior.forActor(actor).model(owner, v1).list({ name: 'same' })).length, 2);
  await prior.close();
  assert.equal((await manageSchemas('status', models(v2), target))[0].current, 1);
});

test('带业务表的旧 SQLite 数据导入 PostgreSQL 后再升级到新版本', { skip: !pg }, async (t) => {
  const { target, local, open } = await setup(t, 'modelimport');
  const db = await open(v1, 'apply', local);
  const old = await db.forActor(actor).model(owner, v1).create({ name: '木材', qty: 5 });
  await db.close();
  const counts = await migrateSqlite({
    ...target,
    filename: join(local.directory, target.tenant + '.sqlite'),
    modules: models(v2),
  });
  assert.equal(counts.biz_enterprise__stock__item, 1);
  const upgraded = await open(v2, 'verify');
  const [result] = await upgraded.forActor(actor).model(owner, v2).list({});
  assert.equal(result.id, old.id);
  assert.equal(result.product, '木材');
  assert.equal(result.quality, 'good');
  await upgraded.close();
});
