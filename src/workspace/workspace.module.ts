import { Injectable, Module } from '@nestjs/common'
import { actors } from '../model.ts'
import type { View } from '../model.ts'
import type { Session } from '../access/access.module.ts'
import { DataService } from '../data/data.module.ts'

@Injectable()
export class WorkspaceService {
  constructor(private readonly data: DataService) {}
  async state(session: Session) {
    const { log, actor } = session
    const admin = 'operator' in session
    const client = admin ? null : session.client
    const org = admin
      ? await log.sdk('organization.snapshot', [], () => this.data.refresh())
      : this.data.org
    const catalog = client ? await log.sdk('catalog', [], () => client.catalog()) : []
    const arrays = client ? await log.sdk('arrayDirectory', [], () => client.arrayDirectory()) : []
    const references: View['references'] = {}
    if (client) {
      for (const a of client.baseArrays()) {
        if (a.fields.id && a.fields.name)
          references[a.key] = a.rows.map((r) => ({ id: String(r.id), name: String(r.name) }))
      }
    }
    const value: View = {
      actors: actors(org).filter((a) => admin || a.id === actor),
      company: org.company.name,
      version: org.version,
      arrays,
      catalog,
      references,
      ...(admin
        ? { config: structuredClone(org), definitions: this.data.db.organization.definitions() }
        : {}),
    }
    return value
  }
}
@Module({ providers: [WorkspaceService], exports: [WorkspaceService] })
export class WorkspaceModule {}
