import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDataLayer } from '../data/service.mjs';
import {
  paymentOrganization,
  identity,
  steps,
  command,
  application,
  at,
} from '../examples/payment-organization.mjs';
import { organization, grant } from '../examples/organization.mjs';
import { MAIL } from '../data/catalog.mjs';

const director = identity('director'),
  buyer = identity('buyer'),
  west = identity('west');

const a = 'pay-A',
  no = '付款001';
const first = () => command(steps[0], 0);
async function setup(t, org = paymentOrganization()) {
  const directory = await mkdtemp(join(tmpdir(), 'gwy-operations-'));
  let currentTime = at('09:00');
  const opened = [];
  async function start(policy = org, tenant = 'site') {
    const app = await openDataLayer({
      directory,
      tenant,
      organization: policy,
      clock: () => new Date(currentTime),
    });
    opened.push(app);
    return app;
  }
  t.after(async () => {
    for (const app of opened) await app.close();
    await rm(directory, { recursive: true, force: true });
  });
  const app = await start();
  const time = (v) => (currentTime = at(v));
  async function step(i) {
    const item = steps[i];
    time(item[0]);
    return app.operate(identity(item[1]), command(item, i));
  }
  return { directory, app, org, start, step, time };
}

test('不依赖表单的款项数组，四个岗位只生成一笔事项、四次动作和九个数元变化', async (t) => {
  const { app, step, directory, start } = await setup(t);
  assert.deepEqual(app.menu(director), []);
  const catalog = await app.arrayDirectory(buyer);
  assert.deepEqual(
    catalog.map((x) => x.address.array.name),
    ['甲项目材料款'],
  );
  assert.deepEqual(Object.keys(catalog[0].actions), ['apply', 'amend']);
  assert.equal(catalog[0].fields.requested_cents.unit, '分');
  for (let i = 0; i < 4; i++) {
    const result = await step(i);
    assert.equal(result.version, i + 1);
    const summary = await app.paymentTotals(director, a);
    assert.equal(summary.count, 1);
    assert.equal(summary.requested_cents, 1000000);
    assert.equal(summary.approved_cents, i ? 960000 : 0);
    assert.equal(summary.paid_cents, i === 3 ? 960000 : 0);
  }
  const matter = await app.getMatter(director, a, no);
  assert.equal(matter.state, 'paid');
  assert.equal(matter.address.post.id, 'buyer');
  assert.deepEqual(
    matter.address.departments.map((d) => d.id),
    ['hq', 'projects', 'A'],
  );
  assert.equal(matter.values.paid_at, steps[3][3].paid_at);
  assert.equal((await app.getMatter(director, a, no, 1)).values.approved_cents, null);
  const approved = await app.getMatter(director, a, no, 2);
  assert.equal(approved.values.approved_cents, 960000);
  assert.equal(approved.values.paid_cents, null);
  const { rows } = await app.listOperations(director, { arrayId: a, number: no });
  assert.deepEqual(
    rows.map((e) => e.action),
    ['apply', 'approve', 'review', 'pay'],
  );
  assert.deepEqual(
    rows.map((e) => e.previousEvent),
    [null, 'step-1', 'step-2', 'step-3'],
  );
  assert.deepEqual(
    rows.map((e) => Object.keys(e.changes).length),
    [5, 1, 0, 3],
  );
  assert.equal(rows[1].changes.approved_cents.after, 960000);
  assert.equal(rows[3].operator.post.id, 'cashier');
  assert.equal(rows[3].operator.duty.id, 'd-cashier');
  assert.equal(rows[3].operator.user.name, '周出纳');
  assert.equal(rows[3].address.departments.at(-1).id, 'A');
  assert.equal(rows[3].operator.departments.at(-1).id, 'finance-dept');
  await app.close();
  const db = new DatabaseSync(join(directory, 'site.sqlite'), { readOnly: true });
  try {
    for (const [object, n] of Object.entries({
      gwy_payment: 1,
      gwy_operation: 4,
      gwy_unit_change: 9,
      gwy_org_array: 2,
      gwy_form_revision: 0,
    })) {
      assert.equal(db.prepare('SELECT COUNT(*) AS n FROM ' + object).get().n, n);
    }
    const indexes = db
      .prepare("PRAGMA index_list('gwy_operation')")
      .all()
      .map((x) => x.name);
    assert.ok(indexes.includes('ix_event_operator') && indexes.includes('ix_event_owner_path'));
  } finally {
    db.close();
  }
  const fresh = await start();
  assert.deepEqual(await fresh.getMatter(director, a, no), matter);
  assert.deepEqual((await fresh.listOperations(director)).rows, rows);
  const replay = await fresh.operate(identity('cashier'), command(steps[3], 3));
  assert.equal(replay.eventId, 'step-4');
  assert.equal((await fresh.listOperations(director)).rows.length, 4);
});

test('按归属组织和实际操作路径分别下钻，时间左闭右开，分页和过滤在授权内执行', async (t) => {
  const { app, step } = await setup(t);
  for (let i = 0; i < 4; i++) await step(i);
  const query = async (q) => (await app.listOperations(director, q)).rows.map((e) => e.action);
  const owner = { company: 'builder', ownerDepartment: 'A', ownerPost: 'buyer' };
  assert.deepEqual(await query({ ...owner, from: at('10:00'), until: at('14:00') }), [
    'approve',
    'review',
  ]);
  assert.deepEqual(
    await query({ ownerPath: ['hq', 'projects'], operatorPath: ['hq', 'finance-dept'] }),
    ['review', 'pay'],
  );
  assert.deepEqual(await query({ ownerPath: ['hq', 'projects', 'B'] }), []);
  assert.deepEqual(await query({ company: 'other' }), []);
  assert.deepEqual(await query({ ownerDepartment: 'finance-dept' }), []);
  assert.deepEqual(
    await query({
      ...owner,
      operatorPost: 'cashier',
      operatorDepartment: 'finance-dept',
      user: 'zhou',
      action: 'pay',
      number: no,
    }),
    ['pay'],
  );
  const page = await app.listOperations(director, { limit: 2 });
  assert.equal(page.next, 2);
  assert.deepEqual(await query({ limit: 2, offset: page.next }), ['review', 'pay']);
  for (const bad of [
    { ownerPath: ['hq/finance-dept'] },
    { where: {} },
    { user: { $in: ['zhou'] } },
    { limit: 101 },
    { from: '2026-00-30' },
    { from: at('14:00'), until: at('14:00') },
  ]) {
    await assert.rejects(app.listOperations(director, bad));
  }
});

test('同一事项分步补正只保存改动项，旧值可以按版本重建，驳回不形成支付', async (t) => {
  const { app, step } = await setup(t);
  await step(0);
  const amend = {
    ...first(),
    requestId: 'amend',
    expectedVersion: 1,
    action: 'amend',
    values: { purpose: '甲项目第二批钢材款' },
  };
  await app.operate(buyer, amend);
  const event = (await app.listOperations(director, { action: 'amend' })).rows[0];
  assert.deepEqual(event.changes, {
    purpose: { before: application.purpose, after: amend.values.purpose },
  });
  assert.equal((await app.getMatter(director, a, no, 1)).values.purpose, application.purpose);
  assert.equal((await app.getMatter(director, a, no, 2)).values.purpose, amend.values.purpose);
  await assert.rejects(
    app.operate(buyer, { ...amend, requestId: 'noop', expectedVersion: 2 }),
    /NO_CHANGE/,
  );
  await app.operate(identity('manager'), {
    ...amend,
    requestId: 'reject',
    expectedVersion: 2,
    action: 'reject',
    values: { rejection: '合同待核实' },
  });
  await assert.rejects(
    app.operate(identity('cashier'), { ...command(steps[3], 3) }),
    /INVALID_TRANSITION/,
  );
  assert.equal((await app.paymentTotals(director, a)).paid_cents, 0);
  assert.equal((await app.listOperations(director)).rows.length, 3);
});

test('不同项目可用同号，字段、合计、明细和跨租户数据均按当前权限过滤', async (t) => {
  const { app, step, start, org } = await setup(t);
  for (let i = 0; i < 4; i++) await step(i);
  await app.operate(west, {
    ...first(),
    requestId: 'west-1',
    arrayId: 'pay-B',
    values: { ...application, requested_cents: 700 },
  });
  assert.deepEqual(
    (await app.arrayDirectory(west)).map((r) => r.address.array.id),
    ['pay-B'],
  );
  assert.equal((await app.listOperations(west)).rows.length, 1);
  assert.equal((await app.paymentTotals(director, 'pay-B')).requested_cents, 700);
  assert.equal((await app.paymentTotals(director, a)).requested_cents, 1000000);
  await assert.rejects(app.listOperations(west, { arrayId: a }), /ARRAY_FORBIDDEN/);
  await assert.rejects(app.getMatter(west, a, no), /ARRAY_FORBIDDEN/);
  await assert.rejects(app.paymentTotals(west, a), /ARRAY_FORBIDDEN/);
  await assert.rejects(app.operate(west, first()), /ARRAY_FORBIDDEN/);
  assert.equal(
    (await app.listOperations(buyer, { action: 'pay' })).rows[0].changes.proof,
    undefined,
  );
  assert.equal((await app.getMatter(buyer, a, no, 4)).values.proof, undefined);
  assert.equal((await app.getMatter(director, a, no)).values.proof, '模拟凭证-01');
  await assert.rejects(app.getMatter({ ...buyer, tenant: 'other' }, a, no), /FORBIDDEN/);
  const other = await start({ ...org, company: { id: 'other', name: '另一公司' } }, 'other');
  assert.deepEqual((await other.listOperations({ ...director, tenant: 'other' })).rows, []);
  const restrict = structuredClone(org);
  restrict.version++;
  restrict.arrays[0].posts.director.read = ['purpose'];
  await app.publishOrganization(restrict);
  await assert.rejects(app.paymentTotals(director, a), /TOTALS_FORBIDDEN/);
  assert.deepEqual((await app.getMatter(director, a, no, 4)).values, {
    purpose: application.purpose,
  });
  assert.deepEqual((await app.listOperations(director, { action: 'pay' })).rows[0].changes, {});
});

test('项目更名、转隶、经办人接替后仍可按原地址取数，当前撤权同时保护历史', async (t) => {
  const { org, app, step, start } = await setup(t);
  await step(0);
  const updated = structuredClone(org);
  updated.version++;
  const dept = updated.departments.find((d) => d.id === 'A');
  dept.parent = 'hq';
  dept.name = '甲工程中心';
  updated.posts[0].name = '甲中心采购员';
  updated.appointments.find((r) => r.user === 'lin').until = at('10:00');
  updated.appointments.push({ user: 'chen', post: 'buyer', from: at('10:00') });
  await app.publishOrganization(updated);
  await step(1);
  await step(2);
  await step(3);
  const successor = { ...buyer, userId: 'chen' };
  await assert.rejects(app.listOperations(buyer), /INACTIVE_POST/);
  const old = (await app.arrayDirectory(successor, 1))[0],
    latest = (await app.arrayDirectory(successor))[0];
  assert.deepEqual(old.actions, {});
  assert.equal(latest.address.departments.at(-1).name, '甲工程中心');
  const path = old.address.departments.map((d) => d.id);
  const rows = (
    await app.listOperations(successor, { ownerPath: path, ownerPost: old.address.post.id })
  ).rows;
  assert.equal(rows.length, 4);
  assert.equal(rows[0].operator.user.name, '小林');
  assert.equal(rows[0].operator.policy, 1);
  assert.equal(rows[1].operator.policy, 2);
  assert.equal(rows[1].operator.departments.at(-1).name, '甲工程中心');
  assert.equal(rows[3].address.departments.at(-1).name, '甲项目部');
  await app.operate(successor, { ...first(), requestId: 'new-01', number: '付款002' });
  assert.equal((await app.listOperations(successor, { ownerPath: ['hq', 'A'] })).rows.length, 1);
  await app.close();
  const restarted = await start(updated);
  assert.equal((await restarted.listOperations(successor, { ownerPath: path })).rows.length, 4);
  updated.version++;
  updated.arrays[0].departments.A.enabled = false;
  await restarted.publishOrganization(updated);
  assert.deepEqual(await restarted.arrayDirectory(successor, 1), []);
  await assert.rejects(restarted.getMatter(successor, a, no, 1), /ARRAY_FORBIDDEN/);
  await assert.rejects(restarted.operate(successor, first()), /ARRAY_FORBIDDEN/);
  assert.equal((await restarted.listOperations(director, { arrayId: a })).rows.length, 5);
  updated.version++;
  updated.arrays[0].company.enabled = false;
  await restarted.publishOrganization(updated);
  await assert.rejects(restarted.listOperations(director, { arrayId: a }), /ARRAY_FORBIDDEN/);
});

test('公司、部门、岗位、职责逐级限制，错误政策发布回滚，旧表单直授也不能越过上级', async (t) => {
  const { org, app } = await setup(t);
  for (const [change, error] of [
    [(r) => delete r.departments.projects, /MISSING_ARRAY_PARENT/],
    [(r) => r.departments.A.actions.push('pay'), /ARRAY_GRANT_WIDENED/],
    [(r) => r.posts.manager.actions.push('review'), /ARRAY_GRANT_WIDENED/],
    [(r) => r.company.actions.push('invent'), /ARRAY_GRANT_WIDENED/],
    [(r) => r.posts.buyer.read.push('proof'), /ARRAY_GRANT_WIDENED/],
    [(r) => (r.posts.cashier.duty = 'd-buyer'), /INVALID_ARRAY_DUTY/],
    [(r) => (r.posts.manager.read = ['purpose']), /MISSING_ACTION_UNITS/],
    [(r) => (r.owner = { post: 'manager', duty: 'd-manager' }), /ARRAY_ID_REUSED/],
  ]) {
    const next = structuredClone(org);
    next.version++;
    change(next.arrays[0]);
    await assert.rejects(app.publishOrganization(next), error);
  }
  assert.equal(app.directory(buyer).policy, 1);
  const blank = organization('builder', []);
  blank.version = 2;
  blank.direct = [
    {
      post: 'east',
      source: 'manage',
      ...grant('mail.review', MAIL, 'department', ['name', 'title']),
    },
  ];
  await assert.rejects(app.publishOrganization(blank), /DIRECT_GRANT_WIDENED/);
  assert.equal((await app.arrayDirectory(buyer)).length, 1);
});

test('拒绝金额、币种、凭证、冒用、跳步和伪造字段，重复请求和过时版本不会重复入账', async (t) => {
  const { app, step } = await setup(t);
  for (const patch of [
    { requested_cents: -1 },
    { requested_cents: 1.2 },
    { currency: 'USD' },
    { payer: ' ' },
    { purpose: '文'.repeat(151) },
    { owner_post: 'forged' },
    { paid_at: at('14:00') },
  ]) {
    await assert.rejects(app.operate(buyer, { ...first(), values: { ...application, ...patch } }));
  }
  await assert.rejects(
    app.operate(buyer, { ...first(), operator: 'manager' }),
    /INVALID_OPERATION/,
  );
  await assert.rejects(app.operate({ ...buyer, postId: 'manager' }, first()), /INACTIVE_POST/);
  await assert.rejects(app.operate(director, first()), /ACTION_FORBIDDEN/);
  const [saved, replay] = await Promise.all([step(0), step(0)]);
  assert.deepEqual(replay, saved);
  await assert.rejects(app.operate(buyer, { ...first(), number: 'changed' }), /REQUEST_CONFLICT/);
  await assert.rejects(
    app.operate(identity('cashier'), { ...command(steps[3], 1) }),
    /INVALID_TRANSITION/,
  );
  await assert.rejects(
    app.operate(identity('manager'), {
      ...command(steps[1], 1),
      values: { approved_cents: 1000001 },
    }),
    /OVER_REQUESTED/,
  );
  await step(1);
  await assert.rejects(
    app.operate(identity('manager'), { ...command(steps[1], 1), requestId: 'stale' }),
    /STALE_MATTER/,
  );
  await step(2);
  for (const patch of [
    { paid_cents: 960001 },
    { paid_at: at('10:00') },
    { paid_at: at('15:00') },
    { proof: '' },
  ]) {
    await assert.rejects(
      app.operate(identity('cashier'), {
        ...command(steps[3], 3),
        values: { ...steps[3][3], ...patch },
      }),
    );
  }
  await step(3);
  assert.equal((await app.listOperations(director)).rows.length, 4);
});

test('数元变动写入失败时，事项、事件一起回滚，原请求可以重试', async (t) => {
  const { app, directory, start } = await setup(t);
  await app.close();
  function execute(sql) {
    const db = new DatabaseSync(join(directory, 'site.sqlite'));
    try {
      db.exec(sql);
    } finally {
      db.close();
    }
  }
  execute(
    "CREATE TRIGGER fail_delta BEFORE INSERT ON gwy_unit_change WHEN NEW.unit_key='purpose' BEGIN SELECT RAISE(ABORT,'DELTA_FAILED'); END",
  );
  const failing = await start();
  await assert.rejects(failing.operate(buyer, first()), /DELTA_FAILED/);
  assert.deepEqual((await failing.listOperations(director)).rows, []);
  await assert.rejects(failing.getMatter(director, a, no), /MATTER_NOT_FOUND/);
  await failing.close();
  execute('DROP TRIGGER fail_delta');
  const restored = await start();
  assert.equal((await restored.operate(buyer, first())).version, 1);
  assert.equal((await restored.listOperations(director)).rows.length, 1);
});

test('超过一页的同一时刻事件不丢项，百条记录的五百次数元写入只计一百笔', async (t) => {
  const { app } = await setup(t);
  for (let i = 1; i <= 101; i++)
    await app.operate(buyer, { ...first(), requestId: 'bulk-' + i, number: '款-' + i });
  const page = await app.listOperations(director, { limit: 100 });
  assert.equal(page.rows.length, 100);
  assert.ok(
    page.rows.every((e) => Object.keys(e.changes).length === 5 && e.actionLabel === '发起'),
  );
  const last = await app.listOperations(director, { offset: page.next, limit: 100 });
  assert.equal(last.rows.length, 1);
  assert.equal(last.next, null);
  assert.equal(new Set([...page.rows, ...last.rows].map((e) => e.eventId)).size, 101);
  assert.equal((await app.paymentTotals(director, a)).requested_cents, 101000000);
});
