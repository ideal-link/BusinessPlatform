import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { openDatabase } from '@ideal-link/database'
import { defineModel, manageSchemas } from '@ideal-link/database/schema'
import { enterpriseRoutes as routes } from '@ideal-link/contracts/enterprise'
import { initial } from '../../src/seed.ts'
import { startServer } from '../../src/http/bootstrap.ts'
import { discoverModels, featureOwner } from '../../src/data/discovery.ts'
import Message from '../../src/modules/enterprise/messages/schemas/message.schema.ts'

test('消息中心从旧版数据升级，按本人收发、幂等、已读与重新启动', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'bp-inbox-'))
  const postgresUrl = process.env.BP_HTTP_PG_URL
  if (postgresUrl) assert.match(process.env.BP_TEST_PREFIX ?? '', /^check[a-f0-9]{20}$/)
  const tenant = postgresUrl ? process.env.BP_TEST_PREFIX + '_messages' : 'demo'
  const target = postgresUrl ? { postgresUrl, tenant } : { directory, tenant }
  const registrations = await discoverModels()
  const binding = registrations.find((e) => e.model === Message)!
  assert.equal(binding.owner, 'enterprise.messages')
  assert.throws(() => featureOwner(import.meta.url), /INVALID_FEATURE_MODULE/)
  const v1 = defineModel({
    ...Message,
    classification: { kind: 'private', reason: 'V1 仅用于个人收件箱，尚未接入经营取数' },
    versions: [Message.versions[0]],
  })
  const models = [{ owner: binding.owner, model: v1 }]
  const legacy = await openDatabase({
    ...target,
    organization: initial(),
    schemas: { models, mode: 'apply' },
  })
  const store = legacy.forActor({ userId: 'wang', postId: 'manager' }).model(binding.owner, v1)
  const requestId = randomUUID()
  const old = await store.create({
    request_id: requestId,
    sender_name: '王建明',
    recipient: 'lin',
    recipient_name: '林晓',
    subject: '早班安排',
    body: '明天九点集合',
    read_at: '2010-12-22T09:00:00.000Z',
  })
  await legacy.close()
  const migrated = await openDatabase({
    ...target,
    organization: initial(),
    resume: true,
    schemas: { models: registrations, mode: 'apply' },
  })
  try {
    const [history] = await migrated
      .forActor({ userId: 'wang', postId: 'manager' })
      .model(binding.owner, Message)
      .list({ id: old.id })
    assert.equal(history.delivered_department, 'project')
    assert.equal(history.delivered_post, 'buyer')
    assert.equal(history.delivered_origin, 'history')
    assert.equal(history.sent_post, 'manager')
    assert.equal(history.sent_origin, 'history')
    assert.equal(history.opened_post, null)
    assert.equal(history.updated_at, old.updated_at)
  } finally {
    await migrated.close()
  }
  const options = postgresUrl ? { postgres: { tenant, postgresUrl } } : {}
  let app = await startServer(directory, 0, options)
  t.after(async () => {
    try {
      await app.close()
    } finally {
      await rm(directory, { recursive: true, force: true })
    }
  })
  type Op = 'messageList' | 'messageSend' | 'messageRead'
  async function call(op: Op, actor: string, input: object, error?: string) {
    const r = await fetch((await app.getUrl()) + routes[op], {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ actor, input }),
    })
    const result = await r.json()
    assert.equal(r.status, error ? 400 : 200, JSON.stringify(result))
    assert.equal(result.error, error)
    return result.value
  }
  const manager = 'wang/manager',
    employee = 'lin/buyer',
    other = 'zhou/safety'
  const list = (actor: string, box = 'inbox') => call('messageList', actor, { box })
  const [converted] = (await list(employee)).rows
  assert.deepEqual(converted, {
    id: old.id,
    title: old.subject,
    body: old.body,
    sender: '王建明',
    recipient: '林晓',
    sentAt: old.created_at,
    readAt: old.read_at,
    priority: 'normal',
  })
  assert.equal(
    (
      await call('messageSend', manager, {
        recipient: 'lin',
        requestId,
        title: old.subject,
        body: old.body,
      })
    ).id,
    old.id,
  )
  const input = {
    requestId: randomUUID(),
    recipient: 'lin',
    title: '补件通知',
    body: '请补交清单',
    priority: 'urgent',
  }
  await call('messageSend', manager, { ...input, recipient: 'li' }, 'REFERENCE_FORBIDDEN')
  await call('messageSend', manager, { ...input, owner: 'other' }, 'INVALID_REQUEST')
  await call('messageSend', manager, { ...input, priority: 'invalid' }, 'INVALID_REQUEST')
  await call('messageList', 'admin', { box: 'inbox' }, 'SELECT_ACTOR')
  const sent = await call('messageSend', manager, input)
  assert.deepEqual(await call('messageSend', manager, input), sent)
  await call('messageSend', manager, { ...input, title: '不同标题' }, 'REQUEST_CONFLICT')
  assert.equal((await list(manager, 'sent')).rows.length, 2)
  assert.equal((await list(manager)).rows.length, 0)
  assert.equal((await list(other)).rows.length, 0)
  assert.equal(
    (await list(employee)).rows.find((r: { id: string }) => r.id === sent.id).priority,
    'urgent',
  )
  await call('messageRead', other, sent, 'MESSAGE_NOT_FOUND')
  await call('messageRead', manager, sent, 'MESSAGE_NOT_FOUND')
  const read = await call('messageRead', employee, sent)
  await app.close()
  assert.deepEqual(await manageSchemas('diff', registrations, target), [])
  app = await startServer(directory, 0, options)
  assert.deepEqual(await call('messageRead', employee, sent), read)
  assert.equal(
    (await list(manager, 'sent')).rows.find((r: { id: string }) => r.id === sent.id).readAt,
    read.readAt,
  )
})
