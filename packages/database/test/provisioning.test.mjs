import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { existsSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import pg from 'pg';
import { openTenantRegistry, openDatabase } from '@ideal-link/database';
import { defineModel, field } from '@ideal-link/database/schema';
import { config } from '../examples/sdk.mjs';

const model = (name) =>
  defineModel({
    name,
    classification: {
      kind: 'private',
      reason: 'Pending enrollment and confirmation without reporting fields.',
    },
    versions: [
      {
        version: 1,
        add: {
          principal: field.text(),
          status: field.enum(['pending', 'done', 'rejected']),
          binding: field.text(),
          deadline: field.datetime(),
        },
      },
    ],
  });
const application = model('application'),
  todo = model('todo');
const owner = 'enterprise.onboarding';
const models = [application, todo].map((model) => ({
  owner,
  model,
  principal: 'principal',
  expiresAt: 'deadline',
}));
const options = process.env.BP_PROVISION_PG === '1' ? ['postgres'] : ['sqlite'];
for (const engine of options)
  test('atomic tenant provisioning: ' + engine, async (t) => {
    const folder = await mkdtemp(join(tmpdir(), 'bp-test-'));
    const prefix = process.env.BP_TEST_PREFIX ?? 'check' + randomBytes(10).toString('hex');
    assert.match(prefix, /^check[a-f0-9]{20}$/);
    const control = prefix + '_origin',
      tenant = prefix + '_new';
    const storage =
      engine === 'postgres' ? { postgresUrl: process.env.PG_TEST_URL } : { directory: folder };
    assert.ok(storage.directory || storage.postgresUrl);
    let registry, db;
    t.after(async () => {
      await db?.close();
      await registry?.close();
      await rm(folder, { recursive: true, force: true });
    });
    const tenantModels = [
      { owner, model: todo },
      { owner, model: application },
    ];
    const settings = { ...storage, tenant: control, models, tenantModels };
    await assert.rejects(openTenantRegistry(settings), /MODEL_MIGRATION_REQUIRED/);
    await assert.rejects(
      openTenantRegistry({ ...settings, models: [{ owner, model: todo }] }),
      /PRINCIPAL_REQUIRED/,
    );
    registry = await openTenantRegistry({ ...settings, mode: 'apply' });
    assert.throws(
      () => registry.bind({ owner: 'other', accountId: 'recipient' }),
      /MODEL_FORBIDDEN/,
    );
    const initiator = registry.bind({ owner, accountId: 'initiator' });
    const recipient = registry.bind({ owner, accountId: 'recipient' });
    const row = {
      principal: 'recipient',
      status: 'pending',
      binding: 'a',
      deadline: '2099-01-01T00:00:00.000Z',
    };
    const start = { requestId: 'start', input: { row } };
    const create = async (tx, { row }) => [
      await tx.model(application).create(row),
      await tx.model(todo).create(row),
    ];
    const [a, b] = await initiator.transaction(start, create);
    assert.deepEqual(await initiator.transaction(start, create), [a, b]);
    const organization = { ...config(), organizationManagers: ['buyer', 'manager'] };
    const grant = { tenant, companyId: organization.company.id, subjectKey: 'subject1' };
    const verified = (tenantGrant = grant, accountId = 'recipient') =>
      registry.bind({ owner, accountId, tenantGrant });
    const client = verified();
    const command = {
      requestId: 'request1',
      input: { organization, applicationId: a, taskId: b, binding: 'a' },
    };
    const pending = { status: 'pending', binding: 'a' };
    const done = { status: 'done' };

    // The module owns the workflow, including writes before and after DDL.
    const approve = async (tx, input) => {
      const requests = tx.model(application);
      const request = await requests.get(input.applicationId);
      assert.equal(request.binding, input.binding);
      const where = { status: 'pending', binding: input.binding };
      await requests.update(input.applicationId, where, done);
      const target = await tx.createTenant();
      await target.initOrganization(input.organization);
      await tx.model(todo).update(input.taskId, where, done);
      return {
        tenant: target.tenant,
        companyId: target.companyId,
        applicationId: input.applicationId,
      };
    };
    await assert.rejects(initiator.model(application).get(a), /ROW_UNAVAILABLE/);
    await assert.rejects(recipient.model(structuredClone(application)).get(a), /MODEL_FORBIDDEN/);
    await assert.rejects(
      recipient.model(application).update(a, pending, { principal: 'initiator' }),
      /IMMUTABLE_PRINCIPAL/,
    );
    await assert.rejects(
      recipient.model(application).update(a, pending, { deadline: row.deadline }),
      /IMMUTABLE_EXPIRY/,
    );
    await assert.rejects(recipient.model(application).update(a, {}, done), /PRECONDITION_REQUIRED/);
    let detached;
    await assert.rejects(
      recipient.transaction(async (tx) => {
        detached = tx.model(application);
        await detached.update(a, pending, done);
        assert.equal((await detached.get(a)).status, 'done');
        throw new Error('BUSINESS_DENIED');
      }),
      /BUSINESS_DENIED/,
    );
    await assert.rejects(detached.get(a), /TRANSACTION_CLOSED/);
    await assert.rejects(
      recipient.transaction(async () => recipient.model(todo).get(b)),
      /USE_TRANSACTION_HANDLE/,
    );
    await assert.rejects(recipient.transaction(command, approve), /TENANT_CREATION_FORBIDDEN/);
    await assert.rejects(
      client.transaction((tx) => tx.createTenant()),
      /REQUEST_REQUIRED/,
    );
    await assert.rejects(
      client.transaction(command, async (tx) => {
        detached = await tx.createTenant();
      }),
      /ORGANIZATION_REQUIRED/,
    );
    await assert.rejects(detached.initOrganization(organization), /TRANSACTION_CLOSED/);
    await assert.rejects(
      client.transaction(command, async (tx) => {
        await tx.createTenant();
        await tx.createTenant();
      }),
      /TENANT_ALREADY_RESERVED/,
    );
    await assert.rejects(
      verified({ ...grant, companyId: 'wrong' }).transaction(command, approve),
      /INVALID_ORGANIZATION/,
    );
    await assert.rejects(
      client.transaction(
        {
          ...command,
          input: {
            ...command.input,
            organization: { ...organization, organizationManagers: ['missing'] },
          },
        },
        approve,
      ),
      /INVALID_MANAGER/,
    );
    await assert.rejects(
      client.transaction(command, async (tx, input) => {
        await approve(tx, input);
        throw new Error('BUSINESS_DENIED');
      }),
      /BUSINESS_DENIED/,
    );
    const expired = await initiator
      .model(todo)
      .create({ ...row, deadline: '2020-01-01T00:00:00.000Z' });
    const withTask = (id) => ({ ...command, input: { ...command.input, taskId: id } });
    await assert.rejects(client.transaction(withTask(expired), approve), /TRANSACTION_EXPIRED/);
    await recipient.model(todo).update(expired, pending, { status: 'rejected' });
    await assert.rejects(client.transaction(withTask(expired), approve), /TRANSITION_REJECTED/);
    await assert.rejects(
      verified(grant, 'initiator').transaction(command, approve),
      /ROW_UNAVAILABLE/,
    );
    assert.equal((await recipient.model(application).get(a)).status, 'pending');
    assert.equal((await recipient.model(todo).get(b)).status, 'pending');
    if (storage.directory) assert.equal(existsSync(join(folder, tenant + '.sqlite')), false);
    else {
      const client = new pg.Client({ connectionString: storage.postgresUrl });
      await client.connect();
      try {
        assert.equal(
          (await client.query('select 1 from pg_namespace where nspname=$1', ['bp_' + tenant]))
            .rowCount,
          0,
        );
      } finally {
        await client.end();
      }
    }
    const result = { tenant, companyId: 'builder', applicationId: a };
    let calls = 0;
    const once = async (tx, input) => {
      calls++;
      return approve(tx, input);
    };
    assert.deepEqual(
      await Promise.all([client.transaction(command, once), client.transaction(command, once)]),
      [result, result],
    );
    assert.equal(calls, 1);
    assert.equal((await client.model(application).get(a)).status, 'done');
    assert.equal((await client.model(todo).get(b)).status, 'done');
    await assert.rejects(
      verified(grant, 'initiator').transaction(command, approve),
      /REQUEST_CONFLICT/,
    );
    await assert.rejects(recipient.transaction(command, approve), /REQUEST_CONFLICT/);
    await assert.rejects(client.transaction(withTask(expired), approve), /REQUEST_CONFLICT/);
    const conflict = verified({ ...grant, tenant: prefix + '_other', companyId: 'other' });
    await assert.rejects(
      conflict.transaction({ requestId: 'next', input: {} }, (tx) => tx.createTenant()),
      /TENANT_CONFLICT/,
    );
    await registry.close();
    registry = await openTenantRegistry(settings);
    assert.deepEqual(await verified().transaction(command, once), result);
    assert.equal(calls, 1);
    await assert.rejects(
      verified({ ...grant, subjectKey: 'other' }).transaction(command, once),
      /REQUEST_CONFLICT/,
    );
    db = await openDatabase({
      ...storage,
      tenant,
      organization,
      resume: true,
      requireExisting: true,
      schemas: { models: tenantModels, mode: 'verify' },
    });
    assert.equal(db.storage.initialized, false);
    const snapshot = await db.organization.snapshot();
    assert.equal(snapshot.company.id, 'builder');
    assert.deepEqual(snapshot.organizationManagers, ['buyer', 'manager']);
    const preview = {
      requestId: 'preview',
      expectedVersion: 1,
      reason: 'test',
      changes: [{ op: 'user', id: 'newuser', name: 'New' }],
    };
    for (const actor of [
      { userId: 'ma', postId: 'manager' },
      { userId: 'lin', postId: 'buyer' },
    ]) {
      assert.equal((await db.organization.preview(actor, preview)).organizationChanges.length, 1);
      assert.deepEqual(await db.forActor(actor).model(owner, todo).list({}), []);
    }
    await assert.rejects(db.organization.preview({ userId: 'lin', postId: 'manager' }, preview));
    const actor = db.forActor({ userId: 'lin', postId: 'buyer' });
    const list = () => actor.model(owner, application).list({});
    await assert.rejects(
      actor.transaction(owner, async (tx) => {
        await tx.model(application).create(row);
        await tx.model(structuredClone(todo)).create(row);
      }),
      /MODEL_FORBIDDEN/,
    );
    await assert.rejects(
      actor.transaction('foreign', async (tx) => tx.model(todo).list({})),
      /MODEL_FORBIDDEN/,
    );
    await assert.rejects(
      actor.transaction(owner, async () => list()),
      /USE_TRANSACTION_HANDLE/,
    );
    await assert.rejects(
      actor.transaction(owner, async (tx) => {
        const repo = tx.model(application);
        const { id } = await repo.create(row);
        // Swallowing the operation error must not commit a partial transaction.
        await repo.update(id, { status: 'done' }, { status: 'rejected' }).catch(() => {});
      }),
      /TRANSITION_REJECTED/,
    );
    assert.deepEqual(await list(), []);
    const created = await actor.transaction(owner, async (tx) => {
      detached = tx.model(application);
      const { id } = await detached.create(row);
      await tx.model(todo).create({ ...row, binding: id });
      assert.equal((await tx.model(todo).list({ binding: id })).length, 1);
      await detached.update(id, { status: 'pending' }, { status: 'done' });
      return id;
    });
    await assert.rejects(detached.list({}), /TRANSACTION_CLOSED/);
    assert.deepEqual(
      (await list()).map((r) => [r.id, r.status]),
      [[created, 'done']],
    );
    await db.close();
    db = await openDatabase({
      ...storage,
      tenant,
      organization,
      resume: true,
      schemas: { models: tenantModels, mode: 'verify' },
    });
    assert.deepEqual(
      (
        await db.forActor({ userId: 'lin', postId: 'buyer' }).model(owner, application).list({})
      ).map((r) => r.id),
      [created],
    );
    await db.close();
    await registry.close();
    registry = await openTenantRegistry({
      ...settings,
      models: [],
      tenant: prefix + '_other',
      mode: 'apply',
    });
    const another = verified();
    await assert.rejects(another.model(application).get(a), /MODEL_FORBIDDEN/);
    assert.throws(
      () => registry.bind({ owner: 'other', accountId: 'recipient', tenantGrant: grant }),
      /INVALID_MODEL_OWNER/,
    );
    // No application model or hard-coded change list is necessary.
    const setup = async (tx, { organization }) => {
      const target = await tx.createTenant();
      await target.initOrganization(organization);
      return target.tenant;
    };
    await assert.rejects(another.transaction(command, setup), /TENANT_EXISTS/);
    const fresh = prefix + '_fresh';
    const other = verified({ ...grant, tenant: fresh });
    assert.equal(await other.transaction(command, setup), fresh);
    assert.equal(await other.transaction(command, setup), fresh);
  });
