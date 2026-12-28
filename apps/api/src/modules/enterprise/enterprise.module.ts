import { Injectable, Module } from '@nestjs/common'
import type { enterpriseRoutes } from '@ideal-link/contracts/enterprise'
import { admin, post, resource, session, type Action } from '../../core/operations.ts'
import { ArraysPort, EventsPort, ResourcesPort } from '../../core/ports.ts'
import { ResourcesModule } from '../../resources/resources.module.ts'
import { ArraysModule } from '../../arrays/arrays.module.ts'
import { OrganizationModule } from './organization/organization.module.ts'
import { MessageOperations, MessagesModule } from './messages/messages.module.ts'
import { MattersModule } from './matters/matters.module.ts'
import { PaymentsModule } from './payments/payments.module.ts'
import { QueryModule } from './query/query.module.ts'
import { RecordsModule } from './records/records.module.ts'
import { WorkspaceModule } from './workspace/workspace.module.ts'
import {
  OrganizationPort,
  MattersPort,
  PaymentsPort,
  QueryPort,
  RecordsPort,
  WorkspacePort,
} from './ports.ts'
import * as dto from './inputs.ts'

@Injectable()
export class EnterpriseOperations {
  constructor(
    private readonly resources: ResourcesPort,
    private readonly workspace: WorkspacePort,
    private readonly organization: OrganizationPort,
    private readonly messages: MessageOperations,
    private readonly matters: MattersPort,
    private readonly payments: PaymentsPort,
    private readonly arrays: ArraysPort,
    private readonly records: RecordsPort,
    private readonly query: QueryPort,
    private readonly events: EventsPort,
  ) {}

  get actions() {
    return {
      ...this.messages.actions,
      enterpriseCatalog: resource(dto.empty, (ctx) => this.resources.catalog(ctx)),
      enterpriseChange: resource(dto.resource, (ctx, v) => this.resources.execute(ctx, v), 'write'),
      matterDetail: post(dto.detail, (ctx, v) => this.matters.detail(ctx, v)),
      matterOperate: post(dto.matter, (ctx, v) => this.matters.operate(ctx, v), 'write'),
      paymentOverview: post(dto.overview, (ctx, v) => this.payments.overview(ctx, v)),
      paymentDetail: post(dto.detail, (ctx, v) => this.matters.detail(ctx, v)),
      paymentOperate: post(dto.matter, (ctx, v) => this.matters.operate(ctx, v), 'write'),
      state: session(dto.ignored, (ctx) => this.workspace.state(ctx)),
      events: admin(dto.events, (ctx, v) => this.events.history(ctx, v)),
      orgPreview: admin(dto.command, (ctx, v) => this.organization.preview(ctx, v)),
      orgExecute: admin(dto.command, (ctx, v) => this.organization.execute(ctx, v), 'write'),
      orgHistory: admin(dto.organizationHistory, (ctx, v) => this.organization.history(ctx, v)),
      preview: admin(dto.policy, (ctx, v) => this.arrays.configure(ctx, v, false)),
      publish: admin(dto.policy, (ctx, v) => this.arrays.configure(ctx, v, true), 'write'),
      directory: post(dto.ignored, (ctx) => this.arrays.directory(ctx)),
      history: post(dto.unitHistory, (ctx, v) => this.arrays.history(ctx, v)),
      record: post(dto.fact, (ctx, v) => this.records.submit(ctx, v), 'write'),
      event: post(dto.event, (ctx, v) => this.records.event(ctx, v)),
      report: post(dto.report, (ctx, v) => this.query.report(ctx, v)),
    } satisfies Record<keyof typeof enterpriseRoutes, Action>
  }
}

@Module({
  imports: [
    ResourcesModule,
    WorkspaceModule,
    OrganizationModule,
    ArraysModule,
    MessagesModule,
    MattersModule,
    PaymentsModule,
    QueryModule,
    RecordsModule,
  ],
  providers: [EnterpriseOperations],
  exports: [EnterpriseOperations],
})
export class EnterpriseModule {}
