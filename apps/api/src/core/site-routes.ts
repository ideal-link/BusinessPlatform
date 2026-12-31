// Compatibility catalog. Only the server host maps public module routes to mandatory rights.
import type { Site } from '@ideal-link/contracts/shared'
import { platformRoutes } from '@ideal-link/contracts/platform'
import { productRoutes } from '@ideal-link/contracts/product'

export const routes = { platform: platformRoutes, product: productRoutes } satisfies Record<Site, object>
const changes = Object.freeze({
  publish: 'resource.publish',
  grant: 'resource.grant',
  revoke: 'resource.revoke',
  reportAccess: 'resource.reportAccess',
})
export const standard = {
  platformCatalog: { mode: 'read', permission: 'resource.view' },
  platformChange: { mode: 'write', permission: changes },
  productCatalog: { mode: 'read', permission: 'resource.view' },
  productChange: { mode: 'write', permission: changes },
} satisfies Record<keyof typeof platformRoutes | keyof typeof productRoutes,
  { mode: 'read'; permission: string } | { mode: 'write'; permission: Readonly<Record<string, string>> }>
