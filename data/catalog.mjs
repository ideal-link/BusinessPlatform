// One source of truth for physical field keys and their business constraints.
// Labels are presentation metadata. Never derive field or table names from a label.
import { ObjectSchema, Field } from '@objectstack/spec/data';
import assert from 'node:assert/strict';
import { operationalModels, operationalIndexes } from './operations/models.mjs';

export const STAFF = 'gwy_employee',
  DOC = 'gwy_overtime',
  LINE = 'gwy_overtime_line',
  EVENT = 'gwy_outbox',
  RELEASE = 'gwy_form_release',
  MAIL = 'gwy_incoming',
  SHIPPING = 'gwy_shipping',
  RECEIPT = 'gwy_receipt',
  POLICY = 'gwy_org_policy',
  TRANSFER = 'gwy_transfer',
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
  const result = {
    ...core,
    ...operationalModels,
    [MAIL]: mail,
    [SHIPPING]: object('供应商送货单', '每张送货单一行', {
      name: key('送货单号'),
      goods: text('货品'),
      pieces: { type: 'integer', label: '送货件数' },
      memo: { ...text('内部备注'), required: false },
    }),
    [RECEIPT]: object('项目收料单', '每个来源公司、来源单据一行', {
      name: key('本地单号'),
      supplier: text('供应商'),
      external_no: text('送货单号'),
      material: text('材料'),
      quantity: { type: 'integer', label: '收料件数' },
      state: text('状态'),
    }),
    [POLICY]: object('组织配置版本', '每次受信发布一行', {
      name: key('版本号'),
      version_no: { type: 'integer', label: '策略版本' },
      body: { type: 'json', label: '组织、任职、职责及权限' },
    }),
    [TRANSFER]: object('企业交换凭证', '每个方向每个消息一行', {
      name: { ...text('消息标识', 64), unique: true },
      direction: text('方向'),
      stream: text('来源单据摘要'),
      sequence_no: { type: 'integer', label: '交换序号' },
      packet: { type: 'json', label: '签名报文' },
      ack: { type: 'json', label: '签名回执', required: false },
      local_id: { ...text('本地记录'), required: false },
      operator: { type: 'json', label: '操作时岗位' },
    }),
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
  for (const name of [DOC, MAIL, SHIPPING, RECEIPT]) {
    const current = result[name];
    result[name] = {
      ...current,
      fields: {
        ...current.fields,
        producer_department: { ...text('产生部门'), required: false },
        producer_post: { ...text('产生岗位'), required: false },
        producer_user: { ...text('产生人员'), required: false },
      },
    };
  }
  return result;
}

const indexes = {
  ...operationalIndexes,
  [TRANSFER]: [
    {
      name: 'ux_transfer_stream',
      fields: ['organization_id', 'direction', 'stream', 'sequence_no'],
      unique: 'global',
    },
  ],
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
for (const name of [DOC, MAIL, SHIPPING, RECEIPT]) {
  for (const column of ['producer_department', 'producer_post', 'producer_user']) {
    (indexes[name] ??= []).push({
      name: 'ix_' + name + '_' + column,
      fields: ['organization_id', column, 'name', 'id'],
    });
  }
}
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
    return ObjectSchema.parse({
      name,
      label: d.label,
      fields: columns,
      indexes: indexes[name]?.filter((i) =>
        i.fields.every((k) => ['id', 'organization_id'].includes(k) || Object.hasOwn(columns, k)),
      ),
    });
  });
}
