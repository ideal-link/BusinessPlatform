import { Injectable, Module } from '@nestjs/common'
import { actors } from '@ideal-link/contracts/enterprise'
import type { View } from '@ideal-link/contracts/enterprise'
import type { Session } from '../../../access/access.module.ts'
import { WorkspacePort } from '../ports.ts'

@Injectable()
class WorkspaceService implements WorkspacePort {
  async state(session: Session): Promise<View> {
    const { log } = session
    if ('admin' in session) {
      const config = await log.sdk('organization.snapshot', [], () => session.admin.snapshot())
      return {
        actors: actors(config),
        company: config.company.name,
        version: config.version,
        config,
        definitions: await session.admin.definitions(),
        arrays: [],
        catalog: [],
        references: {},
      }
    }
    const { client } = session
    const catalog = await log.sdk('catalog', [], () => client.catalog())
    const arrays = await log.sdk('arrayDirectory', [], () => client.arrayDirectory())
    const references: View['references'] = {}
    for (const a of await client.baseArrays()) {
      if (a.fields.id && a.fields.name)
        references[a.key] = a.rows.map((r) => ({ id: String(r.id), name: String(r.name) }))
    }
    return {
      actors: [client.actor],
      company: client.company,
      version: client.version,
      arrays,
      catalog,
      references,
    }
  }
}
@Module({
  providers: [{ provide: WorkspacePort, useClass: WorkspaceService }],
  exports: [WorkspacePort],
})
export class WorkspaceModule {}
