import type { RequestIds } from '@ideal-link/database'

// Type-only SDK boundary for all three browser clients.
export type {
  Workflow,
  ResourceCommand,
  ReportGroup,
  ReportPost,
  ReportAccess,
  ResourceCatalog,
  ResourceScope,
  ResourceRelease,
  ResourceItem,
  Unit,
} from '@ideal-link/database'
export type Trace = RequestIds & { method: string; args: unknown; result: unknown; ms: number }

// POST /iam/{source}. The source session and appointment scope are server-owned.
export type SiteDesignation = {
  action: 'frontend.designate'
  target: string
  userId: string
  version: number
  requestId: string
  expectedAccount?: string
  alias?: string
}
export type SiteDesignationResult = {
  target: string
  version: number
  accountId: string
  userId: string
  previousUserId: string | null
  revokedAccountId: string | null
  changed: boolean
  exit: false
}
