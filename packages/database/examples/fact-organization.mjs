// Only data. Publishing another observation type requires no extra table or command handler.
import { paymentOrganization } from './payment-organization.mjs';

function instance(id, name, spec, post, department, writer) {
  const allowed = Object.keys(spec.fields);
  const full = () => ({
    actions: Object.keys(spec.actions),
    read: [...allowed],
    write: [...allowed],
  });
  return {
    id,
    name,
    definition: spec.key,
    owner: { post, duty: 'site-' + post },
    company: full(),
    departments: { hq: full(), projects: full(), [department]: full() },
    posts: {
      [post]: { duty: 'site-' + post, ...full(), ...writer },
      director: { duty: 'site-director', actions: [], read: [...allowed], write: [] },
    },
  };
}
export function factOrganization() {
  const policy = paymentOrganization();
  policy.functions.push({ id: 'site-work', name: '现场管理', department: 'hq', grants: [] });
  for (const [post, name] of [
    ['buyer', '到货清点'],
    ['west', '到货清点'],
    ['manager', '登记现场投入'],
    ['director', '查阅现场记录'],
  ]) {
    policy.postFunctions.push({ id: 'work-' + post, post, name: '现场管理', parent: 'site-work' });
    policy.duties.push({ id: 'site-' + post, name, parent: 'work-' + post, forms: [] });
  }
  const arrival = {
    key: 'arrival',
    label: '到货清点',
    version: 1,
    fields: {
      material: { type: 'text', label: '材料', max: 40 },
      quantity: { type: 'integer', label: '清点数量', unit: '件' },
      note: { type: 'text', label: '交接备注', max: 150 },
    },
    actions: {
      check: {
        label: '清点',
        write: ['material', 'quantity', 'note'],
        required: ['material', 'quantity'],
      },
      witness: { label: '见证到货', write: [] },
    },
  };
  const effort = {
    key: 'effort',
    label: '现场投入',
    version: 1,
    fields: {
      activity: { type: 'text', label: '工作内容', max: 20, allowed: ['卸车', '清点'] },
      duration: { type: 'minutes', label: '投入时长', unit: '分钟' },
    },
    actions: {
      log: {
        label: '登记用时',
        write: ['activity', 'duration'],
        required: ['activity', 'duration'],
      },
    },
  };
  policy.factDefinitions = [arrival, effort];
  policy.arrays.push(
    instance('goods-A', '甲项目到货清点', arrival, 'buyer', 'A', {
      read: ['material', 'quantity'],
    }),
    instance('goods-B', '乙项目到货清点', arrival, 'west', 'B', {
      write: ['material', 'quantity'],
    }),
    instance('work-A', '甲项目现场投入', effort, 'manager', 'A'),
  );
  return policy;
}
export const observations = [
  ['buyer', 'goods-A', 'check', { material: '钢管', quantity: 12, note: '模拟验收记录' }],
  ['buyer', 'goods-A', 'check', { material: '钢管', quantity: 8 }],
  ['buyer', 'goods-A', 'witness', {}],
  ['manager', 'work-A', 'log', { activity: '卸车', duration: { amount: 1, unit: 'h' } }],
  ['manager', 'work-A', 'log', { activity: '清点', duration: { amount: 30, unit: 'min' } }],
  ['west', 'goods-B', 'check', { material: '钢管', quantity: 5 }],
];
export function observation(i) {
  const [, arrayId, action, values] = observations[i];
  return { requestId: 'obs-' + (i + 1), arrayId, action, values: structuredClone(values) };
}
