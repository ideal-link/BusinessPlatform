import type {
  Command,
  PaymentCommand,
  ResourceCommand,
  ResourceCatalog,
  EventQuery,
  EventSource,
  Operation,
  OrganizationCommand,
  Receipt,
  Source,
  Unit,
} from '@ideal-link/database'
import type { ResourceContext, AdminContext, PostContext, Session } from './access/access.module.ts'
import type { AdminData, PostData } from './data/ports.ts'
import type {
  PaymentOverview,
  PaymentDetail,
  Org,
  Preview,
  Report,
  View,
} from '@ideal-link/contracts/model'

// Module contracts double as Nest injection tokens. No implementation imports.
export abstract class WorkspacePort {
  abstract state(session: Session): Promise<View>
}
export abstract class OrganizationPort {
  abstract history(
    ctx: AdminContext,
    input: Parameters<AdminData['history']>[0],
  ): ReturnType<AdminData['history']>
  abstract preview(ctx: AdminContext, command: OrganizationCommand): Promise<Preview>
  abstract execute(ctx: AdminContext, command: OrganizationCommand): Promise<number>
}
export abstract class ArraysPort {
  abstract configure(ctx: AdminContext, input: Org, publish: boolean): Promise<Preview>
  abstract directory(ctx: PostContext): ReturnType<PostData['baseArrays']>
  abstract history(
    ctx: PostContext,
    input: { arrayId: string; key: string; before?: number },
  ): ReturnType<PostData['unitHistory']>
}
export abstract class RecordsPort {
  abstract submit(ctx: PostContext, input: Command): Promise<Receipt>
  abstract event(
    ctx: PostContext,
    input: { arrayId: string; eventId: string },
  ): Promise<(Operation & { labels?: Record<string, Unit> }) | null>
}
export interface ReportInput {
  arrayId: string
  where?: Source['where']
  group?: string
  measure?: string
  offset?: number
  withPosts?: boolean
}
export abstract class QueryPort {
  abstract report(ctx: PostContext, input: ReportInput): Promise<Report>
}
export abstract class EventsPort {
  abstract history(ctx: AdminContext, input?: EventQuery): ReturnType<EventSource['read']>
  abstract notify(): void
}

export abstract class ResourcesPort {
  abstract catalog(ctx: ResourceContext): Promise<ResourceCatalog>
  abstract execute(ctx: ResourceContext, command: ResourceCommand): Promise<number>
}
export abstract class PaymentsPort {
  abstract overview(
    ctx: PostContext,
    input: { arrayId: string; offset?: number },
  ): Promise<PaymentOverview>
  abstract detail(
    ctx: PostContext,
    input: { arrayId: string; number: string },
  ): Promise<PaymentDetail>
  abstract operate(ctx: PostContext, command: PaymentCommand): Promise<Receipt>
}
