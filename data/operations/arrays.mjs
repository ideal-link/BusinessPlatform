import assert from 'node:assert/strict';
import { plain } from '../units.mjs';
import { ARRAY, definitions } from './models.mjs';

const ref = ({ id, name }) => ({ id, name });
const unique = (list) => Array.isArray(list) && new Set(list).size === list.length;
function narrow(grant, parent, spec) {
  assert.ok(
    plain(grant) &&
      unique(grant.actions) &&
      unique(grant.read) &&
      grant.read.length > 0 &&
      (grant.enabled === undefined || typeof grant.enabled === 'boolean'),
    'INVALID_ARRAY_GRANT',
  );
  assert.ok(
    grant.actions.every((a) => parent.actions.includes(a)) &&
      grant.read.every((k) => parent.read.includes(k)),
    'ARRAY_GRANT_WIDENED',
  );
  for (const action of grant.actions) {
    const rule = spec.actions[action];
    assert.ok(
      [...rule.write, ...(rule.needs ?? [])].every((k) => grant.read.includes(k)),
      'MISSING_ACTION_UNITS',
    );
  }
  return {
    read: grant.read,
    actions: grant.actions,
    enabled: parent.enabled && grant.enabled !== false,
  };
}

// All levels must explicitly grant the same instance. A disabled ancestor disables
// the branch, even if its child configurations have been retained for later use.
export function compileArrays(policy, { depts, posts, allocations, ancestorsByDepartment }) {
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
    const model = definitions.get(definition);
    assert.ok(
      model && plain(owner) && plain(departments) && plain(assignments),
      'INVALID_ORG_ARRAY',
    );
    const { spec } = model;
    const root = narrow(
      array.company,
      { actions: Object.keys(spec.actions), read: Object.keys(spec.fields), enabled: true },
      spec,
    );
    const levels = new Map();
    function level(key) {
      if (levels.has(key)) return levels.get(key);
      const dept = depts.get(key);
      assert.ok(dept && Object.hasOwn(departments, key), 'MISSING_ARRAY_PARENT');
      assert.ok(ancestorsByDepartment.get(key).length < 80, 'ARRAY_PATH_TOO_DEEP');
      const parent = dept.parent === undefined ? root : level(dept.parent);
      const grant = narrow(departments[key], parent, spec);
      levels.set(key, grant);
      return grant;
    }
    for (const key of Object.keys(departments)) level(key);
    const post = posts.get(owner.post);
    assert.ok(
      post && Object.hasOwn(assignments, post.id) && assignments[post.id].duty === owner.duty,
      'INVALID_OWNER',
    );
    const ownerDuty = allocations.get(post.id).duties.find((d) => d.id === owner.duty);
    assert.ok(ownerDuty, 'INVALID_OWNER');
    const address = {
      company: ref(company),
      departments: [...ancestorsByDepartment.get(post.department)]
        .reverse()
        .concat(ref(depts.get(post.department))),
      post: ref(post),
      duty: ownerDuty,
      policy: version,
      array: { id, name, definition, version: spec.version },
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
      assert.ok(current && duty, 'INVALID_ARRAY_DUTY');
      const grant = narrow(role, level(current.department), spec);
      if (!grant.enabled) continue;
      if (!byPost.has(key)) byPost.set(key, new Map());
      byPost.get(key).set(id, { ...grant, id, model, address, duty });
    }
  }
  return { rows, forPost: (post) => byPost.get(post) ?? new Map() };
}

// Called inside the same transaction as the organization version. An instance
// identity cannot be recycled for a different definition or responsible post.
export async function publishArrays(db, one, tx, rows, restore = false) {
  for (const row of rows) {
    const previous = await one(ARRAY, { org_array_id: row.org_array_id }, tx, {
      orderBy: [{ field: 'policy_version', order: 'desc' }],
    });
    if (restore) {
      assert.ok(
        previous?.name === row.name && previous.definition === row.definition,
        'ARRAY_RELEASE_MISMATCH',
      );
      continue;
    }
    if (previous) {
      const old = JSON.parse(previous.address),
        next = JSON.parse(row.address);
      assert.ok(previous.definition === row.definition, 'ARRAY_MIGRATION_REQUIRED');
      assert.ok(
        previous.definition_key === row.definition_key &&
          old.post.id === next.post.id &&
          old.duty.id === next.duty.id,
        'ARRAY_ID_REUSED',
      );
    }
    await db.insert(ARRAY, row, tx);
  }
}
