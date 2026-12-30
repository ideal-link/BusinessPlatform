import { Injectable, Module } from '@nestjs/common'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import type { RequestIds, ResourceScope } from '@ideal-link/database'
import {
  DataAdapter,
  type AdminRequest,
  type PostRequest,
  type AdminData,
  type PostData,
  type ResourceData,
} from '../data/ports.ts'
import type { Trace } from '@ideal-link/contracts/model'

const subjects = new WeakMap<RequestIds, string>()
export function bindAccount(ids: RequestIds, userId: string) {
  assert(/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(userId), 'INVALID_ACCOUNT_ID')
  subjects.set(ids, 'account:' + userId)
}
export function createRequestIds(): RequestIds {
  return Object.freeze({ requestId: randomUUID(), traceId: randomUUID() })
}
export class CallLog {
  readonly trace: Trace[] = []
  constructor(private readonly ids: RequestIds) {}
  async sdk<T>(method: string, args: unknown, fn: () => T | Promise<T>): Promise<T> {
    const start = performance.now()
    const result = await fn()
    this.trace.push({
      ...this.ids,
      method,
      args,
      result,
      ms: Math.round((performance.now() - start) * 10) / 10,
    })
    return result
  }
}

type ActorContext = { actor: string; log: CallLog }
export type PostContext = ActorContext & { request: PostRequest; client: PostData }
export type AdminContext = ActorContext & { request: AdminRequest; admin: AdminData }
export type ResourceContext = ActorContext & {
  request: AdminRequest
  resources: ResourceData
  scope: ResourceScope
}
export type Session = PostContext | AdminContext

@Injectable()
export class AccessService {
  constructor(private readonly data: DataAdapter) {}
  // HTTP login binds the principal to these server-generated request IDs.
  resource(actor: string, scope: ResourceScope, ids: RequestIds): ResourceContext {
    const roles = { platform: 'platform-admin', product: 'product-admin', enterprise: 'admin' }
    assert(actor === roles[scope], 'SCOPE_FORBIDDEN')
    const request = Object.freeze({
      ...ids,
      tenantId: this.data.tenantId,
      companyId: this.data.companyId,
      adminId: subjects.get(ids) ?? (scope === 'enterprise' ? 'demo-admin' : actor),
    })
    return {
      actor,
      scope,
      log: new CallLog(ids),
      request,
      resources: this.data.resources(scope, request),
    }
  }
  resolve(actor: string, scope: 'admin', ids: RequestIds): Promise<AdminContext>
  resolve(actor: string, scope: 'post', ids: RequestIds): Promise<PostContext>
  resolve(actor: string, scope: 'either', ids: RequestIds): Promise<Session>
  async resolve(
    actor: string,
    scope: 'admin' | 'post' | 'either',
    ids: RequestIds,
  ): Promise<Session> {
    const base = {
      requestId: ids.requestId,
      traceId: ids.traceId,
      tenantId: this.data.tenantId,
      companyId: this.data.companyId,
    }
    const log = new CallLog(ids)
    if (actor === 'admin') {
      assert(scope !== 'post', 'SELECT_ACTOR')
      const request = Object.freeze({ ...base, adminId: subjects.get(ids) ?? 'demo-admin' })
      return { actor, request, admin: await this.data.admin(request), log }
    }
    assert(scope !== 'admin', 'ADMIN_REQUIRED')
    const [userId, postId, ...extra] = actor.split('/')
    assert(userId && postId && !extra.length, 'INACTIVE_POST')
    const request = Object.freeze({ ...base, userId, postId })
    return { actor, request, client: await this.data.post(request), log }
  }
}

@Module({ providers: [AccessService], exports: [AccessService] })
export class AccessModule {}
