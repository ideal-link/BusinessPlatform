import type { Authority, Grant } from './grants.ts'
import assert from 'node:assert/strict'

const actions = ['home', 'apply', 'receipt', 'history', 'copy', 'invitation', 'decide',
  'decision-receipt', 'messages', 'read', 'organizations', 'organization'] as const
export type PersonalAction = typeof actions[number]
type Handler = (grant: Grant, input: Record<string, unknown>) => Promise<unknown>
export interface PersonalPortal {
  authority: Pick<Authority, 'person'>
  actions: Partial<Record<PersonalAction, Handler>>
  // Supplied by the deploying site from the actual build manifest.
  page?: { assets: readonly string[] }
}
export const personalPrefix = '/api/enterprise/onboarding/'
export function personalRoutes(portal?: PersonalPortal) {
  const routes = new Map<string, { purpose: PersonalAction; handle: Handler }>()
  for (const purpose of actions) {
    const handle = portal?.actions[purpose]
    if (handle) routes.set(personalPrefix + purpose, { purpose, handle })
  }
  const assets = new Set(portal?.page?.assets)
  for (const path of assets) assert(/^\/assets\/[\w.-]+\.(js|css)$/.test(path), 'INVALID_ASSET')
  const deployed = !!portal?.page && routes.has(personalPrefix + 'home')
  return { routes, deployed, assets }
}

const reserved = /^(actor|op|postid|account(id)?|user(id)?|employee|tenant(id)?|companyid|adminid|principal|origin|purpose|generation|grant|tenantgrant|authorization|evidence|connection|client|session|trace(id)?|__proto__|prototype|constructor)$/i
export function personalInput(body: unknown): body is Record<string, unknown> {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return false
  const pending: object[] = [body]
  while (pending.length) {
    for (const [key, value] of Object.entries(pending.pop()!)) {
      if (reserved.test(key.replaceAll('_', '')) || key === '__proto__') return false
      if (value && typeof value === 'object') pending.push(value)
    }
  }
  return true
}
