import assert from 'node:assert/strict';
import { isDeepStrictEqual } from 'node:util';
import { createHash, randomUUID } from 'node:crypto';
import { defineModel, field, ownerParts, registry } from '../schema/model.mjs';
import { outsideTransaction, scopedTransaction } from '../schema/transaction.mjs';
import { validate } from '../schema/store.mjs';
import { plain } from '../units.mjs';
import { storage } from './storage.mjs';

// Infrastructure only. Applications and tasks belong to the calling module.
const receipt = defineModel({
  name: 'tenant_receipt',
  classification: {
    kind: 'private',
    reason: 'Provisioning idempotency and unique tenant ownership, never reportable.',
  },
  versions: [
    {
      version: 1,
      add: {
        command_key: field.text(),
        fingerprint: field.text(),
        tenant_key: field.text(),
        company_key: field.text(),
        subject_key: field.text(),
      },
      indexes: ['command_key', 'tenant_key', 'company_key', 'subject_key'].map((key) => ({
        fields: [key],
        unique: true,
      })),
    },
  ],
});
// Idempotent model-only transactions do not need a tenant reservation.
const journal = defineModel({
  name: 'transaction_receipt',
  classification: {
    kind: 'private',
    reason: 'Replay the result of a committed server transaction.',
  },
  versions: [
    {
      version: 1,
      add: {
        command_key: field.text(),
        fingerprint: field.text(),
        result_json: field.text({ max: 65535 }),
      },
      indexes: [{ fields: ['command_key'], unique: true }],
    },
  ],
});
const internal = [receipt, journal].map((model) => ({ owner: 'platform.provisioning', model }));
const key = (value) => typeof value === 'string' && /^[A-Za-z0-9_.:-]{1,128}$/.test(value);
const canonical = (value) =>
  Array.isArray(value)
    ? value.map(canonical)
    : plain(value)
      ? Object.fromEntries(
          Object.keys(value)
            .sort()
            .map((k) => [k, canonical(value[k])]),
        )
      : value;
const hash = (value) =>
  createHash('sha256')
    .update(JSON.stringify(canonical(value)))
    .digest('hex');
function json(value) {
  const encoded = JSON.stringify(value);
  assert.ok(encoded && isDeepStrictEqual(value, JSON.parse(encoded)), 'TRANSACTION_JSON_REQUIRED');
  return encoded;
}

function request(owner, accountId, grant, { requestId, input }) {
  assert.ok(key(requestId) && plain(input), 'INVALID_REQUEST');
  const snapshot = JSON.parse(json(input));
  return {
    input: snapshot,
    command_key: hash([owner, requestId]),
    fingerprint: hash([accountId, grant, snapshot]),
  };
}

const quote = (name) => '"' + name.replaceAll('"', '""') + '"';

async function insert(query, spec, tenant, actor, values) {
  const now = new Date().toISOString();
  const row = {
    id: randomUUID(),
    organization_id: tenant,
    created_by: actor,
    created_post: '',
    created_at: now,
    updated_at: now,
    ...values,
  };
  const columns = Object.keys(row);
  await query(
    'INSERT INTO ' +
      quote(spec.table) +
      ' (' +
      columns.map(quote).join(',') +
      ') VALUES (' +
      columns.map(() => '?').join(',') +
      ')',
    Object.values(row),
  );
  return row.id;
}

export async function openTenantRegistry({
  tenant,
  directory,
  postgresUrl,
  models,
  tenantModels = [],
  mode = 'verify',
}) {
  assert.ok(mode === 'apply' || mode === 'verify', 'INVALID_SCHEMA_MODE');
  const target = { tenant, directory, postgresUrl };
  const registrations = [...internal, ...models];
  const specs = registry(registrations);
  const reservations = specs.get(receipt);
  const results = specs.get(journal);
  const inputs = new Map();
  for (const { model, principal, expiresAt } of models) {
    const spec = specs.get(model);
    assert.ok(model.classification?.kind === 'private', 'PRIVATE_MODEL_REQUIRED');
    const identity = spec.fields[principal];
    assert.ok(
      typeof principal === 'string' && identity?.type === 'text' && identity.required !== false,
      'PRINCIPAL_REQUIRED',
    );
    if (expiresAt !== undefined)
      assert.ok(
        typeof expiresAt === 'string' &&
          spec.fields[expiresAt]?.type === 'datetime' &&
          spec.fields[expiresAt].required !== false,
        'INVALID_EXPIRY',
      );
    inputs.set(model, { ...spec, principal, expiresAt });
  }
  const initial = structuredClone(tenantModels);
  registry(initial);
  const store = await storage(target, registrations, mode);
  let tail = Promise.resolve(),
    closing;
  function execute(fn) {
    outsideTransaction();
    assert.ok(!closing, 'REGISTRY_CLOSED');
    const task = tail.then(() => store.transact(fn));
    tail = task.catch(() => {});
    return task;
  }
  function bind({ owner, accountId, tenantGrant }) {
    // Only the trusted host supplies a grant. Business code cannot redirect
    // creation to another tenant, even by changing its transaction input.
    let grant;
    if (tenantGrant !== undefined) {
      ownerParts(owner);
      const { tenant: destination, companyId, subjectKey } = tenantGrant;
      assert.ok(
        typeof destination === 'string' &&
          /^[a-z][a-z0-9_-]{0,39}$/.test(destination) &&
          destination !== tenant &&
          key(companyId) &&
          key(subjectKey),
        'INVALID_TENANT_GRANT',
      );
      grant = Object.freeze({ tenant: destination, companyId, subjectKey });
    }
    assert.ok(
      key(accountId) && (grant || [...inputs.values()].some((s) => s.owner === owner)),
      'MODEL_FORBIDDEN',
    );
    function resolve(model) {
      const spec = inputs.get(model);
      assert.ok(spec && spec.owner === owner, 'MODEL_FORBIDDEN');
      return spec;
    }
    async function read(query, spec, id) {
      const [row] = await query(
        'SELECT * FROM ' +
          quote(spec.table) +
          ' WHERE organization_id=? AND id=? AND ' +
          quote(spec.principal) +
          '=?',
        [tenant, id, accountId],
      );
      assert.ok(row, 'ROW_UNAVAILABLE');
      return { ...row };
    }
    function transition(spec, id, where, values) {
      assert.ok(key(id) && plain(where) && Object.keys(where).length, 'PRECONDITION_REQUIRED');
      validate(spec, where, 'where');
      validate(spec, values, 'update');
      assert.ok(!Object.hasOwn(values, spec.principal), 'IMMUTABLE_PRINCIPAL');
      if (spec.expiresAt) assert.ok(!Object.hasOwn(values, spec.expiresAt), 'IMMUTABLE_EXPIRY');
      return { spec, id, where, values };
    }
    async function apply(query, { spec, id, where, values }, observe) {
      const entries = Object.entries({ ...values, updated_at: new Date().toISOString() });
      const conditions = ['organization_id=?', 'id=?', quote(spec.principal) + '=?'];
      const args = [...entries.map(([, v]) => v), tenant, id, accountId];
      for (const [k, v] of Object.entries(where)) {
        conditions.push(quote(k) + (v === null ? ' IS NULL' : '=?'));
        if (v !== null) args.push(v);
      }
      const rows = await query(
        'UPDATE ' +
          quote(spec.table) +
          ' SET ' +
          entries.map(([k]) => quote(k) + '=?').join(',') +
          ' WHERE ' +
          conditions.join(' AND ') +
          ' RETURNING ' +
          (spec.expiresAt ? quote(spec.expiresAt) : 'id'),
        args,
      );
      assert.equal(rows.length, 1, 'TRANSITION_REJECTED');
      observe(spec, rows[0]);
    }
    function repository(model, run, observe) {
      return Object.freeze({
        create(values) {
          const copy = structuredClone(values);
          return run((query) => {
            const spec = resolve(model);
            validate(spec, copy, 'create');
            assert.ok(key(copy[spec.principal]), 'INVALID_PRINCIPAL');
            return insert(query, spec, tenant, accountId, copy);
          });
        },
        get(id) {
          return run(async (query) => {
            const spec = resolve(model);
            assert.ok(key(id), 'INVALID_ID');
            const row = await read(query, spec, id);
            observe(spec, row);
            return row;
          });
        },
        update(id, where, values) {
          const filter = structuredClone(where),
            changes = structuredClone(values);
          return run((query) =>
            apply(query, transition(resolve(model), id, filter, changes), observe),
          );
        },
      });
    }

    async function run({ query, bootstrap }, cmd, work) {
      if (cmd) {
        const [prior] = await query(
          'SELECT fingerprint,result_json FROM ' +
            quote(results.table) +
            ' WHERE organization_id=? AND command_key=?',
          [tenant, cmd.command_key],
        );
        if (prior) {
          assert.ok(prior.fingerprint === cmd.fingerprint, 'REQUEST_CONFLICT');
          return JSON.parse(prior.result_json).value;
        }
      }
      let reserved = false,
        initialized = false,
        expires = Infinity;
      function observe(spec, row) {
        if (spec.expiresAt) expires = Math.min(expires, Date.parse(row[spec.expiresAt]));
      }
      function checkExpiry() {
        assert.ok(expires > Date.now(), 'TRANSACTION_EXPIRED');
      }
      // All steps share one queue, including those run before createTenant.
      const value = await scopedTransaction(
        (dispatch) => ({
          model: (model) => repository(model, (op) => dispatch(() => op(query)), observe),
          createTenant: () =>
            dispatch(async () => {
              assert.ok(grant, 'TENANT_CREATION_FORBIDDEN');
              assert.ok(cmd, 'REQUEST_REQUIRED');
              assert.ok(!reserved, 'TENANT_ALREADY_RESERVED');
              checkExpiry();
              const { tenant: destination, companyId, subjectKey } = grant;
              const subject = hash(subjectKey);
              const existing = await query(
                'SELECT 1 FROM ' +
                  quote(reservations.table) +
                  ' WHERE tenant_key=? OR company_key=? OR subject_key=? OR command_key=?',
                [destination, companyId, subject, cmd.command_key],
              );
              assert.equal(existing.length, 0, 'TENANT_CONFLICT');
              await insert(query, reservations, tenant, accountId, {
                command_key: cmd.command_key,
                fingerprint: cmd.fingerprint,
                tenant_key: destination,
                company_key: companyId,
                subject_key: subject,
              });
              reserved = true;
              return Object.freeze({
                tenant: destination,
                companyId,
                initOrganization(organization) {
                  const policy = structuredClone(organization);
                  return dispatch(async () => {
                    assert.ok(!initialized, 'ORGANIZATION_ALREADY_INITIALIZED');
                    assert.ok(
                      policy?.version === 1 && policy.company?.id === companyId,
                      'INVALID_ORGANIZATION',
                    );
                    checkExpiry();
                    await bootstrap({ tenant: destination, organization: policy, models: initial });
                    initialized = true;
                  });
                },
              });
            }),
        }),
        (tx) => work(tx, cmd?.input),
      );
      assert.ok(!reserved || initialized, 'ORGANIZATION_REQUIRED');
      if (!cmd) return value;
      const result = json(value === undefined ? {} : { value });
      assert.ok(result.length <= 65535, 'TRANSACTION_RESULT_TOO_LARGE');
      await insert(query, results, tenant, accountId, {
        command_key: cmd.command_key,
        fingerprint: cmd.fingerprint,
        result_json: result,
      });
      if (reserved) checkExpiry();
      return JSON.parse(result).value;
    }

    return Object.freeze({
      model: (model) =>
        repository(
          model,
          (op) => execute(({ query }) => op(query)),
          () => {},
        ),
      transaction(options, work) {
        if (typeof options === 'function') return execute((conn) => run(conn, undefined, options));
        const cmd = request(owner, accountId, grant, options);
        return execute((conn) => run(conn, cmd, work));
      },
    });
  }
  return Object.freeze({
    bind,
    close() {
      outsideTransaction();
      return (closing ??= tail.then(() => store.close()));
    },
  });
}
