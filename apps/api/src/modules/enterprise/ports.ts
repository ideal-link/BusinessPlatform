import type {
  Command,
  MatterCommand,
  Operation,
  OrganizationCommand,
  Receipt,
  Source,
  Unit,
} from '@ideal-link/database'
import type { AdminContext, PostContext, Session } from '../../access/access.module.ts'
import type { AdminData } from '../../data/ports.ts'
import type {
  PaymentOverview,
  MatterDetail,
  Preview,
  Report,
  View,
} from '@ideal-link/contracts/enterprise'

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
export abstract class RecordsPort {
  abstract submit(ctx: PostContext, input: Command): Promise<Receipt>
  abstract event(
    ctx: PostContext,
    input: { arrayId: string; eventId: string },
  ): Promise<(Operation & { labels?: Record<string, Unit> }) | null>
}
export interface ReportInput {
  include?: string[]
  details?: boolean
  historyId?: string
  historyOffset?: number
  page?: number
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
export abstract class PaymentsPort {
  abstract overview(
    ctx: PostContext,
    input: { arrayId: string; offset?: number },
  ): Promise<PaymentOverview>
}
export abstract class MattersPort {
  abstract detail(
    ctx: PostContext,
    input: { arrayId: string; number: string },
  ): Promise<MatterDetail>
  abstract operate(ctx: PostContext, command: MatterCommand): Promise<Receipt>
}
