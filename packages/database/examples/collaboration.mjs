import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import assert from 'node:assert/strict';
import { MAIL } from '../data/catalog.mjs';
import { openDataLayer } from '../data/service.mjs';
import { openGroupRegistry } from '../data/group.mjs';
import {
  actor,
  organization,
  partners,
  shippingGrants,
  receiptGrants,
  mailGrants,
  submit,
} from './organization.mjs';

const directory = await mkdtemp(join(tmpdir(), 'org-demo-'));
const clock = () => new Date('2026-04-02T00:00:00.000Z');
const registry = openGroupRegistry({
  file: join(directory, 'group.db'),
  clock,
  companies: [
    { tenant: 'origin', id: 'owner', group: 'G', offers: { [MAIL]: ['name', 'title', 'x_room'] } },
    { tenant: 'site', id: 'builder', group: 'G' },
    { tenant: 'vendor', id: 'supplier', group: 'outside' },
  ],
});
const apps = [];
async function start(tenant, organization, partners) {
  const app = await openDataLayer({
    tenant,
    directory,
    clock,
    organization,
    partners,
    registry,
    extra: { x_room: '归档室' },
  });
  apps.push(app);
  return app;
}
try {
  const keys = partners();
  const policy = organization('builder', [...mailGrants, ...receiptGrants], ['borrow.apply']);
  policy.borrowed = { [MAIL]: 'owner' };
  const site = await start('site', policy, keys.site);
  const owner = await start('origin', organization('owner', mailGrants, ['borrow.approve']));
  const vendor = await start('vendor', organization('supplier', shippingGrants), keys.vendor);
  const east = actor('site'),
    west = actor('site', 'west'),
    sender = actor('vendor');
  const initial = site.menu(east).map((f) => f.key);
  const id = await site.borrow(actor('site', 'head', 'chen'), 'apply', {
    object: MAIL,
    owner: 'owner',
    fields: ['name', 'title'],
    until: '2026-05-01T00:00:00.000Z',
  });
  await owner.borrow(actor('origin', 'head', 'chen'), 'approve', { id });
  const local = await submit(site, east, 'mail.register', 'reg', {
    number: 'IN-01',
    subject: '现场收料安排',
  });
  const before = site.activePosts(east).map((p) => p.name);
  const westCount = (await site.list(west, 'mail.review')).rows.length;
  const next = structuredClone(policy);
  next.version++;
  next.appointments = next.appointments.filter((a) => a.post !== 'east');
  next.appointments.push({ user: 'chen', post: 'east', from: clock().toISOString() });
  await site.publishOrganization(next);
  const successor = actor('site', 'east', 'chen');
  const original = (await site.read(successor, 'mail.review', local.id, 1)).operator.user.name;
  assert.throws(() => site.menu(east), /INACTIVE_POST/);
  assert.equal(westCount, 0);
  const first = await submit(vendor, sender, 'shipping.create', 'create', {
    number: 'SHIP-01',
    product: '钢管',
    pieces: 12,
    internal: '不随单发送',
  });
  const transfer = async (doc, action) => {
    const packet = await vendor.send(sender, {
      id: doc.id,
      to: 'builder',
      expectedVersion: doc.rowVersion,
      action,
    });
    const ack = await site.receive(successor, packet, 'accept');
    assert.deepEqual(await site.receive(successor, packet, 'accept'), ack);
    await vendor.acknowledge(ack);
    return site.statistics(successor, 'receipt.review', 'quantity');
  };
  const issued = await transfer(first, 'issue');
  const second = await submit(
    vendor,
    sender,
    'shipping.amend',
    'correct',
    { product: '钢管', pieces: 16 },
    first,
  );
  const corrected = await transfer(second, 'correct');
  const cancelled = await transfer(second, 'cancel');
  assert.deepEqual([issued.total, corrected.total, cancelled.total], [12, 16, 0]);
  const rows = (await site.list(successor, 'receipt.review')).rows;
  assert.equal(rows.length, 1);
  console.log(
    JSON.stringify(
      {
        集团借用: {
          批准前: initial,
          批准后: site.menu(successor).map((f) => f.key),
          可用登记字段: Object.keys(site.describe(successor, 'mail.register').head),
        },
        岗位交接: {
          原兼岗: before,
          乙项目可见收文: westCount,
          原经办: original,
          接任人: site.directory(successor).user.name,
        },
        跨企业收料: {
          签收件数: issued.total,
          更正件数: corrected.total,
          撤销后件数: cancelled.total,
          保留单据: rows.length,
          最终状态: rows[0].values.status,
        },
      },
      null,
      2,
    ),
  );
} finally {
  for (const app of apps) await app.close();
  registry.close();
  await rm(directory, { recursive: true, force: true });
}
