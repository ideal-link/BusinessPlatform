import type { FastifyRequest } from 'fastify'
import type { RequestIds } from '@ideal-link/database'
import { createRequestIds } from '../access/access.module.ts'

// Shared by the early HTTP hook and both controllers. No global current user.
const ids = new WeakMap<FastifyRequest, RequestIds>()
export function requestIds(request: FastifyRequest): RequestIds {
  const keys = ids.get(request) ?? createRequestIds()
  ids.set(request, keys)
  return keys
}

// Hold the site policy lock through the awaited business operation.
type Execute = () => Promise<unknown>
export const siteGuards = new WeakMap<FastifyRequest, (execute: Execute) => Promise<unknown>>()
export function guarded(request: FastifyRequest, execute: Execute) {
  const guard = siteGuards.get(request)
  return guard ? guard(execute) : execute()
}
