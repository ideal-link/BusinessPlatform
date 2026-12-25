import { Injectable, Module } from '@nestjs/common'
import type { OrganizationCommand } from '@ideal-link/database'
import type { AdminContext } from '../../../access/access.module.ts'
import type { AdminData } from '../../../data/ports.ts'
import { OrganizationPort } from '../ports.ts'

@Injectable()
class OrganizationService implements OrganizationPort {
  history({ admin, log }: AdminContext, input: Parameters<AdminData['history']>[0]) {
    return log.sdk('organization.history', input, () => admin.history(input))
  }
  preview({ admin, log }: AdminContext, input: OrganizationCommand) {
    return log.sdk('organization.preview', input, () => admin.preview(input))
  }
  execute({ admin, log }: AdminContext, input: OrganizationCommand) {
    return log.sdk('organization.execute', input, () => admin.execute(input))
  }
}
@Module({
  providers: [{ provide: OrganizationPort, useClass: OrganizationService }],
  exports: [OrganizationPort],
})
export class OrganizationModule {}
