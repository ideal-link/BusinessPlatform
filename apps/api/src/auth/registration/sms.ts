import { AccountError, type Accounts } from '../accounts.ts'

type Challenge = { sentAt: number; remaining: number }

// A simulation only. Never use this result as proof of phone ownership for
// login, password recovery or authorization. Each tenant has its own instance.
export function registrationSms(store: Pick<Accounts, 'limitRegistration'>) {
  const pending = new Map<string, Challenge>()
  const lifetime = 5 * 60_000
  return {
    send(ip: string, binding: string) {
      const now = Date.now()
      store.limitRegistration(ip, 'register-send:' + binding)
      const previous = pending.get(binding)
      if (previous && now - previous.sentAt < 60_000)
        throw new AccountError(429, '请稍后重新获取验证码')
      if (!previous && pending.size >= 2048) throw new AccountError(429, '请稍后再试')
      const challenge = { sentAt: now, remaining: 5 }
      pending.set(binding, challenge)
      setTimeout(() => {
        if (pending.get(binding) === challenge) pending.delete(binding)
      }, lifetime).unref()
      return { sent: true }
    },
    consume(binding: string, code: string) {
      const entry = pending.get(binding)
      if (!entry || !entry.remaining || Date.now() - entry.sentAt >= lifetime)
        throw new AccountError(400, '请先获取有效的短信验证码')
      if (code !== '666666') {
        entry.remaining--
        throw new AccountError(400, '验证码错误，请重新输入')
      }
      // Keep the send cooldown even after consumption.
      entry.remaining = 0
    },
  }
}
