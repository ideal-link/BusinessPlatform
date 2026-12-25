import { platformRoutes } from './platform/index.js'
import { productRoutes } from './product/index.js'
import { enterpriseRoutes } from './enterprise/index.js'

// Both the HTTP controller and the legacy operation dispatcher use this registry.
export const routes = Object.freeze({ ...platformRoutes, ...productRoutes, ...enterpriseRoutes })
export type OperationName = keyof typeof routes
const paths = [platformRoutes, productRoutes, enterpriseRoutes].flatMap((group) =>
  Object.values(group),
)
if (
  paths.length !== Object.keys(routes).length ||
  new Set(paths).size !== paths.length ||
  paths.some((path) => !/^\/api(?:\/[a-zA-Z0-9_-]+)+$/.test(path))
) {
  throw new Error('INVALID_OPERATION_ROUTES')
}
