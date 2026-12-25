import { Injectable } from '@nestjs/common'
import assert from 'node:assert/strict'
import type { RequestIds, ResourceScope } from '@ideal-link/database'
import { platformRoutes } from '@ideal-link/contracts/platform'
import { productRoutes } from '@ideal-link/contracts/product'
import { enterpriseRoutes } from '@ideal-link/contracts/enterprise'
import type { Trace } from '@ideal-link/contracts/shared'
import { AccessService, createRequestIds } from './access/access.module.ts'
import { RequestQueue } from './data/data.module.ts'
import { EventsPort } from './core/ports.ts'
import type { Action } from './core/operations.ts'
import { envelope } from './core/inputs.ts'
import { PlatformAdminOperations } from './modules/platform/platform.module.ts'
import { ProductAdminOperations } from './modules/product/product.module.ts'
import { EnterpriseOperations } from './modules/enterprise/enterprise.module.ts'

export type RequestBody = { actor: string; op: string; input?: unknown }

@Injectable()
export class PlatformService {
  private readonly actions = new Map<string, { scope: ResourceScope; action: Action }>()
  constructor(
    private readonly queue: RequestQueue,
    private readonly access: AccessService,
    private readonly events: EventsPort,
    platform: PlatformAdminOperations,
    product: ProductAdminOperations,
    enterprise: EnterpriseOperations,
  ) {
    this.register('platform', platformRoutes, platform.actions)
    this.register('product', productRoutes, product.actions)
    this.register('enterprise', enterpriseRoutes, enterprise.actions)
  }

  private register<K extends string>(
    scope: ResourceScope,
    routes: Record<K, string>,
    actions: Record<K, Action>,
  ) {
    for (const name of Object.keys(routes) as K[]) {
      assert(!this.actions.has(name) && Object.hasOwn(actions, name), 'INVALID_OPERATION_BINDING')
      const action = actions[name]
      assert(scope === 'enterprise' || action.kind === 'resource', 'INVALID_OPERATION_SCOPE')
      this.actions.set(name, { scope, action })
    }
  }

  async run(body: RequestBody, ids: RequestIds = createRequestIds()) {
    const { actor, op, input } = envelope.parse(structuredClone(body))
    const binding = this.actions.get(op)
    assert(binding, 'UNKNOWN_ACTION')
    const { scope, action } = binding
    // Resolve identity after preceding writes, including handovers, commit.
    const result = await this.queue.run(async () => {
      switch (action.kind) {
        case 'resource':
          return invoke(this.access.resource(actor, scope, ids), action.run, input)
        case 'admin':
          return invoke(await this.access.resolve(actor, 'admin', ids), action.run, input)
        case 'post':
          return invoke(await this.access.resolve(actor, 'post', ids), action.run, input)
        case 'either':
          return invoke(await this.access.resolve(actor, 'either', ids), action.run, input)
      }
    })
    // A failed operation never wakes subscribers. Wake only after the queue is released.
    if (action.mode === 'write') this.events.notify()
    return result
  }
}

async function invoke<T extends { log: { trace: Trace[] } }>(
  ctx: T,
  handle: (ctx: T, input: unknown) => Promise<unknown>,
  input: unknown,
) {
  return { value: await handle(ctx, input), trace: ctx.log.trace }
}
