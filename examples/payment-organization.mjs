// All names, assignments and transactions are fictional.
import { payment } from '../data/operations/payment.mjs';
const allFields = Object.keys(payment.fields);
const allActions = Object.keys(payment.actions);
function grant(actions, read = allFields) {
  return { actions: [...actions], read: [...read] };
}
const posts = [
  ['buyer', '甲项目材料员', 'A', 'lin', '小林', '申请材料付款'],
  ['manager', '甲项目经理', 'A', 'ma', '马经理', '核定材料款'],
  ['finance', '财务会计', 'finance-dept', 'zhang', '张会计', '复核付款'],
  ['cashier', '出纳', 'finance-dept', 'zhou', '周出纳', '登记支付结果'],
  ['director', '总经理', 'hq', 'li', '李总', '查看经营数据'],
  ['west', '乙项目材料员', 'B', 'chen', '小陈', '申请材料付款'],
];
export function identity(post) {
  return { tenant: 'site', userId: posts.find((p) => p[0] === post)[3], postId: post };
}
const role = (id, actions, read) => ({ duty: 'd-' + id, ...grant(actions, read) });
export function paymentOrganization() {
  const noProof = allFields.filter((k) => k !== 'proof');
  return {
    company: { id: 'builder', name: '示例建设公司' },
    version: 1,
    departments: [
      { id: 'hq', name: '总部' },
      { id: 'projects', name: '项目管理部', parent: 'hq' },
      { id: 'A', name: '甲项目部', parent: 'projects' },
      { id: 'B', name: '乙项目部', parent: 'projects' },
      { id: 'finance-dept', name: '财务部', parent: 'hq' },
    ],
    people: posts.map(([, , , id, name]) => ({ id, name })),
    posts: posts.map(([id, name, department]) => ({ id, name, department })),
    appointments: posts.map(([post, , , user]) => ({
      post,
      user,
      from: '2026-01-01T00:00:00.000Z',
    })),
    functions: [{ id: 'settle', name: '材料款结算', department: 'hq', grants: [] }],
    postFunctions: posts.map(([post]) => ({
      id: 'pf-' + post,
      name: '结算办理',
      post,
      parent: 'settle',
    })),
    duties: posts.map(([id, , , , , name]) => ({
      id: 'd-' + id,
      name,
      parent: 'pf-' + id,
      forms: [],
    })),
    arrays: [
      {
        id: 'pay-A',
        name: '甲项目材料款',
        definition: 'payment',
        owner: { post: 'buyer', duty: 'd-buyer' },
        company: grant(allActions),
        departments: {
          hq: grant(allActions),
          projects: grant(['apply', 'amend', 'approve', 'reject'], noProof),
          A: grant(['apply', 'amend', 'approve', 'reject'], noProof),
          'finance-dept': grant(['review', 'pay']),
        },
        posts: {
          buyer: role('buyer', ['apply', 'amend'], noProof),
          manager: role('manager', ['approve', 'reject'], noProof),
          finance: role('finance', ['review']),
          cashier: role('cashier', ['pay']),
          director: role('director', []),
        },
      },
      {
        id: 'pay-B',
        name: '乙项目材料款',
        definition: 'payment',
        owner: { post: 'west', duty: 'd-west' },
        company: grant(['apply']),
        departments: { hq: grant(['apply']), projects: grant(['apply']), B: grant(['apply']) },
        posts: { west: role('west', ['apply']), director: role('director', []) },
      },
    ],
  };
}
export const application = {
  payer: '示例建设公司',
  payee: '示例钢材供应商',
  purpose: '甲项目钢材款',
  currency: 'CNY',
  requested_cents: 1000000,
};
export const at = (time) => new Date('2026-12-16T' + time + ':00+08:00').toISOString();
export const steps = [
  ['09:00', 'buyer', 'apply', application],
  ['10:00', 'manager', 'approve', { approved_cents: 960000 }],
  ['11:00', 'finance', 'review', {}],
  ['14:00', 'cashier', 'pay', { paid_cents: 960000, paid_at: at('14:00'), proof: '模拟凭证-01' }],
];
export const command = (step, version) => ({
  number: '付款001',
  arrayId: 'pay-A',
  requestId: 'step-' + (version + 1),
  expectedVersion: version,
  action: step[2],
  values: structuredClone(step[3]),
});
