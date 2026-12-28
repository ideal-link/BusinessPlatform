import assert from 'node:assert/strict';
import { plain } from '../units.mjs';

const comparisons = new Map([
  ['lte', (a, b) => a <= b],
  ['gte', (a, b) => a >= b],
  ['eq', (a, b) => a === b],
]);
const state = (s) => typeof s === 'string' && s.trim() === s && s.length > 0 && s.length <= 48;

// Validate the graph before it can be granted. Joining branches may only
// rely on fields guaranteed by ALL incoming paths. No executable expressions.
export function validateWorkflow({ fields, actions }) {
  const pending = new Set(Object.values(actions));
  assert.ok(
    pending.size >= 2 && pending.size <= 24 && Object.keys(fields).length <= 44,
    'INVALID_WORKFLOW',
  );
  const starts = [...pending].filter((r) => r.from === null);
  assert.ok(starts.length === 1 && starts[0].write.length, 'INVALID_WORKFLOW_START');
  const available = new Map([[null, new Set()]]);
  const used = new Set();
  while (pending.size) {
    const rule = [...pending].find(
      (r) => available.has(r.from) && ![...pending].some((p) => p.to === r.from),
    );
    assert.ok(rule && state(rule.to), 'INVALID_WORKFLOW');
    pending.delete(rule);
    const known = new Set([...available.get(rule.from), ...(rule.required ?? [])]);
    for (const key of rule.write) used.add(key);
    const checks = rule.checks === undefined ? [] : rule.checks;
    assert.ok(Array.isArray(checks) && checks.length <= 12, 'INVALID_CHECK');
    for (const check of checks) {
      assert.ok(plain(check) && Object.keys(check).length === 3, 'INVALID_CHECK');
      const { left, op, right } = check;
      assert.ok(
        comparisons.has(op) &&
          rule.write.includes(left) &&
          known.has(left) &&
          known.has(right) &&
          left !== right &&
          fields[left].type === fields[right].type &&
          fields[left].unit === fields[right].unit &&
          (fields[left].type !== 'text' || op === 'eq'),
        'INVALID_CHECK',
      );
    }
    const other = available.get(rule.to);
    available.set(rule.to, other ? new Set([...known].filter((k) => other.has(k))) : known);
  }
  assert.equal(used.size, Object.keys(fields).length, 'UNASSIGNED_UNIT');
}

// Both projected and configured matters use the same transition guard.
export function nextState(spec, action, before) {
  const rule = spec.actions[action];
  assert.ok(rule && (before?.state ?? null) === rule.from, 'INVALID_TRANSITION');
  return rule.to;
}

export function checkValues(checks, prior, changes) {
  const values = { ...prior, ...changes };
  for (const { left, op, right, error } of checks ?? []) {
    assert.ok(
      values[left] != null &&
        values[right] != null &&
        comparisons.get(op)(values[left], values[right]),
      error ?? 'MATTER_CHECK_FAILED',
    );
  }
}
