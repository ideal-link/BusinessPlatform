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
