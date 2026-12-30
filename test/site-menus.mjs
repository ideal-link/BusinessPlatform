// V1.2 walkthrough only. These example actions must never dispatch real business operations.
import { managementMenus } from '../apps/api/build/src/auth/site-menus.js'
const menu = (id, label, extra = {}) => ({
  id,
  label,
  example: true,
  actions: { view: '查看', edit: '编辑', delete: '删除', ...extra },
})
export const walkthrough = {
  platform: [...managementMenus, menu('frontend', '服务前端管理'), menu('settings', '系统设置')],
  product: [
    { id: 'home', example: true, label: '首页', actions: { view: '查看' } },
    menu('company', '企业管理', { review: '审核' }),
    menu('subscription', '订阅记录', { export: '导出' }),
    ...managementMenus,
    menu('arrays', '数组管理'),
    menu('fields', '字段管理'),
    menu('templates', '模板管理'),
    menu('arrayTypes', '数组类型'),
    menu('packages', '数组包'),
    menu('forms', '表单名称'),
    menu('support', '客服管理'),
    menu('push', '功能推送'),
    menu('entry', '用户信息录入'),
  ],
}
