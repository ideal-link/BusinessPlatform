import { Injectable, Module } from '@nestjs/common'
import assert from 'node:assert/strict'
import { z } from 'zod'
import type { PostContext } from '../../../access/access.module.ts'
import { FeatureDataModule, ModuleData } from '../../../data/data.module.ts'
import { post } from '../../../core/operations.ts'
import Message from './schemas/message.schema.ts'

const send = z.strictObject({
  requestId: z.string().uuid(),
  recipient: z.string().min(1).max(128),
  priority: z.enum(['normal', 'urgent']).default('normal'),
  title: z.string().trim().min(1).max(100),
  body: z.string().trim().min(1).max(4000),
})
const list = z.strictObject({
  box: z.enum(['inbox', 'sent']),
  offset: z.number().int().nonnegative().default(0),
})
const mark = z.strictObject({ id: z.string().uuid() })

@Injectable()
export class MessageOperations {
  constructor(private readonly data: ModuleData) {}
  private async send({ client, log }: PostContext, input: z.infer<typeof send>) {
    const store = this.data.model(client, Message)
    const users = (await client.baseArrays()).find((a) => a.key === 'user')
    const recipient = users?.rows.find((r) => r.id === input.recipient)
    assert(recipient && typeof recipient.name === 'string', 'REFERENCE_FORBIDDEN')
    const { requestId, title, body } = input
    return log.sdk('messages.send', { requestId }, async () => {
      const [prior] = await store.list({ created_by: client.actor.userId, request_id: requestId })
      if (prior) {
        assert(
          prior.recipient === input.recipient &&
            prior.title === title &&
            prior.priority === input.priority &&
            prior.body === body,
          'REQUEST_CONFLICT',
        )
        return { id: prior.id }
      }
      const record = await store.create({
        request_id: requestId,
        sender_name: client.actor.name,
        recipient: input.recipient,
        recipient_name: String(recipient.name),
        title,
        priority: input.priority,
        body,
      })
      return { id: record.id }
    })
  }
  private async list({ client }: PostContext, { box, offset }: z.infer<typeof list>) {
    const store = this.data.model(client, Message)
    const key = box === 'inbox' ? 'recipient' : 'created_by'
    const records = await store.list({ [key]: client.actor.userId }, { offset, limit: 16 })
    return {
      rows: records.slice(0, 15).map((row) => ({
        id: row.id,
        title: row.title,
        priority: row.priority,
        body: row.body,
        sender: row.sender_name,
        recipient: row.recipient_name,
        sentAt: row.created_at,
        readAt: row.read_at,
      })),
      next: records.length > 15 ? offset + 15 : null,
    }
  }
  private async read({ client, log }: PostContext, { id }: z.infer<typeof mark>) {
    const store = this.data.model(client, Message)
    const recipient = client.actor.userId
    return log.sdk('messages.read', { id }, async () => {
      const [row] = await store.list({ id, recipient })
      assert(row, 'MESSAGE_NOT_FOUND')
      if (row.read_at) return { readAt: row.read_at }
      const readAt = new Date().toISOString()
      assert(
        await store.update(id, { recipient, read_at: null }, { read_at: readAt }),
        'MESSAGE_NOT_FOUND',
      )
      // The SDK timestamps the first transition together with its actual organization.
      const [saved] = await store.list({ id, recipient })
      return { readAt: saved.read_at }
    })
  }
  readonly actions = {
    messageSend: post(send, (ctx, input) => this.send(ctx, input), 'write'),
    messageList: post(list, (ctx, input) => this.list(ctx, input)),
    messageRead: post(mark, (ctx, input) => this.read(ctx, input), 'write'),
  }
}

@Module({
  imports: [FeatureDataModule.forFeature(import.meta.url)],
  providers: [MessageOperations],
  exports: [MessageOperations],
})
export class MessagesModule {}
