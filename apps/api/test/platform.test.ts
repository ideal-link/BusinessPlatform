import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { openPlatform } from '../src/platform.ts'
import { bind, grant, definition, updateDefinition } from '@ideal-link/contracts/model'
import type { Org } from '@ideal-link/contracts/model'
import type { TestContext } from 'node:test'
const buyer = 'lin/buyer',
  manager = 'wang/manager',
  admin = 'admin'
const goods = 'arr_arrival',
  read = { arrayId: goods, measure: 'quantity' }
const cmd = {
  requestId: 'receipt_1',
  arrayId: goods,
  definitionVersion: 1,
  action: 'submit',
  values: { material: '钢管', quantity: 7, note: '保密内容' },
}
async function fixture(t: TestContext) {
  const dir = await mkdtemp(join(tmpdir(), 'gwy-business-'))
  let app = await openPlatform(dir)
  const run = async (actor: string, op: string, input?: unknown): Promise<any> =>
    (await app.run({ actor, op, input })).value
  async function draft(): Promise<Org> {
    const n = (await run(admin, 'state')).config
    n.version++
    return n
  }
  t.after(async () => {
    await app.close()
    await rm(dir, { recursive: true, force: true })
  })
  return {
    dir,
    run,
    draft,
    async restart() {
      await app.close()
      app = await openPlatform(dir)
    },
  }
}
test('独立项目从 SDK 取数，筛选和原始动作均遵循当前数元权限', async (t) => {
  const { run } = await fixture(t)
  assert.equal((await run(buyer, 'state')).config, undefined)
  assert.equal((await run(manager, 'report', read)).totals.rows[0].total, 20)
  await assert.rejects(run(manager, 'record', cmd), /ACTION_FORBIDDEN/)
  const saved = await run(buyer, 'record', cmd)
  assert.deepEqual(await run(buyer, 'record', cmd), saved)
  await assert.rejects(
    run(buyer, 'record', { ...cmd, values: { ...cmd.values, quantity: 9 } }),
    /REQUEST_CONFLICT/,
  )
  const query = { ...read, group: 'material', where: [{ field: 'quantity', op: 'gt', value: 7 }] }
  assert.equal((await run(manager, 'report', query)).totals.rows[0].records, 2)
  assert.equal((await run(manager, 'report', read)).totals.rows[0].total, 27)
  const detail = { arrayId: goods, eventId: saved.eventId }
  assert.equal((await run(manager, 'event', detail)).changes.note.after, '保密内容')
  assert.equal((await run(buyer, 'event', detail)).changes.note, undefined)
  for (const hidden of [{ where: [{ field: 'note', op: 'present' }] }, { group: 'note' }])
    await assert.rejects(run(buyer, 'report', { ...read, ...hidden }), /UNIT_READ_FORBIDDEN/)
  await assert.rejects(
    run(buyer, 'history', { arrayId: goods, key: 'note' }),
    /UNIT_READ_FORBIDDEN/,
  )
  await assert.rejects(run(buyer, 'publish', {}), /ADMIN_REQUIRED/)
})
test('新建部门、岗位与数组，任职后能独立录入，换人不改历史，暂停上级后撤权', async (t) => {
  const { run, draft } = await fixture(t)
  const create = {
    expectedVersion: 1,
    requestId: 'new_team',
    reason: '采购组成立',
    changes: [
      { op: 'department', id: 'team', name: '采购组', parent: 'project' },
      { op: 'post', id: 'pur', name: '采购员', department: 'team' },
    ],
  }
  await run(admin, 'orgExecute', create)
  const p = await draft()
  const s = definition(
    'samples',
    '样品',
    { pieces: { label: '件数', type: 'integer', unit: '件' } },
    ['pieces'],
  )
  p.factDefinitions.push(s)
  const a = bind(p, s, 'sample_a', 'pur', '样品记录')
  a.posts.manager = grant(['pieces'], [])
  p.arrays.push(a)
  const input = { ...cmd, arrayId: 'sample_a', values: { pieces: 9 } }
  await assert.rejects(run('lin/pur', 'record', input), /INACTIVE_POST/)

  assert.equal((await run(admin, 'preview', p)).changes[0].definition, 'samples')
  await assert.rejects(run('lin/pur', 'record', input), /INACTIVE_POST/)
  await run(admin, 'publish', p)
  await run(admin, 'orgExecute', {
    expectedVersion: p.version,
    requestId: 'pur_start',
    reason: '兼任采购员',
    changes: [{ op: 'appoint', user: 'lin', post: 'pur' }],
  })
  await run('lin/pur', 'record', input)
  await assert.rejects(run(buyer, 'record', input), /ARRAY_FORBIDDEN/)
  await run(admin, 'orgExecute', {
    expectedVersion: p.version + 1,
    requestId: 'pur_next',
    reason: '采购交接',
    changes: [
      { op: 'leave', post: 'pur', user: 'lin' },
      { op: 'appoint', post: 'pur', user: 'chen' },
      { op: 'rename', kind: 'department', id: 'team', name: '供应组' },
    ],
  })
  await assert.rejects(run('lin/pur', 'record', input), /INACTIVE_POST/)
  const detail = await run('chen/pur', 'event', { arrayId: 'sample_a', eventId: input.requestId })
  assert.equal(detail.operator.user.name, '林晓')
  assert.equal(detail.address.departments.at(-1).name, '采购组')
  const r = await draft()
  r.arrays.at(-1)!.departments.project.enabled = false
  await run(admin, 'publish', r)
  await assert.rejects(run('chen/pur', 'report', { arrayId: 'sample_a' }), /ARRAY_FORBIDDEN/)
})
test('发布新版本不覆盖历史，限制改单位，旧请求重试幂等，重启不重复播种', async (t) => {
  const { run, draft, restart } = await fixture(t)
  const saved = await run(buyer, 'record', cmd)
  const next = await draft()
  const spec = next.factDefinitions[0]
  const fields = {
    ...spec.fields,
    quantity: { ...spec.fields.quantity, label: '实收数量' },
    code: { type: 'text' as const, label: '编号', max: 10 },
  }
  updateDefinition(
    next,
    definition(spec.key, spec.label, fields, ['quantity', 'material', 'code'], 2),
  )
  await run(admin, 'publish', next)
  await assert.rejects(run(admin, 'publish', next), /STALE_POLICY/)
  const wrong = await draft()
  wrong.factDefinitions[0].fields.quantity.unit = '吨'
  wrong.factDefinitions[0].version++
  await assert.rejects(run(admin, 'preview', wrong), /ARRAY_MIGRATION_REQUIRED/)
  await assert.rejects(run(admin, 'publish', wrong), /ARRAY_MIGRATION_REQUIRED/)
  assert.deepEqual(await run(buyer, 'record', cmd), saved)
  await assert.rejects(run(buyer, 'record', { ...cmd, requestId: 'new' }), /STALE_DEFINITION/)
  await assert.rejects(
    run(buyer, 'record', { ...cmd, definitionVersion: 2, requestId: 'new' }),
    /MISSING_UNIT/,
  )
  await run(buyer, 'record', {
    ...cmd,
    requestId: 'v2',
    definitionVersion: 2,
    values: { material: '钢管', quantity: 1, code: '001' },
  })
  await restart()
  const result = await run(buyer, 'report', read)
  assert.equal(result.totals.rows[0].total, 28)
  assert.equal(result.rows.rows[0].code, null)
  assert.equal(
    (await run(buyer, 'event', { arrayId: goods, eventId: cmd.requestId })).labels.quantity.label,
    '清点数量',
  )
  assert.deepEqual(
    (await run(buyer, 'history', { arrayId: goods, key: 'quantity' })).rows.map(
      (r: any) => r.field.label,
    ),
    ['实收数量', '清点数量'],
  )
})
test('发布中断后可恢复，重复版本拒绝，权限变更后不可复用历史读权', async (t) => {
  const { run, dir, draft, restart } = await fixture(t)
  const next = await draft()
  next.arrays[0].posts.manager.read = ['material']
  await writeFile(join(dir, 'pending.json'), JSON.stringify(next))
  await restart()
  assert.equal((await run(admin, 'state')).version, 2)
  await assert.rejects(
    run(manager, 'history', { arrayId: goods, key: 'quantity' }),
    /UNIT_READ_FORBIDDEN/,
  )
  await assert.rejects(run(manager, 'report', read), /UNIT_READ_FORBIDDEN/)
  const x = await draft()
  const y = await draft()
  const results = await Promise.allSettled([run(admin, 'publish', x), run(admin, 'publish', y)])
  assert.deepEqual(
    results.map((r) => r.status),
    ['fulfilled', 'rejected'],
  )
})

test('同一定义可用在两个岗位，分开存取；编辑定义不会恢复已撤销的责任岗权限', async (t) => {
  const { run, draft } = await fixture(t)
  const p = await draft()
  const spec = p.factDefinitions[0]
  const alt = bind(p, spec, 'arr_second', 'safety', '乙项目清点')
  p.arrays.push(alt)
  await run(admin, 'publish', p)
  const q = { ...read, arrayId: alt.id }
  await run('zhou/safety', 'record', { ...cmd, arrayId: alt.id })
  assert.equal((await run('zhou/safety', 'report', q)).totals.rows[0].total, 7)
  assert.equal((await run(buyer, 'report', read)).totals.rows[0].total, 20)
  await assert.rejects(run(buyer, 'report', q), /ARRAY_FORBIDDEN/)
  const n = await draft()
  n.arrays[0].posts.buyer = grant([], [])
  await run(admin, 'publish', n)
  const v2 = await draft()
  updateDefinition(
    v2,
    definition(
      spec.key,
      spec.label,
      { ...spec.fields, extra: { type: 'text', label: '入库说明', max: 80 } },
      ['material', 'quantity'],
      2,
    ),
  )
  await run(admin, 'publish', v2)
  await assert.rejects(run(buyer, 'report', read), /ARRAY_FORBIDDEN/)
  assert.equal(
    (await run('zhou/safety', 'state')).arrays.find((x: any) => x.address.array.id === alt.id)
      .writeFields.extra.label,
    '入库说明',
  )
  await assert.rejects(
    run(manager, 'history', { arrayId: goods, key: 'extra' }),
    /UNIT_READ_FORBIDDEN/,
  )
})

test('组织命令独立鉴权、可预览和追溯，不能用数组配置绕过，重启只需 SDK 数据库', async (t) => {
  const { run, dir, draft, restart } = await fixture(t)
  const policy = await draft()
  policy.people[0].name = '篡改'
  for (const op of ['preview', 'publish'])
    await assert.rejects(run(admin, op, policy), /ORG_COMMAND_REQUIRED/)
  const c = {
    requestId: 'hr_1',
    expectedVersion: 1,
    reason: '安排采购工作',
    changes: [
      { op: 'user', id: 'xiao', name: '小李' },
      { op: 'appoint', user: 'xiao', post: 'buyer' },
    ],
  }
  for (const op of ['orgPreview', 'orgExecute', 'orgHistory'])
    await assert.rejects(run(buyer, op, c), /ADMIN_REQUIRED/)
  assert.equal((await run(admin, 'orgPreview', c)).organizationChanges.length, 2)
  await assert.rejects(run('xiao/buyer', 'state'), /INACTIVE_POST/)
  assert.equal(await run(admin, 'orgExecute', c), 2)
  await restart()
  assert.equal(await run(admin, 'orgExecute', c), 2)
  assert.equal((await run('xiao/buyer', 'report', read)).totals.rows[0].total, 20)
  const log = await run(admin, 'orgHistory', { kind: 'user', id: 'xiao' })
  assert.equal(log.rows.length, 1)
  assert.equal(log.rows[0].operator.adminId, 'demo-admin')
  assert.equal(log.rows[0].reason, c.reason)
  assert.ok(!(await readdir(dir)).some((f) => f.endsWith('.json')))
})
test('按部门组合到货量和在岗任职，人员选择、查询和引用同步撤权', async (t) => {
  const { run, draft } = await fixture(t)
  const state = await run(manager, 'state')
  assert.equal(state.references.user.length, 3)
  assert.equal(state.actors.length, 1)
  assert.equal((await run(manager, 'report', { arrayId: 'base:user' })).totals.rows[0].records, 3)
  const q = { ...read, withPosts: true, where: [{ field: 'quantity', op: 'gt', value: 10 }] }
  assert.deepEqual((await run(manager, 'report', q)).totals.rows, [
    { $ownerDepartment: 'project', records: 1, total: 12, appointments: 3, per_post: 4 },
  ])
  const n = await draft()
  n.baseAccess!.appointment!.company = { scope: 'none', read: [] }
  n.baseAccess!.user!.departments = { project: { scope: 'self', read: ['name'] } }
  await run(admin, 'publish', n)
  await assert.rejects(run(manager, 'report', q), /ARRAY_FORBIDDEN/)
  const narrowed = await run(manager, 'state')
  assert.equal(narrowed.references.user, undefined)
  assert.deepEqual(
    (await run(manager, 'report', { arrayId: 'base:user' })).rows.rows.map((r: any) => r.name),
    ['王建明'],
  )
  await assert.rejects(
    run(manager, 'report', { arrayId: 'base:user', group: 'id' }),
    /UNIT_READ_FORBIDDEN/,
  )
})
