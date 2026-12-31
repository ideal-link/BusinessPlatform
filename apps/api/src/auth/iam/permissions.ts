import type { SiteMenu } from '@ideal-link/contracts/shared'
import { AccountError } from '../accounts.ts'

export function effective(catalog: string[], user?: { active: boolean; rights: string[]; isSuperAdmin?: boolean }) {
  if (!user?.active) return []
  if (user.isSuperAdmin) return catalog.slice()
  return user.rights.filter(
    (key) => catalog.includes(key) && user.rights.includes(key.split('.')[0] + '.view'),
  )
}

export function withinScope(grants: string[], requested: string[]) {
  return requested.every((key) => grants.includes(key))
}

export function requireScope(grants: string[], requested: string[]) {
  if (!withinScope(grants, requested)) throw new AccountError(403, '超出本站可授予范围')
}

export function validateRights(catalog: string[], requested?: string[]) {
  const rights = [...new Set(requested)]
  if (!requested || effective(catalog, { active: true, rights }).length !== rights.length)
    throw new AccountError(400, '权限项或查看依赖无效')
  return rights
}

export function visibleMenus(menus: readonly SiteMenu[], rights: string[]) {
  return menus.filter((m) => rights.includes(m.id + '.view')).map((m) => ({
    ...m,
    actions: Object.fromEntries(
      Object.entries(m.actions).filter(([key]) => rights.includes(m.id + '.' + key)),
    ),
  }))
}
