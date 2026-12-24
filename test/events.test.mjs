import assert from 'node:assert/strict';
import { test } from 'node:test';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { mkdtemp, rm } from 'node:fs/promises';
import { openDatabase } from '@ideal-link/database';
import { openDataLayer } from '../data/service.mjs';
import { config } from '../examples/sdk.mjs';
import {
  paymentOrganization,
  identity,
  steps,
  command,
  at,
} from '../examples/payment-organization.mjs';

const buyer = { userId: 'lin', postId: 'buyer' };
const admin = { adminId: 'hr_1', name: '人事' };
const req = { tenantId: 'test', companyId: 'builder', requestId: 'attempt_1', traceId: 'trace_1' };
const action = {
  arrayId: 'goods-A',
  requestId: 'business_1',
  action: 'check',
  values: { quantity: 791235 },
};
async function fixture(t) {
  const directory = await mkdtemp(join(tmpdir(), 'gwy-events-'));
  const handles = [];
  t.after(async () => {
    for (const db of handles) await db.close();
    await rm(directory, { recursive: true, force: true });
  });
  async function open(tenant = 'test') {
    const db = await openDatabase({ directory, tenant, organization: config(), resume: true });
    handles.push(db);
    return db;
  }
  return { open, directory };
}

test('请求身份绑定、读写分离、旧请求重放不重复发事件，事件不携带数元值', async (t) => {
  const { open } = await fixture(t);
  const db = await open(),
    context = { ...req, ...buyer };
  for (const bad of [
    { tenantId: 'another' },
    { companyId: 'other' },
    { userId: 'ma' },
    { postId: 'manager' },
    { traceId: '' },
    { adminId: 'spoof' },
  ]) {
    assert.throws(() => db.forActor(buyer, { ...context, ...bad }), /INVALID_REQUEST_CONTEXT/);
  }
  const client = db.forActor(buyer, context);
  context.traceId = 'tampered';
  assert.equal(client.events, undefined);
  await client.catalog();
  const note = await client.recordFact(action);
  const replay = await db.forActor(buyer, { ...context, requestId: 'retry' }).recordFact(action);
  assert.deepEqual(note, replay);
  const { rows } = await db.events.read();
  assert.equal(rows.length, 1);
  assert.equal(rows[0].commandId, action.requestId);
  assert.equal(rows[0].type, 'fact.recorded');
  assert.deepEqual(rows[0].context, { ...req, ...buyer });
  assert.equal(JSON.stringify(rows).includes('791235'), false);
  assert.deepEqual((await db.events.read({ traceId: 'trace_1' })).rows, rows);
  assert.deepEqual((await db.events.read({ traceId: 'other' })).rows, []);
  assert.deepEqual((await (await open('other')).events.read()).rows, []);
});

test('组织交接按事务合为一个事件，配置发布单独记录，预览、失效操作和查询不通知', async (t) => {
  const db = await (await fixture(t)).open();
  const ctx = { ...req, adminId: admin.adminId };
  const cmd = {
    requestId: 'transfer',
    expectedVersion: 1,
    reason: '项目交接',
    changes: [
      { op: 'leave', user: 'lin', post: 'buyer' },
      { op: 'appoint', user: 'ma', post: 'buyer' },
    ],
  };
  const old = db.forActor(buyer);
  await db.organization.preview(admin, cmd);
  await assert.rejects(
    db.organization.execute(admin, cmd, { ...ctx, adminId: 'other' }),
    /INVALID_REQUEST_CONTEXT/,
  );
  assert.equal((await db.events.read()).rows.length, 0);
  await db.organization.execute(admin, cmd, ctx);
  await db.organization.execute(admin, cmd, ctx);
  await assert.rejects(old.recordFact(action), /INACTIVE_POST/);
  const next = await db.organization.snapshot();
  next.version++;
  await db.previewOrganization(next);
  await db.publishOrganization(next, { ...ctx, traceId: 'second' });
  await assert.rejects(db.publishOrganization(next), /STALE_POLICY/);
  const { rows } = await db.events.read();
  assert.deepEqual(
    rows.map((e) => e.type),
    ['organization.appointment.changed', 'configuration.published'],
  );
  assert.deepEqual(rows[0].data.changes.map((c) => c.userId).sort(), ['lin', 'ma']);
  assert.equal(rows[1].organizationVersion, 3);
  assert.deepEqual(rows[0].context, ctx);
  assert.equal((await db.events.read({ limit: 1 })).next, 1);
  assert.equal((await db.events.read({ after: 1 })).rows[0].context.traceId, 'second');
});

test('事务末尾的事件写入校验失败时，原始记录和组织修订同步回滚', async (t) => {
  const { directory } = await fixture(t);
  const app = await openDataLayer({ directory, tenant: 'test', organization: config() });
  try {
    const actor = { ...buyer, tenant: 'test' };
    await assert.rejects(
      app.recordFact(actor, action, { ...req, ...buyer, postId: 'other' }),
      /INVALID_REQUEST_CONTEXT/,
    );
    assert.equal((await app.listOperations(actor, {})).rows.length, 0);
    const change = {
      requestId: 'new_user',
      expectedVersion: 1,
      reason: '新增人员',
      changes: [{ op: 'user', id: 'new_1', name: '小夏' }],
    };
    await assert.rejects(
      app.editOrganization(admin, change, false, { ...req, adminId: 'other' }),
      /INVALID_REQUEST_CONTEXT/,
    );
    assert.equal((await app.organizationSnapshot()).version, 1);
    assert.equal((await app.organizationHistory({ id: 'new_1' })).rows.length, 0);
    assert.equal((await app.readEvents()).rows.length, 0);
    await app.recordFact(actor, action);
    assert.equal((await app.readEvents()).rows[0].sequence, 1);
  } finally {
    await app.close();
  }
});

test('分别记录消费进度，失败后重启从未确认事件继续，回调可在队列外读 SDK', async (t) => {
  const { open } = await fixture(t);
  let db = await open();
  for (let i = 0; i < 3; i++)
    await db.forActor(buyer).recordFact({ ...action, requestId: 'fact_' + i });
  const seen = [];
  await assert.rejects(
    db.events.consume('audit', async (e) => {
      seen.push(e.eventId);
      await db.organization.snapshot();
      if (e.sequence === 2) throw Error('subscriber_failed');
      return 'applied';
    }),
    /subscriber_failed/,
  );
  assert.equal(await db.events.checkpoint('audit'), 1);
  assert.deepEqual(await db.events.consume('other', () => 'applied', 2), {
    count: 2,
    position: 2,
    hasMore: true,
  });
  await assert.rejects(
    db.events.consume('other', () => undefined),
    /NOT_ACKNOWLEDGED/,
  );
  await db.close();
  db = await open();
  const ack = await db.events.consume('audit', async (e) => {
    await assert.rejects(
      db.events.consume('audit', () => 'applied'),
      /CONSUMER_BUSY/,
    );
    if (e.sequence === 2) {
      assert.equal(e.eventId, seen[1]);
      return 'duplicate';
    }
    return 'applied';
  });
  assert.deepEqual(ack, { position: 3, count: 2, hasMore: false });
  assert.equal(await db.events.checkpoint('other'), 2);
  assert.equal((await db.events.consume('audit', () => 'applied')).count, 0);
});

test('一笔款项的四次办理逐次通知，取数不增加事件', async (t) => {
  const { directory } = await fixture(t);
  const app = await openDataLayer({
    directory,
    tenant: 'site',
    organization: paymentOrganization(),
    clock: () => new Date(at('14:00')),
  });
  try {
    for (const [i, step] of steps.entries()) await app.operate(identity(step[1]), command(step, i));
    await app.paymentTotals(identity('director'), 'pay-A');
    const { rows } = await app.readEvents();
    assert.equal(rows.length, 4);
    assert.ok(rows.every((e) => e.type === 'matter.operated'));
    assert.deepEqual(
      rows.map((e) => e.data.version),
      [1, 2, 3, 4],
    );
  } finally {
    await app.close();
  }
});
