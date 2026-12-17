// Hand-authored ObjectStack metadata and business commands. No AI provider or CLI.
import { ObjectQL } from '@objectstack/objectql';
import { SqliteWasmDriver } from '@objectstack/driver-sqlite-wasm';
import { ObjectSchema, Field } from '@objectstack/spec/data';

const obj = (name, label, fields) => ObjectSchema.parse({ name, label, fields });
const text = (label, unique = false) => Field.text({ label, required: true, unique });
const number = (label) => Field.number({ label, required: true });
const lookup = (name, label) => Field.lookup(name, { label, required: true });
export const STAFF = 'gwy_employee',
  DOC = 'gwy_overtime',
  LINE = 'gwy_overtime_line',
  EVENT = 'gwy_outbox';
export const models = [
  obj(STAFF, '员工', { name: text('员工号', true), department: text('部门编码') }),
  obj(DOC, '加班申请', {
    name: text('单号', true),
    employee: lookup(STAFF, '员工'),
    department: text('申请时部门快照'),
    state: Field.select(
      ['draft', 'pending', 'approved', 'cancelled'].map((value) => ({ value, label: value })),
      { label: '状态', required: true },
    ),
    revision: number('业务版本'),
  }),
  obj(LINE, '加班明细', {
    name: text('明细号', true),
    request: lookup(DOC, '申请单'),
    work_day: Field.date({ label: '工作日', required: true }),
    requested_minutes: number('申请分钟'),
    approved_minutes: number('核定分钟'),
  }),
  obj(EVENT, '待投递事件', {
    name: text('事件标识', true),
    request: lookup(DOC, '申请单'),
    revision: number('业务版本'),
    body: Field.textarea({ label: '完整快照', required: true }),
  }),
];

const context = { tenantId: 'demo' };
const active = (state) => ['approved', 'cancelled'].includes(state);
const check = (ok, msg) => {
  if (!ok) throw Error(msg);
};
function duration(n) {
  check(Number.isSafeInteger(n) && n > 0 && n <= 1440, 'INVALID_MINUTES');
  return n;
}
const orderedLines = (request) => ({
  where: { request },
  orderBy: [{ field: 'name', order: 'asc' }],
  limit: 101,
});

export async function openEngine(filename, definitions = models) {
  const db = new ObjectQL();
  const driver = new SqliteWasmDriver({ filename, persist: 'on-write' });
  db.registerDriver(driver, true);
  for (const model of definitions) db.registerObject(model);
  await db.init();
  await db.syncSchemas();
  return db;
}

export async function openBusiness(filename) {
  return attachOvertime(await openEngine(filename));
}

export function attachOvertime(db, clock = () => new Date()) {
  // In the demo each command runs in an explicit transaction. An approval
  // changes the header last so the hook sees all final detail rows.
  db.registerHook('afterUpdate', async (ctx) => {
    if (ctx.object !== DOC) return;
    const head = ctx.result;
    if (!active(head?.state) || head.revision === ctx.previous?.revision) return;
    const options = { context: ctx.input.options.context };
    check(options.context?.transaction, 'TRANSACTION_REQUIRED');
    const items = await db.find(LINE, orderedLines(head.id), options);
    check(items.length > 0 && items.length <= 100, 'BAD_LINE_COUNT');
    const event = {
      tenant: context.tenantId,
      recorded_at: clock().toISOString(),
      event_id: head.name + '@' + head.revision,
      doc: head.name,
      revision: head.revision,
      state: head.state,
      employee_id: head.employee,
      department: head.department,
      lines: items.map((row) => ({
        line: row.name,
        work_day: String(row.work_day).slice(0, 10),
        minutes: duration(row.approved_minutes),
      })),
    };
    await db.insert(
      EVENT,
      {
        name: event.event_id,
        request: head.id,
        revision: head.revision,
        body: JSON.stringify(event),
      },
      options,
    );
  });
  const run = (fn) => db.transaction((ctx) => fn({ context: ctx }), context, { require: true });
  async function staff(code, department) {
    return db.insert(STAFF, { name: code, department }, { context });
  }
  async function draft(code, employee, items) {
    return run(async (options) => {
      check(items.length > 0 && items.length <= 100, 'BAD_LINE_COUNT');
      const [person] = await db.find(STAFF, { where: { id: employee }, limit: 1 }, options);
      check(person, 'UNKNOWN_EMPLOYEE');
      const head = await db.insert(
        DOC,
        { name: code, employee, department: person.department, state: 'draft', revision: 0 },
        options,
      );
      for (const [i, row] of items.entries()) {
        await db.insert(
          LINE,
          {
            name: code + '-' + String(i + 1).padStart(3, '0'),
            request: head.id,
            work_day: row[0],
            requested_minutes: duration(row[1]),
            approved_minutes: 0,
          },
          options,
        );
      }
      return head;
    });
  }
  const transitions = {
    submit: ['draft', 'pending'],
    approve: ['pending', 'approved'],
    correct: ['approved', 'approved'],
    cancel: ['approved', 'cancelled'],
  };
  async function change(id, action, minutes, injectFailure = false) {
    return run(async (options) => {
      const [head] = await db.find(DOC, { where: { id }, limit: 1 }, options);
      const [from, to] = transitions[action] ?? [];
      check(head && from && head.state === from, 'INVALID_TRANSITION');
      if (to === 'approved') {
        const items = await db.find(LINE, orderedLines(id), options);
        check(
          items.length > 0 && items.length <= 100 && items.length === minutes?.length,
          'BAD_LINE_COUNT',
        );
        for (const [i, line] of items.entries()) {
          const n = duration(minutes[i]);
          check(n <= line.requested_minutes, 'OVER_REQUESTED');
          await db.update(LINE, { id: line.id, approved_minutes: n }, options);
        }
      }
      const result = await db.update(
        DOC,
        { id, state: to, revision: head.revision + (active(to) ? 1 : 0) },
        options,
      );
      if (injectFailure) {
        const name = head.name + '@' + (head.revision + 1);
        const events = await db.find(EVENT, { where: { name }, limit: 1 }, options);
        check(events.length === 1, 'EVENT_MISSING_INSIDE_TX');
        throw Error('SIMULATED_ROLLBACK');
      }
      return result;
    });
  }
  // Full replay is deliberate. Offset pagination is used with writes paused.
  async function replay(pageSize = 2) {
    check(Number.isSafeInteger(pageSize) && pageSize > 0, 'INVALID_PAGE_SIZE');
    const out = [];
    for (let offset = 0; ; offset += pageSize) {
      const rows = await db.find(
        EVENT,
        { orderBy: [{ field: 'name', order: 'asc' }], offset, limit: pageSize },
        { context },
      );
      out.push(...rows.map((r) => JSON.parse(r.body)));
      if (rows.length < pageSize) return out;
    }
  }
  async function read(id) {
    const [head] = await db.find(DOC, { where: { id }, limit: 1 }, { context });
    const lines = await db.find(LINE, orderedLines(id), { context });
    return {
      state: head.state,
      revision: head.revision,
      minutes: lines.map((r) => r.approved_minutes),
    };
  }
  return { staff, draft, change, replay, read, close: () => db.destroy() };
}
