import { registeredName } from './registration/service.ts'
import { randomUUID, randomBytes, createHash } from 'node:crypto'
import { z } from 'zod'
import { Accounts, AccountError, type Connection } from './accounts.ts'

import {
  defaultMenus,
  directory as menuDirectory,
  keys,
  managementMenus,
  type Site,
  type SiteMenus,
} from './site-menus.ts'
export type { Site } from './site-menus.ts'

export const catalog = keys(defaultMenus.platform)
const full = keys(managementMenus)
type Base = { id: string; enabled: boolean; version: number; created: string; creator: string }
type Member = Base & { user: string; role: string | null }
type Role = Base & { name: string; description: string; rights: string[] }
type Policy = {
  accounts: Member[]
  roles: Role[]
  first: string
  alias: string | null
  version: number
}
type User = {
  profile?: Buffer
  tenant: string
  id: string
  name: string
  phone: string
  login: string
  revision: number
  valid: boolean
}
const fail = (message: string, code = 409): never => {
  throw new AccountError(code, message)
}
const stale = () => fail('数据已变化，请刷新后重新确认')
const hash = (token: string) => createHash('sha256').update(token).digest('hex')
const base = (creator: string): Base => ({
  id: randomUUID(),
  enabled: true,
  created: new Date().toISOString(),
  creator,
  version: 1,
})
const input = z.strictObject({
  action: z.enum([
    'login',
    'logout',
    'session',
    'accounts',
    'roles',
    'members',
    'choices',
    'account.create',
    'account.assign',
    'account.status',
    'account.delete',
    'role.create',
    'role.edit',
    'role.status',
    'role.delete',
  ]),
  login: z.string().trim().max(48).optional(),
  password: z.string().min(1).max(128).optional(),
  id: z.uuid().optional(),
  role: z.uuid().optional(),
  enabled: z.boolean().optional(),
  version: z.int().optional(),
  count: z.int().optional(),
  name: z.string().trim().optional(),
  description: z.string().trim().optional(),
  rights: z.array(z.string()).optional(),
  q: z.string().trim().max(100).default(''),
  page: z.int().positive().max(1000000).default(1),
})
type Input = z.infer<typeof input>
function access(catalog: string[], p: Policy, users: User[], a?: Member) {
  const role = p.roles.find((r) => r.id === a?.role)
  return a?.enabled && role?.enabled && users.some((u) => u.id === a.user && u.valid)
    ? role.rights.filter(
        (k) => catalog.includes(k) && role.rights.includes(k.split('.')[0] + '.view'),
      )
    : []
}
function person(users: User[], id: string) {
  const u = users.find((u) => u.id === id)
  return {
    id,
    name: u?.name ?? (u?.profile ? registeredName(u.tenant, u.login, u.profile) : '已注销'),
    phone: u?.phone ?? '',
  }
}
function update(catalog: string[], p: Policy, users: User[], actor: Member, v: Input) {
  const [kind, op] = v.action.split('.')
  const isRole = kind === 'role'
  const a = p.accounts.find((x) => x.id === v.id)
  const r = p.roles.find((x) => x.id === v.id)
  const old = isRole ? r : a
  const affected = p.accounts.filter((x) => x.role === v.id)
  if (
    op !== 'create' &&
    (!old || old.version !== v.version || (isRole && affected.length !== v.count))
  )
    return stale()
  const before = structuredClone(old)
  let target: Member | Role
  if (op === 'delete' || op === 'status') {
    target = old!
    if (op === 'delete') {
      if (isRole) {
        p.roles = p.roles.filter((x) => x !== r)
        for (const x of affected) {
          x.role = null
          x.version++
        }
      } else {
        p.accounts = p.accounts.filter((x) => x !== a)
        if (a!.id === p.first) p.alias = null
      }
    } else {
      if (v.enabled === undefined) return stale()
      target.enabled = v.enabled
      target.version++
    }
  } else if (isRole) {
    const name = v.name ?? '',
      description = v.description ?? ''
    if (!name || [...name].length > 30 || [...description].length > 200)
      fail('角色名称须为 1–30 个字符，描述最多 200 个字符', 400)
    if (
      p.roles.some(
        (x) => (op === 'create' || x !== r) && x.name.toLowerCase() === name.toLowerCase(),
      )
    )
      fail('角色名称已存在')
    const rights = [...new Set(v.rights ?? [])]
    if (
      !v.rights ||
      rights.some((k) => !catalog.includes(k) || !rights.includes(k.split('.')[0] + '.view'))
    )
      fail('权限项或查看依赖无效', 400)
    if (op === 'create') {
      target = { ...base(actor.user), name, description, rights }
      p.roles.unshift(target)
    } else target = Object.assign(r!, { name, description, rights, version: r!.version + 1 })
  } else {
    const role = p.roles.find((x) => x.enabled && x.id === v.role)?.id ?? fail('请选择启用的角色')
    if (op === 'create') {
      const user = users.find((u) => u.valid && u.id === v.id)?.id ?? fail('用户不可用')
      if (p.accounts.some((x) => x.user === user)) fail('该用户已开通当前后台，请勿重复添加')
      target = { ...base(actor.user), role, user }
      p.accounts.unshift(target)
    } else target = Object.assign(a!, { role, version: a!.version + 1 })
  }
  if (!p.accounts.some((x) => full.every((k) => access(catalog, p, users, x).includes(k))))
    fail('请至少保留一名同时具备账号和角色全部管理权限的有效管理员。请先完成交接。')
  p.version++
  return {
    before,
    after: op === 'delete' ? null : target,
    self: target.id === actor.id,
    affected: isRole ? affected.map((x) => x.id) : [],
  }
}
const directory = `SELECT user_id as id,display_name as name,phone,login,revision,tenant,
 (SELECT profile FROM bp_auth.registration_profiles r WHERE r.tenant=a.tenant AND r.login=a.login AND r.key_version='v1') AS profile,
 (enabled AND NOT must_change AND phone ~ '^[0-9]{11}$' AND (length(trim(display_name))>0 OR EXISTS (SELECT 1 FROM bp_auth.registration_profiles r WHERE r.tenant=a.tenant AND r.login=a.login))) as valid
 FROM bp_auth.accounts a WHERE tenant=$1`
function mask(login: string) {
  if (/^\d{11}$/.test(login)) return login.slice(0, 3) + '****' + login.slice(-4)
  if (/^[a-zA-Z][a-zA-Z0-9_]{4,31}$/.test(login))
    return login[0] + '*'.repeat(login.length - 2) + login.at(-1)
  return '****'
}
function event(
  db: Connection,
  t: string,
  s: Site,
  user: string | null,
  action: string,
  detail: unknown,
) {
  return db.query(
    'INSERT INTO bp_auth.site_event(tenant,site,actor,action,detail) VALUES($1,$2,$3,$4,$5)',
    [t, s, user, action, JSON.stringify(detail)],
  )
}
export class SiteAccess {
  private store: Accounts
  private directories: Record<Site, ReturnType<typeof menuDirectory>>
  constructor(store: Accounts, menus: SiteMenus = defaultMenus) {
    const { platform, product } = structuredClone(menus)
    this.directories = { platform: menuDirectory(platform), product: menuDirectory(product) }
    this.store = store
  }
  async init(site: Site, phone: string, alias = '') {
    return this.store.transaction(async (db, t) => {
      const key = [t, site]
      const { catalog } = this.directories[site]
      const gate = await db.query<{ ok: boolean }>(
        'SELECT pg_try_advisory_xact_lock(hashtext($1),hashtext($2)) AS ok',
        key,
      )
      if (!gate.rows[0].ok) return '处理中'
      const claim = await db.query(
        `INSERT INTO bp_auth.site_policy VALUES($1,$2,'processing',null)
 ON CONFLICT(tenant,site) DO UPDATE SET state='processing' WHERE bp_auth.site_policy.state='failed' RETURNING site`,
        key,
      )
      if (!claim.rows.length) return '已完成'
      const u = (await db.query<User>(directory + ' AND phone=$2 FOR SHARE', [t, phone])).rows[0]
      if (!u?.valid || (alias && !/^[a-zA-Z][a-zA-Z0-9_]{3,31}$/.test(alias))) {
        await db.query(
          "UPDATE bp_auth.site_policy SET state='failed' WHERE tenant=$1 AND site=$2",
          key,
        )
        await event(db, t, site, u?.id ?? null, 'init.failed', { reason: '身份或别名无效' })
        return '失败，请核对身份和别名'
      }
      const role = { ...base(u.id), name: '管理负责人', description: '', rights: full }
      const a = { ...base(u.id), user: u.id, role: role.id }
      const p: Policy = {
        accounts: [a],
        roles: [role],
        first: a.id,
        alias: alias.toLowerCase() || null,
        version: 1,
      }
      if (!full.every((k) => access(catalog, p, [u], a).includes(k))) fail('初始化校验失败')
      await db.query(
        "UPDATE bp_auth.site_policy SET state='ready',policy=$3 WHERE tenant=$1 AND site=$2",
        [...key, p],
      )
      await event(db, t, site, u.id, 'init', { role, account: a })
      return '已完成'
    })
  }
  async run(
    site: Site,
    token: string,
    body: unknown,
    business?: { right: string; execute: (user: string) => Promise<unknown> },
  ): Promise<unknown> {
    const { catalog, menus } = this.directories[site]
    const v = input.parse(body)
    let actor: string | null = null
    try {
      return await this.store.transaction(async (db, t) => {
        const key = [t, site]
        const write = v.action.includes('.')
        const lock = write ? 'UPDATE' : 'SHARE'
        const p = (
          await db.query<{ policy: Policy }>(
            `SELECT policy FROM bp_auth.site_policy WHERE tenant=$1 AND site=$2 AND state='ready' FOR ${lock}`,
            key,
          )
        ).rows[0]?.policy
        if (!p) return fail('后台尚未开通', 403)
        // Session checks only need the current site's identities. Candidates
        // deliberately include registered people not yet linked to this site.
        const users = (
          await db.query<User>(
            directory +
              (v.action === 'choices' ? '' : ' AND (user_id=ANY($2::uuid[]) OR phone=$3)') +
              ' FOR SHARE',
            v.action === 'choices'
              ? [t]
              : [
                  t,
                  [
                    ...p.accounts.flatMap((a) => [a.user, a.creator]),
                    ...(v.action === 'account.create' && v.id ? [v.id] : []),
                  ],
                  v.action === 'login' ? v.login : null,
                ],
          )
        ).rows
        const session = [...key, hash(token)]
        if (v.action === 'login') {
          const login = v.login?.toLowerCase() ?? ''
          const user = users.find((u) =>
            p.alias === login
              ? p.accounts.some((x) => x.id === p.first && x.user === u.id)
              : u.phone === login,
          )
          actor = user?.id ?? null
          const rev = await this.store.authenticate(db, user?.login ?? '!', v.password ?? '')
          if (!user || rev !== user.revision) return stale()
          const a = p.accounts.find((x) => x.user === user.id)
          if (!a || !access(catalog, p, users, a).length)
            return fail('当前后台无有效访问权限，请联系管理员', 403)
          const next = randomBytes(32).toString('base64url')
          await db.query(
            'DELETE FROM bp_auth.site_session WHERE tenant=$1 AND site=$2 AND (digest=$3 OR expires<=now())',
            session,
          )
          await db.query(
            "INSERT INTO bp_auth.site_session(tenant,site,digest,account_id,revision,expires) VALUES($1,$2,$3,$4,$5,now()+interval '8 hours')",
            [...key, hash(next), a.id, rev],
          )
          await event(db, t, site, actor, 'login', {})
          return { token: next }
        }
        const row = (
          await db.query<{ account_id: string; revision: number; revoked: boolean }>(
            'SELECT account_id,revision,revoked FROM bp_auth.site_session WHERE tenant=$1 AND site=$2 AND digest=$3 AND expires>now()',
            session,
          )
        ).rows[0]
        const a = p.accounts.find((x) => x.id === row?.account_id)
        actor = a?.user ?? null
        if (v.action === 'logout') {
          await db.query(
            'DELETE FROM bp_auth.site_session WHERE tenant=$1 AND site=$2 AND digest=$3',
            session,
          )
          await event(db, t, site, actor, 'logout', {})
          return {}
        }
        if (row?.revoked) return fail('当前后台访问权限已失效，请联系管理员。', 401)
        if (!a || !users.some((u) => u.id === a.user && u.revision === row.revision))
          return fail('登录已过期，请重新登录', 401)
        const rights = access(catalog, p, users, a)
        if (!rights.length) return fail('当前后台访问权限已失效，请联系管理员。', 401)
        function check(k: string) {
          if (!rights.includes(k)) fail('权限已变更，本次修改未保存。', 403)
        }
        if (business) {
          check(business.right)
          return business.execute(a.user)
        }
        const roleName = (id: string | null) => p.roles.find((r) => r.id === id)?.name ?? '未分配'
        const members = (id: string) => p.accounts.filter((x) => x.role === id)
        function page<T>(rows: T[]) {
          return {
            rows: rows.slice((v.page - 1) * 10, v.page * 10),
            total: rows.length,
            version: p!.version,
          }
        }
        switch (v.action) {
          case 'session':
            return {
              me: { ...person(users, a.user), account: a.id, role: roleName(a.role) },
              rights,
              version: p.version,
              catalog: rights.includes('role.edit') ? catalog : [],
              menus: rights.includes('role.edit')
                ? menus
                : menus
                    .filter((m) => rights.includes(m.id + '.view'))
                    .map((m) => ({
                      ...m,
                      actions: Object.fromEntries(
                        Object.entries(m.actions).filter(([key]) =>
                          rights.includes(m.id + '.' + key),
                        ),
                      ),
                    })),
            }
          case 'accounts':
            check('account.view')
            return page(
              p.accounts
                .map((x) => ({
                  ...x,
                  profile: person(users, x.user),
                  roleName: roleName(x.role),
                  by: person(users, x.creator).name,
                }))
                .filter((x) => x.profile.name.includes(v.q) || x.profile.phone.includes(v.q)),
            )
          case 'roles':
            check('role.view')
            return page(
              [...p.roles]
                .sort((x, y) => y.created.localeCompare(x.created) || y.id.localeCompare(x.id))
                .map((x) => ({
                  ...x,
                  count: members(x.id).length,
                  permissions: menus.flatMap((m) => {
                    const actions = Object.entries(m.actions)
                      .filter(([key]) => x.rights.includes(m.id + '.' + key))
                      .map(([, label]) => label)
                    return actions.length ? [{ label: m.label, actions }] : []
                  }),
                })),
            )
          case 'members':
            check('role.view')
            check('account.view')
            return members(v.id ?? '').map((x) => person(users, x.user))
          case 'choices':
            check('account.edit')
            return {
              users: users
                .filter((u) => u.valid && !p.accounts.some((x) => x.user === u.id))
                .map((u) => person(users, u.id)),
              roles: p.roles
                .filter((r) => r.enabled)
                .map((r) => ({
                  id: r.id,
                  name: r.name,
                  empty: !r.rights.some((k) => catalog.includes(k) && k.endsWith('.view')),
                })),
            }
          default: {
            const [kind, op] = v.action.split('.')
            check(kind + (op === 'delete' ? '.delete' : '.edit'))
            const changes = update(catalog, p, users, a, v)
            const valid = p.accounts
              .filter((x) => access(catalog, p, users, x).length)
              .map((x) => x.id)
            await db.query('UPDATE bp_auth.site_policy SET policy=$3 WHERE tenant=$1 AND site=$2', [
              ...key,
              p,
            ])
            const removed = await db.query(
              'UPDATE bp_auth.site_session SET revoked=true WHERE tenant=$1 AND site=$2 AND NOT revoked AND NOT(account_id=ANY($3::uuid[])) RETURNING account_id',
              [...key, valid],
            )
            await event(db, t, site, a.user, v.action, { ...changes, revoked: removed.rows })
            return { exit: !valid.includes(a.id) }
          }
        }
      })
    } catch (e) {
      if (e instanceof AccountError)
        await this.store.transaction((db, t) =>
          event(db, t, site, actor, (business?.right ?? v.action) + '.denied', {
            reason: e.message,
            target: v.id,
            login: !actor && v.action === 'login' ? mask(v.login ?? '') : undefined,
          }),
        )
      throw e
    }
  }
}
