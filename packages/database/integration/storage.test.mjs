import { test } from 'node:test';
import { mkdtemp, rm, readFile, copyFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import pg from 'pg';
import { openDatabase } from '@ideal-link/database';
import { migrateSqlite } from '../migrate.mjs';
import { config } from '../examples/sdk.mjs';
import { initial } from '../../../apps/api/build/src/seed.js';

const postgresUrl = process.env.PG_TEST_URL;
const prefix = process.env.BP_TEST_PREFIX;
assert.ok(postgresUrl && /^check[a-f0-9]{20}$/.test(prefix), 'USE_TEST_POSTGRES');
const payment = 'res_payment';
const operations = ['apply', 'approve', 'review', 'pay'];
const buyer = { userId: 'lin', postId: 'buyer' };
const director = { userId: 'li', postId: 'director' };
const amount = 3456789012;
const apply = {
  arrayId: payment,
  number: '付款001',
  expectedVersion: 0,
  definitionVersion: 2,
  requestId: 'payment_01',
  action: 'apply',
  values: {
    currency: 'CNY',
    payer: '集团',
    payee: '建材厂',
    requested_cents: amount,
    purpose: '材料采购',
    project: '一期',
    quantity: 101,
    contract: 'HT-001',
  },
};
const fact = { arrayId: 'goods-A', action: 'check', requestId: 'same', values: { quantity: 5 } };

async function setup(db) {
  const commands = [
    [
      'platform',
      {
        op: 'publish',
        label: '款项',
        sourceVersion: 0,
        fields: { contract: { type: 'text', max: 48, label: '合同编号' } },
        required: ['contract'],
      },
    ],
    ['platform', { op: 'grant', target: 'gongwuhou', actions: operations, extend: true }],
    [
      'product',
      {
        op: 'publish',
        sourceVersion: 1,
        label: '工程款',
        fields: { project: { type: 'text', max: 48, label: '项目' } },
        required: ['project'],
      },
    ],
    ['product', { op: 'grant', target: 'ideal', actions: operations, extend: true }],
    [
      'enterprise',
      {
        op: 'publish',
        sourceVersion: 1,
        label: '材料款',
        organizationVersion: 1,
        fields: { quantity: { type: 'integer', unit: '件', label: '数量' } },
        required: ['quantity'],
        readers: ['director'],
        assignments: { apply: 'buyer', approve: 'manager', review: 'finance', pay: 'cashier' },
      },
    ],
  ];
  for (const [revision, [scope, command]] of commands.entries()) {
    await db.resources.execute(scope, {
      key: 'payment',
      revision,
      requestId: 'cfg_' + revision,
      ...command,
    });
  }
}

async function inspect(db) {
  const user = db.forActor(director);
  return {
    catalog: await db.resources.catalog('enterprise'),
    organization: await db.organization.snapshot(),
    events: await db.events.read(),
    cursor: await db.events.checkpoint('check.v1'),
    directory: await user.arrayDirectory(),
    matter: await user.getMatter(payment, apply.number),
    audit: await user.listOperations({ arrayId: payment, ownerPath: ['project'] }),
    totals: await user.paymentTotals(payment),
    detail: await user.queryRows({
      arrayId: payment,
      grain: 'actions',
      select: [
        '$month',
        '$day',
        '$ownerDuty',
        '$operatorDuty',
        '$definitionVersion',
        'quantity',
        'project',
      ],
      where: [{ field: 'quantity', op: 'gt', value: 100 }],
    }),
    metrics: await user.combine({
      sources: [
        {
          arrayId: payment,
          grain: 'current',
          measures: {
            total: { op: 'sum', field: 'requested_cents' },
            items: { op: 'sum', field: 'quantity' },
          },
        },
      ],
      groupBy: ['project'],
    }),
    structure: await user.queryRows({
      arrayId: 'base:appointment',
      grain: 'current',
      select: ['user', 'post'],
    }),
  };
}

test('SQLite 历史、数组版本和消费进度迁移后可继续核定，金额超过 32 位，重复导入被拒绝', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'bp-import-'));
  const tenant = prefix + '_import';
  const filename = join(directory, tenant + '.sqlite');
  const opts = { tenant, organization: initial(), resume: true };
  let db = await openDatabase({ ...opts, directory });
  t.after(async () => {
    await db.close();
    await rm(directory, { recursive: true, force: true });
  });
  await setup(db);
  const receipt = await db.forActor(buyer).operate(apply);
  await db.events.consume('check.v1', async () => 'applied', 3);
  const before = await inspect(db);
  assert.equal(before.metrics.rows[0].total, amount);
  assert.equal(before.audit.rows.length, 1);
  assert.equal(before.detail.rows[0].quantity, 101);
  await db.close();
  const bytes = await readFile(filename);
  const migrate = () => migrateSqlite({ filename, tenant, postgresUrl });
  await assert.rejects(
    openDatabase({ ...opts, postgresUrl, requireExisting: true }),
    /POSTGRES_MIGRATION_REQUIRED/,
  );
  await assert.rejects(
    migrateSqlite({ filename, tenant: prefix + '_wrong', postgresUrl }),
    /SOURCE_TENANT_NOT_FOUND/,
  );
  const counts = await migrate();
  assert.equal(counts.gwy_payment, 1);
  assert.equal(counts.gwy_resource_revision, 5);
  assert.deepEqual(await readFile(filename), bytes);
  await assert.rejects(migrate(), /TARGET_NOT_EMPTY/);
  db = await openDatabase({ ...opts, postgresUrl, requireExisting: true });
  assert.deepEqual(db.storage, { engine: 'postgres', initialized: false });
  assert.deepEqual(await inspect(db), before);
  assert.deepEqual(await db.forActor(buyer).operate(apply), receipt);
  const manager = db.forActor({ userId: 'wang', postId: 'manager' });
  await manager.operate({
    ...apply,
    action: 'approve',
    requestId: 'payment_02',
    expectedVersion: 1,
    values: { approved_cents: amount - 12 },
  });
  await db.close();
  db = await openDatabase({ ...opts, postgresUrl });
  const d = db.forActor(director);
  assert.equal((await d.paymentTotals(payment)).approved_cents, amount - 12);
  assert.equal((await d.listOperations({ arrayId: payment })).rows.length, 2);
  await db.resources.execute('platform', {
    revision: 5,
    key: 'payment',
    op: 'revoke',
    target: 'gongwuhou',
    requestId: 'revoke',
  });
  await assert.rejects(d.getMatter(payment, apply.number), /ARRAY_FORBIDDEN/);
});

test('后段有坏数据时整批回滚，不覆盖原文件，可在修复后重做', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'bp-retry-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const tenant = prefix + '_retry',
    filename = join(directory, tenant + '.sqlite'),
    bad = join(directory, 'broken.sqlite');
  const db = await openDatabase({ tenant, organization: config(), directory });
  try {
    await db.forActor(buyer).recordFact(fact);
  } finally {
    await db.close();
  }
  await copyFile(filename, bad);
  const corrupted = new DatabaseSync(bad);
  corrupted.exec('UPDATE gwy_org_policy SET version_no=1.25');
  corrupted.close();
  await assert.rejects(
    migrateSqlite({ filename: bad, tenant, postgresUrl }),
    /INVALID_SOURCE_NUMBER|MIGRATION_VALUE_MISMATCH/,
  );
  const counts = await migrateSqlite({ filename, tenant, postgresUrl });
  assert.equal(counts.gwy_operation, 1);
});

test('同租户排他、跨租户独立、失败事务不产生事件、数据库引用检查和联合统计', async (t) => {
  const tenant = prefix + '_alpha';
  const organization = JSON.parse(JSON.stringify(config()));
  const extension = { type: 'text', target: 'user', label: '经办人', max: 48 };
  organization.people.push({ id: 'visitor', name: '访客' });
  organization.baseAccess = {
    user: { posts: { buyer: { scope: 'company', read: ['id', 'name'] } } },
  };
  organization.factDefinitions[0].fields.person = extension;
  organization.factDefinitions[0].actions.check.write.push('person');
  for (const grant of [
    organization.arrays[0].company,
    organization.arrays[0].departments.project,
    organization.arrays[0].posts.buyer,
  ]) {
    grant.read.push('person');
    grant.write.push('person');
  }
  const opts = { tenant, organization, postgresUrl, resume: true };
  const db = await openDatabase(opts);
  t.after(() => db.close());
  assert.deepEqual(db.storage, { engine: 'postgres', initialized: true });
  await assert.rejects(openDatabase(opts), /ALREADY_OPEN/);
  const other = await openDatabase({ ...opts, tenant: prefix + '_beta' });
  t.after(() => other.close());
  const visitor = { ...fact, values: { quantity: 5, person: 'visitor' } };
  const person = db.forActor(buyer);
  const check = new pg.Client({ connectionString: postgresUrl });
  await check.connect();
  t.after(() => check.end());
  const table = '"bp_' + tenant + '".gwy_unit_change';
  await check.query(`ALTER TABLE ${table} ADD CONSTRAINT reject_qty CHECK(unit_key<>'quantity')`);
  await assert.rejects(person.recordFact(visitor));
  assert.deepEqual((await db.events.read()).rows, []);
  assert.deepEqual((await person.listOperations()).rows, []);
  await check.query(`ALTER TABLE ${table} DROP CONSTRAINT reject_qty`);
  await person.recordFact(visitor);
  const second = other.forActor(buyer);
  assert.deepEqual((await second.listOperations()).rows, []);
  await second.recordFact({ ...fact, values: { quantity: 12 } });
  assert.equal((await person.listOperations()).rows[0].changes.quantity.after, 5);
  const plan = {
    groupBy: ['$ownerDepartment'],
    sources: [
      {
        arrayId: 'goods-A',
        grain: 'actions',
        measures: { total: { op: 'sum', field: 'quantity' } },
      },
      { arrayId: 'base:appointment', grain: 'current', measures: { people: { op: 'count' } } },
    ],
  };
  assert.equal((await person.combine(plan)).rows[0].total, 5);
  await assert.rejects(
    db.organization.execute(
      { adminId: 'tester', name: '管理员' },
      {
        requestId: 'delete_ref',
        expectedVersion: 1,
        reason: '检验引用',
        changes: [{ op: 'remove', kind: 'user', id: 'visitor' }],
      },
    ),
    /ORG_IN_USE/,
  );
});

test('发布请假并并发审批，复用既有表列，按版本只记一条有效决定', async (t) => {
  const tenant = prefix + '_flow';
  const db = await openDatabase({ tenant, organization: initial(), postgresUrl });
  t.after(() => db.close());
  const check = new pg.Client({ connectionString: postgresUrl });
  await check.connect();
  t.after(() => check.end());
  const schema = async () =>
    (
      await check.query(
        'SELECT table_name, column_name, data_type FROM information_schema.columns WHERE table_schema=$1 ORDER BY table_name, ordinal_position',
        ['bp_' + tenant],
      )
    ).rows;
  const before = await schema();
  assert.ok(before.some((r) => r.table_name === 'gwy_payment'));
  const config = JSON.parse(
    await readFile(
      new URL('../../../apps/platform-admin/src/templates/leave.json', import.meta.url),
      'utf8',
    ),
  );
  const actions = Object.keys(config.workflow);
  const publish = {
    op: 'publish',
    sourceVersion: 1,
    label: config.label,
    fields: {},
    required: [],
  };
  const grant = { op: 'grant', actions, extend: false };
  let revision = 0;
  for (const [scope, cmd] of [
    ['platform', { ...publish, ...config, sourceVersion: 0 }],
    ['platform', { ...grant, target: 'gongwuhou' }],
    ['product', publish],
    ['product', { ...grant, target: 'ideal' }],
    [
      'enterprise',
      {
        ...publish,
        organizationVersion: 1,
        assignments: { apply: 'buyer', approve: 'manager', reject: 'manager', close: 'buyer' },
        readers: ['director'],
      },
    ],
  ]) {
    await db.resources.execute(scope, {
      ...cmd,
      key: 'absence',
      requestId: 'cfg' + revision,
      revision: revision++,
    });
  }
  const id = { arrayId: 'res_absence', number: 'QJ-001', definitionVersion: 1 };
  const applicant = db.forActor(buyer);
  const reviewer = db.forActor({ userId: 'wang', postId: 'manager' });
  await applicant.operate({
    ...id,
    requestId: 'a',
    action: 'apply',
    expectedVersion: 0,
    values: {
      category: '事假',
      start_day: '2026-12-21',
      end_day: '2026-12-23',
      requested_days: 3,
      reason: '搬家',
    },
  });
  const outcomes = await Promise.allSettled([
    reviewer.operate({
      ...id,
      requestId: 'b',
      action: 'approve',
      expectedVersion: 1,
      values: { approved_days: 2 },
    }),
    reviewer.operate({
      ...id,
      requestId: 'c',
      action: 'reject',
      expectedVersion: 1,
      values: { rejection: '改期' },
    }),
  ]);
  assert.equal(outcomes.filter((r) => r.status === 'fulfilled').length, 1);
  assert.match(outcomes.find((r) => r.status === 'rejected').reason.message, /STALE_MATTER/);
  assert.equal((await applicant.getMatter(id.arrayId, id.number, 1)).state, '待审批');
  assert.equal((await applicant.getMatter(id.arrayId, id.number)).version, 2);
  assert.equal((await applicant.listOperations({ arrayId: id.arrayId })).rows.length, 2);
  const after = await schema();
  assert.deepEqual(after, before);
  t.diagnostic(
    '发布前后表结构相同，共 ' +
      new Set(after.map((r) => r.table_name)).size +
      ' 张表、' +
      after.length +
      ' 列',
  );
});
