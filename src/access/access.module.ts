import { Injectable, Module } from '@nestjs/common'
import assert from 'node:assert/strict'
import type { AdminIdentity, Client } from '@ideal-link/database'
import { DataService } from '../data/data.module.ts'
import type { Trace } from '../model.ts'

// This object is local to one operation. Never share identity or traces between requests.
export class CallLog {
  readonly trace: Trace[] = []
  async sdk<T>(method: string, args: unknown, fn: () => T | Promise<T>): Promise<T> {
    const start = performance.now()
    const result = await fn()
    this.trace.push({ method, args, result, ms: Math.round((performance.now() - start) * 10) / 10 })
    return result
  }
}

export type ActorContext = { actor: string; log: CallLog }
export type PostContext = ActorContext & { client: Client }
export type AdminContext = ActorContext & { operator: AdminIdentity }
export type Session = PostContext | AdminContext

@Injectable()
export class AccessService {
  constructor(private readonly data: DataService) {}
  // Local demo identity selector only. A production host must derive these
  // identities from its authenticated session, never from request claims.
  resolve(actor: string, scope: 'admin'): AdminContext
  resolve(actor: string, scope: 'post'): PostContext
  resolve(actor: string, scope: 'either'): Session
  resolve(actor: string, scope: 'admin' | 'post' | 'either'): Session {
    const log = new CallLog()
    if (actor === 'admin') {
      assert(scope !== 'post', 'SELECT_ACTOR')
      return { actor, operator: { adminId: 'demo-admin', name: '平台管理员' }, log }
    }
    assert(scope !== 'admin', 'ADMIN_REQUIRED')
    return { actor, client: this.data.client(actor), log }
  }
}

@Module({ providers: [AccessService], exports: [AccessService] })
export class AccessModule {}
