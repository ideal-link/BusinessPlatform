import { payment, paymentChanges } from './payment.mjs';

export const RESOURCE = 'gwy_resource_revision',
  JOURNAL = 'gwy_platform_event',
  CURSOR = 'gwy_event_cursor',
  BASE = 'gwy_base_revision',
  ARRAY = 'gwy_org_array',
  ACTION = 'gwy_operation',
  CHANGE = 'gwy_unit_change';
export const definitions = new Map([
  [payment.key, { spec: payment, columns: payment.fields, transition: paymentChanges }],
]);
const text = (label, max = 80) => ({ type: 'text', label, max });
const json = (label) => ({ type: 'json', label });
const integer = (label) => ({ type: 'integer', label });
const key = (label) => ({ ...text(label, 128), unique: true });
const object = (label, grain, fields) => ({ label, grain, version: 1, fields });
const index = (name, columns, unique = false) => ({
  name,
  fields: ['organization_id', ...columns],
  ...(unique ? { unique: 'global' } : {}),
});

// The immutable address belongs to the matter. Each action has a separate operator path.
const optional = (unit) => ({ ...unit, required: false });
const address = {
  org_array_id: text('组织数组实例'),
  owner_company: text('归属公司'),
  owner_department: text('归属部门'),
  owner_post: text('责任岗位'),
  owner_address: json('发起时组织路径、职责和版本'),
  matter_no: text('事项号'),
};
export const operationalModels = {
  [RESOURCE]: object('三级资源发布', '一次配置命令一条不可变修订', {
    name: key('命令号'),
    revision_no: integer('修订号'),
    fingerprint: text('命令摘要'),
    scope_key: text('管理范围'),
    actor: text('发布人'),
    resource_key: text('数组'),
    kind: text('命令'),
    changed_at: text('时间'),
    body: json('资源快照'),
  }),
  [JOURNAL]: object('平台事件', '每次提交一条通知', {
    name: key('事件编号'),
    position_no: integer('投递顺序'),
    trace_key: text('追踪编号', 96),
    body: json('事件信封'),
  }),
  [CURSOR]: object('平台事件消费进度', '每个订阅者一个确认位置', {
    name: key('订阅者'),
    position_no: integer('最后确认位置'),
  }),
  [BASE]: object('组织基础数组修订', '每个有变化的基础对象一行', {
    name: key('修订编号'),
    base_kind: text('数组'),
    entity_key: text('对象键', 160),
    policy_version: integer('生效版本'),
    kind: text('动作'),
    changed_at: text('记录时间'),
    operator_info: json('经办身份'),
    reason: text('事由', 300),
    request_key: text('请求号'),
    fingerprint: text('命令摘要'),
    payload: json('前后值'),
  }),
  [ARRAY]: object('组织数组', '每个实例的定义或地址发生变化时一行', {
    name: key('实例版本键'),
    org_array_id: text('实例编码'),
    policy_version: integer('组织版本'),
    definition_key: text('数组定义'),
    definition: json('发布时数元及动作约束'),
    address: json('当时的组织地址'),
  }),
  [ACTION]: object('运营事件', '每次独立岗位动作或单据办理一行', {
    name: key('请求标识'),
    fingerprint: text('命令摘要'),
    ...address,
    matter_no: optional(address.matter_no),
    owner_path: text('归属部门路径', 4096),
    operator_path: text('操作部门路径', 4096),
    definition_key: text('数组定义'),
    sequence_no: optional(integer('事项内序号')),
    previous_event: { ...text('前序事件'), required: false },
    kind: text('动作'),
    state: optional(text('动作后状态')),
    happened_at: text('服务器记录时间'),
    operator_department: text('操作部门'),
    operator_post: text('操作岗位'),
    operator_user: text('经办人'),
    operator_info: json('操作时组织路径、人员、职责和版本'),
  }),
  [CHANGE]: object('数元变动', '每次实际发生变化的数元一行', {
    name: key('请求与数元'),
    org_array_id: text('组织数组实例'),
    matter_no: optional(address.matter_no),
    event_key: text('所属事件'),
    sequence_no: optional(integer('事项内序号')),
    unit_key: text('数元'),
    delta: json('原值和新值'),
  }),
};
export const operationalIndexes = {
  [RESOURCE]: [index('ux_resource_revision', ['revision_no'], true)],
  [JOURNAL]: [
    index('ux_platform_event_position', ['position_no'], true),
    index('ix_platform_event_trace', ['trace_key', 'position_no']),
  ],
  [CURSOR]: [index('ux_event_consumer', ['name'], true)],
  [BASE]: [
    index('ux_base_revision', ['base_kind', 'entity_key', 'policy_version'], true),
    index('ix_base_request', ['request_key']),
    index('ix_base_history', ['policy_version', 'name']),
  ],
  [ARRAY]: [index('ux_array_release', ['org_array_id', 'policy_version'], true)],
  [ACTION]: [
    index('ux_matter_event', ['org_array_id', 'matter_no', 'sequence_no'], true),
    index('ix_event_time', ['org_array_id', 'happened_at', 'name']),
    index('ix_event_owner', ['owner_department', 'owner_post', 'happened_at', 'name']),
    index('ix_event_operator', ['operator_department', 'operator_post', 'happened_at', 'name']),
    index('ix_event_owner_path', ['owner_path', 'happened_at']),
    index('ix_event_operator_path', ['operator_path', 'happened_at']),
    index('ix_event_user', ['operator_user', 'happened_at', 'name']),
    index('ix_event_kind', ['kind', 'happened_at', 'name']),
  ],
  [CHANGE]: [
    index('ux_event_unit', ['event_key', 'unit_key'], true),
    index('ix_unit_lineage', ['org_array_id', 'matter_no', 'unit_key', 'sequence_no']),
  ],
};
for (const { spec } of definitions.values()) {
  operationalModels[spec.object] = object(spec.label, '每个组织数组内每个事项一行', {
    name: key('实例和事项'),
    ...address,
    ...spec.fields,
    state: text('当前状态'),
    sequence_no: integer('当前版本'),
    last_event: text('末次事件'),
    last_at: text('末次记录时间'),
  });
  operationalIndexes[spec.object] = [
    index('ux_' + spec.key + '_matter', ['org_array_id', 'matter_no'], true),
    index('ix_' + spec.key + '_owner', ['owner_department', 'owner_post', 'matter_no']),
  ];
}
