import { registrationSms } from './sms.ts'
import { nameTokens } from './name-index.ts'
import { createDecipheriv, createCipheriv, createHmac, randomBytes } from 'node:crypto'
import { z } from 'zod'
import { AccountError, type Accounts } from '../accounts.ts'

const mobile = /^1[3-9]\d{9}$/
function card(n: string) {
  if (!/^\d{17}[\dX]$/.test(n)) return false
  const date = n.slice(6, 10) + '-' + n.slice(10, 12) + '-' + n.slice(12, 14)
  const check = [7, 9, 10, 5, 8, 4, 2, 1, 6, 3, 7, 9, 10, 5, 8, 4, 2].reduce(
    (v, w, i) => v + w * Number(n[i]),
    0,
  )
  return (
    Number.isFinite(Date.parse(date)) &&
    new Date(date).toISOString().startsWith(date) &&
    Date.parse(date) < Date.now() &&
    '10X98765432'[check % 11] === n[17]
  )
}

export const phone = z.string().regex(mobile)
const verification = z.strictObject({ phone, code: z.string().regex(/^\d{6}$/) })
export const personalPassword = z
  .string()
  .min(6)
  .max(20)
  .regex(/^[A-Za-z0-9!@#$%^&*]+$/)
  .refine(
    (value) => [/[A-Z]/, /[a-z]/, /[0-9]/, /[!@#$%^&*]/].filter((re) => re.test(value)).length >= 2,
  )
const submission = z.strictObject({
  phone,
  grant: z.string().regex(/^[\w-]{43}$/),
  name: z.string().trim().min(1).max(10),
  password: personalPassword,
  kind: z.enum(['居民身份证', '护照']),
  number: z.string().max(18),
  agreed: z.literal(true),
  agreementVersion: z.string().min(1).max(80),
})

function registrationTerms() {
  const agreementUrl = process.env.BP_REGISTER_TERMS_URL?.trim()
  const agreementVersion = process.env.BP_REGISTER_TERMS_VERSION?.trim()
  if (!agreementUrl && !agreementVersion) return { agreementVersion: 'test-v1' }
  if (!agreementUrl || !URL.canParse(agreementUrl) || !agreementVersion ||
      agreementVersion === 'test-v1' || agreementVersion.length > 80) return
  const url = new URL(agreementUrl)
  if (url.protocol !== 'https:' || url.username || url.password) return
  return { agreementVersion, agreementUrl: url.href }
}

export function registration(store: Accounts, tenant: string, external?: string) {
  // A fixed challenge is an isolated test fixture, never proof of ownership.
  if (external || process.env.NODE_ENV !== 'test' || process.env.BP_REGISTER_MODE !== 'fixed' ||
      !tenant.startsWith('check')) return
  const key = Buffer.from(process.env.BP_DOCUMENT_KEY ?? '', 'base64')
  const terms = registrationTerms()
  if (key.length !== 32 || !terms) return
  const sms = registrationSms(store)
  const binding = (login: string) =>
    createHmac('sha256', key)
      .update(JSON.stringify(['registration', tenant, login, terms.agreementVersion]))
      .digest('hex')
  return {
    config: { enabled: true, preview: false, fixed: true, ...terms },
    async send(body: unknown, ip: string) {
      const data = z.strictObject({ phone }).parse(body)
      return sms.send(ip, binding(data.phone))
    },
    async verify(body: unknown, ip: string) {
      const { phone, code } = verification.parse(body)
      const id = binding(phone)
      store.limitRegistration(ip, id)
      sms.consume(id, code)
      const grant = randomBytes(32).toString('base64url')
      await store.issueGrant(id, grant)
      return { grant }
    },
    async register(body: unknown) {
      const { phone, password, name, kind, number, grant, agreementVersion } =
        submission.parse(body)
      if (agreementVersion !== terms.agreementVersion) throw new AccountError(400, '协议已更新，请刷新后重新确认')
      if (!(kind === '居民身份证' ? card(number) : /^[A-Z0-9]{5,18}$/.test(number)))
        throw new AccountError(400, '请检查证件号码')
      const iv = randomBytes(12)
      const cipher = createCipheriv('aes-256-gcm', key, iv)
      cipher.setAAD(Buffer.from(JSON.stringify([tenant, phone, 'profile', 'v1'])))
      const data = cipher.update(JSON.stringify({ name, kind, number }))
      const profile = Buffer.concat([iv, data, cipher.final(), cipher.getAuthTag()])
      await store.register(
        phone,
        password,
        binding(phone),
        grant,
        profile,
        agreementVersion,
        nameTokens(tenant, name),
      )
      return { ok: true }
    },
  }
}

// Identity directory projection. Never expose the document or its ciphertext to callers.
export function registeredName(tenant: string, login: string, profile: Buffer) {
  try {
    const key = Buffer.from(process.env.BP_DOCUMENT_KEY ?? '', 'base64')
    const reader = createDecipheriv('aes-256-gcm', key, profile.subarray(0, 12))
    reader.setAAD(Buffer.from(JSON.stringify([tenant, login, 'profile', 'v1'])))
    reader.setAuthTag(profile.subarray(-16))
    const data = Buffer.concat([reader.update(profile.subarray(12, -16)), reader.final()])
    return z.string().parse(JSON.parse(data.toString()).name)
  } catch {
    throw new AccountError(503, '暂时无法验证，请稍后重试')
  }
}
