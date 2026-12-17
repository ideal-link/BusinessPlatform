import { mkdtemp, readFile, writeFile, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import assert from 'node:assert/strict';
import { bindForms } from './forms.mjs';
import { openEngine, attachOvertime, models, STAFF, DOC } from '../business.mjs';
import { openAnalytics } from '../consume.mjs';
import { minutes, publish, compile } from './catalog.mjs';
import { assignments, sales, payroll, definitions, snapshot, reportAt } from './reference.mjs';

const [v1, v2] = JSON.parse(await readFile(new URL('./time-models.json', import.meta.url), 'utf8'));
const dir = await mkdtemp(join(tmpdir(), 'os-history-'));
const file = join(dir, 'business.sqlite');
const objects = [...models, ...definitions];
const options = { context: { tenantId: 'demo' } };
const cases = [];
function pass(name, result) {
  console.log('PASS', name, JSON.stringify(result));
  cases.push({ name, result });
}
const day = (d) => new Date('2026-' + d + 'T00:00:00.000Z').toISOString();
let time = day('04-30');
let db, analytics;
try {
  db = await openEngine(file, objects);
  let app = attachOvertime(db, () => new Date(time));
  const employee = await app.staff('EMP-01', 'A');
  const emp = employee.id;
  await publish(db, v1);
  const fieldwork = bindForms(db, v1, 'demo');
  const old = await fieldwork('fieldwork', {
    name: 'SHIFT-1',
    employee: emp,
    work_day: '2026-04-02',
    minutes: { amount: 1.5, unit: 'h' },
  });
  await assert.rejects(
    fieldwork('travel', { travel: { amount: 15, unit: 'min' } }, old.id),
    /FIELD_NOT_PUBLISHED/,
  );
  assert.equal(old.minutes, minutes(90, 'min'));
  assert.throws(() => minutes(1, 'day'), /INVALID_UNIT/);
  assert.throws(() => minutes(-1, 'min'), /INVALID_UNIT/);
  pass('动态对象，时长规则复用与单位校验', old.minutes);
  await publish(db, v2, v1);
  const readShift = () => db.find(v2.key, { orderBy: [{ field: 'name', order: 'asc' }] }, options);
  const [prev] = await readShift();
  assert.equal(prev.id, old.id);
  assert.equal(prev.minutes, 90);
  assert.equal(prev.travel, null);
  assert.equal(db.getObject(v2.key).fields.minutes.label, '作业时长');
  await db.insert(
    v2.key,
    {
      name: 'SHIFT-2',
      employee: emp,
      work_day: '2026-04-03',
      minutes: minutes(90, 'min'),
      travel: minutes(0.5, 'h'),
    },
    options,
  );
  const submit = bindForms(db, v2, 'demo');
  const travel = { amount: 15, unit: 'min' };
  await assert.rejects(
    submit('travel', { travel, minutes: { amount: 999, unit: 'min' } }, old.id),
    /NOT_WRITABLE/,
  );
  await assert.rejects(submit('travel', { travel }, 'unknown'), /RECORD_NOT_FOUND/);
  await submit('travel', { travel }, old.id);
  const shared = (await readShift()).filter((x) => x.name === 'SHIFT-1');
  assert.equal(shared.length, 1);
  assert.equal(shared[0].id, old.id);
  assert.equal(shared[0].minutes, 90);
  assert.equal(shared[0].travel, 15);
  pass('外勤登记与路途补录共用一条记录，拒绝越界改写', {
    minutes: shared[0].minutes,
    travel: shared[0].travel,
  });
  pass('运行时新增可空字段，改标签名后旧记录可读可补录', {
    oldMinutes: prev.minutes,
    oldTravel: prev.travel,
  });
  const breaking = structuredClone(v2);
  breaking.version++;
  breaking.tags[2][1] = 'text';
  await assert.rejects(publish(db, breaking, v2), /MIGRATION_REQUIRED/);
  const mandatory = structuredClone(v2);
  mandatory.version++;
  mandatory.tags.push(['reason', 'text', '原因', true]);
  await assert.rejects(publish(db, mandatory, v2), /BACKFILL_REQUIRED/);
  pass('应用层拒绝原地换类型和无回填新增必填字段', true);
  await app.close();
  db = null;
  db = await openEngine(file, [...objects, compile(v2)]);
  app = attachOvertime(db, () => new Date(time));
  const values = (await readShift()).map((x) => [x.minutes, x.travel]);
  assert.deepEqual(values, [
    [90, 15],
    [90, 30],
  ]);
  pass('按新版模型重开业务库后数值保持', values);
  const order = await app.draft('OT-1', emp, [
    ['2026-04-15', 120],
    ['2026-04-16', 60],
  ]);
  await app.change(order.id, 'submit');
  await app.change(order.id, 'approve', [120, 60]);
  await db.update(STAFF, { id: emp, department: 'B' }, options);
  const [expanded] = await db.find(
    DOC,
    { where: { id: order.id }, expand: { employee: { fields: ['name', 'department'] } } },
    options,
  );
  assert.deepEqual(expanded.employee, { name: 'EMP-01', department: 'B' });
  assert.equal(expanded.department, 'A');
  pass('关联显示员工当前部门，申请单保留创建时部门', {
    current: expanded.employee.department,
    atSubmission: expanded.department,
  });
  time = day('05-07');
  await app.change(order.id, 'correct', [120, 45]);

  const add = (table, name, department, work, known, cents) =>
    db.insert(
      table,
      {
        name,
        employee: emp,
        department,
        work_day: '2026-' + work,
        known_at: day(known),
        ...(cents === undefined ? {} : { cents }),
      },
      options,
    );
  await add(assignments, 'H-1', 'A', '01-01', '01-01');
  await add(assignments, 'H-2', 'B', '04-16', '05-03');
  await add(sales, 'S-1', 'A', '04-10', '04-11', 6000000);
  await add(sales, 'S-2', 'A', '04-18', '04-19', 4000000);
  await add(sales, 'S-3', 'B', '04-25', '04-26', 2000000);
  await add(payroll, 'W-1', 'A', '04-30', '04-30', 800000);
  await add(payroll, 'W-2', 'B', '04-30', '04-30', 600000);
  analytics = await openAnalytics(join(dir, 'metrics.duckdb'));
  const con = analytics.connection;
  const [event, correction] = await app.replay(1);
  for (const e of [correction, event, correction]) await analytics.apply(e);
  await snapshot(db, con);
  const at = (d) => reportAt(con, day(d));
  const A = (m) => ({
    department: 'A',
    period: '2026-04',
    minutes: m,
    salesCents: 10000000,
    payrollCents: 800000,
  });
  const B = (m) => ({
    department: 'B',
    period: '2026-04',
    minutes: m,
    salesCents: 2000000,
    payrollCents: 600000,
  });
  const original = await at('05-01');
  assert.deepEqual(original, [A(180), B(null)]);
  pass('5月1日可见的四月数据，按部门分别聚合三域', original);
  const naive = (
    await con.runAndReadAll(
      "SELECT SUM(w.minutes)::INT AS minutes, SUM(s.cents)::INT AS sales FROM approved_work w JOIN confirmed_sales s USING(tenant,department,period) WHERE department='A'",
    )
  ).getRowObjectsJson()[0];
  assert.deepEqual(naive, { minutes: 360, sales: 20000000 });
  pass('对照实验，直接连明细导致工时和销售各放大两倍', naive);
  const transferred = await at('05-04');
  assert.deepEqual(transferred, [A(120), B(60)]);
  pass('5月3日补录4月16日调岗，生效日归新部门', transferred);
  const corrected = await at('05-08');
  assert.deepEqual(corrected, [A(120), B(45)]);
  pass('5月7日更正后回算，工时改变，业绩和工资仍按单据归属', corrected);
  assert.deepEqual(await at('05-01'), original);
  pass('最新数据已到，仍能还原原口径', true);
  time = day('05-10');
  await app.change(order.id, 'cancel');
  const reversed = await app.replay();
  for (const e of reversed.reverse()) await analytics.apply(e);
  const cancelled = await at('05-11');
  assert.deepEqual(cancelled, [A(null), B(null)]);
  assert.deepEqual(await at('05-08'), corrected);
  pass('撤销后排除工时并保留另外两域及历史报表', cancelled);
  const missing = structuredClone(event);
  missing.employee_id = 'unknown';
  missing.event_id = 'OT-X@1';
  missing.doc = 'OT-X';
  missing.recorded_at = day('05-12');
  await analytics.apply(missing);
  await assert.rejects(at('05-13'), /UNASSIGNED_EMPLOYEE/);
  pass('归属缺失拒绝发布', true);
  await add(assignments, 'H-conflict', 'C', '04-16', '05-03');
  await assert.rejects(snapshot(db, con), /AMBIGUOUS_PRIMARY_ASSIGNMENT/);
  assert.deepEqual(await at('05-04'), transferred);
  pass('冲突任职拒绝更新，保留上次有效快照', true);
  const legacy = { ...event, doc: 'OT-LEGACY', event_id: 'OT-LEGACY@1' };
  delete legacy.recorded_at;
  const oldStore = await openAnalytics(':memory:');
  try {
    assert.equal(await oldStore.apply(legacy), 'applied');
    assert.deepEqual(await oldStore.report(), [
      { tenant: 'demo', department: 'A', period: '2026-04', minutes: 180 },
    ]);
    await assert.rejects(reportAt(oldStore.connection, day('05-01')), /UNKNOWN_EVENT_CLOCK/);
  } finally {
    oldStore.close();
  }
  pass('缺时间的旧事件可进当前快照，但禁止猜测历史可见时间', true);
  await mkdir('results', { recursive: true });
  await writeFile('results/phase2.json', JSON.stringify({ cases }, null, 2) + '\n');
  console.log('PHASE2', cases.length, 'passed');
} finally {
  if (analytics) analytics.close();
  if (db) await db.destroy();
}
