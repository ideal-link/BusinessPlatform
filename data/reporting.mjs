// Server-only ingestion of append-only sources. These are independent feeds,
// never writable by an overtime form or a calculated display field.
import assert from 'node:assert/strict';
import { assignments, sales, payroll, snapshot, reportAt } from '../phase2/reference.mjs';
import { normalize, plain } from './units.mjs';
import { STAFF, EVENT } from './catalog.mjs';

const feeds = { assignment: assignments, sale: sales, payroll };
function instant(text) {
  assert.ok(
    typeof text === 'string' &&
      /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(text) &&
      Number.isFinite(Date.parse(text)) &&
      new Date(text).toISOString() === text,
    'INVALID_INSTANT',
  );
  return text;
}

export function reporting(db, tenant, serialize) {
  const options = { context: { tenantId: tenant } };
  const exists = async (object, where) =>
    (await db.find(object, { where: { organization_id: tenant, ...where }, limit: 1 }, options))
      .length > 0;
  async function append(kind, row) {
    assert.ok(typeof kind === 'string' && Object.hasOwn(feeds, kind) && plain(row), 'UNKNOWN_FEED');
    const allowed = ['name', 'employee', 'department', 'day', 'knownAt'];
    if (kind !== 'assignment') allowed.push('cents');
    assert.ok(
      Object.keys(row).every((k) => allowed.includes(k)),
      'UNKNOWN_REFERENCE_FIELD',
    );
    assert.ok(
      typeof row.employee === 'string' &&
        row.employee.length > 0 &&
        (await exists(STAFF, { id: row.employee })),
      'UNKNOWN_EMPLOYEE',
    );
    const data = {
      employee: row.employee,
      name: normalize({ type: 'text', max: 48 }, row.name),
      department: normalize({ type: 'text', max: 80 }, row.department),
      work_day: normalize({ type: 'day' }, row.day),
      known_at: instant(row.knownAt),
    };
    if (kind !== 'assignment') {
      assert.ok(Number.isSafeInteger(row.cents), 'INVALID_CENTS');
      data.cents = row.cents;
    }
    assert.ok(!(await exists(feeds[kind], { name: data.name })), 'DUPLICATE_REFERENCE');
    if (kind === 'assignment')
      assert.ok(
        !(await exists(assignments, {
          employee: data.employee,
          work_day: data.work_day,
          known_at: data.known_at,
        })),
        'AMBIGUOUS_PRIMARY_ASSIGNMENT',
      );
    return db.insert(feeds[kind], data, options);
  }
  return {
    appendReference(kind, row) {
      const input = structuredClone(row);
      return serialize(() => append(kind, input));
    },
    reportAt: (connection, cutoff) =>
      serialize(async () => {
        instant(cutoff);
        assert.ok(!(await exists(EVENT, { dispatch: 'pending' })), 'EVENTS_PENDING');
        await snapshot(db, connection, tenant);
        return reportAt(connection, cutoff, tenant);
      }),
  };
}
