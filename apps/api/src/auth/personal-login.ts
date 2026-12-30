import { createHash, randomBytes, randomInt, timingSafeEqual } from 'node:crypto'
import { z } from 'zod'
import { AccountError, type Accounts } from './accounts.ts'
import { personalPassword, phone } from './registration/service.ts'

const key = z.string().regex(/^[\w-]{43}$/)
const code = z.string().regex(/^\d{6}$/)
const purpose = z.enum(['login', 'recover'])
const input = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('send'), phone, purpose }),
  z.strictObject({ action: z.literal('login'), phone, code }),
  z.strictObject({ action: z.literal('recover'), phone, code, next: personalPassword }),
  z.strictObject({ action: z.literal('start') }),
  z.strictObject({ action: z.literal('approve'), scan: key, digits: z.string().regex(/^\d{4}$/) }),
  z.strictObject({ action: z.literal('poll'), scan: key, secret: key }),
])
export type SendCode = (
  phone: string,
  code: string,
  usage: z.infer<typeof purpose>,
) => Promise<void>
type Challenge = { secret: string; digits: string; expires: number; sessionDigest?: string }
type Sms = { code: string; expires: number; attempts: number; revision?: number }
const fresh = () => randomBytes(32).toString('base64url')
const expired = () => new AccountError(410, '二维码已失效，请刷新重试')
const invalid = () => new AccountError(400, '验证码错误或已失效，请检查手机号和验证码')

// One instance per tenant, like the temporary SSO exchanges. Only the initiating
// browser knows the polling secret. The QR link alone never authenticates anyone.
export function personalLogin(store: Accounts, send: SendCode | undefined, fixed: boolean) {
  const scans = new Map<string, Challenge>()
  const messages = new Map<string, Sms>()
  return async (body: unknown, ip: string, session: string) => {
    const data = input.parse(body)
    const now = Date.now()
    if (data.action === 'start') {
      store.limitRegistration(ip, 'qr:' + ip)
      if (scans.size >= 1024) throw new AccountError(429, '请稍后再试')
      const scan = fresh(),
        secret = fresh(),
        digits = String(randomInt(1000, 10000))
      scans.set(scan, { secret, digits, expires: now + 120000 })
      setTimeout(() => scans.delete(scan), 120000).unref()
      return { scan, secret, digits }
    }
    if (data.action === 'approve' || data.action === 'poll') {
      const entry = scans.get(data.scan)
      if (!entry || entry.expires <= now) throw expired()
      if (data.action === 'approve') {
        const user = await store.session(session)
        if (!user || user.must_change) throw new AccountError(401, '请先登录并完成密码设置')
        if (entry.sessionDigest || scans.get(data.scan) !== entry || entry.expires <= Date.now())
          throw expired()
        if (data.digits !== entry.digits) {
          scans.delete(data.scan)
          throw expired()
        }
        entry.sessionDigest = createHash('sha256').update(session).digest('hex')
        return { approved: true }
      }
      if (entry.secret !== data.secret) throw expired()
      if (!entry.sessionDigest) return { pending: true }
      scans.delete(data.scan)
      const user = await store.sessionByDigest(entry.sessionDigest)
      if (!user || user.must_change) throw expired()
      return store.issueSession(user)
    }
    if (!fixed && !send) throw new AccountError(503, '短信服务暂未开通，请使用密码登录或联系管理员')
    const target = (data.action === 'send' ? data.purpose : data.action) + ':' + data.phone
    if (data.action === 'send') {
      store.limitRegistration(ip, 'sms:' + data.phone)
      if (messages.size >= 2048 || (messages.get(target)?.expires ?? 0) > now + 240000)
        throw new AccountError(429, '请稍后重新获取验证码')
      const message: Sms = {
        code: fixed ? '666666' : String(randomInt(100000, 1000000)),
        expires: now + 300000,
        attempts: 0,
      }
      messages.set(target, message)
      setTimeout(() => {
        if (messages.get(target) === message) messages.delete(target)
      }, 300000).unref()
      try {
        const user = await store.registeredAccount(data.phone)
        if (user) {
          await send?.(data.phone, message.code, data.purpose)
          message.revision = user.revision
        }
      } catch (error) {
        if (messages.get(target) === message) messages.delete(target)
        throw error
      }
      return { sent: true }
    }
    const message = messages.get(target)
    if (
      !message ||
      message.expires <= now ||
      ++message.attempts > 5 ||
      !timingSafeEqual(Buffer.from(message.code), Buffer.from(data.code))
    )
      throw invalid()
    messages.delete(target)
    const user = await store.registeredAccount(data.phone)
    if (!user || user.revision !== message.revision) throw invalid()
    if (data.action === 'login') return store.issueSession(user)
    await store.setPassword(user, data.next)
    return { reset: true }
  }
}
