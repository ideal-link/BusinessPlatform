import assert from 'node:assert/strict';
import test from 'node:test';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { mkdtemp, rm } from 'node:fs/promises';
import { openDatabase } from '@ideal-link/database';
import { config } from '../examples/sdk.mjs';
import { openDataLayer } from '../data/service.mjs';
import { payment } from '../data/operations/payment.mjs';
import {
  paymentOrganization,
  identity,
  steps,
  command,
  at,
} from '../examples/payment-organization.mjs';

const lin = { userId: 'lin', postId: 'buyer' };
const ma = { userId: 'ma', postId: 'manager' };
const v1 = { arrayId: 'goods-A', requestId: 'one', action: 'check', values: { quantity: 12 } };
const v2 = { ...v1, requestId: 'two', definitionVersion: 2, values: { quantity: 8, batch: 'A02' } };
const query = {
  arrayId: 'goods-A',
  grain: 'actions',
  select: ['quantity', 'batch', '$definitionVersion'],
};
async function temp() {
  const directory = await mkdtemp(join(tmpdir(), 'gwy-sdk-'));
  return directory;
}
async function setup(t, initial = config()) {
  const directory = await temp();
  const handles = [];
  t.after(async () => {
    for (const handle of handles) await handle.close();
    await rm(directory, { recursive: true, force: true });
  });
  async function open(organization, tenant = 'example') {
    const db = await openDatabase({ directory, tenant, organization });
    handles.push(db);
    return db;
  }
  const db = await open(initial);
  return { db, buyer: db.forActor(lin), manager: db.forActor(ma), open };
}

test('SDK 在无职责配置下按岗办理，变更预览不写库，重启后按历史版本解释原值', async (t) => {
  const { db, buyer, manager, open } = await setup(t);
  assert.equal(manager.publishOrganization, undefined);
  assert.throws(() => db.forActor({ ...lin, postId: 'manager' }), /INACTIVE_POST/);
  const first = await buyer.recordFact(v1);
  const next = config(2);
  next.factDefinitions[0].actions.check.label = '收货确认';
  assert.deepEqual((await db.previewOrganization(next)).changes, [
    {
      definition: 'arrival',
      from: 1,
      to: 2,
      arrays: ['goods-A'],
      fields: ['quantity', 'batch'],
      actions: ['check'],
    },
  ]);
  assert.equal(manager.directory().policy, 1);
  await db.publishOrganization(next);
  assert.deepEqual(await buyer.recordFact(v1), first);
  await assert.rejects(buyer.recordFact({ ...v1, requestId: 'stale' }), /STALE_DEFINITION/);
  await assert.rejects(buyer.recordFact({ ...v2, values: { quantity: 8 } }), /MISSING_UNIT/);
  await buyer.recordFact(v2);
  await db.close();
  assert.throws(() => manager.directory(), /LAYER_CLOSED/);
  const restarted = (await open(next)).forActor(ma);
  assert.equal((await restarted.arrayDirectory(1))[0].fields.quantity.label, '清点数量');
  assert.equal((await restarted.arrayDirectory())[0].fields.quantity.label, '实收数量');
  assert.deepEqual(
    (await restarted.unitHistory('goods-A', 'batch')).rows.map((r) => [
      r.definitionVersion,
      r.field?.label,
      r.requiredFor,
    ]),
    [
      [2, '批次', ['check']],
      [1, undefined, []],
    ],
  );
  const { rows } = await restarted.queryRows(query);
  assert.deepEqual(
    rows.map((x) => [x.quantity, x.batch, x.$definitionVersion]),
    [
      [12, null, 1],
      [8, 'A02', 2],
    ],
  );
  assert.deepEqual(
    (await restarted.listOperations()).rows.map((r) => r.actionLabel),
    ['清点', '收货确认'],
  );
  const summary = await restarted.combine({
    sources: [
      {
        arrayId: 'goods-A',
        grain: 'actions',
        measures: {
          pieces: { op: 'sum', field: 'quantity' },
          batches: { op: 'count', field: 'batch' },
        },
      },
    ],
  });
  assert.deepEqual(summary.rows, [{ pieces: 20, batches: 1 }]);
  const other = (await open(config(), 'other')).forActor(ma);
  assert.equal(other.directory().policy, 1);
  assert.equal((await other.listOperations()).rows.length, 0);
});

test('同名变义、原地换单位、跳版、移除数元均拒绝，整个发布回滚', async (t) => {
  const { db, buyer, manager } = await setup(t);
  await buyer.recordFact(v1);
  for (const [patch, reason] of [
    [(s) => (s.fields.quantity.unit = '吨'), /ARRAY_MIGRATION_REQUIRED/],
    [(s) => (s.fields.quantity.meaning = '其他含义'), /ARRAY_MIGRATION_REQUIRED/],
    [
      (s) => (s.fields.quantity = { type: 'text', max: 10, label: '件数' }),
      /ARRAY_MIGRATION_REQUIRED/,
    ],
    [(s) => (s.version = 1), /STALE_DEFINITION_VERSION/],
    [(s) => (s.version = 3), /STALE_DEFINITION_VERSION/],
  ]) {
    const next = config(2);
    patch(next.factDefinitions[0]);
    await assert.rejects(db.previewOrganization(next), reason);
    await assert.rejects(db.publishOrganization(next), reason);
  }
  assert.equal(manager.directory().policy, 1);
  await db.publishOrganization(config(2));
  const bad = config();
  bad.version = 3;
  bad.factDefinitions[0].version = 3;
  await assert.rejects(db.publishOrganization(bad), /ARRAY_MIGRATION_REQUIRED/);
  assert.equal(manager.directory().policy, 2);
  assert.equal((await manager.queryRows(query)).rows[0].quantity, 12);
});

test('停用保留历史，读权撤销对旧目录、筛选、汇总和持有的 SDK 客户端立即生效', async (t) => {
  const { db, buyer, manager } = await setup(t);
  await db.publishOrganization(config(2));
  await buyer.recordFact(v2);
  const next = structuredClone(config(2));
  next.version = 3;
  const spec = next.factDefinitions[0];
  spec.version = 3;
  spec.fields.batch.retired = true;
  spec.actions.check.write = ['quantity'];
  spec.actions.check.required = ['quantity'];
  const a = next.arrays[0];
  for (const grant of [a.company, a.departments.project, a.posts.buyer]) grant.write = ['quantity'];
  await db.publishOrganization(next);
  assert.equal((await manager.queryRows(query)).rows[0].batch, 'A02');
  await assert.rejects(
    buyer.recordFact({ ...v2, definitionVersion: 3, requestId: 'new' }),
    /UNIT_WRITE_FORBIDDEN/,
  );
  next.version++;
  a.posts.manager.read = ['quantity'];
  await db.publishOrganization(next);
  assert.equal((await manager.arrayDirectory(2))[0].fields.batch, undefined);
  await assert.rejects(manager.unitHistory('goods-A', 'batch'), /UNIT_READ_FORBIDDEN/);
  await assert.rejects(
    manager.queryRows({
      ...query,
      select: ['quantity'],
      where: [{ field: 'batch', op: 'present' }],
    }),
    /UNIT_READ_FORBIDDEN/,
  );
  await assert.rejects(
    manager.combine({
      sources: [
        { arrayId: 'goods-A', grain: 'actions', measures: { n: { op: 'count', field: 'batch' } } },
      ],
    }),
    /UNIT_READ_FORBIDDEN/,
  );
  assert.equal((await manager.listOperations()).rows[0].changes.batch, undefined);
  next.version++;
  a.departments.project.enabled = false;
  await db.publishOrganization(next);
  await assert.rejects(buyer.recordFact(v2), /ARRAY_FORBIDDEN/);
  await assert.rejects(manager.queryRows(query), /ARRAY_FORBIDDEN/);
});

test('解除绑定再改实例 ID，不能绕过原始数元身份', async (t) => {
  const { db } = await setup(t);
  const paused = config();
  paused.version = 2;
  paused.arrays = [];
  paused.factDefinitions = [];
  await db.publishOrganization(paused);
  const changed = config();
  changed.version = 3;
  changed.arrays[0].id = 'other';
  changed.factDefinitions[0].fields.quantity.unit = '米';
  await assert.rejects(db.publishOrganization(changed), /ARRAY_MIGRATION_REQUIRED/);
});

test('职责变更不改变数组授权，无授权岗位仍不能写，有效任职是必要条件', async (t) => {
  const p = config();
  p.functions = [{ id: 'work', name: '收货', department: 'project' }];
  p.postFunctions = [{ id: 'postwork', parent: 'work', post: 'buyer', name: '收货' }];
  p.duties = [{ id: 'receive', parent: 'postwork', name: '收货' }];
  p.arrays[0].owner.duty = p.arrays[0].posts.buyer.duty = 'receive';
  const { db, buyer, manager } = await setup(t, p);
  await buyer.recordFact(v1);
  p.version++;
  p.duties[0].name = '点数';
  await db.publishOrganization(p);
  await buyer.recordFact({ ...v1, requestId: 'changed' });
  p.version++;
  p.duties = [];
  await db.publishOrganization(p);
  await buyer.recordFact({ ...v1, requestId: 'removed' });
  assert.deepEqual(
    (await manager.listOperations()).rows.map((x) => x.operator.duty?.name),
    ['收货', '点数', undefined],
  );
  p.version++;
  p.duties = [{ id: 'receive', parent: 'postwork', name: '收货' }];
  p.arrays[0].posts.buyer.enabled = false;
  await db.publishOrganization(p);
  await assert.rejects(buyer.recordFact(v1), /ARRAY_FORBIDDEN/);
  p.version++;
  p.appointments.shift();
  await db.publishOrganization(p);
  assert.throws(() => buyer.directory(), /INACTIVE_POST/);
});

function requireContract() {
  const next = paymentOrganization();
  next.version = 2;
  next.paymentExtension = {
    version: 2,
    fields: { contract: { type: 'text', label: '合同号', max: 15 } },
    actions: { pay: { write: ['contract'], required: ['contract'] } },
  };
  const { company, departments, posts } = next.arrays[0];
  for (const rule of [company, departments.hq, departments['finance-dept'], posts.cashier]) {
    rule.write = [...new Set(rule.actions.flatMap((k) => payment.actions[k].write)), 'contract'];
    if (rule !== posts.cashier) rule.read.push('contract');
  }
  posts.director.read.push('contract');
  return next;
}

test('付款中途加必填合同号，老单走原版，新单按新版，读写分离且金额不重复', async (t) => {
  const directory = await temp();
  const app = await openDataLayer({
    directory,
    tenant: 'site',
    organization: paymentOrganization(),
    clock: () => new Date(at('14:00')),
  });
  t.after(async () => {
    await app.close();
    await rm(directory, { recursive: true, force: true });
  });
  const submit = (i, changed = false, extra = {}) =>
    app.operate(identity(steps[i][1]), {
      ...command(steps[i], i),
      ...(changed ? { number: '付款002', requestId: 'v2-' + i, definitionVersion: 2 } : {}),
      values: { ...steps[i][3], ...extra },
    });
  const director = identity('director');
  await submit(0);
  await app.publishOrganization(requireContract());
  for (let i = 1; i < 4; i++) await submit(i);
  for (let i = 0; i < 3; i++) await submit(i, true);
  await assert.rejects(submit(3, true), /MISSING_UNIT/);
  assert.equal((await app.getMatter(director, 'pay-A', '付款002')).state, 'reviewed');
  await submit(3, true, { contract: 'HT01' });
  assert.equal(
    (await app.getMatter(identity('cashier'), 'pay-A', '付款002')).values.contract,
    undefined,
  );
  assert.equal((await app.getMatter(director, 'pay-A', '付款002', 3)).values.contract, null);
  assert.equal((await app.getMatter(director, 'pay-A', '付款002')).values.contract, 'HT01');
  const rows = (
    await app.queryRows(director, {
      arrayId: 'pay-A',
      grain: 'current',
      select: ['$definitionVersion', 'contract'],
    })
  ).rows;
  assert.deepEqual(
    rows.map((x) => [x.$definitionVersion, x.contract]),
    [
      [1, null],
      [2, 'HT01'],
    ],
  );
  assert.equal((await app.paymentTotals(director, 'pay-A')).paid_cents, 1920000);
});

test('集团和附建组织可独立查询，挂靠关系不授权，调整后仍可定位原始地址', async (t) => {
  const p = config();
  p.organizationLinks = [
    { id: 'parent', name: '示例集团', kind: 'group', anchor: 'builder' },
    { id: 'union', name: '示例附建组织', kind: 'affiliated', anchor: 'parent' },
  ];
  const { db, buyer, manager } = await setup(t, p);
  await buyer.recordFact(v1);
  const bad = structuredClone(p);
  bad.version = 2;
  bad.organizationLinks[0].anchor = 'union';
  await assert.rejects(db.publishOrganization(bad), /INVALID_ORGANIZATION_LINK/);
  p.version++;
  p.organizationLinks[1].anchor = 'builder';
  await db.publishOrganization(p);
  assert.equal(manager.directory().organizationLinks[1].anchor, 'builder');
  assert.equal(
    (await manager.listOperations()).rows[0].address.organizationLinks[1].anchor,
    'parent',
  );
  await assert.rejects(manager.recordFact(v1), /ACTION_FORBIDDEN/);
});
