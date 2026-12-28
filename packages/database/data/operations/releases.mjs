// Releases are tenant-local. The persisted policy and array snapshots are the
// source of truth. No schema edits, backfills or rewrites of previous releases.
import assert from 'node:assert/strict';
import { isDeepStrictEqual as equal } from 'node:util';
import { only, registerFacts } from './facts.mjs';
import { payment } from './payment.mjs';
import { plain } from '../units.mjs';

// The core payment columns and transitions stay sealed. Extensions live in the
// existing change log. An extension belongs to a single, non-repeatable action.
export function extendedPayment(extension) {
  if (extension === undefined) return payment;
  assert.ok(
    only(extension, ['version', 'fields', 'actions']) &&
      plain(extension.fields) &&
      plain(extension.actions),
    'INVALID_PAYMENT_EXTENSION',
  );
  const { fields, actions, version } = extension;
  const rules = {};
  for (const [key, rule] of Object.entries(actions)) {
    assert.ok(
      ['apply', 'approve', 'review', 'pay'].includes(key) && only(rule, ['write', 'required']),
      'INVALID_PAYMENT_EXTENSION',
    );
    rules[key] = { ...rule, label: payment.actions[key].label };
  }
  registerFacts([], [{ key: 'payment', label: payment.label, version, fields, actions: rules }]);
  const used = Object.values(rules).flatMap((r) => r.write);
  assert.ok(
    version >= 2 &&
      Object.keys(fields).every(
        (k) => !Object.hasOwn(payment.fields, k) && used.filter((x) => x === k).length === 1,
      ),
    'INVALID_PAYMENT_EXTENSION',
  );
  const spec = structuredClone(payment);
  spec.version = version;
  Object.assign(spec.fields, fields);
  for (const [key, rule] of Object.entries(rules)) {
    spec.actions[key].write.push(...rule.write);
    spec.actions[key].required = rule.required ?? [];
  }
  return spec;
}

export function definitionsOf(policy) {
  return new Map(
    [extendedPayment(policy.paymentExtension), ...(policy.factDefinitions ?? [])].map((spec) => [
      spec.key,
      spec,
    ]),
  );
}

function compare(old, next) {
  if (!old) {
    assert.equal(next.version, 1, 'INITIAL_DEFINITION_VERSION');
    return;
  }
  assert.equal(old.kind, next.kind, 'ARRAY_MIGRATION_REQUIRED');
  if (old.kind === 'matter') {
    for (const [key, rule] of Object.entries(old.actions)) {
      const replacement = next.actions[key];
      assert.ok(
        replacement &&
          rule.from === replacement.from &&
          rule.to === replacement.to &&
          rule.write.every((k) => replacement.write.includes(k)),
        'ARRAY_MIGRATION_REQUIRED',
      );
    }
  }
  for (const [key, field] of Object.entries(old.fields)) {
    const replacement = next.fields[key];
    assert.ok(
      replacement &&
        field.type === replacement.type &&
        field.unit === replacement.unit &&
        field.target === replacement.target &&
        field.meaning === replacement.meaning &&
        (!field.retired || replacement.retired),
      'ARRAY_MIGRATION_REQUIRED',
    );
  }
  // Changing a field's meaning requires a new key even if the label is similar.
  if (next.key === 'payment') {
    for (const [action, rule] of Object.entries(old.actions)) {
      for (const key of rule.write)
        assert.ok(next.actions[action].write.includes(key), 'ARRAY_MIGRATION_REQUIRED');
    }
  }
  if (!equal(old, next)) assert.equal(next.version, old.version + 1, 'STALE_DEFINITION_VERSION');
}

// Consult older publications if a definition disappeared and was reintroduced.
// A new instance ID cannot reset the identity or unit of a published field.
export async function checkReleases(policy, previous, older) {
  const after = definitionsOf(policy);
  const before = new Map();
  let prior = previous;
  while (prior) {
    for (const [key, spec] of definitionsOf(prior))
      if (after.has(key) && !before.has(key)) before.set(key, spec);
    if (before.size === after.size || prior.version === 1) break;
    prior = await older(prior.version - 1);
    assert.ok(prior, 'MISSING_POLICY_HISTORY');
  }
  if (!previous) before.set(payment.key, payment);
  const changes = [];
  for (const [key, spec] of after) {
    const old = before.get(key);
    if (equal(old, spec)) continue;
    compare(old, spec);
    const fields = Object.keys(spec.fields).filter((k) => !equal(old?.fields[k], spec.fields[k]));
    const actions = [
      ...new Set([...Object.keys(old?.actions ?? {}), ...Object.keys(spec.actions)]),
    ].filter((k) => !equal(old?.actions[k], spec.actions[k]));
    changes.push({
      definition: key,
      from: old?.version ?? null,
      to: spec.version,
      arrays: (policy.arrays ?? []).filter((a) => a.definition === key).map((a) => a.id),
      fields,
      actions,
    });
  }
  return changes;
}
