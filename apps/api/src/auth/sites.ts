import { createHash, randomBytes } from 'node:crypto'
import type { FastifyReply, FastifyRequest } from 'fastify'

type App = 'enterprise' | 'platform' | 'product'
type Target = Exclude<App, 'enterprise'>
type Ticket = { challenge: string; target: Target; token: string; expires: number }
const fresh = () => randomBytes(32).toString('base64url')
const hash = (value: string) => createHash('sha256').update(value).digest('base64url')
const valid = /^[A-Za-z0-9_-]{43}$/
const verifierCookie = '__Host-bp-flow'
const attributes = 'Path=/; HttpOnly; Secure; SameSite=Lax'
export const readCookie = (req: FastifyRequest, key: string) =>
  req.headers.cookie
    ?.split(';')
    .map((s) => s.trim())
    .find((s) => s.startsWith(key + '='))
    ?.slice(key.length + 1) ?? ''

// The three frontends run on different origins behind the same application process.
// A restart invalidates only exchanges in progress. The account store owns sessions.
export function createSites(external?: string) {
  const urls = external?.split(',') ?? []
  if (
    (external && ![1, 3].includes(urls.length)) ||
    new Set(urls).size !== urls.length ||
    urls.some((u) => !u.startsWith('https://') || new URL(u).origin !== u)
  )
    throw Error('INVALID_BP_ORIGIN')
  const [enterprise, platform, product] = urls
  const origins = product ? { enterprise, platform, product } : undefined
  const tickets = new Map<string, Ticket>()
  const aliases = new Map<string, Omit<Ticket, 'challenge'>>()
  function issueAlias(target: Target, token: string) {
    const now = Date.now()
    for (const [k, v] of aliases) if (v.expires <= now) aliases.delete(k)
    if (aliases.size >= 16384) return
    const alias = fresh()
    aliases.set(alias, { target, token, expires: now + 8 * 3600000 })
    return alias
  }
  function resolve(req: FastifyRequest, value: string) {
    const target = identify(req)?.app
    if (target !== 'platform' && target !== 'product') return value
    const session = aliases.get(value)
    return session && session.target === target && session.expires > Date.now() ? session.token : ''
  }

  function identify(req: FastifyRequest): { origin: string; app?: App } | undefined {
    const host = req.headers.host
    const port = req.raw.socket.localPort
    if (host === '127.0.0.1:' + port || host === 'localhost:' + port)
      return { origin: 'http://' + host }
    const origin = 'https://' + host
    if (!urls.includes(origin)) return
    if (!origins) return { origin }
    return {
      origin,
      app: origin === platform ? 'platform' : origin === product ? 'product' : 'enterprise',
    }
  }

  function start(target: Target, res: FastifyReply) {
    const verifier = fresh()
    res.header('Set-Cookie', `${verifierCookie}=${verifier}; ${attributes}; Max-Age=900`)
    return res.redirect(`${enterprise}/auth/authorize?target=${target}&challenge=${hash(verifier)}`)
  }

  function authorize(req: FastifyRequest, res: FastifyReply, token?: string) {
    const { target, challenge } = req.query as Record<string, unknown>
    if (
      !origins ||
      (target !== 'platform' && target !== 'product') ||
      typeof challenge !== 'string' ||
      !valid.test(challenge)
    )
      return res.code(400).send({ error: '无效登录请求' })
    if (!token) return res.redirect(`/account?target=${target}&challenge=${challenge}`)
    const now = Date.now()
    for (const [k, v] of tickets) if (v.expires <= now) tickets.delete(k)
    if (tickets.size >= 2048) return res.code(503).send({ error: '请稍后重试' })
    const code = fresh()
    tickets.set(code, { target, challenge, token, expires: now + 30000 })
    return res.redirect(`${origins[target]}/auth/return?code=${code}`)
  }

  function redeem(req: FastifyRequest, target: Target) {
    const { code } = req.query as Record<string, unknown>
    const verifier = readCookie(req, verifierCookie)
    if (typeof code !== 'string' || !valid.test(code) || !valid.test(verifier)) return
    const ticket = tickets.get(code)
    if (
      !ticket ||
      ticket.expires <= Date.now() ||
      ticket.target !== target ||
      ticket.challenge !== hash(verifier)
    )
      return
    tickets.delete(code)
    return ticket.token
  }
  return { origins, identify, start, authorize, redeem, issueAlias, resolve }
}
