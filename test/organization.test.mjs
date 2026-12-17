import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDataLayer } from '../data/service.mjs';
import { openGroupRegistry } from '../data/group.mjs';
import { MAIL, DOC } from '../data/catalog.mjs';
import {
  actor,
  grant,
  organization,
  partners,
  shippingGrants,
  receiptGrants,
  command,
  submit,
} from '../examples/organization.mjs';

const extra = { x_room: '归档室' };
const east = actor('site'),
  west = actor('site', 'west'),
  head = actor('site', 'head', 'chen');
const letter = { number: 'IN-1', subject: '开工通知', x_room: '201' };
async function fixture(t) {
  const directory = await mkdtemp(join(tmpdir(), 'org-layer-'));
  const services = [];
  t.after(async () => {
    for (const app of services.reverse()) await app.close();
    await rm(directory, { recursive: true, force: true });
  });
  let now = '2026-04-02T00:00:00.000Z';
  const clock = () => new Date(now);
  return {
    directory,
    clock,
    advance: (value) => (now = value),
    async start(opts) {
      const app = await openDataLayer({ tenant: 'site', directory, clock, extra, ...opts });
      services.push(app);
      return app;
    },
    registry(companies) {
      const group = openGroupRegistry({ file: join(directory, 'group.db'), clock, companies });
      services.push(group);
      return group;
    },
  };
}

test('组织权限贯穿表单、明细、历史、导出和统计，当前岗位决定数据范围', async (t) => {
  const env = await fixture(t),
    policy = organization('builder');
  policy.duties[0].forms = [];
  policy.direct = [
    {
      post: 'head',
      source: 'overview',
      ...grant(
        'mail.review',
        MAIL,
        'subtree',
        ['name', 'title', 'opinion'],
        [],
        ['stats', 'export'],
      ),
    },
  ];
  policy.functions.push({
    id: 'overview',
    name: '项目汇总',
    department: 'hq',
    grants: [
      grant('mail.review', MAIL, 'subtree', ['name', 'title', 'opinion'], [], ['stats', 'export']),
    ],
  });
  const app = await env.start({ organization: policy });
  assert.deepEqual(
    app.activePosts(east).map((p) => p.id),
    ['east', 'west'],
  );
  assert.equal(app.directory(east).ancestors[0].id, 'hq');
  for (const [key, id] of Object.entries({
    company: 'builder',
    department: 'A',
    post: 'east',
    user: 'lin',
    duty: 'duty-east',
  })) {
    assert.equal(app.orgArray(east, key)[0].id, id);
  }
  assert.throws(() => app.orgArray(east, 'other'), /UNKNOWN_ORG_ARRAY/);
  assert.equal(app.directory(east).duties[0].name, '单据处理');
  assert.equal(app.menu(head).length, 1);
  assert.throws(() => app.describe({ ...head, role: 'clerk' }, 'mail.register'), /FORBIDDEN/);
  assert.throws(() => app.menu({ ...east, tenant: 'other' }), /FORBIDDEN/);
  assert.throws(() => app.menu({ ...east, postId: 'head' }), /INACTIVE_POST/);
  const cmd = command(app, east, 'mail.register', 'r1', letter);
  const a = await app.execute({ ...east, department: 'B', role: 'director' }, cmd);
  await assert.rejects(app.execute(west, cmd), /REQUEST_CONFLICT/);
  await submit(app, west, 'mail.register', 'r2', { ...letter, number: 'IN-2' });
  await submit(app, east, 'mail.sign', 'sign', { opinion: '内部意见' }, a);
  const view = await app.read(east, 'mail.review', a.id);
  assert.deepEqual(view.values, { number: 'IN-1', subject: '开工通知' });
  assert.equal(view.operator.department.id, 'A');
  assert.equal((await app.read(head, 'mail.review', a.id)).values.opinion, '内部意见');
  assert.equal((await app.read(east, 'mail.review', a.id, 2)).values.opinion, undefined);
  for (const v of [undefined, 1])
    await assert.rejects(app.read(west, 'mail.review', a.id, v), /FORBIDDEN/);
  await assert.rejects(submit(app, west, 'mail.sign', 'bad', { opinion: '拒绝' }, a), /FORBIDDEN/);
  const page = await app.exportRows(east, 'mail.review');
  assert.deepEqual(page.rows, [{ id: a.id, values: view.values }]);
  assert.deepEqual(await app.statistics(west, 'mail.review'), { count: 1 });
  assert.deepEqual(await app.statistics(head, 'mail.review'), { count: 2 });
  await assert.rejects(app.exportRows(east, 'mail.sign'), /FORBIDDEN/);
  await assert.rejects(app.statistics(east, 'mail.review', 'opinion'), /INVALID_METRIC/);
  await assert.rejects(app.list(west, 'mail.review', { department: 'A' }), /INVALID_PAGE/);
  const next = structuredClone(policy);
  next.version++;
  next.appointments[0].until = '2026-04-03T00:00:00.000Z';
  next.appointments.push({ user: 'chen', post: 'east', from: next.appointments[0].until });
  next.posts[1].name = '甲项目新岗位名称';
  next.functions[0].grants[0].write = ['name', 'title'];
  next.functions[0].grants[0].read = ['name', 'title'];
  await app.publishOrganization(next);
  await assert.rejects(app.execute(east, { ...cmd, requestId: 'bad-write' }), /NOT_WRITABLE/);
  env.advance(next.appointments[0].until);
  assert.deepEqual(
    app.activePosts(east).map((p) => p.id),
    ['west'],
  );
  assert.throws(() => app.describe(east, 'mail.register'), /INACTIVE_POST/);
  await assert.rejects(app.execute(east, cmd), /INACTIVE_POST/);
  await assert.rejects(app.statistics(east, 'mail.review'), /INACTIVE_POST/);
  const replacement = actor('site', 'east', 'chen');
  const past = await app.read(replacement, 'mail.register', a.id, 1);
  assert.equal(past.operator.user.id, 'lin');
  assert.equal(past.operator.post.name, '甲项目经办');
  assert.equal(past.values.x_room, undefined);
  assert.equal(app.directory(replacement).post.name, '甲项目新岗位名称');
  await assert.rejects(app.publishOrganization(next), /STALE_POLICY/);
  await app.close();
  assert.throws(() => app.menu(replacement), /LAYER_CLOSED/);
  await assert.rejects(env.start({}), /ORGANIZATION_REQUIRED/);
  await assert.rejects(env.start({ organization: policy }), /STALE_POLICY/);
  const reopened = await env.start({ organization: next });
  assert.equal((await reopened.list(replacement, 'mail.register')).rows.length, 1);
});

test('组织树、在岗时间和下发资源在发布时校验，失败后旧版继续生效', async (t) => {
  const env = await fixture(t),
    policy = organization('builder');
  const app = await env.start({ organization: policy });
  for (const [change, error] of [
    [(p) => (p.departments[0].parent = 'B'), /ORG_CYCLE/],
    [(p) => p.appointments.push(p.appointments[0]), /INVALID_APPOINTMENT/],
    [(p) => (p.functions[0].department = 'A'), /INVALID_POST_FUNCTION/],
    [(p) => p.duties[1].forms.push('shipping.create'), /UNASSIGNED_FORM/],
    [(p) => p.functions[0].grants[1].write.push('title'), /INVALID_WRITE_FIELDS/],
    [(p) => (p.functions[0].grants[0].array = DOC), /WRONG_ARRAY/],
    [(p) => (p.functions[0].grants[0].scope = 'all'), /INVALID_SCOPE/],
    [(p) => (p.duties[0].powers = ['borrow.approve']), /UNASSIGNED_POWER/],
  ]) {
    const next = structuredClone(policy);
    next.version++;
    change(next);
    await assert.rejects(app.publishOrganization(next), error);
  }
  assert.equal(app.directory(east).policy, 1);
});

test('加班关联数组的权限也跟随当前岗位，按提交岗位记录部门', async (t) => {
  const env = await fixture(t);
  const policy = organization('builder', [
    grant(
      'ot.apply',
      DOC,
      'post',
      ['name', 'department', 'items.work_day', 'items.requested_minutes'],
      ['name', 'items.work_day', 'items.requested_minutes'],
      ['execute'],
    ),
    grant('ot.review', DOC, 'department', ['name', 'department', 'items.work_day']),
  ]);
  const app = await env.start({ organization: policy });
  const staff = await app.provisionEmployee('E-1', 'A');
  policy.version++;
  policy.people[0].employeeId = staff.id;
  await app.publishOrganization(policy);
  const a = await submit(app, west, 'ot.apply', 'apply', {
    number: 'OV-1',
    items: [{ day: '2026-04-01', requested: { amount: 1, unit: 'h' } }],
  });
  const doc = await app.read(west, 'ot.review', a.id);
  assert.equal(doc.values.department, 'B');
  assert.equal(doc.values.person, undefined);
  assert.equal(doc.values.items[0].requested, undefined);
  await assert.rejects(app.read(east, 'ot.apply', a.id), /FORBIDDEN/);
  assert.equal((await app.list(east, 'ot.review')).rows.length, 0);
});

test('同一集团审批后只能在本企业使用指定数组和标签，支持拒绝、撤销和到期', async (t) => {
  const env = await fixture(t);
  const registry = env.registry([
    {
      id: 'owner',
      group: 'group',
      tenant: 'origin',
      offers: { [MAIL]: ['name', 'title', 'x_room'] },
    },
    { id: 'builder', group: 'group', tenant: 'site' },
    { id: 'vendor', group: 'other', tenant: 'outsider' },
  ]);
  const own = await env.start({
    tenant: 'origin',
    organization: organization('owner', undefined, ['borrow.approve']),
    registry,
  });
  const applicant = organization('builder', undefined, ['borrow.apply']);
  applicant.borrowed = { [MAIL]: 'owner' };
  const site = await env.start({ organization: applicant, registry });
  const outside = await env.start({
    tenant: 'outsider',
    organization: organization('vendor', undefined, ['borrow.apply']),
    registry,
  });
  const lead = actor('origin', 'head', 'chen');
  const request = {
    object: MAIL,
    owner: 'owner',
    fields: ['name', 'title'],
    until: '2026-05-01T00:00:00.000Z',
  };
  await assert.rejects(
    outside.borrow(actor('outsider', 'head', 'chen'), 'apply', request),
    /SAME_GROUP_REQUIRED/,
  );
  await assert.rejects(site.borrow(east, 'apply', request), /FORBIDDEN/);
  await assert.rejects(
    site.borrow(head, 'apply', { ...request, fields: ['name', 'opinion'] }),
    /INVALID_LOAN/,
  );
  const original = await submit(own, actor('origin'), 'mail.register', 'orig', letter);
  const rejected = await site.borrow(head, 'apply', request);
  assert.equal(own.loans(lead)[0].status, 'pending');
  await own.borrow(lead, 'reject', { id: rejected });
  assert.equal(site.menu(east).length, 0);
  const id = await site.borrow(head, 'apply', request);
  await own.borrow(lead, 'approve', { id });
  assert.equal(site.directory(east).group, 'group');
  assert.equal(site.describe(east, 'mail.register').head.x_room, undefined);
  assert.equal(site.describe(east, 'mail.sign').action, 'read');
  await assert.rejects(submit(site, east, 'mail.register', 'bad', letter), /NOT_WRITABLE/);
  await assert.rejects(site.read(east, 'mail.review', original.id), /NOT_FOUND/);
  const local = await submit(site, east, 'mail.register', 'local', {
    number: letter.number,
    subject: '本地单据',
  });
  await own.borrow(lead, 'revoke', { id });
  await assert.rejects(site.read(east, 'mail.review', local.id), /FORBIDDEN/);
  const renewed = await site.borrow(head, 'apply', {
    ...request,
    fields: [...request.fields, 'x_room'],
  });
  await own.borrow(lead, 'approve', { id: renewed });
  assert.equal((await site.read(east, 'mail.review', local.id, 1)).values.subject, '本地单据');
  const cmd = command(site, east, 'mail.register', 'next', { ...letter, number: 'N-2' });
  env.advance(request.until);
  assert.equal(site.menu(east).length, 0);
  assert.equal(site.loans(head).find((l) => l.id === renewed).status, 'expired');
  await assert.rejects(site.execute(east, cmd), /FORBIDDEN/);
});

const delivery = { number: 'SHIP-1', product: '钢管', pieces: 12, internal: '仅供本方财务核算' };
async function trading(t) {
  const env = await fixture(t),
    keys = partners();
  const vendorOptions = {
    tenant: 'vendor',
    organization: organization('supplier', shippingGrants),
    partners: keys.vendor,
  };
  const siteOptions = { organization: organization('builder', receiptGrants), partners: keys.site };
  const vendor = await env.start(vendorOptions),
    site = await env.start(siteOptions);
  return { env, keys, vendor, site, vendorOptions, siteOptions };
}
const sender = actor('vendor');
const issue = (app, doc, action = 'issue') =>
  app.send(sender, { id: doc.id, expectedVersion: doc.rowVersion, to: 'builder', action });

test('独立企业间签名、字段映射、断点恢复、乱序、拒收、更正与撤销', async (t) => {
  const { env, vendor, site, vendorOptions, siteOptions } = await trading(t);
  await assert.rejects(
    submit(vendor, sender, 'shipping.create', 'invalid', { ...delivery, pieces: -1 }),
    /INVALID_QUANTITY/,
  );
  const doc = await submit(vendor, sender, 'shipping.create', 'create', delivery);
  await assert.rejects(
    vendor.send(actor('vendor', 'west'), {
      id: doc.id,
      expectedVersion: 1,
      to: 'builder',
      action: 'issue',
    }),
    /FORBIDDEN/,
  );
  await assert.rejects(
    vendor.send(sender, { id: doc.id, expectedVersion: 1, to: 'unknown', action: 'issue' }),
    /PARTNER_FORBIDDEN/,
  );
  const packet = await issue(vendor, doc);
  assert.deepEqual(packet.body.fields, { number: 'SHIP-1', product: '钢管', pieces: 12 });
  assert.ok(!JSON.stringify(packet).includes(delivery.internal));
  assert.deepEqual(await issue(vendor, doc), packet);
  const changed = structuredClone(packet);
  changed.body.fields.pieces = 900;
  await assert.rejects(site.receive(east, changed, 'accept'), /INVALID_SIGNATURE/);
  changed.body.to = 'other';
  await assert.rejects(site.receive(east, changed, 'accept'), /INVALID_ROUTE/);
  const ack = await site.receive(east, packet, 'accept');
  assert.equal(ack.body.outcome, 'accepted');
  const rows = (await site.list(east, 'receipt.review')).rows;
  assert.equal(rows.length, 1);
  const local = rows[0];
  assert.deepEqual(local.values, {
    number: ack.body.localNumber,
    supplier: 'supplier',
    shippingNo: 'SHIP-1',
    material: '钢管',
    quantity: 12,
    status: 'accepted',
  });
  assert.equal((await site.list(west, 'receipt.review')).rows.length, 0);
  const corrected = await submit(
    vendor,
    sender,
    'shipping.amend',
    'edit',
    { product: '钢管', pieces: 16 },
    doc,
  );
  await assert.rejects(issue(vendor, corrected, 'correct'), /AWAITING_ACK/);
  // Lose the reply, then restart both companies.
  await vendor.close();
  await site.close();
  const seller = await env.start(vendorOptions),
    buyer = await env.start(siteOptions);
  assert.deepEqual((await seller.transferStatus(sender, doc.id, 'builder')).packet, packet);
  assert.deepEqual(await buyer.receive(east, packet, 'reject'), ack);
  await assert.rejects(buyer.receive(west, packet, 'accept'), /FORBIDDEN/);
  const fake = structuredClone(ack);
  fake.body.outcome = 'rejected';
  await assert.rejects(seller.acknowledge(fake), /INVALID_SIGNATURE/);
  assert.equal(await seller.acknowledge(ack), 'accepted');
  assert.equal(await seller.acknowledge(ack), 'accepted');
  assert.deepEqual((await seller.transferStatus(sender, doc.id, 'builder')).ack, ack);
  const update = await issue(seller, corrected, 'correct');
  const fresh = await env.start({ ...siteOptions, tenant: 'fresh' });
  await assert.rejects(fresh.receive(actor('fresh'), update, 'accept'), /OUT_OF_ORDER/);
  await assert.rejects(buyer.receive(west, update, 'accept'), /FORBIDDEN/);
  const ack2 = await buyer.receive(east, update, 'accept');
  assert.equal(ack2.body.localNumber, ack.body.localNumber);
  await seller.acknowledge(ack2);
  const current = await buyer.read(east, 'receipt.review', local.id);
  assert.equal(current.rowVersion, 2);
  assert.deepEqual(current.source.participants, ['supplier', 'builder']);
  assert.equal((await buyer.read(east, 'receipt.review', local.id, 1)).values.quantity, 12);
  assert.deepEqual(await buyer.statistics(east, 'receipt.review', 'quantity'), {
    count: 1,
    total: 16,
  });
  const cancelled = await issue(seller, corrected, 'cancel');
  const ack3 = await buyer.receive(east, cancelled, 'accept');
  assert.equal(await seller.acknowledge(ack3), 'cancelled');
  assert.equal((await buyer.read(east, 'receipt.review', local.id)).values.status, 'cancelled');
  assert.equal((await buyer.list(east, 'receipt.review')).rows.length, 1);
  assert.deepEqual(await buyer.statistics(east, 'receipt.review', 'quantity'), {
    count: 0,
    total: 0,
  });
  assert.deepEqual(await buyer.receive(east, packet, 'accept'), ack);
  await assert.rejects(issue(seller, corrected, 'correct'), /ALREADY_CANCELLED/);
});

test('拒收不生成收料单，重新更正后可签收，重复签收不重复建单', async (t) => {
  const { vendor, site } = await trading(t);
  const doc = await submit(vendor, sender, 'shipping.create', 'create', delivery);
  const packet = await issue(vendor, doc);
  const reject = await site.receive(east, packet, 'reject');
  assert.equal(await vendor.acknowledge(reject), 'rejected');
  assert.equal(reject.body.localNumber, null);
  assert.equal((await site.list(east, 'receipt.review')).rows.length, 0);
  const edit = await submit(
    vendor,
    sender,
    'shipping.amend',
    'fix',
    { product: '角钢', pieces: 2 },
    doc,
  );
  const correction = await issue(vendor, edit, 'correct');
  const acks = await Promise.all([
    site.receive(east, correction, 'accept'),
    site.receive(east, correction, 'accept'),
  ]);
  assert.deepEqual(acks[0], acks[1]);
  assert.equal(acks[0].body.outcome, 'accepted');
  assert.deepEqual(await site.statistics(east, 'receipt.review', 'quantity'), {
    count: 1,
    total: 2,
  });
});

test('报文签名失败同时回滚收料单和历史，重新配置后原消息可以重试', async (t) => {
  const { env, vendor, site, siteOptions } = await trading(t);
  const doc = await submit(vendor, sender, 'shipping.create', 'create', delivery);
  const packet = await issue(vendor, doc);
  await site.close();
  const broken = await env.start({
    ...siteOptions,
    partners: { peers: siteOptions.partners.peers },
  });
  await assert.rejects(broken.receive(east, packet, 'accept'), /INVALID_SIGNING_KEY/);
  assert.deepEqual((await broken.list(east, 'receipt.review')).rows, []);
  await broken.close();
  const restored = await env.start(siteOptions);
  assert.equal((await restored.receive(east, packet, 'accept')).body.outcome, 'accepted');
  const result = (await restored.list(east, 'receipt.review')).rows;
  assert.equal(result.length, 1);
  assert.equal((await restored.read(east, 'receipt.review', result[0].id)).rowVersion, 1);
});

test('发送和签收不能绕过字段授权，旧菜单和旧请求也不保留权限', async (t) => {
  const { vendor, site, vendorOptions, siteOptions } = await trading(t);
  const doc = await submit(vendor, sender, 'shipping.create', 'create', delivery);
  const packet = await issue(vendor, doc);
  const policy = structuredClone(vendorOptions.organization);
  policy.version++;
  policy.functions[0].grants[0].read = ['name', 'goods'];
  policy.functions[0].grants[0].write = ['name', 'goods'];
  await vendor.publishOrganization(policy);
  await assert.rejects(issue(vendor, doc), /MISSING_EXCHANGE_FIELDS/);
  await assert.rejects(vendor.transferStatus(sender, doc.id, 'builder'), /MISSING_EXCHANGE_FIELDS/);
  const receiving = structuredClone(siteOptions.organization);
  receiving.version++;
  receiving.functions[0].grants[0].actions = ['stats'];
  await site.publishOrganization(receiving);
  await assert.rejects(site.receive(east, packet, 'accept'), /FORBIDDEN/);
  assert.deepEqual((await site.list(east, 'receipt.review')).rows, []);
});
