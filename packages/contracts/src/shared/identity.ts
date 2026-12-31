// Browser-facing JSON only. Sessions are carried by HttpOnly cookies.
// POST /iam/{source}. The source session and appointment scope are server-owned.
export type SiteDesignation = {
  action: 'frontend.designate'
  target: string
  userId: string
  version: number
  requestId: string
  expectedAccount?: string
  alias?: string
}
export type SiteDesignationResult = {
  target: string
  version: number
  accountId: string
  userId: string
  previousUserId: string | null
  revokedAccountId: string | null
  changed: boolean
  exit: false
}

export const adminSites = Object.freeze(['platform', 'product'] as const)
export type Site = (typeof adminSites)[number]
export type SiteMenu = {
  id: string
  label: string
  actions: Record<string, string>
  entry?: string
  example?: boolean
}
export type SitePerson = { id: string; name: string; phone: string }
export type SiteSession = {
  me: SitePerson & { account: string; role: string; isSuperAdmin: boolean }
  rights: string[]
  version: number
  catalog: string[]
  menus: SiteMenu[]
}

type Page = { page?: number; q?: string }
type Row = { id: string; version: number }
type RecordInfo = Row & { enabled: boolean; created: string; creator: string }
type RoleFields = { name: string; description?: string; rights: string[] }
type RoleRow = Row & { count: number }
type SiteWrite = { expectedAccount: string }
type SiteChange = { exit: boolean }
type Listing<T> = { version: number; total: number; rows: T[] }
type Candidates = { users: SitePerson[]; more: boolean }

export type SiteAccountRow = RecordInfo & {
  user: string
  role: string | null
  roleName: string
  isInitialAdmin: boolean
  isSuperAdmin: boolean
  profile?: SitePerson
  by: string
}
export type SiteRoleRow = RecordInfo & Required<RoleFields> & {
  count: number
  permissions: { label: string; actions: string[] }[]
}
export type SiteFrontend = {
  target: Site
  label: string
  version: number
  current: SitePerson | null
  allowed: boolean
}

// New forms bind to the displayed account. Older requests without this field
// remain supported by the server. It never selects the acting principal.
export type SiteCommand =
  | { action: 'login'; login: string; password: string }
  | { action: 'session' }
  | { action: 'logout' }
  | { action: 'frontends' }
  | ({ action: 'accounts' } & Page)
  | ({ action: 'roles' } & Page)
  | ({ action: 'choices' } & Page)
  | ({ action: 'candidates' } & Page)
  | { action: 'members'; id: string; page?: number; paged?: false }
  | { action: 'members'; id: string; page?: number; paged: true }
  | (SiteWrite & (
      | { action: 'account.create'; id: string; role: string }
      | ({ action: 'account.assign'; role: string } & Row)
      | ({ action: 'account.status'; enabled: boolean } & Row)
      | ({ action: 'account.delete' } & Row)
      | ({ action: 'role.create' } & RoleFields)
      | ({ action: 'role.edit' } & RoleFields & RoleRow)
      | ({ action: 'role.status'; enabled: boolean } & RoleRow)
      | ({ action: 'role.delete' } & RoleRow)
      | SiteDesignation
    ))

export type SiteResult<C extends SiteCommand> =
  C extends { action: 'session' } ? SiteSession :
  C extends { action: 'accounts' } ? Listing<SiteAccountRow> :
  C extends { action: 'roles' } ? Listing<SiteRoleRow> :
  C extends { action: 'members' } ? C extends { paged: true }
    ? { rows: SitePerson[]; more: boolean } : SitePerson[] :
  C extends { action: 'choices' } ? Candidates & { roles: { id: string; name: string; empty: boolean }[] } :
  C extends { action: 'candidates' } ? Candidates :
  C extends { action: 'frontends' } ? SiteFrontend :
  C extends { action: 'frontend.designate' } ? SiteDesignationResult :
  SiteChange

// GET /auth/me. The caller supplies its public post type, keeping this package
// independent of business modules. Absent applications selects legacy SSO.
export type AccountSession<Post> =
  | { login: string; mustChange: true }
  | {
      login: string
      mustChange?: false
      owner: boolean
      roles: string[]
      applications?: Site[]
      origins?: Record<Site | 'enterprise', string>
      personal?: boolean
      posts: Post[]
    }

type PhoneCode = { phone: string; code: string }
export type PersonalCommand =
  | { action: 'send'; phone: string; purpose: 'login' | 'recover' }
  | ({ action: 'login' } & PhoneCode)
  | ({ action: 'recover'; next: string } & PhoneCode)
  | { action: 'start' }
  | { action: 'approve'; scan: string; digits: string }
  | { action: 'poll'; scan: string; secret: string }

type Ok = { ok: true }
export type PersonalResult<C extends PersonalCommand> =
  C extends { action: 'send' } ? { sent: true } :
  C extends { action: 'recover' } ? { reset: true } :
  C extends { action: 'start' } ? { scan: string; secret: string; digits: string } :
  C extends { action: 'approve' } ? { approved: true } :
  C extends { action: 'poll' } ? { pending: true } | Ok :
  Ok

export type RegistrationConfig =
  | { enabled: false }
  | { enabled: true; agreementVersion: string; agreementUrl?: string; fixed: boolean; preview: boolean }

export type RegistrationCommand = {
  grant: string
  phone: string
  password: string
  name: string
  kind: '居民身份证' | '护照'
  number: string
  agreed: true
  agreementVersion: string
}

export type AccountRequests = {
  '/auth/login': { login: string; password: string }
  '/auth/logout': Record<string, never>
  '/auth/password': { old: string; next: string }
  '/auth/personal': PersonalCommand
  '/auth/register/config': Record<string, never>
  '/auth/register/send': { phone: string }
  '/auth/register/verify': PhoneCode
  '/auth/register': RegistrationCommand
}
export type AccountResult<P extends keyof AccountRequests, B extends AccountRequests[P]> =
  P extends '/auth/register/config' ? RegistrationConfig :
  P extends '/auth/register/send' ? { sent: true } :
  P extends '/auth/register/verify' ? { grant: string } :
  B extends PersonalCommand ? PersonalResult<B> : Ok
