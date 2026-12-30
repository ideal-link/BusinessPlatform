import assert from 'node:assert/strict'
import { Inject, Injectable, Logger, Module } from '@nestjs/common'
import type {
  BeforeApplicationShutdown,
  DynamicModule,
  OnApplicationBootstrap,
} from '@nestjs/common'
import type { PlatformEvent, EventHandler, EventQuery, EventSource } from '@ideal-link/database'
import type { AdminContext } from '../access/access.module.ts'
import { DataAdapter, type PlatformOptions } from '../data/ports.ts'
import { EventsPort } from '../core/ports.ts'

export type EventOptions = PlatformOptions & {
  legacyAccountId?: (login: string) => Promise<string | undefined>
}

const LEGACY_ACCOUNT = Symbol('LEGACY_ACCOUNT')

// Preserve historical records and trace IDs. Translate pre-UUID admin names
// at both public boundaries, never deriving actors from current appointments.
export async function publicEvent(
  event: PlatformEvent,
  resolve?: EventOptions['legacyAccountId'],
): Promise<PlatformEvent> {
  const ctx = event.context
  if (!('adminId' in ctx) || !ctx.adminId.startsWith('account:')) return event
  const id = ctx.adminId.slice('account:'.length)
  if (/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(id)) return event
  const mapped = await resolve?.(id)
  return { ...event, context: { ...ctx, adminId: 'account:' + (mapped ?? 'unresolved') } }
}

const SUBSCRIBERS = Symbol('SUBSCRIBERS')

// One ordered worker per subscription. Wake-ups may coalesce because the
// durable SDK cursor, not a transient notification, determines the next event.
class Subscription {
  private running?: Promise<void>
  private timer?: NodeJS.Timeout
  private pending = false
  private stopped = false
  private delay = 1000
  constructor(
    private readonly source: EventSource,
    private readonly name: string,
    private readonly handle: EventHandler,
  ) {}
  notify() {
    if (this.stopped) return
    this.pending = true
    if (this.running || this.timer) return
    this.running = this.drain().finally(() => {
      this.running = undefined
      if (this.pending) this.notify()
    })
  }
  private async drain() {
    try {
      while (this.pending && !this.stopped) {
        this.pending = false
        const batch = await this.source.consume(this.name, this.handle)
        this.delay = 1000
        if (batch.hasMore) this.pending = true
      }
    } catch {
      if (this.stopped) return
      Logger.warn(
        'Event delivery failed for ' + this.name + ', retry in ' + this.delay + 'ms',
        'Events',
      )
      this.timer = setTimeout(() => {
        this.timer = undefined
        this.notify()
      }, this.delay)
      this.timer.unref()
      this.delay = Math.min(30000, this.delay * 2)
    }
  }
  async stop() {
    this.stopped = true
    clearTimeout(this.timer)
    await this.running
  }
}

@Injectable()
class PlatformEvents implements EventsPort, OnApplicationBootstrap, BeforeApplicationShutdown {
  private workers: Subscription[] = []
  constructor(
    private readonly data: DataAdapter,
    @Inject(LEGACY_ACCOUNT) private readonly resolve: EventOptions['legacyAccountId'],
    @Inject(SUBSCRIBERS) private readonly subscribers: Record<string, EventHandler>,
  ) {}
  onApplicationBootstrap() {
    this.workers = Object.entries(this.subscribers).map(
      ([name, fn]) =>
        new Subscription(this.data.events, name, async (event) =>
          fn(await publicEvent(event, this.resolve)),
        ),
    )
    this.notify()
  }
  notify() {
    for (const worker of this.workers) worker.notify()
  }
  history({ log }: AdminContext, input?: EventQuery) {
    return log.sdk('events.read', input ?? {}, async () => {
      const page = await this.data.events.read(input)
      return {
        ...page,
        rows: await Promise.all(page.rows.map((event) => publicEvent(event, this.resolve))),
      }
    })
  }
  async beforeApplicationShutdown() {
    await Promise.all(this.workers.map((worker) => worker.stop()))
  }
}

@Module({})
export class EventsModule {
  static register(options: EventOptions): DynamicModule {
    for (const [name, handler] of Object.entries(options.subscribers ?? {})) {
      assert(
        /^[a-zA-Z0-9_.:-]{1,96}$/.test(name) && typeof handler === 'function',
        'INVALID_SUBSCRIPTION',
      )
    }
    return {
      module: EventsModule,
      global: true,
      providers: [
        { provide: LEGACY_ACCOUNT, useValue: options.legacyAccountId ?? (async () => undefined) },
        { provide: SUBSCRIBERS, useValue: options.subscribers ?? {} },
        { provide: EventsPort, useClass: PlatformEvents },
      ],
      exports: [EventsPort],
    }
  }
}
