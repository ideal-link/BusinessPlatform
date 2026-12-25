import type {
  AdminContext,
  PostContext,
  Session,
  ResourceContext,
} from '../access/access.module.ts'

// The application binds each resource handler to its own scope. No scope, identity
// or event notification flag can be supplied by the browser.
type Contexts = {
  resource: ResourceContext
  admin: AdminContext
  post: PostContext
  either: Session
}

function define<K extends keyof Contexts>(kind: K) {
  return <Input>(
    schema: { parse(input: unknown): Input },
    handle: (context: Contexts[K], input: Input) => Promise<unknown>,
    mode: 'read' | 'write' = 'read',
  ) => ({
    kind,
    mode,
    run: (context: Contexts[K], input: unknown) => handle(context, schema.parse(input)),
  })
}

export const resource = define('resource')
export const admin = define('admin')
export const post = define('post')
export const session = define('either')
export type ResourceAction = ReturnType<typeof resource>
export type Action = ResourceAction | ReturnType<typeof admin | typeof post | typeof session>
