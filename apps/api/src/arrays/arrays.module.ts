import { ArraysPort } from '../ports.ts'
import { Injectable, Module } from '@nestjs/common'
import { isDeepStrictEqual } from 'node:util'
import assert from 'node:assert/strict'
import type { Org } from '@ideal-link/contracts/model'
import type { PostContext, AdminContext } from '../access/access.module.ts'

function fixed(config: Org) {
  const { arrays, factDefinitions, baseAccess, version, ...rest } = config
  return rest
}

@Injectable()
class ArraysService implements ArraysPort {
  async configure({ admin, log }: AdminContext, input: Org, publish: boolean) {
    const current = await admin.snapshot()
    const next = structuredClone(input)
    assert(Array.isArray(next?.factDefinitions) && Array.isArray(next.arrays), 'INVALID_POLICY')
    assert(next.version === current.version + 1, 'STALE_POLICY')
    // A grant or field publication cannot bypass the organization command log.
    assert(isDeepStrictEqual(fixed(next), fixed(current)), 'ORG_COMMAND_REQUIRED')
    const args = { version: next.version }
    const preview = await log.sdk('previewOrganization', args, () =>
      admin.previewOrganization(next),
    )
    if (publish) {
      await log.sdk('publishOrganization', args, () => admin.publishOrganization(next))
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
@Module({ providers: [{ provide: ArraysPort, useClass: ArraysService }], exports: [ArraysPort] })
export class ArraysModule {}
