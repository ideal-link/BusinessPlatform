import { Injectable, Module } from '@nestjs/common'
import { PaymentsPort } from '../ports.ts'
import type { PostContext } from '../../../access/access.module.ts'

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
}
@Module({
  providers: [{ provide: PaymentsPort, useClass: PaymentsService }],
  exports: [PaymentsPort],
})
export class PaymentsModule {}
