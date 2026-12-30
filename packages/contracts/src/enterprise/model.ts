import type {
  Organization,
  Binding,
  Definition,
  Grant,
  Client,
  Database,
  EventSource,
} from '@ideal-link/database'

// Only data contracts cross the browser boundary. Never export an SDK handle.
export type {
  MatterCommand,
  PaymentCommand,
  BaseKind,
  BaseRule,
  Definition,
  Grant,
  Operation,
  OrganizationCommand,
  OrganizationEvent,
  OrgChange,
  PlatformEvent,
  Receipt,
  Source,
} from '@ideal-link/database'
export type EventPage = Awaited<ReturnType<EventSource['read']>>
export type HistoryResult = Awaited<ReturnType<Client['unitHistory']>>
export type OrganizationHistory = Awaited<ReturnType<Database['organization']['history']>>
export type Org = Organization & { factDefinitions: Definition[] }
export type Actor = {
  id: string
  userId: string
  postId: string
  name: string
  post: string
  department: string
}
export type View = {
  actors: Actor[]
  company: string
  version: number
  config?: Org
  arrays: Awaited<ReturnType<Client['arrayDirectory']>>
  catalog: Awaited<ReturnType<Client['catalog']>>
  references: Record<string, { id: string; name: string }[]>
  definitions?: ReturnType<Database['organization']['definitions']>
}
export type Preview = Awaited<ReturnType<Database['previewOrganization']>>
export type Report = {
  history?: Awaited<ReturnType<Client['moduleHistory']>>
  rows: Awaited<ReturnType<Client['queryRows']>>
  totals: Awaited<ReturnType<Client['combine']>>
}
export function actors(o: Org): Actor[] {
  const now = Date.now()
  return o.appointments
    .filter((a) => Date.parse(a.from) <= now && (!a.until || Date.parse(a.until) > now))
    .map((a) => {
      const post = o.posts.find((p) => p.id === a.post)!
      return {
        id: a.user + '/' + a.post,
        postId: a.post,
        userId: a.user,
        name: o.people.find((u) => u.id === a.user)!.name,
        post: post.name,
        department: o.departments.find((d) => d.id === post.department)!.name,
      }
    })
}
export const blank = (): Grant => ({ read: [], write: [], actions: [] })
export function grant(read: string[], write: string[]): Grant {
  return { read: [...read], write: [...write], actions: write.length ? ['submit'] : [] }
}
export function definition(
  key: string,
  label: string,
  fields: Definition['fields'],
  required: string[],
  version = 1,
): Definition {
  const write = Object.keys(fields).filter((k) => !fields[k].retired)
  return { key, label, version, fields, actions: { submit: { label: '登记', write, required } } }
}
export function bind(o: Org, s: Definition, id: string, post: string, name: string): Binding {
  const keys = s.actions.submit.write
  const a: Binding = {
    id,
    name,
    definition: s.key,
    owner: { post },
    company: grant(keys, keys),
    departments: {},
    posts: {},
  }
  for (const d of o.departments) a.departments[d.id] = grant(keys, keys)
  a.posts[post] = grant(keys, keys)
  return a
}
export function path(o: Org, depId: string) {
  const result: Org['departments'] = []
  let dep = o.departments.find((d) => d.id === depId)
  while (dep && !result.includes(dep)) {
    result.unshift(dep)
    const parent = dep.parent
    dep = o.departments.find((d) => d.id === parent)
  }
  return result
}
export function assigned(o: Org, post: string, a: Binding) {
  const dep = o.posts.find((p) => p.id === post)?.department
  const role = a.posts[post]
  return (
    role &&
    (role.read.length || role.actions.length) &&
    role.enabled !== false &&
    a.company.enabled !== false &&
    dep &&
    path(o, dep).every((d) => a.departments[d.id]?.enabled !== false)
  )
}
// Newly added fields are made available along the administrative path. Do not
// re-enable a revoked, read-only or write-only owner when a definition changes.
export function updateDefinition(o: Org, next: Definition) {
  const i = o.factDefinitions.findIndex((s) => s.key === next.key)
  const old = o.factDefinitions[i]
  if (!old) {
    o.factDefinitions.push(next)
    return
  }
  o.factDefinitions[i] = next
  const added = Object.keys(next.fields).filter((k) => !old.fields[k])
  for (const a of o.arrays.filter((a) => a.definition === next.key)) {
    const owner = a.posts[a.owner.post]
    const allowRead = owner?.enabled !== false && owner?.read.length
    const allowWrite = owner?.enabled !== false && owner?.actions.includes('submit')
    for (const g of [a.company, ...Object.values(a.departments), ...Object.values(a.posts)]) {
      g.write = g.write!.filter((k) => !next.fields[k].retired)
      if (!g.write.length) g.actions = []
    }
    if (allowRead) owner.read.push(...added)
    if (allowWrite && added.length) {
      owner.write!.push(...added)
      owner.actions = ['submit']
    }
    for (const g of [a.company, ...Object.values(a.departments)]) {
      g.read.push(...added)
      g.write!.push(...added)
      if (g.write!.length) g.actions = ['submit']
    }
  }
}

export type PaymentOverview = {
  totals: Awaited<ReturnType<Client['paymentTotals']>>
  entries: Awaited<ReturnType<Client['listOperations']>>
}
export type PaymentDetail = MatterDetail
export type MatterDetail = {
  matter: Awaited<ReturnType<Client['getMatter']>>
  events: OperationRows
  fields: Record<string, import('@ideal-link/database').Unit>
}
type OperationRows = Awaited<ReturnType<Client['listOperations']>>['rows']

export type MessageEntry = {
  id: string
  title: string
  body: string
  sender: string
  recipient: string
  priority: 'normal' | 'urgent'
  sentAt: string
  readAt: string | null
}
export type MessagePage = { rows: MessageEntry[]; next: number | null }
