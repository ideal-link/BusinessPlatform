import { compile } from './catalog.mjs';
import { readFile } from 'node:fs/promises';
import assert from 'node:assert/strict';

const base = [
  ['employee', 'employee', '人员', true],
  ['department', 'text', '归属部门', true],
  ['work_day', 'day', '业务日期', true],
  ['known_at', 'instant', '系统知晓时间', true],
];
export const assignments = 'gwy_assignment',
  sales = 'gwy_sales',
  payroll = 'gwy_payroll';
export const definitions = [
  compile({ key: assignments, label: '主岗生效记录', tags: base }),
  ...[
    [sales, '确认销售'],
    [payroll, '工资费用分摊'],
  ].map(([key, label]) =>
    compile({ key, label, tags: [...base, ['cents', 'cents', '金额分', true]] }),
  ),
];

// The three reference feeds are append-only fixtures read through ObjectQL.
// The test pauses writes while taking each snapshot. Use explicit pages, not a fixed first page.
const names = [
  [assignments, 'assignment'],
  [sales, 'sale'],
  [payroll, 'pay'],
];
export async function snapshot(db, con, tenant = 'demo') {
  await con.run('BEGIN');
  try {
    for (const [source, target] of names) {
      await con.run(
        'CREATE OR REPLACE TEMP TABLE ' +
          target +
          ' (tenant VARCHAR, id VARCHAR, employee VARCHAR, department VARCHAR, work_day DATE, known_at TIMESTAMPTZ, cents BIGINT, PRIMARY KEY(tenant,id))',
      );
      const pageSize = 2;
      for (let offset = 0; ; offset += pageSize) {
        const data = await db.find(
          source,
          {
            where: { organization_id: tenant },
            orderBy: [{ field: 'name', order: 'asc' }],
            offset,
            limit: pageSize,
          },
          { context: { tenantId: tenant } },
        );
        for (const row of data) {
          assert.equal(row.organization_id, tenant);
          assert.ok(source === assignments || Number.isSafeInteger(row.cents));
          await con.run(
            'INSERT INTO ' + target + ' VALUES ($1,$2,$3,$4,$5::DATE,$6::TIMESTAMPTZ,$7)',
            [
              tenant,
              row.name,
              row.employee,
              row.department,
              String(row.work_day).slice(0, 10),
              new Date(row.known_at).toISOString(),
              row.cents ?? null,
            ],
          );
        }
        if (data.length < pageSize) break;
      }
    }
    const conflicts = (
      await con.runAndReadAll(
        'SELECT employee FROM assignment GROUP BY tenant,employee,work_day,known_at HAVING count(*)>1',
      )
    ).getRowObjectsJson();
    assert.equal(conflicts.length, 0, 'AMBIGUOUS_PRIMARY_ASSIGNMENT');
    await con.run('COMMIT');
  } catch (e) {
    await con.run('ROLLBACK');
    throw e;
  }
}

const asOf = await readFile(new URL('./as-of.sql', import.meta.url), 'utf8');
const aggregate = await readFile(new URL('./rollup.sql', import.meta.url), 'utf8');
export async function reportAt(con, cutoff, tenant = 'demo') {
  // Keep one set of temp views per connection, for a single reader.
  const query = async (sql, params = []) =>
    (await con.runAndReadAll(sql, params)).getRowObjectsJson();
  await con.run(
    'CREATE OR REPLACE TEMP TABLE scope AS SELECT $1::TIMESTAMPTZ AS cutoff,$2::VARCHAR AS tenant',
    [cutoff, tenant],
  );
  const undated = await query(
    'SELECT event_id FROM received r JOIN scope s USING(tenant) LEFT JOIN event_clock k USING(tenant,event_id) WHERE k.known_at IS NULL',
  );
  assert.equal(undated.length, 0, 'UNKNOWN_EVENT_CLOCK');
  await con.run(asOf);
  const missing = await query('SELECT line_id FROM approved_work WHERE department IS NULL');
  assert.equal(missing.length, 0, 'UNASSIGNED_EMPLOYEE');
  const rows = await query(aggregate + ' ORDER BY tenant,period,department');
  return rows.map((r) => ({
    department: r.department,
    period: r.period,
    minutes: r.minutes === null ? null : Number(r.minutes),
    salesCents: r.sales_cents === null ? null : Number(r.sales_cents),
    payrollCents: r.payroll_cents === null ? null : Number(r.payroll_cents),
  }));
}
