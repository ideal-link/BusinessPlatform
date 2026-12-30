import assert from 'node:assert/strict'
import { isDeepStrictEqual } from 'node:util'
import { commandGuard, outsideCommand } from './command-guard.ts'
import { openTenantRegistry } from './local.adapter.ts'
import type { RegistryRepository, RegistryCommand } from '@ideal-link/database'
import type { Model, Values } from '@ideal-link/database/schema'
import type { Grant, Verify } from '../auth/grants.ts'
import { audit, member, resource } from './registry-models.ts'
import { checkMember, checkResource, provisioning, revoke, subjectKey } from './provisioning.ts'
import type { Change, ProvisionPlan, Receipt, ResourceKey } from './provisioning.ts'

type Options = Parameters<typeof openTenantRegistry>[0]
type Rule = {
  model: Model
  allow(action: 'create' | 'get' | 'update', id: string | undefined, values: Values): boolean
}
type Versions = Record<string, string>
type Occupancy = 'free' | 'registered' | 'occupied'
export interface Permit {
  // Stable server decision version, including the object and model scope.
  version: string
  rules: Rule[]
  plan?: ProvisionPlan
  change?: Change
  inspect?: Receipt
  deadline?: number
  versions?: Versions
}
export interface RegistryPolicy {
  verify: Verify
  authorize(grant: Grant, requestKey: string): Promise<Permit>
  revalidate(grant: Grant, version: string, bindings: Versions): Promise<boolean>
  existing?(grant: Grant, normalizedKey: string): Promise<Occupancy>
  now(): Promise<number>
}
export interface AccountUnit {
  model(definition: Model): RegistryRepository
  now(): Promise<number>
  existing(credit: string): Promise<Occupancy>
  fence(deadline: number, versions: Versions): void
  tenant?: Omit<ReturnType<typeof provisioning>, 'finish'>
  revoke?(): ReturnType<typeof revoke>
}
export interface AccountCommands {
  atomic<I extends object, T>(grant: Grant, command: RegistryCommand<I>,
    work: (tx: AccountUnit, input: I) => Promise<T>): Promise<T>
  audit(grant: Grant, outcome: 'rejected' | 'rollback'): Promise<string>
  readAudit(grant: Grant, id: string): Promise<{ trace: string; outcome: string }>
  lookup(grant: Grant, key: ResourceKey): Promise<Receipt>
  inspect(grant: Grant, receipt: Receipt): Promise<{ state: string; revision: number }[]>
}

function decision(g: Grant, outcome: string) {
  return { custodian: g.id, trace_ref: g.trace, origin: g.origin, purpose: g.purpose, outcome }
}

// One composition-root registration per shared namespace. The feature gets
// only AccountCommands, never the registry or the authority that issues grants.
export async function openAccountCommands(
  owner: string, options: Options,
  policy: RegistryPolicy,
) {
  const models = options.models.map(m => {
    assert(m.owner === owner, 'MODEL_FORBIDDEN')
    return { ...m }
  })
  const registry = await openTenantRegistry({
    ...options, models: [...models, ...[resource, member, audit].map(model =>
      ({ owner, model, principal: 'custodian' }))],
  })
  const bind = (accountId: string) => registry.bind({ owner, accountId })
  const commands: AccountCommands = {
    async audit(g, outcome) {
      outsideCommand()
      await policy.verify(g)
      assert(outcome === 'rejected' || outcome === 'rollback', 'INVALID_OUTCOME')
      return bind(g.id).model(audit).create(decision(g, outcome))
    },
    async readAudit(g, id) {
      outsideCommand()
      await policy.verify(g)
      const row = await bind(g.id).model(audit).get(id)
      return { trace: String(row.trace_ref), outcome: String(row.outcome) }
    },
    async lookup(g, key) {
      outsideCommand()
      const expected = structuredClone(key)
      await policy.verify(g)
      const { inspect: r } = await policy.authorize(g, expected.resourceKey)
      assert(r && r.application === expected.application && r.generation === expected.generation &&
        r.resourceKey === expected.resourceKey && r.tenant === expected.tenant &&
        r.companyId === expected.companyId && r.planDigest === expected.planDigest, 'RESOURCE_UNKNOWN')
      const snapshot = structuredClone(r)
      await commands.inspect(g, snapshot)
      return snapshot
    },
    async inspect(g, receipt) {
      outsideCommand()
      const r = structuredClone(receipt)
      await policy.verify(g)
      const permit = await policy.authorize(g, r.resourceKey)
      assert(permit.inspect, 'INSPECT_DENIED')
      assert(isDeepStrictEqual(r, permit.inspect), 'RESOURCE_MISMATCH')
      if (g.origin !== 'person')
        assert(g.target === r.application && g.generation === r.generation, 'JOB_SCOPE')
      return bind(r.custodian).transaction(async tx => {
        await policy.verify(g)
        await checkResource(tx, r)
        const rows = []
        for (const m of r.members) {
          const { revision, state } = await checkMember(tx, r.tenant, m)
          rows.push({ revision: Number(revision), state: String(state) })
        }
        assert(permit.version && await policy.revalidate(g, permit.version, { ...permit.versions }) === true,
          'BINDING_CHANGED')
        if (permit.deadline !== undefined)
          assert(await policy.now() < permit.deadline, 'TRANSACTION_EXPIRED')
        await policy.verify(g)
        return rows
      })
    },
    async atomic<I extends object, T>(g: Grant, command: RegistryCommand<I>,
      work: (tx: AccountUnit, input: I) => Promise<T>) {
      outsideCommand()
      const { requestId, input } = structuredClone(command)
      await policy.verify(g)
      const permit = await policy.authorize(g, requestId)
      const { rules, ...decisionData } = permit
      const { plan, change, version, versions = {} } = structuredClone(decisionData)
      assert(version && !(change && (plan || rules.length)), 'INVALID_SCOPE')
      assert(g.purpose !== 'inspect', 'READ_ONLY')
      if (plan && g.origin !== 'person') {
        assert(['activation', 'replay'].includes(g.purpose) && g.target === plan.application &&
          g.generation === plan.generation, 'JOB_SCOPE')
      }
      if (change && g.origin !== 'person') {
        assert(g.target === change.receipt.application &&
          g.generation === change.receipt.generation, 'JOB_SCOPE')
      }
      let deadline = permit.deadline ?? Infinity
      function fence(limit: number, expected: Versions) {
        assert(Number.isFinite(limit), 'INVALID_DEADLINE')
        deadline = Math.min(limit, deadline)
        for (const [key, v] of Object.entries(expected)) {
          assert(key && typeof v === 'string' && v.length, 'INVALID_BINDING')
          assert(!Object.hasOwn(versions, key) || versions[key] === v, 'BINDING_CHANGED')
          Object.defineProperty(versions, key, { value: v, enumerable: true, configurable: true })
        }
      }
      const clock = async () => {
        const time = await policy.now()
        assert(Number.isFinite(time), 'CLOCK_UNAVAILABLE')
        return time
      }
      async function existing(credit: string) {
        assert(policy.existing, 'OCCUPANCY_UNAVAILABLE')
        const state = await policy.existing(g, subjectKey(credit))
        assert(['free', 'occupied', 'registered'].includes(state), 'OCCUPANCY_UNAVAILABLE')
        return state
      }
      const validate = async () => {
        await policy.verify(g)
        assert(await policy.revalidate(g, version, { ...versions }) === true, 'BINDING_CHANGED')
        await policy.verify(g)
        assert(await clock() < deadline, 'TRANSACTION_EXPIRED')
      }
      await validate()
      const tenantGrant = plan && {
        tenant: plan.tenant, companyId: plan.companyId, subjectKey: subjectKey(plan.credit),
      }
      const client = registry.bind({
        owner, accountId: change?.receipt.custodian ?? g.id, tenantGrant,
      })
      // Fingerprint contains stable identity and scope, never a session secret.
      // Version the fingerprint, never the request key. An old receipt without
      // replay conditions must conflict rather than silently run again.
      const snapshot = { protocol: 2, site: g.site ?? null, revision: g.revision ?? null,
        input, actor: g.id, origin: g.origin, purpose: g.purpose,
        version, versions: { ...versions }, target: g.target ?? null, generation: g.generation ?? null,
        plan: plan ?? null, change: change ?? null }
      let executed = false
      const result = await client.transaction({ requestId, input: snapshot }, async (tx, args) => {
        executed = true
        const guard = commandGuard()
        const setup = plan && provisioning(tx, plan, g.id)
        let revoked = false
        await validate()
        if (plan) assert(await existing(plan.credit) === 'free', 'SUBJECT_UNAVAILABLE')
        const unit: AccountUnit = {
          tenant: setup && {
            reserve: guard.step(setup.reserve),
            initialize: guard.step(setup.initialize),
            link: guard.step(setup.link),
            authorize: guard.step(setup.authorize),
          },
          revoke: change && guard.step(async () => {
            const result = await revoke(tx, change)
            revoked = true
            return result
          }),
          model: definition => guard.sync(() => {
            const rule = rules.find(r => r.model === definition)
            assert(rule && models.some(m => m.model === definition), 'MODEL_FORBIDDEN')
            const repo = tx.model(definition)
            return {
              create: guard.step(async (values: Values) => {
                const data = structuredClone(values)
                assert(rule.allow('create', undefined, data) === true, 'ROW_FORBIDDEN')
                return repo.create(data)
              }),
              get: guard.step(async (id: string) => {
                const row = await repo.get(id)
                assert(rule.allow('get', id, row) === true, 'ROW_FORBIDDEN')
                return row
              }),
              update: guard.step(async (id: string, where: Values, values: Values) => {
                const data = structuredClone(values)
                assert(rule.allow('update', id, data) === true, 'ROW_FORBIDDEN')
                return repo.update(id, where, data)
              }),
            }
          }),
          now: guard.step(clock),
          existing: guard.step(existing),
          fence: (limit, expected) => guard.sync(() => fence(limit, expected)),
        }
        const value = await guard.run(() => work(unit, args.input))
        const links = setup?.finish() ?? []
        assert(!change || revoked, 'REVOCATION_REQUIRED')
        await tx.model(audit).create(decision(g, 'success'))
        await validate()
        // Private SDK receipt. Only the original value crosses the feature port.
        return {
          deadline: deadline === Infinity ? null : deadline,
          versions, links,
          ...(value === undefined ? {} : { value }),
        }
      }).catch((error: unknown) => {
        // The SDK rethrows its first statement error after rollback. Expose
        // the exact conflict token without assertion details to HTTP adapters.
        if (plan && error instanceof Error && error.message.split('\n', 1)[0] === 'TENANT_CONFLICT')
          throw new Error('TENANT_CONFLICT')
        throw error
      })
      if (!executed) {
        // The SDK skips work on replay. Restore all dynamic restrictions, then
        // check current authority and any newly provisioned links again.
        if (result.deadline !== null) fence(result.deadline, result.versions)
        if (plan) {
          await bind(g.id).transaction(async tx => {
            assert(result.links.length === plan.links.length, 'INCOMPLETE_BINDINGS')
            for (const { ref, person } of result.links) {
              const link = plan.links.find(m => m.person === person)
              assert(link, 'MEMBER_MISMATCH')
              const row = await checkMember(tx, plan.tenant, { ...link, ref, revision: 1 })
              assert(row.state === 'active' && row.revision === 1, 'MEMBER_REVOKED')
            }
          })
        }
        await validate()
      }
      return result.value as T
    },
  }
  return { owner, commands: Object.freeze(commands), close: () => registry.close() }
}
