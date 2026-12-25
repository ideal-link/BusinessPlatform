export type * from '../shared/index.js'
export const platformRoutes = {
  platformCatalog: '/api/platform/resources',
  platformChange: '/api/platform/resources/change',
} as const
export type OperationName = keyof typeof platformRoutes
