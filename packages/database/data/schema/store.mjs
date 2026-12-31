import { randomUUID } from 'node:crypto';
import assert from 'node:assert/strict';
import { plain } from '../units.mjs';
import { registry, systemFields, validateValue } from './model.mjs';
import { capture } from './mapping.mjs';
import { scopedTransaction } from './transaction.mjs';
import { recordChanges } from './history.mjs';
import { reconcile } from './migrations.mjs';

export function validate(spec, values, mode) {
  assert.ok(plain(values), 'INVALID_MODEL_VALUES');
  const keys = Object.keys(values);
  if (mode === 'create')
    for (const [k, f] of Object.entries(spec.fields))
      assert.ok(f.required === false || Object.hasOwn(values, k), 'REQUIRED_MODEL_FIELD');
  if (mode === 'update') assert.ok(keys.length, 'EMPTY_MODEL_UPDATE');
  for (const key of keys) {
    const value = values[key];
    if (mode === 'where' && systemFields.includes(key) && key !== 'organization_id') {
      assert.ok(typeof value === 'string', 'INVALID_MODEL_FILTER');
      continue;
    }
    assert.ok(Object.hasOwn(spec.fields, key), 'UNKNOWN_MODEL_FIELD');
    validateValue(spec.fields[key], value);
  }
  return values;
}

export function repository(call) {
  return Object.freeze({
    create: (values) => call('create', { values }),
    list: (where, page) => call('list', { where, page }),
    update: (id, where, values) => call('update', { id, where, values }),
  });
}

// A capability binds a registered object identity and its on-disk module.
// No table names, SQL expressions or DDL flow through the request API.
export async function openModels(knex, schemas, tenant, session, clock, activePosts, digest) {
  const catalog = registry(schemas.models);
  await knex.transaction((tx) => reconcile(tx, catalog, tenant, schemas.mode));
  async function run(connection, actor, owner, model, op, input) {
    const spec = catalog.get(model);
    assert.ok(spec && owner === spec.owner, 'MODEL_FORBIDDEN');
    const access = session(actor);
    const { identity } = access;
    // History and model writes must share the caller's transaction, if present.
    const atomic = (work) => (connection === knex ? knex.transaction(work) : work(connection));
    const { table } = spec;
    const now = clock().toISOString();
    const row = { organization_id: tenant };
    if (op === 'create') {
      const values = validate(spec, input.values, 'create');
      const record = {
        ...Object.fromEntries(Object.keys(spec.fields).map((k) => [k, values[k] ?? null])),
        ...capture(spec, identity, values, true, activePosts),
        ...row,
        id: randomUUID(),
        created_by: identity.user.id,
        created_post: identity.post.id,
        created_at: now,
        updated_at: now,
      };
      if (!spec.reporting) await connection(table).insert(record);
      else
        await atomic(async (tx) => {
          await tx(table).insert(record);
          await recordChanges(tx, spec, access, null, record, digest);
        });
      return record;
    }
    const where = { ...validate(spec, input.where, 'where'), ...row };
    if (op === 'list') {
      const { limit = 30, offset = 0 } = input.page ?? {};
      assert.ok(
        Number.isSafeInteger(limit) &&
          limit > 0 &&
          limit <= 100 &&
          Number.isSafeInteger(offset) &&
          offset >= 0,
        'INVALID_PAGE',
      );
      return connection(table)
        .select([...systemFields, ...Object.keys(spec.fields)])
        .where(where)
        .orderBy('created_at', 'desc')
        .orderBy('id', 'desc')
        .limit(limit)
        .offset(offset);
    }
    assert.ok(
      op === 'update' && typeof input.id === 'string' && input.id,
      'INVALID_MODEL_OPERATION',
    );
    const changes = validate(spec, input.values, 'update');
    const captured = capture(spec, identity, changes, false, activePosts);
    for (const a of Object.values(spec.reporting?.arrays ?? {})) {
      if (a.at === 'created_at' || !Object.hasOwn(changes, a.at)) continue;
      assert.ok(
        changes[a.at] !== null &&
          where[a.at] === null &&
          (!a.subject || where[a.subject] === identity.user.id),
        'INVALID_MODEL_TRANSITION',
      );
      changes[a.at] = now;
    }
    const match = { ...where, id: input.id };
    const patch = { ...changes, ...captured, updated_at: now };
    if (!spec.reporting) return (await connection(table).where(match).update(patch)) === 1;
    return atomic(async (tx) => {
      const read = tx(table).where(match);
      if (tx.client.config.client === 'pg') read.forUpdate();
      const before = await read.first();
      if (!before) return false;
      if (Object.entries(changes).every(([k, v]) => before[k] === v)) return true;
      assert.equal(await tx(table).where(match).update(patch), 1, 'MODEL_WRITE_CONFLICT');
      await recordChanges(tx, spec, access, before, { ...before, ...patch }, digest);
      return true;
    });
  }
  return {
    operation: (...args) => run(knex, ...args),
    transaction(actor, owner, work) {
      session(actor);
      return knex.transaction((tx) =>
        scopedTransaction(
          (dispatch) => ({
            model: (model) =>
              repository((op, input) => {
                const values = structuredClone(input);
                return dispatch(async () => {
                  const result = await run(tx, actor, owner, model, op, values);
                  if (op === 'update') assert.ok(result, 'TRANSITION_REJECTED');
                  return result;
                });
              }),
          }),
          work,
        ),
      );
    },
  };
}
