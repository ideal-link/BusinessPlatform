import { Global, Inject, Injectable, Module } from '@nestjs/common'
import type {
  DynamicModule,
  OnModuleInit,
  OnModuleDestroy,
  OnApplicationShutdown,
} from '@nestjs/common'
import assert from 'node:assert/strict'
import { DataAdapter, type PlatformOptions } from './ports.ts'
import type { RegistryCommand, RegistryWork, TransactionWork } from '@ideal-link/database'
import type { Model, Repository } from '@ideal-link/database/schema'
import type { AccountTransactions, PostData } from './ports.ts'
import { featureOwner } from './discovery.ts'
import { LocalDataAdapter } from './local.adapter.ts'

const ACCOUNT_TRANSACTIONS = Symbol('ACCOUNT_TRANSACTIONS')
const ACCOUNT_COMMANDS = Symbol('ACCOUNT_COMMANDS')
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

export abstract class ModuleData {
  readonly account?: import('./account-commands.ts').AccountCommands
  abstract accountTransaction<I extends object, T>(
    command: RegistryCommand<I>,
    work: RegistryWork<I, T>,
  ): Promise<T>
  abstract transaction<T>(client: PostData, work: TransactionWork<T>): Promise<T>
  abstract model(client: PostData, definition: Model): Repository
}

// Import once inside the owning feature. The owner comes from the module's
// location and never from a request parameter or the model's declared name.
@Module({})
export class FeatureDataModule {
  static forFeature(moduleUrl: string): DynamicModule {
    const owner = featureOwner(moduleUrl)
    return {
      module: FeatureDataModule,
      providers: [
        {
          provide: ModuleData,
          inject: [DataAdapter, ACCOUNT_TRANSACTIONS, ACCOUNT_COMMANDS],
          useFactory: (adapter: DataAdapter, accounts: AccountTransactions | null,
            scoped: PlatformOptions['accountCommands']): ModuleData => ({
            account: scoped?.owner === owner ? scoped.commands : undefined,
            async accountTransaction(command, work) {
              assert(accounts, 'ACCOUNT_TRANSACTIONS_DISABLED')
              const snapshot = structuredClone(command)
              const { accountId, tenantGrant } = await accounts.authorize(owner, snapshot.requestId)
              const client = accounts.registry.bind({ owner, accountId, tenantGrant })
              return client.transaction(snapshot, work)
            },
            transaction(client, work) {
              assert(adapter.transaction, 'TRANSACTIONS_DISABLED')
              return adapter.transaction(client, owner, work)
            },
            model(client, definition) {
              assert(adapter.repository, 'MODELS_DISABLED')
              return adapter.repository(client, owner, definition)
            },
          }),
        },
      ],
      exports: [ModuleData],
    }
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
        { provide: ACCOUNT_COMMANDS, useValue: options.accountCommands ?? null },
        { provide: ACCOUNT_TRANSACTIONS, useValue: options.accountTransactions ?? null },
        {
          provide: DataAdapter,
          useValue: options.adapter ?? new LocalDataAdapter(options.postgres),
        },
        RequestQueue,
      ],
      exports: [DataAdapter, RequestQueue, ACCOUNT_TRANSACTIONS, ACCOUNT_COMMANDS],
    }
  }
}
