import assert from 'node:assert/strict';
import { isDeepStrictEqual as equal } from 'node:util';
import { plain } from '../units.mjs';
import { only, code, distinct, registerFacts } from './facts.mjs';
import { payment } from './payment.mjs';
import { extendedPayment } from './releases.mjs';
import { moduleReports } from '../schema/reports.mjs';
import { RESOURCE } from './models.mjs';

const levels = ['platform', 'product', 'enterprise'];
const children = { platform: 'product', product: 'enterprise' };
function actionsFor(item) {
  const flow = item.platform?.workflow;
  if (!flow) return item.key === 'payment' ? ['apply', 'approve', 'review', 'pay'] : ['submit'];
  return Object.keys(flow).sort(
    (a, b) => Number(flow[b].from === null) - Number(flow[a].from === null),
  );
}

// New inherited units belong to the initial action. Only the platform can
// define transitions. A grant can narrow actions, never invent a new step.
function compile(workflow, fields, required, initial = false) {
  assert.ok(plain(workflow), 'INVALID_WORKFLOW');
  const assigned = new Set();
  for (const rule of Object.values(workflow)) {
    assert.ok(
      only(rule, ['label', 'from', 'to', 'write', 'checks']) && Array.isArray(rule.write),
      'INVALID_WORKFLOW',
    );
    for (const k of rule.write) assigned.add(k);
  }
  const extras = Object.keys(fields).filter((k) => !assigned.has(k));
  assert.ok(!initial || !extras.length, 'UNASSIGNED_UNIT');
  return Object.fromEntries(
    Object.entries(workflow).map(([key, rule]) => {
      const write = rule.from === null ? [...rule.write, ...extras] : rule.write;
      return [key, { ...rule, write, required: required.filter((k) => write.includes(k)) }];
    }),
  );
}
const instance = (key) => 'res_' + key;
const definition = (key) => (key === 'payment' ? key : instance(key));
const target = (scope, policy) => (scope === 'platform' ? 'gongwuhou' : policy.company.id);
const upstream = (item, scope) => (scope === 'product' ? item.platform : item.product);
const canUse = (item, scope) =>
  scope === 'platform' ||
  Boolean(item.productGrant?.active && (scope === 'product' || item.enterpriseGrant?.active));
const ceiling = (item, scope) =>
  actionsFor(item).filter(
    (a) =>
      scope === 'platform' ||
      (item.productGrant?.actions.includes(a) &&
        (scope === 'product' || item.enterpriseGrant?.actions.includes(a))),
  );
const canExtend = (item, scope) =>
  scope === 'platform' ||
  Boolean(item.productGrant?.extend && (scope === 'product' || item.enterpriseGrant?.extend));
const common = ['requestId', 'revision', 'key', 'op'];

// Preserve the source version AND a frozen effective definition. A parent
// publishing V2 does not silently change a child still using V1.
function release(item, scope, cmd, policy) {
  const { key } = item;
  const leaf = scope === 'enterprise';
  const parent = scope === 'platform' ? undefined : upstream(item, scope);
  const own = item[scope];
  assert.ok(
    only(cmd, [
      ...common,
      'label',
      'fields',
      'required',
      'sourceVersion',
      ...(scope === 'platform' && key !== 'payment' ? ['workflow'] : []),
      ...(leaf ? ['assignments', 'readers', 'organizationVersion'] : []),
    ]),
    'INVALID_RESOURCE',
  );
  assert.ok(
    typeof cmd.label === 'string' &&
      cmd.label.trim() &&
      cmd.label.length <= 80 &&
      plain(cmd.fields) &&
      distinct(cmd.required),
    'INVALID_RESOURCE',
  );
  assert.ok(cmd.sourceVersion === (parent?.version ?? 0), 'STALE_SOURCE');
  if (cmd.workflow !== undefined) {
    assert.ok(
      plain(cmd.workflow) && (!own || equal(cmd.workflow, own.workflow)),
      'INVALID_WORKFLOW',
    );
  }
  const workflow = scope === 'platform' ? (cmd.workflow ?? own?.workflow) : parent.workflow;
  const additions = Object.keys(cmd.fields);
  if (scope !== 'platform' && additions.length)
    assert.ok(canExtend(item, scope), 'EXTENSION_FORBIDDEN');
  if (leaf) assert.ok(additions.length <= 3, 'EXTENSION_LIMIT');
  const core = key === 'payment' ? payment.fields : {};
  const inherited = parent?.fields ?? core;
  assert.ok(
    additions.every((k) => !Object.hasOwn(inherited, k)),
    'INHERITED_UNIT_LOCKED',
  );
  assert.ok(
    cmd.required.every((k) => additions.includes(k)),
    'INVALID_FACT_ACTION',
  );
  for (const k of own?.local ?? []) {
    const prior = own.fields[k],
      value = cmd.fields[k];
    assert.ok(
      Object.hasOwn(cmd.fields, k) &&
        value &&
        ['type', 'unit', 'meaning', 'target'].every((p) => prior[p] === value[p]),
      'ARRAY_MIGRATION_REQUIRED',
    );
  }
  const fields = { ...inherited, ...cmd.fields };
  const units = Object.fromEntries(Object.entries(fields).filter(([k]) => !Object.hasOwn(core, k)));
  const required = [...(parent?.required ?? []), ...cmd.required];
  if (Object.keys(units).length) {
    registerFacts(
      [],
      [
        {
          key: 'units',
          label: '业务数元',
          version: 1,
          fields: units,
          ...(workflow ? { kind: 'matter' } : {}),
          actions: workflow
            ? compile(workflow, fields, required, !own && !parent)
            : { submit: { label: '登记', write: Object.keys(units), required } },
        },
      ],
    );
    assert.ok(
      Object.values(units).every((f) => !f.retired),
      'INVALID_FACT_UNIT',
    );
  } else assert.ok(key === 'payment' && !required.length, 'EMPTY_FIELDS');
  assert.ok(distinct(Object.values(fields).map((f) => f.label.trim())), 'DUPLICATE_FIELD');
  const version = (own?.version ?? 0) + 1;
  const result = {
    version,
    label: cmd.label.trim(),
    sourceVersion: cmd.sourceVersion,
    lineage: { ...parent?.lineage, [scope]: version },
    fields,
    required,
    local: additions,
    ...(workflow ? { workflow } : {}),
  };
  if (leaf) {
    assert.equal(policy.version, cmd.organizationVersion, 'STALE_POLICY');
    const { assignments, readers } = cmd;
    const allowed = ceiling(item, scope);
    assert.ok(plain(assignments) && distinct(readers), 'INVALID_ASSIGNMENTS');
    for (const action of Object.keys(assignments))
      assert.ok(allowed.includes(action), 'ACTION_NOT_GRANTED');
    assert.ok(
      [...Object.values(assignments), ...readers].every((id) =>
        policy.posts.some((p) => p.id === id),
      ),
      'INVALID_ASSIGNMENTS',
    );
    if (workflow) {
      assert.ok(
        allowed.every((a) => Object.hasOwn(assignments, a)),
        'INVALID_ASSIGNMENTS',
      );
      for (const a of allowed) {
        const state = workflow[a].to;
        const next = Object.keys(workflow).filter((k) => workflow[k].from === state);
        assert.ok(!next.length || next.some((k) => allowed.includes(k)), 'INCOMPLETE_WORKFLOW');
      }
    }
    const owner = assignments[actionsFor(item)[0]];
    assert.ok(owner && (!own || own.owner === owner), 'INVALID_OWNER');
    Object.assign(result, { assignments, readers, owner });
  }
  return result;
}

function buildPolicy(item, policy) {
  const { key, enterprise: spec } = item;
  const next = structuredClone(policy);
  next.version++;
  next.arrays ??= [];
  const id = instance(key),
    name = definition(key);
  const index = next.arrays.findIndex((a) => a.id === id);
  assert.ok(
    !next.arrays.some((a) => a.id !== id && (a.definition === name || a.name === spec.label)),
    'RESOURCE_CONFLICT',
  );
  const keys = Object.keys(spec.fields);
  let rules;
  if (key === 'payment') {
    const extra = keys.filter((k) => !Object.hasOwn(payment.fields, k));
    if (extra.length) {
      const extension = {
        version: (next.paymentExtension?.version ?? 1) + 1,
        fields: Object.fromEntries(extra.map((k) => [k, spec.fields[k]])),
        actions: { apply: { write: extra, required: spec.required } },
      };
      if (!equal({ ...next.paymentExtension, version: extension.version }, extension))
        next.paymentExtension = extension;
    }
    rules = extendedPayment(next.paymentExtension).actions;
  } else {
    next.factDefinitions ??= [];
    const pos = next.factDefinitions.findIndex((f) => f.key === name);
    const prior = next.factDefinitions[pos];
    assert.ok(!prior || index >= 0, 'RESOURCE_CONFLICT');
    rules = spec.workflow
      ? compile(spec.workflow, spec.fields, spec.required)
      : { submit: { label: '登记', write: keys, required: spec.required } };
    const def = {
      key: name,
      ...(spec.workflow ? { kind: 'matter' } : {}),
      label: spec.label,
      version: (prior?.version ?? 0) + 1,
      fields: spec.fields,
      actions: rules,
    };
    if (!prior) next.factDefinitions.push(def);
    else if (!equal({ ...prior, version: def.version }, def)) next.factDefinitions[pos] = def;
  }
  const allowed = ceiling(item, 'enterprise');
  const actions = Object.keys(spec.assignments).filter((a) => allowed.includes(a));
  function permissions(list, proof = true) {
    return {
      actions: list,
      read: keys.filter((k) => proof || k !== 'proof'),
      write: [...new Set(list.flatMap((a) => rules[a].write))],
    };
  }
  const posts = {},
    departments = {};
  const ids = new Set([...Object.values(spec.assignments), ...spec.readers]);
  const byDept = new Map();
  for (const post of ids) {
    const own = actions.filter((a) => spec.assignments[a] === post);
    if (!own.length && !spec.readers.includes(post) && post !== spec.owner) continue;
    posts[post] = permissions(
      own,
      key !== 'payment' ||
        spec.readers.includes(post) ||
        own.includes('pay') ||
        own.includes('review'),
    );
    let dept = policy.posts.find((p) => p.id === post)?.department;
    assert.ok(dept, 'UNKNOWN_POST');
    while (dept) {
      if (!byDept.has(dept)) byDept.set(dept, new Set());
      for (const a of own) byDept.get(dept).add(a);
      dept = policy.departments.find((d) => d.id === dept).parent;
    }
  }
  for (const [dept, rights] of byDept) departments[dept] = permissions([...rights]);
  const binding = {
    id,
    name: spec.label,
    lineage: spec.lineage,
    definition: name,
    owner: { post: spec.owner },
    company: { ...permissions(actions), enabled: canUse(item, 'enterprise') },
    departments,
    posts,
  };
  if (index < 0) next.arrays.push(binding);
  else next.arrays[index] = binding;
  return next;
}

// The registry only participates in configuration transactions. Runtime reads
// use the already compiled policy, including effective branch revocations.
export function resourceStore({ db, one, digest, options, clock, models = [] }) {
  const reports = moduleReports(models);
  let current = { revision: 0, items: {} };
  async function restore() {
    const last = await one(RESOURCE, {}, options, {
      orderBy: [{ field: 'revision_no', order: 'desc' }],
    });
    if (last) current = JSON.parse(last.body);
  }
  function protect(previous, next) {
    for (const item of Object.values(current.items)) {
      if (!item.enterprise) continue;
      const match = (p) =>
        (p.arrays ?? []).filter(
          (a) => a.id === instance(item.key) || a.definition === definition(item.key),
        );
      const spec = (p) =>
        item.key === 'payment'
          ? p.paymentExtension
          : p.factDefinitions?.find((f) => f.key === definition(item.key));
      assert.ok(
        equal(match(previous), match(next)) && equal(spec(previous), spec(next)),
        'MANAGED_RESOURCE',
      );
    }
  }
  function catalog(scope, policy) {
    assert.ok(levels.includes(scope), 'INVALID_SCOPE');
    const items = [];
    for (const item of Object.values(current.items)) {
      const active = canUse(item, scope);
      const own = item[scope];
      if (!active && !own) continue;
      const outgoing = children[scope] ? item[children[scope] + 'Grant'] : null;
      items.push({
        key: item.key,
        active,
        own,
        source: scope !== 'platform' && active ? upstream(item, scope) : undefined,
        actions: ceiling(item, scope),
        extend: canExtend(item, scope),
        outgoing,
        ...(scope === 'enterprise' && own ? { arrayId: instance(item.key) } : {}),
      });
    }
    return structuredClone({
      scope,
      revision: current.revision,
      items,
      ...(models.length ? { reports: reports.catalog(current, scope) } : {}),
      ...(scope === 'platform' ? { paymentFields: payment.fields } : {}),
      ...(scope !== 'enterprise'
        ? {
            target: target(scope, policy),
            targetName: scope === 'platform' ? '公务侯' : policy.company.name,
          }
        : {
            organizationVersion: policy.version,
            company: policy.company,
            posts: policy.posts,
            departments: policy.departments,
          }),
    });
  }
  async function prepare(scope, cmd, policy, tx, request) {
    assert.ok(
      levels.includes(scope) &&
        plain(cmd) &&
        code(cmd.key) &&
        cmd.key.length <= 40 &&
        typeof cmd.requestId === 'string' &&
        /^[\w.-]{1,96}$/.test(cmd.requestId),
      'INVALID_RESOURCE',
    );
    const fingerprint = digest({ scope, cmd, adminId: request.adminId });
    const replay = await one(RESOURCE, { name: cmd.requestId }, tx);
    if (replay) {
      assert.equal(replay.fingerprint, fingerprint, 'REQUEST_CONFLICT');
      return { replay: replay.revision_no };
    }
    assert.equal(cmd.revision, current.revision, 'STALE_RESOURCE');
    const state = { ...current, items: { ...current.items } };
    const { key, op } = cmd;
    let next = null;
    if (op === 'reportAccess') {
      reports.change(state, scope, cmd, policy, target(scope, policy));
    } else {
      const item = (state.items[key] = structuredClone(current.items[key] ?? { key }));
      assert.ok(canUse(item, scope), 'RESOURCE_FORBIDDEN');
      if (op === 'publish') {
        if (scope === 'enterprise' && !item.enterprise) {
          assert.ok(
            !(policy.arrays ?? []).some(
              (a) => a.id === instance(key) || a.definition === definition(key),
            ) && !(key === 'payment' && policy.paymentExtension),
            'RESOURCE_CONFLICT',
          );
        }
        item[scope] = release(item, scope, cmd, policy);
      } else {
        const child = children[scope];
        assert.ok(child && item[scope] && cmd.target === target(scope, policy), 'INVALID_TARGET');
        const slot = child + 'Grant';
        const grant = item[slot];
        if (op === 'grant') {
          assert.ok(
            only(cmd, [...common, 'target', 'actions', 'extend']) &&
              distinct(cmd.actions) &&
              cmd.actions.length &&
              typeof cmd.extend === 'boolean',
            'INVALID_GRANT',
          );
          assert.ok(
            cmd.actions.every((a) => ceiling(item, scope).includes(a)) &&
              cmd.actions.includes(actionsFor(item)[0]),
            'GRANT_WIDENED',
          );
          assert.ok(
            !cmd.extend || scope === 'platform' || item.productGrant.extend,
            'GRANT_WIDENED',
          );
          assert.ok(
            cmd.extend || (!item[child]?.local.length && !item.enterprise?.local.length),
            'EXTENSION_IN_USE',
          );
          item[slot] = {
            target: cmd.target,
            active: true,
            actions: cmd.actions,
            extend: cmd.extend,
          };
        } else {
          assert.ok(
            op === 'revoke' && only(cmd, [...common, 'target']) && grant?.active,
            'INVALID_GRANT',
          );
          grant.active = false;
        }
      }
      next =
        item.enterprise && (scope === 'enterprise' || op !== 'publish')
          ? buildPolicy(item, policy)
          : null;
    }
    state.revision++;
    await db.insert(
      RESOURCE,
      {
        name: cmd.requestId,
        revision_no: state.revision,
        fingerprint,
        body: JSON.stringify(state),
        changed_at: clock().toISOString(),
        actor: request.adminId,
        scope_key: scope,
        resource_key: key,
        kind: op,
      },
      tx,
    );
    return { state, next };
  }
  return {
    resolveReports: (identity) => reports.resolve(current, identity),
    restore,
    catalog,
    prepare,
    protect,
    commit: (state) => {
      current = state;
    },
  };
}
