import { Injectable, Module } from '@nestjs/common'
import { isDeepStrictEqual } from 'node:util'
import assert from 'node:assert/strict'
import type { Org } from '../model.ts'
import type { PostContext, AdminContext } from '../access/access.module.ts'
import { DataService } from '../data/data.module.ts'

function fixed(config: Org) {
  const { arrays, factDefinitions, baseAccess, version, ...rest } = config
  return rest
}

@Injectable()
export class ArraysService {
  constructor(private readonly data: DataService) {}
  async configure({ log }: AdminContext, input: Org, publish: boolean) {
    const next = structuredClone(input)
    assert(Array.isArray(next?.factDefinitions) && Array.isArray(next.arrays), 'INVALID_POLICY')
    assert(next.version === this.data.org.version + 1, 'STALE_POLICY')
    // A grant or field publication cannot bypass the organization command log.
    assert(isDeepStrictEqual(fixed(next), fixed(this.data.org)), 'ORG_COMMAND_REQUIRED')
    const args = { version: next.version }
    const preview = await log.sdk('previewOrganization', args, () =>
      this.data.db.previewOrganization(next),
    )
    if (publish) {
      await log.sdk('publishOrganization', args, () => this.data.db.publishOrganization(next))
      await this.data.refresh()
    }
    return preview
  }
  directory({ log, client }: PostContext) {
    return log.sdk('baseArrays', [], () => client.baseArrays())
  }
  history({ log, client }: PostContext, input: { arrayId: string; key: string; before?: number }) {
    return log.sdk('unitHistory', input, () =>
      client.unitHistory(input.arrayId, input.key, input.before),
    )
  }
}
@Module({ providers: [ArraysService], exports: [ArraysService] })
export class ArraysModule {}
