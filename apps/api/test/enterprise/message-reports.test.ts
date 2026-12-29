import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { openPlatform } from '../../src/platform.ts'
import type { Report, View } from '@ideal-link/contracts/enterprise'
import type { ResourceCatalog } from '@ideal-link/contracts/shared'

test('消息中心按三层授权组合投递、发送、阅读，调岗后按原接收岗位计算已读率', async (t) => {
  const folder = await mkdtemp(join(tmpdir(), 'bp-report-'))
  const postgresUrl = process.env.BP_HTTP_PG_URL
  if (postgresUrl) assert.match(process.env.BP_TEST_PREFIX ?? '', /^check[a-f0-9]{20}$/)
  const options = postgresUrl
    ? { postgres: { postgresUrl, tenant: process.env.BP_TEST_PREFIX + '_msgstats' } }
    : {}
  let app = await openPlatform(folder, options)
  t.after(async () => {
    try {
      await app.close()
    } finally {
      await rm(folder, { recursive: true, force: true })
    }
  })
  const run = async <T = unknown>(actor: string, op: string, input?: object) =>
    (await app.run({ actor, op, input })).value as T
  const directory = async () =>
    (await run<View>('li/director', 'state')).catalog.filter((a) => a.report)
  const grant = async (scope: 'platform' | 'product' | 'enterprise', input: object) => {
    const actor = scope === 'enterprise' ? 'admin' : scope + '-admin'
    const catalog = await run<ResourceCatalog>(actor, scope + 'Catalog')
    const cmd = {
      requestId: randomUUID(),
      revision: catalog.revision,
      op: 'reportAccess',
      key: 'messages',
      ...(scope === 'enterprise'
        ? { organizationVersion: catalog.organizationVersion }
        : { target: catalog.target }),
      ...input,
    }
    return run(actor, scope + 'Change', cmd)
  }
  const send = (recipient: string, priority = 'normal') =>
    run<{ id: string }>('liu/hr', 'messageSend', {
      recipient,
      priority,
      title: '保密标题',
      body: '私人正文',
      requestId: randomUUID(),
    })
  const first = await send('lin', 'urgent')
  await send('zhou')
  await send('zhang')
  assert.deepEqual(await directory(), [])
  const all = { access: 'detail', minimum: 1 }
  const director = { post: 'director', scope: 'company', access: 'summary' }
  const manager = { post: 'manager', scope: 'department', access: 'summary' }
  await assert.rejects(grant('product', all), /RESOURCE_FORBIDDEN/)
  await grant('platform', { access: 'summary', minimum: 2 })
  await assert.rejects(grant('product', all), /GRANT_WIDENED/)
  await grant('product', { access: 'summary', minimum: 2 })
  await assert.rejects(
    grant('enterprise', { posts: [{ ...director, access: 'detail' }] }),
    /GRANT_WIDENED/,
  )
  await grant('enterprise', { posts: [director, manager] })
  const ids = (await directory()).map((x) => x.id)
  const [sent, delivered, opened] = ids
  assert.deepEqual(ids, [
    'module:messages:sent',
    'module:messages:delivered',
    'module:messages:opened',
  ])
  const params = { arrayId: sent, include: [delivered, opened], group: '$ownerDepartment' }
  const report = (extra: object = {}, actor = 'li/director') =>
    run<Report>(actor, 'report', { ...params, ...extra })
  const limited = await report()
  assert.equal(limited.totals.rows.length, 1)
  assert.equal(limited.totals.rows[0].count_1, 2)
  assert.equal(limited.totals.rows[0].count_0, null)
  await assert.rejects(report({ details: true }), /DETAIL_FORBIDDEN/)
  await assert.rejects(report({ group: 'body' }), /UNIT_READ_FORBIDDEN/)
  await assert.rejects(
    report({ where: [{ field: 'recipient', op: 'eq', value: 'lin' }] }),
    /UNIT_READ_FORBIDDEN/,
  )
  await assert.rejects(report({}, 'zhou/safety'), /ARRAY_FORBIDDEN/)
  await grant('platform', all)
  assert.deepEqual(await directory(), [])
  await grant('product', all)
  await grant('enterprise', {
    posts: [director, manager, { post: 'hr', scope: 'company', access: 'detail' }],
  })
  await run('admin', 'orgExecute', {
    requestId: randomUUID(),
    expectedVersion: 1,
    reason: '岗位交接',
    changes: [
      { op: 'leave', post: 'buyer', user: 'lin' },
      { op: 'leave', post: 'cashier', user: 'chen' },
      { op: 'appoint', post: 'buyer', user: 'chen' },
      { op: 'appoint', post: 'cashier', user: 'lin' },
    ],
  })
  await assert.rejects(run('chen/buyer', 'messageRead', first), /MESSAGE_NOT_FOUND/)
  const receipt = await run('lin/cashier', 'messageRead', first)
  assert.deepEqual(await run('lin/cashier', 'messageRead', first), receipt)
  await app.close()
  app = await openPlatform(folder, options)
  const data = await report()
  assert.deepEqual(data.rows, { rows: [], next: null })
  const dept = Object.fromEntries(data.totals.rows.map((r) => [String(r.$ownerDepartment), r]))
  assert.equal(dept.admin.count_0, 3)
  assert.equal(dept.project.count_1, 2)
  assert.equal(dept.project.yes_1_0, 1)
  assert.equal(dept.project.no_1_0, 1)
  assert.equal(dept.project.rate_1_0, 0.5)
  assert.equal(dept.finance.count_1, 1)
  assert.equal(dept.finance.rate_1_0, 0)
  assert.equal(dept.finance.count_2, 1)
  const local = await report({}, 'wang/manager')
  assert.deepEqual(
    local.totals.rows.map((x) => x.$ownerDepartment),
    ['project'],
  )
  assert.equal(local.totals.rows[0].count_2, null)
  const posts = (
    await report({ group: '$ownerPost', where: [{ field: 'priority', op: 'eq', value: 'urgent' }] })
  ).totals.rows
  assert.equal(posts.find((x) => x.$ownerPost === 'buyer')?.rate_1_0, 1)
  assert.equal(posts.find((x) => x.$ownerPost === 'cashier')?.count_2, 1)
  assert.equal(posts.find((x) => x.$ownerPost === 'hr')?.count_0, 1)
  assert.equal((await report({ group: '$day' })).totals.rows[0].count_1, 3)
  assert.equal((await report({ group: 'priority' })).totals.rows.length, 2)
  const detail = await report({ arrayId: opened, include: [], details: true }, 'liu/hr')
  assert.equal(detail.rows.rows[0].$postName, '出纳')
  assert.equal(detail.rows.rows[0].$policy, 2)
  const delivery = await report({ arrayId: delivered, include: [], details: true }, 'liu/hr')
  assert.equal(delivery.rows.rows.find((r) => r.$event === first.id)?.$postName, '材料员')
  const trace = { arrayId: delivered, include: [], details: true, historyId: first.id }
  await assert.rejects(report(trace), /DETAIL_FORBIDDEN/)
  await assert.rejects(report({ ...trace, details: false }, 'liu/hr'), /DETAIL_FORBIDDEN/)
  await assert.rejects(report({ ...trace, offset: 15 }, 'liu/hr'), /RECORD_NOT_FOUND/)
  const history = (await report(trace, 'liu/hr')).history!
  assert.deepEqual(
    history.rows.map((e) => [e.action, e.operator, e.changes.acknowledged.after]),
    [
      ['create', null, 0],
      ['update', null, 1],
    ],
  )
  assert.deepEqual(Object.keys(history.rows[1].changes), ['acknowledged'])
  assert.doesNotMatch(
    JSON.stringify([detail, delivery, data, history]),
    /保密标题|私人正文|林晓|request_id|recipient_name/,
  )
  t.diagnostic(JSON.stringify(dept))
  // A personal delivery to someone with two active posts must not be counted twice.
  await run('admin', 'orgExecute', {
    requestId: randomUUID(),
    expectedVersion: 2,
    reason: '跨部门兼岗',
    changes: [
      { op: 'post', department: 'project', name: '协理员', id: 'assistant' },
      { op: 'appoint', post: 'assistant', user: 'lin' },
    ],
  })
  const ambiguous = await send('lin')
  await run('lin/cashier', 'messageRead', ambiguous)
  const multi = (await report({ group: '$departmentPost' })).totals.rows
  const unresolved = multi.find((r) => r.$ownerDepartment === null && r.$ownerPost === null)
  assert.equal(unresolved?.count_1, 1)
  assert.equal(unresolved?.yes_1_0, 1)
  assert.equal(multi.find((r) => r.$ownerPost === 'cashier')?.count_2, 2)
  assert.equal(
    multi.reduce((sum, r) => sum + Number(r.count_1), 0),
    4,
  )
  assert.deepEqual((await report({}, 'wang/manager')).totals, local.totals)
  await grant('platform', { access: 'none', minimum: 1 })
  await assert.rejects(report(), /ARRAY_FORBIDDEN/)
  await assert.rejects(report({ details: true }, 'liu/hr'), /ARRAY_FORBIDDEN/)
  await assert.rejects(report(trace, 'liu/hr'), /ARRAY_FORBIDDEN/)
  assert.equal(
    (await run<{ rows: object[] }>('lin/cashier', 'messageList', { box: 'inbox' })).rows.length,
    2,
  )
})
