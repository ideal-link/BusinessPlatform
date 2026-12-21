// Read-only views of a published organization. They carry explicit links but
// never expose arbitrary attributes, grants, or a directory of other employees.
const common = { id: '编码', name: '名称' };
const schemas = {
  company: ['企业', common],
  department: ['部门', { ...common, company: '所属企业', parent: '上级部门' }],
  post: ['岗位', { ...common, department: '所属部门' }],
  user: ['人员', common],
  appointment: ['任职', { user: '人员', post: '岗位', from: '生效时间', until: '失效时间' }],
  function: ['部门职能', { ...common, department: '承担部门' }],
  postFunction: ['岗位职能', { ...common, post: '岗位', parent: '来源职能' }],
  duty: ['岗位职责', { ...common, parent: '来源岗位职能' }],
};

export function baseArrays(policy, rows) {
  return structuredClone(
    Object.entries(schemas).map(([key, [label, labels]]) => ({
      key,
      label,
      policy,
      fields: Object.fromEntries(
        Object.entries(labels).map(([field, title]) => [
          field,
          { label: title, type: ['from', 'until'].includes(field) ? 'instant' : 'text' },
        ]),
      ),
      rows: rows[key].map((item) =>
        Object.fromEntries(Object.keys(labels).map((k) => [k, item[k] ?? null])),
      ),
    })),
  );
}
