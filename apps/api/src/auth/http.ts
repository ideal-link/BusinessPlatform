import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import { z, ZodError } from 'zod'
import { actors, type Org } from '@ideal-link/contracts/model'
import { platformRoutes } from '@ideal-link/contracts/platform'
import { productRoutes } from '@ideal-link/contracts/product'
import { accountDirectory } from '../paths.ts'
import { requestIds } from '../http/request.ts'
import { bindAccount } from '../access/access.module.ts'
import { Accounts, AccountError, adminRoles, loginPattern, type Account } from './accounts.ts'

const login = z.string().trim().toLowerCase().regex(loginPattern)
const password = z.string().min(1).max(128)
const manage = z.strictObject({
  action: z.enum(['create', 'edit', 'reset']),
  login,
  revision: z.number().int().nonnegative().default(0),
  roles: z.array(z.enum(adminRoles)).max(3).default([]),
  employee: z.string().min(1).max(128).nullable().default(null),
  enabled: z.boolean().default(true),
})

function allowedOrigin(request: FastifyRequest, external?: string) {
  const host = request.headers.host
  const port = request.raw.socket.localPort
  if (host === '127.0.0.1:' + port || host === 'localhost:' + port) return 'http://' + host
  if (external && external === 'https://' + host) return external
}

// The client may select one of its own posts. It never supplies a person,
// administrative principal, tenant, or the identity used by the SDK.
function bindOperation(req: FastifyRequest, user: Account, reply: FastifyReply) {
  const body = req.body as Record<string, unknown>
  if (!body || typeof body !== 'object' || Array.isArray(body))
    return reply.code(400).send({ error: 'INVALID_BODY' })
  if (Object.hasOwn(body, 'actor')) return reply.code(403).send({ error: 'IDENTITY_FORBIDDEN' })
  const url = req.routeOptions.url
  const legacy = url === '/api'
  const inScope = (routes: Record<string, string>) =>
    legacy
      ? typeof body.op === 'string' && Object.hasOwn(routes, body.op)
      : Object.values(routes).includes(url ?? '')
  const role = inScope(platformRoutes)
    ? 'platform-admin'
    : inScope(productRoutes)
      ? 'product-admin'
      : 'admin'
  const { postId, ...rest } = body
  let actor: string = role
  if (postId !== undefined) {
    if (
      role !== 'admin' ||
      !user.employee ||
      typeof postId !== 'string' ||
      !postId ||
      postId.includes('/')
    )
      return reply.code(403).send({ error: 'POST_FORBIDDEN' })
    actor = user.employee + '/' + postId
  } else if (!user.roles.includes(role)) {
    return reply.code(403).send({ error: 'SCOPE_FORBIDDEN' })
  }
  bindAccount(requestIds(req), user.login)
  req.body = { ...rest, actor }
}

export async function installAccounts(
  server: FastifyInstance,
  store: Accounts,
  org: () => Promise<Org>,
  external?: string,
) {
  if (external && (!external.startsWith('https://') || new URL(external).origin !== external))
    throw new Error('INVALID_BP_ORIGIN')
  try {
    await store.ready()
  } catch (err) {
    await store.close()
    throw err
  }
  server.addHook('onClose', async () => store.close())
  const current = new WeakMap<FastifyRequest, Account>()
  const name = (req: FastifyRequest) =>
    allowedOrigin(req, external)?.startsWith('https:') ? '__Host-bp' : 'bp_local'
  function token(req: FastifyRequest) {
    const prefix = name(req) + '='
    return (
      req.headers.cookie
        ?.split(';')
        .map((v) => v.trim())
        .find((v) => v.startsWith(prefix))
        ?.slice(prefix.length) ?? ''
    )
  }
  function cookie(req: FastifyRequest, res: FastifyReply, value: string) {
    const key = name(req)
    res.header(
      'Set-Cookie',
      `${key}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${value ? 28800 : 0}${key === 'bp_local' ? '' : '; Secure'}`,
    )
  }
  const files = new Map([
    ['/account', 'index.html'],
    ['/account.css', 'style.css'],
    ['/account.js', 'app.js'],
  ])
  for (const [path, file] of files) {
    const content = await readFile(join(accountDirectory, file))
    const mime = file.endsWith('.html')
      ? 'text/html'
      : file.endsWith('.js')
        ? 'text/javascript'
        : 'text/css'
    server.get(path, async (_req, res) => res.type(mime + '; charset=utf-8').send(content))
  }
  server.addHook('onRequest', async (req, res) => {
    const route = req.routeOptions.url ?? ''
    const origin = allowedOrigin(req, external)
    if (!origin) return res.code(403).send({ error: '域名未获授权' })
    if (
      req.method === 'POST' &&
      (req.headers.origin !== origin ||
        req.headers['x-bp-request'] !== '1' ||
        req.headers['content-type']?.split(';')[0].trim() !== 'application/json')
    )
      return res.code(403).send({ error: '请从本站重新发起操作' })
    if (
      (files.has(route) && req.method === 'GET') ||
      (route === '/auth/login' && req.method === 'POST')
    )
      return
    const user = await store.session(token(req))
    const page = req.method === 'GET' && !route.startsWith('/auth/') && !route.startsWith('/api')
    const denied = () => res.code(403).send({ error: '当前账号无权访问' })
    if (!user) {
      if (page) return res.redirect('/account')
      return res.code(401).send({ error: '请登录' })
    }
    current.set(req, user)
    if (['/auth/me', '/auth/logout', '/auth/password'].includes(route)) return
    if (user.must_change) return page ? res.redirect('/account') : denied()
    if (route.startsWith('/auth/') && !user.owner) return denied()
    if (page) {
      const path = req.url.split('?')[0]
      const allowed =
        path === '/platform' || path.startsWith('/platform/')
          ? user.roles.includes('platform-admin')
          : path === '/product' || path.startsWith('/product/')
            ? user.roles.includes('product-admin')
            : user.roles.includes('admin') || !!user.employee
      if (!allowed) return res.redirect('/account')
    }
  })
  server.addHook('preValidation', async (req, res) => {
    if (req.method === 'POST' && req.routeOptions.url?.startsWith('/api')) {
      const user = current.get(req)
      if (!user || user.must_change) return res.code(401).send({ error: '请登录' })
      return bindOperation(req, user, res)
    }
  })
  function endpoint(
    method: 'GET' | 'POST',
    url: string,
    fn: (req: FastifyRequest, res: FastifyReply) => Promise<unknown>,
  ) {
    server.route({
      url,
      method,
      bodyLimit: 8192,
      handler: async (req, res) => {
        try {
          return await fn(req, res)
        } catch (e) {
          if (e instanceof AccountError) return res.code(e.code).send({ error: e.message })
          if (e instanceof ZodError)
            return res.code(400).send({ error: '请核对填写内容和账号格式' })
          if ((e as { code?: string })?.code === '23505')
            return res.code(409).send({ error: '账号名或企业人员已绑定' })
          return res.code(503).send({ error: '账号服务暂时不可用' })
        }
      },
    })
  }
  endpoint('POST', '/auth/login', async (req, res) => {
    const input = z.strictObject({ login, password }).parse(req.body)
    cookie(req, res, await store.login(input.login, input.password))
    return { ok: true }
  })
  endpoint('POST', '/auth/logout', async (req, res) => {
    await store.logout(token(req))
    cookie(req, res, '')
    return { ok: true }
  })
  endpoint('POST', '/auth/password', async (req, res) => {
    const data = z.strictObject({ old: password, next: password }).parse(req.body)
    await store.changePassword(current.get(req)!, data.old, data.next)
    cookie(req, res, '')
    return { ok: true }
  })
  endpoint('GET', '/auth/me', async (req) => {
    const user = current.get(req)!
    if (user.must_change) return { login: user.login, mustChange: true }
    const posts = user.employee ? actors(await org()).filter((a) => a.userId === user.employee) : []
    return { login: user.login, owner: user.owner, roles: user.roles, posts }
  })
  endpoint('GET', '/auth/users', async (req) => {
    if (!current.get(req)?.owner) throw new AccountError(403, '无权管理账号')
    const directory = await org()
    return {
      users: await store.list(),
      people: directory.people.map(({ id, name }) => ({ id, name })),
      posts: actors(directory),
    }
  })
  endpoint('POST', '/auth/users', async (req) => {
    const by = current.get(req)!
    if (!by.owner) throw new AccountError(403, '无权管理账号')
    const v = manage.parse(req.body)
    if (
      v.action !== 'reset' &&
      v.employee &&
      (v.employee.includes('/') || !(await org()).people.some((p) => p.id === v.employee))
    )
      throw new AccountError(400, '请选择现有企业人员')
    return store.manage(by, v.action, v.login, v.revision, v.roles, v.employee, v.enabled)
  })
}
