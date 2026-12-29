import assert from 'node:assert/strict'
import test, { type TestContext } from 'node:test'
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import type { PlatformEvent } from '@ideal-link/database'
import { openPlatform } from '../src/platform.ts'
import { startServer } from '../src/http/bootstrap.ts'
import { routes } from '@ideal-link/contracts/routes'
import { LocalDataAdapter } from '../src/data/local.adapter.ts'
import type { DataAdapter, PostRequest } from '../src/data/ports.ts'
import { initial } from '../src/seed.ts'
import { actors } from '@ideal-link/contracts/model'

const actor = 'lin/buyer'
const input = {
  requestId: 'delivery_test',
  arrayId: 'arr_arrival',
  definitionVersion: 1,
  action: 'submit',
  values: { material: '钢管', quantity: 7, note: '不应出现在事件里' },
}
async function folder(t: TestContext) {
  const dir = await mkdtemp(join(tmpdir(), 'bp-ports-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  return dir
}
async function eventually(check: () => Promise<boolean>) {
  const until = Date.now() + 10000
  while (!(await check())) {
    assert(Date.now() < until, 'event not delivered')
    await wait(25)
  }
}

test('工作台使用替代适配器，两个请求独立绑定身份，无须打开数据库', async (t) => {
  const dir = await folder(t)
  const seen: PostRequest[] = []
  const lifecycle: string[] = []
  const unused = async () => {
    throw Error('unexpected call')
  }
  const adapter: DataAdapter = {
    tenantId: 'test_tenant',
    companyId: 'test_company',
    async open(path) {
      assert.equal(path, dir)
      lifecycle.push('open')
    },
    async close() {
      lifecycle.push('close')
    },
    resources: () => {
      throw Error('unused')
    },
    admin: unused,
    events: { read: unused, consume: unused, checkpoint: unused },
    async post(req) {
      assert(Object.isFrozen(req))
      seen.push(req)
      const who = actors(initial()).find((x) => x.userId === req.userId && x.postId === req.postId)!
      return {
        actor: who,
        company: '测试企业',
        version: 22,
        catalog: async () => [],
        arrayDirectory: async () => [],
        baseArrays: async () => [],
        operate: unused,
        getMatter: unused,
        paymentTotals: unused,
        combine: unused,
        queryRows: unused,
        moduleHistory: unused,
        recordFact: unused,
        listOperations: unused,
        unitHistory: unused,
      }
    },
  }
  const app = await openPlatform(dir, { adapter })
  try {
    const responses = await Promise.all(
      [actor, 'wang/manager'].map((actor) => app.run({ op: 'state', actor })),
    )
    assert.equal(new Set(seen.map((c) => c.traceId)).size, 2)
    assert.deepEqual(
      seen.map((c) => c.userId),
      ['lin', 'wang'],
    )
    for (const [i, { value, trace }] of responses.entries()) {
      const ctx = seen[i]
      assert.equal(ctx.tenantId, 'test_tenant')
      assert.equal(ctx.companyId, 'test_company')
      assert(trace.every((r) => r.requestId === ctx.requestId && r.traceId === ctx.traceId))
      assert.equal((value as { version: number }).version, 22)
    }
    assert.deepEqual(await readdir(dir), [])
  } finally {
    await app.close()
  }
  assert.deepEqual(lifecycle, ['open', 'close'])
  await assert.rejects(app.run({ op: 'state', actor }), /PLATFORM_CLOSED/)
})

test('编译后的服务端只有本地适配器加载 SDK，编排层只依赖功能接口', async () => {
  const files = (await readdir('build/src', { recursive: true })).filter((path) =>
    path.endsWith('.js'),
  )
  const imports: string[] = []
  for (const path of files) {
    const js = await readFile(join('build/src', path), 'utf8')
    if (js.includes('@ideal-link/database')) imports.push(path)
    if (path === 'platform.service.js')
      assert.doesNotMatch(js, /\/(organization|arrays|records|query|workspace|events)\//)
  }
  assert.deepEqual(imports, [join('data', 'local.adapter.js')])
})

test('HTTP 请求、调用轨迹及事件编号一致，两种接口都拒绝伪造上下文和越权订阅', async (t) => {
  const dir = await folder(t)
  const app = await startServer(dir, 0)
  try {
    const url = await app.getUrl()
    async function call(path: string, body: unknown) {
      const res = await fetch(url + path, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-trace-id': 'forged',
          'x-request-id': 'forged',
        },
        body: JSON.stringify(body),
      })
      const traceId = res.headers.get('x-trace-id'),
        requestId = res.headers.get('x-request-id')
      assert(traceId && requestId && requestId !== 'forged' && traceId !== 'forged')
      return { traceId, requestId, status: res.status, body: await res.json() }
    }
    const first = await call(routes.record, { actor, input })
    const replay = await call('/api', { op: 'record', actor, input })
    assert.equal(first.status, 200)
    assert.deepEqual(first.body.value, replay.body.value)
    assert.notEqual(first.traceId, replay.traceId)
    for (const result of [first, replay]) {
      assert.equal(result.body.trace[0].requestId, result.requestId)
      assert.equal(result.body.trace[0].traceId, result.traceId)
    }
    for (const legacy of [true, false]) {
      const events = (actor: string, query: unknown) =>
        call(legacy ? '/api' : routes.events, {
          actor,
          input: query,
          ...(legacy ? { op: 'events' } : {}),
        })
      const denied = await events(actor, {})
      assert.deepEqual(denied.body, { error: 'ADMIN_REQUIRED' })
      const forged = await call(legacy ? '/api' : routes.record, {
        actor,
        input,
        context: { adminId: 'override' },
        ...(legacy ? { op: 'record' } : {}),
      })
      assert.deepEqual(forged.body, { error: 'INVALID_REQUEST' })
      const page = (await events('admin', { traceId: first.traceId })).body.value
      assert.equal(page.rows.length, 1)
      const event = page.rows[0]
      assert.equal(event.commandId, input.requestId)
      assert.deepEqual(event.context, {
        tenantId: 'demo',
        companyId: 'ideal',
        userId: 'lin',
        postId: 'buyer',
        requestId: first.requestId,
        traceId: first.traceId,
      })
      assert(!JSON.stringify(page).includes(input.values.note))
      assert.deepEqual((await events('admin', { traceId: replay.traceId })).body.value.rows, [])
      assert.deepEqual((await events('admin', { consumer: 'forge' })).body, {
        error: 'INVALID_REQUEST',
      })
    }
  } finally {
    await app.close()
  }
})

test('交接提交即撤权，订阅失败不影响其他订阅，重启后从未确认事件继续', async (t) => {
  const dir = await folder(t)
  const change = {
    actor: 'admin',
    op: 'orgExecute',
    input: {
      requestId: 'change_1',
      expectedVersion: 1,
      reason: '轮班',
      changes: [
        { op: 'leave', user: 'lin', post: 'buyer' },
        { op: 'appoint', user: 'chen', post: 'buyer' },
      ],
    },
  }
  const failed: PlatformEvent[] = [],
    seen: PlatformEvent[] = [],
    resumed: PlatformEvent[] = []
  const adapter = new LocalDataAdapter()
  let app = await openPlatform(dir, {
    adapter,
    subscribers: {
      broken: (e) => {
        if (e.commandId === 'change_1') {
          failed.push(e)
          throw Error('retry')
        }
        return 'applied'
      },
      healthy: (e) => {
        seen.push(e)
        return 'applied'
      },
    },
  })
  try {
    const [ok, denied] = await Promise.allSettled([
      app.run(change),
      app.run({ op: 'record', actor, input }),
    ])
    assert.equal(ok.status, 'fulfilled')
    assert(denied.status === 'rejected' && /INACTIVE_POST/.test(denied.reason.message))
    const published = await app.run(change)
    assert.equal(published.value, 2)
    await eventually(
      async () =>
        failed.length > 0 && (await adapter.events.checkpoint('healthy')) === failed[0].sequence,
    )
    assert.equal(await adapter.events.checkpoint('broken'), failed[0].sequence - 1)
    assert.equal(seen.filter((e) => e.commandId === 'change_1').length, 1)
    assert.equal(failed[0].type, 'organization.appointment.changed')
    assert.equal(failed[0].context.traceId, ok.value.trace[0].traceId)
    await app.close()
    app = await openPlatform(dir, {
      subscribers: {
        broken: (e) => {
          resumed.push(e)
          return 'duplicate'
        },
      },
    })
    await eventually(async () => resumed.length > 0)
    assert.deepEqual(resumed, [failed[0]])
    await app.run({ actor: 'chen/buyer', op: 'state' })
  } finally {
    await app.close()
  }
})

test('新登记在提交后唤醒订阅，自动重试可安全回查，同一命令只发一条事件', async (t) => {
  const dir = await folder(t)
  const adapter = new LocalDataAdapter()
  const attempts: PlatformEvent[] = []
  const app = await openPlatform(dir, {
    adapter,
    subscribers: {
      projection: async (e) => {
        if (e.commandId === input.requestId) {
          attempts.push(e)
          if (attempts.length === 1) throw Error('temporary failure')
          await app.run({
            actor,
            op: 'event',
            input: { arrayId: input.arrayId, eventId: e.commandId },
          })
        }
        return 'applied' as const
      },
    },
  })
  try {
    const count = (await adapter.events.read()).rows.length
    await eventually(async () => (await adapter.events.checkpoint('projection')) === count)
    await app.run({ actor, op: 'record', input })
    await eventually(async () => (await adapter.events.checkpoint('projection')) === count + 1)
    await app.run({ actor, op: 'record', input })
    assert.equal(attempts.length, 2)
    assert.deepEqual(attempts[0], attempts[1])
    assert.equal((await adapter.events.read()).rows.length, count + 1)
  } finally {
    await app.close()
  }
})
