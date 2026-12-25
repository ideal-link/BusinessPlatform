// Offline dry-run only. Inputs combine exported lineage and the submit mode.
// No network clients or write paths belong in this adapter.
import assert from 'node:assert/strict';
import { catalog, MAIL } from './catalog.mjs';
import { normalize, plain } from './units.mjs';

export const sampleMap = {
  array: 'incoming_demo',
  target: MAIL,
  tags: {
    doc_no: 'name',
    file_name: 'title',
    approval_note: 'opinion',
  },
};
function identifier(x) {
  assert.ok(typeof x === 'string' && x.length > 0 && x === x.trim(), 'MISSING_ID');
  return x;
}
export function inspectLegacy(batch, mapping = sampleMap) {
  const { tenant, source, array, rows } = batch;
  [tenant, source, array].forEach(identifier);
  assert.ok(mapping.array === array && mapping.target === MAIL, 'UNKNOWN_ARRAY');
  const fields = catalog()[mapping.target].fields;
  const names = Object.values(mapping.tags);
  assert.ok(
    new Set(names).size === names.length && names.every((k) => Object.hasOwn(fields, k)),
    'INVALID_MAPPING',
  );
  const ids = new Set(),
    groups = new Map();
  let skipped = 0;
  for (const row of rows) {
    if (row.dataSaveWay === 'undo') {
      skipped++;
      continue;
    }
    assert.ok(['generateOriginalData', 'update'].includes(row.dataSaveWay), 'UNRESOLVED_SAVE_MODE');
    const original = identifier(row.original_data_id),
      id = identifier(row._id);
    assert.ok(!ids.has(id), 'DUPLICATE_SOURCE_ID');
    ids.add(id);
    if (!groups.has(original)) groups.set(original, []);
    groups.get(original).push(row);
  }
  const plans = [],
    businessKeys = new Set();
  for (const [original, versions] of groups) {
    const roots = [],
      byPrevious = new Map();
    for (const row of versions) {
      const prev = row.sys_linked_prev_data ?? row.preDataId;
      if (row.preDataId != null && row.sys_linked_prev_data != null)
        assert.equal(row.preDataId, row.sys_linked_prev_data, 'LINK_CONFLICT');
      if (row.dataSaveWay === 'generateOriginalData') {
        assert.ok(prev == null, 'ROOT_WITH_PREDECESSOR');
        roots.push(row);
      } else {
        identifier(prev);
        assert.ok(!byPrevious.has(prev), 'FORKED_CHAIN');
        byPrevious.set(prev, row);
      }
    }
    assert.equal(roots.length, 1, 'INVALID_ROOT_COUNT');
    let row = roots[0];
    const history = [],
      current = {},
      seen = new Set();
    while (row) {
      assert.ok(!seen.has(row._id), 'CYCLIC_CHAIN');
      seen.add(row._id);
      const changed = new Set();
      assert.ok(Array.isArray(row.tagDatas), 'INVALID_TAGS');
      for (const item of row.tagDatas) {
        assert.ok(
          plain(item) && typeof item.code === 'string' && Object.hasOwn(mapping.tags, item.code),
          'UNKNOWN_TAG',
        );
        const field = mapping.tags[item.code];
        assert.ok(!changed.has(field), 'DUPLICATE_TAG');
        changed.add(field);
        const value = normalize(fields[field], item.value);
        if (field === 'name' && current.name !== undefined)
          assert.equal(value, current.name, 'BUSINESS_KEY_CHANGED');
        current[field] = value;
      }
      assert.ok(current.name && current.title, 'INCOMPLETE_RECORD');
      const next = byPrevious.get(row._id);
      if (row.sys_linked_next_data != null)
        assert.equal(row.sys_linked_next_data, next?._id, 'LINK_CONFLICT');
      history.push({ sourceId: row._id, version: history.length + 1, values: { ...current } });
      row = next;
    }
    assert.equal(history.length, versions.length, 'BROKEN_CHAIN');
    assert.ok(!businessKeys.has(current.name), 'DUPLICATE_BUSINESS_KEY');
    businessKeys.add(current.name);
    plans.push({
      sourceKey: [tenant, source, array, original],
      target: mapping.target,
      history,
      current,
    });
  }
  return { mode: 'dry-run', rows: rows.length, skipped, documents: plans.length, plans };
}
