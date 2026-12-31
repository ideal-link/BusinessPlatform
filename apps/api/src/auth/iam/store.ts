import { nameToken } from '../registration/name-index.ts'
import { registeredName } from '../registration/service.ts'
import type { SiteDesignation, SiteDesignationResult, SiteFrontend } from '@ideal-link/contracts/shared'
import type { DesignationRelation } from '../../core/site-bindings.ts'
import { serviceSite } from '../site-designation.ts'
import { createHash, randomUUID } from 'node:crypto'
import { AccountError, type Connection } from '../accounts.ts'
import { keys, managementMenus, type Site } from '../site-menus.ts'
import type { SiteAccountRow } from '@ideal-link/contracts/shared'
import type { Input } from './commands.ts'
import { effective, requireScope, validateRights, withinScope } from './permissions.ts'

export const full = keys(managementMenus)
type Base = { id: string; enabled: boolean; version: number; created: string; creator: string }
type Member = Base & { user: string; role: string | null }
type Role = Base & { name: string; description: string; rights: string[] }
export const fail = (message: string, code = 409): never => {
  throw new AccountError(code, message)
}
export const stale = () => fail('数据已变化，请刷新后重新确认')
export const base = (creator: string): Base => ({
  id: randomUUID(),
  enabled: true,
  created: new Date().toISOString(),
  creator,
  version: 1,
})
export function event(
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

type User = {
  tenant: string
  id: string
  login: string
  name: string | null
  phone: string
  profile: Buffer | null
  revision: number
}
type Principal = User & { isSuperAdmin: boolean; account: string; roleName: string; rights: string[]; active: boolean }
type Revision = { super_account: string | null; version: number; first_account: string | null; alias: string | null }
const identity = `u.tenant,u.user_id AS id,u.login,u.phone,u.display_name AS name,u.revision,
 (SELECT profile FROM bp_auth.registration_profiles p WHERE p.tenant=u.tenant AND p.login=u.login AND key_version='v1') AS profile`
const valid = `u.enabled AND NOT u.must_change AND u.phone ~ '^[0-9]{11}$' AND
 (coalesce(length(trim(u.display_name)),0)>0 OR EXISTS
 (SELECT 1 FROM bp_auth.registration_profiles p WHERE p.tenant=u.tenant AND p.login=u.login AND key_version='v1'))`
const permissions = `ARRAY(SELECT g.permission FROM bp_auth.site_role_permission g
 WHERE (g.tenant,g.site,g.role_id)=(r.tenant,r.site,r.id) ORDER BY g.permission)`
const membership = `FROM bp_auth.site_account a
 JOIN bp_auth.site_policy_revision policy ON (policy.tenant,policy.site)=(a.tenant,a.site)
 JOIN bp_auth.accounts u ON (u.tenant,u.user_id)=(a.tenant,a.user_id)
 LEFT JOIN bp_auth.site_account_role ar ON (ar.tenant,ar.site,ar.account_id)=(a.tenant,a.site,a.id)
 LEFT JOIN bp_auth.site_role r ON (r.tenant,r.site,r.id)=(ar.tenant,ar.site,ar.role_id)`
const pageSize = 10
export function person(u: User) {
  return {
    id: u.id,
    name: u.name ?? (u.profile ? registeredName(u.tenant, u.login, u.profile) : '已注销'),
    phone: u.phone,
  }
}
// One instance per transaction. SQL identifiers and expressions below are local
// constants. All request values, including tenant and site, are parameters.
export class SiteStore {
  constructor(
    readonly db: Connection,
    readonly tenant: string,
    readonly site: Site,
    readonly catalog: string[],
    readonly relation: DesignationRelation = serviceSite,
  ) {}
  async rows<T>(sql: string, ...params: unknown[]) {
    return (await this.db.query<T>(sql, [this.tenant, this.site, ...params])).rows
  }
  async revision(write: boolean) {
    return (
      await this
        .rows<Revision>(`SELECT version,first_account,alias,super_account FROM bp_auth.site_policy_revision
    WHERE tenant=$1 AND site=$2 AND state='ready' FOR ${write ? 'UPDATE' : 'SHARE'}`)
    )[0]
  }
  async principal(by: 'user' | 'account', id: string) {
    return (
      await this.rows<Principal>(
        `SELECT ${identity},a.id AS account,r.name AS "roleName",
    coalesce(a.id=policy.super_account,false) AS "isSuperAdmin",
    (${valid} AND a.enabled AND (a.id=policy.super_account OR r.enabled)) AS active, ${permissions} AS rights
    ${membership} WHERE a.tenant=$1 AND a.site=$2 AND ${by === 'user' ? 'a.user_id' : 'a.id'}=$3 FOR SHARE OF u`,
        id,
      )
    )[0]
  }
  async find(phone: string) {
    return (
      await this.db.query<User>(
        `SELECT ${identity} FROM bp_auth.accounts u
    WHERE u.tenant=$1 AND u.phone=$2 AND ${valid} FOR SHARE OF u`,
        [this.tenant, phone],
      )
    ).rows[0]
  }
  async saveRole(role: Role) {
    if (role.version === 1)
      await this.rows(
        `INSERT INTO bp_auth.site_role(tenant,site,id,name,description,enabled,version,created,creator)
      VALUES($1,$2,$3,$4,$5,true,1,$6,$7)`,
        role.id,
        role.name,
        role.description,
        role.created,
        role.creator,
      )
    else {
      await this.rows(
        `UPDATE bp_auth.site_role SET name=$4,description=$5,version=$6
       WHERE tenant=$1 AND site=$2 AND id=$3`,
        role.id,
        role.name,
        role.description,
        role.version,
      )
      await this.rows(
        'DELETE FROM bp_auth.site_role_permission WHERE tenant=$1 AND site=$2 AND role_id=$3',
        role.id,
      )
    }
    await this.rows(
      `INSERT INTO bp_auth.site_role_permission(tenant,site,role_id,permission)
    SELECT $1,$2,$3,unnest($4::text[])`,
      role.id,
      role.rights,
    )
  }
  async assign(a: Member) {
    if (a.version === 1) {
      const added = await this.rows(
        `INSERT INTO bp_auth.site_account(tenant,site,id,user_id,enabled,version,created,creator)
      VALUES($1,$2,$3,$4,true,1,$5,$6) ON CONFLICT(tenant,site,user_id) DO NOTHING RETURNING id`,
        a.id,
        a.user,
        a.created,
        a.creator,
      )
      if (!added.length) fail('该用户已开通当前后台，请勿重复添加')
    } else
      await this.rows(
        'UPDATE bp_auth.site_account SET version=$4 WHERE tenant=$1 AND site=$2 AND id=$3',
        a.id,
        a.version,
      )
    if (!a.role) {
      await this.rows(
        'DELETE FROM bp_auth.site_account_role WHERE tenant=$1 AND site=$2 AND account_id=$3',
        a.id,
      )
      return
    }
    await this.rows(
      `INSERT INTO bp_auth.site_account_role(tenant,site,account_id,role_id) VALUES($1,$2,$3,$4)
    ON CONFLICT(tenant,site,account_id) DO UPDATE SET role_id=excluded.role_id`,
      a.id,
      a.role,
    )
  }
  async roles(v: Input) {
    const [{ total }] = await this.rows<{ total: number }>(
      'SELECT count(*)::int AS total FROM bp_auth.site_role WHERE tenant=$1 AND site=$2',
    )
    const rows = await this.rows<Role & { count: number }>(
      `SELECT id,name,description,enabled,created,creator,version,
     ${permissions} AS rights,(SELECT count(*)::int FROM bp_auth.site_account_role ar
      WHERE (ar.tenant,ar.site,ar.role_id)=(r.tenant,r.site,r.id)) AS count
     FROM bp_auth.site_role r WHERE tenant=$1 AND site=$2 ORDER BY created DESC,id DESC LIMIT 10 OFFSET $3`,
      (v.page - 1) * pageSize,
    )
    return { rows, total }
  }
  async people(v: Input, policy?: Revision, grants: string[] = []) {
    const offset = (v.page - 1) * pageSize
    const filter = `($3::text='' OR strpos(u.phone,$3)>0 OR strpos(u.display_name,$3)>0
     OR EXISTS(SELECT 1 FROM bp_auth.registration_profiles p WHERE (p.tenant,p.login)=(u.tenant,u.login)
       AND p.name_tokens @> ARRAY[$4::text]))`
    const params = [v.q, nameToken(this.tenant, v.q)]
    if (v.action === 'choices' || v.action === 'candidates') {
      const users = await this.rows<User>(
        `SELECT ${identity} FROM bp_auth.accounts u
      WHERE u.tenant=$1 AND ${valid} AND ${filter} AND ($6::boolean OR NOT EXISTS (
       SELECT 1 FROM bp_auth.site_account a WHERE a.tenant=$1 AND a.site=$2 AND a.user_id=u.user_id))
      ORDER BY u.phone LIMIT 11 OFFSET $5`,
        ...params,
        offset,
        v.action === 'candidates',
      )
      const page = { users: users.slice(0, pageSize).map(person), more: users.length > pageSize }
      if (v.action === 'candidates') return page
      const roles = await this.rows<{ id: string; name: string; rights: string[]; empty: boolean }>(
        `SELECT id,name,${permissions} AS rights,NOT EXISTS(SELECT 1 FROM bp_auth.site_role_permission g
       WHERE (g.tenant,g.site,g.role_id)=(r.tenant,r.site,r.id) AND g.permission=ANY($3::text[])) AS empty
       FROM bp_auth.site_role r WHERE tenant=$1 AND site=$2 AND enabled ORDER BY created DESC,id DESC`,
        this.catalog.filter((k) => k.endsWith('.view')),
      )
      return {
        ...page,
        roles: roles
          .filter((r) => withinScope(grants, r.rights))
          .map(({ id, name, empty }) => ({ id, name, empty })),
      }
    }
    if (v.action === 'members') {
      const users = await this.rows<User>(
        `SELECT ${identity} ${membership} WHERE a.tenant=$1 AND a.site=$2
       AND ar.role_id=$3 ORDER BY ar.account_id LIMIT 11 OFFSET $4`,
        v.id,
        offset,
      )
      const rows = users.slice(0, pageSize).map(person)
      return v.paged ? { rows, more: users.length > pageSize } : rows
    }
    const from = `${membership} WHERE a.tenant=$1 AND a.site=$2 AND ${filter}`
    const [{ total }] = await this.rows<{ total: number }>(
      `SELECT count(*)::int AS total ${from}`,
      ...params,
    )
    const rows = await this.rows<Member & { roleName: string }>(
      `SELECT a.id,a.user_id AS "user",a.creator,a.version,a.created,a.enabled,
    ar.role_id AS role,coalesce(r.name,'未分配') AS "roleName" ${from}
    ORDER BY a.created DESC,a.id DESC LIMIT 10 OFFSET $5`,
      ...params,
      offset,
    )
    const ids = [...new Set(rows.flatMap((a) => [a.user, a.creator]))]
    const profiles = await this.db.query<User>(
      `SELECT ${identity} FROM bp_auth.accounts u WHERE u.tenant=$1 AND u.user_id=ANY($2::uuid[])`,
      [this.tenant, ids],
    )
    const byId = new Map(profiles.rows.map((u) => [u.id, person(u)]))
    return {
      total,
      rows: rows.map((a): SiteAccountRow => ({
        ...a,
        isInitialAdmin: a.id === policy?.first_account && a.id !== policy?.super_account,
        isSuperAdmin: a.id === policy?.super_account,
        roleName: a.id === policy?.super_account ? '无需角色' : a.roleName,
        profile: byId.get(a.user),
        by:
          a.id === policy?.super_account
            ? this.relation.issuerLabel
            : (byId.get(a.creator)?.name ?? '已注销'),
      })),
    }
  }

  async configuration(allowed: boolean): Promise<SiteFrontend> {
    const policy = await this.revision(false)
    const current = policy?.super_account
      ? await this.principal('account', policy.super_account)
      : null
    return {
      target: this.site,
      label: this.relation.targetLabel,
      version: policy?.version ?? 0,
      current: current ? person(current) : null,
      allowed,
    }
  }

  // The source account and policy are already locked and authorized. Always
  // acquire the target second, including during concurrent first activation.
  async designate(actor: Principal, v: SiteDesignation): Promise<SiteDesignationResult> {
    await this.rows(
      `INSERT INTO bp_auth.site_policy_revision(tenant,site,state) VALUES($1,$2,'ready')
       ON CONFLICT(tenant,site) DO UPDATE SET state='ready'
       WHERE bp_auth.site_policy_revision.state='failed'`,
    )
    const policy = await this.revision(true)
    if (!policy) return fail('服务前端正在开通，请稍后重试')
    const fingerprint = createHash('sha256')
      .update(JSON.stringify([actor.account, v.userId, v.version, v.alias ?? null])).digest('hex')
    const [previous] = await this.rows<{
      actor: string
      detail: { fingerprint: string; result: SiteDesignationResult }
    }>(
      `SELECT actor,detail FROM bp_auth.site_event WHERE tenant=$1 AND site=$2
       AND action='frontend.designate' AND detail->>'requestId'=$3`,
      v.requestId,
    )
    if (previous) {
      if (previous.actor !== actor.id || previous.detail.fingerprint !== fingerprint)
        return fail('操作标识已用于其他请求')
      return previous.detail.result
    }
    if (v.version !== policy.version) return stale()
    if (v.alias && policy.first_account) return fail('初始别名仅可在首次开通时设置')
    const [user] = (
      await this.db.query<{ id: string }>(
        `SELECT user_id AS id FROM bp_auth.accounts u
       WHERE tenant=$1 AND user_id=$2 AND ${valid} FOR SHARE`,
        [this.tenant, v.userId],
      )
    ).rows
    if (!user) return fail('请选择有效的已注册用户')
    const [existing] = await this.rows<Member>(
      `SELECT a.id,a.user_id AS "user",a.enabled,a.created,a.creator,a.version,ar.role_id AS role
       FROM bp_auth.site_account a LEFT JOIN bp_auth.site_account_role ar
       ON (a.tenant,a.site,a.id)=(ar.tenant,ar.site,ar.account_id)
       WHERE a.tenant=$1 AND a.site=$2 AND a.user_id=$3`,
      user.id,
    )
    if (existing && !existing.enabled) return fail('该账号已禁用，请先在本站处理禁用状态')
    const oldId = policy.super_account
    const account = existing ?? { ...base(actor.id), user: user.id, role: null }
    const changed = oldId !== account.id
    const old =
      oldId &&
      (
        await this.rows<{ user_id: string }>(
          'SELECT user_id FROM bp_auth.site_account WHERE tenant=$1 AND site=$2 AND id=$3',
          oldId,
        )
      )[0]
    if (changed) {
      await this.assign({ ...account, version: existing ? existing.version + 1 : 1, role: null })
      // Neither a removed administrator nor a promoted account can reuse old sessions.
      await this.rows(
        `UPDATE bp_auth.site_session SET revoked=true WHERE tenant=$1 AND site=$2
         AND account_id IN ($3,$4) AND NOT revoked`,
        oldId,
        account.id,
      )
      await this.rows(
        `UPDATE bp_auth.site_policy_revision SET version=version+1,super_account=$3,
         first_account=coalesce(first_account,$3),
         alias=CASE WHEN first_account IS NULL THEN $4 WHEN first_account=$3 THEN alias ELSE NULL END
         WHERE tenant=$1 AND site=$2`,
        account.id,
        v.alias?.toLowerCase() ?? null,
      )
      if (oldId)
        await this.rows(
          'DELETE FROM bp_auth.site_account WHERE tenant=$1 AND site=$2 AND id=$3',
          oldId,
        )
    }
    const result: SiteDesignationResult = {
      target: this.site,
      accountId: account.id,
      userId: user.id,
      previousUserId: old ? old.user_id : null,
      revokedAccountId: changed ? oldId : null,
      changed,
      version: policy.version + Number(changed),
      exit: false,
    }
    await event(this.db, this.tenant, this.site, actor.id, v.action, {
      source: this.relation.source,
      sourceAccount: actor.account,
      requestId: v.requestId,
      expectedVersion: v.version,
      fingerprint,
      previousAccount: existing,
      result,
    })
    return result
  }

  private async role(id?: string) {
    const [role] = await this.rows<Role>(
      `SELECT id,name,description,enabled,version,created,creator,${permissions} AS rights
       FROM bp_auth.site_role r WHERE tenant=$1 AND site=$2 AND id=$3`,
      id,
    )
    return role
  }

  // Only available to trusted deployment code. No HTTP command maps here.
  async provision(account: string, version: number, additions: string[]) {
    const policy = await this.revision(true)
    if (!policy || policy.version !== version) return stale()
    const admin = await this.principal('account', account)
    if (!admin || !withinScope(effective(this.catalog, admin), full))
      return fail('仅可配置有效的完整管理员', 403)
    const [link] = await this.rows<{ role_id: string }>(
      'SELECT role_id FROM bp_auth.site_account_role WHERE tenant=$1 AND site=$2 AND account_id=$3',
      account,
    )
    if (!link) return stale()
    const before = await this.role(link.role_id)
    const members = await this.rows(
      'SELECT account_id FROM bp_auth.site_account_role WHERE tenant=$1 AND site=$2 AND role_id=$3',
      before.id,
    )
    if (members.length !== 1) return fail('请先为该管理员分配独立角色')
    const rights = validateRights(this.catalog, [...before.rights, ...additions])
    if (withinScope(before.rights, rights)) return
    const after = { ...before, rights, version: before.version + 1 }
    await this.saveRole(after)
    await this.advance()
    await event(this.db, this.tenant, this.site, null, 'role.provision', {
      account, version, before, after, affected: [account],
    })
  }

  private async advance() {
    await this.rows(
      'UPDATE bp_auth.site_policy_revision SET version=version+1 WHERE tenant=$1 AND site=$2',
    )
  }

  async update(actor: Principal, v: Input) {
    const [kind, op] = v.action.split('.')
    const role = kind === 'role'
    const table = role ? 'bp_auth.site_role' : 'bp_auth.site_account'
    const before = op === 'create' ? undefined : role ? await this.role(v.id) :
      (await this.rows<Member>(
        `SELECT a.id,a.user_id AS "user",a.enabled,a.version,a.created,a.creator,ar.role_id AS role
         FROM bp_auth.site_account a LEFT JOIN bp_auth.site_account_role ar
         ON (ar.tenant,ar.site,ar.account_id)=(a.tenant,a.site,a.id)
         WHERE a.tenant=$1 AND a.site=$2 AND a.id=$3`,
        v.id,
      ))[0]
    if (op !== 'create' && (!before || before.version !== v.version)) return stale()
    const affected =
      role && before
        ? (
            await this.rows<{ account_id: string }>(
              'SELECT account_id FROM bp_auth.site_account_role WHERE tenant=$1 AND site=$2 AND role_id=$3 ORDER BY account_id',
              before.id,
            )
          ).map((x) => x.account_id)
        : []
    if (role && before && affected.length !== v.count) return stale()
    const grants = effective(this.catalog, actor)
    if (before && (op === 'edit' || op === 'assign' || (op === 'status' && v.enabled))) {
      if ('rights' in before) requireScope(grants, before.rights)
      else if (before.role) requireScope(grants, (await this.role(before.role)).rights)
    }
    let after: Member | Role | null = null
    if (op === 'delete') {
      if (role)
        await this.rows(
          `UPDATE bp_auth.site_account a SET version=version+1 FROM bp_auth.site_account_role ar
       WHERE (a.tenant,a.site,a.id)=(ar.tenant,ar.site,ar.account_id) AND ar.tenant=$1 AND ar.site=$2 AND ar.role_id=$3`,
          v.id,
        )
      else
        await this.rows(
          'UPDATE bp_auth.site_policy_revision SET alias=NULL WHERE tenant=$1 AND site=$2 AND first_account=$3',
          v.id,
        )
      await this.rows(`DELETE FROM ${table} WHERE tenant=$1 AND site=$2 AND id=$3`, v.id)
    } else if (op === 'status') {
      if (v.enabled === undefined || !before) return stale()
      await this.rows(
        `UPDATE ${table} SET enabled=$4,version=version+1 WHERE tenant=$1 AND site=$2 AND id=$3`,
        v.id,
        v.enabled,
      )
      after = { ...before, enabled: v.enabled, version: before.version + 1 }
    } else if (role) {
      const name = v.name ?? '',
        description = v.description ?? ''
      if (!name || [...name].length > 30 || [...description].length > 200)
        fail('角色名称须为 1–30 个字符，描述最多 200 个字符', 400)
      if (
        (
          await this.rows(
            'SELECT 1 FROM bp_auth.site_role WHERE tenant=$1 AND site=$2 AND lower(name)=lower($3) AND id IS DISTINCT FROM $4',
            name,
            before?.id,
          )
        ).length
      )
        fail('角色名称已存在')
      const rights = validateRights(this.catalog, v.rights)
      requireScope(grants, rights)
      after = {
        ...(before ? { ...before, version: before.version + 1 } : base(actor.id)),
        name,
        description,
        rights,
      }
      await this.saveRole(after)
    } else {
      const target = await this.role(v.role)
      if (!target?.enabled) return fail('请选择启用的角色')
      requireScope(grants, target.rights)
      const roleId = target.id
      if (before && 'user' in before)
        after = { ...before, role: roleId, version: before.version + 1 }
      else {
        const user =
          (
            await this.db.query<{ id: string }>(
              `SELECT user_id AS id FROM bp_auth.accounts u WHERE tenant=$1 AND user_id=$2 AND ${valid} FOR SHARE`,
              [this.tenant, v.id],
            )
          ).rows[0]?.id ?? fail('用户不可用')
        after = { ...base(actor.id), role: roleId, user }
      }
      await this.assign(after)
    }
    // Lock one qualifying identity until commit, not the entire tenant directory.
    const admin = await this.rows(
      `SELECT 1 ${membership} WHERE a.tenant=$1 AND a.site=$2 AND a.enabled
     AND ${valid} AND (policy.super_account=a.id OR (r.enabled AND ${permissions} @> $3::text[])) LIMIT 1 FOR SHARE OF u`,
      full,
    )
    if (!admin.length)
      fail('请至少保留一名同时具备账号和角色全部管理权限的有效管理员。请先完成交接。')
    await this.advance()
    const targets = role ? affected : [before?.id ?? after!.id]
    const revoked = await this.rows<{ account_id: string }>(
      `UPDATE bp_auth.site_session s SET revoked=true WHERE s.tenant=$1 AND s.site=$2 AND NOT revoked
    AND s.account_id=ANY($3::uuid[]) AND NOT EXISTS(SELECT 1 ${membership}
      WHERE (a.tenant,a.site,a.id)=(s.tenant,s.site,s.account_id) AND a.enabled AND r.enabled AND ${valid}
      AND ${permissions} && $4::text[]) RETURNING account_id`,
      targets,
      this.catalog.filter((k) => k.endsWith('.view')),
    )
    await event(this.db, this.tenant, this.site, actor.id, v.action, {
      before,
      after,
      affected,
      self: before?.id === actor.account,
      revoked,
    })
    return { exit: revoked.some((x) => x.account_id === actor.account) }
  }
}
