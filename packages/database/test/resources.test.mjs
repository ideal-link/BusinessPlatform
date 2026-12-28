import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { openDatabase } from '@ideal-link/database';
import { config } from '../examples/sdk.mjs';

const buyer = { userId: 'lin', postId: 'buyer' };
const apply = ['apply', 'approve', 'review', 'pay'];
const field = { type: 'text', max: 50, label: '项目编号' };
const publish = (label, sourceVersion, fields = {}, required = []) => ({
  op: 'publish',
  label,
  sourceVersion,
  fields,
  required,
});
const grant = (target, actions = apply, extend = true) => ({
  op: 'grant',
  target,
  actions,
  extend,
});
const revoke = (target) => ({ op: 'revoke', target });
const assignments = { apply: 'buyer', approve: 'manager', review: 'manager', pay: 'buyer' };
async function fixture(t, key = 'payment') {
  const directory = await mkdtemp(join(tmpdir(), 'three-levels-'));
  const open = () =>
    openDatabase({ directory, tenant: 'site', organization: config(), resume: true });
  let db = await open();
  t.after(async () => {
    await db.close();
    await rm(directory, { recursive: true, force: true });
  });
  let n = 0;
  const catalog = (scope) => db.resources.catalog(scope);
  const send = async (scope, cmd) =>
    db.resources.execute(scope, {
      key,
      requestId: 'cmd_' + ++n,
      revision: (await catalog(scope)).revision,
      ...cmd,
    });
  return {
    get db() {
      return db;
    },
    catalog,
    send,
    restart: async () => {
      await db.close();
      db = await open();
    },
  };
}

test('三级发布不越级，动作只能收窄，继承键、身份和扩展数量受保护', async (t) => {
  const { db, send, catalog } = await fixture(t);
  await send('platform', publish('款项', 0));
  assert.deepEqual((await catalog('product')).items, []);
  await assert.rejects(send('product', publish('偷用', 1)), /RESOURCE_FORBIDDEN/);
  await assert.rejects(send('platform', grant('other')), /INVALID_TARGET/);
  await send('platform', grant('gongwuhou', ['apply', 'approve']));
  await assert.rejects(
    send('product', publish('工程款', 1, { payer: field })),
    /INHERITED_UNIT_LOCKED/,
  );
  await send('product', publish('工程款', 1, { project: field }, ['project']));
  await assert.rejects(send('product', grant('builder')), /GRANT_WIDENED/);
  await send('product', grant('builder', ['apply']));
  const cmd = { ...publish('材料款', 1), organizationVersion: 1, assignments, readers: [] };
  await assert.rejects(send('enterprise', cmd), /ACTION_NOT_GRANTED/);
  await assert.rejects(
    send('enterprise', { ...cmd, fields: { one: field, two: field, three: field, four: field } }),
    /EXTENSION_LIMIT/,
  );
  await send('enterprise', { ...cmd, assignments: { apply: 'buyer' } });
  const client = db.forActor(buyer);
  const order = {
    arrayId: 'res_payment',
    requestId: 'a1',
    number: '材料1',
    action: 'apply',
    expectedVersion: 0,
    definitionVersion: 2,
    values: {
      payer: '一',
      payee: '二',
      purpose: '材料',
      currency: 'CNY',
      requested_cents: 1000000,
    },
  };
  await assert.rejects(client.operate(order), /MISSING_UNIT/);
  await client.operate({ ...order, values: { ...order.values, project: 'P01' } });
  const forged = await db.organization.snapshot();
  forged.version++;
  forged.arrays.at(-1).posts.manager = forged.arrays.at(-1).posts.buyer;
  await assert.rejects(db.publishOrganization(forged), /MANAGED_RESOURCE/);
  assert.equal((await catalog('platform')).items[0].source, undefined);
  assert.equal((await catalog('platform')).posts, undefined);
  assert.equal((await catalog('product')).items[0].own.assignments, undefined);
});

test('独立数组按上游版本显式升级，撤权即时拦截旧句柄且重启后恢复授权可查原记录', async (t) => {
  const f = await fixture(t, 'inspection');
  const { send, catalog } = f;
  const root = { ...publish('巡检', 0, { project: field }), revision: 0, requestId: 'publish1' };
  assert.equal(await send('platform', root), 1);
  assert.equal(await send('platform', root), 1);
  await assert.rejects(send('platform', { ...root, label: '重用' }), /REQUEST_CONFLICT/);
  await assert.rejects(send('platform', { ...root, requestId: 'stale' }), /STALE_RESOURCE/);
  await send('platform', grant('gongwuhou', ['submit'], false));
  await assert.rejects(
    send('product', publish('巡检', 1, { custom: field })),
    /EXTENSION_FORBIDDEN/,
  );
  await send('product', publish('巡检', 1));
  await send('product', grant('builder', ['submit'], false));
  const cmd = {
    ...publish('巡检', 1),
    organizationVersion: 1,
    assignments: { submit: 'buyer' },
    readers: ['manager'],
  };
  await send('enterprise', cmd);
  const client = f.db.forActor(buyer);
  const input = {
    requestId: 'record1',
    action: 'submit',
    values: { project: 'P01' },
    arrayId: 'res_inspection',
  };
  await client.recordFact(input);
  await send('platform', publish('巡检', 0, { project: { ...field, label: '项目代码' } }));
  assert.equal((await catalog('enterprise')).items[0].own.lineage.platform, 1);
  await assert.rejects(send('product', publish('巡检', 1)), /STALE_SOURCE/);
  await send('product', publish('巡检', 2));
  await send('enterprise', { ...cmd, organizationVersion: 2, sourceVersion: 2 });
  const versions = await client.unitHistory(input.arrayId, 'project');
  assert.equal(versions.rows[0].field.label, '项目代码');
  assert.equal(versions.rows.at(-1).field.label, '项目编号');
  await send('platform', revoke('gongwuhou'));
  await assert.rejects(client.recordFact(input), /ARRAY_FORBIDDEN/);
  await assert.rejects(client.listOperations({ arrayId: input.arrayId }), /ARRAY_FORBIDDEN/);
  await f.restart();
  assert.equal((await catalog('enterprise')).items[0].active, false);
  await send('platform', grant('gongwuhou', ['submit'], false));
  assert.equal(
    (await f.db.forActor(buyer).listOperations({ arrayId: input.arrayId })).rows.length,
    1,
  );
  await send('product', revoke('builder'));
  assert.equal((await catalog('enterprise')).items[0].active, false);
});

test('上级缩小权限立即作用于下游，配置提交失败时目录、组织、事件同时回滚', async (t) => {
  const f = await fixture(t);
  const { send, catalog, db } = f;
  await send('platform', publish('款项', 0));
  await send('platform', grant('gongwuhou'));
  await send('product', publish('工程款', 1));
  await send('product', grant('builder'));
  const cmd = { ...publish('材料款', 1), organizationVersion: 1, assignments, readers: [] };
  const before = await db.organization.snapshot();
  const events = await db.events.read();
  // Conflicting with a pre-existing local array must leave the command retryable.
  await assert.rejects(
    send('enterprise', { ...cmd, label: before.arrays[0].name }),
    /RESOURCE_CONFLICT/,
  );
  assert.deepEqual(await db.organization.snapshot(), before);
  assert.equal((await catalog('enterprise')).revision, 4);
  assert.deepEqual(await db.events.read(), events);
  await send('enterprise', cmd);
  const manager = db.forActor({ userId: 'ma', postId: 'manager' });
  const actions = async () =>
    Object.keys(
      (await manager.arrayDirectory()).find((a) => a.address.array.id === 'res_payment')?.actions ??
        {},
    );
  assert.deepEqual(await actions(), ['approve', 'review']);
  await send('platform', grant('gongwuhou', ['apply'], false));
  assert.deepEqual(await actions(), []);
  assert.equal((await catalog('enterprise')).items[0].extend, false);
  await assert.rejects(
    send('enterprise', {
      ...cmd,
      assignments: { apply: 'buyer' },
      fields: { project: field },
      organizationVersion: 3,
    }),
    /EXTENSION_FORBIDDEN/,
  );
  await assert.rejects(send('product', grant('builder', ['apply'], true)), /GRANT_WIDENED/);
  await send('platform', grant('gongwuhou'));
  assert.deepEqual(await actions(), ['approve', 'review']);
  await send('product', grant('builder', ['apply', 'approve']));
  assert.deepEqual(await actions(), ['approve']);
  await send('product', revoke('builder'));
  assert.deepEqual(await actions(), []);
});

test('自定义事项不依赖动作名和字段名，拒绝破损流程，按版本还原修改前的值', async (t) => {
  const f = await fixture(t, 'handover');
  const { send, catalog } = f;
  const fields = { state: field, payer: { label: '交接人', type: 'text', max: 60 } };
  // Deliberately out of order. Both field names overlap built-in metadata or columns.
  const workflow = {
    finish: { label: '接收', from: '待接收', to: '已接收', write: ['state'] },
    submit: { label: '送交', from: null, to: '待接收', write: ['state', 'payer'] },
  };
  const draft = { ...publish('物品交接', 0, fields, ['state', 'payer']), workflow };
  for (const [patch, error] of [
    [{ from: null }, /INVALID_WORKFLOW_START/],
    [{ from: '无此步骤' }, /INVALID_WORKFLOW/],
    [{ to: '待接收' }, /INVALID_WORKFLOW/],
    [{ write: ['unknown'] }, /INVALID_FACT_ACTION/],
    [{ sql: 'invalid' }, /INVALID_WORKFLOW/],
    [{ checks: [{ left: 'state', op: 'lt', right: 'payer' }] }, /INVALID_CHECK/],
    [{ checks: [{ left: 'state', op: 'eq', right: 'payer', error: 'other' }] }, /INVALID_CHECK/],
  ]) {
    await assert.rejects(
      send('platform', {
        ...draft,
        workflow: { ...workflow, finish: { ...workflow.finish, ...patch } },
      }),
      error,
    );
  }
  assert.equal((await catalog('platform')).revision, 0);
  await send('platform', draft);
  const actions = ['submit', 'finish'];
  assert.deepEqual((await catalog('platform')).items[0].actions, actions);
  await send('platform', grant('gongwuhou', actions));
  await send('product', publish('物品交接', 1));
  await assert.rejects(send('product', grant('builder', [...actions, 'force'])), /GRANT_WIDENED/);
  await send('product', grant('builder', actions));
  const bind = {
    ...publish('物品交接', 1),
    organizationVersion: 1,
    assignments: { submit: 'buyer', finish: 'manager' },
    readers: [],
  };
  await assert.rejects(
    send('enterprise', { ...bind, assignments: { submit: 'buyer' } }),
    /INVALID_ASSIGNMENTS/,
  );
  await send('enterprise', bind);
  const id = { arrayId: 'res_handover', number: 'A1', definitionVersion: 1 };
  const client = f.db.forActor(buyer);
  const manager = f.db.forActor({ userId: 'ma', postId: 'manager' });
  await client.operate({
    ...id,
    expectedVersion: 0,
    requestId: 'start',
    action: 'submit',
    values: { state: '交出', payer: '小李' },
  });
  const finish = {
    ...id,
    expectedVersion: 1,
    requestId: 'done',
    action: 'finish',
    values: { state: '签收' },
  };
  await send('platform', grant('gongwuhou', ['submit']));
  await assert.rejects(manager.operate(finish), /ARRAY_FORBIDDEN|ACTION_FORBIDDEN/);
  await send('platform', grant('gongwuhou', actions));
  await manager.operate(finish);
  assert.equal((await client.getMatter(id.arrayId, id.number, 1)).values.state, '交出');
  const latest = await client.getMatter(id.arrayId, id.number);
  assert.equal(latest.state, '已接收');
  assert.deepEqual(latest.values, { state: '签收', payer: '小李' });
  const page = await client.queryRows({
    arrayId: id.arrayId,
    grain: 'current',
    select: ['$state', 'payer', 'state'],
  });
  assert.deepEqual(page.rows, [{ $event: 'done', $state: '已接收', state: '签收', payer: '小李' }]);
  const { rows } = await client.listOperations({ arrayId: id.arrayId, number: id.number });
  assert.deepEqual(rows[1].changes.state, { before: '交出', after: '签收' });
});
