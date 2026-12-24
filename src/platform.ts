import { openDatabase } from '@ideal-link/database'
import type { Source, Plan } from '@ideal-link/database'
import { mkdir, readFile, rename, writeFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import assert from 'node:assert/strict'
import { initial, seeds } from './seed.ts'
import { actors } from './model.ts'
import type { Trace, View, Org } from './model.ts'
export type RequestBody = { actor: string; op: string; input?: any }
async function load(file: string): Promise<Org | undefined> {
  try {
    return JSON.parse(await readFile(file, 'utf8'))
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e
  }
}
async function save(file: string, body: Org) {
  await writeFile(file + '.tmp', JSON.stringify(body, null, 2), { mode: 0o600, flush: true })
  await rename(file + '.tmp', file)
}
export async function openPlatform(folder: string) {
  await mkdir(folder, { recursive: true })
  const file = join(folder, 'organization.json'),
    pending = join(folder, 'pending.json')
  const staged = await load(pending)
  const saved = await load(file)
  let org = staged ?? saved ?? initial()
  // The SDK accepts the current policy or publishes the next one. Roll forward a
  // staged version after a process crash, including a crash just after commit.
  const db = await openDatabase({ directory: folder, tenant: 'demo', organization: org })
  const getClient = (actor: string) => {
    const active = actors(org).find((a) => a.id === actor)
    assert(active, 'INACTIVE_POST')
    return db.forActor({ userId: active.userId, postId: active.postId })
  }
  try {
    if (!saved) {
      for (const [i, row] of seeds.entries()) {
        await getClient(row.actor).recordFact({
          requestId: 'example_' + i,
          arrayId: row.arrayId,
          definitionVersion: 1,
          action: 'submit',
          values: row.values,
        })
      }
      await save(file, org)
    }
    if (staged) await rename(pending, file)
  } catch (e) {
    await db.close()
    throw e
  }
  let queue: Promise<unknown> = Promise.resolve()
  let blocked = false
  async function handle({ actor, op, input }: RequestBody) {
    assert(!blocked, 'RESTART_REQUIRED')
    const trace: Trace[] = []
    async function sdk<T>(method: string, args: unknown, fn: () => T | Promise<T>) {
      const start = performance.now()
      const result = await fn()
      trace.push({ method, args, result, ms: Math.round((performance.now() - start) * 10) / 10 })
      return result
    }
    const admin = actor === 'admin'
    if (op === 'state') {
      const arrays = admin
        ? []
        : await sdk('arrayDirectory', [], () => getClient(actor).arrayDirectory())
      const value: View = {
        actors: actors(org),
        company: org.company.name,
        version: org.version,
        arrays,
        ...(admin ? { config: structuredClone(org) } : {}),
      }
      return { value, trace }
    }
    if (op === 'preview' || op === 'publish') {
      assert(admin, 'ADMIN_REQUIRED')
      const next: Org = structuredClone(input)
      assert(Array.isArray(next?.factDefinitions) && Array.isArray(next.arrays), 'INVALID_POLICY')
      assert(next.version === org.version + 1, 'STALE_POLICY')
      const preview = await sdk('previewOrganization', { version: next.version }, () =>
        db.previewOrganization(next),
      )
      if (op === 'preview') return { value: preview, trace }
      await save(pending, next)
      try {
        await sdk('publishOrganization', { version: next.version }, () => db.publishOrganization(next))
      } catch (e) {
        await rm(pending, { force: true })
        throw e
      }
      org = next
      try {
        await rename(pending, file)
      } catch {
        blocked = true
        throw Error('RESTART_REQUIRED')
      }
      return { value: preview, trace }
    }
    assert(!admin, 'SELECT_ACTOR')
    const client = getClient(actor)
    if (op === 'record') {
      const value = await sdk('recordFact', { ...input, values: Object.keys(input.values ?? {}) }, () =>
        client.recordFact(input),
      )
      return { value, trace }
    }
    if (op === 'history') {
      const value = await sdk('unitHistory', input, () =>
        client.unitHistory(input.arrayId, input.key, input.before),
      )
      return { value, trace }
    }
    if (op === 'event') {
      const q = { arrayId: input.arrayId, eventId: input.eventId }
      const events = await sdk('listOperations', q, () => client.listOperations(q))
      const event = events.rows[0]
      if (!event) return { value: null, trace }
      const historic = await sdk('arrayDirectory', [event.address.policy], () =>
        client.arrayDirectory(event.address.policy),
      )
      const labels = historic.find((a) => a.address.array.id === event.arrayId)?.fields
      return { value: { ...event, labels }, trace }
    }
    if (op === 'report') {
      const { arrayId, where, offset = 0, measure, group } = input
      const entry = (await sdk('arrayDirectory', [], () => client.arrayDirectory())).find(
        (a) => a.address.array.id === arrayId,
      )
      assert(entry && Object.keys(entry.fields).length, 'ARRAY_FORBIDDEN')
      const source: Source = { arrayId, grain: 'actions', where }
      const detail = {
        ...source,
        select: ['$at', '$user', '$operatorPost', '$definitionVersion', ...Object.keys(entry.fields)],
        limit: 15,
        offset,
      }
      const plan: Plan = {
        sources: [
          {
            ...source,
            measures: {
              records: { op: 'count' },
              ...(measure ? { total: { op: 'sum', field: measure } } : {}),
            },
          },
        ],
        groupBy: group ? [group] : [],
        limit: 100,
      }
      const rows = await sdk('queryRows', detail, () => client.queryRows(detail))
      const totals = await sdk('combine', plan, () => client.combine(plan))
      return { value: { rows, totals }, trace }
    }
    if (op === 'directory') {
      return { value: await sdk('baseArrays', [], () => client.baseArrays()), trace }
    }
    throw Error('UNKNOWN_ACTION')
  }
  return {
    run(body: RequestBody) {
      const next = queue.then(() => handle(body))
      queue = next.catch(() => {})
      return next
    },
    async close() {
      await queue
      await db.close()
    },
  }
}
