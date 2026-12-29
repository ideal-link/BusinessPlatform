import assert from 'node:assert/strict';
import { only } from '../operations/facts.mjs';
import { registry } from './model.mjs';
import { CHANGE } from '../operations/models.mjs';

// A trusted model contributes a group of logical arrays. Never send SQL or
// column names to the admin consoles. Reuse the existing resource journal.
const levels = ['platform', 'product', 'enterprise'];
const rank = (v) => (v === 'summary' ? 1 : v === 'detail' ? 2 : 0);
function fieldsFor(a, spec) {
  return Object.fromEntries(
    Object.entries(a.units).map(([k, u]) => {
      const f = spec.fields[u.column];
      return [
        k,
        u.present || f.type === 'integer'
          ? { type: 'integer', label: u.label, unit: u.unit, inverse: u.inverse }
          : { type: 'text', label: u.label, allowed: f.values, labels: u.labels },
      ];
    }),
  );
}
export function moduleReports(models) {
  const groups = new Map();
  for (const spec of registry(models).values()) {
    const m = spec.reporting;
    if (!m) continue;
    const arrays = Object.entries(m.arrays).map(([prefix, a]) => {
      const entry = {
        id: 'module:' + m.key + ':' + prefix,
        label: a.label,
        kind: 'module',
        version: m.version,
        fields: fieldsFor(a, spec),
        writeFields: {},
        actions: {},
      };
      return { spec, prefix, a, entry };
    });
    groups.set(m.key, {
      arrays,
      key: m.key,
      label: m.label,
      digest: spec.versions[m.version - 1].digest,
    });
  }
  function config(state, g) {
    const saved = state.reports?.[g.key];
    return saved?.digest === g.digest ? saved : { digest: g.digest };
  }
  function catalog(state, scope) {
    const rows = [];
    for (const g of groups.values()) {
      const c = config(state, g),
        ceiling = c[levels[levels.indexOf(scope) - 1]];
      if (scope !== 'platform' && !ceiling) continue;
      rows.push({
        key: g.key,
        label: g.label,
        arrays: g.arrays.map((x) => ({ label: x.entry.label, fields: x.entry.fields })),
        ceiling,
        own: c[scope],
      });
    }
    return rows;
  }
  function change(state, scope, cmd, policy, target) {
    const g = groups.get(cmd.key);
    assert.ok(g, 'UNKNOWN_REPORT');
    const c = structuredClone(config(state, g));
    const pos = levels.indexOf(scope),
      ceiling = c[levels[pos - 1]];
    assert.ok(!pos || ceiling, 'RESOURCE_FORBIDDEN');
    const base = ['op', 'requestId', 'revision', 'key'];
    if (scope === 'enterprise') {
      assert.ok(
        only(cmd, [...base, 'organizationVersion', 'posts']) &&
          Array.isArray(cmd.posts) &&
          cmd.posts.length <= policy.posts.length,
        'INVALID_ASSIGNMENTS',
      );
      assert.equal(cmd.organizationVersion, policy.version, 'STALE_POLICY');
      const ids = new Set();
      for (const p of cmd.posts) {
        assert.ok(
          only(p, ['post', 'access', 'scope']) &&
            ['company', 'department'].includes(p.scope) &&
            policy.posts.some((x) => x.id === p.post) &&
            !ids.has(p.post),
          'INVALID_ASSIGNMENTS',
        );
        assert.ok(rank(p.access) && rank(p.access) <= rank(ceiling.access), 'GRANT_WIDENED');
        ids.add(p.post);
      }
      c.enterprise = { posts: structuredClone(cmd.posts) };
    } else {
      assert.ok(
        cmd.target === target && only(cmd, [...base, 'target', 'access', 'minimum']),
        'INVALID_TARGET',
      );
      // A changed upstream release invalidates all later approvals, even on re-grant.
      for (const level of levels.slice(pos)) delete c[level];
      if (cmd.access !== 'none') {
        assert.ok(
          rank(cmd.access) &&
            rank(cmd.access) <= rank(ceiling?.access ?? 'detail') &&
            Number.isInteger(cmd.minimum) &&
            cmd.minimum >= (ceiling?.minimum ?? 1) &&
            cmd.minimum <= 100,
          'GRANT_WIDENED',
        );
        c[scope] = { access: cmd.access, minimum: cmd.minimum };
      }
    }
    state.reports = { ...state.reports, [g.key]: c };
  }
  function resolve(state, identity) {
    const result = new Map();
    for (const g of groups.values()) {
      const c = config(state, g),
        right = c.enterprise?.posts.find((x) => x.post === identity.post.id);
      if (
        !right ||
        !rank(right.access) ||
        !c.platform ||
        !c.product ||
        rank(right.access) > Math.min(rank(c.platform.access), rank(c.product.access))
      )
        continue;
      const minimum =
        right.access === 'summary' ? Math.max(c.platform.minimum, c.product.minimum) : 1;
      for (const x of g.arrays) {
        const entry = {
          ...x.entry,
          scope: right.scope,
          report: {
            key: g.key,
            label: g.label,
            access: right.access,
            minimum,
            indicators: Object.keys(x.a.units).filter((k) => x.a.units[k].present),
          },
        };
        result.set(entry.id, { ...x, entry, identity });
      }
    }
    return result;
  }
  return { catalog, change, resolve };
}

// Only validated identifiers from the registered model participate in SQL.
// Each projection retains the original event time and uses its own organization address.
export function projection(binding, tenant, pg, detail, original = false) {
  const { a, entry, prefix, identity, spec } = binding;
  assert.ok(!detail || entry.report.access === 'detail', 'DETAIL_FORBIDDEN');
  const col = (k) => 'r."' + k + '"';
  const at = col(a.at);
  const snap = (key) => col(prefix + '_' + key);
  const sender = a.at === 'created_at' && !a.subject;
  const subject = sender ? col('created_by') : a.subject ? col(a.subject) : snap('user');
  const d = {
    $company: snap('company'),
    $ownerDepartment: snap('department'),
    $ownerPost: sender ? 'COALESCE(' + snap('post') + ',r.created_post)' : snap('post'),
    $day: pg
      ? 'to_char((' + at + "::timestamptz AT TIME ZONE 'UTC') + interval '8 hours','YYYY-MM-DD')"
      : 'date(' + at + ", '+8 hours')",
  };
  if (detail)
    Object.assign(d, {
      $event: col('id'),
      $at: at,
      $departmentName: snap('department_name'),
      $postName: snap('post_name'),
      $policy: snap('policy'),
      $origin: snap('origin'),
    });
  // The first value only exists if this particular projection was observed
  // when it became active. Never substitute the current value on older rows.
  const initial = pg
    ? "(d.delta::jsonb->>'initial')='true'"
    : "json_extract(d.delta,'$.initial')=1";
  const lineage = 'd.organization_id=r.organization_id AND d.matter_no=r.id AND d.org_array_id=?';
  const field = (key) => {
    if (Object.hasOwn(d, key)) return { type: 'text', sql: d[key] };
    assert.ok(typeof key === 'string' && Object.hasOwn(a.units, key), 'UNIT_READ_FORBIDDEN');
    const u = a.units[key],
      value = col(u.column);
    if (original) {
      // Both identifiers come from validated schema codes, never user input.
      const extract = pg ? "(d.delta::jsonb->>'after')" : "json_extract(d.delta,'$.after')";
      const valueSql =
        entry.fields[key].type === 'integer' ? 'CAST(' + extract + ' AS BIGINT)' : extract;
      return {
        ...entry.fields[key],
        sql:
          '(SELECT ' +
          valueSql +
          ' FROM ' +
          CHANGE +
          " d WHERE d.organization_id=r.organization_id AND d.matter_no=r.id AND d.org_array_id='" +
          entry.id +
          "' AND d.unit_key='" +
          prefix +
          ':' +
          key +
          "' AND " +
          initial +
          ' LIMIT 1)',
      };
    }
    return {
      ...entry.fields[key],
      sql: u.present ? 'CASE WHEN ' + value + ' IS NULL THEN 0 ELSE 1 END' : value,
    };
  };
  const params = [tenant],
    filters = ['r.organization_id = ?', at + ' IS NOT NULL'];
  if (original) {
    filters.push(
      'EXISTS (SELECT 1 FROM ' + CHANGE + ' d WHERE ' + lineage + ' AND ' + initial + ')',
    );
    params.push(entry.id);
  }
  if (entry.scope === 'department') {
    filters.push(snap('department') + ' = ?');
    params.push(identity.department.id);
  }
  const having =
    entry.report.minimum > 1
      ? ' HAVING COUNT(DISTINCT ' + subject + ') >= ' + entry.report.minimum
      : '';
  return {
    table: spec.table,
    field,
    params,
    filters,
    having,
    order: at + ' DESC, r.id',
    spec: { key: entry.id, group: entry.report.key, units: a.units },
  };
}
