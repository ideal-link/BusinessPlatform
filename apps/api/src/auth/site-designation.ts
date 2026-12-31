import { z } from 'zod'
import { adminSites, type Site } from '@ideal-link/contracts/shared'
import { designationPolicy, type DesignationRelation, type DesignationPolicy } from '../core/site-bindings.ts'

// V4 has a single, immutable lock order. Applications can restrict this
// relationship, never reverse it or supply it through a browser request.
export const serviceSite = Object.freeze({
  source: 'platform',
  target: 'product',
  targetLabel: '服务前端',
  issuerLabel: '上级后台',
} as const satisfies DesignationRelation)

export type DesignationAuthority = (tenant: string, accountId: string, target: Site) => boolean
export type DesignationAdapter = {
  relation: DesignationRelation
  acceptedSources: readonly Site[]
  policy: DesignationPolicy
}

// Only the complete absence of a custom adapter enables the V4 deployment-only default.
export function configuredAuthority(adapter: DesignationAdapter = {
  relation: serviceSite,
  acceptedSources: [serviceSite.source],
  policy: { allows: () => true },
}): DesignationAuthority {
  const grants = z.array(z.strictObject({
    tenant: z.string().min(1),
    accountId: z.uuid().toLowerCase(),
    target: z.literal(serviceSite.target),
  })).parse(JSON.parse(process.env.BP_SITE_DESIGNATORS ?? '[]'))
  const relation = adapter?.relation
  if (!relation || relation.source !== serviceSite.source || relation.target !== serviceSite.target)
    throw Error('INVALID_DESIGNATION_RELATION')
  const policy = designationPolicy(relation, adapter.acceptedSources, {
    allows: scope => grants.some(g => g.tenant === scope.tenant &&
      g.accountId === scope.accountId && g.target === scope.target),
  }, adapter.policy)
  return (tenant, accountId, target) =>
    policy.allows({ source: serviceSite.source, tenant, accountId, target })
}

export const designation = z.strictObject({
  action: z.literal('frontend.designate'),
  target: z.enum(adminSites),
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
