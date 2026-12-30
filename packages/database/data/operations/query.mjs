// Read-only, bounded query plans. Only this module builds SQL, on the existing
// ObjectStack connection and service queue. No SQL fragments come from report authors.
import { projection } from '../schema/reports.mjs';
import { isPostgres, rowsFor } from './sql.mjs';
import assert from 'node:assert/strict';
import { plain } from '../units.mjs';
import { instant } from '../organization.mjs';
import { ACTION, CHANGE } from './models.mjs';
import { only, distinct, code } from './facts.mjs';

const ops = new Map(Object.entries({ eq: '=', ne: '<>', gt: '>', gte: '>=', lt: '<', lte: '<=' }));
const owner = {
  $definitionVersion: "json_extract(r.owner_address, '$.array.version')",
  $company: 'r.owner_company',
  $array: 'r.org_array_id',
  $ownerDepartment: 'r.owner_department',
  $ownerPost: 'r.owner_post',
  $ownerDuty: "json_extract(r.owner_address, '$.duty.id')",
  $number: 'r.matter_no',
  $state: 'r.state',
};
const action = {
  ...owner,
  $event: 'r.name',
  $at: 'r.happened_at',
  $action: 'r.kind',
  $operatorDepartment: 'r.operator_department',
  $operatorPost: 'r.operator_post',
  $operatorDuty: "json_extract(r.operator_info, '$.duty.id')",
  $user: 'r.operator_user',
  $day: "date(r.happened_at, '+8 hours')",
  $month: "strftime('%Y-%m', r.happened_at, '+8 hours')",
};
const current = { ...owner, $event: 'r.last_event', $lastAt: 'r.last_at' };
const pgOwner = {
  ...owner,
  $definitionVersion: "(r.owner_address::jsonb #>> '{array,version}')::bigint",
  $ownerDuty: "(r.owner_address::jsonb #>> '{duty,id}')",
};
const pgAction = {
  ...action,
  ...pgOwner,
  $operatorDuty: "(r.operator_info::jsonb #>> '{duty,id}')",
  $day: "to_char((r.happened_at::timestamptz AT TIME ZONE 'UTC') + interval '8 hours','YYYY-MM-DD')",
  $month: "to_char((r.happened_at::timestamptz AT TIME ZONE 'UTC') + interval '8 hours','YYYY-MM')",
};
const pgCurrent = { ...current, ...pgOwner };
const shape = ['arrayId', 'arrayIds', 'grain', 'where'];
function pagination({ limit = 30, offset = 0 }) {
  assert.ok(
    Number.isSafeInteger(limit) &&
      limit > 0 &&
      limit <= 100 &&
      Number.isSafeInteger(offset) &&
      offset >= 0 &&
      offset < Number.MAX_SAFE_INTEGER - 101,
    'INVALID_PAGE',
  );
  return { limit, offset };
}
function source(access, plan, tenant, pg, detail = false) {
  const { arrays } = access;
  const ids = plan.arrayIds === undefined ? [plan.arrayId] : plan.arrayIds;
  assert.ok(
    distinct(ids) &&
      ids.length &&
      ids.length <= 32 &&
      !(Object.hasOwn(plan, 'arrayIds') && Object.hasOwn(plan, 'arrayId')),
    'INVALID_ARRAY_SELECTION',
  );
  // Bind a server-projected, already authorized set. JSON row keys are
  // whitelisted against the schema, even for predicates and aggregations.
  const isBase = ids.length === 1 && typeof ids[0] === 'string' && ids[0].startsWith('base:');
  let spec, independent, field, table, params, filters;
  const events = plan.grain === 'actions';
  const module = ids.length === 1 && typeof ids[0] === 'string' && ids[0].startsWith('module:');
  let order,
    having = '';
  if (module) {
    const binding = access.reports.get(ids[0]);
    assert.ok(binding, 'ARRAY_FORBIDDEN');
    assert.ok(plan.grain === 'current' || plan.grain === 'original', 'INVALID_GRAIN');
    ({ table, field, spec, params, filters, order, having } = projection(
      binding,
      tenant,
      pg,
      detail,
      plan.grain === 'original',
    ));
  } else if (isBase) {
    const base = access.baseArrays().find((a) => 'base:' + a.key === ids[0]);
    assert.ok(base, 'ARRAY_FORBIDDEN');
    assert.equal(plan.grain, 'current', 'INVALID_GRAIN');
    spec = { key: ids[0] };
    independent = false;
    table = pg
      ? '(SELECT value,ordinality-1 AS key FROM jsonb_array_elements(?::jsonb) WITH ORDINALITY)'
      : 'json_each(?)';
    params = [JSON.stringify(base.rows)];
    filters = ['1=1'];
    const roles = {
      user: { $user: 'id' },
      appointment: { $user: 'user', $ownerDepartment: 'department', $ownerPost: 'post' },
      post: { $ownerPost: 'id', $ownerDepartment: 'department' },
      department: { $ownerDepartment: 'id' },
      company: { $company: 'id' },
    };
    field = (key) => {
      assert.ok(typeof key === 'string', 'INVALID_FIELD');
      const k = roles[base.key]?.[key] ?? key;
      assert.ok(code(k) && Object.hasOwn(base.fields, k), 'UNIT_READ_FORBIDDEN');
      return {
        ...base.fields[k],
        sql: pg ? `(r.value->>'${k}')` : "json_extract(r.value, '$." + k + "')",
      };
    };
  } else {
    const grants = ids.map((id) => arrays.get(id));
    assert.ok(
      grants.every((g) => g?.read.length),
      'ARRAY_FORBIDDEN',
    );
    ({ spec, independent } = grants[0].model);
    assert.ok(
      grants.every((g) => g.model.spec === spec),
      'MIXED_DEFINITIONS',
    );

    assert.ok(events || (plan.grain === 'current' && !independent), 'INVALID_GRAIN');
    const { columns } = grants[0].model;
    const logCurrent = !events && !spec.object;
    const dimensions = logCurrent
      ? { ...(pg ? pgOwner : owner), $event: 'r.name', $lastAt: 'r.happened_at' }
      : pg
        ? events
          ? pgAction
          : pgCurrent
        : events
          ? action
          : current;
    table = events || logCurrent ? ACTION : spec.object;
    field = function (key) {
      assert.equal(typeof key, 'string', 'INVALID_FIELD');
      if (key === '$definitionVersion') return { sql: dimensions[key], type: 'integer' };
      if (Object.hasOwn(dimensions, key)) return { sql: dimensions[key], type: 'text' };
      assert.ok(code(key) && grants.every((g) => g.read.includes(key)), 'UNIT_READ_FORBIDDEN');
      // Unit keys are published codes only. The unique event+unit index yields at most
      // one row. Never multiply an operation by its number of changed units.
      const delta = pg
        ? "(d.delta::jsonb->>'after')" +
          (['integer', 'minutes'].includes(spec.fields[key].type) ? '::bigint' : '')
        : "json_extract(d.delta, '$.after')";
      const sql = events
        ? `(SELECT ${delta} FROM ${CHANGE} d
      WHERE d.organization_id=r.organization_id AND d.org_array_id=r.org_array_id
      AND d.event_key=r.name AND d.unit_key='${key}')`
        : columns && Object.hasOwn(columns, key)
          ? `r."${key}"`
          : `(SELECT ${delta} FROM ${CHANGE} d
          WHERE d.organization_id=r.organization_id AND d.org_array_id=r.org_array_id
          AND d.matter_no=r.matter_no AND d.unit_key='${key}' ORDER BY d.sequence_no DESC LIMIT 1)`;
      return { ...spec.fields[key], sql };
    };

    filters = ['r.organization_id = ?', 'r.org_array_id IN (' + ids.map(() => '?').join(',') + ')'];
    // Select the head BEFORE applying user filters. An old state must never
    // resurrect a completed matter or multiply measures by the step count.
    if (logCurrent)
      filters.push(`NOT EXISTS (SELECT 1 FROM ${ACTION} newer
      WHERE newer.organization_id=r.organization_id AND newer.org_array_id=r.org_array_id
      AND newer.matter_no=r.matter_no AND newer.sequence_no>r.sequence_no)`);
    params = [tenant, ...ids];
  }
  const { where = [] } = plan;
  assert.ok(Array.isArray(where) && where.length <= 16, 'INVALID_FILTER');
  for (const filter of where) {
    assert.ok(only(filter, ['field', 'op', 'value']), 'INVALID_FILTER');
    const f = field(filter.field);
    if (filter.op === 'missing' || filter.op === 'present') {
      assert.ok(!Object.hasOwn(filter, 'value'), 'INVALID_FILTER');
      filters.push(f.sql + (filter.op === 'missing' ? ' IS NULL' : ' IS NOT NULL'));
      continue;
    }
    assert.ok(ops.has(filter.op), 'INVALID_FILTER');
    const v = filter.value;
    assert.ok(
      ['integer', 'minutes'].includes(f.type)
        ? Number.isSafeInteger(v)
        : typeof v === 'string' && v.length <= 1024 && !v.includes('\0'),
      'INVALID_FILTER',
    );
    if (['$at', '$lastAt'].includes(filter.field)) instant(v);
    filters.push(f.sql + ' ' + ops.get(filter.op) + ' ?');
    params.push(v);
  }
  return {
    field,
    spec,
    events,
    independent,
    isBase,
    module,
    order,
    having,
    params,
    from: `FROM ${table} r WHERE ${filters.join(' AND ')}`,
  };
}

function measure(src, item) {
  assert.ok(only(item, ['op', 'field']), 'INVALID_MEASURE');
  if (item.op === 'count' && item.field === undefined)
    return { sql: 'COUNT(*)', unit: src.isBase || src.module ? '条' : src.events ? '次' : '笔' };
  const f = src.field(item.field);
  if (item.op === 'count')
    return {
      sql: `COUNT(${f.sql})`,
      unit: src.isBase || src.module ? '条' : src.events ? '次' : '笔',
    };
  assert.ok(
    ['integer', 'minutes'].includes(f.type) && ['sum', 'min', 'max'].includes(item.op),
    'INVALID_MEASURE',
  );
  // Amendments are replacement values, not increments.
  assert.ok(!src.events || src.independent || item.op !== 'sum', 'USE_CURRENT_FOR_SUM');
  const unit = f.type === 'minutes' ? '分钟' : f.unit;
  assert.ok(unit, 'UNIT_REQUIRED');
  return { sql: `${item.op}(CAST(${f.sql} AS BIGINT))`, unit };
}

function calculations(units, formulas, variables) {
  assert.ok(Array.isArray(formulas) && formulas.length <= 12, 'INVALID_CALCULATION');
  const rules = [];
  for (const f of formulas) {
    assert.ok(
      only(f, ['as', 'op', 'left', 'right']) && code(f.as) && !units.has(f.as) && units.has(f.left),
      'INVALID_CALCULATION',
    );
    const { as, op, left, right } = f;
    const l = units.get(left),
      r = units.get(right);
    if (op === 'add' || op === 'sub') {
      assert.ok(l === r, 'INCOMPATIBLE_UNITS');
      units.set(as, l);
    } else if (op === 'div') {
      assert.ok(r, 'INVALID_CALCULATION');
      units.set(as, l === r ? '比值' : l + '/' + r);
    } else {
      assert.ok(
        op === 'scale' && typeof right === 'number' && Number.isFinite(right),
        'INVALID_CALCULATION',
      );
      units.set(as, l);
    }
    rules.push((row) => {
      const a = row[left],
        b = op === 'scale' ? right : row[right];
      const value =
        a == null || b == null || (op === 'div' && b === 0)
          ? null
          : op === 'add'
            ? a + b
            : op === 'sub'
              ? a - b
              : op === 'div'
                ? a / b
                : a * b;
      assert.ok(
        value === null || (Number.isFinite(value) && Math.abs(value) <= Number.MAX_SAFE_INTEGER),
        'TOTAL_OVERFLOW',
      );
      row[as] = value;
    });
  }
  return (row) => {
    for (const key of variables)
      assert.ok(row[key] === null || Number.isSafeInteger(row[key]), 'TOTAL_OVERFLOW');
    for (const apply of rules) apply(row);
    return row;
  };
}

export function createQueries({ db, tenant, session, queued }) {
  const pg = isPostgres(db);
  async function run(plan, sql, params) {
    const { limit, offset } = pagination(plan);
    // Driver SQL has no automatic tenant filter. Every source() binds both IDs.
    const rows = await rowsFor(db, sql + ' LIMIT ? OFFSET ?', [...params, limit + 1, offset]);
    return { rows: rows.slice(0, limit), next: rows.length > limit ? offset + limit : null };
  }
  async function queryRows(actor, plan) {
    assert.ok(
      only(plan, [...shape, 'select', 'limit', 'offset']) &&
        distinct(plan.select) &&
        plan.select.length &&
        plan.select.length <= 48,
      'INVALID_SELECTION',
    );
    const src = source(session(actor), plan, tenant, pg, true);
    const select = [...new Set(['$event', ...plan.select])];
    // A base row ordinal is a display key only. Do not join it to a real event.
    const fields = select.map(
      (key) =>
        (src.isBase && key === '$event' ? 'CAST(r.key AS TEXT)' : src.field(key).sql) +
        ' AS "' +
        key +
        '"',
    );
    const order = src.module
      ? src.order
      : src.isBase
        ? 'r.key'
        : src.events
          ? 'r.happened_at, r.org_array_id, r.matter_no, r.sequence_no, r.name'
          : 'r.org_array_id, r.matter_no';
    return run(plan, `SELECT ${fields.join(', ')} ${src.from} ORDER BY ${order}`, src.params);
  }

  async function combine(actor, plan) {
    assert.ok(only(plan, ['sources', 'groupBy', 'calculate', 'limit', 'offset']), 'INVALID_PLAN');
    const { sources, groupBy = [], calculate = [] } = plan;
    assert.ok(
      Array.isArray(sources) &&
        sources.length &&
        sources.length <= 12 &&
        distinct(groupBy) &&
        groupBy.length <= 6,
      'INVALID_PLAN',
    );
    const access = session(actor);
    const units = new Map();
    const inputs = sources.map((s) => {
      assert.ok(
        only(s, [...shape, 'measures']) && plain(s.measures) && Object.keys(s.measures).length,
        'INVALID_SOURCE',
      );
      const src = source(access, s, tenant, pg);
      const measures = new Map();
      for (const [key, item] of Object.entries(s.measures)) {
        assert.ok(
          code(key) && !groupBy.includes(key) && !units.has(key) && units.size < 32,
          'INVALID_ALIAS',
        );
        const metric = measure(src, item);
        measures.set(key, metric.sql);
        units.set(key, metric.unit);
      }
      const dimensions = groupBy.map((key) => src.field(key).sql);
      return { ...src, measures, dimensions };
    });
    // Business field names and action codes have meaning only inside a definition.
    if (new Set(inputs.map((x) => x.spec.key)).size > 1)
      assert.ok(
        groupBy.every(
          (k) =>
            (Object.hasOwn(action, k) && !['$number', '$state', '$action'].includes(k)) ||
            inputs.every(
              (x) =>
                x.module &&
                x.spec.group === inputs[0].spec.group &&
                x.spec.units[k]?.column &&
                x.spec.units[k].column === inputs[0].spec.units[k]?.column &&
                x.spec.units[k].present === inputs[0].spec.units[k]?.present,
            ),
        ),
        'INCOMPATIBLE_DIMENSION',
      );
    const names = [...units.keys()];
    const compute = calculations(units, calculate, names);
    const dims = groupBy.map((k) => '"' + k + '"');
    const group = dims.length ? ' GROUP BY ' + dims.join(', ') : '';
    const parts = inputs.map((src) => {
      const cols = src.dimensions.map((expr, i) => expr + ' AS ' + dims[i]);
      for (const key of names)
        cols.push((src.measures.get(key) ?? (pg ? 'NULL::numeric' : 'NULL')) + ' AS "' + key + '"');
      const positions = dims.map((_, i) => i + 1);
      return (
        `SELECT ${cols.join(', ')} ${src.from}` +
        (dims.length ? ' GROUP BY ' + positions.join(',') : '') +
        src.having
      );
    });
    // Each alias belongs to one input. Fold sparse, pre-aggregated rows by
    // shared IDs, preserving absent groups as NULL instead of a made-up zero.
    const cols = [...dims, ...names.map((key) => `MAX("${key}") AS "${key}"`)];
    const sql =
      `SELECT ${cols.join(', ')} FROM (${parts.join(' UNION ALL ')})${group}` +
      (dims.length ? ' ORDER BY ' + dims.map((d) => (pg ? d + ' NULLS FIRST' : d)).join(', ') : '');
    const page = await run(
      plan,
      sql,
      inputs.flatMap((s) => s.params),
    );
    return { ...page, rows: page.rows.map(compute), units: Object.fromEntries(units) };
  }
  return { queryRows: queued(queryRows), combine: queued(combine) };
}
