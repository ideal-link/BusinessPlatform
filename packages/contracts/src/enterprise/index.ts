export type * from '../shared/index.js'
export * from './model.js'
export const enterpriseRoutes = {
  messageSend: '/api/messages/send',
  messageList: '/api/messages/list',
  messageRead: '/api/messages/read',
  enterpriseCatalog: '/api/enterprise/resources',
  enterpriseChange: '/api/enterprise/resources/change',
  matterDetail: '/api/matters/detail',
  matterOperate: '/api/matters/operate',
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
export type OperationName = keyof typeof enterpriseRoutes
