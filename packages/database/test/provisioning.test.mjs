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
    const [a, b] = await initiator.transaction(async (tx) => [
      await tx.create(application, row),
      await tx.create(todo, row),
    ]);
    const moves = [
      { model: application, id: a },
      { model: todo, id: b },
    ].map((item) => ({
      ...item,
      where: { status: 'pending', binding: 'a' },
      values: { status: 'done' },
    }));
    const organization = { ...config(), organizationManagers: ['buyer', 'manager'] };
    const command = {
      requestId: 'request1',
      tenant,
      organization,
      subjectKey: 'subject1',
      changes: moves,
    };
    await assert.rejects(initiator.read(application, a), /ROW_UNAVAILABLE/);
    await assert.rejects(recipient.read(structuredClone(application), a), /MODEL_FORBIDDEN/);
    await assert.rejects(
      recipient.update({ ...moves[0], values: { principal: 'initiator' } }),
      /IMMUTABLE_PRINCIPAL/,
    );
    await assert.rejects(recipient.update({ ...moves[0], where: {} }), /PRECONDITION_REQUIRED/);
    let detached;
    await assert.rejects(
      recipient.transaction(async (tx) => {
        detached = tx;
        await tx.update(moves[0]);
        assert.equal((await tx.read(application, a)).status, 'done');
        throw new Error('BUSINESS_DENIED');
      }),
      /BUSINESS_DENIED/,
    );
    await assert.rejects(detached.read(application, a), /TRANSACTION_CLOSED/);
    assert.equal((await recipient.read(application, a)).status, 'pending');
    await assert.rejects(
      recipient.transaction(async () => recipient.read(todo, b)),
      /USE_TRANSACTION_HANDLE/,
    );
    await assert.rejects(
      recipient.provision(command, async (tx) => {
        await tx.update(moves[0]);
        throw new Error('BUSINESS_DENIED');
      }),
      /BUSINESS_DENIED/,
    );
    await assert.rejects(
      recipient.update({ ...moves[0], values: { deadline: row.deadline } }),
      /IMMUTABLE_EXPIRY/,
    );
    await assert.rejects(
      recipient.provision({
        ...command,
        organization: { ...organization, organizationManagers: ['missing'] },
      }),
      /INVALID_MANAGER/,
    );
    const expired = await initiator.create(todo, { ...row, deadline: '2020-01-01T00:00:00.000Z' });
    await assert.rejects(
      recipient.provision({ ...command, changes: [moves[0], { ...moves[1], id: expired }] }),
      /TRANSITION_REJECTED/,
    );
    await recipient.update({ ...moves[1], id: expired, values: { status: 'rejected' } });
    assert.equal((await recipient.read(todo, expired)).status, 'rejected');
    await assert.rejects(initiator.provision(command), /ROW_UNAVAILABLE/);
    await assert.rejects(
      recipient.provision({
        ...command,
        changes: [moves[0], { ...moves[1], where: { status: 'rejected' } }],
      }),
      /TRANSITION_REJECTED/,
    );
    assert.equal((await recipient.read(application, a)).status, 'pending');
    assert.equal((await recipient.read(todo, b)).status, 'pending');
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
    const result = { tenant, companyId: 'builder', version: 1 };
    let calls = 0;
    const hook = async (tx) => {
      calls++;
      assert.equal((await tx.read(application, a)).status, 'pending');
      await tx.create(todo, { ...row, binding: 'receipt' });
    };
    assert.deepEqual(
      await Promise.all([recipient.provision(command, hook), recipient.provision(command, hook)]),
      [result, result],
    );
    assert.equal(calls, 1);
    for (const { model, id } of moves)
      assert.equal((await recipient.read(model, id)).status, 'done');
    await assert.rejects(initiator.provision(command), /REQUEST_CONFLICT/);
    await assert.rejects(
      recipient.provision({ ...command, context: { rule: 'new' } }),
      /REQUEST_CONFLICT/,
    );
    await assert.rejects(
      recipient.provision({
        ...command,
        requestId: 'request2',
        tenant: prefix + '_other',
        organization: { ...organization, company: { id: 'other', name: 'Other' } },
      }),
      /TENANT_CONFLICT/,
    );
    await registry.close();
    registry = await openTenantRegistry(settings);
    const resumed = registry.bind({ owner, accountId: 'recipient' });
    assert.deepEqual(await resumed.provision(command), result);
    await assert.rejects(resumed.provision({ ...command, subjectKey: 'new' }), /REQUEST_CONFLICT/);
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
    const other = {
      ...command,
      requestId: 'other',
      subjectKey: 'unique',
      organization: { ...organization, company: { id: 'different', name: 'Other' } },
    };
    await registry.close();
    registry = await openTenantRegistry({ ...settings, tenant: prefix + '_other', mode: 'apply' });
    const another = registry.bind({ owner, accountId: 'recipient' });
    const id = await another.create(application, row);
    await assert.rejects(
      another.provision({ ...other, changes: [{ ...moves[0], id }] }),
      /TENANT_EXISTS/,
    );
    assert.equal((await another.read(application, id)).status, 'pending');
  });
