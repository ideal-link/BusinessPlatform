// Fictional service-side directory. The client only selects an active post.
import { MAIL, SHIPPING, RECEIPT } from '../data/catalog.mjs';
import { generateKeyPairSync } from 'node:crypto';
export const actor = (tenant, postId = 'east', userId = 'lin') => ({ tenant, userId, postId });
export const grant = (form, array, scope, read, write = [], actions = []) => ({
  form,
  array,
  scope,
  read,
  write,
  actions,
});
export const mailGrants = [
  grant(
    'mail.register',
    MAIL,
    'department',
    ['name', 'title', 'x_room'],
    ['name', 'title', 'x_room'],
    ['execute', 'export', 'stats'],
  ),
  grant('mail.sign', MAIL, 'department', ['name', 'title', 'opinion'], ['opinion'], ['execute']),
  grant('mail.review', MAIL, 'department', ['name', 'title'], [], ['export', 'stats']),
];
export const shippingGrants = ['shipping.create', 'shipping.amend'].map((form, i) =>
  grant(
    form,
    SHIPPING,
    'department',
    ['name', 'goods', 'pieces', 'memo'],
    i ? ['goods', 'pieces', 'memo'] : ['name', 'goods', 'pieces', 'memo'],
    ['execute', 'send', 'stats'],
  ),
);
export const receiptGrants = [
  grant(
    'receipt.review',
    RECEIPT,
    'department',
    ['name', 'supplier', 'external_no', 'material', 'quantity', 'state'],
    [],
    ['receive', 'stats', 'export'],
  ),
];
export function organization(id, grants = mailGrants, powers = []) {
  const departments = [
    { id: 'hq', name: '项目管理部' },
    { id: 'A', name: '甲项目', parent: 'hq' },
    { id: 'B', name: '乙项目', parent: 'hq' },
  ];
  const posts = [
    { id: 'head', name: '部门负责人', department: 'hq' },
    { id: 'east', name: '甲项目经办', department: 'A', parent: 'head' },
    { id: 'west', name: '乙项目经办', department: 'B', parent: 'head' },
  ];
  const from = '2026-01-01T00:00:00.000Z';
  return structuredClone({
    version: 1,
    company: { id, name: id + ' 公司' },
    departments,
    posts,
    people: [
      { id: 'lin', name: '小林' },
      { id: 'chen', name: '小陈' },
    ],
    appointments: [
      { user: 'lin', post: 'east', from },
      { user: 'lin', post: 'west', from },
      { user: 'chen', post: 'head', from },
    ],
    functions: [{ id: 'manage', name: '部门业务管理', department: 'hq', grants, powers }],
    postFunctions: posts.map((p) => ({
      id: 'job-' + p.id,
      name: '业务办理',
      parent: 'manage',
      post: p.id,
    })),
    duties: posts.map((p) => ({
      id: 'duty-' + p.id,
      name: '单据处理',
      parent: 'job-' + p.id,
      forms: grants.map((g) => g.form),
      powers: p.id === 'head' ? powers : [],
    })),
  });
}
export function partners() {
  const supplier = generateKeyPairSync('ed25519'),
    builder = generateKeyPairSync('ed25519');
  return {
    vendor: {
      privateKey: supplier.privateKey,
      peers: { builder: { send: true, publicKey: builder.publicKey } },
    },
    site: {
      privateKey: builder.privateKey,
      peers: { supplier: { receive: true, publicKey: supplier.publicKey } },
    },
  };
}
export function command(app, who, form, requestId, values, prior) {
  return {
    form,
    release: app.describe(who, form).release,
    requestId,
    values,
    ...(prior ? { id: prior.id, expectedVersion: prior.rowVersion } : {}),
  };
}
export function submit(app, who, ...args) {
  return app.execute(who, command(app, who, ...args));
}
