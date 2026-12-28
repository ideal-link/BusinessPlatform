// Trusted publication data, never schema or JavaScript supplied by the caller of recordFact.
import { validateWorkflow } from './workflow.mjs';
import assert from 'node:assert/strict';
import { normalize, plain } from '../units.mjs';

export const only = (obj, keys) => plain(obj) && Object.keys(obj).every((k) => keys.includes(k));
export const distinct = (list) => Array.isArray(list) && new Set(list).size === list.length;
export const code = (key) =>
  typeof key === 'string' &&
  /^[a-z][a-z0-9_]{0,47}$/.test(key) &&
  !Object.hasOwn(Object.prototype, key);
const label = (s) => typeof s === 'string' && s.trim().length > 0 && s.length <= 80;

export function registerFacts(builtins, entries = []) {
  assert.ok(Array.isArray(entries), 'INVALID_FACT_DEFINITIONS');
  const catalog = new Map(builtins);
  for (const spec of entries) {
    assert.ok(
      only(spec, ['key', 'label', 'version', 'fields', 'actions', 'kind']) &&
        (spec.kind === undefined || spec.kind === 'matter') &&
        code(spec.key) &&
        !catalog.has(spec.key) &&
        label(spec.label) &&
        Number.isSafeInteger(spec.version) &&
        spec.version > 0 &&
        plain(spec.fields) &&
        plain(spec.actions),
      'INVALID_FACT_DEFINITION',
    );
    const fields = Object.keys(spec.fields);
    assert.ok(
      fields.length > 0 && fields.length <= 48 && Object.keys(spec.actions).length,
      'INVALID_FACT_DEFINITION',
    );
    for (const [key, f] of Object.entries(spec.fields)) {
      assert.ok(
        code(key) &&
          only(f, ['type', 'label', 'max', 'unit', 'allowed', 'meaning', 'retired', 'target']) &&
          label(f.label) &&
          (f.meaning === undefined || label(f.meaning)) &&
          (f.retired === undefined || typeof f.retired === 'boolean') &&
          ['text', 'integer', 'minutes', 'day'].includes(f.type),
        'INVALID_FACT_UNIT',
      );
      if (f.type === 'text') {
        assert.ok(Number.isSafeInteger(f.max) && f.max > 0 && f.max <= 1024, 'INVALID_FACT_UNIT');
      } else assert.equal(f.max, undefined, 'INVALID_FACT_UNIT');
      if (f.type === 'integer') assert.ok(label(f.unit), 'UNIT_REQUIRED');
      else
        assert.ok(
          f.unit === undefined || (f.type === 'minutes' && f.unit === '分钟'),
          'INVALID_FACT_UNIT',
        );
      if (f.target !== undefined)
        assert.ok(
          f.type === 'text' &&
            f.max >= 48 &&
            !f.allowed &&
            ['company', 'department', 'post', 'user'].includes(f.target),
          'INVALID_REFERENCE',
        );
      if (f.allowed !== undefined) {
        assert.ok(
          f.type === 'text' &&
            distinct(f.allowed) &&
            f.allowed.length &&
            f.allowed.every((v) => normalize(f, v) === v),
          'INVALID_ENUM',
        );
      }
    }
    for (const [key, rule] of Object.entries(spec.actions)) {
      const required = rule?.required === undefined ? [] : rule.required;
      assert.ok(
        code(key) &&
          only(rule, [
            'label',
            'write',
            'required',
            ...(spec.kind === 'matter' ? ['from', 'to', 'checks'] : []),
          ]) &&
          label(rule.label) &&
          distinct(rule.write) &&
          rule.write.every((k) => fields.includes(k) && !spec.fields[k].retired) &&
          distinct(required) &&
          required.every((k) => rule.write.includes(k)),
        'INVALID_FACT_ACTION',
      );
    }
    if (spec.kind === 'matter') validateWorkflow(spec);
    catalog.set(spec.key, { spec, independent: spec.kind !== 'matter' });
  }
  return catalog;
}

// Shared input validation for independent facts, configured matters and payment extensions.
export function factValues(grant, action, values, extension = false) {
  const { spec } = grant.model;
  const rule = spec.actions[action];
  assert.ok(plain(values), 'INVALID_UNITS');
  const keys = Object.keys(values);
  assert.ok(extension || !rule.write.length || keys.length, 'EMPTY_FACT');
  assert.ok(
    (rule.required ?? []).every((k) => keys.includes(k)),
    'MISSING_UNIT',
  );
  return Object.fromEntries(
    keys.map((k) => {
      assert.ok(rule.write.includes(k) && grant.write.includes(k), 'UNIT_WRITE_FORBIDDEN');
      const field = spec.fields[k];
      const v = normalize(field, values[k]);
      assert.ok(!field.allowed || field.allowed.includes(v), 'INVALID_ENUM_VALUE');
      return [k, v];
    }),
  );
}
