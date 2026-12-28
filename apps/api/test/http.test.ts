import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import type { FastifyInstance } from 'fastify'
import { startServer } from '../src/http/bootstrap.ts'
import { routes, type OperationName } from '@ideal-link/contracts/routes'
import { initial } from '../src/seed.ts'

const manager = 'wang/manager',
  buyer = 'lin/buyer',
  admin = 'admin'
const arrayId = 'arr_arrival'
let pgIndex = 0
async function fixture(t: TestContext) {
  const folder = await mkdtemp(join(tmpdir(), 'bp-nest-http-'))
  const url = process.env.BP_HTTP_PG_URL
  if (url) assert.match(process.env.BP_TEST_PREFIX ?? '', /^check[a-f0-9]{20}$/)
  const options = url
    ? {
        postgres: {
          postgresUrl: url,
          seedDemo: true,
          tenant: `${process.env.BP_TEST_PREFIX}_http${++pgIndex}`,
        },
      }
    : {}
  let app = await startServer(folder, 0, options)
  t.after(async () => {
    await app.close()
    await rm(folder, { recursive: true, force: true })
  })
  const send = async (path: string, body: unknown) => {
    const response = await fetch((await app.getUrl()) + path, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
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
    app = await startServer(folder, 0, options)
  }
  const server = (): FastifyInstance => app.getHttpAdapter().getInstance()
  return { send, run, restart, server }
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

test('新旧入口都接受反向代理保留的域名和来源，普通 JSON 请求即可调用', async (t) => {
  const { server } = await fixture(t)
  for (const url of ['/api', routes.state]) {
    const response = await server().inject({
      method: 'POST',
      url,
      headers: {
        host: 'bp.example.test',
        origin: 'https://bp.example.test',
        'content-type': 'application/json; charset=utf-8',
      },
      payload: url === '/api' ? { actor: manager, op: 'state' } : { actor: manager },
    })
    assert.equal(response.statusCode, 200)
    assert.equal(response.json().value.config, undefined)
  }
})

test('新旧入口均遵守岗位权限、发布边界和请求校验', async (t) => {
  const { send } = await fixture(t)
  const denied = async (path: string, body: unknown, error: string) => {
    const result = await send(path, body)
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

test('三级继承和实付，岗位权限、幂等、换版、重启、汇总与撤权', async (t) => {
  const { run, send, restart } = await fixture(t)
  const platform = 'platform-admin',
    product = 'product-admin'
  const denied = async (op: OperationName, actor: string, input?: unknown, expected?: string) => {
    for (const legacy of [true, false]) {
      const response = await send(legacy ? '/api' : routes[op], {
        actor,
        input,
        ...(legacy ? { op } : {}),
      })
      assert.equal(response.status, 400)
      if (expected) assert.equal(response.body.error, expected)
    }
  }
  await denied('platformCatalog', admin, undefined, 'SCOPE_FORBIDDEN')
  await denied('productCatalog', platform, undefined, 'SCOPE_FORBIDDEN')
  await denied('enterpriseCatalog', buyer, undefined, 'SCOPE_FORBIDDEN')
  await denied('state', product)
  await denied('productCatalog', product, { scope: 'platform' }, 'INVALID_REQUEST')
  const key = 'payment'
  const publish = { key, op: 'publish', fields: {}, label: '款项', required: [], sourceVersion: 0 }
  const grant = {
    key,
    op: 'grant',
    target: 'gongwuhou',
    actions: ['apply', 'approve', 'review', 'pay'],
    extend: true,
  }
  async function change(
    scope: 'platform' | 'product' | 'enterprise',
    revision: number,
    input: object,
  ) {
    const actor = { platform, product, enterprise: admin }[scope]
    const body = { ...input, revision, requestId: 'configure_' + revision }
    const op = `${scope}Change` as const
    const r = await run(op, actor, body)
    assert.equal(r.value, revision + 1)
    assert.equal((await run(op, actor, body, true)).value, revision + 1)
  }
  await change('platform', 0, publish)
  assert.equal((await run('productCatalog', product)).value.items.length, 0)
  await change('platform', 1, grant)
  const project = { label: '项目名称', type: 'text', max: 60 }
  await change('product', 2, {
    ...publish,
    sourceVersion: 1,
    fields: { project },
    required: ['project'],
  })
  await change('product', 3, { ...grant, target: 'ideal' })
  const bind = {
    ...publish,
    sourceVersion: 1,
    organizationVersion: 1,
    assignments: { apply: 'buyer', approve: 'manager', review: 'finance', pay: 'cashier' },
    readers: ['director'],
  }
  await change('enterprise', 4, bind)
  const config = (await run('state', admin)).value.config
  config.version++
  config.arrays.at(-1).posts.safety = config.arrays.at(-1).posts.buyer
  await denied('publish', admin, config, 'ORG_COMMAND_REQUIRED')
  const arrayId = 'res_payment',
    number = '材料款001',
    matter = { arrayId, number }
  const values = {
    payer: '理想建设集团',
    payee: '建材公司',
    purpose: '钢材款',
    currency: 'CNY',
    requested_cents: 1000000,
    project: '杭州一期',
  }
  const order = {
    ...matter,
    expectedVersion: 0,
    definitionVersion: 2,
    values,
    requestId: 'pay01',
    action: 'apply',
  }
  await denied('paymentOperate', 'zhou/safety', order, 'ARRAY_FORBIDDEN')
  await denied('paymentOperate', manager, order, 'ACTION_FORBIDDEN')
  const first = await run('paymentOperate', buyer, order)
  assert.equal(JSON.stringify(first.trace).includes(values.payee), false)
  assert.deepEqual((await run('paymentOperate', buyer, order, true)).value, first.value)
  await change('product', 5, {
    ...publish,
    sourceVersion: 1,
    fields: { project: { ...project, label: '工程项目' }, extra: { ...project, label: '合同号' } },
    required: ['project', 'extra'],
  })
  await change('enterprise', 6, { ...bind, sourceVersion: 2, organizationVersion: 2 })
  const confirm = {
    ...order,
    action: 'approve',
    expectedVersion: 1,
    requestId: 'pay02',
    values: { approved_cents: 960000 },
  }
  await denied(
    'paymentOperate',
    manager,
    { ...confirm, values: { approved_cents: 1200000 } },
    'OVER_REQUESTED',
  )
  await run('paymentOperate', manager, confirm)
  await run('paymentOperate', 'zhang/finance', {
    ...order,
    action: 'review',
    expectedVersion: 2,
    requestId: 'pay03',
    values: {},
  })
  await run('paymentOperate', 'chen/cashier', {
    ...order,
    action: 'pay',
    expectedVersion: 3,
    requestId: 'pay04',
    values: { paid_cents: 960000, paid_at: new Date().toISOString(), proof: 'P001' },
  })
  await restart()
  const director = 'li/director'
  const detail = (await run('paymentDetail', director, matter)).value
  assert.deepEqual((await run('matterDetail', director, matter)).value, detail)
  assert.equal(detail.matter.values.proof, 'P001')
  assert.equal(detail.matter.values.project, '杭州一期')
  assert.equal(detail.fields.project.label, '项目名称')
  assert.deepEqual(detail.matter.address.array.lineage, { platform: 1, product: 1, enterprise: 1 })
  assert.deepEqual(
    detail.events.map((a: { operator: { user: { id: string } } }) => a.operator.user.id),
    ['lin', 'wang', 'zhang', 'chen'],
  )
  const restricted = (await run('paymentDetail', buyer, matter)).value
  assert.equal(restricted.matter.values.proof, undefined)
  assert.equal(restricted.events.at(-1).changes.proof, undefined)
  const totals = (await run('paymentOverview', director, { arrayId })).value.totals
  assert.deepEqual(totals, {
    count: 1,
    currency: 'CNY',
    requested_cents: 1000000,
    approved_cents: 960000,
    paid_cents: 960000,
  })
  const report = (
    await run('report', director, {
      arrayId,
      measure: 'paid_cents',
      where: [{ field: 'project', op: 'eq', value: '杭州一期' }],
    })
  ).value
  assert.equal(report.totals.rows[0].records, 1)
  assert.equal(report.totals.rows[0].total, 960000)
  assert.equal(report.rows.rows[0].$number, number)
  await denied(
    'paymentOperate',
    buyer,
    { ...order, number: '材料款002', requestId: 'new' },
    'STALE_DEFINITION',
  )
  await change('platform', 7, { key, op: 'revoke', target: 'gongwuhou' })
  await denied('paymentDetail', director, matter, 'ARRAY_FORBIDDEN')
  await denied('paymentOperate', buyer, order, 'ARRAY_FORBIDDEN')
  await denied('report', director, { arrayId }, 'ARRAY_FORBIDDEN')
  assert.equal((await run('enterpriseCatalog', admin)).value.items[0].active, false)
  await change('platform', 8, grant)
  assert.deepEqual((await run('paymentDetail', director, matter)).value, detail)
})

test('同一份请假配置贯穿三级发布、两条审批分支、跨版续办和经营取数', async (t) => {
  const { run, send, restart } = await fixture(t)
  const template = JSON.parse(
    await readFile(
      new URL('../../../platform-admin/src/templates/leave.json', import.meta.url),
      'utf8',
    ),
  )
  const director = 'li/director'
  const key = 'time_off',
    arrayId = 'res_' + key
  const grant = {
    op: 'grant',
    target: 'gongwuhou',
    actions: Object.keys(template.workflow),
    extend: true,
  }
  const publish = {
    op: 'publish',
    sourceVersion: 1,
    label: template.label,
    fields: {},
    required: [],
  }
  let revision = 0
  async function change(scope: 'platform' | 'product' | 'enterprise', cmd: object) {
    const actor = { platform: 'platform-admin', product: 'product-admin', enterprise: admin }[scope]
    const res = await run(`${scope}Change`, actor, {
      key,
      ...cmd,
      revision,
      requestId: 'cfg_' + revision,
    })
    assert.equal(res.value, ++revision)
  }
  async function deny(op: OperationName, actor: string, input: object, error: string) {
    const result = await send(routes[op], { actor, input })
    assert.equal(result.status, 400, JSON.stringify(result.body))
    assert.equal(result.body.error, error)
  }
  await change('platform', { ...publish, ...template, sourceVersion: 0 })
  await change('platform', grant)
  await deny(
    'productChange',
    'product-admin',
    { ...publish, key, revision, requestId: 'override', workflow: template.workflow },
    'INVALID_RESOURCE',
  )
  await change('product', publish)
  await change('product', { ...grant, target: 'ideal' })
  const bind = {
    ...publish,
    organizationVersion: 1,
    assignments: { apply: 'buyer', approve: 'manager', reject: 'manager', close: 'buyer' },
    readers: ['director'],
  }
  await change('enterprise', bind)
  const matter = { arrayId, number: 'QJ-01' }
  const values = {
    category: '年假',
    start_day: '2026-12-21',
    end_day: '2026-12-23',
    requested_days: 3,
    reason: '家庭安排',
  }
  const order = {
    ...matter,
    definitionVersion: 1,
    requestId: 'req1',
    action: 'apply',
    expectedVersion: 0,
    values,
  }
  const operate = async (actor: string, cmd: object) =>
    (await run('matterOperate', actor, cmd)).value
  await deny(
    'matterOperate',
    buyer,
    { ...order, values: { ...values, end_day: '2026-12-20' } },
    'MATTER_CHECK_FAILED',
  )
  await deny(
    'matterOperate',
    buyer,
    { ...order, values: { ...values, category: '其他' } },
    'INVALID_ENUM_VALUE',
  )
  await deny(
    'matterOperate',
    buyer,
    { ...order, values: { ...values, approved_days: 2 } },
    'UNIT_WRITE_FORBIDDEN',
  )
  await deny(
    'record',
    buyer,
    { arrayId, action: 'apply', values, requestId: 'no_number' },
    'WRONG_RECORD_MODE',
  )
  const started = await operate(buyer, order)
  assert.equal(started.state, '待审批')
  assert.deepEqual(await operate(buyer, order), started)
  await deny('matterOperate', buyer, { ...order, number: 'QJ-02' }, 'REQUEST_CONFLICT')
  const approve = {
    ...order,
    action: 'approve',
    requestId: 'review1',
    expectedVersion: 1,
    values: { approved_days: 2 },
  }
  const close = { ...approve, action: 'close', requestId: 'end1', values: {} }
  await deny('matterOperate', buyer, approve, 'ACTION_FORBIDDEN')
  await deny('matterOperate', buyer, close, 'INVALID_TRANSITION')
  await deny(
    'matterOperate',
    manager,
    { ...approve, values: { approved_days: 4 } },
    'MATTER_CHECK_FAILED',
  )
  await deny('matterDetail', 'zhou/safety', matter, 'ARRAY_FORBIDDEN')
  await change('enterprise', {
    ...bind,
    organizationVersion: 2,
    fields: { note: { label: '交接说明', type: 'text', max: 50 } },
    required: ['note'],
  })
  await restart()
  await deny('matterOperate', manager, { ...approve, definitionVersion: 2 }, 'STALE_DEFINITION')
  assert.equal((await operate(manager, approve)).state, '待销假')
  await deny('matterOperate', manager, { ...approve, requestId: 'dup' }, 'STALE_MATTER')
  assert.equal((await operate(buyer, { ...close, expectedVersion: 2 })).state, '已销假')
  await deny(
    'matterOperate',
    buyer,
    { ...close, requestId: 'closed', expectedVersion: 3 },
    'INVALID_TRANSITION',
  )
  const detail = (await run('matterDetail', director, matter)).value
  assert.equal(detail.matter.address.post.id, 'buyer')
  assert.equal(detail.matter.address.array.version, 1)
  assert.equal(detail.matter.values.approved_days, 2)
  assert.equal(detail.fields.note, undefined)
  assert.deepEqual(
    detail.events.map((e: { operator: { user: { id: string } } }) => e.operator.user.id),
    ['lin', 'wang', 'lin'],
  )
  assert.deepEqual(detail.events[2].changes, {})
  const second = { ...order, requestId: 'req2', number: 'QJ-02', definitionVersion: 2 }
  await deny('matterOperate', buyer, second, 'MISSING_UNIT')
  await operate(buyer, { ...second, values: { ...values, note: '已交接' } })
  const reject = { ...second, requestId: 'review2', action: 'reject', expectedVersion: 1 }
  await deny('matterOperate', manager, { ...reject, values: {} }, 'MISSING_UNIT')
  assert.equal(
    (await operate(manager, { ...reject, values: { rejection: '调整日期' } })).state,
    '已驳回',
  )
  const report = (await run('report', director, { arrayId, measure: 'requested_days' })).value
  assert.equal(report.totals.rows[0].records, 2)
  assert.equal(report.totals.rows[0].total, 6)
  assert.equal(report.rows.rows[0].$state, '已销假')
  assert.equal(report.rows.rows[1].rejection, '调整日期')
  const filtered = async (value: string) =>
    (
      await run('report', director, {
        arrayId,
        measure: 'approved_days',
        where: [{ field: '$state', op: 'eq', value }],
      })
    ).value
  assert.equal((await filtered('待审批')).rows.rows.length, 0)
  assert.equal((await filtered('已销假')).totals.rows[0].total, 2)
  await change('platform', { op: 'revoke', target: 'gongwuhou' })
  await deny('matterDetail', director, matter, 'ARRAY_FORBIDDEN')
  await deny('matterOperate', buyer, order, 'ARRAY_FORBIDDEN')
  await deny('report', director, { arrayId }, 'ARRAY_FORBIDDEN')
  await change('platform', grant)
  assert.deepEqual((await run('matterDetail', director, matter)).value, detail)
})
