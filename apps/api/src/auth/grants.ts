import assert from 'node:assert/strict'
import type { RequestIds } from '@ideal-link/database'

export type Grant = Readonly<{
  origin: 'person' | 'system' | 'operator'
  id: string
  trace: string
  purpose: string
  requestId: string
  site?: string
  revision?: number
  target?: string
  generation?: number
}>
export type Verify = (grant: Grant) => Promise<void>
type Work<T> = (grant: Grant) => Promise<T>
type Job = {
  id: string
  purpose: 'sweep' | 'activation' | 'inspect' | 'replay'
  target?: string
  generation?: number
}
export interface Operations {
  authorize: Verify
  record(grant: Grant, result: 'attempt' | 'denied' | 'completed' | 'failed'): Promise<void>
}

// Keep issuers at the composition root. Modules receive only the verifier.
// A copied token, a grant from a different host and a finished request all fail.
export function createAuthority(ops?: Operations) {
  const active = new WeakMap<Grant, Verify>()
  const verify: Verify = async grant => {
    const check = active.get(grant)
    assert(check, 'GRANT_EXPIRED')
    await check(grant)
    assert(active.has(grant), 'GRANT_EXPIRED')
  }
  async function run<T>(grant: Grant, check: Verify, work: Work<T>) {
    Object.freeze(grant)
    active.set(grant, check)
    try {
      await verify(grant)
      return await work(grant)
    } finally {
      active.delete(grant)
    }
  }
  return {
    verify,
    person<T>(ids: RequestIds, site: string, id: string, revision: number, purpose: string,
      check: Verify, work: Work<T>) {
      return run({ origin: 'person', site, id, revision, purpose, trace: ids.traceId,
        requestId: ids.requestId }, check, work)
    },
    async job<T>(ids: RequestIds, job: Job, work: Work<T>) {
      assert(ops && ['sweep', 'activation', 'inspect', 'replay'].includes(job.purpose), 'JOB_DENIED')
      const { purpose, id, target, generation } = job
      assert(purpose === 'sweep' ? target === undefined && generation === undefined :
        target && Number.isSafeInteger(generation) && generation! > 0, 'JOB_SCOPE')
      const grant: Grant = Object.freeze({
        origin: purpose === 'inspect' || purpose === 'replay' ? 'operator' : 'system',
        purpose, id, target, generation, trace: ids.traceId, requestId: ids.requestId,
      })
      await ops.record(grant, 'attempt')
      let allowed = false
      try {
        const result = await run(grant, g => ops.authorize(g), g => {
          allowed = true
          return work(g)
        })
        await ops.record(grant, 'completed')
        return result
      } catch (error) {
        await ops.record(grant, allowed ? 'failed' : 'denied')
        throw error
      }
    },
  }
}
export type Authority = ReturnType<typeof createAuthority>
