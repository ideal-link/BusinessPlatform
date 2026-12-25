import { Module, type DynamicModule } from '@nestjs/common'
import { EventsModule } from './events/events.module.ts'
import type { PlatformOptions } from './data/ports.ts'
import { DataModule } from './data/data.module.ts'
import { AccessModule } from './access/access.module.ts'
import { PlatformAdminModule } from './modules/platform/platform.module.ts'
import { ProductAdminModule } from './modules/product/product.module.ts'
import { EnterpriseModule } from './modules/enterprise/enterprise.module.ts'
import { PlatformService } from './platform.service.ts'

@Module({
  imports: [AccessModule, PlatformAdminModule, ProductAdminModule, EnterpriseModule],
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
