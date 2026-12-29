import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { defineModel, field, registry } from '../schema/model.mjs';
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
const registration = { owner: 'platform.provisioning', model: receipt };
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
  const registrations = [registration, ...models];
  const specs = registry(registrations);
  const log = specs.get(receipt);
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
  function bind({ owner, accountId }) {
    assert.ok(
      key(accountId) && [...inputs.values()].some((s) => s.owner === owner),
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
    function transition({ model, id, where, values }) {
      const spec = resolve(model);
      where = structuredClone(where);
      values = structuredClone(values);
      assert.ok(key(id) && plain(where) && Object.keys(where).length, 'PRECONDITION_REQUIRED');
      validate(spec, where, 'where');
      validate(spec, values, 'update');
      assert.ok(!Object.hasOwn(values, spec.principal), 'IMMUTABLE_PRINCIPAL');
      if (spec.expiresAt) assert.ok(!Object.hasOwn(values, spec.expiresAt), 'IMMUTABLE_EXPIRY');
      return { spec, id, where, values };
    }
    async function apply(query, { spec, id, where, values }, checkExpiry) {
      const entries = Object.entries({ ...values, updated_at: new Date().toISOString() });
      const conditions = ['organization_id=?', 'id=?', quote(spec.principal) + '=?'];
      const args = [...entries.map(([, v]) => v), tenant, id, accountId];
      for (const [k, v] of Object.entries(where)) {
        conditions.push(quote(k) + (v === null ? ' IS NULL' : '=?'));
        if (v !== null) args.push(v);
      }
      if (checkExpiry && spec.expiresAt) {
        conditions.push(quote(spec.expiresAt) + '>?');
        args.push(new Date().toISOString());
      }
      const rows = await query(
        'UPDATE ' +
          quote(spec.table) +
          ' SET ' +
          entries.map(([k]) => quote(k) + '=?').join(',') +
          ' WHERE ' +
          conditions.join(' AND ') +
          ' RETURNING id',
        args,
      );
      assert.equal(rows.length, 1, 'TRANSITION_REJECTED');
    }
    function operations(run, checkExpiry) {
      return Object.freeze({
        create(model, values) {
          const copy = structuredClone(values);
          return run((query) => {
            const spec = resolve(model);
            validate(spec, copy, 'create');
            assert.ok(key(copy[spec.principal]), 'INVALID_PRINCIPAL');
            return insert(query, spec, tenant, accountId, copy);
          });
        },
        read(model, id) {
          return run((query) => {
            const spec = resolve(model);
            assert.ok(key(id), 'INVALID_ID');
            return read(query, spec, id);
          });
        },
        update({ model, id, where, values }) {
          const copy = {
            model,
            id,
            where: structuredClone(where),
            values: structuredClone(values),
          };
          return run((query) => apply(query, transition(copy), checkExpiry));
        },
      });
    }
    function scoped(query, work, checkExpiry = false) {
      return scopedTransaction(
        (dispatch) => operations((op) => dispatch(() => op(query)), checkExpiry),
        work,
      );
    }
    return Object.freeze({
      ...operations((op) => execute(({ query }) => op(query)), false),
      transaction(work) {
        return execute(({ query }) => scoped(query, work));
      },
      async provision(
        { requestId, tenant: destination, subjectKey, organization, changes, context = {} },
        work,
      ) {
        assert.ok(key(requestId) && key(subjectKey), 'INVALID_REQUEST');
        assert.ok(
          typeof destination === 'string' &&
            /^[a-z][a-z0-9_-]{0,39}$/.test(destination) &&
            destination !== tenant,
          'INVALID_TENANT',
        );
        assert.ok(
          plain(context) &&
            Object.values(context).every(
              (v) => v === null || typeof v === 'string' || Number.isSafeInteger(v),
            ),
          'INVALID_REQUEST_CONTEXT',
        );
        const policy = structuredClone(organization);
        assert.ok(policy?.version === 1 && key(policy.company?.id), 'INVALID_ORGANIZATION');
        assert.ok(
          Array.isArray(changes) && changes.length > 0 && changes.length <= 100,
          'TRANSITIONS_REQUIRED',
        );
        const mutations = changes.map(transition);
        assert.equal(
          new Set(mutations.map((m) => m.spec.table + '/' + m.id)).size,
          mutations.length,
          'DUPLICATE_TRANSITION',
        );
        const command = hash([owner, requestId]);
        const fingerprint = hash([
          accountId,
          destination,
          subjectKey,
          policy,
          context,
          mutations.map(({ spec, id, where, values }) => [spec.table, id, where, values]),
        ]);
        const result = { tenant: destination, companyId: policy.company.id, version: 1 };
        return execute(async ({ query, bootstrap }) => {
          const [prior] = await query(
            'SELECT fingerprint FROM ' +
              quote(log.table) +
              ' WHERE organization_id=? AND command_key=?',
            [tenant, command],
          );
          if (prior) {
            assert.ok(prior.fingerprint === fingerprint, 'REQUEST_CONFLICT');
            return result;
          }
          const existing = await query(
            'SELECT 1 FROM ' +
              quote(log.table) +
              ' WHERE tenant_key=? OR company_key=? OR subject_key=?',
            [destination, policy.company.id, hash(subjectKey)],
          );
          assert.equal(existing.length, 0, 'TENANT_CONFLICT');
          await insert(query, log, tenant, accountId, {
            command_key: command,
            fingerprint,
            tenant_key: destination,
            company_key: policy.company.id,
            subject_key: hash(subjectKey),
          });
          // Validate ownership before any potentially expensive DDL.
          for (const { spec, id } of mutations) await read(query, spec, id);
          await bootstrap({ tenant: destination, organization: policy, models: initial });
          if (work !== undefined) await scoped(query, work, true);
          for (const mutation of mutations) await apply(query, mutation, true);
          return result;
        });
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
