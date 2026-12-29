import assert from 'node:assert/strict';
import test from 'node:test';
import { defineModel, field } from '@ideal-link/database/schema';
import { registry } from '../data/schema/model.mjs';

const add = { qty: field.integer(), note: field.text() };
const event = {
  label: '入库',
  at: 'created_at',
  units: { quantity: { column: 'qty', label: '数量', unit: '件' } },
};
const reporting = { key: 'stock', label: '库存', arrays: { received: event } };
const mixed = { kind: 'mixed', reportingFields: ['qty'], privateFields: ['note'] };
const model = (classification, mapping) => ({
  name: 'stock',
  classification,
  versions: [{ version: 1, add, reporting: mapping }],
});

test('声明和注册入口都拒绝未分类模型', () => {
  const missing = { name: 'stock', versions: [{ version: 1, add }] };
  assert.throws(() => defineModel(missing), /CLASSIFICATION_REQUIRED/);
  assert.throws(
    () => registry([{ owner: 'enterprise.inventory', model: missing }]),
    /CLASSIFICATION_REQUIRED/,
  );
  assert.throws(() => defineModel(model({ kind: 'other' })), /INVALID_MODEL_CLASSIFICATION/);
});

test('经营类需要有效的数组和数元，私有类需解释且不能上报', () => {
  const business = { kind: 'business' };
  const internal = { kind: 'private', reason: '不进入报表的技术记录' };
  assert.throws(() => defineModel(model(business, reporting)), /UNMAPPED_BUSINESS_FIELDS note/);
  defineModel({
    ...model(business, reporting),
    versions: [{ version: 1, add: { qty: add.qty }, reporting }],
  });
  defineModel(model(internal));
  assert.throws(() => defineModel(model(business)), /MODEL_REPORTING_REQUIRED/);
  assert.throws(
    () => defineModel(model({ kind: 'private', reason: '  ' })),
    /INVALID_PRIVATE_MODEL/,
  );
  assert.throws(() => defineModel(model(internal, reporting)), /INVALID_PRIVATE_MODEL/);
  const empty = { ...reporting, arrays: { received: { ...event, units: {} } } };
  assert.throws(() => defineModel(model(business, empty)), /MODEL_UNITS_REQUIRED/);
});

test('混合模型覆盖所有列，防止字段遗漏、重叠或私有列参与取数', () => {
  defineModel(model(mixed, reporting));
  for (const patch of [
    { privateFields: [] },
    { privateFields: ['qty'] },
    { reportingFields: ['missing'] },
    { privateFields: ['note', 'note'] },
    { reportingFields: ['note'], privateFields: ['qty'] },
  ])
    assert.throws(() => defineModel(model({ ...mixed, ...patch }, reporting)), /MIXED_MODEL/);
  const changed = model(mixed, reporting);
  changed.versions.push({ version: 2, add: { memo: field.text({ required: false }) } });
  assert.throws(() => defineModel(changed), /INVALID_MIXED_MODEL_FIELDS/);
});
