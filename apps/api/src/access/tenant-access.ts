import assert from 'node:assert/strict'
import type { Grant, Verify } from '../auth/grants.ts'
import type { AccountCommands } from '../data/account-commands.ts'
import { active, type Receipt, type Terminal } from '../data/provisioning.ts'

export type Scope = {
  tenant: string
  companyId: string
  department: string
  post: string
  person: string
  action: string
  range: string
  authorizationVersion: number
  organizationVersion: number
}
export interface DirectorySource {
  candidates(grant: Grant): Promise<Receipt[]>
  terminal?(receipt: Receipt): Promise<Terminal>
  // Resolve current account status, appointment, scope and action on each use.
  resolve(grant: Grant, receipt: Receipt, action: string, post?: string): Promise<Scope | undefined>
  continuous(account: string, binding: string): Promise<boolean>
}

// Never changes the process-wide tenant. No fallback from a failed new
// registration to the separately deployed legacy directory.
export function tenantAccess(verify: Verify, data: AccountCommands, source: DirectorySource) {
  async function gate(g: Grant, r: Receipt) {
    await verify(g)
    if (g.origin !== 'person')
      assert(g.target === r.application && g.generation === r.generation, 'JOB_SCOPE')
    active(await source.terminal?.(structuredClone(r)), r)
    const states = await data.inspect(g, r)
    assert(states.length === r.members.length && states.length > 0, 'INACTIVE_RESOURCE')
    for (const [i, m] of r.members.entries()) {
      assert(states[i].state === 'active' && states[i].revision === m.revision &&
        await source.continuous(m.account, m.binding), 'MEMBER_REVOKED')
    }
    await verify(g)
  }
  async function resolve(g: Grant, r: Receipt, action: string, post?: string) {
    assert(g.origin === 'person', 'PERSON_REQUIRED')
    const member = r.members.find(m => m.account === g.id)
    assert(member, 'MEMBER_FORBIDDEN')
    await gate(g, r)
    const scope = await source.resolve(g, structuredClone(r), action, post)
    assert(scope && scope.tenant === r.tenant && scope.companyId === r.companyId &&
      scope.person === member.person && scope.department && scope.post && scope.range &&
      scope.action === action && (!post || post === scope.post) &&
      scope.organizationVersion === r.organizationVersion &&
      scope.authorizationVersion === r.authorizationVersion, 'ACCESS_DENIED')
    // Scope resolution can wait on another service. Never reuse the admission
    // decision made before that wait if the tenant or its members changed.
    const selected = Object.freeze({ ...scope })
    await gate(g, r)
    return selected
  }
  return {
    async gate(g: Grant, receipt: Receipt) {
      const r = structuredClone(receipt)
      assert(g.origin !== 'person', 'JOB_REQUIRED')
      await gate(g, r)
    },
    async organizations(g: Grant) {
      await verify(g)
      assert(g.origin === 'person', 'PERSON_REQUIRED')
      const visible = []
      for (const r of structuredClone(await source.candidates(g))) {
        try {
          await resolve(g, r, 'directory')
          visible.push({ tenant: r.tenant, companyId: r.companyId })
        } catch {
          // A stale candidate is not evidence of access.
          await verify(g)
        }
      }
      return visible
    },
    async route<T>(g: Grant, tenant: string, action: string, post: string | undefined,
      execute: (scope: Readonly<Scope>) => Promise<T>) {
      await verify(g)
      assert(g.origin === 'person', 'PERSON_REQUIRED')
      const matches = (await source.candidates(g)).filter(r => r.tenant === tenant)
      assert(matches.length === 1, 'ACCESS_DENIED')
      return execute(await resolve(g, structuredClone(matches[0]), action, post))
    },
  }
}
