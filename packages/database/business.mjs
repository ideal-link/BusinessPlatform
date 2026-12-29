// Hand-authored ObjectStack metadata and business commands. No AI provider or CLI.
import { postgresDriver } from './data/postgres.mjs';
import { ObjectQL } from '@objectstack/objectql';
import { SqliteWasmDriver } from '@objectstack/driver-sqlite-wasm';
import { STAFF, DOC, LINE, EVENT, core, compileObjects } from './data/catalog.mjs';
export { STAFF, DOC, LINE, EVENT };
export const models = compileObjects(core);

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

export async function openEngine(storage, definitions = models) {
  const db = new ObjectQL();
  const driver =
    typeof storage === 'object' && storage?.postgresUrl !== undefined
      ? storage.bootstrapDriver ?? postgresDriver(storage)
      : new SqliteWasmDriver({ filename: storage, persist: 'on-write' });
  db.registerDriver(driver, true);
  for (const model of definitions) db.registerObject(model);
  try {
    await db.init();
    await db.syncSchemas();
    return db;
  } catch (e) {
    await db.destroy().catch(() => {});
    await driver
      .getKnex()
      ?.destroy()
      .catch(() => {});
    throw e;
  }
}

export async function openBusiness(filename) {
  return attachOvertime(await openEngine(filename));
}

export function attachOvertime(db, clock = () => new Date(), tenantId = 'demo') {
  const context = { tenantId };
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
      contract: 'overtime.snapshot.v1',
      source: DOC,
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
        dispatch: 'pending',
      },
      options,
    );
  });
  // The form service owns the outer transaction, including the command receipt.
  const run = (tx, fn) => {
    if (tx) {
      check(tx.context?.transaction && tx.context.tenantId === tenantId, 'BAD_TRANSACTION');
      return fn(tx);
    }
    return db.transaction((ctx) => fn({ context: ctx }), context, { require: true });
  };
  async function staff(code, department) {
    return db.insert(STAFF, { name: code, department }, { context });
  }
  async function draft(code, employee, items, tx, producer = {}) {
    return run(tx, async (options) => {
      check(items.length > 0 && items.length <= 100, 'BAD_LINE_COUNT');
      const [person] = await db.find(STAFF, { where: { id: employee }, limit: 1 }, options);
      check(person, 'UNKNOWN_EMPLOYEE');
      const head = await db.insert(
        DOC,
        {
          name: code,
          employee,
          department: producer.producer_department ?? person.department,
          state: 'draft',
          revision: 0,
          ...producer,
        },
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
  async function change(id, action, minutes, injectFailure = false, tx) {
    return run(tx, async (options) => {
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
