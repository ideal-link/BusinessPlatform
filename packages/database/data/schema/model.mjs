import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { defineReporting, validateReporting } from './mapping.mjs';
import { plain } from '../units.mjs';

export const field = Object.freeze({
  text: (options = {}) => ({ max: 255, ...options, type: 'text' }),
  integer: (options = {}) => ({ ...options, type: 'integer' }),
  datetime: (options = {}) => ({ ...options, type: 'datetime' }),
  enum: (values, options = {}) => ({ ...options, type: 'enum', values }),
});
export const systemFields = [
  'id',
  'organization_id',
  'created_by',
  'created_post',
  'created_at',
  'updated_at',
];
const code = (s) =>
  typeof s === 'string' &&
  /^[a-z][a-z0-9]*(?:_[a-z0-9]+)*$/.test(s) &&
  !Object.hasOwn(Object.prototype, s) &&
  s.length <= 40;
const only = (obj, keys) => plain(obj) && Object.keys(obj).every((k) => keys.includes(k));
const userKey = (s) => code(s) && !systemFields.includes(s);
const text = (v) => typeof v === 'string' && !v.includes('\0') && v.length > 0;
const hash = (s) => createHash('sha256').update(s).digest('hex');
const canonical = (value) =>
  Array.isArray(value)
    ? value.map(canonical)
    : plain(value)
      ? Object.fromEntries(
          Object.keys(value)
            .sort()
            .map((k) => [k, canonical(value[k])]),
        )
      : value;

function validateField(f) {
  assert.ok(
    plain(f) && (f.required === undefined || typeof f.required === 'boolean'),
    'INVALID_MODEL_FIELD',
  );
  const keys = ['type', 'required'];
  if (f.type === 'text') {
    assert.ok(
      only(f, [...keys, 'max']) && Number.isSafeInteger(f.max) && f.max > 0 && f.max <= 65535,
      'INVALID_MODEL_FIELD',
    );
  } else if (f.type === 'enum') {
    assert.ok(
      only(f, [...keys, 'values']) &&
        Array.isArray(f.values) &&
        f.values.length > 0 &&
        f.values.length <= 100 &&
        new Set(f.values).size === f.values.length &&
        f.values.every((v) => text(v) && v.length <= 100),
      'INVALID_MODEL_FIELD',
    );
  } else
    assert.ok(only(f, keys) && ['integer', 'datetime'].includes(f.type), 'INVALID_MODEL_FIELD');
}
export function validateValue(f, v) {
  if (v === null) assert.equal(f.required, false, 'REQUIRED_MODEL_FIELD');
  else if (f.type === 'text') assert.ok(text(v) && [...v].length <= f.max, 'INVALID_MODEL_VALUE');
  else if (f.type === 'integer')
    assert.ok(Number.isInteger(v) && Math.abs(v) <= 2147483647, 'INVALID_MODEL_VALUE');
  else if (f.type === 'enum') assert.ok(f.values.includes(v), 'INVALID_MODEL_VALUE');
  else
    assert.ok(
      text(v) && Number.isFinite(Date.parse(v)) && new Date(v).toISOString() === v,
      'INVALID_MODEL_VALUE',
    );
}
function freeze(obj) {
  if (typeof obj === 'object' && obj !== null) {
    for (const value of Object.values(obj)) freeze(value);
    Object.freeze(obj);
  }
  return obj;
}

// Classify the effective schema, outside immutable revision digests. The SDK
// generates event snapshot columns. Only module-defined columns need a policy.
function validateClassification(policy, fields, reporting) {
  assert.ok(plain(policy), 'MODEL_CLASSIFICATION_REQUIRED');
  if (policy.kind === 'private') {
    assert.ok(
      only(policy, ['kind', 'reason']) &&
        typeof policy.reason === 'string' &&
        policy.reason.trim().length > 0 &&
        !reporting,
      'INVALID_PRIVATE_MODEL',
    );
    return;
  }
  assert.ok(policy.kind === 'business' || policy.kind === 'mixed', 'INVALID_MODEL_CLASSIFICATION');
  assert.ok(reporting, 'MODEL_REPORTING_REQUIRED');
  const mapped = new Set();
  for (const event of Object.values(reporting.arrays)) {
    assert.ok(Object.keys(event.units).length > 0, 'MODEL_UNITS_REQUIRED');
    if (event.at !== 'created_at') mapped.add(event.at);
    if (event.subject) mapped.add(event.subject);
    for (const unit of Object.values(event.units)) mapped.add(unit.column);
  }
  const columns = Object.keys(fields).filter((key) => !reporting.protected.has(key));
  if (policy.kind === 'business') {
    assert.ok(only(policy, ['kind']), 'INVALID_MODEL_CLASSIFICATION');
    const missing = columns.filter((key) => !mapped.has(key));
    assert.ok(!missing.length, 'UNMAPPED_BUSINESS_FIELDS ' + missing.sort().join(','));
    return;
  }
  const { reportingFields, privateFields } = policy;
  assert.ok(
    only(policy, ['kind', 'reportingFields', 'privateFields']) &&
      Array.isArray(reportingFields) &&
      reportingFields.length &&
      Array.isArray(privateFields) &&
      privateFields.length,
    'MIXED_MODEL_FIELDS_REQUIRED',
  );
  const declared = [...reportingFields, ...privateFields];
  assert.ok(
    new Set(declared).size === declared.length &&
      declared.length === columns.length &&
      columns.every((key) => declared.includes(key)),
    'INVALID_MIXED_MODEL_FIELDS',
  );
  assert.ok(
    reportingFields.length === mapped.size && reportingFields.every((key) => mapped.has(key)),
    'MIXED_MODEL_MAPPING_MISMATCH',
  );
}

export function ownerParts(owner) {
  const parts = typeof owner === 'string' ? owner.split('.') : [];
  assert.ok(
    parts.length === 2 &&
      ['enterprise', 'product', 'platform'].includes(parts[0]) &&
      code(parts[1]),
    'INVALID_MODEL_OWNER',
  );
  return parts;
}

function compile(owner, model) {
  const parts = ownerParts(owner);
  assert.ok(
    only(model, ['name', 'versions', 'classification']) &&
      code(model.name) &&
      Array.isArray(model.versions) &&
      model.versions.length,
    'INVALID_MODEL',
  );
  const table = 'biz_' + parts.join('__') + '__' + model.name;
  assert.ok(table.length <= 63, 'MODEL_NAME_TOO_LONG');
  const fields = {},
    indexes = [],
    versions = [];
  let reporting;
  for (const step of model.versions) {
    assert.ok(
      only(step, ['version', 'add', 'rename', 'backfill', 'indexes', 'reporting']) &&
        step.version === versions.length + 1,
      'INVALID_MODEL_VERSION',
    );
    const { version, rename = {}, backfill = {}, indexes: added = [] } = step;
    assert.ok(step.add === undefined || plain(step.add), 'INVALID_MODEL_STEP');
    const add = { ...step.add };
    if (step.reporting !== undefined) {
      assert.ok(!reporting, 'MODEL_MAPPING_ALREADY_DEFINED');
      reporting = defineReporting(step.reporting, version, add);
    }
    assert.ok(
      plain(add) && plain(rename) && plain(backfill) && Array.isArray(added),
      'INVALID_MODEL_STEP',
    );
    assert.ok(
      Object.keys(add).length || Object.keys(rename).length || (version > 1 && added.length),
      'EMPTY_MODEL_STEP',
    );
    for (const [old, key] of Object.entries(rename)) {
      assert.ok(
        Object.hasOwn(fields, old) &&
          userKey(key) &&
          !Object.hasOwn(fields, key) &&
          !Object.hasOwn(rename, key) &&
          !Object.hasOwn(add, old),
        'INVALID_MODEL_RENAME',
      );
      fields[key] = fields[old];
      delete fields[old];
      for (const i of indexes) i.fields = i.fields.map((k) => (k === old ? key : k));
    }
    for (const [key, f] of Object.entries(add)) {
      assert.ok(userKey(key) && !Object.hasOwn(fields, key), 'INVALID_MODEL_KEY');
      validateField(f);
      if (version > 1 && f.required !== false)
        assert.ok(Object.hasOwn(backfill, key), 'BACKFILL_REQUIRED');
      fields[key] = f;
    }
    assert.ok(Object.keys(fields).length <= 128, 'MODEL_TOO_WIDE');
    for (const [key, value] of Object.entries(backfill)) {
      assert.ok(version > 1 && Object.hasOwn(add, key) && value != null, 'INVALID_BACKFILL');
      validateValue(fields[key], value);
    }
    if (reporting) {
      validateReporting(reporting, fields);
      for (const k of reporting.protected)
        assert.ok(!Object.hasOwn(backfill, k), 'INVALID_BACKFILL');
    }
    const plans = [];
    for (const index of added) {
      assert.ok(
        only(index, ['fields', 'unique']) &&
          [true, false, undefined].includes(index.unique) &&
          Array.isArray(index.fields) &&
          index.fields.length > 0 &&
          index.fields.length <= 8 &&
          new Set(index.fields).size === index.fields.length &&
          index.fields.every(
            (k) =>
              typeof k === 'string' &&
              (Object.hasOwn(fields, k) || systemFields.includes(k)) &&
              k !== 'organization_id',
          ) &&
          !indexes.some((i) => isDeepStrictEqual(i.fields, index.fields)),
        'INVALID_MODEL_INDEX',
      );
      const item = {
        name: 'bix_' + hash(table + '/' + version + '/' + plans.length).slice(0, 24),
        fields: [...index.fields],
        unique: index.unique === true,
      };
      indexes.push(item);
      plans.push(structuredClone(item));
    }
    const digest = hash(JSON.stringify(canonical({ owner, name: model.name, step })));
    versions.push({
      version,
      digest,
      reporting: step.reporting,
      add,
      rename,
      backfill,
      createIndexes: plans,
      fields: { ...fields },
      indexes: structuredClone(indexes),
    });
  }
  validateClassification(model.classification, fields, reporting);
  return {
    owner,
    table,
    name: model.name,
    versions,
    fields,
    reporting,
    classification: model.classification.kind,
  };
}

export function defineModel(model) {
  compile('product.a', model);
  return freeze(model);
}
export function registry(models) {
  const result = new Map();
  const tables = new Set(),
    reports = new Set();
  for (const { owner, model } of models) {
    const spec = compile(owner, structuredClone(model));
    assert.ok(!tables.has(spec.table) && !result.has(model), 'DUPLICATE_MODEL');
    if (spec.reporting) {
      assert.ok(!reports.has(spec.reporting.key), 'DUPLICATE_MODEL_MAPPING');
      reports.add(spec.reporting.key);
    }
    tables.add(spec.table);
    result.set(model, spec);
  }
  return result;
}
