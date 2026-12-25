import { DatabaseSync } from 'node:sqlite';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ObjectSchema, Field } from '@objectstack/spec/data';
import { ObjectQL } from '@objectstack/objectql';
import { SqliteWasmDriver } from '@objectstack/driver-sqlite-wasm';
import assert from 'node:assert/strict';
import { measure, save } from './timer.mjs';

const name = 'gwy_activity';
const model = ObjectSchema.parse({
  name,
  label: '业务列表',
  fields: {
    department: Field.text({ label: '部门' }),
    seq: Field.number({ label: '流水号' }),
    minutes: Field.number({ label: '分钟' }),
  },
});
const context = { tenantId: 'demo' };
async function connect(filename) {
  const driver = new SqliteWasmDriver({ filename, persist: 'on-disconnect' });
  const db = new ObjectQL();
  db.registerDriver(driver, true);
  db.registerObject(model);
  await db.init();
  await db.syncSchemas();
  return { db, driver };
}
async function test(n) {
  const dir = await mkdtemp(join(tmpdir(), 'objectql-list-'));
  const file = join(dir, 'sample.db');
  try {
    const initial = await connect(file);
    await initial.db.destroy();
    // Use a native bulk fixture load. Only the lookup below is timed, through ObjectQL.
    const fixture = new DatabaseSync(file);
    fixture.exec(
      'WITH RECURSIVE numbers(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM numbers WHERE i<' +
        n +
        ") INSERT INTO gwy_activity (id,created_at,updated_at,organization_id,department,seq,minutes) SELECT printf('%012d',i),NULL,NULL,'demo',printf('D%02d',i%100),i,30+i%60 FROM numbers",
    );
    fixture.close();
    const { db, driver } = await connect(file);
    try {
      const knex = driver.getKnex();
      const read = () =>
        db.find(
          name,
          {
            where: { organization_id: 'demo', department: 'D01' },
            fields: ['seq', 'minutes'],
            orderBy: [{ field: 'seq', order: 'desc' }],
            limit: 20,
          },
          { context },
        );
      const check = (rows) => {
        assert.equal(rows.length, 20);
        rows.forEach((r, k) => {
          const seq = n - 99 - 100 * k;
          assert.equal(r.seq, seq);
          assert.equal(r.minutes, 30 + (seq % 60));
        });
      };
      const [late] = await db.find(
        name,
        { where: { seq: 5001, department: 'D01' }, limit: 1 },
        { context },
      );
      assert.equal(late.seq, 5001);
      const statements = [];
      const capture = (q) => {
        if (/^select/i.test(q.sql)) statements.push(q);
      };
      knex.on('query', capture);
      check(await read());
      knex.off('query', capture);
      const stmt = statements.find((q) => q.sql.includes(name));
      assert.ok(stmt);
      const plan = async () =>
        (await knex.raw('EXPLAIN QUERY PLAN ' + stmt.sql, stmt.bindings)).map((r) => r.detail);
      const planBefore = await plan();
      const before = await measure(read, check);
      await knex.raw(
        'CREATE INDEX idx_activity_dept_seq ON gwy_activity(organization_id, department, seq DESC, id DESC)',
      );
      const planAfter = await plan();
      assert.ok(planAfter.some((s) => s.includes('idx_activity_dept_seq')));
      assert.ok(!planAfter.some((s) => s.includes('TEMP B-TREE')));
      const after = await measure(read, check);
      console.log('LIST', n, stmt.sql, planBefore, planAfter, before.median_ms, after.median_ms);
      return {
        rows: n,
        statement: stmt.sql,
        bindings: stmt.bindings,
        planBefore,
        planAfter,
        before,
        after,
      };
    } finally {
      await db.destroy();
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
const cases = [];
for (const n of [100000, 1000000]) cases.push(await test(n));
await save('lists', { driver: '@objectstack/driver-sqlite-wasm', cases });
