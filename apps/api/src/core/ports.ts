import type {
  ResourceCommand,
  ResourceCatalog,
  EventQuery,
  EventSource,
} from '@ideal-link/database'
import type { ResourceContext, AdminContext, PostContext } from '../access/access.module.ts'
import type { PostData } from '../data/ports.ts'
import type { Org, Preview } from '@ideal-link/contracts/model'

export abstract class ArraysPort {
  abstract configure(ctx: AdminContext, input: Org, publish: boolean): Promise<Preview>
  abstract directory(ctx: PostContext): ReturnType<PostData['baseArrays']>
  abstract history(
    ctx: PostContext,
    input: { arrayId: string; key: string; before?: number },
  ): ReturnType<PostData['unitHistory']>
}
export abstract class EventsPort {
  abstract history(ctx: AdminContext, input?: EventQuery): ReturnType<EventSource['read']>
  abstract notify(): void
}

export abstract class ResourcesPort {
  abstract catalog(ctx: ResourceContext): Promise<ResourceCatalog>
  abstract execute(ctx: ResourceContext, command: ResourceCommand): Promise<number>
}
