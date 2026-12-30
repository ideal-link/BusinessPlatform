import { z } from 'zod'
import type { Site } from './site-menus.ts'

// Only the trusted server maps configuration authority to a target.
// Grants bind a site account, so deleting and re-adding a user cannot restore them.
export const serviceSite = {
  source: 'platform',
  target: 'product',
  label: '公悟侯',
  issuer: '共效社',
} as const satisfies { source: Site; target: Site; label: string; issuer: string }

export type DesignationAuthority = (tenant: string, accountId: string, target: Site) => boolean

export function configuredAuthority(): DesignationAuthority {
  const grants = z
    .array(
      z.strictObject({
        tenant: z.string().min(1),
        accountId: z.uuid(),
        target: z.literal(serviceSite.target),
      }),
    )
    .parse(JSON.parse(process.env.BP_SITE_DESIGNATORS ?? '[]'))
  return (tenant, accountId, target) =>
    grants.some(
      (grant) =>
        grant.tenant === tenant && grant.accountId === accountId && grant.target === target,
    )
}

export const designation = z.strictObject({
  action: z.literal('frontend.designate'),
  target: z.literal(serviceSite.target),
  userId: z.uuid().toLowerCase(),
  version: z.int().nonnegative(),
  requestId: z.uuid().toLowerCase(),
  expectedAccount: z.uuid().optional(),
  alias: z
    .string()
    .trim()
    .regex(/^[a-zA-Z][a-zA-Z0-9_]{3,31}$/)
    .optional(),
})
