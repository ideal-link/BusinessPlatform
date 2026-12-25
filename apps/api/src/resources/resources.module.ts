import { Injectable, Module } from '@nestjs/common'
import { ResourcesPort } from '../core/ports.ts'
import type { ResourceContext } from '../access/access.module.ts'
import type { ResourceCommand } from '@ideal-link/database'

@Injectable()
class ResourcesService implements ResourcesPort {
  catalog({ log, scope, resources }: ResourceContext) {
    return log.sdk('resources.catalog', { scope }, resources.catalog)
  }
  execute({ log, scope, resources }: ResourceContext, command: ResourceCommand) {
    const { op, revision, key } = command
    return log.sdk('resources.execute', { scope, op, revision, key }, () =>
      resources.execute(command),
    )
  }
}
@Module({
  providers: [{ provide: ResourcesPort, useClass: ResourcesService }],
  exports: [ResourcesPort],
})
export class ResourcesModule {}
