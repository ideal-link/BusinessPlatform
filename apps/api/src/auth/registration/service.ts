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
  agreementVersion: z.literal('test-v1'),
})

// No SMS provider yet. Never enable the fixed code on a deployed account site.
export function registration(store: Accounts, tenant: string, external?: string) {
  const key = Buffer.from(process.env.BP_DOCUMENT_KEY ?? '', 'base64')
  if (
    external ||
    process.env.NODE_ENV !== 'test' ||
    process.env.BP_REGISTER_MODE !== 'fixed' ||
    !tenant.startsWith('check') ||
    key.length !== 32
  )
    return
  const binding = (login: string) =>
    createHmac('sha256', key)
      .update(JSON.stringify(['registration', tenant, login]))
      .digest('hex')
  return {
    config: { enabled: true, preview: false, agreementVersion: 'test-v1' },
    async verify(body: unknown, ip: string) {
      const { phone, code } = verification.parse(body)
      store.limitRegistration(ip, binding(phone))
      if (code !== '666666') throw new AccountError(400, '验证码错误')
      const grant = randomBytes(32).toString('base64url')
      await store.issueGrant(binding(phone), grant)
      return { grant }
    },
    async register(body: unknown) {
      const { phone, password, name, kind, number, grant, agreementVersion } =
        submission.parse(body)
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
