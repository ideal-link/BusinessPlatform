// Published server-side bindings. UI layout and control UUIDs are deliberately absent.
import assert from 'node:assert/strict';
import { DOC, LINE, MAIL, STAFF, SHIPPING, RECEIPT } from './catalog.mjs';
import { normalize, plain } from './units.mjs';

const view = (field, label) => ({ field, label });
const edit = (field, options = {}) => ({ field, write: true, ...options });
export function bindings(extra = {}) {
  const custom = Object.fromEntries(
    Object.keys(extra).map((code) => [code, edit(code, { optional: true })]),
  );
  const mail = {
    number: view('name'),
    subject: view('title', '来文标题'),
    opinion: view('opinion'),
  };
  const info = { number: view('name'), status: view('state'), department: view('department') };
  const lines = {
    line: view('name'),
    day: view('work_day'),
    requested: view('requested_minutes'),
    approved: view('approved_minutes'),
  };
  const overtime = (role, scope, action, head, items) => ({
    object: DOC,
    version: 1,
    role,
    scope,
    action,
    head,
    person: { object: STAFF, via: 'employee', fields: { code: view('name') } },
    items: { object: LINE, via: 'request', fields: items },
  });
  return {
    'shipping.create': {
      object: SHIPPING,
      version: 1,
      role: 'supplier',
      scope: 'tenant',
      action: 'create',
      head: {
        number: edit('name'),
        product: edit('goods'),
        pieces: edit('pieces'),
        internal: edit('memo', { optional: true }),
      },
    },
    'shipping.amend': {
      object: SHIPPING,
      version: 1,
      role: 'supplier',
      scope: 'tenant',
      action: 'patch',
      head: {
        number: view('name'),
        product: edit('goods'),
        pieces: edit('pieces'),
        internal: edit('memo', { optional: true }),
      },
    },
    'receipt.review': {
      object: RECEIPT,
      version: 1,
      role: 'receiver',
      scope: 'tenant',
      action: 'read',
      head: {
        number: view('name'),
        supplier: view('supplier'),
        shippingNo: view('external_no'),
        material: view('material'),
        quantity: view('quantity'),
        status: view('state'),
      },
    },
    'mail.register': {
      object: MAIL,
      version: 1,
      role: 'clerk',
      scope: 'tenant',
      action: 'create',
      head: { number: edit('name'), subject: edit('title', { max: 60 }), ...custom },
    },
    'mail.sign': {
      object: MAIL,
      version: 1,
      role: 'director',
      scope: 'tenant',
      action: 'patch',
      head: { ...mail, opinion: edit('opinion') },
    },
    'mail.review': {
      object: MAIL,
      version: 1,
      role: 'auditor',
      scope: 'tenant',
      action: 'read',
      head: mail,
    },
    'ot.apply': overtime(
      'employee',
      'self',
      'apply',
      { ...info, number: edit('name') },
      { ...lines, day: edit('work_day'), requested: edit('requested_minutes') },
    ),
    'ot.approve': overtime('manager', 'department', 'approve', info, {
      ...lines,
      approved: edit('approved_minutes'),
    }),
    'ot.correct': overtime('manager', 'department', 'correct', info, {
      ...lines,
      approved: edit('approved_minutes'),
    }),
    'ot.cancel': overtime('manager', 'department', 'cancel', info, lines),
    'ot.review': overtime('hr', 'tenant', 'read', info, lines),
  };
}

function resolve(definition, controls, writable) {
  const resolved = {};
  const writes = new Set();
  assert.ok(definition, 'UNKNOWN_OBJECT');
  for (const [alias, control] of Object.entries(controls)) {
    const field = definition.fields[control.field];
    assert.ok(Object.hasOwn(definition.fields, control.field), 'UNKNOWN_TAG');
    assert.ok(
      Object.keys(control).every((k) => ['field', 'label', 'max', 'write', 'optional'].includes(k)),
      'UNSUPPORTED_OVERRIDE',
    );
    if (control.optional) assert.equal(field.required, false, 'WEAKENED_CONSTRAINT');
    if (control.write) {
      assert.ok(writable, 'READ_ONLY_BINDING');
      assert.ok(!writes.has(control.field), 'DUPLICATE_WRITER');
      writes.add(control.field);
    }
    if (control.max !== undefined)
      assert.ok(
        field.type === 'text' &&
          Number.isSafeInteger(control.max) &&
          control.max > 0 &&
          control.max <= field.max,
        'WEAKENED_CONSTRAINT',
      );
    resolved[alias] = {
      ...field,
      ...control,
      label: control.label ?? field.label,
      write: control.write === true,
    };
  }
  return resolved;
}

export function publishForms(catalog, forms) {
  return Object.fromEntries(
    Object.entries(forms).map(([key, form]) => {
      assert.ok(typeof form.role === 'string' && form.role.length > 0, 'UNKNOWN_ROLE');
      assert.ok(['self', 'department', 'tenant'].includes(form.scope), 'UNKNOWN_SCOPE');
      assert.ok(Number.isSafeInteger(form.version) && form.version > 0, 'INVALID_FORM_VERSION');
      assert.ok(Object.hasOwn(catalog, form.object), 'UNKNOWN_OBJECT');
      const primary = catalog[form.object];
      assert.ok(
        ['create', 'patch', 'apply', 'approve', 'correct', 'cancel', 'read'].includes(form.action),
        'UNKNOWN_COMMAND',
      );
      if (['apply', 'approve', 'correct', 'cancel'].includes(form.action)) {
        assert.ok(form.object === DOC && form.items?.object === LINE, 'INVALID_RELATION');
      }
      if (['create', 'patch'].includes(form.action)) {
        assert.ok(form.object !== DOC && !form.items && !form.person, 'INVALID_RELATION');
        if (form.action === 'patch')
          assert.ok(
            !Object.values(form.head).some((c) => c.field === 'name' && c.write),
            'IMMUTABLE_KEY',
          );
      }
      const write = form.action !== 'read';
      const result = {
        ...form,
        key,
        head: resolve(primary, form.head, write),
        objects: { [form.object]: primary.version },
      };
      for (const side of ['items', 'person']) {
        const spec = form[side];
        if (!spec) continue;
        const related = catalog[spec.object];
        const parent = side === 'items' ? related : primary;
        const target = side === 'items' ? form.object : spec.object;
        assert.equal(parent?.fields[spec.via]?.target, target, 'INVALID_RELATION');
        result.objects[spec.object] = related.version;
        result[side] = {
          ...spec,
          fields: resolve(related, spec.fields, write && side === 'items'),
        };
      }
      return [key, result];
    }),
  );
}

function decode(controls, input) {
  assert.ok(plain(input), 'INVALID_FIELDS');
  const out = {};
  for (const k of Object.keys(input))
    assert.ok(Object.hasOwn(controls, k) && controls[k].write, 'NOT_WRITABLE');
  for (const [alias, field] of Object.entries(controls)) {
    if (!field.write) continue;
    if (field.optional && !Object.hasOwn(input, alias)) continue;
    assert.ok(Object.hasOwn(input, alias), 'MISSING_FIELD');
    out[field.field] = normalize(field, input[alias]);
  }
  return out;
}

// The row key selects a line. It never authorizes changing the line identity.
export function decodeForm(form, values) {
  assert.ok(plain(values), 'INVALID_FIELDS');
  const { items, ...head } = values;
  const record = decode(form.head, head);
  const writingItems = form.items && Object.values(form.items.fields).some((f) => f.write);
  if (!writingItems) {
    assert.ok(!Object.hasOwn(values, 'items'), 'NOT_WRITABLE');
    return { record };
  }
  assert.ok(Array.isArray(items) && items.length > 0 && items.length <= 100, 'BAD_LINE_COUNT');
  return {
    record,
    lines: items.map((row) => {
      assert.ok(plain(row), 'INVALID_FIELDS');
      if (form.action === 'apply') return decode(form.items.fields, row);
      const { line, ...rest } = row;
      assert.ok(typeof line === 'string' && line.length > 0, 'LINE_ID_REQUIRED');
      return { name: line, ...decode(form.items.fields, rest) };
    }),
  };
}

export const project = (fields, row) =>
  Object.fromEntries(Object.entries(fields).map(([k, f]) => [k, row[f.field] ?? null]));
export function projectForm(form, snapshot) {
  const data = project(form.head, snapshot.head);
  if (form.person) data.person = project(form.person.fields, snapshot.person);
  if (form.items) data.items = snapshot.items.map((item) => project(form.items.fields, item));
  return data;
}
