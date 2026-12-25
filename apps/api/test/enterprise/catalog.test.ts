import test from 'node:test'
import { checkCatalog } from '../catalog-fixture.ts'
import { enterpriseRoutes } from '@ideal-link/contracts/enterprise'

test('admin 目录只接受本级身份，两种入口返回一致', async (t) => {
  await checkCatalog(t, {
    scope: 'enterprise',
    actor: 'admin',
    other: 'product-admin',
    url: enterpriseRoutes.enterpriseCatalog,
  })
})
