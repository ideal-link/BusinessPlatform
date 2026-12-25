import { Injectable, Module } from '@nestjs/common'
import { PaymentsPort } from '../ports.ts'
import type { PostContext } from '../../../access/access.module.ts'
import type { PaymentCommand } from '@ideal-link/database'

@Injectable()
class PaymentsService implements PaymentsPort {
  async overview(
    { log, client }: PostContext,
    { arrayId, offset = 0 }: { arrayId: string; offset?: number },
  ) {
    const totals = await log.sdk('paymentTotals', { arrayId }, () => client.paymentTotals(arrayId))
    const query = { arrayId, action: 'apply', limit: 15, offset }
    const entries = await log.sdk('listOperations', query, () => client.listOperations(query))
    return { totals, entries }
  }
  async detail({ log, client }: PostContext, input: { arrayId: string; number: string }) {
    const { arrayId, number } = input
    const matter = await log.sdk('getMatter', input, () => client.getMatter(arrayId, number))
    const { rows } = await log.sdk('listOperations', input, () => client.listOperations(input))
    const directory = await client.arrayDirectory(matter.address.policy)
    const fields = directory.find((d) => d.address.array.id === arrayId)?.fields ?? {}
    return { matter, events: rows.sort((a, b) => a.version! - b.version!), fields }
  }
  operate({ log, client }: PostContext, command: PaymentCommand) {
    return log.sdk('operate', { ...command, values: Object.keys(command.values) }, () =>
      client.operate(command),
    )
  }
}
@Module({
  providers: [{ provide: PaymentsPort, useClass: PaymentsService }],
  exports: [PaymentsPort],
})
export class PaymentsModule {}
