// Run with npm run demo. All actors and records below are fictional.
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDataLayer } from '../data/service.mjs';
import { openAnalytics } from '../consume.mjs';

const directory = await mkdtemp(join(tmpdir(), 'data-demo-'));
const tenant = 'sample';
let day = '2026-04-30';
const clock = () => new Date(day + 'T00:00:00.000Z');
const app = await openDataLayer({ directory, tenant, clock, extra: { x_room: '归档室' } });
const warehouse = await openAnalytics(join(directory, 'report.duckdb'));
const actor = (role, extra = {}) => ({ tenant, userId: role + '-01', role, ...extra });
const send = (who, form, requestId, values, target) =>
  app.execute(who, {
    form,
    requestId,
    release: app.describe(who, form).release,
    values,
    ...(target ? { id: target.id, expectedVersion: target.rowVersion } : {}),
  });
try {
  const clerk = actor('clerk'),
    director = actor('director'),
    auditor = actor('auditor');
  const letter = await send(clerk, 'mail.register', 'register-1', {
    number: 'IN-1',
    subject: '四月值班安排',
    x_room: '南区',
  });
  await send(director, 'mail.sign', 'sign-1', { opinion: '交办公室办理' }, letter);
  console.log('收文复核', (await app.read(auditor, 'mail.review', letter.id)).values);
  const person = await app.provisionEmployee('E-01', 'A');
  await app.appendReference('assignment', {
    name: 'A-1',
    employee: person.id,
    department: 'A',
    day: '2026-01-01',
    knownAt: '2026-01-01T00:00:00.000Z',
  });
  await app.appendReference('assignment', {
    name: 'A-2',
    employee: person.id,
    department: 'B',
    day: '2026-04-16',
    knownAt: '2026-05-03T00:00:00.000Z',
  });
  const employee = actor('employee', { employeeId: person.id }),
    manager = actor('manager', { department: 'A' });
  const request = await send(employee, 'ot.apply', 'apply-1', {
    number: 'OT-1',
    items: [
      { day: '2026-04-15', requested: { amount: 2, unit: 'h' } },
      { day: '2026-04-16', requested: { amount: 60, unit: 'min' } },
    ],
  });
  const {
    values: { items },
  } = await app.read(manager, 'ot.approve', request.id);
  const decision = {
    items: items.map(({ line }, i) => ({ line, approved: { amount: [90, 30][i], unit: 'min' } })),
  };
  const approved = await send(manager, 'ot.approve', 'approve-1', decision, request);
  await app.deliver(warehouse.apply);
  console.log('核定后', await warehouse.report());
  console.log(
    '5 月 1 日所知',
    await app.reportAt(warehouse.connection, '2026-05-01T00:00:00.000Z'),
  );
  console.log('补录调岗后', await app.reportAt(warehouse.connection, '2026-05-04T00:00:00.000Z'));
  day = '2026-05-07';
  decision.items[1].approved.amount = 45;
  const corrected = await send(manager, 'ot.correct', 'correct-1', decision, approved);
  await app.deliver(warehouse.apply);
  console.log('更正后', await warehouse.report());
  day = '2026-05-10';
  await send(manager, 'ot.cancel', 'cancel-1', {}, corrected);
  await app.deliver(warehouse.apply);
  console.log('撤销后', await warehouse.report());
  console.log('撤销后回看核定版', (await app.read(actor('hr'), 'ot.review', request.id, 2)).values);
} finally {
  warehouse.close();
  await app.close();
  await rm(directory, { recursive: true, force: true });
}
