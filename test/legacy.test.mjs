import { test } from 'node:test';
import assert from 'node:assert/strict';
import batch from '../examples/legacy.json' with { type: 'json' };
import { inspectLegacy } from '../data/legacy.mjs';

test('顺链整理乱序行，继承未修改的标签，引用行不撤销', () => {
  const out = inspectLegacy(batch);
  assert.equal(out.skipped, 1);
  assert.equal(out.documents, 1);
  const [doc] = out.plans;
  assert.deepEqual(doc.sourceKey, ['sample', 'legacy_demo', 'incoming_demo', 'origin-a']);
  assert.deepEqual(
    doc.history.map((x) => x.sourceId),
    ['v1', 'v2'],
  );
  assert.deepEqual(doc.current, { name: 'IN-1', title: '四月值班安排', opinion: '交办公室办理' });
  assert.equal(doc.history[0].values.opinion, undefined);
  assert.notDeepEqual(
    doc.sourceKey,
    inspectLegacy({ ...batch, source: 'other' }).plans[0].sourceKey,
  );
});
test('阻止断链、分叉、重复 ID 和指针冲突', () => {
  for (const [change, error] of [
    [(rows) => rows.push({ ...rows[0], _id: 'v3' }), /FORKED_CHAIN/],
    [(rows) => rows.push(rows[0]), /DUPLICATE_SOURCE_ID/],
    [(rows) => (rows[0].preDataId = 'X'), /LINK_CONFLICT/],
    [(rows) => (rows[1].sys_linked_next_data = 'missing'), /LINK_CONFLICT/],
    [(rows) => rows.splice(1, 1), /INVALID_ROOT_COUNT/],
    [
      (rows) => rows.push({ ...rows[0], _id: 'v3', preDataId: 'x', sys_linked_prev_data: 'x' }),
      /BROKEN_CHAIN/,
    ],
  ]) {
    const sample = structuredClone(batch);
    change(sample.rows);
    assert.throws(() => inspectLegacy(sample), error);
  }
});
test('不推断未知保存方式、来源、业务键或标签', () => {
  for (const [change, error] of [
    [(row) => delete row.original_data_id, /MISSING_ID/],
    [(row) => delete row.dataSaveWay, /UNRESOLVED_SAVE_MODE/],
    [(row) => (row.tagDatas[0].code = 'unknown'), /UNKNOWN_TAG/],
    [(row) => (row.tagDatas[0].code = 'doc_no'), /BUSINESS_KEY_CHANGED/],
    [(row) => row.tagDatas.push(row.tagDatas[0]), /DUPLICATE_TAG/],
  ]) {
    const sample = structuredClone(batch);
    change(sample.rows[0]);
    assert.throws(() => inspectLegacy(sample), error);
  }
  assert.throws(() => inspectLegacy({ ...batch, array: 'other' }), /UNKNOWN_ARRAY/);
});

test('旧记录按标签上限校验，不套用新登记表的较短上限', () => {
  const source = structuredClone(batch);
  source.rows[1].tagDatas[1].value = '字'.repeat(80);
  assert.equal(inspectLegacy(source).plans[0].current.title.length, 80);
  source.rows[1].tagDatas[1].value = '字'.repeat(101);
  assert.throws(() => inspectLegacy(source), /INVALID_TEXT/);
});
