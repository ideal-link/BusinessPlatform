import { Global, Inject, Injectable, Module } from '@nestjs/common'
import type {
  DynamicModule,
  OnModuleInit,
  OnModuleDestroy,
  OnApplicationShutdown,
} from '@nestjs/common'
import assert from 'node:assert/strict'
import { DataAdapter, type PlatformOptions } from './ports.ts'
import { LocalDataAdapter } from './local.adapter.ts'

const DATA_DIR = Symbol('DATA_DIR')

// Keep authorization, command and snapshot refresh together, even for operations
// spanning multiple calls. Stop accepting work before closing the adapter.
@Injectable()
export class RequestQueue implements OnModuleInit, OnModuleDestroy, OnApplicationShutdown {
  private queue: Promise<unknown> = Promise.resolve()
  private stopping = false
  constructor(
    @Inject(DATA_DIR) private readonly folder: string,
    private readonly data: DataAdapter,
  ) {}
  onModuleInit() {
    return this.data.open(this.folder)
  }
  async run<T>(action: () => Promise<T>): Promise<T> {
    assert(!this.stopping, 'PLATFORM_CLOSED')
    const next = this.queue.then(action)
    this.queue = next.catch(() => {})
    return next
  }
  async onModuleDestroy() {
    this.stopping = true
    await this.queue
  }
  onApplicationShutdown() {
    return this.data.close()
  }
}

@Global()
@Module({})
export class DataModule {
  static register(folder: string, options: PlatformOptions): DynamicModule {
    return {
      module: DataModule,
      providers: [
        { provide: DATA_DIR, useValue: folder },
        {
          provide: DataAdapter,
          useValue: options.adapter ?? new LocalDataAdapter(options.postgres),
        },
        RequestQueue,
      ],
      exports: [DataAdapter, RequestQueue],
    }
  }
}
