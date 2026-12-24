import { Injectable, Module } from '@nestjs/common'
import type { Database, OrganizationCommand } from '@ideal-link/database'
import { DataService } from '../data/data.module.ts'
import type { AdminContext } from '../access/access.module.ts'

@Injectable()
export class OrganizationService {
  constructor(private readonly data: DataService) {}
  history({ log }: AdminContext, input: Parameters<Database['organization']['history']>[0]) {
    return log.sdk('organization.history', input, () => this.data.db.organization.history(input))
  }
  preview({ operator, log }: AdminContext, input: OrganizationCommand) {
    return log.sdk('organization.preview', input, () =>
      this.data.db.organization.preview(operator, input),
    )
  }
  async execute({ operator, log }: AdminContext, input: OrganizationCommand) {
    const version = await log.sdk('organization.execute', input, () =>
      this.data.db.organization.execute(operator, input),
    )
    await this.data.refresh()
    return version
  }
}
@Module({ providers: [OrganizationService], exports: [OrganizationService] })
export class OrganizationModule {}
