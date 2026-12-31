import { createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto'
import { createRequire } from 'node:module'

export const adminRoles = ['admin', 'platform-admin', 'product-admin'] as const
export type Account = {
  user_id: string
  login: string
  roles: string[]
  owner: boolean
  employee: string | null
  revision: number
  enabled: boolean
  must_change: boolean
}
type Credentials = Account & { verifier: string }
export type Connection = {
  query<T>(sql: string, values?: unknown[]): Promise<{ rows: T[] }>
  release(error?: boolean): void
}
type Pool = {
  connect(): Promise<Connection>
  query<T>(sql: string, values?: unknown[]): Promise<{ rows: T[] }>
  on(event: 'error', listener: () => void): void
  end(): Promise<void>
}
const { Pool: PostgresPool } = createRequire(import.meta.url)('pg') as {
  Pool: new (config: object) => Pool
}
export class AccountError extends Error {
  constructor(
    readonly code: number,
    message: string,
  ) {
    super(message)
  }
}
export const loginPattern = /^[a-z0-9][a-z0-9_.-]{1,47}$/
const digest = (token: string) => createHash('sha256').update(token).digest('hex')
const random = (bytes: number) => randomBytes(bytes).toString('base64url')
const fields = 'user_id,login,roles,owner,employee,enabled,revision,must_change'
let pending = 0
async function derive(password: string, salt: string): Promise<Buffer> {
  if (pending >= 3) throw new AccountError(429, '操作频繁，请稍后再试')
  pending++
  try {
    return await new Promise<Buffer>((resolve, reject) =>
      scrypt(password, salt, 64, { N: 32768, r: 8, p: 3, maxmem: 64 << 20 }, (err, result) =>
        err ? reject(err) : resolve(result),
      ),
    )
  } finally {
    pending--
  }
}
async function encode(password: string) {
  const salt = random(16)
  return ['s1', salt, (await derive(password, salt)).toString('hex')].join('$')
}
async function matches(password: string, verifier?: string) {
  const [, salt, encoded] = (verifier ?? '').split('$')
  const value = await derive(password, salt || random(16))
  return !!encoded && timingSafeEqual(value, Buffer.from(encoded, 'hex'))
}

export class Accounts {
  private registrationAttempts = new Map<string, { count: number; until: number }>()
  limitRegistration(ip: string, binding: string) {
    const now = Date.now()
    for (const [key, value] of this.registrationAttempts)
      if (value.until <= now) this.registrationAttempts.delete(key)
    for (const key of [ip, binding]) {
      const record = this.registrationAttempts.get(key) ?? { count: 0, until: now + 300000 }
      if (++record.count > (key === ip ? 60 : 5))
        throw new AccountError(429, '验证频繁，请稍后重试')
      this.registrationAttempts.set(key, record)
    }
  }
  async issueGrant(binding: string, grant: string) {
    await this.query('DELETE FROM bp_auth.registration_grants WHERE tenant=$1 AND expires<=now()')
    await this.query(
      `INSERT INTO bp_auth.registration_grants(tenant,binding,digest,expires)
       VALUES($1,$2,$3,now()+interval '10 minutes')
       ON CONFLICT(tenant,binding) DO UPDATE SET digest=excluded.digest,expires=excluded.expires`,
      binding,
      digest(grant),
    )
  }
  async register(
    login: string,
    password: string,
    binding: string,
    grant: string,
    profile: Buffer,
    agreement: string,
    tokens: string[],
  ) {
    const expired = () => new AccountError(410, '验证已失效，请重新验证')
    const hash = digest(grant)
    // Reject invalid grants before running scrypt. Recheck atomically on insert.
    const valid = await this.query(
      'SELECT 1 FROM bp_auth.registration_grants WHERE tenant=$1 AND binding=$2 AND digest=$3 AND expires>now()',
      binding,
      hash,
    )
    if (!valid.length) throw expired()
    const result = await this.query(
      `WITH consumed AS (
         DELETE FROM bp_auth.registration_grants
         WHERE tenant=$1 AND binding=$2 AND digest=$3 AND expires>now() RETURNING tenant
       ), created AS (
         INSERT INTO bp_auth.accounts(tenant,login,verifier,owner,roles,employee,must_change,phone)
         SELECT tenant,$4::text,$5,false,'{}'::text[],NULL,false,$4::text FROM consumed RETURNING tenant,login,user_id
       ), saved AS (
         INSERT INTO bp_auth.registration_profiles(tenant,login,profile,key_version,agreement,name_tokens)
         SELECT tenant,login,$6,'v1',$7,$8 FROM created RETURNING tenant
       )
       INSERT INTO bp_auth.changes(tenant,subject,changed_by,action)
       SELECT tenant,user_id::text,user_id::text,'register' FROM created RETURNING subject`,
      binding,
      hash,
      login,
      await encode(password),
      profile,
      agreement,
      tokens,
    )
    if (!result.length) throw expired()
  }
  private pool: Pool
  private attempts = new Map<string, { count: number; until: number }>()
  constructor(
    connectionString: string,
    readonly tenant: string,
  ) {
    this.pool = new PostgresPool({
      connectionString,
      max: 2,
      connectionTimeoutMillis: 5000,
      statement_timeout: 6000,
      application_name: 'bp-accounts',
    })
    this.pool.on('error', () => console.error('Account database connection lost'))
  }
  async transaction<T>(fn: (db: Connection, tenant: string) => Promise<T>) {
    const db = await this.pool.connect()
    let broken = false
    try {
      await db.query('BEGIN')
      const result = await fn(db, this.tenant)
      await db.query('COMMIT')
      return result
    } catch (e) {
      try {
        await db.query('ROLLBACK')
      } catch {
        broken = true
      }
      throw e
    } finally {
      db.release(broken)
    }
  }
  async authenticate(db: Connection, login: string, password: string) {
    const u = await this.verify(login, password, db)
    if (u.must_change) throw new AccountError(403, '请先在统一账号中心修改密码')
    return u.revision
  }
  close() {
    return this.pool.end()
  }
  private async query<T = Account>(sql: string, ...values: unknown[]) {
    return (await this.pool.query<T>(sql, [this.tenant, ...values])).rows
  }
  async bootstrap(login: string, password: string) {
    if (!loginPattern.test(login) || password.length < 16 || password.length > 128) {
      throw new Error('INVALID_BOOTSTRAP_CREDENTIALS')
    }
    await this.query(
      `INSERT INTO bp_auth.accounts(tenant,login,verifier,owner,roles)
      VALUES ($1,$2,$3,true,$4)`,
      login,
      await encode(password),
      adminRoles,
    )
  }
  async ready() {
    const [owner] = await this.query('SELECT login FROM bp_auth.accounts WHERE tenant=$1 AND owner')
    if (!owner) throw new Error('ACCOUNT_SETUP_REQUIRED')
  }
  async legacyPrincipal(login: string) {
    const [row] = await this.query<{ user_id: string }>(
      'SELECT user_id FROM bp_auth.accounts WHERE tenant=$1 AND login=$2',
      login,
    )
    return row?.user_id
  }
  async list() {
    return this.query(
      `SELECT ${fields} FROM bp_auth.accounts WHERE tenant=$1 ORDER BY owner DESC,login`,
    )
  }
  private limit(login: string) {
    const now = Date.now()
    for (const [k, v] of this.attempts) if (v.until <= now) this.attempts.delete(k)
    for (const key of ['*', login]) {
      const attempt = this.attempts.get(key) ?? {
        count: 0,
        until: now + (key === '*' ? 60000 : 300000),
      }
      if (++attempt.count > (key === '*' ? 90 : 8))
        throw new AccountError(429, '尝试次数过多，请稍后再试')
      this.attempts.set(key, attempt)
    }
  }
  private async verify(login: string, password: string, db?: Connection) {
    this.limit(login)
    const [user] = db
      ? (
          await db.query<Credentials>(
            `SELECT ${fields},verifier FROM bp_auth.accounts WHERE tenant=$1 AND login=$2`,
            [this.tenant, login],
          )
        ).rows
      : await this.query<Credentials>(
          `SELECT ${fields},verifier FROM bp_auth.accounts
      WHERE tenant=$1 AND login=$2`,
          login,
        )
    if (!(await matches(password, user?.verifier)) || !user?.enabled)
      throw new AccountError(401, '账号或密码错误，或账号已停用')
    this.attempts.delete(login)
    return user
  }
  async login(login: string, password: string) {
    return this.issueSession(await this.verify(login, password))
  }
  // A registration profile identifies a self-registered account, not proof of phone ownership.
  async registeredAccount(phone: string) {
    const [user] = await this.query(
      `SELECT ${fields} FROM bp_auth.accounts JOIN bp_auth.registration_profiles USING(tenant,login)
       WHERE tenant=$1 AND phone=$2 AND login=$2 AND enabled AND NOT must_change AND NOT owner`,
      phone,
    )
    return user
  }
  async issueSession(user: Account) {
    const { login } = user
    const token = random(32)
    await this.query(
      `DELETE FROM bp_auth.sessions WHERE tenant=$1 AND
        (expires<=now() OR (login=$2 AND revision<>$3))`,
      login,
      user.revision,
    )
    await this.query(
      `INSERT INTO bp_auth.sessions(tenant,login,digest,revision,expires)
      VALUES ($1,$2,$3,$4,now()+interval '8 hours')`,
      login,
      digest(token),
      user.revision,
    )
    return token
  }
  async session(token: string): Promise<Account | undefined> {
    if (!/^[A-Za-z0-9_-]{43}$/.test(token)) return
    return this.sessionByDigest(digest(token))
  }
  async sessionByDigest(reference: string): Promise<Account | undefined> {
    return (
      await this.query(
        `SELECT ${fields} FROM bp_auth.accounts
      JOIN bp_auth.sessions USING(tenant,login,revision)
      WHERE tenant=$1 AND digest=$2 AND expires>now() AND enabled`,
        reference,
      )
    )[0]
  }
  async logout(token: string) {
    await this.query('DELETE FROM bp_auth.sessions WHERE tenant=$1 AND digest=$2', digest(token))
  }
  async changePassword(user: Account, old: string, next: string) {
    if (next.length < 12 || next.length > 128 || !next.trim() || next === old)
      throw new AccountError(400, '请设置 12 至 128 位新密码，不能与原密码相同')
    await this.verify(user.login, old)
    return this.setPassword(user, next)
  }
  async setPassword(user: Account, next: string) {
    await this.change(
      user.user_id,
      user.login,
      'password',
      `UPDATE bp_auth.accounts SET verifier=$4,must_change=false,revision=revision+1,changed_at=now()
       WHERE tenant=$1 AND login=$2 AND revision=$3`,
      user.revision,
      await encode(next),
    )
  }
  // Revision invalidation and audit are in the same PostgreSQL statement.
  private async change(by: string, login: string, action: string, sql: string, ...args: unknown[]) {
    const n = args.length + 3
    const result = await this.query(
      `WITH updated AS (${sql} RETURNING tenant,user_id)
      INSERT INTO bp_auth.changes(tenant,subject,changed_by,action)
        SELECT tenant,user_id::text,$${n},$${n + 1} FROM updated RETURNING subject`,
      login,
      ...args,
      by,
      action,
    )
    if (!result.length) throw new AccountError(409, '账号已变化，请刷新后重试')
  }
  async manage(
    by: Account,
    action: 'create' | 'edit' | 'reset',
    login: string,
    revision: number,
    roles: string[],
    employee: string | null,
    enabled: boolean,
    preserveSiteRoles = false,
  ) {
    if (!by.owner || by.must_change || !by.enabled)
      throw new AccountError(403, '仅账号管理员可操作')
    const temp = action === 'edit' ? null : random(18)
    if (action === 'create') {
      await this.change(
        by.user_id,
        login,
        action,
        `INSERT INTO bp_auth.accounts
        (tenant,login,verifier,roles,employee) VALUES($1,$2,$3,$4,$5)`,
        await encode(temp!),
        roles,
        employee,
      )
    } else if (action === 'reset') {
      await this.change(
        by.user_id,
        login,
        action,
        `UPDATE bp_auth.accounts SET verifier=$4,
        must_change=true,revision=revision+1,changed_at=now()
        WHERE tenant=$1 AND login=$2 AND revision=$3 AND NOT owner`,
        revision,
        await encode(temp!),
      )
    } else if (by.login === login) {
      // An owner can link their own employee without losing account management.
      await this.change(
        by.user_id,
        login,
        'link',
        `UPDATE bp_auth.accounts SET employee=$4,
        revision=revision+1,changed_at=now() WHERE tenant=$1 AND login=$2 AND revision=$3 AND owner`,
        revision,
        employee,
      )
    } else {
      await this.change(
        by.user_id,
        login,
        action,
        `UPDATE bp_auth.accounts SET roles=CASE WHEN $7 THEN array_remove(roles,'admin') || $4::text[] ELSE $4::text[] END,
        employee=$5,enabled=$6,revision=revision+1,changed_at=now()
        WHERE tenant=$1 AND login=$2 AND revision=$3 AND NOT owner`,
        revision,
        roles,
        employee,
        enabled,
        preserveSiteRoles,
      )
    }
    return { temporaryPassword: temp }
  }
}
