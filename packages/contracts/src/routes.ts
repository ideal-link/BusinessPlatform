// Shared by the React client and Nest. No server dependencies in this module.
export const routes = {
  platformCatalog: '/api/platform/resources',
  platformChange: '/api/platform/resources/change',
  productCatalog: '/api/product/resources',
  productChange: '/api/product/resources/change',
  enterpriseCatalog: '/api/enterprise/resources',
  enterpriseChange: '/api/enterprise/resources/change',
  paymentOverview: '/api/payments/overview',
  paymentDetail: '/api/payments/detail',
  paymentOperate: '/api/payments/operate',
  state: '/api/workspace/state',
  orgPreview: '/api/organization/preview',
  orgExecute: '/api/organization/execute',
  orgHistory: '/api/organization/history',
  preview: '/api/arrays/preview',
  publish: '/api/arrays/publish',
  directory: '/api/arrays/directory',
  history: '/api/arrays/history',
  record: '/api/records/submit',
  event: '/api/records/event',
  events: '/api/events/history',
  report: '/api/query/report',
} as const

export type OperationName = keyof typeof routes
