import { people, prefix, planFor } from './registry-fixture.mjs'
import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomBytes, randomUUID } from 'node:crypto'
import { setTimeout as wait } from 'node:timers/promises'
import { openDatabase } from '../packages/database/sdk.mjs'
import { defineModel, field, manageSchemas } from '../packages/database/schema.mjs'
import { createAuthority } from '../apps/api/build/src/auth/grants.js'
import { openAccountCommands } from '../apps/api/build/src/data/account-commands.js'
import { FeatureDataModule, ModuleData } from '../apps/api/build/src/data/data.module.js'
import { tenantAccess } from '../apps/api/build/src/access/tenant-access.js'
import { initialize } from '../apps/api/build/examples/account-commands.js'

const postgresUrl = process.env.BP_ACCOUNT_TEST_URL
const sqlite = process.argv.includes('--sqlite')
if (!sqlite) {
  assert.match(process.env.BP_ISOLATED_IAM_DATABASE ?? '', /^check_iam_[a-f0-9]{24}$/)
  assert.equal(new URL(postgresUrl).pathname, '/' + process.env.BP_ISOLATED_IAM_DATABASE)
}
const owner = 'enterprise.fixture'
const marker = defineModel({
  name: 'marker', classification: { kind: 'private', reason: 'Rollback probe only' },
  versions: [{ version: 1, add: { handler: field.text(), status: field.text() } }],
})
const models = [{ owner, model: marker, principal: 'handler' }]
const ids = () => ({ traceId: randomUUID(), requestId: randomUUID() })
const authority = createAuthority({
  async authorize(g) { assert.equal(g.id, 'worker') },
  async record() {},
})
const person = (work, account = 'personA') => authority.person(ids(), 'https://work.test', account, 1, 'fixture', async () => {}, work)
const command = requestId => ({ requestId, input: {} })
test((sqlite ? 'SQLite' : 'PG') + ' shared registry and tenant — rollback, replay, isolation and revocation', async t => {
  const storage = sqlite ? { directory: await mkdtemp(join(tmpdir(), 'registry-')) } : { postgresUrl }
  const tenantModels = [{ owner, model: marker }]
  const options = { tenant: prefix + '_shared', ...storage, models, tenantModels }
  const pending = tenant => manageSchemas('diff', tenantModels, { ...storage, tenant })
  let valid = true
  const job = (r, fn, generation = r.generation) => authority.job(ids(), {
    id: 'worker', purpose: 'activation', target: r.application, generation,
  }, fn)
  const plans = new Map()
  const receipts = new Map()
  const changes = new Map()
  const policy = {
    verify: authority.verify,
    async now() { return Date.now() },
    async existing() { return 'free' },
    async authorize(g, key) {
      return { version: 'v1', plan: plans.get(key), change: changes.get(key), inspect: receipts.get(key),
        rules: changes.has(key) ? [] : [{ model: marker,
          allow: (op, _id, values) => op !== 'create' || values.handler === g.id }] }
    },
    async revalidate() { return valid },
  }
  const open = mode => openAccountCommands(owner, { ...options, mode }, policy)
  let host = await open('apply')
  t.after(async () => {
    await host.close()
    if (sqlite) await rm(storage.directory, { recursive: true, force: true })
  })
  await assert.rejects(open('verify'), /ALREADY_OPEN/)
  const read = (c, id) => person(g => c.atomic(g, command(randomUUID()), tx => tx.model(marker).get(id)))
  const first = planFor('a')
  plans.set('first', first)
  let escaped, auditId, trace
  const injected = ['reserve', 'organization', 'one', 'two', 'authorization', 'fence', 'caught', 'result']
  for (const stop of injected) {
    let row, receipt
    const ready = Promise.withResolvers()
    const release = Promise.withResolvers()
    const run = person(async g => {
      trace = g.trace
      try {
        await host.commands.atomic(g, command('first'), async tx => {
          escaped = tx.model(marker)
          row = await escaped.create({ handler: g.id, status: 'pending' })
          const fail = async stage => {
            if (stage !== stop) return
            ready.resolve()
            await release.promise
            if (stop === 'caught' || stop === 'result') return
            if (stop === 'fence') valid = false
            else throw Error('INJECTED_' + stop)
          }
          await tx.tenant.reserve()
          await fail('reserve')
          await tx.tenant.initialize()
          await fail('organization')
          for (const p of people) {
            const m = await tx.tenant.link(p)
            assert.deepEqual(await tx.tenant.link(p), m)
            await fail(p)
          }
          receipt = await tx.tenant.authorize()
          receipts.set(receipt.resourceKey, receipt)
          await fail('authorization')
          await fail('fence')
          await fail('caught')
          if (stop === 'caught')
            await assert.rejects(escaped.create({ handler: 'other', status: 'bad' }), /ROW_FORBIDDEN/)
          await fail('result')
          if (stop === 'result') return { invalid: NaN }  // SDK serialization after audit
        })
        assert.fail('expected rollback')
      } catch (e) {
        valid = true
        const errors = { fence: /BINDING_CHANGED/, caught: /ROW_FORBIDDEN/, result: /TRANSACTION_JSON_REQUIRED/ }
        assert.match(e.message, errors[stop] ?? new RegExp('INJECTED_' + stop))
        auditId = await host.commands.audit(g, 'rollback')
      }
    })
    await Promise.race([ready.promise, run])
    try {
      // The public schema inspector uses an independent read-only PG session.
      if (!sqlite) assert.equal((await pending(first.tenant)).length, 1)
    } finally { release.resolve() }
    await run
    await assert.rejects(escaped.get(row), /TRANSACTION_CLOSED/)
    await host.close()
    host = await open('verify')
    assert.equal((await pending(first.tenant)).length, 1)
    await assert.rejects(read(host.commands, row), /ROW_UNAVAILABLE/)
    if (receipt) await assert.rejects(person(g => host.commands.inspect(g, receipt)), /ROW_UNAVAILABLE/)
    assert.deepEqual(await person(g => host.commands.readAudit(g, auditId)), { trace, outcome: 'rollback' })
    t.diagnostic('rollback + reopen verified: ' + stop)
  }
  const deadline = Date.now() + 60000
  function feature(name) {
    const url = new URL('../apps/api/build/src/modules/enterprise/' + name + '/' + name + '.module.js', import.meta.url)
    const provider = FeatureDataModule.forFeature(url.href).providers.find(p => p.provide === ModuleData)
    return provider.useFactory(null, null, host)
  }
  assert.equal(feature('other').account, undefined)
  assert.equal(feature('fixture').account, host.commands)
  const issue = key => person(g => initialize(feature('fixture'), g, key, marker, people, deadline))
  await assert.rejects(job(first, g => host.commands.atomic(g, command('first'),
    async () => assert.fail('wrong job generation')), 2), /JOB_SCOPE/)
  const a = await issue('first')
  receipts.set(a.receipt.resourceKey, a.receipt)
  await host.close()
  host = await open('verify')
  assert.deepEqual(await pending(first.tenant), [])
  assert.deepEqual(await issue('first'), a)
  assert.deepEqual(await person(g => host.commands.lookup(g, first)), a.receipt)
  await assert.rejects(person(g => host.commands.lookup(g, { ...first, generation: 2 })), /RESOURCE_UNKNOWN/)
  assert.equal((await read(host.commands, a.row)).status, 'done')
  const db = await openDatabase({ ...storage, tenant: first.tenant, organization: first.organization,
    resume: true, requireExisting: true, schemas: { models: tenantModels, mode: 'verify' } })
  try {
    assert.equal(db.storage.initialized, false)
    const org = await db.organization.snapshot()
    assert.equal(org.company.id, first.companyId)
    assert.deepEqual(org.organizationManagers, first.organization.organizationManagers)
    assert.equal(org.appointments.length, 2)
    assert.equal(org.people.length, 2)
  } finally { await db.close() }
  plans.set('duplicate', { ...planFor('c'), credit: first.credit.toUpperCase() })
  await assert.rejects(issue('duplicate'), /TENANT_CONFLICT/)
  await assert.rejects(person(g => host.commands.atomic(g, command('foreign'), async tx =>
    tx.model(marker).create({ handler: 'other', status: 'pending' }))), /ROW_FORBIDDEN/)
  await assert.rejects(person(g => host.commands.atomic(g, command('model'), async tx =>
    tx.model(structuredClone(marker)))), /MODEL_FORBIDDEN/)

  // Independent principals compete via the one supported writer queue.
  const started = Promise.withResolvers(), unlock = Promise.withResolvers()
  const bPlan = planFor('b')
  plans.set('second', bPlan)
  plans.set('waiter', { ...planFor('d'), credit: bPlan.credit.toUpperCase() })
  const holding = person(g => host.commands.atomic(g, command('second'), async tx => {
    await tx.tenant.reserve()
    started.resolve()
    await unlock.promise
    await tx.tenant.initialize()
    for (const p of people) await tx.tenant.link(p)
    return tx.tenant.authorize()
  }))
  await Promise.race([started.promise, holding])
  let settled = false
  const waiting = person(g => host.commands.atomic(g, command('waiter'), async tx => {
    await tx.tenant.reserve()
  }), 'personB').catch(e => e).finally(() => { settled = true })
  await wait(100)
  unlock.resolve()
  assert.equal(settled, false)
  const b = await holding
  assert.equal((await waiting).message, 'TENANT_CONFLICT')
  receipts.set(b.resourceKey, b)

  const lock = Promise.withResolvers(), resume = Promise.withResolvers()
  const blocker = person(g => host.commands.atomic(g, command('block'), async tx => {
    await tx.model(marker).update(a.row, { status: 'done' }, { status: 'done' })
    lock.resolve()
    await resume.promise
  }))
  await Promise.race([lock.promise, blocker])
  const until = Date.now() + 80
  const expired = person(g => host.commands.atomic(g, command('expire'), async tx => {
    tx.fence(until, {})
    await tx.model(marker).update(a.row, { status: 'done' }, { status: 'late' })
    assert.ok(await tx.now() >= until)
  }))
  await wait(160)
  resume.resolve()
  await blocker
  await assert.rejects(expired, /TRANSACTION_EXPIRED/)
  assert.equal((await read(host.commands, a.row)).status, 'done')

  // T07/T08/T10: an active answer for the wrong evidence must fail closed.
  const other = a.receipt
  for (const patch of [
    { tenant: b.tenant }, { companyId: b.companyId }, { ref: b.ref }, { generation: 2 },
    { resourceKey: b.resourceKey }, { application: b.application }, { planDigest: b.planDigest },
    { members: b.members }, { authorizationVersion: 9 }, { organizationVersion: 2 },
  ]) {
    const forged = { ...other, ...patch }
    await assert.rejects(person(g => host.commands.inspect(g, forged)), /RESOURCE_MISMATCH/)
  }
  changes.set('foreign-member', { receipt: other, ref: b.members[0].ref, revision: 1, state: 'paused' })
  await assert.rejects(person(g => host.commands.atomic(g, command('foreign-member'),
    tx => tx.revoke())), /MEMBER_MISMATCH/)
  await assert.rejects(person(g => host.commands.readAudit(g, auditId), 'personB'), /ROW_UNAVAILABLE/)

  const source = {
    async candidates() { return [a.receipt, b] },
    async continuous() { return true },
    async resolve(_g, r, action) {
      return { tenant: r.tenant, companyId: r.companyId, action, range: 'own', person: 'one',
        post: 'postone', department: 'root', organizationVersion: 1, authorizationVersion: 1 }
    },
  }
  const access = tenantAccess(authority.verify, host.commands, source)
  const list = () => person(g => access.organizations(g))
  let invoked = 0
  async function blocked() {
    for (const action of ['directory', 'detail', 'post', 'admin', 'cache']) {
      await assert.rejects(person(g => access.route(g, first.tenant, action, undefined, async () => {
        invoked++
      })), /INACTIVE_RESOURCE|UNAVAILABLE/)
    }
    await assert.rejects(job(other, g => access.gate(g, other)), /INACTIVE_RESOURCE|UNAVAILABLE/)
    assert.equal(invoked, 0)
  }
  assert.deepEqual(await list(), [])
  await blocked()
  source.terminal = async () => { throw Error('UNAVAILABLE') }
  await blocked()
  for (const state of ['inactive', 'unknown']) {
    source.terminal = async receipt => ({ state, receipt })
    await blocked()
    assert.deepEqual(await list(), [])
  }
  source.terminal = async receipt => ({ state: 'active', receipt: { ...receipt, generation: 99 } })
  assert.deepEqual(await list(), [])
  await blocked()
  source.terminal = async receipt => ({ state: 'active', receipt })
  await job(other, g => access.gate(g, other))
  await assert.rejects(job(other, g => access.gate(g, other), 2), /JOB_SCOPE/)
  await assert.rejects(person(g => access.gate(g, other)), /JOB_REQUIRED/)
  const route = (tenant, post) => person(g => access.route(g, tenant, 'detail', post, async s => s.tenant))
  assert.deepEqual(await Promise.all([route(first.tenant), route(b.tenant)]), [first.tenant, b.tenant])
  await assert.rejects(route(first.tenant, 'posttwo'), /ACCESS_DENIED/)
  await assert.rejects(route('other'), /ACCESS_DENIED/)
  const resolve = source.resolve
  for (const patch of [{ organizationVersion: 2 }, { authorizationVersion: 2 }, { range: '' },
    { person: 'foreign' }, { action: 'admin' }, { tenant: b.tenant }, { department: '' }]) {
    source.resolve = async (...args) => ({ ...await resolve(...args), ...patch })
    await assert.rejects(route(first.tenant), /ACCESS_DENIED/)
  }
  const terminal = source.terminal
  source.resolve = async (...args) => {
    source.terminal = async () => ({ state: 'inactive' })
    return resolve(...args)
  }
  await assert.rejects(route(first.tenant), /INACTIVE_RESOURCE/)
  source.terminal = terminal
  source.resolve = resolve
  source.continuous = async account => account !== 'personB'
  await assert.rejects(route(first.tenant), /MEMBER_REVOKED/)
  source.continuous = async () => true
  const change = { receipt: b, ref: b.members[0].ref, revision: 1, state: 'paused' }
  changes.set('pause', change)
  const revoke = (key, abort) => person(g => host.commands.atomic(g, command(key), async tx => {
    const result = await tx.revoke()
    if (abort) throw Error('ABORT')
    return result
  }))
  await assert.rejects(revoke('pause', true), /ABORT/)
  assert.equal((await list()).length, 2)
  source.resolve = async (...args) => {
    assert.equal((await revoke('pause')).revision, 2)
    return resolve(...args)
  }
  await assert.rejects(route(b.tenant), /MEMBER_REVOKED/)
  source.resolve = resolve
  await assert.rejects(person(g => host.commands.atomic(g, command('second'),
    async () => assert.fail('replay must not recreate'))), /MEMBER_REVOKED/)
  await assert.rejects(job(b, g => access.gate(g, b)), /MEMBER_REVOKED/)
  changes.set('stale', change)
  await assert.rejects(revoke('stale'), /STALE_MEMBER/)
  changes.set('remove', { ...change, revision: 2, state: 'removed' })
  assert.equal((await revoke('remove')).revision, 3)
  await assert.rejects(route(b.tenant), /MEMBER_REVOKED/)
  assert.deepEqual(await list(), [{ tenant: first.tenant, companyId: first.companyId }])
})

// The same cases run against the disposable PostgreSQL database and SQLite.
async function fixture(t) {
  const storage = sqlite ? { directory: await mkdtemp(join(tmpdir(), 'fence-')) } : { postgresUrl }
  const tenant = 'check' + randomBytes(10).toString('hex')
  const state = { now: 10, member: 'v1', enabled: true, permit: {}, occupancy: 'free' }
  const policy = {
    verify: authority.verify,
    async now() { return state.now },
    async existing() { return state.occupancy },
    async authorize(g) {
      return { version: 'v1', rules: [{ model: marker,
        allow: (op, _id, values) => op !== 'create' || values.handler === g.id }],
        ...state.permit }
    },
    async revalidate(_g, _version, versions) {
      return state.enabled && (!versions.member || versions.member === state.member)
    },
  }
  const open = mode => openAccountCommands(owner, { ...storage, tenant, models, mode }, policy)
  let host = await open('apply')
  t.after(async () => {
    await host.close()
    if (sqlite) await rm(storage.directory, { recursive: true, force: true })
  })
  const run = (key, work, account = 'personA', input = {}) =>
    person(g => host.commands.atomic(g, { requestId: key, input }, work), account)
  const read = (id, account) => run(randomUUID(), tx => tx.model(marker).get(id), account)
  return { state, run, read, async reopen() {
    await host.close()
    host = await open('verify')
  } }
}

test('T01/T06 dynamic fences survive response loss, restart and replay', async t => {
  const { run, read, state, reopen } = await fixture(t)
  let count = 0, saved
  const work = async tx => {
    count++
    tx.fence(20, { member: 'v1' })
    tx.fence(30, {})
    saved = await tx.model(marker).create({ handler: 'personA', status: 'once' })
    return saved
  }
  // Lose the reply only after the command has resolved.
  await run('once', work)
  await reopen()
  assert.equal(await run('once', work), saved)
  assert.equal((await read(saved)).status, 'once')
  state.now = 20
  await assert.rejects(run('once', work), /TRANSACTION_EXPIRED/)
  state.now = 11
  state.member = 'v2'
  await assert.rejects(run('once', work), /BINDING_CHANGED/)
  state.member = 'v1'
  state.permit = { deadline: 10 }
  await assert.rejects(run('once', work), /TRANSACTION_EXPIRED/)
  state.permit = {}
  state.enabled = false
  await assert.rejects(run('once', work), /BINDING_CHANGED/)
  state.enabled = true
  await assert.rejects(run('once', work, 'personB'), /REQUEST_CONFLICT/)
  await assert.rejects(run('once', work, 'personA', { changed: true }), /REQUEST_CONFLICT/)
  assert.equal(count, 1)
  assert.equal(await run('void', async () => {}), undefined)
  assert.equal(await run('void', async () => assert.fail('replayed void')), undefined)
})

test('T02 caught public command failures invalidate all previous writes', async t => {
  const { run, read, reopen } = await fixture(t)
  const row = await run('seed', tx => tx.model(marker).create({ handler: 'personA', status: 'initial' }))
  const failures = [
    [/ROW_FORBIDDEN/, tx => tx.model(marker).create({ handler: 'other', status: 'invalid' })],
    [/MODEL_FORBIDDEN/, tx => tx.model(structuredClone(marker))],
    [/INVALID_DEADLINE/, tx => tx.fence(NaN, {})],
    [/BINDING_CHANGED/, tx => { tx.fence(20, { member: 'v1' }); tx.fence(20, { member: 'v2' }) }],
    [/USE_TRANSACTION_HANDLE/, () => run('nested', async () => {})],
    [/INVALID_SUBJECT/, tx => tx.existing('bad')],
    [/TRANSITION_REJECTED/, tx => tx.model(marker).update(row, { status: 'old' }, { status: 'bad' })],
  ]
  for (const [expected, fail] of failures) {
    await assert.rejects(run('attempt', async tx => {
      await tx.model(marker).update(row, { status: 'initial' }, { status: 'changed' })
      await assert.rejects(async () => fail(tx), expected)
    }), expected)
    await reopen()
    assert.equal((await read(row)).status, 'initial')
  }
  assert.equal(await run('attempt', async () => 'retried'), 'retried')
})

test('T03/T05/T08/T09 staged rows, task and read rights after authority changes', async t => {
  const { state, run, read, reopen } = await fixture(t)
  for (const [key, expected] of [['binding', /BINDING_CHANGED/], ['deadline', /TRANSACTION_EXPIRED/]]) {
    const staged = []
    await assert.rejects(run(key, async tx => {
      tx.fence(20, { member: 'v1' })
      for (const status of ['pending', 'task', 'receipt'])
        staged.push(await tx.model(marker).create({ handler: 'personA', status }))
      if (key === 'binding') state.member = 'v2'
      else state.now = 20
    }), expected)
    state.now = 10
    state.member = 'v1'
    await reopen()
    for (const id of staged) await assert.rejects(read(id), /ROW_UNAVAILABLE/)
  }
  const row = await run('mine', tx => tx.model(marker).create({ handler: 'personA', status: 'mine' }))
  await assert.rejects(read(row, 'personB'), /ROW_UNAVAILABLE/)
  await assert.rejects(run('foreign', tx => tx.model(marker).update(row, { status: 'mine' },
    { status: 'other' }), 'personB'), /TRANSITION_REJECTED/)
  assert.equal((await read(row)).status, 'mine')
  state.permit = { plan: planFor('z') }
  for (const [value, expected] of [['occupied', /SUBJECT_UNAVAILABLE/],
    ['registered', /SUBJECT_UNAVAILABLE/], ['unknown', /OCCUPANCY_UNAVAILABLE/]]) {
    state.occupancy = value
    await assert.rejects(run('existing', async () => assert.fail('not free')), expected)
  }
})
