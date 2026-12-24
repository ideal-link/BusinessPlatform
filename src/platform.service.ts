import { Injectable } from '@nestjs/common'
import assert from 'node:assert/strict'
import { DataService } from './data/data.module.ts'
import { AccessService } from './access/access.module.ts'
import type { AdminContext, PostContext, Session } from './access/access.module.ts'
import { OrganizationService } from './organization/organization.module.ts'
import { ArraysService } from './arrays/arrays.module.ts'
import { RecordsService } from './records/records.module.ts'
import { QueryService } from './query/query.module.ts'
import { WorkspaceService } from './workspace/workspace.module.ts'
import type { OperationName } from './routes.ts'
import type { Trace } from './model.ts'
import * as dto from './inputs.ts'

export type RequestBody = { actor: string; op: string; input?: unknown }

@Injectable()
export class PlatformService {
  constructor(
    private readonly data: DataService,
    private readonly access: AccessService,
    private readonly workspace: WorkspaceService,
    private readonly organization: OrganizationService,
    private readonly arrays: ArraysService,
    private readonly records: RecordsService,
    private readonly query: QueryService,
  ) {}

  private admin(job: Handler<AdminContext>): Action {
    return (actor, input) => execute(this.access.resolve(actor, 'admin'), input, job)
  }
  private post(job: Handler<PostContext>): Action {
    return (actor, input) => execute(this.access.resolve(actor, 'post'), input, job)
  }

  // Register operations once. The context and call log belong to each invocation.
  private readonly actions: Record<OperationName, Action> = {
    state: (actor) =>
      execute(this.access.resolve(actor, 'either'), undefined, (ctx) => this.workspace.state(ctx)),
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

  async run(body: RequestBody) {
    const { actor, op, input } = dto.envelope.parse(structuredClone(body))
    assert(Object.hasOwn(this.actions, op), 'UNKNOWN_ACTION')
    // Resolve identity after preceding writes, including handovers, commit.
    return this.data.run(() => this.actions[op as OperationName](actor, input))
  }
}

type Handler<T extends Session> = (ctx: T, input: unknown) => Promise<unknown>
type Action = (actor: string, input: unknown) => Promise<{ value: unknown; trace: Trace[] }>
async function execute<T extends Session>(ctx: T, input: unknown, job: Handler<T>) {
  return { value: await job(ctx, input), trace: ctx.log.trace }
}
