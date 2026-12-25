// Only the server-side administrator handle can issue organization commands.
// A release stores ordered references to immutable records, including unchanged ones.
import { rowsFor, isPostgres } from './sql.mjs';
import assert from 'node:assert/strict';
import { isDeepStrictEqual as equal } from 'node:util';
import { BASE, ARRAY, CHANGE } from './models.mjs';
import { identifier } from '../organization.mjs';
import { only } from './facts.mjs';

const collections = {
  company: 'company',
  department: 'departments',
  post: 'posts',
  user: 'people',
  appointment: 'appointments',
};
function keyOf(kind, row) {
  return kind === 'appointment' ? row.user + '/' + row.post + '/' + row.from : row.id;
}
function entries(policy, kind) {
  if (!policy) return [];
  return kind === 'company' ? [policy.company] : policy[collections[kind]];
}
export function organizationStore({ db, one, find, digest, clock, options }) {
  async function expand(body, tx) {
    const p = JSON.parse(body);
    if (!p.baseRevisions) return p; // 0.4
    const refs = Object.values(p.baseRevisions).flat(),
      byName = new Map();
    for (let i = 0; i < refs.length; i += 100) {
      const keys = refs.slice(i, i + 100);
      const rows = await find(BASE, { name: { $in: keys } }, tx, { limit: keys.length });
      assert.equal(keys.length, rows.length, 'MISSING_BASE_REVISION');
      for (const row of rows) byName.set(row.name, row);
    }
    for (const [kind, prop] of Object.entries(collections)) {
      const rows = p.baseRevisions[kind].map((key) => {
        const r = byName.get(key);
        assert.ok(r.base_kind === kind && r.policy_version <= p.version, 'INVALID_BASE_REVISION');
        return JSON.parse(r.payload).after;
      });
      p[prop] = kind === 'company' ? rows[0] : rows;
    }
    delete p.baseRevisions;
    return p;
  }
  async function persist(p, old, previous, tx, preview, meta) {
    const refs = previous?.baseRevisions;
    const baseRevisions = {},
      changes = [];
    const body = { ...p, baseRevisions };
    const at = clock().toISOString();
    const names = (rows) => new Map(rows.map(({ id, name }) => [id, name]));
    const people = names(p.people),
      posts = names(p.posts);
    for (const [kind, prop] of Object.entries(collections)) {
      const oldRows = entries(old, kind);
      const prev = new Map(
        oldRows.map((row, i) => [keyOf(kind, row), { row, ref: refs?.[kind][i] }]),
      );
      baseRevisions[kind] = [];
      delete body[prop];
      async function save(id, before, after) {
        const name = p.version + '/' + kind + '/' + digest(id);
        const action = !old
          ? 'initialize'
          : equal(before, after)
            ? 'import'
            : !after
              ? 'remove'
              : !before
                ? kind === 'appointment'
                  ? 'appoint'
                  : 'create'
                : kind === 'appointment' && after.until
                  ? 'leave'
                  : 'update';
        if (action !== 'import' && action !== 'initialize')
          changes.push({ kind, id, action, before, after });
        // The names in a historical appointment must survive later renames.
        const record = after ?? before;
        const subject =
          kind === 'appointment'
            ? { user: people.get(record.user), post: posts.get(record.post) }
            : undefined;
        const source =
          action === 'import'
            ? {
                operator: { name: '旧版导入' },
                reason: '导入旧版当前组织',
                requestId: 'import/' + p.version,
              }
            : meta;
        if (!preview)
          await db.insert(
            BASE,
            {
              name,
              base_kind: kind,
              entity_key: id,
              policy_version: p.version,
              kind: action,
              changed_at: at,
              operator_info: JSON.stringify(
                source?.operator ?? { name: old ? '服务端配置发布' : '初始化' },
              ),
              reason: source?.reason ?? (old ? '组织配置发布' : '初始化'),
              request_key: source?.requestId ?? 'policy/' + p.version,
              fingerprint: source?.fingerprint ?? 'policy',
              payload: JSON.stringify({ before, after, subject }),
            },
            tx,
          );
        return name;
      }
      for (const row of entries(p, kind)) {
        const id = keyOf(kind, row),
          prior = prev.get(id);
        prev.delete(id);
        baseRevisions[kind].push(
          prior?.ref && equal(prior.row, row) ? prior.ref : await save(id, prior?.row ?? null, row),
        );
      }
      for (const [id, { row }] of prev) await save(id, row, null);
    }
    return { body, changes };
  }
  async function history({ kind, id, limit = 30, offset = 0 } = {}) {
    assert.ok(
      Number.isSafeInteger(limit) &&
        limit > 0 &&
        limit <= 100 &&
        Number.isSafeInteger(offset) &&
        offset >= 0,
      'INVALID_PAGE',
    );
    assert.ok(kind === undefined || Object.hasOwn(collections, kind), 'INVALID_BASE_KIND');
    assert.ok(id === undefined || typeof id === 'string', 'INVALID_ORG_ID');
    const rows = await find(
      BASE,
      { ...(kind ? { base_kind: kind } : {}), ...(id ? { entity_key: id } : {}) },
      options,
      {
        orderBy: [
          { field: 'policy_version', order: 'desc' },
          { field: 'name', order: 'asc' },
        ],
        limit: limit + 1,
        offset,
      },
    );
    return {
      rows: rows.slice(0, limit).map((r) => ({
        id: r.entity_key,
        kind: r.base_kind,
        action: r.kind,
        version: r.policy_version,
        at: r.changed_at,
        operator: JSON.parse(r.operator_info),
        reason: r.reason,
        requestId: r.request_key,
        ...JSON.parse(r.payload),
      })),
      next: rows.length > limit ? offset + limit : null,
    };
  }
  // A previously unassigned person or empty department can also be the
  // target of a fact. Look at historical definitions, including retired fields.
  async function referenced(kind, id) {
    const pg = isPostgres(db);
    const rows = await rowsFor(
      db,
      `
      SELECT 1 FROM ${CHANGE} c
       WHERE c.organization_id=? AND ${pg ? "(c.delta::jsonb->>'after')" : "json_extract(c.delta,'$.after')"}=?
       AND EXISTS(
        SELECT 1 FROM ${ARRAY} a
         WHERE a.organization_id=c.organization_id AND a.org_array_id=c.org_array_id
         AND ${pg ? "(a.definition::jsonb->'fields'->c.unit_key->>'target')" : "json_extract(a.definition,'$.fields.'||c.unit_key||'.target')"}=?
       ) LIMIT 1`,
      [options.context.tenantId, id, kind],
    );
    return rows.length > 0;
  }
  async function prepare(current, operator, command, preview) {
    assert.ok(
      only(command, ['requestId', 'expectedVersion', 'reason', 'changes']),
      'INVALID_ORG_COMMAND',
    );
    const { requestId, expectedVersion, reason, changes } = command;
    identifier(requestId);
    assert.ok(
      typeof reason === 'string' &&
        reason.trim() &&
        reason.length <= 300 &&
        Array.isArray(changes) &&
        changes.length &&
        changes.length <= 50,
      'INVALID_ORG_COMMAND',
    );
    const fingerprint = digest({
      command,
      operator: [operator.adminId, operator.user?.id, operator.post?.id],
    });
    const prior = await one(BASE, { request_key: requestId }, options);
    if (prior) {
      assert.ok(!preview && prior.fingerprint === fingerprint, 'REQUEST_CONFLICT');
      return { replay: prior.policy_version };
    }
    assert.equal(expectedVersion, current.version, 'STALE_POLICY');
    const p = structuredClone(current);
    p.version++;
    const at = clock().toISOString();
    for (const c of changes) {
      assert.ok(
        only(c, ['op', 'id', 'name', 'parent', 'department', 'user', 'post', 'kind']),
        'INVALID_ORG_COMMAND',
      );
      const { op, id, name, kind } = c;
      if (['department', 'post', 'user', 'rename'].includes(op)) {
        identifier(id);
        assert.ok(
          typeof name === 'string' && name.trim() && name.length <= 80,
          'INVALID_DIRECTORY',
        );
      }
      if (['department', 'post', 'user'].includes(op)) {
        assert.ok(
          ![p.company, ...p.departments, ...p.posts, ...p.people].some((r) => r.id === id),
          'DUPLICATE_ORG_ID',
        );
        assert.ok(!(await one(BASE, { base_kind: op, entity_key: id }, options)), 'RETIRED_ORG_ID');
        const row = { id, name: name.trim() };
        if (op === 'department') {
          if (c.parent !== undefined) row.parent = identifier(c.parent);
          p.departments.push(row);
          for (const a of p.arrays ?? []) {
            const source = row.parent ? a.departments[row.parent] : a.company;
            if (source) a.departments[id] = structuredClone(source);
          }
        }
        if (op === 'post') p.posts.push({ ...row, department: identifier(c.department) });
        if (op === 'user') p.people.push(row);
      } else if (op === 'appoint') {
        p.appointments.push({ user: identifier(c.user), post: identifier(c.post), from: at });
      } else if (op === 'leave') {
        const a = p.appointments.find(
          (a) =>
            a.post === c.post && a.user === c.user && a.from <= at && (!a.until || at < a.until),
        );
        assert.ok(a, 'INACTIVE_POST');
        a.until = at;
      } else if (op === 'rename' || op === 'remove') {
        assert.ok(['company', 'department', 'post', 'user'].includes(kind), 'INVALID_BASE_KIND');
        const list = entries(p, kind),
          row = list.find((r) => r.id === id);
        assert.ok(row, 'UNKNOWN_ORG_RECORD');
        if (op === 'rename') row.name = name.trim();
        else {
          assert.ok(kind !== 'company', 'PROTECTED_COMPANY');
          // Historical appointments keep stable identities. Archive by ending
          // the appointment. Only unreferenced objects may be removed.
          const used =
            kind === 'department'
              ? p.posts.some((x) => x.department === id) ||
                p.departments.some((x) => x.parent === id)
              : p.appointments.some((a) => a[kind] === id) ||
                (kind === 'post' &&
                  (p.arrays ?? []).some((a) => a.owner.post === id || Object.hasOwn(a.posts, id)));
          assert.ok(!used && !(await referenced(kind, id)), 'ORG_IN_USE');
          if (kind === 'department') for (const a of p.arrays ?? []) delete a.departments[id];
          for (const grant of Object.values(p.baseAccess ?? {})) {
            if (kind === 'post') delete grant.posts?.[id];
            if (kind === 'department') delete grant.departments?.[id];
          }
          list.splice(list.indexOf(row), 1);
        }
      } else throw Error('INVALID_ORG_COMMAND');
    }
    return { policy: p, meta: { operator, requestId, reason, fingerprint } };
  }
  return { expand, persist, history, prepare };
}
