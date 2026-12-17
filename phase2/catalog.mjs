import { ObjectSchema, Field } from '@objectstack/spec/data';
import assert from 'node:assert/strict';

// Application-owned unit catalog. DB fields and relations come from ObjectStack.
// Money is integer cents. Durations have minute resolution independently of the form label.
const types = {
  text: (options) => Field.text(options),
  minutes: (options) => Field.number(options),
  cents: (options) => Field.number(options),
  employee: (options) => Field.lookup('gwy_employee', options),
  day: (options) => Field.date(options),
  instant: (options) => Field.datetime(options),
};
export function minutes(value, unit) {
  const factor = unit === 'h' ? 60 : unit === 'min' ? 1 : 0;
  assert.ok(
    typeof value === 'number' && Number.isFinite(value) && value > 0 && factor > 0,
    'INVALID_UNIT',
  );
  const raw = value * factor;
  assert.ok(
    Math.abs(raw - Math.round(raw)) < 1e-8 &&
      Number.isSafeInteger(Math.round(raw)) &&
      Math.round(raw) > 0,
    'INVALID_DURATION',
  );
  return Math.round(raw);
}

export function compile(def) {
  assert.match(def.key, /^gwy_[a-z0-9_]+$/);
  const fields = { name: Field.text({ label: '业务键', unique: true, required: true }) };
  for (const [key, kind, label, required = false] of def.tags) {
    assert.match(key, /^[a-z][a-z0-9_]*$/);
    assert.ok(!Object.hasOwn(fields, key) && Object.hasOwn(types, kind), 'BAD_TAG');
    fields[key] = types[kind]({ label, required });
  }
  return ObjectSchema.parse({ name: def.key, label: def.label, fields });
}

export function compatible(old, next) {
  // Only rename labels and add nullable fields. No implicit loss of history.
  assert.equal(old.key, next.key);
  assert.equal(next.version, old.version + 1);
  const byKey = (tags) =>
    new Map(tags.map(([key, kind, , required = false]) => [key, { kind, required }]));
  const before = byKey(old.tags),
    after = byKey(next.tags);
  for (const [key, value] of before) assert.deepEqual(after.get(key), value, 'MIGRATION_REQUIRED');
  for (const [key, value] of after)
    if (!before.has(key)) assert.ok(!value.required, 'BACKFILL_REQUIRED');
}
export async function publish(db, next, old) {
  const schema = compile(next);
  if (old) compatible(old, next);
  if (!old && db.getObject(next.key)) throw Error('ALREADY_REGISTERED');
  if (old) db.unregisterObject(old.key);
  db.registerObject(schema);
  await db.syncObjectSchema(next.key);
}
