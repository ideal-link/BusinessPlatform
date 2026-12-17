import { DuckDBInstance, version } from '@duckdb/node-api';
import { readFile } from 'node:fs/promises';
import { performance } from 'node:perf_hooks';
import assert from 'node:assert/strict';
import { measure, round, save } from './timer.mjs';

const db = await DuckDBInstance.create(':memory:');
const c = await db.connect();
const query = async (sql) => (await c.runAndReadAll(sql)).getRowObjectsJson();
const sql = await readFile(new URL('../phase2/rollup.sql', import.meta.url), 'utf8');
const cases = [];
try {
  await c.run("SET threads=4; SET memory_limit='2GB'");
  for (const n of [100000, 1000000, 10000000]) {
    const t0 = performance.now();
    // Every group has n/1000 time entries with a repeated 30..39 minute sequence.
    // Sales and payroll deliberately use different cardinalities.
    for (const [name, size, measure] of [
      ['approved_work', n, '(30 + ((i // 1000) % 10))::INT AS minutes'],
      ['confirmed_sales', n / 5, '10000::INT AS cents'],
      ['payroll_costs', n / 100, '1000000::INT AS cents'],
    ])
      await c.run(
        'CREATE OR REPLACE TABLE ' +
          name +
          " AS SELECT 'demo' AS tenant, (i % 100)::INT AS department, ((i // 100) % 10 + 1)::INT AS period, " +
          measure +
          ' FROM range(' +
          size +
          ') t(i)',
      );
    const load_ms = round(performance.now() - t0);
    const match = (r) => {
      assert.equal(r.tenant, 'demo');
      assert.equal(Number(r.minutes), (n / 1000) * 34.5);
      assert.equal(Number(r.sales_cents), (n / 5000) * 10000);
      assert.equal(Number(r.payroll_cents), (n / 100000) * 1000000);
    };
    const checkAll = (rows) => {
      assert.equal(rows.length, 1000);
      assert.equal(new Set(rows.map((r) => [r.department, r.period].join('/'))).size, 1000);
      rows.forEach(match);
    };
    const full = await measure(() => query(sql), checkAll);
    const t1 = performance.now();
    await c.run('CREATE OR REPLACE TABLE cached AS ' + sql);
    const build_ms = round(performance.now() - t1);
    const pick = " WHERE tenant='demo' AND department=17 AND period=6";
    const checkOne = (rows) => {
      assert.equal(rows.length, 1);
      match(rows[0]);
      assert.equal(rows[0].department, 17);
      assert.equal(rows[0].period, 6);
    };
    const filter = await measure(() => query('SELECT * FROM (' + sql + ') q' + pick), checkOne);
    const cached = await measure(() => query('SELECT * FROM cached' + pick), checkOne);
    cases.push({
      overtime_rows: n,
      sales_rows: n / 5,
      payroll_rows: n / 100,
      load_ms,
      build_ms,
      full,
      filter,
      cached,
    });
    console.log(
      'rows',
      n,
      'full ms',
      full.median_ms,
      full.p95_ms,
      'one group ms',
      filter.median_ms,
      'summary ms',
      cached.median_ms,
    );
  }
  await save('olap', { duckdb: version(), threads: 4, memory_limit: '2GB', cases });
} finally {
  c.closeSync();
  db.closeSync();
}
