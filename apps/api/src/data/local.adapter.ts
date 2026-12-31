import { discoverModels } from './discovery.ts'
import type { Client, TransactionWork } from '@ideal-link/database'
import type { Model } from '@ideal-link/database/schema'
export { defineModel, field, manageSchemas } from '@ideal-link/database/schema'
export { migrateSqlite, openTenantRegistry } from '@ideal-link/database'
import { manageSchemas } from '@ideal-link/database/schema'
import { openDatabase } from '@ideal-link/database'
import type { Database, ResourceScope } from '@ideal-link/database'
import { mkdir, readFile, rename, stat } from 'node:fs/promises'
import { join } from 'node:path'
import assert from 'node:assert/strict'
import { initial, seeds } from '../seed.ts'
import { actors } from '@ideal-link/contracts/model'
import type { Org } from '@ideal-link/contracts/model'
import {
  DataAdapter,
  type AdminData,
  type ResourceData,
  type AdminRequest,
  type PostData,
  type PostgresOptions,
  type PostRequest,
} from './ports.ts'

async function load(file: string): Promise<Org | undefined> {
  try {
    return JSON.parse(await readFile(file, 'utf8'))
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e
  }
}

// Single owner of the ObjectStack SDK handle, local files and demo data.
export class LocalDataAdapter extends DataAdapter {
  readonly tenantId: string
  constructor(private readonly postgres?: PostgresOptions) {
    super()
    this.tenantId = postgres?.tenant ?? 'demo'
    assert(/^[a-z][a-z0-9_-]{0,39}$/.test(this.tenantId), 'INVALID_TENANT')
    if (postgres) assert(postgres.postgresUrl, 'POSTGRES_URL_REQUIRED')
  }
  private handle?: Database
  private readonly clients = new WeakMap<PostData, Client>()
  transaction<T>(client: PostData, owner: string, work: TransactionWork<T>) {
    const bound = this.clients.get(client)
    assert(bound, 'UNKNOWN_MODEL_CLIENT')
    return bound.transaction(owner, work)
  }
  repository(client: PostData, owner: string, model: Model) {
    const bound = this.clients.get(client)
    assert(bound, 'UNKNOWN_MODEL_CLIENT')
    return bound.model(owner, model)
  }
  private current!: Org

  private get db() {
    assert(this.handle, 'DATABASE_UNAVAILABLE')
    return this.handle
  }
  get companyId() {
    return this.current.company.id
  }
  get events() {
    return this.db.events
  }
  private async refresh() {
    this.current = (await this.db.organization.snapshot()) as Org
    return structuredClone(this.current)
  }

  async admin(request: AdminRequest): Promise<AdminData> {
    const org = this.db.organization
    const operator = { adminId: request.adminId, name: '平台管理员' }
    return {
      snapshot: () => this.refresh(),
      definitions: async () => org.definitions(),
      history: org.history,
      preview: (command) => org.preview(operator, command),
      execute: async (command) => {
        const version = await org.execute(operator, command, request)
        await this.refresh()
        return version
      },
      previewOrganization: this.db.previewOrganization,
      publishOrganization: async (next) => {
        const version = await this.db.publishOrganization(next, request)
        await this.refresh()
        return version
      },
    }
  }

  resources(scope: ResourceScope, request: AdminRequest): ResourceData {
    return {
      catalog: () => this.db.resources.catalog(scope),
      execute: async (command) => {
        const revision = await this.db.resources.execute(scope, command, request)
        await this.refresh()
        return revision
      },
    }
  }
  async post(request: PostRequest): Promise<PostData> {
    const { userId, postId } = request
    const actor = actors(this.current).find((a) => a.userId === userId && a.postId === postId)
    assert(actor, 'INACTIVE_POST')
    const client = this.db.forActor({ userId, postId }, request)
    const { catalog, arrayDirectory, recordFact, unitHistory, listOperations, queryRows, combine } =
      client
    const result: PostData = {
      actor,
      operate: client.operate,
      getMatter: client.getMatter,
      paymentTotals: client.paymentTotals,
      company: this.current.company.name,
      version: this.current.version,
      catalog,
      arrayDirectory,
      recordFact,
      unitHistory,
      listOperations,
      queryRows,
      moduleHistory: client.moduleHistory,
      combine,
      baseArrays: async () => client.baseArrays(),
    }
    this.clients.set(result, client)
    return result
  }
  async open(folder: string) {
    assert(!this.handle, 'DATABASE_ALREADY_OPEN')
    await mkdir(folder, { recursive: true })
    const file = join(folder, 'organization.json'),
      pending = join(folder, 'pending.json')
    const staged = this.postgres ? undefined : await load(pending),
      saved = this.postgres ? undefined : await load(file)
    const existing = await stat(join(folder, this.tenantId + '.sqlite')).then(
      (s) => s.size > 0,
      (e) => {
        if (e.code !== 'ENOENT') throw e
        return false
      },
    )
    // Recover a 0.4 sidecar once, then resume from SDK-managed revisions.
    const models = await discoverModels()
    const production = process.env.NODE_ENV === 'production'
    if (production && this.postgres) {
      const pending = await manageSchemas('diff', models, {
        postgresUrl: this.postgres.postgresUrl,
        tenant: this.tenantId,
      })
      assert(Array.isArray(pending) && pending.length === 0, 'MODEL_MIGRATION_REQUIRED')
    }
    this.handle = await openDatabase({
      ...(this.postgres
        ? { postgresUrl: this.postgres.postgresUrl, requireExisting: existing }
        : { directory: folder }),
      tenant: this.tenantId,
      schemas: {
        models,
        mode: production ? 'verify' : 'apply',
      },
      organization: staged ?? saved ?? initial(),
      resume: !staged,
    })
    try {
      await this.refresh()
      if (
        this.handle.storage.initialized &&
        (this.postgres ? this.postgres.seedDemo === true : !saved && !existing && !staged)
      ) {
        for (const [i, row] of seeds.entries()) {
          const [userId, postId] = row.actor.split('/')
          await this.db.forActor({ userId, postId }).recordFact({
            requestId: 'example_' + i,
            arrayId: row.arrayId,
            definitionVersion: 1,
            action: 'submit',
            values: row.values,
          })
        }
      }
      if (staged) await rename(pending, pending + '.imported')
      if (saved) await rename(file, file + '.imported')
    } catch (e) {
      await this.close()
      throw e
    }
  }

  async close() {
    await this.handle?.close()
    this.handle = undefined
  }
}
