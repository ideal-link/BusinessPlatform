import type {
  AdminPrincipal,
  Client,
  ResourceScope,
  ResourceCommand,
  ResourceCatalog,
  Database,
  EventHandler,
  EventSource,
  OrganizationCommand,
  PostPrincipal,
  RequestContext,
  TenantGrant,
  TenantRegistry,
} from '@ideal-link/database'
import type { Actor, Org, Preview, View } from '@ideal-link/contracts/model'

export type AdminRequest = RequestContext & AdminPrincipal
export type PostRequest = RequestContext & PostPrincipal
type OrgApi = Database['organization']

// SDK DTOs are shared. A feature only gets capabilities for the active role.
export interface AdminData {
  snapshot(): Promise<Org>
  definitions(): Promise<NonNullable<View['definitions']>>
  history: OrgApi['history']
  preview(command: OrganizationCommand): Promise<Preview>
  execute(command: OrganizationCommand): Promise<number>
  previewOrganization(next: Org): Promise<Preview>
  publishOrganization(next: Org): Promise<number>
}
export interface PostData
  extends Pick<
    Client,
    | 'operate'
    | 'paymentTotals'
    | 'getMatter'
    | 'catalog'
    | 'arrayDirectory'
    | 'recordFact'
    | 'unitHistory'
    | 'listOperations'
    | 'queryRows'
    | 'moduleHistory'
    | 'combine'
  > {
  readonly actor: Actor
  readonly company: string
  readonly version: number
  baseArrays(): Promise<ReturnType<Client['baseArrays']>>
}
export interface ResourceData {
  catalog(): Promise<ResourceCatalog>
  execute(command: ResourceCommand): Promise<number>
}
export abstract class DataAdapter {
  transaction?<T>(
    client: PostData,
    owner: string,
    work: import('@ideal-link/database').TransactionWork<T>,
  ): Promise<T>
  repository?(
    client: PostData,
    owner: string,
    model: import('@ideal-link/database/schema').Model,
  ): import('@ideal-link/database/schema').Repository
  abstract resources(scope: ResourceScope, request: AdminRequest): ResourceData
  abstract readonly tenantId: string
  abstract readonly companyId: string
  abstract readonly events: EventSource
  abstract open(folder: string): Promise<void>
  abstract close(): Promise<void>
  abstract admin(request: AdminRequest): Promise<AdminData>
  abstract post(request: PostRequest): Promise<PostData>
}
export interface PostgresOptions {
  postgresUrl: string
  tenant?: string
  seedDemo?: boolean
}
// The host resolves the current authenticated principal for every attempt.
// Never accept an account or a creation grant supplied by the feature.
export interface AccountTransactions {
  registry: TenantRegistry
  authorize(
    owner: string,
    requestId: string,
  ): Promise<{ accountId: string; tenantGrant?: TenantGrant }>
}
export interface PlatformOptions {
  accountTransactions?: AccountTransactions
  accountCommands?: { owner: string; commands: import('./account-commands.ts').AccountCommands }
  postgres?: PostgresOptions
  adapter?: DataAdapter
  subscribers?: Readonly<Record<string, EventHandler>>
}
