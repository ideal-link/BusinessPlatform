import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import type { Organization, RegistryModels, RegistryTransaction } from '@ideal-link/database'
import { member, resource } from './registry-models.ts'

export type Link = { account: string; person: string; binding: string }
export type MemberRef = Link & { ref: string; revision: number }
export type ResourceKey = {
  application: string
  generation: number
  resourceKey: string
  planDigest: string
  tenant: string
  companyId: string
}
export type ProvisionPlan = ResourceKey & {
  credit: string
  organization: Organization
  links: Link[]
}
export type Receipt = ResourceKey & {
  custodian: string
  ref: string
  members: MemberRef[]
  organizationVersion: number
  authorizationVersion: number
}
export type Change = { receipt: Receipt; ref: string; revision: number; state: 'paused' | 'removed' }

export function subjectKey(credit: string) {
  const code = credit.trim().toUpperCase()
  assert(/^[0-9A-Z]{18}$/.test(code), 'INVALID_SUBJECT')
  return createHash('sha256').update(code).digest('hex')
}
function proof(r: Omit<Receipt, 'ref'>) {
  return createHash('sha256').update(JSON.stringify([
    r.custodian, r.tenant, r.companyId, r.application, r.generation, r.resourceKey, r.planDigest,
    r.organizationVersion, r.authorizationVersion,
    r.members.map(m => [m.ref, m.revision, m.account, m.person, m.binding]),
  ])).digest('hex')
}
export async function checkResource(tx: RegistryModels, r: Receipt) {
  const row = await tx.model(resource).get(r.ref)
  assert(row.proof === proof(r), 'RESOURCE_MISMATCH')
}
export async function checkMember(tx: RegistryModels, tenant: string, m: MemberRef) {
  const row = await tx.model(member).get(m.ref)
  assert(row.tenant === tenant && row.account_ref === m.account && row.person_ref === m.person &&
    row.binding === m.binding, 'MEMBER_MISMATCH')
  return { state: row.state, revision: row.revision }
}
export async function revoke(tx: RegistryModels, change: Change) {
  const { receipt, ref, revision, state } = change
  assert(state === 'paused' || state === 'removed', 'INVALID_STATE')
  await checkResource(tx, receipt)
  const m = receipt.members.find(item => item.ref === ref)
  assert(m, 'MEMBER_MISMATCH')
  const current = await checkMember(tx, receipt.tenant, m)
  assert(current.revision === revision && (current.state === 'active' ||
    (current.state === 'paused' && state === 'removed')), 'STALE_MEMBER')
  await tx.model(member).update(ref, { revision, state: current.state }, {
    state, revision: revision + 1,
    ...(state === 'removed' ? { live_person: null, live_account: null } : {}),
  })
  return { ref, state, revision: revision + 1 }
}

// No free-form organization, recipient or tenant argument from the caller.
// SDK initialization publishes the complete first organization in one step.
export function provisioning(tx: RegistryTransaction, plan: ProvisionPlan, custodian: string) {
  const { organization, links, credit: _credit, ...key } = plan
  const people = new Set(organization.people.map(p => p.id))
  assert(links.length && links.every(m => people.has(m.person) && m.binding && m.account) &&
    new Set(links.map(m => m.account)).size === links.length &&
    new Set(links.map(m => m.person)).size === links.length, 'INVALID_MEMBERS')
  let target: Awaited<ReturnType<typeof tx.createTenant>> | undefined
  let ready = false
  const members: MemberRef[] = []
  let receipt: Receipt | undefined
  return {
    async reserve() {
      target = await tx.createTenant()
      return { tenant: target.tenant, companyId: target.companyId }
    },
    async initialize() {
      assert(target, 'RESERVATION_REQUIRED')
      await target.initOrganization(organization)
      ready = true
      return { companyId: target.companyId, version: organization.version }
    },
    async link(person: string) {
      assert(ready && !receipt, 'ORGANIZATION_REQUIRED')
      const known = members.find(m => m.person === person)
      if (known) return { ...known }
      const entry = links.find(m => m.person === person)
      assert(entry, 'MEMBER_FORBIDDEN')
      const ref = await tx.model(member).create({
        custodian, tenant: key.tenant, person_ref: person, account_ref: entry.account,
        binding: entry.binding, revision: 1, state: 'active',
        live_account: entry.account, live_person: person,
      })
      const result = { ...entry, ref, revision: 1 }
      members.push(result)
      return { ...result }
    },
    async authorize() {
      assert(ready && members.length === links.length && !receipt, 'INCOMPLETE_BINDINGS')
      const data = { ...key, members, custodian, organizationVersion: organization.version,
        authorizationVersion: 1 }
      const ref = await tx.model(resource).create({
        custodian, application: key.application, generation: key.generation,
        resource_key: key.resourceKey, plan_digest: key.planDigest, tenant: key.tenant,
        company: key.companyId, proof: proof(data),
      })
      receipt = { ...data, ref }
      return structuredClone(receipt)
    },
    finish() {
      assert(receipt, 'AUTHORIZATION_REQUIRED')
      return receipt.members.map(({ ref, person }) => ({ ref, person }))
    },
  }
}

export type Terminal = { state: 'active' | 'inactive' | 'unknown'; receipt?: Receipt }
export function active(result: Terminal | undefined, receipt: Receipt) {
  assert(result?.state === 'active' && isDeepStrictEqual(result.receipt, receipt), 'INACTIVE_RESOURCE')
}
