import assert from 'node:assert/strict';
import { plain } from '../units.mjs';
import { only, factValues } from './facts.mjs';
import { rowsFor, isPostgres } from './sql.mjs';
import { createQueries } from './query.mjs';
import { identifier, instant } from '../organization.mjs';
import { nextState, checkValues } from './workflow.mjs';
import { payment } from './payment.mjs';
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
  journal,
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
    const scope = version === identity.policy ? arrays : new Map();
    if (version !== identity.policy) {
      const release = await one('gwy_org_policy', { version_no: version }, options);
      assert.ok(release, 'MISSING_POLICY_HISTORY');
      for (const a of JSON.parse(release.body).arrays ?? [])
        if (arrays.has(a.id)) scope.set(a.id, arrays.get(a.id));
    }
    // Resolve only releases actually present in this policy, including gaps.
    const selected = await releaseBatch([...scope.keys()].map((id) => [id, version]));
    for (const [id, grant] of [...scope].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
      const row = selected.get(id + '/' + version);
      const spec = JSON.parse(row.definition);
      const fields = Object.fromEntries(
        Object.entries(spec.fields).filter(([key]) => grant.read.includes(key)),
      );
      const active = version === identity.policy;
      if (!active && !grant.read.length) continue;
      result.push({
        address: { ...JSON.parse(row.address), policy: version },
        label: spec.label,
        independent: !!grant.model.independent,
        fields,
        writeFields: active ? Object.fromEntries(grant.write.map((k) => [k, spec.fields[k]])) : {},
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
    return result;
  }

  // One row per definition/address change, including older releases without this unit.
  // The historical label never confers permission to read the field today.
  async function unitHistory(actor, arrayId, key, beforePolicy) {
    const current = session(actor);
    const grant = allowed(current, arrayId);
    assert.ok(grant.read.includes(key), 'UNIT_READ_FORBIDDEN');
    const where = { org_array_id: arrayId };
    if (beforePolicy !== undefined) {
      assert.ok(Number.isSafeInteger(beforePolicy) && beforePolicy > 0, 'INVALID_POLICY_VERSION');
      where.policy_version = { $lt: beforePolicy };
    }
    const records = await find(ARRAY, where, options, {
      orderBy: [{ field: 'policy_version', order: 'desc' }],
      limit: 51,
    });
    const rows = records.slice(0, 50).map((row) => {
      const spec = JSON.parse(row.definition);
      return {
        policyVersion: row.policy_version,
        definition: spec.key,
        definitionVersion: spec.version,
        key,
        field: spec.fields[key] ?? null,
        requiredFor: Object.entries(spec.actions)
          .filter(
            ([, rule]) =>
              rule.required?.includes(key) ||
              (spec.key === 'payment' &&
                Object.hasOwn(payment.fields, key) &&
                rule.write.includes(key) &&
                !rule.partial),
          )
          .map(([action]) => action),
      };
    });
    return { rows, next: records.length > 50 ? rows.at(-1).policyVersion : null };
  }

  async function releaseAt(id, version, tx) {
    const row = await one(ARRAY, { org_array_id: id, policy_version: { $lte: version } }, tx, {
      orderBy: [{ field: 'policy_version', order: 'desc' }],
    });
    assert.ok(row, 'MISSING_DEFINITION');
    return row;
  }
  // Look up the last effective release per address using the tenant/array/version
  // index. One read for the page even if many policy versions share one release.
  async function releaseBatch(pairs) {
    const rows = await rowsFor(
      db,
      isPostgres(db)
        ? `
     SELECT (j.value->>0) || '/' || (j.value->>1) AS addr, a.definition, a.address
     FROM jsonb_array_elements(?::jsonb) j JOIN LATERAL (
       SELECT definition,address FROM ${ARRAY}
       WHERE organization_id=? AND org_array_id=(j.value->>0)
         AND policy_version<=(j.value->>1)::bigint
       ORDER BY policy_version DESC LIMIT 1
     ) a ON true`
        : `
     SELECT json_extract(j.value,'$[0]') || '/' || json_extract(j.value,'$[1]') AS addr,
            a.definition,a.address
     FROM json_each(?) j JOIN ${ARRAY} a ON a.organization_id=? AND a.org_array_id=json_extract(j.value,'$[0]')
       AND a.policy_version=(SELECT MAX(b.policy_version) FROM ${ARRAY} b
         WHERE b.organization_id=a.organization_id AND b.org_array_id=a.org_array_id
           AND b.policy_version<=json_extract(j.value,'$[1]'))`,
      [JSON.stringify(pairs), tenant],
    );
    assert.equal(rows.length, pairs.length, 'MISSING_DEFINITION');
    return new Map(rows.map((row) => [row.addr, row]));
  }
  async function definitionsAt(addresses, tx) {
    if (tx !== options) {
      const a = addresses[0];
      return new Map([
        [
          a.array.id + '/' + a.policy,
          JSON.parse((await releaseAt(a.array.id, a.policy, tx)).definition),
        ],
      ]);
    }
    const pairs = new Map(
      addresses.map((a) => [a.array.id + '/' + a.policy, [a.array.id, a.policy]]),
    );
    if (!pairs.size) return new Map();
    const rows = await releaseBatch([...pairs.values()]);
    return new Map([...rows].map(([id, r]) => [id, JSON.parse(r.definition)]));
  }

  // This is the common write boundary. The optional projection never supplies
  // identity, policy, timestamps, or permissions. A bare action needs no number.
  async function append(
    tx,
    request,
    current,
    grant,
    cmd,
    fingerprint,
    now,
    address,
    changes,
    projection,
  ) {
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
          delta: JSON.stringify({
            before: (projection?.priorValues ?? before)?.[key] ?? null,
            after: value,
          }),
        },
        tx,
      );
    }
    await journal.append(
      tx,
      identity.company.id,
      { userId: identity.user.id, postId: identity.post.id },
      request,
      projection ? 'matter.operated' : 'fact.recorded',
      identity.policy,
      requestId,
      {
        arrayId: grant.id,
        action,
        definitionVersion: address.array.version,
        fields: Object.keys(changes),
        ...(projection ? { version: projection.sequence_no } : {}),
      },
    );
    return publicResult(event);
  }

  const latest = { orderBy: [{ field: 'sequence_no', order: 'desc' }] };
  async function head(spec, matter, tx) {
    if (spec.object) return one(spec.object, matter, tx);
    const row = await one(ACTION, matter, tx, latest);
    return (
      row && {
        state: row.state,
        sequence_no: row.sequence_no,
        last_at: row.happened_at,
        last_event: row.name,
        owner_address: row.owner_address,
      }
    );
  }

  // A configured workflow is acyclic. Each action can change each unit
  // at most once, so this bounded read replaces one round trip per field.
  async function latestValues(matter, keys, version, tx) {
    const values = Object.fromEntries(keys.map((k) => [k, null]));
    if (!keys.length || !version) return values;
    const rows = await find(
      CHANGE,
      { ...matter, unit_key: { $in: keys }, sequence_no: { $lte: version } },
      tx,
      {
        ...latest,
        limit: keys.length * version,
      },
    );
    for (const row of rows) values[row.unit_key] ??= JSON.parse(row.delta).after;
    return values;
  }

  async function unitAt(matter, key, version, tx) {
    const change = await one(
      CHANGE,
      { ...matter, unit_key: key, sequence_no: { $lte: version } },
      tx,
      latest,
    );
    return change ? JSON.parse(change.delta).after : null;
  }

  async function submit(actor, cmd, independent, request) {
    const keys = ['arrayId', 'requestId', 'action', 'values', 'definitionVersion'];
    if (!independent) keys.push('number', 'expectedVersion');
    assert.ok(only(cmd, keys), 'INVALID_OPERATION');
    const current = session(actor);
    const grant = allowed(current, cmd.arrayId);
    const { identity } = current;
    const { spec, transition, columns } = grant.model;
    assert.equal(!!grant.model.independent, independent, 'WRONG_RECORD_MODE');
    const { action, requestId, expectedVersion, values } = cmd;
    assert.ok(grant.actions.includes(action), 'ACTION_FORBIDDEN');
    identifier(requestId);
    if (!independent) {
      number(cmd.number);
      assert.ok(Number.isSafeInteger(expectedVersion) && expectedVersion >= 0, 'INVALID_VERSION');
    }
    // Check current field grants before idempotency. Old receipts cannot restore revoked access.
    assert.ok(plain(values), 'INVALID_UNITS');
    for (const key of Object.keys(values))
      assert.ok(
        grant.write.includes(key) && spec.actions[action].write.includes(key),
        'UNIT_WRITE_FORBIDDEN',
      );
    function checkVersion(version) {
      // V1 clients can omit the version. New forms must pin the displayed release.
      assert.equal(
        cmd.definitionVersion === undefined ? 1 : cmd.definitionVersion,
        version,
        'STALE_DEFINITION',
      );
    }
    let visible;
    for (const [k, value] of Object.entries(values)) {
      const target = spec.fields[k].target;
      if (target) {
        visible ??= current.baseArrays();
        const source = visible.find((a) => a.key === target);
        assert.ok(
          source?.fields.id && source.fields.name && source.rows.some((r) => r.id === value),
          'REFERENCE_FORBIDDEN',
        );
      }
    }
    const fingerprint = digest({ user: identity.user.id, post: identity.post.id, cmd });
    return transaction(async (tx) => {
      const prior = await one(ACTION, { name: requestId }, tx);
      if (prior) {
        assert.equal(prior.fingerprint, fingerprint, 'REQUEST_CONFLICT');
        return publicResult(prior);
      }
      const now = clock().toISOString();
      if (independent) {
        checkVersion(spec.version);
        return append(
          tx,
          request,
          current,
          grant,
          cmd,
          fingerprint,
          now,
          grant.address,
          factValues(grant, action, values),
        );
      }
      const matter = { org_array_id: grant.id, matter_no: cmd.number };
      const before = await head(spec, matter, tx);
      assert.equal(before?.sequence_no ?? 0, expectedVersion, 'STALE_MATTER');
      if (before) assert.ok(now >= before.last_at, 'CLOCK_REVERSED');
      const address = before ? JSON.parse(before.owner_address) : grant.address;
      checkVersion(address.array.version);
      const pinned =
        before && address.array.version !== spec.version
          ? (await definitionsAt([address], tx)).get(grant.id + '/' + address.policy)
          : spec;
      const state = nextState(pinned, action, before);
      const rule = pinned.actions[action];
      assert.ok(only(values, rule.write), 'INVALID_UNITS');
      const sequence_no = expectedVersion + 1;
      const core = {},
        extra = {};
      for (const [key, value] of Object.entries(values)) {
        if (columns && Object.hasOwn(columns, key)) core[key] = value;
        else extra[key] = value;
      }
      if (!spec.object && !before) assert.ok(Object.keys(values).length, 'EMPTY_FACT');
      const native = transition?.(before, action, core, now) ?? {};
      const changes = {
        ...native,
        ...factValues({ ...grant, model: { spec: pinned } }, action, extra, true),
      };
      let priorValues;
      if (spec.object) {
        // Only a trusted built-in can have a projection. Configuration never supplies table names.
        const projection = { ...native, state, sequence_no, last_at: now, last_event: requestId };
        if (before) await db.update(spec.object, { id: before.id, ...projection }, tx);
        else
          await db.insert(
            spec.object,
            { name: grant.id + '/' + cmd.number, ...matter, ...location(address), ...projection },
            tx,
          );
      } else {
        const keys = new Set([...Object.keys(changes), ...(rule.checks ?? []).map((c) => c.right)]);
        priorValues = await latestValues(matter, [...keys], expectedVersion, tx);
        for (const key of Object.keys(changes))
          if (priorValues[key] === changes[key]) delete changes[key];
        checkValues(rule.checks, priorValues, changes);
      }

      return append(tx, request, current, grant, cmd, fingerprint, now, address, changes, {
        before,
        priorValues,
        state,
        sequence_no,
      });
    });
  }

  async function getMatter(actor, arrayId, matterNo, version) {
    const grant = allowed(session(actor), arrayId);
    assert.ok(!grant.model.independent, 'WRONG_RECORD_MODE');
    assert.ok(grant.read.length, 'ARRAY_FORBIDDEN');
    const matter = { org_array_id: arrayId, matter_no: number(matterNo) };
    const row = await head(grant.model.spec, matter, options);
    assert.ok(row, 'MATTER_NOT_FOUND');
    const address = JSON.parse(row.owner_address);
    const values = {};
    if (version === undefined && grant.model.columns) {
      for (const k of grant.read) {
        if (Object.hasOwn(grant.model.columns, k)) values[k] = row[k] ?? null;
        else {
          const change = await one(CHANGE, { ...matter, unit_key: k }, options);
          values[k] = change ? JSON.parse(change.delta).after : null;
        }
      }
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
    if (version === undefined) version = row.sequence_no;
    assert.ok(
      Number.isSafeInteger(version) && version > 0 && version <= row.sequence_no,
      'INVALID_VERSION',
    );
    const snapshot = await one(ACTION, { ...matter, sequence_no: version }, options);
    assert.ok(snapshot, 'MISSING_EVENT');
    if (!grant.model.columns) {
      return {
        ...publicResult(snapshot),
        address,
        values: await latestValues(matter, grant.read, version, options),
      };
    }
    // Reconstruct each currently authorized unit from its last change, without
    // materializing all versions or relying on a historical role's permissions.
    for (const key of grant.read) {
      values[key] = await unitAt(matter, key, version, options);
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
    const addresses = page.map((row) => JSON.parse(row.owner_address));
    const releases = await definitionsAt(addresses, options);
    const visible = new Map(
      page.map((row, i) => [
        row.name,
        {
          grant: allowed(current, row.org_array_id),
          changes: {},
          spec: releases.get(row.org_array_id + '/' + addresses[i].policy),
        },
      ]),
    );
    if (page.length) {
      const bound = page.reduce(
        (sum, r) => sum + Object.keys(visible.get(r.name).spec.fields).length,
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
        actionLabel: visible.get(row.name).spec.actions[row.kind].label,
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
    const [summary] = await rowsFor(
      db,
      `SELECT COUNT(*) AS count,
        COUNT(CASE WHEN currency='CNY' THEN 1 END) AS cny_count,
        COALESCE(SUM(requested_cents),0) AS requested_cents,
        COALESCE(SUM(approved_cents),0) AS approved_cents,
        COALESCE(SUM(paid_cents),0) AS paid_cents
       FROM gwy_payment WHERE organization_id=? AND org_array_id=?`,
      [tenant, arrayId],
    );
    const { cny_count, ...result } = summary;
    assert.equal(result.count, cny_count, 'CURRENCY_MISMATCH');
    assert.ok(
      fields.every((key) => Number.isSafeInteger(result[key])),
      'TOTAL_OVERFLOW',
    );
    return { currency: 'CNY', ...result };
  }

  return {
    catalog: queued(async (actor) => {
      const business = (await directory(actor)).map((a) => ({
        kind: 'business',
        ...(!a.independent ? { matter: true } : {}),
        id: a.address.array.id,
        label: a.address.array.name,
        fields: a.fields,
        writeFields: a.writeFields,
        actions: a.actions,
        version: a.address.array.version,
      }));
      const base = session(actor)
        .baseArrays()
        .map((a) => ({
          kind: 'base',
          id: 'base:' + a.key,
          label: a.label,
          fields: a.fields,
          writeFields: {},
          actions: {},
          version: a.policy,
          scope: a.scope,
        }));
      const modules = [...session(actor).reports.values()].map((x) => structuredClone(x.entry));
      return [...business, ...base, ...modules];
    }),
    arrayDirectory: queued(directory),
    unitHistory: queued(unitHistory),
    ...createQueries({ db, tenant, session, queued }),
    operate: queued((actor, cmd, request) => submit(actor, cmd, false, request)),
    recordFact: queued((actor, cmd, request) => submit(actor, cmd, true, request)),
    getMatter: queued(getMatter),
    listOperations: queued(events),
    paymentTotals: queued(totals),
  };
}
