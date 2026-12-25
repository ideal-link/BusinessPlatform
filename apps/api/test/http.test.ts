import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { startServer } from '../src/http/bootstrap.ts'
import { routes, type OperationName } from '@ideal-link/contracts/routes'
import { initial } from '../src/seed.ts'

const manager = 'wang/manager',
  buyer = 'lin/buyer',
  admin = 'admin'
const arrayId = 'arr_arrival'
const headers = { 'content-type': 'application/json', 'x-demo': 'local' }
async function fixture(t: TestContext) {
  const folder = await mkdtemp(join(tmpdir(), 'bp-nest-http-'))
  let app = await startServer(folder, 0)
  t.after(async () => {
    await app.close()
    await rm(folder, { recursive: true, force: true })
  })
  const send = async (path: string, body: unknown, extra: Record<string, string> = {}) => {
    const response = await fetch((await app.getUrl()) + path, {
      method: 'POST',
      headers: { ...headers, ...extra },
      body: JSON.stringify(body),
    })
    assert.equal(response.headers.get('cache-control'), 'no-store')
    assert.equal(response.headers.get('x-content-type-options'), 'nosniff')
    return { status: response.status, body: await response.json() }
  }
  async function run(op: OperationName, actor: string, input?: unknown, legacy = false) {
    const response = legacy
      ? await send('/api', { op, actor, input })
      : await send(routes[op], { actor, input })
    assert.equal(response.status, 200, JSON.stringify(response.body))
    return response.body
  }
  const restart = async () => {
    await app.close()
    app = await startServer(folder, 0)
  }
  return { send, run, restart }
}

test('同一 Nest 应用兼容旧协议和原有 11 个路由，调用轨迹按请求隔离', async (t) => {
  const { run } = await fixture(t)
  const compare = async (op: OperationName, actor: string, input?: unknown) => {
    const [a, b] = await Promise.all([run(op, actor, input), run(op, actor, input, true)])
    assert.deepEqual(a.value, b.value)
    assert.deepEqual(
      a.trace.map((r: { method: string }) => r.method),
      b.trace.map((r: { method: string }) => r.method),
    )
    return a
  }
  const state = await compare('state', manager)
  assert.equal(state.value.config, undefined)
  assert.deepEqual(
    state.trace.map((r: { method: string }) => r.method),
    ['catalog', 'arrayDirectory'],
  )
  await compare('directory', buyer)
  await compare('history', manager, { arrayId, key: 'quantity' })
  const grant = initial()
  grant.version++
  grant.arrays[0].posts.manager.read = ['quantity', 'material']
  await compare('preview', admin, grant)
  await run('publish', admin, grant)
  const cmd = {
    requestId: 'http_one',
    arrayId,
    definitionVersion: 1,
    action: 'submit',
    values: { material: '钢管', quantity: 7, note: '私有备注' },
  }
  const receipt = await compare('record', buyer, cmd)
  assert.equal(JSON.stringify(receipt.trace).includes('私有备注'), false)
  const event = await compare('event', manager, { arrayId, eventId: receipt.value.eventId })
  assert.equal(event.value.changes.note, undefined)
  const report = await compare('report', manager, { arrayId, measure: 'quantity', withPosts: true })
  assert.equal(report.value.totals.rows[0].total, 27)
  const change = {
    requestId: 'team_01',
    expectedVersion: 2,
    reason: '岗位交接',
    changes: [
      { op: 'leave', post: 'buyer', user: 'lin' },
      { op: 'appoint', post: 'buyer', user: 'chen' },
    ],
  }
  // Two appointment previews use different server times. Compare a stable
  // proposed personnel change and then verify the handover receipt on replay.
  await compare('orgPreview', admin, {
    ...change,
    changes: [{ op: 'user', id: 'prospect', name: '小夏' }],
  })
  assert.equal((await compare('orgExecute', admin, change)).value, 3)
  const history = await compare('orgHistory', admin, { kind: 'appointment' })
  assert.equal(history.value.rows[0].reason, change.reason)
})

test('新旧入口均遵守岗位、发布边界及本机请求约束', async (t) => {
  const { send } = await fixture(t)
  const denied = async (
    path: string,
    body: unknown,
    error: string,
    extra?: Record<string, string>,
  ) => {
    const result = await send(path, body, extra)
    assert.equal(result.status, 400)
    assert.deepEqual(result.body, { error })
  }
  for (const legacy of [true, false]) {
    const post = (op: OperationName, actor: string, input: unknown, error: string) =>
      denied(legacy ? '/api' : routes[op], legacy ? { actor, op, input } : { actor, input }, error)
    await post('publish', buyer, {}, 'ADMIN_REQUIRED')
    await post('orgHistory', buyer, {}, 'ADMIN_REQUIRED')
    await post('record', admin, {}, 'SELECT_ACTOR')
    await post('report', buyer, { arrayId, group: 'note' }, 'UNIT_READ_FORBIDDEN')
    await post('state', 'lin/manager', undefined, 'INACTIVE_POST')
    const tampered = initial()
    tampered.version++
    tampered.people[0].name = '替换'
    await post('publish', admin, tampered, 'ORG_COMMAND_REQUIRED')
  }
  await denied(routes.state, { actor: admin }, 'ORIGIN_FORBIDDEN', {
    origin: 'https://outside.invalid',
  })
  await denied(routes.state, { actor: admin }, 'INVALID_BODY', { 'x-demo': 'other' })
  await denied(routes.state, { actor: admin, op: 'orgHistory' }, 'INVALID_REQUEST')
  await denied(routes.report, { actor: buyer, input: { arrayId, offset: -1 } }, 'INVALID_REQUEST')
  await denied(routes.record, { actor: buyer, input: { values: {} } }, 'INVALID_REQUEST')
  await denied(routes.orgExecute, { actor: admin, input: { changes: [null] } }, 'INVALID_REQUEST')
  await denied('/api', { actor: buyer, op: 'unknown' }, 'UNKNOWN_ACTION')
  assert.equal((await send('/api/unknown', { actor: admin })).status, 404)
  const large = await send(routes.state, { actor: 'x'.repeat(1024 * 1024) })
  assert.equal(large.status, 413)
})

test('HTTP 交接后即时撤权，Nest 重启可恢复同一租户的历史', async (t) => {
  const { run, restart, send } = await fixture(t)
  await run(
    'orgExecute',
    admin,
    {
      requestId: 'test_hr',
      expectedVersion: 1,
      reason: '交接',
      changes: [
        { op: 'leave', post: 'buyer', user: 'lin' },
        { op: 'appoint', post: 'buyer', user: 'chen' },
      ],
    },
    true,
  )
  assert.equal((await send(routes.state, { actor: buyer })).body.error, 'INACTIVE_POST')
  await restart()
  assert.equal((await send('/api', { actor: buyer, op: 'state' })).body.error, 'INACTIVE_POST')
  assert.equal(
    (await run('report', 'chen/buyer', { arrayId, measure: 'quantity' })).value.totals.rows[0]
      .total,
    20,
  )
  const after = await run('event', 'chen/buyer', { arrayId, eventId: 'example_0' })
  assert.equal(after.value.operator.user.name, '林晓')
})
