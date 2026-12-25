// Run against an installed checkout of the previous application, never a live data folder.
import { mkdtemp, readdir, rm } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import assert from 'node:assert/strict'
import test from 'node:test'
import { openPlatform } from '../apps/api/build/src/platform.js'

test('迁入工作区后保留原始动作、组织版本和已有事件，交接后可独立重启', async (t) => {
  const priorDir = process.argv.slice(2).find((arg) => arg !== '--')
  assert.ok(priorDir, '请提供已安装依赖并完成构建的旧版业务平台目录')
  const workspace = existsSync(resolve(priorDir, 'apps/api/build/src/platform.js'))
  const compiled = resolve(
    priorDir,
    workspace ? 'apps/api/build/src/platform.js' : 'build/src/platform.js',
  )
  const previous = await import(
    pathToFileURL(existsSync(compiled) ? compiled : resolve(priorDir, 'src/platform.ts')).href
  )
  const dir = await mkdtemp(join(tmpdir(), 'gwy-upgrade-'))
  let app = await previous.openPlatform(dir)
  t.after(async () => {
    await app.close()
    await rm(dir, { recursive: true, force: true })
  })
  const run = async (actor, op, input) => (await app.run({ actor, op, input })).value
  const admin = (op, input) => run('admin', op, input)
  const arrayId = 'arr_arrival'
  const result = await run('lin/buyer', 'record', {
    arrayId,
    action: 'submit',
    requestId: 'pre_upgrade',
    definitionVersion: 1,
    values: { material: '钢管', quantity: 7 },
  })
  const { config: cfg, definitions } = await admin('state')
  cfg.departments[0].name = '项目一部'
  cfg.version++
  if (definitions) {
    await admin('orgExecute', {
      requestId: 'old_rename',
      expectedVersion: 1,
      reason: '原系统部门更名',
      changes: [
        {
          op: 'rename',
          kind: 'department',
          id: cfg.departments[0].id,
          name: cfg.departments[0].name,
        },
      ],
    })
  } else {
    await admin('publish', cfg)
  }
  // The original workspace and the last pre-workspace release expose a journal.
  // Earlier servers can reject an unknown admin operation as a role error.
  const routes = resolve(
    priorDir,
    workspace ? 'packages/contracts/dist/routes.js' : 'build/src/routes.js',
  )
  const hasJournal = existsSync(routes) && (await import(pathToFileURL(routes).href)).routes.events
  const before = hasJournal ? (await admin('events')).rows : []
  if (hasJournal) {
    assert.ok(before.some((event) => event.commandId === 'pre_upgrade'))
    assert.ok(before.some((event) => event.commandId === 'old_rename'))
  }
  await app.close()
  assert.equal((await readdir(dir)).includes('organization.json'), !definitions)
  app = await openPlatform(dir)
  assert.deepEqual((await admin('state')).config, cfg)
  assert.deepEqual((await admin('events')).rows, before)
  if (definitions) {
    const { rows } = await admin('orgHistory', { kind: 'department', id: cfg.departments[0].id })
    assert.equal(rows[0].reason, '原系统部门更名')
  }
  const change = {
    requestId: 'move_1',
    expectedVersion: 2,
    reason: '项目部换岗',
    changes: [
      { op: 'user', id: 'lu', name: '陆可' },
      { op: 'leave', user: 'lin', post: 'buyer' },
      { op: 'appoint', user: 'lu', post: 'buyer' },
    ],
  }
  assert.equal(await admin('orgExecute', change), 3)
  await app.close()
  assert.ok(!(await readdir(dir)).includes('organization.json'))
  app = await openPlatform(dir)
  assert.equal(await admin('orgExecute', change), 3)
  await assert.rejects(run('lin/buyer', 'state'), /INACTIVE_POST/)
  const action = await run('lu/buyer', 'event', { arrayId, eventId: result.eventId })
  assert.equal(action.operator.user.name, '林晓')
  assert.equal(action.address.departments.at(-1).name, '工程项目部')
  const total = await run('lu/buyer', 'report', { arrayId, measure: 'quantity' })
  assert.equal(total.totals.rows[0].total, 27)
  const journal = await admin('events')
  assert.equal(journal.rows.length, before.length + 1)
  assert.deepEqual(journal.rows.slice(0, before.length), before)
  assert.equal(journal.rows.at(-1).commandId, 'move_1')
  assert.equal(journal.rows.at(-1).type, 'organization.appointment.changed')
  assert.equal((await admin('state')).config.departments[0].name, '项目一部')
  const { rows } = await admin('orgHistory', { kind: 'appointment' })
  assert.equal(rows.filter((r) => r.requestId === 'move_1' && r.action !== 'import').length, 2)
})
