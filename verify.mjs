import { openBusiness } from './business.mjs';
import { openAnalytics } from './consume.mjs';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const dir = await mkdtemp(join(tmpdir(), 'objectstack-data-'));
const businessFile = join(dir, 'business.sqlite');
const analysisFile = join(dir, 'metrics.duckdb');
const steps = [];
let app, analytics;
function pass(caseName, actual) {
  steps.push({ case: caseName, actual });
  console.log('PASS', caseName, JSON.stringify(actual));
}
async function report(caseName, minutes) {
  const rows = await analytics.report();
  const expected = Object.entries(minutes).map(([department, amount]) => ({
    tenant: 'demo',
    department,
    period: '2026-04',
    minutes: amount,
  }));
  assert.deepEqual(rows, expected);
  pass(caseName, rows);
}
try {
  app = await openBusiness(businessFile);
  analytics = await openAnalytics(analysisFile);
  await assert.rejects(app.replay(0), /INVALID_PAGE_SIZE/);
  const a = await app.staff('EMP-A', 'A');
  const order = await app.draft('OT-A', a.id, [
    ['2026-04-12', 120],
    ['2026-04-13', 60],
  ]);
  assert.deepEqual(await app.replay(), []);
  await assert.rejects(app.change(order.id, 'approve', [90, 30]), /INVALID_TRANSITION/);
  await app.change(order.id, 'submit');
  assert.deepEqual(await app.replay(), []);
  await report('草稿、待审不入账，跳过提交直接核定被拒绝', {});
  await assert.rejects(app.change(order.id, 'approve', [90, 61]), /OVER_REQUESTED/);
  const pending = { state: 'pending', revision: 0, minutes: [0, 0] };
  assert.deepEqual(await app.read(order.id), pending);
  pass('第二行超出申请值，第一行也回滚', pending);
  await assert.rejects(app.change(order.id, 'approve', [90, 30], true), /SIMULATED_ROLLBACK/);
  assert.deepEqual(await app.read(order.id), pending);
  assert.deepEqual(await app.replay(), []);
  pass('在事件写入后抛错，主单、明细、事件共同回滚', { ...pending, events: 0 });
  await app.change(order.id, 'approve', [90, 30]);
  const [v1] = await app.replay();
  assert.deepEqual(
    v1.lines.map((l) => l.minutes),
    [90, 30],
  );
  assert.equal(await analytics.apply(v1), 'applied');
  await report('核定后按部门和工作月汇总', { A: 120 });
  assert.equal(await analytics.apply(v1), 'duplicate');
  await report('事件重复投递', { A: 120 });
  const collision = structuredClone(v1);
  collision.lines[0].minutes++;
  await assert.rejects(analytics.apply(collision), /EVENT_ID_CONFLICT/);
  await report('同一事件号下不同内容被拒绝', { A: 120 });
  analytics.close();
  analytics = null;
  await app.change(order.id, 'correct', [90, 45]);
  await app.close();
  app = null;
  app = await openBusiness(businessFile);
  analytics = await openAnalytics(analysisFile);
  const after = await app.replay(1);
  assert.equal(after.length, 2);
  await report('消费端停机期间业务已更正，重开两库后下游仍保留前次值', { A: 120 });
  const v2 = after.find((e) => e.revision === 2);
  const invalid = structuredClone(v2);
  invalid.lines[1].minutes = -1;
  await assert.rejects(analytics.apply(invalid), /INVALID_PAYLOAD/);
  assert.equal((await analytics.history()).length, 1);
  await report('消费端第二行校验失败，整批回滚', { A: 120 });
  for (const e of after) await analytics.apply(e);
  await report('分页补消费，旧值被新版本替换', { A: 135 });
  const b = await app.staff('EMP-B', 'B');
  const second = await app.draft('OT-B', b.id, [['2026-04-13', 60]]);
  await app.change(second.id, 'submit');
  await app.change(second.id, 'approve', [60]);
  for (const e of await app.replay()) await analytics.apply(e);
  await report('第二个部门独立汇总', { A: 135, B: 60 });
  await app.change(order.id, 'cancel');
  const all = await app.replay(2);
  assert.equal(all.length, 4);
  for (const e of all) await analytics.apply(e);
  await report('撤销 A 单后只剩 B 部门的有效工时', { B: 60 });
  const history = await analytics.history();
  assert.equal(history.length, 4);
  analytics.close();
  analytics = null;
  analytics = await openAnalytics(join(dir, 'rebuilt.duckdb'));
  for (const e of [...all].sort((a, b) => b.revision - a.revision)) await analytics.apply(e);
  assert.deepEqual(await analytics.history(), history);
  await report('空库倒序重放，旧版本没有恢复已撤销的工时', { B: 60 });
  await writeFile(join(dir, 'events.json'), JSON.stringify(all, null, 2) + '\n');
  await writeFile(
    join(dir, 'results.json'),
    JSON.stringify({ node: process.version, steps, history }, null, 2) + '\n',
  );
  console.log('RESULT', steps.length, 'passed');
  console.log('OUTPUT', dir);
} finally {
  if (app) await app.close();
  if (analytics) analytics.close();
}
