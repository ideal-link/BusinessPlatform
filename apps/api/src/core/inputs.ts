import { z } from 'zod'
import type { ResourceCommand } from '@ideal-link/contracts/shared'
// Validate the transport shape here. Dynamic fields, references, grants and
// version compatibility are checked by the SDK against the active policy.
export const id = z.string().min(1)
export const offset = z.number().int().nonnegative()
export const object = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v)
const request = z.strictObject({ actor: id, input: z.unknown().optional() })
export const envelope = request.extend({ op: id })
export const routed = request
export const empty = z.strictObject({}).optional()
export const resource = z.custom<ResourceCommand>(
  (v) => object(v) && typeof v.op === 'string' && typeof v.key === 'string',
)
