import type { Command } from '@ideal-link/database'
import type { Org } from '@ideal-link/contracts/model'
import { bind, definition, grant } from '@ideal-link/contracts/model'
export function initial(): Org {
  const roster = [
    ['buyer', '材料员', 'project', 'lin', '林晓'],
    ['manager', '项目经理', 'project', 'wang', '王建明'],
    ['safety', '安全员', 'project', 'zhou', '周宁'],
    ['finance', '财务会计', 'finance', 'zhang', '张敏'],
    ['cashier', '出纳', 'finance', 'chen', '陈静'],
    ['director', '总经理', 'admin', 'li', '李明远'],
    ['hr', '人事专员', 'admin', 'liu', '刘佳'],
  ]
  const org: Org = {
    company: { id: 'ideal', name: '理想建设集团' },
    version: 1,
    departments: [
      { id: 'project', name: '工程项目部' },
      { id: 'finance', name: '财务管理部' },
      { id: 'admin', name: '综合管理部' },
    ],
    posts: roster.map(([id, name, department]) => ({ id, name, department })),
    people: roster.map(([, , , id, name]) => ({ id, name })),
    appointments: roster.map(([post, , , user]) => ({
      post,
      user,
      from: '2025-01-01T00:00:00.000Z',
    })),
    factDefinitions: [
      definition(
        'arrival',
        '到货清点',
        {
          material: { label: '材料名称', type: 'text', max: 60 },
          quantity: { label: '清点数量', type: 'integer', unit: '件' },
          batch: { label: '到货批次', type: 'text', max: 40 },
          note: { label: '交接备注', type: 'text', max: 150 },
        },
        ['material', 'quantity'],
      ),
      definition(
        'hours',
        '现场工时',
        {
          task: { label: '工作内容', type: 'text', max: 60 },
          duration: { label: '投入时长', type: 'minutes', unit: '分钟' },
          day: { label: '工作日期', type: 'day' },
        },
        ['task', 'duration'],
      ),
      definition(
        'safety',
        '安全巡检',
        {
          zone: { label: '巡检位置', type: 'text', max: 60 },
          outcome: { label: '检查结果', type: 'text', max: 30, allowed: ['合格', '待整改'] },
          note: { label: '现场说明', type: 'text', max: 150 },
        },
        ['zone', 'outcome'],
      ),
      definition(
        'cost',
        '费用登记',
        {
          purpose: { label: '费用用途', type: 'text', max: 80 },
          cents: { label: '报销金额', type: 'integer', unit: '分' },
          day: { label: '发生日期', type: 'day' },
        },
        ['purpose', 'cents'],
      ),
    ],
    arrays: [],
  }
  const owners = ['buyer', 'buyer', 'safety', 'finance']
  org.factDefinitions.forEach((s, i) => {
    const a = bind(org, s, 'arr_' + s.key, owners[i], s.label)
    const keys = Object.keys(s.fields)
    a.posts.director = grant(keys, [])
    if (i < 3) a.posts.manager = grant(keys, [])
    if (i === 0) a.posts.buyer.read = keys.filter((k) => k !== 'note')
    if (i === 3) a.posts.cashier = grant(keys, [])
    org.arrays.push(a)
  })
  org.organizationManagers = ['hr']
  org.baseAccess = {}
  for (const [key, read] of Object.entries({
    department: ['id', 'name', 'parent', 'company'],
    post: ['id', 'name', 'department', 'parent'],
    user: ['id', 'name'],
    appointment: ['user', 'post', 'department', 'from', 'until'],
  })) {
    org.baseAccess[key as 'user' | 'department' | 'post' | 'appointment'] = {
      posts: {
        hr: { scope: 'company', read },
        director: { scope: 'company', read },
        manager: { scope: 'subtree', read },
      },
    }
  }
  return org
}
export const seeds: { actor: string; arrayId: string; values: Command['values'] }[] = [
  {
    actor: 'lin/buyer',
    arrayId: 'arr_arrival',
    values: { material: '钢管', quantity: 12, batch: 'A-01', note: '已核对送货单' },
  },
  {
    actor: 'lin/buyer',
    arrayId: 'arr_arrival',
    values: { material: '钢管', quantity: 8, batch: 'A-02' },
  },
  {
    actor: 'lin/buyer',
    arrayId: 'arr_hours',
    values: { task: '钢管卸货', duration: { amount: 60, unit: 'min' } },
  },
  {
    actor: 'lin/buyer',
    arrayId: 'arr_hours',
    values: { task: '清点入库', duration: { amount: 30, unit: 'min' } },
  },
  { actor: 'zhou/safety', arrayId: 'arr_safety', values: { zone: '一号仓库', outcome: '合格' } },
  { actor: 'zhang/finance', arrayId: 'arr_cost', values: { purpose: '运输费', cents: 56000 } },
]
