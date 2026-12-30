import { registration } from './registration/service.ts'
import { createSites, readCookie } from './sites.ts'
import { readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { personalLogin, type SendCode } from './personal-login.ts'
import { extname, resolve } from 'node:path'
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import { z, ZodError } from 'zod'
import { actors, type Org } from '@ideal-link/contracts/model'
import { platformRoutes } from '@ideal-link/contracts/platform'
import { productRoutes } from '@ideal-link/contracts/product'
import { accountDirectory } from '../paths.ts'
import { HttpException } from '@nestjs/common'
import type { SiteMenus } from './site-menus.ts'
import { SiteAccess, type Site } from './iam.ts'
import { siteGuards, requestIds } from '../http/request.ts'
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

// The client may select one of its own posts. It never supplies a person,
// administrative principal, tenant, or the identity used by the SDK.
function bindOperation(req: FastifyRequest, user: Account, reply: FastifyReply, app?: string) {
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
  if (app && role !== (app === 'enterprise' ? 'admin' : app + '-admin'))
    return reply.code(403).send({ error: 'SITE_FORBIDDEN' })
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
  bindAccount(requestIds(req), user.user_id)
  req.body = { ...rest, actor }
}

export async function installAccounts(
  server: FastifyInstance,
  store: Accounts,
  org: () => Promise<Org>,
  external?: string,
  menus?: SiteMenus,
  sendCode?: SendCode,
) {
  const sites = createSites(external)
  try {
    await store.ready()
  } catch (err) {
    await store.close()
    throw err
  }
  server.addHook('onClose', async () => store.close())
  const current = new WeakMap<FastifyRequest, Account>()
  const name = (req: FastifyRequest) =>
    sites.identify(req)?.origin.startsWith('https:') ? '__Host-bp' : 'bp_local'
  const token = (req: FastifyRequest) => sites.resolve(req, readCookie(req, name(req)))
  function cookie(req: FastifyRequest, res: FastifyReply, value: string) {
    const key = name(req)
    res.header(
      'Set-Cookie',
      `${key}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${value ? 28800 : 0}${key === 'bp_local' ? '' : '; Secure'}`,
    )
  }
  const signup = registration(store, store.tenant)
  // Registration simulation must not enable access to existing accounts.
  const localLoginFixture = !!signup && !sendCode && !external && process.env.NODE_ENV === 'test' &&
    process.env.BP_REGISTER_MODE === 'fixed' && store.tenant.startsWith('check')
  const personal = personalLogin(store, sendCode, localLoginFixture)
  const publicActions = new Set([
    '/auth/personal',
    '/auth/register/config',
    '/auth/register/send',
    '/auth/register/verify',
    '/auth/register',
  ])
  const files = new Map([
    ['/account', 'index.html'],
    ['/account.css', 'style.css'],
    ['/account.js', 'app.js'],
    ['/account-request.js', 'request.js'],
    ['/login.js', 'login.js'],
    ['/login.css', 'login.css'],
    ['/portal.css', 'portal.css'],
    ['/portal.js', 'portal.js'],
    ['/account-scene.webp', 'register/scene.webp'],
    ['/gongwuhou.png', 'gongwuhou.png'],
    ['/landscape.svg', 'landscape.svg'],
    ['/qr.js', createRequire(import.meta.url).resolve('qrcode-generator')],
  ])
  // Both guest pages use the same artwork, even when registration is disabled.
  const artwork = new Map<string, Buffer>()
  for (const image of ['slogan', 'advisor', 'phone', 'building', 'orbit', 'data']) {
    const file = 'register/' + image + '.png'
    artwork.set(file, await readFile(resolve(accountDirectory, file)))
  }
  if (signup) {
    files.set('/register/', 'register/index.html')
    files.set('/register/main.js', 'register/main.js')
    files.set('/register/main.css', 'register/main.css')
    files.set('/register/scene.webp', 'register/scene.webp')
    for (const file of artwork.keys()) files.set('/' + file, file)
  }
  const iam = process.env.BP_SITE_IAM === '1' ? new SiteAccess(store, menus) : null
  const siteKey = (req: FastifyRequest, s: Site) => name(req) + '_' + s
  if (iam) {
    files.set('/iam.js', 'iam.js')
    files.set('/iam.css', 'iam.css')
    files.set('/iam-city.svg', 'iam-city.svg')
    files.set('/iam-wave.svg', 'iam-wave.svg')
    for (const s of ['platform', 'product'] as const) {
      const path = '/iam/' + s
      files.set(path, 'iam.html')
      endpoint('POST', path, async (req, res) => {
        const key = siteKey(req, s)
        const result = (await iam.run(s, readCookie(req, key), req.body)) as Record<string, unknown>
        if (
          typeof result.token === 'string' ||
          result.exit ||
          (req.body as { action: string }).action === 'logout'
        ) {
          const value = typeof result.token === 'string' ? result.token : ''
          res.header(
            'Set-Cookie',
            key +
              '=' +
              value +
              '; Path=/; HttpOnly; SameSite=Lax; Max-Age=' +
              (value ? 28800 : 0) +
              (key.startsWith('__Host-') ? '; Secure' : ''),
          )
          return { exit: !value }
        }
        return result
      })
    }
  }
  const types: Record<string, string> = {
    '.html': 'text/html; charset=utf-8',
    '.js': 'text/javascript; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.svg': 'image/svg+xml; charset=utf-8',
    '.png': 'image/png',
    '.webp': 'image/webp',
  }
  // Inline the PNGs at startup. Keep the original URLs available for older pages.
  const logo = await readFile(resolve(accountDirectory, 'gongwuhou.png'))
  const pngUrl = (image: Buffer) => 'data:image/png;base64,' + image.toString('base64')
  const logoUrl = pngUrl(logo)
  let portal = await readFile(resolve(accountDirectory, 'portal.html'), 'utf8')
  for (const [name, image] of artwork)
    portal = portal.replaceAll('{{' + name + '}}', pngUrl(image))
  const [start, end] = portal.split('{{card}}')
  if (!start || !end) throw Error('Invalid account portal template')
  artwork.set('gongwuhou.png', logo)
  artwork.set('register/scene.webp', await readFile(resolve(accountDirectory, 'register/scene.webp')))
  for (const [path, file] of files) {
    let content = artwork.get(file) ?? (await readFile(resolve(accountDirectory, file)))
    if (file.endsWith('.html')) {
      const html = content.toString('utf8')
        .replace('{{portalStart}}', start)
        .replace('{{portalEnd}}', end)
        .replaceAll('{{brandLogo}}', logoUrl)
      content = Buffer.from(html)
    }
    const mime = types[extname(file)] ?? 'application/octet-stream'
    server.get(path, async (_req, res) => res.type(mime).send(content))
  }
  server.addHook('onRequest', async (req, res) => {
    const route = req.routeOptions.url ?? ''
    const site = sites.identify(req)
    if (!site) return res.code(403).send({ error: '域名未获授权' })
    const { origin, app } = site
    const satellite = app === 'platform' || app === 'product' ? app : undefined
    if (app && sites.origins && req.method === 'GET') {
      if (route === '/auth/return' || route === '/auth/authorize') return
      if (satellite && route === '/register/')
        return res.redirect(sites.origins.enterprise + '/register/')
      if (satellite && route === '/account')
        return res.redirect(sites.origins.enterprise + '/account')
      if (satellite && route === '/') return res.redirect('/' + satellite + '/')
      for (const other of ['platform', 'product'] as const) {
        if (app !== other && (route === '/' + other || route === '/' + other + '/'))
          return res.redirect(sites.origins[other] + '/')
      }
      if (route.endsWith('/assets/:file')) {
        const asset = (req.params as { app?: string }).app ?? 'enterprise'
        if (asset !== app) return res.code(404).send()
      }
    }
    if (satellite && route.startsWith('/auth/') && !['/auth/me', '/auth/logout'].includes(route))
      return res.code(403).send({ error: '请使用统一账号中心' })
    if (
      req.method === 'POST' &&
      (req.headers.origin !== origin ||
        req.headers['x-bp-request'] !== '1' ||
        req.headers['content-type']?.split(';')[0].trim() !== 'application/json')
    )
      return res.code(403).send({ error: '请从本站重新发起操作' })
    if (iam) {
      if (route.startsWith('/iam/')) {
        if (app && route !== '/iam/' + app) return res.code(403).send({ error: '站点不匹配' })
        return
      }
      if (
        route === '/api' ||
        route.startsWith('/api/platform/') ||
        route.startsWith('/api/product/')
      )
        return
      for (const s of ['platform', 'product'] as const) {
        if (route === '/' + s || route === '/' + s + '/') {
          if (app && app !== s) return res.code(403).send()
          if ((req.query as { resources?: string }).resources !== '1')
            return res.redirect('/iam/' + s)
          try {
            const session = (await iam.run(s, readCookie(req, siteKey(req, s)), {
              action: 'session',
            })) as { rights: string[] }
            if (session.rights.includes('resource.view')) return
          } catch {}
          return res.redirect('/iam/' + s)
        }
      }
      if (
        route.endsWith('/assets/:file') &&
        ['platform', 'product'].includes((req.params as { app: string }).app)
      )
        return
    }
    if (
      (files.has(route) && req.method === 'GET') ||
      ((route === '/auth/login' || publicActions.has(route)) && req.method === 'POST')
    )
      return
    const user = await store.session(token(req))
    const page = req.method === 'GET' && !route.startsWith('/auth/') && !route.startsWith('/api')
    const denied = () => res.code(403).send({ error: '当前账号无权访问' })
    if (!user) {
      if (page && satellite)
        return iam ? res.redirect('/iam/' + satellite) : sites.start(satellite, res)
      if (page) return res.redirect('/account')
      return res.code(401).send({ error: '请登录' })
    }
    current.set(req, user)
    if (['/auth/me', '/auth/logout', '/auth/password'].includes(route)) return
    if (user.must_change) return page ? res.redirect('/account') : denied()
    if (route.startsWith('/auth/') && !user.owner) return denied()
    if (page) {
      const path = app ? '/' + app : req.url.split('?')[0]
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
      if (iam) {
        const body = req.body as { op?: string; input?: { op?: string } }
        if (!body || typeof body !== 'object' || Array.isArray(body))
          return res.code(400).send({ error: 'INVALID_BODY' })
        const url = req.routeOptions.url
        for (const s of ['platform', 'product'] as const) {
          const routes = s === 'platform' ? platformRoutes : productRoutes
          const op =
            url === '/api' ? body?.op : Object.entries(routes).find(([, path]) => path === url)?.[0]
          if (typeof op !== 'string' || !Object.hasOwn(routes, op)) continue
          const app = sites.identify(req)?.app
          if ((app && app !== s) || Object.hasOwn(body, 'actor') || Object.hasOwn(body, 'postId'))
            return res.code(403).send({ error: '无访问权限' })
          const action = op === s + 'Catalog' ? 'view' : body.input?.op
          if (
            !action ||
            !['view', 'publish', 'grant', 'revoke', 'reportAccess'].includes(action) ||
            (action === 'view' && op !== s + 'Catalog')
          )
            return res.code(403).send({ error: '未登记操作' })
          req.body = { ...body, actor: s + '-admin' }
          siteGuards.set(req, async (execute) => {
            try {
              return await iam.run(
                s,
                readCookie(req, siteKey(req, s)),
                { action: 'session' },
                {
                  right: 'resource.' + action,
                  execute: async (user) => {
                    bindAccount(requestIds(req), user)
                    return execute()
                  },
                },
              )
            } catch (e) {
              if (e instanceof AccountError) throw new HttpException(e.message, e.code)
              throw e
            }
          })
          return
        }
        if (url === '/api') {
          const user = await store.session(token(req))
          if (user) current.set(req, user)
        }
      }
      const user = current.get(req)
      if (!user || user.must_change) return res.code(401).send({ error: '请登录' })
      return bindOperation(req, user, res, sites.identify(req)?.app)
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
  if (sites.origins && !iam) {
    endpoint('GET', '/auth/authorize', async (req, res) => {
      if (sites.identify(req)?.app !== 'enterprise') return res.code(403).send()
      const session = token(req)
      const user = await store.session(session)
      return sites.authorize(req, res, user && !user.must_change ? session : undefined)
    })
    endpoint('GET', '/auth/return', async (req, res) => {
      const target = sites.identify(req)?.app
      if (target !== 'platform' && target !== 'product') return res.code(403).send()
      const session = sites.redeem(req, target)
      const user = session && (await store.session(session))
      if (!user || user.must_change) return res.redirect('/')
      if (!user.roles.includes(target + '-admin')) return res.redirect('/account')
      const alias = sites.issueAlias(target, session)
      if (!alias) return res.code(503).send({ error: '请稍后重试' })
      cookie(req, res, alias)
      return res.redirect('/' + target + '/')
    })
  }
  endpoint('POST', '/auth/register/config', async () => signup?.config ?? { enabled: false })
  function activeRegistration() {
    if (!signup) throw new AccountError(403, '注册未开放')
    return signup
  }
  endpoint('POST', '/auth/register/send', async (req) =>
    activeRegistration().send(req.body, req.ip),
  )
  endpoint('POST', '/auth/register/verify', async (req) =>
    activeRegistration().verify(req.body, req.ip),
  )
  endpoint('POST', '/auth/register', async (req) => activeRegistration().register(req.body))
  endpoint('POST', '/auth/personal', async (req, res) => {
    const result = await personal(req.body, req.ip, token(req))
    if (typeof result !== 'string') return result
    cookie(req, res, result)
    return { ok: true }
  })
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
    return {
      login: user.login,
      owner: user.owner,
      roles: iam ? user.roles.filter((role) => role === 'admin') : user.roles,
      applications: iam ? await iam.applications(user.user_id) : undefined,
      posts,
      origins: sites.identify(req)?.app ? sites.origins : undefined,
    }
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
    if (iam && v.roles.some((role) => role !== 'admin'))
      throw new AccountError(400, '请在对应后台分配角色')
    return store.manage(by, v.action, v.login, v.revision, v.roles, v.employee, v.enabled, !!iam)
  })
}
