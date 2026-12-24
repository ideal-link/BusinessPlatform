import { Global, Inject, Injectable, Module } from '@nestjs/common'
import type { DynamicModule, OnModuleInit, OnModuleDestroy } from '@nestjs/common'
import { openDatabase } from '@ideal-link/database'
import type { Database } from '@ideal-link/database'
import { mkdir, readFile, rename, stat } from 'node:fs/promises'
import { join } from 'node:path'
import assert from 'node:assert/strict'
import { initial, seeds } from '../seed.ts'
import { actors } from '../model.ts'
import type { Org } from '../model.ts'

const DATA_DIR = Symbol('DATA_DIR')

async function load(file: string): Promise<Org | undefined> {
  try {
    return JSON.parse(await readFile(file, 'utf8'))
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e
  }
}

// One app owns one local demo tenant. Keep the SDK independent of Nest.
@Injectable()
export class DataService implements OnModuleInit, OnModuleDestroy {
  private handle?: Database
  private current!: Org
  private queue: Promise<unknown> = Promise.resolve()
  private stopping = false

  constructor(@Inject(DATA_DIR) private readonly folder: string) {}

  get db() {
    assert(this.handle, 'DATABASE_UNAVAILABLE')
    return this.handle
  }
  get org() {
    return this.current
  }

  async refresh() {
    this.current = (await this.db.organization.snapshot()) as Org
    return this.current
  }

  client(actor: string) {
    const active = actors(this.org).find((a) => a.id === actor)
    assert(active, 'INACTIVE_POST')
    return this.db.forActor({ userId: active.userId, postId: active.postId })
  }

  // A platform operation may span several SDK calls, including a publish
  // and a snapshot refresh. Resolve the actor inside the same queue.
  async run<T>(action: () => Promise<T>): Promise<T> {
    assert(!this.stopping, 'PLATFORM_CLOSED')
    const next = this.queue.then(action)
    this.queue = next.catch(() => {})
    return next
  }

  async onModuleInit() {
    const folder = this.folder
    await mkdir(folder, { recursive: true })
    const file = join(folder, 'organization.json'),
      pending = join(folder, 'pending.json')
    const staged = await load(pending),
      saved = await load(file)
    const existing = await stat(join(folder, 'demo.sqlite')).then(
      (s) => s.size > 0,
      (e) => {
        if (e.code !== 'ENOENT') throw e
        return false
      },
    )
    // Recover a 0.4 sidecar once, then resume from SDK-managed revisions.
    this.handle = await openDatabase({
      directory: folder,
      tenant: 'demo',
      organization: staged ?? saved ?? initial(),
      resume: !staged,
    })
    try {
      await this.refresh()
      if (!saved && !existing && !staged) {
        for (const [i, row] of seeds.entries()) {
          await this.client(row.actor).recordFact({
            requestId: 'example_' + i,
            arrayId: row.arrayId,
            definitionVersion: 1,
            action: 'submit',
            values: row.values,
          })
        }
      }
      if (staged) await rename(pending, pending + '.imported')
      if (saved) await rename(file, file + '.imported')
    } catch (e) {
      await this.onModuleDestroy()
      throw e
    }
  }

  async onModuleDestroy() {
    this.stopping = true
    await this.queue
    await this.handle?.close()
    this.handle = undefined
  }
}

@Global()
@Module({})
export class DataModule {
  static register(folder: string): DynamicModule {
    return {
      module: DataModule,
      providers: [{ provide: DATA_DIR, useValue: folder }, DataService],
      exports: [DataService],
    }
  }
}
