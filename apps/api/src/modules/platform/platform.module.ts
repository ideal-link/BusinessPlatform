import { Injectable, Module } from '@nestjs/common'
import type { platformRoutes } from '@ideal-link/contracts/platform'
import { resource, type ResourceAction } from '../../core/operations.ts'
import { ResourcesPort } from '../../core/ports.ts'
import { ResourcesModule } from '../../resources/resources.module.ts'
import * as dto from './inputs.ts'

@Injectable()
export class PlatformAdminOperations {
  constructor(private readonly resources: ResourcesPort) {}

  readonly actions = {
    platformCatalog: resource(dto.empty, (ctx) => this.resources.catalog(ctx)),
    platformChange: resource(
      dto.resource,
      (ctx, command) => this.resources.execute(ctx, command),
      'write',
    ),
  } satisfies Record<keyof typeof platformRoutes, ResourceAction>
}

@Module({
  imports: [ResourcesModule],
  providers: [PlatformAdminOperations],
  exports: [PlatformAdminOperations],
})
export class PlatformAdminModule {}
