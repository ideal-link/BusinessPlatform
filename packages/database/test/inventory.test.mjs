import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pg from 'pg';
import { openDatabase, migrateSqlite } from '@ideal-link/database';
import { defineModel, field, manageSchemas } from '@ideal-link/database/schema';
import { config } from '../examples/sdk.mjs';
import {
  issue,
  owner,
  arrayId,
  buyer,
  manager,
  authorize,
  totals,
} from '../examples/inventory.mjs';

const postgresUrl = process.env.BP_SCHEMA_PG_URL;
const prefix = process.env.BP_TEST_PREFIX;
if (postgresUrl) assert.match(prefix, /^check[a-f0-9]{20}$/);
const models = [{ owner, model: issue }];

async function setup(t, suffix, organization = config()) {
  const directory = await mkdtemp(join(tmpdir(), 'inventory-test-'));
  const tenant = postgresUrl ? prefix + '_' + suffix : suffix;
  const source = { tenant, directory };
  const target = postgresUrl ? { tenant, postgresUrl } : source;
  const filename = join(directory, tenant + '.sqlite');
  let db;
  const close = async () => {
    if (db) await db.close();
    db = null;
  };
  t.after(async () => {
    try {
      await close();
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });
  const open = async (storage = target, model = issue) => {
    await close();
    db = await openDatabase({
      ...storage,
      resume: true,
      organization,
      schemas: { models: [{ owner, model }], mode: 'apply' },
    });
    return db;
  };
  return { open, close, filename, source, target, tenant };
}

test('库存领用未映射金额时，定义、注册、迁移均拒绝。新增列和改名也要校验', async (t) => {
  const { target } = await setup(t, 'missing');
  const bad = structuredClone(issue);
  delete bad.versions[0].reporting.arrays.issue.units.amount;
  const missing = /UNMAPPED_BUSINESS_FIELDS amount_cents/;
  assert.throws(() => defineModel(bad), missing);
  for (const command of ['check', 'generate', 'diff', 'migrate'])
    await assert.rejects(manageSchemas(command, [{ owner, model: bad }], target), missing);
  assert.equal((await manageSchemas('diff', models, target))[0].current, 0);
  const later = structuredClone(issue);
  later.versions.push(
    { version: 2, add: { tax: field.integer({ required: false }) } },
    { version: 3, rename: { tax: 'tax_cents' } },
  );
  assert.throws(() => defineModel(later), /UNMAPPED_BUSINESS_FIELDS tax_cents/);
  const optional = {
    kind: 'mixed',
    reportingFields: ['qty', 'amount_cents'],
    privateFields: ['tax_cents'],
  };
  defineModel({ ...later, classification: optional });
  assert.throws(
    () =>
      defineModel({
        ...later,
        classification: {
          ...optional,
          reportingFields: ['qty'],
          privateFields: ['tax_cents', 'amount_cents'],
        },
      }),
    /MIXED_MODEL_MAPPING_MISMATCH/,
  );
});

test('领用 9 件、次日改为 14 件，保留原始数量、金额、两次人员岗位、时间和授权边界', async (t) => {
  const { open } = await setup(t, 'stockhistory');
  let db = await open();
  const worker = db.forActor(buyer);
  const supervisor = db.forActor(manager);
  const items = worker.model(owner, issue);
  const edits = supervisor.model(owner, issue);
  const at = Date.parse('2026-12-01T02:00:00Z');
  t.mock.timers.enable({ apis: ['Date'], now: at });
  await assert.rejects(items.create({ qty: 9 }), /REQUIRED_MODEL_FIELD/);
  const { id } = await items.create({ qty: 9, amount_cents: 10000 });
  const query = { arrayId, recordId: id };
  await assert.rejects(supervisor.moduleHistory(query), /ARRAY_FORBIDDEN/);
  await authorize(db);
  await assert.rejects(worker.moduleHistory(query), /DETAIL_FORBIDDEN/);
  assert.equal((await totals(worker, 'original')).rows[0].pieces, 9);
  t.mock.timers.tick(86400000);
  assert.equal(await edits.update(id, { qty: 8 }, { qty: 20 }), false);
  assert.equal(await edits.update(id, { qty: 9 }, { qty: 14, amount_cents: 10000 }), true);
  assert.equal(await edits.update(id, { qty: 9 }, { qty: 14 }), false);
  assert.equal(await edits.update(id, {}, { qty: 14 }), true);
  await edits.list({ id });
  t.mock.timers.reset();
  db = await open();
  const reader = db.forActor(manager);
  const history = await reader.moduleHistory(query);
  const [first, second] = history.rows;
  assert.equal(history.rows.length, 2);
  assert.equal(first.action, 'create');
  assert.equal(first.operator.user.id, 'lin');
  assert.equal(first.operator.post.id, 'buyer');
  assert.equal(first.operator.department.id, 'project');
  assert.equal(first.operator.policy, 1);
  assert.equal(first.at, new Date(at).toISOString());
  assert.deepEqual(first.changes.quantity, { initial: true, before: null, after: 9 });
  assert.equal(first.changes.amount.after, 10000);
  assert.equal(second.version, 2);
  assert.equal(second.action, 'update');
  assert.equal(second.operator.user.id, 'ma');
  assert.equal(second.operator.post.id, 'manager');
  assert.equal(second.at, new Date(at + 86400000).toISOString());
  assert.deepEqual(second.changes, { quantity: { initial: false, before: 9, after: 14 } });
  assert.equal((await reader.moduleHistory({ ...query, limit: 1 })).next, 1);
  assert.deepEqual((await reader.moduleHistory({ ...query, offset: 1 })).rows, [second]);
  for (const [grain, pieces] of [
    ['original', 9],
    ['current', 14],
  ]) {
    assert.deepEqual((await totals(reader, grain)).rows, [
      { $ownerDepartment: 'project', $day: '2026-12-01', records: 1, pieces, cents: 10000 },
    ]);
    const rows = await reader.queryRows({
      arrayId,
      grain,
      where: [{ field: 'quantity', op: 'eq', value: pieces }],
      select: ['quantity', 'amount'],
    });
    assert.deepEqual(rows.rows, [{ $event: id, quantity: pieces, amount: 10000 }]);
  }
  const { revision, target } = await db.resources.catalog('product');
  await db.resources.execute('product', {
    revision,
    target,
    key: 'inventory',
    requestId: 'revoke',
    op: 'reportAccess',
    access: 'none',
    minimum: 1,
  });
  await assert.rejects(reader.moduleHistory(query), /ARRAY_FORBIDDEN/);
  await assert.rejects(totals(reader, 'original'), /ARRAY_FORBIDDEN/);
});

test('业务事务中的领用单与变更历史一起提交或回滚', async (t) => {
  const { open } = await setup(t, 'stocktx');
  const db = await open();
  await authorize(db);
  const worker = db.forActor(buyer);
  const reader = db.forActor(manager);
  const id = await worker.transaction(owner, async (tx) => {
    const items = tx.model(issue);
    const record = await items.create({ qty: 9, amount_cents: 10000 });
    await items.update(record.id, { qty: 9 }, { qty: 14 });
    return record.id;
  });
  const query = { arrayId, recordId: id };
  const history = await reader.moduleHistory(query);
  assert.deepEqual(history.rows.map((row) => row.changes.quantity.after), [9, 14]);
  await assert.rejects(
    worker.transaction(owner, async (tx) => {
      const items = tx.model(issue);
      await items.update(id, { qty: 14 }, { qty: 20 });
      await items.update(id, { qty: 14 }, { qty: 21 });
    }),
    /TRANSITION_REJECTED/,
  );
  assert.equal((await worker.model(owner, issue).list({ id }))[0].qty, 14);
  assert.deepEqual(await reader.moduleHistory(query), history);
});

test('部门明细权限不能凭领用单号读取其他部门的现值、原值或变更记录', async (t) => {
  const org = config();
  org.departments.push({ id: 'other', name: '乙项目部' });
  org.posts.push({ id: 'otherpost', department: 'other', name: '乙项目材料员' });
  org.people.push({ id: 'wu', name: '小吴' });
  org.appointments.push({ user: 'wu', post: 'otherpost', from: '2020-01-01T00:00:00.000Z' });
  const { open } = await setup(t, 'stockscope', org);
  const db = await open();
  await authorize(db);
  const { id } = await db
    .forActor({ userId: 'wu', postId: 'otherpost' })
    .model(owner, issue)
    .create({ qty: 4, amount_cents: 1500 });
  const reviewer = db.forActor(manager);
  await assert.rejects(reviewer.moduleHistory({ arrayId, recordId: id }), /RECORD_NOT_FOUND/);
  for (const grain of ['current', 'original'])
    assert.deepEqual((await totals(reviewer, grain)).rows, []);
});

test('启用取数前的领用单保留现值，首次修改可查前值，不把修改人冒充成登记人', async (t) => {
  const { open, target } = await setup(t, 'stocklegacy');
  const { add, reporting } = issue.versions[0];
  const v1 = defineModel({
    name: issue.name,
    classification: { kind: 'private', reason: '旧版仅供库存模块使用' },
    versions: [{ version: 1, add }],
  });
  const v2 = defineModel({
    name: issue.name,
    classification: issue.classification,
    versions: [...v1.versions, { version: 2, reporting }],
  });
  const old = await open(target, v1);
  const { id } = await old.forActor(buyer).model(owner, v1).create({ qty: 9, amount_cents: 10000 });
  const db = await open(target, v2);
  await authorize(db);
  const reviewer = db.forActor(manager);
  const history = () => reviewer.moduleHistory({ arrayId, recordId: id });
  assert.deepEqual((await history()).rows, []);
  assert.equal((await totals(reviewer, 'current')).rows[0].pieces, 9);
  assert.equal(await reviewer.model(owner, v2).update(id, { qty: 9 }, { qty: 14 }), true);
  const { rows } = await history();
  assert.equal(rows.length, 1);
  assert.equal(rows[0].action, 'update');
  assert.equal(rows[0].operator.user.id, 'ma');
  assert.equal(rows[0].modelVersion, 2);
  assert.deepEqual(rows[0].changes.quantity, { initial: false, before: 9, after: 14 });
  assert.equal((await totals(reviewer, 'current')).rows[0].pieces, 14);
  assert.deepEqual((await totals(reviewer, 'original')).rows, []);
});

test('数元写入失败时当前行和运营动作一起回滚，重试只产生一条变更', async (t) => {
  const { open, close, filename, tenant } = await setup(t, 'stockatomic');
  let db = await open();
  await authorize(db);
  const { id } = await db
    .forActor(buyer)
    .model(owner, issue)
    .create({ qty: 9, amount_cents: 10000 });
  await close();
  async function fail(on) {
    if (postgresUrl) {
      const check = new pg.Client({ connectionString: postgresUrl });
      await check.connect();
      try {
        const table = '"bp_' + tenant + '".gwy_unit_change';
        await check.query(
          'ALTER TABLE ' +
            table +
            (on
              ? ' ADD CONSTRAINT reject_stock CHECK(sequence_no < 2)'
              : ' DROP CONSTRAINT reject_stock'),
        );
      } finally {
        await check.end();
      }
    } else {
      const file = new DatabaseSync(filename);
      try {
        file.exec(
          on
            ? "CREATE TRIGGER reject_stock BEFORE INSERT ON gwy_unit_change WHEN NEW.sequence_no>=2 BEGIN SELECT RAISE(ABORT,'reject_stock'); END"
            : 'DROP TRIGGER reject_stock',
        );
      } finally {
        file.close();
      }
    }
  }
  await fail(true);
  db = await open();
  await assert.rejects(
    db.forActor(manager).model(owner, issue).update(id, {}, { qty: 14 }),
    /reject_stock/,
  );
  await close();
  await fail(false);
  db = await open();
  const client = db.forActor(manager);
  const repo = client.model(owner, issue);
  assert.equal((await repo.list({ id }))[0].qty, 9);
  assert.equal((await client.moduleHistory({ arrayId, recordId: id })).rows.length, 1);
  assert.equal(await repo.update(id, { qty: 9 }, { qty: 14 }), true);
  assert.equal((await client.moduleHistory({ arrayId, recordId: id })).rows[1].version, 2);
});

test('SQLite 迁到 PostgreSQL 后仍可读取登记原值和修改人', { skip: !postgresUrl }, async (t) => {
  const { open, close, filename, source, target } = await setup(t, 'stockimport');
  const old = await open(source);
  await authorize(old);
  const { id } = await old
    .forActor(buyer)
    .model(owner, issue)
    .create({ qty: 9, amount_cents: 10000 });
  await old.forActor(manager).model(owner, issue).update(id, {}, { qty: 14 });
  const query = { arrayId, recordId: id };
  const expected = await old.forActor(manager).moduleHistory(query);
  await close();
  const counts = await migrateSqlite({ ...target, filename, modules: models });
  assert.equal(counts.gwy_operation, 2);
  assert.equal(counts.gwy_unit_change, 3);
  const restored = (await open()).forActor(manager);
  assert.deepEqual(await restored.moduleHistory(query), expected);
  assert.equal((await totals(restored, 'original')).rows[0].pieces, 9);
});
