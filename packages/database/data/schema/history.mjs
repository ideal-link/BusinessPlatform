import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { ACTION, CHANGE } from '../operations/models.mjs';
import { only } from '../operations/facts.mjs';
import { projection } from './reports.mjs';

// One physical write is one action. A public unit belongs to its logical array.
// Only its published representation is stored, never an entire module row.
function projected(row, u) {
  if (!row) return null;
  const value = row[u.column];
  return u.present ? Number(value != null) : value;
}

function changesFor(mapping, before, after) {
  const changes = [];
  for (const [prefix, a] of Object.entries(mapping.arrays)) {
    if (after[a.at] == null) continue;
    const initial = before?.[a.at] == null;
    for (const [key, u] of Object.entries(a.units)) {
      const prior = projected(initial ? null : before, u);
      const value = projected(after, u);
      if (!initial && prior === value) continue;
      changes.push({
        org_array_id: 'module:' + mapping.key + ':' + prefix,
        // A single action can publish the same alias in several arrays.
        unit_key: prefix + ':' + key,
        delta: JSON.stringify({ before: prior, after: value, initial }),
      });
    }
  }
  return changes;
}

export async function recordChanges(tx, spec, access, before, after, digest) {
  const m = spec.reporting;
  const changes = changesFor(m, before, after);
  if (!changes.length) return;
  // ':' is outside the ordinary organizational array namespace. The same
  // tenant/array/record/sequence unique index protects both kinds of history.
  const record = { organization_id: after.organization_id, matter_no: after.id };
  const group = 'module:' + m.key;
  const previous =
    before &&
    (await tx(ACTION)
      .where({ ...record, org_array_id: group })
      .orderBy('sequence_no', 'desc')
      .first('name', 'sequence_no', 'owner_address', 'owner_path'));
  const { company, department, post, user, policy } = access.identity;
  const departments = [...access.directory().ancestors].reverse().concat(department);
  const operator = {
    company,
    departments,
    post,
    user,
    policy,
    appointment: access.reference('appointment')[0],
  };
  const path = '/' + departments.map((d) => d.id).join('/') + '/';
  // If an existing record predates history capture, retain what we know.
  // Do not credit its original entry to the first person who edits it.
  const owner = previous
    ? JSON.parse(previous.owner_address)
    : {
        company,
        post: { id: after.created_post },
        array: { id: group, version: m.version },
        department: before ? null : department,
        policy: before ? null : policy,
      };
  const sequence = Number(previous?.sequence_no ?? 0) + 1;
  const id = randomUUID();
  const name = 'module/' + id;
  const version = spec.versions.at(-1);
  await tx(ACTION).insert({
    ...record,
    id,
    name,
    org_array_id: group,
    definition_key: spec.owner + '.' + spec.name,
    kind: before ? 'update' : 'create',
    sequence_no: sequence,
    previous_event: previous?.name ?? null,
    happened_at: after.updated_at,
    owner_company: owner.company.id,
    owner_department: owner.department?.id ?? null,
    owner_post: owner.post.id,
    owner_address: JSON.stringify(owner),
    owner_path: previous?.owner_path ?? (before ? null : path),
    operator_path: path,
    operator_department: department.id,
    operator_post: post.id,
    operator_user: user.id,
    operator_info: JSON.stringify({ ...operator, modelVersion: version.version }),
    fingerprint: digest({
      ...record,
      group,
      sequence,
      model: version.digest,
      operator,
      at: after.updated_at,
      changes,
    }),
  });
  // Bound statement size also for SQLite models with many projection aliases.
  for (let i = 0; i < changes.length; i += 80) {
    await tx(CHANGE).insert(
      changes.slice(i, i + 80).map((delta, j) => ({
        ...record,
        ...delta,
        id: randomUUID(),
        name: name + '/' + (i + j),
        sequence_no: sequence,
        event_key: name,
      })),
    );
  }
}

// Resolve permissions on every call, including subsequent pages. Scope follows
// the recorded array address, not the editor's current organization.
export async function moduleHistory(knex, access, tenant, query) {
  assert.ok(only(query, ['arrayId', 'recordId', 'offset', 'limit']), 'INVALID_HISTORY_QUERY');
  const { arrayId, recordId, offset = 0, limit = 30 } = query;
  assert.ok(
    typeof recordId === 'string' && recordId && recordId.length <= 128,
    'INVALID_RECORD_ID',
  );
  assert.ok(
    Number.isSafeInteger(limit) &&
      limit >= 1 &&
      limit <= 100 &&
      Number.isSafeInteger(offset) &&
      offset >= 0,
    'INVALID_PAGE',
  );
  const binding = access.reports.get(arrayId);
  assert.ok(binding, 'ARRAY_FORBIDDEN');
  const { table, filters, params } = projection(
    binding,
    tenant,
    knex.client.config.client === 'pg',
    true,
  );
  const visible = await knex({ r: table })
    .whereRaw(filters.join(' AND '), params)
    .where('r.id', recordId)
    .first('r.id');
  assert.ok(visible, 'RECORD_NOT_FOUND');
  const record = { organization_id: tenant, matter_no: recordId };
  const selected = knex(CHANGE)
    .select('event_key')
    .where({ ...record, org_array_id: arrayId })
    .whereRaw('event_key = e.name');
  const events = await knex({ e: ACTION })
    .where({ ...record, org_array_id: 'module:' + binding.spec.reporting.key })
    .whereExists(selected)
    .orderBy('sequence_no', 'asc')
    .limit(limit + 1)
    .offset(offset)
    .select('name', 'sequence_no', 'kind', 'happened_at', 'operator_info');
  const page = events.slice(0, limit);
  const byId = new Map(page.map((e) => [e.name, {}]));
  if (page.length) {
    const deltas = await knex(CHANGE)
      .where({ ...record, org_array_id: arrayId })
      .whereIn('event_key', [...byId.keys()])
      .select('event_key', 'unit_key', 'delta');
    for (const row of deltas) {
      const key = row.unit_key.slice(binding.prefix.length + 1);
      if (!Object.hasOwn(binding.a.units, key)) continue;
      byId.get(row.event_key)[key] = JSON.parse(row.delta);
    }
  }
  const ref = ({ id, name }) => ({ id, name });
  return {
    rows: page.map((e) => {
      const info = JSON.parse(e.operator_info);
      // Mixed projections (e.g. personal messages) have no grant for identities.
      const operator =
        binding.spec.classification === 'business'
          ? {
              user: ref(info.user),
              post: ref(info.post),
              department: ref(info.departments.at(-1)),
              company: ref(info.company),
              policy: info.policy,
            }
          : null;
      return {
        eventId: e.name,
        version: Number(e.sequence_no),
        action: e.kind,
        at: e.happened_at,
        modelVersion: info.modelVersion,
        operator,
        changes: byId.get(e.name),
      };
    }),
    next: events.length > limit ? offset + limit : null,
  };
}
