export type * from '../shared/index.js'
export const productRoutes = {
  productCatalog: '/api/product/resources',
  productChange: '/api/product/resources/change',
} as const
export type OperationName = keyof typeof productRoutes
