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

export * from './identity.js'
export type * from './account-directory.js'
