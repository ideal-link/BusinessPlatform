import { ResourcesModule } from './resources/resources.module.ts'
import { PaymentsModule } from './payments/payments.module.ts'
import { EventsModule } from './events/events.module.ts'
import type { PlatformOptions } from './data/ports.ts'
import { Module } from '@nestjs/common'
import type { DynamicModule } from '@nestjs/common'
import { DataModule } from './data/data.module.ts'
import { AccessModule } from './access/access.module.ts'
import { OrganizationModule } from './organization/organization.module.ts'
import { ArraysModule } from './arrays/arrays.module.ts'
import { RecordsModule } from './records/records.module.ts'
import { QueryModule } from './query/query.module.ts'
import { WorkspaceModule } from './workspace/workspace.module.ts'
import { PlatformService } from './platform.service.ts'

@Module({
  imports: [
    AccessModule,
    ResourcesModule,
    PaymentsModule,
    OrganizationModule,
    ArraysModule,
    RecordsModule,
    QueryModule,
    WorkspaceModule,
  ],
  providers: [PlatformService],
  exports: [PlatformService],
})
export class AppModule {
  static register(folder: string, options: PlatformOptions = {}): DynamicModule {
    return {
      module: AppModule,
      imports: [DataModule.register(folder, options), EventsModule.register(options)],
    }
  }
}
