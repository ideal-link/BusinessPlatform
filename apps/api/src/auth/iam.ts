import { createHash, randomBytes } from 'node:crypto'
import { Accounts, AccountError } from './accounts.ts'
import { adminSites, type SiteSession } from '@ideal-link/contracts/shared'
import type { DesignationRelation } from '../core/site-bindings.ts'
import { serviceSite, designation, configuredAuthority, type DesignationAuthority } from './site-designation.ts'
import { input } from './iam/commands.ts'
import { effective, visibleMenus } from './iam/permissions.ts'
import { SiteStore, full, fail, stale, base, event, person } from './iam/store.ts'
import {
  defaultMenus,
  directory as menuDirectory,
  keys,
  type Site,
  type SiteMenus,
} from './site-menus.ts'
export type { Site } from './site-menus.ts'

export const catalog = keys(defaultMenus.platform)
const hash = (token: string) => createHash('sha256').update(token).digest('hex')
function mask(login: string) {
  if (/^\d{11}$/.test(login)) return login.slice(0, 3) + '****' + login.slice(-4)
  if (/^[a-zA-Z][a-zA-Z0-9_]{4,31}$/.test(login))
    return login[0] + '*'.repeat(login.length - 2) + login.at(-1)
  return '****'
}
export class SiteAccess {
  private directories: Record<Site, ReturnType<typeof menuDirectory>>
  constructor(
    private store: Accounts,
    menus: SiteMenus = defaultMenus,
    private mayDesignate: DesignationAuthority = configuredAuthority(),
    private relation: DesignationRelation = serviceSite,
  ) {
    this.directories = Object.fromEntries(
      adminSites.map((site) => [site, menuDirectory(structuredClone(menus[site]))]),
    ) as typeof this.directories
  }
  async provision(site: Site, account: string, version: number, additions: string[]) {
    if (site !== this.relation.source) return fail('本站不可通过部署命令追加权限', 403)
    return this.store.transaction((db, tenant) =>
      new SiteStore(db, tenant, site, this.directories[site].catalog)
        .provision(account, version, additions),
    )
  }
  async applications(userId: string) {
    return this.store.transaction(async (db, t) => {
      const roles: Site[] = []
      for (const site of adminSites) {
        const data = new SiteStore(db, t, site, this.directories[site].catalog)
        const policy = await data.revision(false)
        if (
          policy && (site !== this.relation.target || policy.super_account) &&
          effective(data.catalog, await data.principal('user', userId)).length
        )
          roles.push(site)
      }
      return roles
    })
  }
  async init(site: Site, phone: string, alias = '') {
    return this.store.transaction(async (db, t) => {
      const data = new SiteStore(db, t, site, this.directories[site].catalog)
      if (site === this.relation.target) {
        if ((await data.revision(false))?.super_account) return '已完成'
        return '请在上级后台的服务前端管理中指定超级管理员'
      }
      const [gate] = await data.rows<{ ok: boolean }>(
        'SELECT pg_try_advisory_xact_lock(hashtext($1),hashtext($2)) AS ok',
      )
      if (!gate.ok) return '处理中'
      const claim =
        await data.rows(`INSERT INTO bp_auth.site_policy_revision(tenant,site,state) VALUES($1,$2,'processing')
       ON CONFLICT(tenant,site) DO UPDATE SET state='processing' WHERE bp_auth.site_policy_revision.state='failed' RETURNING site`)
      if (!claim.length) return '已完成'
      const u = await data.find(phone)
      if (!u || (alias && !/^[a-zA-Z][a-zA-Z0-9_]{3,31}$/.test(alias))) {
        await data.rows(
          "UPDATE bp_auth.site_policy_revision SET state='failed' WHERE tenant=$1 AND site=$2",
        )
        await event(db, t, site, u?.id ?? null, 'init.failed', { reason: '身份或别名无效' })
        return '失败，请核对身份和别名'
      }
      const role = { ...base(u.id), name: '管理负责人', description: '', rights: full }
      const a = { ...base(u.id), user: u.id, role: role.id }
      await data.saveRole(role)
      await data.assign(a)
      await data.rows(
        `UPDATE bp_auth.site_policy_revision SET state='ready',version=1,first_account=$3,alias=$4 WHERE tenant=$1 AND site=$2`,
        a.id,
        alias.toLowerCase() || null,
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
    const v =
      (body as { action?: unknown } | null)?.action === 'frontend.designate'
        ? designation.parse(body)
        : input.parse(body)
    let actor: string | null = null
    try {
      return await this.store.transaction(async (db, t) => {
        const data = new SiteStore(db, t, site, catalog, this.relation)
        const p = await data.revision(v.action.includes('.'))
        if (!p || (site === this.relation.target && !p.super_account)) return fail('后台尚未开通', 403)
        if (v.action === 'login') {
          const login = v.login?.toLowerCase() ?? ''
          const user =
            p.alias === login && p.first_account
              ? await data.principal('account', p.first_account)
              : await data.find(login)
          actor = user?.id ?? null
          const rev = await this.store.authenticate(db, user?.login ?? '!', v.password ?? '')
          if (!user || rev !== user.revision) return stale()
          const a = await data.principal('user', user.id)
          if (!a || !effective(catalog, a).length)
            return fail('当前后台无有效访问权限，请联系管理员', 403)
          const next = randomBytes(32).toString('base64url')
          await data.rows(
            'DELETE FROM bp_auth.site_session WHERE tenant=$1 AND site=$2 AND (digest=$3 OR expires<=now())',
            hash(token),
          )
          await data.rows(
            `INSERT INTO bp_auth.site_session(tenant,site,digest,account_id,revision,expires) VALUES($1,$2,$3,$4,$5,now()+interval '8 hours')`,
            hash(next),
            a.account,
            rev,
          )
          await event(db, t, site, actor, 'login', { account: a.account })
          return { token: next }
        }
        const [row] = await data.rows<{ account_id: string; revision: number; revoked: boolean }>(
          'SELECT account_id,revision,revoked FROM bp_auth.site_session WHERE tenant=$1 AND site=$2 AND digest=$3 AND expires>now()',
          hash(token),
        )
        const a = row && (await data.principal('account', row.account_id))
        actor = a?.id ?? null
        if (v.action === 'logout') {
          await data.rows(
            'DELETE FROM bp_auth.site_session WHERE tenant=$1 AND site=$2 AND digest=$3',
            hash(token),
          )
          await event(db, t, site, actor, 'logout', {})
          return {}
        }
        if (row?.revoked) return fail('当前后台访问权限已失效，请联系管理员。', 401)
        if (!a || a.revision !== row.revision) return fail('登录已过期，请重新登录', 401)
        const rights = effective(catalog, a)
        if (!rights.length) return fail('当前后台访问权限已失效，请联系管理员。', 401)
        function check(k: string) {
          if (!rights.includes(k)) fail('权限已变更，本次修改未保存。', 403)
        }
        if (business) {
          check(business.right)
          return business.execute(a.id)
        }
        if (v.expectedAccount && v.expectedAccount !== a.account) return stale()
        switch (v.action) {
          case 'frontends':
          case 'candidates':
          case 'frontend.designate': {
            if (
              site !== this.relation.source ||
              !menus.some((m) => m.id === 'frontend' && !m.example && !m.entry)
            )
              return fail('无服务前端配置权限', 403)
            check('frontend.view')
            const target = this.relation.target
            const allowed =
              rights.includes('frontend.edit') && this.mayDesignate(t, a.account, target)
            if (v.action === 'frontend.designate' && v.target !== target)
              return fail('无服务前端指定权限', 403)
            const service = new SiteStore(db, t, target, this.directories[target].catalog, this.relation)
            if (v.action === 'frontends') return service.configuration(allowed)
            if (!allowed) return fail('无服务前端指定权限', 403)
            if (v.action === 'frontend.designate') return service.designate(a, v)
            return service.people(v)
          }
          case 'session':
            return {
              me: {
                ...person(a),
                account: a.account,
                role: a.isSuperAdmin ? '超级管理员' : a.roleName,
                isSuperAdmin: a.isSuperAdmin,
              },
              rights,
              version: p.version,
              catalog: rights.includes('role.edit') ? catalog.filter((k) => rights.includes(k)) : [],
              menus: visibleMenus(menus, rights),
            } satisfies SiteSession
          case 'accounts':
            check('account.view')
            return { ...(await data.people(v, p)), version: p.version }
          case 'roles': {
            check('role.view')
            const { rows, total } = await data.roles(v)
            return {
              total,
              version: p.version,
              rows: rows.map((x) => ({
                ...x,
                permissions: menus.flatMap((m) => {
                  const actions = Object.entries(m.actions)
                    .filter(([key]) => x.rights.includes(m.id + '.' + key))
                    .map(([, label]) => label)
                  return actions.length ? [{ label: m.label, actions }] : []
                }),
              })),
            }
          }
          case 'members':
            check('role.view')
            check('account.view')
            return data.people(v)
          case 'choices':
            check('account.edit')
            return data.people(v, p, rights)
          default: {
            const [kind, op] = v.action.split('.')
            check(kind + (op === 'delete' ? '.delete' : '.edit'))
            if (kind === 'account' && op !== 'create' && p.super_account && v.id === p.super_account)
              return fail('超级管理员仅可查看，请由上级后台更换', 403)
            return data.update(a, v)
          }
        }
      })
    } catch (e) {
      if (e instanceof AccountError)
        await this.store.transaction((db, t) =>
          event(db, t, site, actor, (business?.right ?? v.action) + '.denied', {
            reason: e.message,
            target: v.action === 'frontend.designate' ? v.target : v.id,
            ...(v.action === 'frontend.designate'
              ? { requestId: v.requestId, userId: v.userId, version: v.version }
              : {}),
            login: !actor && v.action === 'login' ? mask(v.login ?? '') : undefined,
          }),
        )
      throw e
    }
  }
}
