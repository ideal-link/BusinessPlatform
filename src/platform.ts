import { openDatabase } from '@ideal-link/database'
import type { Source, Plan } from '@ideal-link/database'
import { mkdir, readFile, rename, stat } from 'node:fs/promises'
import { isDeepStrictEqual } from 'node:util'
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
export async function openPlatform(folder: string) {
  await mkdir(folder, { recursive: true })
  const file = join(folder, 'organization.json'),
    pending = join(folder, 'pending.json')
  const staged = await load(pending)
  const saved = await load(file)
  const existing = await stat(join(folder, 'demo.sqlite')).then(
    (s) => s.size > 0,
    (e) => {
      if (e.code !== 'ENOENT') throw e
      return false
    },
  )
  // 0.4 used a sidecar for recovery. On subsequent starts the SDK restores
  // organization data from its own committed row revisions.
  const db = await openDatabase({
    directory: folder,
    tenant: 'demo',
    organization: staged ?? saved ?? initial(),
    resume: !staged,
  })
  const snapshot = async () => (await db.organization.snapshot()) as Org
  let org = await snapshot()
  const getClient = (actor: string) => {
    const active = actors(org).find((a) => a.id === actor)
    assert(active, 'INACTIVE_POST')
    return db.forActor({ userId: active.userId, postId: active.postId })
  }
  try {
    if (!saved && !existing && !staged) {
      for (const [i, row] of seeds.entries()) {
        await getClient(row.actor).recordFact({
          requestId: 'example_' + i,
          arrayId: row.arrayId,
          definitionVersion: 1,
          action: 'submit',
          values: row.values,
        })
      }
    }
    if (staged) await rename(pending, pending + '.imported')
    if (saved) await rename(file, file + '.imported')
  } catch (e) {
    await db.close()
    throw e
  }
  let queue: Promise<unknown> = Promise.resolve()

  async function handle({ actor, op, input }: RequestBody) {
    const trace: Trace[] = []
    async function sdk<T>(method: string, args: unknown, fn: () => T | Promise<T>) {
      const start = performance.now()
      const result = await fn()
      trace.push({ method, args, result, ms: Math.round((performance.now() - start) * 10) / 10 })
      return result
    }
    const admin = actor === 'admin'
    if (op === 'state') {
      if (admin) org = await sdk('organization.snapshot', [], snapshot)
      const client = admin ? null : getClient(actor)
      const catalog = client ? await sdk('catalog', [], () => client.catalog()) : []
      const arrays = client ? await sdk('arrayDirectory', [], () => client.arrayDirectory()) : []
      const references: View['references'] = {}
      if (client) {
        for (const a of client.baseArrays()) {
          if (a.fields.id && a.fields.name)
            references[a.key] = a.rows.map((r) => ({ id: String(r.id), name: String(r.name) }))
        }
      }
      const value: View = {
        actors: actors(org).filter((a) => admin || a.id === actor),
        company: org.company.name,
        version: org.version,
        arrays,
        catalog,
        references,
        ...(admin
          ? { config: structuredClone(org), definitions: db.organization.definitions() }
          : {}),
      }
      return { value, trace }
    }
    if (op === 'orgPreview' || op === 'orgExecute' || op === 'orgHistory') {
      assert(admin, 'ADMIN_REQUIRED')
      if (op === 'orgHistory')
        return {
          value: await sdk('organization.history', input, () => db.organization.history(input)),
          trace,
        }
      // Named local demo operator. A production host must supply an authenticated
      // administrator or a delegated, active organization manager.
      const operator = { adminId: 'demo-admin', name: '平台管理员' }
      if (op === 'orgPreview')
        return {
          value: await sdk('organization.preview', input, () =>
            db.organization.preview(operator, input),
          ),
          trace,
        }
      const version = await sdk('organization.execute', input, () =>
        db.organization.execute(operator, input),
      )
      org = await snapshot()
      return { value: version, trace }
    }
    if (op === 'preview' || op === 'publish') {
      assert(admin, 'ADMIN_REQUIRED')
      const next: Org = structuredClone(input)
      assert(Array.isArray(next?.factDefinitions) && Array.isArray(next.arrays), 'INVALID_POLICY')
      assert(next.version === org.version + 1, 'STALE_POLICY')
      // Publishing a field or a grant must never bypass the organization log.
      const fixed = (config: Org) => {
        const { arrays, factDefinitions, baseAccess, version, ...rest } = config
        return rest
      }
      assert(isDeepStrictEqual(fixed(next), fixed(org)), 'ORG_COMMAND_REQUIRED')
      const preview = await sdk('previewOrganization', { version: next.version }, () =>
        db.previewOrganization(next),
      )
      if (op === 'preview') return { value: preview, trace }
      await sdk('publishOrganization', { version: next.version }, () =>
        db.publishOrganization(next),
      )
      org = await snapshot()
      return { value: preview, trace }
    }
    assert(!admin, 'SELECT_ACTOR')
    const client = getClient(actor)
    if (op === 'record') {
      const value = await sdk(
        'recordFact',
        { ...input, values: Object.keys(input.values ?? {}) },
        () => client.recordFact(input),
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
      const entry = (await sdk('catalog', [], () => client.catalog())).find((a) => a.id === arrayId)
      assert(entry && Object.keys(entry.fields).length, 'ARRAY_FORBIDDEN')
      const base = entry.kind === 'base'
      const source: Source = { arrayId, grain: base ? 'current' : 'actions', where }
      const detail = {
        ...source,
        select: base
          ? Object.keys(entry.fields)
          : ['$at', '$user', '$operatorPost', '$definitionVersion', ...Object.keys(entry.fields)],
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
      if (input.withPosts) {
        assert(!base && measure, 'INVALID_MEASURE')
        plan.groupBy = ['$ownerDepartment']
        plan.sources.push({
          arrayId: 'base:appointment',
          grain: 'current',
          measures: { appointments: { op: 'count' } },
        })
        plan.calculate = [{ as: 'per_post', op: 'div', left: 'total', right: 'appointments' }]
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
