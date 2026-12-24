import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { openDatabase } from '@ideal-link/database';
import { config } from '../examples/sdk.mjs';
const manager = { userId: 'ma', postId: 'manager' },
  buyer = { userId: 'lin', postId: 'buyer' };
const command = (expectedVersion, ...changes) => ({
  requestId: 'org_' + expectedVersion,
  expectedVersion,
  reason: '人事任命',
  changes,
});
const fact = { arrayId: 'goods-A', action: 'check', values: { quantity: 12 }, requestId: 'new1' };
const userRows = { arrayId: 'base:user', grain: 'current', select: ['id', 'name'] };
function setup() {
  const o = config();
  o.organizationManagers = ['manager'];
  o.baseAccess = {
    user: { posts: { manager: { scope: 'company', read: ['id', 'name'] } } },
    appointment: {
      posts: { manager: { scope: 'department', read: ['post', 'user', 'department'] } },
    },
  };
  return o;
}
async function fixture(t, organization = setup()) {
  const dir = await mkdtemp(join(tmpdir(), 'base-arrays-'));
  const handles = [];
  async function open() {
    const db = await openDatabase({ directory: dir, tenant: 'test', organization, resume: true });
    handles.push(db);
    return db;
  }
  t.after(async () => {
    for (const db of handles) await db.close();
    await rm(dir, { recursive: true, force: true });
  });
  return { open, db: await open(), file: join(dir, 'test.sqlite') };
}
test('人岗管理命令可预览、去重、重启和回查，未变的业务实例不产生新版本', async (t) => {
  const { db, open, file } = await fixture(t);
  const admin = db.organization,
    client = db.forActor(buyer);
  const cmd = command(
    1,
    { op: 'user', id: 'xia', name: '小夏' },
    { op: 'leave', post: 'buyer', user: 'lin' },
    { op: 'appoint', post: 'buyer', user: 'xia' },
  );
  await assert.rejects(admin.execute(buyer, cmd), /ADMIN_REQUIRED/);
  assert.equal((await admin.preview(manager, cmd)).organizationChanges.length, 3);
  assert.equal((await admin.snapshot()).version, 1);
  assert.equal(await admin.execute(manager, cmd), 2);
  assert.equal(await admin.execute(manager, cmd), 2);
  await assert.rejects(admin.execute(manager, { ...cmd, reason: '不同事由' }), /REQUEST_CONFLICT/);
  await assert.rejects(client.catalog(), /INACTIVE_POST/);
  const events = (await admin.history({ kind: 'appointment' })).rows.filter((r) => r.version === 2);
  assert.equal(events.length, 2);
  const ended = events.find((e) => e.action === 'leave');
  assert.ok(ended.subject.user);
  assert.equal(ended.before.user, 'lin');
  assert.ok(ended.after.until);
  assert.equal(ended.operator.post.id, 'manager');
  assert.equal(ended.operator.user.name, '马经理');
  assert.equal(ended.reason, '人事任命');
  const id = { userId: 'xia', postId: 'buyer' };
  await db.forActor(id).recordFact(fact);
  await db.close();
  const sq = new DatabaseSync(file, { readOnly: true });
  assert.equal(sq.prepare('SELECT count(*) n FROM gwy_org_array').get().n, 1);
  assert.equal(
    sq.prepare('SELECT count(*) n FROM gwy_base_revision WHERE policy_version=2').get().n,
    3,
  );
  sq.close();
  const next = await open();
  assert.equal(await next.organization.execute(manager, cmd), 2);
  const who = next.forActor(id);
  assert.equal((await who.arrayDirectory(2))[0].address.policy, 2);
  assert.equal((await who.listOperations()).rows[0].operator.user.name, '小夏');
  assert.equal((await who.unitHistory('goods-A', 'quantity')).rows.length, 1);
});
test('统一目录、人员筛选、分组及经营数据按相同岗位范围组合，岗位撤权即时生效', async (t) => {
  const { db } = await fixture(t),
    client = db.forActor(manager),
    other = db.forActor(buyer);
  assert.equal((await client.catalog()).filter((a) => a.kind === 'base').length, 8);
  assert.equal((await other.queryRows(userRows)).rows.length, 1);
  assert.equal((await client.queryRows(userRows)).rows.length, 2);
  await other.recordFact(fact);
  const plan = {
    sources: [
      { arrayId: 'base:appointment', grain: 'current', measures: { positions: { op: 'count' } } },
      {
        arrayId: 'goods-A',
        grain: 'actions',
        measures: { quantity: { op: 'sum', field: 'quantity' } },
      },
    ],
    groupBy: ['$ownerDepartment'],
  };
  assert.deepEqual((await client.combine(plan)).rows, [
    { $ownerDepartment: 'project', positions: 2, quantity: 12 },
  ]);
  await assert.rejects(client.recordFact({ ...fact, arrayId: 'base:user' }), /ARRAY_FORBIDDEN/);
  const p = await db.organization.snapshot();
  p.version++;
  p.baseAccess.user.departments = { project: { scope: 'self', read: ['name'] } };
  p.baseAccess.appointment.company = { scope: 'none', read: [] };
  await db.publishOrganization(p);
  assert.deepEqual(
    (await client.queryRows({ ...userRows, select: ['name'] })).rows.map((x) => x.name),
    ['马经理'],
  );
  await assert.rejects(
    client.queryRows({ ...userRows, select: ['name'], where: [{ field: 'id', op: 'present' }] }),
    /UNIT_READ_FORBIDDEN/,
  );
  await assert.rejects(client.combine(plan), /ARRAY_FORBIDDEN/);
  await assert.rejects(
    client.combine({
      sources: [{ arrayId: 'base:user', grain: 'current', measures: { n: { op: 'count' } } }],
      groupBy: ['$user'],
    }),
    /UNIT_READ_FORBIDDEN/,
  );
});
test('组织引用只接受岗位可见的有效编码，禁止伪造和越权引用', async (t) => {
  const p = setup();
  const spec = p.factDefinitions[0];
  spec.fields.reviewer = { label: '复核人', type: 'text', target: 'user', max: 48 };
  spec.actions.check.write.push('reviewer');
  const { db } = await fixture(t, p);
  const b = db.forActor(buyer);
  const write = (reviewer) => b.recordFact({ ...fact, values: { quantity: 1, reviewer } });
  await assert.rejects(write('ma'), /REFERENCE_FORBIDDEN/);
  await assert.rejects(write('missing'), /REFERENCE_FORBIDDEN/);
  await write('lin');
  assert.equal((await b.listOperations()).rows[0].changes.reviewer.after, 'lin');
});
test('失效命令、引用保护、并发冲突和批量变更原子性', async (t) => {
  const { db } = await fixture(t);
  const create = command(
    1,
    { op: 'department', id: 'd', name: '采购部' },
    { op: 'post', department: 'd', name: '采购员', id: 'p' },
  );
  await assert.rejects(
    db.organization.execute(
      manager,
      command(1, ...create.changes, { op: 'appoint', post: 'p', user: 'missing' }),
    ),
    /UNKNOWN_APPOINTMENT/,
  );
  assert.equal((await db.organization.history({ id: 'd' })).rows.length, 0);
  const results = await Promise.allSettled(
    [create, { ...create, requestId: 'conflict' }].map((cmd) =>
      db.organization.execute(manager, cmd),
    ),
  );
  assert.deepEqual(
    results.map((r) => r.status),
    ['fulfilled', 'rejected'],
  );
  await assert.rejects(
    db.organization.execute(manager, command(2, { op: 'remove', kind: 'department', id: 'd' })),
    /ORG_IN_USE/,
  );
  await db.organization.execute(
    manager,
    command(
      2,
      { op: 'remove', kind: 'post', id: 'p' },
      { op: 'remove', kind: 'department', id: 'd' },
    ),
  );
  await assert.rejects(
    db.organization.execute(manager, command(3, ...create.changes)),
    /RETIRED_ORG_ID/,
  );
});

test('未任职人员被正式引用后不能移除，任职历史使用当时的名称', async (t) => {
  const p = setup();
  p.people.push({ id: 'trainee', name: '实习生' });
  p.baseAccess.user.posts.buyer = { scope: 'company', read: ['id', 'name'] };
  const spec = p.factDefinitions[0];
  spec.fields.reviewer = { label: '复核人', type: 'text', target: 'user', max: 48 };
  spec.actions.check.write.push('reviewer');
  const { db } = await fixture(t, p);
  await db.forActor(buyer).recordFact({ ...fact, values: { quantity: 1, reviewer: 'trainee' } });
  await assert.rejects(
    db.organization.execute(manager, command(1, { op: 'remove', kind: 'user', id: 'trainee' })),
    /ORG_IN_USE/,
  );
  await db.organization.execute(
    manager,
    command(1, { op: 'appoint', user: 'trainee', post: 'buyer' }),
  );
  await db.organization.execute(
    manager,
    command(2, { op: 'rename', kind: 'user', id: 'trainee', name: '助理' }),
  );
  const history = await db.organization.history({ kind: 'appointment' });
  assert.equal(history.rows[0].subject.user, '实习生');
  assert.equal(
    (await db.forActor(manager).queryRows(userRows)).rows.find((r) => r.id === 'trainee').name,
    '助理',
  );
});
