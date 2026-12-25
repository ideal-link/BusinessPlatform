import type {
  AdminPrincipal,
  Client,
  Database,
  EventHandler,
  EventSource,
  OrganizationCommand,
  PostPrincipal,
  RequestContext,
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
    | 'catalog'
    | 'arrayDirectory'
    | 'recordFact'
    | 'unitHistory'
    | 'listOperations'
    | 'queryRows'
    | 'combine'
  > {
  readonly actor: Actor
  readonly company: string
  readonly version: number
  baseArrays(): Promise<ReturnType<Client['baseArrays']>>
}
export abstract class DataAdapter {
  abstract readonly tenantId: string
  abstract readonly companyId: string
  abstract readonly events: EventSource
  abstract open(folder: string): Promise<void>
  abstract close(): Promise<void>
  abstract admin(request: AdminRequest): Promise<AdminData>
  abstract post(request: PostRequest): Promise<PostData>
}
export interface PlatformOptions {
  adapter?: DataAdapter
  subscribers?: Readonly<Record<string, EventHandler>>
}
