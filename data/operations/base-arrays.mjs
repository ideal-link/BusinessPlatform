import assert from 'node:assert/strict';
import { plain } from '../units.mjs';
// Read-only views of a published organization. They carry explicit links but
// never expose arbitrary attributes or grants. Additional rows require a post grant.
const common = { id: '编码', name: '名称' };
export const schemas = {
  company: ['企业', common],
  department: ['部门', { ...common, company: '所属企业', parent: '上级部门' }],
  post: ['岗位', { ...common, department: '所属部门', parent: '上级岗位' }],
  user: ['人员', common],
  appointment: [
    '任职',
    { user: '人员', post: '岗位', department: '岗位所属部门', from: '生效时间', until: '失效时间' },
  ],
  function: ['部门职能', { ...common, department: '承担部门' }],
  postFunction: ['岗位职能', { ...common, post: '岗位', parent: '来源职能' }],
  duty: ['岗位职责', { ...common, parent: '来源岗位职能' }],
};

export function baseArrays(policy, rows) {
  return structuredClone(
    Object.entries(schemas).map(([key, [label, labels]]) => ({
      key,
      label,
      policy,
      fields: Object.fromEntries(
        Object.entries(labels).map(([field, title]) => [field, { label: title, type: 'text' }]),
      ),
      rows: rows[key].map((item) =>
        Object.fromEntries(Object.keys(labels).map((k) => [k, item[k] ?? null])),
      ),
    })),
  );
}

// An unconfigured installation keeps 0.4's own-appointment scope. A broader
// directory is only granted by an explicit post rule. Parents can cap or deny it.
const scopes = ['none', 'self', 'department', 'subtree', 'company'];
const core = ['company', 'department', 'post', 'user', 'appointment'];
export function compileBaseAccess(policy, depts, posts, trees, clock) {
  const rules = policy.baseAccess ?? {};
  assert.ok(plain(rules), 'INVALID_BASE_ACCESS');
  for (const [kind, set] of Object.entries(rules)) {
    assert.ok(
      core.includes(kind) &&
        plain(set) &&
        Object.keys(set).every((k) => ['company', 'posts', 'departments'].includes(k)),
      'INVALID_BASE_ACCESS',
    );
    const check = (r) => {
      assert.ok(
        plain(r) &&
          Object.keys(r).every((k) => ['read', 'scope'].includes(k)) &&
          scopes.includes(r.scope) &&
          Array.isArray(r.read) &&
          new Set(r.read).size === r.read.length &&
          r.read.every((key) => Object.hasOwn(schemas[kind][1], key)),
        'INVALID_BASE_ACCESS',
      );
    };
    if (set.company !== undefined) check(set.company);
    for (const [level, index] of [
      ['departments', depts],
      ['posts', posts],
    ]) {
      assert.ok(plain(set[level] ?? {}), 'INVALID_BASE_ACCESS');
      for (const [id, r] of Object.entries(set[level] ?? {})) {
        assert.ok(index.has(id), 'UNKNOWN_ORG_RECORD');
        check(r);
      }
    }
  }
  const active = () => {
    const now = clock().toISOString();
    return policy.appointments.filter((a) => a.from <= now && (!a.until || now < a.until));
  };
  return (records, identity) => {
    const self = baseArrays(policy.version, records);
    const result = [];
    let current;
    for (const a of self) {
      const r = rules[a.key],
        post = identity.post.id,
        dept = identity.department.id;
      const limits = [
        r?.company,
        ...records.department.map((d) =>
          Object.hasOwn(r?.departments ?? {}, d.id) ? r.departments[d.id] : undefined,
        ),
      ].filter(Boolean);
      const role = (Object.hasOwn(r?.posts ?? {}, post) ? r.posts[post] : undefined) ?? {
        scope: 'self',
        read: Object.keys(a.fields),
      };
      const level = Math.min(...[role, ...limits].map((g) => scopes.indexOf(g.scope)));
      if (!level) continue;
      const read = role.read.filter((k) => limits.every((g) => g.read.includes(k)));
      if (!read.length) continue;
      let rows = a.rows;
      // Ancestors are navigation context for self. A department cap cannot
      // expose rows outside the subtree even when the role requests only self.
      if (
        a.key === 'department' &&
        level === 1 &&
        limits.some((g) => ['department', 'subtree'].includes(g.scope))
      )
        rows = rows.filter((d) => d.id === dept);
      if (level > 1) {
        const all = level === 4;
        const ids = new Set(level === 3 ? trees.get(dept) : [dept]);
        const match = (d) => all || ids.has(d);
        if (a.key === 'department')
          rows = policy.departments
            .filter((d) => match(d.id))
            .map((d) => ({ ...d, company: policy.company.id }));
        if (a.key === 'post') rows = policy.posts.filter((p) => match(p.department));
        if (a.key === 'appointment' || a.key === 'user') {
          current ??= active();
          const selected = current.filter((x) => match(posts.get(x.post).department));
          if (a.key === 'appointment')
            rows = selected.map((x) => ({ ...x, department: posts.get(x.post).department }));
          else {
            const users = new Set(selected.map((x) => x.user));
            rows = policy.people.filter((u) => all || users.has(u.id));
          }
        }
      }
      result.push({
        ...a,
        scope: scopes[level],
        fields: Object.fromEntries(read.map((k) => [k, a.fields[k]])),
        rows: rows.map((row) => Object.fromEntries(read.map((k) => [k, row[k] ?? null]))),
      });
    }
    return structuredClone(result);
  };
}
