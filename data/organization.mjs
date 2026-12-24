import assert from 'node:assert/strict';
import { compileArrays } from './operations/arrays.mjs';
import { compileBaseAccess } from './operations/base-arrays.mjs';
import { plain } from './units.mjs';

// Compile one trusted publication, never a client-supplied role or department.
export function identifier(id) {
  assert.ok(typeof id === 'string' && /^[a-zA-Z0-9_-]{1,48}$/.test(id), 'INVALID_ORG_ID');
  return id;
}
export function instant(value) {
  assert.ok(
    typeof value === 'string' &&
      Number.isFinite(Date.parse(value)) &&
      new Date(value).toISOString() === value,
    'INVALID_INSTANT',
  );
  return Date.parse(value);
}
function index(rows) {
  assert.ok(Array.isArray(rows), 'INVALID_DIRECTORY');
  const result = new Map();
  for (const row of rows) {
    assert.ok(plain(row) && typeof row.name === 'string' && row.name.trim(), 'INVALID_DIRECTORY');
    assert.ok(!result.has(identifier(row.id)), 'DUPLICATE_ORG_ID');
    result.set(row.id, row);
  }
  return result;
}
function ancestry(rows, node) {
  const chain = [];
  while (node) {
    assert.ok(!chain.includes(node.id), 'ORG_CYCLE');
    chain.push(node.id);
    if (node.parent === undefined) break;
    node = rows.get(node.parent);
    assert.ok(node, 'UNKNOWN_PARENT');
  }
  return chain;
}
const brief = ({ id, name }) => ({ id, name });
function fieldNames(form) {
  const fields = new Map();
  for (const [prefix, bindings] of [
    ['', form.head],
    ['person.', form.person?.fields],
    ['items.', form.items?.fields],
  ]) {
    for (const field of Object.values(bindings ?? {})) fields.set(prefix + field.field, field);
  }
  return fields;
}
function validate(grant, forms) {
  assert.ok(
    plain(grant) && typeof grant.form === 'string' && Object.hasOwn(forms, grant.form),
    'UNKNOWN_FORM',
  );
  const form = forms[grant.form];
  assert.equal(grant.array, form.object, 'WRONG_ARRAY');
  assert.ok(
    ['company', 'subtree', 'department', 'post', 'self'].includes(grant.scope),
    'INVALID_SCOPE',
  );
  const keys = fieldNames(form);
  assert.ok(
    Array.isArray(grant.read) &&
      grant.read.includes('name') &&
      grant.read.every((k) => keys.has(k)),
    'INVALID_READ_FIELDS',
  );
  assert.ok(
    Array.isArray(grant.write) &&
      grant.write.every((k) => grant.read.includes(k) && keys.get(k).write),
    'INVALID_WRITE_FIELDS',
  );
  assert.ok(
    Array.isArray(grant.actions) &&
      grant.actions.every((a) => ['execute', 'export', 'stats', 'send', 'receive'].includes(a)),
    'INVALID_ACTIONS',
  );
}

function projectGrant(form, grant, borrowed) {
  const result = structuredClone(form);
  let executable = grant.actions.includes('execute') && form.action !== 'read';
  for (const [prefix, bindings] of [
    ['', result.head],
    ['person.', result.person?.fields],
    ['items.', result.items?.fields],
  ]) {
    for (const [alias, field] of Object.entries(bindings ?? {})) {
      const key = prefix + field.field;
      const read = grant.read.includes(key) && (!borrowed || borrowed.includes(key));
      const write = read && grant.write.includes(key);
      if (field.write && !field.optional && !write) executable = false;
      if (!read) delete bindings[alias];
      else field.write = write;
    }
  }
  if (!result.head.number) return;
  if (form.items && ['approve', 'correct'].includes(form.action) && !result.items.fields.line)
    executable = false;
  if (!executable) {
    result.action = 'read';
    for (const controls of [result.head, result.items?.fields])
      for (const c of Object.values(controls ?? {})) c.write = false;
  }
  for (const side of ['items', 'person'])
    if (result[side] && !Object.keys(result[side].fields).length) delete result[side];
  return result;
}

export function compileOrganization(policy, forms, tenant, clock, registry) {
  const { company, version, borrowed = {} } = policy;
  assert.ok(Number.isSafeInteger(version) && version > 0, 'INVALID_POLICY_VERSION');
  index([company]);
  assert.ok(plain(borrowed), 'INVALID_BORROWING');
  registry?.verify(tenant, company.id);
  for (const [object, owner] of Object.entries(borrowed)) {
    assert.ok(
      registry && Object.values(forms).some((f) => f.object === object),
      'INVALID_BORROWING',
    );
    registry.checkSource(company.id, identifier(owner), object);
  }
  const depts = index(policy.departments),
    posts = index(policy.posts),
    people = index(policy.people);
  // Additional organization identities are directory information only. Their
  // anchor describes a host relationship and never confers a grant.
  const links = index(policy.organizationLinks ?? []);
  const related = [];
  for (const { id, name, kind, anchor } of links.values()) {
    assert.ok(
      id !== company.id &&
        !depts.has(id) &&
        (kind === 'group' || kind === 'affiliated') &&
        (anchor === company.id || (kind === 'affiliated' && links.get(anchor)?.kind === 'group')),
      'INVALID_ORGANIZATION_LINK',
    );
    related.push({ id, name, kind, anchor });
  }
  const functions = index(policy.functions ?? []),
    postFunctions = index(policy.postFunctions ?? []),
    duties = index(policy.duties ?? []);
  const trees = new Map(),
    ancestorsByDepartment = new Map();
  for (const d of depts.values()) {
    const chain = ancestry(depts, d);
    ancestorsByDepartment.set(
      d.id,
      chain.slice(1).map((id) => brief(depts.get(id))),
    );
    for (const ancestor of chain) {
      if (!trees.has(ancestor)) trees.set(ancestor, []);
      trees.get(ancestor).push(d.id);
    }
  }
  const allocations = new Map();
  for (const p of posts.values()) {
    assert.ok(depts.has(p.department), 'UNKNOWN_DEPARTMENT');
    ancestry(posts, p);
    allocations.set(p.id, { grants: new Map(), duties: [], powers: new Set() });
  }
  const appointments = new Map();
  for (const a of policy.appointments) {
    assert.ok(people.has(a.user) && posts.has(a.post), 'UNKNOWN_APPOINTMENT');
    const start = instant(a.from),
      end = a.until === undefined ? Infinity : instant(a.until);
    const key = a.user + '/' + a.post;
    const entries = appointments.get(key) ?? [];
    assert.ok(
      start < end && !entries.some((r) => start < r.end && end > r.start),
      'INVALID_APPOINTMENT',
    );
    entries.push({ start, end });
    appointments.set(key, entries);
  }
  function assign(post, grant) {
    const map = allocations.get(post).grants;
    validate(grant, forms);
    assert.ok(!map.has(grant.form), 'AMBIGUOUS_FORM_GRANT');
    map.set(grant.form, grant);
  }
  for (const f of functions.values()) {
    assert.ok(depts.has(f.department), 'UNKNOWN_DEPARTMENT');
    for (const g of f.grants ?? []) validate(g, forms);
    assert.ok(
      new Set((f.grants ?? []).map((g) => g.form)).size === (f.grants ?? []).length,
      'AMBIGUOUS_FORM_GRANT',
    );
    assert.ok(
      (f.powers ?? []).every((k) => ['borrow.apply', 'borrow.approve'].includes(k)),
      'INVALID_POWER',
    );
  }
  for (const pf of postFunctions.values()) {
    const f = functions.get(pf.parent),
      post = posts.get(pf.post);
    assert.ok(
      f && post && trees.get(f.department).includes(post.department),
      'INVALID_POST_FUNCTION',
    );
  }
  for (const d of duties.values()) {
    const pf = postFunctions.get(d.parent);
    assert.ok(pf, 'INVALID_DUTY');
    const f = functions.get(pf.parent);
    const target = allocations.get(pf.post);
    target.duties.push(brief(d));
    for (const key of d.forms ?? []) {
      const grant = f.grants?.find((g) => g.form === key);
      assert.ok(grant, 'UNASSIGNED_FORM');
      assign(pf.post, grant);
    }
    for (const power of d.powers ?? []) {
      assert.ok(f.powers?.includes(power), 'UNASSIGNED_POWER');
      target.powers.add(power);
    }
  }
  for (const grant of policy.direct ?? []) {
    const post = posts.get(grant.post);
    assert.ok(post, 'UNKNOWN_POST');
    validate(grant, forms);
    // Direct form grants must cite an upstream capability, just like duties.
    const source = functions.get(grant.source);
    const parent = source?.grants?.find((g) => g.form === grant.form);
    assert.ok(
      parent &&
        trees.get(source.department).includes(post.department) &&
        (parent.scope === grant.scope || parent.scope === 'company') &&
        ['read', 'write', 'actions'].every((k) => grant[k].every((x) => parent[k].includes(x))),
      'DIRECT_GRANT_WIDENED',
    );
    assign(grant.post, grant);
  }
  const baseView = compileBaseAccess(policy, depts, posts, trees, clock);
  assert.ok(
    Array.isArray(policy.organizationManagers ?? []) &&
      (policy.organizationManagers ?? []).every((k) => posts.has(k)),
    'INVALID_MANAGER',
  );
  const businessArrays = compileArrays(policy, {
    depts,
    posts,
    allocations,
    related,
    ancestorsByDepartment,
  });

  function resolve(actor) {
    assert.ok(
      plain(actor) &&
        actor.tenant === tenant &&
        people.has(actor.userId) &&
        posts.has(actor.postId),
      'FORBIDDEN',
    );
    const now = clock().getTime(),
      post = posts.get(actor.postId),
      user = people.get(actor.userId);
    const active = appointments
      .get(user.id + '/' + post.id)
      ?.find((r) => r.start <= now && now < r.end);
    assert.ok(active, 'INACTIVE_POST');
    const appointment = {
      user: user.id,
      post: post.id,
      from: new Date(active.start).toISOString(),
      until: Number.isFinite(active.end) ? new Date(active.end).toISOString() : null,
    };
    const department = depts.get(post.department);
    const { duties: postDuties, grants, powers } = allocations.get(post.id);
    const group = registry?.groupOf(company.id);
    const identity = {
      ...(group ? { group } : {}),
      company: brief(company),
      ...(related.length ? { organizationLinks: related } : {}),
      department: brief(department),
      post: brief(post),
      user: brief(user),
      duties: postDuties,
      policy: version,
    };
    const principal = {
      tenant,
      userId: user.id,
      postId: post.id,
      employeeId: user.employeeId,
      department: department.id,
    };
    function permission(key) {
      const grant = grants.get(key);
      if (!grant) return;
      const source = borrowed[grant.array];
      const tags = source ? registry.tags(company.id, source, grant.array) : undefined;
      if (source && !tags) return;
      const form = projectGrant(forms[key], grant, tags);
      if (!form) return;
      const where = {};
      if (form.scope === 'self') {
        if (typeof user.employeeId !== 'string' || !user.employeeId) return;
        where.employee = user.employeeId;
      }
      if (form.scope === 'department') where.department = department.id;
      if (grant.scope === 'self') where.producer_user = user.id;
      if (grant.scope === 'post') where.producer_post = post.id;
      if (grant.scope === 'department') where.producer_department = department.id;
      if (grant.scope === 'subtree') where.producer_department = { $in: trees.get(department.id) };
      form.recordScope = grant.scope;
      return { form, where, identity, principal, actions: grant.actions };
    }
    // Scope base arrays to this appointment, its ancestry and assigned duties.
    const ancestors = ancestorsByDepartment.get(department.id);
    const assigned = identity.duties.map((d) => duties.get(d.id));
    const pf = [...new Set(assigned.map((d) => postFunctions.get(d.parent)))];
    const deps = [identity.department, ...ancestors];
    const records = {
      company: [identity.company],
      user: [identity.user],
      department: deps.map((d) => ({ ...d, company: company.id, parent: depts.get(d.id).parent })),
      post: [post],
      appointment: [{ ...appointment, department: department.id }],
      duty: assigned,
      function: [...new Set(pf.map((f) => functions.get(f.parent)))],
      postFunction: pf,
    };
    const arrays = {
      ...records,
      department: deps,
      post: [identity.post],
      duty: identity.duties,
      function: records.function.map(brief),
      postFunction: pf.map(brief),
    };
    function reference(key) {
      assert.ok(typeof key === 'string' && Object.hasOwn(arrays, key), 'UNKNOWN_ORG_ARRAY');
      return structuredClone(arrays[key]);
    }
    return {
      identity,
      powers,
      permission,
      arrays: businessArrays.forPost(post.id),
      reference,
      baseArrays: () => baseView(records, identity),
      menu: () => [...grants.keys()].map((key) => permission(key)?.form).filter(Boolean),
      directory: () => structuredClone({ ...identity, ancestors }),
    };
  }
  function activePosts(actor) {
    assert.ok(plain(actor) && actor.tenant === tenant && people.has(actor.userId), 'FORBIDDEN');
    const now = clock().getTime();
    return [...posts.values()]
      .filter((p) =>
        appointments.get(actor.userId + '/' + p.id)?.some((a) => a.start <= now && now < a.end),
      )
      .map((p) => ({ ...brief(p), department: brief(depts.get(p.department)) }));
  }
  return { resolve, activePosts, company: company.id, version, arrayRows: businessArrays.rows };
}

export function producer(identity) {
  return identity
    ? {
        producer_department: identity.department.id,
        producer_post: identity.post.id,
        producer_user: identity.user.id,
      }
    : {};
}
export function matches(row, where) {
  return Object.entries(where).every(([field, value]) =>
    plain(value) ? value.$in.includes(row[field]) : row[field] === value,
  );
}
