import { DuckDBInstance } from '@duckdb/node-api';
import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';

// Single consumer. Save receipt and line snapshots atomically.
export async function openAnalytics(filename) {
  const instance = await DuckDBInstance.create(filename);
  const con = await instance.connect();
  await con.run(await readFile(new URL('./metrics.sql', import.meta.url), 'utf8'));
  async function rows(sql, params = []) {
    return (await con.runAndReadAll(sql, params)).getRowObjectsJson();
  }
  async function apply(e) {
    // Keep the unversioned phase-one fixtures replayable. Do not guess a new contract.
    if (e.contract !== undefined || e.source !== undefined) {
      assert.equal(e.contract, 'overtime.snapshot.v1', 'UNSUPPORTED_CONTRACT');
      assert.equal(e.source, 'gwy_overtime', 'UNKNOWN_EVENT_SOURCE');
      assert.equal(e.event_id, e.doc + '@' + e.revision, 'INVALID_EVENT_ID');
    }
    assert.ok(['approved', 'cancelled'].includes(e.state));
    assert.ok(Number.isSafeInteger(e.revision) && e.revision > 0 && e.lines.length > 0);
    const digest = createHash('sha256').update(JSON.stringify(e)).digest('hex');
    await con.run('BEGIN');
    try {
      const [old] = await rows('SELECT digest FROM received WHERE tenant=$1 AND event_id=$2', [
        e.tenant,
        e.event_id,
      ]);
      if (old) {
        assert.equal(old.digest, digest, 'EVENT_ID_CONFLICT');
        await con.run('COMMIT');
        return 'duplicate';
      }
      await con.run('INSERT INTO received VALUES ($1,$2,$3,$4,$5,$6,$7,$8)', [
        e.tenant,
        e.event_id,
        e.doc,
        e.revision,
        e.state,
        e.department,
        e.employee_id,
        digest,
      ]);
      if (e.recorded_at != null) {
        await con.run('INSERT INTO event_clock VALUES ($1,$2,$3::TIMESTAMPTZ)', [
          e.tenant,
          e.event_id,
          e.recorded_at,
        ]);
      }
      for (const item of e.lines) {
        assert.ok(Number.isSafeInteger(item.minutes) && item.minutes > 0, 'INVALID_PAYLOAD');
        await con.run('INSERT INTO versions VALUES ($1,$2,$3,$4::DATE,$5)', [
          e.tenant,
          e.event_id,
          item.line,
          item.work_day,
          item.minutes,
        ]);
      }
      await con.run('COMMIT');
      return 'applied';
    } catch (error) {
      await con.run('ROLLBACK');
      throw error;
    }
  }
  const report = () => rows('SELECT * FROM monthly_overtime ORDER BY tenant,period,department');
  const history = () =>
    rows('SELECT tenant,doc,revision,state FROM received ORDER BY tenant,doc,revision');
  const close = () => {
    con.closeSync();
    instance.closeSync();
  };
  return { apply, report, history, close, connection: con };
}
