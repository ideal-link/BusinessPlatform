import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { openDataLayer } from '../data/service.mjs';
import { catalog } from '../data/catalog.mjs';
import { bindings, publishForms } from '../data/forms.mjs';
import { openAnalytics } from '../consume.mjs';

const actor = (role, fields = {}) => ({ role, userId: role + '-1', tenant: 'alpha', ...fields });
const clerk = actor('clerk'),
  director = actor('director'),
  auditor = actor('auditor'),
  hr = actor('hr');
const manager = actor('manager', { department: 'A' });
const registration = { number: 'IN-1', subject: '四月值班安排' };
const applied = {
  number: 'OT-1',
  items: [
    { day: '2026-04-15', requested: { amount: 2, unit: 'h' } },
    { day: '2026-04-16', requested: { amount: 60, unit: 'min' } },
  ],
};
const decision = (second = 30) => ({
  items: [
    { line: 'OT-1-002', approved: { amount: second, unit: 'min' } },
    { line: 'OT-1-001', approved: { amount: 1.5, unit: 'h' } },
  ],
});
const target = ({ id, rowVersion }) => ({ id, expectedVersion: rowVersion });

test('拒绝无效字段、放宽标签约束和错误主副关系', () => {
  for (const [mutate, error] of [
    [(f) => (f['mail.register'].head.subject.max = 101), /WEAKENED_CONSTRAINT/],
    [(f) => (f['mail.sign'].scope = 'unknown'), /UNKNOWN_SCOPE/],
    [(f) => (f['mail.sign'].head.number.write = true), /IMMUTABLE_KEY/],
    [(f) => (f['mail.register'].head.again = f['mail.register'].head.subject), /DUPLICATE_WRITER/],
    [(f) => (f['mail.register'].head.subject.optional = true), /WEAKENED_CONSTRAINT/],
    [(f) => (f['mail.register'].head.subject.type = 'minutes'), /UNSUPPORTED_OVERRIDE/],
    [(f) => (f['mail.sign'].head.opinion.field = 'unknown'), /UNKNOWN_TAG/],
    [(f) => (f['ot.apply'].items.via = 'work_day'), /INVALID_RELATION/],
    [(f) => (f['ot.review'].head.number.write = true), /READ_ONLY_BINDING/],
    [(f) => (f['ot.apply'].person.fields.code.write = true), /READ_ONLY_BINDING/],
  ]) {
    const forms = bindings();
    mutate(forms);
    assert.throws(() => publishForms(catalog(), forms), error);
  }
});

test('ObjectQL 表单接口与 DuckDB', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'form-test-'));
  const opts = { directory, tenant: 'alpha', extra: { x_room: '归档室' } };
  let app, other, warehouse;
  let callsToFailure = 0;
  const clock = () => {
    if (callsToFailure && --callsToFailure === 0) throw Error('AUDIT_FAILURE');
    return new Date('2026-05-01T00:00:00Z');
  };
  const command = (who, form, requestId, values, prev) => ({
    form,
    requestId,
    values,
    release: app.describe(who, form).release,
    ...(prev ? target(prev) : {}),
  });
  const send = (who, ...args) => app.execute(who, command(who, ...args));
  try {
    app = await openDataLayer({ ...opts, clock });
    warehouse = await openAnalytics(join(directory, 'report.duckdb'));
    let letter, submitted, approved, corrected;
    const person = await app.provisionEmployee('E-1', 'A');
    const employee = actor('employee', { employeeId: person.id });
    const entry = command(clerk, 'mail.register', 'reg', { ...registration, x_room: '南区' });

    await t.test('登记入口按 60 字校验，角色和租户不能由表单覆盖', async () => {
      await assert.rejects(
        send(clerk, 'mail.register', 'bad', { ...registration, subject: '字'.repeat(61) }),
        /INVALID_TEXT/,
      );
      await assert.rejects(app.execute({ ...clerk, tenant: 'beta' }, entry), /FORBIDDEN/);
      await assert.rejects(app.execute(director, entry), /FORBIDDEN/);
      await assert.rejects(app.execute(clerk, { ...entry, tenant: 'beta' }), /INVALID_COMMAND/);
      await assert.rejects(app.execute(clerk, { ...entry, release: 'old' }), /STALE_FORM/);
      await assert.rejects(
        send(clerk, 'mail.register', 'bad', { ...registration, opinion: '伪造' }),
        /NOT_WRITABLE/,
      );
      letter = await app.execute(clerk, entry);
      assert.equal(letter.rowVersion, 1);
    });
    await t.test('相同请求重试只创建一次，请求号和登记号分别去重', async () => {
      assert.deepEqual(await app.execute(clerk, entry), letter);
      await assert.rejects(
        app.execute(clerk, { ...entry, values: registration }),
        /REQUEST_CONFLICT/,
      );
      await assert.rejects(send(clerk, 'mail.register', 'reg-2', registration), /DUPLICATE_NUMBER/);
    });
    await t.test('两个控件读同一标签，批示不能改标题，复核不能写', async () => {
      assert.equal(app.describe(director, 'mail.sign').head.subject.label, '来文标题');
      assert.equal(app.describe(clerk, 'mail.register').head.subject.label, '文件名称');
      await assert.rejects(
        send(director, 'mail.sign', 'sign', { opinion: '收悉', subject: '篡改' }, letter),
        /NOT_WRITABLE/,
      );
      const signed = await send(director, 'mail.sign', 'sign', { opinion: '收悉' }, letter);
      assert.equal(signed.id, letter.id);
      const view = await app.read(auditor, 'mail.review', letter.id);
      assert.deepEqual(view.values, { ...registration, opinion: '收悉' });
      assert.equal((await app.read(clerk, 'mail.register', letter.id)).values.x_room, '南区');
      await assert.rejects(send(auditor, 'mail.review', 'denied', {}, signed), /READ_ONLY/);
      assert.equal((await app.read(auditor, 'mail.review', letter.id, 1)).values.opinion, null);
      assert.deepEqual(await app.replay(), []);
    });
    await t.test('相同基础模型在另一租户可用同号，扩展字段与历史隔离', async () => {
      other = await openDataLayer({ directory, tenant: 'beta' });
      const beta = { ...clerk, tenant: 'beta' };
      const release = other.describe(beta, 'mail.register').release;
      assert.notEqual(release, entry.release);
      await assert.rejects(other.execute(beta, { ...entry, release }), /NOT_WRITABLE/);
      await assert.rejects(other.read(beta, 'mail.register', letter.id), /NOT_FOUND/);
      const second = await other.execute(beta, { ...entry, values: registration, release });
      assert.notEqual(second.id, letter.id);
    });
    await t.test('主单、明细、提交和记录历史在同一事务中回滚，允许原请求重试', async () => {
      callsToFailure = 1;
      await assert.rejects(send(employee, 'ot.apply', 'submit', applied), /AUDIT_FAILURE/);
      submitted = await send(employee, 'ot.apply', 'submit', applied);
      const view = await app.read(manager, 'ot.approve', submitted.id);
      assert.equal(view.values.status, 'pending');
      assert.equal(view.values.person.code, 'E-1');
      assert.deepEqual(
        view.values.items.map((x) => x.requested),
        [120, 60],
      );
      assert.deepEqual(await app.replay(), []);
    });
    await t.test('列表按本人或部门过滤，明细另取，不能篡改查询范围', async () => {
      await assert.rejects(openDataLayer(opts), /ALREADY_OPEN/);
      const page = await app.list(manager, 'ot.approve', { limit: 1 });
      assert.deepEqual(page, {
        rows: [
          { id: submitted.id, values: { number: 'OT-1', status: 'pending', department: 'A' } },
        ],
        next: null,
      });
      assert.equal((await app.list({ ...manager, department: 'B' }, 'ot.approve')).rows.length, 0);
      assert.equal(
        (await app.list({ ...employee, employeeId: 'other' }, 'ot.apply')).rows.length,
        0,
      );
      await assert.rejects(app.list(employee, 'ot.apply', { employee: person.id }), /INVALID_PAGE/);
      const beta = { ...clerk, tenant: 'beta' };
      await other.execute(beta, {
        form: 'mail.register',
        release: other.describe(beta, 'mail.register').release,
        requestId: 'r2',
        values: { number: 'IN-2', subject: '第二封' },
      });
      const first = await other.list(beta, 'mail.register', { limit: 1 });
      assert.equal(first.next, 'IN-1');
      const second = await other.list(beta, 'mail.register', { limit: 1, after: first.next });
      assert.deepEqual(
        second.rows.map((r) => r.values.number),
        ['IN-2'],
      );
      assert.equal(second.next, null);
    });
    await t.test('拒绝伪造员工、非法日期、他人查看、跨部门核定', async () => {
      await assert.rejects(
        send(employee, 'ot.apply', 'extra', { ...applied, person: { code: 'E-2' } }),
        /NOT_WRITABLE/,
      );
      const bad = structuredClone(applied);
      bad.items[0].day = '2026-02-30';
      await assert.rejects(send(employee, 'ot.apply', 'bad-day', bad), /INVALID_DAY/);
      await assert.rejects(
        app.read({ ...employee, employeeId: 'other' }, 'ot.apply', submitted.id),
        /FORBIDDEN/,
      );
      await assert.rejects(
        send({ ...manager, department: 'B' }, 'ot.approve', 'cross', decision(), submitted),
        /FORBIDDEN/,
      );
      await assert.rejects(
        app.execute(employee, command(manager, 'ot.approve', 'wrong', decision(), submitted)),
        /FORBIDDEN/,
      );
    });
    await t.test('拒绝缺行、重复行、外来行、超额核定，拒绝时不写事件', async () => {
      const dup = decision();
      dup.items[0].line = dup.items[1].line;
      const foreign = decision();
      foreign.items[0].line = 'OT-2-002';
      for (const values of [dup, foreign, { items: decision().items.slice(1) }]) {
        await assert.rejects(
          send(manager, 'ot.approve', 'bad-line', values, submitted),
          /LINE_MISMATCH/,
        );
      }
      await assert.rejects(
        send(manager, 'ot.approve', 'over', decision(61), submitted),
        /OVER_REQUESTED/,
      );
      assert.deepEqual(await app.replay(), []);
      assert.deepEqual(
        (await app.read(hr, 'ot.review', submitted.id)).values.items.map((x) => x.approved),
        [0, 0],
      );
    });
    await t.test('钩子已记录核定事件后写历史失败，整单和事件同时回滚', async () => {
      callsToFailure = 2;
      await assert.rejects(
        send(manager, 'ot.approve', 'approve', decision(), submitted),
        /AUDIT_FAILURE/,
      );
      assert.deepEqual(await app.replay(), []);
      const pending = await app.read(hr, 'ot.review', submitted.id);
      assert.equal(pending.rowVersion, 1);
      assert.equal(pending.values.status, 'pending');
    });
    await t.test('按明细号核定，倒序不串行，重复提交不重复产生事件', async () => {
      const req = command(manager, 'ot.approve', 'approve', decision(), submitted);
      approved = await app.execute(manager, req);
      assert.deepEqual(await app.execute(manager, req), approved);
      const events = await app.replay();
      assert.equal(events.length, 1);
      assert.equal(events[0].revision, 1);
      assert.equal(approved.rowVersion, 2);
      assert.equal(events[0].tenant, 'alpha');
      await assert.rejects(
        warehouse.apply({ ...events[0], contract: 'other.v2' }),
        /UNSUPPORTED_CONTRACT/,
      );
      await assert.rejects(
        warehouse.apply({ ...events[0], source: 'other' }),
        /UNKNOWN_EVENT_SOURCE/,
      );
      assert.deepEqual(await warehouse.history(), []);
      assert.deepEqual(
        events[0].lines.map((l) => l.minutes),
        [90, 30],
      );
    });
    await t.test('已知存在未确认的事件时拒绝出报表', async () => {
      await assert.rejects(
        app.reportAt(warehouse.connection, '2026-05-04T00:00:00.000Z'),
        /EVENTS_PENDING/,
      );
    });
    await t.test('消费已提交但确认丢失，重开两库再投递后不重复计量', async () => {
      await assert.rejects(
        app.deliver(async (e) => {
          await warehouse.apply(e);
          throw Error('ACK_LOST');
        }),
        /ACK_LOST/,
      );
      await app.close();
      app = null;
      warehouse.close();
      warehouse = null;
      app = await openDataLayer(opts);
      warehouse = await openAnalytics(join(directory, 'report.duckdb'));
      assert.equal(
        await app.deliver(async (e) => {
          const result = await warehouse.apply(e);
          assert.equal(result, 'duplicate');
          return result;
        }),
        1,
      );
      assert.equal(await app.deliver(warehouse.apply), 0);
      assert.equal((await warehouse.report())[0].minutes, 120);
      assert.equal(
        (await app.read(auditor, 'mail.review', letter.id, 1)).savedWith.release,
        entry.release,
      );
    });
    await t.test('同一核定事件按截止日重算，销售与工资沿用单据部门', async () => {
      const base = {
        employee: person.id,
        department: 'A',
        day: '2026-04-01',
        knownAt: '2026-04-01T00:00:00.000Z',
      };
      await app.appendReference('assignment', { ...base, name: 'job-1' });
      await assert.rejects(
        app.appendReference('assignment', { ...base, name: 'conflict' }),
        /AMBIGUOUS_PRIMARY_ASSIGNMENT/,
      );
      await app.appendReference('assignment', {
        ...base,
        name: 'job-2',
        department: 'B',
        day: '2026-04-16',
        knownAt: '2026-05-03T00:00:00.000Z',
      });
      await app.appendReference('sale', { ...base, name: 's1', cents: 1200 });
      await app.appendReference('sale', { ...base, name: 's2', cents: 5800 });
      await app.appendReference('payroll', { ...base, name: 'p1', cents: 3000 });
      await assert.rejects(
        app.appendReference('payroll', { ...base, name: 'p1', cents: 3000 }),
        /DUPLICATE_REFERENCE/,
      );
      const A = (minutes) => ({
        period: '2026-04',
        department: 'A',
        minutes,
        salesCents: 7000,
        payrollCents: 3000,
      });
      assert.deepEqual(await app.reportAt(warehouse.connection, '2026-05-02T00:00:00.000Z'), [
        A(120),
      ]);
      assert.deepEqual(await app.reportAt(warehouse.connection, '2026-05-04T00:00:00.000Z'), [
        A(90),
        { period: '2026-04', department: 'B', minutes: 30, salesCents: null, payrollCents: null },
      ]);
    });
    await t.test('同一进程对同一版本并发更正恰有一次成功，旧值仍可查', async () => {
      const [good, bad] = await Promise.allSettled([
        send(manager, 'ot.correct', 'edit-A', decision(45), approved),
        send(manager, 'ot.correct', 'edit-B', decision(55), approved),
      ]);
      assert.equal(good.status, 'fulfilled');
      corrected = good.value;
      assert.equal(bad.status, 'rejected');
      assert.match(bad.reason.message, /STALE_RECORD/);
      assert.equal(await app.deliver(warehouse.apply), 1);
      assert.equal((await warehouse.report())[0].minutes, 135);
      assert.equal((await app.read(hr, 'ot.review', approved.id, 2)).values.items[1].approved, 30);
    });
    await t.test('业务撤销写新版本，历史仍可回查，旧事件重放不复活', async () => {
      await send(manager, 'ot.cancel', 'cancel', {}, corrected);
      await assert.rejects(
        app.deliver(async () => 'missing'),
        /NOT_ACKNOWLEDGED/,
      );
      assert.equal(await app.deliver(warehouse.apply), 1);
      for (const event of (await app.replay()).reverse()) await warehouse.apply(event);
      assert.deepEqual(await warehouse.report(), []);
      assert.deepEqual(
        (await warehouse.history()).map((x) => x.revision),
        [1, 2, 3],
      );
      assert.equal((await app.read(hr, 'ot.review', approved.id, 3)).values.items[1].approved, 45);
      assert.equal((await app.read(hr, 'ot.review', approved.id)).values.status, 'cancelled');
    });
    await t.test('重启更新登记标签别名，旧发布包不变，旧表单不能新建', async () => {
      await app.close();
      app = null;
      app = await openDataLayer({ ...opts, extra: { x_room: '存放地点' } });
      assert.notEqual(app.describe(clerk, 'mail.register').release, entry.release);
      assert.equal(
        (await app.read(clerk, 'mail.register', letter.id, 1)).savedWith.release,
        entry.release,
      );
      await assert.rejects(app.execute(clerk, { ...entry, requestId: 'r3' }), /STALE_FORM/);
      assert.deepEqual(await app.execute(clerk, entry), letter);
      await app.close();
      app = null;
    });
    await t.test('文件持久化保存索引与两版配置，主子行数及事件数可对账', () => {
      const sqlite = new DatabaseSync(join(directory, 'alpha.sqlite'), { readOnly: true });
      try {
        const indexes = sqlite
          .prepare("SELECT name FROM sqlite_master WHERE type='index'")
          .all()
          .map((x) => x.name);
        for (const name of [
          'ix_lines_request',
          'ix_outbox_pending',
          'ux_form_revision',
          'ix_overtime_dept',
        ])
          assert.ok(indexes.includes(name), name);
        const rows = sqlite
          .prepare("SELECT definition FROM gwy_form_release WHERE form_key='mail.register'")
          .all();
        assert.deepEqual(
          rows.map((x) => JSON.parse(x.definition).form.head.x_room.label).sort(),
          ['归档室', '存放地点'].sort(),
        );
        for (const [table, n] of Object.entries({
          gwy_overtime: 1,
          gwy_overtime_line: 2,
          gwy_outbox: 3,
          gwy_form_revision: 6,
        })) {
          assert.equal(sqlite.prepare('SELECT count(*) AS n FROM ' + table).get().n, n);
        }
      } finally {
        sqlite.close();
      }
    });
  } finally {
    if (warehouse) warehouse.close();
    if (app) await app.close();
    if (other) await other.close();
    await rm(directory, { recursive: true, force: true });
  }
});
