// Run with Node 24. This example only opens a temporary SQLite database.
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDatabase } from '@ideal-link/database';
import { defineModel, field } from '@ideal-link/database/schema';
import { config } from './sdk.mjs';

export const owner = 'enterprise.stock';
export const arrayId = 'module:inventory:issue';
export const buyer = { userId: 'lin', postId: 'buyer' };
export const manager = { userId: 'ma', postId: 'manager' };

export const issue = defineModel({
  name: 'issue',
  classification: { kind: 'business' },
  versions: [
    {
      version: 1,
      add: { qty: field.integer(), amount_cents: field.integer() },
      reporting: {
        key: 'inventory',
        label: '库存领用',
        arrays: {
          issue: {
            label: '领用记录',
            at: 'created_at',
            units: {
              quantity: { column: 'qty', label: '领用数量', unit: '件' },
              amount: { column: 'amount_cents', label: '领用金额', unit: '分' },
            },
          },
        },
      },
    },
  ],
});

export async function authorize(db) {
  for (const scope of ['platform', 'product', 'enterprise']) {
    const { revision, target, organizationVersion } = await db.resources.catalog(scope);
    await db.resources.execute(scope, {
      key: 'inventory',
      revision,
      op: 'reportAccess',
      requestId: 'stock_' + revision,
      ...(scope === 'enterprise'
        ? {
            organizationVersion,
            posts: [
              { post: 'buyer', scope: 'department', access: 'summary' },
              { post: 'manager', scope: 'department', access: 'detail' },
            ],
          }
        : { target, access: 'detail', minimum: 1 }),
    });
  }
}

export function totals(client, grain) {
  return client.combine({
    sources: [
      {
        arrayId,
        grain,
        measures: {
          records: { op: 'count' },
          pieces: { op: 'sum', field: 'quantity' },
          cents: { op: 'sum', field: 'amount' },
        },
      },
    ],
    groupBy: ['$ownerDepartment', '$day'],
  });
}

if (import.meta.main) {
  const incomplete = structuredClone(issue);
  delete incomplete.versions[0].reporting.arrays.issue.units.amount;
  assert.throws(() => defineModel(incomplete), /UNMAPPED_BUSINESS_FIELDS amount_cents/);
  console.log('已拦截未映射的领用金额 amount_cents');
  const directory = await mkdtemp(join(tmpdir(), 'inventory-'));
  const db = await openDatabase({
    directory,
    tenant: 'site',
    organization: config(),
    schemas: { models: [{ owner, model: issue }], mode: 'apply' },
  });
  try {
    await authorize(db);
    const { id } = await db
      .forActor(buyer)
      .model(owner, issue)
      .create({ qty: 9, amount_cents: 10000 });
    const reviewer = db.forActor(manager);
    assert.ok(await reviewer.model(owner, issue).update(id, { qty: 9 }, { qty: 14 }));
    const original = await totals(reviewer, 'original');
    const current = await totals(reviewer, 'current');
    const events = await reviewer.moduleHistory({ arrayId, recordId: id });
    assert.equal(original.rows[0].pieces, 9);
    assert.equal(current.rows[0].pieces, 14);
    assert.equal(events.rows[1].operator.user.id, manager.userId);
    console.table(
      events.rows.map((e) => ({
        操作: e.action === 'create' ? '登记' : '修改',
        经办人: e.operator.user.name,
        岗位: e.operator.post.name,
        发生时间: e.at,
        原值: e.changes.quantity.before,
        新值: e.changes.quantity.after,
      })),
    );
    console.log(
      '登记时',
      original.rows[0].pieces,
      '件，当前',
      current.rows[0].pieces,
      '件，金额保持',
      current.rows[0].cents,
      '分',
    );
  } finally {
    await db.close();
    await rm(directory, { recursive: true, force: true });
  }
}
