import assert from 'node:assert/strict';
import { plain } from '../units.mjs';
import { ARRAY, definitions } from './models.mjs';
import { payment } from './payment.mjs';
import { extendedPayment } from './releases.mjs';
import { isDeepStrictEqual } from 'node:util';
import { distinct, registerFacts } from './facts.mjs';

const ref = ({ id, name }) => ({ id, name });
function narrow(grant, parent, model) {
  const { spec, independent } = model;
  assert.ok(
    plain(grant) &&
      distinct(grant.actions) &&
      distinct(grant.read) &&
      (grant.enabled === undefined || typeof grant.enabled === 'boolean'),
    'INVALID_ARRAY_GRANT',
  );
  assert.ok(
    grant.actions.every((a) => parent.actions.includes(a)) &&
      grant.read.every((k) => parent.read.includes(k)),
    'ARRAY_GRANT_WIDENED',
  );
  // Existing payment policies derive writes from the state machine. New fact
  // arrays require explicit, independent read/write lists at every level.
  const available = [...new Set(grant.actions.flatMap((a) => spec.actions[a].write))];
  const write =
    model.columns && grant.write === undefined
      ? available.filter((k) => Object.hasOwn(model.columns, k))
      : grant.write;
  assert.ok(
    distinct(write) && write.every((k) => parent.write.includes(k) && available.includes(k)),
    'ARRAY_WRITE_WIDENED',
  );
  for (const action of grant.actions) {
    const rule = spec.actions[action];
    if (independent || spec.kind === 'matter') {
      assert.ok(
        (rule.required ?? []).every((k) => write.includes(k)) &&
          (rule.checks ?? []).every(
            ({ right }) => rule.write.includes(right) || grant.read.includes(right),
          ) &&
          (!rule.write.length || rule.write.some((k) => write.includes(k))),
        'MISSING_ACTION_UNITS',
      );
    } else {
      assert.ok(
        [...payment.actions[action].write, ...(rule.required ?? [])].every((k) =>
          write.includes(k),
        ) && (rule.needs ?? []).every((k) => grant.read.includes(k)),
        'MISSING_ACTION_UNITS',
      );
    }
  }
  return {
    read: grant.read,
    write,
    actions: grant.actions,
    enabled: parent.enabled && grant.enabled !== false,
  };
}

// All levels must explicitly grant the same instance. A disabled ancestor disables
// the branch, even if its child configurations have been retained for later use.
export function compileArrays(
  policy,
  { depts, posts, allocations, related, ancestorsByDepartment },
) {
  const catalog = registerFacts(definitions, policy.factDefinitions);
  if (policy.paymentExtension !== undefined)
    catalog.set(payment.key, {
      ...catalog.get(payment.key),
      spec: extendedPayment(policy.paymentExtension),
    });
  const rows = [],
    ids = new Set(),
    byPost = new Map();
  const { company, version, arrays = [] } = policy;
  assert.ok(Array.isArray(arrays), 'INVALID_ARRAYS');
  for (const array of arrays) {
    const { id, name, definition, owner, departments, posts: assignments } = array;
    assert.ok(
      typeof id === 'string' &&
        /^[a-zA-Z0-9_-]{1,48}$/.test(id) &&
        !ids.has(id) &&
        typeof name === 'string' &&
        name.trim() &&
        name.length <= 80,
      'INVALID_ORG_ARRAY',
    );
    ids.add(id);
    const model = catalog.get(definition);
    assert.ok(
      model && plain(owner) && plain(departments) && plain(assignments),
      'INVALID_ORG_ARRAY',
    );
    const { spec } = model;
    const root = narrow(
      array.company,
      {
        actions: Object.keys(spec.actions),
        read: Object.keys(spec.fields),
        write: Object.keys(spec.fields),
        enabled: true,
      },
      model,
    );
    const levels = new Map();
    function level(key) {
      if (levels.has(key)) return levels.get(key);
      const dept = depts.get(key);
      assert.ok(dept && Object.hasOwn(departments, key), 'MISSING_ARRAY_PARENT');
      assert.ok(ancestorsByDepartment.get(key).length < 80, 'ARRAY_PATH_TOO_DEEP');
      const parent = dept.parent === undefined ? root : level(dept.parent);
      const grant = narrow(departments[key], parent, model);
      levels.set(key, grant);
      return grant;
    }
    for (const key of Object.keys(departments)) level(key);
    const post = posts.get(owner.post);
    assert.ok(post && Object.hasOwn(assignments, post.id), 'INVALID_OWNER');
    const ownerDuty = allocations.get(post.id).duties.find((d) => d.id === owner.duty);
    // Duties are optional display metadata, never part of the grant or identity.
    const address = {
      company: ref(company),
      ...(related.length ? { organizationLinks: related } : {}),
      departments: [...ancestorsByDepartment.get(post.department)]
        .reverse()
        .concat(ref(depts.get(post.department))),
      post: ref(post),
      ...(ownerDuty ? { duty: ownerDuty } : {}),
      policy: version,
      array: {
        id,
        name,
        definition,
        version: spec.version,
        ...(array.lineage ? { lineage: array.lineage } : {}),
      },
    };
    rows.push({
      name: id + '/' + version,
      org_array_id: id,
      policy_version: version,
      definition_key: definition,
      definition: JSON.stringify(spec),
      address: JSON.stringify(address),
    });
    for (const [key, role] of Object.entries(assignments)) {
      const current = posts.get(key);
      const duty = allocations.get(key)?.duties.find((d) => d.id === role.duty);
      assert.ok(current, 'UNKNOWN_POST');
      const grant = narrow(role, level(current.department), model);
      if (!grant.enabled) continue;
      if (!byPost.has(key)) byPost.set(key, new Map());
      byPost.get(key).set(id, { ...grant, id, model, address, duty });
    }
  }
  return { rows, forPost: (post) => byPost.get(post) ?? new Map() };
}

// Called inside the same transaction as the organization version. An instance
// identity cannot be recycled for a different definition or responsible post.
export async function publishArrays(db, one, tx, rows, restore = false, preview = false) {
  for (const row of rows) {
    const previous = await one(ARRAY, { org_array_id: row.org_array_id }, tx, {
      orderBy: [{ field: 'policy_version', order: 'desc' }],
    });
    if (restore) {
      assert.ok(
        previous &&
          previous.policy_version <= row.policy_version &&
          isDeepStrictEqual(
            { ...JSON.parse(previous.address), policy: row.policy_version },
            JSON.parse(row.address),
          ) &&
          isDeepStrictEqual(JSON.parse(previous.definition), JSON.parse(row.definition)),
        'ARRAY_RELEASE_MISMATCH',
      );
      continue;
    }
    if (previous) {
      const old = JSON.parse(previous.address),
        next = JSON.parse(row.address);
      // Catch accidental in-place changes to built-ins, even when the binary was upgraded.
      if (
        old.array.version === next.array.version &&
        previous.definition_key === row.definition_key
      )
        assert.ok(
          isDeepStrictEqual(JSON.parse(previous.definition), JSON.parse(row.definition)),
          'ARRAY_RELEASE_MISMATCH',
        );
      assert.ok(
        previous.definition_key === row.definition_key && old.post.id === next.post.id,
        'ARRAY_ID_REUSED',
      );
      // A new appointment or permission is not a new business definition.
      if (
        isDeepStrictEqual({ ...old, policy: next.policy }, next) &&
        isDeepStrictEqual(JSON.parse(previous.definition), JSON.parse(row.definition))
      )
        continue;
    }
    if (!preview) await db.insert(ARRAY, row, tx);
  }
}
