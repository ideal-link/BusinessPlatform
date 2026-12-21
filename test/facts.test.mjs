import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDataLayer } from '../data/service.mjs';
import { factOrganization, observation, observations } from '../examples/fact-organization.mjs';
import {
  identity,
  steps,
  command,
  at,
  paymentOrganization,
} from '../examples/payment-organization.mjs';
import plan from '../examples/questions.json' with { type: 'json' };

const buyer = identity('buyer'),
  admin = identity('director'),
  west = identity('west');
const source = { arrayId: 'goods-A', grain: 'actions' };
const qty = { op: 'sum', field: 'quantity' };
const details = { ...source, select: ['material', 'quantity'] };
const total = { sources: [{ ...source, measures: { quantity: qty } }] };
async function setup(t, policy = factOrganization()) {
  const directory = await mkdtemp(join(tmpdir(), 'gwy-facts-'));
  const file = join(directory, 'site.sqlite');
  let now = at('09:00');
  const apps = [];
  const open = async (organization = policy, tenant = 'site') => {
    const app = await openDataLayer({
      directory,
      tenant,
      organization,
      clock: () => new Date(now),
    });
    apps.push(app);
    return app;
  };
  t.after(async () => {
    for (const a of apps) await a.close();
    await rm(directory, { recursive: true, force: true });
  });
  const app = await open();
  const seed = async () => {
    for (const [i, [post]] of observations.entries())
      await app.recordFact(identity(post), observation(i));
  };
  return {
    app,
    open,
    file,
    policy,
    seed,
    time: (v) => {
      now = at(v);
    },
  };
}

test('没有付款定义、表单或流程，仍可新增独立数组并写入动作；物理列为空且不造事项', async (t) => {
  const policy = factOrganization();
  policy.arrays = policy.arrays.slice(2);
  policy.functions = policy.functions.filter((f) => f.id === 'site-work');
  policy.postFunctions = policy.postFunctions.filter((f) => f.parent === 'site-work');
  policy.duties = policy.duties.filter((d) => d.id.startsWith('site-'));
  const { app, file, open } = await setup(t, policy);
  assert.deepEqual(app.menu(buyer), []);
  const result = await app.recordFact(buyer, observation(0));
  assert.deepEqual(result, {
    arrayId: 'goods-A',
    eventId: 'obs-1',
    number: null,
    state: null,
    version: null,
  });
  await app.recordFact(buyer, observation(2));
  const { rows } = await app.listOperations(admin, { operatorPost: 'buyer' });
  assert.equal(rows.length, 2);
  assert.deepEqual(rows[1].changes, {});
  assert.equal(rows[0].operator.appointment.from, policy.appointments[0].from);
  assert.equal(rows[0].operator.duty.id, 'site-buyer');
  assert.equal(rows[0].changes.quantity.after, 12);
  assert.deepEqual((await app.listOperations(admin, { number: '付款001' })).rows, []);
  await app.close();
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    for (const table of ['gwy_operation', 'gwy_unit_change']) {
      assert.equal(
        db
          .prepare(
            'select count(*) n from ' +
              table +
              ' where matter_no is not null or sequence_no is not null',
          )
          .get().n,
        0,
      );
    }
    assert.equal(db.prepare('select count(*) n from gwy_payment').get().n, 0);
  } finally {
    db.close();
  }
  const restored = await open();
  assert.deepEqual((await restored.listOperations(admin)).rows, rows);
  assert.deepEqual(await restored.recordFact(buyer, observation(0)), result);
});

test('读写分开，写入的备注不能经目录、投影、筛选、分组、计算或旧版本反查', async (t) => {
  const { app } = await setup(t);
  const entry = (await app.arrayDirectory(buyer)).find((x) => x.address.array.id === 'goods-A');
  assert.equal(entry.fields.note, undefined);
  assert.equal(entry.writeFields.note.label, '交接备注');
  await app.recordFact(buyer, observation(0));
  assert.equal((await app.listOperations(buyer)).rows[0].changes.note, undefined);
  assert.equal(
    (await app.queryRows(admin, { ...source, select: ['note'] })).rows[0].note,
    '模拟验收记录',
  );
  for (const invalid of [
    { ...source, select: ['note'] },
    { ...details, where: [{ field: 'note', op: 'present' }] },
  ])
    await assert.rejects(app.queryRows(buyer, invalid), /UNIT_READ_FORBIDDEN/);
  await assert.rejects(app.combine(buyer, { ...total, groupBy: ['note'] }), /UNIT_READ_FORBIDDEN/);
  await assert.rejects(
    app.combine(buyer, {
      sources: [{ ...source, measures: { n: { op: 'count', field: 'note' } } }],
    }),
    /UNIT_READ_FORBIDDEN/,
  );
  await assert.rejects(
    app.recordFact(west, { ...observation(0), arrayId: 'goods-B' }),
    /UNIT_WRITE_FORBIDDEN/,
  );
  await assert.rejects(app.recordFact(admin, observation(0)), /ACTION_FORBIDDEN/);
  await assert.rejects(app.combine(buyer, plan), /ARRAY_FORBIDDEN/);
});

test('无读权的岗位可提交，但不能发现事件或读回内容；收回上级授权后连重试也受限', async (t) => {
  const policy = factOrganization();
  policy.arrays[2].posts.buyer.read = [];
  const { app } = await setup(t, policy);
  await app.recordFact(buyer, observation(0));
  assert.equal((await app.listOperations(buyer)).rows.length, 0);
  await assert.rejects(
    app.listOperations(buyer, { eventId: 'obs-1', arrayId: 'goods-A' }),
    /ARRAY_FORBIDDEN/,
  );
  await assert.rejects(app.combine(buyer, total), /ARRAY_FORBIDDEN/);
  await assert.rejects(app.queryRows(buyer, details), /ARRAY_FORBIDDEN/);
  policy.arrays[2].departments.projects.enabled = false;
  policy.version++;
  await app.publishOrganization(policy);
  await assert.rejects(app.recordFact(buyer, observation(0)), /ARRAY_FORBIDDEN/);
  assert.equal(
    (await app.arrayDirectory(buyer, 1)).some((e) => e.address.array.id === 'goods-A'),
    false,
  );
  assert.equal((await app.combine(admin, total)).rows[0].quantity, 12);
});

test('动作、数元和授权在发布时受约束，新增定义无需数据层代码；任一错误整版回滚', async (t) => {
  const { app, policy } = await setup(t);
  for (const [change, error] of [
    [(p) => p.arrays[2].departments.projects.write.pop(), /ARRAY_WRITE_WIDENED/],
    [(p) => p.arrays[2].departments.A.read.splice(1, 1), /ARRAY_GRANT_WIDENED/],
    [(p) => delete p.arrays[2].departments.projects, /MISSING_ARRAY_PARENT/],
    [(p) => (p.arrays[2].posts.buyer.write = ['material']), /MISSING_ACTION_UNITS/],
    [(p) => (p.factDefinitions[0].key = 'payment'), /INVALID_FACT_DEFINITION/],
    [(p) => (p.factDefinitions[0].fields.quantity.unit = '公斤'), /ARRAY_MIGRATION_REQUIRED/],
    [(p) => (p.factDefinitions[0].fields.quantity.type = 'sql'), /INVALID_FACT_UNIT/],
    [
      (p) => (p.factDefinitions[0].fields['bad key'] = { type: 'text', max: 1, label: '无效' }),
      /INVALID_FACT_UNIT/,
    ],
    [(p) => p.factDefinitions[0].actions.check.write.push('absent'), /INVALID_FACT_ACTION/],
  ]) {
    const p = structuredClone(policy);
    p.version++;
    change(p);
    await assert.rejects(app.publishOrganization(p), error);
    assert.equal(app.directory(admin).policy, 1);
  }
  policy.version++;
  policy.factDefinitions.push({
    key: 'inspection',
    version: 1,
    label: '巡检',
    fields: { day: { type: 'day', label: '巡检日' } },
    actions: { inspect: { label: '查验', write: ['day'], required: ['day'] } },
  });
  const grant = { read: ['day'], write: ['day'], actions: ['inspect'] };
  policy.arrays.push({
    id: 'look',
    name: '甲项目巡检',
    definition: 'inspection',
    owner: { post: 'buyer', duty: 'd-buyer' },
    company: grant,
    departments: { hq: grant, projects: grant, A: grant },
    posts: { buyer: { ...grant, duty: 'd-buyer' } },
  });
  await app.publishOrganization(policy);
  const cmd = {
    arrayId: 'look',
    requestId: 's1',
    action: 'inspect',
    values: { day: '2026-12-18' },
  };
  await assert.rejects(
    app.recordFact(buyer, { ...cmd, values: { day: '2026-02-31' } }),
    /INVALID_DAY/,
  );
  await app.recordFact(buyer, cmd);
  assert.deepEqual(
    (await app.queryRows(buyer, { arrayId: 'look', grain: 'actions', select: ['day'] })).rows,
    [{ $event: 's1', day: '2026-12-18' }],
  );
});

test('身份、时间和归属不可自报；重复请求幂等、跨通道冲突、付款状态机不被绕过', async (t) => {
  const { app } = await setup(t);
  const cmd = observation(0);
  for (const patch of [
    { number: '间接造单' },
    { expectedVersion: 0 },
    { at: at('10:00') },
    { operator: admin },
    { address: {} },
    { values: {} },
    { values: { material: '钢管' } },
    { values: { ...cmd.values, quantity: 1.5 } },
    { values: { ...cmd.values, derived: 32 } },
    { action: 'witness' },
  ])
    await assert.rejects(app.recordFact(buyer, { ...cmd, ...patch }));
  await assert.rejects(app.recordFact(buyer, { ...cmd, arrayId: 'pay-A' }), /WRONG_RECORD_MODE/);
  await assert.rejects(
    app.operate(buyer, { ...cmd, number: 'x', expectedVersion: 0 }),
    /WRONG_RECORD_MODE/,
  );
  await assert.rejects(app.getMatter(admin, 'goods-A', 'x'), /WRONG_RECORD_MODE/);
  const [a, b] = await Promise.all([app.recordFact(buyer, cmd), app.recordFact(buyer, cmd)]);
  assert.deepEqual(a, b);
  await assert.rejects(
    app.recordFact(buyer, { ...observation(1), requestId: cmd.requestId }),
    /REQUEST_CONFLICT/,
  );
  await assert.rejects(
    app.operate(buyer, { ...command(steps[0], 0), requestId: cmd.requestId }),
    /REQUEST_CONFLICT/,
  );
  assert.equal((await app.listOperations(admin)).rows.length, 1);
});

test('企业、组织和任职基础数组限当前岗位；兼岗、调岗、旧路径和跨租户隔离', async (t) => {
  const { app, policy, open, time } = await setup(t);
  const base = Object.fromEntries(app.baseArrays(buyer).map((a) => [a.key, a.rows]));
  assert.equal(Object.keys(base).length, 8);
  assert.equal(base.duty[0].parent, base.postFunction[0].id);
  assert.equal(base.postFunction[0].parent, base.function[0].id);
  assert.equal(base.department[0].parent, base.department[1].id);
  assert.equal(base.function[0].grants, undefined);
  assert.deepEqual(base.user, [{ id: 'lin', name: '小林' }]);
  assert.equal(base.appointment[0].post, 'buyer');
  assert.equal(base.appointment[0].until, null);
  base.duty[0].name = '假';
  assert.notEqual(app.orgArray(buyer, 'duty')[0].name, '假');
  await app.recordFact(buyer, observation(0));
  const other = await open({ ...policy, company: { id: 'other', name: '另一企业' } }, 'other');
  assert.equal((await other.queryRows({ ...admin, tenant: 'other' }, details)).rows.length, 0);
  await assert.rejects(other.combine(admin, total), /FORBIDDEN/);
  policy.version++;
  policy.departments[2].name = '甲工程中心';
  policy.departments[2].parent = 'hq';
  policy.appointments[0].until = at('10:00');
  policy.appointments.push({ user: 'chen', post: 'buyer', from: at('10:00') });
  time('10:00');
  await app.publishOrganization(policy);
  assert.throws(() => app.baseArrays(buyer), /INACTIVE_POST/);
  await assert.rejects(app.combine(buyer, total), /INACTIVE_POST/);
  await assert.rejects(app.combine(west, total), /ARRAY_FORBIDDEN/);
  const next = { ...west, postId: 'buyer' };
  assert.equal((await app.combine(next, total)).rows[0].quantity, 12);
  const [original] = (await app.listOperations(next, { ownerPath: ['hq', 'projects', 'A'] })).rows;
  assert.equal(original.operator.user.id, 'lin');
  assert.equal(original.operator.policy, 1);
  assert.equal(original.address.departments.at(-1).name, '甲项目部');
  assert.equal(app.orgArray(next, 'appointment')[0].from, at('10:00'));
});

test('多源先合计再组合，任意换分组或筛选并下钻；缺值、模拟、见证均不造数', async (t) => {
  const { app, seed, time } = await setup(t);
  await seed();
  for (const [i, s] of steps.entries()) {
    time(s[0]);
    await app.operate(identity(s[1]), command(s, i));
  }
  const before = (await app.listOperations(admin)).rows;
  const { rows, units } = await app.combine(admin, plan);
  assert.deepEqual(rows[0], {
    $ownerDepartment: 'A',
    pieces: 20,
    minutes: 90,
    requested: 1000000,
    approved: 960000,
    paid: 960000,
    reduction: 40000,
    minutes_per_piece: 4.5,
    scenario: 864000,
  });
  assert.equal(units.minutes_per_piece, '分钟/件');
  assert.equal(rows[1].pieces, 5);
  for (const k of ['minutes', 'paid', 'minutes_per_piece', 'scenario'])
    assert.equal(rows[1][k], null);
  const all = await app.combine(admin, { sources: [plan.sources[0]], groupBy: ['material'] });
  assert.deepEqual(all.rows, [{ material: '钢管', pieces: 25 }]);
  const byKind = await app.combine(admin, {
    sources: [
      {
        ...source,
        measures: { n: { op: 'count' }, n_quantity: { op: 'count', field: 'quantity' } },
      },
    ],
    groupBy: ['$action'],
  });
  assert.deepEqual(byKind.rows, [
    { $action: 'check', n: 2, n_quantity: 2 },
    { $action: 'witness', n: 1, n_quantity: 0 },
  ]);
  const values = await app.queryRows(admin, {
    ...details,
    where: [{ field: 'quantity', op: 'gt', value: 10 }],
  });
  assert.deepEqual(values.rows, [{ $event: 'obs-1', material: '钢管', quantity: 12 }]);
  const [raw] = (await app.listOperations(admin, { eventId: values.rows[0].$event })).rows;
  assert.equal(raw.changes.quantity.after, 12);
  assert.equal(raw.operator.post.id, 'buyer');
  assert.deepEqual((await app.listOperations(admin)).rows, before);
  assert.equal((await app.paymentTotals(admin, 'pay-A')).paid_cents, 960000);
});

test('补正后的当前值只算一次，动作可以另计次数，除零为空，禁止把历史版本相加', async (t) => {
  const { app } = await setup(t);
  const apply = command(steps[0], 0);
  await app.operate(buyer, apply);
  await app.operate(buyer, {
    ...apply,
    action: 'amend',
    values: { requested_cents: 900000 },
    requestId: 'amend',
    expectedVersion: 1,
  });
  const src = {
    arrayId: 'pay-A',
    grain: 'current',
    measures: { amt: { op: 'sum', field: 'requested_cents' }, n: { op: 'count' } },
  };
  const events = { arrayId: 'pay-A', grain: 'actions', measures: { ops: { op: 'count' } } };
  const result = await app.combine(admin, {
    sources: [src, events],
    calculate: [
      { as: 'zero', op: 'sub', left: 'n', right: 'n' },
      { as: 'x', op: 'div', left: 'amt', right: 'zero' },
    ],
  });
  assert.deepEqual(result.rows, [{ amt: 900000, n: 1, ops: 2, zero: 0, x: null }]);
  await assert.rejects(
    app.combine(admin, { sources: [{ ...src, grain: 'actions' }] }),
    /USE_CURRENT_FOR_SUM/,
  );
});

test('拒绝未知字段、非法表达式、单位混算、冲突别名、跨定义冒用同名数元和非法分页', async (t) => {
  const { app, seed } = await setup(t);
  await seed();
  for (const bad of [
    { ...total, sql: 'select 1' },
    { ...total, groupBy: ['bad'] },
    { ...total, groupBy: ['$ownerDepartment;'] },
    { sources: [{ ...source, measures: { 'a"': qty } }] },
    { sources: [{ ...source, measures: { x: { op: 'sum', field: 'material' } } }] },
    { sources: [{ ...source, measures: { x: { op: 'any', field: 'quantity' } } }] },
    { sources: [total.sources[0], total.sources[0]] },
    { sources: [{ ...total.sources[0], grain: 'current' }] },

    { sources: [{ ...total.sources[0], where: [{ field: 'note', op: 'bad', value: 1 }] }] },
    { ...plan, calculate: [{ op: 'add', left: 'pieces', right: 'minutes', as: 'x' }] },
    { ...plan, calculate: [{ op: 'eval', left: 'pieces', right: 'minutes', as: 'y' }] },
    { ...plan, groupBy: ['$action'] },
    { ...plan, limit: 999 },
  ])
    await assert.rejects(app.combine(admin, bad));
  await assert.rejects(
    app.combine(admin, {
      sources: [
        { arrayIds: ['goods-A', 'work-A'], grain: 'actions', measures: { n: { op: 'count' } } },
      ],
    }),
    /MIXED_DEFINITIONS/,
  );
  const escaped = await app.queryRows(admin, {
    ...details,
    where: [{ field: 'material', op: 'eq', value: "' OR 1=1 --" }],
  });
  assert.equal(escaped.rows.length, 0);
});

test('同刻 101 次动作独立分页和汇总，时间窗口左闭右开，空集与零次可区分', async (t) => {
  const { app, time } = await setup(t);
  for (let i = 0; i < 101; i++) {
    const requestId = 'c' + String(i).padStart(3, '0');
    await app.recordFact(buyer, {
      ...observation(0),
      requestId,
      values: { quantity: i + 1, material: requestId },
    });
  }
  const a = await app.queryRows(admin, { ...details, limit: 100 });
  const b = await app.queryRows(admin, { ...details, offset: a.next });
  assert.equal(b.next, null);
  assert.equal(new Set([...a.rows, ...b.rows].map((e) => e.$event)).size, 101);
  const page = await app.combine(admin, { ...total, groupBy: ['material'], limit: 100 });
  assert.equal(page.next, 100);
  assert.deepEqual(
    (await app.combine(admin, { ...total, groupBy: ['material'], offset: 100 })).rows,
    [{ material: 'c100', quantity: 101 }],
  );
  time('10:00');
  await app.recordFact(buyer, observation(0));
  const first = {
    ...source,
    measures: { pieces: qty, n: { op: 'count' } },
    where: [
      { field: '$at', op: 'gte', value: at('09:00') },
      { field: '$at', op: 'lt', value: at('10:00') },
    ],
  };
  assert.deepEqual((await app.combine(admin, { sources: [first] })).rows, [
    { pieces: 5151, n: 101 },
  ]);
  first.where[0].value = at('10:00');
  assert.deepEqual((await app.combine(admin, { sources: [first] })).rows, [{ pieces: null, n: 0 }]);
});

test('独立动作与数元同事务，部分写入失败可重试', async (t) => {
  const { app, file, open } = await setup(t);
  await app.close();
  function execute(sql) {
    const db = new DatabaseSync(file);
    try {
      db.exec(sql);
    } finally {
      db.close();
    }
  }
  execute(
    "CREATE TRIGGER fail_qty BEFORE INSERT ON gwy_unit_change WHEN NEW.unit_key='quantity' BEGIN SELECT RAISE(ABORT,'FAIL_QTY'); END",
  );
  const failing = await open();
  await assert.rejects(failing.recordFact(buyer, observation(0)), /FAIL_QTY/);
  assert.equal((await failing.listOperations(admin)).rows.length, 0);
  await failing.close();
  execute('DROP TRIGGER fail_qty');
  const restored = await open();
  await restored.recordFact(buyer, observation(0));
  assert.equal((await restored.combine(admin, total)).rows[0].quantity, 12);
});

test('先运行原版款项策略，再发布通用数组，原值、地址和审批约束保持', async (t) => {
  const { app } = await setup(t, paymentOrganization());
  await app.operate(buyer, command(steps[0], 0));
  const before = await app.getMatter(admin, 'pay-A', '付款001');
  await app.publishOrganization({ ...factOrganization(), version: 2 });
  await app.recordFact(buyer, observation(0));
  assert.deepEqual(await app.getMatter(admin, 'pay-A', '付款001'), before);
  await assert.rejects(
    app.operate(identity('cashier'), command(steps[3], 1)),
    /INVALID_TRANSITION/,
  );
  assert.equal((await app.listOperations(admin)).rows.length, 2);
});

test('可临时挑两次无共同单号的动作试算，给两个来源分别加条件，仍能按原岗回查', async (t) => {
  const { app, seed } = await setup(t);
  await seed();
  const condition = (key, value) => ({ field: key, op: 'eq', value });
  const arrivals = { ...plan.sources[0], where: [condition('$event', 'obs-1')] };
  const work = { ...plan.sources[1], where: [condition('activity', '清点')] };
  const picked = {
    sources: [arrivals, work],
    calculate: [{ as: 'ratio', op: 'div', left: 'minutes', right: 'pieces' }],
  };
  assert.deepEqual((await app.combine(admin, picked)).rows, [
    { pieces: 12, minutes: 30, ratio: 2.5 },
  ]);
  assert.deepEqual((await app.combine(admin, { ...picked, groupBy: ['$operatorPost'] })).rows, [
    { $operatorPost: 'buyer', pieces: 12, minutes: null, ratio: null },
    { $operatorPost: 'manager', pieces: null, minutes: 30, ratio: null },
  ]);
  assert.deepEqual((await app.combine(admin, { ...picked, groupBy: ['$month', '$day'] })).rows, [
    { $month: '2026-12', $day: '2026-12-16', pieces: 12, minutes: 30, ratio: 2.5 },
  ]);
  const raw = await app.queryRows(admin, {
    ...details,
    select: ['$operatorDuty', '$ownerDuty', '$user', '$day', 'quantity'],
    where: arrivals.where,
  });
  assert.deepEqual(raw.rows, [
    {
      $event: 'obs-1',
      $operatorDuty: 'site-buyer',
      $ownerDuty: 'site-buyer',
      $user: 'lin',
      $day: '2026-12-16',
      quantity: 12,
    },
  ]);
  await assert.rejects(
    app.queryRows(admin, { ...details, where: [condition('$at', '昨天')] }),
    /INVALID_INSTANT/,
  );
  assert.equal((await app.listOperations(admin)).rows.length, 6);
});

test('多实例取数按每个实例重新验权，旧查询不会保留已经收回的可读数元', async (t) => {
  const { app, policy, seed } = await setup(t);
  await seed();
  const both = { sources: [plan.sources[0]] };
  const oldQuery = { arrayIds: both.sources[0].arrayIds, grain: 'actions', select: ['quantity'] };
  assert.equal((await app.combine(admin, both)).rows[0].pieces, 25);
  policy.arrays.find((a) => a.id === 'goods-B').posts.director.read = ['material'];
  await app.publishOrganization({ ...policy, version: 2 });
  await assert.rejects(app.combine(admin, both), /UNIT_READ_FORBIDDEN/);
  await assert.rejects(app.queryRows(admin, oldQuery), /UNIT_READ_FORBIDDEN/);
  assert.equal((await app.combine(admin, total)).rows[0].quantity, 20);
  const [row] = (await app.listOperations(admin, { eventId: 'obs-6' })).rows;
  assert.deepEqual(row.changes, { material: { before: null, after: '钢管' } });
  assert.equal(
    (await app.arrayDirectory(admin, 1)).find((r) => r.address.array.id === 'goods-B').fields
      .quantity,
    undefined,
  );
});
