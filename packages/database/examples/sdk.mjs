// Standalone consumer. Copy this file into a Node.js 24 project with the SDK installed.
import { openDatabase } from '@ideal-link/database';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';

export function config(version = 1) {
  const v2 = version === 2;
  const keys = v2 ? ['quantity', 'batch'] : ['quantity'];
  const grant = { actions: ['check'], read: keys, write: keys };
  return {
    version,
    company: { id: 'builder', name: '示例建设公司' },
    departments: [{ id: 'project', name: '甲项目部' }],
    posts: [
      { id: 'buyer', name: '材料员', department: 'project' },
      { id: 'manager', name: '项目经理', department: 'project' },
    ],
    people: [
      { id: 'lin', name: '小林' },
      { id: 'ma', name: '马经理' },
    ],
    appointments: [
      { user: 'lin', post: 'buyer', from: '2020-01-01T00:00:00.000Z' },
      { user: 'ma', post: 'manager', from: '2020-01-01T00:00:00.000Z' },
    ],
    factDefinitions: [
      {
        key: 'arrival',
        label: '到货清点',
        version,
        fields: {
          quantity: { type: 'integer', label: v2 ? '实收数量' : '清点数量', unit: '件' },
          ...(v2 ? { batch: { type: 'text', label: '批次', max: 30 } } : {}),
        },
        actions: { check: { label: '清点', write: keys, required: keys } },
      },
    ],
    arrays: [
      {
        id: 'goods-A',
        name: '甲项目到货',
        definition: 'arrival',
        owner: { post: 'buyer' },
        company: grant,
        departments: { project: grant },
        posts: { buyer: grant, manager: { actions: [], read: keys, write: [] } },
      },
    ],
  };
}

if (import.meta.main) {
  const directory = await mkdtemp(join(tmpdir(), 'database-client-'));
  const db = await openDatabase({ directory, tenant: 'site', organization: config() });
  try {
    const buyer = db.forActor({ userId: 'lin', postId: 'buyer' });
    const manager = db.forActor({ userId: 'ma', postId: 'manager' });
    const action = { arrayId: 'goods-A', action: 'check' };
    await buyer.recordFact({
      ...action,
      requestId: 'one',
      definitionVersion: 1,
      values: { quantity: 12 },
    });
    const next = config(2);
    console.log('变更预览', JSON.stringify(await db.previewOrganization(next)));
    await db.publishOrganization(next);
    await buyer.recordFact({
      ...action,
      requestId: 'two',
      definitionVersion: 2,
      values: { quantity: 8, batch: 'B02' },
    });
    const source = { arrayId: 'goods-A', grain: 'actions' };
    const { rows } = await manager.queryRows({
      ...source,
      select: ['$definitionVersion', 'quantity', 'batch'],
    });
    const totals = await manager.combine({
      sources: [{ ...source, measures: { pieces: { op: 'sum', field: 'quantity' } } }],
    });
    assert.equal(rows.find((r) => r.$event === 'one').batch, null);
    assert.equal(rows.find((r) => r.$event === 'two').batch, 'B02');
    assert.equal(totals.rows[0].pieces, 20);
    console.table(rows);
    console.log('两版合计', totals.rows[0].pieces, '件');
  } finally {
    await db.close();
    await rm(directory, { recursive: true, force: true });
  }
}
