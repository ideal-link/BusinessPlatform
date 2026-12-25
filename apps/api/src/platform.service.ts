import { Injectable } from '@nestjs/common'
import assert from 'node:assert/strict'
import { RequestQueue } from './data/data.module.ts'
import { AccessService, createRequestIds } from './access/access.module.ts'
import type { AdminContext, PostContext, Session, ResourceContext } from './access/access.module.ts'
import {
  OrganizationPort,
  ArraysPort,
  RecordsPort,
  QueryPort,
  WorkspacePort,
  EventsPort,
  ResourcesPort,
  PaymentsPort,
} from './ports.ts'
import type { RequestIds, ResourceScope } from '@ideal-link/database'
import type { OperationName } from '@ideal-link/contracts/routes'
import type { Trace } from '@ideal-link/contracts/model'
import * as dto from './inputs.ts'

export type RequestBody = { actor: string; op: string; input?: unknown }

@Injectable()
export class PlatformService {
  constructor(
    private readonly queue: RequestQueue,
    private readonly access: AccessService,
    private readonly workspace: WorkspacePort,
    private readonly organization: OrganizationPort,
    private readonly arrays: ArraysPort,
    private readonly records: RecordsPort,
    private readonly query: QueryPort,
    private readonly resources: ResourcesPort,
    private readonly payments: PaymentsPort,
    private readonly events: EventsPort,
  ) {}

  private admin(job: Handler<AdminContext>): Action {
    return async (actor, input, ids) =>
      execute(await this.access.resolve(actor, 'admin', ids), input, job)
  }
  private post(job: Handler<PostContext>): Action {
    return async (actor, input, ids) =>
      execute(await this.access.resolve(actor, 'post', ids), input, job)
  }

  private resource(scope: ResourceScope, write = false): Action {
    return async (actor, input, ids) =>
      execute(this.access.resource(actor, scope, ids), input, (ctx, v) => {
        if (write) return this.resources.execute(ctx, dto.resource.parse(v))
        dto.empty.parse(v)
        return this.resources.catalog(ctx)
      })
  }
  // Register operations once. The context and call log belong to each invocation.
  private readonly actions: Record<OperationName, Action> = {
    platformCatalog: this.resource('platform'),
    platformChange: this.resource('platform', true),
    productCatalog: this.resource('product'),
    productChange: this.resource('product', true),
    enterpriseCatalog: this.resource('enterprise'),
    enterpriseChange: this.resource('enterprise', true),
    paymentOverview: this.post((ctx, v) => this.payments.overview(ctx, dto.overview.parse(v))),
    paymentDetail: this.post((ctx, v) => this.payments.detail(ctx, dto.detail.parse(v))),
    paymentOperate: this.post((ctx, v) => this.payments.operate(ctx, dto.payment.parse(v))),
    state: async (actor, _input, ids) =>
      execute(await this.access.resolve(actor, 'either', ids), undefined, (ctx) =>
        this.workspace.state(ctx),
      ),
    events: this.admin((ctx, v) => this.events.history(ctx, dto.events.parse(v))),
    orgPreview: this.admin((ctx, v) => this.organization.preview(ctx, dto.command.parse(v))),
    orgExecute: this.admin((ctx, v) => this.organization.execute(ctx, dto.command.parse(v))),
    orgHistory: this.admin((ctx, v) =>
      this.organization.history(ctx, dto.organizationHistory.parse(v)),
    ),
    preview: this.admin((ctx, v) => this.arrays.configure(ctx, dto.policy.parse(v), false)),
    publish: this.admin((ctx, v) => this.arrays.configure(ctx, dto.policy.parse(v), true)),
    directory: this.post((ctx) => this.arrays.directory(ctx)),
    history: this.post((ctx, v) => this.arrays.history(ctx, dto.unitHistory.parse(v))),
    record: this.post((ctx, v) => this.records.submit(ctx, dto.fact.parse(v))),
    event: this.post((ctx, v) => this.records.event(ctx, dto.event.parse(v))),
    report: this.post((ctx, v) => this.query.report(ctx, dto.report.parse(v))),
  }

  async run(body: RequestBody, ids: RequestIds = createRequestIds()) {
    const { actor, op, input } = dto.envelope.parse(structuredClone(body))
    assert(Object.hasOwn(this.actions, op), 'UNKNOWN_ACTION')
    // Resolve identity after preceding writes, including handovers, commit.
    const result = await this.queue.run(() => this.actions[op as OperationName](actor, input, ids))
    // Wake consumers only after the request leaves the serial write queue.
    if (
      op === 'record' ||
      op === 'publish' ||
      op === 'orgExecute' ||
      op.endsWith('Change') ||
      op === 'paymentOperate'
    )
      this.events.notify()
    return result
  }
}

type Handler<T extends Session | ResourceContext> = (ctx: T, input: unknown) => Promise<unknown>
type Action = (
  actor: string,
  input: unknown,
  ids: RequestIds,
) => Promise<{ value: unknown; trace: Trace[] }>
async function execute<T extends Session | ResourceContext>(
  ctx: T,
  input: unknown,
  job: Handler<T>,
) {
  return { value: await job(ctx, input), trace: ctx.log.trace }
}
