// One source of truth for physical field keys and their business constraints.
// Labels are presentation metadata. Never derive field or table names from a label.
import { ObjectSchema, Field } from '@objectstack/spec/data';
import assert from 'node:assert/strict';

export const STAFF = 'gwy_employee',
  DOC = 'gwy_overtime',
  LINE = 'gwy_overtime_line',
  EVENT = 'gwy_outbox',
  RELEASE = 'gwy_form_release',
  MAIL = 'gwy_incoming',
  AUDIT = 'gwy_form_revision';

const text = (label, max = 80) => ({ type: 'text', label, max });
const key = (label) => ({ ...text(label, 48), unique: true });
const link = (label, target) => ({ type: 'lookup', label, target });
const object = (label, grain, fields) => ({ label, grain, version: 1, fields });
export const core = {
  [STAFF]: object('员工', '每个员工号一人', { name: key('员工号'), department: text('当前部门') }),
  [DOC]: object('加班申请', '每个单号一条当前记录', {
    name: key('单号'),
    employee: link('员工', STAFF),
    department: text('提交时部门'),
    state: { type: 'select', label: '状态', values: ['draft', 'pending', 'approved', 'cancelled'] },
    revision: { type: 'integer', label: '已生效的业务版本' },
  }),
  [LINE]: object('加班明细', '每条工作明细一个稳定行号', {
    name: key('明细号'),
    request: link('申请单', DOC),
    work_day: { type: 'day', label: '工作日' },
    requested_minutes: { type: 'minutes', label: '申请分钟' },
    approved_minutes: { type: 'minutes', label: '核定分钟' },
  }),
  [EVENT]: object('待投递事件', '每个有效单据版本一条', {
    name: key('事件标识'),
    request: link('申请单', DOC),
    revision: { type: 'integer', label: '业务版本' },
    body: { type: 'json', label: '完整快照' },
    dispatch: { ...text('投递状态'), required: false },
  }),
};
export function catalog(extra = {}) {
  const mail = object('收文', '每个登记号一条当前记录', {
    name: key('登记号'),
    title: text('文件名称', 100),
    opinion: { ...text('批示意见', 200), required: false },
  });
  for (const [code, label] of Object.entries(extra)) {
    assert.match(code, /^x_[a-z][a-z0-9_]{0,39}$/);
    assert.ok(typeof label === 'string' && label.trim(), 'INVALID_LABEL');
    mail.fields[code] = { ...text(label, 80), required: false };
  }
  return {
    ...core,
    [MAIL]: mail,
    [RELEASE]: object('不可变表单发布包', '每个内容摘要一行', {
      name: { ...text('发布摘要', 64), unique: true },
      form_key: text('表单'),
      definition: { type: 'json', label: '表单与对象版本' },
    }),
    [AUDIT]: object('表单写入历史', '每次成功命令一条，按请求号去重', {
      name: key('请求号'),
      fingerprint: text('请求摘要'),
      object_key: text('业务对象'),
      record_id: text('记录 ID'),
      row_version: { type: 'integer', label: '记录版本' },
      actor: text('操作人'),
      form_key: text('表单'),
      saved_at: { type: 'instant', label: '记录时间' },
      release_id: link('表单发布包', RELEASE),
      payload: { type: 'json', label: '写后快照' },
    }),
  };
}

const indexes = {
  [LINE]: [{ name: 'ix_lines_request', fields: ['organization_id', 'request', 'name', 'id'] }],
  [EVENT]: [{ name: 'ix_outbox_pending', fields: ['organization_id', 'dispatch', 'name', 'id'] }],
  [AUDIT]: [
    {
      name: 'ux_form_revision',
      fields: ['organization_id', 'object_key', 'record_id', 'row_version'],
      unique: 'global',
    },
  ],
  [DOC]: [
    {
      name: 'ix_overtime_dept',
      fields: ['organization_id', 'department', 'name', 'id'],
    },
    {
      name: 'ix_overtime_self',
      fields: ['organization_id', 'employee', 'name', 'id'],
    },
  ],
};
const fields = {
  text: (f, o) => Field.text(o),
  day: (f, o) => Field.date(o),
  instant: (f, o) => Field.datetime(o),
  json: (f, o) => Field.textarea(o),
  integer: (f, o) => Field.number(o),
  minutes: (f, o) => Field.number(o),
  lookup: (f, o) => Field.lookup(f.target, o),
  select: (f, o) =>
    Field.select(
      f.values.map((value) => ({ label: value, value })),
      o,
    ),
};
export function compileObjects(definitions) {
  return Object.entries(definitions).map(([name, d]) => {
    const columns = {};
    for (const [code, f] of Object.entries(d.fields)) {
      assert.ok(Object.hasOwn(fields, f.type), 'UNKNOWN_UNIT');
      if (f.type === 'lookup') assert.ok(Object.hasOwn(definitions, f.target), 'UNKNOWN_TARGET');
      columns[code] = fields[f.type](f, {
        label: f.label,
        required: f.required ?? true,
        unique: f.unique ?? false,
      });
    }
    return ObjectSchema.parse({ name, label: d.label, fields: columns, indexes: indexes[name] });
  });
}
