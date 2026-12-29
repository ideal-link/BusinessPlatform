import { z } from 'zod'
import type { OrgChange, Org } from '@ideal-link/contracts/enterprise'
import { id, offset, object } from '../../core/inputs.ts'
export { empty, resource } from '../../core/inputs.ts'
export const command = z.strictObject({
  requestId: id,
  expectedVersion: offset,
  reason: id,
  changes: z.array(z.custom<OrgChange>((v) => object(v) && typeof v.op === 'string')).min(1),
})
export const policy = z.custom<Org>(
  (v) =>
    object(v) &&
    Number.isInteger(v.version) &&
    Array.isArray(v.arrays) &&
    Array.isArray(v.factDefinitions),
)
export const fact = z.strictObject({
  arrayId: id,
  requestId: id,
  action: id,
  definitionVersion: z.number().int().positive().optional(),
  values: z.record(
    z.string(),
    z.union([
      z.string(),
      z.number(),
      z.strictObject({
        amount: z.number(),
        unit: z.enum(['min', 'h']),
      }),
    ]),
  ),
})
export const organizationHistory = z
  .strictObject({
    kind: z.enum(['company', 'department', 'post', 'user', 'appointment']).optional(),
    id: id.optional(),
    offset: offset.optional(),
    limit: z.number().int().positive().optional(),
  })
  .optional()
export const unitHistory = z.strictObject({
  arrayId: id,
  key: id,
  before: z.number().int().positive().optional(),
})
export const event = z.strictObject({ arrayId: id, eventId: id })
export const report = z.strictObject({
  include: z.array(id).max(11).optional(),
  details: z.boolean().optional(),
  historyId: z.string().uuid().optional(),
  historyOffset: offset.optional(),
  page: offset.optional(),
  arrayId: id,
  offset: offset.optional(),
  measure: z.string().optional(),
  group: z.string().optional(),
  withPosts: z.boolean().optional(),
  where: z
    .array(
      z.union([
        z.strictObject({ field: id, op: z.enum(['present', 'missing']) }),
        z.strictObject({
          field: id,
          op: z.enum(['eq', 'ne', 'gt', 'gte', 'lt', 'lte']),
          value: z.union([z.string(), z.number()]),
        }),
      ]),
    )
    .optional(),
})
export const events = z
  .strictObject({
    after: offset.optional(),
    limit: z.number().int().min(1).max(100).optional(),
    traceId: id.regex(/^[a-zA-Z0-9_.:-]{1,96}$/).optional(),
  })
  .optional()

export const overview = z.strictObject({ arrayId: id, offset: offset.optional() })
export const detail = z.strictObject({ arrayId: id, number: id })
export const matter = fact.extend({
  number: id,
  expectedVersion: offset,
  definitionVersion: z.number().int().positive(),
})
// Legacy state and directory calls accept and ignore the optional input.
export const ignored = z.unknown()
