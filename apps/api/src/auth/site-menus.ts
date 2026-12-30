// Only trusted server adapters supply the ordered directory. Clients submit explicit keys.
export type Site = 'platform' | 'product'
export type SiteMenu = {
  id: string
  label: string
  actions: Record<string, string>
  entry?: string
  example?: boolean
}
export type SiteMenus = Record<Site, readonly SiteMenu[]>

const manage = { view: '查看', edit: '编辑', delete: '删除' }
export const managementMenus: SiteMenu[] = [
  { id: 'account', label: '账号管理', actions: manage },
  { id: 'role', label: '角色管理', actions: manage },
]
const resources = {
  id: 'resource',
  label: '数组管理',
  actions: {
    view: '查看',
    publish: '发布',
    grant: '授权',
    revoke: '撤权',
    reportAccess: '报表授权',
  },
}
const registered = [...managementMenus, resources]
export const frontendMenu: SiteMenu = {
  id: 'frontend',
  label: '服务前端管理',
  actions: { view: '查看', edit: '编辑' },
}
export const defaultMenus: SiteMenus = {
  platform: [...registered, frontendMenu],
  product: registered,
}

export function keys(menus: readonly SiteMenu[]) {
  return menus.flatMap((m) => Object.keys(m.actions).map((action) => m.id + '.' + action))
}

export function directory(menus: readonly SiteMenu[]) {
  const seen = new Set<string>()
  const valid = (s: string) => /^[a-z][a-zA-Z0-9_-]*$/.test(s)
  for (const { id, label, actions, entry, example } of menus) {
    const internal =
      (id === frontendMenu.id && !example && !entry) || registered.some((m) => m.id === id)
    if (internal ? entry || example : !entry && !example) throw Error('菜单入口无效')
    if (entry && (!/^\/[a-zA-Z0-9][a-zA-Z0-9_/-]*$/.test(entry) || example))
      throw Error('业务入口须为本站路径')
    if (
      !valid(id) ||
      seen.has(id) ||
      !label.trim() ||
      !Object.hasOwn(actions, 'view') ||
      Object.entries(actions).some(([key, text]) => !valid(key) || !text.trim())
    )
      throw Error('无效或重复的菜单与操作')
    seen.add(id)
  }
  const catalog = keys(menus)
  if (!keys(managementMenus).every((key) => catalog.includes(key)))
    throw Error('管理权限目录不完整')
  return { menus, catalog }
}
