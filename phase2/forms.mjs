// Server-owned bindings. The caller selects a form, never the object or its allowlist.
// Record-level authorisation and concurrent edit checks are outside this single-user demo.
import assert from 'node:assert/strict';
import { minutes } from './catalog.mjs';

const bindings = {
  fieldwork: { mode: 'insert', write: ['name', 'employee', 'work_day', 'minutes'] },
  travel: { mode: 'patch', write: ['travel'] },
};

export function bindForms(db, model, tenant) {
  const options = { context: { tenantId: tenant } };
  const kinds = new Map([['name', 'text'], ...model.tags.map(([key, kind]) => [key, kind])]);
  return async function submit(form, values, id) {
    assert.ok(Object.hasOwn(bindings, form), 'UNKNOWN_FORM');
    const { mode, write } = bindings[form];
    assert.ok(
      Object.keys(values).every((k) => write.includes(k)),
      'NOT_WRITABLE',
    );
    const payload = {};
    for (const key of write) {
      assert.ok(kinds.has(key), 'FIELD_NOT_PUBLISHED');
      assert.ok(Object.hasOwn(values, key) && values[key] != null, 'MISSING_FIELD');
      const value = values[key];
      payload[key] = kinds.get(key) === 'minutes' ? minutes(value.amount, value.unit) : value;
    }
    if (mode === 'insert') {
      assert.equal(id, undefined, 'UNEXPECTED_ID');
      return db.insert(model.key, payload, options);
    }
    assert.ok(typeof id === 'string' && id.length > 0, 'ID_REQUIRED');
    const [row] = await db.find(
      model.key,
      { where: { organization_id: tenant, id }, limit: 1 },
      options,
    );
    assert.ok(row, 'RECORD_NOT_FOUND');
    return db.update(model.key, { id, ...payload }, options);
  };
}
