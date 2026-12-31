import { adminSites } from '@ideal-link/contracts/shared'
import type {
  AccountMe, AccountRequests, AccountResult, Site, SiteCommand, SiteResult, SiteSession,
  UserDirectory, UserChange, UserChangeResult,
} from '@ideal-link/contracts/shared'

export class IdentityError extends Error {
  constructor(readonly status: number, readonly uncertain: boolean) {
    super(uncertain ? '结果待核实，请先刷新确认' :
      status === 401 ? '请重新登录' : status === 403 ? '当前操作未获授权' :
      status === 409 ? '数据已变化，请刷新后重新确认' : '请求失败，请核对后重试')
  }
}

const object = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === 'object' && !Array.isArray(v)
const strings = (v: unknown): v is string[] => Array.isArray(v) && v.every(x => typeof x === 'string')
const person = (v: unknown) => object(v) && typeof v.id === 'string' &&
  typeof v.name === 'string' && typeof v.phone === 'string'
const version = (v: unknown) => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0

function transport(basePath = '') {
  if (basePath && !/^\/(?:[a-zA-Z0-9_-]+\/)*[a-zA-Z0-9_-]*$/.test(basePath))
    throw Error('INVALID_IDENTITY_BASE')
  const prefix = basePath.replace(/\/$/, '')
  return async function request<T>(
    path: string, body: unknown, signal: AbortSignal | undefined, valid: (v: Record<string, unknown>) => boolean,
  ): Promise<T> {
    const timeout = AbortSignal.timeout(10_000)
    const cancellation = signal ? AbortSignal.any([signal, timeout]) : timeout
    try {
      const response = await fetch(prefix + path, {
        method: body === undefined ? 'GET' : 'POST',
        credentials: 'same-origin', cache: 'no-store', redirect: 'error', signal: cancellation,
        headers: body === undefined ? {} : { 'Content-Type': 'application/json', 'X-BP-Request': '1' },
        body: JSON.stringify(body),
      })
      if (!response.ok)
        throw new IdentityError(response.status, response.status >= 500 || response.status === 408)
      const value: unknown = await response.json()
      cancellation.throwIfAborted()
      if (!object(value) || 'error' in value || !valid(value)) throw new IdentityError(0, true)
      return value as T
    } catch (e) {
      if (e instanceof IdentityError) throw e
      throw new IdentityError(0, true)
    }
  }
}

export interface SiteClient {
  send<C extends SiteCommand>(command: C, signal?: AbortSignal): Promise<SiteResult<C>>
}

export function validSession(v: Record<string, unknown>) {
  return object(v.me) && person(v.me) && typeof v.me.account === 'string' && !!v.me.account &&
    typeof v.me.role === 'string' && typeof v.me.isSuperAdmin === 'boolean' &&
    version(v.version) && strings(v.rights) && strings(v.catalog) &&
    Array.isArray(v.menus) && v.menus.every(m => object(m) && typeof m.id === 'string' &&
      typeof m.label === 'string' && object(m.actions) && strings(Object.values(m.actions)))
}

function validSiteResult(c: SiteCommand, v: Record<string, unknown>) {
  switch (c.action) {
    case 'session': return validSession(v)
    case 'accounts':
    case 'roles':
      return version(v.version) && version(v.total) && Array.isArray(v.rows) &&
        v.rows.every(row => object(row) && typeof row.id === 'string' && version(row.version) &&
          typeof row.enabled === 'boolean' && (c.action === 'roles'
            ? strings(row.rights) && version(row.count) && typeof row.name === 'string' &&
              typeof row.description === 'string' && Array.isArray(row.permissions) &&
              row.permissions.every(p => object(p) && typeof p.label === 'string' && strings(p.actions))
            : typeof row.roleName === 'string' && typeof row.by === 'string' &&
              typeof row.isSuperAdmin === 'boolean' && typeof row.isInitialAdmin === 'boolean' &&
              (!row.profile || person(row.profile))))
    case 'choices':
    case 'candidates':
      return Array.isArray(v.users) && v.users.every(person) && typeof v.more === 'boolean' &&
        (c.action !== 'choices' || Array.isArray(v.roles) && v.roles.every(r =>
          object(r) && typeof r.id === 'string' && typeof r.name === 'string' && typeof r.empty === 'boolean'))
    case 'members': return Array.isArray(v.rows) && v.rows.every(person) && typeof v.more === 'boolean'
    case 'frontends': return adminSites.some(s => s === v.target) && version(v.version) &&
      typeof v.allowed === 'boolean' && typeof v.label === 'string' && (v.current === null || person(v.current))
    case 'frontend.designate': return v.target === c.target && v.userId === c.userId &&
      version(v.version) && typeof v.changed === 'boolean' && typeof v.accountId === 'string' && v.exit === false
    default: return typeof v.exit === 'boolean'
  }
}

export function createSiteClient({ site, basePath }: { site: Site; basePath?: string }): SiteClient {
  if (!adminSites.includes(site)) throw Error('INVALID_SITE')
  const request = transport(basePath)
  return {
    async send<C extends SiteCommand>(command: C, signal?: AbortSignal): Promise<SiteResult<C>> {
      if (command.action.includes('.') && (!('expectedAccount' in command) || !command.expectedAccount))
        throw new IdentityError(400, false)
      const legacy = command.action === 'members' && !command.paged
      const result = await request<SiteResult<C>>('/iam/' + site,
        legacy ? { ...command, paged: true } : command, signal, v => validSiteResult(command, v))
      return legacy ? (result as { rows: unknown[] }).rows as SiteResult<C> : result
    },
  }
}

export interface AccountClient<Post> {
  me(signal?: AbortSignal): Promise<AccountMe<Post>>
  post<P extends keyof AccountRequests, B extends AccountRequests[P]>(
    path: P, body: B, signal?: AbortSignal
  ): Promise<AccountResult<P, B>>
  users(signal?: AbortSignal): Promise<UserDirectory<Post>>
  manage(change: UserChange, signal?: AbortSignal): Promise<UserChangeResult>
}

const endpoints: Record<keyof AccountRequests, string> = {
  '/auth/login': 'ok', '/auth/logout': 'ok', '/auth/password': 'ok', '/auth/personal': 'personal',
  '/auth/register/config': 'config', '/auth/register/send': 'sent',
  '/auth/register/verify': 'grant', '/auth/register': 'ok',
}

function validOrigins(value: unknown) {
  if (value === undefined) return true
  if (!object(value)) return false
  return [...adminSites, 'enterprise'].every(site => {
    const url = value[site]
    return typeof url === 'string' && url.startsWith('https://') && new URL(url).origin === url
  })
}

function validAccountResponse(path: keyof AccountRequests, body: unknown, v: Record<string, unknown>) {
  const key = endpoints[path]
  if (key === 'config') return v.enabled === false || (v.enabled === true &&
    typeof v.agreementVersion === 'string' && !!v.agreementVersion &&
    typeof v.fixed === 'boolean' && typeof v.preview === 'boolean')
  if (key === 'grant') return typeof v.grant === 'string' && !!v.grant
  if (key !== 'personal') return v[key] === true
  if (!object(body)) return false
  switch (body.action) {
    case 'start': return strings([v.scan, v.secret, v.digits])
    case 'send': return v.sent === true
    case 'approve': return v.approved === true
    case 'poll': return v.ok === true || v.pending === true
    case 'recover': return v.reset === true
    case 'login': return v.ok === true
    default: return false
  }
}

export function createAccountClient<Post = unknown>({ basePath }: { basePath?: string } = {}): AccountClient<Post> {
  const request = transport(basePath)
  return {
    me: signal => request('/auth/me', undefined, signal, v => v.demo === true ||
      (typeof v.login === 'string' && (v.mustChange === true ||
        (validOrigins(v.origins) && typeof v.owner === 'boolean' && strings(v.roles) && Array.isArray(v.posts) &&
          (v.applications === undefined || Array.isArray(v.applications) &&
            v.applications.every(app => adminSites.includes(app))))))),
    post(path, body, signal) {
      if (!Object.hasOwn(endpoints, path)) throw new IdentityError(400, false)
      return request(path, body, signal, v => validAccountResponse(path, body, v))
    },
    users: signal => request('/auth/users', undefined, signal, v =>
      Array.isArray(v.users) && v.users.every(u => object(u) && typeof u.user_id === 'string' &&
        typeof u.login === 'string' && strings(u.roles) && version(u.revision) &&
        typeof u.owner === 'boolean' && typeof u.enabled === 'boolean' && typeof u.must_change === 'boolean') &&
      Array.isArray(v.people) && v.people.every(p => object(p) && typeof p.id === 'string' &&
        typeof p.name === 'string') && Array.isArray(v.posts)),
    manage: (change, signal) => {
      if (change.action !== 'create' && !version(change.revision)) throw new IdentityError(400, false)
      return request('/auth/users', change, signal, v =>
        typeof v.temporaryPassword === 'string' || v.temporaryPassword === null)
    },
  }
}

export function visibleSiteMenus(session: SiteSession, entries: readonly string[]) {
  return session.menus.filter(m => entries.includes(m.id) && session.rights.includes(m.id + '.view'))
}
