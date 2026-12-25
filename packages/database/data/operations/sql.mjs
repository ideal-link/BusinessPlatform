import assert from 'node:assert/strict';
import { ACTION } from './models.mjs';

// Only server-owned SQL plans reach this boundary. All predicates bind their values.
function connection(db) {
  return db.getDriverForObject(ACTION).getKnex();
}
export function isPostgres(db) {
  return connection(db).client.config.client === 'pg';
}

export async function rowsFor(db, sql, bindings) {
  const result = await connection(db).raw(sql, bindings);
  if (!isPostgres(db)) return result;
  // pg returns int8 (20) and numeric (1700) as strings. Restrict conversion to
  // typed numeric columns, never infer numbers from business keys or text.
  const numbers = result.fields.filter((f) => [20, 1700].includes(f.dataTypeID));
  for (const row of result.rows)
    for (const { name } of numbers) {
      if (row[name] === null) continue;
      const n = Number(row[name]);
      assert.ok(Number.isSafeInteger(n), 'TOTAL_OVERFLOW');
      row[name] = n;
    }
  return result.rows;
}
