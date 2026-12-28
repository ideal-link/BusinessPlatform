import { Injectable, Module } from '@nestjs/common'
import { MattersPort } from '../ports.ts'
import type { PostContext } from '../../../access/access.module.ts'
import type { MatterCommand } from '@ideal-link/database'

@Injectable()
class MattersService implements MattersPort {
  async detail({ log, client }: PostContext, input: { arrayId: string; number: string }) {
    const { arrayId, number } = input
    const matter = await log.sdk('getMatter', input, () => client.getMatter(arrayId, number))
    const { rows } = await log.sdk('listOperations', input, () => client.listOperations(input))
    const directory = await client.arrayDirectory(matter.address.policy)
    const fields = directory.find((d) => d.address.array.id === arrayId)?.fields ?? {}
    return { matter, events: rows.sort((a, b) => a.version! - b.version!), fields }
  }
  operate({ log, client }: PostContext, command: MatterCommand) {
    return log.sdk('operate', { ...command, values: Object.keys(command.values) }, () =>
      client.operate(command),
    )
  }
}
@Module({
  providers: [{ provide: MattersPort, useClass: MattersService }],
  exports: [MattersPort],
})
export class MattersModule {}
