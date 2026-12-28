import assert from 'node:assert/strict';
import { only, code } from '../operations/facts.mjs';
import { plain } from '../units.mjs';

const label = (v) => typeof v === 'string' && v.trim().length && v.length <= 64;
const check = (v) => assert.ok(v, 'INVALID_MODEL_MAPPING');
const suffixes = [
  'company',
  'department',
  'department_name',
  'post',
  'post_name',
  'user',
  'policy',
  'origin',
];
// Expansion is deterministic on both drivers. Nullable columns preserve legacy unknowns.
export function defineReporting(mapping, version, add) {
  check(
    only(mapping, ['key', 'label', 'arrays']) &&
      code(mapping.key) &&
      mapping.key.length <= 40 &&
      label(mapping.label) &&
      plain(mapping.arrays),
  );
  const generated = new Set();
  const entries = Object.entries(mapping.arrays);
  check(entries.length > 0 && entries.length <= 12);
  const events = new Set();
  for (const [name, a] of entries) {
    check(
      /^[a-z][a-z0-9]{0,15}$/.test(name) &&
        code(name) &&
        only(a, ['label', 'at', 'subject', 'units']) &&
        label(a.label) &&
        code(a.at) &&
        (a.subject === undefined || code(a.subject)) &&
        plain(a.units) &&
        Object.keys(a.units).length <= 32,
    );
    if (a.at !== 'created_at') {
      check(!events.has(a.at));
      events.add(a.at);
    }
    for (const part of suffixes) {
      const key = name + '_' + part;
      check(!Object.hasOwn(add, key));
      generated.add(key);
      add[key] =
        part === 'policy'
          ? { type: 'integer', required: false }
          : { type: 'text', max: 1024, required: false };
    }
  }
  check(entries.flatMap(([, a]) => Object.values(a.units)).filter((u) => u?.present).length <= 6);
  return { ...mapping, version, protected: generated };
}

export function validateReporting(mapping, fields) {
  for (const key of mapping.protected) check(Object.hasOwn(fields, key));
  for (const a of Object.values(mapping.arrays)) {
    if (a.at !== 'created_at')
      check(fields[a.at]?.type === 'datetime' && fields[a.at].required === false);
    if (a.subject !== undefined)
      check(
        fields[a.subject]?.type === 'text' &&
          fields[a.subject].required !== false &&
          !mapping.protected.has(a.subject),
      );
    for (const [key, u] of Object.entries(a.units)) {
      check(
        code(key) &&
          only(u, ['column', 'label', 'unit', 'present', 'labels', 'inverse']) &&
          code(u.column) &&
          label(u.label) &&
          !mapping.protected.has(u.column),
      );
      const f = fields[u.column];
      if (u.labels !== undefined)
        check(
          f?.type === 'enum' &&
            plain(u.labels) &&
            Object.entries(u.labels).every(([k, v]) => f.values.includes(k) && label(v)),
        );
      if (u.inverse !== undefined) check(u.present && label(u.inverse));
      // Free text, addresses, raw dates and user IDs are private by default.
      check(
        f &&
          (u.present === true
            ? f.required === false && label(u.unit)
            : u.present === undefined &&
              (f.type === 'enum' ? u.unit === undefined : f.type === 'integer' && label(u.unit))),
      );
    }
  }
}

// A post is captured only from the active, server-authorized identity. The subject
// may have several posts. Personal delivery in that case has no unique post.
export function capture(spec, identity, values, creating, activePosts) {
  const m = spec.reporting;
  if (!m) return {};
  const out = {};
  for (const key of m.protected) assert.ok(!Object.hasOwn(values, key), 'PROTECTED_MODEL_FIELD');
  for (const [name, a] of Object.entries(m.arrays)) {
    if (!creating && a.subject)
      assert.ok(!Object.hasOwn(values, a.subject), 'PROTECTED_MODEL_FIELD');
    if (creating && a.at !== 'created_at') assert.ok(values[a.at] == null, 'PROTECTED_MODEL_FIELD');
    if (creating ? a.at !== 'created_at' : a.at === 'created_at' || !Object.hasOwn(values, a.at))
      continue;
    let { company, user, department, post, policy } = identity;
    if (creating && a.subject) {
      user = { id: values[a.subject] };
      const options = activePosts(user.id);
      post = options.length === 1 ? options[0] : null;
      department = post?.department;
    }
    Object.assign(out, {
      [name + '_origin']: post ? 'captured' : 'unknown',
      [name + '_company']: company.id,
      [name + '_user']: user.id,
      [name + '_policy']: policy,
      [name + '_department']: department?.id ?? null,
      [name + '_department_name']: department?.name ?? null,
      [name + '_post']: post?.id ?? null,
      [name + '_post_name']: post?.name ?? null,
    });
  }
  return out;
}
