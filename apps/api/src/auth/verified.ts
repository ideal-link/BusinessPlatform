import assert from 'node:assert/strict'
import type { Grant, Verify } from './grants.ts'

export type Binding = { account: string; version: string; evidence: string }
export type Profile = Binding & { name: string; phone: string; enabled: boolean; verified: boolean }
export interface VerifiedSource {
  // Includes account status and a non-reusable binding version even after rebind.
  current(account: string): Promise<Profile | undefined>
  consumeMatchQuota(account: string): Promise<boolean>
  exact(name: string, phone: string): Promise<Profile[]>
}
const valid = (p?: Profile): p is Profile =>
  !!(p?.enabled && p.verified && p.account && p.version && p.evidence && p.name && p.phone)

// Internal server port only. Do not serialize profiles, counts or evidence to HTTP.
export function verifiedIdentity(verify: Verify, source?: VerifiedSource) {
  async function current(g: Grant) {
    await verify(g)
    assert(g.origin === 'person', 'PERSON_REQUIRED')
    const p = await source?.current(g.id)
    assert(valid(p) && p.account === g.id, 'IDENTITY_UNVERIFIABLE')
    return p
  }
  async function consumeMatchQuota(g: Grant) {
    await current(g)
    assert(await source!.consumeMatchQuota(g.id), 'MATCH_LIMIT')
  }
  async function continuous(bindings: readonly Binding[]) {
    if (!source || !bindings.length) return false
    for (const b of bindings) {
      const p = await source.current(b.account)
      if (!valid(p) || p.account !== b.account || p.version !== b.version ||
          p.evidence !== b.evidence) return false
    }
    return true
  }
  return {
    current, consumeMatchQuota, continuous,
    async exact(g: Grant, name: string, phone: string) {
      await consumeMatchQuota(g)
      const found = await source!.exact(name, phone)
      if (!found.length) return { kind: 'none' } as const
      if (found.length !== 1) return { kind: 'multiple' } as const
      const p = found[0]
      assert(valid(p) && p.name === name && p.phone === phone && await continuous([p]),
        'IDENTITY_UNVERIFIABLE')
      await verify(g)
      const { account, version, evidence } = p
      return { kind: 'unique', same: account === g.id, binding: { account, version, evidence } } as const
    },
  }
}
