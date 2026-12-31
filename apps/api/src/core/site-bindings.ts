import { adminSites, type Site, type SiteMenu } from '@ideal-link/contracts/shared'
import { routes, standard } from './site-routes.ts'

// The trusted application host supplies contributions keyed by the owning module.
// An operation cannot be reassigned or made less restrictive by a menu declaration.
export type ActionBinding = Readonly<{
  operation: string
  mode: 'read' | 'write'
  permission: string | Readonly<Record<string, string>>
}>
export type SiteContribution = Readonly<{
  site: Site
  menus: readonly SiteMenu[]
  actions: readonly ActionBinding[]
}>
export type Contributions = Partial<Record<Site, SiteContribution>>
export type DesignationRelation = Readonly<{
  source: Site
  target: Site
  targetLabel: string
  issuerLabel: string
}>
export type DesignationScope = Readonly<{
  tenant: string
  source: Site
  accountId: string
  target: Site
}>
export interface DesignationPolicy {
  allows(scope: DesignationScope): boolean
}

// No identity, cookie or database connection crosses this adapter.
export function designationPolicy(
  relation: DesignationRelation,
  acceptedSources: readonly Site[],
  deployment: DesignationPolicy,
  business: DesignationPolicy,
): DesignationPolicy {
  const { source, target } = relation
  if (source === target || !adminSites.includes(source) || !adminSites.includes(target) ||
      !Array.isArray(acceptedSources) || !acceptedSources.includes(source) ||
      acceptedSources.some(site => !adminSites.includes(site)) ||
      typeof deployment?.allows !== 'function' || typeof business?.allows !== 'function' ||
      !relation.targetLabel?.trim() || !relation.issuerLabel?.trim())
    throw Error('INVALID_DESIGNATION_RELATION')
  return {
    allows(scope) {
      const snapshot = Object.freeze({ ...scope })
      return snapshot.source === source && snapshot.target === target &&
        !!snapshot.accountId && !!snapshot.tenant &&
        deployment.allows(snapshot) === true && business.allows(snapshot) === true
    },
  }
}

// Snapshot allowed operations at startup. Both HTTP entry points use this same map.
type BoundRoute = { site: Site; permission: string | ReadonlyMap<string, string> }

function allowedRights(rule: typeof standard[keyof typeof standard], binding: ActionBinding | undefined,
  catalog: Set<string> | undefined): BoundRoute['permission'] {
  if (binding && binding.mode !== rule.mode) throw Error('INVALID_SITE_ACTION')
  const value = binding ? binding.permission : rule.permission
  if (rule.mode === 'read') {
    if (value !== rule.permission || (catalog && !catalog.has(value))) throw Error('INVALID_SITE_RIGHT')
    return value
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw Error('INVALID_SITE_RIGHT')
  const rights = new Map(Object.entries(value))
  if (!rights.size) throw Error('INVALID_SITE_RIGHT')
  for (const [action, right] of rights) {
    const required: Readonly<Record<string, string>> = rule.permission
    if (!Object.hasOwn(required, action) || required[action] !== right || (catalog && !catalog.has(right)))
      throw Error('INVALID_SITE_RIGHT')
  }
  return rights
}

export function siteBindings(providers: Contributions = {}) {
  const byOperation = new Map<string, BoundRoute>()
  const byPath = new Map<string, BoundRoute>()
  if (Object.keys(providers).some(key => !adminSites.some(site => site === key)))
    throw Error('UNKNOWN_SITE')
  for (const site of adminSites) {
    const provider = providers[site]
    if (Object.hasOwn(providers, site) && provider?.site !== site) throw Error('INVALID_SITE_OWNER')
    const actions = new Map<string, ActionBinding>()
    for (const binding of provider?.actions ?? []) {
      if (!Object.hasOwn(routes[site], binding.operation) || actions.has(binding.operation))
        throw Error('INVALID_SITE_ACTION')
      actions.set(binding.operation, binding)
    }
    const catalog = provider && new Set(provider.menus.flatMap(menu =>
      Object.keys(menu.actions).map(action => menu.id + '.' + action)))
    for (const [op, path] of Object.entries(routes[site])) {
      if (byOperation.has(op) || byPath.has(path) || !Object.hasOwn(standard, op))
        throw Error('INVALID_SITE_ROUTE')
      const binding = actions.get(op)
      if (provider && !binding) throw Error('MISSING_SITE_ACTION')
      const permission = allowedRights(standard[op as keyof typeof standard], binding, catalog)
      const route = { site, permission }
      byOperation.set(op, route)
      byPath.set(path, route)
    }
  }
  function resolve(path: string, operation: unknown) {
    if (path !== '/api') return byPath.get(path)
    if (typeof operation === 'string') return byOperation.get(operation)
  }
  return {
    owner: (path: string, operation?: unknown) => resolve(path, operation)?.site,
    right(site: Site, path: string, operation: unknown, action: unknown) {
      const route = resolve(path, operation)
      if (route?.site !== site) return
      if (typeof route.permission === 'string') return route.permission
      if (typeof action === 'string') return route.permission.get(action)
    },
  }
}
