// Trusted server composition root. The HTTP/UI boundary supplies only the command.
// The actor (including tenant, employee and current grants) is resolved on the server.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, realpath } from 'node:fs/promises';
import { join } from 'node:path';
import { definitions as referenceModels } from '../phase2/reference.mjs';
import { outsideTransaction } from './schema/transaction.mjs';
import { openModels } from './schema/store.mjs';
import { moduleHistory } from './schema/history.mjs';
import { reporting } from './reporting.mjs';
import { openEngine, attachOvertime } from '../business.mjs';
import { catalog, compileObjects, STAFF, DOC, EVENT, AUDIT, RELEASE } from './catalog.mjs';
import { bindings, publishForms, decodeForm, project, projectForm } from './forms.mjs';
import { POLICY, SHIPPING, RECEIPT } from './catalog.mjs';
import { compileOrganization, producer, matches } from './organization.mjs';
import { resourceStore } from './operations/resources.mjs';
import { eventJournal } from './operations/events.mjs';
import { createOperations } from './operations/store.mjs';
import { checkReleases } from './operations/releases.mjs';
import { organizationStore } from './operations/organization-store.mjs';
import { publishArrays } from './operations/arrays.mjs';
import { createExchange } from './exchange.mjs';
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
export function reserveSqlite(file) {
  assert.ok(!openFiles.has(file), 'ALREADY_OPEN');
  openFiles.add(file);
  return () => openFiles.delete(file);
}

export async function openDataLayer({
  bootstrapDriver,
  directory,
  postgresUrl,
  requireExisting = false,
  tenant,
  schemas,
  extra = {},
  clock = () => new Date(),
  organization,
  registry,
  partners,
  resume = false,
}) {
  assert.ok(typeof tenant === 'string' && /^[a-z][a-z0-9_-]{0,39}$/.test(tenant), 'INVALID_TENANT');
  // SQLite needs an in-process file guard. PostgreSQL takes its lock on the server.
  let file, release;
  if (postgresUrl === undefined) {
    await mkdir(directory, { recursive: true });
    file = join(await realpath(directory), tenant + '.sqlite');
    release = reserveSqlite(file);
  }
  try {
    const service = await start(
      file ?? { postgresUrl, tenant, bootstrapDriver },
      tenant,
      extra,
      clock,
      organization,
      registry,
      partners,
      resume,
      requireExisting,
      schemas,
    );
    let closing;
    // Invalidate the old handle as soon as close starts, including synchronous
    // directory lookups and grants stored in the shared group registry.
    const api = {};
    for (const [key, fn] of Object.entries(service)) {
      api[key] = (...args) => {
        assert.ok(!closing, 'LAYER_CLOSED');
        return fn(...args);
      };
    }
    api.close = () => (closing ??= service.close().finally(release));
    return api;
  } catch (err) {
    release?.();
    throw err;
  }
}

async function start(
  storage,
  tenant,
  extra,
  clock,
  policy,
  registry,
  partners,
  resume,
  requireExisting,
  schemas,
) {
  const models = catalog(extra);
  const forms = publishForms(models, bindings(extra));

  const db = await openEngine(storage, [...compileObjects(models), ...referenceModels]);
  const ot = attachOvertime(db, clock, tenant);
  const context = { tenantId: tenant };
  const options = { context };
  // One writer per tenant. PostgreSQL additionally enforces this across processes.
  let queue = Promise.resolve();
  function serialize(fn) {
    outsideTransaction();
    const task = queue.then(fn);
    queue = task.catch(() => {});
    return task;
  }
  let org,
    initialized = false;
  function session(actor) {
    assert.ok(org, 'ORGANIZATION_REQUIRED');
    const access = org.resolve(actor);
    access.reports = resources.resolveReports(access.identity);
    return access;
  }
  function authorize(actor, key, action) {
    assert.ok(plain(actor) && actor.tenant === tenant && validId(actor.userId), 'FORBIDDEN');
    assert.ok(typeof key === 'string' && Object.hasOwn(forms, key), 'UNKNOWN_FORM');
    if (org) {
      const access = session(actor).permission(key);
      assert.ok(access && (!action || access.actions.includes(action)), 'FORBIDDEN');
      return access;
    }
    const form = forms[key];
    assert.ok(!action && ![SHIPPING, RECEIPT].includes(form.object), 'ORGANIZATION_REQUIRED');
    assert.equal(actor.role, form.role, 'FORBIDDEN');
    const where = {};
    if (form.scope === 'self') {
      assert.ok(validId(actor.employeeId), 'FORBIDDEN');
      where.employee = actor.employeeId;
    }
    if (form.scope === 'department') {
      assert.ok(validId(actor.department), 'FORBIDDEN');
      where.department = actor.department;
    }
    return { form, where, principal: actor };
  }
  function allowRecord(access, row) {
    assert.ok(row && row.organization_id === tenant, 'NOT_FOUND');
    assert.ok(matches(row, access.where), 'FORBIDDEN');
  }
  const find = (object, where, tx, spec = {}) =>
    db.find(object, { ...spec, where: { ...where, organization_id: tenant } }, tx);
  const one = async (object, where, tx, spec) =>
    (await find(object, where, tx, { ...spec, limit: 1 }))[0];
  const journal = eventJournal({ db, one, find, tenant, clock, options });
  const baseStore = organizationStore({ db, one, find, digest, clock, options });
  async function publish(
    policy,
    tx,
    boot = false,
    preview = false,
    meta,
    request,
    resource = false,
  ) {
    const previous = await one(POLICY, {}, tx, {
      orderBy: [{ field: 'version_no', order: 'desc' }],
    });
    if (boot) {
      assert.ok(!requireExisting || previous, 'POSTGRES_MIGRATION_REQUIRED');
      initialized = !previous;
    }
    const previousBody = previous && JSON.parse(previous.body);
    const last = org?.policy ?? (previous ? await baseStore.expand(previous.body, tx) : undefined);
    if (boot && resume && previous) {
      if (policy) assert.equal(policy.company.id, last.company.id, 'COMPANY_MISMATCH');
      policy = last;
    }
    if (!policy) {
      assert.ok(boot && !previous && !registry && !partners, 'ORGANIZATION_REQUIRED');
      return;
    }
    const copy = JSON.parse(JSON.stringify(policy));
    assert.ok(!Object.hasOwn(copy, 'baseRevisions'), 'INVALID_DIRECTORY');
    if (last && !meta && !resource) resources.protect(last, copy);
    const next = compileOrganization(copy, forms, tenant, clock, registry);
    next.policy = copy;
    if (previous) {
      assert.equal(next.company, last.company.id, 'COMPANY_MISMATCH');
      if (boot && previous.version_no === next.version) {
        assert.equal(digest(last), digest(copy), 'POLICY_CONFLICT');
        await publishArrays(db, one, tx, next.arrayRows, true);
        return next;
      }
    } else {
      assert.ok(boot && !(await one(AUDIT, {}, tx)), 'MIGRATION_REQUIRED');
    }
    assert.equal(next.version, (previous?.version_no ?? 0) + 1, 'STALE_POLICY');
    const changes = await checkReleases(copy, last, async (version) => {
      const row = await one(POLICY, { version_no: version }, tx);
      return row && JSON.parse(row.body);
    });
    const { body, changes: organizationChanges } = await baseStore.persist(
      copy,
      last,
      previousBody,
      tx,
      preview,
      meta,
    );
    if (meta) assert.ok(organizationChanges.length, 'EMPTY_ORG_CHANGE');
    if (preview) {
      await publishArrays(db, one, tx, next.arrayRows, false, true);
      return { version: next.version, changes, organizationChanges };
    }
    await db.insert(
      POLICY,
      { name: String(next.version), version_no: next.version, body: JSON.stringify(body) },
      tx,
    );
    await publishArrays(db, one, tx, next.arrayRows);
    if (previous && !resource) {
      const operator = meta?.operator;
      const principal = operator?.user
        ? { userId: operator.user.id, postId: operator.post.id }
        : { adminId: operator?.adminId ?? request?.adminId ?? 'system' };
      const entries = organizationChanges.map(({ kind, id, action, before, after }) => ({
        kind,
        id,
        action,
        ...(kind === 'appointment'
          ? { userId: (after ?? before).user, postId: (after ?? before).post }
          : {}),
      }));
      const type = entries.some((c) => c.kind === 'appointment')
        ? 'organization.appointment.changed'
        : entries.length
          ? 'organization.changed'
          : 'configuration.published';
      await journal.append(
        tx,
        next.company,
        principal,
        request,
        type,
        next.version,
        meta?.requestId ?? 'policy/' + next.version,
        {
          changes: entries,
          definitions: changes.map((c) => c.definition),
        },
      );
    }
    return next;
  }
  // Pin the complete field definitions once. New labels or organization extensions
  // change the release hash without overwriting prior configuration.
  const releases = new Map();
  let runModel, resources;
  try {
    resources = resourceStore({ db, one, digest, options, clock, models: schemas?.models });
    await resources.restore();
    await db.transaction(
      async (ctx) => {
        const tx = { context: ctx };
        org = await publish(policy, tx, true);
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
    if (schemas)
      runModel = await openModels(
        db.getDriverForObject(POLICY).getKnex(),
        schemas,
        tenant,
        session,
        clock,
        (userId) => org.activePosts({ userId, tenant }),
        digest,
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

  async function write(form, actor, existing, { record, lines }, tx, origin) {
    if (form.action === 'create') {
      assert.ok(!(await one(form.object, { name: record.name }, tx)), 'DUPLICATE_NUMBER');
      return (await db.insert(form.object, { ...record, ...origin }, tx)).id;
    }
    if (form.action === 'patch') {
      await db.update(form.object, { id: existing.id, ...record }, tx);
      return existing.id;
    }
    if (form.action === 'apply') {
      assert.ok(!(await one(DOC, { name: record.name }, tx)), 'DUPLICATE_NUMBER');
      const items = lines.map((row) => [row.work_day, row.requested_minutes]);
      const draft = await ot.draft(record.name, actor.employeeId, items, tx, origin);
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

  async function recordRevision(access, head, rowVersion, name, fingerprint, tx, source) {
    const { form, identity, principal } = access;
    const payload = await snapshot(forms[form.key], head, tx);
    if (identity) payload.operator = identity;
    if (source) payload.source = source;
    await db.insert(
      AUDIT,
      {
        name,
        fingerprint,
        object_key: form.object,
        record_id: head.id,
        row_version: rowVersion,
        actor: principal.userId,
        form_key: form.key,
        saved_at: clock().toISOString(),
        release_id: releases.get(form.release),
        payload: JSON.stringify(payload),
      },
      tx,
    );
    return { id: head.id, rowVersion };
  }

  async function execute(actor, cmd) {
    assert.ok(plain(cmd), 'INVALID_COMMAND');
    const access = authorize(actor, cmd.form);
    const { form, principal, identity } = access;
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
    const fingerprint = digest({ actor: principal.userId, post: principal.postId, cmd });
    return db.transaction(
      async (ctx) => {
        const tx = { context: ctx };
        const receipt = await one(AUDIT, { name: cmd.requestId }, tx);
        if (receipt) {
          assert.equal(receipt.fingerprint, fingerprint, 'REQUEST_CONFLICT');
          allowRecord(access, await one(form.object, { id: receipt.record_id }, tx));
          return { id: receipt.record_id, rowVersion: receipt.row_version };
        }
        assert.equal(cmd.release, form.release, 'STALE_FORM');
        const input = decodeForm(form, cmd.values);
        let existing;
        if (!creating) {
          existing = await one(form.object, { id: cmd.id }, tx);
          allowRecord(access, existing);
          const latest = await revision(form.object, cmd.id, tx);
          assert.equal(latest?.row_version, cmd.expectedVersion, 'STALE_RECORD');
        }
        const id = await write(form, principal, existing, input, tx, producer(identity));
        const head = await one(form.object, { id }, tx);
        allowRecord(access, head);
        return recordRevision(
          access,
          head,
          (cmd.expectedVersion ?? 0) + 1,
          cmd.requestId,
          fingerprint,
          tx,
        );
      },
      context,
      { require: true },
    );
  }
  // Unique, stable business numbers provide a keyset cursor. Resolve related rows on detail only.
  async function listPage(access, page = {}, filters = {}) {
    const { form } = access;
    assert.ok(
      plain(page) && Object.keys(page).every((k) => ['limit', 'after'].includes(k)),
      'INVALID_PAGE',
    );
    const { limit = 20, after } = page;
    assert.ok(Number.isSafeInteger(limit) && limit >= 1 && limit <= 100, 'INVALID_PAGE');
    const where = { ...access.where, ...filters };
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

  async function statistics(actor, key, sum) {
    const access = authorize(actor, key, 'stats');
    if (sum !== undefined)
      assert.ok(
        typeof sum === 'string' &&
          Object.hasOwn(access.form.head, sum) &&
          access.form.head[sum].type === 'integer',
        'INVALID_METRIC',
      );
    // A cancelled receipt remains auditable but contributes no inventory.
    const filters = access.form.object === RECEIPT ? { state: 'accepted' } : {};
    let count = 0,
      total = 0,
      after;
    do {
      const page = await listPage(access, { limit: 100, after }, filters);
      count += page.rows.length;
      if (sum !== undefined)
        for (const row of page.rows) {
          total += row.values[sum];
          assert.ok(Number.isSafeInteger(total), 'METRIC_OVERFLOW');
        }
      after = page.next;
    } while (after !== null);
    return sum === undefined ? { count } : { count, total };
  }
  async function read(actor, key, id, atVersion) {
    const access = authorize(actor, key);
    const { form } = access;
    assert.ok(validId(id), 'TARGET_REQUIRED');
    if (atVersion !== undefined)
      assert.ok(Number.isSafeInteger(atVersion) && atVersion > 0, 'INVALID_VERSION');
    const row = await one(form.object, { id }, options);
    allowRecord(access, row);
    const saved = await revision(form.object, id, options, atVersion);
    assert.ok(saved, 'NO_REVISION');
    const release = await one(RELEASE, { id: saved.release_id }, options);
    assert.ok(release, 'MISSING_RELEASE');
    const { form: definition } = JSON.parse(release.definition);
    const recorded = JSON.parse(saved.payload);
    const data = atVersion === undefined ? await snapshot(form, row, options) : recorded;
    if (atVersion !== undefined) assert.ok(matches(recorded.head, access.where), 'FORBIDDEN');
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
      ...(org ? { operator: recorded.operator, source: recorded.source } : {}),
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
  const queued =
    (fn) =>
    (...args) => {
      const input = structuredClone(args);
      return serialize(() => fn(...input));
    };
  const transaction = (fn) =>
    db.transaction((ctx) => fn({ context: ctx }), context, { require: true });
  async function editOrganization(operator, command, preview, request) {
    let identity;
    if (operator?.adminId) {
      assert.ok(
        typeof operator.adminId === 'string' &&
          typeof operator.name === 'string' &&
          operator.name.trim(),
        'INVALID_OPERATOR',
      );
      identity = { adminId: operator.adminId, name: operator.name };
    } else {
      const who = session({ ...operator, tenant });
      assert.ok(org.policy.organizationManagers?.includes(who.identity.post.id), 'ADMIN_REQUIRED');
      identity = { ...who.directory(), appointment: who.reference('appointment')[0] };
    }
    const draft = await baseStore.prepare(org.policy, identity, command, preview);
    if (draft.replay) return draft.replay;
    if (preview) return publish(draft.policy, options, false, true, draft.meta);
    org = await transaction((tx) => publish(draft.policy, tx, false, false, draft.meta, request));
    return org.version;
  }
  return {
    ...(org
      ? {
          modelOperation(actor, owner, model, operation, input) {
            assert.ok(runModel, 'MODELS_DISABLED');
            const values = structuredClone(input);
            return serialize(() => runModel.operation(actor, owner, model, operation, values));
          },
          modelTransaction(actor, owner, work) {
            assert.ok(runModel, 'MODELS_DISABLED');
            return serialize(() => runModel.transaction(actor, owner, work));
          },
          moduleHistory: queued((actor, query) =>
            moduleHistory(db.getDriverForObject(POLICY).getKnex(), session(actor), tenant, query),
          ),
          resourceCatalog: queued((scope) => resources.catalog(scope, org.policy)),
          resourceExecute: queued(async (scope, cmd, request) => {
            const result = await transaction(async (tx) => {
              const plan = await resources.prepare(scope, cmd, org.policy, tx, request);
              if (plan.replay) return plan;
              const next = plan.next
                ? await publish(plan.next, tx, false, false, undefined, request, true)
                : org;
              await journal.append(
                tx,
                next.company,
                { adminId: request.adminId },
                request,
                'resource.' + cmd.op,
                next.version,
                cmd.requestId,
                { scope, key: cmd.key, revision: plan.state.revision },
              );
              return { state: plan.state, next };
            });
            if (result.replay) return result.replay;
            resources.commit(result.state);
            org = result.next;
            return result.state.revision;
          }),
          readEvents: queued(journal.read),
          eventCheckpoint: queued(journal.checkpoint),
          ackEvent: queued((name, sequence) =>
            transaction((tx) => journal.acknowledge(tx, name, sequence)),
          ),
          ...createOperations({
            journal,
            db,
            tenant,
            session,
            queued,
            transaction,
            find,
            one,
            options,
            clock,
            digest,
          }),
          organizationSnapshot: queued(() => structuredClone(org.policy)),
          organizationHistory: queued(baseStore.history),
          editOrganization: queued(editOrganization),
          activePosts: (actor) => org.activePosts(actor),
          directory: (actor) => session(actor).directory(),
          baseArrays: (actor) => session(actor).baseArrays(),
          orgArray: (actor, key) => {
            const current = session(actor);
            if (!Object.hasOwn(org.policy.baseAccess ?? {}, key)) return current.reference(key);
            const allowed = current.baseArrays().find((a) => a.key === key);
            assert.ok(allowed, 'ARRAY_FORBIDDEN');
            return allowed.rows;
          },
          menu: (actor) => session(actor).menu(),
          previewOrganization: queued((policy) => publish(policy, options, false, true)),
          publishOrganization: queued(async (policy, request) => {
            org = await transaction((tx) => publish(policy, tx, false, false, undefined, request));
            return org.version;
          }),
          exportRows: queued((actor, key, page) => listPage(authorize(actor, key, 'export'), page)),
          statistics: queued(statistics),
          ...(registry
            ? {
                borrow: queued((actor, action, input) =>
                  registry.act(session(actor), action, input),
                ),
                loans: (actor) => registry.list(session(actor)),
              }
            : {}),
          ...(partners
            ? createExchange({
                db,
                company: org.company,
                partners,
                one,
                revision,
                options,
                transaction,
                queued,
                authorize,
                allowRecord,
                recordRevision,
                digest,
                models,
              })
            : {}),
        }
      : {}),
    initialized: () => initialized,
    describe: (actor, key) => structuredClone(authorize(actor, key).form),
    execute: queued(execute),
    list: queued((actor, key, page) => listPage(authorize(actor, key), page)),
    read: queued(read),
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
