import { RecordsPort } from '../ports.ts'
import { Injectable, Module } from '@nestjs/common'
import type { Command } from '@ideal-link/database'
import type { PostContext } from '../../../access/access.module.ts'

@Injectable()
class RecordsService implements RecordsPort {
  submit({ log, client }: PostContext, input: Command) {
    return log.sdk('recordFact', { ...input, values: Object.keys(input.values ?? {}) }, () =>
      client.recordFact(input),
    )
  }
  async event({ log, client }: PostContext, input: { arrayId: string; eventId: string }) {
    const q = { arrayId: input.arrayId, eventId: input.eventId }
    const events = await log.sdk('listOperations', q, () => client.listOperations(q))
    const event = events.rows[0]
    if (!event) return null
    const historic = await log.sdk('arrayDirectory', [event.address.policy], () =>
      client.arrayDirectory(event.address.policy),
    )
    const labels = historic.find((a) => a.address.array.id === event.arrayId)?.fields
    return { ...event, labels }
  }
}
@Module({ providers: [{ provide: RecordsPort, useClass: RecordsService }], exports: [RecordsPort] })
export class RecordsModule {}
