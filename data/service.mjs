// Trusted server composition root. The HTTP/UI boundary supplies only the command.
// The actor (including tenant, employee and current grants) is resolved on the server.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, realpath } from 'node:fs/promises';
import { join } from 'node:path';
import { definitions as referenceModels } from '../phase2/reference.mjs';
import { reporting } from './reporting.mjs';
import { openEngine, attachOvertime } from '../business.mjs';
import { catalog, compileObjects, STAFF, DOC, EVENT, AUDIT, RELEASE } from './catalog.mjs';
import { bindings, publishForms, decodeForm, project, projectForm } from './forms.mjs';
import { normalize, plain } from './units.mjs';

const digest = (value) =>
  createHash('sha256')
    .update(
      JSON.stringify(value, (_, x) =>
        plain(x)
          ? Object.fromEntries(Object.entries(x).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
          : x,
      ),
    )
    .digest('hex');
const validId = (x) => typeof x === 'string' && x.length > 0 && x.length <= 128;
const keep = (definition, row) =>
  Object.fromEntries(Object.keys(definition.fields).map((k) => [k, row[k] ?? null]));

const openFiles = new Set();
export async function openDataLayer({ directory, tenant, extra = {}, clock = () => new Date() }) {
  assert.ok(typeof tenant === 'string' && /^[a-z][a-z0-9_-]{0,39}$/.test(tenant), 'INVALID_TENANT');
  await mkdir(directory, { recursive: true });
  const file = join(await realpath(directory), tenant + '.sqlite');
  assert.ok(!openFiles.has(file), 'ALREADY_OPEN');
  openFiles.add(file);
  try {
    const service = await start(file, tenant, extra, clock);
    let closing;
    return {
      ...service,
      close: () => (closing ??= service.close().finally(() => openFiles.delete(file))),
    };
  } catch (err) {
    openFiles.delete(file);
    throw err;
  }
}

async function start(file, tenant, extra, clock) {
  const models = catalog(extra);
  const forms = publishForms(models, bindings(extra));

  const db = await openEngine(file, [...compileObjects(models), ...referenceModels]);
  const ot = attachOvertime(db, clock, tenant);
  const context = { tenantId: tenant };
  const options = { context };
  // One writer per file. Do not open a second WASM instance on the same file.
  let queue = Promise.resolve();
  function serialize(fn) {
    const task = queue.then(fn);
    queue = task.catch(() => {});
    return task;
  }
  function authorize(actor, key) {
    assert.ok(plain(actor) && actor.tenant === tenant && validId(actor.userId), 'FORBIDDEN');
    assert.ok(typeof key === 'string' && Object.hasOwn(forms, key), 'UNKNOWN_FORM');
    const form = forms[key];
    assert.equal(actor.role, form.role, 'FORBIDDEN');
    if (form.scope === 'self') assert.ok(validId(actor.employeeId), 'FORBIDDEN');
    if (form.scope === 'department') assert.ok(validId(actor.department), 'FORBIDDEN');
    return form;
  }
  function allowRecord(actor, form, row) {
    assert.ok(row && row.organization_id === tenant, 'NOT_FOUND');
    if (form.scope === 'self') assert.equal(row.employee, actor.employeeId, 'FORBIDDEN');
    if (form.scope === 'department') assert.equal(row.department, actor.department, 'FORBIDDEN');
  }
  const find = (object, where, tx, spec = {}) =>
    db.find(object, { ...spec, where: { ...where, organization_id: tenant } }, tx);
  const one = async (object, where, tx, spec) =>
    (await find(object, where, tx, { ...spec, limit: 1 }))[0];
  // Pin the complete field definitions once. New labels or organization extensions
  // change the release hash without overwriting prior configuration.
  const releases = new Map();
  try {
    await db.transaction(
      async (ctx) => {
        const tx = { context: ctx };
        for (const form of Object.values(forms)) {
          const objects = Object.fromEntries(
            Object.keys(form.objects).map((key) => [key, models[key]]),
          );
          const bundle = { form, objects };
          const name = digest(bundle);
          const found = await one(RELEASE, { name }, tx);
          const saved =
            found ??
            (await db.insert(
              RELEASE,
              { name, form_key: form.key, definition: JSON.stringify(bundle) },
              tx,
            ));
          assert.equal(digest(JSON.parse(saved.definition)), name, 'RELEASE_MISMATCH');
          form.release = name;
          releases.set(name, saved.id);
        }
      },
      context,
      { require: true },
    );
  } catch (error) {
    await db.destroy();
    throw error;
  }
  const revision = (object, id, tx, version) =>
    one(
      AUDIT,
      {
        object_key: object,
        record_id: id,
        ...(version === undefined ? {} : { row_version: version }),
      },
      tx,
      { orderBy: [{ field: 'row_version', order: 'desc' }] },
    );
  async function snapshot(form, head, tx) {
    const data = { head: keep(models[form.object], head) };
    if (form.person) {
      const { object, via } = form.person;
      const person = await one(object, { id: head[via] }, tx);
      assert.ok(person, 'UNKNOWN_EMPLOYEE');
      data.person = keep(models[object], person);
    }
    if (form.items) {
      const { object, via } = form.items;
      const lines = await find(object, { [via]: head.id }, tx, {
        orderBy: [{ field: 'name', order: 'asc' }],
        limit: 101,
      });
      assert.ok(lines.length > 0 && lines.length <= 100, 'BAD_LINE_COUNT');
      data.items = lines.map((row) => keep(models[object], row));
    }
    return data;
  }

  async function write(form, actor, existing, { record, lines }, tx) {
    if (form.action === 'create') {
      assert.ok(!(await one(form.object, { name: record.name }, tx)), 'DUPLICATE_NUMBER');
      return (await db.insert(form.object, record, tx)).id;
    }
    if (form.action === 'patch') {
      await db.update(form.object, { id: existing.id, ...record }, tx);
      return existing.id;
    }
    if (form.action === 'apply') {
      assert.ok(!(await one(DOC, { name: record.name }, tx)), 'DUPLICATE_NUMBER');
      const items = lines.map((row) => [row.work_day, row.requested_minutes]);
      const draft = await ot.draft(record.name, actor.employeeId, items, tx);
      await ot.change(draft.id, 'submit', undefined, false, tx);
      return draft.id;
    }
    assert.ok(['approve', 'correct', 'cancel'].includes(form.action), 'UNKNOWN_COMMAND');
    let amounts;
    if (form.action !== 'cancel') {
      const stored = (await snapshot(form, existing, tx)).items;
      const byName = new Map(lines.map((row) => [row.name, row.approved_minutes]));
      assert.ok(
        byName.size === lines.length &&
          byName.size === stored.length &&
          stored.every((r) => byName.has(r.name)),
        'LINE_MISMATCH',
      );
      amounts = stored.map((row) => byName.get(row.name));
    }
    await ot.change(existing.id, form.action, amounts, false, tx);
    return existing.id;
  }

  async function execute(actor, cmd) {
    assert.ok(plain(cmd), 'INVALID_COMMAND');
    const form = authorize(actor, cmd.form);
    assert.notEqual(form.action, 'read', 'READ_ONLY');
    assert.ok(
      Object.keys(cmd).every((k) =>
        ['requestId', 'form', 'release', 'id', 'expectedVersion', 'values'].includes(k),
      ),
      'INVALID_COMMAND',
    );
    assert.ok(
      typeof cmd.requestId === 'string' && /^[a-zA-Z0-9_-]{1,48}$/.test(cmd.requestId),
      'INVALID_REQUEST_ID',
    );
    const creating = ['apply', 'create'].includes(form.action);
    if (creating)
      assert.ok(cmd.id === undefined && cmd.expectedVersion === undefined, 'UNEXPECTED_TARGET');
    else
      assert.ok(
        validId(cmd.id) && Number.isSafeInteger(cmd.expectedVersion) && cmd.expectedVersion > 0,
        'TARGET_REQUIRED',
      );
    const fingerprint = digest({ actor: actor.userId, cmd });
    return db.transaction(
      async (ctx) => {
        const tx = { context: ctx };
        const receipt = await one(AUDIT, { name: cmd.requestId }, tx);
        if (receipt) {
          assert.equal(receipt.fingerprint, fingerprint, 'REQUEST_CONFLICT');
          allowRecord(actor, form, await one(form.object, { id: receipt.record_id }, tx));
          return { id: receipt.record_id, rowVersion: receipt.row_version };
        }
        assert.equal(cmd.release, form.release, 'STALE_FORM');
        const input = decodeForm(form, cmd.values);
        let existing;
        if (!creating) {
          existing = await one(form.object, { id: cmd.id }, tx);
          allowRecord(actor, form, existing);
          const latest = await revision(form.object, cmd.id, tx);
          assert.equal(latest?.row_version, cmd.expectedVersion, 'STALE_RECORD');
        }
        const id = await write(form, actor, existing, input, tx);
        const head = await one(form.object, { id }, tx);
        allowRecord(actor, form, head);
        const payload = await snapshot(form, head, tx);
        const rowVersion = (cmd.expectedVersion ?? 0) + 1;
        await db.insert(
          AUDIT,
          {
            name: cmd.requestId,
            fingerprint,
            object_key: form.object,
            record_id: id,
            row_version: rowVersion,
            actor: actor.userId,
            form_key: form.key,
            saved_at: clock().toISOString(),
            release_id: releases.get(form.release),
            payload: JSON.stringify(payload),
          },
          tx,
        );
        return { id, rowVersion };
      },
      context,
      { require: true },
    );
  }
  // Unique, stable business numbers provide a keyset cursor. Resolve related rows on detail only.
  async function list(actor, key, page = {}) {
    const form = authorize(actor, key);
    assert.ok(
      plain(page) && Object.keys(page).every((k) => ['limit', 'after'].includes(k)),
      'INVALID_PAGE',
    );
    const { limit = 20, after } = page;
    assert.ok(Number.isSafeInteger(limit) && limit >= 1 && limit <= 100, 'INVALID_PAGE');
    const where = {};
    if (form.scope === 'self') where.employee = actor.employeeId;
    if (form.scope === 'department') where.department = actor.department;
    if (after !== undefined)
      where.name = { $gt: normalize(models[form.object].fields.name, after) };
    const fields = Array.from(
      new Set(['id', 'name', ...Object.values(form.head).map((f) => f.field)]),
    );
    const rows = await find(form.object, where, options, {
      orderBy: [{ field: 'name', order: 'asc' }],
      fields,
      limit: limit + 1,
    });
    return {
      rows: rows.slice(0, limit).map((row) => ({ id: row.id, values: project(form.head, row) })),
      next: rows.length > limit ? rows[limit - 1].name : null,
    };
  }

  async function read(actor, key, id, atVersion) {
    const form = authorize(actor, key);
    assert.ok(validId(id), 'TARGET_REQUIRED');
    if (atVersion !== undefined)
      assert.ok(Number.isSafeInteger(atVersion) && atVersion > 0, 'INVALID_VERSION');
    const row = await one(form.object, { id }, options);
    allowRecord(actor, form, row);
    const saved = await revision(form.object, id, options, atVersion);
    assert.ok(saved, 'NO_REVISION');
    const release = await one(RELEASE, { id: saved.release_id }, options);
    assert.ok(release, 'MISSING_RELEASE');
    const { form: definition } = JSON.parse(release.definition);
    const data =
      atVersion === undefined ? await snapshot(form, row, options) : JSON.parse(saved.payload);
    return {
      id,
      rowVersion: saved.row_version,
      release: form.release,
      savedWith: {
        form: definition.key,
        version: definition.version,
        release: release.name,
        objects: definition.objects,
      },
      values: projectForm(form, data),
    };
  }
  // At-least-once delivery. A crash after apply but before acknowledgement retries the same event.
  async function deliver(apply, limit = 50) {
    assert.ok(Number.isSafeInteger(limit) && limit >= 1 && limit <= 100, 'INVALID_BATCH');
    const events = await find(EVENT, { dispatch: 'pending' }, options, {
      orderBy: [{ field: 'name', order: 'asc' }],
      limit,
    });
    for (const row of events) {
      const e = JSON.parse(row.body);
      assert.ok(
        e.tenant === tenant &&
          e.event_id === row.name &&
          e.contract === 'overtime.snapshot.v1' &&
          e.source === DOC,
        'INVALID_EVENT',
      );
      const outcome = await apply(e);
      assert.ok(['applied', 'duplicate'].includes(outcome), 'NOT_ACKNOWLEDGED');
      await db.update(EVENT, { id: row.id, dispatch: 'delivered' }, options);
    }
    return events.length;
  }
  return {
    describe: (actor, key) => structuredClone(authorize(actor, key)),
    execute: (actor, cmd) => {
      const input = structuredClone([actor, cmd]);
      return serialize(() => execute(...input));
    },
    list: (actor, key, page) => {
      const input = structuredClone([actor, key, page]);
      return serialize(() => list(...input));
    },
    read: (actor, key, id, atVersion) => {
      const input = structuredClone([actor, key, id, atVersion]);
      return serialize(() => read(...input));
    },
    // Internal operations for provisioning and event workers. Never expose these as form actions.
    ...reporting(db, tenant, serialize),
    provisionEmployee: (code, department) =>
      serialize(async () => {
        const name = normalize(models[STAFF].fields.name, code);
        assert.ok(!(await one(STAFF, { name }, options)), 'DUPLICATE_EMPLOYEE');
        return ot.staff(name, normalize(models[STAFF].fields.department, department));
      }),
    deliver: (apply, limit) => serialize(() => deliver(apply, limit)),
    replay: () => serialize(() => ot.replay()),
    close: () => serialize(() => db.destroy()),
  };
}
