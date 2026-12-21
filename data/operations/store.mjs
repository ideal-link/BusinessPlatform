import assert from 'node:assert/strict';
import { only, factValues } from './facts.mjs';
import { createQueries } from './query.mjs';
import { identifier, instant } from '../organization.mjs';
import { ARRAY, ACTION, CHANGE } from './models.mjs';

function number(value) {
  assert.ok(
    typeof value === 'string' && /^[\p{L}\p{N}_-]{1,48}$/u.test(value),
    'INVALID_MATTER_NO',
  );
  return value;
}
function allowed(session, id) {
  const right = session.arrays.get(id);
  assert.ok(right, 'ARRAY_FORBIDDEN');
  return right;
}
function inScope(arrays, id) {
  if (id !== undefined) {
    assert.ok(arrays.has(id), 'ARRAY_FORBIDDEN');
    return id;
  }
  assert.ok(arrays.size, 'ARRAY_FORBIDDEN');
  return { $in: [...arrays.keys()] };
}
// Delimited stable IDs prevent a prefix for department A from matching AB.
// '/' sorts immediately before '0' in the binary collation used here.
function pathKey(ids) {
  assert.ok(Array.isArray(ids) && ids.length && ids.length <= 80, 'INVALID_PATH');
  return '/' + ids.map((id) => identifier(id)).join('/') + '/';
}
function departmentPath(info) {
  return pathKey(info.departments.map((d) => d.id));
}
function location(address) {
  return {
    org_array_id: address.array.id,
    owner_company: address.company.id,
    owner_department: address.departments.at(-1).id,
    owner_post: address.post.id,
    owner_address: JSON.stringify(address),
  };
}
const publicResult = (row) => ({
  arrayId: row.org_array_id,
  number: row.matter_no ?? null,
  version: row.sequence_no ?? null,
  state: row.state ?? null,
  eventId: row.name,
});
const activeFilter = {
  company: 'owner_company',
  ownerDepartment: 'owner_department',
  ownerPost: 'owner_post',
  operatorDepartment: 'operator_department',
  operatorPost: 'operator_post',
  user: 'operator_user',
  action: 'kind',
};
const order = (fields) => fields.map((field) => ({ field, order: 'asc' }));

export function createOperations({
  db,
  session,
  queued,
  transaction,
  find,
  one,
  options,
  clock,
  digest,
  tenant,
}) {
  // Historical addresses are discoverable only for instances still readable today.
  async function directory(actor, policyVersion) {
    const { identity, arrays } = session(actor);
    const version = policyVersion === undefined ? identity.policy : policyVersion;
    assert.ok(
      Number.isSafeInteger(version) && version > 0 && version <= identity.policy,
      'INVALID_POLICY_VERSION',
    );
    if (!arrays.size) return [];
    const result = [];
    let after;
    do {
      const rows = await find(
        ARRAY,
        {
          policy_version: version,
          org_array_id: inScope(arrays),
          ...(after ? { name: { $gt: after } } : {}),
        },
        options,
        { orderBy: order(['name']), limit: 100 },
      );
      for (const row of rows) {
        const grant = arrays.get(row.org_array_id),
          spec = JSON.parse(row.definition);
        const fields = Object.fromEntries(
          Object.entries(spec.fields).filter(([key]) => grant.read.includes(key)),
        );
        const active = version === identity.policy;
        if (!active && !grant.read.length) continue;
        result.push({
          address: JSON.parse(row.address),
          label: spec.label,
          independent: !!grant.model.independent,
          fields,
          writeFields: active
            ? Object.fromEntries(grant.write.map((k) => [k, spec.fields[k]]))
            : {},
          actions: active
            ? Object.fromEntries(
                grant.actions.map((k) => {
                  const rule = spec.actions[k];
                  return [k, { ...rule, write: rule.write.filter((u) => grant.write.includes(u)) }];
                }),
              )
            : {},
        });
      }
      after = rows.length === 100 ? rows.at(-1).name : null;
    } while (after);
    return result;
  }

  // This is the common write boundary. The optional projection never supplies
  // identity, policy, timestamps, or permissions. A bare action needs no number.
  async function append(tx, current, grant, cmd, fingerprint, now, address, changes, projection) {
    const { identity } = current;
    const { action, requestId } = cmd;
    const { before, state } = projection ?? {};
    const matter = projection
      ? { org_array_id: grant.id, matter_no: cmd.number }
      : { org_array_id: grant.id };
    const version = projection ? { sequence_no: projection.sequence_no } : {};
    const operator = {
      company: identity.company,
      departments: [...current.directory().ancestors].reverse().concat(identity.department),
      post: identity.post,
      user: identity.user,
      duty: grant.duty,
      appointment: current.reference('appointment')[0],
      policy: identity.policy,
    };
    const event = {
      ...matter,
      ...location(address),
      name: requestId,
      fingerprint,
      definition_key: grant.model.spec.key,
      ...version,
      ...(before ? { previous_event: before.last_event } : {}),
      kind: action,
      ...(state ? { state } : {}),
      happened_at: now,
      owner_path: departmentPath(address),
      operator_path: departmentPath(operator),
      operator_department: identity.department.id,
      operator_post: identity.post.id,
      operator_user: identity.user.id,
      operator_info: JSON.stringify(operator),
    };
    await db.insert(ACTION, event, tx);
    for (const [key, value] of Object.entries(changes)) {
      await db.insert(
        CHANGE,
        {
          ...matter,
          name: requestId + '/' + key,
          event_key: requestId,
          ...version,
          unit_key: key,
          delta: JSON.stringify({ before: before?.[key] ?? null, after: value }),
        },
        tx,
      );
    }
    return publicResult(event);
  }

  async function submit(actor, cmd, independent) {
    const keys = ['arrayId', 'requestId', 'action', 'values'];
    if (!independent) keys.push('number', 'expectedVersion');
    assert.ok(only(cmd, keys), 'INVALID_OPERATION');
    const current = session(actor);
    const grant = allowed(current, cmd.arrayId);
    const { identity } = current;
    const { spec, transition } = grant.model;
    assert.equal(!!grant.model.independent, independent, 'WRONG_RECORD_MODE');
    const { action, requestId, expectedVersion, values } = cmd;
    assert.ok(grant.actions.includes(action), 'ACTION_FORBIDDEN');
    identifier(requestId);
    if (!independent) {
      number(cmd.number);
      assert.ok(Number.isSafeInteger(expectedVersion) && expectedVersion >= 0, 'INVALID_VERSION');
    }
    const input = independent ? factValues(grant, action, values) : null;
    const fingerprint = digest({ user: identity.user.id, post: identity.post.id, cmd });
    return transaction(async (tx) => {
      const prior = await one(ACTION, { name: requestId }, tx);
      if (prior) {
        assert.equal(prior.fingerprint, fingerprint, 'REQUEST_CONFLICT');
        return publicResult(prior);
      }
      const now = clock().toISOString();
      if (independent)
        return append(tx, current, grant, cmd, fingerprint, now, grant.address, input);
      const matter = { org_array_id: grant.id, matter_no: cmd.number };
      const before = await one(spec.object, matter, tx);
      assert.equal(before?.sequence_no ?? 0, expectedVersion, 'STALE_MATTER');
      if (before) assert.ok(now >= before.last_at, 'CLOCK_REVERSED');
      const changes = transition(before, action, values, now);
      const address = before ? JSON.parse(before.owner_address) : grant.address;
      const state = spec.actions[action].to;
      const sequence_no = expectedVersion + 1;
      const projection = { ...changes, state, sequence_no, last_at: now, last_event: requestId };
      if (before) await db.update(spec.object, { id: before.id, ...projection }, tx);
      else
        await db.insert(
          spec.object,
          { name: grant.id + '/' + cmd.number, ...matter, ...location(address), ...projection },
          tx,
        );

      return append(tx, current, grant, cmd, fingerprint, now, address, changes, {
        before,
        state,
        sequence_no,
      });
    });
  }

  async function getMatter(actor, arrayId, matterNo, version) {
    const grant = allowed(session(actor), arrayId);
    assert.ok(!grant.model.independent, 'WRONG_RECORD_MODE');
    const matter = { org_array_id: arrayId, matter_no: number(matterNo) };
    const row = await one(grant.model.spec.object, matter, options);
    assert.ok(row, 'MATTER_NOT_FOUND');
    const address = JSON.parse(row.owner_address);
    let values;
    if (version === undefined) {
      values = Object.fromEntries(grant.read.map((k) => [k, row[k] ?? null]));
      return {
        arrayId,
        number: matterNo,
        version: row.sequence_no,
        state: row.state,
        eventId: row.last_event,
        address,
        values,
      };
    }
    assert.ok(
      Number.isSafeInteger(version) && version > 0 && version <= row.sequence_no,
      'INVALID_VERSION',
    );
    const snapshot = await one(ACTION, { ...matter, sequence_no: version }, options);
    assert.ok(snapshot, 'MISSING_EVENT');
    // Reconstruct each currently authorized unit from its last change, without
    // materializing all versions or relying on a historical role's permissions.
    values = {};
    for (const key of grant.read) {
      const change = await one(
        CHANGE,
        { ...matter, unit_key: key, sequence_no: { $lte: version } },
        options,
        { orderBy: [{ field: 'sequence_no', order: 'desc' }] },
      );
      values[key] = change ? JSON.parse(change.delta).after : null;
    }
    return { ...publicResult(snapshot), address, values };
  }

  async function events(actor, query = {}) {
    assert.ok(
      only(query, [
        'arrayId',
        'number',
        'eventId',
        'from',
        'until',
        'limit',
        'offset',
        'ownerPath',
        'operatorPath',
        ...Object.keys(activeFilter),
      ]),
      'INVALID_EVENT_QUERY',
    );
    const current = session(actor);
    const { limit = 30, offset = 0, from, until } = query;
    assert.ok(
      Number.isSafeInteger(limit) &&
        limit > 0 &&
        limit <= 100 &&
        Number.isSafeInteger(offset) &&
        offset >= 0,
      'INVALID_PAGE',
    );
    const readable = new Map([...current.arrays].filter(([, g]) => g.read.length));
    const where = { org_array_id: inScope(readable, query.arrayId) };
    if (query.eventId !== undefined) where.name = identifier(query.eventId);
    if (query.number !== undefined) where.matter_no = number(query.number);
    for (const [key, field] of Object.entries(activeFilter)) {
      if (query[key] !== undefined) where[field] = identifier(query[key]);
    }
    for (const [key, column] of [
      ['ownerPath', 'owner_path'],
      ['operatorPath', 'operator_path'],
    ]) {
      if (query[key] === undefined) continue;
      const prefix = pathKey(query[key]);
      where[column] = { $gte: prefix, $lt: prefix.slice(0, -1) + '0' };
    }
    const start = from === undefined ? -Infinity : instant(from),
      end = until === undefined ? Infinity : instant(until);
    assert.ok(start < end, 'INVALID_INTERVAL');
    if (from || until)
      where.happened_at = { ...(from ? { $gte: from } : {}), ...(until ? { $lt: until } : {}) };
    const rows = await find(ACTION, where, options, {
      orderBy: order(['happened_at', 'org_array_id', 'matter_no', 'sequence_no', 'name']),
      limit: limit + 1,
      offset,
    });
    const page = rows.slice(0, limit);
    const visible = new Map(
      page.map((row) => [row.name, { grant: allowed(current, row.org_array_id), changes: {} }]),
    );
    if (page.length) {
      const bound = page.reduce(
        (sum, r) => sum + Object.keys(visible.get(r.name).grant.model.spec.fields).length,
        0,
      );
      const deltas = await find(CHANGE, { event_key: { $in: [...visible.keys()] } }, options, {
        limit: bound,
      });
      for (const delta of deltas) {
        const { grant, changes } = visible.get(delta.event_key);
        if (grant.id === delta.org_array_id && grant.read.includes(delta.unit_key))
          changes[delta.unit_key] = JSON.parse(delta.delta);
      }
    }
    return {
      rows: page.map((row) => ({
        ...publicResult(row),
        action: row.kind,
        actionLabel: visible.get(row.name).grant.model.spec.actions[row.kind].label,
        previousEvent: row.previous_event ?? null,
        at: row.happened_at,
        address: JSON.parse(row.owner_address),
        operator: JSON.parse(row.operator_info),
        changes: visible.get(row.name).changes,
      })),
      next: rows.length > limit ? offset + limit : null,
    };
  }

  // Aggregate one current record per matter, never sum audit deltas or snapshots.
  async function totals(actor, arrayId) {
    const grant = allowed(session(actor), arrayId);
    const fields = ['requested_cents', 'approved_cents', 'paid_cents'];
    assert.ok(
      grant.model.spec.key === 'payment' &&
        ['currency', ...fields].every((k) => grant.read.includes(k)),
      'TOTALS_FORBIDDEN',
    );
    const result = {
      currency: 'CNY',
      count: 0,
      requested_cents: 0,
      approved_cents: 0,
      paid_cents: 0,
    };
    let after;
    do {
      const rows = await find(
        grant.model.spec.object,
        { org_array_id: arrayId, ...(after ? { matter_no: { $gt: after } } : {}) },
        options,
        { fields: ['matter_no', 'currency', ...fields], limit: 100, orderBy: order(['matter_no']) },
      );
      for (const row of rows) {
        assert.equal(row.currency, result.currency, 'CURRENCY_MISMATCH');
        result.count++;
        for (const key of fields) {
          result[key] += row[key] ?? 0;
          assert.ok(Number.isSafeInteger(result[key]), 'TOTAL_OVERFLOW');
        }
      }
      after = rows.length === 100 ? rows.at(-1).matter_no : null;
    } while (after);
    return result;
  }

  return {
    arrayDirectory: queued(directory),
    ...createQueries({ db, tenant, session, queued }),
    operate: queued((actor, cmd) => submit(actor, cmd, false)),
    recordFact: queued((actor, cmd) => submit(actor, cmd, true)),
    getMatter: queued(getMatter),
    listOperations: queued(events),
    paymentTotals: queued(totals),
  };
}
