import { Injectable, Module } from '@nestjs/common'
import type { productRoutes } from '@ideal-link/contracts/product'
import { resource, type ResourceAction } from '../../core/operations.ts'
import { ResourcesPort } from '../../core/ports.ts'
import { ResourcesModule } from '../../resources/resources.module.ts'
import * as dto from './inputs.ts'

@Injectable()
export class ProductAdminOperations {
  constructor(private readonly resources: ResourcesPort) {}

  readonly actions = {
    productCatalog: resource(dto.empty, (ctx) => this.resources.catalog(ctx)),
    productChange: resource(
      dto.resource,
      (ctx, command) => this.resources.execute(ctx, command),
      'write',
    ),
  } satisfies Record<keyof typeof productRoutes, ResourceAction>
}

@Module({
  imports: [ResourcesModule],
  providers: [ProductAdminOperations],
  exports: [ProductAdminOperations],
})
export class ProductAdminModule {}
